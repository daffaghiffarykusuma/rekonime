// @ts-check
import { createImageProxyRuntime, sanitizeCoverImageUrl } from '../../shared/runtime/image-proxy-runtime.ts';

(function preloadWatchlistCover() {
  try {
    const raw = localStorage.getItem('rekonime.watchlist');
    if (!raw) return;

    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return;

    const entries = Array.isArray(data) ? data : data.entries;
    if (!Array.isArray(entries) || entries.length === 0) return;

    const entryWithCover = entries.find((entry) => {
      return entry && entry.snapshot && typeof entry.snapshot.cover === 'string' && entry.snapshot.cover.trim();
    }) || entries[0];

    const cover = entryWithCover && entryWithCover.snapshot && entryWithCover.snapshot.cover;
    if (!cover || typeof cover !== 'string') return;

    let trimmed = cover.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('//')) {
      trimmed = `https:${trimmed}`;
    }

    const sanitized = sanitizeCoverImageUrl(trimmed);
    if (!sanitized) return;

    const runtime = createImageProxyRuntime({ waitForLoad: false });
    const proxyOk = runtime.getStatus() === true;
    const { src: linkUrl } = runtime.resolveImage({
      coverUrl: sanitized,
      sizeKey: 'card',
      preferOptimized: proxyOk
    });
    if (!linkUrl || linkUrl.startsWith('data:')) return;

    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'image';
    link.href = linkUrl;
    link.setAttribute('fetchpriority', 'high');
    link.crossOrigin = 'anonymous';
    document.head.appendChild(link);
  } catch {
    // Ignore preload errors
  }
}());
