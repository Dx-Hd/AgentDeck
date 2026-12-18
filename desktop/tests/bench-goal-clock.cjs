'use strict';

// node desktop/tests/bench-goal-clock.cjs [--self-test] [--pairs N] <baseline> <candidate>
// Only local Node and temporary SQLite files. First expiry and reopening use
// the very same file, in different processes. No provider is allowed to run.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {StatementSync}=require('node:sqlite');
const {setImmediate:turn}=require('node:timers/promises');
const {core,identity,fingerprint,fileHash,sha,seedFile,projectAt,measure}=require('./bench-goal-overview.cjs');

const sizes=[100,500],small=[8],limit=5;
const hash=value=>sha(JSON.stringify(value));
const sizeOf=file=>fs.statSync(file,{throwIfNoEntry:false})?.size || 0;
const dbAt=root=>path.join(root,'sample.sqlite');
const sidecars=['-journal','-shm','-wal'];
const source=app=>({...fingerprint(app),clock:fs.existsSync(path.join(app,'desktop/core/goal-clock.cjs'))?
  fileHash(path.join(app,'desktop/core/goal-clock.cjs')):null});

function checkedRoot(root) {
  assert.match(path.basename(root),/^ad-goal-clock-[\w-]{6}$/);
  return identity(root,true);
}

function stored(app,db,n,project,expired=false) {
  const {intactGoal,goalKey}=core(app,'workflow-goal');
  const {endsAt}=core(app,'goal-plan');
  const rows=db.prepare('SELECT id,body FROM threads ORDER BY id').all();
  assert.equal(rows.length,n);
  let last=0;
  const bindings=rows.map(({id,body})=>{
    const thread=JSON.parse(body);
    assert.equal(thread.id,id);
    assert.equal(thread.project,project);
    assert.equal(thread.runs.length,1);
    const [run]=thread.runs,goal=run.goal,deadline=endsAt(run);
    assert.equal(run.state,'interrupted');
    assert.ok(intactGoal(run) && goal.config.version===2 && goal.state==='paused' && goal.resumable);
    assert.equal(goalKey(run),goal.binding);
    assert.equal(goal.actions.length,0);
    assert.equal(goal.remaining,goal.config.maxActions);
    assert.deepEqual(goal.interventions.map(item=>item.action),['pause']);
    assert.ok(!run.deliveryChecks?.length && !run.verifications?.length && !run.startedAt && run.finishedAt<deadline);
    assert.ok(expired?deadline<Date.now():deadline>Date.now());
    last=Math.max(last,deadline);
    return [run.id,goal.binding,deadline,goal.planSeal,goal.version];
  });
  const keys=bindings.map(row=>row.slice(0,3)).sort();
  assert.equal(new Set(keys.map(row=>row[0])).size,n);
  const table=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='goal_expired_v1'").get();
  const recorded=table?db.prepare('SELECT runId,binding,deadline FROM goal_expired_v1').all()
    .map(row=>[row.runId,row.binding,row.deadline]).sort():[];
  if(expired && fs.existsSync(path.join(app,'desktop/core/goal-clock.cjs'))) assert.deepEqual(recorded,keys);
  else assert.equal(recorded.length,0);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  return {original:{rows:n,bodySha256:hash(rows),bindingSha256:hash(bindings),lastDeadline:last},expiredRows:recorded.length};
}

function offline() {
  const deny=()=>assert.fail('隔离测量禁止执行外部进程、模型和网络操作');
  const commands=require('node:child_process');
  for(const method of ['spawn','exec','execSync','execFile','execFileSync','spawnSync','fork']) commands[method]=deny;
  require('node:net').Socket.prototype.connect=deny;
  require('node:net').Server.prototype.listen=deny;
  globalThis.fetch=deny;
}

function station(app,root,store) {
  const {Engine}=core(app,'engine'),{ProposalWorkspaces}=core(app,'proposal-workspace');
  let calls=0;
  const engine=new Engine(store,{probeTools:async()=>[],runStep:()=>{calls++;assert.fail('不允许调用模型');}},
    ()=>{},new ProposalWorkspaces(root,store.relayLock));
  engine.goalTrial=true;
  return {engine,quiet(){
    assert.equal(calls,0);
    assert.equal(engine.hasActiveWork(),false);
    assert.equal(engine.pending.length,0);
    assert.equal(engine.active.size,0);
  }};
}

