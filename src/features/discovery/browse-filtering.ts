// @ts-nocheck
import { CatalogPayload } from '../catalog/catalog-payload.ts';
import { queueIdleTask as defaultQueueIdleTask, cancelIdleTask as defaultCancelIdleTask } from '../../shared/runtime/runtime-capabilities.ts';

const FILTER_PARAM_MAP = {
  seasonYear: 'season',
  year: 'year',
  studio: 'studio',
  source: 'source',
  genres: 'genre',
  themes: 'theme',
  demographic: 'demographic'
};

const SEARCH_PARAM = 'search';
const MAX_SEARCH_QUERY_LENGTH = 120;

const SORT_OPTIONS = Object.freeze([
  Object.freeze({ value: 'taste', label: 'Best fit for your taste' }),
  Object.freeze({ value: 'retention', label: 'Highest Episode Rating Strength (/100)' }),
  Object.freeze({ value: 'satisfaction', label: 'Highest Community Score (MAL, /10)' })
]);

const getSortOptions = () => SORT_OPTIONS.map((option) => ({ ...option }));

const getSearchQueryFromUrl = (sourceUrl, { fallbackHref = '' } = {}) => {
  try {
    const href = sourceUrl || fallbackHref || (typeof window !== 'undefined' ? window.location.href : '');
    if (!href) return '';
    const url = new URL(href);
    return String(url.searchParams.get(SEARCH_PARAM) || '').slice(0, MAX_SEARCH_QUERY_LENGTH).trim();
  } catch {
    return '';
  }
};

const stripBrowseParamsFromUrl = (url) => {
  if (!url?.searchParams) return url;
  Object.values(FILTER_PARAM_MAP).forEach((param) => url.searchParams.delete(param));
  url.searchParams.delete(SEARCH_PARAM);
  return url;
};

// Ranked views list titles without the ranked score after every scored title,
// including scored titles whose value is genuinely 0.
const getRankValueGetter = (metricKey) => (
  metricKey === 'satisfaction'
    ? (anime) => (Number.isFinite(anime?.communityScore) ? anime.communityScore : null)
    : (anime) => (Number.isFinite(anime?.stats?.retentionScore) ? anime.stats.retentionScore : null)
);

const compareRankValues = (aValue, bValue) => {
  if (aValue === null || bValue === null) return (aValue === null ? 1 : 0) - (bValue === null ? 1 : 0);
  return bValue - aValue;
};

const sortAnimeByMetric = (animeList = [], metricKey = 'taste', { scoreForTaste } = {}) => {
  if (!Array.isArray(animeList) || animeList.length === 0) return [];
  if (metricKey === 'taste' && typeof scoreForTaste === 'function') {
    // A stable sort keeps catalog order among equal taste and retention scores.
    const retention = (anime) => (Number.isFinite(anime?.stats?.retentionScore) ? anime.stats.retentionScore : null);
    return scoreForTaste(animeList)
      .sort((a, b) => b.tasteScore - a.tasteScore || compareRankValues(retention(a.anime), retention(b.anime)))
      .map((entry) => entry.anime);
  }
  const getValue = getRankValueGetter(metricKey);
  return [...animeList].sort((a, b) => compareRankValues(getValue(a), getValue(b)));
};

const insertTopK = (top, maxItems, item, compare) => {
  if (top.length === maxItems && compare(item, top[maxItems - 1]) >= 0) return;
  let lo = 0;
  let hi = top.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compare(item, top[mid]) < 0) hi = mid;
    else lo = mid + 1;
  }
  top.splice(lo, 0, item);
  if (top.length > maxItems) top.pop();
};

const selectTopAnimeByMetric = (animeList = [], metricKey = 'taste', limit = 1, { scoreForTaste } = {}) => {
  if (!Array.isArray(animeList) || animeList.length === 0) return [];
  if (Number.isFinite(limit) && limit <= 0) return [];
  const maxItems = Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : 1);
  if (metricKey === 'taste' && typeof scoreForTaste === 'function') {
    const scored = scoreForTaste(animeList);
    if (maxItems >= scored.length) {
      const retention = (anime) => (Number.isFinite(anime?.stats?.retentionScore) ? anime.stats.retentionScore : null);
      return scored
        .sort((a, b) => b.tasteScore - a.tasteScore || compareRankValues(retention(a.anime), retention(b.anime)))
        .map((entry) => entry.anime);
    }
    const compareTaste = (a, b) => (
      b.tasteScore - a.tasteScore
      || compareRankValues(a.retention, b.retention)
      || (a.idx - b.idx)
    );
    const top = [];
    for (let i = 0; i < scored.length; i += 1) {
      const entry = scored[i];
      const ret = Number.isFinite(entry.anime?.stats?.retentionScore) ? entry.anime.stats.retentionScore : null;
      insertTopK(top, maxItems, { anime: entry.anime, tasteScore: entry.tasteScore, retention: ret, idx: i }, compareTaste);
    }
    return top.map((entry) => entry.anime);
  }
  const getValue = getRankValueGetter(metricKey);
  const byValue = (a, b) => compareRankValues(a.value, b.value) || (a.idx - b.idx);
  const top = [];
  for (let i = 0; i < animeList.length; i += 1) {
    const anime = animeList[i];
    insertTopK(top, maxItems, { anime, value: getValue(anime), idx: i }, byValue);
  }
  return top.map((entry) => entry.anime);
};

