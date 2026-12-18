import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { BrowseFiltering, createBrowseViewFiltering } from '../../src/features/discovery/browse-filtering.ts';

// Property-based tests locking in historical bug fixes (97c129a, cfacaee) and
// formal invariants on filtering, sorting, search indexing, and URL round-trips.

const facetValueArb = fc.constantFrom(
  'Action', 'Drama', 'Comedy', 'Sci-Fi', 'Studio A, Inc.', 'MAPPA', 'Manga', 'Original', 'Shounen', 'Spring 2026', 'Fall 2025'
);

const filterMapArb = fc.record({
  seasonYear: fc.array(fc.constantFrom('Spring 2026', 'Fall 2025', 'Winter 2024'), { maxLength: 3 }),
  year: fc.array(fc.constantFrom('2026', '2025', '2024'), { maxLength: 3 }),
  studio: fc.array(fc.constantFrom('Studio A, Inc.', 'MAPPA', 'Kyoto Animation'), { maxLength: 3 }),
  source: fc.array(fc.constantFrom('Manga', 'Original', 'Light novel'), { maxLength: 2 }),
  genres: fc.array(fc.constantFrom('Action', 'Drama', 'Comedy'), { maxLength: 3 }),
  themes: fc.array(fc.constantFrom('School', 'Psychological', 'Mecha'), { maxLength: 3 }),
  demographic: fc.array(fc.constantFrom('Shounen', 'Seinen', 'Josei'), { maxLength: 2 })
});

const animeArb = fc.record({
  id: fc.string({ minLength: 1, maxLength: 12 }),
  title: fc.string({ minLength: 1, maxLength: 30 }),
  season: fc.constantFrom('Winter', 'Spring', 'Summer', 'Fall', 'constructor', 'Unknown'),
  year: fc.constantFrom(2024, 2025, 2026),
  studio: fc.oneof(fc.constantFrom('Studio A, Inc.', 'MAPPA', 'Kyoto Animation'), fc.array(fc.constantFrom('MAPPA', 'Wit'), { minLength: 1, maxLength: 2 })),
  source: fc.constantFrom('Manga', 'Original', 'Light novel'),
  genres: fc.subarray(['Action', 'Drama', 'Comedy']),
  themes: fc.subarray(['School', 'Psychological', 'Mecha']),
  demographic: fc.constantFrom('Shounen', 'Seinen', 'Josei'),
  communityScore: fc.option(fc.oneof(fc.constant(0), fc.double({ min: 0, max: 10, noNaN: true, noDefaultInfinity: true })), { nil: null }),
  stats: fc.record({
    retentionScore: fc.option(fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 100 })), { nil: null })
  })
});

test('property (97c129a): selectTopAnimeByMetric equals sortAnimeByMetric.slice(0, k) and ranks unscored strictly after 0', () => {
  fc.assert(fc.property(
    fc.uniqueArray(animeArb, { maxLength: 40, selector: (a) => a.id }),
    fc.constantFrom('retention', 'satisfaction', 'taste'),
    fc.integer({ min: 0, max: 50 }),
    (catalog, metric, limit) => {
      const scoreForTaste = (list: any[]) => list.map((anime, i) => ({ anime, tasteScore: (i % 5) - 2 }));
      const full = BrowseFiltering.sortAnimeByMetric(catalog as any, metric, { scoreForTaste });
      const top = BrowseFiltering.selectTopAnimeByMetric(catalog as any, metric, limit, { scoreForTaste });
      assert.deepEqual(top.map((a: any) => a.id), full.slice(0, limit).map((a: any) => a.id));

      if (metric !== 'taste') {
        const getVal = BrowseFiltering.getRankValueGetter(metric);
        let seenNull = false;
        for (const anime of full) {
          const v = getVal(anime);
          if (v === null) seenNull = true;
          else assert.equal(seenNull, false, 'scored title appeared after unscored title');
        }
      }
    }
  ), { numRuns: 300 });
});

test('property: areFiltersEqual is an equivalence relation (reflexive, symmetric, transitive) even with duplicates/case', () => {
  const dirtyTags = fc.array(fc.constantFrom('Action', 'action', 'DRAMA', 'Drama', 'Comedy'), { maxLength: 5 });
  const dirtyFilter = fc.record({
    seasonYear: fc.constant([]),
    year: fc.constant([]),
    studio: fc.constant([]),
    source: fc.constant([]),
    genres: dirtyTags,
    themes: dirtyTags,
    demographic: fc.constant([])
  });

  fc.assert(fc.property(dirtyFilter, dirtyFilter, dirtyFilter, (a, b, c) => {
    assert.equal(BrowseFiltering.areFiltersEqual(a, a), true, 'reflexivity');
    const ab = BrowseFiltering.areFiltersEqual(a, b);
    const ba = BrowseFiltering.areFiltersEqual(b, a);
    assert.equal(ab, ba, 'symmetry');
    if (ab && BrowseFiltering.areFiltersEqual(b, c)) {
      assert.equal(BrowseFiltering.areFiltersEqual(a, c), true, 'transitivity');
    }
  }), { numRuns: 400 });
});

