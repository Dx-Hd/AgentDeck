'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {backup}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {Automations}=require('../core/automations.cjs');

const command={pluginId:'fixture',commandId:'inspect'};
const workflow={id:'fixture'};
const scheduled={name:'定时检查',text:'只读检查项目状态。',roleId:'reviewer',schedule:{type:'interval',minutes:1}};
const minute=60_000;

async function fixture(t,{database=':memory:',root}={}) {
  const scratch=root || await fs.mkdtemp(path.join(os.tmpdir(),'ad-scheduled-'));
  const project=await fs.realpath(scratch);
  const store=new Store(database);
  const f={store,project,now:0,dispatches:[],calls:[],prepared:0};
  const engine=new Engine(store,{async runStep({role}) {
    f.calls.push(role.access);
    return {text:'只读检查完毕'};
  }});
  const rules=new Automations({
    store,now:()=>f.now,
    resolveCommand:async()=>{
      f.prepared++;
      await f.resolve?.();
      return {text:scheduled.text};
    },
    resolveWorkflow:async()=>({id:'fixture',name:'流程',project,text:scheduled.text,
      steps:[{id:'read',kind:'work',roleId:'reviewer',goal:'只读检查',access:'read',dependsOn:[]}]}),
    dispatch:async job=>{
      f.dispatches.push(job.source.occurrence);
      return job.workflow?engine.dispatchWorkflow(job):engine.dispatchAutomation(job);
    },
  });
  t.after(async()=>{
    await rules.stop();
    await engine.stop();
    store.close();
    if(!root) await fs.rm(scratch,{recursive:true,force:true,maxRetries:3});
  });
  f.engine=engine;
  f.rules=rules;
  f.save=async input=>(await rules.save({...scheduled,project,...input})).id;
  return f;
}

function assertSkipped(f,id) {
  const {history,pending}=f.rules.get(id);
  assert.equal(pending,null);
  assert.equal(history.length,1);
  assert.equal(history[0].state,'skipped');
  assert.match(history[0].error,/暂停|退出/);
  assert.equal(history[0].runId,'');
  assert.equal(f.store.threads.size,0);
  assert.equal(f.engine.pending.length,0);
  assert.equal(f.engine.active.size,0);
  assert.equal(f.rules.inFlight.size,0);
  assert.deepEqual(f.calls,[]);
}

function timedGoal(deadline) {
  return {version:2,deadline,durationMinutes:30,parallelism:1,decompose:false,allowedPaths:[],prohibited:[],
    maxRounds:1,maxReworks:0,maxActions:3,acceptance:{version:1,items:[
      {id:'inspect',text:'回复含只读检查',kind:'reply',replyContains:'只读检查',required:true},
    ]}};
}

test('a scheduled goal needs an eligible future slot and cannot be enabled or manually sent after its original deadline',async t=>{
  const f=await fixture(t);
  const base=f.now=Date.now();
  for(const span of [1,minute]) {
    await assert.rejects(f.save({workflow,goal:timedGoal(base+span)}),/截止/);
    assert.equal(f.rules.rules.length,0);
  }
  const id=await f.save({workflow,goal:timedGoal(base+minute+1),enabled:false});
  f.now=base+2*minute;
  await assert.rejects(Promise.resolve().then(()=>f.rules.toggle(id,true)),/截止/);
  await assert.rejects(f.rules.run(id),/截止/);
  assert.equal(f.rules.get(id).history.length,0);
  assert.equal(f.rules.get(id).enabled,false);
  assert.equal(f.rules.hasScheduled(),false);
  assert.deepEqual(f.dispatches,[]);
  assert.deepEqual(f.calls,[]);
});

