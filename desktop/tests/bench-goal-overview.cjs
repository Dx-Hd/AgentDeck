'use strict';

// node desktop/tests/bench-goal-overview.cjs [--self-test] [--pairs N] <baseline> <candidate>
// The same snapshot may serve both API shapes. Self-test always reads two full lists.
// Local Node + SQLite only. Payload sizes exclude Electron framing and rendering.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {serialize,deserialize}=require('node:v8');

const sizes=[100,500],limit=5;
const sha=value=>createHash('sha256').update(value).digest('hex');
const fileHash=file=>sha(fs.readFileSync(file));
const core=(app,name)=>require(path.join(app,'desktop/core',name+'.cjs'));
const seedFile=(root,n)=>path.join(root,'history-'+n+'.sqlite');
const projectAt=root=>path.join(root,'project');
const dbAt=root=>path.join(root,'sample.sqlite');

function fingerprint(app) {
  const dir=path.join(app,'desktop/core');
  const info=JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8'));
  assert.equal(info.name,'agentdeck');
  const rows=fs.readdirSync(dir).sort().filter(file=>file.endsWith('.cjs')).map(file=>[file,fileHash(path.join(dir,file))]);
  const tracked=['engine.cjs','store.cjs','workflow-goal.cjs','goal-plan.cjs','project-evidence-view.cjs'];
  return {version:info.version,core:sha(JSON.stringify(rows)),tracked:Object.fromEntries(rows.filter(([file])=>tracked.includes(file)))};
}

function identity(file,directory=false) {
  const info=fs.lstatSync(file,{bigint:true});
  assert.equal(fs.realpathSync.native(file),file);
  assert.ok(!info.isSymbolicLink() && (directory?info.isDirectory():info.isFile() && info.nlink===1n));
  return sha([info.dev,info.ino,info.birthtimeNs].join('/'));
}

function location(root) {
  assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
  assert.match(path.basename(root),/^ad-goal-overview-[\w-]{6}$/);
  return identity(root,true);
}

// Dispatch separate, read-only workflows. Each model call stops before any
// verification. Keep the actual IDs, timestamps, failed actions and plan bindings.
async function seed(app,root) {
  const {Engine}=core(app,'engine'),{Store}=core(app,'store');
  const {ProposalWorkspaces}=core(app,'proposal-workspace');
  const {intactGoal}=core(app,'workflow-goal');
  const project=projectAt(root),store=new Store(path.join(root,'setup.sqlite'));
  const reason='模拟只读提供方主动停止，本轮没有验收回执。';
  let calls=0;
  const engine=new Engine(store,{probeTools:async()=>[],async runStep(input) {
    assert.notEqual(input.project,project);
    assert.equal(input.role.access,'read');
    input.beforePrompt(input.role);
    calls++;
    throw Error(reason);
  }},()=>{},new ProposalWorkspaces(root,store.relayLock));
  try {
    engine.goalTrial=true;
    await engine.setProject(project);
    const workflow={id:'overview',name:'只读资料核对',project,text:'请只读核对资料清单并说明尚缺的材料。',
      steps:[{id:'read',roleId:'developer',kind:'work',access:'read',goal:'核对资料清单',dependsOn:[]}]};
    const goal={version:2,durationMinutes:30,parallelism:1,decompose:false,maxActions:5,maxRounds:1,maxReworks:0,
      allowedPaths:[],deadline:Date.now()+3600000,acceptance:{version:1,items:[
        {id:'check',kind:'manual',text:'由用户核对清单',required:true}]}};
    for(let n=1;n<=sizes.at(-1);n++) {
      const ids=await engine.dispatchWorkflow({project,workflow,goal});
      const {run}=engine.resolve(ids),start=performance.now();
      while(engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
        assert.ok(performance.now()-start<15000,'等待本机模拟派发结束超时。');
        await delay(2);
      }
      assert.equal(run.goal.reason,reason);
      assert.equal(run.goal.state,'paused');
      assert.ok(intactGoal(run) && run.finishedAt && !run.deliveryChecks?.length && !run.verifications?.length);
      assert.equal(calls,n);
      if(sizes.includes(n)) {
        assert.equal(store.threads.size,n);
        store.db.prepare('VACUUM INTO ?').run(seedFile(root,n));
      }
    }
    return {synthetic:true,provider:'local simulated failure',calls,modelRequests:0,verificationReceipts:0};
  } finally {await engine.stop();store.close();}
}

