'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Store } = require('../core/store.cjs');
const { Engine } = require('../core/engine.cjs');
const { antigravityFailure } = require('../core/antigravity-provider.cjs');
const {
  antigravityEmpty,
  AntigravityEmptyAfterDenial,
  antigravityConfirmedWriteConflictPaths,
} = require('../core/provider-errors.cjs');
const { parseAntigravityQuotaReceipt, parseResetDurationMs } = require('../core/antigravity-quota.cjs');

async function fixture(t, adapters = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-ag-quota-'));
  const project = path.join(root, 'project');
  await fs.mkdir(project, { recursive: true });
  const store = new Store(path.join(root, 'state.sqlite'));
  const engine = new Engine(store, {
    findBinary: () => '/official/agy',
    probeTools: async () => [{ id: 'antigravity', path: '/official/agy', available: true }],
    ...adapters,
  });
  await engine.setProject(project);
  t.after(async () => {
    try { await engine.stop(); }
    finally {
      store.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 });
    }
  });
  return { root, project, store, engine };
}

async function until(predicate) {
  const deadline = Date.now() + 6000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待任务结束超时');
    await delay(10);
  }
}

test('parseResetDurationMs and parseAntigravityQuotaReceipt validate official receipts and reject ordinary text', () => {
  assert.equal(parseResetDurationMs('75h7m25s'), (75 * 3600 + 7 * 60 + 25) * 1000);
  assert.equal(parseResetDurationMs('2d 3h'), (2 * 86400 + 3 * 3600) * 1000);
  assert.equal(parseResetDurationMs('0s'), null);
  assert.equal(parseResetDurationMs('invalid'), null);

  const rawThird = '⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 2h 30m.';
  const msgThird = antigravityFailure(rawThird);
  const parsedThird = parseAntigravityQuotaReceipt(rawThird, msgThird);
  assert.equal(parsedThird?.quotaKind, 'third-party');
  assert.equal(parsedThird?.resetInMs, (2 * 3600 + 30 * 60) * 1000);
  assert.equal(parseAntigravityQuotaReceipt(rawThird, '不同错误信息'), null);

  const rawNoReset = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits.';
  const parsedNoReset = parseAntigravityQuotaReceipt(rawNoReset, antigravityFailure(rawNoReset));
  assert.equal(parsedNoReset?.quotaKind, 'individual');
  assert.equal(parsedNoReset?.resetInMs, null);

  assert.equal(parseAntigravityQuotaReceipt('普通回复中提到 429 quota Resets in 1h.', '429 quota'), null);
});