test('restoring the original folder does not clear a pending review or create a new delivery',async t=>{
  const f=await fixture(t),project=path.join(f.project,'store');
  await fs.mkdir(project);
  const id=await f.save({project});
  await fs.rename(project,project+'-old');
  await fs.mkdir(project);
  await assert.rejects(f.rules.run(id),/重新核对/);
  await fs.rename(project,project+'-changed');
  await fs.rename(project+'-old',project);
  const rule=f.rules.snapshot().rules[0];
  assert.equal(rule.projectReviewRequired,true);
  await assert.rejects(Promise.resolve().then(()=>f.rules.toggle(id,true)),/重新核对/);
  await assert.rejects(f.rules.run(id),/重新核对/);
  assert.deepEqual(f.rules.get(id).history,rule.history);
  assert.equal(f.calls.length,0);
  const review=f.rules.reviewProject({id,editVersion:rule.editVersion});
  await f.rules.save({...rule,projectReview:{version:review.version,confirmed:true}});
  await f.rules.run(id);
  assert.equal(f.dispatches.length,1);
});

test('when a computer wakes late only one missed pre-deadline slot is recorded, with no repeated dispatch or quota query',async t=>{
  const f=await fixture(t);
  const base=f.now=Date.now();
  const id=await f.save({workflow,goal:timedGoal(base+3*minute),codexReservePercent:20});
  let quota=0;
  f.rules.readCodexQuota=async()=>{quota++;return {status:'unknown'};};
  f.now=base+20*minute;
  for(let n=0;n<4;n++) {
    await Promise.all([f.rules.tick(),f.rules.tick()]);
    f.now+=minute;
  }
  assert.equal(quota,0);
  assert.deepEqual(f.dispatches,[]);
  const rule=f.rules.get(id);
  assert.equal(rule.enabled,false);
  assert.equal(rule.nextAt,null);
  assert.equal(rule.history.length,1);
  assert.equal(rule.history[0].at,base+2*minute);
  assert.equal(rule.history[0].state,'skipped');
  assert.match(rule.history[0].error,/截止/);
  assert.equal(f.rules.hasScheduled(),false);
  assert.equal(f.store.threads.size,0);
  assert.equal(f.rules.present(rule).goalWindow,'expired');
});

test('the deadline is rechecked after asynchronous workflow resolution, including a manual request',async t=>{
  for(const manual of [true,false]) await t.test(manual?'manual':'schedule',async t=>{
    const f=await fixture(t);
    const base=f.now=Date.now();
    const id=await f.save({workflow,goal:timedGoal(base+2*minute)});
    const start=Promise.withResolvers(),finish=Promise.withResolvers(),resolve=f.rules.resolveWorkflow;
    f.rules.resolveWorkflow=async(...args)=>{start.resolve();await finish.promise;return resolve(...args);};
    f.now+=minute;
    const working=manual?f.rules.run(id):f.rules.tick();
    await start.promise;
    f.now=base+2*minute;
    finish.resolve();
    await working;
    await f.rules.tick();
    const {pending,history,enabled}=f.rules.get(id);
    assert.deepEqual(f.dispatches,[]);
    assert.equal(pending,null);
    assert.equal(enabled,false);
    assert.ok(history.length>0 && history.every(entry=>entry.state==='skipped' && /截止/.test(entry.error)));
    assert.equal(f.store.threads.size,0);
  });
});

test('consuming the final scheduled slot keeps its live run valid but cannot advertise a later occurrence',async t=>{
  const f=await fixture(t);
  const base=f.now=Date.now();
  const id=await f.save({workflow,goal:timedGoal(base+minute+1)});
  const start=Promise.withResolvers(),finish=Promise.withResolvers();
  const dispatch=f.rules.dispatch;
  f.rules.dispatch=async input=>{
    start.resolve();
    await finish.promise;
    return dispatch(input);
  };
  f.now+=minute;
  const working=f.rules.tick();
  await start.promise;
  try {
    const rule=f.rules.get(id);
    assert.equal(rule.enabled,true);
    assert.equal(f.rules.hasScheduled(),true,'a reserved occurrence still needs background recovery');
    assert.equal(rule.nextAt,null);
    assert.equal(f.rules.present(rule).goalWindow,'last');
  } finally {finish.resolve();await working;}
  assert.deepEqual(f.dispatches,['schedule:'+(base+minute)]);
  assert.equal(f.rules.hasScheduled(),false);
  const receipt=f.rules.get(id).history[0];
  assert.ok(receipt.runId);
  f.now+=minute;
  await f.rules.tick();
  assert.equal(f.rules.get(id).enabled,false);
  assert.equal(f.rules.get(id).history.length,1);
  assert.equal(f.rules.get(id).history[0].runId,receipt.runId);
});

