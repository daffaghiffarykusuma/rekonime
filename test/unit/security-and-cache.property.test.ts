import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import {
  TRAILER_EMBED_HOSTS,
  TRAILER_URL_HOSTS,
  buildTrailerUrls,
  resolveTrustedTrailerMessageOrigin,
  sanitizeTrailerEmbedUrl,
  sanitizeTrailerUrl
} from '../../src/shared/security/trailer-url-policy.ts';
import {
  decodeHtmlEntities,
  escapeAttr,
  escapeHtml,
  sanitizeClassList,
  sanitizeClassToken
} from '../../src/shared/security/html-escape.ts';
import { isBoundedImportText } from '../../src/shared/security/import-limits.ts';
import { SchemaValidator } from '../../src/features/catalog/schema-validator.js';
import { CacheManager } from '../../src/shared/services/cache-manager.ts';
import { formatCountdownLabel, formatLocalDateTimeLabel } from '../../src/features/airing/airing-schedule.ts';
import { restorePersonalData } from '../../src/features/preferences/personal-data-restore.ts';
import { createTasteProfileStore } from '../../src/features/preferences/taste-profile.ts';
import { createWatchlistLifecycle } from '../../src/features/watchlist/watchlist-state.js';

// Property-based tests locking in historical security & resilience fixes
// (145b087, 6918865, 685cc47, a36756b, b67cf41) and verified counterexamples.

const hostPoisonArb = fc.oneof(
  fc.string({ maxLength: 60 }),
  fc.constantFrom(
    '../../redirect?q=https://evil.example',
    'abc?Autoplay=1&autoplay=1',
    'https://evil.youtube.com/embed/abc',
    'https://youtube.com.evil.example/embed/abc',
    'https://user:pass@www.youtube.com/embed/abc',
    'https://www.youtube.com/embed/dQw4w9WgXcQ?AUTOPLAY=1&mute=1',
    'javascript:alert(1)',
    'http://www.youtube.com/watch?v=abc',
    'https:youtube.com/watch?v=abc'
  )
);

test('property (145b087, a36756b): trailer URLs enforce exact host allowlist, reject ID traversal, and strip autoplay case-insensitively', () => {
  fc.assert(fc.property(hostPoisonArb, hostPoisonArb, hostPoisonArb, (id, url, embedUrl) => {
    const built = buildTrailerUrls({ id, url, embedUrl });
    if (built.url) {
      const parsed = new URL(built.url);
      assert.equal(parsed.protocol, 'https:');
      assert.ok(TRAILER_URL_HOSTS.includes(parsed.hostname), `unexpected host ${parsed.hostname}`);
      assert.equal(parsed.username, '');
      assert.equal(parsed.password, '');
    }
    if (built.embedUrl) {
      const parsed = new URL(built.embedUrl);
      assert.equal(parsed.protocol, 'https:');
      assert.ok(TRAILER_EMBED_HOSTS.includes(parsed.hostname), `unexpected embed host ${parsed.hostname}`);
      for (const k of parsed.searchParams.keys()) {
        assert.notEqual(k.toLowerCase(), 'autoplay', 'autoplay param survived case-insensitive check');
      }
    }
    // ID-only path traversal must never escape /embed/
    const idOnly = buildTrailerUrls({ id });
    if (idOnly.embedUrl) {
      const parsed = new URL(idOnly.embedUrl);
      assert.ok(parsed.pathname.startsWith('/embed/'), `ID escaped /embed/: ${parsed.pathname}`);
      assert.equal(parsed.search, '');
    }
    const origin = resolveTrustedTrailerMessageOrigin(embedUrl);
    if (origin) {
      const parsed = new URL(origin);
      assert.equal(parsed.protocol, 'https:');
      assert.ok(TRAILER_EMBED_HOSTS.includes(parsed.hostname));
    }
    assert.equal(sanitizeTrailerUrl(built.url), built.url);
    assert.equal(sanitizeTrailerEmbedUrl(built.embedUrl), built.embedUrl);
  }), { numRuns: 400 });
});

