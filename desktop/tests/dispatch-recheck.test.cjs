'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

async function fixture(t) {
  const project=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-defer-')));
  const store=new Store(':memory:');
  const f={project,store,submissions:[],opened:0,paused:false};
  const engine=f.engine=new Engine(store,{cliIdentity:()=>({binary:'tool.exe',identity:{signature:f.signature || 'v1'}}),runStep:async input=>{
    f.opened++;
    if(f.openedHook) await f.openedHook(f);
    input.beforePrompt(input.role);
    f.submissions.push(input.role.access);
    return {text:'这是测试结果。'};
  }});
  engine.isAutomationPaused=()=>f.paused;
  await engine.setProject(project);
  t.after(async()=>{
    await engine.stop();
    store.close();
    assert.equal(path.dirname(project),await fs.realpath(os.tmpdir()));
    assert.match(path.basename(project),/^ad-defer-[\w-]{6}$/);
    await fs.rm(project,{recursive:true,force:true,maxRetries:3});
  });
  f.submit=async(mode='schedule',text='请修改 work.txt，禁止二次委派。')=>{
    if(mode==='direct') return engine.send({text:'@开发工程师 '+text});
    return engine.dispatchAutomation({project,text,roleId:'developer',source:{
      kind:'automation',id:'job',name:'本地验证',trigger:mode,occurrence:mode+':1',
    }});
  };
  f.run=async ref=>{
    const {run}=engine.resolve(ref);
    engine.setProjectBusy({project},false);
    engine.pump();
    const until=Date.now()+5000;
    while(engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
      assert.ok(Date.now()<until,'任务未结束');
      await delay(10);
    }
    return run;
  };
  return f;
}

const cases=[
  ['role disabled',f=>f.store.setRoleEnabled('developer',false)],
  ['access withdrawn',f=>f.store.updateRole({id:'developer',access:'read'})],
  ['role removed from project',f=>f.store.saveProjectTeam(f.project,{roleIds:['manager']})],
  ['project removed',f=>f.store.set('removedProjectsV1',[projectTeamKey(f.project)])],
  ['executable replaced',f=>f.store.set('tools',{codex:'another-tool.exe'})],
  ['program changed at the original path',f=>{f.signature='v2';}],
  ['schedule paused',f=>{f.paused=true;}],
];
for(const when of ['queued','tool open']) for(const [label,change] of cases) {
  test(label+' while '+when+' blocks submission with no automatic retry',async t=>{
    const f=await fixture(t);
    f.engine.setProjectBusy(f,true);
    const ref=await f.submit();
    if(when==='queued') await change(f);
    else f.openedHook=change;
    const run=await f.run(ref);
    assert.deepEqual(f.submissions,[]);
    assert.equal(f.opened,when==='queued'?0:1);
    assert.equal(run.state,'failed');
    assert.match(run.steps[0].error,/停用|不再属于|写入权限|删除|已暂停|配置已变化/);
    assert.equal(run.steps[0].attempt,1);
  });
}
test('normal chat also rechecks access and a queued read can never be elevated',async t=>{
  const f=await fixture(t);
  f.engine.setProjectBusy(f,true);
  const write=await f.submit('direct');
  f.store.updateRole({id:'developer',access:'read'});
  assert.equal((await f.run(write)).state,'failed');
  assert.equal(f.opened,0);
  f.engine.setProjectBusy(f,true);
  const read=await f.submit('direct');
  f.store.updateRole({id:'developer',access:'write'});
  assert.equal((await f.run(read)).state,'completed');
  assert.deepEqual(f.submissions,['read']);
});

test('explicit manual runs of a paused schedule retain their own authorization',async t=>{
  const f=await fixture(t);
  f.paused=true;
  const run=await f.run(await f.submit('manual'));
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(f.submissions,['write']);
});