test('a delayed save or enable cannot revert a newer pause, enable a replacement or outlive shutdown',async t=>{
  for(const operation of ['save','enable','shutdown']) await t.test(operation,async t=>{
    const f=await fixture(t);
    const id=await f.save({workflow,enabled:operation!=='enable'});
    const start=Promise.withResolvers(),finish=Promise.withResolvers(),resolve=f.rules.resolveWorkflow;
    f.rules.resolveWorkflow=async(...args)=>{start.resolve();await finish.promise;return resolve(...args);};
    const pending=operation==='enable'?f.rules.toggle(id,true):f.save({id,workflow,name:'旧的请求',enabled:true});
    await start.promise;
    if(operation==='save') f.rules.toggle(id,false);
    if(operation==='enable') await f.save({id,name:'新规则',workflow:null,enabled:false});
    if(operation==='shutdown') await f.rules.stop();
    finish.resolve();
    await assert.rejects(pending,/已变化|退出/);
    assert.equal(f.rules.get(id).enabled,operation==='shutdown');
    assert.equal(f.rules.get(id).name,operation==='enable'?'新规则':scheduled.name);
    assert.equal(f.store.threads.size,0);
  });
});

test('an open rule editor must not undo a later pause or silently overwrite a replacement',async t=>{
  const f=await fixture(t);
  const id=await f.save({command});
  const draft=f.rules.snapshot().rules.find(rule=>rule.id===id);
  f.rules.toggle(id,false);
  await assert.rejects(f.rules.save({...draft,name:'旧编辑器里的设置'}),/规则.*变化/);
  assert.equal(f.rules.get(id).enabled,false);
  assert.equal(f.rules.get(id).name,scheduled.name);
  const current=f.rules.snapshot().rules.find(rule=>rule.id===id);
  assert.match(current.editVersion,/^[a-f0-9]{64}$/);
  assert.notEqual(current.editVersion,draft.editVersion);
  await f.rules.save({...current,name:'正确保存'});
  await assert.rejects(f.rules.save({...current,name:'第二次提交旧稿'}),/规则.*变化/);
  assert.equal(f.rules.get(id).name,'正确保存');
  assert.deepEqual(f.dispatches,[]);
});

test('changing the assignment during preparation invalidates only undelivered calls, retaining the old project history',async t=>{
  for(const mode of ['project','role','budget','manual','rename','manual-only','later']) await t.test(mode,async t=>{
    const f=await fixture(t);
    const id=await f.save({command});
    const other=path.join(f.project,'second');
    await fs.mkdir(other);
    const start=Promise.withResolvers(),finish=Promise.withResolvers();
    f.resolve=async()=>{start.resolve();await finish.promise;};
    f.now=minute;
    const pending=mode==='manual'?f.rules.run(id):f.rules.tick();
    await start.promise;
    f.resolve=undefined;
    const input={id,command,name:'新名称'};
    if(mode==='project' || mode==='manual') input.project=other;
    if(mode==='role') input.roleId='manager';
    if(mode==='budget') input.codexReservePercent=75;
    if(mode==='manual-only') input.schedule={type:'manual'};
    if(mode==='later') input.schedule={type:'interval',minutes:10};
    await f.save(input);
    finish.resolve();
    await pending;
    const rule=f.rules.get(id);
    assert.equal(rule.name,'新名称');
    assert.equal(rule.pending,null);
    assert.equal(rule.history.length,1);
    assert.equal(rule.history[0].project,f.project);
    if(mode==='rename') {
      assert.equal(f.dispatches.length,1);
      assert.ok(rule.history[0].runId);
    } else {
      assert.deepEqual(f.dispatches,[]);
      assert.deepEqual(f.calls,[]);
      assert.equal(rule.history[0].state,'skipped');
      assert.match(rule.history[0].error,/规则.*变化/);
      assert.equal(f.store.threads.size,0);
    }
  });
});

