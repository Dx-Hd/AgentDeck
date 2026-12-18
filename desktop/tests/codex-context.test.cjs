'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const transport = require('../core/rpc.cjs');

const project = path.resolve(os.tmpdir(), 'agentdeck-codex-fixture');
const sessionId = 'recorded-thread';
const role = {access:'read', model:'selected-model', effort:'low'};
const options = {binary:'fixture', project, sessionId, role};
const usage = (last, capacity = 2000) => ({last:{totalTokens:last}, total:{totalTokens:90000}, modelContextWindow:capacity});

function adapter(t, scenario) {
  const methods = [];
  t.mock.method(transport, 'openRpc', handlers => {
    const stopped = transport.deferred();
    const client = {
      stopped:stopped.promise,
      notify() {},
      async request(method, params) {
        methods.push(method);
        const emit = (name, data) => handlers.onNotify(name, {threadId:sessionId, ...data});
        const result = await scenario(method, params, emit);
        if (result !== undefined) return result;
        if (method === 'thread/read') return {thread:{id:sessionId, cwd:project, status:{type:'notLoaded'}}};
        if (['thread/resume', 'thread/start'].includes(method)) {
          const sandbox = params.sandbox === 'workspace-write'
            ? {type:'workspaceWrite', writableRoots:[project], networkAccess:false, excludeTmpdirEnvVar:true, excludeSlashTmp:true}
            : {type:'readOnly', networkAccess:false};
          return {thread:{id:sessionId, cwd:project, status:{type:'idle'}}, sandbox, model:role.model, reasoningEffort:role.effort};
        }
        return {};
      },
      async close() { handlers.signal?.removeEventListener('abort', cancel); },
    };
    function cancel() { handlers.onCancel?.(client); stopped.reject(transport.abortError()); }
    handlers.signal?.addEventListener('abort', cancel, {once:true});
    return client;
  });
  const file = require.resolve('../core/codex-provider.cjs');
  const previous = require.cache[file];
  delete require.cache[file];
  const provider = require(file);
  if (previous) require.cache[file] = previous;
  else delete require.cache[file];
  return {...provider, methods};
}

test('Codex reports the current inference footprint, excluding resumed and unrelated turns', async t => {
  const calls = [];
  const client = adapter(t, (method, params, emit) => {
    if (method !== 'turn/start') return;
    emit('thread/tokenUsage/updated', {turnId:'previous', tokenUsage:usage(330)});
    emit('turn/started', {turn:{id:'current'}});
    emit('thread/tokenUsage/updated', {turnId:'previous', tokenUsage:usage(300)});
    emit('thread/tokenUsage/updated', {threadId:'foreign', turnId:'current', tokenUsage:usage(250)});
    emit('thread/tokenUsage/updated', {turnId:'current', tokenUsage:usage(200, null)});
    emit('thread/tokenUsage/updated', {turnId:'current', tokenUsage:usage(-3)});
    emit('thread/tokenUsage/updated', {turnId:'current', tokenUsage:usage(221)});
    emit('turn/completed', {turn:{id:'current', status:'completed', items:[{type:'agentMessage', id:'m', text:'ok', phase:'final_answer'}]}});
    return {turn:{id:'current'}};
  });
  const answer = await client.runCodex({...options, prompt:'read', onUpdate:patch=>{ if(patch.contextUsage) calls.push(patch.contextUsage); }});
  assert.deepEqual(calls,[{used:200,capacity:null},{used:221,capacity:2000}]);
  assert.deepEqual(answer.contextUsage,calls.at(-1));
});

const sandboxDiagnostic = 'windows sandbox: setup refresh failed';
const historicalSandboxExample = `上一轮的沙箱错误示例是 \`${sandboxDiagnostic}\`。`;
const developerSandboxReport = `本轮未能完成修改和测试。本地执行环境启动失败，报错为 ${sandboxDiagnostic}。本次没有修改任何文件，指定测试 npm run test:windows-ui 未能启动。`;
const commaSeparatedSandboxReport = `未能完成修改和测试，本地执行环境启动失败，报错为 ${sandboxDiagnostic}，本次没有修改任何文件，指定测试未能启动。`;

