'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const transport=require('../core/rpc.cjs');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {CodexWorkspaceRoutingError}=require('../core/provider-errors.cjs');

const project=fs.realpathSync(path.resolve(__dirname,'../sample'));
const role={provider:'codex',access:'read',model:'first',effort:''};
const threadId='isolated-thread';
const turnId='current-turn';
const denied=[
  ['item/commandExecution/requestApproval',{decision:'decline'}],
  ['item/fileChange/requestApproval',{decision:'decline'}],
  ['item/permissions/requestApproval',{permissions:{},scope:'turn'}],
  ['applyPatchApproval',{decision:'abort'}],
  ['execCommandApproval',{decision:'abort'}],
];

// Intercept only the local RPC boundary. Exercise the provider's real
// approval/turn matching and the normal Engine recovery paths together.
function simulatedProvider(t,run) {
  const mock=t.mock.method(transport,'openRpc',handlers=>({
    notify(){},async close(){},stopped:transport.deferred().promise,
    async request(method,params) {
      if(method==='initialize' || method==='thread/unsubscribe') return {};
      if(method==='thread/start' || method==='thread/resume') {
        return {thread:{id:threadId,cwd:project},model:params.model || 'first',sandbox:{type:'readOnly'}};
      }
      assert.equal(method,'turn/start');
      return run(handlers);
    },
  }));
  const modulePath=require.resolve('../core/codex-provider.cjs'),previous=require.cache[modulePath];
  delete require.cache[modulePath];
  try {return require(modulePath).runCodex;}
  finally {
    mock.mock.restore();
    if(previous) require.cache[modulePath]=previous;
    else delete require.cache[modulePath];
  }
}

test('Codex preserves each observed denial even when the connection drops before turn/start acknowledgement',async t=>{
  for(const [method,expected] of denied) {
    const provider=simulatedProvider(t,handlers=>{
      assert.deepEqual(handlers.onRequest(method,{conversationId:threadId,turnId}),expected);
      throw new Error('network ECONNRESET');
    });
    await assert.rejects(provider({binary:'fixture',role,project,prompt:'只读核对',onUpdate:()=>{}}),
      {message:'network ECONNRESET',observedPermissionDenial:true});
  }
});

test('a denial followed by a routing error cannot silently reopen a fresh Codex session',async t=>{
  const provider=simulatedProvider(t,handlers=>{
    handlers.onRequest('item/permissions/requestApproval',{threadId});
    throw new Error('workspace routing discovery failed');
  });
  await assert.rejects(provider({binary:'fixture',role,project,prompt:'只读核对',onUpdate:()=>{}}),
    error=>!(error instanceof CodexWorkspaceRoutingError) && error.observedPermissionDenial===true);
});

test('automation and model groups never turn a failed denied Codex request into another dispatch',async t=>{
  for(const kind of ['automation','group']) for(const mode of ['denied','untagged','other-thread','other-turn']) {
    await t.test(kind+' / '+mode,async t=>{
      let calls=0;
      const current=mode==='denied' || mode==='untagged';
      const provider=simulatedProvider(t,handlers=>{
        calls++;
        handlers.onNotify('turn/started',{threadId,turn:{id:turnId}});
        const reply=handlers.onRequest('item/fileChange/requestApproval',{
          threadId:mode==='other-thread'?'different-thread':threadId,
          turnId:mode==='other-turn'?'different-turn':mode==='untagged'?undefined:turnId,
        });
        assert.deepEqual(reply,{decision:'decline'});
        const turn=calls===1?{id:turnId,status:'failed',error:{message:'network ECONNRESET'}}:
          {id:turnId,status:'completed',items:[{type:'agentMessage',id:'msg',phase:'final_answer',text:'核对完毕'}]};
        handlers.onNotify('turn/completed',{threadId,turn});
        return {turn:{id:turnId}};
      });
      const store=new Store(':memory:');
      const engine=new Engine(store,{
        listModels:async()=>({models:[{id:'first'},{id:'second'}],defaultModel:'first'}),
        runStep:options=>provider({...options,binary:'fixture'}),
      });
      t.after(async()=>{await engine.stop();store.close();});
      await engine.setProject(project);
      const text='@开发工程师 只读分析当前项目，不要委派。';
      let ids;
      if(kind==='group') {
        store.saveProjectTeam(project,{roleIds:['developer'],profiles:{developer:{provider:'codex',model:'first'}},
          modelGroups:{developer:{enabled:true,allowCrossProvider:false,allowPaid:false,maxRetries:2,
            candidates:[{provider:'codex',model:'second'}]}}});
        ids=await engine.send({text});
      } else {
        ids=await engine.dispatchAutomation({project,text,roleId:'developer',source:{kind:'automation',name:'只读检查',
          id:'rule',occurrence:'manual:fixture',recoveryPolicy:{maxRetries:2}}});
      }
      const {run}=engine.resolve(ids);
      const deadline=Date.now()+6000;
      while(['queued','running'].includes(run.state) || engine.active.has(run.id)) {
        assert.ok(Date.now()<deadline,'等待模型调用完成');
        await delay(5);
      }
      const step=store.readArchivedThread(ids.threadId).runs[0].steps[0];
      assert.equal(step.access,'read');
      assert.equal(calls,current?1:2);
      assert.equal(run.state,current?'failed':'completed',run.error);
      assert.equal(run.recovery?.used || 0,current?0:1);
      if(current) {
        assert.equal(step.failure.observedPermissionDenial,true);
        assert.equal(step.failure.recoverableKind,undefined);
        assert.match(step.error,/ECONNRESET/);
      } else {
        assert.equal(step.attemptHistory[0].failure.observedPermissionDenial,undefined);
        assert.equal(step.output,'核对完毕');
      }
    });
  }
});