const FILTER_TYPE_LABELS = {
  genres: 'Genre',
  themes: 'Theme',
  demographic: 'Demographic',
  seasonYear: 'Season',
  year: 'Year',
  studio: 'Studio',
  source: 'Source'
};

const FILTER_TYPES = Object.keys(FILTER_PARAM_MAP);

const getDefaultActiveFilters = () => FILTER_TYPES.reduce((filters, type) => {
  filters[type] = [];
  return filters;
}, {});

const getDefaultFilterOptions = () => getDefaultActiveFilters();

const cloneFilterMap = (map, fallback = getDefaultActiveFilters()) => {
  const next = {};
  Object.keys(fallback).forEach((key) => {
    const value = map?.[key];
    next[key] = Array.isArray(value) ? [...value] : [];
  });
  return next;
};

const parseFilterParamValues = (values, knownOptions = []) => {
  if (!Array.isArray(values)) return [];
  const knownLower = Array.isArray(knownOptions) && knownOptions.length > 0
    ? new Set(knownOptions.map((opt) => String(opt).trim().toLowerCase()))
    : null;
  const result = [];
  for (let i = 0; i < values.length; i += 1) {
    const raw = String(values[i] || '').trim();
    if (!raw) continue;
    // Preserve exact known facet values that themselves contain commas (e.g. "Studio A, Inc.").
    if (knownLower && knownLower.has(raw.toLowerCase())) {
      result.push(raw);
      continue;
    }
    const parts = raw.split(',');
    for (let j = 0; j < parts.length; j += 1) {
      const part = parts[j].trim();
      if (part) result.push(part);
    }
  }
  return result;
};

const normalizeFilterValues = (type, values, filterOptions = {}) => {
  const cleaned = Array.isArray(values) ? values : [];
  if (cleaned.length === 0) return [];

  const options = Array.isArray(filterOptions?.[type]) ? filterOptions[type] : [];
  const canonicalMap = new Map(options.map(option => [String(option).toLowerCase(), String(option)]));
  const results = [];
  const seen = new Set();

  for (const value of cleaned) {
    const raw = String(value || '').trim();
    if (!raw) continue;
    const normalized = raw.toLowerCase();
    const canonical = canonicalMap.size ? (canonicalMap.get(normalized) || raw) : raw;
    const key = canonical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    results.push(canonical);
  }

  return results;
};

const getFiltersFromUrl = (sourceUrl, { filterOptions = {}, fallbackHref = '' } = {}) => {
  const filters = getDefaultActiveFilters();

  try {
    const url = new URL(sourceUrl || fallbackHref);
    Object.entries(FILTER_PARAM_MAP).forEach(([type, param]) => {
      const values = parseFilterParamValues(url.searchParams.getAll(param), filterOptions?.[type]);
      filters[type] = normalizeFilterValues(type, values, filterOptions);
    });
  } catch (error) {
    return filters;
  }

  return filters;
};

const hasFilterParamsInUrl = (sourceUrl, { fallbackHref = '' } = {}) => {
  try {
    const url = new URL(sourceUrl || fallbackHref);
    return Object.values(FILTER_PARAM_MAP).some(param => url.searchParams.has(param));
  } catch (error) {
    return false;
  }
};

const areFiltersEqual = (left, right, filterTypes = FILTER_TYPES) => {
  for (const type of filterTypes) {
    const a = Array.isArray(left?.[type]) ? left[type] : [];
    const b = Array.isArray(right?.[type]) ? right[type] : [];
    const setA = new Set(a.map(value => String(value).toLowerCase()));
    const setB = new Set(b.map(value => String(value).toLowerCase()));
    if (setA.size !== setB.size) return false;
    for (const value of setB) {
      if (!setA.has(value)) return false;
    }
  }
  return true;
};

const getSortedFilterValues = (type, values, filterOptions = {}) => {
  const cleaned = Array.isArray(values) ? values.map(value => String(value)) : [];
  const unique = [...new Set(cleaned)];
  const options = Array.isArray(filterOptions?.[type]) ? filterOptions[type] : [];
  if (options.length === 0) {
    return unique.sort((a, b) => a.localeCompare(b));
  }
  const order = new Map(options.map((option, index) => [String(option), index]));
  return unique.sort((a, b) => {
    const orderA = order.has(a) ? order.get(a) : Number.POSITIVE_INFINITY;
    const orderB = order.has(b) ? order.get(b) : Number.POSITIVE_INFINITY;
    if (orderA !== orderB) return orderA - orderB;
    return a.localeCompare(b);
  });
};

