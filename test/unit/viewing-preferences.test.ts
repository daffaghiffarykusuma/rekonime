import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from '../helpers/dom.js';
import { MAX_IMPORT_BYTES } from '../../src/shared/security/import-limits.ts';
import {
  BACKUP_EXPORT_KEY,
  SETTINGS_STORAGE_KEY,
  createPersonalDataCoordinator,
  createViewingPreferences
} from '../../src/features/preferences/viewing-preferences.ts';

const createMemoryStorage = () => {
  const store = new Map<string, unknown>();
  return {
    store,
    getJSON(key: string, { fallback = null }: { fallback?: unknown } = {}) {
      return store.has(key) ? store.get(key) : fallback;
    },
    setJSON(key: string, value: unknown) {
      store.set(key, value);
      return true;
    },
    removeItem(key: string) {
      store.delete(key);
    }
  };
};

test('Viewing Preferences loads defaults, persists updates, applies accessibility attributes, and governs trailer policy', () => {
  setupDom('<p data-backup-status></p>');
  const storage = createMemoryStorage();
  let trailerRefreshes = 0;

  const mobilePrefs = createViewingPreferences({ storage, isMobileViewport: () => true });
  assert.equal(mobilePrefs.getDefaults().trailerAutoplay, false);
  assert.equal(mobilePrefs.shouldEmbedTrailers(), true);
  assert.equal(mobilePrefs.shouldAutoplayTrailers(), false);

  const prefs = createViewingPreferences({
    storage,
    isMobileViewport: () => false,
    onTrailerPolicyChange: () => { trailerRefreshes += 1; }
  });
  prefs.load();
  assert.equal(prefs.shouldAutoplayTrailers(), true);
  assert.equal(document.documentElement.hasAttribute('data-high-contrast'), false);

  const hc = prefs.update('highContrast', true);
  assert.equal(hc.changed, true);
  assert.equal(hc.accessibilityChanged, true);
  assert.equal(hc.trailerPolicyChanged, false);
  assert.equal(document.documentElement.getAttribute('data-high-contrast'), 'true');
  assert.equal(trailerRefreshes, 0);

  const ds = prefs.update('dataSaver', true);
  assert.equal(ds.accessibilityChanged, true);
  assert.equal(ds.trailerPolicyChanged, true);
  assert.equal(document.documentElement.getAttribute('data-data-saver'), 'true');
  assert.equal(prefs.shouldEmbedTrailers(), false);
  assert.equal(prefs.shouldAutoplayTrailers(), false);
  assert.equal(trailerRefreshes, 1);

  assert.equal(prefs.update('unknownKey', true).changed, false);
  assert.equal((storage.store.get(SETTINGS_STORAGE_KEY) as { dataSaver: boolean }).dataSaver, true);

  // Reloading in a fresh store restores persisted preferences and attributes.
  document.documentElement.removeAttribute('data-high-contrast');
  const reloaded = createViewingPreferences({ storage, isMobileViewport: () => false });
  reloaded.load();
  assert.equal(reloaded.get().highContrast, true);
  assert.equal(document.documentElement.getAttribute('data-high-contrast'), 'true');
});

