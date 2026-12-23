import { readdir, readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const desktop = path.join(root, 'desktop');
const affectedOnly = process.argv.includes('--affected');
const concurrency = Math.max(4, Math.min(12, os.availableParallelism()));

function toPosix(file) {
  return file.replaceAll('\\', '/');
}

async function listFiles(dir, predicate) {
  const out = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'compiled' || entry.name === 'archive') continue;
      out.push(...await listFiles(full, predicate));
    } else if (entry.isFile() && predicate(full)) {
      out.push(full);
    }
  }
  return out;
}

async function allTestFiles() {
  const testsDir = path.join(desktop, 'tests');
  const entries = await readdir(testsDir, { withFileTypes: true });
  const files = entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.test.cjs'))
    .map(entry => path.join(testsDir, entry.name))
    .sort();
  files.push(path.join(desktop, 'sample', 'search.test.cjs'));
  return files;
}

function changedRepoFiles() {
  try {
    const out = new Set();
    const status = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z'], {
      cwd: root, windowsHide: true, encoding: 'buffer', maxBuffer: 8 * 1024 * 1024,
    });
    let pos = 0;
    while (pos < status.length) {
      const end = status.indexOf(0, pos);
      if (end === -1) break;
      const entry = status.subarray(pos, end).toString('utf8');
      pos = end + 1;
      if (entry.length < 4) continue;
      out.add(toPosix(entry.slice(3)));
      if (entry[0] === 'R' || entry[0] === 'C' || entry[1] === 'R' || entry[1] === 'C') {
        const oldEnd = status.indexOf(0, pos);
        if (oldEnd === -1) break;
        out.add(toPosix(status.subarray(pos, oldEnd).toString('utf8')));
        pos = oldEnd + 1;
      }
    }
    const diff = execFileSync('git', ['--no-optional-locks', 'diff', '--name-only', 'HEAD'], {
      cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
    });
    for (const line of diff.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed) out.add(toPosix(trimmed));
    }
    return [...out];
  } catch {
    return null;
  }
}

function parseDeps(source) {
  const specs = new Set();
  const re = /(?:require\s*\(\s*['"]([^'"]+)['"]\s*\)|import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\))/g;
  for (const match of source.matchAll(re)) {
    const spec = match[1] || match[2] || match[3];
    if (spec && spec.startsWith('.')) specs.add(spec);
  }
  return [...specs];
}

function resolveCandidates(fromFile, spec, knownFiles) {
  const base = path.resolve(path.dirname(fromFile), spec);
  const candidates = [
    base,
    base + '.cjs', base + '.mjs', base + '.js', base + '.jsx', base + '.cts',
    path.join(base, 'index.cjs'), path.join(base, 'index.mjs'), path.join(base, 'index.js'),
  ];
  for (const cand of candidates) {
    if (knownFiles.has(cand)) return cand;
  }
  return null;
}

async function selectAffected(allTests) {
  const changed = changedRepoFiles();
  if (changed === null) return allTests;
  if (changed.some(f => f === 'package.json' || f === 'desktop/scripts/run-tests.mjs')) return allTests;

  const sources = [];
  for (const sub of ['core', 'ui', 'scripts', 'tests']) {
    sources.push(...await listFiles(path.join(desktop, sub), f => /\.(?:[cm]?js|jsx|cts)$/.test(f)));
  }
  const mainCts = path.join(desktop, 'main.cts');
  const preloadCjs = path.join(desktop, 'preload.cjs');
  sources.push(mainCts, preloadCjs, path.join(desktop, 'sample', 'search.test.cjs'));
  const knownFiles = new Set(sources.map(f => path.resolve(f)));

  const reverse = new Map();
  await Promise.all([...knownFiles].map(async file => {
    let text;
    try { text = await readFile(file, 'utf8'); } catch { return; }
    for (const spec of parseDeps(text)) {
      const target = resolveCandidates(file, spec, knownFiles);
      if (!target) continue;
      let list = reverse.get(target);
      if (!list) reverse.set(target, list = []);
      list.push(file);
    }
  }));

  const queue = [];
  const seen = new Set();
  const testSet = new Set(allTests.map(f => path.resolve(f)));
  let sampleChanged = false;
  for (const rel of changed) {
    if (rel.startsWith('desktop/sample/')) sampleChanged = true;
    const abs = path.resolve(root, rel);
    if (knownFiles.has(abs) && !seen.has(abs)) {
      seen.add(abs);
      queue.push(abs);
    }
  }

  const affected = new Set();
  if (sampleChanged) affected.add(path.resolve(desktop, 'sample', 'search.test.cjs'));
  while (queue.length) {
    const cur = queue.pop();
    if (testSet.has(cur)) affected.add(cur);
    for (const parent of reverse.get(cur) || []) {
      if (!seen.has(parent)) {
        seen.add(parent);
        queue.push(parent);
      }
    }
  }
  return [...affected].sort();
}

const allTests = await allTestFiles();
const selected = affectedOnly ? await selectAffected(allTests) : allTests;

if (!selected.length) {
  console.log(`[run-tests] No affected unit tests (concurrency=${concurrency}).`);
  process.exit(0);
}

console.log(`[run-tests] Running ${selected.length}/${allTests.length} test files (concurrency=${concurrency}${affectedOnly ? ', mode=affected' : ''})`);
const child = spawn(process.execPath, ['--test', `--test-concurrency=${concurrency}`, ...selected], {
  cwd: root,
  stdio: 'inherit',
  windowsHide: true,
});
child.once('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