test('a rollback leaves both a scheduled rule and its unlinked history in the original location',async t=>{
  const f=await fixture(t);
  f.now=Date.now();
  const id=await f.save({command});
  f.now+=minute;
  f.resolve=()=>{throw new Error('测试触发失败');};
  await f.rules.tick();
  const rule=f.rules.get(id);
  assert.equal(rule.history.length,1);
  assert.equal(rule.history[0].state,'failed');
  const db=f.store.db,retired='automationRetiredHistory.v1';
  db.exec("CREATE TEMP TRIGGER failRule BEFORE UPDATE ON settings WHEN NEW.key='automations.v1' BEGIN SELECT RAISE(ABORT,'rule rollback'); END");
  assert.throws(()=>f.rules.remove(id),/rule rollback/);
  assert.equal(f.rules.get(id),rule);
  assert.equal(db.prepare('SELECT * FROM settings WHERE key=?').get(retired),undefined);
  assert.equal(f.store.settings.has(retired),false);
  db.exec('DROP TRIGGER failRule');
  f.rules.remove(id);
  assert.equal(f.rules.rules.length,0);
  const saved=JSON.parse(db.prepare('SELECT body FROM settings WHERE key=?').get(retired).body);
  assert.equal(saved.length,1);
  assert.equal(saved[0].ruleId,id);
  assert.equal(saved[0].state,'failed');
  assert.deepEqual(saved,f.store.settings.get(retired));
});

