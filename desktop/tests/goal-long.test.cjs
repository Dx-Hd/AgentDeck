'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {readFile,writeFile}=require('node:fs/promises');
const path=require('node:path');
const {normalizeGoal,goalMarkdown}=require('../core/workflow-goal.cjs');
const plan=require('../core/goal-plan.cjs');
const {workspace,until,proposal,review,config,acceptance,file,check,manual,benchmark}=require('./fixtures/long-goal.cjs');

const more={...file,id:'copy',text:'最终原文',contains:'成'};
const limitSource={kind:'automation',trigger:'schedule',occurrence:'at:1',id:'nightly-rule',name:'夜间目标'};
const testBody=ms=>"const test=require('node:test');const fs=require('node:fs');"+
  "test('真实交付检查',async()=>{const title=fs.readFileSync('title.txt','utf8');"+
  "await require('node:timers/promises').setTimeout(title==='待办'?"+ms+":10);});";

test('extended limits require a version, a bound test, a future stop and a bounded plan',async t=>{
  const input=config();
  for(const bad of [{version:3},{version:undefined},{durationMinutes:0},{durationMinutes:10081},
    {parallelism:0},{parallelism:5},{maxActions:401},{maxRounds:21},{maxReworks:6},{decompose:1},
    {performance:benchmark},{deadline:Date.now()-1},{decompose:'yes'},{maxCost:NaN},
    {performance:{...benchmark,samples:4},acceptance:acceptance(check)},
    {performance:{...benchmark,minImprovementPercent:-1},acceptance:acceptance(check)},
    {performance:{...benchmark,minImprovementPercent:100},acceptance:acceptance(check)},
    {performance:{...benchmark,command:'node anything'},acceptance:acceptance(check)}])
    assert.throws(()=>normalizeGoal({...input,...bad}),undefined,JSON.stringify(bad));
  const normalized=normalizeGoal({...input,maxActions:400,maxRounds:20,maxReworks:5,durationMinutes:10080});
  assert.equal(normalized.maxActions,400);
  assert.equal(plan.endsAt({goal:{config:normalized},createdAt:Date.now()}),input.deadline);
  const f=await workspace(t);
  f.engine.goalTrial=false;
  await assert.rejects(f.start(),/隔离验收/);
  f.engine.goalTrial=true;
  f.workflow.text+=' 禁止二次委派。';
  await assert.rejects(f.start({decompose:true}),/限制委派/);
  assert.deepEqual(f.calls,[]);
});

test('bounded parallel planning waits for both deliverables and serializes editing, verification and review',async t=>{
  const f=await workspace(t);
  const held=Promise.withResolvers();
  let concurrent=0,peak=0;
  f.bound=()=>0.25;
  f.engine.adapters.goalChargeBound=f.bound;
  f.handler=async(kind,input)=>{
    if(kind==='analysis') {
      assert.match(input.prompt,/规划并核对/);
      peak=Math.max(peak,++concurrent);
      await held.promise;
      concurrent--;
      return {text:'核对项已规划'+f.calls.length};
    }
    assert.equal(concurrent,0);
    if(kind==='write') assert.match(input.prompt,/核对项已规划/);
    return kind==='write'?proposal():review();
  };
  await f.start({decompose:true,maxCost:1,acceptance:acceptance(file,check)});
  try {
    await until(()=>concurrent===2 || f.run().state==='interrupted','并行只读分析');
    assert.equal(concurrent,2,f.run().error);
    assert.equal(f.run().goal.actions.length,2);
    assert.equal(f.run().goal.spent,0.5);
    assert.equal(f.engine.threadDetail(f.ids.threadId).runs[0].goal.tasks.filter(step=>step.state==='running').length,2);
    assert.equal(await f.read(),'待办');
  } finally {held.resolve();}
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(peak,2);
  assert.deepEqual(f.calls,['analysis','analysis','write','review']);
  assert.deepEqual(run.goal.actions.map(row=>row.kind),['plan','plan','work','verify','review']);
  assert.deepEqual(run.goal.actions.map(row=>row.costBound),[0.25,0.25,0.25,undefined,0.25]);
  assert.equal(run.goal.spent,1);
  assert.equal(run.goal.remaining,27);
  assert.equal(f.report().checks[0].exitCode,0);
  assert.equal(f.report().tasks[2].dependsOn.length,2);
  assert.equal(f.report().changes.length,1);
  assert.equal(f.report().changes[0].action,'modified');
  assert.match(f.report().changes[0].after,/^[\da-f]{64}$/);
  assert.equal(await f.read(),'待办');
  await f.reopen();
  const output=goalMarkdown(f.thread(),f.run());
  assert.match(output,/待处理/);
  assert.match(output,/SHA-256/);
  assert.match(output,/进程退出码 0/);
  assert.ok(output.includes(f.report().checks[0].id));
  await f.change('adopt');
  assert.equal(await f.read(),'完成');
  assert.equal(f.report().canAdopt,false);
  assert.equal(f.report().todo.length,0);
  await assert.rejects(f.change('adopt'),/已采纳/);
});