const setFiltersOnUrl = (url, filters, { filterOptions = {} } = {}) => {
  if (!url) return;
  Object.values(FILTER_PARAM_MAP).forEach(param => url.searchParams.delete(param));
  Object.entries(FILTER_PARAM_MAP).forEach(([type, param]) => {
    const values = getSortedFilterValues(type, filters?.[type] || [], filterOptions);
    values.forEach(value => url.searchParams.append(param, value));
  });
};

const getActiveFilterGroups = (activeFilters, filterTypeLabels = FILTER_TYPE_LABELS) => {
  const groups = [];
  Object.entries(activeFilters || {}).forEach(([type, values]) => {
    const cleaned = (Array.isArray(values) ? values : [])
      .map(value => String(value ?? '').trim())
      .filter(Boolean);
    if (cleaned.length === 0) return;
    groups.push({
      type,
      label: Object.prototype.hasOwnProperty.call(filterTypeLabels, type) ? filterTypeLabels[type] : type,
      values: cleaned
    });
  });
  return groups;
};

const buildFilterMeta = ({
  activeFilters,
  searchQuery = '',
  filterTypeLabels = FILTER_TYPE_LABELS,
  siteName,
  defaultTitle,
  defaultDescription,
  buildMetaDescription = value => value
}) => {
  const groups = getActiveFilterGroups(activeFilters, filterTypeLabels);
  const trimmedSearch = String(searchQuery || '').trim();
  if (trimmedSearch.length >= 2) {
    groups.unshift({ type: 'search', label: 'Search', values: [trimmedSearch] });
  }
  const summary = groups.map(group => `${group.label}: ${group.values.join(', ')}`);
  const headline = summary.join(' | ');
  const title = headline ? `${headline} | ${siteName}` : defaultTitle || siteName;
  const prefix = headline ? `Anime filtered by ${summary.join(', ')}.` : '';
  const description = buildMetaDescription(`${prefix} ${defaultDescription || ''}`.trim());
  return { title, description };
};

const extractFilterOptions = (animeData = []) => {
  const seasonYears = new Set();
  const years = new Set();
  const studios = new Set();
  const sources = new Set();
  const genres = new Set();
  const themes = new Set();
  const demographics = new Set();

  animeData.forEach(anime => {
    if (anime?.year && anime?.season) {
      seasonYears.add(`${anime.season} ${anime.year}`);
    }
    if (anime?.year) years.add(anime.year);
    if (anime?.studio) {
      if (Array.isArray(anime.studio)) {
        anime.studio.forEach(studio => studios.add(studio));
      } else {
        studios.add(anime.studio);
      }
    }
    if (anime?.source) sources.add(anime.source);
    if (anime?.genres) anime.genres.forEach(genre => genres.add(genre));
    if (anime?.themes) anime.themes.forEach(theme => themes.add(theme));
    if (anime?.demographic) demographics.add(anime.demographic);
  });

  const seasonOrder = { Winter: 0, Spring: 1, Summer: 2, Fall: 3 };
  const seasonRank = (name) => (Object.prototype.hasOwnProperty.call(seasonOrder, name) ? seasonOrder[name] : -1);
  const sortedSeasonYears = [...seasonYears].sort((a, b) => {
    const [seasonA, yearA] = a.split(' ');
    const [seasonB, yearB] = b.split(' ');
    const numA = parseInt(yearA, 10) || 0;
    const numB = parseInt(yearB, 10) || 0;
    if (numA !== numB) return numB - numA;
    const rankDiff = seasonRank(seasonB) - seasonRank(seasonA);
    return rankDiff !== 0 ? rankDiff : a.localeCompare(b);
  });

  return {
    seasonYear: sortedSeasonYears,
    year: [...years].sort((a, b) => b - a),
    studio: [...studios].sort(),
    source: [...sources].sort(),
    genres: [...genres].sort(),
    themes: [...themes].sort(),
    demographic: [...demographics].sort()
  };
};

const hasActiveFilters = (activeFilters) => Object.values(activeFilters || {}).some(values =>
  Array.isArray(values) && values.length > 0
);

const compileActiveFilters = (activeFilters = {}) => ({
  seasonYear: activeFilters.seasonYear?.length > 0 ? new Set(activeFilters.seasonYear.map(String)) : null,
  year: activeFilters.year?.length > 0 ? new Set(activeFilters.year.map(String)) : null,
  studio: activeFilters.studio?.length > 0 ? new Set(activeFilters.studio) : null,
  source: activeFilters.source?.length > 0 ? new Set(activeFilters.source) : null,
  genres: activeFilters.genres?.length > 0 ? activeFilters.genres : null,
  themes: activeFilters.themes?.length > 0 ? activeFilters.themes : null,
  demographic: activeFilters.demographic?.length > 0 ? new Set(activeFilters.demographic) : null
});