test('Codex keeps completed deliveries that quote or explain Windows sandbox diagnostics', async t => {
  const diagnostic = sandboxDiagnostic;
  const deliveries = [
    `第 53 轮返工已通过独立审查。审查员直接调用当前判定函数，确认逗号连接的开发故障报告会识别为本轮失败，即使前文引用了同一句 \`${diagnostic}\`。普通或加粗的历史标题下，旧故障回执随本轮成功交付时判定为成功。`,
    `第 53 轮已完成，审查通过。\r\n\r\n原开发职位曾报告：${diagnostic}\r\n后续步骤已完成交付。\r\n`,
    `> 本轮执行失败：${diagnostic}。无法交付。\n\n以上是旧回执。实际交付已通过审查。`,
    `本轮执行失败：${diagnostic}。无法交付。以上是原开发职位的旧回执。本轮交付已通过审查。`,
    `本轮执行失败示例：${diagnostic}。无法交付。\n\n本轮已完成该识别规则的审查。`,
    `我无法完成任务的说法来自旧回执，原因是 ${diagnostic}。本次审查通过。`,
    `${historicalSandboxExample}\n\n本轮已完成修改，指定测试已通过。`,
    `上一轮开发回执如下：\r\n${developerSandboxReport}\r\n\r\n本轮已完成修改，指定测试已通过。\r\n`,
    `上一轮开发回执：\n${commaSeparatedSandboxReport}\n\n本轮已完成修改，指定测试已通过。`,
    `**上一轮开发回执：**\r\n\r\n${developerSandboxReport}\r\n\r\n本轮已完成修改，指定测试已通过。\r\n`,
    `**上一轮开发回执：**\n\n${commaSeparatedSandboxReport}\n\n本轮已完成修改，指定测试已通过。`,
  ];
  for (const [index, text] of deliveries.entries()) {
    await t.test(`delivery ${index + 1}`, async t => {
      const client = adapter(t, (method, _params, emit) => {
        if (method !== 'turn/start') return;
        emit('turn/started', {turn:{id:'current'}});
        emit('error', {turnId:'previous', error:{message:diagnostic}});
        emit('turn/completed', {turn:{id:'current', status:'completed', items:[
          {type:'agentMessage', id:'answer', text, phase:'final_answer'},
        ]}});
        return {turn:{id:'current'}};
      });
      const answer = await client.runCodex({...options, prompt:'汇总交付', onUpdate:()=>{}});
      assert.equal(answer.text,text);
    });
  }
});

test('Codex reports current sandbox blockers across model, service, and tool results', async t => {
  const diagnostic = sandboxDiagnostic;
  const failure = {type:'commandExecution', id:'command', status:'failed', exitCode:1};
  const scenarios = [
    {name:'model reports the current blocker', text:`本轮执行失败：${diagnostic}。无法交付。`},
    {name:'model states the current cause before non-delivery', text:`本轮因 Windows 沙箱报错（${diagnostic}），未能完成任务。`},
    {name:'model reports a separate current failure after an old receipt',
      text:`本轮执行失败：${diagnostic}。无法交付。以上是原开发职位的旧回执。本轮因 Windows 沙箱报错（app runtime provisioning service is unavailable），未能完成任务。`,
      expectedError:/Codex 的 Windows 沙箱未能执行项目操作（app runtime provisioning service is unavailable）/},
    {name:'model reports the same blocker after quoting a historical example',
      text:`${historicalSandboxExample}\n\n本轮因 Windows 沙箱报错（${diagnostic}），未能完成任务。`},
    {name:'model reports a current failure in the same sentence that attributes an earlier blocker',
      text:`本轮执行失败：app runtime provisioning service is unavailable，无法交付。以上是旧回执，本轮因 Windows 沙箱报错（${diagnostic}），未能完成任务。`},
    {name:'developer reports startup failure, no edits, and tests not started', text:developerSandboxReport},
    {name:'developer reports startup failure in a comma-separated sentence', text:commaSeparatedSandboxReport},
    {name:'developer reports startup failure in a comma-separated sentence after a historical example',
      text:`${historicalSandboxExample}\n\n${commaSeparatedSandboxReport}`},
    {name:'model states non-delivery with a direct cause', text:`我无法完成本次任务，因为 Windows 沙箱报错：${diagnostic}。`},
    {name:'model reports a blocker in English', text:`I couldn't complete this task because of a Windows sandbox error: ${diagnostic}.`},
    {name:'model reports non-delivery after a successful command', text:`本轮执行受阻：${diagnostic}。因此未能完成任务。`,
      items:[{...failure, status:'completed', exitCode:0}]},
    {name:'service error event', events:[['error', {error:{message:diagnostic}, willRetry:false}]]},
    {name:'failed command output', items:[{...failure, aggregatedOutput:diagnostic}]},
    {name:'failed command with streamed output', events:[
      ['item/commandExecution/outputDelta', {itemId:'command', delta:diagnostic}],
      ['item/completed', {item:failure}],
    ]},
    {name:'successful command with quoted output', items:[{...failure, status:'completed', exitCode:0, aggregatedOutput:diagnostic}], succeeds:true},
    {name:'command recovered after failure', items:[{...failure, aggregatedOutput:diagnostic},
      {...failure, id:'retry', status:'completed', exitCode:0}], succeeds:true},
    {name:'terminal service failure', status:'failed', terminalError:{message:diagnostic}},
  ];
  for (const {name, text = '已返回答复。', events = [], items = [], succeeds, status = 'completed', terminalError, expectedError} of scenarios) {
    await t.test(name, async t => {
      const client = adapter(t, (method, _params, emit) => {
        if (method !== 'turn/start') return;
        emit('turn/started', {turn:{id:'current'}});
        for (const [name, params] of events) emit(name, {turnId:'current', ...params});
        emit('turn/completed', {turn:{id:'current', status, error:terminalError, items:[
          ...items, {type:'agentMessage', id:'answer', text, phase:'final_answer'},
        ]}});
        return {turn:{id:'current'}};
      });
      const operation = client.runCodex({...options, prompt:'执行项目任务', onUpdate:()=>{}});
      if (succeeds) assert.equal((await operation).text,text);
      else await assert.rejects(operation, expectedError ?? (terminalError ? /windows sandbox: setup refresh failed/ :
        /Codex 的 Windows 沙箱未能执行项目操作（windows sandbox: setup refresh failed）/));
    });
  }
});

