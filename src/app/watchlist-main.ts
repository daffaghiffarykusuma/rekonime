// @ts-nocheck
import { IMAGE_PLACEHOLDER } from '../shared/runtime/image-placeholder.js';
import { SidebarPreference } from '../shared/ui/sidebar-preference.ts';
import { Logger } from '../shared/services/logger.ts';
import { CacheManager } from '../shared/services/cache-manager.ts';
import { showToast } from '../shared/ui/toast.ts';
import { initDeferredRuntimeServices } from './bootstrap/deferred-runtime.js';
import { createImageProxyRuntime } from '../shared/runtime/image-proxy-runtime.ts';
import { createWatchlistPage } from '../features/watchlist/watchlist-page.ts';
import { createWatchlistLifecycle } from '../features/watchlist/watchlist-state.js';
import { createTasteProfileStore } from '../features/preferences/taste-profile.ts';
import {
  createPersonalDataCoordinator,
  createViewingPreferences
} from '../features/preferences/viewing-preferences.ts';
import './bootstrap/watchlist-cover-preload.js';

const DEFERRED_SERVICES_TIMEOUT_MS = 2000;
const IMAGE_PROXY_IDLE_TIMEOUT_MS = 2000;

let appInitPromise = null;
let loadedApp = null;
const imageProxyRuntime = createImageProxyRuntime({ waitForLoad: false });
const viewingPreferences = createViewingPreferences({ storage: CacheManager });

const initNonCriticalServices = () => {
  initDeferredRuntimeServices({
    timeoutMs: DEFERRED_SERVICES_TIMEOUT_MS,
    loadModules: async () => Promise.all([import('../shared/runtime/serviceWorker.ts')]),
    onReady: async ([swModule]) => {
      const { ServiceWorkerManager } = swModule;
      ServiceWorkerManager.register();
      ServiceWorkerManager.initConnectivityListeners();
    },
    onError: (error) => {
      Logger?.warn?.('Deferred services failed to init', { error });
    }
  });
};

const loadFullApp = async () => {
  if (appInitPromise) return appInitPromise;
  appInitPromise = import('./app.ts')
    .then(async (module) => {
      const { App } = module;
      if (!App.__appInit) {
        App.__appInit = true;
        await App.init();
      }
      loadedApp = App;
      return App;
    })
    .catch((error) => {
      Logger?.error?.('Failed to load full app', { error });
      throw error;
    });
  return appInitPromise;
};

const getTasteProfileStore = () => {
  if (loadedApp) return loadedApp.getTasteProfileStore();
  const store = createTasteProfileStore({ storage: CacheManager, now: () => Date.now() });
  store.load();
  return store;
};

const watchlistLifecycle = createWatchlistLifecycle({ placeholderCover: IMAGE_PLACEHOLDER });
const getWatchlistLifecycle = () => watchlistLifecycle;

const personalDataCoordinator = createPersonalDataCoordinator({
  storage: CacheManager,
  getTasteProfileStore,
  getWatchlistLifecycle,
  viewingPreferences,
  host: {
    renderWatchlist: () => watchlistPage.render(),
    updateTasteProfileUi: () => loadedApp?.updateTasteProfileUi(),
    renderRecommendations: () => loadedApp?.renderRecommendations(),
    emitWatchlistUpdated: (changedIds) => {
      if (typeof window === 'undefined') return;
      window.dispatchEvent(new CustomEvent('rekonime:watchlist-updated', {
        detail: { id: '', removed: false, changedIds }
      }));
    },
    announce: (message) => showToast(message),
    isWatchlistPageRenderer: () => true,
    getLogger: () => Logger
  }
});

const watchlistPage = createWatchlistPage({
  imageProxyRuntime,
  loadFullApp,
  getLoadedApp: () => loadedApp,
  onExportBackup: () => personalDataCoordinator.exportBackup(),
  onRestoreBackupFile: (file) => personalDataCoordinator.restoreFromFile(file)
});

const bootstrap = () => {
  Logger.init({ level: 'info', captureGlobalErrors: true });
  SidebarPreference.init();
  viewingPreferences.load();
  viewingPreferences.syncBackupStatusElements();
  initNonCriticalServices();
  imageProxyRuntime.scheduleCheck({ timeout: IMAGE_PROXY_IDLE_TIMEOUT_MS });
  watchlistPage.mount();
};

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
}
