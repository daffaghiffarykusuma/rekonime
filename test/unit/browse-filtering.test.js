import test from 'node:test';
import assert from 'node:assert/strict';
import { BrowseFiltering, createBrowseViewFiltering } from '../../src/features/discovery/browse-filtering.ts';
import { normalizeAnimeData } from '../../src/features/catalog/catalog-payload.ts';
import { setupDom } from '../helpers/dom.js';

test('Browse View Filtering parses and canonicalizes URL filters', () => {
  const filters = BrowseFiltering.getFiltersFromUrl(
    'https://example.test/?genre=action,Drama&theme=Fantasy&year=2024&genre=ACTION',
    {
      filterOptions: {
        ...BrowseFiltering.getDefaultFilterOptions(),
        genres: ['Action', 'Drama'],
        themes: ['Fantasy'],
        year: ['2024']
      }
    }
  );

  assert.deepEqual(filters.genres, ['Action', 'Drama']);
  assert.deepEqual(filters.themes, ['Fantasy']);
  assert.deepEqual(filters.year, ['2024']);
});

test('Browse View Filtering extracts sorted facet options from catalog entries', () => {
  const options = BrowseFiltering.extractFilterOptions([
    {
      id: 'a',
      season: 'Spring',
      year: 2024,
      studio: ['Studio B', 'Studio A'],
      source: 'Manga',
      genres: ['Drama'],
      themes: ['School'],
      demographic: 'Shounen'
    },
    {
      id: 'b',
      season: 'Fall',
      year: 2025,
      studio: 'Studio C',
      source: 'Original',
      genres: ['Action'],
      themes: ['Fantasy']
    }
  ]);

  assert.deepEqual(options.seasonYear, ['Fall 2025', 'Spring 2024']);
  assert.deepEqual(options.year, [2025, 2024]);
  assert.deepEqual(options.studio, ['Studio A', 'Studio B', 'Studio C']);
  assert.deepEqual(options.genres, ['Action', 'Drama']);
});

test('Browse View Filtering applies facet and search filters through one interface', () => {
  const animeData = [
    { id: 'a', title: 'Action School', season: 'Spring', year: 2024, studio: 'Studio A', source: 'Manga', genres: ['Action'], themes: ['School'], demographic: 'Shounen' },
    { id: 'b', title: 'Action Space', season: 'Spring', year: 2024, studio: 'Studio A', source: 'Manga', genres: ['Action'], themes: ['Space'], demographic: 'Shounen' },
    { id: 'c', title: 'Drama School', season: 'Winter', year: 2023, studio: 'Studio B', source: 'Novel', genres: ['Drama'], themes: ['School'], demographic: 'Josei' }
  ];

  const result = BrowseFiltering.applyFilters({
    animeData,
    activeFilters: {
      ...BrowseFiltering.getDefaultActiveFilters(),
      genres: ['Action'],
      themes: ['School']
    },
    searchQuery: 'school'
  });

  assert.deepEqual(result.filteredData.map(item => item.id), ['a']);
  assert.equal(result.lastAppliedSearchQuery, 'school');
});

test('Browse View Filtering owns ranked search matching and metadata inputs', () => {
  const animeData = [
    { id: 'a', title: 'Blue Lock', genres: ['Sports'] },
    { id: 'b', title: 'Blue Period', themes: ['Visual Arts'] },
    { id: 'c', title: 'Lockdown Drama', genres: ['Drama'] }
  ];

  assert.deepEqual(
    BrowseFiltering.findSearchMatches({ animeData, query: 'blue', limit: 2 }).map(item => item.id),
    ['a', 'b']
  );
  const indexed = normalizeAnimeData([{
    id: 'alias', title: 'Different title', searchText: 'blue comet',
    searchIndex: { variants: ['blue comet'], compactVariants: ['bluecomet'], tokenSet: new Set(['blue', 'comet']) }
  }]);
  assert.deepEqual(BrowseFiltering.findSearchMatches({ animeData: indexed, query: 'comet' }).map(item => item.id), ['alias']);
  assert.equal(indexed[0].searchText, 'blue comet');

  const meta = BrowseFiltering.buildFilterMeta({
    activeFilters: BrowseFiltering.getDefaultActiveFilters(),
    searchQuery: 'blue',
    siteName: 'Rekonime',
    defaultTitle: 'Rekonime',
    defaultDescription: 'Find anime.'
  });
  assert.equal(meta.title, 'Search: blue | Rekonime');
  assert.match(meta.description, /Anime filtered by Search: blue/);
});

test('Browse View Filtering builds active filter summary items', () => {
  const items = BrowseFiltering.buildActiveFilterItems({
    activeFilters: {
      ...BrowseFiltering.getDefaultActiveFilters(),
      genres: ['Action'],
      seasonYear: ['Spring 2024']
    },
    searchQuery: 'score'
  });

  assert.deepEqual(items.map(item => [item.type, item.value]), [
    ['search', 'score'],
    ['seasonYear', 'Spring 2024'],
    ['genres', 'Action']
  ]);
});

