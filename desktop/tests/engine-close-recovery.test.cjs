'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {setImmediate:turn}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {Automations}=require('../core/automations.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {config,until}=require('./fixtures/long-goal.cjs');

const read=(store,id)=>JSON.parse(store.db.prepare('SELECT body FROM threads WHERE id=?').get(id).body);
const text='@审查员 只读核对项目进度，禁止二次委派。';

async function station(t,disk) {
  const temp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'ad-exit-drain-'));
  const project=path.join(root,'project'),database=disk?path.join(root,'work.sqlite'):':memory:';
  await fs.mkdir(project);
  await fs.writeFile(path.join(project,'title.txt'),'保持原样',{flag:'wx'});
  const f={project,database,calls:[],aborts:0,dispatches:[],release:Promise.withResolvers()};
  const workflow={id:'audit',name:'隔离检查',project,text:'核对 title.txt',
    steps:[{id:'check',roleId:'developer',kind:'work',access:'write',goal:'按要求核对标题',dependsOn:[]}]};
  f.open=async()=>{
    const store=f.store=new Store(database);
    const engine=f.engine=new Engine(store,{async runStep(call) {
      call.beforePrompt(call.role);
      f.calls.push([call.role.id,call.role.access]);
      if(f.calls.length!==1) throw Error('不得重派已接收的任务');
      call.onUpdate?.({text:'正在核对'});
      call.signal.addEventListener('abort',()=>{f.aborts++;f.release.reject(Error('模拟工具收到停止信号'));},{once:true});
      return f.release.promise;
    }},()=>{},new ProposalWorkspaces(root,store.relayLock));
    engine.goalTrial=true;
    await engine.setProject(project);
    const service=f.service=new Automations({store,resolveWorkflow:async()=>structuredClone(workflow),
      dispatch:job=>{
        f.dispatches.push(job.source.occurrence);
        return job.workflow?engine.dispatchWorkflow(job):engine.dispatchAutomation(job);
      }});
    engine.isAutomationPaused=id=>!service.get(id).enabled;
    engine.pauseGoalRule=id=>{if(service.get(id).enabled) service.toggle(id,false);};
  };
  f.enqueue=async(name,goal)=>{
    const rule=await f.service.save({name,project,enabled:true,schedule:{type:'manual'},...(goal?
      {workflow:{id:workflow.id,values:{}},goal:config()}:{text,roleId:'reviewer'})});
    const ids=await f.service.run(rule.id);
    assert.equal(f.engine.resolve(ids).run.state,'queued');
    return {...ids,ruleId:rule.id,occurrence:f.service.get(rule.id).history[0].occurrence};
  };
  t.after(async()=>{
    f.release.resolve({text:'仅用于清理测试'});
    if(f.store?.db.isOpen) {
      await f.service?.stop();
      await f.engine?.stop();
      f.store.close();
    }
    assert.equal(path.dirname(root),temp);
    assert.match(path.basename(root),/^ad-exit-drain-[\w-]{6}$/);
    assert.equal(await fs.realpath(root),root);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  await f.open();
  return f;
}

function obstruct(f,first,mode) {
  const prior=read(f.store,first.threadId);
  if(mode==='write') {
    const {db}=f.store;
    db.exec('CREATE TEMP TABLE blocked_thread(id TEXT PRIMARY KEY)');
    db.prepare('INSERT INTO blocked_thread VALUES (?)').run(first.threadId);
    db.exec("CREATE TEMP TRIGGER refuse_save BEFORE UPDATE ON threads WHEN OLD.id IN (SELECT id FROM blocked_thread) "+
      "BEGIN SELECT RAISE(FAIL,'模拟本轮无法写入'); END");
  } else if(mode==='stale') {
    // An independent, committed cancellation owns this revision. The old
    // instance must neither overwrite it nor abandon unrelated shutdown work.
    const peer=new DatabaseSync(f.database);
    try {
      const run=prior.runs[0];
      const finishedAt=Date.now();
      Object.assign(run,{state:'cancelled',error:'另一工作台已停止本次任务',finishedAt});
      for(const step of run.steps) Object.assign(step,{state:'cancelled',finishedAt});
      if(run.goal) Object.assign(run.goal,{state:'cancelled',stage:'cancel',phase:'已取消',version:run.goal.version+1});
      assert.equal(peer.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify(prior),first.threadId).changes,1);
    } finally {peer.close();}
  }
  return prior;
}

for(const goal of [false,true]) for(const mode of ['normal','write','stale']) {
  test('shutdown drains an active request and both queued '+(goal?'goals':'tasks')+' · '+mode,async t=>{
    const f=await station(t,mode!=='normal');
    const active=await f.engine.send({text});
    await until(()=>f.calls.length,'等待模拟只读任务进入执行');
    const bad=await f.enqueue('先排队',goal),good=await f.enqueue('后排队',goal);
    const authoritative=obstruct(f,bad,mode);
    const dispatches=[bad.occurrence,good.occurrence];
    assert.deepEqual(f.dispatches,dispatches);
    assert.equal(f.engine.pending.length,2);
    let before,after;
    try {f.engine.beginClose();} catch(error) {before=error.code || error.message;}
    await f.service.stop();
    try {await f.engine.stop();} catch(error) {after=error.code || error.message;}
    const healthy=read(f.store,good.threadId).runs[0];
    assert.deepEqual({before,after,aborts:f.aborts,active:f.engine.active.size,pending:f.engine.pending.length,
      timers:f.engine.timers.size,busy:f.engine.busyProjects.size,healthy:healthy.state},
    {before:undefined,after:undefined,aborts:1,active:0,pending:0,timers:0,busy:0,
      healthy:goal?'interrupted':'cancelled'});
    assert.equal(f.engine.hasActiveWork(),false);
    assert.equal(f.engine.goalQueueTimer,null);
    assert.equal(read(f.store,active.threadId).runs[0].state,'cancelled');
    if(goal) {
      assert.equal(healthy.goal.state,'paused');
      assert.deepEqual(healthy.goal.actions,[]);
    }
    assert.deepEqual(f.calls,[['reviewer','read']]);
    if(mode==='normal') {
      assert.equal(read(f.store,bad.threadId).runs[0].state,healthy.state);
      return;
    }
    assert.deepEqual(read(f.store,bad.threadId),authoritative);
    assert.ok(f.engine.threadDetail(bad.threadId).storageError);
    f.store.close();
    await f.open();
    await f.engine.recoverDeliveries();
    await f.engine.recoverAutomationRuns();
    await Promise.all([f.service.tick(),f.service.tick()]);
    await turn();
    if(mode==='stale') assert.deepEqual(read(f.store,bad.threadId),authoritative);
    assert.deepEqual(read(f.store,good.threadId).runs[0],healthy);
    assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(f.store.threads.size,3);
    for(const task of [bad,good]) {
      const rule=f.service.get(task.ruleId);
      assert.equal(rule.pending,null);
      assert.deepEqual(rule.history.map(entry=>[entry.threadId,entry.runId,entry.occurrence]),
        [[task.threadId,task.runId,task.occurrence]]);
    }
    assert.deepEqual(f.dispatches,dispatches);
    assert.deepEqual(f.calls,[['reviewer','read']]);
    assert.equal(f.engine.hasActiveWork(),false);
    assert.equal(await fs.readFile(path.join(f.project,'title.txt'),'utf8'),'保持原样');
  });
}
