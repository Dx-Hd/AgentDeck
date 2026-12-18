'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {ParallelWorkspaces}=require('../core/parallel-workspaces.cjs');
const {ParallelJobs}=require('../core/parallel-jobs.cjs');

async function fixture(t,files,execute) {
  const temp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'ad-fileqa-'));
  const project=path.join(root,'project'),profile=path.join(root,'profile');
  await fs.mkdir(project);
  for(const [file,body] of Object.entries(files)) await fs.writeFile(path.join(project,file),body);
  const store=new Store(path.join(profile,'work.sqlite')),calls=[];
  const engine=new Engine(store,{runStep:async task=>{
    calls.push(task.role.id);await execute(task);return {text:'文件已交付',model:'test'};
  }});
  const commands=new ProjectCommands();
  const jobs=new ParallelJobs({engine,commands,workspaces:new ParallelWorkspaces(profile)});
  const second=engine.createRole({name:'第二职位',prompt:'按要求交付项目文件。',access:'write'});
  await engine.setProject(project);
  t.after(async()=>{
    await jobs.close();await engine.stop();await commands.close();store.close();
    const location=await fs.realpath(root);
    if(path.dirname(location)===temp && /^ad-fileqa-[A-Za-z0-9]{6}$/.test(path.basename(location))) await fs.rm(location,{recursive:true,force:true,maxRetries:3});
  });
  async function start(firstSpec,secondSpec) {
    const ref=await jobs.start({project,title:'分别修改各自负责的文件',assignments:[
      {roleId:'developer',goal:'完成第一份交付',acceptance:firstSpec},
      {roleId:second.id,goal:'完成第二份交付',acceptance:secondSpec},
    ]});
    const run=engine.resolve(ref).run;
    for(let i=0;i<1500 && (!run.finishedAt || engine.active.has(run.id));i++) await delay(10);
    assert.ok(run.finishedAt,'工作应已结束');
    return {ref,run};
  }
  return {project,engine,jobs,calls,start};
}

