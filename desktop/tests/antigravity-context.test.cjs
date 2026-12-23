'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const {writeFileSync} = require('node:fs');
const os = require('node:os');
const childProcess = require('node:child_process');
const {createInterface} = require('node:readline');
const {PassThrough} = require('node:stream');
const path = require('node:path');
const transport = require('../core/rpc.cjs');
const {providerFailure,antigravityEmpty,antigravityEmptyAfterDenial,antigravityDenialReasonLabels} = require('../core/provider-errors.cjs');
const {isReliableAntigravityQuotaFailure} = require('../core/run-recovery.cjs');
const {getTaskBoard} = require('../core/task-board.cjs');
const {Engine} = require('../core/engine.cjs');
const {Store} = require('../core/store.cjs');
const {runPermissionPolicy} = require('../core/planning.cjs');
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
    async request(method, params, _timeout, _timeoutError, onResponse) {
      history.push({method,params});
      const notify = (update, sessionId = id) => options.onNotify('session/update', {sessionId,update});
      const request = (method, params) => options.onRequest(method, {sessionId:id,...params});
      const requestFile = (method, file, content) => request(method, {path:file,content});
      const value = await handle(method, params, notify, requestFile, request, onResponse);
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
  const opts = {
    binary:'fake-agy',project:temp,sessionId:id,role:{access:'read'},onUpdate:()=>{},
    persistFileReceipts(receipts) {
      writeFileSync(path.join(temp,'fixture-file-receipts.json'),JSON.stringify(receipts),{flush:true});
      return true;
    },
  };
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

test('named file preservation keeps the original shop run read-only at ACP writes', async t => {
  const request = '@开发工程师 @审查员 请修改当前示例商城的商品搜索：英文关键词不区分大小写并忽略关键词首尾空格，中文仍可按原来的部分匹配，空关键词显示全部商品。搜索无匹配和模拟网络错误仍保持各自的原有提示与重试信息。请在 search.js 导出供浏览器和 Node 使用的 filterProducts(products, keyword)，并让页面调用该函数；项目中 acceptance.cjs 和 package.json 是独立验收条件，请不要修改。项目测试由工作台执行；审查员保持只读并依据工作台回执核对。';
  const limitation = '项目测试由工作台执行；审查员保持只读并依据工作台回执核对。';
  const ordinaryEdit = '@开发工程师 @审查员 请继续修改 search.js。' + limitation;
  const writePaths = ['search.js','acceptance.cjs','package.json','alias.cjs','.\\ACCEPTANCE.CJS'];
  assert.deepEqual(runPermissionPolicy(ordinaryEdit), {reviewOnly:false,restrictedRoleIds:['reviewer']});
  for (const text of [request, request+'全程只读。', request+'开发工程师只能查看。',
    request+'请把所有文件移走。', request.replace('在 search.js 导出', '在 .\\ACCEPTANCE.CJS 导出'),
    request.replace('在 search.js 导出', '在 ../search.js 导出')]) {
    assert.equal(runPermissionPolicy(text).reviewOnly, true, text);
  }

  const attempted = [];
  let roleId, schema;
  const {provider,opts} = await fixture(t, async (method, params, notify, requestFile) => {
    if (method !== 'session/prompt') return;
    assert.ok(params.prompt[0].text.includes(request));
    if (schema?.properties.tasks) {
      notify(chunk(JSON.stringify({reply:'分工',tasks:[
        {key:'dev',role:'developer',goal:'处理搜索逻辑',after:[]},
        {key:'check',role:'reviewer',goal:'核对独立验收文件',after:['dev']},
      ]})));
    } else {
      if (roleId !== 'manager') {
        for (const file of writePaths) {
          await assert.rejects(requestFile('fs/write_text_file', file, 'unexpected write'), /无权写入/u);
          attempted.push([roleId,file]);
        }
      }
      notify(chunk('未写入文件'));
    }
    return {stopReason:'end_turn'};
  });
  const project=path.join(opts.project,'shop');
  await fs.mkdir(project);
  await fs.copyFile(path.join(__dirname,'../sample/search.js'),path.join(project,'search.js'));
  await fs.writeFile(path.join(project,'acceptance.cjs'),"require('node:test');\n");
  await fs.writeFile(path.join(project,'package.json'),'{"private":true}\n');
  await fs.link(path.join(project,'acceptance.cjs'),path.join(project,'alias.cjs'));
  const snapshot=async name=>{
    const file=path.join(project,name);
    const {dev,ino}=await fs.stat(file,{bigint:true});
    return {dev,ino,bytes:await fs.readFile(file)};
  };
  const names=['search.js','acceptance.cjs','package.json','alias.cjs'];
  const before=await Promise.all(names.map(snapshot));
  assert.ok(before[1].ino > 0n);
  assert.equal(before[1].ino,before[3].ino);
  const store=new Store(path.join(opts.project,'state.sqlite'));
  const engine=new Engine(store,{runStep:call=>{
    roleId=call.role.id;
    schema=call.schema;
    return provider.runAntigravity({...call,binary:opts.binary,role:{...call.role,model:'',effort:''}});
  }});
  try {
    await engine.setProject(project);
    const ids=await engine.send({text:request,developThenReview:true});
    const {run}=engine.resolve(ids);
    for(let i=0;i<500 && (['queued','running'].includes(run.state) || engine.active.has(run.id));i++) await delay(10);
    assert.equal(run.state,'completed',run.error);
    assert.deepEqual(run.steps.filter(step=>step.roleId!=='manager').map(step=>[step.roleId,step.access]),
      [['developer','read'],['reviewer','read']]);
    assert.deepEqual(attempted,['developer','reviewer'].flatMap(role=>writePaths.map(name=>[role,name])));
    assert.deepEqual(await Promise.all(names.map(snapshot)),before);
  } finally {
    await engine.stop();store.close();
  }
});

const windowsCommitOnly = {skip:process.platform !== 'win32' && 'Windows native commit'};
const approveEdit = (request, name, toolCallId) => request('session/request_permission', {
  toolCall:{toolCallId, kind:'edit',locations:[{path:name}]},
  options:[{kind:'allow_once',optionId:'allow'},{kind:'reject_once',optionId:'deny'}],
});

test('Antigravity ACP denial reasons survive empty end_turn and are archived per attempt', async t => {
  const privatePath='../private-target-429.txt';
  const privateCommand='private command with quota 429';
  const options=[{kind:'allow_once',optionId:'allow'},{kind:'reject_once',optionId:'deny'}];
  const scenarios=[
    {name:'read-only write',kind:'edit',path:'private-target-429.txt',reason:'read-only-write',label:/只读职位尝试写入/},
    {name:'workspace path',kind:'read',path:privatePath,reason:'workspace-path',label:/路径检查拒绝/},
    {name:'unsupported tool',kind:'execute',path:'private-target-429.txt',reason:'unsupported-tool',label:/不支持的工具/},
    {name:'unclassified denial',kind:'read'},
    {name:'ordinary empty reply'},
  ];
  for (const scenario of scenarios) await t.test(scenario.name, async t => {
    let retry=false, promptCalls=0;
    const {provider,opts}=await fixture(t,async(method,_,notify,requestFile,request,onResponse)=>{
      if(method!=='session/prompt') return;
      promptCalls++;
      if(scenario.kind && !retry) {
        for(let i=0;i<2;i++) {
          const result=await request('session/request_permission',{
            toolCall:{kind:scenario.kind, rawInput:{path:scenario.path,command:privateCommand}}, options,
          });
          assert.deepEqual(result,{outcome:{outcome:'selected',optionId:'deny'}});
        }
        if(scenario.reason==='read-only-write') {
          await assert.rejects(requestFile('fs/write_text_file',scenario.path,privateCommand),/无权写入/u);
        } else if(scenario.reason==='workspace-path') {
          await assert.rejects(requestFile('fs/read_text_file',privatePath),{code:'EACCES'});
        }
      }
      notify(chunk(' \n '));
      onResponse();
      return {stopReason:'end_turn'};
    });
    const store=new Store(path.join(opts.project,'state.sqlite'));
    const engine=new Engine(store,{runStep:call=>provider.runAntigravity({
      ...call,binary:opts.binary,role:{...call.role,model:'',effort:''},
    })});
    try {
      await engine.setProject(opts.project);
      const ids=await engine.send({text:'@审查员 请只读核对项目，不要委派。',modelOverrides:{reviewer:{provider:'antigravity'}}});
      const {run}=engine.resolve(ids);
      const waitForRun=async()=>{
        for(let i=0;i<500 && (['queued','running'].includes(run.state) || engine.active.has(run.id));i++) await delay(10);
        assert.equal(run.state,'failed',run.error);
        return store.readArchivedThread(ids.threadId).runs.find(item=>item.id===run.id).steps[0];
      };
      const saved=await waitForRun();
      assert.equal(saved.access,'read');
      assert.equal(saved.error,scenario.kind ? antigravityEmptyAfterDenial : antigravityEmpty);
      assert.equal(saved.failure.kind,'empty');
      assert.equal(saved.failure.recoverableKind,'empty');
      assert.equal(saved.failure.observedPermissionDenial,scenario.kind ? true : undefined);
      assert.deepEqual(saved.failure.denialReasons,scenario.reason ? [scenario.reason] : undefined);
      assert.doesNotMatch(JSON.stringify(saved),/private-target-429|private command/);
      if(scenario.reason) {
        const labels=antigravityDenialReasonLabels([privateCommand,scenario.reason,privatePath,scenario.reason,'__proto__']);
        assert.equal(labels.length,1);
        assert.match(labels[0],scenario.label);
        retry=true;
        engine.retry({...ids,stepId:saved.id});
        const next=await waitForRun();
        assert.equal(next.error,antigravityEmpty);
        assert.equal(next.failure.denialReasons,undefined);
        assert.deepEqual(next.attemptHistory[0].failure,saved.failure);
        assert.equal(promptCalls,2);
      }
    } finally {
      await engine.stop();store.close();
    }
  });
});

test('Antigravity ACP records only explicit write conflicts and missing single approval during the prompt', async t => {
  const {provider,opts}=await fixture(t,async(method,_,notify,requestFile,request,onResponse)=>{
    if(method!=='session/prompt') return;
    await requestFile('fs/read_text_file','changed.txt');
    await fs.writeFile(path.join(opts.project,'changed.txt'),'external save');
    assert.equal((await approveEdit(request,'changed.txt')).outcome.optionId,'deny');
    notify({sessionUpdate:'tool_call_update',toolCallId:'claimed-conflict',kind:'edit',status:'conflict',
      conflictStage:'commit-write',conflictReason:'appeared',locations:[{path:'changed.txt'}]});
    assert.deepEqual(await request('session/request_permission',{
      toolCall:{kind:'read',locations:[{path:'changed.txt'}]},
      options:[{kind:'allow_always',optionId:'always'}],
    }),{outcome:{outcome:'cancelled'}});
    onResponse();
    assert.equal((await approveEdit(request,'after-end.txt')).outcome.optionId,'deny');
    return {stopReason:'end_turn'};
  });
  await fs.writeFile(path.join(opts.project,'changed.txt'),'original');
  await assert.rejects(provider.runAntigravity({...opts,role:{access:'write'},prompt:'修改文件'}),error=>{
    assert.equal(error.message,antigravityEmptyAfterDenial);
    assert.deepEqual(error.denialReasons,['write-conflict','missing-allow-once']);
    assert.deepEqual(error.unverifiedFileChanges,[
      {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['changed.txt']},
      {toolCallId:'claimed-conflict',kinds:['edit'],paths:['changed.txt']},
    ]);
    return true;
  });
});

test('Antigravity ACP clears stale baselines only when approved native edits complete', windowsCommitOnly, async t => {
  await t.test('sequential approved native edits succeed without self-conflict while bare write stays denied', async t => {
    const {provider,opts}=await fixture(t,async(method,_,notify,requestFile,request)=>{
      if(method!=='session/prompt') return;
      assert.deepEqual(await requestFile('fs/read_text_file','seq.txt'),{content:'v0'});
      assert.equal((await approveEdit(request,'seq.txt','native-1')).outcome.optionId,'allow');
      await fs.writeFile(path.join(opts.project,'seq.txt'),'v1');
      notify({sessionUpdate:'tool_call_update',toolCallId:'native-1',status:'completed'});
      assert.equal((await approveEdit(request,'seq.txt','native-2')).outcome.optionId,'allow');
      await fs.writeFile(path.join(opts.project,'seq.txt'),'v2');
      notify({sessionUpdate:'tool_call_update',toolCallId:'native-2',status:'completed'});
      await assert.rejects(requestFile('fs/write_text_file','seq.txt','unauthorized'),{code:'EACCES'});
      notify(chunk('fixture-done'));
      return {stopReason:'end_turn'};
    });
    await fs.writeFile(path.join(opts.project,'seq.txt'),'v0');
    const result=await provider.runAntigravity({...opts,role:{access:'write'},prompt:'连续原生编辑'});
    assert.equal(result.text,'fixture-done');
    assert.equal(await fs.readFile(path.join(opts.project,'seq.txt'),'utf8'),'v2');
  });

  await t.test('external edit after fresh read following native edits still triggers write-conflict', async t => {
    const {provider,opts}=await fixture(t,async(method,_,notify,requestFile,request)=>{
      if(method!=='session/prompt') return;
      assert.deepEqual(await requestFile('fs/read_text_file','seq.txt'),{content:'v0'});
      assert.equal((await approveEdit(request,'seq.txt','native-1')).outcome.optionId,'allow');
      await fs.writeFile(path.join(opts.project,'seq.txt'),'v1');
      notify({sessionUpdate:'tool_call_update',toolCallId:'native-1',status:'completed'});
      assert.deepEqual(await requestFile('fs/read_text_file','seq.txt'),{content:'v1'});
      await fs.writeFile(path.join(opts.project,'seq.txt'),'external');
      assert.equal((await approveEdit(request,'seq.txt','native-3')).outcome.optionId,'deny');
      return {stopReason:'end_turn'};
    });
    await fs.writeFile(path.join(opts.project,'seq.txt'),'v0');
    await assert.rejects(provider.runAntigravity({...opts,role:{access:'write'},prompt:'外部冲突'}),error=>{
      assert.equal(error.message,antigravityEmptyAfterDenial);
      assert.deepEqual(error.denialReasons,['write-conflict']);
      assert.ok(error.unverifiedFileChanges.some(record=>
        record.status==='conflict' && record.conflictStage==='permission-check' &&
        record.conflictReason==='content-changed' && record.paths?.[0]==='seq.txt'));
      return true;
    });
  });

  await t.test('late completed notification after fs/write_text_file and re-read does not clear fresh baseline', async t => {
    const {provider,opts}=await fixture(t,async(method,_,notify,requestFile,request)=>{
      if(method!=='session/prompt') return;
      assert.deepEqual(await requestFile('fs/read_text_file','late.txt'),{content:'v0'});
      assert.equal((await approveEdit(request,'late.txt','late-call')).outcome.optionId,'allow');
      assert.deepEqual(await requestFile('fs/write_text_file','late.txt','committed'),{});
      assert.deepEqual(await requestFile('fs/read_text_file','late.txt'),{content:'committed'});
      notify({sessionUpdate:'tool_call_update',toolCallId:'late-call',status:'completed'});
      await fs.writeFile(path.join(opts.project,'late.txt'),'external');
      assert.equal((await approveEdit(request,'late.txt','late-next')).outcome.optionId,'deny');
      return {stopReason:'end_turn'};
    });
    await fs.writeFile(path.join(opts.project,'late.txt'),'v0');
    await assert.rejects(provider.runAntigravity({...opts,role:{access:'write'},prompt:'迟到完成通知'}),error=>{
      assert.equal(error.message,antigravityEmptyAfterDenial);
      assert.deepEqual(error.denialReasons,['write-conflict']);
      assert.ok(error.unverifiedFileChanges.some(record=>
        record.status==='conflict' && record.conflictStage==='permission-check' &&
        record.conflictReason==='content-changed' && record.paths?.[0]==='late.txt'));
      return true;
    });
  });

  await t.test('failed notification on approved edit does not clear observed baseline', async t => {
    const {provider,opts}=await fixture(t,async(method,_,notify,requestFile,request)=>{
      if(method!=='session/prompt') return;
      assert.deepEqual(await requestFile('fs/read_text_file','failed.txt'),{content:'v0'});
      assert.equal((await approveEdit(request,'failed.txt','failed-call')).outcome.optionId,'allow');
      notify({sessionUpdate:'tool_call_update',toolCallId:'failed-call',status:'failed'});
      await fs.writeFile(path.join(opts.project,'failed.txt'),'external');
      assert.equal((await approveEdit(request,'failed.txt','failed-next')).outcome.optionId,'deny');
      return {stopReason:'end_turn'};
    });
    await fs.writeFile(path.join(opts.project,'failed.txt'),'v0');
    await assert.rejects(provider.runAntigravity({...opts,role:{access:'write'},prompt:'失败编辑通知'}),error=>{
      assert.equal(error.message,antigravityEmptyAfterDenial);
      assert.deepEqual(error.denialReasons,['write-conflict']);
      assert.ok(error.unverifiedFileChanges.some(record=>
        record.status==='conflict' && record.conflictStage==='permission-check' &&
        record.conflictReason==='content-changed' && record.paths?.[0]==='failed.txt'));
      return true;
    });
  });
});

test('Antigravity ACP keeps reply text distinct from denial and ignores denials after the prompt response', async t => {
  const warning='⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 52m28s.';
  const {provider,opts}=await fixture(t,async(method,params,notify,requestFile,request,onResponse)=>{
    if(method!=='session/prompt') return;
    const [mode]=params.prompt;
    if(mode.text==='after') onResponse();
    assert.equal((await approveEdit(request,'blocked.txt')).outcome.optionId,'deny');
    if(mode.text==='reply') notify(chunk('已完成只读核对'));
    if(mode.text==='quota') notify(chunk(warning));
    return {stopReason:'end_turn'};
  });
  assert.equal((await provider.runAntigravity({...opts,prompt:'reply'})).text,'已完成只读核对');
  await assert.rejects(provider.runAntigravity({...opts,prompt:'after'}),{message:antigravityEmpty});
  await assert.rejects(provider.runAntigravity({...opts,prompt:'quota'}),error=>{
    assert.equal(error.providerOutput,warning);
    assert.equal(error.observedPermissionDenial,true);
    assert.equal(isReliableAntigravityQuotaFailure(error),false);
    return true;
  });
});

const stagesIn = async parent => (await fs.readdir(parent)).filter(name => name.startsWith('.agentdeck-acp-'));

// Delay a real worker notification so the external action runs before the
// client can send its next instruction. The actual commit syscalls are untouched.
function atCommitPhase(t, phase, action) {
  const spawn = childProcess.spawn;
  let reached = 0, error;
  t.mock.method(childProcess,'spawn',(...args) => {
    const child = spawn(...args);
    if (path.basename(args[0]).toLowerCase() !== 'powershell.exe' || !args[1].includes('-EncodedCommand')) return child;
    const notifications = createInterface({input:child.stdout});
    const output = new PassThrough();
    child.stdout = output;
    notifications.on('line',line => {
      if (line !== phase) {
        output.write(line + '\n');
        return;
      }
      reached++;
      Promise.resolve().then(() => action(child)).then(
        proceed => { if (proceed !== false) output.write(line + '\n'); },
        failure => { error = failure; child.kill(); },
      );
    });
    notifications.on('close',() => output.end());
    return child;
  });
  return () => {
    if (error) throw error;
    assert.equal(reached,1,'native worker reached ' + phase);
  };
}

test('Antigravity ACP installs and restores files without replacing concurrent saves', windowsCommitOnly, async t => {
  const scenarios = [
    {name:'edits an existing file', committed:true},
    {name:'creates a new file and its missing directory', create:true, missingParent:true, committed:true},
    {name:'save after Node preflight', phase:'ready', action:'save', code:'ACP_WRITE_CONFLICT'},
    {name:'same-byte replacement after Node preflight', phase:'ready', action:'replace', code:'ACP_WRITE_CONFLICT'},
    {name:'parent replacement after Node preflight', phase:'ready', action:'parent', code:'ACP_WRITE_CONFLICT'},
    {name:'open writable handle blocks the commit', phase:'ready', action:'occupied', code:'EBUSY'},
    {name:'read-only target rejects replacement', action:'readOnly', code:'EACCES'},
    {name:'new target appears after staging', phase:'staged', action:'create', create:true, code:'ACP_WRITE_CONFLICT'},
    {name:'save into the vacated name preserves both versions', phase:'displaced', action:'create', code:'ACP_WRITE_CONFLICT', recovery:'conflict'},
    {name:'save equal to the draft does not prove commit', phase:'displaced', action:'equal', code:'ACP_WRITE_CONFLICT', recovery:'conflict'},
    {name:'locked parent cannot be moved during installation', phase:'displaced', action:'moveLocked', committed:true},
    {name:'cancels before native commit', action:'cancelEarly', errorName:'AbortError'},
    {name:'cancels after displacement and restores an empty name', phase:'displaced', action:'cancel', errorName:'AbortError'},
    {name:'cancels with an external target and retains the original', phase:'displaced', action:'cancelOccupied', errorName:'AbortError', recovery:'cancelled'},
    {name:'late cancellation keeps the known commit', phase:'committed', action:'lateCancel', committed:true},
    {name:'native crash after displacement retains the original and journal', phase:'displaced', action:'crash', code:'ACP_WRITE_UNKNOWN', recovery:'unknown'},
    {name:'installed bytes without a worker receipt remain unknown', phase:'committed', action:'crashAfterInstall', code:'ACP_WRITE_UNKNOWN', recovery:'unknown'},
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.name, {timeout:30_000}, async st => {
      const controller = new AbortController();
      const name = '文档 space/note.txt';
      let outcome, occupied, external, checkPhase;
      const {provider,opts} = await fixture(st, async (method, _, notify, requestFile, request) => {
        if (method !== 'session/prompt') return;
        if (!scenario.create) assert.deepEqual(await requestFile('fs/read_text_file',name),{content:'original'});
        assert.equal((await approveEdit(request,name)).outcome.optionId,'allow');
        if (scenario.action === 'cancelEarly') controller.abort();
        try { outcome = await requestFile('fs/write_text_file',name,'agent draft'); }
        catch (error) { outcome = error; }
        notify(chunk('写入请求已结束'));
        return {stopReason:'end_turn'};
      });
      const parent = path.join(opts.project,'文档 space');
      const target = path.join(parent,'note.txt');
      const moved = path.join(opts.project,'moved');
      if (!scenario.missingParent) await fs.mkdir(parent);
      if (!scenario.create) await fs.writeFile(target,'original');
      if (scenario.action === 'readOnly') await fs.chmod(target,0o444);
      if (scenario.phase) {
        checkPhase = atCommitPhase(st,scenario.phase,async child => {
          switch (scenario.action) {
            case 'replace':
              await fs.rename(target,path.join(parent,'old.txt'));
              external = 'original';
              await fs.writeFile(target,external,{flag:'wx'});
              break;
            case 'parent':
              await fs.rename(parent,moved);
              await fs.mkdir(parent);
              external = 'external save';
              await fs.writeFile(target,external,{flag:'wx'});
              break;
            case 'save':
              external = 'external save';
              await fs.writeFile(target,external);
              break;
            case 'occupied':
              occupied = await fs.open(target,'r+');
              break;
            case 'create':
            case 'equal':
            case 'cancelOccupied':
              external = scenario.action === 'equal' ? 'agent draft' : 'external save';
              await fs.writeFile(target,external,{flag:'wx'});
              if (scenario.action === 'cancelOccupied') controller.abort();
              break;
            case 'moveLocked':
              await assert.rejects(fs.rename(parent,moved));
              break;
            case 'cancel':
              await assert.rejects(fs.lstat(target),{code:'ENOENT'});
              controller.abort();
              break;
            case 'lateCancel':
              controller.abort();
              break;
            case 'crash':
            case 'crashAfterInstall':
              assert.equal(child.kill(),true);
              return false;
          }
        });
      }
      let result;
      try {
        result = await provider.runAntigravity({...opts,role:{access:'write'},signal:controller.signal,prompt:'修改隔离文件'});
      } finally {
        await occupied?.close();
        if (scenario.action === 'readOnly') await fs.chmod(target,0o644);
      }
      checkPhase?.();
      if (scenario.committed) assert.deepEqual(outcome,{});
      else if (scenario.code) assert.equal(outcome?.code,scenario.code,outcome?.stack);
      else assert.equal(outcome?.name,scenario.errorName,outcome?.stack);
      assert.deepEqual(result.files,[]);
      const receipts = result.unverifiedFileChanges || [];
      if (scenario.committed) assert.deepEqual(receipts,[{committed:true,paths:[name]}]);
      else assert.equal(receipts.some(receipt => receipt.committed),false);
      const stages = await stagesIn(parent);
      if (scenario.recovery) {
        assert.equal(stages.length,1);
        const stage = path.join(parent,stages[0]);
        assert.deepEqual(receipts,[{status:scenario.recovery,
          ...(scenario.recovery==='conflict'?{conflictStage:'commit-write'}:{}),recoveryPath:stage,paths:[name]}]);
        assert.equal(await fs.readFile(path.join(stage,'original'),'utf8'),'original');
        assert.equal((await fs.readFile(path.join(stage,'target'),'utf8')).split('\n')[0],target);
        assert.ok(outcome.message.includes(stage));
      } else {
        assert.deepEqual(stages,[]);
        if (scenario.code === 'ACP_WRITE_CONFLICT' || scenario.code === 'EBUSY') {
          assert.deepEqual(receipts,[{status:'conflict',
            ...(scenario.code==='ACP_WRITE_CONFLICT'?{conflictStage:'commit-write'}:{}),paths:[name]}]);
        }
      }
      if (scenario.action === 'crash') await assert.rejects(fs.lstat(target),{code:'ENOENT'});
      else assert.equal(await fs.readFile(target,'utf8'),
        scenario.committed || scenario.action === 'crashAfterInstall' ? 'agent draft' : external ?? 'original');
      if (scenario.action === 'parent') {
        assert.equal(await fs.readFile(path.join(moved,'note.txt'),'utf8'),'original');
        assert.deepEqual(await stagesIn(moved),[]);
      }
    });
  }
});

