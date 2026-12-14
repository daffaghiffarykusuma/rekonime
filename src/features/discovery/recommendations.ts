// @ts-nocheck
import { CatalogPayload, getDeclaredEpisodeCount } from '../catalog/catalog-payload.ts';
import { BrowseFiltering } from './browse-filtering.ts';
import {
  buildCompletedSet,
  getFranchiseReason,
  isDiscoveryCandidateEligible
} from './recommendation-eligibility.ts';
import { getExperienceCues } from './experience-cues.ts';
import {
  getCommunityScoreClass,
  getEpisodeRatingStrengthClass,
  getRatingEvidenceLabel,
  getRatingSignals,
  hasEpisodeRatingEvidence
} from './rating-evidence.ts';

/**
 * Recommendations module for beginner-friendly anime suggestions
 */

const tagSetCache = new WeakMap();
const getCachedTagSet = (tags) => {
  if (!Array.isArray(tags) || tags.length === 0) return EMPTY_SET;
  let cached = tagSetCache.get(tags);
  if (!cached) {
    cached = new Set();
    for (let i = 0; i < tags.length; i += 1) {
      const label = String(tags[i] || '').trim();
      if (label) cached.add(label);
    }
    tagSetCache.set(tags, cached);
  }
  return cached;
};
const EMPTY_SET = new Set();

const themeIndexCache = new WeakMap();
const getThemeIndex = (animeList) => {
  let cached = themeIndexCache.get(animeList);
  if (cached && cached.length === animeList.length) return cached.byTheme;
  const byTheme = new Map();
  for (let i = 0; i < animeList.length; i += 1) {
    const anime = animeList[i];
    if (!anime) continue;
    const themes = getCachedTagSet(anime.themes);
    if (themes.size === 0 || getCachedTagSet(anime.genres).size === 0) continue;
    for (const theme of themes) {
      let list = byTheme.get(theme);
      if (!list) {
        list = [];
        byTheme.set(theme, list);
      }
      list.push(anime);
    }
  }
  themeIndexCache.set(animeList, { length: animeList.length, byTheme });
  return byTheme;
};

