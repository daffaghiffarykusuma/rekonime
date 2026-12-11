import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from '../helpers/dom.js';
import { createWatchlistPage } from '../../src/features/watchlist/watchlist-page.ts';
import { WATCHLIST_STORAGE_KEY } from '../../src/features/watchlist/watchlist-state.js';
import { createImageProxyRuntime } from '../../src/shared/runtime/image-proxy-runtime.ts';

const WATCHLIST_MARKUP = `
  <button id="settings-toggle" type="button">Settings</button>
  <section id="airing-dashboard-section"><div id="airing-dashboard-grid"></div></section>
  <section id="watchlist-section">
    <div id="watchlist-filter-chips"></div>
    <div id="watchlist-grid"></div>
    <div id="watchlist-empty"></div>
  </section>
`;

const saveEntries = (entries) => {
  localStorage.setItem(WATCHLIST_STORAGE_KEY, JSON.stringify({
    version: 1,
    entries
  }));
};

test('Watchlist Page renders empty state and schedules empty Airing Schedule update', () => {
  setupDom(WATCHLIST_MARKUP);
  const dashboardCalls = [];
  const page = createWatchlistPage({
    airingDashboardAdapter: {
      scheduleUpdate: (entries, items, options) => dashboardCalls.push({ entries, items, options })
    },
    showToast: () => {}
  });

  assert.equal(page.mount(), true);
  assert.equal(document.getElementById('watchlist-section').classList.contains('is-empty'), true);
  assert.equal(document.getElementById('watchlist-grid').dataset.renderer, 'watchlist-page');
  assert.equal(document.getElementById('watchlist-section').nextElementSibling.id, 'airing-dashboard-section');
  assert.deepEqual(dashboardCalls, [{ entries: [], items: [], options: { timeout: 1200 } }]);
  page.destroy();
});

test('Watchlist Page renders cards, unified episode totals, next-step labels, and filters', () => {
  setupDom(WATCHLIST_MARKUP);
  saveEntries([
    {
      id: 'show-watching',
      status: 'watching',
      progress: 4,
      loved: false,
      updatedAt: 200,
      snapshot: {
        id: 'show-watching',
        title: 'Watching Show',
        titleEnglish: 'Watching Show EN',
        year: 2025,
        studio: 'Studio A',
        cover: 'https://cdn.myanimelist.net/images/anime/1/1l.jpg',
        stats: { episodeCount: 12 }
      }
    },
    {
      id: 'show-ready',
      status: 'watching',
      progress: 12,
      loved: false,
      updatedAt: 150,
      snapshot: {
        id: 'show-ready',
        title: 'Ready Show',
        year: 2024,
        studio: 'Studio B',
        stats: { episodeCount: 12 }
      }
    },
    {
      id: 'show-planned',
      status: 'planned',
      progress: 0,
      loved: false,
      updatedAt: 100,
      snapshot: {
        id: 'show-planned',
        title: 'Planned Show',
        year: 2026,
        studio: 'Studio C',
        stats: { episodeCount: 24 }
      }
    }
  ]);

  const dashboardCalls = [];
  const page = createWatchlistPage({
    airingDashboardAdapter: {
      scheduleUpdate: (entries, items, options) => dashboardCalls.push({ entries, items, options })
    },
    showToast: () => {}
  });

  page.mount();
  const cards = [...document.querySelectorAll('#watchlist-grid .anime-card')];
  assert.equal(cards.length, 3);
  assert.equal(cards[0].dataset.episodeCount, '12');
  assert.equal(cards[0].querySelector('.watchlist-next-action').textContent, 'Continue from episode 5');
  assert.equal(cards[1].querySelector('.watchlist-next-action').textContent, 'Ready to mark finished');
  assert.equal(cards[2].querySelector('.watchlist-next-action'), null);
  assert.equal(dashboardCalls.length, 1);
  assert.equal(dashboardCalls[0].entries.length, 3);

  document.querySelector('[data-filter="planned"]').click();
  assert.equal(page.getFilter(), 'planned');
  assert.equal(document.querySelectorAll('#watchlist-grid .anime-card').length, 1);
  assert.equal(document.querySelector('#watchlist-grid .anime-card').dataset.animeId, 'show-planned');
  page.destroy();
});