test('two SQLite clients cannot independently dispatch or overwrite the same schedule',async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-rule-race-')));
  t.after(async()=>{
    assert.equal(await fs.realpath(root),root);
    assert.match(path.basename(root),/^ad-rule-race-[\w-]{6}$/);
    assert.equal(path.dirname(root),await fs.realpath(os.tmpdir()));
    for(const name of await fs.readdir(root)) {
      assert.match(name,/^(?:reserve|restore|pause|same|batch|role|access|removed|entry|second)\.sqlite(?:-wal|-shm)?$/);
      await fs.unlink(path.join(root,name));
    }
    await fs.rmdir(root);
  });
  for(const phase of ['reserve','restore','pause','same','batch','role','access','removed','entry','second']) await t.test(phase,async t=>{
    const database=path.join(root,phase+'.sqlite');
    const a=await fixture(t,{root,database});
    const id=await a.save({command});
    if(phase==='second') await a.save({name:'第二条',command});
    const persisted=()=>JSON.parse(a.store.db.prepare("SELECT body FROM settings WHERE key='automations.v1'").get().body)[0];
    const start=Promise.withResolvers(),release=Promise.withResolvers();
    a.now=minute;
    let work;
    if(phase==='restore' || phase==='same' || phase==='pause') {
      a.resolve=async()=>{start.resolve();await release.promise;};
      work=a.rules.tick();
      await start.promise;
    }
    const b=await fixture(t,{root,database});
    b.now=minute;
    if(['role','access','removed','entry','second'].includes(phase)) {
      const forbid=()=>b.store.setRoleEnabled('reviewer',false);
      if(phase==='entry') {
        a.engine.adapters.runStep=async input=>{
          forbid();
          input.beforePrompt(input.role);
          a.calls.push('submitted');
          return {text:'不应送出'};
        };
      } else if(phase==='second') {
        let changed=false;
        a.rules.onChange=()=>{
          if(!changed && a.rules.rules.some(rule=>rule.pending)) {changed=true;forbid();}
        };
      } else if(phase==='removed') b.store.set('removedProjectsV1',[root.toLowerCase()]);
      else if(phase==='access') b.store.set('projectTeamsV1',{[root.toLowerCase()]:{roleIds:['manager']}});
      else forbid();
      await a.rules.tick();
      const end=Date.now()+6000;
      while(a.rules.inFlight.size || a.engine.active.size || a.engine.pending.length) {
        assert.ok(Date.now()<end);
        await delay(5);
      }
      assert.deepEqual(a.calls,[]);
      assert.equal(a.store.threads.size,phase==='entry'?1:0);
      assert.match(a.rules.snapshot().conflict,/变化/);
      assert.equal(a.rules.hasScheduled(),false);
      if(phase==='role') {
        assert.throws(()=>a.store.setRoleEnabled('developer',false),/变化/);
        const persistedRoles=JSON.parse(a.store.db.prepare("SELECT body FROM settings WHERE key='roles'").get().body);
        assert.equal(persistedRoles.find(row=>row.id==='reviewer').enabled,false);
      }
      return;
    }
    if(phase==='batch') {
      const earlier=a.rules.projectRemovalSettings(root);
      b.rules.toggle(id,false);
      await b.save({id,name:'保留较新名称',enabled:false});
      assert.throws(()=>a.store.setMany([['test-transaction','unused'],earlier]),/规则.*变化/);
      assert.equal(a.store.settings.has('test-transaction'),false);
      assert.equal(a.store.db.prepare("SELECT 1 FROM settings WHERE key='test-transaction'").get(),undefined);
      assert.equal(persisted().name,'保留较新名称');
      return;
    }
    if(phase==='pause') {
      const full=a.store.journal.full.bind(a.store.journal);
      a.store.journal.full=(thread,...args)=>{
        if(!a.interleaved) {
          a.interleaved=true;
          b.rules.toggle(id,false);
        }
        return full(thread,...args);
      };
      // This second client opened after the reservation, so its pause
      // addresses the current rule, not the previous scheduled slot.
      release.resolve();
      await work;
      assert.equal(a.interleaved,true);
      assert.equal(persisted().enabled,false);
      assert.equal(a.calls.length,0);
      assert.equal(a.store.db.prepare('SELECT COUNT(*) AS n FROM threads').get().n,0);
      assert.match(a.rules.snapshot().conflict,/规则.*变化/);
      await b.rules.tick();
      assert.equal(persisted().history[0].state,'skipped');
      return;
    }
    if(phase==='reserve') await Promise.all([a.rules.tick(),b.rules.tick()]);
    else if(phase==='restore') {
      try {await b.rules.tick();} finally {release.resolve();await work;}
    } else {
      const join=Promise.withResolvers();
      b.resolve=async()=>{join.resolve();await release.promise;};
      const other=b.rules.tick();
      await join.promise;
      release.resolve();
      await Promise.all([work,other]);
    }
    const end=Date.now()+6000;
    while(a.engine.active.size || b.engine.active.size || a.engine.pending.length || b.engine.pending.length) {
      assert.ok(Date.now()<end);
      await delay(5);
    }
    const stored=a.store.db.prepare('SELECT body FROM threads').all();
    assert.equal(stored.length,1);
    const thread=JSON.parse(stored[0].body);
    assert.equal(a.calls.length+b.calls.length,1,JSON.stringify(thread.runs.map(run=>[run.state,run.error,
      run.steps.map(step=>[step.state,step.error])])));
    assert.equal(thread.runs.length,1);
    const rule=persisted();
    assert.equal(rule.pending,null);
    assert.equal(rule.history.length,1);
    assert.equal(rule.history[0].threadId,thread.id);
    assert.equal(rule.history[0].runId,thread.runs[0].id);
    assert.equal(rule.history[0].occurrence,'schedule:'+minute);
    assert.equal(a.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    const paused=[a,b].filter(f=>f.rules.snapshot().conflict);
    assert.equal(paused.length,1);
    const [outdated]=paused;
    assert.equal(outdated.rules.hasScheduled(),false);
    await assert.rejects(outdated.rules.run(id),/规则.*变化/);
    await outdated.rules.tick();
    assert.equal(a.calls.length+b.calls.length,1);
  });
});

test('a newer pause after acceptance still takes effect at the last provider check',async t=>{
  const f=await fixture(t);
  const id=await f.save({command});
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.engine.adapters.runStep=async input=>{
    entered.resolve();
    await release.promise;
    input.beforePrompt(input.role);
    f.calls.push('submitted');
    return {text:'不应送出'};
  };
  f.now=minute;
  await f.rules.tick();
  await entered.promise;
  try {
    const saved=structuredClone(f.rules.get(id));
    assert.ok(saved.history[0].runId && !saved.pending);
    saved.enabled=false;saved.nextAt=null;
    f.store.db.prepare("UPDATE settings SET body=? WHERE key='automations.v1'").run(JSON.stringify([saved]));
  } finally {release.resolve();}
  const end=Date.now()+6000;
  while(f.engine.active.size) {assert.ok(Date.now()<end);await delay(5);}
  assert.deepEqual(f.calls,[]);
  assert.equal(f.store.threads.size,1);
  const [thread]=f.store.threads.values();
  assert.equal(thread.runs.length,1);
  assert.notEqual(thread.runs[0].state,'completed');
  assert.match(thread.runs[0].error,/规则.*变化/);
  await f.rules.tick();
  assert.match(f.rules.snapshot().conflict,/规则.*变化/);
  assert.equal(f.rules.hasScheduled(),false);
});