const Recommendations = {
  selectTopByScore(animeList, limit, scorer, { minScore = Number.NEGATIVE_INFINITY } = {}) {
    if (!Array.isArray(animeList) || animeList.length === 0) return [];
    if (!Number.isFinite(limit) || limit <= 0) return [];
    const maxItems = Math.floor(limit);
    const bestByGroup = new Map();

    for (let i = 0; i < animeList.length; i += 1) {
      const anime = animeList[i];
      const score = scorer(anime);
      if (!Number.isFinite(score) || score < minScore) continue;
      const group = anime.franchise?.id || anime.id || anime;
      const existing = bestByGroup.get(group);
      if (!existing || score > existing.score) {
        bestByGroup.set(group, { anime, score });
      }
    }

    const top = [];
    for (const entry of bestByGroup.values()) {
      if (top.length === maxItems && entry.score <= top[maxItems - 1].score) continue;
      let lo = 0;
      let hi = top.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (entry.score > top[mid].score) hi = mid;
        else lo = mid + 1;
      }
      top.splice(lo, 0, entry);
      if (top.length > maxItems) top.pop();
    }
    return top;
  },

  getExperienceCues(anime) {
    return getExperienceCues(anime);
  },

  getRecommendationDecision(animeList, {
    limit = 3,
    watchlistEntries = [] as any[]
  } = {}) {
    const completed = buildCompletedSet(watchlistEntries);
    const eligible = [];
    for (let i = 0; i < animeList.length; i += 1) {
      if (isDiscoveryCandidateEligible(animeList[i], completed)) eligible.push(animeList[i]);
    }
    const available = this.getRankedPicks(eligible, limit + 1);
    const recommendations = available.slice(0, limit);

    return {
      context: recommendations.some(anime => anime.tasteReason)
        ? 'Picks ranked using your saved taste and audience ratings.'
        : 'General picks ranked by episode ratings and community scores.',
      hasMore: available.length > limit,
      items: recommendations.map(anime => ({
        ...anime,
        franchiseReason: anime.franchiseReason || getFranchiseReason(anime),
        episodeSummary: this.getEpisodeSummary(anime),
        fitLabel: anime.tasteReason ? 'For your taste' : 'General pick',
        fitReason: anime.tasteReason || anime.reason || anime.franchiseReason || getFranchiseReason(anime),
        experienceCues: this.getExperienceCues(anime)
      }))
    };
  },

  getSimilarAnime(animeList, currentAnime, limit = 6, { excludeIds = null, completed = null } = {}) {
    if (!Array.isArray(animeList) || !currentAnime || !Number.isFinite(limit) || limit <= 0) return [];

    const baseGenres = getCachedTagSet(currentAnime.genres);
    const baseThemes = getCachedTagSet(currentAnime.themes);
    if (baseGenres.size === 0 || baseThemes.size === 0) return [];

    const baseRetention = this.getRetentionScore(currentAnime);
    const baseSatisfaction = this.getMalScore(currentAnime);
    const minSharedGenres = baseGenres.size >= 2 ? 2 : 1;
    const currentId = currentAnime.id;

    // Candidate lookup via inverted theme index avoids scanning the full catalog.
    const byTheme = getThemeIndex(animeList);
    const seen = new Set();
    const candidates = [];
    for (const theme of baseThemes) {
      const bucket = byTheme.get(theme);
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i += 1) {
        const anime = bucket[i];
        if (anime.id === currentId || seen.has(anime)) continue;
        seen.add(anime);
        candidates.push(anime);
      }
    }

    const strictMatches = [];
    const relaxedMatches = [];

    for (let i = 0; i < candidates.length; i += 1) {
      const anime = candidates[i];
      if (excludeIds && excludeIds.has(anime.id)) continue;
      if (completed && !isDiscoveryCandidateEligible(anime, completed)) continue;

      const candidateGenres = getCachedTagSet(anime.genres);
      const sharedGenres = [];
      for (const g of candidateGenres) if (baseGenres.has(g)) sharedGenres.push(g);
      if (sharedGenres.length === 0) continue;

      const candidateThemes = getCachedTagSet(anime.themes);
      const sharedThemes = [];
      for (const t of candidateThemes) if (baseThemes.has(t)) sharedThemes.push(t);
      if (sharedThemes.length === 0) continue;

      const genreScore = sharedGenres.length / (baseGenres.size + candidateGenres.size - sharedGenres.length);
      const themeScore = sharedThemes.length / (baseThemes.size + candidateThemes.size - sharedThemes.length);
      const similarityScore = (genreScore + themeScore) / 2;

      const retentionAlignment = this.computeAlignmentScore(baseRetention, this.getRetentionScore(anime), 100);
      const satisfactionAlignment = this.computeAlignmentScore(baseSatisfaction, this.getMalScore(anime), 10);
      const alignmentScore = this.combineAlignmentScores(retentionAlignment, satisfactionAlignment);
      const compositeScore = (similarityScore * 0.6) + (alignmentScore * 0.4);

      const entry = {
        anime,
        sharedGenres,
        sharedThemes,
        retentionAlignment,
        satisfactionAlignment,
        similarityScore,
        score: compositeScore
      };

      if (sharedGenres.length >= minSharedGenres) strictMatches.push(entry);
      else relaxedMatches.push(entry);
    }

    const byScore = (a, b) => b.score - a.score;
    strictMatches.sort(byScore);
    if (strictMatches.length >= limit) return strictMatches.slice(0, limit);
    relaxedMatches.sort(byScore);
    return strictMatches.concat(relaxedMatches).slice(0, limit);
  },

  scoreAnime(anime) {
    const retentionScore = Number.isFinite(anime?.stats?.retentionScore) ? anime.stats.retentionScore : 0;
    const malSatisfactionScore = Number.isFinite(anime?.communityScore) ? anime.communityScore : 0;
    return (retentionScore * 0.75) + (malSatisfactionScore * 10 * 0.25);
  },

  getEpisodeCount(anime) {
    return CatalogPayload.getEpisodeCount(anime);
  },

  getEpisodeSummary(anime) {
    // Normalized episodeCount includes observed episodes. Rating evidence retains
    // the declared total, so never treat the normalized count as a final total.
    const evidence = anime?.stats?.ratingEvidence;
    const declared = evidence ? Number(evidence.totalEpisodes) : getDeclaredEpisodeCount(anime);
    if (Number.isFinite(declared) && declared > 0) return `${Math.floor(declared)} episodes listed`;
    const observed = this.getEpisodeCount(anime);
    return observed > 0 ? `Through episode ${observed} observed · total unknown` : 'Episode count unknown';
  },

  /**
   * Generate a simple recommendation reason
   * @param {Object} anime - Anime object with stats
   * @returns {string} Reason string
   */
  getRecommendationReason(anime) {
    const reasons = [];
    const retentionScore = Number.isFinite(anime?.stats?.retentionScore) ? anime.stats.retentionScore : null;
    const malSatisfactionScore = Number.isFinite(anime?.communityScore) ? anime.communityScore : null;
    const hasEpisodes = this.getEpisodeCount(anime) > 0;
    const churnRiskScore = Number.isFinite(anime?.stats?.churnRisk?.score) ? anime.stats.churnRisk.score : null;
    const hookScore = Number.isFinite(anime?.stats?.threeEpisodeHook) ? anime.stats.threeEpisodeHook : null;
    const finishScore = Number.isFinite(anime?.stats?.worthFinishing) ? anime.stats.worthFinishing : null;
    const flowScore = Number.isFinite(anime?.stats?.flowState) ? anime.stats.flowState : null;

    const evidence = anime?.stats?.ratingEvidence;
    if (!hasEpisodes || !anime?.stats || evidence?.ratedEpisodes === 0) {
      if (malSatisfactionScore !== null && malSatisfactionScore >= 8.1) {
        return 'A clear community favorite';
      }
      return 'Episode rating data unavailable';
    }

    if (evidence?.limited) return 'Limited episode rating data';

    // One phrase per idea: "few weak episodes" and "consistent ratings" describe the
    // same steadiness, so they share a single reason instead of reading as a repeat.
    const steady = (churnRiskScore !== null && churnRiskScore <= 25) || (flowScore !== null && flowScore >= 85);
    if (hookScore !== null && hookScore >= 80) reasons.push('Strong opening episodes');
    if (finishScore !== null && finishScore >= 70) reasons.push('Later episodes rate even higher');
    if (steady) reasons.push('Few dips in episode ratings');
    if (retentionScore !== null && retentionScore >= 85) reasons.push('Strong episode ratings throughout');
    if (malSatisfactionScore !== null && malSatisfactionScore >= 8.1) reasons.push('Widely praised by viewers');

    if (reasons.length === 0) {
      return 'A dependable next watch';
    }

    const [first, second] = reasons;
    return second ? `${first} and ${second.charAt(0).toLowerCase()}${second.slice(1)}` : first;
  },

  /**
   * Get sort options for the catalog
   * @returns {Array} Sort option objects
   */
  getSortOptions() {
    return BrowseFiltering.getSortOptions();
  },

  /**
   * Get badges for an anime card
   * @param {Object} anime - Anime object with stats
   * @returns {Array} Badge objects
   */
  getBadges(anime) {
    const badges = [];
    const retentionScore = Number.isFinite(anime?.stats?.retentionScore) ? anime.stats.retentionScore : null;
    const malSatisfactionScore = Number.isFinite(anime?.communityScore) ? anime.communityScore : null;
    const hasEpisodes = this.getEpisodeCount(anime) > 0;
    const hookScore = Number.isFinite(anime?.stats?.threeEpisodeHook) ? anime.stats.threeEpisodeHook : null;

    if (hasEpisodes && retentionScore !== null && retentionScore >= 85) {
      badges.push({ label: 'Strong episode ratings', class: 'badge-retention' });
    }
    if (malSatisfactionScore !== null && malSatisfactionScore >= 8.5) {
      badges.push({ label: 'Viewer favorite', class: 'badge-satisfaction' });
    }
    if (hasEpisodes && hookScore !== null && hookScore >= 80) {
      badges.push({ label: 'Strong opening episodes', class: 'badge-strong-start' });
    }
    if (hasEpisodes && retentionScore !== null && retentionScore >= 80 && (malSatisfactionScore === null || malSatisfactionScore < 7.2)) {
      badges.push({ label: 'Underrated standout', class: 'badge-hidden-gem' });
    }

    return badges.slice(0, 2);
  },

  /**
   * Get stats for card display
   * @param {Object} anime - Anime object with stats
   * @returns {Array} Stat objects
   */
  // Presentation reads go through the rating evidence read model (rating-evidence.ts);
  // ranking continues to use its existing inputs.
  getRatingEvidenceLabel(anime) {
    return getRatingEvidenceLabel(anime);
  },

  getPresentationEpisodeScore(anime) {
    return getRatingSignals(anime).episodeRatingStrength;
  },

  getCardStats(anime) {
    const episodeCount = this.getEpisodeCount(anime);
    const retentionScore = this.getPresentationEpisodeScore(anime);
    const malSatisfactionScore = Number.isFinite(anime?.communityScore) ? anime.communityScore : null;

    return [
      {
        label: 'Episode Rating Strength',
        value: retentionScore !== null ? retentionScore : 'N/A',
        suffix: '/100',
        class: this.getRetentionClass(retentionScore),
        tooltip: {
          title: 'Episode Rating Strength',
          text: "Ranks a title's episode ratings against the catalog: 80 means it rates above about 80% of titles. Sparse ratings are pulled toward 50, the catalog median. It is not a completion probability."
        }
      },
      {
        label: 'Community Score (MAL)',
        value: malSatisfactionScore !== null ? malSatisfactionScore.toFixed(1) : 'N/A',
        suffix: '/10',
        class: this.getMalSatisfactionClass(malSatisfactionScore),
        tooltip: {
          title: 'Community Score (MAL)',
          text: 'Audience rating from MyAnimeList on a /10 scale.'
        }
      },
      {
        label: 'Episodes',
        value: episodeCount || 'N/A',
        suffix: '',
        class: '',
        tooltip: null
      }
    ];
  },

  /**
   * Normalize tag lists into a set of clean labels
   * @param {Array} tags - Raw tag list
   * @returns {Set} Unique tag labels
   */
  normalizeTagSet(tags) {
    if (!Array.isArray(tags)) return new Set();
    const set = new Set();
    tags.forEach(tag => {
      const label = String(tag || '').trim();
      if (label) {
        set.add(label);
      }
    });
    return set;
  },

  /**
   * Get shared tags between the base set and a candidate list
   * @param {Set} baseSet - Base tag set
   * @param {Array} candidateTags - Candidate tag list
   * @returns {Array} Shared tag labels
   */
  getSharedTags(baseSet, candidateTags) {
    if (!baseSet || baseSet.size === 0 || !Array.isArray(candidateTags)) return [];
    const seen = new Set();
    const shared = [];
    candidateTags.forEach(tag => {
      const label = String(tag || '').trim();
      if (!label || !baseSet.has(label) || seen.has(label)) return;
      seen.add(label);
      shared.push(label);
    });
    return shared;
  },

  /**
   * Get finish-rate source score if available
   * @param {Object} anime - Anime object
   * @returns {number|null} Finish-rate source score
   */
  getRetentionScore(anime) {
    const score = anime?.stats?.retentionScore;
    if (!Number.isFinite(score)) return null;
    if (anime?.episodeCount > 0 || anime?.stats?.episodeCount > 0 || anime?.episodes?.length > 0) return score;
    return this.getEpisodeCount(anime) > 0 ? score : null;
  },

  // Presentation availability only. A declared episode total is not rating evidence.
  hasEpisodeRatingEvidence(anime) {
    return hasEpisodeRatingEvidence(anime);
  },

  /**
   * Get satisfaction (MAL) score if available
   * @param {Object} anime - Anime object
   * @returns {number|null} MAL score
   */
  getMalScore(anime) {
    const score = anime?.communityScore;
    return Number.isFinite(score) ? score : null;
  },

  /**
   * Compute alignment between two scores on a fixed scale
   * @param {number|null} base - Base score
   * @param {number|null} candidate - Candidate score
   * @param {number} max - Max scale value
   * @returns {number|null} Alignment score
   */
  computeAlignmentScore(base, candidate, max) {
    if (!Number.isFinite(base) || !Number.isFinite(candidate) || !Number.isFinite(max) || max <= 0) {
      return null;
    }
    const delta = Math.abs(base - candidate);
    const clamped = Math.min(delta, max);
    return 1 - (clamped / max);
  },

  /**
   * Combine retention and satisfaction alignment into a single score
   * @param {number|null} retentionAlignment - Alignment score for retention
   * @param {number|null} satisfactionAlignment - Alignment score for satisfaction
   * @returns {number} Combined alignment score
   */
  combineAlignmentScores(retentionAlignment, satisfactionAlignment) {
    let score = 0;
    let weight = 0;
    if (Number.isFinite(retentionAlignment)) {
      score += retentionAlignment * 0.6;
      weight += 0.6;
    }
    if (Number.isFinite(satisfactionAlignment)) {
      score += satisfactionAlignment * 0.4;
      weight += 0.4;
    }
    if (weight === 0) return 0;
    return score / weight;
  },

  /**
   * Compute similarity score based on shared tag coverage
   * @param {number} baseGenreCount - Number of base genres
   * @param {number} baseThemeCount - Number of base themes
   * @param {number} sharedGenreCount - Number of shared genres
   * @param {number} sharedThemeCount - Number of shared themes
   * @returns {number} Similarity score
   */
  computeSimilarityScore(baseGenres, candidateGenres, baseThemes, candidateThemes) {
    const genreScore = this.computeJaccardScore(baseGenres, candidateGenres);
    const themeScore = this.computeJaccardScore(baseThemes, candidateThemes);
    return (genreScore + themeScore) / 2;
  },

  /**
   * Compute Jaccard similarity score between two tag sets
   * @param {Set} baseSet - Base tag set
   * @param {Set} candidateSet - Candidate tag set
   * @returns {number} Similarity score
   */
  computeJaccardScore(baseSet, candidateSet) {
    if (!baseSet || !candidateSet || baseSet.size === 0 || candidateSet.size === 0) {
      return 0;
    }
    let intersection = 0;
    baseSet.forEach(tag => {
      if (candidateSet.has(tag)) {
        intersection += 1;
      }
    });
    const union = baseSet.size + candidateSet.size - intersection;
    if (union === 0) return 0;
    return intersection / union;
  },

  /**
   * Map finish-rate score to CSS class
   * @param {number|null} value - Finish-rate score
   * @returns {string} CSS class name
   */
  getRetentionClass(value) {
    return getEpisodeRatingStrengthClass(value);
  },

  /**
   * Map Satisfaction (MAL) score to CSS class
   * @param {number|null} value - Satisfaction score
   * @returns {string} CSS class name
   */
  getMalSatisfactionClass(value) {
    return getCommunityScoreClass(value);
  },

  /**
   * Score a pick from episode rating strength, community score, and saved taste
   */
  scorePick(anime) {
    const retentionScore = Number.isFinite(anime?.stats?.retentionScore) ? anime.stats.retentionScore : 0;
    const communityScore = Number.isFinite(anime?.communityScore) ? anime.communityScore : 0;
    const tasteScore = Number.isFinite(anime?.tasteScore) ? anime.tasteScore : 0;
    return (retentionScore * 0.75) + (communityScore * 10 * 0.25) + (tasteScore * 2);
  },

  /**
   * Get the top picks, one per franchise
   */
  getRankedPicks(animeList, limit = 6) {
    if (!animeList || animeList.length === 0) return [];
    const top = this.selectTopByScore(animeList, limit, anime => this.scorePick(anime), { minScore: 0.0001 });
    return top.map(entry => ({
      ...entry.anime,
      reason: this.getRecommendationReason(entry.anime)
    }));
  },

  // ==========================================
  // Because You Watched (Gap C5)
  // ==========================================

  /**
   * Get personalized "Because You Watched" recommendations
   * @param {Array} animeList - Full catalog
   * @param {Array} watchlistIds - User's watchlist anime IDs
   * @param {number} limit - Max recommendations
   * @returns {Object} { recommendations: Array, basedOn: Object }
   */
  getBecauseYouWatched(animeList, watchlistIds, limit = 6, watchlistEntries = [] as any[]) {
    if (!Array.isArray(animeList) || !watchlistIds || watchlistIds.length === 0) {
      return { recommendations: [], basedOn: null };
    }

    const watchlistSet = new Set(watchlistIds);
    const byId = new Map();
    for (let i = 0; i < animeList.length; i += 1) {
      const a = animeList[i];
      if (a && watchlistSet.has(a.id)) byId.set(a.id, a);
    }
    const watchedAnime = [];
    for (let i = 0; i < watchlistIds.length; i += 1) {
      const match = byId.get(watchlistIds[i]);
      if (match) watchedAnime.push(match);
    }

    if (watchedAnime.length === 0) {
      return { recommendations: [], basedOn: null };
    }

    const seedAnime = this.selectSeedAnime(watchedAnime);
    const completed = buildCompletedSet(watchlistEntries);
    const similarResults = this.getSimilarAnime(animeList, seedAnime, limit + 5, {
      excludeIds: watchlistSet,
      completed
    });

    const franchises = new Set();
    const filtered = [];
    for (let i = 0; i < similarResults.length && filtered.length < limit; i += 1) {
      const r = similarResults[i];
      const group = r.anime.franchise?.id || r.anime.id;
      if (watchlistSet.has(r.anime.id) || franchises.has(group)) continue;
      franchises.add(group);
      filtered.push(r);
    }

    return {
      recommendations: filtered.map(r => ({
        ...r.anime,
        franchiseReason: getFranchiseReason(r.anime),
        reason: this.getPersonalizedReason(r, seedAnime),
        matchDetails: {
          sharedGenres: r.sharedGenres,
          sharedThemes: r.sharedThemes,
          retentionAlignment: r.retentionAlignment,
          satisfactionAlignment: r.satisfactionAlignment
        }
      })),
      basedOn: seedAnime
    };
  },

  /**
   * Select the best seed anime from watchlist
   */
  selectSeedAnime(watchlistAnime) {
    // Prefer anime with both genres and themes
    const withTags = watchlistAnime.filter(a =>
      a.genres?.length > 0 && a.themes?.length > 0
    );

    if (withTags.length === 0) {
      return watchlistAnime[0];
    }

    // Score each by how good it is for recommendations
    const scored = withTags.map(anime => {
      let score = 0;

      // Prefer anime with diverse tags
      score += (anime.genres?.length || 0) * 10;
      score += (anime.themes?.length || 0) * 10;

      // Prefer higher quality anime
      score += (anime.stats?.retentionScore || 0) * 0.5;
      score += (anime.communityScore || 0) * 5;

      return { anime, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return scored[0].anime;
  },

  /**
   * Generate personalized reason text
   */
  getPersonalizedReason(similarityResult, seedAnime) {
    const { sharedGenres, sharedThemes, similarityScore } = similarityResult;

    // High similarity
    if (similarityScore >= 0.7 && sharedGenres.length >= 2) {
      return `A close match to what you liked about ${seedAnime.title}`;
    }

    // Genre-focused
    if (sharedGenres.length >= 2 && sharedThemes.length === 0) {
      const genres = sharedGenres.slice(0, 2).join(' + ');
      return `Carries the same ${genres} energy as ${seedAnime.title}`;
    }

    // Theme-focused
    if (sharedThemes.length >= 2 && sharedGenres.length === 0) {
      const themes = sharedThemes.slice(0, 2).join(' + ');
      return `Shares the ${themes} appeal of ${seedAnime.title}`;
    }

    // Mixed
    if (sharedGenres.length > 0 && sharedThemes.length > 0) {
      return `A strong follow-up for fans of ${seedAnime.title}`;
    }

    return `Recommended because you watched ${seedAnime.title}`;
  }
};

export { Recommendations };