test('Stateful Browse View Filtering owns facets, seasonal single-select, search URL sync, and base URL stripping', () => {
  setupDom('<!doctype html><div id="catalog-section"></div>', { url: 'http://localhost/?genre=action&search=alpha' });
  const canonicals = [];
  const browse = createBrowseViewFiltering({
    setCanonicalUrl: (url) => canonicals.push(url)
  });

  const catalog = [
    { id: 'a1', title: 'Alpha Spring', season: 'Spring', year: 2026, genres: ['Action'], communityScore: 8.1, stats: { retentionScore: 80 } },
    { id: 'a2', title: 'Alpha Fall', season: 'Fall', year: 2026, genres: ['Action'], communityScore: 8.8, stats: { retentionScore: 90 } },
    { id: 'b1', title: 'Beta Drama', season: 'Spring', year: 2026, genres: ['Drama'], communityScore: 7.5, stats: { retentionScore: 70 } }
  ];

  browse.setCatalog(catalog);
  const synced = browse.syncFromUrl();
  assert.equal(synced.changed, true);
  assert.deepEqual(browse.getActiveFilters().genres, ['Action']);
  assert.equal(browse.getSearchQuery(), 'alpha');

  browse.apply();
  assert.deepEqual(browse.getFilteredData().map((item) => item.id), ['a1', 'a2']);

  // Single-select seasonal toggle replaces prior season instead of stacking.
  browse.toggleSeasonYear('Spring 2026');
  browse.apply();
  assert.deepEqual(browse.getFilteredData().map((item) => item.id), ['a1']);
  browse.toggleSeasonYear('Fall 2026');
  browse.apply();
  assert.deepEqual(browse.getFilteredData().map((item) => item.id), ['a2']);
  browse.toggleSeasonYear('Fall 2026');
  browse.apply();
  assert.deepEqual(browse.getFilteredData().map((item) => item.id), ['a1', 'a2']);

  // Search URL sync updates browser history and canonical link, and stripBrowseParamsFromUrl strips ?search= too.
  browse.syncSearchToUrl('beta', { replace: true });
  assert.equal(new URL(window.location.href).searchParams.get('search'), 'beta');
  assert.equal(canonicals.length > 0, true);

  const cleaned = BrowseFiltering.stripBrowseParamsFromUrl(new URL('http://localhost/?genre=Action&search=beta&keep=1'));
  assert.equal(cleaned.searchParams.get('genre'), null);
  assert.equal(cleaned.searchParams.get('search'), null);
  assert.equal(cleaned.searchParams.get('keep'), '1');
});

test('Stateful Browse View Filtering owns lazy partial-to-full sort cache, idle cancellation, and header search state', () => {
  const scheduled = [];
  const canceled = [];
  let nextHandle = 1;

  const browse = createBrowseViewFiltering({
    getLocationHref: () => 'http://localhost/',
    queueIdleTask: (callback) => {
      const id = nextHandle++;
      scheduled.push({ id, callback });
      return id;
    },
    cancelIdleTask: (id) => canceled.push(id)
  });

  browse.setCatalog([
    { id: 'unscored', title: 'Unscored', communityScore: null, stats: {} },
    { id: 'zero', title: 'Zero Score', communityScore: 0, stats: { retentionScore: 0 } },
    { id: 'top', title: 'Top Rated', communityScore: 9.2, stats: { retentionScore: 95 } },
    { id: 'mid', title: 'Mid Rated', communityScore: 7.4, stats: { retentionScore: 60 } }
  ]);
  browse.apply();
  browse.setSort('satisfaction');

  assert.deepEqual(browse.getSortOptions().map((o) => o.value), ['taste', 'retention', 'satisfaction']);

  // Partial sort schedules idle full sort; expanding requiredCount cancels idle task and upgrades synchronously.
  const firstTwo = browse.getSortedData({ requiredCount: 2 });
  assert.deepEqual(firstTwo.map((item) => item.id), ['top', 'mid']);
  assert.equal(scheduled.length, 1);

  const allFour = browse.getSortedData({ requiredCount: 4 });
  assert.deepEqual(allFour.map((item) => item.id), ['top', 'mid', 'zero', 'unscored']);
  assert.deepEqual(canceled, [1]);

  // Header search dropdown state tracks results and active index cleanly.
  const search = browse.updateHeaderSearch('rated');
  assert.equal(search.tooShort, false);
  assert.deepEqual(search.matches.map((item) => item.id), ['mid', 'top']);
  browse.getHeaderSearchState().activeIndex = 1;
  const preserved = browse.updateHeaderSearch('rated', { preserveActive: true });
  assert.equal(preserved.activeIndex, 1);
  browse.resetHeaderSearch();
  assert.equal(browse.getHeaderSearchState().activeIndex, -1);
});