test('Antigravity ACP binds permission and writes to the observed target version and ordinary path', async t => {
  for (const scenario of ['save before approval','save after approval','unapproved hard-link alias','approved hard-link target','directory junction']) {
    await t.test(scenario,async st => {
      const name = 'note.txt';
      let rejected, permission;
      const {provider,opts} = await fixture(st,async (method,_,notify,requestFile,request) => {
        if (method !== 'session/prompt') return;
        assert.deepEqual(await requestFile('fs/read_text_file',name),{content:'original'});
        if (scenario === 'save before approval') await fs.writeFile(target,'external save');
        permission = (await approveEdit(request,name)).outcome.optionId;
        if (scenario === 'save after approval') await fs.writeFile(target,'external save');
        if (scenario === 'unapproved hard-link alias') await fs.link(target,path.join(opts.project,'alias.txt'));
        if (permission === 'allow') {
          await assert.rejects(requestFile('fs/write_text_file',
            scenario === 'unapproved hard-link alias' ? 'alias.txt' :
            scenario === 'directory junction' ? 'junction/note.txt' : name,'agent draft'),
          error => { rejected = error; return true; });
        }
        notify(chunk('写入请求已结束'));
        return {stopReason:'end_turn'};
      });
      const target = path.join(opts.project,name);
      await fs.writeFile(target,'original');
      if (scenario === 'approved hard-link target') await fs.link(target,path.join(opts.project,'alias.txt'));
      if (scenario === 'directory junction') await fs.symlink(opts.project,path.join(opts.project,'junction'),'junction');
      const result = await provider.runAntigravity({...opts,role:{access:'write'},prompt:'修改隔离文件'});
      assert.equal(permission,['save before approval','approved hard-link target'].includes(scenario) ? 'deny' : 'allow');
      if (permission === 'allow') {
        assert.equal(rejected?.code,scenario === 'save after approval' && process.platform === 'win32' ? 'ACP_WRITE_CONFLICT' :
          scenario === 'save after approval' ? 'ENOTSUP' : 'EACCES');
      }
      const bytes = scenario.startsWith('save ') ? 'external save' : 'original';
      assert.equal(await fs.readFile(target,'utf8'),bytes);
      if (scenario.includes('hard-link')) assert.equal(await fs.readFile(path.join(opts.project,'alias.txt'),'utf8'),bytes);
      assert.deepEqual(result.files,[]);
      assert.equal((result.unverifiedFileChanges || []).some(receipt => receipt.committed),false);
      assert.deepEqual(await stagesIn(opts.project),[]);
    });
  }
});

