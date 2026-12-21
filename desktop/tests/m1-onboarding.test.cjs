'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../core/store.cjs');
const { Engine } = require('../core/engine.cjs');

async function makeTemp(prefix) {
  const parent = await fsp.realpath(os.tmpdir());
  return fsp.mkdtemp(path.join(parent, prefix));
}

test('首次连接优先修复已安装的工具，区分检测、缺失、登录和握手错误', async () => {
  const {onboardingStep}=await import('../ui/cli-onboarding.mjs');
  const missing={id:'codex',path:'',available:false};
  const claude={id:'claude-code',external:true,path:'claude.exe',available:false,canLogin:true,detail:'Claude Code 尚未登录，请先在 CLI 中配置账号或网关。'};
  assert.equal(onboardingStep([]).state,'detecting');
  assert.deepEqual(onboardingStep([missing]),{id:'codex',state:'missing'});
  const step=onboardingStep([missing,claude]);
  assert.equal(step.id,'claude-code');
  assert.equal(step.state,'login');
  assert.equal(step.canLogin,true);
  assert.deepEqual(onboardingStep([missing,claude],'codex'),{id:'codex',state:'missing'});
  assert.equal(onboardingStep([{...claude,canLogin:false}]).canLogin,false);
  const installed={...missing,path:'codex.exe',detail:'未确认 Codex CLI 登录，请检查登录状态。'};
  assert.equal(onboardingStep([installed]).state,'login');
  assert.equal(onboardingStep([{...installed,detail:'Codex CLI 探测失败。等待程序响应超时。'}]).state,'configure');
  assert.equal(onboardingStep([{...installed,available:true}]).state,'ready');
});

test('Engine.adaptInitialRoles rebinds unavailable default roles on fresh single-CLI profiles without touching dual-CLI or customized profiles', async t => {
  const root = await makeTemp('agentdeck-m1-roles-');
  t.after(() => fsp.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));

  // 1. Single CLI available (only Codex ready, Antigravity missing): designer falls back to codex.
  {
    const store = new Store(path.join(root, 'single-codex.sqlite'));
    const engine = new Engine(store, {
      async probeTools() {
        return [
          { id: 'codex', path: 'C:\\codex.exe', available: true },
          { id: 'antigravity', path: '', available: false },
        ];
      },
    });
    try {
      engine.autoAdaptInitialRoles = true;
      await engine.refreshTools();
      assert.ok(store.roles.every(role => role.provider === 'codex'));
      assert.equal(store.settings.get('initialRolesAdaptedV1'), true);
    } finally {
      await engine.stop();
      store.close();
    }
  }

  // 2. Single CLI available (only Antigravity ready, Codex missing): manager/developer/reviewer fall back to antigravity.
  {
    const store = new Store(path.join(root, 'single-agy.sqlite'));
    const engine = new Engine(store, {
      async probeTools() {
        return [
          { id: 'codex', path: '', available: false },
          { id: 'antigravity', path: 'C:\\agy.exe', available: true },
        ];
      },
    });
    try {
      engine.autoAdaptInitialRoles = true;
      await engine.refreshTools();
      assert.ok(store.roles.every(role => role.provider === 'antigravity'));
    } finally {
      await engine.stop();
      store.close();
    }
  }

  // 3. No CLI available yet -> does not mark adapted; once a single CLI becomes available on later refresh, adapts cleanly.
  {
    const store = new Store(path.join(root, 'delayed-cli.sqlite'));
    let ready = false;
    const engine = new Engine(store, {
      async probeTools() {
        return [
          { id: 'codex', path: ready ? 'C:\\codex.exe' : '', available: ready },
          { id: 'antigravity', path: '', available: false },
        ];
      },
    });
    try {
      engine.autoAdaptInitialRoles = true;
      await engine.refreshTools();
      assert.equal(store.settings.has('initialRolesAdaptedV1'), false);
      assert.equal(store.roles.find(r => r.id === 'designer').provider, 'antigravity');

      ready = true;
      await engine.refreshTools();
      assert.equal(store.settings.get('initialRolesAdaptedV1'), true);
      assert.equal(store.roles.find(r => r.id === 'designer').provider, 'codex');
    } finally {
      await engine.stop();
      store.close();
    }
  }

  // 4. Both CLIs available -> preserves original multi-CLI default roles untouched.
  {
    const store = new Store(path.join(root, 'dual-cli.sqlite'));
    const engine = new Engine(store, {
      async probeTools() {
        return [
          { id: 'codex', path: 'C:\\codex.exe', available: true },
          { id: 'antigravity', path: 'C:\\agy.exe', available: true },
        ];
      },
    });
    try {
      engine.autoAdaptInitialRoles = true;
      await engine.refreshTools();
      assert.equal(store.roles.find(r => r.id === 'developer').provider, 'codex');
      assert.equal(store.roles.find(r => r.id === 'designer').provider, 'antigravity');
      assert.equal(store.settings.has('roles'), false);
      assert.equal(store.settings.get('initialRolesAdaptedV1'), true);
    } finally {
      await engine.stop();
      store.close();
    }
  }

  // 5. Existing threads -> never overwritten.
  {
    const store = new Store(path.join(root, 'existing-history.sqlite'));
    store.save({ id: 't1', title: '已有任务', project: root, createdAt: 1, updatedAt: 1, runs: [] });
    const engine = new Engine(store, {
      async probeTools() {
        return [
          { id: 'codex', path: 'C:\\codex.exe', available: true },
          { id: 'antigravity', path: '', available: false },
        ];
      },
    });
    try {
      engine.autoAdaptInitialRoles = true;
      await engine.refreshTools();
      assert.equal(store.roles.find(r => r.id === 'designer').provider, 'antigravity');
    } finally {
      await engine.stop();
      store.close();
    }
  }
});

