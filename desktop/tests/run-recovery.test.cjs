'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {Workflows}=require('../core/workflows.cjs');

const fallback={provider:'antigravity',model:'backup',effort:'low'};
const catalog={defaultModel:'backup',models:[{id:'backup',efforts:['low']},{id:'another',efforts:[]}]};
const fixed={kind:'automation',id:'rule-recovery',name:'恢复试验',occurrence:'only'};
const policy=(maxRetries=2,choice=fallback)=>({maxRetries,...(choice?{fallback:{...choice}}:{})});

async function fixture(t,runStep,options={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-recovery-'));
  const first=path.join(root,'source'),next=path.join(root,'target');
  await Promise.all([fs.mkdir(first),fs.mkdir(next)]);
  const store=new Store(path.join(root,'state.sqlite'));
  const engine=new Engine(store,{listModels:async()=>catalog,runStep,...options});
  await engine.setProject(first);
  t.after(async()=>{await engine.stop();store.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:40});});
  return {root,first,next,store,engine};
}
function sendRule(f,recoveryPolicy,overrides={}) {
  return f.engine.dispatchAutomation({project:f.first,roleId:'reviewer',text:'独立核对本轮任务，不再委派。',
    ...overrides,source:{...fixed,...(recoveryPolicy?{recoveryPolicy}:{}),...overrides.source}});
}
async function settle(engine,ids) {
  for(let i=0;i<600;i++) {
    const {run}=engine.resolve(ids);
    if(!['queued','running'].includes(run.state) && !engine.active.has(run.id)) return run;
    await delay(8);
  }
  throw new Error('run did not settle');
}
function gate() {
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

test('fixed-workflow automation switches only the failed writer and gives the replacement fresh upstream, partial files and a fresh native session',async t=>{
  const calls=[];
  const f=await fixture(t,async call=>{
    const first=call.project===f.first;
    calls.push([first?'source':'target',call.role.id,call.role.provider,call.role.access]);
    if(call.schema?.properties.tasks) return {text:JSON.stringify({reply:'开始来源任务',tasks:[
      {key:'design',role:'designer',goal:'提供具体标题',after:[]},
      {key:'page',role:'developer',goal:'把标题写入 receipt.md',after:['design']},
      {key:'review',role:'reviewer',goal:'读取交付并核对',after:['page']},
    ]})};
    if(call.role.id==='designer') return {text:first?'SOURCE-TITLE':'CURRENT-UPSTREAM-PROOF'};
    if(call.role.id==='developer') {
      const file=path.join(call.project,first?'receipt.md':'new.md');
      if(!first && call.role.provider==='codex') {
        await fs.writeFile(file,'partial');
        call.onUpdate({model:'actual-primary',effort:'medium',sessionId:'failed-native',files:['new.md'],diff:'+partial'});
        const error=new Error('HTTP 429 quota exhausted');error.providerOutput='raw evidence from CLI';throw error;
      }
      if(!first) {
        assert.equal(call.sessionId,undefined);assert.equal(call.role.model,'backup');assert.equal(call.role.effort,'low');
        assert.ok(call.prompt.includes('CURRENT-UPSTREAM-PROOF'));assert.ok(call.prompt.includes('new.md'));assert.ok(call.prompt.includes('从中断处继续'));
        assert.ok(call.prompt.includes('不发起 CLI 登录、账号授权、额度兑换或重置'));
        assert.equal(await fs.readFile(file,'utf8'),'partial');
        const {recovery}=Array.from(f.store.threads.values()).at(-1).runs[0];
        assert.equal(recovery.used,1);assert.equal(recovery.events[0].status,'running');
      }
      await fs.writeFile(file,'verified');
      return {text:first?'来源已交付':'FRESH-REPLACEMENT-WRITER',model:first?'original':'backup',effort:first?'':'low',sessionId:first?'native-source':'new-native'};
    }
    if(call.role.id==='reviewer') {
      if(!first) assert.ok(call.prompt.includes('FRESH-REPLACEMENT-WRITER'));
      return {text:JSON.stringify({verdict:'pass',summary:'独立通过',checks:['已读取文件']})};
    }
    return {text:'已交付'};
  });
  const original=await f.engine.send({text:'请先准备标题，再制作 receipt.md 并审查。',acceptance:{path:'receipt.md',contains:'verified',freshness:'changed'}});
  assert.equal((await settle(f.engine,original)).state,'completed');
  const workflows=new Workflows({store:f.store}),saved=workflows.save({source:original});
  const flow=workflows.resolve({id:saved.id,values:{filename:'new.md'}},{project:f.next});
  const chosen=policy();
  const runId=await f.engine.dispatchWorkflow({project:f.next,workflow:flow,source:{...fixed,recoveryPolicy:chosen}});
  chosen.fallback.model='mutated-after-dispatch';
  const run=await settle(f.engine,runId);
  assert.equal(run.state,'completed',run.error);assert.equal(run.recovery.used,1);assert.equal(run.recovery.maxRetries,2);
  const [event]=run.recovery.events,write=run.steps.find(s=>s.roleId==='developer');
  assert.deepEqual([event.status,event.reason,event.stepId,event.roleName,event.attempt],['completed','quota',write.id,write.roleName,2]);
  assert.deepEqual(event.from,{provider:'codex',model:'actual-primary',effort:'medium'});assert.deepEqual(event.to,fallback);assert.deepEqual(event.effective,fallback);
  assert.equal(write.attemptHistory.length,1);assert.equal(write.attemptHistory[0].failure.kind,'quota');assert.equal(write.attemptHistory[0].rawOutput,'raw evidence from CLI');
  assert.deepEqual(write.attemptHistory[0].files,['new.md']);assert.equal(write.attemptHistory[0].sessionId,'failed-native');assert.equal(write.sessionId,'new-native');
  assert.deepEqual(calls.filter(c=>c[0]==='target').map(c=>c.slice(1)),[
    ['designer','antigravity','read'],['developer','codex','write'],['developer','antigravity','write'],['reviewer','codex','read'],['manager','codex','read'],
  ]);
  assert.equal(run.deliveryChecks.at(-1).state,'passed');assert.equal(run.recovery.manualContinuationAt,undefined);
  assert.equal(f.store.roles.find(r=>r.id==='developer').provider,'codex');
});

test('network failures preserve the same CLI session, repeated network failures can change to the explicit fallback, and the total budget is never exceeded',async t=>{
  const calls=[];
  const f=await fixture(t,async call=>{
    calls.push([call.role.provider,call.sessionId]);
    if(calls.length===1) call.onUpdate({sessionId:'resume-network'});
    throw new Error('ECONNRESET socket disconnected');
  });
  const run=await settle(f.engine,await sendRule(f,policy(2)));
  assert.equal(run.state,'failed');assert.equal(run.recovery.used,2);assert.equal(run.recovery.lastStop.reason,'budget');
  assert.deepEqual(calls,[['codex',undefined],['codex','resume-network'],['antigravity',undefined]]);
  assert.deepEqual(run.recovery.events.map(e=>[e.reason,e.status,e.attempt]),[['network','failed',2],['network','failed',3]]);
  assert.equal(run.steps[0].attemptHistory.length,2);
});

test('login, quota, region and model limitations never blindly retry the restricted profile or choose an unconfigured replacement',async t=>{
  const errors=['HTTP 401 login required','HTTP 429 quota exhausted','403 PERMISSION_DENIED user location is not supported','unknown model','Antigravity 要求完成账号验证（Verification Required）。'];
  const reasons=['login','quota','region','model','verification'];let error;
  const calls=[];
  const f=await fixture(t,async call=>{calls.push(call.role.provider);throw new Error(error);});
  for(const [i,value] of errors.entries()) {
    error=value;const run=await settle(f.engine,await sendRule(f,policy(3),{source:{occurrence:String(i)}}));
    assert.equal(run.recovery.used,1);assert.equal(run.recovery.events[0].reason,reasons[i]);
    assert.equal(run.recovery.lastStop.reason,'no-fallback');assert.deepEqual(calls.splice(0),['codex','antigravity']);
  }
  const bad=await settle(f.engine,await sendRule(f,policy(2,{...fallback,model:'not-in-catalog'}),{source:{occurrence:'unlisted'}}));
  assert.equal(bad.recovery.used,0);assert.deepEqual(calls.splice(0),['codex']);
  const without=await settle(f.engine,await sendRule(f,policy(2,null),{source:{occurrence:'no-fallback'}}));
  assert.equal(without.recovery.used,0);assert.equal(without.recovery.lastStop.reason,'no-fallback');
});

test('feature is opt-in; permission errors, word matches in a rejected review, failed deliverables and inappropriate fallback permissions do not retry',async t=>{
  let behavior='throw',message='network timeout';const calls=[];
  const f=await fixture(t,async call=>{
    calls.push(call.role.provider);
    if(behavior==='ok') return {text:'响应结束'};
    if(behavior==='rejectReview'){
      if(call.schema?.properties.tasks) return {text:JSON.stringify({reply:'执行',tasks:[{key:'writer',role:'developer',goal:'更新文件',after:[]},{key:'r',role:'reviewer',goal:'核验',after:['writer']}]})};
      if(call.schema?.properties.verdict) return {text:JSON.stringify({verdict:'unverified',summary:'证据里写 network timeout，需核对',checks:[]})};
      return {text:'写作完成'};
    }
    throw new Error(message);
  });
  const plain=await settle(f.engine,await sendRule(f,null));assert.equal(plain.recovery,undefined);assert.equal(calls.length,1);
  message='EACCES permission denied while checking network';const denied=await settle(f.engine,await sendRule(f,policy(),{source:{occurrence:'denied'}}));
  assert.equal(denied.recovery.used,0);assert.equal(denied.steps[0].attempt,1);
  message='quota exhausted';f.store.set('cliAdaptersV1',[{id:'reader-cli',access:['read']}]);
  const restricted=await settle(f.engine,await sendRule(f,policy(2,{provider:'reader-cli',model:'backup',effort:''}),
    {roleId:'developer',source:{occurrence:'read-only'}}));
  assert.equal(restricted.recovery.used,0);assert.equal(restricted.recovery.lastStop.reason,'no-fallback');assert.ok(!calls.includes('reader-cli'));
  behavior='ok';
  const acceptance=await settle(f.engine,await sendRule(f,policy(),{source:{occurrence:'acceptance',acceptance:{path:'missing.md'}}}));
  assert.equal(acceptance.recovery.used,0);assert.equal(acceptance.deliveryChecks.at(-1).state,'failed');
  behavior='rejectReview';
  const review=await settle(f.engine,await sendRule(f,policy(),{roleId:'manager',text:'请分工更新并审查。',source:{occurrence:'review'}}));
  assert.equal(review.state,'failed');assert.equal(review.recovery.used,0);assert.equal(review.steps.find(s=>s.kind==='review').attempt,1);
});

test('pause, shutdown, user stop and two racing deliveries cannot send extra replacement calls',async t=>{
  const catalogStarted=gate(),release=gate();let hold=false,paused=false;const calls=[];
  const f=await fixture(t,async call=>{calls.push(call.role.provider);throw new Error('HTTP 429');},{
    listModels:async({signal})=>{
      if(hold) {catalogStarted.resolve();await Promise.race([release.promise,new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))]);}
      return catalog;
    },
  });
  f.engine.isAutomationPaused=()=>paused;
  f.engine.onChange=()=>{if([...f.store.threads.values()].some(th=>th.runs.some(r=>r.recovery?.events.at(-1)?.status==='reserved'))) paused=true;};
  const [one,two]=await Promise.all([sendRule(f,policy()),sendRule(f,policy())]);assert.deepEqual(one,two);
  const stopped=await settle(f.engine,one);assert.deepEqual(calls,['codex']);
  assert.equal(stopped.recovery.events[0].status,'cancelled');assert.equal(stopped.recovery.lastStop.reason,'paused');
  paused=false;f.engine.onChange=()=>{};hold=true;
  const id=await sendRule(f,policy(),{source:{occurrence:'stop'}});
  await catalogStarted.promise;f.engine.cancel(id);
  const cancelled=await settle(f.engine,id);assert.equal(cancelled.state,'cancelled');assert.equal(cancelled.recovery.used,0);
  const catalogClosing=gate();f.engine.adapters.listModels=async({signal})=>{
    catalogClosing.resolve();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return catalog;
  };
  const next=await sendRule(f,policy(),{source:{occurrence:'shutdown'}});
  await catalogClosing.promise;await f.engine.stop();
  assert.equal(f.engine.resolve(next).run.state,'cancelled');assert.equal(f.engine.resolve(next).run.recovery.used,0);
  assert.deepEqual(calls,['codex','codex','codex']);release.resolve();
});