test('Antigravity ACP recognizes a slash-prefixed Windows drive path for the same project file', windowsCommitOnly, async t => {
  let target, outside;
  const alias = file => '/' + file.replaceAll('\\', '/');
  const {provider,opts} = await fixture(t,async (method,_,notify,requestFile,request) => {
    if (method !== 'session/prompt') return;
    const requestEdit = paths => request('session/request_permission', {
      toolCall:{kind:'edit',locations:paths.map(path => ({path}))},
      options:[{kind:'allow_once',optionId:'allow'},{kind:'reject_once',optionId:'deny'}],
    });
    const spelling = alias(target);
    assert.deepEqual(await requestFile('fs/read_text_file',spelling),{content:'original'});
    assert.equal((await requestEdit(['note.txt',spelling])).outcome.optionId,'allow');
    assert.equal((await requestEdit([alias(outside)])).outcome.optionId,'deny');
    await assert.rejects(requestFile('fs/read_text_file',alias(outside)),/项目目录以外/u);
    await assert.rejects(requestFile('fs/write_text_file',alias(outside),'unexpected'),/项目目录以外/u);
    await assert.rejects(requestFile('fs/read_text_file',spelling+':alternate'),/常规 Windows 路径/u);
    notify({sessionUpdate:'tool_call',toolCallId:'same-path',kind:'edit',locations:[{path:'note.txt'},{path:spelling}]});
    await requestFile('fs/write_text_file',spelling,'updated');
    notify(chunk('fixture-done'));
    return {stopReason:'end_turn'};
  });
  const project = path.join(opts.project,'project');
  await fs.mkdir(project);
  target = path.join(project,'note.txt');
  outside = path.join(opts.project,'outside.txt');
  await Promise.all([fs.writeFile(target,'original'),fs.writeFile(outside,'unchanged')]);
  const result = await provider.runAntigravity({...opts,project,role:{access:'write'},prompt:'核对项目内的路径表示'});
  assert.equal(result.text,'fixture-done');
  assert.equal(await fs.readFile(target,'utf8'),'updated');
  assert.equal(await fs.readFile(outside,'utf8'),'unchanged');
  assert.deepEqual(result.unverifiedFileChanges.find(call => call.toolCallId==='same-path')?.paths,['note.txt']);
});

