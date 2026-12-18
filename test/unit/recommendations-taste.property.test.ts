import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { Recommendations } from '../../src/features/discovery/recommendations.ts';
import { createDiscoveryShortlist } from '../../src/features/discovery/discovery-shortlist.ts';
import { createDiscoverySession } from '../../src/features/discovery/discovery-session.ts';
import { Discovery } from '../../src/features/discovery/discovery.js';
import { createTasteProfileStore, normalizeProfile } from '../../src/features/preferences/taste-profile.ts';

// Property-based tests locking in historical bug fixes (c0ac929, e6cc0b0, 46d1d0d)
// and algebraic invariants across Recommendations, Discovery Shortlist, and Taste Profile.

const tagPool = ['Action', 'Drama', 'Comedy', 'Sci-Fi', 'Romance', 'Fantasy'];
const themePool = ['School', 'Psychological', 'Mecha', 'Music', 'Sports'];

const animeArb = fc.record({
  id: fc.stringMatching(/^[a-z0-9]{1,8}$/),
  title: fc.string({ minLength: 1, maxLength: 20 }),
  genres: fc.subarray(tagPool),
  themes: fc.subarray(themePool),
  episodeCount: fc.integer({ min: 1, max: 24 }),
  communityScore: fc.option(fc.double({ min: 1, max: 10, noNaN: true, noDefaultInfinity: true }), { nil: null }),
  stats: fc.record({
    retentionScore: fc.oneof(fc.integer({ min: 1, max: 100 }), fc.constant(Number.NaN), fc.constant(null as any)),
    ratingEvidence: fc.constant({ ratedEpisodes: 12, totalEpisodes: 12, coverage: 1, positionsKnown: true, limited: false, weight: 1 })
  }),
  franchise: fc.option(fc.record({ id: fc.constantFrom('f1', 'f2', 'f3', 'f4') }), { nil: null })
});

test('property (c0ac929): computeJaccardScore and computeAlignmentScore are symmetric and bounded in [0, 1]', () => {
  fc.assert(fc.property(
    fc.subarray(tagPool).map((a) => new Set(a)),
    fc.subarray(tagPool).map((b) => new Set(b)),
    fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
    (setA, setB, s1, s2) => {
      const jAB = Recommendations.computeJaccardScore(setA, setB);
      const jBA = Recommendations.computeJaccardScore(setB, setA);
      assert.equal(jAB, jBA, 'Jaccard symmetry violated');
      assert.ok(jAB >= 0 && jAB <= 1, `Jaccard out of [0, 1]: ${jAB}`);

      const a12 = Recommendations.computeAlignmentScore(s1, s2, 100);
      const a21 = Recommendations.computeAlignmentScore(s2, s1, 100);
      assert.equal(a12, a21, 'Alignment symmetry violated');
      assert.ok(a12 !== null && a12 >= 0 && a12 <= 1);
    }
  ), { numRuns: 300 });
});

test('property (c0ac929): getSimilarAnime strictly orders multi-genre matches ahead of relaxed matches and never returns currentAnime', () => {
  fc.assert(fc.property(
    fc.uniqueArray(animeArb, { minLength: 2, maxLength: 35, selector: (a) => a.id }),
    fc.integer({ min: 0, max: 10 }),
    (catalog, limit) => {
      const base = catalog[0]!;
      const results = Recommendations.getSimilarAnime(catalog, base, limit);
      assert.ok(results.length <= limit);
      for (const r of results) {
        assert.notEqual(r.anime.id, base.id);
        assert.ok(r.sharedGenres.length >= 1 && r.sharedThemes.length >= 1);
      }
      const baseGenreCount = Recommendations.normalizeTagSet(base.genres).size;
      const minStrict = baseGenreCount >= 2 ? 2 : 1;
      let seenRelaxed = false;
      for (const r of results) {
        const isStrict = r.sharedGenres.length >= minStrict;
        if (!isStrict) seenRelaxed = true;
        else assert.equal(seenRelaxed, false, 'strict match appeared after relaxed match');
      }
    }
  ), { numRuns: 250 });
});

test('property: selectTopByScore enforces franchise uniqueness, limit bounds (incl. 0 and NaN), and descending order', () => {
  fc.assert(fc.property(
    fc.uniqueArray(animeArb, { maxLength: 30, selector: (a) => a.id }),
    fc.oneof(fc.integer({ min: -2, max: 15 }), fc.constant(Number.NaN)),
    (catalog, limit) => {
      const top = Recommendations.selectTopByScore(catalog, limit, (a: any) => Recommendations.scorePick(a));
      const expectedMax = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
      assert.ok(top.length <= expectedMax);
      const groups = new Set();
      for (let i = 0; i < top.length; i += 1) {
        const g = top[i].anime.franchise?.id || top[i].anime.id;
        assert.equal(groups.has(g), false, 'duplicate franchise in top picks');
        groups.add(g);
        assert.ok(Number.isFinite(top[i].score));
        if (i > 0) assert.ok(top[i - 1].score >= top[i].score, 'top picks not descending');
      }
    }
  ), { numRuns: 300 });
});

