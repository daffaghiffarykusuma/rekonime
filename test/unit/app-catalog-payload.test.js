import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../../src/app/app.ts';
import { setupDom } from '../helpers/dom.js';

test('App Shell applies Catalog Payload state and browser effects', async () => {
  setupDom('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/?genre=Action'
  });
  const calls = [];
  const app = Object.assign(Object.create(App), {
    browseView: {
      invalidateSortCache: () => calls.push(['invalidateSortCache']),
      getActiveFilters: () => ({}),
      setActiveFilters: () => {}
    },
    gridDomCache: new Map([['stale', {}]]),
    detailExperience: { invalidate: () => calls.push(['invalidateDetails']) },
    visibleCardIds: new Set(['stale']),
    deferFilterUiUsed: false,
    filterPanelRendered: false,
    filterPanelOpen: false,
    urlFiltersApplied: false,
    isCatalogPage: () => true,
    shouldEnableLowMotionMode: () => false,
    runtimeCapabilities: {
      cancelIdleTask: (handle) => calls.push(['cancelIdleTask', handle])
    },
    markCatalogFresh: () => calls.push(['markCatalogFresh']),
    refreshWatchlistSnapshotsFromCatalog: (options) => calls.push(['refreshWatchlistSnapshots', options]),
    refreshTasteProfileEvidence: () => calls.push(['refreshTasteProfileEvidence']),
    scheduleAiringDashboardRender: (options) => calls.push(['scheduleAiringDashboard', options]),
    extractFilterOptions: () => calls.push(['extractFilterOptions']),
    setActiveFiltersFromUrl: () => calls.push(['setActiveFiltersFromUrl']),
    updateUrlForFilters: (options) => calls.push(['updateUrlForFilters', options]),
    updateSortOptions: () => calls.push(['updateSortOptions']),
    scheduleFilterPanelRender: () => calls.push(['scheduleFilterPanelRender']),
    renderQuickFilters: () => calls.push(['renderQuickFilters']),
    applyFilters: (options) => calls.push(['applyFilters', options])
  });

  const state = await app.applyCatalogPayload({
    scoreProfile: { p35: 3, p50: 4, p65: 5 },
    anime: [{ id: 'show-1', title: 'Show 1' }]
  }, { isFull: true, preserveFilters: false });

  assert.equal(state.catalogStatus, 'full');
  assert.equal(app.animeData[0].id, 'show-1');
  assert.equal(app.gridDomCache.size, 0);
  assert.equal(calls.filter(([name]) => name === 'invalidateDetails').length, 1);
  assert.equal(document.documentElement.dataset.catalogStatus, 'full');
  assert.deepEqual(calls.find(([name]) => name === 'refreshWatchlistSnapshots'), ['refreshWatchlistSnapshots', { persist: true }]);
  assert.deepEqual(calls.find(([name]) => name === 'scheduleAiringDashboard'), ['scheduleAiringDashboard', { timeout: 3500 }]);
  assert.deepEqual(calls.find(([name]) => name === 'applyFilters'), ['applyFilters', { syncUrl: false, updateMeta: false }]);
  assert.deepEqual(calls.find(([name]) => name === 'updateUrlForFilters'), ['updateUrlForFilters', { replace: true }]);
  assert.deepEqual(calls.map(([name]) => name), [
    'invalidateSortCache',
    'invalidateDetails',
    'markCatalogFresh',
    'refreshWatchlistSnapshots',
    'refreshTasteProfileEvidence',
    'scheduleAiringDashboard',
    'extractFilterOptions',
    'setActiveFiltersFromUrl',
    'updateUrlForFilters',
    'updateSortOptions',
    'scheduleFilterPanelRender',
    'renderQuickFilters',
    'applyFilters'
  ]);
});

test('App applies one invalidation policy to catalog replacement and enrichment', () => {
  const invalidated = [];
  const snapshotRefreshes = [];
  let sortInvalidations = 0;
  const app = Object.assign(Object.create(App), {
    browseView: { invalidateSortCache: () => { sortInvalidations += 1; } },
    gridDomCache: new Map([['one', {}], ['two', {}]]),
    visibleCardIds: new Set(['one', 'two']),
    detailExperience: { invalidate: (id) => invalidated.push(id ?? 'all') },
    refreshWatchlistSnapshotsFromCatalog: (options) => snapshotRefreshes.push(options)
  });

  app.handleCatalogChange({ reason: 'enriched', ids: ['one'] });

  assert.equal(sortInvalidations, 1);
  assert.deepEqual([...app.gridDomCache.keys()], ['one', 'two']);
  assert.deepEqual([...app.visibleCardIds], ['one', 'two']);
  assert.deepEqual(invalidated, ['one']);
  assert.deepEqual(snapshotRefreshes, [{ persist: true }]);

  app.handleCatalogChange({ reason: 'replaced' });

  assert.equal(sortInvalidations, 2);
  assert.equal(app.gridDomCache.size, 0);
  assert.equal(app.visibleCardIds.size, 0);
  assert.deepEqual(invalidated, ['one', 'all']);
  assert.equal(snapshotRefreshes.length, 1);
});