const matchesCompiledFilters = (anime, compiled) => {
  if (compiled.seasonYear && !compiled.seasonYear.has(`${anime?.season} ${anime?.year}`)) return false;
  if (compiled.year && !compiled.year.has(String(anime?.year))) return false;
  if (compiled.studio) {
    const studio = anime?.studio;
    if (Array.isArray(studio)) {
      let matched = false;
      for (let i = 0; i < studio.length; i += 1) {
        if (compiled.studio.has(studio[i])) { matched = true; break; }
      }
      if (!matched) return false;
    } else if (!compiled.studio.has(studio)) {
      return false;
    }
  }
  if (compiled.source && !compiled.source.has(anime?.source)) return false;
  if (compiled.genres) {
    const g = anime?.genres;
    if (!g) return false;
    for (let i = 0; i < compiled.genres.length; i += 1) {
      if (!g.includes(compiled.genres[i])) return false;
    }
  }
  if (compiled.themes) {
    const t = anime?.themes;
    if (!t) return false;
    for (let i = 0; i < compiled.themes.length; i += 1) {
      if (!t.includes(compiled.themes[i])) return false;
    }
  }
  if (compiled.demographic && !compiled.demographic.has(anime?.demographic)) return false;
  return true;
};

const matchesActiveFilters = (anime, activeFilters = {}) => matchesCompiledFilters(anime, compileActiveFilters(activeFilters));

const prepareSearchQuery = (query) => {
  const normalized = CatalogPayload.normalizeSearchQuery(query);
  const loose = CatalogPayload.normalizeSearchQuery(query, { stripPunctuation: true });
  const compact = CatalogPayload.normalizeSearchQuery(query, { stripPunctuation: true, compact: true });
  return { normalized, loose, compact, tokens: loose.split(' ').filter(Boolean) };
};

const getSearchIndex = (anime) => {
  if (anime?.searchIndex) return anime.searchIndex;
  const index = CatalogPayload.buildSearchIndex(anime?.title, anime?.titleEnglish, anime?.titleJapanese);
  if (anime) {
    anime.searchIndex = index;
    anime.searchText = CatalogPayload.mergeSearchText(anime.searchText, index);
  }
  return index;
};

const scoreSearchMatch = (index, queryInfo) => {
  if (!index || !queryInfo) return 0;
  const { normalized, loose, compact, tokens } = queryInfo;
  if (!normalized && !loose && !compact) return 0;
  const variants = index.variants || [];
  const vLen = variants.length;
  for (let i = 0; i < vLen; i += 1) {
    const v = variants[i];
    if (v === normalized || v === loose) return 100;
  }
  for (let i = 0; i < vLen; i += 1) {
    const v = variants[i];
    if (v.startsWith(normalized) || v.startsWith(loose)) return 90;
  }
  for (let i = 0; i < vLen; i += 1) {
    const v = variants[i];
    if (v.includes(normalized) || v.includes(loose)) return 75;
  }
  const tokenSet = index.tokenSet;
  if (tokens.length > 0 && tokenSet) {
    let allTokens = true;
    for (let i = 0; i < tokens.length; i += 1) {
      if (!tokenSet.has(tokens[i])) { allTokens = false; break; }
    }
    if (allTokens) return tokens.length > 1 ? 70 : 60;
  }
  if (compact) {
    const compactVariants = index.compactVariants || [];
    for (let i = 0; i < compactVariants.length; i += 1) {
      if (compactVariants[i].includes(compact)) return 55;
    }
  }
  return 0;
};

const searchableBlobCache = new WeakMap();

const getSearchableBlob = (anime) => {
  const cached = searchableBlobCache.get(anime);
  if (cached && cached.searchText === anime.searchText && cached.title === anime.title && cached.studio === anime.studio) {
    return cached;
  }
  const parts = [];
  if (anime.searchText) parts.push(anime.searchText);
  if (anime.title) parts.push(anime.title);
  if (anime.titleEnglish) parts.push(anime.titleEnglish);
  if (anime.titleJapanese) parts.push(anime.titleJapanese);
  if (anime.studio) parts.push(Array.isArray(anime.studio) ? anime.studio.join(' ') : anime.studio);
  if (anime.source) parts.push(anime.source);
  if (anime.demographic) parts.push(anime.demographic);
  if (Array.isArray(anime.genres) && anime.genres.length) parts.push(anime.genres.join(' '));
  if (Array.isArray(anime.themes) && anime.themes.length) parts.push(anime.themes.join(' '));
  const raw = parts.join(' ');
  const looseText = CatalogPayload.normalizeSearchQuery(raw, { stripPunctuation: true });
  const compactText = looseText.replace(/\s+/g, '');
  const entry = { searchText: anime.searchText, title: anime.title, studio: anime.studio, looseText, compactText };
  searchableBlobCache.set(anime, entry);
  return entry;
};

