'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const subprocess = require('node:child_process');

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
