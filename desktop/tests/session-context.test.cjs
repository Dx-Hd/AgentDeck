'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');
const {gitEnvironment}=require('../core/git-environment.cjs');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const execute=promisify(execFile);

async function temp(t,close) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-context-test-'));
  t.after(async()=>{
    if(close) await close();
    const checked=await fs.realpath(dir);
    assert.equal(path.dirname(checked),await fs.realpath(os.tmpdir()));
    assert.ok(path.basename(checked).startsWith('agentdeck-context-test-'));
    await fs.rm(checked,{recursive:true,force:true,maxRetries:3,retryDelay:50});
  });
  return dir;
}

test('environment reads ordinary, linked, detached, bare and unborn Git directories and a plain folder',async t=>{
  const parent=await temp(t);
  const project=path.join(parent,'项目 有空格');
  const nested=path.join(project,'sub'),linked=path.join(parent,'联动目录'),bare=path.join(parent,'bare.git');
  await fs.mkdir(nested,{recursive:true});
  const git=(cwd,...args)=>execute('git',['-C',cwd,...args],{windowsHide:true});
  assert.equal((await gitEnvironment(project)).kind,'none');
  await git(project,'init','-b','feature/context');
  const initial=await gitEnvironment(nested);
  assert.equal(initial.root,project);
  assert.deepEqual([initial.branch,initial.kind,initial.detached,initial.head],['feature/context','main',false,'']);
  await git(project,'-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-m','fixture');
  const head=(await git(project,'rev-parse','HEAD')).stdout.trim();
  // Minimal detached linked-worktree metadata, kept entirely inside this test fixture.
  const metadata=path.join(project,'.git','worktrees','sample');
  await fs.mkdir(metadata,{recursive:true});
  await fs.mkdir(linked);
  await fs.writeFile(path.join(linked,'.git'),'gitdir: '+metadata+'\n');
  await fs.writeFile(path.join(metadata,'commondir'),'../..\n');
  await fs.writeFile(path.join(metadata,'gitdir'),path.join(linked,'.git')+'\n');
  await fs.writeFile(path.join(metadata,'HEAD'),head+'\n');
  const detached=await gitEnvironment(linked);
  assert.equal(detached.kind,'linked');assert.equal(detached.root,linked);
  assert.equal(detached.head,head.slice(0,12));assert.equal(detached.detached,true);
  await git(project,'branch','topic/panel');
  await fs.writeFile(path.join(metadata,'HEAD'),'ref: refs/heads/topic/panel\n');
  assert.equal((await gitEnvironment(linked)).branch,'topic/panel');
  await git(parent,'init','--bare',bare);
  assert.equal((await gitEnvironment(bare)).kind,'bare');
  assert.equal((await gitEnvironment(path.join(parent,'vanished'))).kind,'unavailable');
});

async function fixture(t,adapters) {
  let engine,store;
  const root=await temp(t,async()=>{if(engine) await engine.stop();store?.close();});
  const project=path.join(root,'project'),profile=path.join(root,'profile');
  await fs.mkdir(project);
  const db=path.join(profile,'workspace.sqlite');
  store=new Store(db);
  engine=new Engine(store,adapters,()=>{},new ProposalWorkspaces(profile));
  await engine.setProject(project);
  return {project,engine,store,db};
}

async function runTurn(engine,threadId,name) {
  const ids=await engine.send({threadId,text:'@'+name+' 请单独回答，只读，禁止二次委派。'});
  const {run}=engine.resolve(ids);
  for(let i=0;i<250 && (['running','queued'].includes(run.state) || engine.active.has(run.id));i++) await delay(12);
  assert.equal(run.state,'completed',run.error);
  return {...ids,stepId:run.steps[0].id,expectedSessionId:run.steps[0].sessionId};
}
function stepFor(engine,ids) {
  return engine.snapshot().threads.find(th=>th.id===ids.threadId).runs.find(r=>r.id===ids.runId).steps.find(s=>s.id===ids.stepId);
}

test('reused CLI sessions share recent usage across rounds, different providers stay separate, and compacting is exclusive',async t=>{
  let count=0,resolveCompact,markStarted;
  const started=new Promise(resolve=>{markStarted=resolve;});
  const {engine,db}=await fixture(t,{
    runStep:async call=>{
      const used=call.role.provider==='codex' ? ++count*10 : 94;
      call.onUpdate({sessionId:'same-id',contextUsage:{used,capacity:100},canCompact:true});
      return {sessionId:'same-id',text:'已核对'};
    },
    compactContext:call=>new Promise((resolve,reject)=>{
      assert.equal(call.role.access,'read');assert.equal(call.sessionId,'same-id');
      markStarted();resolveCompact=resolve;
      call.signal.addEventListener('abort',()=>reject(call.signal.reason),{once:true});
    }),
  });
  const first=await runTurn(engine,'','审查员'),second=await runTurn(engine,first.threadId,'审查员');
  const third=await runTurn(engine,first.threadId,'交互设计师');
  assert.deepEqual(stepFor(engine,first).contextUsage,{used:20,capacity:100});
  assert.deepEqual(stepFor(engine,third).contextUsage,{used:94,capacity:100});
  await assert.rejects(engine.compactContext({...first,expectedSessionId:'stale'}),/会话已变更/);
  const op=engine.compactContext(first);
  await started;
  assert.equal(engine.snapshot().threads[0].contextAction,'compact');
  assert.equal(stepFor(engine,second).compaction.state,'running');
  assert.equal(stepFor(engine,third).compaction,undefined);
  await assert.rejects(engine.compactContext(second),/请等待/);
  await assert.rejects(engine.send({threadId:first.threadId,text:'新任务'}),/正在处理上下文/);
  resolveCompact({contextUsage:{used:7,capacity:100}});
  await op;
  const after=stepFor(engine,second);
  assert.deepEqual(after.contextUsage,{used:7,capacity:100});
  assert.equal(after.compaction.state,'completed');assert.equal(after.output,'已核对');
  assert.equal(after.attempt,1);
  const reopened=new Store(db);
  try {assert.deepEqual(stepFor(new Engine(reopened,{}),first).contextUsage,after.contextUsage);}
  finally {reopened.close();}
});

