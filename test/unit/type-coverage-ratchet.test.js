import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareWithBaseline, findUncheckedFiles, isUnchecked } from '../../tools/check-type-coverage.js';

test('ts files are unchecked only with @ts-nocheck; js files need @ts-check', () => {
  assert.equal(isUnchecked('src/a.ts', 'export const a = 1;'), false);
  assert.equal(isUnchecked('src/a.ts', '// @ts-nocheck\nexport const a = 1;'), true);
  assert.equal(isUnchecked('src/a.js', 'export const a = 1;'), true);
  assert.equal(isUnchecked('src/a.js', '// @ts-check\nexport const a = 1;'), false);
  assert.equal(isUnchecked('src/a.js', '// @ts-check\n// @ts-nocheck\nexport const a = 1;'), true);
  assert.equal(isUnchecked('src/a.ts', 'const note = "// @ts-nocheck";'), false);
});

test('the ratchet rejects new unchecked files and stale baseline entries', () => {
  assert.deepEqual(compareWithBaseline(['src/a.ts'], ['src/a.ts', 'src/b.ts']), {
    newlyUnchecked: [],
    stale: ['src/b.ts']
  });
  assert.deepEqual(compareWithBaseline(['src/a.ts', 'src/c.js'], ['src/a.ts']), {
    newlyUnchecked: ['src/c.js'],
    stale: []
  });
});

test('unchecked files are discovered under src with posix paths, skipping declarations', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rekonime-type-ratchet-'));
  const write = (name, content) => {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  try {
    write('src/checked.ts', 'export {};');
    write('src/nested/unchecked.ts', '// @ts-nocheck\nexport {};');
    write('src/nested/plain.js', 'export {};');
    write('src/nested/typed.js', '// @ts-check\nexport {};');
    write('src/types.d.ts', '// @ts-nocheck\n');
    write('tools/outside.js', 'export {};');
    assert.deepEqual(findUncheckedFiles(root), ['src/nested/plain.js', 'src/nested/unchecked.ts']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
