'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ParallelJobs}=require('../core/parallel-jobs.cjs');
const {ParallelWorkspaces}=require('../core/parallel-workspaces.cjs');
const {antigravityFailure}=require('../core/antigravity-provider.cjs');

const warning='⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 76h57m29s.';
const antigravity={provider:'antigravity',model:'gemini-4-neon',effort:''};
const codex={provider:'codex',model:'gpt-5.4',effort:'medium',codexReservePercent:30};
const above={status:'ready',aboveReserve:true,windows:[{kind:'primary',remainingPercent:45}]};
const atLine={status:'ready',aboveReserve:false,minimumRemainingPercentText:'30',windows:[{kind:'primary',remainingPercent:30}]};
const originalFiles=['original-data.txt'];
const read=(cwd,file)=>fs.readFile(path.join(cwd,file),'utf8');

function exhausted() {
  return Object.assign(new Error(antigravityFailure(warning)),{providerOutput:warning});
}

async function settled(engine,ref) {
  const {run}=engine.resolve(ref);
  for(let i=0;i<1500;i++) {
    if(!['queued','running'].includes(run.state) && !engine.active.has(run.id)) return run;
    await delay(10);
  }
  assert.fail('并行试改应已结束');
}

async function fixture(t,{runStep,quota=async()=>above,enabled=true}) {
  const temp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'ad-parallel-quota-'));
  const project=path.join(root,'original'),profile=path.join(root,'profile');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project,originalFiles[0]),'original');
  const instances=[];
  function open(database,execute,readQuota) {
    const store=new Store(database),calls=[],quotaReads=[],modelDirectories=[];
    const engine=new Engine(store,{
      listModels:async({project:cwd})=>{
        modelDirectories.push(cwd);
        return {defaultModel:codex.model,models:[{id:codex.model,efforts:[codex.effort]}]};
      },
      runStep:async call=>{
        calls.push(call);
        return {text:await execute(call) || '已完成',model:call.role.model,effort:call.role.effort};
      },
    });
    const workspaces=new ParallelWorkspaces(profile),jobs=new ParallelJobs({engine,workspaces});
    engine.readAutomationQuota=(signal,reserve)=>{
      quotaReads.push(reserve);
      return readQuota(signal,reserve);
    };
    const instance={store,engine,jobs,workspaces,calls,quotaReads,modelDirectories};
    instances.push(instance);
    return instance;
  }
  t.after(async()=>{
    for(const {store,engine,jobs} of instances.reverse()) {
      await jobs.close();await engine.stop();store.close();
    }
    await fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:40});
  });
  const instance=open(path.join(profile,'work.sqlite'),runStep,quota);
  const {store,engine,jobs}=instance;
  const second=engine.createRole({name:'第二职位',prompt:'完成分配的工作。',access:'write'});
  const third=engine.createRole({name:'第三职位',prompt:'完成分配的工作。',access:'write'});
  const roleIds=['developer',second.id,third.id];
  for(const id of roleIds) store.updateRole({id,...antigravity});
  await engine.setProject(project);
  await engine.saveProjectTeam(project,{roleIds,...(enabled?{antigravityQuotaFallback:codex}:{})});
  return {...instance,project,roleIds,
    start:(items)=>jobs.start({project,title:'并行试改',assignments:items.map((item,index)=>({roleId:roleIds[index],...item}))}),
    snapshot(name) {
      const file=path.join(root,name+'.sqlite');
      store.db.prepare('VACUUM INTO ?').run(file);
      return file;
    },
    async reopen(file,execute,readQuota=quota) {
      const reopened=open(file,execute,readQuota);
      // Follow the production boot order.
      await reopened.jobs.recover();
      reopened.resumed=reopened.engine.recoverAutomationRuns();
      return reopened;
    },
  };
}