test('discussion trials isolate alternatives, require a new goal and refuse a changed project after verification',async context=>{
  const writes=[];
  const {project,engine,jobs}=await fixture(context,{'title.txt':'未提交的原文','keep.txt':'原有工作'},async task=>{
    if(task.role.access==='read') return;
    writes.push(task);
    assert.notEqual(task.project,project);
    assert.equal(await fs.readFile(path.join(task.project,'title.txt'),'utf8'),'未提交的原文');
    assert.match(task.prompt,/只读讨论.*不构成授权/);
    await fs.writeFile(path.join(task.project,'title.txt'),task.prompt.includes('实施方案 A')?'方案 A':'方案 B');
  });
  async function settled(ids) {
    const {run}=engine.resolve(ids);
    const deadline=Date.now()+8000;
    while(!run.finishedAt || engine.active.has(run.id)) {
      if(Date.now()>deadline) assert.fail('等待独立试改结束超时');
      await delay(10);
    }
    assert.equal(run.state,'completed',run.error);
    return run;
  }
  const original=await engine.send({text:'@审查员 只读核对标题。'});
  await settled(original);
  const first=await engine.askAside({...original,text:'方案 A 的理由？'});
  const second=await engine.askAside({...original,text:'方案 B 的理由？'});
  await Promise.all([settled(first),settled(second)]);
  const input=(source,name)=>({project,threadId:source.threadId,trialRunId:source.runId,assignments:[{
    roleId:'developer',goal:`请在副本中实施方案 ${name}，修改标题。`,acceptance:{path:'title.txt',contains:`方案 ${name}`},
  }]});
  const trial=input(first,'A');
  await assert.rejects(jobs.start({...trial,trialRunId:second.runId}),/只读讨论/);
  await assert.rejects(jobs.start(input(original,'A')),/只读讨论/);
  await assert.rejects(jobs.start({...trial,trialRunId:undefined}),/2 至 4/);
  await assert.rejects(jobs.start({...trial,assignments:[...trial.assignments,...trial.assignments]}),/一个/);
  await assert.rejects(jobs.start({...trial,assignments:[{roleId:'developer',goal:''}]}),/目标/);
  assert.equal(writes.length,0);
  const firstRef=await jobs.start(trial);
  const secondRef=await jobs.start(input(second,'B'));
  const [firstRun,secondRun]=await Promise.all([settled(firstRef),settled(secondRef)]);
  assert.equal(writes.length,2);
  assert.notEqual(writes[0].project,writes[1].project);
  assert.ok(!writes[0].prompt.includes('方案 B 的理由'));
  assert.ok(!writes[1].prompt.includes('方案 A 的理由'));
  assert.equal(firstRun.source.trialRunId,first.runId);
  assert.equal(firstRun.parallel.branches.length,1);
  assert.match(firstRun.parallel.baseDigest,/^[a-f0-9]{64}$/);
  assert.equal(firstRun.parallel.baseDigest,secondRun.parallel.baseDigest);
  const selectFirst={...firstRef,reviewKey:firstRun.parallel.review.reviewKey};
  const selectSecond={...secondRef,reviewKey:secondRun.parallel.review.reviewKey};
  assert.equal((await jobs.verify(selectFirst)).state,'passed');
  assert.equal((await jobs.verify(selectSecond)).state,'passed');
  assert.equal(await fs.readFile(path.join(project,'title.txt'),'utf8'),'未提交的原文');
  await fs.writeFile(path.join(project,'keep.txt'),'外部新改动');
  await assert.rejects(jobs.accept(selectFirst),/基线/);
  assert.equal(await fs.readFile(path.join(project,'title.txt'),'utf8'),'未提交的原文');
  assert.equal(await fs.readFile(path.join(project,'keep.txt'),'utf8'),'外部新改动');
  await fs.writeFile(path.join(project,'keep.txt'),'原有工作');
  await jobs.accept(selectFirst);
  assert.equal(firstRun.parallel.checks.at(-1).phase,'project');
  assert.equal(firstRun.parallel.checks.at(-1).state,'passed');
  await assert.rejects(jobs.accept(selectSecond),/基线|采纳冲突/);
  assert.equal(await fs.readFile(path.join(project,'title.txt'),'utf8'),'方案 A');
  assert.equal(await fs.readFile(path.join(writes[1].project,'title.txt'),'utf8'),'方案 B');
  assert.equal(secondRun.parallel.applied,undefined);
  engine.store.threads.delete(original.threadId);
  await assert.rejects(jobs.start(trial),/原任务/);
});

test('a correct reply and an unchanged file cannot unlock adoption; manually fixing the private file rechecks without calling either position',async t=>{
  const a=await fixture(t,{'second.txt':'old output','valid.test.cjs':"require('node:test')('files both exist',()=>{for(const name of ['first.txt','second.txt']) require('node:fs').accessSync(name);});"},
    async task=>{if(task.role.id==='developer') await fs.writeFile(path.join(task.project,'first.txt'),'written-A');});
  const {run,ref}=await a.start({path:'first.txt',contains:'written-A'},{path:'second.txt',contains:'written-B'});
  const [first,second]=run.steps;
  assert.equal(run.state,'failed');assert.equal(first.state,'completed');
  assert.equal(second.failure.kind,'delivery');assert.equal(second.branchChecks.at(-1).freshness,'unchanged');
  await assert.rejects(a.jobs.preview(ref));assert.equal(a.calls.length,2);
  const location=await a.jobs.branchLocation({...ref,stepId:second.id});
  await fs.writeFile(path.join(location,'second.txt'),'written-B');
  await assert.rejects(a.jobs.recheckBranch({...ref,stepId:second.id,expectedAttempt:99}),/执行次数/);
  const fixed=await a.jobs.recheckBranch({...ref,stepId:second.id,expectedAttempt:1});
  assert.equal(fixed.state,'passed');assert.equal(fixed.freshness,'changed');assert.equal(run.state,'completed');
  assert.equal(a.calls.length,2);assert.equal(first.attempt,1);assert.equal(second.attempt,1);
  assert.equal(await fs.readFile(path.join(a.project,'second.txt'),'utf8'),'old output');
  const reviewKey=run.parallel.review.reviewKey;
  const pre=await a.jobs.verify({...ref,reviewKey,scriptId:'node:test'});
  assert.equal(pre.state,'passed',pre.error);assert.ok(pre.deliveries.every(receipt=>receipt.sha256.length===64));
  assert.equal(pre.phase,'combined');
  assert.match(pre.digest,/^[a-f0-9]{64}$/);
  assert.equal(run.parallel.state,'validated');
  assert.equal(run.parallel.applied,undefined);
  const projectCheck={...ref,reviewKey,phase:'project',scriptId:'node:test'};
  await assert.rejects(a.jobs.verify(projectCheck),/当前状态/);
  assert.equal(run.parallel.checks.at(-1),pre);
  await a.jobs.accept({...ref,reviewKey});
  const post=run.parallel.checks.at(-1);assert.equal(post.state,'passed',post.error);
  assert.equal(post.phase,'project');
  assert.equal(post.reviewKey,run.parallel.applied.reviewKey);
  assert.equal(post.digest,pre.digest);
  assert.deepEqual(post.deliveries.map(item=>item.sha256),pre.deliveries.map(item=>item.sha256));
  assert.equal(await fs.readFile(path.join(a.project,'second.txt'),'utf8'),'written-B');
  await assert.rejects(a.jobs.recheckBranch({...ref,stepId:second.id,expectedAttempt:1}),/当前状态/);
  await fs.appendFile(path.join(a.project,'second.txt'),' 仍包含约定原文');
  const changed=await a.jobs.verify(projectCheck);
  assert.equal(changed.state,'failed');
  assert.match(changed.error,/合并副本不同/);
  assert.equal(changed.exitCode,undefined);
  assert.equal(post.state,'passed');
});