test('SQLite snapshots before and after CLI start resume a paid but unsent attempt once and leave an uncertain request for manual action',async t=>{
  const files={},original=[];
  const f=await fixture(t,async call=>{
    original.push(call.role.provider);
    if(call.role.provider==='codex') throw new Error('HTTP 401 login required');
    return {text:'交付成功',model:'backup'};
  });
  f.engine.onChange=()=>{
    const status=[...f.store.threads.values()][0]?.runs[0].recovery?.events[0]?.status;
    if(!['reserved','running'].includes(status) || files[status]) return;
    files[status]=path.join(f.root,status+'.sqlite');
    f.store.db.prepare('VACUUM INTO ?').run(files[status]);
  };
  const ids=await sendRule(f,policy(1));assert.equal((await settle(f.engine,ids)).state,'completed');assert.deepEqual(original,['codex','antigravity']);
  for(const status of ['reserved','running']) {
    const store=new Store(files[status]),calls=[];
    const engine=new Engine(store,{listModels:async()=>catalog,runStep:async call=>{calls.push(call.role.provider);return {text:'冷启交付',model:'backup'};}});
    try {
      const first=await engine.recoverAutomationRuns(),second=await engine.recoverAutomationRuns();assert.equal(second,0);
      const {run}=engine.resolve(ids);
      if(status==='reserved') {
        assert.equal(first,1);assert.equal((await settle(engine,ids)).state,'completed');assert.deepEqual(calls,['antigravity']);
        assert.equal(run.recovery.events[0].status,'completed');
      } else {
        assert.equal(first,0);assert.equal(run.state,'interrupted');assert.deepEqual(calls,[]);
        assert.equal(run.recovery.events[0].status,'interrupted');
        engine.retry({...ids,stepId:run.steps[0].id,expectedAttempt:2});
        assert.equal(run.recovery.manualContinuationAt,undefined);
        assert.equal((await settle(engine,ids)).state,'completed');assert.deepEqual(calls,['antigravity']);
        assert.ok(run.recovery.manualContinuationAt);
      }
      assert.equal(run.recovery.used,1);assert.equal(run.recovery.events.length,1);
    } finally {await engine.stop();store.close();}
  }
});

