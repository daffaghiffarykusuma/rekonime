import test from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import {
  parseMalWatchlistXml,
  planMalWatchlistImport,
  validateMalImportPlan
} from '../../src/features/watchlist/mal-watchlist-import.ts';
import type { WatchlistEntry, WatchStatus } from '../../src/features/watchlist/contracts/watchlist-lifecycle.ts';

// Property-based checks for MAL XML import. fast-check prints a seed and a shrunk
// counterexample on failure. Rerun one with fc.assert(..., { seed, path }).

const MAL_STATUS: Record<string, WatchStatus> = {
  'Plan to Watch': 'planned',
  Watching: 'watching',
  'On-Hold': 'watching',
  Completed: 'completed',
  Dropped: 'dropped'
};

const escapeXml = (value: string) => value
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;');

const isoDate = fc.date({ min: new Date('1990-01-01T00:00:00Z'), max: new Date('2035-12-31T00:00:00Z'), noInvalidDate: true })
  .map((date) => date.toISOString().slice(0, 10));

const malRow = fc.record({
  malId: fc.integer({ min: 1, max: 99999 }),
  // Printable ASCII, including XML-special characters, with at least one visible character.
  title: fc.string({ minLength: 1, maxLength: 40 }).filter((title) => title.trim().length > 0),
  status: fc.constantFrom(...Object.keys(MAL_STATUS)),
  watched: fc.integer({ min: 0, max: 2000 }),
  total: fc.option(fc.integer({ min: 0, max: 2000 }), { nil: null }),
  startDate: fc.option(isoDate, { nil: null }),
  finishDate: fc.option(isoDate, { nil: null })
});

type MalRow = typeof malRow extends fc.Arbitrary<infer T> ? T : never;

const malRows = fc.uniqueArray(malRow, { minLength: 1, maxLength: 25, selector: (row) => row.malId });

const toXml = (rows: MalRow[]) => `<?xml version="1.0" encoding="UTF-8" ?>
<myanimelist>
  <myinfo><user_name>fixture</user_name></myinfo>
${rows.map((row) => `  <anime>
    <series_animedb_id>${row.malId}</series_animedb_id>
    <series_title>${escapeXml(row.title)}</series_title>
    <series_episodes>${row.total ?? ''}</series_episodes>
    <my_watched_episodes>${row.watched}</my_watched_episodes>
    <my_start_date>${row.startDate ?? '0000-00-00'}</my_start_date>
    <my_finish_date>${row.finishDate ?? '0000-00-00'}</my_finish_date>
    <my_status>${row.status}</my_status>
  </anime>`).join('\n')}
</myanimelist>`;

const xmlFragment = fc.constantFrom(
  '<myanimelist>', '</myanimelist>', '<anime>', '</anime>', '<series_animedb_id>', '</series_animedb_id>',
  '<series_title>', '</series_title>', '<my_status>', '</my_status>', '<my_watched_episodes>',
  '</my_watched_episodes>', '<![CDATA[', ']]>', '<!DOCTYPE x>', '<!ENTITY e "x">', '&amp;', '&e;', '&#0;',
  '<', '>', '/', '"', "'", '=', '1', '-1', 'Watching', 'Completed', 'Title', ' ', '\n', '<?xml version="1.0"?>'
);
const xmlLikeString = fc.array(xmlFragment, { maxLength: 30 }).map((parts) => parts.join(''));

test('property: parseMalWatchlistXml never throws and reports a consistent result', () => {
  fc.assert(fc.property(fc.oneof(xmlLikeString, fc.string({ unit: 'binary', maxLength: 200 })), (text) => {
    const result = parseMalWatchlistXml(text);
    assert.equal(typeof result.ok, 'boolean');
    if (result.ok) {
      assert.deepEqual(result.errors, []);
      assert.equal(result.sourceRows, result.rows.length + result.invalidRows.length);
    } else {
      assert.equal(result.errors.length, 1);
      assert.deepEqual(result.rows, []);
      // A failed parse must never yield an applicable plan.
      assert.equal(planMalWatchlistImport({ parseResult: result, fullCatalog: [{ id: 'a', malId: 1, title: 'A' }] }).ok, false);
    }
  }), { numRuns: 1000 });
});

