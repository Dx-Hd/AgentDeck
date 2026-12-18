'use strict';

// node desktop/tests/bench-stage9.cjs [--projection-only] <checkout> [other-checkout] > report.json
// Each process gets a new copy of the same synthetic legacy SQLite file.
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {writeFixture}=require('./bench-history.cjs');
const {workload}=require('./bench-stream-history.cjs');

const processes=5,edits=10,queries=30,fileCount=1024,fileSize=2048;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const temporary=osPath=>path.dirname(osPath)===fs.realpathSync(os.tmpdir()) &&
  /^agentdeck-stage9-[a-z0-9]{6}$/i.test(path.basename(osPath));
const bytes=value=>Buffer.byteLength(JSON.stringify(value));

function identify(app) {
  const meta=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8'));
  assert.equal(meta.name,'agentdeck');
  const hashes={};
  for(const name of ['engine','store','workspace-feed','stream-detail','history-projection','team-activity',
    'efficiency','workspace','file-identity','saved-review-files']) {
    hashes[name]=sha(fs.readFileSync(path.join(app,'desktop','core',name+'.cjs')));
  }
  return {version:meta.version,hashes};
}

function projectFiles(project) {
  fs.mkdirSync(project);
  const digest=createHash('sha256');
  for(let i=0;i<fileCount;i++) {
    const folder='src-'+Math.floor(i/64);
    if(i%64===0) fs.mkdirSync(path.join(project,folder));
    const relative=folder+'/view-'+i+'.js';
    const source=('export const item='+i+';\n').padEnd(fileSize,' ');
    fs.writeFileSync(path.join(project,relative),source);
    digest.update(JSON.stringify([relative,sha(source)]));
  }
  return {fileCount,fileSize,sha256:digest.digest('hex')};
}

function history(load,database,measurements) {
  const {Store}=load('store'),{Engine}=load('engine'),{WorkspaceFeed}=load('workspace-feed');
  const {thread,run,step}=workload();
  const seed=sha(JSON.stringify(thread));
  global.gc();
  const start=performance.now();
  const store=new Store(database);
  measurements.openMs=performance.now()-start;
  try {
    const engine=new Engine(store,{});
    const feed=new WorkspaceFeed({engine,globals:()=>engine.globals(),automations:()=>({rules:[]})});
    const state=feed.state();
    assert.equal(state.threads.length,500);
    const firstBytes=bytes(state)+bytes(feed.detail({threadId:state.threads[0].id}));
    measurements.openToFirstJsonMs=performance.now()-start;
    global.gc();
    const memory=process.memoryUsage();
    measurements.openRssBytes=memory.rss;
    measurements.openHeapBytes=memory.heapUsed;
    // workload() normally reuses fixture thread 8. Keep all 500 archive rows.
    thread.id='long-live';
    store.save(thread);
    feed.change(thread.id,thread.project);
    let cursor=feed.selectedDetail({threadId:thread.id}).cursor;
    let wireBytes=0;
    measurements.saveMs=[];
    measurements.streamMs=[];
    for(let i=0;i<edits;i++) {
      thread.updatedAt++;
      step.output+='测';
      const start=performance.now();
      store.save(thread);
      const saved=performance.now();
      const event=feed.change(thread.id,undefined,[{runId:run.id,stepId:step.id}]);
      const detail=feed.selectedDetail({threadId:thread.id,cursor});
      wireBytes+=bytes(event)+bytes(detail);
      measurements.saveMs.push(saved-start);
      measurements.streamMs.push(performance.now()-saved);
      assert.equal(detail.patch.steps[0].append.output.text,'测');
      cursor=detail.cursor;
    }
    measurements.walBytes=fs.statSync(database+'-wal').size;
    assert.equal(store.readArchivedThread(thread.id).runs.at(-1).steps[0].output,step.output);
    const board=()=>feed.teamActivity();
    const metrics=i=>feed.efficiencyReport({groupBy:'project',offset:i%2*3,limit:3});
    assert.equal(board().total,1);
    const initial=metrics(0);
    assert.equal(initial.samples,1250+95);
    const expected=[initial,metrics(1)];
    measurements.activityMs=[];
    measurements.statisticsMs=[];
    for(let i=0;i<queries;i++) {
      const start=performance.now();
      const rows=board();
      const middle=performance.now();
      const page=metrics(i);
      const end=performance.now();
      measurements.activityMs.push(middle-start);
      measurements.statisticsMs.push(end-middle);
      assert.equal(rows.total,1);
      assert.deepEqual(page,expected[i%2]);
    }
    return {firstBytes,seed,rounds:thread.runs.length,wireBytes,board:sha(JSON.stringify(expected))};
  } finally {store.close();}
}

