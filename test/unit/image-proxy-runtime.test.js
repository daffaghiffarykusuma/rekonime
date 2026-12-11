import test from 'node:test';
import assert from 'node:assert/strict';
import { setupDom } from '../helpers/dom.js';
import { createImageProxyRuntime, sanitizeCoverImageUrl } from '../../src/shared/runtime/image-proxy-runtime.ts';

test('image proxy runtime schedules probe and persists healthy status', async () => {
  setupDom();
  const storageKey = 'rekonime.imageProxyRuntime.test';
  localStorage.removeItem(storageKey);

  const originalImage = globalThis.Image;
  globalThis.Image = class {
    set src(_value) {
      setTimeout(() => {
        if (typeof this.onload === 'function') {
          this.onload();
        }
      }, 0);
    }
  };

  const runtime = createImageProxyRuntime({
    storageKey,
    ttlMs: 60_000,
    timeoutMs: 50,
    queueTask: (callback) => {
      callback();
      return null;
    },
    waitForLoad: false
  });

  assert.equal(runtime.shouldUseProxy(), false);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(runtime.getStatus(), true);
  const persisted = JSON.parse(localStorage.getItem(storageKey));
  assert.equal(persisted.ok, true);
  assert.ok(Number.isFinite(persisted.checkedAt));
  assert.equal(createImageProxyRuntime({ storageKey, ttlMs: 60_000 }).getStatus(), true);

  globalThis.Image = originalImage;
});

test('image proxy runtime resolves complete image delivery and failure transition', () => {
  setupDom('<img id="cover">');
  const runtime = createImageProxyRuntime({
    storageKey: 'rekonime.imageProxyRuntime.decision',
    ttlMs: 60_000,
    enabled: true,
    sanitizeImageUrl: value => String(value || '').startsWith('https://') ? value : '',
    dimensions: { card: { width: 240, height: 360 } },
    queueTask: () => null,
    waitForLoad: false
  });
  runtime.storeStatus(true);

  const decision = runtime.resolveImage({
    coverUrl: 'https://cdn.myanimelist.net/show.jpg',
    sizeKey: 'card',
    placeholder: 'https://via.placeholder.com/cover.jpg',
    index: 0,
    eagerCount: 2,
    priorityCount: 1
  });
  assert.equal(decision.src.includes('images.weserv.nl'), true);
  const proxyUrl = new URL(decision.src);
  assert.equal(proxyUrl.origin, 'https://images.weserv.nl');
  assert.deepEqual(Object.fromEntries(proxyUrl.searchParams), {
    url: 'cdn.myanimelist.net/show.jpg', w: '240', h: '360', fit: 'cover', output: 'webp'
  });
  assert.equal(decision.fallbackSrc, 'https://cdn.myanimelist.net/show.jpg');
  assert.equal(decision.fallbackSecondary, 'https://via.placeholder.com/cover.jpg');
  assert.deepEqual([decision.width, decision.height], [240, 360]);
  assert.deepEqual([decision.loading, decision.fetchpriority], ['eager', 'high']);

  const img = document.getElementById('cover');
  img.src = decision.src;
  img.dataset.fallbackSrc = decision.fallbackSrc;
  img.dataset.fallbackSecondary = decision.fallbackSecondary;
  assert.equal(runtime.handleImageError(img), true);
  assert.equal(img.src, 'https://cdn.myanimelist.net/show.jpg');
  assert.equal(img.dataset.fallbackSrc, 'https://via.placeholder.com/cover.jpg');
  assert.equal(runtime.getStatus(), false);
  assert.equal(runtime.handleImageError(img), true);
  assert.equal(img.src, 'https://via.placeholder.com/cover.jpg');
  assert.equal(runtime.handleImageError(img), true);
  assert.match(img.src, /^data:image\/svg\+xml,/);
  assert.equal(runtime.handleImageError(img), false);
});

test('exhausted cover fallbacks recover without another network request and stop retrying', () => {
  setupDom('<img id="cover" alt="Anime title">');
  const runtime = createImageProxyRuntime({ enabled: false });
  const img = document.getElementById('cover');
  img.src = 'https://via.placeholder.com/120x170?text=No+Image';
  img.dataset.fallbackSrc = img.src;
  img.dataset.fallbackApplied = 'true';

  assert.equal(runtime.handleImageError(img), true);
  assert.match(img.src, /^data:image\/svg\+xml,/);
  assert.equal(img.alt, 'Anime title');
  const terminalSource = img.src;
  assert.equal(runtime.handleImageError(img), false);
  assert.equal(img.src, terminalSource);
});

