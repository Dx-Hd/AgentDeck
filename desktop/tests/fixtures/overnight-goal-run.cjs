'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const {inventory,clean:cleanInventory,stamp}=require('./overnight-goal-files.cjs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {goalMarkdown}=require('../../core/workflow-goal.cjs');
const {workspace,until,proposal,acceptance,file,check,manual}=require('./long-goal.cjs');
const {beijing,digest,sourceHash}=require('./overnight-goal-record.cjs');
const {runtime,scopeLine,observeDispatch}=require('./overnight-goal-execution.cjs');

const testBody=[
  "'use strict';",
  "const {test}=require('node:test');",
  "const assert=require('node:assert/strict');",
  "const fs=require('node:fs');",
  "test('overnight-title',()=>assert.equal(fs.readFileSync('title.txt','utf8'),'完成'));",
  '',
].join('\n');
const name='check.test.cjs';
const read=file=>fs.readFileSync(file,'utf8');
const integrity=f=>f.store.db.prepare('PRAGMA integrity_check').get().integrity_check;
const json=value=>JSON.parse(JSON.stringify(value));

function clean(f) {
  cleanInventory({...f,closed:!f.store.db.isOpen});
}

function checkOriginal(f) {
  assert.equal(read(f.filePath),'待办');
  assert.equal(read(path.join(f.project,name)),testBody);
  assert.deepEqual(fs.readdirSync(f.project).sort(),[name,file.path]);
}

function storedRun(f,ids) {
  const row=f.store.db.prepare('SELECT body FROM threads WHERE id=?').get(ids.threadId);
  const run=JSON.parse(row.body).runs.find(item=>item.id===ids.runId);
  assert.ok(run);
  return run;
}

function active(f,expected) {
  assert.deepEqual(inventory(f),expected);
  checkOriginal(f);
  const run=storedRun(f,f.ids);
  assert.ok(f.engine.active.has(run.id) && f.run().state==='running');
  const {goal}=run;
  assert.equal(goal.state,'running');
  assert.equal(goal.actions.length,6);
  assert.equal(goal.remaining,2);
  const action=goal.actions.at(-1);
  assert.equal(action.kind,'rework');
  assert.equal(action.state,'running');
  assert.ok(action.dispatchedAt && !action.appliedAt);
  assert.equal(run.verifications.length,1);
  assert.equal(run.verifications[0].exitCode,1);
  assert.equal(run.verifications[0].workbenchTest,true);
  const draft=path.join(goal.directory,file.path);
  assert.equal(read(draft),'初稿');
  assert.equal(f.engine.goalCommands.active.size,0);
  const sqlite=integrity(f);
  assert.equal(sqlite,'ok');
  return {runId:run.id,action:action.id,state:action.state,draft:digest(read(draft)),sqlite,
    firstReceipt:run.verifications[0].id,databaseBytes:fs.statSync(f.db).size,
    walBytes:fs.statSync(f.db+'-wal',{throwIfNoEntry:false})?.size || 0};
}

async function hold(f,plan,log,signal,onWait) {
  const expected=inventory(f),snapshot=active(f,expected);
  const target=plan.releaseAt || Date.now()+2500;
  const midpoint=plan.releaseAt?target-3.5*3600000:target-1500;
  const start=Date.now(),clock=performance.now();
  assert.ok(start<midpoint && (!plan.releaseAt || start<target-7*3600000),'第一轮未在跨日前完成。');
  log.add('waiting',{...snapshot,target});
  onWait?.();
  async function checkpoint(event,due) {
    signal.throwIfAborted();
    while(Date.now()<due) await delay(due-Date.now(),null,{signal});
    signal.throwIfAborted();
    assert.ok(Date.now()<plan.deadline && Math.abs(Date.now()-start-(performance.now()-clock))<60000,
      '已超时或系统时钟发生变化。');
    assert.equal(sourceHash(),log.source,'运行中源码变化，需在同一版本重新验收。');
    if(event==='active') assert.ok(Date.now()<target && (!plan.releaseAt || Date.now()-due<=300000),
      '未在预定窗口观察到跨夜运行。');
    log.add(event,active(f,expected));
  }
  await checkpoint('active',midpoint);
  await checkpoint('released',target);
}

function capture(f,ids) {
  const {thread,run}=f.engine.resolve(ids);
  const db=storedRun(f,ids);
  const report=f.engine.goalOverview({project:f.project}).find(item=>item.runId===run.id);
  assert.deepEqual(db.goal,json(run.goal));
  assert.deepEqual(db.deliveryChecks,json(run.deliveryChecks));
  assert.deepEqual(db.verifications || [],json(run.verifications || []));
  assert.ok(!db.goal.adoptedAt && !db.goal.adoptingAt && !db.gitDelivery);
  assert.match(path.relative(f.root,db.goal.directory).split(path.sep).join('/'),/^proposal-workspaces\/[a-f0-9]{64}\/project$/);
  assert.equal(read(path.join(db.goal.directory,file.path)),'完成');
  assert.equal(read(path.join(db.goal.directory,name)),testBody);
  checkOriginal(f);
  // The change summary and all review decisions must survive closing SQLite.
  return json({report,markdown:goalMarkdown(thread,run),receipts:db.verifications || [],binding:db.goal.binding,
    rounds:db.deliveryChecks.map(proof=>({state:proof.state,items:proof.items.map(row=>({
      id:row.id,state:row.state,sha256:row.sha256,verificationId:row.verificationId}))}))});
}