async function worker(app,root) {
  assert.ok(temporary(fs.realpathSync(root)));
  const database=path.join(root,'case.sqlite'),project=path.join(root,'project');
  assert.equal(fs.lstatSync(database).isFile(),true);
  assert.equal(fs.lstatSync(database).nlink,1);
  const load=name=>require(path.join(app,'desktop/core',name+'.cjs'));
  const measurements={};
  const archive=history(load,database,measurements);
  const {capture}=load('workspace');
  const {savedReviewWorkspaceKey}=load('saved-review-files');
  const start=performance.now();
  const snapshot=await capture(project);
  measurements.captureMs=performance.now()-start;
  assert.ok(snapshot.complete);
  assert.equal(snapshot.files.size,fileCount);
  assert.equal(snapshot.hashes.size,fileCount);
  for(const [file,body] of snapshot.files) assert.equal(snapshot.hashes.get(file),sha(body));
  const next=performance.now();
  const key=await savedReviewWorkspaceKey(project);
  measurements.workspaceKeyMs=performance.now()-next;
  assert.match(key,/^[a-f0-9]{64}$/);
  measurements.peakRssKiB=process.resourceUsage().maxRSS;
  return {checks:{...archive,workspaceKey:key,capture:sha(JSON.stringify([...snapshot.hashes]))},measurements};
}

function statistics(runs) {
  return Object.fromEntries(Object.keys(runs[0]).map(field=>{
    const values=runs.flatMap(run=>run[field]).sort((a,b)=>a-b);
    assert.ok(values.every(Number.isFinite));
    const middle=Math.floor(values.length/2);
    const median=values.length%2?values[middle]:(values[middle-1]+values[middle])/2;
    return [field,{samples:values.length,median,p95:values[Math.ceil(values.length*0.95)-1]}];
  }));
}

function benchmark(names) {
  const projectionOnly=names[0]==='--projection-only';
  if(projectionOnly) {
    names=names.slice(1);
    assert.equal(names.length,2,'仅比较投影和文件读取时，需要指定基准和候选目录。');
  }
  assert.ok(names.length===1 || names.length===2,'请指定 1 或 2 个待测工作树目录。');
  const apps=names.map(name=>{
    const app=fs.realpathSync(name);
    return {app,...identify(app),runs:[]};
  });
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'agentdeck-stage9-'));
  try {
    const changed=['workspace-feed','history-projection','team-activity','efficiency','workspace','saved-review-files'];
    if(projectionOnly) {
      // Isolate the measured changes while other features are under active
      // development. The candidate uses the same engine/store as the baseline.
      const baseline=apps[0].app;
      const source=apps[1].app;
      const app=path.join(root,'candidate');
      const core='desktop/core';
      fs.cpSync(path.join(baseline,core),path.join(app,core),{recursive:true});
      fs.copyFileSync(path.join(baseline,'package.json'),path.join(app,'package.json'));
      for(const name of changed) {
        fs.copyFileSync(path.join(source,core,name+'.cjs'),path.join(app,core,name+'.cjs'));
      }
      apps[1]={app,source,changed,...identify(app),runs:[]};
    }
    const original=path.join(root,'seed.sqlite');
    const archive=writeFixture(original);
    const files=projectFiles(path.join(root,'project'));
    let checks;
    for(let i=0;i<processes;i++) {
      // Reverse the order on alternate iterations to reduce warm-cache bias.
      for(const target of i%2?[...apps].reverse():apps) {
        const current=path.join(root,'case.sqlite');
        assert.ok(!fs.existsSync(current+'-wal') && !fs.existsSync(current+'-shm'));
        fs.copyFileSync(original,current,fs.constants.COPYFILE_EXCL);
        const child=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',target.app,root],
          {encoding:'utf8',timeout:120000,windowsHide:true});
        if(child.error) throw child.error;
        assert.equal(child.status,0,child.stderr);
        const sample=JSON.parse(child.stdout);
        checks??=sample.checks;
        assert.deepEqual(sample.checks,checks,'两次测量的工作区、统计结果或传输量不同，请先检查。');
        target.runs.push(sample.measurements);
        fs.unlinkSync(current);
      }
    }
    for(const target of apps) {
      assert.deepEqual(identify(target.app).hashes,target.hashes,'测量期间受测模块已变化。');
      if(target.source) {
        const current=identify(target.source);
        for(const name of changed) assert.equal(current.hashes[name],target.hashes[name],'测量期间候选模块已变化。');
      }
      target.summary=statistics(target.runs);
    }
    return {measuredAt:new Date().toISOString(),host:{node:process.version,sqlite:process.versions.sqlite,
      os:process.platform,release:os.release(),arch:process.arch,cpu:os.cpus()[0]?.model},
      method:{processes,edits,queries,benchmarkSha256:sha(fs.readFileSync(__filename))},archive,files,checks,apps};
  } finally {
    const actual=fs.realpathSync(root);
    assert.ok(actual===root && temporary(actual),'临时目录位置变化，已保留。');
    fs.rmSync(actual,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}

if(require.main===module) {
  const args=process.argv.slice(2);
  const result=args[0]==='--worker'?worker(args[1],args[2]):benchmark(args);
  Promise.resolve(result).then(value=>process.stdout.write(JSON.stringify(value,null,2)+'\n'))
    .catch(error=>{console.error(error);process.exitCode=1;});
}
