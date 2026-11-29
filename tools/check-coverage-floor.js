// Overall coverage floor. bunfig.toml's coverageThreshold applies to every file
// on its own, so it has to stay below the least-covered file (the app shell).
// This check reads the lcov report from `bun test --coverage` and enforces a
// floor on the whole codebase, weighted by line and function counts. (Bun's
// "All files" row is an unweighted mean of per-file percentages, so it reads
// higher than this.)
// Raise the floors when coverage goes up. Lower them only with a stated reason.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Measured 2026-11-29: lines 72.72%, functions 78.37%.
const FLOORS = {
  lines: 0.72,
  functions: 0.78
};

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LCOV_PATH = path.join(root, 'coverage', 'lcov.info');

const readCount = (record, key) => {
  const match = record.match(new RegExp(`^${key}:(\\d+)$`, 'm'));
  return match ? Number(match[1]) : 0;
};

const summarizeLcov = (text) => {
  const totals = { files: 0, linesFound: 0, linesHit: 0, functionsFound: 0, functionsHit: 0 };
  for (const record of text.split('end_of_record')) {
    if (!/^SF:/m.test(record)) continue;
    totals.files += 1;
    totals.linesFound += readCount(record, 'LF');
    totals.linesHit += readCount(record, 'LH');
    totals.functionsFound += readCount(record, 'FNF');
    totals.functionsHit += readCount(record, 'FNH');
  }
  return {
    ...totals,
    lines: totals.linesFound ? totals.linesHit / totals.linesFound : 1,
    functions: totals.functionsFound ? totals.functionsHit / totals.functionsFound : 1
  };
};

const checkFloors = (summary, floors = FLOORS) => Object.entries(floors)
  .filter(([metric, floor]) => summary[metric] < floor)
  .map(([metric, floor]) => `${metric} coverage ${(summary[metric] * 100).toFixed(2)}% is below the ${(floor * 100).toFixed(0)}% floor.`);

const main = () => {
  if (!fs.existsSync(LCOV_PATH)) {
    console.error(`Coverage report not found at ${path.relative(root, LCOV_PATH)}. Run \`bun run test:coverage\` first.`);
    process.exitCode = 1;
    return;
  }
  const summary = summarizeLcov(fs.readFileSync(LCOV_PATH, 'utf8'));
  if (summary.files === 0) {
    console.error('Coverage report has no source files.');
    process.exitCode = 1;
    return;
  }
  const report = `lines ${(summary.lines * 100).toFixed(2)}%, functions ${(summary.functions * 100).toFixed(2)}% across ${summary.files} files`;
  const failures = checkFloors(summary);
  if (failures.length) {
    console.error(`Coverage floor check failed (${report}):`);
    failures.forEach((failure) => console.error(`- ${failure}`));
    process.exitCode = 1;
    return;
  }
  console.log(`Coverage floor check passed: ${report}.`);
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

export { FLOORS, checkFloors, summarizeLcov };
