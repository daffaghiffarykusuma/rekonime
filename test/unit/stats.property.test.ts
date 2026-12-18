import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { Stats } from '../../src/features/discovery/stats.ts';
import { getRatingSignals } from '../../src/features/discovery/rating-evidence.ts';
import { Recommendations } from '../../src/features/discovery/recommendations.ts';
import { CatalogPayload } from '../../src/features/catalog/catalog-payload.ts';

// Property-based tests locking in historical bug fixes (f8de80f, 46d1d0d, 7dcb353, ad50c7c)
// and algebraic invariants across Stats and Rating Signals.

const scoreArb = fc.double({ min: 1, max: 5, noNaN: true, noDefaultInfinity: true })
  .map((v) => Math.round(v * 100) / 100);

const episodeArb = fc.record({
  episode: fc.option(fc.integer({ min: 1, max: 200 }), { nil: undefined }),
  score: scoreArb,
  votes: fc.option(fc.integer({ min: 0, max: 10000 }), { nil: undefined })
});

const numberedSeriesArb = fc.array(scoreArb, { minLength: 1, maxLength: 60 })
  .map((scores) => scores.map((score, i) => ({ episode: i + 1, score })));

test('property (f8de80f): buildStrengthQuantiles is valid and non-decreasing; rawToCatalogPercentile is bounded and monotone', () => {
  fc.assert(fc.property(
    fc.array(fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }), { minLength: 5, maxLength: 120 }),
    fc.double({ min: -10, max: 110, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: -10, max: 110, noNaN: true, noDefaultInfinity: true }),
    (rawScores, a, b) => {
      const table = Stats.buildStrengthQuantiles(rawScores as any);
      assert.ok(table, 'expected 101-element quantile table');
      assert.equal(Stats.isValidStrengthQuantiles(table), true);
      for (let i = 1; i < table.length; i += 1) {
        assert.ok(table[i] >= table[i - 1], `non-monotone at ${i}`);
      }
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      const pLo = Stats.rawToCatalogPercentile(lo, table);
      const pHi = Stats.rawToCatalogPercentile(hi, table);
      assert.ok(Number.isFinite(pLo) && pLo >= 0 && pLo <= 100);
      assert.ok(Number.isFinite(pHi) && pHi >= 0 && pHi <= 100);
      assert.ok(pLo <= pHi, `monotonicity violated: p(${lo})=${pLo} > p(${hi})=${pHi}`);
    }
  ), { numRuns: 300 });
});

test('property (f8de80f): calculateRatingStrength stays in [1, 100] and shrinks monotonically toward 50 as weight drops', () => {
  fc.assert(fc.property(
    fc.oneof(fc.double({ min: -50, max: 150, noDefaultInfinity: true }), fc.constant(Number.NaN)),
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
    (raw, w1, w2) => {
      const wLo = Math.min(w1, w2);
      const wHi = Math.max(w1, w2);
      const profile = { ...Stats.defaultScoreProfile, strengthQuantiles: Array.from({ length: 101 }, (_, k) => k) };
      const sLo = Stats.calculateRatingStrength(raw, wLo, profile);
      const sHi = Stats.calculateRatingStrength(raw, wHi, profile);
      assert.ok(Number.isInteger(sLo) && sLo >= 1 && sLo <= 100);
      assert.ok(Number.isInteger(sHi) && sHi >= 1 && sHi <= 100);
      if (Number.isFinite(raw)) {
        assert.ok(Math.abs(sLo - 50) <= Math.abs(sHi - 50) + 1, 'lower weight must stay at least as close to 50');
      }
    }
  ), { numRuns: 300 });
});

test('property (46d1d0d): normalizeEpisodes never loses explicitly numbered episodes to unnumbered fallback indices', () => {
  fc.assert(fc.property(
    fc.array(episodeArb, { maxLength: 40 }),
    (episodes) => {
      const normalized = Stats.normalizeEpisodes(episodes);
      // Strictly ascending unique positive integer episode numbers
      for (let i = 0; i < normalized.length; i += 1) {
        assert.ok(Number.isInteger(normalized[i].episode) && normalized[i].episode > 0);
        assert.ok(normalized[i].score >= 1 && normalized[i].score <= 5);
        if (i > 0) assert.ok(normalized[i].episode > normalized[i - 1].episode);
      }
      // Every distinct explicitly numbered valid episode must survive normalization.
      const explicitIds = new Set(
        episodes
          .filter((ep) => Number.isInteger(ep.episode) && (ep.episode as number) > 0 && ep.score >= 1 && ep.score <= 5)
          .map((ep) => ep.episode)
      );
      const normalizedIds = new Set(normalized.map((ep) => ep.episode));
      for (const id of explicitIds) {
        assert.ok(normalizedIds.has(id), `explicit episode ${id} was clobbered by fallback index`);
      }
    }
  ), { numRuns: 300 });
});

