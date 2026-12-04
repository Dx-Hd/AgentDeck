'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const transport = require('../core/rpc.cjs');
const {providerFailure} = require('../core/provider-errors.cjs');
const {Engine} = require('../core/engine.cjs');
const {Store} = require('../core/store.cjs');
const {setTimeout:delay} = require('node:timers/promises');

const id = 'saved-test-session';
const occupancy = (used, size = 4096) => ({sessionUpdate:'usage_update', used, size});
const commands = (...names) => ({sessionUpdate:'available_commands_update', availableCommands:names.map(name => ({name}))});
const chunk = text => ({sessionUpdate:'agent_message_chunk', content:{type:'text',text}});

async function fixture(t, handle) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-agy-context-test-'));
  t.after(async () => { await fs.rm(temp, {recursive:true,force:true}); });
  t.mock.method(os, 'homedir', () => temp);
  const history = [];
  t.mock.method(transport, 'openRpc', options => ({
    stopped: transport.deferred().promise,
    close: async () => {},
    async request(method, params) {
      history.push({method,params});
      const notify = (update, sessionId = id) => options.onNotify('session/update', {sessionId,update});
      const value = await handle(method, params, notify);
      if (value !== undefined) return value;
      if (method === 'initialize') return {protocolVersion:1, agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}}}};
      if (['session/new','session/resume','session/load'].includes(method)) {
        return {sessionId:id, modes:{currentModeId:'default',availableModes:[{id:'default'},{id:'plan'}]}};
      }
      if (method === 'session/set_mode') return {};
      throw new Error('Unexpected method: ' + method);
    },
  }));
  const providerPath = require.resolve('../core/antigravity-provider.cjs');
  delete require.cache[providerPath];
  const provider = require(providerPath);
  t.after(() => { delete require.cache[providerPath]; });
  const opts = {binary:'fake-agy',project:temp,sessionId:id,role:{access:'read'},onUpdate:()=>{}};
  return {provider,opts,history};
}

test('Antigravity propagates a standalone individual quota warning as a provider failure and retains the original reply', async t => {
  const warning='\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 52m28s.\n';
  const {provider,opts}=await fixture(t,(method,_,notify)=>{
    if(method==='session/prompt') { notify(chunk(warning)); return {stopReason:'end_turn'}; }
  });
  await assert.rejects(provider.runAntigravity({...opts,prompt:'检查项目'}), error=>{
    assert.equal(error.providerOutput,warning);
    assert.equal(providerFailure(error).kind,'quota');
    assert.match(error.message,/52m28s/);
    return true;
  });
});

test('a writer receiving an ACP individual quota warning fails instead of completing without changes', async t => {
  const warning='⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 52m28s.';
  const {provider,opts}=await fixture(t,(method,_,notify)=>{
    if(method==='session/prompt') { notify(chunk(warning)); return {stopReason:'end_turn'}; }
  });
  const target=path.join(opts.project,'result.txt');
  await fs.writeFile(target,'before');
  const store=new Store(path.join(opts.project,'state.sqlite'));
  const engine=new Engine(store,{runStep:call=>provider.runAntigravity({...call,binary:opts.binary,role:{...call.role,model:'',effort:''}})});
  try {
    await engine.setProject(opts.project);
    const ids=await engine.send({text:'@开发工程师 请修改 result.txt 的内容，不要委派。',modelOverrides:{developer:{provider:'antigravity'}}});
    let run;
    for(let i=0;i<500;i++) {
      run=engine.resolve(ids).run;
      if(!['queued','running'].includes(run.state) && !engine.active.has(run.id)) break;
      await delay(10);
    }
    const step=run.steps[0];
    assert.equal(step.access,'write');
    assert.equal(step.state,'failed');
    assert.equal(run.state,'failed');
    assert.equal(step.failure.kind,'quota');
    assert.equal(step.rawOutput,warning);
    assert.equal(await fs.readFile(target,'utf8'),'before');
  } finally {
    await engine.stop();store.close();
  }
});