test('without quota settings a pause, a quick re-enable or shutdown during resolution cannot dispatch the pending schedule',async t=>{
  for(const mode of ['pause','resume','stop']) await t.test(mode,async t=>{
    const f=await fixture(t);
    const id=await f.save({command});
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    f.resolve=()=>{entered.resolve();return release.promise;};
    f.now+=minute;
    const processing=Promise.all([f.rules.tick(),f.rules.tick()]);
    await entered.promise;
    const stopped=mode==='stop'?f.rules.stop():f.rules.toggle(id,false);
    if(mode==='resume') f.rules.toggle(id,true);
    release.resolve();
    await Promise.all([processing,stopped]);
    assert.deepEqual(f.dispatches,[]);
    assertSkipped(f,id);
    if(mode==='resume') {
      f.now+=minute;
      await Promise.all([f.rules.tick(),f.rules.tick()]);
      assert.deepEqual(f.dispatches,['schedule:'+2*minute]);
      assert.equal(f.rules.get(id).history.length,2);
    }
  });
});

test('the engine rechecks a scheduled job after resolving the project for ordinary and workflow dispatches',async t=>{
  for(const useWorkflow of [false,true]) await t.test(useWorkflow?'workflow':'ordinary',async t=>{
    const f=await fixture(t);
    const id=await f.save(useWorkflow?{workflow}:{});
    const prepare=f.engine.prepareThread.bind(f.engine);
    t.mock.method(f.engine,'prepareThread',async(...args)=>{
      const thread=await prepare(...args);
      f.rules.toggle(id,false);
      return thread;
    });
    f.now+=minute;
    await f.rules.tick();
    assert.deepEqual(f.dispatches,['schedule:'+minute]);
    assertSkipped(f,id);
  });
});

test('a saved paused occurrence stays revoked after SQLite reopen without touching the plugin or provider',async t=>{
  const outer=await fs.mkdtemp(path.join(os.tmpdir(),'ad-scheduled-db-'));
  const database=path.join(outer,'restart.sqlite');
  t.after(()=>fs.rm(outer,{recursive:true,force:true,maxRetries:3}));
  const f=await fixture(t);
  const id=await f.save({command});
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.resolve=()=>{entered.resolve();return release.promise;};
  f.now+=minute;
  const tick=f.rules.tick();
  await entered.promise;
  try {
    f.rules.toggle(id,false);
    await backup(f.store.db,database);
  } finally {release.resolve();await tick;}
  await t.test('reopen',async t=>{
    const reopened=await fixture(t,{database,root:f.project});
    reopened.now=minute;
    await Promise.all([reopened.rules.tick(),reopened.rules.tick()]);
    assert.equal(reopened.prepared,0);
    assert.deepEqual(reopened.dispatches,[]);
    assertSkipped(reopened,id);
    const manual=await reopened.rules.run(id);
    assert.ok(manual.runId);
    assert.equal(reopened.rules.get(id).enabled,false);
    assert.equal(reopened.dispatches.length,1);
    assert.match(reopened.dispatches[0],/^manual:/u);
  });
});

test('a matching receipt appearing during unmetered preparation wins over pause without a duplicate dispatch',async t=>{
  const f=await fixture(t);
  const id=await f.save({command});
  f.resolve=()=>{
    const {occurrence}=f.rules.get(id).pending;
    f.store.save({id:'accepted',project:f.project,runs:[{id:'prior',state:'completed',steps:[],
      source:{kind:'automation',id,occurrence}}]});
    f.rules.toggle(id,false);
  };
  f.now+=minute;
  await Promise.all([f.rules.tick(),f.rules.tick()]);
  assert.deepEqual(f.dispatches,[]);
  assert.deepEqual(f.calls,[]);
  const current=f.rules.present(f.rules.get(id));
  assert.equal(current.history.length,1);
  assert.equal(current.history[0].state,'completed');
  assert.equal(current.history[0].runId,'prior');
  assert.equal(current.busy,false);
});