const matchesSearch = (anime, queryInfo) => {
  if (!anime || !queryInfo) return false;
  if (scoreSearchMatch(getSearchIndex(anime), queryInfo) > 0) return true;
  const { looseText, compactText } = getSearchableBlob(anime);
  if (queryInfo.loose && looseText.includes(queryInfo.loose)) return true;
  if (queryInfo.compact && compactText.includes(queryInfo.compact)) return true;
  const tokens = queryInfo.tokens;
  if (tokens.length === 0) return false;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!looseText.includes(tokens[i])) return false;
  }
  return true;
};

const bigramIndexCache = new WeakMap();
const BIGRAM_INDEX_THRESHOLD = 200;

const getBigramIndex = (animeData) => {
  const cached = bigramIndexCache.get(animeData);
  if (cached && cached.length === animeData.length) return cached.postings;
  const postings = new Map();
  const seen = new Set();
  for (let i = 0; i < animeData.length; i += 1) {
    const anime = animeData[i];
    if (!anime) continue;
    // Ensure title searchIndex is merged into searchText before extracting compactText.
    getSearchIndex(anime);
    const { compactText } = getSearchableBlob(anime);
    const len = compactText.length;
    if (len < 2) continue;
    seen.clear();
    for (let j = 0; j < len - 1; j += 1) {
      const bg = compactText.slice(j, j + 2);
      if (seen.has(bg)) continue;
      seen.add(bg);
      let bucket = postings.get(bg);
      if (!bucket) {
        bucket = [];
        postings.set(bg, bucket);
      }
      bucket.push(anime);
    }
  }
  bigramIndexCache.set(animeData, { length: animeData.length, postings });
  return postings;
};

// Returns a sound superset of matching anime (zero false negatives) using the
// rarest bigram among query tokens (or compact query if no token has length >= 2).
const getSearchCandidates = (animeData, queryInfo) => {
  if (animeData.length < BIGRAM_INDEX_THRESHOLD) return animeData;
  const { tokens, compact } = queryInfo;
  const probeStrings = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].length >= 2) probeStrings.push(tokens[i]);
  }
  if (probeStrings.length === 0) return animeData;
  const postings = getBigramIndex(animeData);
  let smallest = null;
  for (let p = 0; p < probeStrings.length; p += 1) {
    const s = probeStrings[p];
    for (let j = 0; j < s.length - 1; j += 1) {
      const bucket = postings.get(s.slice(j, j + 2));
      if (!bucket) return [];
      if (smallest === null || bucket.length < smallest.length) {
        smallest = bucket;
        if (smallest.length <= 4) return smallest;
      }
    }
  }
  return smallest || animeData;
};

const filterBySearch = (animeData, query) => {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 2) return animeData;
  const queryInfo = prepareSearchQuery(trimmed);
  const candidates = getSearchCandidates(animeData, queryInfo);
  const out = [];
  for (let i = 0; i < candidates.length; i += 1) {
    if (matchesSearch(candidates[i], queryInfo)) out.push(candidates[i]);
  }
  return out;
};

const findSearchMatches = ({ animeData = [], query = '', limit = 8 } = {}) => {
  const trimmed = String(query || '').trim();
  if (trimmed.length < 2 || limit <= 0) return [];
  const queryInfo = prepareSearchQuery(trimmed);
  const candidates = getSearchCandidates(animeData, queryInfo);
  const maxItems = Math.floor(limit);
  const compare = (a, b) => b.score - a.score || a.title.localeCompare(b.title);
  const top = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const anime = candidates[i];
    const score = scoreSearchMatch(getSearchIndex(anime), queryInfo);
    if (score <= 0) continue;
    insertTopK(top, maxItems, { anime, score, title: String(anime.title || '') }, compare);
  }
  return top.map(item => item.anime);
};

const applyFilters = ({
  animeData = [],
  activeFilters = getDefaultActiveFilters(),
  searchQuery = ''
} = {}) => {
  let filteredByFacets = animeData;
  if (hasActiveFilters(activeFilters)) {
    const compiled = compileActiveFilters(activeFilters);
    filteredByFacets = [];
    for (let i = 0; i < animeData.length; i += 1) {
      if (matchesCompiledFilters(animeData[i], compiled)) filteredByFacets.push(animeData[i]);
    }
  }
  const filteredData = filterBySearch(filteredByFacets, searchQuery);
  return {
    filteredData,
    lastAppliedSearchQuery: String(searchQuery || '').trim().length >= 2 ? String(searchQuery || '').trim() : ''
  };
};

const toggleFilterValue = (activeFilters, type, value) => {
  const valueStr = String(value);
  const currentValues = Array.isArray(activeFilters?.[type]) ? activeFilters[type] : [];
  const index = currentValues.indexOf(valueStr);
  const nextValues = index > -1
    ? currentValues.filter(item => item !== valueStr)
    : [...currentValues, valueStr];
  const nextFilters = { ...cloneFilterMap(activeFilters), [type]: nextValues };
  return {
    activeFilters: nextFilters,
    isActive: nextValues.includes(valueStr),
    value: valueStr
  };
};

