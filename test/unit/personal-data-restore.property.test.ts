import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import { restorePersonalData } from '../../src/features/preferences/personal-data-restore.ts';
import { createTasteProfileStore } from '../../src/features/preferences/taste-profile.ts';
import { createWatchlistLifecycle } from '../../src/features/watchlist/watchlist-state.js';

// Property-based checks for backup restore. fast-check prints a seed and a shrunk
// counterexample on failure. Rerun one with fc.assert(..., { seed, path }).

const TASTE_KEY = 'rekonime.tasteProfile';
const WATCHLIST_KEY = 'rekonime.watchlist';
const JOURNAL_KEY = 'rekonime.personalDataRestoreJournal';

const memoryStorage = (failingKeys: Set<string>) => {
  const values = new Map<string, string>();
  return {
    values,
    getJSON: (key: string) => {
      const value = values.get(key);
      return value ? JSON.parse(value) : null;
    },
    getRaw: (key: string) => values.get(key) || '',
    getItem: (key: string) => values.get(key) || null,
    setJSON: (key: string, value: unknown) => {
      // A failed write may still leave partial data behind, so store it first.
      values.set(key, JSON.stringify(value));
      return !failingKeys.has(key);
    },
    setItem: (key: string, value: string) => {
      values.set(key, String(value));
      return true;
    },
    setRaw: (key: string, value: string) => {
      values.set(key, String(value));
      return true;
    },
    removeItem: (key: string) => values.delete(key)
  };
};

const harness = (failingKeys: Set<string>) => {
  const failing = new Set<string>();
  const storage = memoryStorage(failing);
  const tasteProfileStore = createTasteProfileStore({ storage, now: () => 2000 });
  tasteProfileStore.load();
  tasteProfileStore.commitProfile({
    version: 1,
    explicit: { moreLikeTitleIds: [], notForMeTitleIds: [], preferredGenres: ['Drama'], preferredThemes: [], reducedGenres: [], reducedThemes: [] }
  });
  const existing = {
    id: 'existing', status: 'planned', progress: 0, updatedAt: 1000,
    snapshot: { id: 'existing', title: 'Existing', cover: 'existing.jpg', genres: ['Drama'] }
  };
  const entries = new Map([[existing.id, existing]]);
  const watchlistLifecycle = createWatchlistLifecycle({ storage, now: () => 2000, entries } as any);
  watchlistLifecycle.commitEntries(entries);
  // Inject write failures only after the starting state is saved.
  for (const key of failingKeys) failing.add(key);
  return { storage, tasteProfileStore, watchlistLifecycle };
};

const tag = fc.constantFrom('Drama', 'Action', 'Comedy', 'Romance', 'Mecha', '');
const entryId = fc.constantFrom('a', 'b', 'c', 'existing', ' a ', '');

const snapshot = (id: string) => fc.record({
  id: fc.oneof({ weight: 5, arbitrary: fc.constant(id) }, { weight: 1, arbitrary: fc.constantFrom('other', '') }),
  title: fc.constantFrom('Title', '', '  '),
  cover: fc.constantFrom('cover.jpg', ''),
  genres: fc.array(tag, { maxLength: 4 }),
  malId: fc.oneof(fc.constant(null), fc.integer({ min: -1, max: 5 }))
}, { requiredKeys: ['id', 'title', 'cover'] });

const watchlistEntry = entryId.chain((id) => fc.record({
  id: fc.constant(id),
  status: fc.constantFrom('planned', 'watching', 'completed', 'dropped', 'paused'),
  progress: fc.oneof(fc.integer({ min: -1, max: 50 }), fc.constant(1.5)),
  updatedAt: fc.oneof(fc.integer({ min: 0, max: 5000 }), fc.constant(Number.NaN)),
  loved: fc.oneof(fc.boolean(), fc.constant('yes')),
  snapshot: snapshot(id)
}, { requiredKeys: ['id', 'status', 'progress', 'updatedAt'] }));

const validWatchlistEntry = fc.constantFrom('a', 'b', 'c', 'existing').chain((id) => fc.record({
  id: fc.constant(id),
  status: fc.constantFrom('planned', 'watching', 'completed', 'dropped'),
  progress: fc.integer({ min: 0, max: 50 }),
  updatedAt: fc.integer({ min: 1, max: 5000 }),
  snapshot: fc.record({ id: fc.constant(id), title: fc.constant(`Title ${id}`), cover: fc.constant(`${id}.jpg`), genres: fc.array(tag, { maxLength: 3 }) })
}));

const watchlist = fc.oneof(
  { weight: 3, arbitrary: fc.uniqueArray(validWatchlistEntry, { maxLength: 4, selector: (entry) => entry.id }) },
  { weight: 1, arbitrary: fc.array(watchlistEntry, { maxLength: 6 }) }
);

const tasteProfile = fc.record({
  version: fc.constantFrom(1, 2, undefined),
  explicit: fc.record({
    preferredGenres: fc.array(tag, { maxLength: 3 }),
    reducedGenres: fc.array(tag, { maxLength: 3 })
  }, { requiredKeys: [] })
}, { requiredKeys: ['explicit'] });

// Mostly well-formed exports, with random corruption in every field.
const backupPayload = fc.oneof(
  fc.record({
    version: fc.constantFrom(1, 1, 1, 2),
    generatedAt: fc.constant('2026-01-01T00:00:00.000Z'),
    tasteProfile,
    watchlist
  }, { requiredKeys: ['version', 'tasteProfile', 'watchlist'] }),
  tasteProfile,
  fc.jsonValue({ maxDepth: 3 })
);

const failingKeys = fc.subarray([TASTE_KEY, WATCHLIST_KEY, JOURNAL_KEY]).map((keys) => new Set(keys));

test('property: restore is all-or-nothing under any payload and any write failure', () => {
  fc.assert(fc.property(backupPayload, failingKeys, (payload, failing) => {
    const { storage, tasteProfileStore, watchlistLifecycle } = harness(failing);
    const before = {
      taste: tasteProfileStore.getPersistedRaw(),
      watchlist: watchlistLifecycle.getPersistedRaw()
    };

    const result = restorePersonalData(payload, { tasteProfileStore, watchlistLifecycle, storage });

    if (result.ok) {
      assert.equal(storage.values.has(JOURNAL_KEY), false, 'journal left behind after success');
      if (result.mode === 'full') {
        const restoredIds = watchlistLifecycle.getEntries().map((entry) => entry.id).sort();
        const payloadIds = (payload as { watchlist: Array<{ id: string }> }).watchlist.map((entry) => entry.id.trim()).sort();
        assert.deepEqual(restoredIds, payloadIds);
        assert.equal(result.watchlistCount, payloadIds.length);
      } else {
        assert.equal(watchlistLifecycle.getPersistedRaw(), before.watchlist, 'profile-only restore changed the watchlist');
      }
      return;
    }

    // rollback_failure means the journal itself could not be cleared, so the
    // next start recovers it. Every other failure must leave storage unchanged.
    if (result.reason === 'rollback_failure') return;
    assert.equal(tasteProfileStore.getPersistedRaw(), before.taste, `${result.reason} changed the taste profile`);
    assert.equal(watchlistLifecycle.getPersistedRaw(), before.watchlist, `${result.reason} changed the watchlist`);
  }), { numRuns: 500 });
});