test('concurrent Antigravity quota failures continue once in their own copies with original permissions and partial delivery',async t=>{
  let a,arrived=0,release;
  const both=new Promise(resolve=>{release=resolve;});
  const aFile='partial.txt',otherFile='sibling.txt';
  a=await fixture(t,{runStep:async call=>{
    const index=a.roleIds.indexOf(call.role.id);
    if(call.role.provider==='antigravity') {
      if(index===2) {await fs.writeFile(path.join(call.project,otherFile),'sibling');return;}
      if(index===0) {
        await fs.writeFile(path.join(call.project,aFile),'partial work');
        call.onUpdate({sessionId:'old-antigravity-session'});
      }
      if(++arrived===2) release();
      await both;
      throw exhausted();
    }
    assert.equal(index===0?'write':'read',call.role.access);
    assert.equal(call.sessionId,undefined);
    assert.equal(call.role.model,codex.model);
    assert.equal(call.role.effort,codex.effort);
    assert.match(call.prompt,/个人额度已达上限/);
    assert.match(call.prompt,/独立项目副本/);
    assert.doesNotMatch(call.prompt,/old-antigravity-session/);
    await assert.rejects(read(call.project,otherFile),{code:'ENOENT'});
    if(index===0) {
      assert.match(call.prompt,/partial work/);
      assert.equal(await read(call.project,aFile),'partial work');
      await fs.appendFile(path.join(call.project,aFile),' and Codex');
    } else {
      assert.match(call.prompt,/本次只读/);
      await assert.rejects(read(call.project,aFile),{code:'ENOENT'});
    }
  }});
  const ref=await a.start([
    {goal:'新增交付文件',acceptance:{path:aFile,contains:'partial work and Codex'}},
    {goal:'只读检查目录，不要修改文件'},
    {goal:'新增另一份文件',acceptance:{path:otherFile,contains:'sibling'}},
  ]);
  const run=await settled(a.engine,ref);
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.parallel.state,'ready',run.parallel.error);
  assert.deepEqual(run.steps.map(s=>[s.state,s.attempt]),[['completed',2],['completed',2],['completed',1]]);
  assert.deepEqual(run.recovery.events.map(e=>[e.stepId,e.status]),run.steps.slice(0,2).map(s=>[s.id,'completed']));
  const [first]=run.steps;
  assert.equal(first.branchBaseline.state,'missing');
  assert.equal(first.branchChecks.at(-1).state,'passed');
  assert.equal(first.attemptHistory[0].rawOutput,warning);
  assert.deepEqual(first.attemptHistory[0].files,[aFile]);
  assert.match(first.attemptHistory[0].diff,/partial work/);
  assert.match(run.parallel.review.diff,/partial work and Codex/);
  assert.deepEqual(a.quotaReads,[30,30]);
  const originals=a.calls.filter(c=>c.role.provider==='antigravity');
  const originalProjects=new Map(originals.map(c=>[c.role.id,c.project]));
  const continuedRoles=a.roleIds.slice(0,2);
  assert.deepEqual(originals.map(c=>c.role.id).sort(),[...a.roleIds].sort());
  assert.equal(new Set(originals.map(c=>c.project)).size,3);
  const continuations=a.calls.filter(c=>c.role.provider==='codex');
  assert.deepEqual(continuations.map(c=>[c.role.id,c.project]),continuedRoles.map(id=>[id,originalProjects.get(id)]));
  assert.deepEqual(a.modelDirectories,continuedRoles.map(id=>originalProjects.get(id)));
  assert.equal(a.store.roles.find(r=>r.id==='developer').provider,'antigravity');
  assert.deepEqual(await fs.readdir(a.project),originalFiles);
});

