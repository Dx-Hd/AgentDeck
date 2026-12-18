'use strict';

// node desktop/tests/bench-engine-round.cjs [--self-test] <baseline> <candidate> > result.json
// Independent processes, real Engine queue and 220 ms stream timer. Only the
// model is synthetic. A reduced self-test is never a performance comparison.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');
const {DatabaseSync}=require('node:sqlite');
const {writeFixture}=require('./bench-history.cjs');
const {workload}=require('./bench-stream-history.cjs');

const digest=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>digest(JSON.stringify(value));
const sha=file=>digest(fs.readFileSync(file));
const text='@开发工程师 只读核对本轮记录，禁止二次委派。';
const answer='本轮只读检查已完成。';
const example='engine-round-history';
const cases=['short','long'];
const temporary=root=>path.dirname(root)===fs.realpathSync.native(os.tmpdir()) && /^ad-engine-round-[\w-]{6}$/.test(path.basename(root));
const identity=(file,dir=false)=>{
  const info=fs.lstatSync(file,{bigint:true});
  assert.ok(!info.isSymbolicLink() && (dir?info.isDirectory():info.isFile() && info.nlink===1n) &&
    fs.realpathSync.native(file)===file,'基准路径或文件身份变化，请保留现场。');
  return [info.dev,info.ino,info.birthtimeNs].join('/');
};

function fingerprint(app) {
  const core=path.join(app,'desktop/core');
  const version=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8'));
  assert.equal(version.name,'agentdeck');
  const rows=fs.readdirSync(core).sort().filter(name=>name.endsWith('.cjs')).map(name=>[name,sha(path.join(core,name))]);
  const tracked=new Set(['engine.cjs','store.cjs','thread-storage.cjs','history-projection.cjs']);
  return {version:version.version,core:hash(rows),tracked:Object.fromEntries(rows.filter(([name])=>tracked.has(name)))};
}

function history(project,kind) {
  const {thread}=workload();
  assert.equal(thread.runs.length,96);
  const seed=hash(thread);
  assert.equal(thread.runs.pop().state,'running');
  if(kind==='short') thread.runs=thread.runs.slice(-1);
  assert.ok(thread.runs.every(run=>run.state==='completed'));
  Object.assign(thread,{id:example,project,createdAt:thread.runs[0].createdAt,updatedAt:thread.runs.at(-1).finishedAt});
  return {thread,seed};
}

async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error('未收到真实的 Engine 状态或流式保存通知。')),15000);
    })]);
  } finally {clearTimeout(timer);}
}

function durable(db) {
  const values=Object.fromEntries(['journal_mode','page_size','synchronous','wal_autocheckpoint'].map(key=>
    [key,Object.values(db.prepare('PRAGMA '+key).get())[0]]));
  assert.deepEqual(values,{journal_mode:'wal',page_size:4096,synchronous:2,wal_autocheckpoint:1000});
  return values;
}

function verifyRound(raw,run,archive,prompt,trace,reply) {
  const saved=JSON.parse(raw);
  const active=saved.runs.pop();
  assert.equal(hash(saved.runs),hash(archive.runs),'历史正文或旧轮次发生变化。');
  assert.equal(saved.id,archive.id);
  assert.equal(saved.project,archive.project);
  assert.equal(active.id,run.id);
  assert.equal(active.prompt,text);
  assert.equal(active.state,'completed',active.error);
  assert.equal(active.noDelegation,true);
  assert.equal(active.reviewOnly,true);
  assert.equal(active.steps.length,1);
  const [step]=active.steps;
  assert.equal(step.roleId,'developer');
  assert.equal(step.access,'read');
  assert.equal(step.kind,'work');
  assert.equal(step.state,'completed',step.error);
  assert.equal(step.attempt,1);
  assert.equal(step.output,reply);
  assert.deepEqual(step.files,[]);
  assert.equal(step.diff,'');
  const ticks=[active.createdAt,active.startedAt,step.startedAt,step.finishedAt,active.finishedAt,saved.updatedAt];
  assert.ok(ticks.every((stamp,i)=>Number.isSafeInteger(stamp) && (!i || stamp>=ticks[i-1])));
  assert.equal(trace[0].run,'queued');
  assert.equal(trace[0].step,'queued');
  assert.equal(trace.at(-1).run,'completed');
  assert.equal(trace.at(-1).step,'completed');
  assert.equal(trace.at(-1).phase,'released');
  assert.deepEqual(trace.filter(row=>row.phase==='stream').map(row=>row.output),
    Array.from(reply,(_,i)=>reply.slice(0,i+1)));
  assert.ok(trace.filter(row=>row.phase==='stream').every(row=>row.run==='running' && row.step==='running'));
  // Compare all stored data except the clock, two new UUIDs and temporary
  // directory. The archived prefix was also checked byte for byte above.
  const cleanPrompt=prompt.replaceAll(active.id,'<run>').replaceAll(step.id,'<step>')
    .replaceAll(JSON.stringify(saved.project).slice(1,-1),'<project>').replaceAll(saved.project,'<project>');
  saved.project='<project>';
  saved.updatedAt=0;
  Object.assign(active,{id:'<run>',createdAt:0,startedAt:0,finishedAt:0});
  Object.assign(step,{id:'<step>',startedAt:0,finishedAt:0});
  saved.runs.push(active);
  return {semantic:hash(saved),prompt:digest(cleanPrompt),history:hash(archive.runs),trace:hash(trace),
    rounds:saved.runs.length,streams:reply.length,bytes:Buffer.byteLength(raw)};
}