test('property: well-formed MAL exports round-trip every row', () => {
  fc.assert(fc.property(malRows, (rows) => {
    const result = parseMalWatchlistXml(toXml(rows));
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.equal(result.sourceRows, rows.length);
    assert.deepEqual(result.invalidRows, []);
    assert.equal(result.rows.length, rows.length);

    rows.forEach((row, index) => {
      const parsed = result.rows[index];
      assert.ok(parsed);
      assert.equal(parsed.row, index + 1);
      assert.equal(parsed.malId, row.malId);
      assert.equal(parsed.title, row.title.trim());
      assert.equal(parsed.status, MAL_STATUS[row.status]);
      assert.equal(parsed.watchedEpisodes, row.watched);
      assert.equal(parsed.episodeCount, row.total || null);
      assert.equal(parsed.startedAt, row.startDate ? Date.parse(`${row.startDate}T00:00:00.000Z`) : undefined);
      assert.equal(parsed.completedAt, row.finishDate ? Date.parse(`${row.finishDate}T00:00:00.000Z`) : undefined);
    });
  }), { numRuns: 300 });
});

const watchStatus = fc.constantFrom<WatchStatus>('planned', 'watching', 'completed', 'dropped');

// A catalog and local watchlist that overlap the MAL rows in random ways.
const planScenario = malRows.chain((rows) => fc.record({
  rows: fc.constant(rows),
  catalog: fc.subarray(rows).chain((matched) => fc.tuple(
    ...matched.map((row) => fc.record({
      id: fc.constant(`anime-${row.malId}`),
      malId: fc.constant(row.malId),
      title: fc.oneof(fc.constant(row.title.trim()), fc.string({ minLength: 1, maxLength: 20 })),
      cover: fc.constant(''),
      episodeCount: fc.option(fc.integer({ min: 1, max: 2000 }), { nil: undefined })
    }))
  )),
  local: fc.subarray(rows).chain((owned) => fc.tuple(
    ...owned.map((row) => fc.record({
      id: fc.constant(`anime-${row.malId}`),
      status: watchStatus,
      progress: fc.integer({ min: 0, max: 2000 }),
      updatedAt: fc.integer({ min: 1, max: 2_000_000_000_000 })
    }))
  )),
  useMal: fc.boolean()
}));

test('property: import plans for any catalog and watchlist overlap stay valid', () => {
  fc.assert(fc.property(planScenario, ({ rows, catalog, local, useMal }) => {
    const parseResult = parseMalWatchlistXml(toXml(rows));
    const currentEntries = local as WatchlistEntry[];
    const choices = Object.fromEntries(currentEntries.map((entry) => [entry.id, useMal]));
    const fullCatalog = catalog.length ? catalog : [{ id: 'unrelated', malId: 999999, title: 'Unrelated' }];

    const plan = planMalWatchlistImport({ parseResult, fullCatalog, currentEntries, choices });
    assert.equal(plan.ok, true, JSON.stringify(plan.errors));
    assert.equal(validateMalImportPlan(plan), true);

    const catalogById = new Map(fullCatalog.map((anime) => [anime.id, anime as { episodeCount?: number }]));
    for (const entry of plan.proposedEntries) {
      const total = catalogById.get(entry.id)?.episodeCount;
      if (total) assert.ok(entry.progress <= total, `${entry.id} progress ${entry.progress} exceeds ${total}`);
      if (total && entry.status === 'completed') assert.equal(entry.progress, total);
    }

    // Local entries are only overwritten when the user picked the MAL version.
    const localIds = new Set(currentEntries.map((entry) => entry.id));
    const overwritten = plan.proposedEntries.filter((entry) => localIds.has(entry.id));
    if (!useMal) assert.equal(overwritten.length, 0);
    assert.equal(plan.summary.updates, overwritten.length);
  }), { numRuns: 300 });
});

// Found by the property above (CI seed 529810609): one catalog row with a blank
// title made the whole import plan invalid.
test('a blank catalog title does not invalidate the import plan', () => {
  const parseResult = parseMalWatchlistXml(toXml([
    { malId: 1, title: 'One', status: 'Watching', watched: 1, total: 12, startDate: null, finishDate: null },
    { malId: 2, title: 'Two', status: 'Completed', watched: 12, total: 12, startDate: null, finishDate: null }
  ]));
  const plan = planMalWatchlistImport({
    parseResult,
    fullCatalog: [
      { id: 'one', malId: 1, title: ' ', cover: '', episodeCount: 12 },
      { id: 'two', malId: 2, title: 'Two', cover: '', episodeCount: 12 }
    ]
  });
  assert.equal(plan.ok, true, JSON.stringify(plan.errors));
  assert.equal(plan.proposedEntries.find((entry) => entry.id === 'one')?.snapshot?.title, 'Unknown title');
  assert.equal(plan.proposedEntries.find((entry) => entry.id === 'two')?.snapshot?.title, 'Two');
});
