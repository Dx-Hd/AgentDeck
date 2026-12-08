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
const genericReason = reserve => `无法确认 Codex 剩余额度（保留 ${reserve}%），可重试。`;
const legacyId = 'legacy-quota-rule';
const legacy = {occurrence:'manual:legacy-quota', state:'skipped', trigger:'manual', error:genericReason(60), runId:'', threadId:''};
const modelCalls = [];
const releaseModel = transport.deferred();
const releaseSummaryRun = transport.deferred();
let smokeStore;
let nextAutomationRead;
providers.createProviders = store => {
  smokeStore = store;
  const selected = () => store.settings.get('tools')?.codex || initial;
  const adapters = createProviders(store);
  const project = core('workspace.cjs').ensureSample(process.env.AGENTDECK_SAMPLE_ROOT, path.join(bundle, 'desktop/sample'));
  const at = Date.now();
  store.set('automations.v1', [{id:legacyId, project, name:'旧版额度记录', text:'检查额度。', roleId:'developer',
    schedule:{type:'manual'}, enabled:false, createdAt:at, updatedAt:at, history:[{...legacy, at}]}]);
  return {
    ...adapters,
    readCodexRateLimits(options) {
      if (options.reservePercent === undefined || !nextAutomationRead) return adapters.readCodexRateLimits(options);
      const read = nextAutomationRead;
      nextAutomationRead = undefined;
      return read();
    },
    findBinary: id => id === 'codex' ? selected() : null,
    async runStep({role, project}) {
      modelCalls.push({role:role.id, project});
      assert.ok(modelCalls.length <= 2);
      await (modelCalls.length === 1 ? releaseModel : releaseSummaryRun).promise;
      return {text:'自动化职位已完成'};
    },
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
let summaryFile = path.join(profile, 'quota-summary.md');
dialog.showSaveDialog = async () => ({canceled:false, filePath:summaryFile});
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
  const ruleHistory = async id => (await snapshot()).automations.rules.find(item => item.id === id)?.history[0];
  const historyReason = (ruleId, expected) => dom((id, expected) => [...document.querySelectorAll(`[data-testid="${id}"] li p`)]
    .some(paragraph => paragraph.innerText === expected), 'automation-history-'+ruleId, expected);
  const firstReset = Math.floor(Date.now()/1000)+3600;
  const secondReset = firstReset+86400;
  const formatReset = new Intl.DateTimeFormat('zh-CN', {
    year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false,
  });
  const reset = seconds => `，检查时账户报告重置于 ${formatReset.format(seconds*1000)}（本机时间）`;
  const reason = (remaining, reserve, details) => `Codex 最低剩余额度 ${remaining}%，保留 ${reserve}%，本次已跳过。${details}。`;
  const cases = [
    [{primary:{usedPercent:22,windowDurationMins:300,resetsAt:firstReset}}, reason(78,100,`主窗口（5 小时）剩余 78%${reset(firstReset)}`)],
    [{secondary:{usedPercent:30,windowDurationMins:10080}}, reason(70,100,'次窗口（7 天）剩余 70%')],
    [{primary:{usedPercent:40,windowDurationMins:300,resetsAt:firstReset},secondary:{usedPercent:45,windowDurationMins:10080,resetsAt:secondReset}},
      reason(55,100,`主窗口（5 小时）剩余 60%${reset(firstReset)}。次窗口（7 天）剩余 55%${reset(secondReset)}`)],
    [{primary:{usedPercent:18,resetsAt:1}}, reason(82,100,'主窗口剩余 82%')],
  ];
  const initialSkips = [];
  const recordInitialSkip = async expected => {
    const entry = await wait('规则保存本次跳过原因', async () => {
      const current = await ruleHistory(rule.id);
      return current?.state === 'skipped' && current.occurrence !== initialSkips.at(-1)?.occurrence && current;
    });
    assert.deepEqual([entry.trigger,entry.runId,entry.error], ['manual','',expected]);
    await wait('规则历史显示本次说明', () => historyReason(rule.id, expected));
    initialSkips.push(entry);
  };
  for (const [rateLimits, expected] of cases) {
    await wait('规则可运行', async () => (await read(run, 'disabled')) === false);
    const index = requests.length;
    await click(run);
    const ruleRead = await wait('规则读取额度', () => requests[index]);
    assert.equal(ruleRead.binary, next);
    ruleRead.response.resolve({rateLimits});
    await recordInitialSkip(expected);
  }
  const failureCases = [
    ['login-required', '读取额度需要登录 ChatGPT 账户。请在「工具」中打开 Codex 登录后重试。'],
    ['timeout', '读取 Codex 额度超时。请稍后重试。'],
    ['unsupported', '当前 Codex CLI 不支持读取额度。请更新或选择新版 CLI 后重试。'],
    ['unavailable', '当前自动化无法使用所选 Codex CLI。请在「工具」中重新检测或选择 CLI 后重试。'],
    ['invalid', 'Codex 未返回有效的额度数据。请在「工具」中重新读取额度后重试。'],
    ['failed', 'Codex 额度读取失败。请在「工具」中检查 Codex CLI 是否可用后重试。'],
    ['unknown-status', ''],
    [null, ''],
  ];
  const raw = 'Not logged in: private@example.test';
  for (const [status, explanation] of failureCases) {
    await wait('失败后规则可再次运行', async () => (await read(run, 'disabled')) === false);
    nextAutomationRead = () => {
      if (status === null) throw new Error(raw);
      return {status, error:raw, account:raw};
    };
    await click(run);
    await recordInitialSkip(explanation ? `无法确认 Codex 剩余额度（保留 100%）。${explanation}` : genericReason(100));
  }
  assert.equal(nextAutomationRead, undefined);
  assert.equal(modelCalls.length, 0);
  assert.equal((await snapshot()).threads.length, 0);
  await click('automation-rule-'+legacyId);
  await wait('规则历史保留旧记录的通用说明', () => historyReason(legacyId, legacy.error));

  win.showInactive();
  await wait('实际 Electron 窗口可见', () => win.isVisible());
  const saveRule = async (name, prompt, reserve = true) => {
    await click('automation-new');
    await wait('新规则编辑窗口', () => read('automation-editor', 'open'));
    await input('automation-name', name);
    await input('automation-text', prompt);
    await input('automation-role', 'developer');
    if (reserve) {
      await click('automation-codex-reserve-toggle');
      await wait('新规则保留输入', () => read('automation-codex-reserve-percent', 'tagName'));
      await input('automation-codex-reserve-percent', '60');
    }
    await click('automation-save');
    const saved = await wait(name, async () => (await snapshot()).automations.rules.find(item => item.name === name));
    await wait('规则详情已就绪', () => read('automation-run-'+saved.id, 'tagName'));
    return saved;
  };
  const blockerIndex = requests.length;
  const blocker = await saveRule('占用项目槽位', '保持第一个规则的职位运行。');
  await click('automation-run-'+blocker.id);
  const blockerRead = await wait('第一条规则预约额度', () => requests[blockerIndex]);
  assert.equal(blockerRead.binary, next);
  blockerRead.response.resolve({rateLimits:{primary:{usedPercent:20}}});
  await wait('第一条规则已派职位', () => modelCalls.length === 1);
  assert.deepEqual(modelCalls, [{role:'developer', project}]);
  const originalPrompt = '保留此规则的原任务输入。';
  const waiting = await saveRule('排队额度复查', originalPrompt);
  await click('automation-run-'+waiting.id);
  const queuedRead = await wait('第二条规则预约额度', () => requests[blockerIndex+1]);
  assert.equal(queuedRead.binary, next);
  queuedRead.response.resolve({rateLimits:{secondary:{usedPercent:20,windowDurationMins:10080,resetsAt:firstReset}}});
  const queued = await wait('第二条规则已有等待中的对话', async () => {
    const entry = await ruleHistory(waiting.id);
    return entry?.state === 'queued' && entry;
  });
  assert.equal(requests.length, blockerIndex+2);
  assert.equal(modelCalls.length, 1);
  const waitingLabel = '已派出，等待同项目执行结束';
  const waitingHistory = 'automation-history-'+waiting.id;
  await wait('规则历史说明等待原因', async () => (await read(waitingHistory, 'textContent'))?.includes(waitingLabel));
  const failureRule = await saveRule('排队后额度读取失败', '复查失败时跳过。');
  await click('automation-run-'+failureRule.id);
  const failureInitial = await wait('失败用例的预约额度', () => requests[blockerIndex+2]);
  failureInitial.response.resolve({rateLimits:{primary:{usedPercent:20}}});
  const queuedFailure = await wait('失败用例已排队', async () => {
    const entry = await ruleHistory(failureRule.id);
    return entry?.state === 'queued' && entry.waitingForProject && entry;
  });
  const summaryRule = await saveRule('摘要排队回归', '项目空闲后开始执行。', false);
  const ordinaryRuns = [
    {id:'ordinary-false', name:'普通排队标记为假', details:{waitingForProject:false}},
    {id:'ordinary-missing', name:'普通排队无标记', details:{}},
  ];
  const at = Date.now();
  smokeStore.save({id:'ordinary-queues', title:'普通排队记录', project, createdAt:at, updatedAt:at,
    runs:ordinaryRuns.map(({id,name,details}) => ({id, createdAt:at, state:'queued', steps:[], ...details,
      source:{kind:'automation', id, name, occurrence:'manual:'+id}}))});
  await click('automation-run-'+summaryRule.id);
  const queuedSummary = await wait('摘要规则因占用项目槽位而排队', async () => {
    const entry = await ruleHistory(summaryRule.id);
    return entry?.state === 'queued' && entry.waitingForProject === true && entry;
  });
  await click('automation-overview-tab');
  const queuedState = 'overview-state-'+queued.runId;
  await wait('总览说明等待原因', async () => (await read(queuedState, 'textContent')) === waitingLabel);
  await click('automation-entry-task-'+queued.runId);
  await wait('等待时可以打开本轮任务', () => read('run-'+queued.runId, 'tagName'));
  await click('return-automation-overview');
  await wait('返回本轮总览记录', async () => (await read(queuedState, 'textContent')) === waitingLabel);
  await input('automation-overview-range', 'day');
  await input('automation-overview-project', project);
  await click('automation-overview-running');
  async function checkQueueSummary(filename, total, expected) {
    const count = await wait('总览匹配数更新', () => dom(total => {
      const filter = document.querySelector('[data-testid="automation-overview-running"]');
      const value = Number(filter?.querySelector('span')?.textContent);
      return filter?.getAttribute('aria-pressed') === 'true' && value === total && value;
    }, total));
    summaryFile = path.join(profile, filename);
    await click('automation-overview-save-summary');
    await wait('保存本阶段运行摘要', async () => fs.existsSync(summaryFile) &&
      (await read('automation-overview-summary-status', 'textContent')) === '运行摘要已保存。');
    const summary = fs.readFileSync(summaryFile, 'utf8');
    const countLine = summary.match(/^- 匹配记录 · .+$/m)?.[0];
    assert.equal(countLine, '- 匹配记录 · '+count+' 条');
    assert.equal([...summary.matchAll(/^## /gm)].length, count);
    const rows = new Map([...summary.matchAll(/^## (.+)\r?\n\r?\n- 项目 · .*\r?\n(- 结果 · .+)$/gm)]
      .map(([,name,line]) => [name,line]));
    for (const [name,result] of [[summaryRule.name,expected], ...ordinaryRuns.map(({name}) => [name,'执行中 · 等待中'])]) {
      const line = rows.get(name);
      assert.equal(line, '- 结果 · '+result);
      console.log(`PASS ${filename} · ${countLine} · ## ${name} · ${line}`);
    }
  }
  await wait('总览展示同项目排队和两条普通排队', async () =>
    (await read('overview-state-'+queuedSummary.runId, 'textContent')) === waitingLabel &&
    (await Promise.all(ordinaryRuns.map(({id}) => read('overview-state-'+id, 'textContent')))).every(label => label === '等待执行'));
  await checkQueueSummary('排队时.md', 6, waitingLabel);
  await click('automation-overview-all');
  releaseModel.resolve();
  const recheck = await wait('项目槽位释放后重新读取额度', () => requests[blockerIndex+3]);
  assert.equal(recheck.binary, next);
  await wait('总览推送清除同项目等待说明', async () => (await read(queuedState, 'textContent')) === '等待执行');
  recheck.response.resolve({rateLimits:{primary:{usedPercent:5,windowDurationMins:300},
    secondary:{usedPercent:40,windowDurationMins:10080,resetsAt:secondReset}}});
  const queuedReason = reason(60,60,`次窗口（7 天）剩余 60%${reset(secondReset)}`);
  await wait('总览推送显示已跳过', async () => (await read(queuedState, 'textContent')) === '已跳过');
  const failedRecheck = await wait('第二条排队规则复查额度', () => requests[blockerIndex+4]);
  failedRecheck.response.reject(new Error('Service unavailable: private@example.test'));
  const failureReason = '无法确认 Codex 剩余额度（保留 60%）。Codex 额度读取失败。请在「工具」中检查 Codex CLI 是否可用后重试。';
  await wait('总览推送显示复查失败已跳过', async () => (await read('overview-state-'+queuedFailure.runId, 'textContent')) === '已跳过');
  await wait('摘要规则已开始执行', async () => modelCalls.length === 2 && (await ruleHistory(summaryRule.id))?.state === 'running');
  await click('automation-overview-running');
  await checkQueueSummary('开始执行后.md', 3, '执行中');
  releaseSummaryRun.resolve();
  await wait('摘要规则已完成', async () => (await ruleHistory(summaryRule.id))?.state === 'completed');
  await click('automation-overview-all');
  await wait('恢复全部状态后可查看跳过记录', () => read('automation-entry-rule-'+queuedFailure.runId, 'tagName'));
  await click('automation-entry-rule-'+queuedFailure.runId);
  await wait('规则历史显示复查失败说明', () => historyReason(failureRule.id, failureReason));
  const afterFailure = await ruleHistory(failureRule.id);
  assert.deepEqual([afterFailure.state, afterFailure.error, afterFailure.runId], ['skipped',failureReason,queuedFailure.runId]);
  await click('automation-overview-tab');
  await wait('可查看触线跳过的规则', () => read('automation-entry-rule-'+queued.runId, 'tagName'));
  await click('automation-entry-rule-'+queued.runId);
  assert.match(await wait('规则历史显示排队后的跳过原因', async () => {
    const value = await read(waitingHistory, 'textContent');
    return value?.includes(queuedReason) && value;
  }), /已跳过/);
  const afterQueue = await ruleHistory(waiting.id);
  assert.deepEqual([afterQueue.state, afterQueue.error, afterQueue.threadId, afterQueue.runId],
    ['skipped', queuedReason, queued.threadId, queued.runId]);
  assert.equal((await ruleHistory(blocker.id)).state, 'completed');
  assert.equal(modelCalls.length, 2);

  await click('automation-overview-tab');
  await wait('运行总览筛选器', () => read('automation-overview-project', 'tagName'));
  await input('automation-overview-range', 'day');
  await wait('可筛选本次运行的项目', () => dom(project => Array.from(document.querySelector('[data-testid="automation-overview-project"]').options)
    .some(option => option.value === project), project));
  await input('automation-overview-project', project);
  await click('automation-overview-skipped');
  const skips = [...initialSkips, afterQueue, afterFailure, legacy];
  const overviewId = entry => entry.runId || `${entry === legacy ? legacyId : rule.id}/${entry.occurrence}`;
  const readOverviewReason = entry => dom(id => Array.from(document.querySelectorAll('.overview-list > li'))
    .find(row => row.dataset.testid === id)?.querySelector('.overview-error')?.innerText, 'automation-entry-'+overviewId(entry));
  for (const entry of skips) {
    assert.equal(await wait('筛选后回看本次记录', () => readOverviewReason(entry)), entry.error);
  }
  summaryFile = path.join(profile, 'quota-summary.md');
  await click('automation-overview-save-summary');
  await wait('运行摘要保存成功', async () => (await read('automation-overview-summary-status','textContent')) === '运行摘要已保存。');
  const summary = fs.readFileSync(summaryFile,'utf8').replace(/\\([^\r\n])/g,'$1');
  for (const entry of skips) assert.ok(summary.includes(entry.error), entry.error);
  await click('automation-entry-rule-'+overviewId(afterQueue));
  await wait('总览返回规则重新显示原说明', async () => (await read(waitingHistory,'textContent'))?.includes(queuedReason));
  assert.deepEqual([requests.length, modelCalls.length, (await snapshot()).threads.length], [blockerIndex+5,2,5]);

  await click('automation-open-'+queued.runId);
  const queuedRun = 'run-'+queued.runId;
  assert.match(await wait('原任务对话显示同一原因', async () => {
    const value = await read(queuedRun, 'textContent');
    return value?.includes(queuedReason) && value;
  }), /已跳过/);
  await click('nav-automations');
  await wait('主导航恢复运行总览页签', async () => (await read('automation-overview-tab', 'ariaSelected')) === 'true');
  await click('automation-rules-tab');
  await wait('返回规则列表', () => read('automation-rule-'+waiting.id, 'tagName'));
  await click('automation-rule-'+waiting.id);
  await click('automation-edit-'+waiting.id);
  await wait('重新打开原规则编辑窗口', () => read('automation-editor', 'open'));
  assert.equal(await read('automation-text', 'value'), originalPrompt);
  assert.equal(await read('automation-project', 'value'), project);
  assert.equal(await read('automation-role', 'value'), 'developer');
  assert.equal(await read('automation-codex-reserve-toggle', 'checked'), true);
  assert.equal(await read('automation-codex-reserve-percent', 'value'), '60');
  await dom(() => document.querySelector('[aria-label="关闭规则编辑"]').click());
  await click('automation-rule-'+rule.id);

  await wait('规则可再次运行', async () => (await read(run, 'disabled')) === false);
  await click(run);
  const closingRule = await wait('再次读取额度', () => requests[blockerIndex+5]);
  await open();
  const closing = await start(blockerIndex+6);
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
  closingRule.response.reject(new Error(raw));
  await wait('退出时清理自动化读取', () => closingRule.closed);
  const db = new DatabaseSync(path.join(profile, 'workspace.sqlite'), {readOnly:true});
  try {
    await wait('取消读取后的持久化跳过记录', () => {
      const saved = JSON.parse(db.prepare('SELECT body FROM settings WHERE key=?').get('automations.v1').body).find(item => item.id === rule.id);
      if (saved.pending) return false;
      assert.equal(saved.enabled, true);
      assert.equal(saved.history.length, initialSkips.length+1);
      assert.equal(saved.history[0].state, 'skipped');
      assert.match(saved.history[0].error, /读取已取消.*可重试/);
      assert.deepEqual(saved.history.slice(1).map(entry => [entry.occurrence,entry.error]),
        initialSkips.slice().reverse().map(entry => [entry.occurrence,entry.error]));
      assert.deepEqual(saved.history.at(-1).codexQuota.windows,
        [{kind:'primary',windowDurationMins:300,resetsAt:firstReset,remainingPercentText:'78'}]);
      assert.equal(db.prepare('SELECT COUNT(*) AS total FROM threads').get().total, 5);
      const archived = JSON.parse(db.prepare('SELECT body FROM threads WHERE id=?').get(queued.threadId).body).runs[0];
      assert.equal(archived.error, queuedReason);
      assert.deepEqual(archived.codexQuota.windows,
        [{kind:'secondary',windowDurationMins:10080,resetsAt:secondReset,remainingPercentText:'60'}]);
      return true;
    });
  } finally {db.close();}
  assert.equal(modelCalls.length, 2);
  console.log('PASS Codex quota card: idle with the default project, manual and duplicate clicks, loading, window labels and reset, login error and retry, stale navigation and CLI responses, window close.');
  console.log('PASS 自动化额度保留：预约跳过覆盖有效重置时间、缺失时间、两个触线窗口和已到期时间；同项目排队后按复查结果跳过；历史、总览筛选、导出和原对话保留本次说明；退出取消未完成的预约读取。');
  console.log('PASS 自动化额度读取说明：六种已知状态、未知状态、读取抛错、旧记录和排队复查失败均核对规则历史与总览的文本，跳过和取消均无额外模型调用。');
}

verify().then(() => app.exit(0), error => {console.error(error.stack || error); app.exit(1);});
