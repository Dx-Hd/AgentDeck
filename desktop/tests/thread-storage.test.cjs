'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {projectThreads}=require('../core/project-threads.cjs');
const {ProjectVerification,savedReviewFreshnessError}=require('../core/project-verification.cjs');
const {ParallelJobs}=require('../core/parallel-jobs.cjs');
const {recommend}=require('../core/model-strategy-history.cjs');
const {HistorySearchIndex}=require('../core/history-search-index.cjs');
const {fixtureThread}=require('./bench-history.cjs');
const {workload}=require('./bench-stream-history.cjs');

function profile(t) {
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ad-store9-')));
  const file=path.join(root,'workspace.sqlite');
  const active=[];
  function open() {const store=new Store(file);active.push(store);return store;}
  t.after(()=>{
    for(const item of active) if(item.db.isOpen) item.close();
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(root),/^ad-store9-[\w-]{6}$/);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  return {open,file};
}

function coldProjects(t) {
  const {file,open}=profile(t),root=path.dirname(file);
  const project=path.join(root,'left','site'),other=path.join(root,'right','site');
  const alias=(process.platform==='win32'?project.toUpperCase().replaceAll('\\','/'):project)+'/';
  const initial=open(),local=[],foreign=[];
  for(const [index,location] of [other,project,project+'-old',alias,path.join(project,'child'),project,other].entries()) {
    const thread=fixtureThread(index);
    thread.project=location;
    const same=location===project || location===alias;
    for(const run of thread.runs) {
      run.steps[0].confirmedModel='observed';
      run.steps[1].verdict=same?'pass':'fail';
    }
    (same?local:foreign).push(thread);
    initial.save(thread);
  }
  initial.close();
  const store=open(),reads=[];
  const load=store.journal.load.bind(store.journal);
  store.journal.load=id=>{reads.push(id);return load(id);};
  assert.equal(store.threads.cold.size,local.length+foreign.length);
  assert.deepEqual([...store.threads.loaded()],[]);
  return {file,open,store,project,other,local,foreign,reads};
}

test('project presence only uses cold headers; evidence reads are lazy, detached and scoped to the exact directory',t=>{
  const {store,project,local,foreign,reads}=coldProjects(t);
  const engine=new Engine(store,{}),ids=local.map(row=>row.id);
  const rows=[...projectThreads(store,project,true)];
  assert.deepEqual(rows.map(row=>row.id),ids);
  assert.ok(rows.every((row,i)=>row.runCount===local[i].runs.length && !Object.hasOwn(row,'runs')));
  assert.equal(projectThreads(store,project+'-missing',true).next().done,true);
  engine.pinProject(project,true);
  assert.deepEqual(reads,[]);

  const stream=projectThreads(store,project);
  assert.deepEqual(reads,[]);
  const first=stream.next().value;
  assert.deepEqual(reads,[ids[0]]);
  assert.deepEqual(first,local[0]);
  first.runs[0].steps[0].output='仅修改本次读取的副本';
  assert.deepEqual([...stream],local.slice(1));
  assert.deepEqual(reads,ids);
  assert.deepEqual([...store.threads.loaded()],[]);
  assert.deepEqual(store.readArchivedThread(ids[0]),local[0]);
  assert.equal(store.threads.cold.size,local.length+foreign.length);

  const opened=store.threads.get(ids[1]);
  opened.runs[0].steps[0].output='已打开的当前对话';
  reads.length=0;
  const mixed=[...projectThreads(store,project)];
  assert.equal(mixed[1],opened);
  assert.deepEqual(reads,[ids[0],ids[2]]);
  assert.deepEqual([...store.threads.loaded()],[opened]);
  assert.ok(foreign.every(row=>store.threads.cold.has(row.id)));
  // A legacy Map has no cold headers or read method. Preserve its selection and order.
  const classic={threads:new Map([...local,...foreign].map(row=>[row.id,row]))};
  assert.deepEqual([...projectThreads(classic,project)],local);
});

for(const scenario of ['insert','warm','drop']) test('交接确认前其他工作台修改了任务集合，停止签发 · '+scenario,async t=>{
  const {TaskRelay}=require('../core/task-relay.cjs');
  const {store,file,project,local}=coldProjects(t);
  fs.mkdirSync(project,{recursive:true});
  store.set('project',project);
  const engine=new Engine(store,{}),relay=new TaskRelay(engine);
  const opened=store.threads.get(local[0].id);
  relay.assertIdle(project);
  const db=new DatabaseSync(file);
  try {
    const pending=structuredClone(opened);
    pending.runs.at(-1).state='running';
    if(scenario==='insert') {
      pending.id='concurrent-editor';
      db.prepare('INSERT INTO threads(id,body) VALUES(?,?)').run(pending.id,JSON.stringify(pending));
    } else if(scenario==='warm') db.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify(pending),pending.id);
    else db.prepare('DELETE FROM threads WHERE id=?').run(pending.id);
    const rejected=/更新|历史|变更/;
    assert.throws(()=>relay.assertIdle(project),rejected);
    assert.throws(()=>relay.transition({id:'attempt',root:project,phase:'outbound'}),rejected);
    assert.throws(()=>relay.save({id:'attempt',root:project,phase:'returned'}),rejected);
    assert.equal(db.prepare('SELECT count(*) AS n FROM task_relay').get().n,0);
    assert.equal(store.db.isTransaction,false);
  } finally {db.close();await engine.stop();}
});

