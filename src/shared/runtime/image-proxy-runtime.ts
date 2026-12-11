import { queueIdleTask } from './runtime-capabilities.ts';
import { IMAGE_PLACEHOLDER } from './image-placeholder.js';
import { sanitizeImageUrl as sanitizeSafeImageUrl } from '../security/urlSanitizer.ts';
import { escapeAttr } from '../security/html-escape.ts';

export const IMAGE_PROXY_HOST = 'images.weserv.nl';
export const DEFAULT_IMAGE_PROXY_STORAGE_KEY = 'rekonime.imageProxyStatus';
export const DEFAULT_IMAGE_PROXY_TTL_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_IMAGE_PROXY_TIMEOUT_MS = 2500;

export const ALLOWED_IMAGE_HOSTS: readonly string[] = Object.freeze([
  'cdn.myanimelist.net',
  'myanimelist.cdn-dena.com',
  'via.placeholder.com',
  'i.ytimg.com',
  IMAGE_PROXY_HOST
]);

export interface ImageDimensions {
  width: number;
  height: number;
}

export const DEFAULT_IMAGE_DIMENSIONS: Readonly<Record<string, ImageDimensions>> = Object.freeze({
  card: { width: 240, height: 360 },
  recommendation: { width: 320, height: 190 },
  search: { width: 40, height: 56 },
  similar: { width: 200, height: 140 },
  detail: { width: 150, height: 210 },
  seed: { width: 32, height: 45 },
  airing: { width: 96, height: 144 }
});

const DEFAULT_PROBE_URL = `https://${IMAGE_PROXY_HOST}/?url=cdn.myanimelist.net/images/anime/1/1l.jpg&w=2&h=2&fit=cover&output=webp`;

export interface ImageProxyStatus {
  ok: boolean | null;
  checkedAt: number;
}

export interface ImageLoadingAttributes {
  loading: 'eager' | 'lazy';
  decoding: 'async';
  fetchpriority: 'high' | 'low' | 'auto';
}

export interface ImageResolveOptions {
  coverUrl?: unknown;
  sizeKey?: string;
  width?: number;
  height?: number;
  placeholder?: string;
  index?: number;
  eagerCount?: number;
  priorityCount?: number;
  preferOptimized?: boolean;
}

export interface ImageAttributesOptions extends ImageResolveOptions {
  includeLoading?: boolean;
  includeDimensions?: boolean;
}

export interface ApplyImageOptions extends ImageResolveOptions {
  alt?: string;
  includeLoading?: boolean;
}

export interface ResolvedImageDecision extends ImageLoadingAttributes {
  optimized: string;
  src: string;
  fallback: string;
  fallbackSrc: string;
  fallbackSecondary: string;
  width: number | null;
  height: number | null;
}

export interface ImageProxyRuntimeOptions {
  storageKey?: string;
  ttlMs?: number;
  timeoutMs?: number;
  queueTask?: (callback: () => void, options?: { timeout?: number }) => unknown;
  waitForLoad?: boolean;
  enabled?: boolean;
  smartLoading?: boolean;
  sanitizeImageUrl?: (value: unknown) => string;
  dimensions?: Record<string, ImageDimensions>;
}

export interface ImageProxyRuntime {
  getDimensions(sizeKey?: string): ImageDimensions | null;
  getLoading(index?: number, options?: { eagerCount?: number; priorityCount?: number }): ImageLoadingAttributes;
  isProxyImageUrl(url: unknown): boolean;
  getFallbacks(options?: { fallbackSrc?: string; placeholder?: string }): { primary: string; secondary: string };
  loadStatus(): ImageProxyStatus;
  getStatus(): boolean | null;
  storeStatus(ok: boolean): ImageProxyStatus;
  checkAvailability(): Promise<boolean>;
  scheduleCheck(options?: { timeout?: number }): void;
  shouldUseProxy(): boolean;
  markFailed(): void;
  resolveImage(options?: ImageResolveOptions): ResolvedImageDecision;
  buildImageAttributes(options?: ImageAttributesOptions): string;
  applyImageToElement(img: HTMLImageElement | null | undefined, options?: ApplyImageOptions): ResolvedImageDecision | null;
  handleImageError(img: HTMLImageElement | null | undefined): boolean;
}

