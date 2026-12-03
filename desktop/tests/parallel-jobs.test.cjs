'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ParallelJobs}=require('../core/parallel-jobs.cjs');

async function setup(t,{adapter,tests=[],execute}={}) {
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-parallel-job-'));
  const project=path.join(folder,'original'),merged=path.join(folder,'merged');
  await Promise.all([fs.mkdir(project),fs.mkdir(merged)]);
  await fs.writeFile(path.join(project,'source.txt'),'original');
  await fs.writeFile(path.join(merged,'source.txt'),'merged');
  const store=new Store(path.join(folder,'profile.sqlite'));
  const engine=new Engine(store,{runStep:adapter || (async()=>({text:'完成',model:'local'}))});
  await engine.setProject(project);
  const info={keys:new Map(),branches:new Map(),accepts:0,copies:0,processes:0};
  const spaces={
    async prepare(id,_root,branches) {
      info.branches.set(id,branches);
      const result={};
      for(const branch of branches) {
        const dir=path.join(folder,branch.id);await fs.mkdir(dir,{recursive:true});result[branch.id]=dir;
      }
      return {directories:result};
    },
    async branchDirectory(_id,_root,step){return path.join(folder,step);},
    async preview(id,_root,choices) {
      const key='review-'+(choices['source.txt'] || 'default');info.keys.set(id,key);
      return {reviewKey:key,files:['source.txt'],diff:'+merged',branches:[],conflicts:[],choices};
    },
    async reviewedDirectory(id,_root,key){assert.equal(info.keys.get(id),key);return merged;},
    async testCopy(id,_root,key) {
      assert.equal(info.keys.get(id),key);
      const dir=await fs.mkdtemp(path.join(folder,'test-'));info.copies++;
      await fs.copyFile(path.join(merged,'source.txt'),path.join(dir,'source.txt'));
      return {directory:dir,dispose:()=>fs.rm(dir,{recursive:true,force:true})};
    },
    async accept(id,_root,key) {
      assert.equal(info.keys.get(id),key);info.accepts++;
      await fs.copyFile(path.join(merged,'source.txt'),path.join(project,'source.txt'));
      return ['source.txt'];
    },
  };
  const commands={catalog:async()=>({tests,servers:[]}),async runTest(dir,id,{signal}){
    info.processes++;return execute(dir,id,signal);
  }};
  const jobs=new ParallelJobs({engine,workspaces:spaces,commands});
  t.after(async()=>{
    await jobs.close();await engine.stop();store.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:45});
  });
  async function start(assignments=[{roleId:'developer',goal:'增加搜索提示'},{roleId:'developer',goal:'完善订单说明'}],title='') {
    const ref=await jobs.start({assignments,title});
    const run=engine.resolve(ref).run;
    for(let i=0;i<400 && (!run.finishedAt || engine.active.size);i++) await delay(10);
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.parallel.state,'ready',run.parallel.error);
    return {ref,run,key:run.parallel.review.reviewKey};
  }
  return {folder,project,merged,engine,jobs,spaces,info,start};
}

test('the same write role can start twice concurrently with fresh sessions and cannot accidentally use an overlapping branch',async t=>{
  const calls=[];
  const gate=Promise.withResolvers();
  const app=await setup(t,{adapter:async options=>{
    calls.push(options);if(calls.length===2) gate.resolve();
    let timer;
    try {await Promise.race([gate.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('两个职位未并行启动')),1500);})]);}
    finally {clearTimeout(timer);}
    await fs.writeFile(path.join(options.project,'own.txt'),'branch');
    return {text:'已保存',sessionId:'local-'+path.basename(options.project),model:'local'};
  }});
  await assert.rejects(app.jobs.start({assignments:[{roleId:'reviewer',goal:'写'},{roleId:'developer',goal:'写'}]}),/允许写入/);
  const {ref,run}=await app.start();
  assert.equal(calls.length,2);assert.notEqual(calls[0].project,calls[1].project);
  assert.ok(calls.every(c=>c.project!==app.project && c.sessionId===undefined && c.role.access==='write'));
  const {thread}=app.engine.resolve(ref);
  assert.equal(app.engine.sessionFor(thread,{...run.steps[0],id:'later',parallelBranchId:undefined,sessionId:'',role:run.steps[0].role},undefined),undefined);
  const env=await app.engine.environment({...ref,stepId:run.steps[0].id});
  assert.equal(env.workspace,'parallel');assert.equal(env.directory,calls[0].project);
  app.spaces.prepare=async()=>({directories:Object.fromEntries(run.steps.map(s=>[s.id,app.project]))});
  await assert.rejects(app.jobs.prepare(thread,run),/彼此独立/);
  assert.equal(calls.length,2);
});