test('打开交接只读取本项目，刷新不复用外部修改后的列表，其他项目浏览器状态只核验一条',async t=>{
  const {TaskRelay}=require('../core/task-relay.cjs');
  const {DeviceHub}=require('../core/device-hub.cjs');
  const {store,file,project,other,local,foreign,reads}=coldProjects(t);
  for(const folder of [project,other]) fs.mkdirSync(folder,{recursive:true});
  store.set('project',project);
  const engine=new Engine(store,{}),relay=new TaskRelay(engine);
  const devices=new DeviceHub(engine,{createBridge:()=>assert.fail('仅查询状态')});
  const status=()=>relay.status({project});
  try {
    const first=status();
    assert.deepEqual(first.tasks.map(row=>row.threadId),local.map(row=>row.id).reverse());
    assert.deepEqual(reads,local.map(row=>row.id));
    first.tasks[0].title='外部副本';
    const refreshed=status();
    assert.equal(refreshed.tasks[0].title,local.at(-1).title);
    assert.deepEqual(reads,local.map(row=>row.id));
    reads.length=0;
    assert.equal(devices.status({project:other}).enabled,false);
    assert.deepEqual(reads,[foreign[0].id]);
    assert.equal([...store.threads.loaded()].length,0);
    assert.throws(()=>relay.selected(project,foreign[0].id),/交接状态/);
    assert.equal([...store.threads.loaded()].length,0);
    const selected=relay.selected(project,local[0].id);
    assert.deepEqual([...store.threads.loaded()],[selected]);
    selected.title='工作台中的新标题';
    store.save(selected);
    assert.equal(status().tasks.find(item=>item.threadId===selected.id).title,selected.title);
    const db=new DatabaseSync(file);
    try {
      db.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify({...local[1],project:other}),local[1].id);
      assert.throws(status,/历史|变更|更新/);
    } finally {db.close();}
  } finally {await devices.close();await engine.stop();}
});

test('交接前仍检查子目录和所有归档版本，不能用过期的外项目摘要忽略写入者',async t=>{
  const {TaskRelay}=require('../core/task-relay.cjs');
  const {store,file,project,foreign,reads}=coldProjects(t);
  fs.mkdirSync(project,{recursive:true});
  store.set('project',project);
  const engine=new Engine(store,{}),relay=new TaskRelay(engine);
  const child=foreign.find(row=>path.basename(row.project)==='child');
  assert.ok(child);
  try {
    const check=()=>relay.assertIdle(project);
    check();
    assert.ok(!reads.includes(foreign[0].id));
    assert.equal([...store.threads.loaded()].length,0);
    engine.hasActiveProjectVerification=folder=>folder===child.project;
    assert.throws(check,/结束项目/);
    engine.hasActiveProjectVerification=()=>false;
    engine.contextJobs.set(child.id,{});
    assert.throws(check,/结束项目/);
    engine.contextJobs.delete(child.id);
    engine.proposals={hasPendingAdoption:folder=>folder===child.project};
    assert.throws(check,/结束项目/);
    engine.proposals=null;
    const db=new DatabaseSync(file);
    try {
      const editor=structuredClone(foreign[0]);
      editor.project=child.project;
      editor.runs.at(-1).state='running';
      db.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify(editor),editor.id);
      assert.throws(check,/历史|变更|更新/);
    } finally {db.close();}
  } finally {await engine.stop();}
});

