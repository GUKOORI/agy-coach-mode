import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function collectTests(relDir, suffix) {
  const fullDir = path.join(rootDir, relDir);
  if (!fs.existsSync(fullDir)) return [];
  return fs.readdirSync(fullDir)
    .filter((name) => name.endsWith(suffix))
    .sort()
    .map((name) => path.join(fullDir, name));
}

const mode = process.argv[2] || 'all';
const files = [];
if (mode === 'all' || mode === 'upstream') {
  files.push(...collectTests(path.join('upstream', 'test'), '.test.js'));
}
if (mode === 'all' || mode === 'adapter') {
  files.push(...collectTests('test', '.test.mjs'));
}

if (files.length === 0) {
  console.error(`No test files found for mode: ${mode}`);
  process.exit(1);
}

const res = spawnSync(process.execPath, ['--test', ...files], {
  cwd: rootDir,
  stdio: 'inherit',
  windowsHide: true,
});

process.exit(res.status ?? 1);