export const sanitizeCoverImageUrl = (
  rawUrl: unknown,
  { allowRelative = false, allowedHosts = ALLOWED_IMAGE_HOSTS }: { allowRelative?: boolean; allowedHosts?: readonly string[] } = {}
): string => {
  return sanitizeSafeImageUrl(rawUrl, {
    allowRelative,
    allowedHosts: [...allowedHosts]
  });
};

const normalizeProxyStatus = (value: unknown): ImageProxyStatus => {
  const candidate = value as { ok?: unknown; checkedAt?: unknown } | null | undefined;
  const ok = candidate?.ok === true ? true : (candidate?.ok === false ? false : null);
  const checkedAt = Number(candidate?.checkedAt) || 0;
  return { ok, checkedAt };
};

const readImageProxyStatus = (storageKey: string): ImageProxyStatus => {
  if (typeof window === 'undefined' || !window.localStorage) {
    return { ok: null, checkedAt: 0 };
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return { ok: null, checkedAt: 0 };
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ok: null, checkedAt: 0 };
    return normalizeProxyStatus(parsed);
  } catch {
    return { ok: null, checkedAt: 0 };
  }
};

const getFreshImageProxyStatus = (status: ImageProxyStatus, ttlMs: number): boolean | null => {
  const normalized = normalizeProxyStatus(status);
  if (!normalized.checkedAt) return null;
  if (Date.now() - normalized.checkedAt > Number(ttlMs || 0)) return null;
  return normalized.ok === true ? true : (normalized.ok === false ? false : null);
};

const writeImageProxyStatus = (storageKey: string, ok: boolean): ImageProxyStatus => {
  const next: ImageProxyStatus = {
    ok: ok === true,
    checkedAt: Date.now()
  };
  if (typeof window === 'undefined' || !window.localStorage) {
    return next;
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
};

const isProxyImageUrl = (url: unknown): boolean => {
  if (!url) return false;
  return String(url).includes(IMAGE_PROXY_HOST);
};

const buildImageProxyUrl = (
  coverUrl: unknown,
  {
    sanitizeImageUrl,
    width,
    height,
    fit = 'cover',
    output = 'webp'
  }: {
    sanitizeImageUrl: (value: unknown) => string;
    width?: number;
    height?: number;
    fit?: string;
    output?: string;
  }
): string => {
  const sanitized = sanitizeImageUrl(coverUrl);
  if (!sanitized) return '';
  try {
    const host = new URL(sanitized).hostname.toLowerCase();
    if (host === IMAGE_PROXY_HOST) return sanitized;
  } catch {
    return '';
  }

  const normalized = sanitized.replace(/^https?:\/\//i, '').replace(/^\/\//, '');
  const url = new URL(`https://${IMAGE_PROXY_HOST}/`);
  url.searchParams.set('url', normalized);
  if (Number.isFinite(width)) {
    url.searchParams.set('w', String(Math.round(width as number)));
  }
  if (Number.isFinite(height)) {
    url.searchParams.set('h', String(Math.round(height as number)));
  }
  if (fit) {
    url.searchParams.set('fit', String(fit));
  }
  if (output) {
    url.searchParams.set('output', String(output));
  }
  return url.toString();
};

const probeImageProxyAvailability = ({
  timeoutMs = DEFAULT_IMAGE_PROXY_TIMEOUT_MS,
  probeUrl = DEFAULT_PROBE_URL
}: { timeoutMs?: number; probeUrl?: string } = {}): Promise<boolean> => {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof Image === 'undefined') {
      resolve(false);
      return;
    }

    const img = new Image();
    const timeoutId = window.setTimeout(() => {
      img.src = '';
      resolve(false);
    }, timeoutMs);

    const finalize = (ok: boolean) => {
      window.clearTimeout(timeoutId);
      resolve(ok);
    };

    img.onload = () => finalize(true);
    img.onerror = () => finalize(false);
    img.src = `${probeUrl}&cb=${Date.now()}`;
  });
};

