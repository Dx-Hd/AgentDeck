'use strict';

// Explicit, metered integration run against the two installed vendor CLIs.
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {randomBytes,createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

function positions(run) {
  return run.steps.map(({provider,model,effort,state,error,rawOutput,sessionId,startedAt,finishedAt,files,attempt})=>({
    provider,model,effort,state,attempt,error:error?.slice(0,600),receivedSession:Boolean(sessionId),files,startedAt,finishedAt,
    ...(typeof rawOutput==='string' && /^\s*⚠/u.test(rawOutput)?{returnedNotice:rawOutput.trim().slice(0,300)}:{}),
  }));
}
async function waitForRun(engine,ref,run) {
  const until=Date.now()+150000;
  while((!run.finishedAt || engine.active.has(run.id)) && Date.now()<until) await delay(170);
  if(!run.finishedAt || engine.active.has(run.id)) {engine.cancel(ref);throw new Error('等待 CLI 工作回执超时。');}
}

async function verify() {
  const [bundle,output,option]=process.argv.slice(2);
  if(option && option!=='--test-manual-fallback') throw new Error('Unknown smoke test option.');
  if(!bundle || !output || !path.isAbsolute(bundle) || !path.isAbsolute(output)) throw new Error('Supply an absolute resources/app path and an evidence JSON path.');
  const load=id=>require(path.join(bundle,'desktop/core',id+'.cjs'));
  const version=require(path.join(bundle,'package.json')).version;
  const temp=await fs.realpath(os.tmpdir()),fixture=await fs.mkdtemp(path.join(temp,'ad-livepair-'));
  const project=path.join(fixture,'project'),profile=path.join(fixture,'profile');
  const order={north:randomBytes(12).toString('hex'),south:randomBytes(12).toString('hex')};
  const report={version,startedAt:new Date().toISOString(),transport:['Codex app-server','Antigravity ACP'],passed:false,positions:[]};
  let store,engine,jobs,commands;
  try {
    await fs.mkdir(project);
    await fs.writeFile(path.join(project,'order.json'),JSON.stringify(order));
    await fs.writeFile(path.join(project,'pair.test.cjs'),[
      "const {readFileSync}=require('node:fs');",
      "const order=require('./order.json');",
      "require('node:test')('both supplier receipts match the input',()=>{",
      "  for(const key of Object.keys(order)) require('node:assert/strict').equal(readFileSync(key+'.txt','utf8').trim(),order[key]);",
      "});",
    ].join('\n'));
    store=new (load('store').Store)(path.join(profile,'workspace.sqlite'));
    const adapters=load('providers').createProviders(store);
    engine=new (load('engine').Engine)(store,adapters);
    commands=new (load('project-commands').ProjectCommands)();
    const spaces=new (load('parallel-workspaces').ParallelWorkspaces)(profile);
    jobs=new (load('parallel-jobs').ParallelJobs)({engine,workspaces:spaces,commands});
    await engine.setProject(project);
    const available=await engine.refreshTools();
    report.tools=available.filter(tool=>['codex','antigravity'].includes(tool.id)).map(({id,available,detail})=>({id,available,detail}));
    assert.equal(report.tools.filter(tool=>tool.available).length,2,'两家本机 CLI 均需就绪。');
    const agy=engine.createRole({name:'南侧核对员',provider:'antigravity',access:'write',prompt:'完成所分配的一份本地文件交付。'});
    const assignments=[];
    for(const [id,key,provider,preferred] of [['developer','north','codex','gpt-6.2-sol'],[agy.id,'south','antigravity','gemini-4-carbon']]) {
      const catalog=await engine.listModels(provider);
      const model=catalog.models.find(model=>model.id===preferred) || catalog.models.find(model=>model.id===catalog.defaultModel) || catalog.models[0];
      assert.ok(model,'没有可选择的 '+provider+' 模型。');
      const effort=model.efforts?.includes('low')?'low':'';
      assignments.push({roleId:id,modelOverride:{provider,model:model.id,effort},
        goal:'打开当前目录的 order.json，将 '+key+' 字段的字符串原样写到 '+key+'.txt。只创建这一份文本文件，完成后回复文件名。'});
    }
    const ref=await jobs.start({project,title:'两位职位分别写入自己的交付编号',assignments});
    const run=engine.resolve(ref).run;
    await waitForRun(engine,ref,run);
    report.positions=positions(run);
    report.overlapMs=Math.max(0,Math.min(...run.steps.map(step=>step.finishedAt))-Math.max(...run.steps.map(step=>step.startedAt)));
    report.vendorPairDelivered=run.state==='completed' && run.parallel.review?.files?.length===2;
    const restricted=run.steps.find(step=>step.provider==='antigravity' && step.failure?.kind==='verification');
    if(option==='--test-manual-fallback' && restricted && run.steps[0].state==='completed') {
      const first=run.steps[0],firstFinish=first.finishedAt;
      report.recovery={reason:restricted.failure.kind,initialState:run.state,firstAttempt:first.attempt};
      engine.retry({...ref,stepId:restricted.id,expectedAttempt:restricted.attempt,modelOverride:assignments[0].modelOverride});
      await waitForRun(engine,ref,run);
      assert.equal(first.finishedAt,firstFinish);assert.equal(first.attempt,1);
      report.recovery.finalPositions=positions(run);
    }
    assert.equal(run.state,'completed',run.error || JSON.stringify(report.positions));
    const review=run.parallel.review;
    assert.deepEqual([...review.files].sort(),['north.txt','south.txt']);assert.equal(review.conflicts.length,0);
    for(const key of Object.keys(order)) await assert.rejects(fs.access(path.join(project,key+'.txt')),{code:'ENOENT'});
    report.originalUnchangedBeforeApproval=true;
    const check=await jobs.verify({...ref,reviewKey:review.reviewKey,scriptId:'node:test'});
    assert.equal(check.state,'passed',check.error || check.log);
    await jobs.accept({...ref,reviewKey:review.reviewKey});
    report.tests=run.parallel.checks.map(({phase,state,exitCode,log})=>({phase,state,exitCode,sha256:sha(log || '')}));
    assert.deepEqual(report.tests.map(t=>[t.phase,t.state,t.exitCode]),[['combined','passed',0],['project','passed',0]]);
    report.files={};
    for(const key of Object.keys(order)) {
      const bytes=await fs.readFile(path.join(project,key+'.txt'));
      assert.equal(bytes.toString().trim(),order[key]);report.files[key+'.txt']=sha(bytes);
    }
    report.passed=true;
  } catch(error) {
    report.error=String(error?.message || error).slice(0,1800);process.exitCode=1;
  } finally {
    if(engine) await engine.stop();
    if(jobs) await jobs.close();
    if(commands) await commands.close();
    store?.close();report.finishedAt=new Date().toISOString();
    await fs.mkdir(path.dirname(output),{recursive:true});await fs.writeFile(output,JSON.stringify(report,null,2)+'\n');
    const real=await fs.realpath(fixture);
    if(path.dirname(real)===temp && /^ad-livepair-[a-zA-Z0-9]{6}$/.test(path.basename(real))) await fs.rm(real,{recursive:true,force:true,maxRetries:4});
  }
  console.log(JSON.stringify({version,passed:report.passed,positions:report.positions.map(({provider,model,state})=>({provider,model,state})),error:report.error}));
}

verify().catch(error=>{console.error(error.message);process.exitCode=1;});