test('Antigravity ACP shares observed file versions across Windows path casing for the same existing file', windowsCommitOnly, async t => {
  const {provider,opts} = await fixture(t, async (method, _, notify, requestFile) => {
    if (method !== 'session/prompt') return;
    assert.deepEqual(await requestFile('fs/read_text_file', 'normal-note.txt'), {content:'first line\nsecond line\n'});
    await assert.rejects(requestFile('fs/write_text_file', 'other-note.txt', 'unexpected'), {code:'EACCES'});
    assert.deepEqual(await requestFile('fs/write_text_file', 'Normal-Note.TXT', 'first line edited\nsecond line\n'), {});
    await assert.rejects(requestFile('fs/write_text_file', 'normal-note.txt', 'without re-read'), {code:'EACCES'});
    assert.deepEqual(await requestFile('fs/read_text_file', 'Normal-Note.TXT'), {content:'first line edited\nsecond line\n'});
    assert.deepEqual(await requestFile('fs/write_text_file', 'normal-note.txt', 'first line edited\nsecond line edited\n'), {});
    notify(chunk('fixture-done'));
    return {stopReason:'end_turn'};
  });
  const project = path.join(opts.project, 'project');
  await fs.mkdir(project);
  const target = path.join(project, 'normal-note.txt');
  const other = path.join(project, 'other-note.txt');
  await Promise.all([
    fs.writeFile(target, 'first line\nsecond line\n'),
    fs.writeFile(other, 'other untouched\n'),
  ]);
  const result = await provider.runAntigravity({...opts, project, role:{access:'write'}, prompt:'使用不同大小写连续编辑同一个项目文件'});
  assert.equal(result.text, 'fixture-done');
  assert.equal(await fs.readFile(target, 'utf8'), 'first line edited\nsecond line edited\n');
  assert.equal(await fs.readFile(other, 'utf8'), 'other untouched\n');
  assert.deepEqual(result.unverifiedFileChanges.filter(record => record.committed), [
    {committed:true, paths:['Normal-Note.TXT']},
    {committed:true, paths:['normal-note.txt']},
  ]);
});

