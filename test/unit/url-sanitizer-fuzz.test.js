import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { sanitizeUrl, sanitizeImageUrl } from '../../src/shared/security/urlSanitizer.ts';

const EDGE_CASE_URLS = [
  '',
  '   ',
  'javascript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  '///evil.example/path',
  '//evil.example/path',
  'https://example.com/%0d%0aSet-Cookie:test',
  'https://example.com/\u0000',
  'http://example.com',
  '/relative/path',
  './relative/path',
  'https://www.youtube.com/watch?v=abc123',
  'https://youtube.com.evil.example/watch?v=abc123',
  'https://[::1]/',
  'not-a-url',
  'ftp://example.com/file.txt'
];

test('sanitizeUrl returns only allowed protocol/hosts for edge-case inputs', () => {
  for (const allowRelative of [false, true]) {
    for (const value of EDGE_CASE_URLS) {
      const safe = sanitizeUrl(value, {
        allowRelative,
        allowedProtocols: ['https:'],
        allowedHosts: ['example.com', 'www.youtube.com']
      });
      if (!safe) continue;
      if (allowRelative && /^(?:\.{1,2}\/|\/)/.test(safe)) {
        assert.equal(safe.startsWith('//'), false);
        continue;
      }
      const parsed = new URL(safe);
      assert.equal(parsed.protocol, 'https:');
      assert.ok(['example.com', 'www.youtube.com'].includes(parsed.hostname));
    }
  }
});

// Property-based checks. fast-check prints a seed and a shrunk counterexample
// on failure. Rerun one with fc.assert(..., { seed, path }).
const BASE_URL = 'https://rekonime.test/app/';
const BASE_ORIGIN = new URL(BASE_URL).origin;
const ALLOWED_HOSTS = ['example.com', 'www.youtube.com'];

// URL fragments that parsers treat specially. Joining them in random order finds
// inputs a fixed list misses, such as "/\t/evil.example".
const urlFragment = fc.constantFrom(
  '/', '//', '\\', '.', '..', './', '../', ':', '@', '?', '#', '%2f', '%5c', '%00',
  '\t', '\n', '\r', ' ', '\u0000', '\u007f', '\u00a0', '\u2028',
  'https:', 'http:', 'javascript:', 'data:', 'ftp:', 'HTTPS:', 'JaVaScRiPt:',
  'evil.example', 'example.com', 'example.com.evil.example', 'www.youtube.com',
  '[::1]', '127.0.0.1', 'localhost', 'x', 'path', 'alert(1)'
);
const urlLikeString = fc.array(urlFragment, { maxLength: 12 }).map((parts) => parts.join(''));
const relativeLikeString = fc.tuple(fc.constantFrom('/', './', '../'), urlLikeString)
  .map(([prefix, rest]) => prefix + rest);
const anyInput = fc.oneof(
  urlLikeString,
  relativeLikeString,
  fc.webUrl({ withQueryParameters: true, withFragments: true }),
  fc.string({ unit: 'binary', maxLength: 64 })
);
const options = fc.record({
  allowRelative: fc.boolean(),
  allowSubdomains: fc.boolean(),
  allowedProtocols: fc.constantFrom(['https:'], ['https:', 'http:']),
  allowedHosts: fc.constantFrom(null, [], ALLOWED_HOSTS)
});

const isRelativeOutput = (value) => !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value);

const hostAllowed = (hostname, allowedHosts, allowSubdomains) => {
  if (!allowedHosts || allowedHosts.length === 0) return true;
  return allowedHosts.some((allowed) => hostname === allowed || (allowSubdomains && hostname.endsWith(`.${allowed}`)));
};

test('property: sanitizeUrl output is empty, a same-origin relative path, or an allowed absolute URL', () => {
  fc.assert(fc.property(anyInput, options, (raw, opts) => {
    const safe = sanitizeUrl(raw, { ...opts, baseUrl: BASE_URL });
    assert.equal(typeof safe, 'string');
    if (!safe) return;
    assert.equal(safe.startsWith('//'), false);

    if (isRelativeOutput(safe)) {
      assert.equal(opts.allowRelative, true, `relative output ${JSON.stringify(safe)} without allowRelative`);
      assert.equal(new URL(safe, BASE_URL).origin, BASE_ORIGIN, `${JSON.stringify(safe)} leaves the base origin`);
      return;
    }

    const parsed = new URL(safe);
    assert.ok(opts.allowedProtocols.includes(parsed.protocol), `protocol ${parsed.protocol}`);
    assert.ok(hostAllowed(parsed.hostname, opts.allowedHosts, opts.allowSubdomains), `host ${parsed.hostname}`);
  }), { numRuns: 2000 });
});

test('property: relative output always stays on the base origin', () => {
  fc.assert(fc.property(relativeLikeString, (raw) => {
    const safe = sanitizeUrl(raw, { allowRelative: true, baseUrl: BASE_URL });
    if (!safe || !isRelativeOutput(safe)) return;
    assert.equal(new URL(safe, BASE_URL).origin, BASE_ORIGIN, `${JSON.stringify(safe)} leaves the base origin`);
  }), { numRuns: 2000 });
});

test('property: sanitizeUrl is idempotent', () => {
  fc.assert(fc.property(anyInput, options, (raw, opts) => {
    const once = sanitizeUrl(raw, { ...opts, baseUrl: BASE_URL });
    assert.equal(sanitizeUrl(once, { ...opts, baseUrl: BASE_URL }), once);
  }), { numRuns: 1000 });
});

test('property: sanitizeImageUrl only returns https URLs', () => {
  fc.assert(fc.property(anyInput, fc.boolean(), (raw, allowSubdomains) => {
    const safe = sanitizeImageUrl(raw, { baseUrl: BASE_URL, allowedHosts: ALLOWED_HOSTS, allowSubdomains });
    if (!safe) return;
    const parsed = new URL(safe);
    assert.equal(parsed.protocol, 'https:');
    assert.ok(hostAllowed(parsed.hostname, ALLOWED_HOSTS, allowSubdomains));
  }), { numRuns: 1000 });
});

test('relative paths that browsers resolve cross-origin are rejected', () => {
  for (const value of ['/\\evil.example/x', '/\t/evil.example/x', '/\n/evil.example', '/\r/evil.example', '/%09/ok']) {
    const safe = sanitizeUrl(value, { allowRelative: true, baseUrl: BASE_URL });
    if (safe) assert.equal(new URL(safe, BASE_URL).origin, BASE_ORIGIN, JSON.stringify(value));
  }
  assert.equal(sanitizeUrl('/\\evil.example/x', { allowRelative: true, baseUrl: BASE_URL }), '');
  assert.equal(sanitizeUrl('/\t/evil.example/x', { allowRelative: true, baseUrl: BASE_URL }), '');
  assert.equal(sanitizeUrl('/assets/a.png', { allowRelative: true, baseUrl: BASE_URL }), '/assets/a.png');
});