test('parallel cost reserve and output cancellation cannot overspend or apply a late response',async t=>{
  const f=await workspace(t);
  f.engine.adapters.goalChargeBound=()=>0.6;
  f.handler=async(kind,input)=>{
    assert.equal(kind,'analysis');
    await until(()=>input.signal.aborted,'另一项费用超限后中止');
    await delay(15);
    return {text:'不应被接收的迟到答复'};
  };
  await f.start({decompose:true,maxCost:1,acceptance:acceptance(file,more)});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/费用/);
  assert.equal(f.calls.length,1);
  assert.equal(run.goal.spent,0.6);
  assert.equal(run.goal.actions.filter(row=>row.dispatchedAt).length,1);
  assert.ok(run.goal.actions.every(row=>row.state!=='running'));
  assert.ok(run.steps.every(step=>!step.output.includes('迟到答复')));
  assert.equal(await f.read(),f.initial);
  assert.equal(f.engine.stepControls.size,0);
});

test('all in-flight actions are interrupted on reopen and cannot be issued again on an uncertain outcome',async t=>{
  const f=await workspace(t);
  const hold=Promise.withResolvers();
  f.handler=async()=>{await hold.promise;return {text:'规划'};};
  await f.start({decompose:true,acceptance:acceptance(file,more)});
  let checkpoint;
  try {
    await until(()=>f.calls.length===2 || f.run().state==='interrupted','并发请求');
    assert.equal(f.calls.length,2,f.run().error);
    checkpoint=f.store.readArchivedThread(f.ids.threadId);
    assert.equal(checkpoint.runs[0].goal.actions.filter(row=>row.dispatchedAt).length,2);
    await f.change('pause');
  } finally {hold.resolve();}
  await f.settle();
  await f.reopen(checkpoint);
  const report=f.report();
  assert.equal(report.state,'paused');
  assert.deepEqual(report.actions.map(item=>item.state),['interrupted','interrupted']);
  assert.match(report.reason,/不自动重发/);
  assert.equal(report.canResume,false);
  await assert.rejects(f.change('resume'));
  assert.deepEqual(f.calls,['analysis','analysis']);
});

test('the earlier wall limit covers queue time; graph or budget changes cannot start an extra job',async t=>{
  for(const mode of ['clock','budget','cycle']) await t.test(mode,async t=>{
    const f=await workspace(t);
    const start=Date.now();
    if(mode==='clock') t.mock.timers.enable({apis:['Date'],now:start});
    f.engine.setProjectBusy(f,true);
    await f.start({durationMinutes:1});
    const run=f.run();
    assert.equal(plan.endsAt(run),run.createdAt+60000);
    if(mode==='clock') t.mock.timers.setTime(start+61000);
    if(mode==='budget') run.goal.remaining++;
    if(mode==='cycle') run.steps[0].dependsOn=[run.steps[0].id];
    f.engine.setProjectBusy(f,false);
    f.engine.pump();
    await f.settle();
    assert.equal(run.goal.state,'paused');
    assert.match(run.error,mode==='clock'?/截止/:/变化/);
    assert.deepEqual(f.calls,[]);
    assert.equal(await f.read(),f.initial);
  });
});

test('repairs are counted per failed item and repeated output across non-consecutive rounds pauses the plan',async t=>{
  const f=await workspace(t);
  let index=0;
  f.handler=async kind=>kind==='review'?review():proposal(['甲','乙','甲','完成'][index++]);
  await f.start({maxReworks:4});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused',run.error);
  assert.match(run.error,/此前失败|重复返工/);
  assert.equal(run.goal.round,3);
  assert.equal(run.goal.repairs.answer,2);
  assert.equal(index,3);
  assert.equal(run.goal.actions.length,6);
  assert.ok(run.steps.filter(step=>step.goalRepair).every(step=>step.goalPaths.join()==='title.txt'));
  assert.equal(await f.read(),f.initial);
});