test('property (6918865): HTML escaping, class sanitization, and astral-safe entity decoding satisfy security invariants', () => {
  fc.assert(fc.property(fc.string({ maxLength: 80 }), (input) => {
    const escaped = escapeHtml(input);
    assert.equal(/[<>'"]/.test(escaped), false, 'raw HTML special char leaked');
    const attrEscaped = escapeAttr(input);
    assert.equal(/[<>'"`]/.test(attrEscaped), false, 'raw attr special char leaked');

    const cls = sanitizeClassList(input, '  valid_class-1  ', 'valid_class-1');
    assert.match(cls, /^([A-Za-z0-9_-]+( [A-Za-z0-9_-]+)*)?$/);
    assert.equal(sanitizeClassList(cls), cls, 'sanitizeClassList not idempotent');
    assert.equal(sanitizeClassToken(sanitizeClassToken(input)), sanitizeClassToken(input));
  }), { numRuns: 300 });

  // Regression: 16-bit wrap in String.fromCharCode turned &#x1003C; into '<' and corrupted astral emoji.
  assert.notEqual(decodeHtmlEntities('&#x1003C;'), '<');
  assert.equal(decodeHtmlEntities('&#x1F600;'), '😀');
  assert.equal(decodeHtmlEntities(0), '0');
});

test('property (685cc47, b67cf41): SchemaValidator is prototype-safe and rejects negative watchlist progress; import limits enforce byte/length caps', () => {
  const protoKey = fc.constantFrom('__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', 'rekonime.watchlist', 'rekonime.settings');
  fc.assert(fc.property(protoKey, fc.jsonValue({ maxDepth: 2 }), (key, val) => {
    const res = SchemaValidator.validate(key, val);
    assert.equal(typeof res, 'boolean', `non-boolean result for key=${key}`);
  }), { numRuns: 200 });

  fc.assert(fc.property(fc.integer({ min: -100, max: -1 }), (neg) => {
    assert.equal(SchemaValidator.validate('rekonime.watchlist', {
      version: 1,
      entries: [{ id: 'a', status: 'watching', progress: neg, updatedAt: 1000 }]
    }), false);
  }), { numRuns: 50 });

  fc.assert(fc.property(fc.oneof(fc.string({ maxLength: 200 }), fc.integer(), fc.constant(null), fc.constant(undefined)), (input) => {
    assert.equal(isBoundedImportText(input), typeof input === 'string');
  }), { numRuns: 100 });
  assert.equal(isBoundedImportText('😀'.repeat(2_621_441)), false, 'UTF-8 byte length > 10 MiB must be rejected');
});

test('property: CacheManager honors allowExpired consistently across localStorage & memory and never resurrects stale memory', () => {
  fc.assert(fc.property(
    fc.stringMatching(/^[a-z0-9._-]{1,16}$/),
    fc.jsonValue({ maxDepth: 2 }).filter((v) => v !== null && v !== undefined && !(typeof v === 'object' && '__rekonimeCache' in (v as any))),
    fc.integer({ min: 10, max: 5000 }),
    (key, value, ttlMs) => {
      const store = new Map<string, string>();
      let clock = 10_000;
      const origGetStorage = CacheManager.getStorage;
      const origNow = CacheManager.now;
      try {
        CacheManager.clearMemory();
        CacheManager.now = () => clock;
        // 1. Simulate failed storage write -> goes to memory fallback
        CacheManager.getStorage = () => null;
        CacheManager.setJSON(key, 'stale-memory', { ttlMs: 1000 } as any);
        // 2. Restore storage -> successful write must clear stale memory
        CacheManager.getStorage = () => ({
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => { store.set(k, v); },
          removeItem: (k: string) => { store.delete(k); }
        }) as any;
        const expected = JSON.parse(JSON.stringify(value));
        assert.equal(CacheManager.setJSON(key, value, { ttlMs } as any), true);
        assert.equal(CacheManager.getMemory(key), undefined, 'stale memory entry was not cleared');
        assert.deepEqual(CacheManager.getJSON(key), expected);

        // 3. Expire entry -> allowExpired: true must return value, allowExpired: false must evict
        clock += ttlMs + 1;
        assert.deepEqual(CacheManager.getJSON(key, { allowExpired: true, fallback: null }), expected);
        assert.equal(CacheManager.getJSON(key, { allowExpired: false, fallback: null }), null);
      } finally {
        CacheManager.getStorage = origGetStorage;
        CacheManager.now = origNow;
        CacheManager.clearMemory();
      }
    }
  ), { numRuns: 150 });
});

test('property: airing countdown & date formatting never throw or produce Infinity/NaN labels', () => {
  const numArb = fc.oneof(
    fc.double({ noDefaultInfinity: false }),
    fc.constant(Number.POSITIVE_INFINITY),
    fc.constant(Number.NEGATIVE_INFINITY),
    fc.constant(Number.NaN),
    fc.integer({ min: -1e16, max: 1e16 })
  );
  fc.assert(fc.property(numArb, numArb, (target, now) => {
    const countdown = formatCountdownLabel(target, now);
    assert.equal(typeof countdown, 'string');
    assert.equal(countdown.includes('Infinity'), false, `Infinity leaked: ${countdown}`);
    assert.equal(countdown.includes('NaN'), false, `NaN leaked: ${countdown}`);
    const dt = formatLocalDateTimeLabel(target);
    assert.equal(typeof dt, 'string');
  }), { numRuns: 200 });
});

test('property: profile-only Personal Data Restore leaves empty storage untouched on write failure', () => {
  fc.assert(fc.property(
    fc.array(fc.constantFrom('Action', 'Drama', 'Comedy'), { maxLength: 3 }),
    (preferredGenres) => {
      const values = new Map<string, string>();
      const storage = {
        getJSON: (k: string) => (values.has(k) ? JSON.parse(values.get(k)!) : null),
        getRaw: (k: string) => values.get(k) || '',
        getItem: (k: string) => values.get(k) || null,
        setJSON: (k: string, v: unknown) => {
          values.set(k, JSON.stringify(v));
          return false; // Simulate partial write + failure
        },
        setItem: (k: string, v: string) => { values.set(k, v); return true; },
        setRaw: (k: string, v: string) => { values.set(k, v); return true; },
        removeItem: (k: string) => values.delete(k)
      };
      const tasteProfileStore = createTasteProfileStore({ storage, now: () => 2000 });
      tasteProfileStore.load();
      const watchlistLifecycle = createWatchlistLifecycle({ storage, now: () => 2000 } as any);
      assert.equal(values.has('rekonime.tasteProfile'), false);
      const res = restorePersonalData(
        { version: 1, explicit: { preferredGenres } },
        { tasteProfileStore, watchlistLifecycle, storage }
      );
      assert.equal(res.ok, false);
      assert.equal(values.has('rekonime.tasteProfile'), false, 'failed profile-only restore left data in previously empty storage');
    }
  ), { numRuns: 50 });
});