const getActiveFilterCount = (activeFilters) => Object.values(activeFilters || {}).reduce((total, values) => {
  if (!Array.isArray(values)) return total;
  return total + values.filter(value => value !== null && value !== undefined && value !== '').length;
}, 0);

const buildActiveFilterItems = ({
  activeFilters,
  searchQuery = '',
  filterTypeLabels = FILTER_TYPE_LABELS
}) => {
  const active = [];
  Object.entries(activeFilters || {}).forEach(([type, values]) => {
    (Array.isArray(values) ? values : []).forEach(value => {
      if (value === null || value === undefined || value === '') return;
      active.push({
        type,
        value,
        label: Object.prototype.hasOwnProperty.call(filterTypeLabels, type) ? filterTypeLabels[type] : type
      });
    });
  });
  const trimmedSearch = String(searchQuery || '').trim();
  if (trimmedSearch.length >= 2) {
    active.unshift({
      type: 'search',
      value: trimmedSearch,
      label: 'Search'
    });
  }
  return active;
};

const toggleSeasonYearValue = (activeFilters, seasonYear) => {
  const valueStr = String(seasonYear || '').trim();
  const currentValues = Array.isArray(activeFilters?.seasonYear) ? activeFilters.seasonYear : [];
  const nextValues = valueStr && !currentValues.includes(valueStr) ? [valueStr] : [];
  return {
    activeFilters: { ...cloneFilterMap(activeFilters), seasonYear: nextValues },
    isActive: nextValues.length > 0,
    value: valueStr
  };
};

