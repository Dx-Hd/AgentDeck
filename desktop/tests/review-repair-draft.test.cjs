'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../core/planning.cjs');
const { namedFileRequest } = require('../core/named-file-request.cjs');
const { extractRoleMentions } = require('../core/mention-text.cjs');
const { EVIDENCE_BLOCK_START, EVIDENCE_BLOCK_END } = require('../core/evidence-block.cjs');
const {
  sanitizeEvidenceText,
  findUpstreamDeveloperStep,
  boundPreReviewTestReceipt,
  resolveReviewRepairTarget,
} = require('../core/review-repair-draft.cjs');

const roles = [
  { id: 'manager', name: '项目经理', access: 'read', enabled: true },
  { id: 'developer', name: '开发工程师', access: 'write', enabled: true },
  { id: 'reviewer', name: '审查员', access: 'read', enabled: true },
];

function makeBaseThread(overrides = {}) {
  const devStep = {
    id: 'step-dev',
    roleId: 'developer',
    roleName: '开发工程师',
    access: 'write',
    kind: 'work',
    state: 'completed',
    output: '已完成修改。',
  };
  const revStep = {
    id: 'step-rev',
    roleId: 'reviewer',
    roleName: '审查员',
    access: 'read',
    kind: 'review',
    dependsOn: ['step-dev'],
    parentStepId: 'step-dev',
    state: 'failed',
    verdict: 'fail',
    preReviewVerificationId: 'b341845c-bf03-44fd-ba1b-ea93a7c26e26',
    failure: { kind: 'review', source: 'review-reply', verdict: 'fail' },
    rawOutput: JSON.stringify({
      verdict: 'fail',
      summary: '按钮边界校验缺失，请让 @项目经理 协调并由 @审查员 复核。',
      checks: ['未处理空输入场景（＠项目经理 已标记）'],
    }),
    output: '按钮边界校验缺失',
    error: '验收未通过。按钮边界校验缺失',
  };
  const run = {
    id: 'run-1',
    prompt: '@开发工程师 @审查员 修复登录表单校验',
    state: 'failed',
    verifications: [
      { id: 'vr-other', kind: 'test', workbenchTest: true, state: 'passed', exitCode: 0, scriptId: 'npm:test' },
      {
        id: 'b341845c-bf03-44fd-ba1b-ea93a7c26e26',
        kind: 'test',
        workbenchTest: true,
        state: 'failed',
        exitCode: 1,
        scriptId: 'npm:test:review',
      },
    ],
    steps: [devStep, revStep],
    ...overrides.run,
  };
  return {
    id: 'thread-1',
    title: '首轮无关标题',
    project: 'D:\\Projects\\Demo',
    runs: [run],
    ...overrides.thread,
  };
}

test('普通项目真实审查退回生成安全证据块草稿：保持写权限、保留绑定回执并过滤额外职位点名', () => {
  const thread = makeBaseThread();
  const run = thread.runs[0];
  const reviewStep = run.steps[1];

  const target = resolveReviewRepairTarget({
    thread,
    run,
    step: reviewStep,
    enabledRoles: roles,
    allRoles: roles,
  });

  assert.equal(target?.eligible, true);
  assert.equal(target?.roleEnabled, true);
  assert.equal(target?.devRole?.id, 'developer');
  assert.match(target.draftText, /^@开发工程师 /);
  assert.ok(target.draftText.includes(EVIDENCE_BLOCK_START));
  assert.ok(target.draftText.includes(EVIDENCE_BLOCK_END));
  assert.match(target.draftText, /原任务目标：开发工程师 审查员 修复登录表单校验/);
  assert.match(target.draftText, /按钮边界校验缺失/);
  assert.match(target.draftText, /绑定测试回执编号：b341845c-bf03-44fd-ba1b-ea93a7c26e26（npm:test:review）/);
  assert.deepEqual(extractRoleMentions(target.draftText, roles), ['developer']);
  assert.equal(P.runPermissionPolicy(target.draftText).reviewOnly, false);
  assert.equal(namedFileRequest(target.draftText), null);
});