test('Antigravity keeps native tool reports and observed client commits distinct', windowsCommitOnly, async t => {
  const updates = [];
  const {provider,opts} = await fixture(t, async (method, _, notify, requestFile, request, onResponse) => {
    if (method !== 'session/prompt') return;
    const update = data => notify({sessionUpdate:'tool_call_update', ...data});
    update({toolCallId:'native-move', status:'completed', rawInput:{destinationPath:'moved.bin'}});
    update({toolCallId:'native-move', status:'in_progress', kind:'move', rawInput:{sourcePath:'source.bin'}});
    await fs.rename(path.join(opts.project,'source.bin'),path.join(opts.project,'moved.bin'));
    update({toolCallId:'native-move', status:'failed', locations:[]});
    update({toolCallId:'native-move', status:'completed', rawInput:{destinationPath:'moved.bin'}});
    await fs.rm(path.join(opts.project,'deleted.bin'));
    update({toolCallId:'native-delete', kind:'delete', status:'failed', locations:[{path:'deleted.bin'}]});
    await fs.writeFile(path.join(opts.project,'native.bin'),'edited natively');
    update({toolCallId:'native-edit', kind:'edit', status:'completed', content:[{type:'diff',path:'native.bin'}]});

    const denied = {toolCallId:'outside', kind:'edit', locations:[{path:'../outside.txt'}]};
    assert.deepEqual(await request('session/request_permission',{
      toolCall:denied, options:[{kind:'allow_once',optionId:'allow'},{kind:'reject_once',optionId:'deny'}],
    }), {outcome:{outcome:'selected',optionId:'deny'}});
    await assert.rejects(requestFile('fs/write_text_file','../outside.txt','denied'), /项目目录以外/u);
    update({toolCallId:'outside', status:'completed'});
    update({toolCallId:'cancelled', kind:'edit', status:'cancelled', locations:[{path:'cancelled.txt'}]});
    update({toolCallId:'no-path', kind:'delete', status:'completed'});

    for (const [name, draft] of [['note.txt','draft'],['note.txt','draft'],['unchanged.txt','一样']]) {
      await requestFile('fs/read_text_file',name);
      await requestFile('fs/write_text_file',name,draft);
    }
    assert.equal((await approveEdit(request,'empty.txt')).outcome.optionId,'allow');
    await requestFile('fs/write_text_file','empty.txt','');
    await assert.rejects(requestFile('fs/write_text_file','note.txt',null), /无效的文件内容/u);
    for (const toolCallId of ['same-path','another-call']) {
      update({toolCallId, kind:'edit', status:'completed', locations:[{path:'note.txt'}]});
      update({toolCallId, status:'failed'});
    }
    update({toolCallId:'no-op', kind:'edit', status:'completed', locations:[{path:'unchanged.txt'}]});
    update({toolCallId:'read', status:'completed', locations:[{path:'read.txt'}]});
    update({toolCallId:'read', kind:'read'});
    notify({sessionUpdate:'tool_call_update',toolCallId:'different-session',kind:'edit',status:'completed',
      locations:[{path:'wrong-session.txt'}]},'other-session');
    notify(chunk('请求处理完毕'));
    onResponse();
    update({toolCallId:'late', status:'completed', content:[{type:'diff',path:'late.txt'}]});
    return {stopReason:'end_turn'};
  });
  for (const [name, bytes] of [['note.txt','prior'],['unchanged.txt','一样'],['source.bin','source'],['deleted.bin','delete']]) {
    await fs.writeFile(path.join(opts.project,name),bytes);
  }
  const result = await provider.runAntigravity({...opts,role:{access:'write'},prompt:'处理文件',onUpdate:patch=>updates.push(patch)});
  assert.deepEqual(result.files,[]);
  assert.deepEqual(updates.flatMap(patch=>patch.files || []),[]);
  const {unverifiedFileChanges} = result;
  assert.deepEqual(unverifiedFileChanges.filter(record=>!record.committed).map(({toolCallId,kinds,paths})=>[toolCallId,kinds[0],paths]), [
    ['native-move','move',['moved.bin','source.bin']],
    ['native-delete','delete',['deleted.bin']],
    ['native-edit','edit',['native.bin']],
    ['outside','edit',['../outside.txt']],
    ['cancelled','edit',['cancelled.txt']],
    ['no-path','delete',[]],
    ['same-path','edit',['note.txt']],
    ['another-call','edit',['note.txt']],
    ['no-op','edit',['unchanged.txt']],
    ['late',undefined,['late.txt']],
  ]);
  assert.deepEqual(unverifiedFileChanges.filter(record=>record.committed),[
    {committed:true,paths:['note.txt']},
    {committed:true,paths:['unchanged.txt']},
    {committed:true,paths:['empty.txt']},
  ]);
  assert.equal(await fs.readFile(path.join(opts.project,'note.txt'),'utf8'),'draft');
  assert.equal(await fs.readFile(path.join(opts.project,'unchanged.txt'),'utf8'),'一样');
  assert.equal(await fs.readFile(path.join(opts.project,'empty.txt'),'utf8'),'');
  assert.equal(await fs.readFile(path.join(opts.project,'moved.bin'),'utf8'),'source');
  await assert.rejects(fs.stat(path.join(opts.project,'deleted.bin')),{code:'ENOENT'});
});

