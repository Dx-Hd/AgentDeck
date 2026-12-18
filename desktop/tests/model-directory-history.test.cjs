'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {renameSync,mkdirSync}=require('node:fs');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {captureGroups}=require('../core/model-routing.cjs');
const {recommend}=require('../core/model-strategy-history.cjs');

const writer={kind:'work',roleId:'developer',access:'write'};
const choices=['alpha','beta'].map(model=>({choice:{provider:'codex',model,effort:''}}));
const identity=async project=>{
  const stat=await fs.stat(project,{bigint:true});
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
};

async function fixture(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-routing-history-')));
  const project=path.join(root,'shop'),old=path.join(root,'previous'),db=path.join(root,'workspace.sqlite');
  await fs.mkdir(project);
  const f={project,store:new Store(db),initial:await identity(project)};
  t.after(async()=>{
    f.store.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  f.open=()=>{f.store.close();f.store=new Store(db);};
  f.move=()=>fs.rename(project,old);
  f.replace=async()=>{
    await f.move();
    await fs.mkdir(project);
    assert.notEqual(await identity(project),f.initial);
  };
  f.history=(id,{plan=false,experience=false,mutate}={})=>{
    const {store}=f;
    const thread={id,project,runs:[],createdAt:1,updatedAt:600};
    const roles=store.rolesForRun(undefined,project);
    const team=plan && store.saveProjectTeam(project,{roleIds:['developer'],profiles:{developer:choices[0].choice},
      modelGroups:{developer:{enabled:true,allowPaid:false,allowCrossProvider:false,maxRetries:1,candidates:[choices[1].choice]}}});
    for(const {choice} of choices) for(let i=0;i<3;i++) {
      const first=choice.model==='alpha';
      const work={...writer,id:'work',state:'completed',startedAt:10,finishedAt:first?80:20,
        provider:choice.provider,confirmedModel:choice.model,confirmedCost:{currency:'USD',amount:first?5:2}};
      const review={id:'check',kind:'review',roleId:'reviewer',access:'read',state:'completed',dependsOn:[work.id],
        startedAt:90,finishedAt:100,verdict:first?'fail':'pass'};
      const run={id:id+'-'+choice.model+'-'+i,steps:[work,review],roles,state:'completed',startedAt:10,finishedAt:101};
      if(plan) captureGroups(store,team,run,undefined,undefined,project);
      mutate?.(run);
      thread.runs.push(run);
    }
    if(experience) store.projectExperience.bindThread(project,id);
    store.save(thread);
  };
  f.query=(strategy='speed')=>recommend(f.store,project,writer,'普通任务',choices,strategy);
  f.archive=()=>f.store.db.prepare('SELECT id,body FROM threads ORDER BY id').all();
  f.bound=()=>f.store.db.prepare('SELECT * FROM project_experience_threads_v1 ORDER BY threadId').all();
  return f;
}

function check(f,count) {
  for(const strategy of ['quality','speed','economy','balanced']) {
    const result=f.query(strategy);
    assert.equal(result.selected?.model ?? null,count?'beta':null,strategy);
    assert.deepEqual(result.rows.map(row=>[row.samples,row.known,row.passed,row.durationSamples,row.costSamples,
      row.medianMs,row.medianCost]),[
      [count,count,0,count,count,count?70:null,count?5:null],
      [count,count,count,count,count,count?10:null,count?2:null],
    ],strategy);
  }
}

test('confirmed model and thread identities independently exclude a different directory at the same path',async t=>{
  for(const mode of ['plan','experience','both']) await t.test(mode,async t=>{
    const f=await fixture(t);
    f.history('earlier',{plan:mode!=='experience',experience:mode!=='plan'});
    f.open();
    const archive=f.archive(),bound=f.bound();
    if(mode!=='experience') assert.equal(JSON.parse(archive[0].body).runs[0].modelPlans.developer.directory,f.initial);
    if(mode!=='plan') assert.equal(bound[0].directoryIdentity,f.initial);
    check(f,3);
    await f.replace();
    check(f,0);
    f.open();
    check(f,0);
    assert.deepEqual(f.archive(),archive);
    assert.deepEqual(f.bound(),bound);
    assert.deepEqual([...f.store.threads.loaded()],[]);
  });
});

test('an absent project cannot substantiate archived directory-bound recommendations',async t=>{
  const f=await fixture(t);
  f.history('model',{plan:true});
  f.history('thread',{experience:true});
  check(f,6);
  await f.move();
  f.open();
  check(f,0);
  assert.match(f.query().reason,/目录/);
});

test('fresh conversations can supply samples without reacquiring a replaced project’s archive',async t=>{
  const f=await fixture(t);
  f.history('before',{experience:true});
  f.open();
  await f.replace();
  check(f,0);
  f.history('after',{experience:true});
  f.open();
  check(f,3);
  assert.deepEqual(f.bound().map(row=>row.directoryIdentity),[await identity(f.project),f.initial]);
});

test('a directory swapped while reading cold records yields no ranking or stale numbers',async t=>{
  const f=await fixture(t);
  f.history('archived',{plan:true,experience:true});
  f.open();
  const load=f.store.journal.load.bind(f.store.journal);
  f.store.journal.load=id=>{
    const body=load(id);
    renameSync(f.project,path.join(path.dirname(f.project),'moved'));
    mkdirSync(f.project);
    return body;
  };
  const result=f.query();
  assert.notEqual(await identity(f.project),f.initial);
  assert.equal(result.selected,null);
  assert.ok(result.rows.every(row=>!row.samples));
  assert.match(result.reason,/目录/);
});

test('cold recommendation measurements avoid repeated body reads, never retaining roles, price grants or quota',async t=>{
  const f=await fixture(t);
  f.history('one',{plan:true,experience:true});
  f.open();
  const load=f.store.journal.load.bind(f.store.journal),reads=[];
  f.store.journal.load=id=>{reads.push(id);return load(id);};
  check(f,3);
  assert.deepEqual(reads,['one']);
  const options=choices.map(({choice},i)=>({choice:{...choice,origin:'candidate'},remainingPercent:i+10}));
  const query=(step,options,type='普通任务')=>recommend(f.store,f.project,step,type,options,'quality');
  const repeated=query(writer,options);
  assert.deepEqual(repeated.rows.map(row=>row.remainingPercent),[10,11]);
  assert.deepEqual(repeated.rows.map(row=>row.origin),['candidate','candidate']);
  repeated.rows[0].passed=500;
  assert.equal(f.query('quality').rows[0].passed,0);
  assert.deepEqual(reads,['one']);
  assert.equal(query({...writer,roleId:'reviewer'},choices).rows[0].samples,0);
  assert.equal(query({...writer,access:'read'},choices).rows[0].samples,0);
  assert.equal(query(writer,choices,'只读任务').rows[0].samples,0);
  assert.deepEqual(query(writer,choices.slice(0,1)).rows.map(item=>item.model),['alpha']);
  assert.equal(f.store.threads.cold.size,1);
  assert.deepEqual([...f.store.threads.loaded()],[]);
});

test('a cold sample cannot outlive a changed clock, evidence, assignment or SQLite revision',async t=>{
  const f=await fixture(t);
  f.history('one',{plan:true,experience:true});
  f.open();
  let at=800;
  t.mock.method(Date,'now',()=>at);
  check(f,3);
  at=50;
  assert.deepEqual(f.query().rows.map(row=>row.durationSamples),[0,0]);
  at=800;
  check(f,3);
  const change=f.store.db.prepare("UPDATE project_experience_threads_v1 SET directoryIdentity=? WHERE threadId='one'");
  change.run('replaced');
  check(f,0);
  change.run(f.initial);
  check(f,3);
  const body=f.store.readArchivedThread('one');
  body.runs[3].steps[1].verdict='fail';
  f.store.save(body);
  assert.equal(f.query('quality').rows[1].passed,2);
  body.runs[3].steps[1].verdict='pass';
  assert.equal(f.query('quality').rows[1].passed,3);
  f.open();
  assert.equal(f.query('quality').rows[1].passed,2);
  const other=new Store(path.join(path.dirname(f.project),'workspace.sqlite'));
  try {
    const newer=other.threads.get('one');
    newer.runs[3].steps[1].verdict='pass';
    other.save(newer);
    assert.throws(()=>f.query(),/变化|过期/);
  } finally {other.close();}
});

test('the writer exception for replacing an ID cannot authorize statistics for a missing or inconsistent archive',async t=>{
  for(const mode of ['removed','unpaired progress']) await t.test(mode,async t=>{
    const f=await fixture(t);
    f.history('one',{plan:true,experience:true});
    f.open();
    check(f,3);
    if(mode==='removed') {
      f.store.db.prepare('DELETE FROM threads WHERE id=?').run('one');
      assert.throws(()=>f.query(),/项目或版本已变化/);
    } else {
      f.store.db.prepare('INSERT INTO thread_stream_v1 VALUES(?,?,?)').run('one','{}','broken');
      assert.throws(()=>f.query(),/进度与原轮次不匹配/);
    }
  });
});

test('all verification receipts for one recommendation use the same observation time',async t=>{
  const f=await fixture(t);
  f.history('one',{mutate:run=>{
    const passed=run.steps[0].confirmedModel==='beta';
    run.verifications=[{id:'verified',kind:'test',scriptId:'node:test',state:passed?'passed':'failed',
      workbenchTest:true,exitCode:passed?0:1,startedAt:90,finishedAt:100}];
  }});
  f.open();
  let clock=0,current=50;
  t.mock.method(Date,'now',()=>++clock===1?800:current);
  const first=f.query('quality');
  assert.equal(clock,1);
  assert.equal(first.selected?.model,'beta');
  assert.deepEqual(f.query('quality').rows.map(row=>row.known),[0,0]);
  current=900;
  check(f,3);
});

test('a conflicting binding of a different role cannot leak into the current project through an unbound step',async t=>{
  const f=await fixture(t);
  const other=await identity(path.dirname(f.project));
  f.history('old',{mutate:run=>{run.modelPlans={reviewer:{directory:other}};}});
  f.history('mixed',{plan:true,mutate:run=>{run.modelPlans.reviewer={directory:other};}});
  f.history('invalid',{mutate:run=>{run.modelPlans={developer:{directory:null}};}});
  f.history('current',{plan:true,experience:true});
  f.open();
  check(f,3);
});

test('legacy unbound history stays readable without acquiring a new identity or a ranking for a missing project',async t=>{
  const f=await fixture(t);
  f.history('legacy');
  f.open();
  const original=f.archive();
  check(f,3);
  assert.deepEqual(f.bound(),[]);
  await f.move();
  const report=f.query();
  assert.equal(report.selected,null);
  assert.match(report.reason,/目录/);
  assert.deepEqual(report.rows.map(row=>row.samples),[3,3]);
  assert.deepEqual(f.bound(),[]);
  assert.deepEqual(f.archive(),original);
});
