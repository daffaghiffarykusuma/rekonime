// @ts-nocheck
import { getDeclaredEpisodeCount } from '../catalog/catalog-payload.ts';

/**
 * Statistics module for anime scoring calculations.
 * Single-pass fused computation in calculateAllStats with O(E) rolling/shark-jump
 * and O(log N) quantile lookup, keeping exact parity with tools/build_catalogs.py.
 */

class StatsCalculationError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'StatsCalculationError';
    this.details = details;
  }
}

const isNumericInput = (value) => value !== null && value !== undefined && value !== '' && typeof value !== 'boolean';
const toFiniteScore = (value) => {
  if (!isNumericInput(value)) return Number.NaN;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};
const round2HalfUp = (value) => Math.floor((value * 100) + 0.5) / 100;
const round2 = (value) => (Math.round(value * 100) / 100) || 0;
const normalizeZero = (value) => (value === 0 ? 0 : value);

const percentileFromSorted = (sorted, percentile) => {
  const len = sorted.length;
  if (len === 0) return 0;
  const rank = (percentile / 100) * (len - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  return lower === upper ? sorted[lower] : sorted[lower] + (sorted[upper] - sorted[lower]) * (rank - lower);
};

// Closed-form linear regression slope for x = 0..n-1 over episodes[start..end-1].
const linearRegressionSlope = (episodes, start, end) => {
  const n = end - start;
  if (n < 2) return 0;
  const sumX = (n * (n - 1)) / 2;
  const sumX2 = ((n - 1) * n * (2 * n - 1)) / 6;
  let sumY = 0;
  let sumXY = 0;
  for (let i = 0; i < n; i += 1) {
    const y = episodes[start + i].score;
    sumY += y;
    sumXY += i * y;
  }
  return (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
};

const averageSlice = (episodes, start, end) => {
  const n = end - start;
  if (n <= 0) return 0;
  let sum = 0;
  for (let i = start; i < end; i += 1) sum += episodes[i].score;
  return Math.round((sum / n) * 100 + 1e-9) / 100;
};

const computeRollingAverage = (episodes, windowSize = 3) => {
  const n = episodes?.length || 0;
  if (n < windowSize || windowSize <= 0) return [];
  const rolling = new Array(n - windowSize + 1);
  if (windowSize <= 8) {
    for (let i = windowSize - 1, out = 0; i < n; i += 1, out += 1) {
      let sum = 0;
      for (let j = i - windowSize + 1; j <= i; j += 1) sum += episodes[j].score;
      rolling[out] = { episode: episodes[i].episode, rollingAvg: round2(sum / windowSize) };
    }
    return rolling;
  }
  let windowSum = 0;
  for (let i = 0; i < windowSize; i += 1) windowSum += episodes[i].score;
  rolling[0] = { episode: episodes[windowSize - 1].episode, rollingAvg: round2(windowSum / windowSize) };
  for (let i = windowSize, out = 1; i < n; i += 1, out += 1) {
    windowSum += episodes[i].score - episodes[i - windowSize].score;
    rolling[out] = { episode: episodes[i].episode, rollingAvg: round2(windowSum / windowSize) };
  }
  return rolling;
};

const detectSharkJumpFromRolling = (rolling) => {
  const m = rolling.length;
  if (m < 2) return null;
  // Rolling averages are rounded to hundredths; integer-cent prefix sums avoid
  // IEEE-754 subtraction drift at the exact 0.80 / 0.60 threshold boundaries.
  let total = 0;
  for (let i = 0; i < m; i += 1) total += Math.round(rolling[i].rollingAvg * 100);
  let prev = Math.round(rolling[0].rollingAvg * 100);
  let prefix = prev;
  for (let i = 1; i < m; i += 1) {
    const curr = Math.round(rolling[i].rollingAvg * 100);
    const dropCents = prev - curr;
    if (dropCents > 80) {
      const remCount = m - i;
      const suffix = total - prefix;
      if (prefix * remCount - suffix * i > 60 * i * remCount) {
        return { episode: rolling[i].episode, dropAmount: dropCents / 100 };
      }
    }
    prefix += curr;
    prev = curr;
  }
  return null;
};

const Stats = {
  strictnessExponent: 1.35,
  defaultScoreProfile: { p35: 3.2, p50: 3.6, p65: 4.0 },
  maxEpisodeEntries: 10000,

  buildScoreProfile(animeList = []) {
    const scores = [];
    if (!Array.isArray(animeList)) return this.buildScoreProfileFromScores(scores);
    const normalizedLists = [];
    for (let i = 0; i < animeList.length; i += 1) {
      const rawEps = animeList[i]?.episodes;
      if (!Array.isArray(rawEps) || rawEps.length === 0) continue;
      for (let j = 0; j < rawEps.length; j += 1) {
        const score = toFiniteScore(rawEps[j]?.score);
        if (Number.isFinite(score)) scores.push(score);
      }
      const norm = this.normalizeEpisodes(rawEps);
      if (norm.length) normalizedLists.push(norm);
    }
    const profile = this.buildScoreProfileFromScores(scores);
    const rawScores = new Array(normalizedLists.length);
    for (let i = 0; i < normalizedLists.length; i += 1) {
      rawScores[i] = this._retentionFromNormalized(normalizedLists[i], profile);
    }
    const strengthQuantiles = this.buildStrengthQuantiles(rawScores);
    return strengthQuantiles ? { ...profile, strengthQuantiles } : profile;
  },

  withStrengthQuantiles(profile, animeList = []) {
    const resolved = this.resolveScoreProfile(profile);
    const rawScores = [];
    if (Array.isArray(animeList)) {
      for (let i = 0; i < animeList.length; i += 1) {
        const episodes = this.normalizeEpisodes(animeList[i]?.episodes || []);
        if (episodes.length) rawScores.push(this._retentionFromNormalized(episodes, resolved));
      }
    }
    const strengthQuantiles = this.buildStrengthQuantiles(rawScores);
    return strengthQuantiles ? { ...profile, strengthQuantiles } : profile;
  },

  buildStrengthQuantiles(rawScores = []) {
    if (!Array.isArray(rawScores)) return null;
    const valid = [];
    for (let i = 0; i < rawScores.length; i += 1) {
      const value = rawScores[i];
      if (typeof value === 'number' && Number.isFinite(value)) valid.push(value);
    }
    if (valid.length < 5) return null;
    valid.sort((a, b) => a - b);
    const quantiles = new Array(101);
    for (let k = 0; k <= 100; k += 1) {
      quantiles[k] = round2HalfUp(percentileFromSorted(valid, k));
    }
    return quantiles;
  },

  isValidStrengthQuantiles(table) {
    if (!Array.isArray(table) || table.length !== 101) return false;
    let previous = 0;
    for (let i = 0; i < 101; i += 1) {
      const value = table[i];
      if (typeof value !== 'number' || !Number.isFinite(value) || value < previous || value > 100) return false;
      previous = value;
    }
    return true;
  },

  rawToCatalogPercentile(raw, quantiles) {
    if (!Number.isFinite(raw) || !Array.isArray(quantiles) || quantiles.length === 0) return 0;
    const n = quantiles.length;
    // Lower bound: first index with quantiles[idx] >= raw (count strictly below raw).
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (quantiles[mid] < raw) lo = mid + 1;
      else hi = mid;
    }
    const below = lo;
    // Upper bound: first index with quantiles[idx] > raw (count <= raw).
    lo = below;
    hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (quantiles[mid] <= raw) lo = mid + 1;
      else hi = mid;
    }
    const atOrBelow = lo;
    if (atOrBelow > below) return (below + atOrBelow - 1) / 2;
    if (below === 0) return 0;
    if (below === n) return 100;
    const lower = quantiles[below - 1];
    const upper = quantiles[below];
    return (below - 1) + ((raw - lower) / (upper - lower));
  },

  buildScoreProfileFromScores(scores = []) {
    const values = [];
    if (Array.isArray(scores)) {
      for (let i = 0; i < scores.length; i += 1) {
        const parsed = toFiniteScore(scores[i]);
        if (Number.isFinite(parsed)) values.push(parsed);
      }
    }
    if (values.length < 5) {
      return { ...this.defaultScoreProfile, sampleSize: values.length, source: 'default' };
    }
    values.sort((a, b) => a - b);
    return this.resolveScoreProfile({
      p35: round2(this.clamp(percentileFromSorted(values, 35), 1, 5)),
      p50: round2(this.clamp(percentileFromSorted(values, 50), 1, 5)),
      p65: round2(this.clamp(percentileFromSorted(values, 65), 1, 5)),
      sampleSize: values.length,
      source: 'derived'
    });
  },

  calculatePercentile(values, percentile) {
    if (!Array.isArray(values) || values.length === 0) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return percentileFromSorted(sorted, percentile);
  },

  resolveScoreProfile(profile) {
    if (!profile || !Number.isFinite(profile.p35) || !Number.isFinite(profile.p50) || !Number.isFinite(profile.p65)) {
      return { ...this.defaultScoreProfile };
    }
    const ordered = [
      this.clamp(profile.p35, 1, 5),
      this.clamp(profile.p50, 1, 5),
      this.clamp(profile.p65, 1, 5)
    ].sort((a, b) => a - b);
    const normalized = { p35: ordered[0], p50: ordered[1], p65: ordered[2] };
    if (Number.isFinite(profile.sampleSize)) normalized.sampleSize = profile.sampleSize;
    if (typeof profile.source === 'string') normalized.source = profile.source;
    if (this.isValidStrengthQuantiles(profile.strengthQuantiles)) normalized.strengthQuantiles = [...profile.strengthQuantiles];
    return normalized;
  },

  getEarlyPenaltyScale(episodes, capLength = 6) {
    const length = Array.isArray(episodes) ? episodes.length : 0;
    if (!length || length <= capLength) return 1;
    return this.clamp(capLength / length, 0, 1);
  },

  getSlowBurnSignal({ momentumScore, finaleStrength } = {}) {
    if (!Number.isFinite(momentumScore) || !Number.isFinite(finaleStrength)) return 0;
    const finaleSignal = this.clamp((finaleStrength - 65) / 35, 0, 1);
    const momentumSignal = this.clamp((momentumScore - 60) / 40, 0, 1);
    return Math.max(finaleSignal, momentumSignal);
  },

  clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
  },

  applyStrictness(value, { min = 0, max = 100, lowerIsBetter = false } = {}) {
    if (!Number.isFinite(value)) return min;
    const range = max - min || 1;
    const clamped = this.clamp(value, min, max);
    let ratio = (clamped - min) / range;
    if (lowerIsBetter) ratio = 1 - ratio;
    const adjusted = Math.pow(ratio, this.strictnessExponent);
    const strictRatio = lowerIsBetter ? 1 - adjusted : adjusted;
    return min + strictRatio * range;
  },

  applyCenteredStrictness(value, { min = 0, max = 100, center = 50 } = {}) {
    if (!Number.isFinite(value)) return center;
    const clamped = this.clamp(value, min, max);
    const span = Math.max(center - min, max - center) || 1;
    const normalized = this.clamp((clamped - center) / span, -1, 1);
    const adjusted = Math.sign(normalized) * Math.pow(Math.abs(normalized), this.strictnessExponent);
    return this.clamp(center + (adjusted * span), min, max);
  },

  normalizeScore(score) {
    return this.clamp((score - 1) / 4, 0, 1);
  },

  scoreToStrictPercent(score) {
    return Math.round(this.applyStrictness(this.normalizeScore(score) * 100));
  },

  strictPercent(value, lowerIsBetter = false) {
    return Math.round(this.applyStrictness(value, { min: 0, max: 100, lowerIsBetter }));
  },

  calculateAverage(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    return averageSlice(episodes, 0, episodes.length);
  },

  getEpisodeScoreRange(episodes) {
    if (!Array.isArray(episodes) || episodes.length === 0) return { min: 0, max: 0 };
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < episodes.length; i += 1) {
      const score = toFiniteScore(episodes[i]?.score);
      if (!Number.isFinite(score)) continue;
      if (score < min) min = score;
      if (score > max) max = score;
    }
    return min <= max ? { min, max } : { min: 0, max: 0 };
  },

  normalizeEpisodes(episodes, options = {}) {
    const strict = Boolean(options.strict);
    const configuredMax = Number(options.maxEpisodeEntries ?? this.maxEpisodeEntries);
    const maxEpisodeEntries = Number.isFinite(configuredMax) && configuredMax > 0
      ? Math.floor(configuredMax)
      : this.maxEpisodeEntries;

    if (!Array.isArray(episodes)) {
      if (strict) throw new StatsCalculationError('Episodes must be an array', { episodesType: typeof episodes });
      return [];
    }

    const totalLen = episodes.length;
    const limit = totalLen > maxEpisodeEntries ? maxEpisodeEntries : totalLen;
    if (strict && totalLen > maxEpisodeEntries) {
      throw new StatsCalculationError('Episode count exceeds supported limit', { total: totalLen, maxEpisodeEntries });
    }

    const cleaned = [];
    let strictlyOrdered = true;
    let prevEpisode = 0;
    let hasUnknownPosition = false;
    let explicitNumbers = null;

    for (let index = 0; index < limit; index += 1) {
      const episode = episodes[index];
      if (!episode || typeof episode !== 'object') {
        if (strict) throw new StatsCalculationError('Episode entry is invalid', { index, episode });
        continue;
      }
      const score = toFiniteScore(episode.score);
      if (!Number.isFinite(score) || score < 1 || score > 5) {
        if (strict) throw new StatsCalculationError('Episode score out of range', { index, score: episode.score });
        continue;
      }
      const rawEp = isNumericInput(episode.episode) ? Number(episode.episode) : Number.NaN;
      const hasValidNum = Number.isInteger(rawEp) && rawEp > 0;
      const epNum = hasValidNum ? rawEp : index + 1;
      const positionKnown = episode.positionKnown !== false && hasValidNum;
      if (!hasValidNum) hasUnknownPosition = true;
      else if (hasUnknownPosition || strictlyOrdered) {
        if (epNum <= prevEpisode) strictlyOrdered = false;
      }
      if (hasValidNum && explicitNumbers) explicitNumbers.add(epNum);
      if (epNum <= prevEpisode) strictlyOrdered = false;
      prevEpisode = epNum;

      cleaned.push({ ...episode, episode: epNum, positionKnown, score });
    }

    if (strict && limit > 0 && cleaned.length === 0) {
      throw new StatsCalculationError('No valid episodes available', { total: limit });
    }

    if (strictlyOrdered && !hasUnknownPosition) return cleaned;

    // Prevent unnumbered fallback indices from overwriting explicitly numbered episodes.
    const dedup = new Map();
    if (hasUnknownPosition) {
      explicitNumbers = new Set();
      for (let i = 0; i < cleaned.length; i += 1) {
        if (cleaned[i].positionKnown) explicitNumbers.add(cleaned[i].episode);
      }
      let nextFallback = 1;
      for (let i = 0; i < cleaned.length; i += 1) {
        const ep = cleaned[i];
        if (!ep.positionKnown && explicitNumbers.has(ep.episode)) {
          while (explicitNumbers.has(nextFallback) || dedup.has(nextFallback)) nextFallback += 1;
          ep.episode = nextFallback;
          nextFallback += 1;
        }
        dedup.set(ep.episode, ep);
      }
    } else {
      for (let i = 0; i < cleaned.length; i += 1) dedup.set(cleaned[i].episode, cleaned[i]);
    }
    return [...dedup.values()].sort((a, b) => a.episode - b.episode);
  },

  calculateStdDev(episodes, precomputedAvg) {
    if (!episodes || episodes.length === 0) return 0;
    const avg = precomputedAvg !== undefined ? precomputedAvg : this.calculateAverage(episodes);
    let sumSq = 0;
    for (let i = 0; i < episodes.length; i += 1) {
      const diff = episodes[i].score - avg;
      sumSq += diff * diff;
    }
    return round2(Math.sqrt(sumSq / episodes.length));
  },

  calculateAUC(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    let sum = 0;
    for (let i = 0; i < episodes.length; i += 1) sum += episodes[i].score;
    return this.scoreToStrictPercent(sum / episodes.length);
  },

  getConsistencyRating(stdDev) {
    if (stdDev < 0.5) return { label: 'Very Consistent', class: 'consistency-high' };
    if (stdDev < 1.0) return { label: 'Consistent', class: 'consistency-medium' };
    return { label: 'Variable', class: 'consistency-low' };
  },

  getScoreColorClass(avg) {
    if (avg >= 4.5) return 'score-excellent';
    if (avg >= 3.5) return 'score-good';
    if (avg >= 2.5) return 'score-average';
    return 'score-poor';
  },

  _openingStats(episodes) {
    let sum = 0;
    let hookCount = 0;
    let openingCount = 0;
    for (let i = 0; i < episodes.length; i += 1) {
      const ep = episodes[i];
      if (ep.positionKnown === false) continue;
      const pos = ep.episode ?? i + 1;
      if (pos <= 3) {
        openingCount += 1;
        if (pos >= 1) {
          sum += ep.score;
          hookCount += 1;
        }
      }
    }
    return {
      hook: hookCount ? this.scoreToStrictPercent(sum / hookCount) : 0,
      openingCoverage: openingCount / 3
    };
  },

  calculateReliabilityScore(episodes, scoreProfile) {
    if (!episodes || episodes.length === 0) return 0;
    const { hook, openingCoverage } = this._openingStats(episodes);
    const thresholds = this.resolveScoreProfile(scoreProfile);
    const avg = this.calculateAverage(episodes);
    const safety = this._sessionSafety(episodes, avg, thresholds);
    const churnRisk = this._churnRisk(episodes, avg, thresholds).score;
    const habitRiskRate = this.calculateHabitBreakRisk(episodes);
    return this._reliability(episodes, hook, openingCoverage, safety, churnRisk, habitRiskRate);
  },

  _reliability(episodes, hook, openingCoverage, safety, churnRisk, habitRiskRate) {
    const earlyScale = this.getEarlyPenaltyScale(episodes);
    const hookWeight = 0.35 * earlyScale * Math.min(1, openingCoverage);
    const scaleUp = (1 - hookWeight) / 0.65;
    const habitSafety = Math.round(this.clamp(1 - (Math.min(habitRiskRate, 6) / 6), 0, 1) * 100);
    const reliability = (hook * hookWeight) + (safety * 0.35 * scaleUp) + ((100 - churnRisk) * 0.2 * scaleUp) + (habitSafety * 0.1 * scaleUp);
    return this.strictPercent(this.clamp(reliability, 0, 100));
  },

  _sessionSafety(episodes, avg, thresholds) {
    const safetyFloor = this.clamp(avg - 0.4, thresholds.p35, thresholds.p65);
    let belowThreshold = 0;
    for (let i = 0; i < episodes.length; i += 1) {
      if (episodes[i].score < safetyFloor) belowThreshold += 1;
    }
    const safetyRatio = 1 - (belowThreshold / episodes.length);
    const qualityRatio = this.normalizeScore(avg);
    return this.strictPercent(((safetyRatio * 0.6) + (qualityRatio * 0.4)) * 100);
  },

  calculateSessionSafety(episodes, scoreProfile) {
    if (!episodes || episodes.length === 0) return 0;
    return this._sessionSafety(episodes, this.calculateAverage(episodes), this.resolveScoreProfile(scoreProfile));
  },

  calculateMedian(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    const scores = new Array(episodes.length);
    for (let i = 0; i < episodes.length; i += 1) scores[i] = episodes[i].score;
    scores.sort((a, b) => a - b);
    const mid = scores.length >>> 1;
    return scores.length % 2 !== 0 ? scores[mid] : (scores[mid - 1] + scores[mid]) / 2;
  },

  calculate3EpisodeHook(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    return this._openingStats(episodes).hook;
  },

  calculateHabitBreakRisk(episodes) {
    if (!episodes || episodes.length < 2) return 0;
    const median = this.calculateMedian(episodes);
    let currentChain = 0;
    let maxChain = 0;
    for (let i = 0; i < episodes.length; i += 1) {
      if (episodes[i].score < median) {
        currentChain += 1;
        if (currentChain > maxChain) maxChain = currentChain;
      } else {
        currentChain = 0;
      }
    }
    return Math.round(((maxChain / episodes.length) * 10) * 10) / 10;
  },

  calculatePeakScore(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    return this.getEpisodeScoreRange(episodes).max;
  },

  calculateFinaleStrength(episodes) {
    const n = episodes?.length || 0;
    if (n < 2) return 50;
    let difference;
    if (n < 4) {
      difference = episodes[n - 1].score - averageSlice(episodes, 0, n - 1);
    } else {
      const quarterLength = Math.ceil(n / 4);
      const split = n - quarterLength;
      difference = averageSlice(episodes, split, n) - averageSlice(episodes, 0, split);
    }
    const rawScore = Math.max(0, Math.min(100, 50 + (difference * 25)));
    return Math.round(this.applyCenteredStrictness(rawScore, { min: 0, max: 100, center: 50 }));
  },

  calculateWorthFinishing(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    return this._worthFinishing(
      this.calculateFinaleStrength(episodes),
      this.calculateMomentum(episodes),
      this.calculateNarrativeAcceleration(episodes)
    );
  },

  _worthFinishing(finaleStrength, momentum, narrativeAcceleration) {
    const momentumScore = this.clamp((momentum + 100) / 2, 0, 100);
    const accelScore = ((this.clamp(narrativeAcceleration, -0.2, 0.2) + 0.2) / 0.4) * 100;
    return this.strictPercent(this.clamp((finaleStrength * 0.5) + (momentumScore * 0.3) + (accelScore * 0.2), 0, 100));
  },

  countPeakEpisodes(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    let count = 0;
    for (let i = 0; i < episodes.length; i += 1) if (episodes[i].score === 5) count += 1;
    return count;
  },

  calculateMomentum(episodes, precomputedAvg) {
    const n = episodes?.length || 0;
    if (n < 4) return 0;
    const globalAvg = precomputedAvg !== undefined ? precomputedAvg : this.calculateAverage(episodes);
    const last3Avg = (episodes[n - 3].score + episodes[n - 2].score + episodes[n - 1].score) / 3;
    const diff = last3Avg - globalAvg;
    return normalizeZero(Math.round(Math.max(-100, Math.min(100, diff * 50)) + 1e-9));
  },

  calculateNarrativeAcceleration(episodes) {
    const n = episodes?.length || 0;
    if (n < 6) return 0;
    return round2(linearRegressionSlope(episodes, Math.floor(n / 2), n));
  },

  calculateComfortScore(episodes) {
    if (!episodes || episodes.length === 0) return 0;
    return this._comfortScore(
      this.calculateFlowState(episodes),
      this.calculateEmotionalStability(episodes),
      this.calculateBarrierToEntry(episodes),
      this.countStressSpikes(episodes)
    );
  },

  _comfortScore(flowState, emotionalStability, barrierToEntry, stressSpikeRate) {
    const barrierScore = 100 - this.clamp((Math.min(barrierToEntry, 2) / 2) * 100, 0, 100);
    const stressScore = 100 - this.clamp((Math.min(stressSpikeRate, 5) / 5) * 100, 0, 100);
    return this.strictPercent(this.clamp((flowState * 0.4) + (emotionalStability * 0.3) + (barrierScore * 0.2) + (stressScore * 0.1), 0, 100));
  },

  countStressSpikes(episodes) {
    const n = episodes?.length || 0;
    if (n < 2) return 0;
    let spikes = 0;
    for (let i = 1; i < n; i += 1) {
      if (episodes[i - 1].score - episodes[i].score >= 1.5) spikes += 1;
    }
    return Math.round(((spikes / n) * 10) * 10) / 10;
  },

  calculateEmotionalStability(episodes) {
    const n = episodes?.length || 0;
    if (n < 2) return 100;
    let totalChange = 0;
    for (let i = 1; i < n; i += 1) totalChange += Math.abs(episodes[i].score - episodes[i - 1].score);
    return this.strictPercent((1 - (totalChange / (n - 1) / 4)) * 100);
  },

  calculateBarrierToEntry(episodes) {
    const n = episodes?.length || 0;
    if (n === 0) return 0;
    const len = Math.min(5, n);
    let sum = 0;
    for (let i = 0; i < len; i += 1) sum += episodes[i].score;
    const avg = sum / len;
    let sumSq = 0;
    for (let i = 0; i < len; i += 1) {
      const diff = episodes[i].score - avg;
      sumSq += diff * diff;
    }
    return round2(Math.sqrt(sumSq / len));
  },

  calculateFlowState(episodes) {
    const n = episodes?.length || 0;
    if (n < 2) return 100;
    let sumSq = 0;
    for (let i = 1; i < n; i += 1) {
      const diff = episodes[i].score - episodes[i - 1].score;
      sumSq += diff * diff;
    }
    return this.strictPercent((1 - (sumSq / (16 * (n - 1)))) * 100);
  },

  calculateQualityTrend(episodes) {
    const n = episodes?.length || 0;
    if (n < 3) return { slope: 0, direction: 'stable' };
    const roundedSlope = round2(linearRegressionSlope(episodes, 0, n));
    const direction = roundedSlope > 0.05 ? 'improving' : roundedSlope < -0.05 ? 'declining' : 'stable';
    return { slope: roundedSlope, direction };
  },

  detectQualityDips(episodes, precomputedAvg) {
    const n = episodes?.length || 0;
    if (n < 3) return [];
    const avg = precomputedAvg !== undefined ? precomputedAvg : this.calculateAverage(episodes);
    const dipThreshold = avg - 0.8;
    const dips = [];
    for (let i = 0; i < n; i += 1) {
      const score = episodes[i].score;
      if (score < dipThreshold) {
        dips.push({ episode: episodes[i].episode, score, deviation: round2(avg - score) });
      }
    }
    return dips;
  },

  calculateProductionQualityIndex(episodes, scoreProfile) {
    if (!episodes || episodes.length === 0) return 0;
    const avg = this.calculateAverage(episodes);
    return this._pqi(
      avg,
      this.calculateStdDev(episodes, avg),
      this.calculateQualityTrend(episodes),
      this.detectQualityDips(episodes, avg).length,
      this.calculateChurnRisk(episodes, scoreProfile).score,
      this.calculate3EpisodeHook(episodes)
    );
  },

  _pqi(avg, stdDev, trend, dipCount, churnRiskScore, hook) {
    const avgScore = (avg / 5) * 100;
    const consistencyScore = 100 - this.clamp((Math.min(stdDev, 2) / 2) * 100, 0, 100);
    const trendScore = ((this.clamp(trend.slope, -0.2, 0.2) + 0.2) / 0.4) * 100;
    const pqi = (avgScore * 0.35) + (consistencyScore * 0.15) + (trendScore * 0.2) + (hook * 0.15) + ((100 - churnRiskScore) * 0.15) - (dipCount * 3);
    return this.strictPercent(this.clamp(pqi, 0, 100));
  },

  calculateRollingAverage(episodes, windowSize = 3) {
    return computeRollingAverage(episodes, windowSize);
  },

  calculateControversyPotential(episodes) {
    if (!episodes || episodes.length < 3) return 0;
    const { min, max } = this.getEpisodeScoreRange(episodes);
    return this._controversy(min, max);
  },

  _controversy(min, max) {
    let controversy = ((max - min) / 4) * 50;
    const hasVeryLow = min <= 1.5;
    const hasVeryHigh = max >= 4.5;
    if (hasVeryLow && hasVeryHigh) controversy += 50;
    else if (hasVeryLow || hasVeryHigh) controversy += 25;
    return this.strictPercent(Math.min(100, controversy));
  },

  detectSharkJump(episodes, windowSize = 3) {
    if (!episodes || episodes.length < windowSize * 2) return null;
    return detectSharkJumpFromRolling(computeRollingAverage(episodes, windowSize));
  },

  _churnRisk(episodes, avgScore, thresholds) {
    const n = episodes.length;
    const dropThreshold = this.clamp(avgScore - 0.4, thresholds.p35, thresholds.p65);
    let run = 0;
    let worstRun = 0;
    let previous = 0;
    for (let i = 0; i < n; i += 1) {
      const ep = episodes[i];
      const position = ep.episode ?? i + 1;
      if (position !== previous + 1 || ep.positionKnown === false) run = 0;
      const severity = this.clamp((dropThreshold - ep.score) / 1.5, 0, 1);
      run = severity > 0 ? run + severity : 0;
      if (run > worstRun) worstRun = run;
      previous = position;
    }
    const slumpPenalty = 50 * (1 - Math.exp(-worstRun / 3));
    const recentStart = n >= 2 ? n - 2 : 0;
    let recentSum = 0;
    for (let i = recentStart; i < n; i += 1) {
      recentSum += this.clamp((thresholds.p35 - episodes[i].score) / 1.5, 0, 1);
    }
    const recentPenalty = 30 * (recentSum / (n - recentStart));
    const avgPenalty = (1 - this.normalizeScore(avgScore)) * 35;
    const factors = [];
    if (slumpPenalty > 0) factors.push('Consecutive ratings below the catalog baseline');
    if (recentPenalty > 0) factors.push('Recent ratings below the catalog baseline');
    if (avgPenalty > 0) factors.push('Average rating below 5/5');

    const strictRisk = this.strictPercent(Math.min(100, slumpPenalty + recentPenalty + avgPenalty), true);
    const label = strictRisk > 75 ? 'Very high rating weakness'
      : strictRisk > 45 ? 'High rating weakness'
      : strictRisk > 20 ? 'Moderate rating weakness'
      : 'Low rating weakness';
    return { score: strictRisk, label, factors };
  },

  calculateChurnRisk(episodes, scoreProfile) {
    if (!episodes || episodes.length === 0) return { score: 0, label: 'Unknown', factors: [] };
    return this._churnRisk(episodes, this.calculateAverage(episodes), this.resolveScoreProfile(scoreProfile));
  },

  _retentionFromParts(episodes, hook, openingCoverage, churnRiskScore, momentum, finaleStrength) {
    const dropSafety = 100 - churnRiskScore;
    const momentumScore = this.clamp((momentum + 100) / 2, 0, 100);
    const endingHold = 100 + this.clamp(momentum, -100, 0);
    const baseEarlyScale = this.getEarlyPenaltyScale(episodes);
    const slowBurnSignal = this.getSlowBurnSignal({ momentumScore, finaleStrength });
    const earlyScale = this.clamp(baseEarlyScale + ((1 - baseEarlyScale) * (slowBurnSignal * 0.35)), 0, 1);
    const hookWeight = 0.35 * earlyScale * Math.min(1, openingCoverage);
    const scaleUp = (1 - hookWeight) / 0.65;
    return this.clamp((hook * hookWeight) + (dropSafety * 0.45 * scaleUp) + (endingHold * 0.2 * scaleUp), 0, 100);
  },

  _retentionFromNormalized(episodes, resolvedProfile) {
    const avg = this.calculateAverage(episodes);
    const { hook, openingCoverage } = this._openingStats(episodes);
    const churnRiskScore = this._churnRisk(episodes, avg, resolvedProfile).score;
    const momentum = this.calculateMomentum(episodes, avg);
    const finaleStrength = this.calculateFinaleStrength(episodes);
    return this._retentionFromParts(episodes, hook, openingCoverage, churnRiskScore, momentum, finaleStrength);
  },

  calculateRetentionScore(episodes, scoreProfile) {
    if (!episodes || episodes.length === 0) return 0;
    return this._retentionFromNormalized(episodes, this.resolveScoreProfile(scoreProfile));
  },

  calculateRatingStrength(raw, weight, scoreProfile) {
    const safeRaw = Number.isFinite(raw) ? raw : 50;
    const safeWeight = Number.isFinite(weight) ? this.clamp(weight, 0, 1) : 0;
    const table = scoreProfile?.strengthQuantiles;
    const percentile = this.isValidStrengthQuantiles(table)
      ? this.rawToCatalogPercentile(round2HalfUp(safeRaw), table)
      : safeRaw;
    return this.clamp(Math.round(50 + (percentile - 50) * safeWeight), 1, 100);
  },

  getRatingEvidence(anime, episodes) {
    const totalEpisodes = getDeclaredEpisodeCount(anime);
    const ratedEpisodes = episodes.length;
    let highest = 0;
    let positionsKnown = true;
    const votes = [];
    for (let i = 0; i < ratedEpisodes; i += 1) {
      const ep = episodes[i];
      if (ep.episode > highest) highest = ep.episode;
      if (ep.positionKnown === false) positionsKnown = false;
      const v = ep.votes ?? ep.voteCount;
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) votes.push(v);
    }
    const coverage = ratedEpisodes / Math.max(totalEpisodes || highest, highest, 1);
    const medianVotes = votes.length ? this.calculatePercentile(votes, 50) : null;
    const status = String(anime?.status || anime?.metadata?.status || '').toLowerCase();
    const completion = (status === 'finished airing' || status === 'finished' || status === 'completed') ? 'finished'
      : (status === 'currently airing' || status === 'airing' || status === 'releasing') ? 'airing' : 'unknown';
    const sampleWeight = Math.min(1, ratedEpisodes / Math.min(totalEpisodes || 12, 12));
    const voteWeight = medianVotes === null ? 1 : Math.min(1, Math.sqrt(medianVotes / 20));
    return {
      ratedEpisodes,
      totalEpisodes,
      coverage: round2(coverage),
      positionsKnown,
      completion,
      medianVotes,
      limited: ratedEpisodes < Math.min(totalEpisodes || 12, 6) || coverage < 0.6 || !positionsKnown || (medianVotes !== null && medianVotes < 10),
      weight: sampleWeight * Math.sqrt(coverage) * voteWeight * (positionsKnown ? 1 : 0.5)
    };
  },

  calculateAllStats(anime, scoreProfile, options = {}) {
    const episodes = this.normalizeEpisodes(anime?.episodes || [], options);
    const profile = this.resolveScoreProfile(scoreProfile);
    const n = episodes.length;

    const directCandidates = [
      anime?.episodeCount, anime?.episodesCount, anime?.episodes_count,
      anime?.metadata?.episodeCount, anime?.metadata?.episodesCount, anime?.metadata?.episodes_count
    ];
    let directEpisodeCount = 0;
    for (let i = 0; i < directCandidates.length; i += 1) {
      const parsed = Number(directCandidates[i]);
      if (Number.isFinite(parsed) && parsed > 0) {
        const floored = Math.floor(parsed);
        if (floored > directEpisodeCount) directEpisodeCount = floored;
      }
    }

    const ratingEvidence = this.getRatingEvidence(anime, episodes);
    const malSatisfactionScore = Number.isFinite(anime?.communityScore) ? anime.communityScore : 0;

    if (n === 0) {
      return {
        average: 0, stdDev: 0, auc: 0,
        consistency: { label: 'Very Consistent', class: 'consistency-high' },
        scoreClass: 'score-poor', episodeCount: directEpisodeCount,
        highestScore: 0, lowestScore: 0, retentionScore: 0,
        ratingEvidence, scoringVersion: 3, malSatisfactionScore,
        reliabilityScore: 0, sessionSafety: 0, threeEpisodeHook: 0, habitBreakRisk: 0,
        peakScore: 0, finaleStrength: 50, worthFinishing: 0, peakEpisodeCount: 0,
        momentum: 0, narrativeAcceleration: 0, comfortScore: 0, stressSpikes: 0,
        emotionalStability: 100, barrierToEntry: 0, flowState: 100,
        qualityTrend: { slope: 0, direction: 'stable' }, qualityDips: [],
        productionQualityIndex: 0, rollingAverage: [], controversyPotential: 0,
        sharkJump: null, churnRisk: { score: 0, label: 'Unknown', factors: [] },
        slowBurn: { signal: 0, isActive: false, momentumScore: 50, finaleStrength: 50 }
      };
    }

    // Fused pass 1: sum, min, max, peak count, opening hook, observed max episode, adjacent diffs.
    let sum = 0;
    let min = Infinity;
    let max = -Infinity;
    let peakEpisodeCount = 0;
    let observedEpisodeCount = 0;
    let hookSum = 0;
    let hookCount = 0;
    let openingCount = 0;
    let totalAbsChange = 0;
    let sumAdjSq = 0;
    let spikes = 0;
    let prevScore = episodes[0].score;

    for (let i = 0; i < n; i += 1) {
      const ep = episodes[i];
      const s = ep.score;
      sum += s;
      if (s < min) min = s;
      if (s > max) max = s;
      if (s === 5) peakEpisodeCount += 1;
      const epNum = Number.isFinite(ep.episode) && ep.episode > 0 ? Math.floor(ep.episode) : i + 1;
      if (epNum > observedEpisodeCount) observedEpisodeCount = epNum;
      if (ep.positionKnown !== false) {
        const pos = ep.episode ?? i + 1;
        if (pos <= 3) {
          openingCount += 1;
          if (pos >= 1) {
            hookSum += s;
            hookCount += 1;
          }
        }
      }
      if (i > 0) {
        const diff = s - prevScore;
        totalAbsChange += diff < 0 ? -diff : diff;
        sumAdjSq += diff * diff;
        if (prevScore - s >= 1.5) spikes += 1;
        prevScore = s;
      }
    }

    const avg = Math.round((sum / n) * 100 + 1e-9) / 100;
    const auc = this.scoreToStrictPercent(sum / n);
    const stdDev = this.calculateStdDev(episodes, avg);
    const threeEpisodeHook = hookCount ? this.scoreToStrictPercent(hookSum / hookCount) : 0;
    const openingCoverage = openingCount / 3;
    const churnRisk = this._churnRisk(episodes, avg, profile);
    const sessionSafety = this._sessionSafety(episodes, avg, profile);
    const habitBreakRisk = this.calculateHabitBreakRisk(episodes);
    const reliabilityScore = this._reliability(episodes, threeEpisodeHook, openingCoverage, sessionSafety, churnRisk.score, habitBreakRisk);
    const momentum = this.calculateMomentum(episodes, avg);
    const momentumScore = this.clamp((momentum + 100) / 2, 0, 100);
    const finaleStrength = this.calculateFinaleStrength(episodes);
    const slowBurnSignal = this.getSlowBurnSignal({ momentumScore, finaleStrength });
    const rawRetention = this._retentionFromParts(episodes, threeEpisodeHook, openingCoverage, churnRisk.score, momentum, finaleStrength);
    const retentionScore = this.calculateRatingStrength(rawRetention, ratingEvidence.weight, profile);
    const narrativeAcceleration = this.calculateNarrativeAcceleration(episodes);
    const worthFinishing = this._worthFinishing(finaleStrength, momentum, narrativeAcceleration);
    const stressSpikes = n < 2 ? 0 : Math.round(((spikes / n) * 10) * 10) / 10;
    const emotionalStability = n < 2 ? 100 : this.strictPercent((1 - (totalAbsChange / (n - 1) / 4)) * 100);
    const flowState = n < 2 ? 100 : this.strictPercent((1 - (sumAdjSq / (16 * (n - 1)))) * 100);
    const barrierToEntry = this.calculateBarrierToEntry(episodes);
    const comfortScore = this._comfortScore(flowState, emotionalStability, barrierToEntry, stressSpikes);
    const qualityTrend = this.calculateQualityTrend(episodes);
    const qualityDips = this.detectQualityDips(episodes, avg);
    const productionQualityIndex = this._pqi(avg, stdDev, qualityTrend, qualityDips.length, churnRisk.score, threeEpisodeHook);
    const rollingAverage = computeRollingAverage(episodes, 3);
    const sharkJump = n >= 6 ? detectSharkJumpFromRolling(rollingAverage) : null;
    const controversyPotential = n >= 3 ? this._controversy(min, max) : 0;

    return {
      average: avg,
      stdDev,
      auc,
      consistency: this.getConsistencyRating(stdDev),
      scoreClass: this.getScoreColorClass(avg),
      episodeCount: Math.max(directEpisodeCount, observedEpisodeCount),
      highestScore: max,
      lowestScore: min,
      retentionScore,
      ratingEvidence,
      scoringVersion: 3,
      malSatisfactionScore,
      reliabilityScore,
      sessionSafety,
      threeEpisodeHook,
      habitBreakRisk,
      peakScore: max,
      finaleStrength,
      worthFinishing,
      peakEpisodeCount,
      momentum,
      narrativeAcceleration,
      comfortScore,
      stressSpikes,
      emotionalStability,
      barrierToEntry,
      flowState,
      qualityTrend,
      qualityDips,
      productionQualityIndex,
      rollingAverage,
      controversyPotential,
      sharkJump,
      churnRisk,
      slowBurn: {
        signal: round2(slowBurnSignal),
        isActive: slowBurnSignal > 0,
        momentumScore: Math.round(momentumScore),
        finaleStrength: Math.round(finaleStrength)
      }
    };
  }
};

export { Stats, StatsCalculationError };
