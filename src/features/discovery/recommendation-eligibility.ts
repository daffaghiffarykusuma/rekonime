// Recommendation prerequisites come from catalog watch-order metadata, never title guesses.
const buildCompletedSet = (watchlistEntries: any[] = []) => {
  const completed = new Set<string>();
  for (let i = 0; i < watchlistEntries.length; i += 1) {
    const entry = watchlistEntries[i];
    if (entry?.status === 'completed' && entry.id !== null && entry.id !== undefined) {
      completed.add(String(entry.id));
    }
  }
  return completed;
};

const isDiscoveryCandidateEligible = (anime: any, completed: Set<string>) => {
  const franchise = anime?.franchise;
  if (!franchise?.entryAnimeId || !Array.isArray(franchise.items)) return true;
  const animeId = String(anime.id);
  if (animeId === String(franchise.entryAnimeId)) return true;
  const item = franchise.items.find((entry: any) => String(entry.animeId) === animeId);
  if (!item) return false;
  // Unknown branch prerequisites stay conservative; side stories use their recorded anchor.
  if (item.bucket !== 'main') return Boolean(item.anchorAnimeId && completed.has(String(item.anchorAnimeId)));
  if (!Number.isFinite(item.mainOrder)) return false;
  let hasPrior = false;
  for (let i = 0; i < franchise.items.length; i += 1) {
    const prior = franchise.items[i];
    if (prior.bucket === 'main' && prior.mainOrder < item.mainOrder) {
      hasPrior = true;
      if (!prior.animeId || !completed.has(String(prior.animeId))) return false;
    }
  }
  return hasPrior;
};

const getFranchiseReason = (anime: any) => (
  anime?.franchise?.entryAnimeId && String(anime.franchise.entryAnimeId) === String(anime.id)
    ? 'A starting point for this series'
    : anime?.franchise?.entryAnimeId && Array.isArray(anime.franchise.items)
      ? 'Follows your completed series entries'
      : ''
);

const prepareDiscoveryCandidates = (animeList: any[], watchlistEntries: any[] = []) => {
  const completed = buildCompletedSet(watchlistEntries);
  const out = [];
  for (let i = 0; i < animeList.length; i += 1) {
    const anime = animeList[i];
    if (isDiscoveryCandidateEligible(anime, completed)) {
      out.push({ ...anime, franchiseReason: getFranchiseReason(anime) });
    }
  }
  return out;
};

export { buildCompletedSet, getFranchiseReason, isDiscoveryCandidateEligible, prepareDiscoveryCandidates };