// Use the same local project, workflow and VACUUM INTO boundary as the
// overview benchmark. Pause a real queued goal before the first pump runs.
async function seedPaused(app,root,counts) {
  const {Store}=core(app,'store');
  const project=projectAt(root),file=path.join(root,'setup.sqlite');
  assert.ok(!fs.existsSync(file));
  const store=new Store(file),{engine,quiet}=station(app,root,store);
  const proof={};
  try {
    await engine.setProject(project);
    const workflow={id:'overview',name:'只读资料核对',project,text:'请只读核对资料清单并说明尚缺的材料。',
      steps:[{id:'read',roleId:'developer',kind:'work',access:'read',goal:'核对资料清单',dependsOn:[]}]};
    const goal={version:2,durationMinutes:30,parallelism:1,decompose:false,maxActions:5,maxRounds:1,maxReworks:0,
      allowedPaths:[],deadline:Date.now()+3600000,acceptance:{version:1,items:[
        {id:'check',kind:'manual',text:'由用户核对清单',required:true}]}};
    for(let n=1;n<=counts.at(-1);n++) {
      const ids=await engine.dispatchWorkflow({project,workflow,goal});
      const {run}=engine.resolve(ids);
      assert.equal(run.goal.state,'queued');
      const report=await engine.changeGoal({...ids,action:'pause',version:run.goal.version});
      await turn();
      quiet();
      assert.ok(report.state==='paused' && report.canResume && report.canResumeNow && !report.actions.length);
      if(counts.includes(n)) {
        const {original}=stored(app,store.db,n,project);
        const file=seedFile(root,n);
        store.db.prepare('VACUUM INTO ?').run(file);
        proof[n]={original,seedSha256:fileHash(file),asOf:original.lastDeadline+1000};
      }
    }
    return proof;
  } finally {await engine.stop();store.close();}
}

// Count calls only in an additional untimed replay. No SQL wrappers are
// installed in a measured process. These are statements, not physical I/O.
function traceStatements() {
  const counts={},originals={};
  let phase='open';
  for(const method of ['all','get','iterate','run']) {
    const old=originals[method]=StatementSync.prototype[method];
    StatementSync.prototype[method]=function(...args) {
      const sql=this.sourceSQL;
      const table=/\b(goal_observed_v1|goal_expired_v1|threads|thread_heads_v1)\b/i.exec(sql)?.[1];
      if(table) {
        const bucket=counts[phase]??={};
        const key=table+(/^\s*(SELECT|WITH)\b/i.test(sql)?'.read':'.write');
        bucket[key]=(bucket[key] || 0)+1;
      }
      return old.apply(this,args);
    };
  }
  return {counts,phase(value){phase=value;counts[value]={};},end(){Object.assign(StatementSync.prototype,originals);}};
}

function validate(full,page,n,project) {
  assert.equal(full.length,n);
  assert.equal(new Set(full.map(row=>row.runId)).size,n);
  for(const [index,row] of full.entries()) {
    assert.ok(row.project===project && row.state==='paused' && row.phase==='已截止' && row.endsAt<Date.now());
    assert.ok(!row.canResume && !row.canResumeNow && !row.canConfirm && !row.canAdopt && !row.canRetain);
    assert.ok(row.items.length===1 && row.items[0].state==='unverified' &&
      row.actions.length===0 && row.checks.length===0 && row.remaining===row.config.maxActions);
    assert.ok(!index || row.startedAt<=full[index-1].startedAt);
  }
  assert.deepEqual(page,{rows:full.slice(0,limit),offset:0,limit,total:n});
}

