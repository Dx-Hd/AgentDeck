'use strict';

// node desktop/tests/bench-project-views.cjs <baseline> <candidate> > project-views.json
// Read-only panels and preflight checks. No device listener, git or provider.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const {fixtureThread,threadCount}=require('./bench-history.cjs');

const hash=value=>createHash('sha256').update(value).digest('hex');
const sha=file=>hash(fs.readFileSync(file));
function sources(app) {
  const dir=path.join(app,'desktop/core');
  const rows=fs.readdirSync(dir).sort().filter(name=>name.endsWith('.cjs')).map(name=>[name,sha(path.join(dir,name))]);
  return hash(JSON.stringify(rows));
}
function location(root) {
  assert.equal(fs.realpathSync.native(root),root);
  assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
  assert.match(path.basename(root),/^ad-view-perf-[\w-]{6}$/);
  const info=fs.lstatSync(root,{bigint:true});
  return hash([info.ino,info.dev,info.birthtimeNs].join('/'));
}
function seed(file,projects) {
  const database=new DatabaseSync(file);
  try {
    database.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,body TEXT NOT NULL);CREATE TABLE settings(key TEXT PRIMARY KEY,body TEXT NOT NULL);BEGIN');
    database.prepare('INSERT INTO settings VALUES(?,?)').run('project',JSON.stringify(projects[0]));
    const save=database.prepare('INSERT INTO threads VALUES(?,?)');
    const expected=[];
    for(let i=0;i<threadCount;i++) {
      const row=fixtureThread(i);
      row.project=projects[i%projects.length];
      save.run(row.id,JSON.stringify(row));
      if(!i || i%projects.length===0) expected.push(row.id);
    }
    database.exec('COMMIT');
    return expected;
  } finally {database.close();}
}
async function sample(app,root,stamp) {
  assert.equal(location(root),stamp);
  const file=path.join(root,'current.sqlite');
  assert.equal(fs.realpathSync.native(file),file);
  assert.ok(fs.lstatSync(file).isFile() && fs.statSync(file).nlink===1);
  const load=name=>require(path.join(app,'desktop/core/'+name+'.cjs'));
  const {Store}=load('store'),{Engine}=load('engine'),{DeviceHub}=load('device-hub'),{TaskRelay}=load('task-relay');
  const store=new Store(file),engine=new Engine(store,{runStep:()=>assert.fail('no model')});
  const hub=new DeviceHub(engine,{createBridge:()=>assert.fail('no device')});
  const relay=new TaskRelay(engine),project=path.join(root,'p0'),alternate=path.join(root,'p1');
  try {
    assert.equal(engine.project,project);
    assert.equal(store.threads.cold.size,threadCount);
    const reads={},loadBody=store.journal.load.bind(store.journal);
    let stage;
    store.journal.load=id=>{reads[stage]++;return loadBody(id);};
    const snapshots={},times={};
    function inspect(name,fn) {
      stage=name;reads[name]=0;
      const start=performance.now();
      const value=fn();
      times[name]=performance.now()-start;
      global.gc();
      snapshots[name]={loaded:[...store.threads.loaded()].length,heapBytes:process.memoryUsage().heapUsed};
      return value;
    }
    global.gc();
    const first=inspect('open',()=>relay.status({project}));
    const next=inspect('refresh',()=>relay.status({project}));
    assert.deepEqual(first,next);
    inspect('idle',()=>relay.assertIdle(project));
    const history=inspect('secondary',()=>hub.status({project:alternate}));
    assert.equal(history.enabled,false);
    assert.equal(hub.session,null);
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    return {reads,times,snapshots,taskIds:first.tasks.map(item=>item.threadId).sort(),
      taskDigest:hash(JSON.stringify(first.tasks)),peakKiB:process.resourceUsage().maxRSS};
  } finally {await hub.close();await engine.stop();store.close();}
}
function benchmark(args) {
  assert.equal(args.length,2);
  const builds=args.map((dir,index)=>{
    const app=fs.realpathSync.native(dir);
    return {app,label:index?'B':'A',core:sources(app),rows:[]};
  });
  assert.notEqual(builds[0].core,builds[1].core);
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-view-perf-')),stamp=location(root);
  try {
    const projects=Array.from({length:6},(_,i)=>path.join(root,'p'+i));
    for(const dir of projects) fs.mkdirSync(dir);
    const file=path.join(root,'current.sqlite'),initial=path.join(root,'seed.sqlite');
    const ids=seed(initial,projects).sort(),digest=sha(initial);
    let reference;
    for(let pair=0;pair<5;pair++) for(const build of pair%2?[...builds].reverse():builds) {
      assert.equal(location(root),stamp);
      fs.copyFileSync(initial,file,fs.constants.COPYFILE_EXCL);
      const child=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',build.app,root,stamp],
        {encoding:'utf8',windowsHide:true,timeout:30000,env:{...process.env,NODE_OPTIONS:'',NODE_DISABLE_COMPILE_CACHE:'1',
          APPDATA:root,LOCALAPPDATA:root,USERPROFILE:root,HOME:root}});
      assert.equal(child.status,0,child.stderr || String(child.error));
      const {taskIds,taskDigest,...row}=JSON.parse(child.stdout);
      reference??=taskDigest;
      assert.equal(taskDigest,reference);
      assert.deepEqual(taskIds,ids);
      build.rows.push(row);
      assert.equal(location(root),stamp);
      assert.equal(fs.realpathSync.native(file),file);
      fs.unlinkSync(file);
    }
    assert.equal(sha(initial),digest);
    const stats=values=>{
      values.sort((a,b)=>a-b);
      return {median:values[2],p95:values[4]};
    };
    for(const build of builds) {
      assert.equal(sources(build.app),build.core);
      for(const row of build.rows) assert.deepEqual(row.reads,build.rows[0].reads);
      build.times=Object.fromEntries(Object.keys(build.rows[0].times).map(key=>[key,stats(build.rows.map(row=>row.times[key]))]));
      build.heapAfter=stats(build.rows.map(row=>row.snapshots.secondary.heapBytes));
      build.peakKiB=stats(build.rows.map(row=>row.peakKiB));
    }
    return {pairs:5,script:sha(__filename),fixtureScript:sha(require.resolve('./bench-history.cjs')),seed:digest,threads:threadCount,
      projects:projects.length,tasks:ids.length,taskDigest:reference,measuredAt:new Date().toISOString(),node:process.version,
      sqlite:process.versions.sqlite,system:os.release(),cpu:os.cpus()[0]?.model,builds};
  } finally {
    assert.equal(location(root),stamp);
    fs.rmSync(root,{recursive:true,maxRetries:5,retryDelay:100});
  }
}

if(require.main===module) {
  const args=process.argv.slice(2);
  Promise.resolve(args[0]==='--worker'?sample(...args.slice(1)):benchmark(args))
    .then(value=>process.stdout.write(JSON.stringify(value,null,2)+'\n'))
    .catch(error=>{console.error(error);process.exitCode=1;});
}
