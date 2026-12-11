import { CacheManager } from '../../shared/services/cache-manager.ts';
import { decodeHtmlEntities, escapeHtml } from '../../shared/security/html-escape.ts';

export interface SynopsisCacheAdapter {
  getJSON(key: string, options?: { fallback?: unknown }): unknown;
}

export interface SynopsisAnimeRecord {
  synopsis?: string | null;
  anilistId?: string | number | null;
  title?: string | null;
}

export const getSynopsisCacheKey = (cacheKey: unknown): string => {
  if (cacheKey === null || cacheKey === undefined || cacheKey === '') return '';
  return `rekonime:description:${String(cacheKey)}`;
};

export const getCachedSynopsis = (
  cacheKey: unknown,
  cache: SynopsisCacheAdapter = CacheManager
): string => {
  const key = getSynopsisCacheKey(cacheKey);
  if (!key) return '';
  const cached = cache.getJSON(key, { fallback: '' });
  if (typeof cached === 'string') {
    return cached;
  }
  if (cached && typeof cached === 'object' && typeof (cached as { description?: unknown }).description === 'string') {
    return (cached as { description: string }).description;
  }
  return '';
};

export const getSynopsisForAnime = (
  anime: SynopsisAnimeRecord | null | undefined,
  cache: SynopsisCacheAdapter = CacheManager
): string => {
  if (!anime) return '';
  const synopsis = String(anime.synopsis || '').trim();
  if (synopsis) return synopsis;
  const cacheKey = anime.anilistId || anime.title;
  return getCachedSynopsis(cacheKey, cache);
};

export const renderSynopsis = (description: unknown): string => {
  if (!description) {
    return '';
  }

  const cleanDescription = decodeHtmlEntities(description)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .trim();

  if (!cleanDescription) {
    return '';
  }

  const safeDescription = escapeHtml(cleanDescription);

  return `
      <div class="anime-synopsis">
        <h3>Synopsis</h3>
        <p class="synopsis-text">${safeDescription}</p>
      </div>
    `;
};
