'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {app, BrowserWindow, dialog} = require('electron');

const bundle = process.env.AGENTDECK_SMOKE_APP;
const profile = path.resolve(app.commandLine.getSwitchValue('user-data-dir') || '.');
const root = path.dirname(profile);
const reopened = app.commandLine.hasSwitch('agentdeck-connection-checks-reopened');
const database = path.join(profile, 'workspace.sqlite');
if (!bundle || profile !== process.env.AGENTDECK_DATA_DIR ||
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !/^agentdeck-connection-checks-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile) !== 'profile' ||
    fs.existsSync(database) !== reopened) {
  console.error('隔离测试目录与启动阶段不匹配。');
  app.exit(1);
  return;
}

const core = name => require(path.join(bundle, 'desktop/core', name));
const {Store} = core('store.cjs');
const {antigravityFailure} = core('antigravity-provider.cjs');
const agyFirst = path.join(profile, 'first', 'agy.exe');
const agySecond = path.join(profile, 'second', 'agy.exe');
const codexPath = path.join(profile, 'codex', 'codex.exe');

if (!reopened) {
  fs.mkdirSync(profile, {recursive: true});
  const seed = new Store(database);
  try {
    const quotaDetectedAt = Date.now() - 3 * 3600 * 1000;
    const rawQuota = '⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 2h.';
    seed.save({
      id: 'seed-antigravity-quota',
      title: '额度受限记录',
      project: profile,
      createdAt: quotaDetectedAt - 2000,
      updatedAt: quotaDetectedAt + 1000,
      runs: [{
        id: 'seed-run-1',
        state: 'failed',
        createdAt: quotaDetectedAt - 1000,
        steps: [
          {
            id: 'seed-step-quota',
            roleId: 'developer',
            roleName: '开发工程师',
            provider: 'antigravity',
            model: 'claude-sonnet',
            confirmedModel: 'claude-sonnet',
            effort: 'low',
            role: {id: 'developer', provider: 'antigravity', model: 'claude-sonnet', effort: 'low'},
            state: 'failed',
            finishedAt: quotaDetectedAt,
            error: antigravityFailure(rawQuota),
            rawOutput: rawQuota,
            failure: {kind: 'quota', recoverableKind: 'quota'},
          },
          {
            id: 'seed-step-empty',
            roleId: 'developer',
            roleName: '开发工程师',
            provider: 'antigravity',
            model: 'gemini-pro',
            role: {id: 'developer', provider: 'antigravity', model: 'gemini-pro', effort: 'low'},
            state: 'failed',
            finishedAt: quotaDetectedAt + 1000,
            error: 'Antigravity 已结束，但未返回文本答复。',
            rawOutput: '',
            failure: {kind: 'empty', recoverableKind: 'empty'},
          },
        ],
      }],
    });
    seed.set('connectionChecks', {
      codex: {
        provider: 'codex',
        requestedModel: 'gpt-legacy',
        requestedEffort: 'low',
        model: 'gpt-legacy',
        effort: 'low',
        binary: codexPath,
        status: 'passed',
        startedAt: Date.now() - 5000,
        finishedAt: Date.now() - 4000,
        durationMs: 1000,
        title: '模型回复正常',
        hint: '旧版单条记录',
      },
    });
  } finally {
    seed.close();
  }
}

