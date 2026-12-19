'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../core/store.cjs');
const { AntigravityQuotaIndex } = require('../core/antigravity-quota.cjs');
const { ActivityIndex } = require('../core/team-activity.cjs');
const { EfficiencyIndex } = require('../core/efficiency.cjs');

function makeDoneThread(id, project, stamp = 1000) {
  return {
    id,
    title: '冷历史 ' + id,
    project,
    createdAt: stamp - 100,
    updatedAt: stamp,
    runs: [{
      id: 'run-' + id,
      prompt: '检查冷缓存 ' + id,
      state: 'completed',
      createdAt: stamp - 100,
      finishedAt: stamp,
      error: '',
      steps: [{
        id: 'step-' + id,
        roleId: 'developer',
        roleName: '开发工程师',
        provider: 'antigravity',
        model: 'gemini-test',
        state: 'completed',
        output: 'ok',
        startedAt: stamp - 80,
        finishedAt: stamp,
      }],
    }],
  };
}

test('detachedValues, AntigravityQuotaIndex, ActivityIndex and EfficiencyIndex keep cold history cold and reuse caches', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-perf-cold-'));
  const dbPath = path.join(root, 'workspace.sqlite');
  const project = path.join(root, 'proj');
  fs.mkdirSync(project, { recursive: true });
  const initial = new Store(dbPath);
  for (let i = 0; i < 4; i++) {
    initial.save(makeDoneThread('cold-' + i, project, 1000 + i));
  }
  initial.headers.flush(true);
  initial.close();

  const store = new Store(dbPath);
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(store.threads.cold.size, 4);

  // 1) detachedValues reads full records without evicting cold headers
  const detached = [...store.threads.detachedValues()];
  assert.equal(detached.length, 4);
  assert.equal(store.threads.cold.size, 4);

  // 2) AntigravityQuotaIndex scans cold entries without warming threads.cold and skips re-reads when unchanged
  let readCalls = 0;
  const origRead = store.threads.read;
  store.threads.read = id => {
    readCalls++;
    return origRead(id);
  };
  const quota = new AntigravityQuotaIndex(store);
  const firstQuota = quota.status(null);
  assert.equal(firstQuota.status, 'none');
  assert.equal(store.threads.cold.size, 4);
  assert.equal(readCalls, 4);
  // Trigger another sync check with no revision change: cold entries must stay cached without re-read
  quota.knownWrites++;
  quota.sync();
  assert.equal(readCalls, 4);
  assert.equal(store.threads.cold.size, 4);

  // 3) ActivityIndex and EfficiencyIndex cache by threadId + revision instead of WeakMap identity
  const activity = new ActivityIndex(store);
  const eff = new EfficiencyIndex(store);
  const firstAct = activity.projects({}, () => true);
  assert.ok(firstAct);
  assert.equal(activity.cache.size, 4);
  const firstEntry = activity.cache.get('cold-0');
  const secondAct = activity.projects({}, () => true);
  assert.ok(secondAct);
  assert.equal(activity.cache.get('cold-0'), firstEntry);
  assert.equal(store.threads.cold.size, 4);

  const firstEff = eff.query({ groupBy: 'project' });
  assert.equal(eff.cache.size, 4);
  const firstBatch = eff.cache.get('cold-0').samples;
  const secondEff = eff.query({ groupBy: 'project' });
  assert.deepEqual(secondEff.rows, firstEff.rows);
  assert.equal(eff.cache.get('cold-0').samples, firstBatch);
  assert.equal(store.threads.cold.size, 4);
});