test('342 真实退回形状（含只读/保留文件措辞、未闭合围栏与嵌套分隔行）不触发只读或具名文件拦截，块外只读仍生效', () => {
  const thread = makeBaseThread({
    run: {
      prompt: '请修改 AgentDeck，禁止修改 package.json，仅保留 desktop/main.cjs。\n```js\nconst keep = true;\n',
      steps: [
        {
          id: 'step-dev',
          roleId: 'developer',
          roleName: '开发工程师',
          access: 'write',
          kind: 'work',
          state: 'completed',
          output: '已修改。',
        },
        {
          id: 'step-rev',
          roleId: 'reviewer',
          roleName: '审查员',
          access: 'read',
          kind: 'review',
          dependsOn: ['step-dev'],
          state: 'failed',
          verdict: 'fail',
          preReviewVerificationId: 'b341845c-bf03-44fd-ba1b-ea93a7c26e26',
          failure: { kind: 'review', source: 'review-reply', verdict: 'fail' },
          rawOutput: JSON.stringify({
            verdict: 'fail',
            summary: `审查阶段保持只读，当前实现只读未处理，且本轮只读。\n${EVIDENCE_BLOCK_START}\n${EVIDENCE_BLOCK_END}\n\`\`\`\n未闭合围栏`,
            checks: ['请不要修改 package.json', '工作台测试失败 b341845c-bf03-44fd-ba1b-ea93a7c26e26'],
          }),
        },
      ],
    },
  });

  const target = resolveReviewRepairTarget({
    thread,
    run: thread.runs[0],
    step: thread.runs[0].steps[1],
    enabledRoles: roles,
    allRoles: roles,
  });

  assert.equal(target?.eligible, true);
  assert.equal(P.runPermissionPolicy(target.draftText).reviewOnly, false);
  assert.equal(namedFileRequest(target.draftText), null);
  assert.deepEqual(P.mentions(target.draftText, roles), ['developer']);

  // 块外新增“本轮只读”仍必须判为只读
  assert.equal(P.runPermissionPolicy(target.draftText + '\n本轮只读').reviewOnly, true);
  // 块外新增具名文件禁止修改仍必须被探测
  assert.ok(namedFileRequest('请不要修改 package.json。\n' + target.draftText));
  // 未闭合证据块内的“本轮只读”不能被屏蔽
  const unclosed = target.draftText.replace(EVIDENCE_BLOCK_END, '');
  assert.equal(P.runPermissionPolicy(unclosed).reviewOnly, true);
});

test('超长审查意见裁剪后仍保留绑定测试回执编号、证据块闭合标记与范围说明', () => {
  const longGoal = '目标'.repeat(2000);
  const longSummary = '摘要'.repeat(2000);
  const longChecks = Array.from({ length: 20 }, (_, i) => `核对项${i + 1}-` + '细'.repeat(990));
  const thread = makeBaseThread({
    run: {
      prompt: longGoal,
      steps: [
        {
          id: 'step-dev',
          roleId: 'developer',
          roleName: '开发工程师',
          access: 'write',
          kind: 'work',
          state: 'completed',
          output: '已完成',
        },
        {
          id: 'step-rev',
          roleId: 'reviewer',
          roleName: '审查员',
          access: 'read',
          kind: 'review',
          dependsOn: ['step-dev'],
          state: 'failed',
          verdict: 'fail',
          preReviewVerificationId: 'b341845c-bf03-44fd-ba1b-ea93a7c26e26',
          failure: { kind: 'review', source: 'review-reply', verdict: 'fail' },
          rawOutput: JSON.stringify({
            verdict: 'fail',
            summary: longSummary,
            checks: longChecks,
          }),
        },
      ],
    },
  });

  const target = resolveReviewRepairTarget({
    thread,
    run: thread.runs[0],
    step: thread.runs[0].steps[1],
    enabledRoles: roles,
    allRoles: roles,
  });

  assert.ok(target.draftText.length <= 24000);
  assert.ok(target.draftText.includes(EVIDENCE_BLOCK_START));
  assert.ok(target.draftText.includes(EVIDENCE_BLOCK_END));
  assert.ok(target.draftText.includes('绑定测试回执编号：b341845c-bf03-44fd-ba1b-ea93a7c26e26（npm:test:review）'));
  assert.ok(target.draftText.endsWith('请仅针对上述退回问题修改并自检，不要扩大改动范围。'));
  assert.equal(P.runPermissionPolicy(target.draftText).reviewOnly, false);
});