const runStepCalls = [];
const providers = core('providers.cjs');
const createProviders = providers.createProviders;
providers.createProviders = store => {
  const agyPath = () => store.settings.get('tools')?.antigravity || agyFirst;
  const adapters = createProviders(store);
  return {
    ...adapters,
    findBinary: id => id === 'antigravity' ? agyPath() : id === 'codex' ? codexPath : null,
    async probeTools() {
      return [
        {id: 'antigravity', path: agyPath(), available: true},
        {id: 'codex', path: codexPath, available: true},
      ];
    },
    async listModels({provider}) {
      if (provider === 'antigravity') {
        return {
          defaultModel: 'gemini-pro',
          defaultEffort: 'low',
          models: [
            {id: 'gemini-pro', label: 'Gemini Pro', efforts: ['low', 'high']},
            {id: 'claude-sonnet', label: 'Claude Sonnet', efforts: ['low', 'high']},
            {id: 'gemini-4-neon', label: 'Gemini 4 Neon', efforts: ['low', 'medium']},
            {id: 'legacy-unknown', label: 'Legacy Unknown', efforts: ['low']},
          ],
        };
      }
      return {
        defaultModel: 'gpt-legacy',
        defaultEffort: 'low',
        models: [{id: 'gpt-legacy', label: 'GPT Legacy', efforts: ['low']}],
      };
    },
    async runStep(call) {
      runStepCalls.push({provider: call.role.provider, model: call.role.model, effort: call.role.effort});
      if (call.role.model === 'gemini-pro' && call.role.effort === 'high') {
        throw new Error('User location is not supported');
      }
      if (call.role.model === 'claude-sonnet' && call.role.effort === 'high') {
        throw Object.assign(new Error('Antigravity 当前会话中模型 claude-sonnet 不可用。'), {
          modelSelectionFailure: {
            category: 'model-not-in-catalog',
            requestedModel: 'claude-sonnet',
            confirmedModel: 'gemini-pro',
            catalogReturned: true,
            catalogCount: 2,
          },
        });
      }
      if (!reopened && call.role.model === 'claude-sonnet') {
        throw new Error('429 RESOURCE_EXHAUSTED');
      }
      if (call.role.model === 'gemini-4-neon' && call.role.effort === 'low') {
        throw Object.assign(new Error('Antigravity 当前会话未返回可选模型目录，且未确认当前模型，请求的模型 gemini-4-neon 不可用。'), {
          modelSelectionFailure: {
            category: 'session-model-unconfirmed',
            requestedModel: 'gemini-4-neon',
            confirmedModel: '',
            catalogReturned: false,
            catalogCount: 0,
          },
        });
      }
      if (call.role.model === 'gemini-4-neon' && call.role.effort === 'medium') {
        throw Object.assign(new Error('Antigravity 模型 gemini-4-neon 的推理档位目录为空且未确认当前档位，不支持切换为 medium。'), {
          modelSelectionFailure: {
            category: 'effort-unconfirmed',
            requestedModel: 'gemini-4-neon',
            confirmedModel: 'gemini-4-neon',
            requestedEffort: 'medium',
            confirmedEffort: '',
            effortCatalogReturned: false,
            effortCatalogCount: 0,
          },
        });
      }
      if (call.role.model === 'legacy-unknown') {
        throw new Error('Unknown model selected');
      }
      const marker = call.prompt.match(/AGENTDECK_CONNECTION_OK_[a-f0-9]+/)[0];
      return {text: marker, model: call.role.model || 'gemini-pro', effort: call.role.effort || 'low'};
    },
  };
};

dialog.showOpenDialog = async () => ({canceled: false, filePaths: [agySecond]});
app.on('browser-window-created', (_event, window) => { window.show = () => {}; });
require(path.join(bundle, 'desktop/main.cjs'));

async function wait(label, read) {
  const end = Date.now() + 6000;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await delay(25);
  }
  throw new Error('等待失败：' + label);
}

