'use strict';

// node desktop/tests/bench-experience-expiry.cjs [--self-test | --pairs N] <baseline> <candidate>
// Two independent scenarios per size: ordinary calls and a real competing
// SQLite writer. Use a separate process for each open of the same copy.
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const {core,identity,fingerprint,sha,fileHash,projectAt,seedFile}=require('./bench-goal-overview.cjs');

const sizes=[100,500],small=[20],busyMs=5,limit=8;
const sources=['experience-expiry','experience-policy','experience-layers','experience-context','project-experience','store'];
const original={threadId:'source-thread',runId:'source-round'};
const consumer='follow-up',prompt='核对搜索空结果与请求失败。';
const hash=value=>sha(JSON.stringify(value));
const otherAt=root=>path.join(root,'other');
const ref=({id,version,scope='project'})=>({id,version,scope});
const wal=file=>fs.statSync(file+'-wal',{throwIfNoEntry:false})?.size || 0;
const markers=file=>fs.readdirSync(path.dirname(file)).filter(name=>name.startsWith(path.basename(file)+'.experience-') &&
  name.endsWith('.expired')).length;

function version(app) {
  const {version,core}=fingerprint(app);
  return {version,core,files:Object.fromEntries(sources.map(name=>[name,fileHash(path.join(app,'desktop/core',name+'.cjs'))]))};
}

function isolated(root) {
  assert.match(path.basename(root),/^ad-expiry-bench-[\w-]{6}$/);
  return identity(root,true);
}

function denyExternal() {
  const deny=()=>assert.fail('隔离数据测量禁止外部进程和联网');
  const commands=require('node:child_process');
  for(const name of ['spawn','spawnSync','exec','execFile','execFileSync','execSync','fork']) commands[name]=deny;
  require('node:net').Socket.prototype.connect=deny;
  require('node:net').Server.prototype.listen=deny;
  globalThis.fetch=deny;
}

// Hash all original rows, including delivery bytes, directory bindings,
// pending references, source revision and scope switches. No local paths,
// note content or task identifiers are returned to the parent.
function history(store,n,clock) {
  const db=store.db;
  const notes=db.prepare('SELECT * FROM project_experience_v1 ORDER BY confirmedAt DESC,id').all();
  assert.equal(notes.length,n);
  assert.equal(new Set(notes.map(row=>row.topic)).size,n);
  assert.equal(new Set(notes.map(row=>row.sourceRevision)).size,1);
  assert.match(notes[0].sourceRevision,/^[a-f0-9]{64}$/);
  assert.ok(notes.every(row=>row.threadId===original.threadId && row.runId===original.runId &&
    row.roleId==='' && row.version===1 && row.retiredAt===null && row.relatedOnly===0 && row.directoryIdentity &&
    [clock.expiry,clock.later].includes(row.expiresAt)));
  const valid=notes.filter(row=>row.expiresAt===clock.later);
  assert.equal(valid.length,n/2);
  const planned=notes.slice(0,limit).map(ref);
  const surviving=notes.slice(0,limit).filter(row=>row.expiresAt===clock.later).map(ref);
  assert.equal(surviving.length,4);
  const threads=db.prepare('SELECT id,body FROM threads ORDER BY id').all();
  assert.equal(threads.length,2);
  const run=JSON.parse(threads.find(row=>row.id===consumer).body).runs[0];
  assert.deepEqual(run.experiencePlan.developer,planned);
  assert.deepEqual(run.steps[0].experienceRefs,planned.map(item=>({...item,dispatched:false})));
  const tables=['settings','project_experience_settings_v1','project_experience_scopes_v1',
    'project_experience_threads_v1','task_experience_v1','global_experience_v1','global_experience_sources_v1'];
  const policy=tables.map(name=>[name,db.prepare('SELECT * FROM '+name+' ORDER BY 1,2').all()]);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  return {planned,surviving,valid,notes,proof:{notes:hash(notes),sources:hash(threads),permissions:hash(policy),
    sourceRevision:hash(notes[0].sourceRevision),referencePlan:hash(planned),referenceCount:planned.length,
    healthy:valid.length,expired:n-valid.length}};
}

