'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const subprocess = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Run real stdio framing and teardown against a child which accepts only the
// initialize handshake followed by the account window request.
const server = `
  const assert = require('node:assert/strict');
  const reply = JSON.parse(process.argv[1]);
  const send = message => console.log(JSON.stringify(message));
  const expected = ['initialize', 'initialized', 'account/rateLimits/read'];
  require('node:readline').createInterface({input: process.stdin}).on('line', line => {
    const {id, method, params} = JSON.parse(line);
    assert.equal(method, expected.shift());
    if (method === 'initialize') {
      assert.equal(params.clientInfo.name, 'agentdeck');
      send({id, result: {}});
    } else if (method === 'account/rateLimits/read') {
      assert.equal(params, undefined);
      if (reply) send({id, ...reply});
    }
  });
`;

test('Codex account quota uses the selected app-server and only returns display fields', async t => {
  const spawn = subprocess.spawn;
  let reply, child, closed;
  t.mock.method(subprocess, 'spawn', (binary, args, options) => {
    assert.equal(binary, 'selected-codex.exe');
    assert.deepEqual(args.slice(0, 3), ['app-server', '--listen', 'stdio://']);
    assert.equal(options.cwd, process.cwd());
    assert.equal(options.shell, false);
    closed = false;
    child = spawn(process.execPath, ['-e', server, JSON.stringify(reply)], options);
    child.once('close', () => { closed = true; });
    return child;
  });
  const {readCodexRateLimits} = require('../core/codex-provider.cjs');
  const options = {binary:'selected-codex.exe', cwd:process.cwd()};
  const check = async (response, expected) => {
    reply = response;
    assert.deepEqual(await readCodexRateLimits(options), expected);
    assert.equal(closed, true);
  };
  const primary = {usedPercent: 12.5, windowDurationMins: 300, resetsAt: 1900000000, ignored:'private'};
  await check({result:{
    rateLimitsByLimitId:{
      other:{primary:{usedPercent:99}},
      codex:{credits:{balance:'private'}, primary, secondary:{usedPercent:100, resetsAt:null}},
    },
    rateLimits:{primary:{usedPercent:98}},
  }}, {status:'ready', windows:[
    {kind:'primary', remainingPercent:87.5, windowDurationMins:300, resetsAt:1900000000},
    {kind:'secondary', remainingPercent:0},
  ]});
  await check({result:{rateLimits:{limitId:null, primary:null, secondary:{usedPercent:0}}}},
    {status:'ready', windows:[{kind:'secondary', remainingPercent:100}]});

  await t.test('decimal account usage gates reserved occurrences and persists exact skip messages', async t => {
    const {Automations} = require('../core/automations.cjs');
    const {Store} = require('../core/store.cjs');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-quota-history-'));
    t.after(() => fs.rmSync(base, {recursive:true, force:true}));
    const dbFile = path.join(base, 'rules.sqlite');
    const store = new Store(dbFile);
    let dispatches = 0, ruleId;
    try {
      const rules = new Automations({store,
        readCodexQuota:(signal,reservePercent)=>readCodexRateLimits({...options,signal,reservePercent}),
        dispatch:async()=>{dispatches++;return {threadId:'test-thread',runId:'test-run'};},
      });
      const rule = await rules.save({name:'小数额度',project:options.cwd,roleId:'reviewer',text:'检查额度边界。',
        schedule:{type:'manual'},codexReservePercent:0.2});
      ruleId = rule.id;
      reply = {result:{rateLimits:{primary:{usedPercent:99.8,windowDurationMins:300,resetsAt:1900000000},secondary:{usedPercent:20}}}};
      assert.equal(await rules.run(rule.id),null);
      assert.equal(dispatches,0);
      assert.equal(rules.get(rule.id).history[0].state,'skipped');
      assert.match(rules.get(rule.id).history[0].error,/最低剩余额度 0\.2%，保留 0\.2%/);
      assert.match(rules.get(rule.id).history[0].error,/主窗口（5 小时）剩余 0\.2%，检查时账户报告重置于/);
      assert.equal(closed,true);

      reply = {result:{rateLimits:{primary:{usedPercent:99.79999999999998}}}};
      assert.equal((await rules.run(rule.id)).runId,'test-run');
      assert.equal(dispatches,1);
      assert.equal(closed,true);

      await rules.save({...rule,codexReservePercent:1e-14});
      reply = {result:{rateLimits:{primary:{usedPercent:99.99999999999999}}}};
      assert.equal(await rules.run(rule.id),null);
      assert.equal(dispatches,1);

      await rules.save({...rule,codexReservePercent:98});
      reply = {result:{rateLimits:{primary:{usedPercent:1.9999999999999998}}}};
      assert.equal((await rules.run(rule.id)).runId,'test-run');
      assert.equal(dispatches,2);

      await rules.save({...rule,codexReservePercent:40.00000000002});
      reply = {result:{rateLimits:{primary:{usedPercent:20},secondary:{usedPercent:59.99999999999}}}};
      assert.equal(await rules.run(rule.id),null);
      assert.equal(dispatches,2);

      await rules.save({...rule,codexReservePercent:100});
      reply = {result:{rateLimits:{primary:{usedPercent:0.000000000001,resetsAt:1}}}};
      assert.equal(await rules.run(rule.id),null);
      assert.equal(dispatches,2);
      assert.equal(closed,true);
    } finally {store.close();}

    const reopened = new Store(dbFile);
    try {
      const automations = new Automations({store:reopened});
      const history = automations.get(ruleId).history;
      const [nearFull, nearReserve] = history;
      const exact = history.at(-1);
      assert.equal(nearReserve.state,'skipped');
      assert.equal(nearReserve.error,'Codex 最低剩余额度 40.00000000001%，保留 40.00000000002%，本次已跳过。次窗口剩余 40.00000000001%。');
      assert.equal(nearFull.state,'skipped');
      assert.equal(nearFull.error,'Codex 最低剩余额度 99.999999999999%，保留 100%，本次已跳过。主窗口剩余 99.999999999999%。');
      assert.deepEqual(exact.codexQuota.windows,[{kind:'primary',windowDurationMins:300,resetsAt:1900000000,remainingPercentText:'0.2'}]);
      assert.equal(automations.present(automations.get(ruleId)).history.at(-1).error,exact.error);
      assert.ok(automations.readOverview({category:'skipped'}).entries.some(entry=>entry.error===exact.error));
    } finally {reopened.close();}
  });

  for (const result of [
    {rateLimits:{limitId:'other', primary}},
    {rateLimitsByLimitId:{other:{primary}}},
    {rateLimits:{credits:{balance:'10'}}},
    {rateLimits:{primary:{usedPercent:'12'}}},
    {rateLimits:{primary:{usedPercent:101}}},
    {rateLimits:{primary:{...primary, resetsAt:1e20}}},
  ]) await check({result}, {status:'invalid'});
  await check({}, {status:'invalid'});
  await check({error:{code:-32601,message:'Method not found'}}, {status:'unsupported'});
  await check({error:{code:-32603,message:'Fetching account rate limits requires a ChatGPT login'}}, {status:'login-required'});
  await check({error:{code:-32603,message:'Service unavailable, private diagnostic'}}, {status:'failed'});

  reply = null;
  const controller = new AbortController();
  const pending = readCodexRateLimits({...options, signal:controller.signal});
  controller.abort();
  assert.deepEqual(await pending, {status:'cancelled'});
  assert.equal(closed, true);

  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 8000);
    return timeout(80);
  });
  await check(null, {status:'timeout'});
});
