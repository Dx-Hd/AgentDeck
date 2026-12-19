import { access, lstat, readFile, readdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = path.resolve(import.meta.dirname, '../..');

const RELEASE_DEBUG_PATTERNS = [
  /^chrome-check(?:-\d+)?(?:\.(?:stdout|stderr))?$/i,
  /^electron-check(?:-profile|\.(?:cjs|stdout|stderr))?$/i,
  /^review-/i,
  /^named-file-acceptance$/i,
  /^node-compile-cache$/i,
  /^projection-/i,
  /^renderer-fixture\.json$/i,
  /^unit-.*\.log$/i,
  /^windows-ui-.*\.log$/i,
];

function within(parent, child) {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function entrySize(target) {
  const stat = await lstat(target);
  if (stat.isSymbolicLink() || !stat.isDirectory()) return stat.size;
  let total = 0;
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    total += await entrySize(full).catch(() => 0);
  }
  return total;
}

export async function cleanArtifacts({
  root = defaultRoot,
  currentVersion,
  keepRuns = 10,
  dryRun = false,
  allOverview = false,
} = {}) {
  const realRoot = await realpath(root);
  const version = currentVersion ?? JSON.parse(await readFile(path.join(realRoot, 'package.json'), 'utf8')).version;
  const keepZip = `AgentDeck-Windows-${version}.zip`.toLowerCase();
  const keepSha = `AgentDeck-Windows-${version}.zip.sha256`.toLowerCase();
  const targets = [];

  // 1. .agentdeck-overview-test/
  const overviewDir = path.join(realRoot, '.agentdeck-overview-test');
  if (await exists(overviewDir)) {
    const realOverview = await realpath(overviewDir);
    if (within(realRoot, realOverview)) {
      const entries = await readdir(realOverview, { withFileTypes: true });
      if (allOverview) {
        for (const entry of entries) {
          targets.push({ area: 'overview', path: path.join(realOverview, entry.name), name: entry.name });
        }
      } else {
        const runs = [];
        for (const entry of entries) {
          if (!entry.isDirectory() || !/^run-/.test(entry.name)) continue;
          const full = path.join(realOverview, entry.name);
          const stat = await lstat(full);
          if (stat.isSymbolicLink()) continue;
          runs.push({ name: entry.name, path: full, mtimeMs: stat.mtimeMs });
        }
        runs.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
        for (const old of runs.slice(Math.max(0, keepRuns))) {
          targets.push({ area: 'overview', path: old.path, name: old.name });
        }
      }
    }
  }

  // 2. release/
  const releaseDir = path.join(realRoot, 'release');
  if (await exists(releaseDir)) {
    const realRelease = await realpath(releaseDir);
    if (within(realRoot, realRelease)) {
      const entries = await readdir(realRelease, { withFileTypes: true });
      for (const entry of entries) {
        const lower = entry.name.toLowerCase();
        if (lower === 'windows' || lower === keepZip || lower === keepSha) continue;
        if (!RELEASE_DEBUG_PATTERNS.some((pattern) => pattern.test(entry.name))) continue;
        const full = path.join(realRelease, entry.name);
        const stat = await lstat(full);
        if (stat.isSymbolicLink()) continue;
        targets.push({ area: 'release', path: full, name: entry.name });
      }
    }
  }

  let totalBytes = 0;
  const items = [];
  for (const target of targets) {
    const bytes = await entrySize(target.path).catch(() => 0);
    totalBytes += bytes;
    items.push({ ...target, bytes });
    if (!dryRun) {
      await rm(target.path, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
    }
  }

  return { dryRun, count: items.length, totalBytes, items };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const allOverview = args.includes('--all-overview');
  const keepArg = args.find((arg) => arg.startsWith('--keep='));
  const keepRuns = keepArg ? Number(keepArg.slice('--keep='.length)) : 10;
  if (!Number.isSafeInteger(keepRuns) || keepRuns < 0) {
    throw new Error('--keep must be a non-negative integer.');
  }
  const result = await cleanArtifacts({ dryRun, allOverview, keepRuns });
  const mb = (result.totalBytes / (1024 * 1024)).toFixed(1);
  const overviewCount = result.items.filter((item) => item.area === 'overview').length;
  const releaseCount = result.items.filter((item) => item.area === 'release').length;
  const verb = dryRun ? '将清理' : '已清理';
  console.log(`[clean:artifacts] ${verb} ${result.count} 项（overview: ${overviewCount}, release: ${releaseCount}），约 ${mb} MB。`);
  if (dryRun && result.count > 0) {
    const preview = result.items.slice(0, 12).map((item) => `  - [${item.area}] ${item.name} (${(item.bytes / (1024 * 1024)).toFixed(2)} MB)`);
    console.log(preview.join('\n'));
    if (result.items.length > preview.length) {
      console.log(`  ... 其余 ${result.items.length - preview.length} 项未列出`);
    }
  }
}