test('parallel fallback is opt-in and separates service quota failures from ordinary failures and reply text',async t=>{
  for(const enabled of [false,true]) await t.test(String(enabled),async sub=>{
    let a;
    a=await fixture(sub,{enabled,runStep:async call=>{
      if(call.role.provider==='codex') throw new Error('HTTP 429 Codex quota exhausted');
      if(call.role.id===a.roleIds[0]) throw exhausted();
      if(call.role.id===a.roleIds[1]) throw new Error('Could not parse rate limit configuration');
      return '诊断提到 Individual quota reached，原任务已完成。';
    }});
    const ref=await a.start([{goal:'更新甲'},{goal:'更新乙'},{goal:'更新丙'}]);
    const run=await settled(a.engine,ref);
    assert.equal(run.state,'failed');
    assert.deepEqual(run.steps.map(s=>s.attempt),[enabled?2:1,1,1]);
    assert.equal(run.steps[1].failure.kind,'other');
    assert.equal(run.steps[1].failure.recoverableKind,undefined);
    assert.equal(run.steps[2].state,'completed');
    assert.equal(a.calls.filter(c=>c.role.provider==='codex').length,Number(enabled));
    assert.equal(run.recovery?.events[0]?.status,enabled?'failed':undefined);
  });
});

test('each parallel request checks the 30% stop line and refuses unreadable quota',async t=>{
  for(const blocked of [atLine,{status:'timeout'}]) await t.test(blocked.status,async sub=>{
    let reads=0;
    const a=await fixture(sub,{quota:async()=>++reads===1?above:blocked,runStep:async call=>{
      if(call.role.provider==='antigravity') throw exhausted();
    }});
    const ref=await a.start([{goal:'更新甲'},{goal:'更新乙'}]);
    const run=await settled(a.engine,ref);
    assert.deepEqual(a.quotaReads,[30,30]);
    assert.equal(a.calls.filter(c=>c.role.provider==='codex').length,1);
    assert.equal(run.steps[0].state,'completed');
    assert.equal(run.recovery.events[1].startedAt,undefined);
    assert.equal(run.recovery.events[1].stopReason,'codex-quota');
    assert.match(run.error,blocked===atLine?/最低剩余额度 30%/:/无法确认 Codex 剩余额度/);
  });
});

test('a hard link introduced in a copy blocks only that position from continuing',async t=>{
  let a;
  a=await fixture(t,{runStep:async call=>{
    if(call.role.provider!=='antigravity') return;
    if(call.role.id===a.roleIds[0]) {
      await fs.link(path.join(a.project,originalFiles[0]),path.join(call.project,'.linked'));
    }
    throw exhausted();
  }});
  const ref=await a.start([{goal:'更新甲'},{goal:'更新乙'}]);
  const run=await settled(a.engine,ref);
  assert.equal(run.state,'interrupted');
  assert.match(run.steps[0].error,/链接或特殊文件/);
  assert.equal(run.recovery.events[0].startedAt,undefined);
  assert.deepEqual(a.calls.filter(c=>c.role.provider==='codex').map(c=>c.role.id),[a.roleIds[1]]);
  assert.equal(await read(a.project,originalFiles[0]),'original');
});

test('cancel and orderly shutdown during a quota read leave no eligible parallel requests after restart',async t=>{
  for(const close of [false,true]) await t.test(close?'shutdown':'cancel',async sub=>{
    let reading;
    const reachedQuota=new Promise(resolve=>{reading=resolve;});
    const a=await fixture(sub,{quota:signal=>new Promise(resolve=>{
      signal.addEventListener('abort',()=>resolve(above),{once:true});
      reading();
    }),runStep:async()=>{throw exhausted();}});
    const ref=await a.start([{goal:'更新甲'},{goal:'更新乙'}]);
    await reachedQuota;
    if(close) a.engine.beginClose();
    else a.engine.cancel(ref);
    // Capture immediately, before the aborted provider path settles locally.
    const cancelled=a.snapshot('cancelled');
    if(close) await a.engine.stop();
    const run=await settled(a.engine,ref);
    assert.equal(run.state,'cancelled');
    assert.ok(run.recovery.events.every(e=>e.status==='cancelled' && !e.startedAt));
    const reopened=await a.reopen(cancelled,async()=>assert.fail('已取消的任务不能重派'));
    assert.equal(reopened.resumed,0);
    assert.equal(a.calls.length,2);
    assert.deepEqual(await fs.readdir(a.project),originalFiles);
  });
});