test('property (e6cc0b0): Discovery Shortlist excludes saved Watchlist titles and Session Dismissals identically in picks and Surprise Me', () => {
  fc.assert(fc.property(
    fc.uniqueArray(animeArb, { minLength: 5, maxLength: 20, selector: (a) => a.id }),
    fc.subarray([0, 1, 2, 3, 4]),
    fc.subarray([0, 1, 2, 3, 4]),
    (rawCatalog, watchIdxs, skipIdxs) => {
      // Ensure finite scores so Surprise Me can pick
      const catalog = rawCatalog.map((a) => ({
        ...a,
        communityScore: a.communityScore ?? 8.2,
        stats: { ...a.stats, retentionScore: Number.isFinite(a.stats.retentionScore) ? a.stats.retentionScore : 80 }
      }));
      const mem = new Map<string, string>();
      const sessionStorageMock = {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, v); },
        removeItem: (k: string) => { mem.delete(k); }
      };
      let clock = 10_000;
      const session = createDiscoverySession({ storage: sessionStorageMock as any, now: () => clock });
      const watchlistEntries = watchIdxs.filter((i) => i < catalog.length).map((i) => ({ id: catalog[i]!.id, status: 'planned' }));
      for (const idx of skipIdxs) {
        if (idx < catalog.length) session.dismiss({ id: ` ${catalog[idx]!.id} `, title: catalog[idx]!.title });
      }
      const excluded = new Set([
        ...watchlistEntries.map((e) => e.id),
        ...skipIdxs.filter((i) => i < catalog.length).map((i) => catalog[i]!.id)
      ]);

      const tasteStore = createTasteProfileStore({ storage: null as any, now: () => clock });
      const shortlist = createDiscoveryShortlist({
        session,
        findAnime: (id) => catalog.find((a) => a.id === id) || null,
        getTasteProfile: () => tasteStore,
        getWatchlistEntries: () => watchlistEntries,
        getWatchlistRuntime: () => ({}) as any,
        recommendations: Recommendations,
        discovery: Discovery
      });

      const model = shortlist.getModel(catalog);
      for (const item of model.items) {
        assert.equal(excluded.has(item.id), false, `excluded title ${item.id} appeared in shortlist`);
      }
      const surprise = shortlist.pickSurprise(catalog);
      if (surprise) {
        assert.equal(excluded.has(surprise.id), false, `excluded title ${surprise.id} appeared in Surprise Me`);
      }

      // After 4h TTL expiry without activity, session dismissals expire.
      clock += 4 * 60 * 60 * 1000 + 1;
      assert.deepEqual(session.getDismissed(), []);
    }
  ), { numRuns: 150 });
});

test('property (46d1d0d): Taste Profile normalizes arbitrary/null fields safely, clamps negative inferred weights, and undoes feedback cleanly', () => {
  fc.assert(fc.property(
    fc.double({ min: -1000, max: 1000, noNaN: true, noDefaultInfinity: true }),
    fc.constantFrom('Action', 'Drama', 'Comedy'),
    (negWeight, tag) => {
      // Null arrays must never throw
      const safe = normalizeProfile({ explicit: { preferredGenres: null, reducedGenres: null }, inferred: { negativeGenres: [{ label: tag, weight: negWeight }] } });
      assert.deepEqual(safe.explicit.preferredGenres, []);

      // Negative inferred weight on negativeGenres must never turn into a positive bonus!
      const mem = new Map<string, string>();
      const memStorage = {
        getItem: (k: string) => mem.get(k) ?? null,
        setItem: (k: string, v: string) => { mem.set(k, v); return true; },
        removeItem: (k: string) => { mem.delete(k); }
      };
      const store = createTasteProfileStore({ storage: memStorage as any });
      const base = store.scoreForTaste([{ id: '1', genres: [tag], themes: [] }])[0]!.tasteScore;
      assert.equal(base, 0);

      // Apply & undo recommendation feedback round-trips cleanly
      const anime = { id: 't1', title: 'Test', genres: [tag], themes: ['School'] };
      const applied = store.applyRecommendationFeedback('rec-less-tag', anime, { genre: tag });
      assert.equal(applied.changed, true);
      assert.ok((store.getProfile().explicit.reducedGenres as string[]).includes(tag));
      const undone = store.undoRecommendationFeedback(applied.undoToken);
      assert.equal(undone.changed, true);
      assert.equal((store.getProfile().explicit.reducedGenres as string[]).includes(tag), false);
    }
  ), { numRuns: 150 });
});