test('Watchlist Page executes transitions, restores focus on Start watching, and suppresses self-update double renders', () => {
  setupDom(WATCHLIST_MARKUP);
  saveEntries([
    {
      id: 'show-1',
      status: 'planned',
      progress: 0,
      loved: false,
      updatedAt: 100,
      snapshot: { id: 'show-1', title: 'Planned Show', stats: { episodeCount: 12 } }
    }
  ]);

  let dashboardUpdates = 0;
  const toasts = [];
  const page = createWatchlistPage({
    airingDashboardAdapter: {
      scheduleUpdate: () => { dashboardUpdates += 1; }
    },
    showToast: (message) => toasts.push(message)
  });

  page.mount();
  assert.equal(dashboardUpdates, 1);

  // Start watching moves Planned -> Watching, re-renders once (not twice from its own custom event), and moves focus.
  const startBtn = document.querySelector('[data-action="watch-start"]');
  startBtn.click();
  assert.equal(dashboardUpdates, 2);
  assert.equal(document.activeElement.dataset.action, 'watch-progress');
  assert.equal(document.querySelector('.watchlist-next-action').textContent, 'Start with episode 1');

  // Increment progress updates the persisted entry and controls without losing the episode total.
  document.querySelector('[data-action="watch-progress-inc"]').click();
  const persistedAfterInc = JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY));
  assert.equal(persistedAfterInc.entries[0].progress, 1);
  assert.equal(document.querySelector('.watchlist-controls-input').value, '1');

  // Toggle loved flips persisted affinity.
  document.querySelector('[data-action="watch-loved"]').click();
  const persistedAfterLove = JSON.parse(localStorage.getItem(WATCHLIST_STORAGE_KEY));
  assert.equal(persistedAfterLove.entries[0].loved, true);
  assert.equal(toasts.length > 0, true);
  page.destroy();
});

test('Watchlist Page re-renders on external sync events, applies image fallback, and opens detail via lazy App', async () => {
  setupDom(WATCHLIST_MARKUP);
  saveEntries([
    {
      id: 'show-1',
      status: 'watching',
      progress: 2,
      loved: false,
      updatedAt: 100,
      snapshot: {
        id: 'show-1',
        title: 'Synced Show',
        cover: 'https://cdn.myanimelist.net/images/anime/1/1l.jpg',
        stats: { episodeCount: 12 }
      }
    }
  ]);

  const opened = [];
  const dashboardCalls = [];
  const imageProxyRuntime = createImageProxyRuntime({ waitForLoad: false });
  imageProxyRuntime.storeStatus(true);

  const page = createWatchlistPage({
    imageProxyRuntime,
    airingDashboardAdapter: {
      scheduleUpdate: (_entries, _items, options) => dashboardCalls.push(options)
    },
    loadFullApp: async () => ({
      showAnimeDetail: (id) => opened.push(id),
      toggleSettingsModal: () => {},
      ensureSettingsRendered: () => {},
      getRuntimeCapabilities: () => ({ setModalVisibility: () => {} }),
      exportPersonalData: () => {},
      restorePersonalDataFile: () => {},
      loadWatchlist: () => {},
      refreshTasteProfileEvidence: () => {},
      updateTasteProfileUi: () => {}
    }),
    showToast: () => {}
  });

  page.mount();

  // Image error triggers proxy fallback and marks proxy unhealthy.
  const img = document.querySelector('#watchlist-grid img.card-cover');
  img.dispatchEvent(new window.Event('error'));
  assert.equal(imageProxyRuntime.getStatus(), false);
  assert.equal(img.src, 'https://cdn.myanimelist.net/images/anime/1/1l.jpg');

  // Clicking title opens detail modal through lazy App loader.
  document.querySelector('.card-title-button').click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(opened, ['show-1']);

  // External storage event from another tab re-renders latest persisted state.
  saveEntries([
    {
      id: 'show-2',
      status: 'completed',
      progress: 12,
      loved: true,
      updatedAt: 200,
      snapshot: { id: 'show-2', title: 'Other Tab Show', stats: { episodeCount: 12 } }
    }
  ]);
  window.dispatchEvent(new window.StorageEvent('storage', { key: WATCHLIST_STORAGE_KEY }));
  assert.equal(document.querySelector('#watchlist-grid .anime-card').dataset.animeId, 'show-2');

  // External custom event with import summary triggers cacheOnly Airing Schedule refresh.
  window.dispatchEvent(new window.CustomEvent('rekonime:watchlist-updated', { detail: { summary: { added: 1 } } }));
  assert.equal(dashboardCalls.at(-1).cacheOnly, true);
  page.destroy();
});
