import { IMAGE_PLACEHOLDER } from '../../shared/runtime/image-placeholder.js';
import { createImageProxyRuntime, type ImageProxyRuntime } from '../../shared/runtime/image-proxy-runtime.ts';
import { setHTML } from '../../shared/security/trusted-types.js';
import { feedbackToastOptions, showToast as defaultShowToast } from '../../shared/ui/toast.ts';
import { Logger } from '../../shared/services/logger.ts';
import { createWatchlistAiringDashboardAdapter } from './watchlist-airing-dashboard-adapter.ts';
import {
  WATCHLIST_STORAGE_KEY,
  buildWatchlistDisplayModel,
  createWatchlistLifecycle
} from './watchlist-state.js';
import { createWatchlistLifecycleRuntime } from './watchlist-lifecycle-runtime.ts';
import {
  createWatchlistControlsElement,
  getEpisodeCountFromCard,
  getEpisodeCountFromItem,
  getWatchingNextStepLabel,
  updateWatchlistControlsElement
} from './watchlist-entry-presentation.ts';

const WATCHLIST_FILTERS = [
  { key: 'all', label: 'All titles' },
  { key: 'planned', label: 'Want to watch' },
  { key: 'watching', label: 'Watching now' },
  { key: 'completed', label: 'Finished' },
  { key: 'dropped', label: 'Stopped' }
] as const;

const normalizeActionId = (value: unknown): string => String(value ?? '').trim();

export interface WatchlistPageAppAdapter {
  showAnimeDetail(animeId: string): unknown;
  toggleSettingsModal(): unknown;
  ensureSettingsRendered(): unknown;
  getRuntimeCapabilities(): {
    setModalVisibility(id: string, open: boolean, options?: Record<string, unknown>): unknown;
  };
  exportPersonalData(): unknown;
  restorePersonalDataFile(file: File): Promise<unknown> | unknown;
  loadWatchlist(): unknown;
  refreshTasteProfileEvidence(): unknown;
  updateTasteProfileUi(): unknown;
}

export interface WatchlistPageOptions {
  documentRef?: Document | null;
  windowRef?: Window | null;
  placeholderCover?: string;
  imageProxyRuntime?: ImageProxyRuntime;
  airingDashboardAdapter?: {
    scheduleUpdate(entries: unknown[], animeItems: unknown[], options?: Record<string, unknown>): unknown;
  };
  getLifecycle?: () => ReturnType<typeof createWatchlistLifecycle>;
  showToast?: typeof defaultShowToast;
  loadFullApp?: () => Promise<WatchlistPageAppAdapter>;
  getLoadedApp?: () => WatchlistPageAppAdapter | null;
  onExportBackup?: () => Promise<unknown> | unknown;
  onRestoreBackupFile?: (file: File) => Promise<unknown> | unknown;
}

export interface WatchlistPage {
  mount(): boolean;
  render(options?: { cacheOnly?: boolean }): boolean;
  setFilter(nextFilter: string): boolean;
  getFilter(): string;
  destroy(): void;
}