export const createImageProxyRuntime = ({
  storageKey = DEFAULT_IMAGE_PROXY_STORAGE_KEY,
  ttlMs = DEFAULT_IMAGE_PROXY_TTL_MS,
  timeoutMs = DEFAULT_IMAGE_PROXY_TIMEOUT_MS,
  queueTask = queueIdleTask,
  waitForLoad = true,
  enabled = true,
  smartLoading = true,
  sanitizeImageUrl = (value: unknown) => sanitizeCoverImageUrl(value),
  dimensions = DEFAULT_IMAGE_DIMENSIONS as Record<string, ImageDimensions>
}: ImageProxyRuntimeOptions = {}): ImageProxyRuntime => {
  let status: ImageProxyStatus = { ok: null, checkedAt: 0 };
  let statusLoaded = false;
  let checkPromise: Promise<boolean> | null = null;
  let checkScheduled = false;

  const enqueue = (callback: () => void, options: { timeout?: number } = {}) => {
    if (typeof queueTask === 'function') {
      return queueTask(callback, options);
    }
    return queueIdleTask(callback, options);
  };

  const schedule = (callback: () => void, timeout: number) => {
    if (!waitForLoad || typeof window === 'undefined' || typeof document === 'undefined') {
      enqueue(callback, { timeout });
      return;
    }
    if (document.readyState === 'complete') {
      enqueue(callback, { timeout });
      return;
    }
    window.addEventListener('load', () => {
      enqueue(callback, { timeout });
    }, { once: true });
  };

  const runtime: ImageProxyRuntime = {
    getDimensions(sizeKey = '') {
      const configured = sizeKey ? dimensions?.[sizeKey] : undefined;
      const width = Number(configured?.width);
      const height = Number(configured?.height);
      return Number.isFinite(width) && Number.isFinite(height) ? { width, height } : null;
    },

    getLoading(index = 0, { eagerCount = 0, priorityCount = 0 } = {}) {
      const eager = smartLoading && index < eagerCount;
      return {
        loading: eager ? 'eager' : 'lazy',
        decoding: 'async',
        fetchpriority: smartLoading && index < priorityCount ? 'high' : (eager ? 'auto' : (smartLoading ? 'low' : 'auto'))
      };
    },

    isProxyImageUrl,

    getFallbacks({ fallbackSrc = '', placeholder = IMAGE_PLACEHOLDER } = {}) {
      return {
        primary: fallbackSrc || placeholder || '',
        secondary: fallbackSrc && placeholder && fallbackSrc !== placeholder ? placeholder : ''
      };
    },

    loadStatus() {
      if (statusLoaded) return status;
      statusLoaded = true;
      status = readImageProxyStatus(storageKey);
      return status;
    },

    getStatus() {
      runtime.loadStatus();
      return getFreshImageProxyStatus(status, ttlMs);
    },

    storeStatus(ok) {
      status = writeImageProxyStatus(storageKey, ok);
      statusLoaded = true;
      return status;
    },

    checkAvailability() {
      if (checkPromise) return checkPromise;
      checkPromise = probeImageProxyAvailability({ timeoutMs })
        .then((ok) => {
          runtime.storeStatus(ok);
          return ok;
        })
        .catch(() => {
          runtime.storeStatus(false);
          return false;
        })
        .finally(() => {
          checkPromise = null;
        });
      return checkPromise;
    },

    scheduleCheck({ timeout = 5000 } = {}) {
      if (checkPromise) return;
      if (runtime.getStatus() !== null) return;
      if (checkScheduled) return;
      checkScheduled = true;
      schedule(() => {
        checkScheduled = false;
        runtime.checkAvailability().catch(() => null);
      }, timeout);
    },

    shouldUseProxy() {
      if (!enabled) return false;
      const nextStatus = runtime.getStatus();
      if (nextStatus === null) {
        runtime.scheduleCheck();
        return false;
      }
      return nextStatus === true;
    },

    markFailed() {
      runtime.storeStatus(false);
    },

    resolveImage({
      coverUrl,
      sizeKey = '',
      width,
      height,
      placeholder = IMAGE_PLACEHOLDER,
      index = 0,
      eagerCount = 0,
      priorityCount = 0,
      preferOptimized
    } = {}) {
      const sanitized = sanitizeImageUrl(coverUrl);
      const configured = runtime.getDimensions(sizeKey);
      const resolvedWidth = Number.isFinite(width) ? Number(width) : Number(configured?.width);
      const resolvedHeight = Number.isFinite(height) ? Number(height) : Number(configured?.height);
      const hasDimensions = Number.isFinite(resolvedWidth) && Number.isFinite(resolvedHeight);
      const useProxy = typeof preferOptimized === 'boolean' ? preferOptimized : runtime.shouldUseProxy();
      const optimized = sanitized && useProxy && hasDimensions
        ? buildImageProxyUrl(sanitized, {
            sanitizeImageUrl,
            width: resolvedWidth,
            height: resolvedHeight,
            fit: 'cover',
            output: 'webp'
          })
        : '';
      const hasDistinctOptimizedSource = Boolean(optimized && optimized !== sanitized);
      const primaryFallback = hasDistinctOptimizedSource ? sanitized : placeholder;
      const secondaryFallback = hasDistinctOptimizedSource && sanitized && placeholder && sanitized !== placeholder ? placeholder : '';
      const loading = runtime.getLoading(index, { eagerCount, priorityCount });
      return {
        optimized,
        src: optimized || sanitized || placeholder,
        fallback: hasDistinctOptimizedSource ? sanitized : '',
        fallbackSrc: primaryFallback,
        fallbackSecondary: secondaryFallback,
        width: hasDimensions ? resolvedWidth : null,
        height: hasDimensions ? resolvedHeight : null,
        ...loading
      };
    },

    buildImageAttributes({
      includeLoading = false,
      includeDimensions = true,
      ...resolveOptions
    } = {}) {
      const decision = runtime.resolveImage(resolveOptions);
      const parts = [`src="${escapeAttr(decision.src)}"`];
      if (includeDimensions && decision.width && decision.height) {
        parts.push(`width="${decision.width}" height="${decision.height}"`);
      }
      if (includeLoading) {
        parts.push(`loading="${decision.loading}" decoding="${decision.decoding}"`);
        if (decision.fetchpriority) {
          parts.push(`fetchpriority="${decision.fetchpriority}"`);
        }
      }
      if (decision.fallbackSrc) {
        parts.push(`data-fallback-src="${escapeAttr(decision.fallbackSrc)}"`);
      }
      if (decision.fallbackSecondary) {
        parts.push(`data-fallback-secondary="${escapeAttr(decision.fallbackSecondary)}"`);
      }
      return parts.join(' ');
    },

    applyImageToElement(img, {
      alt,
      includeLoading = true,
      ...resolveOptions
    } = {}) {
      if (!img) return null;
      const decision = runtime.resolveImage(resolveOptions);
      if (decision.src) {
        img.src = decision.src;
      } else {
        img.removeAttribute('src');
      }
      if (decision.width && decision.height) {
        img.setAttribute('width', String(decision.width));
        img.setAttribute('height', String(decision.height));
      } else {
        img.removeAttribute('width');
        img.removeAttribute('height');
      }
      img.removeAttribute('srcset');
      img.removeAttribute('sizes');
      if (typeof alt === 'string') {
        img.alt = alt;
      }
      if (includeLoading) {
        img.setAttribute('loading', decision.loading);
        img.setAttribute('decoding', decision.decoding);
        if (decision.fetchpriority) {
          img.setAttribute('fetchpriority', decision.fetchpriority);
        } else {
          img.removeAttribute('fetchpriority');
        }
      }
      if (decision.fallbackSrc) {
        img.dataset.fallbackSrc = decision.fallbackSrc;
      } else {
        delete img.dataset.fallbackSrc;
      }
      if (decision.fallbackSecondary) {
        img.dataset.fallbackSecondary = decision.fallbackSecondary;
      } else {
        delete img.dataset.fallbackSecondary;
      }
      if (img.dataset.fallbackApplied) {
        delete img.dataset.fallbackApplied;
      }
      return decision;
    },

    handleImageError(img) {
      if (!img || img.tagName !== 'IMG') return false;
      if (!img.hasAttribute('data-fallback-src') || img.src === IMAGE_PLACEHOLDER) return false;
      if (isProxyImageUrl(img.currentSrc || img.src)) runtime.markFailed();
      const fallback = !img.dataset.fallbackApplied && img.dataset.fallbackSrc
        ? img.dataset.fallbackSrc
        : IMAGE_PLACEHOLDER;
      img.dataset.fallbackApplied = 'true';
      // A responsive candidate takes precedence over src unless it is removed.
      img.removeAttribute('srcset');
      img.removeAttribute('sizes');
      img.src = fallback === img.src ? IMAGE_PLACEHOLDER : fallback;
      if (img.dataset.fallbackSecondary) {
        img.dataset.fallbackSrc = img.dataset.fallbackSecondary;
        delete img.dataset.fallbackSecondary;
        delete img.dataset.fallbackApplied;
      }
      return true;
    }
  };

  return runtime;
};