async function worker(app,root,kind,mode,stamp) {
  assert.ok(temporary(root) && cases.includes(kind) && ['check','measure'].includes(mode));
  const file=path.join(root,'workspace.sqlite'),project=path.join(root,'project');
  assert.equal(hash([identity(root,true),identity(project,true),identity(file)]),stamp);
  assert.deepEqual(fs.readdirSync(project),[]);
  assert.ok(['-journal','-shm','-wal'].every(suffix=>!fs.existsSync(file+suffix)));
  const load=name=>require(path.join(app,'desktop/core',name+'.cjs'));
  const {Engine}=load('engine'),{Store}=load('store');
  const {thread:archive,seed}=history(project,kind);
  const reply=mode==='check'?answer.slice(0,2):answer;
  const background=mode==='check'?0:500;
  // Seed the pre-existing conversation, warm derivative summaries, and
  // close cleanly before measuring an actual follow-up round.
  const setup=new Store(file);
  try {
    assert.equal(setup.threads.size,background);
    setup.save(archive);
  } finally {setup.close();}
  const store=new Store(file),done=Promise.withResolvers();
  const saves=[],trace=[],frames=[],revisions=new Set();
  let started,submitted,returned,notify,raw,round,dispatched=0,prompt,observerMs=0,issue;
  const times={},counts={};
  const adapters={async runStep(call) {
    try {
      submitted=performance.now();
      assert.equal(++dispatched,1);
      assert.equal(call.project,project);
      assert.equal(call.role.id,'developer');
      assert.equal(call.role.access,'read');
      assert.equal(call.schema,undefined);
      call.beforePrompt?.(call.role);
      prompt=call.prompt;
      assert.ok(prompt.includes(text));
      let output='';
      for(const token of reply) {
        const ready=notify=Promise.withResolvers();
        const mark=performance.now();
        output+=token;
        call.onUpdate({text:output});
        const frame=await bounded(ready.promise);
        frames.push(performance.now()-mark);
        assert.equal(frame.output,output);
        assert.equal(frame.matches,true);
      }
      returned=performance.now();
      return {text:output,confirmedModel:'fixture-read-only'};
    } catch(error) {issue=error;throw error;}
  }};
  const engine=new Engine(store,adapters,(id,refresh,streams)=>{
    if(id!==example || started===undefined) return;
    const run=store.threads.get(example).runs.at(-1),step=run.steps[0];
    const phase=refresh?engine.busyProjects.has(project.toLowerCase())?'reserved':'released':streams?'stream':'change';
    const row={phase,run:run.state,step:step.state,output:step.output,finished:!!step.finishedAt};
    trace.push(row);
    // Engine.onChange is the desktop notification boundary. Capture the
    // actual argument here, independent of the SQLite persistence strategy.
    const save=saves.at(-1);
    if(!refresh && save && !save.notification) save.notification=streams?'stream':'full';
    if(streams && notify) {
      notify.resolve({...row,matches:streams.length===1 && streams[0].runId===run.id && streams[0].stepId===step.id});
      notify=null;
    }
    if(phase==='released') done.resolve(performance.now());
  });
  try {
    engine.tools=[{id:'codex',available:true,access:['read','write']}];
    await engine.setProject(project);
    const durability=durable(store.db);
    const thread=store.threads.get(example);
    assert.equal(JSON.stringify(thread),JSON.stringify(archive));
    const hasJournal=store.db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='thread_stream_v1'").get();
    const read=store.db.prepare('SELECT r.revision,'+(hasJournal?'s.id IS NOT NULL':'0')+' AS journal FROM history_search_revisions r '+
      (hasJournal?'LEFT JOIN thread_stream_v1 s ON s.id=r.id ':'')+'WHERE r.id=?');
    revisions.add(read.get(example).revision);
    const original=store.save;
    store.save=function(record,...args) {
      if(record.id!==example) return original.call(this,record,...args);
      const run=record.runs.at(-1),step=run.steps[0];
      const [streams,checkpoint]=args;
      if(checkpoint) assert.ok(!streams && checkpoint===run);
      const phase=streams?'stream':run.state==='completed'?'final':run.state==='queued'?'initial':'transition';
      const start=performance.now();
      const result=original.call(this,record,...args);
      const saved=performance.now();
      // Observe the persisted revision after stopping the save timer. No
      // repeated decoding of 95 previous rounds while the provider is active.
      const {revision,journal}=read.get(example);
      assert.ok(revision && !revisions.has(revision),'保存版本没有更新。');
      revisions.add(revision);
      saves.push({phase,checkpoint:!!checkpoint,storage:journal?'append':'full',ms:saved-start,
        at:start-started,run:run.state,step:step.state});
      observerMs+=performance.now()-saved;
      return result;
    };
    global.gc();
    started=performance.now();
    const ids=await engine.send({threadId:example,text});
    const queued=performance.now();
    const end=await bounded(done.promise);
    if(issue) throw issue;
    assert.equal(dispatched,1);
    assert.equal(engine.active.size,0);
    assert.equal(engine.pending.length,0);
    assert.equal(engine.timers.size,0);
    assert.equal(store.threads.size,background+1);
    assert.equal(frames.length,reply.length);
    assert.deepEqual(durable(store.db),durability);
    const {run}=engine.resolve(ids);
    assert.equal(run.state,'completed',run.error);
    raw=store.db.prepare('SELECT body FROM threads WHERE id=?').get(example).body;
    assert.equal(raw,JSON.stringify(thread));
    assert.equal(raw,JSON.stringify(store.readArchivedThread(example)));
    if(hasJournal) assert.equal(store.db.prepare('SELECT count(*) AS n FROM thread_stream_v1').get().n,0);
    const proof=verifyRound(raw,run,archive,prompt,trace,reply);
    const sum=rows=>rows.reduce((n,v)=>n+v,0);
    const phases=name=>saves.filter(row=>row.phase===name).map(row=>row.ms);
    assert.equal(phases('stream').length,reply.length);
    assert.equal(phases('initial').length,1);
    assert.equal(phases('final').length,1);
    assert.equal(saves[0].storage,'full');
    assert.equal(saves.at(-1).storage,'full');
    for(const save of saves) assert.equal(save.notification,save.phase==='stream'?'stream':'full',
      '状态检查点必须通知工作台完整读取，只有流式正文可以发送增量。');
    Object.assign(times,{wallMs:end-started,queueMs:queued-started,toProviderMs:submitted-started,afterProviderMs:end-returned,
      streamRoundtripMs:frames,excludingStreamMs:end-started-sum(frames),initialMs:phases('initial')[0],
      transitionTotalMs:sum(phases('transition')),streamSaveMs:phases('stream'),finalMs:phases('final')[0],
      saveTotalMs:sum(saves.map(row=>row.ms)),longestSaveMs:Math.max(...saves.map(row=>row.ms)),observerMs});
    const checkpoints=saves.filter(row=>row.checkpoint);
    Object.assign(counts,{dispatched,storage:saves.length,full:saves.filter(row=>row.storage==='full').length,
      append:saves.filter(row=>row.storage==='append').length,notifications:trace.length,
      checkpointRequested:checkpoints.length,checkpointAppended:checkpoints.filter(row=>row.storage==='append').length,
      checkpointFullNotices:checkpoints.filter(row=>row.notification==='full').length});
    round={proof:{...proof,seed,durability},trace,saves,times,counts};
    store.save=original;
  } finally {
    await engine.stop();
    const closing=performance.now();
    store.close();
    times.closeMs=performance.now()-closing;
    times.savesAndCloseMs=times.saveTotalMs+times.closeMs;
  }
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA query_only=ON');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('SELECT body FROM threads WHERE id=?').get(example).body,raw);
    assert.equal(db.prepare('SELECT count(*) AS n FROM threads').get().n,background+1);
  } finally {db.close();}
  assert.deepEqual(fs.readdirSync(project),[]);
  return round;
}

