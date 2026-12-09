'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { app, BrowserWindow, clipboard, dialog } = require('electron');

const profile = app.commandLine.getSwitchValue('user-data-dir');
const root = path.dirname(profile || '.');
if (
  path.dirname(root) !== path.resolve(os.tmpdir()) ||
  !/^agentdeck-review-repair-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile) !== 'profile' ||
  fs.realpathSync(root) !== root ||
  (fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink()) ||
  fs.existsSync(path.join(profile, 'workspace.sqlite')) ||
  fs.existsSync(path.join(root, 'project'))
) {
  console.error('需要未使用的隔离临时目录。');
  app.exit(1);
  return;
}

const bundle = path.resolve(process.env.AGENTDECK_SMOKE_APP);
const project = path.join(root, 'project');
const disabledProject = path.join(root, 'disabled-project');
process.env.AGENTDECK_DATA_DIR = profile;
process.env.AGENTDECK_SAMPLE_ROOT = path.join(root, 'samples');
fs.mkdirSync(project);
fs.mkdirSync(disabledProject);

const { Store } = require(path.join(bundle, 'desktop/core/store.cjs'));
const store = new Store(path.join(profile, 'workspace.sqlite'));
const now = Date.now();

const realThreadId = 'review-repair-real';
const missingEvidenceThreadId = 'review-repair-missing-evidence';
const disabledDevThreadId = 'review-repair-disabled-dev';

try {
  store.set('project', project);
  store.set('selectedProjectsV1', [project, disabledProject]);

  store.save({
    id: realThreadId,
    title: '真实审查退回修复草稿',
    project,
    createdAt: now - 10000,
    updatedAt: now,
    runs: [
      {
        id: 'run-real-fail',
        prompt: '@开发工程师 @审查员 修复设置页保存按钮状态',
        createdAt: now - 9000,
        finishedAt: now - 8000,
        state: 'failed',
        verifications: [
          {
            id: 'vr-real-99',
            kind: 'test',
            workbenchTest: true,
            scriptId: 'npm:test',
            state: 'failed',
            exitCode: 1,
            startedAt: now - 8500,
            finishedAt: now - 8200,
          },
        ],
        steps: [
          {
            id: 'step-real-dev',
            roleId: 'developer',
            roleName: '开发工程师',
            access: 'write',
            kind: 'work',
            state: 'completed',
            output: '已修改保存按钮逻辑。',
          },
          {
            id: 'step-real-rev',
            roleId: 'reviewer',
            roleName: '审查员',
            access: 'read',
            kind: 'review',
            dependsOn: ['step-real-dev'],
            parentStepId: 'step-real-dev',
            state: 'failed',
            verdict: 'fail',
            preReviewVerificationId: 'vr-real-99',
            failure: { kind: 'review', source: 'review-reply', verdict: 'fail' },
            rawOutput: JSON.stringify({
              verdict: 'fail',
              summary: '保存按钮在空输入时未禁用，请勿让 @项目经理 额外介入。',
              checks: ['空输入提交仍触发请求'],
            }),
            output: '保存按钮在空输入时未禁用。',
            error: '验收未通过。保存按钮在空输入时未禁用。',
          },
        ],
      },
    ],
  });

  store.save({
    id: missingEvidenceThreadId,
    title: '旧记录缺失审查证据',
    project,
    createdAt: now - 12000,
    updatedAt: now - 1000,
    runs: [
      {
        id: 'run-missing-evidence',
        prompt: '旧任务',
        createdAt: now - 12000,
        finishedAt: now - 11000,
        state: 'failed',
        steps: [
          {
            id: 'step-old-dev',
            roleId: 'developer',
            roleName: '开发工程师',
            access: 'write',
            kind: 'work',
            state: 'completed',
            output: '已完成。',
          },
          {
            id: 'step-old-rev',
            roleId: 'reviewer',
            roleName: '审查员',
            access: 'read',
            kind: 'review',
            dependsOn: ['step-old-dev'],
            state: 'failed',
            verdict: 'fail',
            output: '非结构化旧文本，无真实审查回执结构',
          },
        ],
      },
    ],
  });

  store.saveProjectTeam(disabledProject, { roleIds: ['manager', 'reviewer'] });
  store.save({
    id: disabledDevThreadId,
    title: '原开发职位停用',
    project: disabledProject,
    createdAt: now - 15000,
    updatedAt: now - 2000,
    runs: [
      {
        id: 'run-disabled-dev',
        prompt: '修复停用职位场景',
        createdAt: now - 15000,
        finishedAt: now - 14000,
        state: 'failed',
        steps: [
          {
            id: 'step-dis-dev',
            roleId: 'developer',
            roleName: '开发工程师',
            access: 'write',
            kind: 'work',
            state: 'completed',
            output: '已完成。',
          },
          {
            id: 'step-dis-rev',
            roleId: 'reviewer',
            roleName: '审查员',
            access: 'read',
            kind: 'review',
            dependsOn: ['step-dis-dev'],
            state: 'failed',
            verdict: 'fail',
            failure: { kind: 'review', source: 'review-reply', verdict: 'fail' },
            rawOutput: JSON.stringify({
              verdict: 'fail',
              summary: '存在回归问题。',
              checks: ['测试未通过'],
            }),
            output: '存在回归问题。',
          },
        ],
      },
    ],
  });
} finally {
  store.close();
}