test('Antigravity retains a commit when cleanup and the enclosing prompt both fail', windowsCommitOnly, async t => {
  const updates = [];
  let stage;
  const {provider,opts} = await fixture(t, async (method, _, notify, requestFile, request) => {
    if (method !== 'session/prompt') return;
    assert.equal((await approveEdit(request,'committed.txt')).outcome.optionId,'allow');
    assert.deepEqual(await requestFile('fs/write_text_file','committed.txt','draft'),{});
    notify({sessionUpdate:'tool_call',toolCallId:'possible-delete',kind:'delete',status:'in_progress',
      locations:[{path:'other.txt'}]});
    return {stopReason:'cancelled'};
  });
  const checkPhase = atCommitPhase(t,'committed',async () => {
    const stages = await stagesIn(opts.project);
    assert.equal(stages.length,1);
    stage = path.join(opts.project,stages[0]);
    await fs.writeFile(path.join(stage,'external.txt'),'keep',{flag:'wx'});
  });
  await assert.rejects(provider.runAntigravity({...opts,role:{access:'write'},prompt:'处理文件',onUpdate:patch=>updates.push(patch)}), error=>{
    assert.match(error.message,/cancelled/u);
    assert.deepEqual(error.files,[]);
    assert.deepEqual(error.unverifiedFileChanges,[
      {committed:true,recoveryPath:stage,paths:['committed.txt']},
      {toolCallId:'possible-delete',kinds:['delete'],paths:['other.txt']},
    ]);
    return true;
  });
  checkPhase();
  assert.equal(await fs.readFile(path.join(stage,'external.txt'),'utf8'),'keep');
  assert.deepEqual(updates.flatMap(patch=>patch.files || []),[]);
  assert.equal(await fs.readFile(path.join(opts.project,'committed.txt'),'utf8'),'draft');
});

async function workbenchCrashFixture(root, fault) {
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const cp = require('node:child_process');
  const project = path.join(root,'project');
  const pause = threadId => {
    fs.writeFileSync(path.join(root,'checkpoint'),threadId,{flush:true});
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);
  };
  os.homedir = () => root;
  const store = new (require('./desktop/core/store.cjs').Store)(path.join(root,'state.sqlite'));
  const save = store.save.bind(store);
  let writingThread;
  store.save = thread => {
    if (thread.runs.some(run=>run.steps.some(step=>step.unverifiedFileChanges?.some(receipt=>receipt.committed)))) {
      if (fault === 'before-persist') pause(thread.id);
      writingThread = thread.id;
    }
    save(thread);
  };
  if (fault === 'after-ack') {
    const spawn = cp.spawn;
    cp.spawn = (...args) => {
      const worker = spawn(...args);
      const end = worker.stdin.end.bind(worker.stdin);
      worker.stdin.end = (data,...rest) => data === 'ack\n'
        ? end(data,()=>pause(writingThread))
        : end(data,...rest);
      return worker;
    };
  }
  const rpc = require('./desktop/core/rpc.cjs');
  rpc.openRpc = options => ({
    stopped:new Promise(()=>{}),
    close:async()=>{},
    async request(method) {
      if (method === 'initialize') return {protocolVersion:1};
      if (method === 'session/new') return {sessionId:'crash',modes:{currentModeId:'default',availableModes:[{id:'default'}]}};
      if (method !== 'session/prompt') throw new Error(method);
      await options.onRequest('fs/read_text_file',{sessionId:'crash',path:'note.txt'});
      await options.onRequest('fs/write_text_file',{sessionId:'crash',path:'note.txt',content:'draft'});
      return new Promise(()=>{}); // Never persist a normal end-of-turn receipt.
    },
  });
  const {runAntigravity} = require('./desktop/core/antigravity-provider.cjs');
  const {Engine} = require('./desktop/core/engine.cjs');
  const engine = new Engine(store,{runStep:call=>runAntigravity({
    ...call,binary:'fixture',role:{...call.role,model:'',effort:''},
  })});
  await engine.setProject(project);
  await engine.send({text:'@开发工程师 请修改 note.txt，不要委派。',modelOverrides:{developer:{provider:'antigravity'}}});
}

test('a workbench process crash leaves a persisted commit or a locatable original', windowsCommitOnly, async t => {
  for (const fault of ['before-persist','after-ack']) {
    await t.test(fault,{timeout:30_000},async st => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-agy-crash-'));
      st.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
      const project = path.join(root,'project');
      const target = path.join(project,'note.txt');
      await fs.mkdir(project);
      await fs.writeFile(target,'original');
      const source = '('+workbenchCrashFixture.toString()+')(process.argv[1],process.argv[2]).catch(error=>{console.error(error);process.exit(1);})';
      const workbench = childProcess.spawn(process.execPath,['-e',source,root,fault],{
        cwd:path.join(__dirname,'../..'),windowsHide:true,stdio:['ignore','ignore','pipe'],
      });
      let diagnostic = '';
      workbench.stderr.setEncoding('utf8').on('data',data=>{diagnostic += data;});
      const exited = new Promise((resolve,reject)=>{
        workbench.once('close',resolve);
        workbench.once('error',reject);
      });
      let threadId;
      try {
        const deadline = Date.now()+12_000;
        while (Date.now()<deadline && !threadId && workbench.exitCode===null) {
          threadId = await fs.readFile(path.join(root,'checkpoint'),'utf8').catch(error=>{
            if (error.code!=='ENOENT') throw error;
            return '';
          });
          if (!threadId) await delay(25);
        }
        assert.ok(threadId,diagnostic || 'workbench did not reach the crash checkpoint');
        assert.equal(workbench.kill(),true);
      } finally {
        if (workbench.exitCode===null && workbench.signalCode===null) workbench.kill();
        await exited;
      }
      assert.equal(await fs.readFile(target,'utf8'),'draft');
      if (fault==='after-ack') {
        const deadline = Date.now()+4000;
        while (Date.now()<deadline && (await stagesIn(project)).length) await delay(25);
        assert.deepEqual(await stagesIn(project),[]);
      }
      const reopened = new Store(path.join(root,'state.sqlite'));
      try {
        const step = reopened.readArchivedThread(threadId).runs[0].steps.find(step=>step.roleId==='developer');
        const [receipt] = step.unverifiedFileChanges;
        assert.equal(step.state,'interrupted');
        assert.deepEqual(receipt.paths,['note.txt']);
        if (fault==='before-persist') {
          assert.equal(receipt.status,'unknown');
          assert.equal(receipt.committed,undefined);
          assert.equal(path.dirname(receipt.recoveryPath),project);
          assert.equal(await fs.readFile(path.join(receipt.recoveryPath,'original'),'utf8'),'original');
          assert.equal((await fs.readFile(path.join(receipt.recoveryPath,'target'),'utf8')).split('\n')[0],target);
        } else {
          assert.equal(receipt.committed,true);
          assert.equal(receipt.status,undefined);
          assert.equal(receipt.recoveryPath,undefined);
          assert.equal(receipt.recoveryPending,undefined);
        }
      } finally {reopened.close();}
    });
  }
});