test('original verification never infers missing legacy digests or borrows a different or revoked adoption',async t=>{
  const {jobs,start}=await fixture(t,{},async task=>{
    await fs.writeFile(path.join(task.project,task.role.id==='developer'?'first.txt':'second.txt'),'right');
  });
  const {run,ref}=await start({path:'first.txt'},{path:'second.txt'});
  const request={...ref,reviewKey:run.parallel.review.reviewKey};
  const combined=await jobs.verify(request);
  await jobs.accept(request);
  const previous=run.parallel.checks.at(-1);
  const retry=()=>jobs.verify({...request,phase:'project'});
  delete combined.digest;
  const legacy=await retry();
  assert.equal(legacy.state,'failed');
  assert.match(legacy.error,/缺少.*摘要/);
  assert.equal(previous.state,'passed');
  assert.equal(combined.digest,undefined);
  combined.digest=previous.digest;
  run.parallel.applied.reviewKey='other';
  const mismatch=await retry();
  assert.equal(mismatch.state,'failed');
  assert.match(mismatch.error,/未采纳/);
  run.parallel.applied.reviewKey=request.reviewKey;
  run.parallel.applied.undo={at:Date.now()};
  await assert.rejects(retry(),/已撤销/);
});

test('successful tests cannot change reviewed bytes in the copy or adopted project even when branch conditions still match',async t=>{
  const fixtureRun=await fixture(t,{'change.test.cjs':`
    const fs=require('node:fs');
    if(fs.existsSync('change.flag')) fs.appendFileSync('first.txt',' extra');
  `},async task=>{
    const name=task.role.id==='developer'?'first.txt':'second.txt';
    await fs.writeFile(path.join(task.project,name),'right');
  });
  const {run,ref}=await fixtureRun.start({path:'first.txt',contains:'right'},{path:'second.txt'});
  const request={...ref,reviewKey:run.parallel.review.reviewKey,scriptId:'node:test'};
  const {jobs,project}=fixtureRun;
  const testCopy=jobs.workspaces.testCopy.bind(jobs.workspaces);
  jobs.workspaces.testCopy=async(...args)=>{
    const copy=await testCopy(...args);
    await fs.writeFile(path.join(copy.directory,'change.flag'),'');
    return copy;
  };
  const mutated=await jobs.verify(request);
  assert.equal(mutated.exitCode,0);
  assert.equal(mutated.state,'failed');
  assert.match(mutated.error,/改动文件内容发生了变化/);
  jobs.workspaces.testCopy=testCopy;
  const combined=await jobs.verify(request);
  assert.equal(combined.state,'passed',combined.error);
  await jobs.accept(request);
  assert.equal(run.parallel.checks.at(-1).state,'passed');
  await fs.writeFile(path.join(project,'change.flag'),'');
  const changed=await jobs.verify({...request,phase:'project'});
  assert.equal(changed.exitCode,0);
  assert.equal(changed.state,'failed');
  assert.match(changed.error,/合并副本不同/);
});