test('cold recovery dispatches only an unsent reservation and preserves the already started branch',async t=>{
  let a,crash,ref;
  a=await fixture(t,{runStep:async call=>{
    const index=a.roleIds.indexOf(call.role.id);
    if(call.role.provider==='antigravity') {
      await fs.writeFile(path.join(call.project,'part-'+index+'.txt'),'initial '+index);
      if(index<2) throw exhausted();
      return;
    }
    assert.equal(index,0);
    await fs.appendFile(path.join(call.project,'part-0.txt'),' and interrupted Codex');
    crash=a.snapshot('mixed-crash');
    a.engine.cancel(ref);
  }});
  ref=await a.start([{goal:'更新甲'},{goal:'更新乙'},{goal:'更新丙'}]);
  const stopped=await settled(a.engine,ref);
  assert.equal(stopped.state,'cancelled');
  assert.ok(crash,'已捕获首个 Codex 请求启动后、第二个仍预留的数据库');
  const first=a.calls.find(c=>c.role.id===a.roleIds[0]).project;
  const second=a.calls.find(c=>c.role.id===a.roleIds[1]).project;
  const reopened=await a.reopen(crash,async call=>{
    assert.equal(call.role.id,a.roleIds[1]);
    assert.equal(call.project,second);
    assert.equal(await read(call.project,'part-1.txt'),'initial 1');
    await fs.appendFile(path.join(call.project,'part-1.txt'),' and resumed Codex');
  },async()=>above);
  assert.equal(reopened.resumed,1);
  const run=await settled(reopened.engine,ref);
  assert.deepEqual(reopened.calls.map(c=>c.role.provider),['codex']);
  assert.deepEqual(run.steps.map(s=>[s.state,s.attempt]),[['interrupted',2],['completed',2],['completed',1]]);
  assert.deepEqual(run.recovery.events.map(e=>e.status),['interrupted','completed']);
  assert.match(run.error,/已开始执行.*尚无可确认/);
  assert.equal(run.parallel.state,'interrupted');
  assert.equal(reopened.engine.recoverAutomationRuns(),0);
  assert.equal(await read(first,'part-0.txt'),'initial 0 and interrupted Codex');
  assert.equal(await read(second,'part-1.txt'),'initial 1 and resumed Codex');
  assert.deepEqual(await fs.readdir(a.project),originalFiles);
});

test('recovery refuses replaced copies while checking fresh quota for each intact reservation',async t=>{
  for(const blocked of [false,true]) await t.test(blocked?'quota at line':'intact copy',async sub=>{
    let a,crash;
    a=await fixture(sub,{runStep:async call=>{
      await fs.writeFile(path.join(call.project,'partial.txt'),'saved partial');
      throw exhausted();
    }});
    a.engine.onChange=threadId=>{
      const run=a.store.threads.get(threadId)?.runs.at(-1);
      if(crash || run?.recovery?.events.filter(e=>e.status==='reserved').length!==2) return;
      crash=a.snapshot('unsent');
      a.engine.cancel({threadId,runId:run.id});
    };
    const ref=await a.start([{goal:'更新甲'},{goal:'更新乙'}]);
    assert.equal((await settled(a.engine,ref)).state,'cancelled');
    assert.ok(crash);
    const [replacedRole,intactRole]=a.roleIds;
    const replaced=a.calls.find(c=>c.role.id===replacedRole).project;
    const intact=a.calls.find(c=>c.role.id===intactRole).project;
    assert.notEqual(replaced,intact);
    const retained=replaced+'-retained';
    await fs.rename(replaced,retained);
    await fs.mkdir(replaced);
    await fs.writeFile(path.join(replaced,'replacement.txt'),'replacement');
    const reopened=await a.reopen(crash,async call=>{
      assert.equal(call.project,intact);
      assert.equal(await read(call.project,'partial.txt'),'saved partial');
    },async()=>blocked?atLine:above);
    assert.equal(reopened.resumed,1);
    const run=await settled(reopened.engine,ref);
    assert.deepEqual(reopened.calls.map(c=>[c.role.id,c.project]),blocked?[]:[[intactRole,intact]]);
    assert.deepEqual(reopened.quotaReads,[30]);
    assert.equal(run.state,'interrupted');
    assert.match(run.steps[0].error,/无法确认原职位副本/);
    assert.equal(run.steps[1].state,blocked?'failed':'completed');
    assert.equal(await read(retained,'partial.txt'),'saved partial');
    assert.deepEqual(await fs.readdir(replaced),['replacement.txt']);
    assert.deepEqual(await fs.readdir(a.project),originalFiles);
  });
});

