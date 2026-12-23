'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Store } = require('../core/store.cjs');
const { Engine } = require('../core/engine.cjs');
const { ProjectVerification } = require('../core/project-verification.cjs');
const { ProjectCommands } = require('../core/project-commands.cjs');
const { validateQuickDevelopReview } = require('../core/quick-develop-review.cjs');
const { workerPrompt, preReviewContext } = require('../core/planning.cjs');
const { collectTestLog } = require('../core/project-test-log.cjs');
const { reviewWriteVersion } = require('../core/project-verification.cjs');
const windowsUiSuites = require('../core/windows-ui-suites.cjs');
const boardFailureWindow = 'PASS · 看板失败摘要窗口专项：复制后窗口在右侧副屏 413813444 可见，win.isFocused() === false，专项结束恢复隐藏。';

async function fixture(t, runStep) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-quick-dr-'));
  const db = path.join(dir, 'state.sqlite');
  const store = new Store(db);
  const engine = new Engine(store, {
    runStep,
    probeTools: async () => [
      { id: 'codex', available: true, access: ['read', 'write'] },
      { id: 'antigravity', available: true, access: ['read'] },
    ],
  });
  await engine.refreshTools();
  await engine.setProject(dir);
  t.after(async () => {
    await engine.stop();
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return { dir, db, store, engine };
}

async function until(predicate) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Run never reached expected state');
    await delay(10);
  }
}