test('model evidence and project verification include older same-project writes without keeping cold conversations resident',t=>{
  const {file,store,project,local,foreign,reads}=coldProjects(t);
  const engine=new Engine(store,{}),verification=new ProjectVerification({engine,dataDir:path.dirname(file)});
  const current=store.threads.get(local[0].id);
  const run=current.runs.at(-1),step=run.steps[0],tail=local.at(-1);
  const latest=tail.runs.at(-1).steps[0].finishedAt;
  assert.ok(foreign.at(-1).runs.at(-1).steps[0].finishedAt>latest);
  const history=()=>recommend(store,project,step,'普通任务',[
    {choice:{provider:step.provider,model:'observed'}},
  ],'quality').rows[0];
  const samples=local.reduce((n,row)=>n+row.runs.length,0);
  reads.length=0;
  const row=history();
  assert.deepEqual([row.samples,row.known,row.passed],[samples,samples,samples]);
  assert.deepEqual(reads,local.slice(1).map(item=>item.id));
  assert.equal(verification.latestWrite(current),latest);
  const check={startedAt:latest,finishedAt:latest+1,scriptId:'unit'};
  assert.equal(savedReviewFreshnessError(engine,current,run,check),'');
  assert.match(savedReviewFreshnessError(engine,current,run,{...check,startedAt:latest-1}),/后续写入/);
  assert.deepEqual([...store.threads.loaded()],[current]);
  assert.ok(reads.every(id=>id===local[1].id || id===tail.id));

  // A real save invalidates the cached header even when updatedAt did not change.
  const revised=store.readArchivedThread(tail.id);
  revised.runs.at(-1).steps[1].verdict='fail';
  revised.runs.at(-1).verifications=[{kind:'test',scriptId:'unit',state:'failed',workbenchTest:true,
    exitCode:1,finishedAt:check.finishedAt+1}];
  store.save(revised);
  assert.match(savedReviewFreshnessError(engine,current,run,check),/更新的失败结果/);
  assert.equal(history().passed,samples-1);
  assert.deepEqual([...store.threads.loaded()],[current,revised]);
  assert.ok(foreign.every(item=>store.threads.cold.has(item.id)));
});

