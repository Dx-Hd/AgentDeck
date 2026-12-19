'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function makeTemp(prefix) {
  const parent = await fsp.realpath(os.tmpdir());
  return fsp.mkdtemp(path.join(parent, prefix));
}

test('formatIpcError strips Electron IPC and Error prefixes and applies fallback', async () => {
  const { formatIpcError } = await import('../ui/errors.mjs');
  assert.equal(formatIpcError(new Error("Error invoking remote method 'deck:foo': Error: 失败了")), '失败了');
  assert.equal(formatIpcError("Error invoking remote method 'deck:bar': 网络超时"), '网络超时');
  assert.equal(formatIpcError(new Error('直接报错')), '直接报错');
  assert.equal(formatIpcError('', '默认提示'), '默认提示');
  assert.equal(formatIpcError(null), '操作未完成。');
});

test('cleanArtifacts supports dry-run and preserves active release assets and named overview evidence', async t => {
  const { cleanArtifacts } = await import('../scripts/clean-artifacts.mjs');
  const root = await makeTemp('agentdeck-clean-p6-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const overview = path.join(root, '.agentdeck-overview-test');
  const release = path.join(root, 'release');
  await fsp.mkdir(overview, { recursive: true });
  await fsp.mkdir(path.join(release, 'Windows'), { recursive: true });
  await fsp.writeFile(path.join(root, 'package.json'), JSON.stringify({ version: '2.5.237' }));

  const namedDir = path.join(overview, 'rc236-1655');
  await fsp.mkdir(namedDir);
  await fsp.writeFile(path.join(namedDir, 'keep.json'), '{}');

  const base = Date.now() - 20000;
  for (const name of ['run-1', 'run-2', 'run-3']) {
    const dir = path.join(overview, name);
    await fsp.mkdir(dir);
    await fsp.writeFile(path.join(dir, 'a.md'), 'data');
    const time = new Date(base + Number(name.at(-1)) * 2000);
    await fsp.utimes(dir, time, time);
  }

  await fsp.writeFile(path.join(release, 'AgentDeck-Windows-2.5.237.zip'), 'zip');
  await fsp.writeFile(path.join(release, 'AgentDeck-Windows-2.5.237.zip.sha256'), 'sha');
  await fsp.writeFile(path.join(release, 'unit-2.5.57.log'), 'old log');
  await fsp.mkdir(path.join(release, 'chrome-check'));
  await fsp.writeFile(path.join(release, 'chrome-check', 'out.txt'), 'old');
  await fsp.writeFile(path.join(release, 'Windows', 'AgentDeck.exe'), 'exe');

  const preview = await cleanArtifacts({ root, keepRuns: 1, dryRun: true });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.count, 4);
  assert.equal(fs.existsSync(path.join(overview, 'run-1')), true);
  assert.equal(fs.existsSync(path.join(release, 'unit-2.5.57.log')), true);

  const applied = await cleanArtifacts({ root, keepRuns: 1, dryRun: false });
  assert.equal(applied.count, 4);
  assert.equal(fs.existsSync(path.join(overview, 'run-1')), false);
  assert.equal(fs.existsSync(path.join(overview, 'run-2')), false);
  assert.equal(fs.existsSync(path.join(overview, 'run-3')), true);
  assert.equal(fs.existsSync(namedDir), true);
  assert.equal(fs.existsSync(path.join(release, 'unit-2.5.57.log')), false);
  assert.equal(fs.existsSync(path.join(release, 'chrome-check')), false);
  assert.equal(fs.existsSync(path.join(release, 'Windows', 'AgentDeck.exe')), true);
  assert.equal(fs.existsSync(path.join(release, 'AgentDeck-Windows-2.5.237.zip')), true);
  assert.equal(fs.existsSync(path.join(release, 'AgentDeck-Windows-2.5.237.zip.sha256')), true);
});

test('check.mjs passes on the current repository and device-network returns a bundled client', async () => {
  const { runChecks } = await import('../scripts/check.mjs');
  const result = await runChecks();
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.equal(result.summary.manifest, true);
  assert.equal(result.summary.bundleMain, true);
  assert.equal(result.summary.bundleUi, true);
  assert.ok(result.summary.syntaxFiles > 20);
  assert.ok(result.summary.cssFiles > 10);

  const { networkClient } = require('../core/device-network.cjs');
  const client = await networkClient();
  assert.equal(typeof client, 'string');
  assert.ok(client.length > 1000);
});