test('only the failed file is writable by a targeted repair and a valid result cannot widen it',async t=>{
  const f=await workspace(t);
  const other={...more,path:'other.txt',contains:'保留'};
  await writeFile(path.join(f.project,'other.txt'),'原始');
  f.handler=async kind=>{
    if(kind==='review') return review();
    if(f.calls.length===1) return {text:JSON.stringify({summary:'写入两份交付',edits:[{path:'other.txt',content:'保留'},
      {path:'title.txt',content:'未通过'}]})};
    return proposal('错误覆盖','other.txt');
  };
  await f.start({allowedPaths:['title.txt','other.txt'],acceptance:acceptance(file,other)});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/返工超出/);
  assert.deepEqual(run.steps.find(item=>item.goalRepair).goalTargets,['answer']);
  assert.equal(await readFile(path.join(run.goal.directory,'other.txt'),'utf8'),'保留');
  assert.equal(await readFile(path.join(f.project,'other.txt'),'utf8'),'原始');
});

test('a missing manual proof never creates a repair and an expired wait cannot resume',async t=>{
  const f=await workspace(t);
  await f.start({durationMinutes:2,acceptance:acceptance(file,manual)});
  const run=await f.settle();
  assert.equal(f.report().canConfirm,true);
  assert.equal(run.goal.repairs.user,undefined);
  t.mock.timers.enable({apis:['Date'],now:run.createdAt+121000});
  assert.equal(f.report().canResume,false);
  await assert.rejects(f.change('resume'),/截止/);
  await assert.rejects(f.change('confirm',{manual:{itemId:manual.id,state:'passed',note:'到期'}}),/截止/);
  assert.deepEqual(f.calls,['write']);
});

test('a real protected test creates a baseline then a post-edit series; altered timing blocks adoption',async t=>{
  const f=await workspace(t,{testBody:testBody(600)});
  await f.start({maxActions:10,acceptance:acceptance(file,check),performance:benchmark});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  const report=f.report();
  assert.equal(report.performance.state,'passed',report.performance.detail);
  assert.equal(report.performance.before.times.length,3);
  assert.equal(report.performance.after.times.length,3);
  assert.equal(report.performance.after.key,report.performance.before.key);
  const {taskDetails}=require('../core/device-mobile.cjs');
  const mobile=taskDetails(run).report;
  assert.deepEqual(mobile.performance,{state:'passed',samples:3,baseline:report.performance.before.medianMs,
    current:report.performance.after.medianMs});
  assert.equal(mobile.deadline,report.endsAt);
  assert.ok(!JSON.stringify(mobile).includes(report.performance.scriptId));
  assert.ok(report.performance.improvement>=5);
  assert.equal(run.verifications.length,8);
  assert.equal(report.checks.filter(row=>row.round===0).length,4);
  assert.equal(report.remaining,0);
  assert.equal(report.canAdopt,true);
  assert.equal(await f.read(),f.initial);
  assert.match(goalMarkdown(f.thread(),run),/性能测试[\s\S]*P95/);
  t.diagnostic(JSON.stringify({before:report.performance.before.times,after:report.performance.after.times,percent:report.performance.improvement}));
  await f.reopen();
  assert.equal(f.report().canAdopt,true);
  f.run().verifications[0].goalSample.elapsedMs+=20;
  assert.deepEqual(taskDetails(f.run()).report.performance,{state:'unverified'});
  assert.equal(f.report().canAdopt,false);
  await assert.rejects(f.change('adopt'));
  assert.equal(await f.read(),f.initial);
});

test('performance threshold failure, insufficient baseline allowance and no valid test cannot be called passes',async t=>{
  for(const scenario of ['threshold','budget','empty']) await t.test(scenario,async t=>{
    const f=await workspace(t,{testBody:scenario==='empty'?'// no tests':testBody(30)});
    await f.start({maxActions:scenario==='budget'?2:15,maxReworks:0,acceptance:acceptance(file,check),
      performance:{...benchmark,minImprovementPercent:99.999}});
    const run=await f.settle();
    assert.equal(run.goal.state,'paused',run.error);
    assert.equal(f.report().canAdopt,false);
    if(scenario==='threshold') {
      assert.equal(run.deliveryChecks.at(-1).state,'failed');
      assert.equal(f.report().performance.state,'failed');
      assert.match(run.error,/返工次数/);
    } else {
      assert.deepEqual(f.calls,[]);
      assert.match(run.error,scenario==='budget'?/动作预算/:/基线|用例/);
    }
    assert.equal(await f.read(),f.initial);
  });
});

