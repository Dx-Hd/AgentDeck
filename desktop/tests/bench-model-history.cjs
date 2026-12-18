'use strict';

// Measure only the synchronous recommendation over the full local history.
// No network calls, catalogue probes, provider invocations or user data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {fixtureThread,threadCount}=require('./bench-history.cjs');
const hash=input=>createHash('sha256').update(input).digest('hex');
const sha=file=>hash(fs.readFileSync(file));
const temp=fs.realpathSync.native(os.tmpdir());
const thresholds=[100,90];
const queries=10;
const names=['alpha','beta'];

function fingerprint(app) {
  const core=path.join(app,'desktop','core');
  return hash(JSON.stringify(fs.readdirSync(core).filter(file=>file.endsWith('.cjs')).sort()
    .map(file=>[file,sha(path.join(core,file))])));
}

function location(root) {
  assert.equal(path.dirname(root),temp);
  assert.match(path.basename(root),/^ad-model-perf-[\w-]{6}$/u);
  assert.equal(fs.realpathSync.native(root),root);
  const info=fs.lstatSync(root,{bigint:true});
  assert.ok(info.isDirectory() && !info.isSymbolicLink());
  return [info.dev,info.ino,info.birthtimeNs].join('/');
}

function seed(file,project) {
  const db=new DatabaseSync(file);
  let rounds=0;
  try {
    db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,body TEXT NOT NULL);BEGIN IMMEDIATE');
    const insert=db.prepare('INSERT INTO threads VALUES(?,?)');
    for(let index=0;index<threadCount;index++) {
      const thread=fixtureThread(index);
      thread.project=project;
      for(const run of thread.runs) {
        const slot=rounds++%2,[writer,reviewer]=run.steps;
        writer.confirmedModel=names[slot];
        writer.confirmedCost={amount:slot+1,currency:'USD'};
        writer.finishedAt-=10000*slot;
        reviewer.verdict=rounds%100<thresholds[slot]?'pass':'fail';
      }
      insert.run(thread.id,JSON.stringify(thread));
    }
    db.exec('COMMIT');
  } finally {db.close();}
  return rounds;
}

function worker(app,root,stamp) {
  assert.equal(location(root),stamp);
  const file=path.join(root,'current.sqlite');
  assert.equal(fs.realpathSync.native(file),file);
  assert.equal(fs.statSync(file).nlink,1);
  const load=name=>require(path.join(app,'desktop','core',name+'.cjs'));
  const {Store}=load('store'),{recommend}=load('model-strategy-history');
  const store=new Store(file),project=path.join(root,'shop');
  try {
    assert.equal(store.threads.cold.size,threadCount);
    const choices=names.map(model=>({choice:{provider:'codex',model}}));
    const writer={roleId:'developer',kind:'work',access:'write'};
    const read=store.journal.load.bind(store.journal);
    let reads=0;
    store.journal.load=id=>{reads++;return read(id);};
    const results=new Map(),times=[],loads=[];
    global.gc();
    const heapBefore=process.memoryUsage().heapUsed;
    for(let i=0;i<=queries;i++) {
      const mode=['speed','quality','economy'][i%3];
      reads=0;
      const start=performance.now();
      const result=recommend(store,project,writer,'普通任务',choices,mode);
      times.push(performance.now()-start);
      loads.push(reads);
      assert.equal(result.selected?.model,mode==='speed'?'beta':'alpha');
      if(results.has(mode)) assert.deepEqual(result,results.get(mode));
      else results.set(mode,result);
    }
    const samples=results.get('speed').rows.reduce((n,row)=>n+row.samples,0);
    assert.equal(store.threads.cold.size,threadCount);
    assert.deepEqual([...store.threads.loaded()],[]);
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    global.gc();
    return {samples,digest:hash(JSON.stringify([...results])),times,loads,heapBefore,
      heapAfter:process.memoryUsage().heapUsed,peakKiB:process.resourceUsage().maxRSS};
  } finally {store.close();}
}

const stats=input=>{
  const sorted=[...input].sort((a,b)=>a-b),n=sorted.length;
  return {median:(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2,p95:sorted[Math.ceil(.95*n)-1]};
};

function benchmark(args) {
  assert.ok(args.length===1 || args.length===2,'Provide a baseline source root, optionally followed by a candidate.');
  const builds=args.map(dir=>{
    const app=fs.realpathSync.native(dir);
    return {app,core:fingerprint(app),rows:[]};
  });
  if(builds.length===2) assert.notEqual(builds[0].core,builds[1].core);
  const root=fs.mkdtempSync(path.join(temp,'ad-model-perf-')),stamp=location(root);
  const pairs=builds.length===1?1:5;
  try {
    const project=path.join(root,'shop'),file=path.join(root,'current.sqlite'),data=path.join(root,'seed.sqlite');
    fs.mkdirSync(project);
    const rounds=seed(data,project);
    const {Store}=require(path.join(builds[0].app,'desktop/core/store.cjs'));
    new Store(data).close();
    const initial=sha(data);
    let reference;
    for(let pair=0;pair<pairs;pair++) for(const build of pair%2?[...builds].reverse():builds) {
      assert.equal(location(root),stamp);
      assert.equal(sha(data),initial);
      fs.copyFileSync(data,file,fs.constants.COPYFILE_EXCL);
      const child=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',build.app,root,stamp],
        {encoding:'utf8',windowsHide:true,timeout:90000,env:{...process.env,NODE_OPTIONS:'',NODE_DISABLE_COMPILE_CACHE:'1',
          APPDATA:root,LOCALAPPDATA:root,USERPROFILE:root,HOME:root}});
      assert.equal(child.status,0,child.stderr || String(child.error));
      const row=JSON.parse(child.stdout);
      reference??=row.digest;
      assert.equal(row.digest,reference);
      assert.equal(row.samples,rounds);
      build.rows.push(row);
      assert.equal(location(root),stamp);
      assert.equal(fs.realpathSync.native(file),file);
      fs.unlinkSync(file);
    }
    for(const build of builds) {
      assert.equal(fingerprint(build.app),build.core);
      const metric=fn=>stats(build.rows.map(fn));
      build.summary={firstMs:metric(row=>row.times[0]),repeatMs:metric(row=>stats(row.times.slice(1)).median),
        repeatReads:metric(row=>stats(row.loads.slice(1)).median),heapDelta:metric(row=>row.heapAfter-row.heapBefore),
        peakKiB:metric(row=>row.peakKiB)};
    }
    return {measuredAt:new Date().toISOString(),sqlite:process.versions.sqlite,node:process.version,
      cpu:os.cpus()[0]?.model,system:os.release(),pairs,threads:threadCount,rounds,queries,
      fixtureScript:sha(require.resolve('./bench-history.cjs')),script:sha(__filename),seed:initial,seedBytes:fs.statSync(data).size,builds};
  } finally {
    assert.equal(location(root),stamp);
    fs.rmSync(root,{recursive:true,maxRetries:4,retryDelay:100});
  }
}

if(require.main===module) {
  const args=process.argv.slice(2);
  const output=args[0]==='--worker'?worker(...args.slice(1)):benchmark(args);
  process.stdout.write(JSON.stringify(output,null,2)+'\n');
}