function markdown(plan,log,first,pending,scope) {
  const lines=['# AgentDeck 持续目标验收','',plan.mode==='quick'?
    '**短时自测。跨夜运行未验证。**':'**真实时钟跨夜运行。**',
    scopeLine(scope),
    '模拟提供方无模型调用或付费。测试由工作台在隔离草稿中启动真实 Node 进程。两个原始文件均未改动。','',
    '检查点按北京时间记录，目标报告沿用工作台本机时区。以下内存为主进程常驻内存，CPU 为主进程累计用时。','',
    '| 检查点 | 北京时间 | 经过毫秒 | 常驻内存 MiB | 累计 CPU 毫秒 |','| --- | --- | ---: | ---: | ---: |',
    ...log.rows.map(({event,at,elapsedMs,resource:r})=>'| '+event+' | '+beijing(at)+' | '+elapsedMs+' | '+
      (r.rss/1048576).toFixed(2)+' | '+((r.cpuUserUs+r.cpuSystemUs)/1000).toFixed(2)+' |'),
    '','首轮故意写入不符合要求的草稿，测试失败后只返工一次。第二轮复测通过，仍等待用户决定是否采纳。','',
    first.markdown,'','另一项独立任务缺少人工确认，保持待处理。','',pending.markdown,'',
    '两个目标均未自动采纳、提交、推送或发布。原始测试进程回执和逐项结果保存在同目录的 proof.json。',''];
  return lines.join('\n');
}

async function exercise(plan,log,signal,onWait) {
  const f=await workspace(null,{testBody});
  f.guards=[f.root,f.project,f.db,f.filePath,path.join(f.project,name)].map(item=>[item,stamp(item)]);
  let writes=0,waiting=false,holdError,done=false;
  const wake=Promise.withResolvers();
  try {
    f.bound=f.engine.adapters.goalChargeBound=()=>0;
    const scope=runtime(f.engine,'Engine.dispatchWorkflow'),dispatches=[];
    log.add('ready',{scope,workspace:path.basename(f.root),initial:digest(await f.read()),test:digest(testBody)});
    f.handler=async(kind,input)=>{
      signal.throwIfAborted();
      assert.ok(Date.now()<plan.deadline);
      const saved=storedRun(f,f.ids);
      assert.equal(saved.source.kind,'workflow');
      assert.equal(saved.source.id,f.workflow.id);
      observeDispatch(f.engine,saved,input,kind,dispatches);
      if(kind==='analysis') return {text:'保留测试与原始文件，只允许修改隔离草稿中的标题。'};
      if(kind==='review') {
        const result=f.run().deliveryChecks.at(-1);
        assert.equal(result.state,writes===1?'failed':'passed');
        return {text:JSON.stringify({approved:true,detail:writes===1?'失败回执属实，按原标准返工。':'已核对复测回执。'})};
      }
      assert.equal(kind,'write');
      if(++writes===1) return proposal('初稿');
      assert.ok(writes<=3);
      if(writes===2) {
        waiting=true;
        try {await hold(f,plan,log,AbortSignal.any([signal,input.signal]),onWait);}
        catch(error) {holdError=error;throw error;}
        finally {wake.resolve();}
      }
      signal.throwIfAborted();
      return proposal('完成');
    };
    const budget={durationMinutes:plan.durationMinutes,deadline:plan.deadline,maxCost:1};
    const first=await f.start({...budget,maxActions:8,maxRounds:2,maxReworks:1,decompose:true,acceptance:acceptance(file,check)});
    await until(()=>waiting || !['running','queued'].includes(f.run().state),'首轮测试与返工调度');
    assert.ok(waiting,f.run().error || '未进入返工动作。');
    // No polling loop during the overnight interval.
    await wake.promise;
    if(holdError) throw holdError;
    signal.throwIfAborted();
    await f.settle();
    const result=capture(f,first);
    assert.equal(result.report.state,'passed',result.report.reason);
    log.add('verified',{...first,receipts:result.receipts.map(test=>[test.id,test.exitCode])});
    f.workflow={...f.workflow,name:'等待人工判断'};
    const second=await f.start({...budget,maxActions:4,maxRounds:1,maxReworks:0,acceptance:acceptance(file,manual)});
    await f.settle();
    const pending=capture(f,second);
    assert.equal(pending.report.state,'paused');
    assert.equal(pending.report.canConfirm,true);
    log.add('pending',{...second,missing:pending.report.todo});
    const calls=f.calls.slice();
    await f.reopen();
    assert.deepEqual(capture(f,first),result);
    assert.deepEqual(capture(f,second),pending);
    assert.deepEqual(f.calls,calls);
    assert.equal(integrity(f),'ok');
    assert.deepEqual(f.store.db.prepare('PRAGMA foreign_key_check').all(),[]);
    log.add('reopened',{scope:runtime(f.engine,'Engine.dispatchWorkflow'),calls:calls.length,integrity:integrity(f)});
    signal.throwIfAborted();
    assert.equal(sourceHash(),log.source);
    const data={source:log.source,mode:plan.mode,provider:'simulated',scope,dispatches,calls,reopened:true,integrity:integrity(f),
      work:result.report,manual:pending.report,receipts:result.receipts,rounds:result.rounds,manualProof:pending.rounds};
    await f.close();
    const closed={original:digest(await f.read()),jobs:f.engine.goalCommands.active.size,
      timers:f.engine.timers.size,active:f.engine.active.size};
    assert.equal(closed.jobs+closed.timers+closed.active,0);
    const proof=log.save('proof.json',JSON.stringify(data,null,2)+'\n');
    const report=log.save('report.md',markdown(plan,log,result,pending,scope));
    clean(f);
    done=true;
    log.add('closed',{...closed,proof,markdown:report});
  } finally {
    if(!done) {
      await f.close();
      if(plan.mode==='quick') clean(f);
    }
  }
}

module.exports={exercise};