for(const [name,suffix] of [['没有实际用例',''],['含 TODO',"test('checked',()=>{});test.todo('not ready');"],
  ['含跳过',"test('checked',()=>{});test.skip('missing',()=>{});"]]) test('普通验收不接纳退出码为 0 但'+name+'的测试',async t=>{
  const f=await workspace(t,{testBody:"const test=require('node:test');"+suffix});
  await f.start({acceptance:acceptance(file,check)});
  const run=await f.settle();
  assert.equal(run.verifications[0].exitCode,0);
  assert.equal(run.goal.state,'paused');
  assert.equal(run.verifications[0].state,'unverified');
  assert.equal(f.report().items.find(item=>item.id===check.id).state,'unverified');
  assert.equal(f.report().canAdopt,false);
  assert.ok(!run.goal.actions.some(item=>item.kind==='review' || item.kind==='rework'));
  await f.reopen();
  assert.equal(f.report().canAdopt,false);
  assert.equal(await f.read(),f.initial);
});

test('重开后必须复核原始测试用例回执，旧的通过状态不能授权采纳',async t=>{
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,check)});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(f.report().canAdopt,true);
  const saved=f.store.readArchivedThread(f.ids.threadId);
  await f.reopen(saved);
  assert.equal(f.report().canAdopt,true);
  const discrepancies=[];
  for(const [name,change] of [
    ['跳过',record=>record.nodeTest.skipped=1],
    ['缺少用例',record=>record.nodeTest.passed=0],
    ['未结束',record=>record.nodeTest.complete=false],
    ['修改清单',record=>record.nodeTest.manifest='b'.repeat(64)],
    ['缺失整份回执',record=>delete record.nodeTest],
  ]) {
    const altered=structuredClone(saved);
    change(altered.runs[0].verifications[0]);
    await f.reopen(altered);
    const report=f.report(),projected=require('../core/project-evidence-view.cjs').evidenceRun(f.thread(),f.run());
    if(report.canAdopt || report.items.find(item=>item.id===check.id).state!=='unverified' ||
      report.state!=='unverified' || projected.goal.state!=='unverified') discrepancies.push(name);
  }
  const adopted=await f.change('adopt').then(()=>true,()=>false);
  assert.deepEqual({discrepancies,adopted,content:await f.read()},{discrepancies:[],adopted:false,content:f.initial});
});

test('采纳期间测试依据变化需撤回已装入的目标文件，并保留用户可核对的草稿',async t=>{
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,check)});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(f.report().canAdopt,true);
  const files=require('node:fs/promises'),link=files.link;
  let changed=false;
  t.mock.method(files,'link',async(first,last)=>{
    const result=await link(first,last);
    if(!changed && path.resolve(last)===f.filePath) {
      changed=true;
      run.verifications[0].nodeTest.manifest='c'.repeat(64);
    }
    return result;
  });
  await assert.rejects(f.change('adopt'),/验收|回执/);
  assert.equal(changed,true);
  assert.equal(f.report().canAdopt,false);
  assert.equal(await f.read(),f.initial);
  assert.equal(await readFile(path.join(run.goal.directory,'title.txt'),'utf8'),'完成');
});

test('non-manual automation revocation pauses a running analysis and leaves the draft untouched',async t=>{
  const f=await workspace(t);
  let paused=false;
  f.engine.isAutomationPaused=()=>paused;
  f.handler=async()=>{paused=true;return proposal();};
  await f.start({},limitSource);
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/暂停/);
  assert.equal(run.goal.files.length,0);
  assert.equal(await f.read(),f.initial);
});

test('revoking a writer during adoption aborts before commit, including after the staged link is installed',async t=>{
  for(const when of ['before','after']) await t.test(when,async t=>{
    const f=await workspace(t);
    await f.start();
    const run=await f.settle();
    assert.equal(run.goal.state,'passed',run.error);
    let changed=false;
    const revoke=()=>{
      if(changed) return;
      changed=true;
      f.store.setRoleEnabled('developer',false);
    };
    if(when==='before') f.engine.onChange=()=>{if(run.goal.adoptingAt) revoke();};
    else {
      const files=require('node:fs/promises'),link=files.link;
      t.mock.method(files,'link',async(first,last)=>{
        const result=await link(first,last);
        if(path.resolve(last)===f.filePath) revoke();
        return result;
      });
    }
    await assert.rejects(f.change('adopt'),/写入权限/);
    assert.equal(changed,true);
    assert.equal(run.goal.adoptedAt,undefined);
    assert.equal(await f.read(),'待办');
    assert.equal(await readFile(path.join(run.goal.directory,'title.txt'),'utf8'),'完成');
  });
});

