import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import {
  buildWatchlistCounts,
  createWatchlistLifecycle,
  WATCH_STATUS_VALUES
} from '../../src/features/watchlist/watchlist-state.js';

// Stateful property-based model checking for Watchlist Lifecycle, locking in:
// - 7b5d58a (storage write failure must never mutate live or persisted entries)
// - 7dcb353 (catalog snapshot refresh preserves all user fields)
// - Legacy bookmark migration safety under write failures
// - Cross-field status/progress/timestamp/count invariants

const createMemoryStore = () => {
  const map = new Map<string, string>();
  let failWrites = false;
  return {
    map,
    setFailWrites(v: boolean) { failWrites = v; },
    getJSON(key: string) {
      const raw = map.get(key);
      return raw ? JSON.parse(raw) : null;
    },
    getRaw(key: string) { return map.get(key) || ''; },
    setJSON(key: string, payload: unknown) {
      if (failWrites) return false;
      map.set(key, JSON.stringify(payload));
      return true;
    },
    setRaw(key: string, raw: string) {
      if (failWrites) return false;
      map.set(key, String(raw));
      return true;
    },
    removeItem(key: string) {
      map.delete(key);
      return true;
    }
  };
};

type Model = { entries: Map<string, { status: string; progress: number; loved: boolean }>; failWrites: boolean };
type Real = { lifecycle: ReturnType<typeof createWatchlistLifecycle>; store: ReturnType<typeof createMemoryStore>; tick: () => number };

const idArb = fc.constantFrom('a', 'b', 'c', 'd');
const statusArb = fc.constantFrom('planned', 'watching', 'completed', 'dropped', '');
const epCountArb = fc.option(fc.oneof(fc.integer({ min: 1, max: 24 }), fc.constant(12.7)), { nil: undefined });

const assertInvariants = (real: Real) => {
  const entries = real.lifecycle.getEntries();
  const counts = buildWatchlistCounts(entries);
  assert.equal(counts.planned + counts.watching + counts.completed + counts.dropped, counts.all);
  assert.equal(counts.all, entries.length);
  for (const e of entries) {
    assert.ok(WATCH_STATUS_VALUES.includes(e.status), `invalid status ${e.status}`);
    assert.ok(Number.isSafeInteger(e.progress) && e.progress >= 0, `invalid progress ${e.progress}`);
    assert.ok(Number.isFinite(e.updatedAt) && e.updatedAt > 0, `invalid updatedAt ${e.updatedAt}`);
    if (e.status === 'planned') assert.equal(e.progress, 0);
  }
};

class ToggleFailCommand implements fc.Command<Model, Real> {
  constructor(readonly fail: boolean) {}
  check = () => true;
  run(m: Model, r: Real) {
    m.failWrites = this.fail;
    r.store.setFailWrites(this.fail);
  }
  toString = () => `ToggleFail(${this.fail})`;
}

class SetStatusCommand implements fc.Command<Model, Real> {
  constructor(readonly id: string, readonly status: string, readonly episodeCount: number | undefined) {}
  check = () => true;
  run(m: Model, r: Real) {
    const beforeLive = JSON.stringify(r.lifecycle.getEntries());
    const beforeRaw = r.lifecycle.getPersistedRaw();
    const res = r.lifecycle.setStatus(this.id, this.status, { episodeCount: this.episodeCount });
    if (m.failWrites && res.reason === 'storage-failed') {
      assert.equal(res.changed, false);
      assert.equal(JSON.stringify(r.lifecycle.getEntries()), beforeLive, 'live state mutated on failed setStatus');
      assert.equal(r.lifecycle.getPersistedRaw(), beforeRaw, 'persisted state mutated on failed setStatus');
    }
    assertInvariants(r);
  }
  toString = () => `SetStatus(${this.id}, ${this.status}, ${this.episodeCount})`;
}

class SetProgressCommand implements fc.Command<Model, Real> {
  constructor(readonly id: string, readonly progress: number, readonly episodeCount: number | undefined) {}
  check = () => true;
  run(m: Model, r: Real) {
    const beforeLive = JSON.stringify(r.lifecycle.getEntries());
    const beforeRaw = r.lifecycle.getPersistedRaw();
    const res = r.lifecycle.setProgress(this.id, this.progress, { episodeCount: this.episodeCount });
    if (m.failWrites) {
      assert.equal(res.changed, false);
      assert.equal(JSON.stringify(r.lifecycle.getEntries()), beforeLive, 'live state mutated on failed setProgress');
      assert.equal(r.lifecycle.getPersistedRaw(), beforeRaw, 'persisted state mutated on failed setProgress');
    }
    assertInvariants(r);
  }
  toString = () => `SetProgress(${this.id}, ${this.progress}, ${this.episodeCount})`;
}