function aggregate(rows) {
  return Object.fromEntries(Object.keys(rows[0].times).map(key=>{
    const values=rows.flatMap(row=>row.times[key]).sort((a,b)=>a-b),n=values.length;
    assert.ok(n && values.every(value=>Number.isFinite(value) && value>=0),key);
    return [key,{count:n,median:(values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2,p95:values[Math.ceil(n*.95)-1]}];
  }));
}

function run(paths,check) {
  const builds=paths.map((dir,i)=>{
    const app=fs.realpathSync.native(dir);
    return {app,label:i?'B':'A',...fingerprint(app),cases:{short:[],long:[]}};
  });
  if(!check) assert.notEqual(builds[0].core,builds[1].core,'请分别给出改动前后的源码目录。');
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-engine-round-'));
  const project=path.join(root,'project'),seed=path.join(root,'seed.sqlite'),file=path.join(root,'workspace.sqlite');
  const rootStamp=identity(root,true),order=[],proofs={};
  const pairs=check?1:5;
  let projectStamp,seedStamp,workStamp;
  try {
    fs.mkdirSync(project);projectStamp=identity(project,true);
    const fixture=check?(fs.writeFileSync(seed,'',{flag:'wx'}),{threads:0}):writeFixture(seed);
    seedStamp=identity(seed);
    for(let index=0;index<pairs;index++) for(const kind of index%2?[...cases].reverse():cases) {
      for(const target of index%2?[...builds].reverse():builds) {
        assert.equal(identity(root,true),rootStamp);
        assert.equal(identity(project,true),projectStamp);
        assert.equal(identity(seed),seedStamp);
        fs.copyFileSync(seed,file,fs.constants.COPYFILE_EXCL);
        workStamp=identity(file);
        const child=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',target.app,root,kind,
          check?'check':'measure',hash([rootStamp,projectStamp,workStamp])],
          {cwd:project,windowsHide:true,encoding:'utf8',timeout:60000,env:{...process.env,HOME:root,USERPROFILE:root,
            APPDATA:root,LOCALAPPDATA:root,NODE_OPTIONS:'',NODE_COMPILE_CACHE:'',NODE_DISABLE_COMPILE_CACHE:'1'}});
        if(child.error) throw child.error;
        assert.equal(child.status,0,child.stderr);
        const row=JSON.parse(child.stdout);
        proofs[kind]??=row.proof;
        assert.deepEqual(row.proof,proofs[kind],'受测版本的输入、更新时序、持久化结果或 SQLite 配置不同。');
        const previous=target.cases[kind][0];
        if(previous) assert.deepEqual(row.counts,previous.counts);
        target.cases[kind].push(row);
        order.push([index+1,kind,target.label]);
        assert.equal(identity(file),workStamp);
        fs.unlinkSync(file);workStamp=null;
      }
    }
    for(const build of builds) {
      assert.equal(fingerprint(build.app).core,build.core,'测量期间源码有变动。');
      build.stats=Object.fromEntries(cases.map(kind=>[kind,aggregate(build.cases[kind])]));
    }
    return {status:check?'self-test-only':'measured',pairs,fixture,order,builds,measuredAt:new Date().toISOString(),
      host:{node:process.version,sqlite:process.versions.sqlite,windows:os.release(),cpu:os.cpus()[0].model},
      scripts:Object.fromEntries(['bench-engine-round','bench-stream-history','bench-history'].map(name=>
        [name,sha(path.join(__dirname,name+'.cjs'))]))};
  } finally {
    assert.ok(temporary(root) && identity(root,true)===rootStamp);
    if(workStamp && identity(file)===workStamp) fs.unlinkSync(file);
    if(seedStamp && identity(seed)===seedStamp) fs.unlinkSync(seed);
    if(projectStamp && identity(project,true)===projectStamp) fs.rmdirSync(project);
    fs.rmdirSync(root);
  }
}

if(require.main===module) {
  const args=process.argv.slice(2);
  if(args[0]==='--worker') worker(...args.slice(1)).then(result=>process.stdout.write(JSON.stringify(result)))
    .catch(error=>{console.error(error);process.exitCode=1;});
  else {
    const check=args[0]==='--self-test';
    if(check) args.shift();
    assert.ok(args.length===2 && !args.some(value=>value.startsWith('--')),
      '用法 node desktop/tests/bench-engine-round.cjs [--self-test] <基线源码> <候选源码>');
    process.stdout.write(JSON.stringify(run(args,check),null,2)+'\n');
  }
}
