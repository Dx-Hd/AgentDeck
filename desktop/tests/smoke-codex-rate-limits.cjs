'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {setTimeout: delay} = require('node:timers/promises');
const {app, BrowserWindow, dialog} = require('electron');

const bundle = process.env.AGENTDECK_SMOKE_APP;
const profile = app.commandLine.getSwitchValue('user-data-dir');
if (!bundle || !profile || profile !== process.env.AGENTDECK_DATA_DIR ||
    !path.basename(path.dirname(profile)).startsWith('agentdeck-codex-rate-ui-') ||
    fs.existsSync(path.join(profile, 'workspace.sqlite'))) throw new Error('需要未使用的额度测试配置目录。');

const core = name => require(path.join(bundle, 'desktop/core', name));
const transport = core('rpc.cjs');
const requests = [];
transport.openRpc = ({binary, args, signal, cwd}) => {
  assert.equal(args[0], 'app-server');
  assert.equal(cwd, profile);
  const response = transport.deferred();
  const calls = [];
  const request = {binary, signal, response, closed:false};
  requests.push(request);
  return {
    async request(method, params) {
      calls.push(method);
      if (method === 'initialize') return {};
      assert.deepEqual(calls, ['initialize', 'initialized', 'account/rateLimits/read']);
      assert.equal(params, undefined);
      return response.promise;
    },
    notify(method) {calls.push(method);},
    async close() {request.closed = true;},
  };
};