test('the workbench stores unverified Antigravity paths across a failed turn without claiming the rejected write', windowsCommitOnly, async t => {
  const {provider,opts} = await fixture(t, async (method, _, notify, requestFile) => {
    if (method !== 'session/prompt') return;
    await requestFile('fs/read_text_file','rejected.txt');
    await assert.rejects(requestFile('fs/write_text_file','rejected.txt','draft'),{code:'EBUSY'});
    notify({sessionUpdate:'tool_call_update',toolCallId:'rejected',kind:'edit',status:'completed',
      locations:[{path:'rejected.txt'}]});
    // A concurrent workspace change is visible to the workbench snapshot,
    // independently of which path the provider claims it edited.
    await fs.writeFile(path.join(opts.project,'external.txt'),'saved elsewhere');
    return {stopReason:'cancelled'};
  });
  const target = path.join(await fs.realpath(opts.project),'rejected.txt');
  await fs.writeFile(target,'original');
  let occupied;
  const checkPhase = atCommitPhase(t,'ready',async () => { occupied = await fs.open(target,'r+'); });
  const store = new Store(path.join(opts.project,'state.sqlite'));
  const engine = new Engine(store,{runStep:call=>provider.runAntigravity({
    ...call,binary:opts.binary,role:{...call.role,model:'',effort:''},
  })});
  try {
    await engine.setProject(opts.project);
    const ids = await engine.send({text:'@开发工程师 请修改 rejected.txt 的内容，不要委派。',
      modelOverrides:{developer:{provider:'antigravity'}}});
    const {run} = engine.resolve(ids);
    for (let i=0;i<500 && (['queued','running'].includes(run.state) || engine.active.has(run.id));i++) await delay(10);
    const saved = store.readArchivedThread(ids.threadId).runs.find(item=>item.id===run.id).steps[0];
    checkPhase();
    assert.equal(saved.state,'failed');
    assert.deepEqual(saved.files,['external.txt']);
    assert.equal(saved.changeEvidence.source,'workspace');
    assert.deepEqual(saved.unverifiedFileChanges,[
      {status:'conflict',paths:['rejected.txt']},
      {toolCallId:'rejected',kinds:['edit'],paths:['rejected.txt']},
    ]);
    assert.equal(await fs.readFile(target,'utf8'),'original');
  } finally {
    await occupied?.close();
    await engine.stop();store.close();
  }
});

test('Antigravity commit-stage ACP_WRITE_CONFLICT before empty end_turn preserves conflict diagnostics, confirmed writes, and board reason', windowsCommitOnly, async t => {
  const confirmedName = 'confirmed.txt';
  const targetName = 'target.txt';
  const reply = '文件处理已结束。';
  const warning = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 52m28s.';
  const scenarios = [
    {name:'empty reply', text:'', state:'failed', kind:'empty'},
    {name:'normal reply', text:reply, state:'completed'},
    {name:'standalone quota warning', text:warning, state:'failed', kind:'quota'},
  ];
  for (const scenario of scenarios) await t.test(scenario.name, async st => {
    let promptCalls = 0;
    const {provider,opts} = await fixture(st, async (method, _, notify, requestFile, request) => {
      if (method !== 'session/prompt') return;
      promptCalls++;
      if (promptCalls===2) {
        await requestFile('fs/read_text_file',targetName);
        await fs.writeFile(target,'external save during retry');
        assert.equal((await approveEdit(request,targetName)).outcome.optionId,'deny');
        return {stopReason:'end_turn'};
      }
      assert.equal((await approveEdit(request,confirmedName)).outcome.optionId,'allow');
      assert.deepEqual(await requestFile('fs/write_text_file',confirmedName,'confirmed draft'),{});
      assert.equal((await approveEdit(request,targetName)).outcome.optionId,'allow');
      await fs.writeFile(target,'external save');
      await assert.rejects(requestFile('fs/write_text_file',targetName,'rejected draft'),{code:'ACP_WRITE_CONFLICT'});
      if (scenario.text) notify(chunk(scenario.text));
      return {stopReason:'end_turn'};
    });
    const confirmed = path.join(opts.project,confirmedName);
    const target = path.join(opts.project,targetName);
    await fs.writeFile(confirmed,'original confirmed');
    await fs.writeFile(target,'original target');
    const store = new Store(path.join(opts.project,'state.sqlite'));
    const engine = new Engine(store,{runStep:call=>provider.runAntigravity({
      ...call,binary:opts.binary,role:{...call.role,model:'',effort:''},
    })});
    try {
      await engine.setProject(opts.project);
      const ids = await engine.send({text:'@开发工程师 请修改 confirmed.txt 和 target.txt，不要委派。',
        modelOverrides:{developer:{provider:'antigravity'}}});
      const {run} = engine.resolve(ids);
      for (let i=0;i<500 && (['queued','running'].includes(run.state) || engine.active.has(run.id));i++) await delay(10);
      assert.equal(run.state,scenario.state,run.error);
      const archived = store.readArchivedThread(ids.threadId);
      const saved = archived.runs.find(item=>item.id===run.id).steps.find(step=>step.roleId==='developer');
      assert.equal(promptCalls,1);
      assert.equal(saved.access,'write');
      assert.equal(saved.state,scenario.state,saved.error);
      assert.equal(saved.failure?.kind,scenario.kind);
      assert.deepEqual(saved.unverifiedFileChanges,[
        {committed:true,paths:[confirmedName]},
        {status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:[targetName]},
      ]);
      assert.equal(await fs.readFile(confirmed,'utf8'),'confirmed draft');
      assert.equal(await fs.readFile(target,'utf8'),'external save');

      if (scenario.kind === 'empty') {
        assert.equal(saved.error,antigravityEmptyAfterDenial);
        assert.equal(saved.failure.observedPermissionDenial,true);
        assert.deepEqual(saved.failure.denialReasons,['write-conflict']);
        const row = getTaskBoard([archived]).find(item=>item.runId===run.id);
        assert.equal(row.status,'attention');
        assert.equal(row.stepId,saved.id);
        assert.match(row.reason,/Antigravity 未返回正文。.*授权检查或提交写入时检测到版本冲突/u);
        assert.equal(saved.changeEvidence.source,'workspace');
        assert.match(saved.diff,/external save/u);
        assert.deepEqual(row.conflictFiles,[{file:targetName,stageLabel:'发生阶段：提交写入',reasonLabel:'具体变化：文件内容已变化',diffFile:targetName}]);

        engine.retry({...ids,stepId:saved.id});
        for (let i=0;i<500 && (['queued','running'].includes(run.state) || engine.active.has(run.id));i++) await delay(10);
        assert.equal(promptCalls,2);
        assert.equal(run.state,'failed',run.error);
        const retried = store.readArchivedThread(ids.threadId);
        const next = retried.runs.find(item=>item.id===run.id).steps.find(step=>step.id===saved.id);
        assert.equal(next.attempt,2);
        assert.deepEqual(next.attemptHistory[0].unverifiedFileChanges,saved.unverifiedFileChanges);
        assert.deepEqual(next.unverifiedFileChanges,[
          {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:[targetName]},
        ]);
        assert.equal(next.changeEvidence.source,'workspace');
        assert.match(next.diff,/external save during retry/u);
        assert.deepEqual(getTaskBoard([retried]).find(item=>item.runId===run.id).conflictFiles,
          [{file:targetName,stageLabel:'发生阶段：编辑授权检查',reasonLabel:'具体变化：文件内容已变化',diffFile:targetName}]);
        assert.equal(await fs.readFile(confirmed,'utf8'),'confirmed draft');
        assert.equal(await fs.readFile(target,'utf8'),'external save during retry');
      } else {
        assert.equal(saved.failure?.denialReasons,undefined);
        assert.equal(saved.failure?.observedPermissionDenial,undefined);
        if (scenario.kind === 'quota') {
          assert.equal(saved.failure.recoverableKind,'quota');
          assert.equal(saved.rawOutput,warning);
        } else {
          assert.equal(saved.output,reply);
        }
      }
    } finally {
      await engine.stop();store.close();
    }
  });
});