test('validateQuickDevelopReview enforces roles, write access, constraints, and named-file protection', () => {
  const roles = [
    { id: 'manager', name: '项目经理', provider: 'antigravity', access: 'read', enabled: true },
    { id: 'developer', name: '开发工程师', provider: 'codex', access: 'write', enabled: true },
    { id: 'reviewer', name: '审查员', provider: 'codex', access: 'read', enabled: true },
    { id: 'designer', name: '交互设计师', provider: 'antigravity', access: 'read', enabled: true },
    { id: 'rev2', name: '验收员', provider: 'codex', access: 'read', enabled: true },
  ];
  const tools = [
    { id: 'codex', available: true },
    { id: 'antigravity', available: true },
  ];

  const valid = validateQuickDevelopReview({
    text: '@开发工程师 @审查员 请修复登录按钮样式。',
    roles,
    tools,
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.developerRole.id, 'developer');
  assert.equal(valid.reviewerRole.id, 'reviewer');

  assert.equal(validateQuickDevelopReview({ text: '@开发工程师 修复问题。', roles, tools }).ok, false);
  assert.equal(validateQuickDevelopReview({ text: '@开发工程师 @审查员 @验收员 修复问题。', roles, tools }).ok, false);
  assert.equal(validateQuickDevelopReview({ text: '@开发工程师 @审查员 @交互设计师 修复问题。', roles, tools }).ok, false);
  assert.equal(validateQuickDevelopReview({ text: '@开发工程师 @审查员 @项目经理 修复问题。', roles, tools }).ok, false);

  const readOnlyDev = roles.map(role => (role.id === 'developer' ? { ...role, access: 'read' } : role));
  assert.match(validateQuickDevelopReview({ text: '@开发工程师 @审查员 修复问题。', roles: readOnlyDev, tools }).error, /写入权限/);

  const offlineTools = [{ id: 'codex', available: false }, { id: 'antigravity', available: true }];
  assert.match(validateQuickDevelopReview({ text: '@开发工程师 @审查员 修复问题。', roles, tools: offlineTools }).error, /未连接/);

  assert.match(validateQuickDevelopReview({ text: '@开发工程师 @审查员 本轮只读，不要修改文件。', roles, tools }).error, /只读/);
  assert.match(validateQuickDevelopReview({ text: '@开发工程师 @审查员 你觉得当前项目还有哪些地方可以优化', roles, tools }).error, /只读/);
  assert.match(validateQuickDevelopReview({ text: '@开发工程师 @审查员 禁止委派，修复问题。', roles, tools }).error, /禁止协作/);
  assert.match(validateQuickDevelopReview({ text: '@开发工程师 @审查员 请修改 src/app.js，保留 package.json。', roles, tools }).error, /具名文件保护/);
});

test('quickDevelopReview skips manager plan, preserves prompt and overrides, runs pre-review test, and keeps review read-only', async t => {
  let planCalls = 0;
  let reviewPrompt = '';
  const calls = [];
  const { dir, db, store, engine } = await fixture(t, async ({ role, prompt, project, schema }) => {
    if (schema?.properties?.tasks) {
      planCalls++;
      return {
        text: JSON.stringify({
          reply: '已规划',
          tasks: [
            { key: 'dev', role: 'developer', goal: '实现', after: [] },
            { key: 'rev', role: 'reviewer', goal: '审查', after: ['dev'] },
          ],
        }),
        sessionId: 'plan-1',
        model: 'astra-6.2-max',
      };
    }
    calls.push({ roleId: role.id, access: role.access, model: role.model, isReview: Boolean(schema?.properties?.verdict) });
    if (role.id === 'developer') {
      assert.equal(role.access, 'write');
      await fs.writeFile(path.join(project, 'feature.txt'), 'quick-ok\n');
      return { text: '开发完成', sessionId: 'dev-1', model: role.model || 'codex-default' };
    }
    if (schema?.properties?.verdict) {
      assert.equal(role.access, 'read');
      reviewPrompt = prompt;
      assert.match(prompt, /可在当前只读沙箱内查阅项目源码、搜索文件与查看差异/);
      assert.match(prompt, /不要修改文件，也不要自行运行项目测试/);
      assert.match(prompt, /依据工作台提供的测试回执与项目文件独立核对/);
      assert.doesNotMatch(prompt, /不要自行运行测试或执行任何命令/);
      assert.doesNotMatch(prompt, /审查工具限于项目内的文件读取和搜索/);
      return { text: JSON.stringify({ verdict: 'pass', summary: '核对通过', checks: ['已核对测试回执'] }), sessionId: 'rev-1', model: role.model || 'codex-default' };
    }
    return { text: '汇总完成', sessionId: 'mgr-1', model: role.model || 'astra-6.2-max' };
  });

  await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({
    name: 'quick-fixture',
    scripts: { test: 'node -e "console.log(\'QUICK-TEST-PASS\')"' },
  }));
  const commands = new ProjectCommands();
  const verification = new ProjectVerification({ engine, commands, dataDir: dir });
  engine.requiredValidation = (...args) => verification.runRequired(...args);
  engine.preReviewValidation = (...args) => verification.runPreReviewTest(...args);

  store.saveProjectTeam(dir, {
    roleIds: ['manager', 'developer', 'reviewer'],
    profiles: {
      manager: { provider: 'antigravity', model: 'astra-6.2-max' },
      developer: { provider: 'codex', model: 'dev-default' },
      reviewer: { provider: 'codex', model: 'rev-default' },
    },
    requiredTest: 'npm:test',
    autoReviewTest: 'npm:test',
    autoReviewTiming: 'before-review',
  });

  const promptText = '@开发工程师 @审查员 请完成快速开发并审查。';
  const ids = await engine.send({
    text: promptText,
    modelOverrides: { developer: { provider: 'codex', model: 'dev-override' } },
    quickDevelopReview: true,
  });
  const { run } = engine.resolve(ids);
  await until(() => run.state === 'completed' && !engine.active.has(run.id));

  assert.equal(planCalls, 0, '快速开发后审查不应调用经理 plan');
  assert.equal(run.prompt, promptText);
  assert.equal(run.quickDevelopReview, true);
  assert.deepEqual(
    run.steps.map(step => [step.roleId, step.kind, step.access]),
    [
      ['developer', 'work', 'write'],
      ['reviewer', 'review', 'read'],
      ['manager', 'summary', 'read'],
    ],
  );
  assert.equal(calls[0].model, 'dev-override');
  assert.equal(calls[2].model, 'astra-6.2-max');
  assert.ok(run.steps[1].preReviewVerificationId, '应绑定审查前工作台测试回执');
  assert.match(reviewPrompt, /QUICK-TEST-PASS/);

  // Pasting identical text without quickDevelopReview: true must still use manager plan.
  const normalIds = await engine.send({ text: promptText });
  const { run: normalRun } = engine.resolve(normalIds);
  await until(() => normalRun.state === 'completed' && !engine.active.has(normalRun.id));
  assert.equal(planCalls, 1);
  assert.equal(normalRun.steps[0].kind, 'plan');

  // Legacy records without quickDevelopReview remain readable from Store.
  const reopened = new Store(db);
  try {
    const saved = reopened.threads.get(ids.threadId);
    assert.equal(saved.runs.length, 1);
    assert.equal(saved.runs[0].steps[2].output, '汇总完成');
  } finally {
    reopened.close();
  }
});