const createBrowseViewFiltering = ({
  getAnimeData = null,
  scoreForTaste = null,
  searchMaxResults = 8,
  getLocationHref = () => (typeof window !== 'undefined' ? window.location.href : ''),
  history = null,
  normalizeHomePath = () => {},
  buildCanonicalUrl = (url) => url,
  setCanonicalUrl = () => {},
  isCatalogPage = () => true,
  queueIdleTask = defaultQueueIdleTask,
  cancelIdleTask = defaultCancelIdleTask
} = {}) => {
  let ownAnimeData = [];
  let filterOptions = getDefaultFilterOptions();
  let activeFilters = getDefaultActiveFilters();
  let filteredData = [];
  let currentSort = 'taste';
  let searchQuery = '';
  let lastAppliedSearchQuery = '';
  let sortedCache = null;
  let sortedKey = '';
  let sortedSource = null;
  let sortedIsPartial = false;
  let sortHandle = null;
  const headerSearchState = {
    query: '',
    results: [],
    activeIndex: -1
  };

  const resolveAnimeData = () => (typeof getAnimeData === 'function' ? (getAnimeData() || []) : ownAnimeData);
  const resolveHistory = () => history || (typeof window !== 'undefined' ? window.history : null);
  const resolveScoreForTaste = () => (typeof scoreForTaste === 'function' ? scoreForTaste : undefined);

  const invalidateSortCache = () => {
    sortedCache = null;
    sortedKey = '';
    sortedSource = null;
    sortedIsPartial = false;
    if (sortHandle) {
      cancelIdleTask(sortHandle);
      sortHandle = null;
    }
  };

  const setCatalog = (animeData = [], { resetFilters = false } = {}) => {
    ownAnimeData = Array.isArray(animeData) ? animeData : [];
    filterOptions = extractFilterOptions(ownAnimeData);
    if (resetFilters) {
      activeFilters = getDefaultActiveFilters();
    }
    invalidateSortCache();
    return filterOptions;
  };

  const extractOptionsFromCurrent = () => {
    filterOptions = extractFilterOptions(resolveAnimeData());
    return filterOptions;
  };

  const setActiveFilters = (nextFilters) => {
    activeFilters = cloneFilterMap(nextFilters);
    invalidateSortCache();
    return activeFilters;
  };

  const setFilteredData = (nextData) => {
    filteredData = Array.isArray(nextData) ? nextData : [];
    invalidateSortCache();
    return filteredData;
  };

  const setSort = (metricKey) => {
    const next = String(metricKey || 'taste').trim() || 'taste';
    currentSort = next;
    invalidateSortCache();
    return currentSort;
  };

  const toggleFacet = (type, value) => {
    const transition = toggleFilterValue(activeFilters, type, value);
    activeFilters = transition.activeFilters;
    invalidateSortCache();
    return transition;
  };

  const toggleSeasonYear = (seasonYear) => {
    const transition = toggleSeasonYearValue(activeFilters, seasonYear);
    activeFilters = transition.activeFilters;
    invalidateSortCache();
    return transition;
  };

  const clearFilters = () => {
    activeFilters = getDefaultActiveFilters();
    invalidateSortCache();
    return activeFilters;
  };

  const getEffectiveSearchQuery = () => {
    const urlQuery = getSearchQueryFromUrl(undefined, { fallbackHref: getLocationHref() });
    return urlQuery || searchQuery;
  };

  const buildUrl = (sourceUrl, { includeSearch = false, searchOverride } = {}) => {
    try {
      const href = sourceUrl || getLocationHref();
      if (!href) return '';
      const url = new URL(href);
      normalizeHomePath(url);
      setFiltersOnUrl(url, activeFilters, { filterOptions });
      if (includeSearch) {
        const nextQuery = String(searchOverride !== undefined ? searchOverride : searchQuery).slice(0, MAX_SEARCH_QUERY_LENGTH).trim();
        if (nextQuery) {
          url.searchParams.set(SEARCH_PARAM, nextQuery);
        } else {
          url.searchParams.delete(SEARCH_PARAM);
        }
      }
      return url.toString();
    } catch {
      return '';
    }
  };

  const commitUrl = (nextUrl, { replace = false } = {}) => {
    if (!nextUrl || !isCatalogPage()) return '';
    const currentHref = getLocationHref();
    if (nextUrl === currentHref) return nextUrl;
    const historyApi = resolveHistory();
    const method = replace ? 'replaceState' : 'pushState';
    historyApi?.[method]?.(historyApi?.state || {}, '', nextUrl);
    setCanonicalUrl(buildCanonicalUrl(nextUrl));
    return nextUrl;
  };

  const syncFiltersToUrl = ({ replace = false } = {}) => {
    if (!isCatalogPage()) return '';
    return commitUrl(buildUrl(undefined, { includeSearch: false }), { replace });
  };

  const syncSearchToUrl = (query, { replace = false } = {}) => {
    const trimmed = String(query || '').slice(0, MAX_SEARCH_QUERY_LENGTH).trim();
    searchQuery = trimmed.length >= 2 ? trimmed : '';
    if (!isCatalogPage()) return '';
    try {
      const href = getLocationHref();
      if (!href) return '';
      const url = new URL(href);
      normalizeHomePath(url);
      if (searchQuery) {
        url.searchParams.set(SEARCH_PARAM, searchQuery);
      } else {
        url.searchParams.delete(SEARCH_PARAM);
      }
      return commitUrl(url.toString(), { replace });
    } catch {
      return '';
    }
  };

  const syncFromUrl = (sourceUrl) => {
    const href = sourceUrl || getLocationHref();
    const nextFilters = getFiltersFromUrl(href, {
      filterOptions,
      fallbackHref: href
    });
    const filtersChanged = !areFiltersEqual(activeFilters, nextFilters, Object.keys(activeFilters));
    activeFilters = nextFilters;
    const nextSearch = getSearchQueryFromUrl(href, { fallbackHref: href });
    const searchChanged = nextSearch !== searchQuery;
    searchQuery = nextSearch;
    if (filtersChanged || searchChanged) {
      invalidateSortCache();
    }
    return {
      changed: filtersChanged || searchChanged,
      filtersChanged,
      searchChanged,
      activeFilters,
      searchQuery
    };
  };

  const apply = ({ searchOverride } = {}) => {
    const effectiveQuery = searchOverride !== undefined
      ? String(searchOverride || '').slice(0, MAX_SEARCH_QUERY_LENGTH).trim()
      : getEffectiveSearchQuery();
    searchQuery = effectiveQuery;
    const result = applyFilters({
      animeData: resolveAnimeData(),
      activeFilters,
      searchQuery: effectiveQuery
    });
    lastAppliedSearchQuery = result.lastAppliedSearchQuery;
    filteredData = result.filteredData;
    invalidateSortCache();
    return {
      filteredData,
      lastAppliedSearchQuery,
      activeFilters
    };
  };

  const scheduleFullSort = () => {
    if (sortHandle) return;
    const capturedSort = currentSort;
    const capturedSource = filteredData;
    sortHandle = queueIdleTask(() => {
      sortHandle = null;
      if (sortedKey !== capturedSort || sortedSource !== capturedSource) return;
      sortedCache = sortAnimeByMetric(capturedSource, capturedSort, { scoreForTaste: resolveScoreForTaste() });
      sortedIsPartial = false;
    }, { timeout: 2000 });
  };

  const ensureFullSort = () => {
    if (!sortedIsPartial) {
      return sortedCache || [];
    }
    if (sortHandle) {
      cancelIdleTask(sortHandle);
      sortHandle = null;
    }
    const capturedSort = currentSort;
    const capturedSource = filteredData;
    sortedCache = sortAnimeByMetric(capturedSource, capturedSort, { scoreForTaste: resolveScoreForTaste() });
    sortedKey = capturedSort;
    sortedSource = capturedSource;
    sortedIsPartial = false;
    return sortedCache;
  };

  const getSortedData = ({ requiredCount } = {}) => {
    const source = filteredData;
    const sortKey = currentSort;

    if (sortedCache && sortedKey === sortKey && sortedSource === source) {
      if (sortedIsPartial && Number.isFinite(requiredCount) && sortedCache.length < requiredCount) {
        return ensureFullSort();
      }
      return sortedCache;
    }

    const wantsPartial = Number.isFinite(requiredCount) && requiredCount > 0;
    if (wantsPartial) {
      const top = selectTopAnimeByMetric(source, sortKey, requiredCount, { scoreForTaste: resolveScoreForTaste() });
      sortedCache = top;
      sortedKey = sortKey;
      sortedSource = source;
      sortedIsPartial = true;
      scheduleFullSort();
      return top;
    }

    const sorted = sortAnimeByMetric(source, sortKey, { scoreForTaste: resolveScoreForTaste() });
    sortedCache = sorted;
    sortedKey = sortKey;
    sortedSource = source;
    sortedIsPartial = false;
    return sorted;
  };

  const updateHeaderSearch = (query, { preserveActive = false } = {}) => {
    const trimmed = String(query || '').trim();
    const previousQuery = headerSearchState.query;
    headerSearchState.query = trimmed;

    if (trimmed.length < 2) {
      headerSearchState.results = [];
      headerSearchState.activeIndex = -1;
      return { query: trimmed, matches: [], activeIndex: -1, tooShort: true };
    }

    const matches = findSearchMatches({
      animeData: resolveAnimeData(),
      query: trimmed,
      limit: searchMaxResults
    });
    headerSearchState.results = matches;

    if (!preserveActive || trimmed !== previousQuery) {
      headerSearchState.activeIndex = -1;
    } else if (headerSearchState.activeIndex >= matches.length) {
      headerSearchState.activeIndex = -1;
    }

    return {
      query: trimmed,
      matches,
      activeIndex: headerSearchState.activeIndex,
      tooShort: false
    };
  };

  const resetHeaderSearch = () => {
    headerSearchState.query = '';
    headerSearchState.results = [];
    headerSearchState.activeIndex = -1;
  };

  return {
    getCatalog: resolveAnimeData,
    setCatalog,
    extractOptionsFromCurrent,
    getFilterOptions: () => filterOptions,
    setFilterOptions: (next) => { filterOptions = next || getDefaultFilterOptions(); return filterOptions; },
    getActiveFilters: () => activeFilters,
    setActiveFilters,
    getFilteredData: () => filteredData,
    setFilteredData,
    getSort: () => currentSort,
    setSort,
    getSortOptions,
    getSearchQuery: getEffectiveSearchQuery,
    getLastAppliedSearchQuery: () => lastAppliedSearchQuery,
    setLastAppliedSearchQuery: (value) => { lastAppliedSearchQuery = String(value || ''); },
    getHeaderSearchState: () => headerSearchState,
    updateHeaderSearch,
    resetHeaderSearch,
    toggleFacet,
    toggleSeasonYear,
    clearFilters,
    apply,
    getSortedData,
    ensureFullSort,
    invalidateSortCache,
    buildUrl,
    syncFiltersToUrl,
    syncSearchToUrl,
    syncFromUrl,
    getActiveFilterGroups: (labels = FILTER_TYPE_LABELS) => getActiveFilterGroups(activeFilters, labels),
    getActiveFilterCount: () => getActiveFilterCount(activeFilters),
    getActiveFilterItems: (labels = FILTER_TYPE_LABELS) => buildActiveFilterItems({
      activeFilters,
      searchQuery: getEffectiveSearchQuery(),
      filterTypeLabels: labels
    }),
    buildMeta: ({ siteName, defaultTitle, defaultDescription, buildMetaDescription, filterTypeLabels = FILTER_TYPE_LABELS } = {}) => buildFilterMeta({
      activeFilters,
      searchQuery: getEffectiveSearchQuery(),
      filterTypeLabels,
      siteName,
      defaultTitle,
      defaultDescription,
      buildMetaDescription
    })
  };
};