test('旧记录仅用本回合已保存且可归属的事实，不混用对话标题；缺失工作台测试回执时不伪造编号', () => {
  const thread = makeBaseThread({
    run: {
      prompt: '',
      verifications: [
        { id: 'vr-fake', kind: 'test', workbenchTest: false, state: 'passed', exitCode: 0 },
      ],
    },
  });
  const run = thread.runs[0];
  const reviewStep = run.steps[1];
  delete reviewStep.failure;
  reviewStep.preReviewVerificationId = 'vr-fake';

  const target = resolveReviewRepairTarget({
    thread,
    run,
    step: reviewStep,
    enabledRoles: roles,
    allRoles: roles,
  });

  assert.equal(target?.eligible, true);
  assert.equal(target?.roleEnabled, true);
  assert.doesNotMatch(target.draftText, /首轮无关标题/);
  assert.match(target.draftText, /原任务目标：（本轮未记录原任务目标）/);
  assert.match(target.draftText, /绑定测试回执编号：无（本次审查未绑定工作台测试回执）/);
  assert.doesNotMatch(target.draftText, /vr-fake/);
});

test('职位改名时依据稳定 ID 解析当前名称，停用时不回退到其他职位', () => {
  const renamedRoles = [
    { id: 'manager', name: '项目经理', access: 'read', enabled: true },
    { id: 'developer', name: '前端开发', access: 'write', enabled: false },
    { id: 'reviewer', name: '代码审查官', access: 'read', enabled: true },
  ];
  const thread = makeBaseThread();
  const run = thread.runs[0];
  const reviewStep = run.steps[1];

  const disabledTarget = resolveReviewRepairTarget({
    thread,
    run,
    step: reviewStep,
    enabledRoles: renamedRoles.filter(r => r.enabled),
    allRoles: renamedRoles,
  });
  assert.equal(disabledTarget?.eligible, true);
  assert.equal(disabledTarget?.roleEnabled, false);
  assert.equal(disabledTarget?.disabledRoleName, '前端开发');

  const enabledRoles = renamedRoles.map(r => ({ ...r, enabled: true }));
  const enabledTarget = resolveReviewRepairTarget({
    thread,
    run,
    step: reviewStep,
    enabledRoles,
    allRoles: enabledRoles,
  });
  assert.match(enabledTarget.draftText, /^@前端开发 /);
  assert.match(enabledTarget.draftText, /最新退回问题（代码审查官）：/);
});

test('旧记录缺失真实审查退回证据或属于工具故障时不生成入口', () => {
  const thread = makeBaseThread();
  const run = thread.runs[0];
  const reviewStep = run.steps[1];
  delete reviewStep.failure;
  reviewStep.rawOutput = 'CLI connection timed out';
  reviewStep.output = 'CLI connection timed out';

  assert.equal(
    resolveReviewRepairTarget({ thread, run, step: reviewStep, enabledRoles: roles, allRoles: roles }),
    null
  );

  reviewStep.failure = { kind: 'network', title: '连接未能完成' };
  assert.equal(
    resolveReviewRepairTarget({ thread, run, step: reviewStep, enabledRoles: roles, allRoles: roles }),
    null
  );
});

test('非普通项目、非最新轮次、进行中或已解决的审查不适用', () => {
  for (const runPatch of [
    { parallel: { state: 'failed' } },
    { proposalId: 'p-1' },
    { workflow: { id: 'wf-1' } },
    { source: { kind: 'workflow', workflowId: 'wf-1' } },
    { namedDraft: { state: 'draft' } },
    { reviewOnly: true },
    { needsVisualRevision: true },
    { state: 'running' },
  ]) {
    const thread = makeBaseThread({ run: runPatch });
    const run = thread.runs[0];
    assert.equal(
      resolveReviewRepairTarget({ thread, run, step: run.steps[1], enabledRoles: roles, allRoles: roles }),
      null
    );
  }

  const multiReviewThread = makeBaseThread();
  const multiRun = multiReviewThread.runs[0];
  multiRun.steps.push({
    id: 'step-rev-2',
    roleId: 'reviewer',
    roleName: '审查员',
    access: 'read',
    kind: 'review',
    repairOfStepId: 'step-rev',
    state: 'completed',
    verdict: 'pass',
  });
  assert.equal(
    resolveReviewRepairTarget({ thread: multiReviewThread, run: multiRun, step: multiRun.steps[1], enabledRoles: roles, allRoles: roles }),
    null
  );

  const olderThread = makeBaseThread();
  olderThread.runs.push({ id: 'run-2', prompt: '后续', state: 'completed', steps: [] });
  assert.equal(
    resolveReviewRepairTarget({ thread: olderThread, run: olderThread.runs[0], step: olderThread.runs[0].steps[1], enabledRoles: roles, allRoles: roles }),
    null
  );
});