function bind(store,api) {
  const thread=store.readArchivedThread(consumer);
  return api.bindExperience(store,thread,thread.runs[0],{roleId:'developer',attempt:1});
}

function prepare(app,root,counts,clock) {
  const {Store}=core(app,'store'),api=core(app,'experience-context');
  const project=projectAt(root),other=otherAt(root);
  const file=path.join(root,'setup.sqlite');
  assert.ok(!fs.existsSync(file));
  const store=new Store(file),proof={};
  try {
    store.set('project',project);
    store.set('selectedProjectsV1',[project,other]);
    store.save({id:original.threadId,project,title:'只读复核',createdAt:clock.start-2,updatedAt:clock.start-1,
      runs:[{id:original.runId,prompt,state:'completed',steps:[{id:'read',kind:'work',access:'read',
        roleId:'developer',state:'completed',output:'本地合成资料中的两种情况已区分。'}]}]});
    const records=store.projectExperience;
    // Leave a non-default, unrelated permission in the other project.
    records.change({action:'toggleScope',project:other,scope:'role',enabled:false,expectedEnabled:true});
    const sourceRevision=records.info({project,...original}).source.revision;
    for(let n=1;n<=counts.at(-1);n++) {
      clock.now=clock.start+n;
      records.change({project,action:'confirm',confirmed:true,scope:'project',roleId:'',relatedOnly:false,
        ...original,sourceRevision,topic:'搜索空结果复验 '+n,body:'分别检查列表为空、内容加载与网络异常，保留复验结论。',
        expiresAt:n%2?clock.later:clock.expiry});
      if(!counts.includes(n)) continue;
      const target=seedFile(root,n);
      store.db.prepare('VACUUM INTO ?').run(target);
      const fixture=new Store(target);
      try {
        // Record real pre-dispatch references on a separate thread. They
        // are deliberately not counted as model calls or historical uses.
        const run={id:'pending',prompt,roles:[{id:'developer'}],state:'interrupted',steps:[]};
        const thread={id:consumer,project,title:'待复核清单',createdAt:clock.now,updatedAt:clock.now,runs:[run]};
        api.captureExperience(fixture,project,run,thread.id);
        const step={id:'pending-step',roleId:'developer',kind:'work',access:'read',attempt:1,state:'interrupted'};
        run.steps.push(step);
        const pending=api.bindExperience(fixture,thread,run,step);
        pending.assertCurrent();
        assert.equal(pending.refs.length,limit);
        step.experienceRefs=pending.refs.map(item=>({...item,dispatched:false}));
        fixture.save(thread);
        proof[n]={original:history(fixture,n,clock).proof};
        assert.equal(fixture.db.prepare('SELECT COUNT(*) AS n FROM experience_expired_v1').get().n,0);
      } finally {fixture.close();}
      assert.equal(markers(target),0);
      proof[n].seed=fileHash(target);
    }
  } finally {store.close();}
  return proof;
}

function verifySelection(selected,expected) {
  assert.equal(selected.length,limit);
  assert.deepEqual(selected.map(ref),expected.slice(0,limit).map(ref));
  for(const [i,row] of selected.entries()) {
    const prior=expected[i];
    assert.ok(row.scope==='project' && row.body===prior.body && row.topic===prior.topic &&
      row.expiresAt===prior.expiresAt && !row.expired && !row.retiredAt);
  }
}