const BrowseFiltering = {
  filterParamMap: FILTER_PARAM_MAP,
  searchParam: SEARCH_PARAM,
  filterTypeLabels: FILTER_TYPE_LABELS,
  filterTypes: FILTER_TYPES,
  sortOptions: SORT_OPTIONS,
  getSortOptions,
  getDefaultActiveFilters,
  getDefaultFilterOptions,
  cloneFilterMap,
  parseFilterParamValues,
  normalizeFilterValues,
  getSearchQueryFromUrl,
  stripBrowseParamsFromUrl,
  getFiltersFromUrl,
  hasFilterParamsInUrl,
  areFiltersEqual,
  getSortedFilterValues,
  setFiltersOnUrl,
  getActiveFilterGroups,
  buildFilterMeta,
  extractFilterOptions,
  hasActiveFilters,
  matchesActiveFilters,
  prepareSearchQuery,
  getSearchIndex,
  scoreSearchMatch,
  matchesSearch,
  filterBySearch,
  findSearchMatches,
  applyFilters,
  toggleFilterValue,
  toggleSeasonYearValue,
  getActiveFilterCount,
  buildActiveFilterItems,
  getRankValueGetter,
  compareRankValues,
  sortAnimeByMetric,
  selectTopAnimeByMetric,
  createSession: createBrowseViewFiltering
};

export { BrowseFiltering, createBrowseViewFiltering };
