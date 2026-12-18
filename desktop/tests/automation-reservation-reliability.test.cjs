'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

const primary={provider:'codex',model:'alpha',effort:''};
const backup={provider:'antigravity',model:'beta',effort:''};

async function setup(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-reserved-')));
  const store=new Store(':memory:');
  const f={root,store,calls:[],probes:[]};
  const engine=f.engine=new Engine(store,{
    listModels:async({provider})=>{
      f.probes.push(provider);
      await f.probing?.();
      return {provider,models:[{id:'alpha'},{id:'beta'}],defaultModel:provider==='codex'?'alpha':'beta'};
    },
    runStep:async request=>{
      await f.opening?.();
      request.beforePrompt?.(request.role);
      f.calls.push(request);
      if(f.calls.length===1) {
        if(f.partial) request.onUpdate({text:'只收到半条'});
        throw new Error('HTTP 401 login required');
      }
      return {text:'完成'};
    },
  });
  t.after(async()=>{await engine.stop();store.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3});});
  await engine.setProject(root);
  store.saveProjectTeam(root,{roleIds:['developer','reviewer'],profiles:{developer:primary}});
  return f;
}

function snapshot(f) {
  const role=f.store.rolesForRun(undefined,f.root).find(item=>item.id==='developer');
  const prior={attempt:1,state:'failed',access:'read',requested:{...primary},...primary,error:'network timeout',
    failure:{kind:'network',recoverableKind:'network'}};
  const step={id:'step',roleId:role.id,role,kind:'work',dependsOn:[],attempt:2,state:'interrupted',
    access:'read',...primary,attemptHistory:[prior]};
  const event={stepId:step.id,attempt:2,reason:'network',from:{...primary},to:{...primary},status:'reserved'};
  const source={kind:'automation',id:'demo',occurrence:'only',recoveryPolicy:{maxRetries:1}};
  const run={id:'run',state:'interrupted',roles:[role],steps:[step],source,recovery:{used:1,maxRetries:1,events:[event]}};
  const thread={id:'thread',runs:[run],project:f.root};
  return {thread,run,step,event,prior,source};
}

test('startup accepts only a matching unsubmitted automation reservation with its debit and authorization intact',async t=>{
  const f=await setup(t);
  const accepted=[];
  f.engine.enqueue=(_,run)=>accepted.push(run);
  const cases=[
    ({source})=>delete source.recoveryPolicy,
    ({event})=>event.reason='permission',
    ({event})=>event.kind='bad',
    ({run})=>run.recovery.used=run.recovery.maxRetries=0,
    ({run})=>run.recovery.used=0,
    ({prior})=>prior.failure.observedPermissionDenial=true,
    ({prior})=>prior.failure.sawReplyText=true,
    ({prior})=>prior.output='partial',
    ({prior})=>prior.failure.unverifiedTurn=true,
    ({step})=>step.attemptHistory=[],
    ({event})=>event.to.model='other',
    ({step,prior})=>{step.access=prior.access='write';prior.unverifiedFileChanges=[{path:'partial.txt'}];},
    ({step})=>step.dependsOn=['missing'],
    ({event,step})=>{event.to.model=step.model=step.role.model='other';},
    ({event})=>event.startedAt=Date.now(),
    ({run})=>run.relayPause={state:'paused'},
    ()=>f.store.set('removedProjectsV1',[projectTeamKey(f.root)]),
    ()=>f.store.saveProjectTeam(f.root,{roleIds:['reviewer']}),
    ()=>f.store.set('automations.v1',[{id:'demo',enabled:true,project:f.root,roleId:'developer'}]),
  ];
  const failures=[];
  for(const change of [null,...cases]) {
    f.store.settings.delete('automations.v1');
    f.store.set('removedProjectsV1',[]);
    f.store.saveProjectTeam(f.root,{roleIds:['developer','reviewer'],profiles:{developer:primary}});
    const state=snapshot(f);
    change?.(state);
    f.store.save(state.thread);
    if(f.engine.recoverAutomationRuns()!==(change?0:1)) failures.push(String(change));
  }
  assert.deepEqual(failures,[]);
  assert.equal(accepted.length,1);
  assert.deepEqual(f.calls,[]);
});

test('partial replies and changes to a live automation rule block fallback even after reservation',async t=>{
  for(const mode of ['partial','policy','role','dispatch','normal']) await t.test(mode,async t=>{
    const f=await setup(t);
    const policy={maxRetries:1,fallback:backup};
    const rule={id:'demo',enabled:true,roleId:'developer',project:f.root,recoveryPolicy:policy};
    f.store.set('automations.v1',[rule]);
    f.partial=mode==='partial';
    if(mode==='policy') f.probing=()=>f.store.set('automations.v1',[{...rule,recoveryPolicy:null}]);
    if(mode==='role') f.probing=()=>f.store.saveProjectTeam(f.root,{roleIds:['reviewer']});
    if(mode==='dispatch') f.opening=()=>{
      if(f.calls.length) f.store.set('automations.v1',[{...rule,recoveryPolicy:null}]);
    };
    const ids=await f.engine.dispatchAutomation({project:f.root,text:'仅查看，不要修改文件。',roleId:'developer',
      source:{kind:'automation',id:'demo',name:'隔离测试',occurrence:'single',recoveryPolicy:policy}});
    const {run}=f.engine.resolve(ids);
    const deadline=Date.now()+5000;
    while(['queued','running'].includes(run.state) || f.engine.active.has(run.id)) {
      assert.ok(Date.now()<deadline,'自动化未按时结束');
      await delay(5);
    }
    assert.equal(f.calls.length,mode==='normal'?2:1,run.error);
    assert.equal(run.state,mode==='normal'?'completed':'failed',run.error);
  });
});