test('missing covers get a built-in image without requesting the page itself', () => {
  setupDom();
  const runtime = createImageProxyRuntime({ enabled: false });
  assert.match(runtime.resolveImage({ coverUrl: '' }).src, /^data:image\/svg\+xml,/);
});

test('fallback removes responsive sources so the browser can load the replacement', () => {
  setupDom('<img id="cover">');
  const runtime = createImageProxyRuntime({ enabled: false });
  const img = document.getElementById('cover');
  img.src = 'https://example.com/missing.jpg';
  img.srcset = 'https://example.com/missing-large.jpg 2x';
  img.sizes = '100vw';
  img.dataset.fallbackSrc = 'https://example.com/original.jpg';
  assert.equal(runtime.handleImageError(img), true);
  assert.equal(img.src, 'https://example.com/original.jpg');
  assert.equal(img.hasAttribute('srcset'), false);
  assert.equal(img.hasAttribute('sizes'), false);
});

test('image proxy runtime honors TTL expiry and passes through already proxied urls', () => {
  setupDom();
  const storageKey = 'rekonime.imageProxyRuntime.ttl';
  localStorage.setItem(storageKey, JSON.stringify({ ok: true, checkedAt: Date.now() - 5000 }));
  const expiredRuntime = createImageProxyRuntime({ storageKey, ttlMs: 1000, waitForLoad: false });
  assert.equal(expiredRuntime.getStatus(), null);

  const source = 'https://images.weserv.nl/?url=cdn.myanimelist.net/images/anime/1/1l.jpg&w=240&h=360&fit=cover&output=webp';
  const freshRuntime = createImageProxyRuntime({ storageKey, ttlMs: 60_000, waitForLoad: false });
  freshRuntime.storeStatus(true);
  const decision = freshRuntime.resolveImage({ coverUrl: source, sizeKey: 'card' });
  assert.equal(decision.src, source);
  assert.equal(decision.fallback, '');
});

test('image proxy runtime enforces canonical cover host allowlist and builds/applies img attributes', () => {
  setupDom('<img id="cover" srcset="stale.jpg 2x" sizes="100vw" data-fallback-applied="true">');
  assert.equal(sanitizeCoverImageUrl('https://cdn.myanimelist.net/images/anime/1/1l.jpg'), 'https://cdn.myanimelist.net/images/anime/1/1l.jpg');
  assert.equal(sanitizeCoverImageUrl('https://evil.example/cover.jpg'), '');
  assert.equal(sanitizeCoverImageUrl('javascript:alert(1)'), '');

  const runtime = createImageProxyRuntime({ waitForLoad: false });
  runtime.storeStatus(true);
  const attrs = runtime.buildImageAttributes({
    coverUrl: 'https://cdn.myanimelist.net/show.jpg',
    sizeKey: 'recommendation',
    index: 0,
    eagerCount: 1,
    priorityCount: 1,
    includeLoading: true
  });
  assert.match(attrs, /src="https:\/\/images\.weserv\.nl\//);
  assert.match(attrs, /width="320" height="190"/);
  assert.match(attrs, /loading="eager" decoding="async" fetchpriority="high"/);
  assert.match(attrs, /data-fallback-src="https:\/\/cdn\.myanimelist\.net\/show\.jpg"/);

  const img = document.getElementById('cover');
  runtime.applyImageToElement(img, {
    coverUrl: 'https://evil.example/cover.jpg',
    sizeKey: 'card',
    alt: 'Untrusted cover'
  });
  assert.match(img.src, /^data:image\/svg\+xml,/);
  assert.equal(img.alt, 'Untrusted cover');
  assert.equal(img.getAttribute('width'), '240');
  assert.equal(img.getAttribute('height'), '360');
  assert.equal(img.hasAttribute('srcset'), false);
  assert.equal(img.hasAttribute('sizes'), false);
  assert.equal(img.dataset.fallbackApplied, undefined);
});