export const createWatchlistPage = ({
  documentRef = typeof document !== 'undefined' ? document : null,
  windowRef = typeof window !== 'undefined' ? window : null,
  placeholderCover = IMAGE_PLACEHOLDER,
  imageProxyRuntime = createImageProxyRuntime({ waitForLoad: false }),
  airingDashboardAdapter = createWatchlistAiringDashboardAdapter({ logger: Logger }),
  getLifecycle = () => createWatchlistLifecycle({ placeholderCover }),
  showToast = defaultShowToast,
  loadFullApp,
  getLoadedApp = () => null,
  onExportBackup,
  onRestoreBackupFile
}: WatchlistPageOptions = {}): WatchlistPage => {
  let currentFilter = 'all';
  let applyingOwnTransition = false;
  let mounted = false;
  const cleanupFns: Array<() => void> = [];

  const listen = (
    target: EventTarget | null | undefined,
    type: string,
    handler: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) => {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, handler, options);
    cleanupFns.push(() => target.removeEventListener(type, handler, options));
  };

  const findWatchlistCard = (animeId: string): HTMLElement | null => {
    if (!documentRef) return null;
    const cards = documentRef.querySelectorAll<HTMLElement>('#watchlist-grid .anime-card');
    return [...cards].find((card) => card.dataset.animeId === String(animeId)) || null;
  };

  const focusEntryControls = (animeId: string) => {
    const card = findWatchlistCard(animeId);
    const control = card?.querySelector<HTMLElement>('.watchlist-controls-progress:not(.is-hidden) .watchlist-controls-input')
      || card?.querySelector<HTMLElement>('.watchlist-controls-select');
    control?.focus?.();
  };

  // Host ports for the dedicated Watchlist page. The page has no Discovery Shortlist or
  // promoted Watching entry, and render schedules its own Airing Schedule update.
  const lifecycleRuntime = createWatchlistLifecycleRuntime({
    dashboardTimeout: null,
    getLifecycle,
    host: {
      updateControls: (animeId: string, entry: unknown) => {
        const card = findWatchlistCard(animeId);
        if (!card) return;
        updateWatchlistControlsElement(card, entry, {
          episodeCount: getEpisodeCountFromCard(card) as never
        });
      },
      renderWatchlist: () => {
        render();
      },
      emit: (name: string, payload: unknown) => {
        if (!windowRef) return;
        applyingOwnTransition = true;
        try {
          windowRef.dispatchEvent(new CustomEvent(name, { detail: payload }));
        } finally {
          applyingOwnTransition = false;
        }
      },
      // A "View watchlist" link is pointless on the Watchlist page itself; keep Undo.
      announce: (feedback: { message: string; action?: { href?: string; label: string; onClick?: () => void } | null }) => showToast(feedback.message, {
        ...feedbackToastOptions({
          ...feedback,
          action: feedback.action?.href === '/watchlist.html' ? null : feedback.action
        }),
        key: 'watchlist',
        type: 'success'
      }),
      announceFailure: (failure: { message: string }) => showToast(failure.message, {
        key: 'watchlist',
        type: 'error',
        duration: 10000
      }),
      // Taste Profile lives in the full App when loaded lazily on this page.
      refreshTasteProfile: () => {
        const app = getLoadedApp();
        if (!app) return;
        app.loadWatchlist();
        app.refreshTasteProfileEvidence();
      },
      updateTasteProfileUi: () => getLoadedApp()?.updateTasteProfileUi()
    },
    loadBeforeTransition: true,
    renderMode: null
  } as any);

  const getDisplayItemForEntry = (entry: unknown) => (
    buildWatchlistDisplayModel([entry], [], { placeholder: placeholderCover }).displayItems[0]
  );

  const renderFilters = (counts: Record<string, number>) => {
    const container = documentRef?.getElementById('watchlist-filter-chips');
    if (!container) return;

    setHTML(container, WATCHLIST_FILTERS.map((filter) => {
      const isActive = currentFilter === filter.key;
      const count = Number.isFinite(counts[filter.key]) ? counts[filter.key] : 0;
      return `
        <button class="watchlist-filter-chip ${isActive ? 'is-active' : ''}" type="button"
          data-filter="${filter.key}" role="tab" aria-selected="${isActive ? 'true' : 'false'}">
          <span class="chip-label">${filter.label}</span>
          <span class="chip-count">${count}</span>
        </button>
      `;
    }).join(''));
  };

  const buildCard = (item: Record<string, any>, index: number, watchEntry: Record<string, any> | undefined): HTMLElement => {
    const doc = documentRef as Document;
    const card = doc.createElement('div');
    card.className = 'anime-card';
    card.setAttribute('data-action', 'open-anime');
    card.setAttribute('data-anime-id', item.id);
    card.setAttribute('role', 'group');
    card.setAttribute('tabindex', '-1');
    card.setAttribute('aria-label', item.title);

    const media = doc.createElement('div');
    media.className = 'card-media';

    const img = doc.createElement('img');
    img.className = 'card-cover';
    imageProxyRuntime.applyImageToElement(img, {
      coverUrl: item.cover,
      sizeKey: 'card',
      placeholder: placeholderCover,
      alt: item.title,
      index,
      eagerCount: 2,
      priorityCount: 1
    });

    media.appendChild(img);
    card.appendChild(media);

    const body = doc.createElement('div');
    body.className = 'card-body';
    const title = doc.createElement('h2');
    title.className = 'card-title';
    const titleButton = doc.createElement('button');
    titleButton.type = 'button';
    titleButton.className = 'card-title-button';
    titleButton.dataset.action = 'open-anime';
    titleButton.dataset.animeId = item.id;
    titleButton.setAttribute('aria-label', `View details for ${item.title}`);
    titleButton.textContent = item.title;
    title.appendChild(titleButton);

    const meta = doc.createElement('div');
    meta.className = 'card-year';
    const year = item.year ? String(item.year) : 'Unknown';
    const studio = item.studio || 'Unknown';
    meta.textContent = `${year} • ${studio}`;

    body.appendChild(title);
    const englishTitle = typeof item.titleEnglish === 'string' ? item.titleEnglish.trim() : '';
    if (englishTitle && englishTitle.toLowerCase() !== String(item.title || '').trim().toLowerCase()) {
      const altTitle = doc.createElement('div');
      altTitle.className = 'card-alt-title';
      altTitle.textContent = englishTitle;
      body.appendChild(altTitle);
    }
    body.appendChild(meta);

    const episodeCount = getEpisodeCountFromItem(item);
    if (episodeCount) {
      card.dataset.episodeCount = String(episodeCount);
    }
    const nextStepLabel = getWatchingNextStepLabel(watchEntry, episodeCount);
    if (nextStepLabel) {
      const nextAction = doc.createElement('p');
      nextAction.className = 'watchlist-next-action';
      nextAction.textContent = nextStepLabel;
      body.appendChild(nextAction);
    }
    body.appendChild(createWatchlistControlsElement(item, watchEntry, { episodeCount }));

    card.appendChild(body);
    return card;
  };

  const render = ({ cacheOnly = false }: { cacheOnly?: boolean } = {}): boolean => {
    const section = documentRef?.getElementById('watchlist-section');
    const grid = documentRef?.getElementById('watchlist-grid');
    const empty = documentRef?.getElementById('watchlist-empty');
    if (!documentRef || !section || !grid || !empty) return false;

    const entries = lifecycleRuntime.prepareEntries({ buildFallbackSnapshot: getDisplayItemForEntry } as any);

    if (!entries.length) {
      section.classList.add('is-empty');
      grid.replaceChildren();
      airingDashboardAdapter.scheduleUpdate([], [], { timeout: 1200, ...(cacheOnly ? { cacheOnly: true } : {}) });
      return true;
    }

    section.classList.remove('is-empty');
    const model = buildWatchlistDisplayModel(entries, [], {
      statusFilter: currentFilter,
      placeholder: placeholderCover
    });
    renderFilters(model.counts);
    airingDashboardAdapter.scheduleUpdate(entries, model.allDisplayItems, { timeout: 1800, ...(cacheOnly ? { cacheOnly: true } : {}) });

    const fragment = documentRef.createDocumentFragment();
    model.visibleEntries.forEach((entry: Record<string, any>, index: number) => {
      const item = model.displayItems[index];
      fragment.appendChild(buildCard(item, index, entry));
    });
    grid.replaceChildren(fragment);
    return true;
  };

  const setFilter = (next: string): boolean => {
    const normalized = String(next || '').trim();
    if (!normalized || normalized === currentFilter) return false;
    currentFilter = normalized;
    render();
    return true;
  };

  const resolveCardTarget = (target: HTMLElement, actionElement: HTMLElement) => {
    const card = target.closest<HTMLElement>('.anime-card');
    if (!card) return null;
    const animeId = normalizeActionId(actionElement.dataset.animeId || card.dataset.animeId);
    if (!animeId) return null;
    return { animeId, options: { episodeCount: getEpisodeCountFromCard(card) } };
  };

  const asElement = (target: EventTarget | null): HTMLElement | null => {
    if (!target || typeof (target as { closest?: unknown }).closest !== 'function') return null;
    return target as HTMLElement;
  };

  const handleWatchlistChange = (target: EventTarget | null): boolean => {
    const element = asElement(target);
    if (!element || !element.dataset?.action) return false;
    const action = element.dataset.action;
    const resolved = resolveCardTarget(element, element);
    if (!resolved) return true;
    const value = (element as HTMLInputElement | HTMLSelectElement).value;
    if (action === 'watch-status') {
      lifecycleRuntime.setStatus(resolved.animeId, value, resolved.options);
      return true;
    }
    if (action === 'watch-progress') {
      lifecycleRuntime.setProgress(resolved.animeId, value, resolved.options);
      return true;
    }
    return false;
  };

  const handleWatchlistClick = (target: EventTarget | null): boolean => {
    const element = asElement(target);
    if (!element) return false;
    const controls = element.closest('.watchlist-controls');
    if (!controls) return false;
    const actionEl = element.closest<HTMLElement>('[data-action]');
    const action = actionEl?.dataset?.action;
    if (!actionEl || !action) return true;

    const resolved = resolveCardTarget(element, actionEl);
    if (!resolved) return true;

    if (action === 'watch-progress-inc') {
      lifecycleRuntime.adjustProgress(resolved.animeId, 1, resolved.options);
    } else if (action === 'watch-progress-dec') {
      lifecycleRuntime.adjustProgress(resolved.animeId, -1, resolved.options);
    } else if (action === 'watch-start') {
      lifecycleRuntime.setStatus(resolved.animeId, 'watching', resolved.options);
      // Status changes re-render the list and drop the pressed button; keep keyboard focus on the same title.
      focusEntryControls(resolved.animeId);
    } else if (action === 'watch-loved') {
      lifecycleRuntime.toggleLoved(resolved.animeId);
    }
    return true;
  };

  const openDetailForTarget = async (target: EventTarget | null): Promise<boolean> => {
    const element = asElement(target);
    if (!element) return false;
    const card = element.closest<HTMLElement>('.anime-card, .airing-card');
    if (!card) return false;
    const animeId = normalizeActionId(card.dataset.animeId);
    if (!animeId || !loadFullApp) return true;
    const app = await loadFullApp();
    app.showAnimeDetail(animeId);
    return true;
  };

  const attachCardHandlers = (grid: HTMLElement | null, { includeControls = false } = {}) => {
    if (!grid) return;

    listen(grid, 'click', async (event) => {
      if (includeControls && handleWatchlistClick(event.target)) return;
      await openDetailForTarget(event.target);
    });

    if (includeControls) {
      listen(grid, 'change', (event) => {
        handleWatchlistChange(event.target);
      });
    }

    listen(grid, 'keydown', async (event) => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.key !== 'Enter' && keyEvent.key !== ' ') return;
      const target = asElement(keyEvent.target);
      if (!target) return;
      if (target.matches('input, select, textarea, button') || target.closest('.watchlist-controls')) return;
      const card = target.closest<HTMLElement>('.anime-card, .airing-card');
      if (!card) return;
      keyEvent.preventDefault();
      if (!loadFullApp) return;
      const app = await loadFullApp();
      app.showAnimeDetail(normalizeActionId(card.dataset.animeId));
    });

    listen(grid, 'error', (event) => {
      imageProxyRuntime.handleImageError(event.target as HTMLImageElement | null);
    }, true);
  };

  const mount = (): boolean => {
    if (!documentRef) return false;
    if (mounted) return render();
    mounted = true;

    for (const id of ['watchlist-grid', 'airing-dashboard-grid']) {
      const grid = documentRef.getElementById(id);
      if (grid) grid.dataset.renderer = 'watchlist-page';
    }
    const watchlistSection = documentRef.getElementById('watchlist-section');
    const airingSection = documentRef.getElementById('airing-dashboard-section');
    if (watchlistSection && airingSection && watchlistSection.nextElementSibling !== airingSection) {
      watchlistSection.after(airingSection);
    }

    const rendered = render();

    attachCardHandlers(documentRef.getElementById('watchlist-grid'), { includeControls: true });
    attachCardHandlers(documentRef.getElementById('airing-dashboard-grid'));

    const chips = documentRef.getElementById('watchlist-filter-chips');
    listen(chips, 'click', (event) => {
      const target = asElement(event.target);
      const button = target?.closest<HTMLElement>('[data-filter]');
      if (!button) return;
      setFilter(button.dataset.filter || '');
    });

    listen(documentRef.getElementById('settings-toggle'), 'click', async () => {
      if (!loadFullApp) return;
      const app = await loadFullApp();
      app.toggleSettingsModal();
    });

    const openImport = async () => {
      if (!loadFullApp) return;
      const app = await loadFullApp();
      app.ensureSettingsRendered();
      app.getRuntimeCapabilities().setModalVisibility('settings-modal', true, {
        initialFocusSelector: '#mal-watchlist-import-file'
      });
      documentRef.getElementById('mal-watchlist-import-file')?.scrollIntoView({ block: 'center' });
    };
    listen(documentRef.getElementById('mal-import-toggle'), 'click', openImport);
    listen(documentRef.getElementById('watchlist-mal-import-toggle'), 'click', openImport);

    listen(documentRef.getElementById('watchlist-export-backup'), 'click', async () => {
      if (onExportBackup) {
        await onExportBackup();
        return;
      }
      if (!loadFullApp) return;
      const app = await loadFullApp();
      app.exportPersonalData();
    });

    listen(documentRef.getElementById('watchlist-restore-backup'), 'click', () => {
      documentRef.getElementById('watchlist-backup-file')?.click();
    });

    listen(documentRef.getElementById('watchlist-backup-file'), 'change', async (event) => {
      const input = event.target as HTMLInputElement | null;
      const file = input?.files?.[0];
      if (input) input.value = '';
      if (!file) return;
      if (onRestoreBackupFile) {
        await onRestoreBackupFile(file);
        return;
      }
      if (!loadFullApp) return;
      const app = await loadFullApp();
      await app.restorePersonalDataFile(file);
    });

    if (windowRef) {
      listen(windowRef, 'rekonime:watchlist-updated', (event) => {
        if (applyingOwnTransition) return;
        const detail = (event as CustomEvent).detail as { summary?: unknown } | undefined;
        render({ cacheOnly: Boolean(detail?.summary) });
      });
      // Another tab saved Watchlist changes; render the newer persisted entries.
      listen(windowRef, 'storage', (event) => {
        const storageEvent = event as StorageEvent;
        if (storageEvent.key !== null && storageEvent.key !== WATCHLIST_STORAGE_KEY) return;
        render();
      });
    }

    return rendered;
  };

  const destroy = () => {
    while (cleanupFns.length) {
      const fn = cleanupFns.pop();
      fn?.();
    }
    mounted = false;
  };

  return {
    mount,
    render,
    setFilter,
    getFilter: () => currentFilter,
    destroy
  };
};