test('a confirmed same-content commit and oversized receipts remain visible on retry and in read-only review', windowsCommitOnly, async t => {
  const name = 'same-before.txt';
  const nativeCalls = [20, ...Array(18).fill(1)].map((segments,index)=>({
    toolCallId:`native-${index}`, kinds:['edit'],
    paths:Array.from({length:segments},(_,part)=>`reported/${index}-${part}-${'x'.repeat(225)}.txt`),
  }));
  const unverified = [{committed:true,paths:[name]}, ...nativeCalls];
  let call, attempts = 0, writerId, retryEntries, reviewEntries;
  function checkExcerpt(prompt,heading,limit,location) {
    const lines = prompt.split('\n');
    const start = lines.findIndex(line=>line.startsWith(heading));
    assert.notEqual(start,-1);
    const json = lines[start+1];
    const entries = JSON.parse(json);
    assert.ok(json.length<=limit);
    assert.ok(entries.length>1 && entries.length<unverified.length);
    assert.deepEqual(entries[0],{步骤:writerId,尝试:1,记录:unverified[0]});
    assert.deepEqual(entries,unverified.filter(record=>entries.some(entry=>
      entry.记录.committed===record.committed && entry.记录.toolCallId===record.toolCallId
    )).map(record=>({步骤:writerId,尝试:1,记录:record})));
    assert.match(lines[start+2],new RegExp(`已省略 ${unverified.length-entries.length} 条待验证记录`,'u'));
    assert.ok(lines[start+2].includes(location));
    return entries.length;
  }
  const {provider,opts} = await fixture(t, async (method, params, notify, requestFile) => {
    if (method !== 'session/prompt') return;
    const prompt = params.prompt[0].text;
    if (call.schema?.properties.tasks) {
      notify(chunk(JSON.stringify({reply:'分工',tasks:[
        {key:'dev',role:'developer',goal:'处理文件',after:[]},
        {key:'review',role:'reviewer',goal:'核对文件回执',after:['dev']},
      ]})));
    } else if (call.role.id === 'developer') {
      if (++attempts === 1) {
        for (const {toolCallId,paths} of nativeCalls) {
          notify({sessionUpdate:'tool_call_update',toolCallId,kind:'edit',status:'completed',
            locations:paths.map(path=>({path}))});
        }
        await requestFile('fs/read_text_file',name);
        assert.deepEqual(await requestFile('fs/write_text_file',name,'same as draft'),{});
        return {stopReason:'cancelled'};
      }
      retryEntries = checkExcerpt(prompt,'先前尝试的文件变更待验证',2500,`步骤 ${writerId} 的「尝试记录」`);
      notify(chunk('已核对当前文件'));
    } else if (call.role.id === 'reviewer') {
      assert.equal(call.role.access,'read');
      reviewEntries = checkExcerpt(prompt,'Antigravity 文件变更待验证',4000,'上游步骤的「文件变更待验证」及「尝试记录」');
      assert.ok(prompt.includes(JSON.stringify({步骤:writerId,职位:'开发工程师'}).slice(0,-1)));
      await assert.rejects(requestFile('fs/write_text_file',name,'unexpected'),/无权写入/u);
      notify(chunk(JSON.stringify({verdict:'unverified',summary:'文件回执仍待验证',checks:[]})));
    } else {
      notify(chunk('已汇总'));
    }
    return {stopReason:'end_turn'};
  });
  const target = path.join(await fs.realpath(opts.project),name);
  await fs.writeFile(target,'same as draft');
  const store = new Store(path.join(opts.project,'state.sqlite'));
  const engine = new Engine(store,{runStep:options=>{
    call=options;
    return provider.runAntigravity({...options,binary:opts.binary,role:{...options.role,model:'',effort:''}});
  }});
  try {
    await engine.setProject(opts.project);
    const ids = await engine.send({text:'@开发工程师 @审查员 请修改 same-before.txt，审查员只读核对。',
      developThenReview:true, modelOverrides:{developer:{provider:'antigravity'},reviewer:{provider:'antigravity'}}});
    const {run} = engine.resolve(ids);
    const wait = async () => {
      for (let i=0;i<500 && (['queued','running'].includes(run.state) || engine.active.has(run.id));i++) await delay(10);
    };
    const archivedWriter = () => store.readArchivedThread(ids.threadId).runs.find(item=>item.id===run.id)
      .steps.find(step=>step.roleId==='developer');
    await wait();
    const failed = archivedWriter();
    assert.equal(failed.state,'failed');
    assert.equal(await fs.readFile(target,'utf8'),'same as draft');
    assert.deepEqual(failed.files,[]);
    assert.deepEqual(failed.unverifiedFileChanges,unverified);

    writerId = failed.id;
    engine.retry({...ids,stepId:failed.id});
    await wait();
    const retried = archivedWriter();
    assert.equal(retried.state,'completed');
    assert.equal(attempts,2);
    assert.ok(reviewEntries>retryEntries);
    assert.equal(retried.unverifiedFileChanges,undefined);
    assert.deepEqual(retried.attemptHistory[0].unverifiedFileChanges,unverified);
    assert.equal(await fs.readFile(target,'utf8'),'same as draft');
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

test('a revoked reference after loading an Antigravity session stops the prompt before compaction',async t=>{
  let verified=0;
  const {provider,opts,history}=await fixture(t,(method,params,notify)=>{
    if(method==='session/resume') notify(commands('compact'));
  });
  await assert.rejects(provider.compactAntigravity({...opts,beforeCompact(){
    assert.ok(history.some(call=>call.method==='session/resume'));
    verified++;
    throw new Error('经验授权已撤销');
  }}),/经验授权已撤销/);
  assert.equal(verified,1);
  assert.ok(!history.some(call=>call.method==='session/prompt'));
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