function verifyManagement(local,other,stored,clock) {
  assert.ok(local.enabled && local.scopeEnabled.project && other.enabled && other.scopeEnabled.project);
  assert.equal(other.scopeEnabled.role,false);
  assert.deepEqual(other.items,[],'项目经验出现在未授权的其他项目');
  assert.equal(local.items.length,stored.notes.length);
  for(const [i,item] of local.items.entries()) {
    const row=stored.notes[i];
    assert.ok(item.owned && item.scope==='project' && item.sourceAvailable && !item.needsConfirmation &&
      !item.relatedOnly && !item.conflicts.length && !item.usage.count && !item.usage.current);
    assert.equal(item.id,row.id);
    assert.equal(item.version,row.version);
    assert.equal(item.topic,row.topic);
    assert.equal(item.body,row.body);
    assert.equal(item.expiresAt,row.expiresAt);
    assert.equal(Boolean(item.expired),row.expiresAt===clock.expiry);
  }
}

function observe(app,root,file,n,clock,busy,reopen) {
  const {Store}=core(app,'store'),api=core(app,'experience-context');
  const project=projectAt(root),other=otherAt(root),times={},lengths={},changes={};
  const measure=(phase,read)=>{
    const at=performance.now();
    const result=read();
    times[phase]=performance.now()-at;
    return result;
  };
  const select=(s,where=project)=>s.projectExperience.confirmedFor(where,'developer',{prompt});
  const info=(s,where=project)=>s.projectExperience.info({project:where,details:true});
  const held=busy && !reopen;
  clock.now=reopen?clock.rollback:clock.start+5000;
  global.gc();
  const store=measure('open',()=>new Store(file));
  const db=store.db;
  const record=key=>{
    lengths[key]=wal(file);
    changes[key]=db.prepare('SELECT total_changes() AS n').get().n;
  };
  let peer,result;
  try {
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    if(held) db.exec('PRAGMA busy_timeout='+busyMs);
    const timeout=db.prepare('PRAGMA busy_timeout').get().timeout;
    if(held) assert.equal(timeout,busyMs);
    record('open');
    let before;
    if(!reopen) {
      peer=new Store(file);
      before=bind(peer,api);
      before.assertCurrent();
      assert.equal(before.refs.length,limit);
      if(held) peer.db.exec('BEGIN IMMEDIATE');
      clock.now=clock.expiry;
    }
    const first=measure('select',()=>select(store));
    record('select');
    const markerCount=markers(file);
    const local=measure('management',()=>info(store));
    record('management');
    const foreign=measure('foreign',()=>info(store,other));
    record('foreign');
    assert.deepEqual(select(store,other),[]);
    const again=measure('nextSelect',()=>select(store));
    const refreshed=measure('nextManagement',()=>info(store));
    record('repeat');
    assert.deepEqual(first,again);
    assert.deepEqual(local,refreshed);
    if(held) peer.db.exec('ROLLBACK');
    clock.now=clock.rollback;
    if(peer) {
      // The second connection was already open and had a pending selection.
      // It must reject that selection even before the first connection closes.
      assert.throws(()=>before.assertCurrent(),/经验已变化/);
      assert.deepEqual(measure('peerSelect',()=>select(peer)),first);
      assert.deepEqual(measure('peerManagement',()=>info(peer)),local);
    }
    assert.deepEqual(measure('rollbackSelect',()=>select(store)),first);
    assert.deepEqual(measure('rollbackManagement',()=>info(store)),local);
    assert.deepEqual(info(store,other),foreign);
    const planned=bind(store,api);
    planned.assertCurrent();
    const baseline=history(store,n,clock);
    verifySelection(first,baseline.valid);
    verifyManagement(local,foreign,baseline,clock);
    if(before) assert.deepEqual(before.refs,baseline.planned);
    assert.deepEqual(planned.refs,baseline.surviving);
    record('verified');
    result={pid:process.pid,timesMs:times,walBytes:lengths,changes,timeoutMs:timeout,
      markersAfterSelect:markerCount,markersAfterRecheck:markers(file),
      persisted:db.prepare('SELECT count(*) AS n FROM experience_expired_v1').get().n,
      original:baseline.proof,visible:{selected:hash(first),management:hash(local),other:hash(foreign),
        pending:hash(planned.refs),selectedCount:first.length,pendingCount:planned.refs.length,
        managementCount:local.items.length,otherCount:foreign.items.length,
        managementBytes:Buffer.byteLength(JSON.stringify(local)),otherBytes:Buffer.byteLength(JSON.stringify(foreign))}};
  } finally {
    try {
      if(peer?.db.isTransaction) peer.db.exec('ROLLBACK');
      peer?.close();
    } finally {measure('close',()=>store.close());}
  }
  lengths.closed=wal(file);
  assert.ok(['-journal','-wal','-shm'].every(suffix=>!fs.existsSync(file+suffix)));
  return result;
}

