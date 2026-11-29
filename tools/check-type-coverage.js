// Type-check ratchet for src/. A source file is "unchecked" when it is a .ts file
// with `// @ts-nocheck` or a .js file without `// @ts-check`. The unchecked set
// may only shrink:
// - a new or newly unchecked file fails the check (type it instead), and
// - a baseline entry that is now checked or deleted fails until removed, so
//   progress is locked in.
// Run `node tools/check-type-coverage.js --update` after typing files to rewrite
// the baseline, then review the diff. It must only remove entries.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIR = 'src';
const BASELINE_PATH = path.join(root, 'tools', 'type-check-baseline.json');

const TS_NOCHECK = /^\s*\/\/\s*@ts-nocheck\b/m;
const TS_CHECK = /^\s*\/\/\s*@ts-check\b/m;

const listSourceFiles = (dir) => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(absolutePath);
    return entry.isFile() && /\.(?:ts|js)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [absolutePath] : [];
  });
};

const isUnchecked = (relativePath, content) => {
  if (TS_NOCHECK.test(content)) return true;
  return relativePath.endsWith('.js') && !TS_CHECK.test(content);
};

const findUncheckedFiles = (baseDir = root) => listSourceFiles(path.join(baseDir, SOURCE_DIR))
  .map((file) => path.relative(baseDir, file).split(path.sep).join('/'))
  .filter((relativePath) => isUnchecked(relativePath, fs.readFileSync(path.join(baseDir, relativePath), 'utf8')))
  .sort();

const compareWithBaseline = (unchecked, baseline) => {
  const current = new Set(unchecked);
  const allowed = new Set(baseline);
  return {
    newlyUnchecked: unchecked.filter((file) => !allowed.has(file)),
    stale: baseline.filter((file) => !current.has(file))
  };
};

const readBaseline = () => {
  if (!fs.existsSync(BASELINE_PATH)) return [];
  const parsed = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'));
  return Array.isArray(parsed?.unchecked) ? parsed.unchecked : [];
};

const writeBaseline = (unchecked) => {
  const payload = {
    description: 'src files not yet type-checked. This list may only shrink. See tools/check-type-coverage.js.',
    unchecked
  };
  fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(payload, null, 2)}\n`);
};

const main = () => {
  const unchecked = findUncheckedFiles();
  const total = listSourceFiles(path.join(root, SOURCE_DIR)).length;
  const checked = total - unchecked.length;

  if (process.argv.includes('--update')) {
    writeBaseline(unchecked);
    console.log(`Type-check baseline updated: ${checked}/${total} src files type-checked, ${unchecked.length} remaining.`);
    return;
  }

  const { newlyUnchecked, stale } = compareWithBaseline(unchecked, readBaseline());
  if (newlyUnchecked.length || stale.length) {
    console.error('Type-check ratchet failed:');
    newlyUnchecked.forEach((file) => console.error(
      `- ${file} is not type-checked. Remove // @ts-nocheck (or add // @ts-check to .js files) and fix the errors.`
    ));
    stale.forEach((file) => console.error(
      `- ${file} is type-checked or gone. Run \`node tools/check-type-coverage.js --update\` to lock in the progress.`
    ));
    process.exitCode = 1;
    return;
  }

  console.log(`Type-check ratchet passed: ${checked}/${total} src files type-checked, ${unchecked.length} remaining in baseline.`);
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

export { compareWithBaseline, findUncheckedFiles, isUnchecked };