test('a provider over its stated price bound stops before any edit and preserves actual cost separately',async t=>{
  const f=await workspace(t);
  f.engine.adapters.goalChargeBound=()=>0.2;
  f.handler=async()=>({...proposal(),confirmedCost:{amount:4,currency:'USD'}});
  await f.start({maxCost:0.5});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/实际费用/);
  assert.deepEqual(f.calls,['write']);
  assert.equal(run.goal.spent,0.2);
  assert.deepEqual(f.report().reportedCosts,[{amount:4,currency:'USD'}]);
  assert.equal(f.report().canResume,false);
  assert.deepEqual(run.goal.files,[]);
  await f.reopen();
  assert.equal(f.report().canAdopt,false);
  assert.match(goalMarkdown(f.thread(),f.run()),/4 USD/);
});

test('a new quota reading under the retained floor blocks the next non-group goal step',async t=>{
  const f=await workspace(t);
  let available=80,reads=[];
  f.engine.readAutomationQuota=async(_signal,floor)=>{
    reads.push([available,floor]);
    return {status:'ready',aboveReserve:available>floor,windows:[{remainingPercent:available}],minimumRemainingPercentText:String(available)};
  };
  f.engine.automationCodexReserve=()=>40;
  f.handler=async()=>{available=1;return proposal();};
  await f.start({},{...limitSource,codexReservePercent:30});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/额度/);
  assert.deepEqual(f.calls,['write']);
  assert.deepEqual(reads.at(-1),[1,40]);
  assert.equal(await f.read(),f.initial);
});

test('a charged and provably unsent action can be explicitly resumed without a second debit',async t=>{
  const f=await workspace(t);
  let checkpoint;
  const resolve=Promise.withResolvers();
  f.engine.onChange=id=>{
    const run=f.store.threads.get(id)?.runs?.at(-1);
    const action=run?.goal?.actions[0];
    if(!checkpoint && action?.state==='running' && !action.dispatchedAt) checkpoint=f.store.readArchivedThread(id);
  };
  f.handler=async()=>{await resolve.promise;return proposal();};
  await f.start({maxActions:2});
  try {
    await until(()=>checkpoint && f.calls.length===1,'已预留但未发送的数据库快照');
    await f.change('pause');
  } finally {resolve.resolve();}
  await f.settle();
  await f.reopen(checkpoint);
  assert.equal(f.report().canResume,true);
  f.calls.length=0;
  f.handler=null;
  const id=f.run().goal.actions[0].id;
  await f.change('resume');
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(run.goal.actions[0].id,id);
  assert.ok(run.goal.actions[0].resumedAt);
  assert.equal(run.goal.actions.length,2);
  assert.equal(run.goal.remaining,0);
  assert.deepEqual(f.calls,['write','review']);
});

test('a late cost or a malformed reply is recorded before cancellation and never permits a second paid call',async t=>{
  for(const scenario of ['cancelled','malformed']) await t.test(scenario,async t=>{
    const f=await workspace(t);
    f.engine.adapters.goalChargeBound=()=>0.2;
    const gate=Promise.withResolvers();
    f.handler=async()=>{
      await gate.promise;
      return {...(scenario==='cancelled'?proposal():{}),confirmedCost:{currency:'USD',amount:4}};
    };
    await f.start({maxCost:0.5});
    try {
      await until(()=>f.calls.length===1 || f.run().state==='interrupted','费用请求');
      if(scenario==='cancelled') await f.change('pause');
    } finally {gate.resolve();}
    const run=await f.settle();
    assert.match(run.error,/实际费用/);
    assert.equal(run.steps[0].confirmedCost.amount,4);
    assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:4}]);
    assert.equal(f.report().canResume,false);
    await assert.rejects(f.change('resume'));
    assert.equal(f.calls.length,1);
  });
});