test('cold recovery verifies a saved Codex delivery independently of a damaged sibling copy',async t=>{
  const delivery='delivery.txt',deliveryText='A delivered in its original copy';
  const cases=[['missing',above],['replaced',above],['replaced',atLine]];
  for(const started of [false,true]) for(const [damage,quota] of cases) {
    await t.test(`${started?'started':'reserved'} sibling, ${damage} copy, quota ${quota===above?'above':'at'} reserve`,async sub=>{
      let crash,startedSibling;
      const a=await fixture(sub,{runStep:async call=>{
        if(call.role.provider==='antigravity') {
          await fs.writeFile(path.join(call.project,'partial.txt'),call.role.id);
          throw exhausted();
        }
        if(call.role.id===completedRole) {
          await fs.writeFile(path.join(call.project,delivery),deliveryText);
        } else if(call.role.id===damagedRole && started) {
          await fs.writeFile(path.join(call.project,'started.txt'),'B started in its original copy');
          const saved=a.store.readArchivedThread(ref.threadId).runs.find(run=>run.id===ref.runId);
          const step=saved.steps.find(item=>item.roleId===damagedRole);
          const event=saved.recovery.events.find(item=>item.stepId===step.id);
          startedSibling={step,event};
          a.engine.cancel(ref);
        } else {
          assert.fail('崩溃前不应派发此职位');
        }
      }});
      const [completedRole,damagedRole,intactRole]=a.roleIds;
      a.engine.onChange=threadId=>{
        const run=a.store.threads.get(threadId)?.runs.at(-1);
        const step=run?.steps.find(item=>item.roleId===completedRole);
        if(crash || step?.provider!=='codex' || step.state!=='completed' || !step.branchCheckPending) return;
        // The production save has committed the provider receipt and has yet to start file I/O.
        crash=a.snapshot('pending-delivery');
        if(!started) a.engine.cancel({threadId,runId:run.id});
      };
      const ref=await a.start([
        {goal:'完成甲的交付',acceptance:{path:delivery,contains:deliveryText}},
        {goal:'继续乙的改动'},
        {goal:'继续丙的改动'},
      ]);
      assert.equal((await settled(a.engine,ref)).state,'cancelled');
      assert.ok(crash,'应取得甲的完成回执落盘后、文件验收前的数据库快照');
      const sent=a.calls.filter(c=>c.role.provider==='codex').map(c=>[c.role.id,c.project]);
      const copies=new Map(a.calls.filter(c=>c.role.provider==='antigravity').map(c=>[c.role.id,c.project]));
      assert.equal(copies.size,3);
      assert.equal(new Set(copies.values()).size,3);
      const completed=copies.get(completedRole),damaged=copies.get(damagedRole),intact=copies.get(intactRole);
      assert.deepEqual(sent,started?[[completedRole,completed],[damagedRole,damaged]]:[[completedRole,completed]]);

      const db=new DatabaseSync(crash);
      try {
        const saved=JSON.parse(db.prepare('SELECT body FROM threads WHERE id=?').get(ref.threadId).body);
        const run=saved.runs.find(item=>item.id===ref.runId);
        const first=run.steps.find(item=>item.roleId===completedRole);
        const broken=run.steps.find(item=>item.roleId===damagedRole);
        const sibling=run.steps.find(item=>item.roleId===intactRole);
        const events=new Map(run.recovery.events.map(event=>[event.stepId,event]));
        assert.equal(first.state,'completed');
        assert.equal(first.branchProviderAttempt,2);
        assert.equal(first.branchCheckPending,true);
        assert.equal(first.branchChecks?.length || 0,0);
        assert.equal(events.get(first.id).status,'running');
        for(const step of [broken,sibling]) {
          assert.equal(step.state,'queued');
          assert.equal(events.get(step.id).status,'reserved');
          assert.equal(events.get(step.id).startedAt,undefined);
        }
        if(started) {
          // Codex dispatch is serial. Combine B's real start record with
          // the earlier snapshot that still has A's unfinished local check.
          assert.equal(startedSibling?.step.id,broken.id);
          assert.equal(startedSibling.step.state,'running');
          assert.equal(startedSibling.step.output,'');
          assert.equal(startedSibling.event.status,'running');
          assert.ok(startedSibling.event.startedAt);
          Object.assign(broken,startedSibling.step);
          Object.assign(events.get(broken.id),startedSibling.event);
          db.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify(saved),ref.threadId);
        }
      } finally {db.close();}

      const retained=damaged+'-retained';
      await fs.rename(damaged,retained);
      if(damage==='replaced') {
        await fs.mkdir(damaged);
        await fs.writeFile(path.join(damaged,'replacement.txt'),'replacement');
      }
      const reopened=await a.reopen(crash,async call=>{
        assert.equal(call.role.provider,'codex');
        assert.equal(call.role.id,intactRole);
        assert.equal(call.project,intact);
        assert.equal(await read(call.project,'partial.txt'),intactRole);
        await fs.writeFile(path.join(call.project,'resumed.txt'),'C resumed');
      },async()=>quota);
      assert.equal(reopened.resumed,1);
      const run=await settled(reopened.engine,ref);
      const steps=new Map(run.steps.map(step=>[step.roleId,step]));
      const events=new Map(run.recovery.events.map(event=>[event.stepId,event]));
      const first=steps.get(completedRole),broken=steps.get(damagedRole),sibling=steps.get(intactRole);
      assert.equal(first.state,'completed',first.error);
      assert.equal(first.attempt,2);
      assert.equal(first.branchCheckPending,undefined);
      assert.deepEqual(first.branchChecks.map(check=>[check.path,check.attempt,check.state]),[[delivery,2,'passed']]);
      assert.equal(events.get(first.id).status,'completed');
      assert.equal(await read(completed,delivery),deliveryText);
      assert.equal(broken.state,'interrupted');
      assert.equal(broken.attempt,2);
      const brokenEvent=events.get(broken.id);
      assert.equal(Boolean(brokenEvent.startedAt),started);
      assert.match(broken.error,started?/已开始执行.*尚无可确认/:/无法确认原职位副本/);
      if(started) {
        assert.equal(brokenEvent.status,'interrupted');
        assert.equal(await read(retained,'started.txt'),'B started in its original copy');
      } else assert.equal(brokenEvent.stopReason,'parallel-workspace');
      assert.equal(await read(retained,'partial.txt'),damagedRole);
      if(damage==='replaced') {
        assert.deepEqual(await fs.readdir(damaged),['replacement.txt']);
        assert.equal(await read(damaged,'replacement.txt'),'replacement');
      } else await assert.rejects(fs.stat(damaged),{code:'ENOENT'});
      assert.deepEqual(reopened.modelDirectories,[intact]);
      assert.deepEqual(reopened.quotaReads,[30]);
      assert.deepEqual(reopened.calls.map(c=>[c.role.id,c.project]),quota===above?[[intactRole,intact]]:[]);
      if(quota===above) {
        assert.equal(sibling.state,'completed',sibling.error);
        assert.equal(await read(intact,'resumed.txt'),'C resumed');
      } else {
        assert.equal(sibling.state,'failed');
        assert.equal(events.get(sibling.id).stopReason,'codex-quota');
        assert.match(sibling.error,/最低剩余额度 30%/);
      }
      assert.equal(run.state,'interrupted');
      assert.equal(run.parallel.state,'interrupted');
      assert.equal(reopened.engine.recoverAutomationRuns(),0);
      assert.deepEqual(await fs.readdir(a.project),originalFiles);
      assert.equal(await read(a.project,originalFiles[0]),'original');
    });
  }
});
