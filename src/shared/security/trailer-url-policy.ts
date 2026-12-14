import { sanitizeUrl } from './urlSanitizer.ts';

const TRAILER_URL_HOSTS = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'];
const TRAILER_EMBED_HOSTS = ['youtube.com', 'www.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'];

export interface TrailerPolicyInput {
  id?: string | number | null;
  url?: string | null;
  embedUrl?: string | null;
  embed_url?: string | null;
}

const normalizeHost = (host: unknown) => String(host || '').trim().toLowerCase();

const hostInAllowlist = (hostname: string, allowlist: string[]) => {
  const host = normalizeHost(hostname);
  if (!host) return false;
  return allowlist.some((entry) => normalizeHost(entry) === host);
};

const sanitizeTrailerUrl = (rawUrl: unknown) => {
  return sanitizeUrl(rawUrl, {
    allowRelative: false,
    allowedProtocols: ['https:'],
    allowedHosts: TRAILER_URL_HOSTS,
    allowSubdomains: false
  });
};

const YOUTUBE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

const sanitizeTrailerEmbedUrl = (rawUrl: unknown) => {
  const safeUrl = sanitizeUrl(rawUrl, {
    allowRelative: false,
    allowedProtocols: ['https:'],
    allowedHosts: TRAILER_EMBED_HOSTS,
    allowSubdomains: false
  });
  if (!safeUrl) return '';

  try {
    const parsed = new URL(safeUrl);
    for (const key of [...parsed.searchParams.keys()]) {
      if (key.toLowerCase() === 'autoplay') parsed.searchParams.delete(key);
    }
    return parsed.toString();
  } catch {
    return '';
  }
};

const buildTrailerUrls = (trailer: TrailerPolicyInput | null | undefined) => {
  if (!trailer || typeof trailer !== 'object') {
    return { url: '', embedUrl: '' };
  }

  const rawId = trailer.id !== null && trailer.id !== undefined ? String(trailer.id).trim() : '';
  const safeId = YOUTUBE_ID_PATTERN.test(rawId) ? rawId : '';
  let url = trailer.url || '';
  let embedUrl = trailer.embedUrl || trailer.embed_url || '';

  if (!url && safeId) {
    url = `https://www.youtube.com/watch?v=${safeId}`;
  }

  if (!embedUrl && safeId) {
    embedUrl = `https://www.youtube.com/embed/${safeId}`;
  }

  return {
    url: sanitizeTrailerUrl(url),
    embedUrl: sanitizeTrailerEmbedUrl(embedUrl)
  };
};

const resolveTrustedTrailerMessageOrigin = (rawUrl: unknown, baseUrl?: string) => {
  if (!rawUrl || rawUrl === 'about:blank') return '';
  try {
    const parsed = new URL(String(rawUrl), baseUrl);
    if (parsed.protocol !== 'https:') return '';
    if (!hostInAllowlist(parsed.hostname, TRAILER_EMBED_HOSTS)) return '';
    return parsed.origin;
  } catch {
    return '';
  }
};

export {
  TRAILER_URL_HOSTS,
  TRAILER_EMBED_HOSTS,
  sanitizeTrailerUrl,
  sanitizeTrailerEmbedUrl,
  buildTrailerUrls,
  resolveTrustedTrailerMessageOrigin
};