async function sample(app,root,n,trace) {
  const {Store}=core(app,'store');
  core(app,'engine');core(app,'proposal-workspace');
  const file=dbAt(root),project=projectAt(root);
  const probe=trace?traceStatements():null;
  const wal={},changes={},times={};
  global.gc();
  const start=performance.now();
  const store=new Store(file);
  times.openMs=performance.now()-start;
  const record=phase=>{
    wal[phase]=sizeOf(file+'-wal');
    changes[phase]=store.db.prepare('SELECT total_changes() AS n').get().n;
  };
  const read=(phase,query)=>{
    probe?.phase(phase);
    const result=measure(engine,query);
    record(phase);
    times[phase+'Ms']=result.times.overviewMs;
    times[phase+'ThroughJsonMs']=result.times.throughJsonMs;
    return result;
  };
  record('open');
  assert.equal(store.db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
  probe?.phase('engine');
  const {engine,quiet}=station(app,root,store);
  let result;
  try {
    assert.equal(engine.project,project);
    assert.equal(store.threads.size,n);
    const query={project,offset:0,limit};
    const page=read('page',query),full=read('full',{project});
    const nextPage=read('nextPage',query),nextFull=read('nextFull',{project});
    probe?.end();
    quiet();
    validate(full.response,page.response,n,project);
    assert.deepEqual(nextPage.response,page.response);
    assert.deepEqual(nextFull.response,full.response);
    const proof=stored(app,store.db,n,project,true);
    result={pid:process.pid,...proof,reports:{pageSha256:hash(page.response),fullSha256:hash(full.response),
      pageBytes:page.payload.jsonUtf8Bytes,fullBytes:full.payload.jsonUtf8Bytes,expired:n,actions:0,modelCalls:0},
      wal,changes,...(probe?{statements:probe.counts}:{times})};
  } finally {
    probe?.end();
    await engine.stop();
    quiet();
    const close=performance.now();
    store.close();
    times.closeMs=performance.now()-close;
  }
  wal.closed=sizeOf(file+'-wal');
  assert.ok(sidecars.every(suffix=>!fs.existsSync(file+suffix)));
  assert.ok(!fs.readdirSync(root).some(name=>name.startsWith(path.basename(file)+'.goal-')));
  return result;
}

function stats(samples) {
  return Object.fromEntries(['times','wal','changes'].map(group=>[group,Object.fromEntries(
    Object.keys(samples[0][group]).map(metric=>{
      const values=samples.map(row=>row[group][metric]).sort((a,b)=>a-b),n=values.length;
      assert.ok(n && values.every(value=>Number.isFinite(value) && value>=0));
      return [metric,{count:n,median:(values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2,p95:values[Math.ceil(.95*n)-1]}];
    }))]));
}

function runPair(paths,pairs,check) {
  const script=[fileHash(__filename),fileHash(require.resolve('./bench-goal-overview.cjs'))];
  const counts=check?small:sizes;
  const builds=paths.map((dir,index)=>{
    const app=fs.realpathSync.native(dir);
    return {app,label:index?'B':'A',source:source(app),cases:Object.fromEntries(counts.map(n=>[n,{first:[],reopen:[]}]))};
  });
  if(!check) assert.notEqual(builds[0].source.core,builds[1].source.core,'需要两个不同的核心版本');
  const temp=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(temp,'ad-goal-clock-'));
  const stamp=checkedRoot(root),project=projectAt(root),file=dbAt(root),order=[];
  const env={HOME:root,USERPROFILE:root,TEMP:root,TMP:root,TMPDIR:root,APPDATA:root,LOCALAPPDATA:root,NODE_DISABLE_COMPILE_CACHE:'1'};
  for(const key of ['SystemRoot','WINDIR','SystemDrive','ComSpec','PATHEXT','OS','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])
    if(process.env[key]) env[key]=process.env[key];
  function child(build,mode,...args) {
    assert.equal(checkedRoot(root),stamp);
    const res=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',build.app,root,stamp,mode,...args],
      {cwd:project,env,encoding:'utf8',windowsHide:true,timeout:mode==='seed'?240000:60000});
    if(res.error) throw res.error;
    assert.equal(res.status,0,res.stderr.slice(-3000));
    return JSON.parse(res.stdout);
  }
  try {
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project,'readme.txt'),'本地合成输入。',{flag:'wx'});
    const proof=child(builds[0],'seed',check?'small':'standard');
    function audit(build,n,trace) {
      const pristine=seedFile(root,n),expected=proof[n];
      assert.ok(sidecars.every(suffix=>!fs.existsSync(file+suffix)));
      fs.copyFileSync(pristine,file,fs.constants.COPYFILE_EXCL);
      const id=identity(file);
      assert.equal(fileHash(file),expected.seedSha256);
      const result={};
      for(const phase of ['first','reopen']) {
        const {original,reports,...row}=child(build,trace?'trace':'measure',String(n),id,String(expected.asOf));
        assert.equal(identity(file),id);
        assert.deepEqual(original,expected.original,'原始目标正文、绑定签名或截止时间有变化');
        expected.reports??=reports;
        assert.deepEqual(reports,expected.reports,'开库、重开或跨版本的报告不等价');
        assert.equal(row.expiredRows,build.source.clock?n:0);
        result[phase]=row;
      }
      assert.equal(checkedRoot(root),stamp);
      assert.equal(identity(file),id);
      fs.unlinkSync(file);
      return result;
    }
    for(let pair=1;pair<=pairs;pair++) for(const n of pair%2?counts:[...counts].reverse()) {
      for(const build of pair%2?builds:[...builds].reverse()) {
        const observed=audit(build,n,false),bucket=build.cases[n];
        bucket.first.push(observed.first);
        bucket.reopen.push(observed.reopen);
        order.push([pair,n,build.label]);
      }
    }
    for(const build of builds) {
      for(const n of counts) {
        const data=build.cases[n];
        data.summary={first:stats(data.first),reopen:stats(data.reopen)};
        data.untimedSql=audit(build,n,true);
        assert.equal(fileHash(seedFile(root,n)),proof[n].seedSha256);
      }
      assert.deepEqual(source(build.app),build.source,'测量期间核心源码有变化');
    }
    assert.deepEqual([fileHash(__filename),fileHash(require.resolve('./bench-goal-overview.cjs'))],script);
    return {status:check?'self-test-only':'measured',pairs,order,script,proof,
      builds:builds.map(({label,source,cases})=>({label,source,cases})),
      measuredAt:new Date().toISOString(),host:{node:process.version,sqlite:process.versions.sqlite,platform:process.platform,
        arch:process.arch,release:os.release(),cpu:os.cpus()[0]?.model},
      scope:'Engine queued then paused before first pump. Date.now frozen 1 s beyond last effective deadline in read workers only. '+
        'Fresh process per first open and reopen of the same copy. Read order: page of 5, full, page of 5, full. '+
        'WAL file length in bytes, not cumulative writes. Changes are total_changes() per connection. '+
        'untimedSql counts prepared statement calls on separate copies outside timing. No model, UI or system clock changes.'};
  } finally {
    assert.equal(path.dirname(root),temp);
    assert.equal(checkedRoot(root),stamp);
    fs.rmSync(root,{recursive:true,maxRetries:5,retryDelay:100});
  }
}