test('Antigravity publishes session-scoped window measurements and changes in advertised compact support', async t => {
  const {provider,opts} = await fixture(t, (method, _, notify) => {
    if (method === 'session/new') {
      notify(commands('compact'));
      notify(occupancy(0));
      notify(occupancy(999), 'different-session');
    }
    if (method === 'session/prompt') {
      notify(occupancy(417));
      notify(occupancy(-3));
      notify(occupancy('123'));
      notify(occupancy(888), 'different-session');
      notify(commands('other'));
      notify(chunk('完成'));
      return {stopReason:'end_turn', usage:{totalTokens:9999}};
    }
  });
  const updates = [];
  const result = await provider.runAntigravity({...opts,sessionId:undefined,prompt:'读取',onUpdate:patch => updates.push(patch)});
  assert.deepEqual(updates.find(patch => patch.sessionId)?.contextUsage, {used:0,capacity:4096});
  assert.equal(updates.find(patch => patch.sessionId)?.canCompact, true);
  assert.deepEqual(result.contextUsage, {used:417,capacity:4096});
  assert.equal(result.canCompact, false);
  assert.deepEqual(updates.filter(patch => patch.contextUsage).map(patch => patch.contextUsage.used), [0,417]);
});

test('historical Antigravity metadata loads the existing session without sending a turn or replaying message text', async t => {
  const {provider,opts,history} = await fixture(t, (method, params, notify) => {
    if (method === 'session/load') {
      assert.equal(params.sessionId,id);
      notify(occupancy(0));
      notify(chunk('以往的对话内容'));
      queueMicrotask(() => {
        notify(commands('compact'));
        notify(occupancy(312, 0));
      });
    }
  });
  assert.deepEqual(await provider.readAntigravityContext(opts), {contextUsage:{used:312,capacity:null},canCompact:true});
  assert.deepEqual(history.map(call => call.method), ['initialize','session/load']);
  assert.deepEqual(history[0].params.clientCapabilities.fs, {readTextFile:false,writeTextFile:false});
});

test('Antigravity never reports a resumed session default zero as historical use', async t => {
  const {provider,opts} = await fixture(t, (method, params, notify) => {
    if (method === 'session/load') { notify(occupancy(0)); notify(commands('other')); }
  });
  assert.deepEqual(await provider.readAntigravityContext(opts), {canCompact:false});
});

test('native Antigravity compaction keeps the role and session and reads the resulting window from a fresh replay', async t => {
  const {provider,opts,history} = await fixture(t, (method, params, notify) => {
    if (method === 'session/resume') { notify(commands('compact')); notify(occupancy(830)); }
    if (method === 'session/prompt') {
      assert.deepEqual(params,{sessionId:id,prompt:[{type:'text',text:'/compact'}]});
      notify(occupancy(860));
      return {stopReason:'end_turn',usage:{totalTokens:7712}};
    }
    if (method === 'session/load') { notify(occupancy(285)); }
  });
  assert.deepEqual(await provider.compactAntigravity(opts), {contextUsage:{used:285,capacity:4096}});
  assert.deepEqual(history.map(call => call.method), ['initialize','session/resume','session/set_mode','session/prompt','session/load']);
  assert.deepEqual(history[2].params,{sessionId:id,modeId:'plan'});
  assert.equal(history[4].params.sessionId,id);
});

test('an unadvertised Antigravity command or a missing session never sends a prompt', async t => {
  const {provider,opts,history} = await fixture(t, (method, params, notify) => {
    if (method === 'session/resume') {
      notify(commands('compact'), 'other-session');
      notify(commands('compact-disk'));
    }
  });
  await assert.rejects(provider.compactAntigravity({...opts,sessionId:''}), /已有/);
  await assert.rejects(provider.compactAntigravity(opts), /没有提供/);
  assert.equal(history.some(call => call.method === 'session/prompt' || call.method === 'session/new'), false);
});

test('Antigravity reports command failure and leaves unmeasured post-compact occupancy unknown', async t => {
  let failure = true;
  const {provider,opts,history} = await fixture(t, (method, params, notify) => {
    if (method === 'session/resume') { notify(commands('compact')); notify(occupancy(500)); }
    if (method === 'session/prompt') {
      notify(occupancy(550));
      if (failure) notify(chunk('⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.'));
      return {stopReason:'end_turn'};
    }
    if (method === 'session/load') throw new Error('Cannot replay');
  });
  await assert.rejects(provider.compactAntigravity(opts), /地区资格/);
  assert.equal(history.some(call => call.method === 'session/load'), false);
  failure = false;
  assert.deepEqual(await provider.compactAntigravity(opts), {});
});