class SetLovedCommand implements fc.Command<Model, Real> {
  constructor(readonly id: string, readonly loved: boolean) {}
  check = () => true;
  run(m: Model, r: Real) {
    const beforeLive = JSON.stringify(r.lifecycle.getEntries());
    const beforeRaw = r.lifecycle.getPersistedRaw();
    const res = r.lifecycle.setLoved(this.id, this.loved);
    if (m.failWrites) {
      assert.equal(res.changed, false);
      assert.equal(JSON.stringify(r.lifecycle.getEntries()), beforeLive, 'live state mutated on failed setLoved');
      assert.equal(r.lifecycle.getPersistedRaw(), beforeRaw, 'persisted state mutated on failed setLoved');
    }
    assertInvariants(r);
  }
  toString = () => `SetLoved(${this.id}, ${this.loved})`;
}

class EnsureEntryCommand implements fc.Command<Model, Real> {
  constructor(readonly id: string) {}
  check = () => true;
  run(m: Model, r: Real) {
    const beforeLive = JSON.stringify(r.lifecycle.getEntries());
    const beforeRaw = r.lifecycle.getPersistedRaw();
    const res = r.lifecycle.ensureEntry(this.id, { status: 'planned', progress: 0 });
    if (m.failWrites && !r.lifecycle.getEntry(this.id)) {
      assert.equal(res.changed, false);
      assert.equal(JSON.stringify(r.lifecycle.getEntries()), beforeLive, 'live state mutated on failed ensureEntry');
      assert.equal(r.lifecycle.getPersistedRaw(), beforeRaw, 'persisted state mutated on failed ensureEntry');
    }
    assertInvariants(r);
  }
  toString = () => `EnsureEntry(${this.id})`;
}

test('property (7b5d58a): stateful Watchlist Lifecycle preserves invariants and storage-failure atomicity across all commands', () => {
  const allCommands = fc.commands([
    fc.boolean().map((b) => new ToggleFailCommand(b)),
    fc.tuple(idArb, statusArb, epCountArb).map(([id, s, ep]) => new SetStatusCommand(id, s, ep)),
    fc.tuple(idArb, fc.integer({ min: -5, max: 50 }), epCountArb).map(([id, p, ep]) => new SetProgressCommand(id, p, ep)),
    fc.tuple(idArb, fc.boolean()).map(([id, loved]) => new SetLovedCommand(id, loved)),
    idArb.map((id) => new EnsureEntryCommand(id))
  ], { maxCommands: 25 });

  fc.assert(fc.property(allCommands, (cmds) => {
    let time = 1000;
    const store = createMemoryStore();
    const lifecycle = createWatchlistLifecycle({ storage: store as any, now: () => (time += 10) });
    const model: Model = { entries: new Map(), failWrites: false };
    const real: Real = { lifecycle, store, tick: () => (time += 10) };
    fc.modelRun(() => ({ model, real }), cmds);
  }), { numRuns: 200 });
});

test('property (7dcb353): catalog snapshot enrichment never alters user status, progress, loved, or timestamps', () => {
  fc.assert(fc.property(
    fc.uniqueArray(fc.record({
      id: fc.constantFrom('a', 'b', 'c', 'd'),
      status: fc.constantFrom('planned', 'watching', 'completed', 'dropped'),
      progress: fc.integer({ min: 0, max: 50 }),
      loved: fc.boolean()
    }), { minLength: 1, maxLength: 4, selector: (x) => x.id }),
    (items) => {
      let time = 1000;
      const store = createMemoryStore();
      const lifecycle = createWatchlistLifecycle({ storage: store as any, now: () => (time += 10) });
      for (const item of items) {
        lifecycle.setStatus(item.id, item.status);
        if (item.status !== 'planned') lifecycle.setProgress(item.id, item.progress);
        if (item.loved) lifecycle.setLoved(item.id, true);
      }
      const before = lifecycle.getEntries().map(({ snapshot: _s, ...userFields }) => userFields);
      const catalog = items.map((item) => ({ id: item.id, title: `Enriched ${item.id}`, cover: `https://cdn.myanimelist.net/${item.id}.jpg` }));
      lifecycle.refreshSnapshotsFromCatalog(catalog, { persist: true });
      const after = lifecycle.getEntries().map(({ snapshot: _s, ...userFields }) => userFields);
      assert.deepEqual(after, before);
    }
  ), { numRuns: 150 });
});

test('property: migrateLegacy never deletes legacy bookmarks if persisting the migrated watchlist fails', () => {
  fc.assert(fc.property(
    fc.uniqueArray(fc.constantFrom('a', 'b', 'c'), { minLength: 1, maxLength: 3 }),
    (legacyIds) => {
      const store = createMemoryStore();
      store.map.set('rekonime.bookmarks', JSON.stringify(legacyIds));
      store.setFailWrites(true);
      const lifecycle = createWatchlistLifecycle({ storage: store as any, now: () => 2000 });
      const result = lifecycle.migrateLegacy();
      assert.equal(result.changed, false);
      assert.equal(result.removedLegacy, false);
      assert.ok(store.map.has('rekonime.bookmarks'), 'legacy bookmarks were deleted despite write failure!');
      assert.equal(lifecycle.getEntries().length, 0, 'live entries mutated despite write failure!');
    }
  ), { numRuns: 50 });
});
