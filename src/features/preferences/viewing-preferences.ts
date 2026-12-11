import { CacheManager } from '../../shared/services/cache-manager.ts';
import { readImportText } from '../../shared/security/import-limits.ts';
import { WATCHLIST_STORAGE_KEY } from '../watchlist/watchlist-state.js';
import { TASTE_PROFILE_STORAGE_KEY } from './taste-profile.ts';
import { restorePersonalData } from './personal-data-restore.ts';

export const SETTINGS_STORAGE_KEY = 'rekonime.settings';
export const BACKUP_EXPORT_KEY = 'rekonime.lastBackupExport';

export interface ViewingPreferencesState {
  trailerAutoplay: boolean;
  dataSaver: boolean;
  reducedMotion: boolean;
  highContrast: boolean;
  largeText: boolean;
}

export type ViewingPreferenceKey = keyof ViewingPreferencesState;

export interface PreferencesStorageAdapter {
  getJSON(key: string, options?: { fallback?: unknown; validate?: boolean }): unknown;
  setJSON(key: string, value: unknown, options?: { validate?: boolean }): boolean;
  removeItem?(key: string): void;
}

export interface ViewingPreferencesOptions {
  storage?: PreferencesStorageAdapter;
  storageKey?: string;
  backupKey?: string;
  isMobileViewport?: () => boolean;
  documentRef?: Document | null;
  now?: () => number;
  onTrailerPolicyChange?: () => void;
}

export interface ViewingPreferenceUpdateResult {
  changed: boolean;
  settings: ViewingPreferencesState;
  accessibilityChanged: boolean;
  trailerPolicyChanged: boolean;
}

export interface ViewingPreferencesStore {
  getDefaults(): ViewingPreferencesState;
  get(): ViewingPreferencesState;
  load(): ViewingPreferencesState;
  save(): boolean;
  update(key: string, value: unknown): ViewingPreferenceUpdateResult;
  applyAccessibilityAttributes(root?: HTMLElement | null): void;
  shouldEmbedTrailers(): boolean;
  shouldAutoplayTrailers(): boolean;
  getBackupStatusLabel(): string;
  recordBackupExport(): string;
  syncBackupStatusElements(documentRef?: Document | null): string;
}

const ACCESSIBILITY_ATTRIBUTES: ReadonlyArray<readonly [ViewingPreferenceKey, string]> = [
  ['reducedMotion', 'data-reduced-motion'],
  ['highContrast', 'data-high-contrast'],
  ['largeText', 'data-large-text'],
  ['dataSaver', 'data-data-saver']
];

const TRAILER_POLICY_KEYS = new Set<ViewingPreferenceKey>(['trailerAutoplay', 'dataSaver']);
const ACCESSIBILITY_KEYS = new Set<ViewingPreferenceKey>(['reducedMotion', 'highContrast', 'largeText', 'dataSaver']);

const isPreferenceKey = (key: string): key is ViewingPreferenceKey => (
  key === 'trailerAutoplay'
  || key === 'dataSaver'
  || key === 'reducedMotion'
  || key === 'highContrast'
  || key === 'largeText'
);

export const formatBackupStatusLabel = (timestamp: unknown): string => (
  typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0
    ? `Last export requested: ${new Date(timestamp).toLocaleString()}. Keep the downloaded file somewhere safe.`
    : 'No backup export recorded in this browser.'
);