test('property: buildScoreProfile ignores null/blank/boolean scores and always yields ordered p35 <= p50 <= p65 in [1, 5]', () => {
  const dirtyScore = fc.oneof(scoreArb, fc.constant(null), fc.constant(''), fc.constant(undefined), fc.boolean(), fc.constant(Number.NaN));
  fc.assert(fc.property(
    fc.array(fc.record({ episodes: fc.array(fc.record({ score: dirtyScore }), { maxLength: 6 }) }), { maxLength: 12 }),
    (catalog) => {
      const profile = Stats.buildScoreProfile(catalog as any) as any;
      assert.ok(profile.p35 >= 1 && profile.p35 <= profile.p50 && profile.p50 <= profile.p65 && profile.p65 <= 5);
      // If no numeric scores exist, must fall back to default rather than coercing null/"" to 0.
      const numericCount = catalog.reduce((acc, a) => acc + a.episodes.filter((e) => typeof e.score === 'number' && Number.isFinite(e.score)).length, 0);
      if (numericCount < 5) {
        assert.equal(profile.source, 'default');
      }
    }
  ), { numRuns: 200 });
});

test('property: O(E) detectSharkJump matches quadratic reference and calculateAllStats never produces NaN or -0', () => {
  const referenceSharkJump = (episodes: Array<{ episode: number; score: number }>, windowSize = 3) => {
    if (episodes.length < windowSize * 2) return null;
    const rolling = Stats.calculateRollingAverage(episodes, windowSize);
    const cents = rolling.map((r: { rollingAvg: number }) => Math.round(r.rollingAvg * 100));
    for (let i = 1; i < rolling.length; i += 1) {
      const dropCents = cents[i - 1]! - cents[i]!;
      if (dropCents > 80) {
        const remCount = rolling.length - i;
        const remSum = cents.slice(i).reduce((s: number, c: number) => s + c, 0);
        const preSum = cents.slice(0, i).reduce((s: number, c: number) => s + c, 0);
        if (preSum * remCount - remSum * i > 60 * i * remCount) {
          return { episode: rolling[i].episode, dropAmount: dropCents / 100 };
        }
      }
    }
    return null;
  };

  // Regression: exact preDropAvg - remainingAvg === 0.60 boundary (2.90 - 2.30) must not trigger.
  const exactBoundary = [2.87, 3.18, 4.53, 1.57, 1.05, 4.6, 2.84, 2.03, 2.02]
    .map((score, idx) => ({ episode: idx + 1, score }));
  assert.equal(Stats.detectSharkJump(exactBoundary, 3), null);
  assert.equal(referenceSharkJump(exactBoundary, 3), null);

  fc.assert(fc.property(numberedSeriesArb, (episodes) => {
    assert.deepEqual(Stats.detectSharkJump(episodes, 3), referenceSharkJump(episodes, 3));
    const stats = Stats.calculateAllStats({ episodes }, Stats.defaultScoreProfile);
    assert.ok(Number.isFinite(stats.average) && !Object.is(stats.average, -0));
    assert.ok(Number.isFinite(stats.momentum) && !Object.is(stats.momentum, -0));
    assert.ok(Number.isFinite(stats.narrativeAcceleration) && !Object.is(stats.narrativeAcceleration, -0));
    assert.ok(Number.isFinite(stats.qualityTrend.slope) && !Object.is(stats.qualityTrend.slope, -0));
    assert.ok(stats.retentionScore >= 1 && stats.retentionScore <= 100);
    assert.ok(stats.ratingEvidence.weight >= 0 && stats.ratingEvidence.weight <= 1);
  }), { numRuns: 200 });
});

test('property (7dcb353, ad50c7c, 46d1d0d): Rating Signals gates unavailable/limited evidence and normalizeAnimeData never turns blank communityScore into 0', () => {
  fc.assert(fc.property(
    fc.option(fc.integer({ min: 1, max: 100 }), { nil: null }),
    fc.oneof(fc.double({ min: 1, max: 10, noNaN: true, noDefaultInfinity: true }), fc.constant(null), fc.constant(''), fc.constant(undefined)),
    fc.array(episodeArb, { maxLength: 15 }),
    (declaredCount, rawCommunityScore, episodes) => {
      const normalized = CatalogPayload.normalizeAnimeData([{
        id: 'x',
        title: 'Test',
        episodeCount: declaredCount,
        communityScore: rawCommunityScore,
        episodes
      }])[0]!;
      if (rawCommunityScore === '' || rawCommunityScore === null || rawCommunityScore === undefined) {
        assert.equal(normalized.communityScore, null);
      }
      assert.equal(normalized.declaredEpisodeCount, declaredCount);
      normalized.stats = Stats.calculateAllStats(normalized, Stats.defaultScoreProfile);
      const signals = getRatingSignals(normalized);
      if (normalized.stats.ratingEvidence.ratedEpisodes === 0) {
        assert.equal(signals.hasEpisodeEvidence, false);
        assert.equal(signals.episodeRatingStrength, null);
        assert.notEqual(signals.headline.kind, 'episode');
        const reason = Recommendations.getRecommendationReason(normalized);
        assert.ok(reason === 'Episode rating data unavailable' || reason === 'A clear community favorite');
      } else if (normalized.stats.ratingEvidence.limited) {
        assert.equal(Recommendations.getRecommendationReason(normalized), 'Limited episode rating data');
      }
    }
  ), { numRuns: 250 });
});
