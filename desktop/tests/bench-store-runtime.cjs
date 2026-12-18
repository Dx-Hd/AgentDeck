'use strict';

// node desktop/tests/bench-store-runtime.cjs [--phases] [--migrations] <original> <candidate> > store-runtime.json
// One migration, then five independent reopens per build. --migrations repeats
// the migration for each pair. --phases is diagnostic and has additional overhead.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {writeFixture}=require('./bench-history.cjs');
const {workload}=require('./bench-stream-history.cjs');

const digest=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>digest(JSON.stringify(value));
const temporary=root=>path.dirname(root)===fs.realpathSync.native(os.tmpdir()) && /^ad-runtime-[\w-]{6}$/.test(path.basename(root));
const fingerprint=app=> {
  const core=path.join(app,'desktop','core');
  return hash(fs.readdirSync(core).sort().filter(n=>n.endsWith('.cjs')).map(n=>[n,digest(fs.readFileSync(path.join(core,n)))]));
};

async function measure(app,root,mode,detail) {
  assert.ok(temporary(fs.realpathSync.native(root)));
  const file=path.join(root,'workspace.sqlite');
  assert.ok(fs.lstatSync(file).isFile() && fs.statSync(file).nlink===1);
  const core=name=>require(path.join(app,'desktop','core',name+'.cjs'));
  const {Store}=core('store'),{Engine}=core('engine'),{WorkspaceFeed}=core('workspace-feed');
  const trace=detail==='phases'?require('./bench-store-phases.cjs').observe(file):null;
  let times;
  global.gc();
  trace?.enter('open');
  const start=performance.now();
  const store=new Store(file);
  const opened=performance.now();
  try {
    trace?.leave(store);
    const engine=new Engine(store,{});
    await engine.recoverVisual();await engine.recoverDeliveries();await engine.recoverAutomationRuns();
    const feed=new WorkspaceFeed({engine,globals:()=>engine.globals(),automations:()=>({rules:[]})});
    const state=feed.state();
    const first=JSON.stringify([state,feed.detail({threadId:state.threads[0].id})]);
    const elapsed=performance.now()-start;
    assert.equal(state.threads.length,500);
    global.gc();
    const {rss,heapUsed}=process.memoryUsage();
    times={openMs:opened-start,firstMs:elapsed,rss,heapUsed};
    // Check the release identity independently. Every other byte of the
    // serialized state and detail must still agree across versions.
    const version=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8')).version;
    assert.equal(state.version,version);
    const [snapshot,detailState]=JSON.parse(first);
    delete snapshot.version;
    const comparable=JSON.stringify([snapshot,detailState]);
    const proof={first:digest(comparable),bytes:Buffer.byteLength(comparable)};
    const wire={version,sha256:digest(first),bytes:Buffer.byteLength(first)};
    const durability=Object.fromEntries(['journal_mode','synchronous','wal_autocheckpoint','page_size'].map(key=>
      [key,Object.values(store.db.prepare('PRAGMA '+key).get())[0]]));
    assert.equal(durability.journal_mode,'wal');
    assert.ok(durability.synchronous>=2 && durability.wal_autocheckpoint>0);
    if(mode==='measure') {
      const {thread,run,step}=workload();
      thread.id='long-trial';
      trace?.enter('insert');
      const inserted=performance.now();
      store.save(thread);
      times.insertMs=performance.now()-inserted;
      trace?.leave(store);
      const saved=[];
      for(let index=0;index<10;index++) {
        thread.updatedAt++;
        step.output+='测';
        trace?.enter('stream'+index);
        const start=performance.now();
        engine.persistThread(thread,[{runId:run.id,stepId:step.id}]);
        saved.push(performance.now()-start);
        trace?.leave(store);
      }
      times.streamMs=saved;
      const archived=store.readArchivedThread(thread.id);
      assert.deepEqual(archived,JSON.parse(JSON.stringify(thread)));
      proof.answer=hash(archived);
      proof.before=thread.runs[0].steps[0].output.length;
      trace?.enter('final');
      const final=performance.now();
      step.state=run.state='completed';engine.persistThread(thread);
      times.finalMs=performance.now()-final;
      trace?.leave(store);
      times.saveTotalMs=times.insertMs+times.finalMs+saved.reduce((sum,n)=>sum+n,0);
      times.slowestSaveMs=Math.max(times.insertMs,times.finalMs,...saved);
      assert.equal(hash(store.readArchivedThread(thread.id)),hash(thread));
      // A previous client reads this row without knowing about a stream journal.
      const raw=store.db.prepare('SELECT body FROM threads WHERE id=?').get(thread.id).body;
      assert.equal(raw,JSON.stringify(thread));
      proof.final=digest(raw);
      proof.finalBytes=Buffer.byteLength(raw);
    }
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    return {times,proof,wire,durability,...(trace?{phases:trace.rows}:{})};
  } finally {
    trace?.close();
    const closing=performance.now();
    store.close();
    if(times) {
      times.closeMs=performance.now()-closing;
      if(times.saveTotalMs) times.saveAndCloseMs=times.saveTotalMs+times.closeMs;
    }
  }
}