export const createViewingPreferences = ({
  storage = CacheManager,
  storageKey = SETTINGS_STORAGE_KEY,
  backupKey = BACKUP_EXPORT_KEY,
  isMobileViewport = () => false,
  documentRef = typeof document !== 'undefined' ? document : null,
  now = () => Date.now(),
  onTrailerPolicyChange
}: ViewingPreferencesOptions = {}): ViewingPreferencesStore => {
  let settings: ViewingPreferencesState | null = null;

  const getDefaults = (): ViewingPreferencesState => ({
    trailerAutoplay: !isMobileViewport(),
    dataSaver: false,
    reducedMotion: false,
    highContrast: false,
    largeText: false
  });

  const get = (): ViewingPreferencesState => {
    if (!settings) {
      settings = getDefaults();
    }
    return settings;
  };

  const applyAccessibilityAttributes = (root: HTMLElement | null = documentRef?.documentElement || null) => {
    if (!root) return;
    const current = get();
    for (const [key, attribute] of ACCESSIBILITY_ATTRIBUTES) {
      if (current[key]) {
        root.setAttribute(attribute, 'true');
      } else {
        root.removeAttribute(attribute);
      }
    }
  };

  const load = (): ViewingPreferencesState => {
    const defaults = getDefaults();
    settings = { ...defaults };
    const parsed = storage.getJSON(storageKey, { fallback: null, validate: true });
    if (parsed && typeof parsed === 'object') {
      const candidate = parsed as Record<string, unknown>;
      for (const key of Object.keys(defaults) as ViewingPreferenceKey[]) {
        if (typeof candidate[key] === 'boolean') {
          settings[key] = candidate[key] as boolean;
        }
      }
    }
    applyAccessibilityAttributes();
    return settings;
  };

  const save = (): boolean => {
    if (!settings) return false;
    return Boolean(storage.setJSON(storageKey, settings, { validate: true }));
  };

  const update = (key: string, value: unknown): ViewingPreferenceUpdateResult => {
    const current = get();
    if (!isPreferenceKey(key)) {
      return {
        changed: false,
        settings: current,
        accessibilityChanged: false,
        trailerPolicyChanged: false
      };
    }
    current[key] = Boolean(value);
    save();
    const accessibilityChanged = ACCESSIBILITY_KEYS.has(key);
    const trailerPolicyChanged = TRAILER_POLICY_KEYS.has(key);
    if (accessibilityChanged) {
      applyAccessibilityAttributes();
    }
    if (trailerPolicyChanged) {
      onTrailerPolicyChange?.();
    }
    return {
      changed: true,
      settings: current,
      accessibilityChanged,
      trailerPolicyChanged
    };
  };

  const getBackupStatusLabel = (): string => {
    const timestamp = storage.getJSON(backupKey, { fallback: null });
    return formatBackupStatusLabel(timestamp);
  };

  const syncBackupStatusElements = (targetDocument: Document | null = documentRef): string => {
    const label = getBackupStatusLabel();
    targetDocument?.querySelectorAll('[data-backup-status]').forEach((element) => {
      element.textContent = label;
    });
    return label;
  };

  const recordBackupExport = (): string => {
    storage.setJSON(backupKey, now());
    return syncBackupStatusElements();
  };

  return {
    getDefaults,
    get,
    load,
    save,
    update,
    applyAccessibilityAttributes,
    shouldEmbedTrailers: () => !get().dataSaver,
    shouldAutoplayTrailers: () => get().trailerAutoplay && !get().dataSaver,
    getBackupStatusLabel,
    recordBackupExport,
    syncBackupStatusElements
  };
};

export interface PersonalDataHost {
  reloadWatchlist?: () => void;
  refreshTasteProfileEvidence?: () => void;
  updateTasteProfileUi?: () => void;
  renderRecommendations?: () => void;
  renderWatchlist?: () => void;
  updateWatchlistControls?: (animeId: string) => void;
  getCurrentAnimeId?: () => string | null;
  scheduleAiringDashboard?: () => void;
  emitWatchlistUpdated?: (changedIds: string[]) => void;
  renderContinueWatching?: () => void;
  announce?: (message: string) => void;
  isWatchlistPageRenderer?: () => boolean;
  isSettingsFocused?: () => boolean;
  getLogger?: () => { warn?: (message: string, context?: Record<string, unknown>) => void } | null;
}

export interface PersonalDataCoordinatorOptions {
  storage?: PreferencesStorageAdapter;
  getStorage?: () => PreferencesStorageAdapter;
  watchlistStorageKey?: string;
  tasteProfileStorageKey?: string;
  getTasteProfileStore: () => {
    load(): unknown;
    exportData(entries: unknown[]): unknown;
    commitProfile?(profile: unknown): boolean;
    getPersistedRaw?(): string | null;
    restorePersistedRaw?(raw: string | null): boolean;
  };
  getWatchlistLifecycle: () => {
    load(): unknown;
    getEntries(): Array<{ id: string }>;
    commitEntries?(entries: unknown[]): boolean;
    getPersistedRaw?(): string | null;
    restorePersistedRaw?(raw: string | null): boolean;
  };
  viewingPreferences?: ViewingPreferencesStore;
  downloadJsonFile?: (filename: string, contents: string) => void;
  now?: () => number;
  host?: PersonalDataHost;
}