test('a same-path replacement does not receive a saved dispatch, including after reopening and asynchronous preparation',async t=>{
  for(const mode of ['schedule','manual','command','quota','reopen']) await t.test(mode,async scope=>{
    const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-directory-rule-')));
    t.after(async()=>{
      assert.equal(await fs.realpath(root),root);
      assert.equal(path.dirname(root),await fs.realpath(os.tmpdir()));
      assert.match(path.basename(root),/^ad-directory-rule-[\w-]{6}$/);
      await fs.rm(root,{recursive:true,force:true,maxRetries:3});
    });
    const project=path.join(root,'shop'),db=path.join(root,'test.sqlite');
    await fs.mkdir(project);
    const first=await fixture(scope,{root,database:db});
    const id=await first.save({project,...(mode==='command'?{command}:{}),...(mode==='quota'?{codexReservePercent:10}:{})});
    const swap=async()=>{await fs.rename(project,project+'-prior');await fs.mkdir(project);};
    if(mode==='command') first.resolve=swap;
    else if(mode==='quota') first.rules.readCodexQuota=async()=>{
      await swap();
      return {status:'ready',aboveReserve:true,windows:[{remainingPercent:75}]};
    };
    else await swap();
    const f=mode==='reopen'?await fixture(scope,{root,database:db}):first;
    f.now+=minute;
    if(mode==='manual') await assert.rejects(f.rules.run(id),/项目路径已变化/);
    else await f.rules.tick();
    assert.deepEqual(f.dispatches,[]);
    assert.deepEqual(f.calls,[]);
    assert.equal(f.store.threads.size,0);
    const rule=f.rules.get(id);
    assert.equal(rule.enabled,false);
    assert.equal(rule.nextAt,null);
    assert.equal(rule.pending,null);
    assert.equal(rule.history.length,1);
    assert.equal(rule.history[0].state,'failed');
    assert.match(rule.history[0].error,/项目路径已变化/);
    f.now+=minute;
    await f.rules.tick();
    assert.equal(f.rules.get(id).history.length,1);
    await assert.rejects(Promise.resolve().then(()=>f.rules.toggle(id,true)),/项目路径已变化/);
    assert.deepEqual(await fs.readdir(project),[]);
  });
});

test('saving or enabling a rule after the directory changes requires a fresh review of exactly that directory',async t=>{
  const f=await fixture(t),project=path.join(f.project,'project');
  await fs.mkdir(project);
  const id=await f.save({project,enabled:false});
  const original=f.rules.snapshot().rules.find(rule=>rule.id===id);
  await fs.rename(project,project+'-old');
  await fs.mkdir(project);
  const input={...original,name:'确认目录',enabled:true};
  await assert.rejects(f.rules.save(input),/重新核对/);
  const review=f.rules.reviewProject({id,editVersion:original.editVersion});
  assert.ok(review.needsReview);
  await assert.rejects(f.rules.save({...input,projectReview:review}),/重新核对/);
  await fs.rename(project,project+'-second');
  await fs.mkdir(project);
  await assert.rejects(f.rules.save({...input,projectReview:{...review,confirmed:true}}),/重新核对/);
  const next=f.rules.reviewProject({id,editVersion:original.editVersion});
  assert.notEqual(review.version,next.version);
  const saved=await f.rules.save({...input,projectReview:{version:next.version,confirmed:true}});
  assert.equal(saved.enabled,true);
  assert.equal(saved.project,project);
  assert.equal(saved.projectGrant,undefined);
  f.now+=minute;
  await f.rules.tick();
  assert.equal(f.dispatches.length,1);
  assert.equal(f.store.threads.size,1);
});