const providers = core('providers.cjs');
const createProviders = providers.createProviders;
const initial = path.join(profile, 'first', 'codex.exe');
const next = path.join(profile, 'second', 'codex.exe');
providers.createProviders = store => {
  const selected = () => store.settings.get('tools')?.codex || initial;
  return {
    ...createProviders(store),
    findBinary: id => id === 'codex' ? selected() : null,
    async listModels({provider}) {return {provider, models:[]};},
    async probeTools() {
      return [
        {id:'codex', path:selected(), available:true},
        {id:'antigravity', path:'', available:false},
      ];
    },
  };
};
dialog.showOpenDialog = async () => ({canceled:false, filePaths:[next]});
app.on('browser-window-created', (_event, window) => {window.show = () => {};});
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
    if(reply.error) throw new Error(`页面操作 ${JSON.stringify(args)} 失败：${reply.error}`);
    return reply.value;
  };
  const read = (id, field) => dom((id, field) => document.querySelector('[data-testid="'+id+'"]')?.[field], id, field);
  const click = id => dom(id => document.querySelector('[data-testid="'+id+'"]').click(), id);
  const card = 'codex-rate-limits';
  const button = 'read-codex-rate-limits';
  const state = name => wait(name, () => dom((id, name) => document.querySelector('[data-testid="'+id+'"]')?.dataset.state === name, card, name));
  const data = usedPercent => ({rateLimitsByLimitId:{codex:{
    primary:{usedPercent, windowDurationMins:300, resetsAt:1900000000},
    secondary:{usedPercent:100, windowDurationMins:10080},
  }}});
  const open = async () => {
    await click('nav-tools');
    await state('idle');
    assert.equal(await read(button, 'textContent'), '读取额度');
  };
  const start = async (index, twice = false) => {
    await dom((id, twice) => {
      const button = document.querySelector('[data-testid="'+id+'"]');
      button.click();
      if (twice) button.click();
    }, button, twice);
    await state('loading');
    assert.equal(await read(button, 'disabled'), true);
    const request = await wait('IPC 额度请求', () => requests[index]);
    assert.equal(requests.length, index + 1);
    return request;
  };
  await wait('工具导航', () => read('nav-tools', 'tagName'));
  const [project, threadCount] = await dom(async () => {
    const snapshot = await window.agentDeck.snapshot();
    return [snapshot.project, snapshot.threads.length];
  });
  assert.equal(project, path.join(process.env.AGENTDECK_SAMPLE_ROOT, '示例商城'));
  assert.equal(threadCount, 0);
  await open();
  await delay(120);
  assert.equal(requests.length, 0);

  const first = await start(0, true);
  assert.equal(first.binary, initial);
  first.response.resolve(data(27));
  await state('ready');
  assert.match(await read(card, 'textContent'), /5 小时额度.*剩余 73%.*重置于.*7 天额度.*剩余 0%/);
  assert.deepEqual(await dom(() => [...document.querySelectorAll('[data-testid="codex-rate-limits"] time')].map(el => el.dateTime)),
    [new Date(1900000000 * 1000).toISOString()]);
  assert.equal(first.closed, true);
  assert.equal(await read(button, 'textContent'), '刷新额度');

  const failure = await start(1);
  failure.response.reject(new Error('Not logged in'));
  await state('login-required');
  assert.match(await read(card, 'textContent'), /打开登录/);
  const retry = await start(2);
  retry.response.resolve({rateLimits:{primary:{usedPercent:50}}});
  await state('ready');
  assert.match(await read(card, 'textContent'), /剩余 50%/);

  const outdated = await start(3);
  await click('nav-roles');
  await wait('离开工具卡后取消', () => outdated.signal.aborted);
  await open();
  const afterReopen = await dom(id => document.querySelector('[data-testid="'+id+'"]').textContent, card);
  outdated.response.resolve(data(1)); // Deliberately returns after leaving and reopening.
  await wait('迟到请求已清理', () => outdated.closed);
  await delay(80);
  await state('idle');
  assert.equal(await read(card, 'textContent'), afterReopen);

  const oldPath = await start(4);
  await click('binary-codex');
  await wait('更换 CLI 取消旧读取', () => oldPath.signal.aborted);
  await state('idle');
  assert.equal(oldPath.binary, initial);
  oldPath.response.resolve(data(2));
  await wait('旧 CLI 已清理', () => oldPath.closed);
  const newPath = await start(5);
  assert.equal(newPath.binary, next);
  newPath.response.resolve(data(19));
  await state('ready');
  assert.match(await read(card, 'textContent'), /剩余 81%/);

  const snapshot = () => dom(() => window.agentDeck.snapshot());
  const input = (id, value) => dom((id, value) => {
    const field = document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
    field.dispatchEvent(new Event(field.tagName === 'SELECT'?'change':'input', {bubbles:true}));
  }, id, value);
  await click('nav-automations');
  await wait('自动化规则编辑入口', () => read('automation-new', 'tagName'));
  await click('automation-new');
  await wait('规则编辑窗口', () => read('automation-editor', 'open'));
  assert.equal(await read('automation-codex-reserve-toggle', 'checked'), false);
  assert.equal(await read('automation-codex-reserve-percent', 'tagName'), undefined);
  await input('automation-name', '额度保留回归');
  await input('automation-text', '本轮应因额度保留跳过');
  await input('automation-type', 'interval');
  await wait('间隔输入框', () => read('automation-minutes', 'tagName'));
  await click('automation-codex-reserve-toggle');
  await wait('显示保留比例输入框', () => read('automation-codex-reserve-percent', 'tagName'));
  await input('automation-codex-reserve-percent', '100');
  await click('automation-save');
  const rule = await wait('保存带保留比例的规则', async () => (await snapshot()).automations.rules.find(item => item.name === '额度保留回归'));
  const detail = 'automation-codex-reserve-'+rule.id;
  assert.equal(await wait('详情显示保留值', () => read(detail, 'textContent')), '100%');
  assert.equal(rule.codexReservePercent, 100);
  assert.equal(requests.length, 6);
  const run = 'automation-run-'+rule.id;
  await click(run);
  const ruleRead = await wait('规则读取额度', () => requests[6]);
  assert.equal(ruleRead.binary, next);
  ruleRead.response.resolve({rateLimits:{primary:{usedPercent:12},secondary:{usedPercent:22}}});
  const skipped = await wait('规则实际运行历史', async () => (await snapshot()).automations.rules[0].history.find(entry => entry.state === 'skipped'));
  assert.equal(skipped.trigger, 'manual');
  assert.equal(skipped.runId, '');
  const history = 'automation-history-'+rule.id;
  assert.match(await wait('历史显示额度原因', async () => {
    const value = await read(history, 'textContent');
    return value?.includes('保留 100%') && value;
  }), /已跳过.*最低剩余额度 78%，保留 100%/);
  assert.equal((await snapshot()).threads.length, 0);

  await wait('规则可再次运行', async () => (await read(run, 'disabled')) === false);
  await click(run);
  const closingRule = await wait('再次读取额度', () => requests[7]);
  await open();
  const closing = await start(8);
  win.close();
  assert.equal(win.isDestroyed(), false);
  assert.equal(closing.signal.aborted, true);
  assert.equal(closingRule.signal.aborted, false);
  closing.response.resolve(data(3));
  await wait('收进托盘后清理工具读取', () => closing.closed);

  // Main still performs normal shutdown. Hold the final exit until the DB assertions finish.
  app.on('will-quit', event => event.preventDefault());
  app.quit();
  await wait('退出时取消自动化读取', () => closingRule.signal.aborted);
  closingRule.response.resolve(data(3));
  await wait('退出时清理自动化读取', () => closingRule.closed);
  const db = new DatabaseSync(path.join(profile, 'workspace.sqlite'), {readOnly:true});
  try {
    await wait('取消读取后的持久化跳过记录', () => {
      const [saved] = JSON.parse(db.prepare('SELECT body FROM settings WHERE key=?').get('automations.v1').body);
      if (saved.pending) return false;
      assert.equal(saved.enabled, true);
      assert.equal(saved.history.length, 2);
      assert.equal(saved.history[0].state, 'skipped');
      assert.match(saved.history[0].error, /读取已取消.*可重试/);
      assert.equal(saved.history[1].occurrence, skipped.occurrence);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM threads').get().total, 0);
      return true;
    });
  } finally {db.close();}
  console.log('PASS Codex quota card: idle with the default project, manual and duplicate clicks, loading, window labels and reset, login error and retry, stale navigation and CLI responses, window close.');
  console.log('PASS 自动化额度保留：编辑默认关闭、保存并显示 100%、立即运行后显示 78% 跳过、托盘继续确认、退出取消并写入可重试历史、持久化任务数为 0。');
}

verify().then(() => app.exit(0), error => {console.error(error.stack || error); app.exit(1);});
