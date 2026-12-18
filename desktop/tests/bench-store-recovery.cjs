'use strict';

// node desktop/tests/bench-store-recovery.cjs [--quick] <before> <after>
// The seed is a real running round and a separately committed stream patch.
// No providers, project files, executable probes or recovery dispatches.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const {DatabaseSync}=require('node:sqlite');

const digest=data=>createHash('sha256').update(data).digest('hex');
const temp=fs.realpathSync.native(os.tmpdir());
const core=app=>path.join(app,'desktop','core');
const load=app=>require(path.join(core(app),'store.cjs')).Store;
const sha=file=>digest(fs.readFileSync(file));
const fingerprint=app=>digest(JSON.stringify(fs.readdirSync(core(app)).filter(name=>name.endsWith('.cjs')).sort()
  .map(name=>[name,sha(path.join(core(app),name))])));
function verifyRoot(root) {
  assert.equal(path.dirname(root),temp);
  assert.match(path.basename(root),/^ad-stream-recovery-[\w-]{6}$/);
  assert.equal(fs.realpathSync.native(root),root);
}
function seed(app,file,quick) {
  const thread=quick?require('./bench-history.cjs').fixtureThread(4):require('./bench-stream-history.cjs').workload().thread;
  if(quick) thread.runs[0].steps[0].output+='x'.repeat(256*1024);
  const run=thread.runs.at(-1),step=run.steps[0];
  run.state=step.state='running';
  const Store=load(app),store=new Store(file);
  try {
    store.save(thread);
    const before=JSON.stringify(thread);
    thread.updatedAt++;
    step.output+=' · 断点前的最后一次更新 🧭';
    store.save(thread,[{runId:run.id,stepId:step.id}]);
    const body=store.db.prepare('SELECT body FROM threads').get().body;
    const patches=store.db.prepare('SELECT patch FROM thread_stream_v1').all();
    assert.equal(body,before);
    assert.equal(patches.length,1);
    assert.equal(JSON.stringify(store.readArchivedThread(thread.id)),JSON.stringify(thread));
    run.state=step.state='interrupted';
    run.error='上次运行中断。可核对已完成的步骤后继续。';
    step.error='应用关闭前该步骤尚未取得完成回执。';
    return {rounds:thread.runs.length,bodyBytes:Buffer.byteLength(body),patchBytes:Buffer.byteLength(patches[0].patch),
      expected:digest(JSON.stringify(thread)),revision:store.journal.known.get(thread.id)};
  } finally {store.close();}
}
function measure(app,file,input) {
  verifyRoot(path.dirname(file));
  assert.match(path.basename(file),/^[AB]-[1-5]\.sqlite$/);
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1);
  for(const suffix of ['-wal','-shm','-journal']) assert.ok(!fs.existsSync(file+suffix));
  assert.equal(sha(file),input);
  const Store=load(app);
  global.gc();
  const start=performance.now();
  const store=new Store(file);
  const openMs=performance.now()-start;
  let walBytes,closeMs,durability,rss;
  try {
    rss=process.memoryUsage().rss;
    walBytes=fs.statSync(file+'-wal').size;
    durability=Object.fromEntries(['journal_mode','synchronous','wal_autocheckpoint','page_size'].map(key=>
      [key,Object.values(store.db.prepare('PRAGMA '+key).get())[0]]));
    assert.ok(durability.journal_mode==='wal' && durability.synchronous>=2 && durability.wal_autocheckpoint>0);
  } finally {
    const closing=performance.now();
    store.close();
    closeMs=performance.now()-closing;
  }
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const rows=db.prepare('SELECT body,revision FROM threads JOIN history_search_revisions USING(id)').all();
    assert.equal(rows.length,1);
    assert.equal(db.prepare('SELECT count(*) AS n FROM thread_stream_v1').get().n,0);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    return {openMs,closeMs,totalMs:openMs+closeMs,rss,walBytes,durability,revision:rows[0].revision,body:digest(rows[0].body)};
  } finally {db.close();}
}

function run(paths,quick) {
  const root=fs.mkdtempSync(path.join(temp,'ad-stream-recovery-'));
  verifyRoot(root);
  const identity=fs.statSync(root,{bigint:true});
  try {
    const apps=paths.map(name=>fs.realpathSync.native(name));
    const builds=apps.map((app,index)=>({label:index?'B':'A',core:fingerprint(app),raw:[]}));
    assert.notEqual(builds[0].core,builds[1].core,'需要两份不同的核心源码。');
    const source=path.join(root,'seed.sqlite');
    const {revision,...fixture}=seed(apps[0],source,quick);
    fixture.input=sha(source);
    const order=[];
    for(let pair=1;pair<=(quick?1:5);pair++) for(const i of pair%2?[0,1]:[1,0]) {
      const build=builds[i],file=path.join(root,build.label+'-'+pair+'.sqlite');
      fs.copyFileSync(source,file,fs.constants.COPYFILE_EXCL);
      const child=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',apps[i],file,fixture.input],
        {encoding:'utf8',windowsHide:true,timeout:30000});
      assert.equal(child.status,0,String(child.error || child.stderr));
      const {revision:current,...sample}=JSON.parse(child.stdout);
      assert.ok(current && current!==revision);
      assert.equal(sample.body,fixture.expected);
      if(builds[0].raw.length) assert.deepEqual(sample.durability,builds[0].raw[0].durability);
      build.raw.push({pair,...sample});
      order.push(build.label);
    }
    for(const [i,build] of builds.entries()) {
      assert.equal(fingerprint(apps[i]),build.core,'受测源码在测量期间变化。');
      if(!quick) build.stats=Object.fromEntries(['openMs','closeMs','totalMs','walBytes','rss'].map(key=>{
        const values=build.raw.map(row=>row[key]).sort((a,b)=>a-b);
        return [key,{median:values[2],p95:values[4]}];
      }));
    }
    return {status:quick?'quick-only':'measured',node:process.version,sqlite:process.versions.sqlite,
      os:os.release(),cpu:os.cpus()[0].model,at:new Date().toISOString(),script:sha(__filename),fixture,order,builds};
  } finally {
    verifyRoot(root);
    const actual=fs.statSync(root,{bigint:true});
    assert.ok(identity.dev===actual.dev && identity.ino===actual.ino && identity.birthtimeNs===actual.birthtimeNs);
    fs.rmSync(root,{recursive:true,maxRetries:4});
  }
}

const args=process.argv.slice(2);
if(args[0]==='--worker') console.log(JSON.stringify(measure(...args.slice(1))));
else {
  const quick=args[0]==='--quick';
  if(quick) args.shift();
  assert.equal(args.length,2,'请指定基线和候选的源码根目录。');
  console.log(JSON.stringify(run(args,quick),null,2));
}