test('property: URL filter serialization round-trips including comma-containing facet values', () => {
  const filterOptions = {
    seasonYear: ['Spring 2026', 'Fall 2025', 'Winter 2024'],
    year: [2026, 2025, 2024],
    studio: ['Studio A, Inc.', 'MAPPA', 'Kyoto Animation'],
    source: ['Manga', 'Original', 'Light novel'],
    genres: ['Action', 'Drama', 'Comedy'],
    themes: ['School', 'Psychological', 'Mecha'],
    demographic: ['Shounen', 'Seinen', 'Josei']
  };

  fc.assert(fc.property(filterMapArb, (filters) => {
    const url = new URL('https://rekonime.test/');
    BrowseFiltering.setFiltersOnUrl(url, filters, { filterOptions });
    const parsed = BrowseFiltering.getFiltersFromUrl(url.toString(), { filterOptions });
    assert.equal(BrowseFiltering.areFiltersEqual(filters, parsed), true, `round-trip failed for ${url.toString()}`);
  }), { numRuns: 300 });
});

test('property: applyFilters is idempotent, monotone on AND facets, and matches numeric/string years identically', () => {
  fc.assert(fc.property(
    fc.array(animeArb, { maxLength: 30 }),
    filterMapArb,
    fc.constantFrom('', 'a', 'act', 'mappa', 'studio a'),
    (catalog, activeFilters, searchQuery) => {
      const first = BrowseFiltering.applyFilters({ animeData: catalog as any, activeFilters, searchQuery });
      const second = BrowseFiltering.applyFilters({ animeData: first.filteredData as any, activeFilters, searchQuery });
      assert.deepEqual(second.filteredData, first.filteredData, 'idempotence violated');

      // Adding an extra genre (AND facet) must produce a subset.
      const stricter = { ...activeFilters, genres: [...activeFilters.genres, 'Action'] };
      const narrowed = BrowseFiltering.applyFilters({ animeData: catalog as any, activeFilters: stricter, searchQuery });
      const firstSet = new Set(first.filteredData);
      for (const item of narrowed.filteredData) {
        assert.ok(firstSet.has(item), 'AND monotonicity violated');
      }

      // extractFilterOptions handles prototype-named seasons without NaN crashes & numeric year matches.
      const extracted = BrowseFiltering.extractFilterOptions(catalog as any);
      assert.ok(Array.isArray(extracted.seasonYear));
      if (extracted.year.length > 0) {
        const numYear = extracted.year[0];
        const byNum = BrowseFiltering.applyFilters({ animeData: catalog as any, activeFilters: { ...BrowseFiltering.getDefaultActiveFilters(), year: [numYear] } }).filteredData;
        const byStr = BrowseFiltering.applyFilters({ animeData: catalog as any, activeFilters: { ...BrowseFiltering.getDefaultActiveFilters(), year: [String(numYear)] } }).filteredData;
        assert.deepEqual(byNum, byStr);
      }
    }
  ), { numRuns: 200 });
});

test('property: bigram-indexed filterBySearch is 100% equivalent to brute-force matchesSearch on large catalogs', () => {
  const bigCatalog = Array.from({ length: 250 }, (_, i) => ({
    id: `id-${i}`,
    title: i % 5 === 0 ? `Steins;Gate ${i}` : i % 3 === 0 ? `Frieren Beyond ${i}` : `Anime Title ${i}`,
    studio: i % 4 === 0 ? 'Madhouse' : 'Studio A, Inc.',
    genres: i % 2 === 0 ? ['Action', 'Sci-Fi'] : ['Drama'],
    themes: ['Psychological']
  }));

  fc.assert(fc.property(
    fc.oneof(
      fc.constantFrom('frieren', 'steins;gate', 'madhouse', 'a b', 'action scifi', 'studio a', 'st eins', 'xyz999', '99', '  '),
      fc.string({ minLength: 0, maxLength: 14 })
    ),
    (query) => {
      const fast = BrowseFiltering.filterBySearch(bigCatalog, query);
      const trimmed = String(query || '').trim();
      const expected = trimmed.length < 2
        ? bigCatalog
        : bigCatalog.filter((a) => BrowseFiltering.matchesSearch(a, BrowseFiltering.prepareSearchQuery(trimmed)));
      assert.deepEqual(fast.map((a: any) => a.id), expected.map((a) => a.id), `mismatch for query=${JSON.stringify(query)}`);
    }
  ), { numRuns: 150 });
});

test('property: 1-char search sync never leaves URL and session search state out of sync', () => {
  fc.assert(fc.property(fc.string({ maxLength: 6 }), (query) => {
    let href = 'https://rekonime.test/';
    const browse = createBrowseViewFiltering({
      getLocationHref: () => href,
      history: {
        state: {},
        replaceState: (_s: any, _t: any, next: string) => { href = next; },
        pushState: (_s: any, _t: any, next: string) => { href = next; }
      } as any
    });
    browse.syncSearchToUrl(query, { replace: true });
    const urlQuery = new URL(href).searchParams.get('search') || '';
    assert.equal(urlQuery, browse.getSearchQuery());
  }), { numRuns: 150 });
});