test('when a chosen conflict loses required text the merged file check identifies the affected position before launching a project script',async t=>{
  const a=await fixture(t,{'labels.txt':'baseline\n','valid.test.cjs':"require('node:test')('would pass',()=>{});"},async task=>{
    await fs.writeFile(path.join(task.project,'labels.txt'),task.role.id==='developer'?'NORTH\n':'SOUTH\n');
  });
  const {run,ref}=await a.start({path:'labels.txt',contains:'NORTH'},{path:'labels.txt',contains:'SOUTH'});
  assert.equal(run.parallel.state,'conflicts');assert.ok(run.steps.every(step=>step.branchChecks.at(-1).state==='passed'));
  const review=await a.jobs.preview({...ref,choices:{'labels.txt':run.steps[0].id}});
  let launched=0;
  a.jobs.commands.runTest=async()=>{launched++;throw new Error('缺交时不应执行脚本');};
  const combined=await a.jobs.verify({...ref,reviewKey:review.reviewKey,scriptId:'node:test'});
  assert.equal(launched,0);assert.equal(combined.state,'failed');
  assert.deepEqual(combined.deliveries.map(item=>item.state),['passed','failed']);
  assert.equal(combined.deliveries[1].stepId,run.steps[1].id);assert.match(combined.error,/第二职位.*labels\.txt/);
  await assert.rejects(a.jobs.accept({...ref,reviewKey:review.reviewKey}),/先通过/);
  assert.equal(await fs.readFile(path.join(a.project,'labels.txt'),'utf8'),'baseline\n');
});

test('an existing required file removed in the original after combined validation blocks adoption before any reviewed writes',async t=>{
  const a=await fixture(t,{'existing.txt':'required'},async task=>{
    await fs.writeFile(path.join(task.project,task.role.id==='developer'?'first.txt':'second.txt'),'done');
  });
  const {run,ref}=await a.start({path:'existing.txt',contains:'required',freshness:'any'},{path:'second.txt',contains:'done'});
  const reviewKey=run.parallel.review.reviewKey;
  assert.equal((await a.jobs.verify({...ref,reviewKey})).state,'passed');
  await fs.unlink(path.join(a.project,'existing.txt'));
  await assert.rejects(a.jobs.accept({...ref,reviewKey}),/原项目中的约定文件发生了变化/);
  assert.deepEqual(await fs.readdir(a.project),[]);
});

test('a durable CLI reply whose file check was interrupted is verified on reopening without a third provider request',async t=>{
  const a=await fixture(t,{},async task=>{
    const name=task.role.id==='developer'?'first.txt':'second.txt';
    await fs.writeFile(path.join(task.project,name),name);
  });
  const {run,ref}=await a.start({path:'first.txt'},{path:'second.txt'});
  const second=run.steps[1];second.branchChecks=[];
  run.parallel.state='running';
  a.engine.store.save(a.engine.resolve(ref).thread);
  await a.jobs.recover();
  assert.equal(run.parallel.state,'ready');assert.equal(second.branchChecks.at(-1).state,'passed');
  assert.equal(second.branchChecks.at(-1).attempt,1);assert.equal(a.calls.length,2);
  assert.deepEqual(await fs.readdir(a.project),[]);
});

test('a project script that exits successfully after overwriting an agreed file still fails combined validation',async t=>{
  const a=await fixture(t,{'overwrite.test.cjs':"require('node:test')('writes its working copy',()=>require('node:fs').writeFileSync('first.txt','wrong'));"},async task=>{
    const name=task.role.id==='developer'?'first.txt':'second.txt';
    await fs.writeFile(path.join(task.project,name),'right');
  });
  const {run,ref}=await a.start({path:'first.txt',contains:'right'},{path:'second.txt'});
  const reviewKey=run.parallel.review.reviewKey;
  const check=await a.jobs.verify({...ref,reviewKey,scriptId:'node:test'});
  assert.equal(check.exitCode,0);assert.equal(check.state,'failed');
  assert.equal(check.deliveries[0].state,'failed');assert.match(check.error,/first\.txt/);
  await assert.rejects(a.jobs.accept({...ref,reviewKey}),/先通过/);
});

