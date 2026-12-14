// @ts-nocheck
const TASTE_PROFILE_STORAGE_KEY = 'rekonime.tasteProfile';
const TASTE_PROFILE_VERSION = 1;
const DISCOVERY_TASTE_SCORE_SCALE = 10;

const emptyProfile = () => ({
  version: TASTE_PROFILE_VERSION,
  updatedAt: 0,
  explicit: {
    moreLikeTitleIds: [],
    notForMeTitleIds: [],
    preferredGenres: [],
    preferredThemes: [],
    reducedGenres: [],
    reducedThemes: []
  },
  inferred: {
    positiveGenres: [],
    positiveThemes: [],
    negativeGenres: [],
    negativeThemes: []
  }
});

const normalizeId = (value) => String(value || '').trim();
const normalizeTag = (value) => String(value || '').trim();

const unique = (values = []) => {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const result = [];
  for (let i = 0; i < values.length; i += 1) {
    const normalized = normalizeTag(values[i]);
    const key = normalized.toLowerCase();
    if (!normalized || seen.has(key)) continue;
    seen.add(key);
    result.push(normalized);
  }
  return result;
};

const normalizeEvidence = (values = []) => {
  const evidence = new Map();
  (Array.isArray(values) ? values : []).forEach((value) => {
    const label = normalizeTag(value?.label ?? value);
    if (!label) return;
    const key = label.toLowerCase();
    const weight = Number.isFinite(value?.weight) ? value.weight : 0;
    const current = evidence.get(key);
    if (!current || weight > current.weight) evidence.set(key, { label, weight });
  });
  return [...evidence.values()];
};

const normalizeProfile = (value) => {
  const profile = emptyProfile();
  if (!value || typeof value !== 'object') return profile;
  profile.version = TASTE_PROFILE_VERSION;
  profile.updatedAt = Number.isFinite(value.updatedAt) ? value.updatedAt : 0;
  profile.explicit.moreLikeTitleIds = unique(value.explicit?.moreLikeTitleIds).map(normalizeId).filter(Boolean);
  profile.explicit.notForMeTitleIds = unique(value.explicit?.notForMeTitleIds).map(normalizeId).filter(Boolean);
  profile.explicit.preferredGenres = unique(value.explicit?.preferredGenres);
  profile.explicit.preferredThemes = unique(value.explicit?.preferredThemes);
  profile.explicit.reducedGenres = unique(value.explicit?.reducedGenres);
  profile.explicit.reducedThemes = unique(value.explicit?.reducedThemes);
  profile.inferred.positiveGenres = normalizeEvidence(value.inferred?.positiveGenres);
  profile.inferred.positiveThemes = normalizeEvidence(value.inferred?.positiveThemes);
  profile.inferred.negativeGenres = normalizeEvidence(value.inferred?.negativeGenres);
  profile.inferred.negativeThemes = normalizeEvidence(value.inferred?.negativeThemes);
  return profile;
};

const readStorageJSON = (storage, key) => {
  try {
    if (typeof storage?.getJSON === 'function') return storage.getJSON(key, { fallback: null, validate: true });
    if (typeof storage?.getItem === 'function') {
      const raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    }
  } catch (error) {
    return null;
  }
  return null;
};

const readStorageRaw = (storage, key) => {
  try {
    if (typeof storage?.getRaw === 'function') {
      return storage.getRaw(key, { fallback: '', allowMemory: false, validate: false }) || null;
    }
    if (typeof storage?.getItem === 'function') return storage.getItem(key) || null;
  } catch (error) {
    return null;
  }
  return null;
};

const restoreStorageRaw = (storage, key, raw) => {
  try {
    if (raw === null) {
      storage?.removeItem?.(key);
      return readStorageRaw(storage, key) === null;
    }
    if (typeof storage?.setRaw === 'function') return storage.setRaw(key, raw, { validate: false });
    if (typeof storage?.setItem === 'function') return storage.setItem(key, raw) !== false;
  } catch (error) {
    return false;
  }
  return false;
};