test('old sessions can read capabilities with no new turn and a compaction without a fresh measurement clears stale numbers',async t=>{
  let reads=0,compacts=0;
  const {engine,store}=await fixture(t,{
    runStep:async()=>({sessionId:'old',text:'交付'}),
    readContext:async()=>{reads++;return {canCompact:true,contextUsage:{used:65,capacity:null}};},
    compactContext:async()=>{compacts++;return {};},
  });
  const ids=await runTurn(engine,'','交互设计师');
  assert.equal(stepFor(engine,ids).contextUsage,undefined);
  assert.equal(stepFor(engine,ids).canCompact,false);
  assert.equal(stepFor(engine,ids).compactSupportKnown,false);
  await assert.rejects(engine.compactContext(ids),/压缩命令/);
  await engine.readContext(ids);
  assert.equal(stepFor(engine,ids).canCompact,true);
  assert.equal(stepFor(engine,ids).compactSupportKnown,true);
  assert.deepEqual(stepFor(engine,ids).contextUsage,{used:65,capacity:null});
  await engine.compactContext(ids);
  assert.equal(stepFor(engine,ids).compaction.state,'completed');
  assert.equal(stepFor(engine,ids).contextUsage,undefined);
  await engine.readContext(ids);
  assert.deepEqual([reads,compacts],[1,1]);
  assert.equal(store.threads.get(ids.threadId).runs.length,1);
});

test('a lost compaction receipt clears unconfirmed usage and a subsequent historical read restores the CLI measurement',async t=>{
  const {engine}=await fixture(t,{
    runStep:async()=>({sessionId:'recoverable',text:'原交付',contextUsage:{used:500,capacity:1200}}),
    compactContext:async()=>{throw Object.assign(new Error('未收到压缩确认'),{contextUncertain:true});},
    readContext:async()=>({contextUsage:{used:202,capacity:1200}}),
  });
  const ids=await runTurn(engine,'','审查员');
  await assert.rejects(engine.compactContext(ids),/未收到压缩确认/);
  assert.equal(stepFor(engine,ids).contextUsage,undefined);
  assert.equal(stepFor(engine,ids).compaction.state,'failed');
  assert.equal(engine.snapshot().threads[0].contextAction,undefined);
  await engine.readContext(ids);
  assert.deepEqual(stepFor(engine,ids).contextUsage,{used:202,capacity:1200});
  assert.equal(stepFor(engine,ids).output,'原交付');
});

test('a crashed compaction reopens as unconfirmed and the original task output stays available',async t=>{
  const {engine,store,db}=await fixture(t,{runStep:async()=>({sessionId:'old',text:'保留交付',contextUsage:{used:34,capacity:1024}})});
  const ids=await runTurn(engine,'','审查员'),{thread}=engine.resolve(ids);
  const record=Object.values(thread.sessionContexts)[0];
  record.compaction={state:'running',at:1};store.save(thread);
  const reopened=new Store(db);
  try {
    const step=stepFor(new Engine(reopened,{}),ids);
    assert.equal(step.compaction.state,'interrupted');assert.equal(step.contextUsage,undefined);
    assert.equal(step.output,'保留交付');assert.equal(step.state,'completed');
  } finally {reopened.close();}
});

test('environment and compaction use the same isolated draft and inspection leaves pristine and discarded project files alone',async t=>{
  let compactedIn;
  const {engine,project}=await fixture(t,{
    runStep:async call=>{await fs.writeFile(path.join(call.project,'index.html'),'draft');return {text:'已试改',sessionId:'draft-session'};},
    compactContext:async call=>{compactedIn=call.project;return {};},
  });
  await fs.writeFile(path.join(project,'index.html'),'original');
  const ids=await engine.visualSubmit({roleId:'developer',target:{file:'index.html',selector:'#demo',tag:'main'},instruction:'只改这处，禁止二次委派'});
  const {run}=engine.resolve(ids);
  for(let i=0;i<250 && (['queued','running'].includes(run.state) || engine.active.has(run.id));i++) await delay(12);
  assert.equal(run.state,'completed',run.error);
  const env=await engine.environment({...ids,stepId:run.steps[0].id});
  assert.equal(env.workspace,'draft');assert.notEqual(env.directory,project);assert.equal(env.project,project);
  assert.equal(await fs.readFile(path.join(env.directory,'index.html'),'utf8'),'draft');
  await engine.compactContext({...ids,stepId:run.steps[0].id,expectedSessionId:'draft-session'});
  assert.equal(compactedIn,env.directory);
  assert.equal(await fs.readFile(path.join(project,'index.html'),'utf8'),'original');
  await assert.rejects(engine.environment({...ids,stepId:'wrong-step'}),/对应任务/);
});