function measure(engine,ref) {
  const start=performance.now();
  const response=engine.goalOverview(ref);
  const read=performance.now();
  const json=JSON.stringify(response);
  const end=performance.now();
  return {response,times:{overviewMs:read-start,jsonMs:end-read,throughJsonMs:end-start},
    payload:{jsonUtf8Bytes:Buffer.byteLength(json),v8Bytes:serialize(response).length}};
}

async function sample(app,root,mode,n,stamp) {
  const file=dbAt(root),project=projectAt(root);
  assert.equal(identity(file),stamp);
  assert.ok(sizes.includes(n) && ['full','page'].includes(mode));
  const {Engine}=core(app,'engine'),{Store}=core(app,'store');
  const store=new Store(file),engine=new Engine(store,{runStep:()=>assert.fail('读取报告不能派发模型。')});
  try {
    assert.equal(engine.project,project);
    assert.equal(store.threads.size,n);
    const ref=mode==='full'?{project}:{project,offset:0,limit};
    global.gc();
    const first=measure(engine,ref),refresh=measure(engine,ref);
    assert.deepEqual(refresh.response,first.response);
    assert.deepEqual(refresh.payload,first.payload);
    // Check the compatibility API outside the timer, including every field
    // on the first five reports and the full list's order and contents.
    const full=mode==='full'?first.response:engine.goalOverview({project});
    assert.ok(Array.isArray(full) && full.length===n);
    assert.equal(new Set(full.map(row=>row.runId)).size,n);
    assert.ok(full.every((row,i)=>row.project===project && row.state==='paused' && !row.canAdopt &&
      row.items.length===1 && row.items[0].state==='unverified' && row.checks.length===0 &&
      (!i || row.startedAt<=full[i-1].startedAt)));
    const page={rows:full.slice(0,limit),total:n,offset:0,limit};
    if(mode==='page') {
      assert.ok(!Array.isArray(first.response),'候选源码未返回分页结果。');
      assert.deepEqual(first.response,page);
    }
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    return {pid:process.pid,first:first.times,refresh:refresh.times,payload:first.payload,
      fullDigest:sha(JSON.stringify(full)),page};
  } finally {await engine.stop();store.close();}
}

