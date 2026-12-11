import test from 'node:test';
import assert from 'node:assert/strict';
import { renderDetailContent } from '../../src/features/detail/detail-presentation.ts';

const createRenderOptions = (overrides = {}) => ({
  buildImageAttributes: ({ coverUrl = '' } = {}) => `src="${coverUrl}" width="150" height="210"`,
  getEpisodeCount: (anime) => anime.episodes?.length || anime.episodeCount || 0,
  renderTrailerSection: () => '<section id="detail-trailer"></section>',
  renderWatchlistControls: () => '<div class="watchlist-controls"></div>',
  ...overrides
});

test('Detail Presentation renders modal body without App Shell state', () => {
  const html = renderDetailContent({
    id: 'show-1',
    title: 'Show <One>',
    cover: 'https://example.test/show.jpg',
    genres: ['Drama'],
    themes: ['School'],
    franchise: { items: [
      { animeId: 'show-1', title: 'Show <One>', bucket: 'main', isEntry: true },
      { animeId: 'show-2', title: 'Show Two', bucket: 'main' }
    ] },
    type: 'TV',
    year: 2024,
    episodes: [{ score: 4 }],
    stats: { retentionScore: 82, threeEpisodeHook: 77, churnRisk: { score: 18 }, worthFinishing: 91 },
    communityScore: 8.2
  }, createRenderOptions({
    synopsis: 'Local synopsis',
    animeData: [{
      id: 'related-2',
      title: 'Related <script>',
      cover: 'https://example.test/related.jpg',
      genres: ['Drama'],
      themes: ['School'],
      episodes: [{ score: 4 }],
      stats: { retentionScore: 75 },
      communityScore: 8
    }]
  }));

  assert.match(html, /Show &lt;One&gt;/);
  assert.match(html, /Local synopsis/);
  assert.match(html, /watchlist-controls/);
  assert.match(html, /Episode Rating Strength/);
  assert.match(html, /82\/100/);
  assert.match(html, /Limited data.*coverage unavailable/);
  assert.match(html, /Community Score \(MAL\)/);
  assert.doesNotMatch(html, /detail-stat-label">Finish Confidence/);
  assert.match(html, /role="tab"[^>]*>Overview/);
  assert.match(html, /role="tab"[^>]*>Watch order/);
  assert.match(html, /id="detail-panel-reviews"/);
  assert.match(html, /id="similar-anime-section"/);
  assert.match(html, /data-anime-id="related-2"/);
  assert.match(html, /Related &lt;script&gt;/);
  assert.doesNotMatch(html, /Related <script>/);
  assert.match(html, /75\/100/);
  assert.match(html, /8\.0\/10/);
});