async function main(args) {
  if(args[0]==='--worker') {
    const [,app,root,stamp,mode,count,id,asOf]=args;
    assert.equal(checkedRoot(root),stamp);
    assert.equal(fs.realpathSync.native(os.tmpdir()),root);
    assert.equal(fs.realpathSync.native(process.cwd()),projectAt(root));
    offline();
    if(mode==='seed') {
      assert.ok(['standard','small'].includes(count) && !id && !asOf);
      return seedPaused(app,root,count==='small'?small:sizes);
    }
    assert.ok(['trace','measure'].includes(mode) && [...sizes,...small].includes(Number(count)));
    assert.equal(identity(dbAt(root)),id);
    const time=Number(asOf);
    assert.ok(Number.isSafeInteger(time) && time>Date.now());
    Date.now=()=>time;
    return sample(app,root,Number(count),mode==='trace');
  }
  const check=args[0]==='--self-test';
  if(check) args.shift();
  const pairs=!check && args[0]==='--pairs'?Number(args.splice(0,2)[1]):check?1:5;
  assert.ok(args.length===2 && !args.some(value=>value.startsWith('--')) && Number.isSafeInteger(pairs) && pairs>0,
    '用法 node desktop/tests/bench-goal-clock.cjs [--self-test | --pairs N] <基线源码> <候选源码>');
  return runPair(args,pairs,check);
}

if(require.main===module) main(process.argv.slice(2)).then(data=>{
  process.stdout.write(JSON.stringify(data,null,process.argv[2]==='--worker'?0:2)+'\n');
}).catch(error=>{console.error(error);process.exitCode=1;});