const writeStorageJSON = (storage, key, payload) => {
  try {
    if (typeof storage?.setJSON === 'function') return storage.setJSON(key, payload, { validate: true });
    if (typeof storage?.setItem === 'function') {
      return storage.setItem(key, JSON.stringify(payload)) !== false;
    }
  } catch (error) {
    return false;
  }
  return false;
};

const createLocalStorageAdapter = () => ({
  getItem: (key) => typeof localStorage === 'undefined' ? null : localStorage.getItem(key),
  setItem: (key, value) => {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
  },
  removeItem: (key) => typeof localStorage === 'undefined' ? undefined : localStorage.removeItem(key)
});

const addUnique = (values, value) => unique([...values, value]);
const removeValue = (values, value) => {
  const target = normalizeTag(value).toLowerCase();
  return unique(values).filter(item => item.toLowerCase() !== target);
};

const countTags = (target, values = [], weight = 1) => {
  values.forEach((value) => {
    const tag = normalizeTag(value);
    if (!tag) return;
    const key = tag.toLowerCase();
    const current = target.get(key) || { label: tag, weight: 0 };
    current.weight += weight;
    target.set(key, current);
  });
};

const topEvidence = (map) => [...map.values()]
  .sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label))
  .slice(0, 6);

const buildTasteProfileFromWatchlist = (entries: unknown[] = []) => {
  const positiveGenres = new Map();
  const positiveThemes = new Map();
  const negativeGenres = new Map();
  const negativeThemes = new Map();

  (Array.isArray(entries) ? entries : []).forEach((entry) => {
    const snapshot = entry?.snapshot || {};
    const genres = Array.isArray(snapshot.genres) ? snapshot.genres : [];
    const themes = Array.isArray(snapshot.themes) ? snapshot.themes : [];
    if (entry?.loved === true) {
      countTags(positiveGenres, genres, 5);
      countTags(positiveThemes, themes, 5);
      return;
    }
    if (entry?.status === 'completed') {
      countTags(positiveGenres, genres, 3);
      countTags(positiveThemes, themes, 3);
    } else if (entry?.status === 'watching') {
      countTags(positiveGenres, genres, 1);
      countTags(positiveThemes, themes, 1);
    } else if (entry?.status === 'dropped') {
      countTags(negativeGenres, genres, 3);
      countTags(negativeThemes, themes, 3);
    }
  });

  return {
    positiveGenres: topEvidence(positiveGenres),
    positiveThemes: topEvidence(positiveThemes),
    negativeGenres: topEvidence(negativeGenres),
    negativeThemes: topEvidence(negativeThemes)
  };
};

const buildTasteIndex = ({ explicit, inferred }) => {
  const weights = (preferred, reduced, positive, negative, bonus, penalty, cap) => {
    const result = new Map();
    const add = (label, amount) => {
      const key = label.toLowerCase();
      result.set(key, (result.get(key) || 0) + amount);
    };
    preferred.forEach(label => add(label, bonus));
    reduced.forEach(label => add(label, -penalty));
    positive.forEach(item => add(item.label, Math.max(0, Math.min(item.weight, cap))));
    negative.forEach(item => add(item.label, -Math.max(0, Math.min(item.weight, cap))));
    return result;
  };
  const reasons = labels => {
    const ranked = new Map();
    labels.forEach((label, rank) => {
      const key = label.toLowerCase();
      if (!ranked.has(key)) ranked.set(key, { label, rank });
    });
    return ranked;
  };
  return {
    liked: new Set(explicit.moreLikeTitleIds),
    hidden: new Set(explicit.notForMeTitleIds),
    genres: weights(explicit.preferredGenres, explicit.reducedGenres, inferred.positiveGenres, inferred.negativeGenres, 8, 10, 10),
    themes: weights(explicit.preferredThemes, explicit.reducedThemes, inferred.positiveThemes, inferred.negativeThemes, 6, 8, 8),
    explicitReasons: reasons([...explicit.preferredGenres, ...explicit.preferredThemes]),
    inferredReasons: reasons([...inferred.positiveGenres, ...inferred.positiveThemes].map(item => item.label))
  };
};