function summary(rows) {
  return Object.fromEntries(['timesMs','walBytes','changes'].map(key=>[key,Object.fromEntries(
    Object.keys(rows[0][key]).map(metric=>{
      const values=rows.map(row=>row[key][metric]).sort((a,b)=>a-b),n=values.length;
      assert.ok(values.every(value=>Number.isFinite(value) && value>=0));
      return [metric,{count:n,median:(values[Math.floor(n/2)]+values[Math.floor((n-1)/2)])/2,p95:values[Math.ceil(.95*n)-1]}];
    }))]));
}

const modes=['ordinary','writer'];
const helper=require.resolve('./bench-goal-overview.cjs');
const harness=()=>[fileHash(__filename),fileHash(helper)];

function benchmark(paths,pairs,check) {
  const counts=check?small:sizes,start=Date.now(),script=harness();
  const builds=paths.map((name,index)=>{
    const app=fs.realpathSync.native(name);
    return {app,label:index?'B':'A',source:version(app),cases:Object.fromEntries(counts.map(n=>[n,
      Object.fromEntries(modes.map(key=>[key,{first:[],reopen:[]}]))]))};
  });
  if(!check) assert.notEqual(builds[0].source.core,builds[1].source.core,'需要两份不同的核心源码');
  const temp=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,'ad-expiry-bench-'));
  const stamp=isolated(root),project=projectAt(root),order=[];
  const env={HOME:root,USERPROFILE:root,APPDATA:root,LOCALAPPDATA:root,TEMP:root,TMP:root,TMPDIR:root,NODE_DISABLE_COMPILE_CACHE:'1'};
  for(const name of ['SystemRoot','WINDIR','SystemDrive','ComSpec','OS','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])
    if(process.env[name]) env[name]=process.env[name];
  function worker(build,operation,...args) {
    assert.equal(isolated(root),stamp);
    const result=spawnSync(process.execPath,['--expose-gc',__filename,'--worker',build.app,root,stamp,String(start),operation,...args],
      {cwd:project,env,encoding:'utf8',windowsHide:true,timeout:operation==='seed'?300000:60000});
    if(result.error) throw result.error;
    assert.equal(result.status,0,result.stderr.slice(-3000));
    return JSON.parse(result.stdout);
  }
  try {
    fs.mkdirSync(project);
    fs.mkdirSync(otherAt(root));
    const proofs=worker(builds[0],'seed',check?'small':'standard');
    for(let pair=1;pair<=pairs;pair++) for(const n of pair%2?counts:[...counts].reverse()) {
      for(const mode of pair%2?modes:[...modes].reverse()) for(const build of pair%2?builds:[...builds].reverse()) {
        const name=[build.label,pair,n,mode].join('-'),dir=path.join(root,name),file=path.join(dir,'sample.sqlite');
        fs.mkdirSync(dir);
        const folderId=identity(dir,true);
        fs.copyFileSync(seedFile(root,n),file,fs.constants.COPYFILE_EXCL);
        assert.equal(fileHash(file),proofs[n].seed);
        const id=identity(file);
        for(const phase of ['first','reopen']) {
          const {original,visible,...data}=worker(build,phase,name,folderId,id);
          assert.deepEqual(original,proofs[n].original,'任务、原始经验、权限或引用发生变化');
          proofs[n].visible??=visible;
          assert.deepEqual(visible,proofs[n].visible,'回拨、重开、写锁或不同版本得到的经验不一致');
          build.cases[n][mode][phase].push(data);
          assert.equal(identity(file),id);
        }
        order.push([pair,n,mode,build.label]);
        assert.equal(identity(dir,true),folderId);
        assert.equal(path.dirname(dir),root);
        fs.rmSync(dir,{recursive:true,maxRetries:5,retryDelay:100});
      }
    }
    assert.deepEqual(harness(),script);
    for(const build of builds) {
      assert.deepEqual(version(build.app),build.source);
      for(const n of counts) for(const mode of modes) {
        assert.equal(fileHash(seedFile(root,n)),proofs[n].seed);
        const data=build.cases[n][mode];
        data.stats={first:summary(data.first),reopen:summary(data.reopen)};
      }
    }
    return {status:check?'self-test-only':'measured',pairs,order,script,proofs,
      builds:builds.map(({label,source,cases})=>({label,source,cases})),
      host:{node:process.version,sqlite:process.versions.sqlite,os:os.release(),arch:process.arch,cpu:os.cpus()[0]?.model},
      measuredAt:new Date().toISOString(),modelCalls:0,
      scope:'One confirmed source revision, project scope only. Half expire on first selection; no model dispatch. '+
        'The second connection validates pending references before expiry. Writer mode holds BEGIN IMMEDIATE and uses '+
        busyMs+' ms busy_timeout only on the observing connection. Clock rollback occurs in disposable workers only. '+
        'Reopen uses another process on the same file after rollback. WAL bytes are file lengths, not cumulative writes. '+
        'Management uses info(details=true), excluding JSON serialization and UI.'};
  } finally {
    assert.equal(path.dirname(root),temp);
    assert.equal(isolated(root),stamp);
    fs.rmSync(root,{recursive:true,maxRetries:5,retryDelay:100});
  }
}

function main(args) {
  if(args[0]==='--worker') {
    const [,app,root,stamp,time,operation,name,folderId,id]=args;
    assert.equal(isolated(root),stamp);
    assert.equal(fs.realpathSync.native(os.tmpdir()),root);
    assert.equal(fs.realpathSync.native(process.cwd()),projectAt(root));
    const start=Number(time);
    assert.ok(Number.isSafeInteger(start) && start>0);
    denyExternal();
    const clock={start,now:start,expiry:start+60000,later:start+3600000,rollback:start+30000};
    Date.now=()=>clock.now;
    if(operation==='seed') {
      assert.ok(['small','standard'].includes(name) && !folderId && !id);
      return prepare(app,root,name==='small'?small:sizes,clock);
    }
    const match=/^[AB]-[1-9]\d*-(20|100|500)-(ordinary|writer)$/.exec(name);
    assert.ok(match && ['first','reopen'].includes(operation));
    const dir=path.join(root,name),file=path.join(dir,'sample.sqlite');
    assert.equal(identity(dir,true),folderId);
    assert.equal(identity(file),id);
    return observe(app,root,file,Number(match[1]),clock,match[2]==='writer',operation==='reopen');
  }
  const check=args[0]==='--self-test';
  if(check) args.shift();
  const pairs=!check && args[0]==='--pairs'?Number(args.splice(0,2)[1]):check?1:5;
  assert.ok(args.length===2 && !args.some(arg=>arg.startsWith('--')) && Number.isSafeInteger(pairs) && pairs>0,
    '用法 node desktop/tests/bench-experience-expiry.cjs [--self-test | --pairs N] <基线源码> <候选源码>');
  return benchmark(args,pairs,check);
}

if(require.main===module) process.stdout.write(JSON.stringify(main(process.argv.slice(2)),null,process.argv[2]==='--worker'?0:2)+'\n');