function aggregate(results) {
  return Object.fromEntries(Object.keys(results[0].times).map(key=>{
    const rows=results.flatMap(r=>r.times[key]).sort((a,b)=>a-b);
    const half=Math.floor(rows.length/2);
    const median=rows.length%2?rows[half]:(rows[half]+rows[half-1])/2;
    return [key,{count:rows.length,median,p95:rows[Math.ceil(.95*rows.length)-1]}];
  }));
}

function run(paths,{phases,migrations}) {
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ad-runtime-')));
  assert.ok(temporary(root));
  try {
    const file=path.join(root,'workspace.sqlite');
    const original=path.join(root,'legacy.sqlite');
    const fixture=writeFixture(original);
    function one(app,mode) {
      const child=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',app,root,mode,phases?'phases':'plain'],
        {windowsHide:true,encoding:'utf8',timeout:60000});
      assert.equal(child.status,0,String(child.stderr || child.error));
      return JSON.parse(child.stdout);
    }
    const builds=paths.map((dir,i)=>{
      const app=fs.realpathSync.native(dir);
      const core=fingerprint(app);
      fs.copyFileSync(original,file);
      const firstOpen=one(app,'migrate');
      const saved=path.join(root,i+'.sqlite');
      fs.renameSync(file,saved);
      return {app,core,saved,firstOpen,raw:[],...(migrations?{migrationRaw:[firstOpen]}:{})};
    });
    for(const build of builds) {
      assert.deepEqual(build.firstOpen.proof,builds[0].firstOpen.proof);
      assert.deepEqual(build.firstOpen.durability,builds[0].firstOpen.durability);
    }
    for(let round=0;round<5;round++) for(const build of round%2?[...builds].reverse():builds) {
      if(migrations && round>0) {
        fs.copyFileSync(original,file);
        const migration=one(build.app,'migrate');
        assert.deepEqual(migration.proof,build.firstOpen.proof);
        assert.deepEqual(migration.wire,build.firstOpen.wire);
        assert.deepEqual(migration.durability,build.firstOpen.durability);
        build.migrationRaw.push(migration);
      }
      fs.copyFileSync(build.saved,file);
      const item=one(build.app,'measure');
      assert.equal(item.proof.first,build.firstOpen.proof.first);
      assert.deepEqual(item.wire,build.firstOpen.wire);
      assert.deepEqual(item.durability,build.firstOpen.durability);
      if(builds[0].raw.length) assert.deepEqual(item.proof,builds[0].raw[0].proof);
      build.raw.push(item);
    }
    for(const b of builds) {
      assert.equal(b.core,fingerprint(b.app),'受测源码在测量期间变化');
      b.stats=aggregate(b.raw);
      if(migrations) b.migrationStats=aggregate(b.migrationRaw);
      delete b.saved;
    }
    return {fixture,builds,node:process.version,sqlite:process.versions.sqlite,windows:os.release(),cpu:os.cpus()[0].model,
      script:digest(fs.readFileSync(__filename)),measuredAt:new Date().toISOString(),phases,migrations};
  } finally {
    assert.ok(temporary(fs.realpathSync.native(root)));
    fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
  }
}

if(process.argv[2]==='--worker') {
  measure(...process.argv.slice(3)).then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error);process.exitCode=1;});
} else {
  const args=process.argv.slice(2),paths=args.filter(arg=>!['--phases','--migrations'].includes(arg));
  assert.equal(paths.length,2,'请给出基线和新版本的两个目录');
  console.log(JSON.stringify(run(paths,{phases:args.includes('--phases'),migrations:args.includes('--migrations')}),null,2));
}