test('reliable Antigravity quota record tracks model identity, reset estimate, elapsed state, and same-model retest without mutating project models or calling account APIs', async (t) => {
  let stepCalls = 0;
  let modelListCalls = 0;
  let mode = 'quota';
  const rawQuota = '⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 1h 30m.';
  const { project, store, engine } = await fixture(t, {
    listModels: async () => {
      modelListCalls++;
      return { defaultModel: 'gemini-pro', models: [{ id: 'claude-sonnet', efforts: ['low'] }, { id: 'gemini-pro', efforts: ['low'] }] };
    },
    runStep: async (call) => {
      stepCalls++;
      if (mode === 'quota') {
        throw Object.assign(new Error(antigravityFailure(rawQuota)), { providerOutput: rawQuota });
      }
      const marker = call.prompt.match(/AGENTDECK_CONNECTION_OK_[a-f0-9]+/)?.[0] || 'ok';
      return { text: marker, model: call.role.model, effort: call.role.effort || 'low' };
    },
  });

  store.updateRole({ id: 'developer', provider: 'antigravity', model: 'claude-sonnet', effort: 'low' });
  await engine.saveProjectTeam(project, { roleIds: ['developer'] });
  const rolesBefore = JSON.stringify(store.roles);
  const teamsBefore = JSON.stringify(store.projectTeams());

  const ids = await engine.send({ text: '@开发工程师 检查额度状态' });
  const { run } = engine.resolve(ids);
  await until(() => run.state === 'failed' && !engine.active.has(run.id));
  const devStep = run.steps.find(step => step.roleId === 'developer');
  assert.equal(devStep.failure?.kind, 'quota');

  const detectedAt = devStep.finishedAt;
  const expectedResetAt = detectedAt + (90 * 60 * 1000);
  const callsBeforeRead = stepCalls;

  // 1. 可靠额度记录（在预计恢复时间内）
  const activeLimit = engine.antigravityQuotaStatus(detectedAt + 1000);
  assert.equal(activeLimit.status, 'limited');
  assert.equal(activeLimit.record?.model, 'claude-sonnet');
  assert.equal(activeLimit.record?.quotaKind, 'third-party');
  assert.equal(activeLimit.record?.detectedAt, detectedAt);
  assert.equal(activeLimit.record?.resetAt, expectedResetAt);
  assert.equal(activeLimit.retest, null);
  assert.equal(stepCalls, callsBeforeRead);
  assert.equal(modelListCalls, 0);
  assert.equal(JSON.stringify(store.roles), rolesBefore);
  assert.equal(JSON.stringify(store.projectTeams()), teamsBefore);

  // 2. 估计已过（仍以实际连接状态和后续真实结果为准）
  const elapsed = engine.antigravityQuotaStatus(expectedResetAt + 1);
  assert.equal(elapsed.status, 'estimate-elapsed');
  assert.equal(elapsed.record?.resetAt, expectedResetAt);
  assert.equal(elapsed.retest, null);

  // 3. 不同模型成功复测不消除原受限模型的额度记录
  mode = 'pass';
  await engine.connections.check({ provider: 'antigravity', model: 'gemini-pro', effort: 'low' });
  const afterOtherModel = engine.antigravityQuotaStatus(expectedResetAt + 5000);
  assert.equal(afterOtherModel.status, 'estimate-elapsed');
  assert.equal(afterOtherModel.retest, null);

  // 4. 同模型成功复测
  const sameCheck = await engine.connections.check({ provider: 'antigravity', model: 'claude-sonnet', effort: 'low' });
  assert.equal(sameCheck.status, 'passed');
  const afterSameModel = engine.antigravityQuotaStatus(sameCheck.finishedAt + 10);
  assert.equal(afterSameModel.status, 'retested');
  assert.equal(afterSameModel.retest?.model, 'claude-sonnet');
  assert.equal(afterSameModel.retest?.source, 'connection-check');
  assert.equal(afterSameModel.retest?.at, sameCheck.finishedAt);
});

test('empty replies, write conflicts, permission denials, and non-official quota text are not misclassified and keep original diagnostics', async (t) => {
  let scenario = 'empty';
  const { store, engine } = await fixture(t, {
    runStep: async () => {
      if (scenario === 'empty') {
        throw new Error(antigravityEmpty);
      }
      if (scenario === 'write-conflict') {
        const denial = new AntigravityEmptyAfterDenial('sess-1', 'claude-sonnet', 'low', ['write-conflict']);
        denial.observedPermissionDenial = true;
        denial.unverifiedFileChanges = [{
          status: 'conflict',
          conflictStage: 'commit-write',
          conflictReason: 'content-changed',
          paths: ['src/app.js'],
        }];
        throw denial;
      }
      if (scenario === 'permission-quota') {
        const raw = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h.';
        throw Object.assign(new Error(antigravityFailure(raw)), {
          providerOutput: raw,
          observedPermissionDenial: true,
        });
      }
      throw Object.assign(new Error('模型在讨论 429 quota limit'), {
        providerOutput: '模型在讨论 429 quota limit',
      });
    },
  });

  store.updateRole({ id: 'developer', provider: 'antigravity', model: 'claude-sonnet', effort: 'low' });

  for (const next of ['empty', 'write-conflict', 'permission-quota', 'plain-429']) {
    scenario = next;
    const ids = await engine.send({ text: '@开发工程师 执行任务 ' + next });
    const { run } = engine.resolve(ids);
    await until(() => run.state === 'failed' && !engine.active.has(run.id));
    const step = run.steps.find(item => item.roleId === 'developer');
    if (next === 'empty') {
      assert.equal(step.failure?.kind, 'empty');
      assert.equal(step.error, antigravityEmpty);
    } else if (next === 'write-conflict') {
      assert.equal(step.failure?.kind, 'empty');
      assert.equal(step.failure?.observedPermissionDenial, true);
      assert.deepEqual(step.failure?.denialReasons, ['write-conflict']);
      assert.equal(antigravityConfirmedWriteConflictPaths(step).length, 1);
    } else if (next === 'permission-quota') {
      assert.equal(step.failure?.observedPermissionDenial, true);
    }
    assert.deepEqual(engine.antigravityQuotaStatus().status, 'none');
  }
});