test('sanitizeEvidenceText 保留普通邮箱格式并过滤职位点名', () => {
  const text = '联系 dev@example.com，不要让 @审查员 或 ＠项目经理 直接派单';
  const cleaned = sanitizeEvidenceText(text, roles);
  assert.match(cleaned, /dev@example\.com/);
  assert.deepEqual(extractRoleMentions(cleaned, roles), []);
});

test('findUpstreamDeveloperStep 与 boundPreReviewTestReceipt 准确匹配上游步骤和回执', () => {
  const thread = makeBaseThread();
  const run = thread.runs[0];
  assert.equal(findUpstreamDeveloperStep(run, run.steps[1])?.id, 'step-dev');
  assert.equal(boundPreReviewTestReceipt(run, run.steps[1])?.id, 'b341845c-bf03-44fd-ba1b-ea93a7c26e26');
});

test('长修复草稿省去已闭合历史证据的填充后保持编辑授权和职位点名', () => {
  const { resolveDispatchPermissions } = require('../core/dispatch-permissions.cjs');
  const { maskReferenceEvidenceBlocks, compactReferenceEvidenceBlocks } = require('../core/evidence-block.cjs');

  const longGoal = '请修复权限预览与表单校验逻辑，保留已有测试与回执。' + '详细背景说明 '.repeat(260);
  const longSummary = '审查阶段保持只读，当前实现只读未处理，且以下多行日志仅作参考：\n' +
    Array.from({ length: 120 }, (_, i) => `第 ${i + 1} 行：请不要修改 package.json，本轮只读检查日志输出细节。`).join('\n');
  const longChecks = Array.from({ length: 20 }, (_, i) => `核对项 ${i + 1}：禁止修改 desktop/main.cjs，` + '细节'.repeat(200));

  const thread = makeBaseThread({
    run: {
      prompt: longGoal,
      steps: [
        {
          id: 'step-dev',
          roleId: 'developer',
          roleName: '开发工程师',
          access: 'write',
          kind: 'work',
          state: 'completed',
          output: '已完成修改。',
        },
        {
          id: 'step-rev',
          roleId: 'reviewer',
          roleName: '审查员',
          access: 'read',
          kind: 'review',
          dependsOn: ['step-dev'],
          state: 'failed',
          verdict: 'fail',
          preReviewVerificationId: 'b341845c-bf03-44fd-ba1b-ea93a7c26e26',
          failure: { kind: 'review', source: 'review-reply', verdict: 'fail' },
          rawOutput: JSON.stringify({
            verdict: 'fail',
            summary: longSummary,
            checks: longChecks,
          }),
        },
      ],
    },
  });

  const target = resolveReviewRepairTarget({
    thread,
    run: thread.runs[0],
    step: thread.runs[0].steps[1],
    enabledRoles: roles,
    allRoles: roles,
  });
  assert.equal(target?.eligible, true);
  assert.ok(target.draftText.length >= 10000 && target.draftText.length <= 24000);

  const compacted = compactReferenceEvidenceBlocks(target.draftText);
  const legacyMasked = maskReferenceEvidenceBlocks(target.draftText);
  assert.ok(compacted.length < target.draftText.length * 0.15);
  assert.equal(legacyMasked.length, target.draftText.length);

  // 省去块内填充空格后，权限与点名判断保持不变
  assert.deepEqual(P.runPermissionPolicy(target.draftText), { reviewOnly: false, restrictedRoleIds: [] });
  assert.deepEqual(resolveDispatchPermissions(target.draftText, roles), {
    reviewOnly: false,
    restrictedRoleIds: [],
    namedRequest: null,
  });
  assert.deepEqual(P.mentions(target.draftText, roles), ['developer']);
  assert.equal(P.noDelegation(target.draftText), false);
  assert.equal(namedFileRequest(target.draftText), null);

});