const defaultDownloadJsonFile = (filename: string, contents: string) => {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([contents], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
};

const getRestoreFailureMessage = (reason: string | undefined): string => {
  if (reason === 'unsupported_version') {
    return 'Restore failed. This Rekonime export version is not supported.';
  }
  if (reason === 'storage_failure') {
    return 'Restore failed. Your existing personal data was kept.';
  }
  if (reason === 'rollback_failure') {
    return 'Restore failed and the previous Watchlist could not be restored.';
  }
  return 'Restore failed. Use a compatible Rekonime JSON export.';
};

export const createPersonalDataCoordinator = ({
  storage = CacheManager,
  getStorage,
  watchlistStorageKey = WATCHLIST_STORAGE_KEY,
  tasteProfileStorageKey = TASTE_PROFILE_STORAGE_KEY,
  getTasteProfileStore,
  getWatchlistLifecycle,
  viewingPreferences = createViewingPreferences({ storage }),
  downloadJsonFile = defaultDownloadJsonFile,
  now = () => Date.now(),
  host = {}
}: PersonalDataCoordinatorOptions) => {
  const resolveStorage = () => (typeof getStorage === 'function' ? getStorage() : storage);

  const notifyWatchlistEffects = ({ emitEvent = false }: { emitEvent?: boolean } = {}) => {
    const isDedicatedWatchlist = Boolean(host.isWatchlistPageRenderer?.());
    if (!isDedicatedWatchlist) {
      host.renderWatchlist?.();
      host.scheduleAiringDashboard?.();
    }
    const currentAnimeId = host.getCurrentAnimeId?.();
    if (currentAnimeId) {
      host.updateWatchlistControls?.(currentAnimeId);
    }
    if (emitEvent) {
      const changedIds = getWatchlistLifecycle().getEntries().map((entry) => entry.id);
      host.emitWatchlistUpdated?.(changedIds);
    }
    host.renderContinueWatching?.();
  };

  const exportBackup = () => {
    const lifecycle = getWatchlistLifecycle();
    if (host.isWatchlistPageRenderer?.()) {
      host.reloadWatchlist ? host.reloadWatchlist() : lifecycle.load();
    }
    const payload = getTasteProfileStore().exportData(lifecycle.getEntries());
    const dateStamp = new Date(now()).toISOString().slice(0, 10);
    downloadJsonFile(`rekonime-personal-data-${dateStamp}.json`, JSON.stringify(payload, null, 2));
    viewingPreferences.recordBackupExport();
    host.announce?.('Personal data export started.');
    return payload;
  };

  const restoreFromFile = async (file: File | Blob | { size?: number; text?: () => Promise<string> } | null | undefined) => {
    if (!file) return null;
    try {
      const text = await readImportText(file as File);
      const payload: unknown = JSON.parse(text);
      const result = restorePersonalData(payload, {
        tasteProfileStore: getTasteProfileStore() as never,
        watchlistLifecycle: getWatchlistLifecycle() as never,
        storage: resolveStorage() as never
      });
      if (!result.ok) {
        host.announce?.(getRestoreFailureMessage(result.reason));
        return result;
      }
      host.updateTasteProfileUi?.();
      host.renderRecommendations?.();
      if (result.mode === 'full') {
        const isDedicatedWatchlist = Boolean(host.isWatchlistPageRenderer?.());
        if (isDedicatedWatchlist) {
          host.renderWatchlist?.();
        }
        notifyWatchlistEffects({ emitEvent: true });
      }
      host.announce?.('Personal data restored.');
      return result;
    } catch (error) {
      host.announce?.(
        error instanceof Error && error.message.startsWith('This file is too large.')
          ? error.message
          : 'Restore failed. Use a Rekonime JSON export.'
      );
      return { ok: false as const, reason: 'invalid_file' as const };
    }
  };

  const handleExternalStorageChange = (event: { key?: string | null } | null | undefined): boolean => {
    const key = event?.key ?? null;
    const watchlistChanged = key === null || key === watchlistStorageKey;
    const tasteChanged = key === null || key === tasteProfileStorageKey;
    if (!watchlistChanged && !tasteChanged) return false;
    try {
      if (watchlistChanged) {
        if (host.reloadWatchlist) {
          host.reloadWatchlist();
        } else {
          getWatchlistLifecycle().load();
        }
      }
      if (tasteChanged) {
        getTasteProfileStore().load();
      }
      host.refreshTasteProfileEvidence?.();
      if (!host.isSettingsFocused?.()) {
        host.updateTasteProfileUi?.();
      }
      host.renderRecommendations?.();
      if (watchlistChanged) {
        notifyWatchlistEffects({ emitEvent: false });
      }
      return true;
    } catch (error) {
      host.getLogger?.()?.warn?.('Failed to apply personal data changed in another tab', { error });
      return false;
    }
  };

  return {
    exportBackup,
    restoreFromFile,
    handleExternalStorageChange
  };
};