test('quota receipt without reset estimate omits resetAt, and index avoids scanning all threads on streaming snapshots', async (t) => {
  const { project, store, engine } = await fixture(t);
  const rawNoReset = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits.';
  const detectedAt = Date.now() - 10_000;
  const quotaThread = {
    id: 't-quota',
    title: '无恢复估计',
    project,
    createdAt: detectedAt - 2000,
    updatedAt: detectedAt,
    runs: [{
      id: 'r-1',
      state: 'failed',
      createdAt: detectedAt - 1000,
      steps: [{
        id: 's-1',
        roleId: 'developer',
        roleName: '开发工程师',
        provider: 'antigravity',
        model: 'claude-sonnet',
        confirmedModel: 'claude-sonnet',
        role: { id: 'developer', provider: 'antigravity', model: 'claude-sonnet', effort: '' },
        state: 'failed',
        finishedAt: detectedAt,
        error: antigravityFailure(rawNoReset),
        rawOutput: rawNoReset,
        failure: { kind: 'quota', recoverableKind: 'quota' },
      }],
    }],
  };
  const streamingThread = {
    id: 't-stream',
    title: '流式任务',
    project,
    createdAt: detectedAt,
    updatedAt: detectedAt,
    runs: [{
      id: 'r-2',
      state: 'running',
      createdAt: detectedAt,
      steps: [{
        id: 's-2',
        roleId: 'developer',
        provider: 'codex',
        model: 'gpt-5',
        role: { id: 'developer', provider: 'codex', model: 'gpt-5', effort: '' },
        state: 'running',
        output: 'streaming...',
      }],
    }],
  };
  store.save(quotaThread);
  store.save(streamingThread);

  // 未打开工具页前，流式写入与 globals() 不扫描全部历史
  const scanBeforeOpen = t.mock.method(store.threads, 'values', () => {
    throw new Error('should not scan threads before opening tools page');
  });
  try {
    engine.globals();
    engine.persistThread(streamingThread, [{ runId: 'r-2', stepId: 's-2' }]);
  } finally {
    scanBeforeOpen.mock.restore();
  }

  // 首次按需读取工具页信息
  const firstRead = engine.antigravityQuotaStatus(detectedAt + 5000);
  assert.equal(firstRead.status, 'limited');
  assert.equal(firstRead.record?.resetAt, null);
  assert.equal(firstRead.record?.resetInLabel, '');

  // 已加载索引后，重复读取、流式快照写入、以及单条非流式更新均不再扫描全部历史
  const scanAfterOpen = t.mock.method(store.threads, 'values', () => {
    throw new Error('should reuse quota index without full scan');
  });
  try {
    assert.equal(engine.antigravityQuotaStatus(detectedAt + 6000).record?.detectedAt, detectedAt);
    streamingThread.runs[0].steps[0].output += ' more';
    engine.persistThread(streamingThread, [{ runId: 'r-2', stepId: 's-2' }]);
    assert.equal(engine.antigravityQuotaStatus(detectedAt + 7000).record?.detectedAt, detectedAt);

    // 非流式单条完成也不触发全量扫描，且同模型步骤完成可更新为 retested
    const retestAt = detectedAt + 20_000;
    streamingThread.runs.push({
      id: 'r-3',
      state: 'completed',
      createdAt: retestAt - 100,
      steps: [{
        id: 's-3',
        roleId: 'developer',
        provider: 'antigravity',
        model: 'claude-sonnet',
        confirmedModel: 'claude-sonnet',
        role: { id: 'developer', provider: 'antigravity', model: 'claude-sonnet', effort: '' },
        state: 'completed',
        finishedAt: retestAt,
        output: 'done',
      }],
    });
    engine.save(streamingThread);
    const afterStepRetest = engine.antigravityQuotaStatus(retestAt + 100);
    assert.equal(afterStepRetest.status, 'retested');
    assert.equal(afterStepRetest.retest?.source, 'step');
    assert.equal(afterStepRetest.retest?.at, retestAt);
  } finally {
    scanAfterOpen.mock.restore();
  }
});
