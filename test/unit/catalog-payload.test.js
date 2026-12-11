import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CatalogPayload,
  normalizeAnimeData,
  prepareCatalogPayloadState
} from '../../src/features/catalog/catalog-payload.ts';

test('CatalogPayload normalizes nested metadata into render-ready anime data', () => {
  const [anime] = normalizeAnimeData([
    {
      id: 'legacy-id',
      title: 'Fallback Title',
      metadata: {
        id: 'anime-1',
        title: 'Main Title',
        title_english: 'English Title',
        genres: [' Action ', 'action', 'undefined', 'Drama'],
        themes: ['School'],
        score: '8.5',
        episodes_count: '12',
        trailer: { youtubeId: 'abc123' },
        synopsis: 'A synopsis.'
      },
      episodes: [{ episode: 1 }, { episode: 7 }]
    }
  ]);

  assert.equal(anime.id, 'anime-1');
  assert.equal(anime.title, 'Main Title');
  assert.deepEqual(anime.genres, ['Action', 'Drama']);
  assert.deepEqual(anime.themes, ['School']);
  assert.equal(anime.communityScore, 8.5);
  assert.equal(anime.episodeCount, 12);
  assert.equal(anime.searchIndex.variants.includes('main title'), true);
  assert.equal(anime.searchText.includes('englishtitle'), true);
});

test('CatalogPayload prepares application state for a full payload', () => {
  const defaultActiveFilters = {
    seasonYear: ['Spring 2026'],
    year: [],
    studio: [],
    source: [],
    genres: ['Action'],
    themes: [],
    demographic: []
  };
  const state = prepareCatalogPayloadState(
    {
      scoreProfile: { p35: 3.1, p50: 4.2, p65: 5.3 },
      anime: [{ id: 'full-entry', title: 'Full Entry' }]
    },
    {
      isFull: true,
      preserveFilters: false,
      defaultActiveFilters
    }
  );

  assert.equal(state.isFullDataLoaded, true);
  assert.equal(state.catalogStatus, 'full');
  assert.equal(state.catalogReady, true);
  assert.equal(state.scoreProfile.p50, 4.2);
  assert.deepEqual(state.activeFilters.genres, ['Action']);
  assert.notEqual(state.activeFilters.genres, defaultActiveFilters.genres);
});

test('CatalogPayload keeps filters untouched and drops invalid score profiles', () => {
  const state = CatalogPayload.prepareState(
    {
      scoreProfile: { p35: 3.1, p50: 'bad', p65: 5.3 },
      anime: [{ id: 'embedded-entry', title: 'Embedded Entry' }]
    },
    {
      isFull: false,
      preserveFilters: true
    }
  );

  assert.equal(state.scoreProfile, null);
  assert.equal(state.catalogStatus, 'embedded');
  assert.equal(state.activeFilters, null);
  assert.equal(state.animeData[0].id, 'embedded-entry');
});

test('CatalogPayload suppresses filter rendering when low-motion deferral is active', () => {
  const { intent } = CatalogPayload.prepareApplication({ anime: [] }, {
    filterUi: { catalogPage: true, lowMotion: true }
  });

  assert.equal(intent.deferFilterUi, true);
  assert.equal(intent.filterPanel, 'none');
  assert.equal(intent.renderQuickFilters, false);
});

test('CatalogPayload hydrates missing stats with catalog strength quantiles', async () => {
  const { Stats } = await import('../../src/features/discovery/stats.ts');
  const series = (score) => Array.from({ length: 12 }, (_, i) => ({ episode: i + 1, score }));
  const animeData = [3.6, 3.9, 4.1, 4.3, 4.5, 4.8].map((score, i) => ({ id: `t${i}`, episodes: series(score) }));
  const hydrated = await CatalogPayload.hydrateStats(
    animeData,
    { p35: 4.15, p50: 4.29, p65: 4.4 },
    { loadStatsModule: async () => Stats }
  );
  assert.equal(Stats.isValidStrengthQuantiles(hydrated.scoreProfile.strengthQuantiles), true);
  assert.equal(hydrated.scoreProfile.p35, 4.15, 'the payload baseline is kept');
  const strengths = hydrated.animeData.map((anime) => anime.stats.retentionScore);
  assert.deepEqual([...strengths].sort((a, b) => a - b), strengths, 'higher-rated series rank higher');
  assert.ok(strengths[0] < 20 && strengths.at(-1) > 80, `percentiles span the catalog: ${strengths}`);
});