// Every ranking pass scores the whole catalog, so each tag list's lookup keys
// are derived once and reused for as long as the list itself is unchanged.
const tagKeysCache = new WeakMap();
const getTagKeys = (tags) => {
  if (!Array.isArray(tags) || tags.length === 0) return [];
  let keys = tagKeysCache.get(tags);
  if (!keys) {
    keys = [...new Set(tags.map(tag => normalizeTag(tag).toLowerCase()))];
    tagKeysCache.set(tags, keys);
  }
  return keys;
};

const scoreWithIndex = (anime, index) => {
  const tagScore = (tags, weights) => {
    if (weights.size === 0) return 0;
    let total = 0;
    for (const key of getTagKeys(tags)) total += weights.get(key) || 0;
    return total;
  };
  const id = normalizeId(anime?.id);
  return (index.liked.has(id) ? 15 : 0) - (index.hidden.has(id) ? 1000 : 0)
    + tagScore(anime?.genres, index.genres) + tagScore(anime?.themes, index.themes);
};

const scoreAnimeForTaste = (anime, profile) => scoreWithIndex(anime, buildTasteIndex(normalizeProfile(profile)));

const createTasteProfileStore = ({
  storage = createLocalStorageAdapter(),
  storageKey = TASTE_PROFILE_STORAGE_KEY,
  now = Date.now
} = {}) => {
  let profile = emptyProfile();
  let tasteIndex;
  const indexForProfile = () => tasteIndex ??= buildTasteIndex(profile);
  const feedbackReceipts = new Map();
  let nextReceipt = 0;
  let persistedRaw = readStorageRaw(storage, storageKey);

  const save = (nextProfile = profile) => {
    feedbackReceipts.clear();
    tasteIndex = undefined;
    profile = normalizeProfile({ ...nextProfile, updatedAt: now() });
    writeStorageJSON(storage, storageKey, { ...profile, inferred: undefined });
    persistedRaw = readStorageRaw(storage, storageKey);
    return normalizeProfile(profile);
  };

  const commitProfile = (nextProfile) => {
    const normalized = normalizeProfile({ ...nextProfile, updatedAt: now() });
    if (!writeStorageJSON(storage, storageKey, { ...normalized, inferred: undefined })) {
      writeStorageJSON(storage, storageKey, { ...profile, inferred: undefined });
      return false;
    }
    tasteIndex = undefined;
    profile = normalized;
    persistedRaw = readStorageRaw(storage, storageKey);
    return true;
  };

  const restorePersistedRaw = (raw) => {
    if (!restoreStorageRaw(storage, storageKey, raw)) return false;
    load();
    return true;
  };

  const load = () => {
    feedbackReceipts.clear();
    const saved = readStorageJSON(storage, storageKey);
    persistedRaw = readStorageRaw(storage, storageKey);
    tasteIndex = undefined;
    profile = normalizeProfile(saved && { ...saved, inferred: undefined });
    return normalizeProfile(profile);
  };

  const reset = (watchlistEntries = []) => save({
    ...emptyProfile(),
    inferred: buildTasteProfileFromWatchlist(watchlistEntries)
  });

  const proposeEvidence = (updates) => {
    const next = normalizeProfile(profile);
    const touched = [];
    updates.forEach(([field, value, present]) => {
      next.explicit[field] = present
        ? addUnique(next.explicit[field], value)
        : removeValue(next.explicit[field], value);
      // Even an already-present value represents newer intent for Undo safety.
      touched.push(`${field}:${normalizeTag(value).toLowerCase()}`);
    });
    return { next, touched };
  };

  const addMoreLike = (anime) => proposeEvidence([
    ['moreLikeTitleIds', anime.id, true],
    ['notForMeTitleIds', anime.id, false],
    ...(anime.genres || []).slice(0, 2).map(value => ['preferredGenres', value, true]),
    ...(anime.themes || []).slice(0, 2).map(value => ['preferredThemes', value, true])
  ]);

  const addNotForMe = (anime) => proposeEvidence([
    ['notForMeTitleIds', anime.id, true],
    ['moreLikeTitleIds', anime.id, false]
  ]);

  const reduceGenre = (genre) => proposeEvidence([
    ['reducedGenres', genre, true], ['preferredGenres', genre, false]
  ]);

  const reduceTheme = (theme) => proposeEvidence([
    ['reducedThemes', theme, true], ['preferredThemes', theme, false]
  ]);

  const applyRecommendationFeedback = (action, anime, { genre = '', theme = '' } = {}) => {
    if (!anime) return { changed: false, message: '' };
    if (readStorageRaw(storage, storageKey) !== persistedRaw) {
      const inferred = profile.inferred;
      load();
      profile.inferred = inferred;
    }
    let proposal;
    let message;
    if (action === 'rec-more-like') {
      proposal = addMoreLike(anime);
      message = `More like ${anime.title} added to your Taste Profile.`;
    } else if (action === 'rec-not-for-me') {
      proposal = addNotForMe(anime);
      message = `${anime.title} hidden from future recommendations. This preference stays saved.`;
    } else if (action === 'rec-less-tag' && genre) {
      proposal = reduceGenre(genre);
      message = `Showing less ${genre}.`;
    } else if (action === 'rec-less-tag' && theme) {
      proposal = reduceTheme(theme);
      message = `Showing less ${theme}.`;
    } else {
      return { changed: false, message: '' };
    }
    const { next, touched } = proposal;
    const changes = [];
    Object.keys(profile.explicit).forEach(field => {
      const before = profile.explicit[field];
      const after = next.explicit[field];
      unique([...before, ...after]).forEach(value => {
        const had = before.some(item => item.toLowerCase() === value.toLowerCase());
        const has = after.some(item => item.toLowerCase() === value.toLowerCase());
        if (had !== has) changes.push({ field, value, before: had, after: has });
      });
    });
    if (!commitProfile(next)) return { changed: false, message: "Couldn't save your taste preference. Try again." };
    feedbackReceipts.forEach(receipt => {
      if (receipt.changes.some(change => touched.includes(`${change.field}:${change.value.toLowerCase()}`))) receipt.conflicted = true;
    });
    const undoToken = ++nextReceipt;
    feedbackReceipts.set(undoToken, { changes, conflicted: false });
    return { changed: true, message, undoToken };
  };

  const undoRecommendationFeedback = (undoToken) => {
    if (readStorageRaw(storage, storageKey) !== persistedRaw) {
      const inferred = profile.inferred;
      load();
      profile.inferred = inferred;
      return { changed: false, message: 'Your taste preferences changed. Undo was not applied.' };
    }
    const receipt = feedbackReceipts.get(undoToken);
    if (!receipt) return { changed: false, message: 'This preference can no longer be undone.' };
    if (receipt.conflicted) return { changed: false, message: 'Your taste preferences changed. Undo was not applied.' };
    const { changes } = receipt;
    const next = normalizeProfile(profile);
    for (const change of changes) {
      const values = next.explicit[change.field];
      const has = values.some(value => value.toLowerCase() === change.value.toLowerCase());
      if (has !== change.after) return { changed: false, message: 'Your taste preferences changed. Undo was not applied.' };
      next.explicit[change.field] = change.before ? addUnique(values, change.value) : removeValue(values, change.value);
    }
    if (!commitProfile(next)) return { changed: false, message: "Couldn't save Undo. Try again." };
    feedbackReceipts.delete(undoToken);
    return { changed: true, message: 'Taste preference undone.' };
  };

  const prepareTasteCandidates = (animeList, { excludedIds = [], sort = true } = {}) => {
    const taste = indexForProfile();
    const excluded = new Set(Array.from(excludedIds, normalizeId).filter(Boolean));
    const list = Array.isArray(animeList) ? animeList : [];
    const candidates = [];
    for (let i = 0; i < list.length; i += 1) {
      const anime = list[i];
      const id = normalizeId(anime?.id);
      if (excluded.has(id) || taste.hidden.has(id)) continue;
      candidates.push({ anime, index: i, tasteScore: scoreWithIndex(anime, taste) });
    }
    if (sort) candidates.sort((left, right) => right.tasteScore - left.tasteScore || left.index - right.index);
    return candidates;
  };

  // Taste scores for ordering a list in place of copying it: catalog order,
  // hidden titles removed, each entry pointing at the original anime.
  const scoreForTaste = (animeList) => {
    const taste = indexForProfile();
    const entries = [];
    for (const anime of Array.isArray(animeList) ? animeList : []) {
      if (taste.hidden.has(normalizeId(anime?.id))) continue;
      entries.push({ anime, tasteScore: scoreWithIndex(anime, taste) });
    }
    return entries;
  };

  const prepareRecommendationSource = (animeList, options = {}) => (
    prepareTasteCandidates(animeList, options).map(entry => ({
      ...entry.anime,
      tasteScore: entry.tasteScore,
      tasteReason: entry.tasteScore > 0 ? getTasteReason(entry.anime) : ''
    }))
  );

  const getTasteReason = (anime) => {
    const taste = indexForProfile();
    const firstMatch = reasons => {
      if (reasons.size === 0) return undefined;
      let best;
      const genres = getTagKeys(anime?.genres);
      for (let i = 0; i < genres.length; i += 1) {
        const match = reasons.get(genres[i]);
        if (match && (!best || match.rank < best.rank)) best = match;
      }
      const themes = getTagKeys(anime?.themes);
      for (let i = 0; i < themes.length; i += 1) {
        const match = reasons.get(themes[i]);
        if (match && (!best || match.rank < best.rank)) best = match;
      }
      return best?.label;
    };
    const explicitTag = firstMatch(taste.explicitReasons);
    if (explicitTag) return `Matches your preference for ${explicitTag}`;
    if (taste.liked.has(normalizeId(anime?.id))) return 'You asked for more like this title';
    const inferredTag = firstMatch(taste.inferredReasons);
    return inferredTag ? `${inferredTag}, based on your watchlist` : '';
  };

  const prepareDiscoverySource = (animeList, options = {}) => (
    prepareTasteCandidates(animeList, options).map(entry => ({
      anime: entry.anime,
      weight: Math.max(0.1, 1 + (entry.tasteScore / DISCOVERY_TASTE_SCORE_SCALE))
    }))
  );

  const getSettingsSummary = () => {
    const normalized = normalizeProfile(profile);
    return {
      preferredTags: unique([
        ...normalized.explicit.preferredGenres,
        ...normalized.explicit.preferredThemes
      ]),
      reducedTags: unique([
        ...normalized.explicit.reducedGenres,
        ...normalized.explicit.reducedThemes
      ]),
      inferredTags: unique([
        ...normalized.inferred.positiveGenres.map(item => item.label),
        ...normalized.inferred.positiveThemes.map(item => item.label)
      ]).slice(0, 6),
      hiddenCount: normalized.explicit.notForMeTitleIds.length
    };
  };

  const store = {
    load,
    commitProfile: (next) => {
      if (!commitProfile(next)) return false;
      feedbackReceipts.clear();
      return true;
    },
    getPersistedRaw: () => readStorageRaw(storage, storageKey),
    restorePersistedRaw,
    reset,
    getProfile: () => normalizeProfile(profile),
    updateInferredFromWatchlist: (entries) => {
      tasteIndex = undefined;
      profile = { ...profile, inferred: buildTasteProfileFromWatchlist(entries) };
      return normalizeProfile(profile);
    },
    exportData: (watchlistEntries = []) => ({
      version: 1,
      generatedAt: new Date(now()).toISOString(),
      tasteProfile: normalizeProfile(profile),
      watchlist: Array.isArray(watchlistEntries) ? watchlistEntries : []
    }),
    applyRecommendationFeedback,
    undoRecommendationFeedback,
    scoreForTaste,
    prepareRecommendationSource,
    prepareDiscoverySource,
    getSettingsSummary
  };

  return store;
};

export {
  TASTE_PROFILE_STORAGE_KEY,
  TASTE_PROFILE_VERSION,
  normalizeProfile,
  buildTasteProfileFromWatchlist,
  scoreAnimeForTaste,
  createTasteProfileStore
};