test('simultaneous independent CLI failures share a single run budget and release no downstream summary on an unresolved failure',async t=>{
  let readers=0,invocations=0;const both=gate(),order=[];
  const f=await fixture(t,async call=>{
    if(call.schema?.properties.tasks) return {text:JSON.stringify({reply:'同时核对',tasks:[
      {key:'a',role:'designer',goal:'整理交互指标',after:[]},
      {key:'b',role:'reviewer',goal:'整理审查指标',after:[]},
    ]})};
    invocations++;order.push(call.role.id);
    if(invocations<=2) {
      if(++readers===2) both.resolve();
      await both.promise;throw new Error('HTTP 503 service temporarily unavailable');
    }
    return {text:'当前步骤恢复'};
  });
  const id=await sendRule(f,policy(1,null),{roleId:'manager',text:'请两位同事各自核对指标。'});
  const run=await settle(f.engine,id);
  assert.equal(run.state,'failed');assert.equal(run.recovery.used,1);assert.equal(run.recovery.events.length,1);
  assert.equal(run.recovery.events[0].reason,'network');assert.equal(run.recovery.lastStop.reason,'budget');
  assert.deepEqual(order,['designer','reviewer','designer']);assert.equal(run.steps.at(-1).state,'queued');
});

test('a manually requested correction after a recovered CLI and a failed file check is marked only when its CLI is actually invoked',async t=>{
  let count=0;
  const f=await fixture(t,async call=>{
    count++;
    if(count===1) throw new Error('unknown model');
    if(count===3) {await fs.writeFile(path.join(call.project,'proof.md'),'ok');}
    return {text:'已完成 CLI 步骤',model:call.role.model};
  });
  const ids=await sendRule(f,policy(),{roleId:'developer',source:{acceptance:{path:'proof.md',freshness:'changed'}}});
  const run=await settle(f.engine,ids);
  assert.equal(run.state,'failed');assert.equal(run.recovery.events[0].status,'completed');
  assert.equal(run.recovery.manualContinuationAt,undefined);assert.equal(run.deliveryChecks.at(-1).state,'failed');
  const repaired=f.engine.remediateDelivery({...ids,expectedCheckAt:run.deliveryChecks.at(-1).checkedAt});
  assert.equal(run.recovery.manualContinuationAt,undefined);assert.equal(repaired.stepIds.length,1);
  assert.equal((await settle(f.engine,ids)).state,'completed');
  assert.equal(count,3);assert.ok(run.recovery.manualContinuationAt);assert.equal(run.recovery.used,1);
  assert.deepEqual(run.deliveryChecks.map(c=>c.state),['failed','passed']);
});