test('directory change during rule save or while its execution tool is opening prevents inherited writes',async t=>{
  for(const phase of ['save','open']) await t.test(phase,async t=>{
    const f=await fixture(t),project=path.join(f.project,'project');
    await fs.mkdir(project);
    const replace=async()=>{await fs.rename(project,project+'-old');await fs.mkdir(project);};
    if(phase==='save') {
      f.resolve=replace;
      await assert.rejects(f.save({project,command}),/项目路径已变化/);
      assert.equal(f.rules.rules.length,0);
      return;
    }
    const id=await f.save({project,roleId:'developer',text:'请修改 work.txt，完成后只回复结果。'});
    const finished=Promise.withResolvers();
    f.engine.adapters.runStep=async input=>{
      assert.equal(input.role.access,'write');
      await replace();
      try {input.beforePrompt(input.role);} finally {finished.resolve();}
      f.calls.push(input.role.access);
      await fs.writeFile(path.join(input.project,'work.txt'),'wrong project');
      return {text:'不应调用'};
    };
    const ids=await f.rules.run(id);
    await finished.promise;
    const run=f.engine.resolve(ids).run;
    const until=Date.now()+5000;
    while(f.engine.active.size && Date.now()<until) await delay(8);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(await fs.readdir(project),[]);
    assert.equal(run.state,'failed');
    assert.match(run.error || run.steps[0].error,/项目路径已变化/);
  });
});

test('legacy rules remain readable and can be paused, but a saved path alone cannot approve a new execution',async t=>{
  for(const phase of ['legacy','old-reservation','removed-grant']) await t.test(phase,async t=>{
    const f=await fixture(t);
    const id=await f.save({command});
    const stored=structuredClone(f.rules.get(id));
    if(phase==='legacy') delete stored.projectGrant;
    if(phase==='removed-grant') stored.projectGrant=null;
    if(phase==='old-reservation') {
      const pending={occurrence:'schedule:60000',trigger:'schedule',at:minute,project:f.project,
        roleId:scheduled.roleId,name:scheduled.name,text:scheduled.text,command};
      stored.pending=pending;
      stored.nextAt=2*minute;
      stored.history=[{occurrence:pending.occurrence,at:minute,trigger:'schedule',state:'dispatching',threadId:'',runId:''}];
    }
    f.store.set('automations.v1',[stored]);
    f.now=minute;
    await f.rules.tick();
    const rule=f.rules.snapshot().rules[0];
    assert.equal(rule.id,id);
    assert.equal(rule.enabled,false);
    assert.equal(rule.projectReviewRequired,true);
    assert.equal(rule.projectGrant,undefined);
    assert.equal(rule.history.length,1);
    assert.equal(rule.history[0].state,'failed');
    assert.equal(f.prepared,1);
    assert.equal(f.calls.length,0);
    assert.equal(f.store.threads.size,0);
    const review=f.rules.reviewProject({id,editVersion:rule.editVersion});
    assert.equal(review.needsReview,true);
    const saved=await f.rules.save({...rule,projectReview:{version:review.version,confirmed:true}});
    assert.equal(saved.enabled,false);
    assert.equal(saved.projectReviewRequired,undefined);
    await f.rules.toggle(id,true);
    assert.deepEqual(f.rules.get(id).history,rule.history);
    f.now+=minute;
    await f.rules.tick();
    assert.equal(f.store.threads.size,1);
    assert.equal(f.rules.get(id).history.length,2);
  });
});

test('a directory redirected before or during preparation cannot redirect a scheduled task to another project',async t=>{
  for(const phase of ['before','during']) await t.test(phase,async t=>{
    const f=await fixture(t);
    const saved=path.join(f.project,'saved'),other=path.join(f.project,'other');
    await fs.mkdir(saved);
    await fs.mkdir(other);
    const id=await f.save({project:saved,command});
    const redirect=async()=>{
      await fs.rmdir(saved);
      await fs.symlink(other,saved,process.platform==='win32'?'junction':'dir');
    };
    if(phase==='before') await redirect();
    else f.resolve=redirect;
    f.now+=minute;
    await f.rules.tick();
    const {pending,history}=f.rules.get(id);
    assert.equal(pending,null);
    assert.equal(history.length,1);
    assert.equal(history[0].state,'failed');
    assert.match(history[0].error,/项目路径已变化/);
    assert.equal(f.store.threads.size,0);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(await fs.readdir(other),[]);
  });
});