test('a hand-edited conflict has its own reviewed bytes and preserves both Chinese branch requirements, BOM and CRLF',async t=>{
  const filename='联合清单.txt',baseline='\uFEFF原清单\r\n';
  const a=await fixture(t,{[filename]:baseline,'actual.test.cjs':[
    "const fs=require('node:fs'),assert=require('node:assert/strict');",
    "require('node:test')('both sections survive the edit',()=>assert.equal(fs.readFileSync('联合清单.txt','utf8'),'\\uFEFF北架与南架\\r\\n'));",
  ].join('\n')},async task=>{
    await fs.writeFile(path.join(task.project,filename),'\uFEFF'+(task.role.id==='developer'?'北架':'南架')+'\r\n');
  });
  const {run,ref}=await a.start({path:filename,contains:'北架'},{path:filename,contains:'南架'});
  const first=run.parallel.review.reviewKey;
  const input=await a.jobs.conflictText({...ref,file:filename,reviewKey:first});
  assert.equal(input.editable,true);assert.equal(input.base.eol,'crlf');assert.equal(input.base.bom,true);
  assert.deepEqual(input.variants.map(item=>item.text),['北架\n','南架\n']);
  const changed=await a.jobs.saveConflictText({...ref,file:filename,reviewKey:first,text:'北架与南架\n',eol:'crlf',bom:true});
  assert.match(changed.choices[filename],/^manual:[a-f\d]{64}$/);assert.notEqual(changed.reviewKey,first);
  assert.equal(run.parallel.state,'ready');assert.equal(changed.conflicts.length,0);
  await assert.rejects(a.jobs.accept({...ref,reviewKey:first}),/预览已更新/);
  assert.equal(await fs.readFile(path.join(a.project,filename),'utf8'),baseline);
  assert.equal(await fs.readFile(path.join(await a.jobs.branchLocation({...ref,stepId:run.steps[0].id}),filename),'utf8'),'\uFEFF北架\r\n');
  const pre=await a.jobs.verify({...ref,reviewKey:changed.reviewKey,scriptId:'node:test'});
  assert.equal(pre.state,'passed',pre.error || pre.log);assert.ok(pre.deliveries.every(item=>item.state==='passed'));
  await a.jobs.accept({...ref,reviewKey:changed.reviewKey});
  assert.equal(run.parallel.checks.at(-1).state,'passed');assert.equal(a.calls.length,2);
  assert.equal(await fs.readFile(path.join(a.project,filename),'utf8'),'\uFEFF北架与南架\r\n');
});

test('recovery recognises only the interrupted manual save whose private file receipt committed',async t=>{
  const filename='resolve.txt',a=await fixture(t,{[filename]:'original'},async task=>{
    await fs.writeFile(path.join(task.project,filename),task.role.id==='developer'?'left':'right');
  });
  const {run,ref}=await a.start(null,null),thread=a.engine.resolve(ref).thread;
  const from=run.parallel.review.reviewKey,id=require('node:crypto').randomUUID();
  run.parallel.pendingManual={id,from,file:filename};a.engine.save(thread);
  const disk=await a.jobs.workspaces.saveConflictText(run.id,a.project,from,filename,{text:'left + right',eol:'lf',bom:false},{},id);
  assert.equal(run.parallel.review.reviewKey,from);
  await a.jobs.recover();
  assert.equal(run.parallel.review.reviewKey,disk.reviewKey);assert.equal(run.parallel.pendingManual,undefined);
  assert.equal(run.parallel.state,'ready');assert.equal(a.calls.length,2);
  assert.equal((await a.jobs.conflictText({...ref,file:filename,reviewKey:disk.reviewKey})).manual.text,'left + right');
  assert.equal(await a.jobs.workspaces.recoverConflictText(run.id,a.project,from,filename,require('node:crypto').randomUUID()),null);
  assert.equal(await fs.readFile(path.join(a.project,filename),'utf8'),'original');
});