test('concurrent changes to a different project stay isolated and a moved cold row is never used as stale project evidence',t=>{
  const {file,open,store,project,other,local,foreign,reads}=coldProjects(t);
  const replacement={...local[1],project:other,title:'旧版本移动后的对话'};
  const writer=new DatabaseSync(file);
  try {
    const write=writer.prepare('UPDATE threads SET body=? WHERE id=?');
    write.run(JSON.stringify({...foreign[0],title:'另一个工作台的新标题'}),foreign[0].id);
    assert.deepEqual([...projectThreads(store,project)],local);
    assert.deepEqual(reads,local.map(item=>item.id));
    write.run(JSON.stringify(replacement),replacement.id);
    assert.throws(()=>[...projectThreads(store,project)],/项目或版本已变化/);
    assert.throws(()=>store.readArchivedThread(replacement.id),/项目或版本已变化/);
    assert.equal(store.threads.cold.size,local.length+foreign.length);
  } finally {writer.close();}
  store.close();
  const refreshed=open();
  assert.deepEqual([...projectThreads(refreshed,project)],[local[0],local[2]]);
  assert.deepEqual([...projectThreads(refreshed,other)].find(item=>item.id===replacement.id),replacement);
  assert.deepEqual(refreshed.readArchivedThread(replacement.id),replacement);
  assert.equal(refreshed.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('a legacy database keeps Map order and exact detail across cold reads, external edits and invalid summaries',async t=>{
  const {file,open}=profile(t);
  const originals=Array.from({length:6},(_,i)=>fixtureThread(i));
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,body TEXT NOT NULL)');
  for(const thread of originals) db.prepare('INSERT INTO threads VALUES(?,?)').run(thread.id,JSON.stringify(thread));
  db.close();
  const before=open(),index=new Engine(before,{}).threadIndex();
  before.close();
  const store=open(),engine=new Engine(store,{});
  assert.equal(store.threads.cold.size,6);
  assert.deepEqual(engine.threadIndex(),index);
  await engine.recoverDeliveries();
  await engine.recoverVisual();
  await engine.recoverAutomationRuns();
  await engine.recoverAutomationDeliveryRecords();
  assert.equal(engine.automationReceipt({kind:'automation',id:'aut',occurrence:'unused'}),null);
  const {Automations}=require('../core/automations.cjs');
  assert.equal(Automations.prototype.findReceipt.call({store},'aut','unused'),null);
  assert.equal(store.threads.cold.size,6);
  assert.equal(engine.threadDetail(originals[3].id).runs[0].steps[0].output,originals[3].runs[0].steps[0].output);
  assert.equal(store.threads.cold.size,5);
  assert.equal(store.threads.get(originals[3].id),store.threads.get(originals[3].id));
  assert.deepEqual([...store.threads.values()],originals);
  assert.deepEqual([...store.threads],originals.map(thread=>[thread.id,thread]));
  store.close();
  const older=new DatabaseSync(file);
  const revised={...originals[0],title:'由旧版本更改'};
  older.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify(revised),revised.id);
  older.prepare("UPDATE thread_heads_v1 SET summary='bad cache' WHERE id=?").run(originals[1].id);
  older.prepare('DELETE FROM threads WHERE id=?').run(originals[2].id);
  older.close();
  const after=open();
  assert.equal(after.threads.size,5);
  assert.equal(after.threads.cold.size,3);
  assert.equal(after.threads.has(originals[2].id),false);
  assert.equal(after.threads.get(revised.id).title,revised.title);
  assert.deepEqual(after.threads.get(originals[1].id),originals[1]);
  assert.equal(after.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('only fully settled records can bypass startup recovery, including unchanged timestamps',t=>{
  const {open}=profile(t);
  const store=open();
  const exceptional=[
    run=>{run.state='running';run.steps[0].state='running';},
    run=>{run.recovery={events:[]};},
    run=>{run.verifications=[{id:'check',state:'running'}];},
    run=>{run.source={kind:'automation',occurrence:'slot'};},
    run=>{run.relayPause={state:'stopping'};},
    run=>{run.namedDraft={state:'ready'};},
    run=>{run.goal={state:'passed'};},
    run=>{run.deliveryCheckPending=true;},
  ];
  for(const [index,mutate] of exceptional.entries()) {
    const thread=fixtureThread(index);
    store.save(thread);
    mutate(thread.runs[0]);
    store.save(thread);
  }
  store.close();
  const reopened=open();
  assert.equal(reopened.threads.cold.size,0);
  assert.equal(reopened.threads.size,exceptional.length);
  assert.equal(reopened.threads.get(fixtureThread(0).id).runs[0].state,'interrupted');
  assert.equal(reopened.relayLock.unsettled.size,1);
});

test('a long live answer is searchable before close, survives lost final receipt and never duplicates a dispatch',t=>{
  const {open,file}=profile(t);
  const {thread,run,step}=workload(),store=open();
  const engine=new Engine(store,{});
  store.save(thread);
  const records=()=>store.db.prepare('SELECT count(*) AS n FROM thread_stream_v1').get().n;
  const before=store.db.prepare('SELECT body FROM threads WHERE id=?').get(thread.id).body;
  const search=new HistorySearchIndex({database:file});
  try {
    step.output='临时答案甲';
    thread.updatedAt++;
    engine.persistThread(thread,[{runId:run.id,stepId:step.id}]);
    assert.equal(records(),1);
    assert.equal(search.query({query:'临时答案甲',kind:'reply'}).total,1);
    step.output='改写中间答案乙';
    step.diff='-old\n+new';
    thread.sessionContexts={live:{contextUsage:{used:8,capacity:128}}};
    thread.updatedAt++;
    engine.persistThread(thread,[{runId:run.id,stepId:step.id}]);
    assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
    assert.equal(search.query({query:'临时答案甲',kind:'reply'}).total,0);
    assert.equal(search.query({query:'改写中间答案乙',kind:'reply'}).total,1);
    assert.equal(store.db.prepare('SELECT body FROM threads WHERE id=?').get(thread.id).body,before);
  } finally {search.close();}
  // Skip the application's shutdown path. The persisted stream alone must suffice.
  store.db.close();
  const reopened=open();
  const recovered=reopened.threads.get(thread.id);
  assert.equal(recovered.runs.length,96);
  assert.equal(recovered.runs.at(-1).state,'interrupted');
  assert.equal(recovered.runs.at(-1).steps[0].output,step.output);
  assert.deepEqual(recovered.sessionContexts,thread.sessionContexts);
  assert.equal(reopened.db.prepare('SELECT count(*) AS n FROM thread_stream_v1').get().n,0);
  const restored=new Engine(reopened,{});
  assert.equal(restored.recoverAutomationRuns(),0);
  assert.equal(reopened.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('a plain round checkpoint is durable before the next callback, without changing full notifications or restoring cleared context',t=>{
  const {open}=profile(t),store=open(),{thread,run,step}=workload();
  const notes=[],engine=new Engine(store,{},(...args)=>notes.push(args));
  thread.sessionContexts={past:{model:'prior'}};
  store.save(thread);
  const previous=thread.runs.slice(0,-1);
  delete thread.sessionContexts;
  step.detail='等待本轮实际回执';
  step.output='提交前已核对';
  engine.save(thread,{checkpoint:run});
  assert.deepEqual(notes,[[thread.id]]);
  assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
  const row=store.db.prepare('SELECT body,patch FROM threads JOIN thread_stream_v1 USING(id) WHERE id=?').get(thread.id);
  assert.ok(row && !row.body.includes(step.detail) && row.patch.includes(step.detail));
  assert.ok(row.patch.length<row.body.length/5);
  store.db.close();
  const opened=open(),restored=opened.threads.get(thread.id);
  assert.equal(restored.runs.at(-1).state,'interrupted');
  assert.equal(restored.runs.at(-1).steps[0].output,step.output);
  assert.equal(restored.sessionContexts,undefined);
  assert.deepEqual(restored.runs.slice(0,-1),JSON.parse(JSON.stringify(previous)));
  assert.equal(opened.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('a live checkpoint preserves a concurrent test log on an earlier round before the final verification receipt',async t=>{
  const {open,file}=profile(t),store=open(),{thread,run,step}=workload();
  store.save(thread);
  const engine=new Engine(store,{}),prior=thread.runs[0],gate=Promise.withResolvers();
  let report;
  const verification=new ProjectVerification({engine,dataDir:path.dirname(file),commands:{
    runTest(_project,_script,{onLog}) {report=onLog;return gate.promise;},
  }});
  const job=verification.run({threadId:thread.id,runId:prior.id,kind:'test',scriptId:'local'});
  try {
    const log='之前一轮的项目验证已完成第一组检查';
    report(log);
    assert.equal(prior.verifications.at(-1).log,log);
    step.detail='新一轮取得了进度回执';
    engine.save(thread,{checkpoint:run});
    // Inspect the actual persisted pair before resolving the command. Its final save
    // would otherwise mask any missing progress during an unexpected exit.
    const archived=store.readArchivedThread(thread.id);
    assert.equal(archived.runs.at(-1).steps[0].detail,step.detail);
    assert.equal(archived.runs[0].verifications.at(-1).state,'running');
    assert.equal(archived.runs[0].verifications.at(-1).log,log);
    report(log+'\n第二组检查进行中');
    step.output='正在核对';
    engine.persistThread(thread,[{runId:run.id,stepId:step.id}]);
    const streamed=store.readArchivedThread(thread.id);
    assert.equal(streamed.runs[0].verifications.at(-1).log,prior.verifications.at(-1).log);
    assert.equal(streamed.runs.at(-1).steps[0].output,step.output);
  } finally {
    gate.resolve({state:'passed',exitCode:0});
    await job;
  }
  assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
});

test('combined verification on an older parallel round remains durable across a checkpoint and a streamed UI update',async t=>{
  const {open,file}=profile(t),store=open(),{thread,run,step}=workload();
  const root=path.dirname(file),directory=path.join(root,'merged'),prior=thread.runs[0];
  thread.project=path.join(root,'project');
  fs.mkdirSync(thread.project);
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory,'change.txt'),'合并后的文件\n');
  const reviewKey='local-review',scriptId='node:test';
  prior.parallel={prepared:true,state:'ready',review:{reviewKey,files:['change.txt'],conflicts:[]},checks:[]};
  store.save(thread);
  const notifications=[],engine=new Engine(store,{},(...args)=>notifications.push(args));
  const started=Promise.withResolvers(),finishTest=Promise.withResolvers();
  const disposing=Promise.withResolvers(),finishCleanup=Promise.withResolvers();
  const log='合并副本已执行本地受控测试';
  const parallel=new ParallelJobs({engine,workspaces:{
    async testCopy() {return {directory,dispose(){disposing.resolve();return finishCleanup.promise;}};},
  },commands:{
    async catalog(){return {tests:[{id:scriptId}]};},
    async runTest() {started.resolve();await finishTest.promise;return {state:'passed',exitCode:0,log};},
  }});
  engine.setProjectBusy(thread,true);
  const job=parallel.verify({threadId:thread.id,runId:prior.id,reviewKey,scriptId,phase:'combined'});
  const reach=gate=>Promise.race([gate.promise,job.then(()=>assert.fail('验证在受控等待点之前结束'))]);
  try {
    await reach(started);
    notifications.length=0;
    assert.deepEqual(prior.parallel.checks[0].dependencies,{files:0,links:0});
    step.detail='新一轮准备完毕';
    engine.save(thread,{checkpoint:run});
    const checkpoint=store.readArchivedThread(thread.id);
    assert.equal(checkpoint.runs.at(-1).steps[0].detail,step.detail);
    finishTest.resolve();
    await reach(disposing);
    assert.equal(prior.parallel.checks[0].log,log);
    assert.equal(prior.parallel.checks[0].finishedAt,undefined);
    const refs=[{runId:run.id,stepId:step.id}];
    step.output='新一轮流式片段';
    engine.persistThread(thread,refs);
    const streamed=store.readArchivedThread(thread.id);
    assert.equal(streamed.runs.at(-1).steps[0].output,step.output);
    assert.deepEqual(notifications,[[thread.id],[thread.id,undefined,refs]]);
    assert.deepEqual([checkpoint.runs[0].parallel.checks[0].dependencies,streamed.runs[0].parallel.checks[0].log],
      [{files:0,links:0},log]);
  } finally {
    finishTest.resolve();
    finishCleanup.resolve();
    await job;
    engine.setProjectBusy(thread,false);
  }
  assert.equal(prior.parallel.state,'validated');
  assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
});

test('a checkpoint coalesces pending updates from different rounds without dropping either step',t=>{
  const {open}=profile(t),store=open(),{thread,run,step}=workload();
  store.save(thread);
  const changes=[],engine=new Engine(store,{},(...args)=>changes.push(args));
  const prior=thread.runs[0],previous=prior.steps[0];
  const patches=()=>store.db.prepare('SELECT COUNT(*) AS n FROM thread_stream_v1 WHERE id=?').get(thread.id).n;
  step.detail='普通单轮更新';
  engine.stream(thread,run,step);
  engine.save(thread,{checkpoint:run});
  assert.equal(patches(),1);
  previous.detail='上一轮另有待保存的进度';
  engine.stream(thread,prior,previous);
  step.detail='新一轮进度';
  engine.stream(thread,run,step);
  engine.save(thread,{checkpoint:run});
  assert.equal(engine.timers.has(thread.id),false);
  assert.deepEqual(changes,[[thread.id],[thread.id]]);
  assert.equal(patches(),0);
  assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
});

test('editing an earlier unsubmitted note while an answer streams survives the next checkpoint and session recovery',t=>{
  const {open}=profile(t),store=open(),{thread,run,step}=workload();
  const prior=thread.runs[0],note={id:'queued-note',mode:'next',text:'旧要求',createdAt:prior.createdAt};
  prior.supplements=[note];
  store.save(thread);
  const engine=new Engine(store,{});
  step.output='本轮等待保存的片段';
  engine.stream(thread,run,step);
  const updated=engine.reviseRunSupplement({threadId:thread.id,runId:prior.id,supplementId:note.id,
    expectedAt:note.createdAt,text:'修订后的要求'});
  assert.equal(engine.timers.has(thread.id),false);
  assert.equal(store.readArchivedThread(thread.id).runs.at(-1).steps[0].output,step.output);
  step.output+='和新片段';
  engine.save(thread,{checkpoint:run});
  assert.deepEqual(store.readArchivedThread(thread.id).runs[0].supplements,[updated]);
  store.db.close();
  const reopened=open(),restored=reopened.threads.get(thread.id);
  assert.deepEqual(restored.runs[0].supplements,[updated]);
  assert.equal(restored.runs.at(-1).steps[0].output,step.output);
  assert.equal(restored.runs.at(-1).state,'interrupted');
});

test('a current round cannot hide edits to another round, a pending full update or a concurrent writer',t=>{
  const {file,open}=profile(t),store=open(),{thread,run,step}=workload();
  store.save(thread);
  const engine=new Engine(store,{});
  const count=()=>store.db.prepare('SELECT COUNT(*) AS n FROM thread_stream_v1').get().n;
  thread.runs[0].steps[0].detail='已复核最早一轮';
  engine.save(thread,{checkpoint:thread.runs[0]});
  assert.equal(count(),0);
  thread.title='更新过的对话标题';
  engine.save(thread,{checkpoint:run});
  assert.equal(count(),0);
  thread.runs[1].steps[0].detail='另有尚未登记到本轮的变化';
  engine.stream(thread);
  engine.save(thread,{checkpoint:run});
  assert.equal(count(),0);
  assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
  step.output='单轮进度';
  engine.save(thread,{checkpoint:run});
  assert.equal(count(),1);
  const other=new DatabaseSync(file);
  try {other.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify({...thread,title:'外部写入'}),thread.id);}
  finally {other.close();}
  step.output='不能覆盖新版本';
  assert.throws(()=>engine.save(thread,{checkpoint:run}),/其他工作台/);
  assert.equal(count(),0);
  assert.equal(store.readArchivedThread(thread.id).title,'外部写入');
  assert.equal(store.readArchivedThread(thread.id).runs.at(-1).steps[0].output,'单轮进度');
});

test('a completed write folds streamed state into the original row; a competing revision cannot be overlaid',t=>{
  const {open,file}=profile(t);
  const {thread,run,step}=workload(),store=open();
  store.save(thread);
  const refs=[{runId:run.id,stepId:step.id}];
  step.output='初稿';
  store.save(thread,refs);
  const other=new DatabaseSync(file);
  other.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify({...thread,title:'并发版本'}),thread.id);
  other.close();
  step.output='旧请求迟到';
  assert.throws(()=>store.save(thread,refs),/其他工作台/);
  step.state=run.state='completed';
  assert.throws(()=>store.save(thread),/其他工作台/);
  assert.equal(store.readArchivedThread(thread.id).title,'并发版本');
  assert.equal(store.threads.get(thread.id).title,'并发版本');
  const next=workload().thread;
  next.id='new-thread';
  store.save(next);
  next.runs.at(-1).steps[0].output='中间答复';
  store.save(next,refs);
  next.runs.at(-1).state='completed';
  next.runs.at(-1).steps[0].state='completed';
  next.runs.at(-1).steps[0].output='最终答复';
  store.save(next);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM thread_stream_v1').get().n,0);
  assert.deepEqual(store.readArchivedThread(next.id),JSON.parse(JSON.stringify(next)));
});

for(const close of [false,true]) test('a second writer wins without an uncaught timer or stale final save during '+(close?'shutdown':'streaming'),async t=>{
  const {open,file}=profile(t);
  const store=open(),{thread,run,step}=workload();
  store.save(thread);
  const controller=new AbortController();
  const observed=[];
  const engine=new Engine(store,{runStep:()=>assert.fail('no retry allowed')},id=>observed.push(id));
  engine.active.set(run.id,controller);
  controller.signal.addEventListener('abort',()=>engine.active.delete(run.id),{once:true});
  const current=structuredClone(thread);
  current.title='新版本';
  current.runs.at(-1).steps[0].output='另一端保留的进度';
  const db=new DatabaseSync(file);
  db.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify(current),current.id);
  db.close();
  step.output='旧进度';
  engine.stream(thread,run,step);
  if(close) await engine.stop();
  else {
    await require('node:timers/promises').setTimeout(420);
    assert.equal(controller.signal.aborted,true);
    assert.match(engine.threadDetail(thread.id).storageError,/其他工作台/);
    assert.throws(()=>engine.enqueue(thread,run),/其他工作台/);
    await engine.stop();
  }
  assert.equal(controller.signal.aborted,true);
  assert.equal(engine.pending.length,0);
  assert.equal(engine.timers.size,0);
  assert.ok(observed.includes(thread.id));
  assert.equal(store.readArchivedThread(thread.id).title,'新版本');
  assert.equal(store.readArchivedThread(thread.id).runs.at(-1).steps[0].output,'另一端保留的进度');
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('cached and regular records both reject full saves after concurrent replacement or deletion',t=>{
  const {open,file}=profile(t);
  const initial=open();
  for(const i of [1,2,3]) initial.save(fixtureThread(i));
  initial.close();
  const store=open();
  const [first,second]=[1,2].map(i=>store.threads.get(fixtureThread(i).id));
  const other=new DatabaseSync(file);
  other.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify({...first,title:'别处修改'}),first.id);
  other.prepare('DELETE FROM threads WHERE id=?').run(second.id);
  other.close();
  assert.throws(()=>store.save(first),{code:'STALE_THREAD'});
  assert.throws(()=>store.save(second),{code:'STALE_THREAD'});
  assert.equal(store.readArchivedThread(first.id).title,'别处修改');
  assert.equal(store.readArchivedThread(second.id),null);
  const unrelated=store.threads.get(fixtureThread(3).id);
  unrelated.title='无冲突的其他对话';
  store.save(unrelated);
  assert.equal(store.readArchivedThread(unrelated.id).title,unrelated.title);
});

for(const mode of ['archive','shallow','deep','recreated','removed']) test('a stale '+mode+' copy retains no authority to replace a newer database row',t=>{
  const {open,file}=profile(t);
  const store=open(),thread=fixtureThread(4);
  store.save(thread);
  const copy=mode==='archive'?store.readArchivedThread(thread.id):mode==='shallow'?{...thread}:structuredClone(thread);
  const other=new DatabaseSync(file);
  try {
    if(mode==='removed' || mode==='recreated') other.prepare('DELETE FROM threads WHERE id=?').run(thread.id);
    if(mode!=='removed') other.prepare('INSERT OR REPLACE INTO threads VALUES(?,?)').run(thread.id,JSON.stringify({...thread,title:'并发写入'}));
  } finally {other.close();}
  // A later read must not rebase a replacement object that predates the other writer.
  store.readArchivedThread(thread.id);
  assert.throws(()=>store.save(copy),{code:'STALE_THREAD'});
  assert.equal(store.readArchivedThread(thread.id)?.title,mode==='removed'?undefined:'并发写入');
});

test('an unopened history row cannot silently switch project or revision between a displayed header and a user dispatch',async t=>{
  const {open,file}=profile(t);
  const initial=open();
  const thread=fixtureThread(9);
  thread.project=path.dirname(file);
  initial.save(thread);
  initial.close();
  const store=open();
  let sent=0;
  const engine=new Engine(store,{runStep:async()=>{sent++;return {text:'不应发送'};}});
  assert.equal(engine.threadIndex()[0].project,thread.project);
  assert.ok(store.threads.cold.has(thread.id));
  const other=new DatabaseSync(file);
  try {
    const update=other.prepare('UPDATE threads SET body=? WHERE id=?');
    for(const changed of [{project:__dirname},{title:'同一路径的新内容'}]) {
      update.run(JSON.stringify({...thread,...changed}),thread.id);
      await assert.rejects(engine.send({threadId:thread.id,text:'@开发工程师 请修改文件，禁止二次委派。'}),/项目或版本已变化/);
      assert.throws(()=>store.readArchivedThread(thread.id),/项目或版本已变化/);
      assert.throws(()=>engine.threadDetail(thread.id),/项目或版本已变化/);
      assert.ok(store.threads.cold.has(thread.id));
    }
  } finally {other.close();}
  await engine.stop();
  assert.equal(sent,0);
});

for(const encoding of ['UTF-8','UTF-16le','UTF-16be']) test('guarded dispatch and scheduler settings keep the original '+encoding+' bytes across old and concurrent clients',t=>{
  const {file,open}=profile(t);
  const original=new DatabaseSync(file);
  const rules='automations.v1';
  const before='[ { "name": "旧计划 𠀋 · é" } ]\n';
  try {
    original.exec("PRAGMA encoding='"+encoding+"';CREATE TABLE settings(key TEXT PRIMARY KEY,body TEXT NOT NULL)");
    original.prepare("INSERT INTO settings VALUES(?,?)").run(rules,before);
    original.prepare("INSERT INTO settings VALUES('tools',?)").run(' { "codex" : "测试工具" } ');
  } finally {original.close();}
  const s=open(),external=new DatabaseSync(file);
  const read=(key=rules)=>external.prepare('SELECT body FROM settings WHERE key=?').get(key)?.body;
  try {
    assert.equal(s.db.prepare('PRAGMA encoding').get().encoding.toLowerCase(),encoding.toLowerCase());
    assert.equal(read(),before);
    s.assertAutomationsCurrent();
    s.assertDispatchSettingsCurrent();
    external.prepare("INSERT INTO settings VALUES('appearance','{}')").run();
    s.assertAutomationsCurrent();
    const next=[{name:'调整试用计划 🪟',enabled:false}];
    s.setMany([['tools',{codex:'新工具'}],[rules,next]]);
    assert.equal(read(),JSON.stringify(next));
    s.assertAutomationsCurrent();
    external.prepare("UPDATE settings SET body=body||' ' WHERE key='tools'").run();
    assert.throws(()=>s.assertDispatchSettingsCurrent(),/变化/);
    assert.throws(()=>s.setMany([['unrelated',false],[rules,[]]]),{code:'STALE_AUTOMATIONS'});
    assert.equal(read('unrelated'),undefined);
    assert.equal(read(),JSON.stringify(next));
    const second=open();
    second.assertAutomationsCurrent();
    external.prepare("DELETE FROM settings WHERE key='tools'").run();
    assert.throws(()=>second.assertDispatchSettingsCurrent(),/变化/);
    const third=open();
    third.assertAutomationsCurrent();
    external.prepare("INSERT INTO settings VALUES('tools','null')").run();
    assert.throws(()=>third.assertDispatchSettingsCurrent(),/变化/);
    assert.equal(external.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {external.close();}
});

for(const encoding of ['UTF-8','UTF-16le','UTF-16be']) test('legacy '+encoding+' JSON stays exact through migration, streaming and a direct old-client read',t=>{
  const {open,file}=profile(t);
  const {thread,run,step}=workload();
  const archive=fixtureThread(17);
  archive.title='𠀋 · 历史恢复 👩‍💻　“标题”';
  archive.runs[0].steps[0].output+='\n\u0000e\u0301↔️';
  const original=new DatabaseSync(file);
  try {
    original.exec("PRAGMA encoding='"+encoding+"';CREATE TABLE threads(id TEXT PRIMARY KEY,body TEXT NOT NULL)");
    original.prepare('INSERT INTO threads VALUES(?,?)').run(archive.id,JSON.stringify(archive));
  } finally {original.close();}
  const store=open();
  assert.deepEqual(store.threads.get(archive.id),archive);
  assert.equal(store.db.prepare('PRAGMA encoding').get().encoding.toLowerCase(),encoding.toLowerCase());
  const settings=()=>['journal_mode','synchronous','wal_autocheckpoint'].map(name=>Object.values(store.db.prepare('PRAGMA '+name).get())[0]);
  const before=settings();
  store.save(thread);
  step.output='进度 · 🧭';
  store.save(thread,[{runId:run.id,stepId:step.id}]);
  assert.equal(store.readArchivedThread(thread.id).runs.at(-1).steps[0].output,step.output);
  run.state=step.state='completed';
  step.output+=' · 结束';
  store.save(thread);
  assert.deepEqual(settings(),before);
  const legacy=new DatabaseSync(file,{readOnly:true});
  try {
    const read=legacy.prepare('SELECT body FROM threads WHERE id=?');
    for(const expected of [thread,archive]) assert.equal(read.get(expected.id).body,JSON.stringify(expected));
    assert.equal(legacy.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {legacy.close();}
  store.close();
  const reopened=open();
  assert.deepEqual(reopened.threads.get(archive.id),archive);
  assert.deepEqual(reopened.threads.get(thread.id),thread);
});