test('toolMeterRemaining filters unused Antigravity third-party 0% pool while keeping explicit Claude/GPT bindings accurate', async () => {
  const { toolMeterRemaining, accountRemaining } = await import('../ui/studio/studio-view.mjs');
  const agyTool = { id: 'antigravity', path: 'C:\\agy.exe', available: true };
  const reading = {
    path: 'C:\\agy.exe',
    windows: [
      { group: 'Gemini Models', label: '5 小时', remainingPercent: 48.37, resetsAt: 50 },
      { group: 'Gemini Models', label: '每周', remainingPercent: 76.5, resetsAt: 50 },
      { group: 'Claude and GPT models', label: '5 小时', remainingPercent: 0, resetsAt: 50 },
    ],
  };

  assert.equal(accountRemaining(reading, 'C:\\agy.exe', 10000), 0);

  const defaultRoles = [
    { id: 'developer', provider: 'codex', model: '', enabled: true },
    { id: 'designer', provider: 'antigravity', model: '', enabled: true },
  ];
  assert.equal(toolMeterRemaining(agyTool, reading, defaultRoles, 10000), 48.37);

  const geminiRoles = [{ id: 'designer', provider: 'antigravity', model: 'gemini-3-pro', enabled: true }];
  assert.equal(toolMeterRemaining(agyTool, reading, geminiRoles, 10000), 48.37);

  const claudeRoles = [{ id: 'designer', provider: 'antigravity', model: 'claude-sonnet-4', enabled: true }];
  assert.equal(toolMeterRemaining(agyTool, reading, claudeRoles, 10000), 0);

  const disabledClaude = [
    { id: 'designer', provider: 'antigravity', model: 'gemini-3-pro', enabled: true },
    { id: 'extra', provider: 'antigravity', model: 'claude-sonnet-4', enabled: false },
  ];
  assert.equal(toolMeterRemaining(agyTool, reading, disabledClaude, 10000), 48.37);

  assert.equal(toolMeterRemaining(agyTool, reading, defaultRoles, 60000), null);
});