test('manager summary compacts only failed reviews with a completed, passing re-review of their repair', async t => {
  const reason = '最新任务状态校验遗漏了已取消的记录。'.repeat(24) + '同时遗漏了对应的只读回归。';
  const earlyChecks = '第一轮详细检查证据。'.repeat(120);
  const finalChecks = '已核对取消状态和只读回归。';
  const originalTask = '@开发工程师 @审查员 请补齐任务状态校验。';
  const suites = windowsUiSuites.length;
  const suiteSummaryLines = [
    `[Windows UI] 检查汇总（${suites} 套）`,
    ...windowsUiSuites.map(([name]) => name + ' · 通过 · 退出码 0 · 12ms'),
    '[Windows UI] 测试前源文件 SHA-256 ' + 'a'.repeat(64),
    '[Windows UI] 测试后源文件 SHA-256 ' + 'a'.repeat(64),
    '[Windows UI] 总退出码 0',
  ];
  const passedLog = [
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    ...suiteSummaryLines,
    '[Review] 阶段 2/2（npm run test:windows-ui）通过（退出码 0）。',
    '[Review] 诊断开始',
    '[Review] 诊断 阶段 1/2 node：状态 通过（退出码 0） · 来源 stdout',
    '[Review] 诊断 阶段 2/2 windows-ui：状态 通过（退出码 0） · 来源 stdout',
    `[Review] 诊断 证据 windows-ui [stdout]：${boardFailureWindow}`,
    `[Review] 诊断 套件 windows-ui [stdout]：${JSON.stringify(suiteSummaryLines)}`,
    '[Review] 诊断结束',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 12 · 通过 12 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    `[Review] Windows UI 统计 ${suites} 套`,
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  let writes = 0;
  const dispatched = [];
  const { dir, store, engine } = await fixture(t, async ({ role, prompt, schema }) => {
    if (role.access === 'write') return { text: ++writes === 1 ? '原任务开发交付' : '定向返工交付' };
    if (schema?.properties?.verdict) {
      const first = writes === 1;
      if (!first) {
        assert.ok(prompt.includes('定向返工交付'));
        assert.ok(prompt.includes(earlyChecks));
      }
      return { text: JSON.stringify(first
        ? { verdict: 'fail', summary: reason, checks: [earlyChecks] }
        : { verdict: 'pass', summary: '最终审查通过', checks: [finalChecks] }) };
    }
    dispatched.push({ access: role.access, prompt });
    return { text: '已汇总' };
  });
  store.saveProjectTeam(dir, {
    roleIds: ['manager', 'developer', 'reviewer'],
    autoReviewTest: 'npm:test:review',
    autoReviewTiming: 'before-review',
  });
  engine.preReviewValidation = async (_thread, run) => {
    const lastWriteAt = run.steps.findLast(step => step.access === 'write' && step.state === 'completed').finishedAt;
    const receipt = {
      id: 'fixture-receipt-' + writes,
      kind: 'test',
      workbenchTest: true,
      scriptId: 'npm:test:review',
      command: 'npm run test:review',
      state: writes === 1 ? 'failed' : 'passed',
      exitCode: writes === 1 ? 1 : 0,
      log: writes === 1 ? '第一轮测试失败' : passedLog,
      startedAt: lastWriteAt,
      finishedAt: Date.now(),
      preReview: { writeVersion: reviewWriteVersion(run), lastWriteAt },
    };
    (run.verifications ||= []).push(receipt);
    return receipt;
  };

  const ids = await engine.send({ text: originalTask, quickDevelopReview: true });
  const { thread, run } = engine.resolve(ids);
  await until(() => run.state === 'completed' && !engine.active.has(run.id));
  const [dev, early, fix, final, manager] = run.steps;
  assert.equal(dispatched.length, 1);
  const [{ access, prompt }] = dispatched;
  assert.equal(access, 'read');
  assert.deepEqual([early.verdict, fix.repairOfStepId, final.repairOfStepId, final.verdict],
    ['fail', early.id, early.id, 'pass']);
  assert.deepEqual(final.dependsOn, [fix.id]);
  for (const text of [originalTask, dev.output, fix.output, final.output, reason,
    '当时绑定回执：fixture-receipt-1', '回执 fixture-receipt-2', '[Review] Node 统计 总数 12',
    `[Review] Windows UI 统计 共 ${suites} 套 · 通过 ${suites} · 失败 0 · 未执行 0`,
    `[Review] Windows UI 窗口证据 [stdout] ${boardFailureWindow}`]) {
    assert.ok(prompt.includes(text), text);
  }
  assert.doesNotMatch(prompt, /第一轮详细检查证据|第一轮测试失败/);
  assert.ok(early.output.includes(earlyChecks));
  assert.ok(store.threads.get(ids.threadId).runs[0].steps[1].rawOutput.includes(earlyChecks));

  const render = change => {
    const input = structuredClone(run);
    change(input, ...input.steps.slice(0, 4));
    const summary = input.steps.at(-1);
    return workerPrompt({ ...thread, runs: [input] }, input, summary);
  };
  const unrelatedPass = render((_input, _dev, _early, _fix, review) => { review.repairOfStepId = 'another-review'; });
  const start = unrelatedPass.indexOf(early.output);
  assert.ok(start >= 0);
  assert.ok(prompt.startsWith(unrelatedPass.slice(0, start)));
  assert.ok(prompt.endsWith(unrelatedPass.slice(start + early.output.length)));
  assert.ok(prompt.length < unrelatedPass.length);

  for (const change of [
    input => { delete input.quickDevelopReview; },
    (_input, _dev, _early, _fix, review) => { review.verdict = 'unverified'; },
    (_input, _dev, _early, _fix, review) => { review.verdict = 'fail'; },
    (_input, _dev, _early, _fix, review) => { delete review.preReviewVerificationId; },
    input => { input.verifications.at(-1).preReview.writeVersion = 'stale'; },
    input => { Object.assign(input.verifications.at(-1), { state: 'failed', exitCode: 1 }); },
    (_input, _dev, _early, repair) => { repair.state = 'failed'; },
    // The summary can see both branches, but the passing review did not check this writer.
    (input, developer, _early, repair, review) => {
      review.dependsOn = [developer.id];
      input.steps.at(-1).dependsOn.push(repair.id);
    },
  ]) {
    const retained = render(change);
    assert.ok(retained.includes(early.output));
    assert.doesNotMatch(retained, /早期审查已退回，定向返工经只读复审通过/);
  }
  assert.equal(manager.kind, 'summary');
});

test('quickDevelopReview rejects invalid API calls without silently widening access or dropping roles', async t => {
  const { dir, store, engine } = await fixture(t, async ({ role, schema }) => {
    if (role.id === 'developer') return { text: '开发完成', sessionId: 'dev-no-test', model: 'codex-default' };
    if (schema?.properties?.verdict) return { text: JSON.stringify({ verdict: 'pass', summary: '已核对', checks: [] }), sessionId: 'rev-no-test', model: 'codex-default' };
    return { text: '已汇总', sessionId: 'mgr-no-test', model: 'astra-6.2-max' };
  });
  await assert.rejects(
    engine.send({ text: '@开发工程师 请修复问题。', quickDevelopReview: true }),
    /恰好选中开发职位和单个可用审查职位/,
  );
  await assert.rejects(
    engine.send({ text: '@开发工程师 @审查员 本轮只读，不要修改任何文件。', quickDevelopReview: true }),
    /只读/,
  );
  await assert.rejects(
    engine.send({ text: '@开发工程师 @审查员 禁止委派，修复问题。', quickDevelopReview: true }),
    /禁止协作/,
  );
  await assert.rejects(
    engine.send(
      { text: '@开发工程师 @审查员 请执行插件命令。', quickDevelopReview: true },
      { kind: 'plugin', commands: [{ pluginId: 'p1', commandId: 'c1', name: 'cmd', roleId: 'developer' }] },
    ),
    /插件命令/,
  );

  // Without autoReviewTest configured, quickDevelopReview still runs developer -> read-only review -> manager summary without claiming a pre-review test.
  store.saveProjectTeam(dir, {
    roleIds: ['manager', 'developer', 'reviewer'],
    profiles: {
      manager: { provider: 'antigravity', model: 'astra-6.2-max' },
      developer: { provider: 'codex', model: 'dev-default' },
      reviewer: { provider: 'codex', model: 'rev-default' },
    },
  });
  const noTestIds = await engine.send({ text: '@开发工程师 @审查员 请完成无审查前测试配置的快速修复。', quickDevelopReview: true });
  const { run: noTestRun } = engine.resolve(noTestIds);
  await until(() => noTestRun.state === 'completed' && !engine.active.has(noTestRun.id));
  assert.equal(noTestRun.autoReviewTest, undefined);
  assert.equal(noTestRun.steps[1].preReviewVerificationId, undefined);
  assert.deepEqual(
    noTestRun.steps.map(step => [step.roleId, step.kind, step.access]),
    [
      ['developer', 'work', 'write'],
      ['reviewer', 'review', 'read'],
      ['manager', 'summary', 'read'],
    ],
  );
});

test('quickDevelopReview review prompt compacts only verified all-passed npm:test:review receipts and keeps raw diagnostics or 待验证 otherwise', () => {
  const suites = windowsUiSuites.length;
  const fingerprint = 'a'.repeat(64);
  const workspaceHash = 'b'.repeat(64);
  const suiteSummaryLines = [
    `[Windows UI] 检查汇总（${suites} 套）`,
    ...windowsUiSuites.map(([name]) => `${name} · 通过 · 退出码 0 · 15ms`),
    `[Windows UI] 测试前源文件 SHA-256 ${fingerprint}`,
    `[Windows UI] 测试后源文件 SHA-256 ${fingerprint}`,
    '[Windows UI] 总退出码 0',
  ];
  const collector = collectTestLog();
  collector.append('[Node] verbose passing output ' + 'n'.repeat(120) + '\n');
  for (let i = 0; i < 650; i++) {
    collector.append(`[Windows UI] verbose passing trace ${i} ` + 'w'.repeat(100) + '\n');
  }
  collector.append([
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    ...suiteSummaryLines,
    '[Review] 阶段 2/2（npm run test:windows-ui）通过（退出码 0）。',
    '[Review] 诊断开始',
    '[Review] 诊断 调度：两阶段并行（测试副屏显示器 ID 413813444 · Windows UI 不激活模式 · 2 组并行）',
    '[Review] 诊断 阶段 1/2 node：状态 通过（退出码 0） · 来源 stdout',
    '[Review] 诊断 阶段 2/2 windows-ui：状态 通过（退出码 0） · 来源 stdout',
    '[Review] 诊断 调度 windows-ui [stdout]：测试显示器 413813444 · 不激活模式（不验证系统前台焦点）',
    `[Review] 诊断 证据 windows-ui [stdout]：${boardFailureWindow}`,
    `[Review] 诊断 套件 windows-ui [stdout]：${JSON.stringify(suiteSummaryLines)}`,
    '[Review] 诊断结束',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 820 · 通过 820 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    `[Review] Windows UI 统计 ${suites} 套`,
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n'));
  assert.equal(collector.truncated(), true);
  const realisticTruncatedPassLog = collector.read();

  const devStep = {
    id: 'dev-1',
    roleId: 'developer',
    roleName: '开发工程师',
    provider: 'codex',
    model: 'dev-override',
    kind: 'work',
    access: 'write',
    dependsOn: [],
    state: 'completed',
    output: '已完成修改',
    files: ['desktop/core/planning.cjs'],
    diff: '@@ -1 +1 @@\n-old\n+new',
    changeEvidence: { source: 'workspace', files: ['desktop/core/planning.cjs'], captureComplete: true },
    startedAt: 1000,
    finishedAt: 2000,
  };
  const reviewRole = { id: 'reviewer', name: '审查员', provider: 'codex', model: 'rev-model', access: 'read', prompt: '只读审查' };
  const reviewStep = {
    id: 'rev-1',
    roleId: 'reviewer',
    roleName: '审查员',
    provider: 'codex',
    model: 'rev-model',
    role: reviewRole,
    kind: 'review',
    access: 'read',
    goal: '核对交付',
    dependsOn: ['dev-1'],
    state: 'running',
    startedAt: 5000,
    preReviewVerificationId: 'rcpt-pass',
  };
  const baseRun = {
    id: 'run-1',
    prompt: '@开发工程师 @审查员 请修改并审查。',
    quickDevelopReview: true,
    autoReviewTest: 'npm:test:review',
    autoReviewTiming: 'before-review',
    roles: [
      { id: 'manager', name: '项目经理', provider: 'antigravity', access: 'read', prompt: '汇总' },
      { id: 'developer', name: '开发工程师', provider: 'codex', access: 'write', prompt: '开发' },
      reviewRole,
    ],
    mentions: ['developer', 'reviewer'],
    steps: [devStep, reviewStep],
    verifications: [],
  };
  const writeVersion = reviewWriteVersion(baseRun);
  const validReceipt = {
    id: 'rcpt-pass',
    kind: 'test',
    workbenchTest: true,
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    state: 'passed',
    exitCode: 0,
    log: realisticTruncatedPassLog,
    startedAt: 2500,
    finishedAt: 4500,
    preReview: { writeVersion, lastWriteAt: 2000, workspace: workspaceHash },
  };
  baseRun.verifications = [validReceipt];
  const thread = { id: 't-1', project: process.cwd(), runs: [baseRun] };

  const compactPrompt = workerPrompt(thread, baseRun, reviewStep, undefined, [], validReceipt, reviewRole);
  const legacyRawSection = preReviewContext(validReceipt, baseRun, reviewStep.preReviewVerificationId);
  const unverifiedReceipt = /工作台审查前测试：待验证/;
  assert.doesNotMatch(compactPrompt, /verbose passing output/);
  assert.doesNotMatch(compactPrompt, /verbose passing trace/);
  assert.doesNotMatch(compactPrompt, /实际输出（仅供核对/);
  assert.doesNotMatch(compactPrompt, unverifiedReceipt);
  for (const expected of [
    'npm:test:review',
    'npm run test:review',
    '回执 rcpt-pass',
    '工作台验证回执 rcpt-pass',
    '退出码 0',
    '总耗时 2.0 秒（2000 ms）',
    `工作台工作区指纹 ${workspaceHash}`,
    '组合测试前后源码指纹一致',
    '[Review] Node 统计 总数 820 · 通过 820 · 失败 0 · 跳过 0',
    `[Review] Windows UI 统计 共 ${suites} 套 · 通过 ${suites} · 失败 0 · 未执行 0`,
    `[Review] Windows UI 窗口证据 [stdout] ${boardFailureWindow}`,
    'desktop/core/planning.cjs',
    ...windowsUiSuites.map(([name]) => `${name} · 通过 · 退出码 0`),
  ]) {
    assert.ok(compactPrompt.includes(expected), `应包含：${expected}`);
  }

  // Non-quickDevelopReview run keeps existing raw diagnostics, and compactPrompt is strictly shorter on identical input.
  const normalRun = { ...baseRun, quickDevelopReview: false };
  const normalPrompt = workerPrompt({ ...thread, runs: [normalRun] }, normalRun, reviewStep, undefined, [], validReceipt, reviewRole);
  assert.match(normalPrompt, /verbose passing output/);
  assert.ok(normalPrompt.includes(legacyRawSection));
  assert.ok(compactPrompt.length < normalPrompt.length, `精简后长度 (${compactPrompt.length}) 应小于原提示长度 (${normalPrompt.length})`);

  // Missing or invalid preReview.workspace keeps raw diagnostics and marks 待验证.
  for (const badWorkspace of [undefined, '', 'not-sha256', 'A'.repeat(64)]) {
    const badWsPreReview = { writeVersion, lastWriteAt: 2000 };
    if (badWorkspace !== undefined) badWsPreReview.workspace = badWorkspace;
    const badWsReceipt = { ...validReceipt, preReview: badWsPreReview };
    const badWsRun = { ...baseRun, verifications: [badWsReceipt] };
    const badWsPrompt = workerPrompt({ ...thread, runs: [badWsRun] }, badWsRun, reviewStep, undefined, [], badWsReceipt, reviewRole);
    assert.match(badWsPrompt, /verbose passing output/);
    assert.match(badWsPrompt, unverifiedReceipt);
  }

  // Abnormal passed receipt (state==='passed' with non-zero or missing exitCode) keeps raw diagnostics and marks 待验证.
  for (const badExitCode of [1, undefined]) {
    const badExitReceipt = { ...validReceipt, exitCode: badExitCode };
    const badExitRun = { ...baseRun, verifications: [badExitReceipt] };
    const badExitPrompt = workerPrompt({ ...thread, runs: [badExitRun] }, badExitRun, reviewStep, undefined, [], badExitReceipt, reviewRole);
    assert.match(badExitPrompt, /verbose passing output/);
    assert.match(badExitPrompt, unverifiedReceipt);
  }

  // Failed receipt keeps raw diagnostics.
  const failedReceipt = {
    ...validReceipt,
    id: 'rcpt-fail',
    state: 'failed',
    exitCode: 1,
    log: '[Review] 阶段 1/2 npm test 状态 未通过（退出码 1）\nFAIL-DIAGNOSTIC-LINE',
  };
  const failedRun = { ...baseRun, steps: [devStep, { ...reviewStep, preReviewVerificationId: 'rcpt-fail' }], verifications: [failedReceipt] };
  const failedPrompt = workerPrompt({ ...thread, runs: [failedRun] }, failedRun, failedRun.steps[1], undefined, [], failedReceipt, reviewRole);
  assert.match(failedPrompt, /实际输出（仅供核对/);
  assert.match(failedPrompt, /FAIL-DIAGNOSTIC-LINE/);
  assert.doesNotMatch(failedPrompt, unverifiedReceipt);

  // Legacy / partial receipt without 18-suite breakdown keeps raw diagnostics and marks 待验证.
  const legacyLog = [
    'LEGACY-RAW-OUTPUT-LINE',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 820 · 通过 820 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    `[Review] Windows UI 统计 ${suites} 套`,
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  const legacyReceipt = { ...validReceipt, id: 'rcpt-legacy', log: legacyLog };
  const legacyRun = { ...baseRun, steps: [devStep, { ...reviewStep, preReviewVerificationId: 'rcpt-legacy' }], verifications: [legacyReceipt] };
  const legacyPrompt = workerPrompt({ ...thread, runs: [legacyRun] }, legacyRun, legacyRun.steps[1], undefined, [], legacyReceipt, reviewRole);
  assert.match(legacyPrompt, /LEGACY-RAW-OUTPUT-LINE/);
  assert.match(legacyPrompt, unverifiedReceipt);

  // Stale writeVersion or unbound receipt keeps raw diagnostics and marks 待验证.
  const staleReceipt = { ...validReceipt, preReview: { writeVersion: 'stale-version', lastWriteAt: 2000, workspace: workspaceHash } };
  const staleRun = { ...baseRun, verifications: [staleReceipt] };
  const stalePrompt = workerPrompt({ ...thread, runs: [staleRun] }, staleRun, reviewStep, undefined, [], staleReceipt, reviewRole);
  assert.match(stalePrompt, /verbose passing output/);
  assert.match(stalePrompt, unverifiedReceipt);

  const unboundStep = { ...reviewStep, preReviewVerificationId: 'other-id' };
  const unboundPrompt = workerPrompt(thread, baseRun, unboundStep, undefined, [], validReceipt, reviewRole);
  assert.match(unboundPrompt, /verbose passing output/);
  assert.match(unboundPrompt, unverifiedReceipt);

  // Missing receipt when pre-review test is expected marks 待验证.
  const missingPrompt = workerPrompt(thread, baseRun, reviewStep, undefined, [], undefined, reviewRole);
  assert.match(missingPrompt, unverifiedReceipt);

  // Non-composite script keeps raw diagnostics.
  const unitReceipt = { ...validReceipt, id: 'rcpt-unit', scriptId: 'npm:test', command: 'npm test', log: 'UNIT-TEST-RAW-PASS' };
  const unitRun = { ...baseRun, autoReviewTest: 'npm:test', steps: [devStep, { ...reviewStep, preReviewVerificationId: 'rcpt-unit' }], verifications: [unitReceipt] };
  const unitPrompt = workerPrompt({ ...thread, runs: [unitRun] }, unitRun, unitRun.steps[1], undefined, [], unitReceipt, reviewRole);
  assert.match(unitPrompt, /UNIT-TEST-RAW-PASS/);
  assert.doesNotMatch(unitPrompt, unverifiedReceipt);
});

test('local quick summary preserves the delivery owner, independent review and receipt binding', async t=>{
  const {localReviewSummary}=require('../core/quick-develop-review.cjs');
  const {answerStep}=require('../core/delivery-answer.cjs');
  const {passingLog}=require('./fixtures/local-summary-log.cjs');
  const calls=[];
  const {engine,store,dir}=await fixture(t,async({role,project,prompt})=>{
    calls.push(role.id);
    if(role.id==='developer'){
      await fs.writeFile(path.join(project,'feature.txt'),'ok');
      return {text:'已改动，未做手机端测试。'};
    }
    if(role.id==='reviewer'){
      assert.equal(role.access,'read');
      assert.match(prompt,/Node 统计 总数 10/);
      return {text:JSON.stringify({verdict:'pass',summary:'通过',checks:['核对文件与测试范围']})};
    }
    return {text:'经理原路径'};
  });
  const project=path.join(dir,'project');
  await fs.mkdir(project);
  await engine.setProject(project);
  await fs.writeFile(path.join(project,'package.json'),JSON.stringify({scripts:{'test:review':'node test-log.cjs'}}));
  await fs.writeFile(path.join(project,'test-log.cjs'),'console.log('+JSON.stringify(passingLog())+')');
  const service=new ProjectVerification({engine,commands:new ProjectCommands(),browser:{close(){}},dataDir:dir});
  t.after(()=>service.close());
  engine.preReviewValidation=(...args)=>service.runPreReviewTest(...args);
  store.saveProjectTeam(project,{roleIds:['manager','developer','reviewer'],autoReviewTest:'npm:test:review',autoReviewTiming:'before-review'});
  async function launch(localSummary){
    calls.length=0;
    const ids=await engine.send({text:'@开发工程师 @审查员 请修复示例入口。',quickDevelopReview:true,localSummary});
    const {run}=engine.resolve(ids);
    await until(()=>!engine.active.has(run.id) && !['running','queued'].includes(run.state));
    assert.equal(run.state,'completed',run.error);
    return {run,ids};
  }
  const {run,ids}=await launch(true);
  assert.deepEqual(calls,['developer','reviewer']);
  const [dev,review,summary]=run.steps;
  assert.equal(summary.localSummary,true);
  assert.equal(answerStep(run),summary);
  assert.equal(summary.roleId,'manager');
  assert.equal(summary.provider,'workbench');
  assert.equal(summary.confirmedModel,undefined);
  assert.equal(summary.sessionId,'');
  for(const text of [dev.output,review.output,'跳过 1','feature.txt',review.preReviewVerificationId,'总耗时'])
    assert.ok(summary.output.includes(text),text);
  assert.equal(store.readArchivedThread(ids.threadId).runs[0].steps[2].output,summary.output);
  const {EfficiencyIndex}=require('../core/efficiency.cjs');
  const roles=new EfficiencyIndex(store).query({groupBy:'role'}).rows.map(r=>r.label);
  assert.deepEqual(roles.sort(),[dev.roleName,review.roleName].sort());
  for(const invalidate of [
    r=>r.prompt='修复后请项目经理汇总风险',
    r=>r.verifications[0].preReview.writeVersion='stale',
    r=>r.verifications[0].log=r.verifications[0].log.replace('总数 10','总数 100'),
    r=>r.steps[1].verdict='unverified',
    r=>r.verifications[0].log='',
    r=>r.steps[0].attempt=2,
    r=>r.steps[2].role.prompt='自定义经理',
    r=>r.supplements=[{text:'补充'}],
    r=>r.acceptance={replyContains:'原文'},
    r=>r.steps[1].preReviewVerificationId='wrong',
  ]){
    const copy=structuredClone(run);
    invalidate(copy);
    assert.equal(localReviewSummary(copy,copy.steps[2]),undefined);
  }
  const standard=await launch(false);
  assert.deepEqual(calls,['developer','reviewer','manager']);
  assert.equal(answerStep(standard.run).output,'经理原路径');
  engine.skills={promptForTeam:({roleId})=>roleId==='manager'?'由经理判断风险':''};
  const customized=await launch(true);
  assert.deepEqual(calls,['developer','reviewer','manager']);
  assert.equal(answerStep(customized.run).output,'经理原路径');
});

test('localReviewSummary supports standard pre-review scripts like npm:test while preserving all safety guards', async t => {
  const {localReviewSummary}=require('../core/quick-develop-review.cjs');
  const calls=[];
  const {engine,store,dir}=await fixture(t,async({role,project})=>{
    calls.push(role.id);
    if(role.id==='developer') {
      await fs.writeFile(path.join(project,'feature.txt'),'ok\n');
      return {text:'已更新 feature.txt。',sessionId:'dev-std',model:'gpt-5.4',effort:'high'};
    }
    if(role.id==='reviewer') {
      return {text:JSON.stringify({verdict:'pass',summary:'标准测试与代码审查通过',checks:['核对 feature.txt 与 npm:test 回执']}),sessionId:'rev-std',model:'gpt-5.4'};
    }
    return {text:'经理原路径',sessionId:'mgr-std',model:'gpt-5.4'};
  });
  const project=path.join(dir,'repo');
  await fs.mkdir(project);
  await engine.setProject(project);
  await fs.writeFile(path.join(project,'package.json'),JSON.stringify({scripts:{test:'node -e "console.log(\'ok 1 - passes\')"'}}));
  const service=new ProjectVerification({engine,commands:new ProjectCommands(),browser:{close(){}},dataDir:dir});
  t.after(()=>service.close());
  engine.preReviewValidation=(...args)=>service.runPreReviewTest(...args);
  store.saveProjectTeam(project,{roleIds:['manager','developer','reviewer'],autoReviewTest:'npm:test',autoReviewTiming:'before-review'});

  const ids=await engine.send({text:'@开发工程师 @审查员 请修复示例入口。',quickDevelopReview:true,localSummary:true});
  const {run}=engine.resolve(ids);
  await until(()=>!engine.active.has(run.id) && !['running','queued'].includes(run.state));
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(calls,['developer','reviewer']);
  const [dev,review,summary]=run.steps;
  assert.equal(summary.localSummary,true);
  assert.equal(summary.provider,'workbench');
  assert.ok(summary.output.includes('项目测试 npm:test 通过 · 退出码 0'));
  assert.ok(summary.output.includes(review.preReviewVerificationId));
  assert.ok(summary.output.includes(dev.output));
  assert.ok(summary.output.includes(review.output));

  for(const invalidate of [
    r=>r.verifications[0].preReview.writeVersion='stale',
    r=>r.verifications[0].log='   ',
    r=>r.verifications[0].exitCode=1,
    r=>r.steps[1].verdict='fail',
  ]){
    const copy=structuredClone(run);
    invalidate(copy);
    assert.equal(localReviewSummary(copy,copy.steps[2]),undefined);
  }
});
