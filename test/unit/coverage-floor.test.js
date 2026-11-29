import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFloors, summarizeLcov } from '../../tools/check-coverage-floor.js';

const lcov = [
  'TN:', 'SF:src/big.ts', 'FNF:10', 'FNH:2', 'LF:900', 'LH:270', 'end_of_record',
  'TN:', 'SF:src/small.ts', 'FNF:2', 'FNH:2', 'LF:100', 'LH:100', 'end_of_record', ''
].join('\n');

test('coverage totals are weighted by line and function counts, not averaged per file', () => {
  const summary = summarizeLcov(lcov);
  assert.equal(summary.files, 2);
  assert.equal(summary.lines, 370 / 1000);
  assert.equal(summary.functions, 4 / 12);
});

test('coverage floors report every metric below its floor', () => {
  const summary = summarizeLcov(lcov);
  assert.deepEqual(checkFloors(summary, { lines: 0.3, functions: 0.3 }), []);
  assert.deepEqual(checkFloors(summary, { lines: 0.5, functions: 0.3 }), [
    'lines coverage 37.00% is below the 50% floor.'
  ]);
  assert.equal(checkFloors(summary, { lines: 0.5, functions: 0.5 }).length, 2);
});

test('records without a source file are ignored', () => {
  assert.equal(summarizeLcov('TN:\nend_of_record\n').files, 0);
  assert.equal(summarizeLcov('').lines, 1);
});