function aggregate(samples) {
  return Object.fromEntries(['first','refresh'].map(phase=>[phase,Object.fromEntries(
    Object.keys(samples[0][phase]).map(metric=>{
      const values=samples.map(row=>row[phase][metric]).sort((a,b)=>a-b),n=values.length;
      assert.ok(n && values.every(value=>Number.isFinite(value) && value>=0));
      return [metric,{count:n,median:(values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2,p95:values[Math.ceil(.95*n)-1]}];
    }))]));
}

function benchmark(paths,pairs,check) {
  const script=fileHash(__filename);
  const builds=paths.map((dir,i)=>{
    const app=fs.realpathSync.native(dir);
    return {app,label:i?'B':'A',mode:i && !check?'page':'full',source:fingerprint(app),
      cases:Object.fromEntries(sizes.map(n=>[n,{samples:[]}]))};
  });
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-goal-overview-')),stamp=location(root);
  const project=projectAt(root),file=dbAt(root),order=[],proofs={};
  function child(build,...args) {
    assert.equal(location(root),stamp);
    const result=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',build.app,root,stamp,...args],
      {cwd:project,windowsHide:true,timeout:args[0]==='seed'?240000:30000,env:{...process.env,HOME:root,USERPROFILE:root,
        APPDATA:root,LOCALAPPDATA:root,NODE_OPTIONS:'',NODE_COMPILE_CACHE:'',NODE_DISABLE_COMPILE_CACHE:'1'}});
    if(result.error) throw result.error;
    assert.equal(result.status,0,result.stderr.toString());
    return deserialize(result.stdout);
  }
  try {
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project,'readme.txt'),'本地合成输入。',{flag:'wx'});
    const fixture=child(builds[0],'seed');
    const sources=Object.fromEntries(sizes.map(n=>[n,fileHash(seedFile(root,n))]));
    for(let pair=0;pair<pairs;pair++) for(const n of pair%2?[...sizes].reverse():sizes) {
      for(const build of pair%2?[...builds].reverse():builds) {
        assert.equal(location(root),stamp);
        assert.ok(['-journal','-wal','-shm'].every(suffix=>!fs.existsSync(file+suffix)));
        fs.copyFileSync(seedFile(root,n),file,fs.constants.COPYFILE_EXCL);
        const id=identity(file);
        assert.equal(fileHash(file),sources[n]);
        const {page,fullDigest,...row}=child(build,build.mode,String(n),id);
        proofs[n]??={page,fullDigest};
        assert.deepEqual({page,fullDigest},proofs[n],'两端报告内容、总数或排序不一致。');
        const history=build.cases[n];
        history.payload??=row.payload;
        assert.deepEqual(row.payload,history.payload);
        history.samples.push(row);
        order.push([pair+1,n,build.label]);
        assert.equal(identity(file),id);
        fs.unlinkSync(file);
      }
    }
    for(const n of sizes) {
      assert.equal(fileHash(seedFile(root,n)),sources[n]);
      const {page,fullDigest}=proofs[n];
      proofs[n]={seed:sources[n],fullDigest,pageDigest:sha(JSON.stringify(page)),total:page.total,
        offset:page.offset,limit:page.limit,matchingSamples:2*pairs,runIds:page.rows.map(row=>row.runId)};
    }
    for(const build of builds) {
      assert.deepEqual(fingerprint(build.app),build.source,'测量期间核心源码有变化。');
      for(const data of Object.values(build.cases)) data.stats=aggregate(data.samples);
    }
    assert.equal(fileHash(__filename),script);
    return {status:check?'self-test-only':'measured',pairs,script,fixture,order,proofs,builds,
      scope:'Node Engine.goalOverview and JSON.stringify. UTF-8 JSON and V8 payload sizes exclude Electron IPC framing and UI.',
      measuredAt:new Date().toISOString(),host:{node:process.version,sqlite:process.versions.sqlite,
        platform:process.platform,arch:process.arch,release:os.release(),cpu:os.cpus()[0]?.model}};
  } finally {
    assert.equal(location(root),stamp);
    fs.rmSync(root,{recursive:true,maxRetries:5,retryDelay:100});
  }
}

async function main(args) {
  if(args[0]==='--worker') {
    const [,app,root,stamp,mode,count,id]=args;
    assert.equal(location(root),stamp);
    const value=mode==='seed'?await seed(app,root):await sample(app,root,mode,Number(count),id);
    process.stdout.write(serialize(value));
    return;
  }
  const check=args[0]==='--self-test';
  if(check) args.shift();
  const pairs=args[0]==='--pairs'?Number(args.splice(0,2)[1]):check?1:5;
  assert.ok(args.length===2 && !args.some(value=>value.startsWith('--')) && Number.isSafeInteger(pairs) && pairs>0,
    '用法 node desktop/tests/bench-goal-overview.cjs [--self-test] [--pairs N] <基线源码> <候选源码>');
  process.stdout.write(JSON.stringify(benchmark(args,pairs,check),null,2)+'\n');
}

if(require.main===module) main(process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});

module.exports={core,identity,fingerprint,fileHash,sha,seedFile,projectAt,measure};