test('Personal Data Coordinator exports backups, updates status, and rejects oversized or invalid restores', async () => {
  setupDom('<p data-backup-status></p>');
  const storage = createMemoryStorage();
  const downloads: Array<{ filename: string; contents: string }> = [];
  const messages: string[] = [];
  const calls: string[] = [];
  const viewingPreferences = createViewingPreferences({ storage, now: () => 1_700_000_000_000 });

  const coordinator = createPersonalDataCoordinator({
    storage,
    viewingPreferences,
    now: () => Date.UTC(2026, 11, 12),
    downloadJsonFile: (filename, contents) => downloads.push({ filename, contents }),
    getTasteProfileStore: () => ({
      load: () => ({}),
      exportData: (entries) => ({ version: 1, tasteProfile: { version: 1 }, watchlist: entries }),
      commitProfile: () => true,
      getPersistedRaw: () => null,
      restorePersistedRaw: () => true
    }),
    getWatchlistLifecycle: () => ({
      load: () => new Map(),
      getEntries: () => [{ id: 'show-1' }],
      commitEntries: () => true,
      getPersistedRaw: () => null,
      restorePersistedRaw: () => true
    }),
    host: {
      updateTasteProfileUi: () => calls.push('taste-ui'),
      renderRecommendations: () => calls.push('recommendations'),
      renderWatchlist: () => calls.push('watchlist'),
      updateWatchlistControls: (id) => calls.push(`controls:${id}`),
      getCurrentAnimeId: () => 'show-1',
      scheduleAiringDashboard: () => calls.push('airing'),
      emitWatchlistUpdated: (ids) => calls.push(`emit:${ids.join(',')}`),
      renderContinueWatching: () => calls.push('continue-watching'),
      announce: (message) => messages.push(message)
    }
  });

  coordinator.exportBackup();
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0]?.filename, 'rekonime-personal-data-2026-12-12.json');
  assert.equal(storage.store.get(BACKUP_EXPORT_KEY), 1_700_000_000_000);
  assert.match(document.querySelector('[data-backup-status]')?.textContent || '', /Last export requested:/);
  assert.equal(messages.at(-1), 'Personal data export started.');

  let reads = 0;
  const oversized = await coordinator.restoreFromFile({
    size: MAX_IMPORT_BYTES + 1,
    text: async () => { reads += 1; return '{}'; }
  });
  assert.deepEqual(oversized, { ok: false, reason: 'invalid_file' });
  assert.equal(reads, 0);
  assert.match(messages.at(-1) || '', /10 MiB/);

  const restored = await coordinator.restoreFromFile({
    text: async () => JSON.stringify({
      version: 1,
      tasteProfile: { version: 1, explicit: { preferredGenres: [] }, inferred: {} },
      watchlist: [{ id: 'show-1', status: 'planned', progress: 0, updatedAt: 1000 }]
    })
  });
  assert.deepEqual(restored, { ok: true, mode: 'full', watchlistCount: 1 });
  assert.deepEqual(calls, [
    'taste-ui',
    'recommendations',
    'watchlist',
    'airing',
    'controls:show-1',
    'emit:show-1',
    'continue-watching'
  ]);
  assert.equal(messages.at(-1), 'Personal data restored.');
});

test('Personal Data Coordinator reconciles cross-tab storage events and respects focused settings', () => {
  const storage = createMemoryStorage();
  const calls: string[] = [];
  let settingsFocused = false;

  const coordinator = createPersonalDataCoordinator({
    storage,
    getTasteProfileStore: () => ({
      load: () => { calls.push('load-taste'); return {}; },
      exportData: () => ({})
    }),
    getWatchlistLifecycle: () => ({
      load: () => { calls.push('load-watchlist'); return new Map(); },
      getEntries: () => []
    }),
    host: {
      refreshTasteProfileEvidence: () => calls.push('taste-evidence'),
      updateTasteProfileUi: () => calls.push('taste-ui'),
      renderRecommendations: () => calls.push('recommendations'),
      renderWatchlist: () => calls.push('watchlist'),
      scheduleAiringDashboard: () => calls.push('airing'),
      getCurrentAnimeId: () => 'show-9',
      updateWatchlistControls: (id) => calls.push(`controls:${id}`),
      renderContinueWatching: () => calls.push('continue-watching'),
      isSettingsFocused: () => settingsFocused
    }
  });

  assert.equal(coordinator.handleExternalStorageChange({ key: 'rekonime.other' }), false);
  assert.deepEqual(calls, []);

  assert.equal(coordinator.handleExternalStorageChange({ key: 'rekonime.tasteProfile' }), true);
  assert.deepEqual(calls, ['load-taste', 'taste-evidence', 'taste-ui', 'recommendations']);

  calls.length = 0;
  settingsFocused = true;
  assert.equal(coordinator.handleExternalStorageChange({ key: 'rekonime.watchlist' }), true);
  assert.deepEqual(calls, [
    'load-watchlist',
    'taste-evidence',
    'recommendations',
    'watchlist',
    'airing',
    'controls:show-9',
    'continue-watching'
  ]);
});