test('file-only verification binds the review key and matching content, and accepting the same result is idempotent',async t=>{
  const a=await setup(t);
  const {ref,run,key}=await a.start();
  assert.equal((await a.jobs.verify({...ref,reviewKey:key})).type,'files');
  assert.equal(await fs.readFile(path.join(a.project,'source.txt'),'utf8'),'original');
  const next=await a.jobs.preview({...ref,choices:{'source.txt':run.steps[0].id}});
  assert.notEqual(next.reviewKey,key);assert.equal(run.parallel.state,'ready');
  await assert.rejects(a.jobs.accept({...ref,reviewKey:key}),/预览已更新/);
  await assert.rejects(a.jobs.accept({...ref,reviewKey:next.reviewKey}),/先通过/);
  const verified=await a.jobs.verify({...ref,reviewKey:next.reviewKey});
  assert.equal(verified.state,'passed');assert.equal(verified.digest.length,64);
  const accepted=await a.jobs.accept({...ref,reviewKey:next.reviewKey});
  assert.deepEqual(accepted.files,['source.txt']);assert.equal(run.parallel.checks.at(-1).phase,'project');
  assert.equal(run.parallel.checks.at(-1).digest,verified.digest);
  const overview=a.engine.snapshot(true).threads[0].runs[0].parallel;
  assert.equal(overview.review.diff,undefined);assert.equal(overview.checks.at(-1).log,undefined);
  const detail=a.engine.snapshot().threads[0].runs[0].parallel;
  assert.equal(detail.review.diff,'+merged');assert.match(detail.checks.at(-1).log,/摘要/);
  await a.jobs.accept({...ref,reviewKey:next.reviewKey});
  assert.equal(a.info.accepts,1);assert.equal(a.info.processes,0);
  assert.equal((await fs.readdir(a.folder)).filter(n=>n.startsWith('test-')).length,0);
});

test('a read-only instruction for one parallel position keeps its scope unless the user sets it for the entire task',async t=>{
  const a=await setup(t);
  const items=[{roleId:'developer',goal:'只读检查目录，不要修改文件'},{roleId:'developer',goal:'更新订单说明'}];
  const first=await a.start(items);
  assert.deepEqual(first.run.steps.map(step=>step.access),['read','write']);
  const next=await a.start(items,'只读检查，不要修改文件');
  assert.deepEqual(next.run.steps.map(step=>step.access),['read','read']);
});

test('an unsuccessful original-project test keeps the applied receipt and can be repeated without reapplying',async t=>{
  let original,successful=false;
  const dirs=[];
  const a=await setup(t,{tests:[{id:'npm:test',label:'test'}],execute:async dir=>{
    dirs.push(dir);const pass=dir!==original || successful;
    await fs.writeFile(path.join(dir,'test.log'),'generated');
    return {state:pass?'passed':'failed',command:'npm test',exitCode:pass?0:9,log:pass?'ok':'original failed'};
  }});
  original=a.project;
  const {ref,run,key}=await a.start();
  assert.equal((await a.jobs.verify({...ref,reviewKey:key})).state,'failed');
  await a.jobs.verify({...ref,reviewKey:key,scriptId:'npm:test'});
  await assert.rejects(fs.access(path.join(a.merged,'test.log')));
  await a.jobs.accept({...ref,reviewKey:key});
  assert.equal(run.parallel.state,'applied');assert.equal(run.parallel.checks.at(-1).exitCode,9);
  assert.notEqual(dirs[0],original);assert.equal(dirs[1],original);
  successful=true;
  assert.equal((await a.jobs.verify({...ref,reviewKey:key,scriptId:'npm:test',phase:'project'})).state,'passed');
  assert.equal(a.info.accepts,1);
});

test('reopening an applied task with a pending original test never repeats a process or changes its files',async t=>{
  const a=await setup(t),{ref,run,key}=await a.start();
  await a.jobs.verify({...ref,reviewKey:key});await a.jobs.accept({...ref,reviewKey:key});
  const previous=run.parallel.checks.at(-1);previous.state='running';delete previous.finishedAt;
  await a.jobs.recover();
  assert.equal(previous.state,'interrupted');assert.equal(run.parallel.state,'applied');
  assert.equal(a.info.processes,0);assert.equal(a.info.accepts,1);
});

test('reopening an old verification warning preserves the delivered sibling and permits a retry of just the unfulfilled position',async t=>{
  let calls=0;
  const a=await setup(t,{adapter:async()=>{calls++;return {text:'交付完成',model:'local'};}});
  const {ref,run}=await a.start();
  run.steps[1].provider='antigravity';run.steps[1].output='\n⚠ Verification Required\n';
  await a.jobs.recover();
  assert.equal(calls,2);assert.equal(run.state,'failed');assert.equal(run.parallel.state,'failed');
  assert.equal(run.steps[0].state,'completed');assert.equal(run.steps[1].failure.kind,'verification');
  a.engine.retry({...ref,stepId:run.steps[1].id});
  for(let i=0;i<400 && (!run.finishedAt || a.engine.active.size);i++) await delay(10);
  assert.equal(calls,3);assert.equal(run.steps[0].attempt,1);assert.equal(run.steps[1].attempt,2);
});

test('manual continuation sends only the selected interrupted branch and a long verification can be stopped by its own receipt',async t=>{
  let sent=0;
  const testing=Promise.withResolvers();
  const a=await setup(t,{adapter:async()=>{sent++;return {text:'完成',model:'local'};},tests:[{id:'npm:test'}],execute:async(_dir,_id,signal)=>{
    testing.resolve();await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    return {state:'interrupted',command:'npm test',exitCode:null,log:'stopped'};
  }});
  const {ref,run,key}=await a.start();
  const verification=a.jobs.verify({...ref,reviewKey:key,scriptId:'npm:test'});
  await testing.promise;
  assert.equal(a.jobs.cancelCheck({...ref,id:'older'}),false);
  assert.equal(a.jobs.cancelCheck({...ref,id:run.parallel.checks.at(-1).id}),true);
  assert.equal((await verification).state,'interrupted');
  run.state='interrupted';run.parallel.state='interrupted';
  for(const step of run.steps) step.state='interrupted';
  a.engine.retry({...ref,stepId:run.steps[0].id});
  for(let i=0;i<400 && (!run.finishedAt || a.engine.active.size);i++) await delay(10);
  assert.equal(sent,3);assert.equal(run.steps[0].state,'completed');assert.equal(run.steps[1].state,'interrupted');
});