test('Codex does not submit a named draft prompt when the runtime sandbox cannot start',async t=>{
  const client=adapter(t,(method,params)=>{
    if(method!=='command/exec') return;
    assert.equal(params.cwd,project);
    assert.deepEqual(params.sandboxPolicy,{type:'readOnly',networkAccess:false});
    return {exitCode:1,stdout:'',stderr:'app runtime provisioning service is unavailable'};
  });
  await assert.rejects(client.runCodex({...options,prompt:'review',namedScope:{directory:project},onUpdate:()=>{}}),
    /app runtime provisioning service is unavailable/u);
  assert.ok(client.methods.includes('command/exec'));
  assert.ok(!client.methods.includes('turn/start'));
});

test('Codex steers the active turn by ID and requires a matching acknowledgment',async t=>{
  const active=Promise.withResolvers();
  let registered;
  const fixture=adapter(t,(method,params,emit)=>{
    if(method==='turn/start') {
      emit('turn/started',{turn:{id:'current'}});
      return {turn:{id:'current'}};
    }
    if(method!=='turn/steer')return;
    assert.equal(params.threadId,sessionId);
    assert.equal(params.expectedTurnId,'current');
    assert.equal(params.input[0].type,'text');
    if(params.input[0].text==='错误回执') return {turnId:'older'};
    assert.deepEqual(params.input,[{type:'text',text:'先检查标题'}]);
    setImmediate(()=>emit('turn/completed',{turn:{id:'current',status:'completed',items:[{type:'agentMessage',id:'m',text:'标题已查',phase:'final_answer'}]}}));
    return {turnId:'current'};
  });
  const operation=fixture.runCodex({...options,prompt:'read',onUpdate:()=>{},onSteerReady:send=>{
    registered=send;
    if(send)active.resolve(send);
  }});
  const steer=await active.promise;
  await assert.rejects(steer('错误回执'),/未确认/);
  await steer('先检查标题');
  assert.equal((await operation).text,'标题已查');
  assert.equal(registered,null);
  assert.equal(fixture.methods.filter(method=>method==='turn/start').length,1);
});

test('a revoked reference after loading a Codex session stops the compaction request',async t=>{
  let loaded=false,verified=0;
  const fixture=adapter(t,method=>{if(method==='thread/resume') loaded=true;});
  await assert.rejects(fixture.compactCodex({...options,beforeCompact(){
    assert.ok(loaded);
    verified++;
    throw new Error('经验授权已撤销');
  }}),/经验授权已撤销/);
  assert.equal(verified,1);
  assert.ok(!fixture.methods.includes('thread/compact/start'));
  assert.ok(fixture.methods.includes('thread/unsubscribe'));
});