dialog.showErrorBox = (title, message) => {
  console.error(title + '：' + message);
  app.exit(1);
};

const clipboardWrites = [];
clipboard.writeText = text => {
  clipboardWrites.push(text);
};

require(path.join(bundle, 'desktop/main.cjs'));

async function wait(label, read) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(40);
  }
  throw new Error('等待超时：' + label);
}

async function verify() {
  await app.whenReady();
  const win = await wait(
    'Electron 工作台',
    () => BrowserWindow.getAllWindows().find(item => item.webContents.getURL().endsWith('/compiled/index.html'))
  );
  win.webContents.setBackgroundThrottling(false);
  const dom = (fn, ...args) => win.webContents.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true);
  const read = (id, key = 'textContent') => dom((id, key) => document.querySelector('[data-testid="' + id + '"]')?.[key], id, key);
  const click = id => dom(id => document.querySelector('[data-testid="' + id + '"]').click(), id);

  // 1. 真实审查退回：保留重试/换模型入口，展示拟写与复制修复要求
  await wait('真实退回对话', () => read('thread-' + realThreadId));
  await click('thread-' + realThreadId);
  await wait('拟写修复要求入口', () => read('draft-repair-step-real-rev'));
  assert.equal(await read('retry-step-real-rev'), '重试这一步');
  assert.equal(await read('switch-model-step-real-rev'), '换模型重试');
  assert.equal(await read('draft-repair-step-real-rev'), '拟写修复要求');
  assert.equal(await read('copy-repair-step-real-rev'), '复制修复要求');

  // 2. 键盘激活拟写修复要求（聚焦并发送 Enter 键）
  await dom(() => {
    const btn = document.querySelector('[data-testid="draft-repair-step-real-rev"]');
    btn.focus();
  });
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });

  const generatedDraft = await wait('生成修复草稿', () => read('prompt', 'value'));
  assert.match(generatedDraft, /^@开发工程师 /);
  assert.match(generatedDraft, /保存按钮在空输入时未禁用/);
  assert.match(generatedDraft, /vr-real-99（npm:test）/);
  assert.doesNotMatch(generatedDraft, /[@＠]项目经理|[@＠]审查员/);
  assert.equal(await dom(() => document.activeElement?.id), 'task-prompt');

  // 3. 输入框有非空草稿时点击拟写修复要求，应保留已有草稿，并可复制修复要求
  await dom(() => {
    const input = document.querySelector('[data-testid="prompt"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
    setter.call(input, '用户正在编辑的草稿');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('draft-repair-step-real-rev');
  const notice = await wait('保留草稿提示', () => read('workbench-notice'));
  assert.match(notice, /保留/);
  assert.equal(await read('prompt', 'value'), '用户正在编辑的草稿');

  await click('copy-repair-step-real-rev');
  assert.equal(await wait('复制修复要求状态', () => read('copy-repair-status-step-real-rev')), '已复制');
  assert.equal(clipboardWrites.length, 1);
  assert.match(clipboardWrites[0], /^@开发工程师 /);

  // 4. 旧记录缺失真实审查退回证据时不展示拟写修复要求
  await click('thread-' + missingEvidenceThreadId);
  await wait('旧记录重试入口', () => read('retry-step-old-rev'));
  assert.equal(await read('draft-repair-step-old-rev'), undefined);

  // 5. 原开发职位停用时禁用拟写修复要求并提示原因
  await click('thread-' + disabledDevThreadId);
  await wait('停用职位提示', () => read('draft-repair-disabled-step-dis-rev'));
  assert.equal(await read('draft-repair-step-dis-rev', 'disabled'), true);
  assert.equal(await read('copy-repair-step-dis-rev'), undefined);

  console.log('PASS review repair UI');
}

verify()
  .then(() => app.exit(0))
  .catch(err => {
    console.error(err);
    app.exit(1);
  });