test('the effective model cannot charge more than the preflight allowance or self-authorize paid use',async t=>{
  for(const scenario of ['price','paid']) await t.test(scenario,async t=>{
    const f=await workspace(t);
    f.engine.adapters.goalChargeBound=role=>role.model==='other'?2:0.5;
    f.engine.adapters.runStep=async input=>{
      input.beforePrompt({...input.role,...(scenario==='price'?{model:'other'}:{paid:true})});
      assert.fail('不应提交');
    };
    await f.start({maxCost:1});
    const run=await f.settle();
    assert.equal(run.goal.state,'paused');
    assert.match(run.error,/费用|付费授权/);
    assert.equal(run.goal.actions.length,1);
    assert.equal(await f.read(),'待办');
  });
});

test('source, assignment and role prompt on a paused goal survive restart as an immutable binding',async t=>{
  for(const mode of ['provider','identity','policy']) await t.test(mode,async t=>{
    const f=await workspace(t);
    f.engine.setProjectBusy(f,true);
    await f.start();
    await f.change('pause');
    f.engine.setProjectBusy(f,false);
    const checkpoint=f.store.readArchivedThread(f.ids.threadId);
    const run=checkpoint.runs[0],step=run.steps[0];
    if(mode==='provider') for(const target of [step,step.role]) Object.assign(target,{provider:'antigravity',model:'alternate'});
    if(mode==='identity') step.role.prompt='换成另一个职责';
    if(mode==='policy') run.source={...limitSource,recoveryPolicy:{maxRetries:2}};
    await f.reopen(checkpoint);
    assert.equal(f.report().canResume,false);
    await assert.rejects(f.change('resume'),/变化|约束/);
    assert.deepEqual(f.calls,[]);
  });
});

test('an edit cannot silently incorporate foreign changes even to a path on the original allow-list',async t=>{
  const f=await workspace(t);
  await writeFile(path.join(f.project,'extra.txt'),'原始');
  let changed=false;
  f.engine.onChange=id=>{
    const goal=f.store.threads.get(id)?.runs[0].goal;
    if(goal?.actions[0]?.applyingAt && !changed) {
      changed=true;
      require('node:fs').writeFileSync(path.join(goal.directory,'extra.txt'),'外来修改');
    }
  };
  await f.start({allowedPaths:['title.txt','extra.txt']});
  const run=await f.settle();
  assert.equal(changed,true);
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/版本已偏移/);
  assert.equal(f.report().canAdopt,false);
  assert.equal(await readFile(path.join(run.goal.directory,'extra.txt'),'utf8'),'外来修改');
  assert.equal(await readFile(path.join(f.project,'extra.txt'),'utf8'),'原始');
  assert.equal(await f.read(),'待办');
});

test('test failures never widen a targeted repair to a file that already passed',async t=>{
  const f=await workspace(t,{testBody:"require('node:test')('检查',()=>{throw new Error('暂时未通过')});"});
  await writeFile(path.join(f.project,'extra.txt'),'原始');
  const other={...more,path:'extra.txt',contains:'保留'};
  f.handler=async kind=>kind==='review'?review():f.calls.length===1?
    {text:JSON.stringify({summary:'保留通过项',edits:[{path:'title.txt',content:'初版'},{path:'extra.txt',content:'保留'}]})}
    :proposal('覆盖','extra.txt');
  await f.start({allowedPaths:['title.txt','extra.txt'],acceptance:acceptance(file,check,other)});
  const run=await f.settle();
  assert.deepEqual(run.goal.rounds[0].failed,['answer','regression']);
  assert.deepEqual(run.steps.find(step=>step.goalRepair).goalPaths,['title.txt']);
  assert.match(run.error,/返工超出/);
  assert.equal(await readFile(path.join(run.goal.directory,'extra.txt'),'utf8'),'保留');
});

test('cancelling while a manual decision is being verified cannot persist the decision',async t=>{
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,manual)});
  const run=await f.settle();
  const proposals=f.engine.proposals;
  const original=proposals.metadata.bind(proposals);
  let inspections=0;
  t.mock.method(proposals,'metadata',async(...args)=>{
    if(++inspections===2) await f.change('cancel');
    return original(...args);
  });
  await assert.rejects(f.change('confirm',{manual:{itemId:'user',state:'passed',note:'确认'}}),/已更新|截止/);
  assert.equal(run.goal.state,'cancelled');
  assert.deepEqual(run.goal.interventions.map(row=>row.action),['cancel']);
  assert.equal(run.deliveryChecks.length,1);
  assert.equal(run.deliveryChecks[0].items[1].state,'unverified');
});