test('manual compaction verifies the original session and waits for its own item and successful turn', async t => {
  const updates = [];
  const fixture = adapter(t, (method, params, emit) => {
    if (method === 'thread/resume') {
      assert.equal(params.cwd, project);
      assert.equal(params.sandbox,'workspace-write');
      assert.equal(params.approvalPolicy,'never');
      assert.equal(params.excludeTurns,true);
      assert.equal(params.threadId,sessionId);
    }
    if (method !== 'thread/compact/start') return;
    assert.deepEqual(params,{threadId:sessionId});
    const turnId = 'compress';
    // The old usage replay can arrive after the request is sent.
    emit('thread/tokenUsage/updated', {turnId:'previous', tokenUsage:usage(630)});
    emit('turn/started', {turn:{id:turnId}});
    emit('item/started', {turnId,item:{type:'contextCompaction'}});
    emit('thread/tokenUsage/updated',{turnId,tokenUsage:usage(428)});
    emit('thread/tokenUsage/updated',{turnId:'other',tokenUsage:usage(270)});
    emit('item/completed',{turnId,item:{type:'contextCompaction'}});
    assert.deepEqual(updates,[]);
    setImmediate(() => emit('turn/completed',{turn:{id:turnId,status:'completed',items:[]}}));
    return {};
  });
  const result = await fixture.compactCodex({...options,role:{...role,access:'write'},onUpdate:u=>updates.push(u)});
  assert.deepEqual(result,{contextUsage:{used:428,capacity:2000}});
  assert.deepEqual(updates,[result]);
  assert.ok(!fixture.methods.includes('thread/start') && !fixture.methods.includes('turn/start'));
});

test('a confirmed compaction without new telemetry returns no stale count', async t => {
  const fixture = adapter(t, (method, params, emit) => {
    if (method !== 'thread/compact/start') return;
    emit('thread/tokenUsage/updated',{turnId:'previous',tokenUsage:usage(920)});
    emit('turn/started',{turn:{id:'new'}});
    emit('turn/completed',{turn:{id:'new',status:'completed',items:[{type:'contextCompaction'}]}});
    return {};
  });
  assert.deepEqual(await fixture.compactCodex(options),{});
});

test('an ordinary turn completion or a failed compaction never becomes a successful compression', async t => {
  let failed = false;
  const fixture = adapter(t, (method, params, emit) => {
    if (method !== 'thread/compact/start') return;
    emit('turn/started',{turn:{id:'new'}});
    if (failed) emit('item/completed',{turnId:'new',item:{type:'contextCompaction'}});
    emit('turn/completed',{turn:{id:'new',status:failed?'failed':'completed',error:failed?{message:'backend unavailable'}:null}});
    return {};
  });
  await assert.rejects(fixture.compactCodex(options), /没有确认/);
  failed = true;
  await assert.rejects(fixture.compactCodex(options), /backend unavailable/);
});

test('a cancelled compaction interrupts the existing turn', async t => {
  const controller = new AbortController();
  const fixture = adapter(t, (method, params, emit) => {
    if (method === 'turn/interrupt') assert.deepEqual(params,{threadId:sessionId,turnId:'new'});
    if (method !== 'thread/compact/start') return;
    emit('turn/started',{turn:{id:'new'}});
    setImmediate(() => controller.abort());
    return {};
  });
  await assert.rejects(fixture.compactCodex({...options,signal:controller.signal}),{name:'AbortError'});
  assert.ok(fixture.methods.includes('turn/interrupt'));
});

test('an unavailable, moved, or active session cannot be compacted or replaced', async t => {
  let state = 'missing';
  const fixture = adapter(t, (method) => {
    if (method !== 'thread/read') return;
    if (state === 'missing') throw new Error('thread not found');
    return {thread:{id:sessionId,cwd:state==='moved'?path.dirname(project):project,status:{type:'active'}}};
  });
  await assert.rejects(fixture.compactCodex(options),/not found/);
  state = 'moved';
  await assert.rejects(fixture.compactCodex(options),/工作目录/);
  state = 'active';
  await assert.rejects(fixture.compactCodex(options),/仍在执行/);
  assert.ok(!fixture.methods.includes('thread/resume') && !fixture.methods.includes('thread/compact/start') && !fixture.methods.includes('thread/start'));
});

test('reading historical metering only hydrates the selected thread and leaves its model settings alone', async t => {
  const fixture = adapter(t,(method,params,emit)=>{
    if(method!=='thread/resume') return;
    assert.equal(params.excludeTurns,false);
    assert.equal(params.model,undefined);
    assert.equal(params.config.model_reasoning_effort,undefined);
    emit('thread/tokenUsage/updated',{threadId:'other',turnId:'old',tokenUsage:usage(300)});
    setImmediate(()=>emit('thread/tokenUsage/updated',{turnId:'old',tokenUsage:usage(681)}));
  });
  assert.deepEqual(await fixture.readCodexContext(options),{canCompact:true,contextUsage:{used:681,capacity:2000}});
  assert.deepEqual(fixture.methods,['initialize','thread/read','thread/resume','thread/unsubscribe']);
});