async function verify() {
  await app.whenReady();
  const win = await wait('主窗口', () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/compiled/index.html')));
  const dom = async (func, ...args) => {
    const reply = await win.webContents.executeJavaScript(`(async()=>{
      try {return {value:await (${func})(...${JSON.stringify(args)})};}
      catch(error) {return {error:String(error.stack || error)};}
    })()`, true);
    if (reply.error) throw new Error(`页面操作 ${JSON.stringify(args)} 失败：${reply.error}`);
    return reply.value;
  };
  const read = (id, field) => dom((id, field) => document.querySelector('[data-testid="'+id+'"]')?.[field], id, field);
  const click = id => dom(id => document.querySelector('[data-testid="'+id+'"]').click(), id);
  const select = (id, value) => dom((id, value) => {
    const field = document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
    field.dispatchEvent(new Event('change', {bubbles: true}));
  }, id, value);
  const statusText = provider => dom(p => document.querySelector(`[data-testid="connection-${p}"] .connection-state`)?.textContent, provider);
  const resultText = provider => read('check-result-' + provider, 'textContent');

  await wait('工具导航', () => read('nav-tools', 'tagName'));
  await click('nav-tools');
  await wait('Antigravity 模型目录就绪', () => dom(() => {
    const options = [...document.querySelectorAll('[data-testid="check-model-antigravity"] option')];
    return options.some(opt => opt.value === 'gemini-pro') && options.some(opt => opt.value === 'claude-sonnet');
  }));
  const appVersion = JSON.parse(fs.readFileSync(path.join(bundle, 'package.json'), 'utf8')).version;
  const exePath = app.getPath('exe');
  assert.equal(await dom(() => document.querySelector('.connection-version')?.textContent), `AgentDeck ${appVersion} · Windows`);
  assert.notEqual(exePath, profile);
  assert.equal(await dom(() => document.querySelector('[data-testid="workbench-exe-path-details"] .connection-data-label')?.textContent), '客户端程序位置');
  assert.equal(await read('workbench-exe-path', 'textContent'), exePath);
  await dom(() => document.querySelector('[data-testid="workbench-exe-path-details"] summary').click());
  assert.equal(await read('workbench-exe-path-details', 'open'), true);
  assert.equal(await read('workbench-exe-path-full', 'textContent'), exePath);
  await dom(() => document.querySelector('[data-testid="workbench-exe-path-details"] summary').click());
  assert.equal(await dom(() => document.querySelector('[data-testid="workbench-data-dir-details"] .connection-data-label')?.textContent), '工作台数据目录');
  assert.equal(await read('workbench-data-dir', 'textContent'), profile);
  await dom(() => document.querySelector('[data-testid="workbench-data-dir-details"] summary').click());
  assert.equal(await read('workbench-data-dir-details', 'open'), true);
  assert.equal(await read('workbench-data-dir-full', 'textContent'), profile);
  await dom(() => document.querySelector('[data-testid="workbench-data-dir-details"] summary').click());

  if (!reopened) {
    await wait('Antigravity 额度信息区就绪', async () => (await dom(() => document.querySelector('[data-testid="antigravity-quota-status"]')?.dataset.state)) === 'estimate-elapsed');
    assert.match(await read('antigravity-quota-model', 'textContent'), /Claude Sonnet/);
    assert.ok(await dom(() => Boolean(document.querySelector('[data-testid="antigravity-quota-detected-at"]')?.dateTime)));
    assert.ok(await dom(() => Boolean(document.querySelector('[data-testid="antigravity-quota-reset-at"]')?.dateTime)));
    assert.match(await read('antigravity-quota-note', 'textContent'), /已过原回执的预计恢复时间/);

    assert.equal(await statusText('codex'), '上次实测成功');

    await select('check-model-antigravity', 'gemini-pro');
    await select('check-effort-antigravity', 'low');
    assert.equal(await statusText('antigravity'), '当前选择未实测');
    await click('check-antigravity');
    await wait('Gemini low 通过', async () => (await statusText('antigravity')) === '上次实测成功');
    assert.equal(runStepCalls.length, 1);

    await select('check-effort-antigravity', 'high');
    assert.equal(await statusText('antigravity'), '当前选择未实测');
    assert.equal(runStepCalls.length, 1);
    await click('check-antigravity');
    await wait('Gemini high 失败', async () => (await statusText('antigravity')) === '上次实测失败');
    assert.match(await resultText('antigravity'), /User location is not supported/);
    assert.equal(runStepCalls.length, 2);

    await select('check-model-antigravity', 'claude-sonnet');
    await select('check-effort-antigravity', 'low');
    assert.equal(await statusText('antigravity'), '当前选择未实测');
    assert.equal(runStepCalls.length, 2);
    await click('check-antigravity');
    await wait('Claude low 失败', async () => (await statusText('antigravity')) === '上次实测失败');
    assert.match(await resultText('antigravity'), /429 RESOURCE_EXHAUSTED/);
    assert.equal(runStepCalls.length, 3);

    // Switching back reads stored history without issuing new requests.
    await select('check-model-antigravity', 'gemini-pro');
    await select('check-effort-antigravity', 'low');
    assert.equal(await statusText('antigravity'), '上次实测成功');
    assert.equal((await resultText('antigravity')).includes('429 RESOURCE_EXHAUSTED'), false);
    await select('check-effort-antigravity', 'high');
    assert.equal(await statusText('antigravity'), '上次实测失败');
    assert.match(await resultText('antigravity'), /User location is not supported/);
    await select('check-model-antigravity', 'claude-sonnet');
    await select('check-effort-antigravity', 'low');
    assert.equal(await statusText('antigravity'), '上次实测失败');
    assert.match(await resultText('antigravity'), /429 RESOURCE_EXHAUSTED/);
    assert.equal(runStepCalls.length, 3);

    // Model connection failures: catalog missing, explicit unsupported, effort unconfirmed, and legacy error.
    await select('check-model-antigravity', 'gemini-4-neon');
    await select('check-effort-antigravity', 'low');
    await click('check-antigravity');
    await wait('目录缺失失败', async () => (await read('check-failure-reason-antigravity', 'textContent')) === '目录缺失');
    assert.equal(await dom(() => document.querySelector('[data-testid="check-failure-reason-antigravity"]')?.dataset.tone), 'warning');
    assert.match(await resultText('antigravity'), /会话尚未确认模型/);
    assert.match(await resultText('antigravity'), /gemini-4-neon/);

    await select('check-effort-antigravity', 'medium');
    await click('check-antigravity');
    await wait('档位未确认失败', async () => (await read('check-failure-reason-antigravity', 'textContent')) === '档位未确认');
    assert.equal(await dom(() => document.querySelector('[data-testid="check-failure-reason-antigravity"]')?.dataset.tone), 'warning');
    assert.match(await resultText('antigravity'), /模型已确认，档位未回报/);

    await select('check-model-antigravity', 'claude-sonnet');
    await select('check-effort-antigravity', 'high');
    await click('check-antigravity');
    await wait('明确不支持失败', async () => (await read('check-failure-reason-antigravity', 'textContent')) === '目录不支持');
    assert.equal(await dom(() => document.querySelector('[data-testid="check-failure-reason-antigravity"]')?.dataset.tone), 'danger');
    assert.match(await resultText('antigravity'), /所选模型不在当前目录中/);

    await select('check-model-antigravity', 'legacy-unknown');
    await select('check-effort-antigravity', 'low');
    await click('check-antigravity');
    await wait('旧版模型错误', async () => (await resultText('antigravity'))?.includes('当前模型不可用'));
    assert.equal(await read('check-failure-reason-antigravity', 'textContent'), undefined);
    assert.match(await resultText('antigravity'), /刷新本机模型目录，选择账号实际可用的模型后再试/);

    // Restore claude-sonnet + low as latest before reopen phase.
    await select('check-model-antigravity', 'claude-sonnet');
    await select('check-effort-antigravity', 'low');
    assert.equal(await statusText('antigravity'), '上次实测失败');
    assert.match(await resultText('antigravity'), /429 RESOURCE_EXHAUSTED/);
    assert.equal(runStepCalls.length, 7);
  } else {
    assert.equal(await statusText('codex'), '上次实测成功');
    assert.equal(await statusText('antigravity'), '上次实测失败');
    assert.match(await resultText('antigravity'), /Unknown model selected/);

    await select('check-model-antigravity', 'gemini-pro');
    await select('check-effort-antigravity', 'low');
    assert.equal(await statusText('antigravity'), '上次实测成功');
    await select('check-effort-antigravity', 'high');
    assert.equal(await statusText('antigravity'), '上次实测失败');
    assert.match(await resultText('antigravity'), /User location is not supported/);
    assert.equal(runStepCalls.length, 0);

    // Same-model connection retest passes and updates the Antigravity quota status card.
    await select('check-model-antigravity', 'claude-sonnet');
    await select('check-effort-antigravity', 'low');
    await click('check-antigravity');
    await wait('Claude low 复测通过', async () => (await statusText('antigravity')) === '上次实测成功');
    await wait('额度信息区更新为同模型已复测通过', async () => (await dom(() => document.querySelector('[data-testid="antigravity-quota-status"]')?.dataset.state)) === 'retested');
    assert.ok(await dom(() => Boolean(document.querySelector('[data-testid="antigravity-quota-retested-at"]')?.dateTime)));
    assert.equal(runStepCalls.length, 1);

    await click('binary-antigravity');
    await wait('更换 CLI 后历史失效', async () => (await statusText('antigravity')) === '当前选择未实测');
    await wait('CLI 变更后恢复为已保存步骤的估计已过状态', async () => (await dom(() => document.querySelector('[data-testid="antigravity-quota-status"]')?.dataset.state)) === 'estimate-elapsed');
    const snap = await dom(() => window.agentDeck.snapshot());
    assert.equal(snap.connectionChecks.antigravity, undefined);
    assert.equal(snap.connectionChecks.codex.status, 'passed');
    assert.equal(runStepCalls.length, 1);
  }

  app.quit();
  console.log('PASS connection checks UI:', reopened ? 'reopened & invalidation' : 'per-model & per-effort history');
}

verify().then(() => app.exit(0), error => { console.error(error.stack || error); app.exit(1); });
