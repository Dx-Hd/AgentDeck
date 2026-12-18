'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');

async function loadView() {
  const mod=await import('../ui/run-status-view.mjs');
  return mod.runStatusView;
}

async function loadTimingHelpers() {
  return import('../ui/run-status-view.mjs');
}

test('看板与状态栏按最新回执逐项判定，选填测试失败不阻断，必需项缺证不能被其他通过覆盖',async()=>{
  const runStatusView=await loadView();
  const {getTaskBoard}=require('../core/task-board.cjs');
  const {finalDeliveryView}=require('../core/final-delivery-view.cjs');
  const run={id:'run',state:'completed',finishedAt:10,steps:[{id:'answer',state:'completed',output:'已完成'}],
    acceptance:{version:1,items:[
      {id:'manual',text:'核对',kind:'manual',required:true},
      {id:'extra',text:'额外测试',kind:'test',scriptId:'npm:test',required:false},
    ]},verifications:[{id:'optional',kind:'test',scriptId:'npm:test',state:'failed'}],
    deliveryChecks:[{checkedAt:11,state:'passed',items:[
      {id:'extra',state:'failed',verificationId:'optional'},{id:'manual',state:'passed',manualNote:'已复核'},
    ]}]};
  const thread={id:'thread',runs:[run]};
  const completed=()=>getTaskBoard([thread],{view:'completed'});
  assert.equal(getTaskBoard([thread]).length,0);
  assert.equal(completed()[0].detail,runStatusView(thread).receiptLabel);
  assert.equal(runStatusView(thread).stageTone,'success');
  assert.equal(finalDeliveryView(run).saveableReply.id,'answer');
  run.verifications.push({id:'other',kind:'test',workbenchTest:true,exitCode:0,state:'passed'});
  for(const [state,itemState,label,tone] of [
    ['unverified','unverified','未验证','warning'],['failed','failed','失败','danger'],['passed',null,'未验证','warning'],
  ]) {
    run.state=state==='passed'?'completed':'failed';
    run.deliveryChecks.push({state,checkedAt:12,items:itemState?[{id:'manual',state:itemState}]:[]});
    const [row]=getTaskBoard([thread]);
    const view=runStatusView(thread);
    assert.equal(row.panel,'delivery');
    assert.ok(row.detail.includes(label));
    assert.ok(view.stageLabel.includes(row.detail));
    assert.equal(view.stageTone,tone);
    assert.ok(view.receiptLabel.includes(label));
    assert.equal(view.verificationTarget.recordId,undefined);
    assert.equal(completed().length,0);
    assert.equal(finalDeliveryView(run).saveableReply,undefined);
  }
});

test('empty threads and switched projects do not show a run status bar',async()=>{
  const runStatusView=await loadView();
  assert.equal(runStatusView(null),null);
  assert.equal(runStatusView({id:'t1',project:'C:/proj/a',runs:[]}),null);
  assert.equal(runStatusView(
    {id:'t1',project:'C:/proj/a',runs:[{id:'r1',state:'completed',steps:[{id:'s1',state:'completed'}]}]},
    {expectedProject:'C:/proj/b'},
  ),null);
});

test('shows active stage, bound receipt, and confirmed model only when reported',async()=>{
  const runStatusView=await loadView();
  const base={id:'t1',project:'C:/proj/a'};

  const planning=runStatusView({
    ...base,
    runs:[{id:'r1',state:'running',steps:[{id:'s1',kind:'plan',roleName:'架构师',state:'running',startedAt:100,requestedProfile:{model:'default-x'}}]}],
  });
  assert.equal(planning.stageLabel,'正在规划');
  assert.equal(planning.isLive,true);
  assert.equal(planning.actualModel,'');
  assert.equal(planning.receiptLabel,'暂无回执');
  assert.deepEqual(planning.inspectTarget,{runId:'r1',stepId:'s1'});

  const developing=runStatusView({
    ...base,
    runs:[{id:'r2',state:'running',steps:[
      {id:'s1',kind:'plan',roleName:'架构师',state:'completed',startedAt:100},
      {id:'s2',kind:'work',roleName:'开发工程师',state:'running',startedAt:200,confirmedModel:'gpt-5.4'},
    ]}],
  });
  assert.equal(developing.stageLabel,'正在开发');
  assert.equal(developing.completedSteps,1);
  assert.equal(developing.totalSteps,2);
  assert.equal(developing.actualModel,'gpt-5.4');
  assert.deepEqual(developing.inspectTarget,{runId:'r2',stepId:'s2'});

  const verifying=runStatusView({
    ...base,
    runs:[{
      id:'r3',state:'running',
      steps:[{id:'s1',kind:'work',roleName:'开发工程师',state:'completed',startedAt:100},{id:'s2',kind:'review',roleName:'审查员',state:'queued'}],
      verifications:[{id:'v1',kind:'test',state:'running',startedAt:250}],
    }],
  });
  assert.equal(verifying.stageLabel,'正在项目验证');
  assert.equal(verifying.receiptLabel,'验证中');
  assert.deepEqual(verifying.verificationTarget,{runId:'r3',recordId:'v1'});

  const reviewing=runStatusView({
    ...base,
    runs:[{
      id:'r4',state:'running',
      steps:[
        {id:'s1',kind:'work',roleName:'开发工程师',state:'completed',startedAt:100},
        {id:'s2',kind:'review',roleName:'审查员',state:'running',startedAt:300,preReviewVerificationId:'v1'},
      ],
      verifications:[{id:'v1',kind:'test',workbenchTest:true,state:'passed',exitCode:0,preReview:{},startedAt:200,finishedAt:290}],
    }],
  });
  assert.equal(reviewing.stageLabel,'正在审查');
  assert.equal(reviewing.receiptLabel,'已通过');
  assert.equal(reviewing.receiptTone,'success');
  assert.deepEqual(reviewing.verificationTarget,{runId:'r4',recordId:'v1'});
});

test('multi-round, cancelled, and failed states never leak historical passes',async()=>{
  const runStatusView=await loadView();
  const multiRound={
    id:'t2',project:'C:/proj/a',
    runs:[
      {
        id:'old-run',state:'completed',
        steps:[{id:'old-s1',kind:'work',state:'completed',startedAt:100}],
        verifications:[{id:'old-v1',kind:'test',workbenchTest:true,state:'passed',exitCode:0}],
      },
      {
        id:'new-run',state:'running',
        steps:[{id:'new-s1',kind:'work',roleName:'开发工程师',state:'running',startedAt:200}],
        verifications:[],
      },
    ],
  };
  const newView=runStatusView(multiRound);
  assert.equal(newView.runId,'new-run');
  assert.equal(newView.receiptLabel,'暂无回执');
  assert.equal(newView.hasReceipt,false);
  assert.deepEqual(newView.verificationTarget,{runId:'new-run',recordId:undefined});

  const cancelledView=runStatusView({
    id:'t3',project:'C:/proj/a',
    runs:[{
      id:'r-stop',state:'cancelled',
      steps:[{id:'s1',kind:'work',roleName:'开发工程师',state:'cancelled'}],
      verifications:[
        {id:'v-earlier',kind:'test',workbenchTest:true,state:'passed',exitCode:0},
        {id:'v-stop',kind:'test',state:'cancelled'},
      ],
    }],
  });
  assert.equal(cancelledView.stageLabel,'已停止');
  assert.equal(cancelledView.stageTone,'warning');
  assert.equal(cancelledView.receiptLabel,'已停止');
  assert.deepEqual(cancelledView.verificationTarget,{runId:'r-stop',recordId:'v-stop'});
  const stoppedBetweenSteps=runStatusView({
    runs:[{id:'r-stop-after-pass',state:'cancelled',steps:[],
      verifications:[{id:'v-earlier',kind:'test',workbenchTest:true,state:'passed',exitCode:0}]}],
  });
  assert.equal(stoppedBetweenSteps.receiptLabel,'暂无回执');
  assert.equal(stoppedBetweenSteps.verificationTarget.recordId,undefined);

  const reviewFailedView=runStatusView({
    id:'t4',project:'C:/proj/a',
    runs:[{
      id:'r-fail',state:'failed',
      steps:[
        {id:'s1',kind:'work',roleName:'开发工程师',state:'completed',startedAt:100},
        {id:'s2',kind:'review',roleName:'审查员',state:'failed',verdict:'unverified',preReviewVerificationId:'v-pre',startedAt:200},
      ],
      verifications:[{id:'v-pre',kind:'test',workbenchTest:true,state:'passed',exitCode:0,preReview:{}}],
    }],
  });
  assert.equal(reviewFailedView.stageLabel,'待处理 · 审查待复核');
  assert.equal(reviewFailedView.stageTone,'danger');
  assert.equal(reviewFailedView.receiptLabel,'已通过');
  assert.deepEqual(reviewFailedView.inspectTarget,{runId:'r-fail',stepId:'s2'});
});

test('completed named runs distinguish pending adoption, conflicts and actual adoption',async()=>{
  const view=await loadView();
  const run={id:'latest',state:'completed',steps:[{id:'dev',state:'completed',access:'write'}]};
  const thread={runs:[run]};
  for(const [state,label,tone] of [
    ['ready',/待采纳/,'warning'],['conflict',/采纳冲突/,'danger'],['adopted',/已采纳/,'success'],
  ]) {
    run.namedDraft={state};
    const status=view(thread);
    assert.match(status.stageLabel,label);
    assert.equal(status.stageTone,tone);
    assert.equal(status.isLive,false);
  }
  run.namedDraft={state:'ready'};
  run.verifications=[{id:'test',kind:'test',scriptId:'test',state:'failed'}];
  assert.match(view(thread).stageLabel,/验证未通过/);
  run.verifications[0].state='running';
  assert.equal(view(thread).stageLabel,'正在项目验证');
});

test('pending failures take priority while an unrelated success leaves the current review receipt selected',async()=>{
  const runStatusView=await loadView();
  const thread={
    id:'t5',project:'C:/proj/a',
    runs:[{
      id:'r-override',state:'completed',
      steps:[
        {id:'s1',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:100,finishedAt:150},
        {id:'s2',kind:'review',access:'read',roleName:'审查员',state:'completed',verdict:'pass',preReviewVerificationId:'v1',startedAt:200,finishedAt:250},
      ],
      verifications:[
        {id:'v1',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,preReview:{lastWriteAt:150},startedAt:160,finishedAt:190},
        {id:'v2',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'failed',exitCode:1,startedAt:260,finishedAt:280},
      ],
    }],
  };
  const records=thread.runs[0].verifications;
  for(const [state,label,tone] of [['failed','未通过','danger'],['interrupted','已中断','warning']]) {
    records[1].state=state;
    const view=runStatusView(thread);
    assert.equal(view.stageLabel,'待处理 · 验证未通过');
    assert.equal(view.stageTone,'danger');
    assert.equal(view.receiptLabel,label);
    assert.equal(view.receiptTone,tone);
    assert.deepEqual(view.verificationTarget,{runId:'r-override',recordId:'v2'});
  }
  Object.assign(records[1],{state:'passed',exitCode:0,scriptId:'npm:test:unit'});
  const view=runStatusView(thread);
  assert.equal(view.receiptLabel,'已通过');
  assert.deepEqual(view.verificationTarget,{runId:'r-override',recordId:'v1'});
});

test('stale pre-review receipt after rework and non-workbench passed test are never marked passed',async()=>{
  const runStatusView=await loadView();
  const reworkQueued=runStatusView({
    id:'t6',project:'C:/proj/a',
    runs:[{
      id:'r-339',state:'running',
      steps:[
        {id:'dev1',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:100,finishedAt:120,confirmedModel:'gpt-5.4'},
        {id:'rev1',kind:'review',access:'read',roleName:'审查员',state:'completed',verdict:'fail',preReviewVerificationId:'129ac1c6-3321-44a5-a576-63d771dcbf88',startedAt:150,finishedAt:170,confirmedModel:'gpt-5.4'},
        {id:'dev2',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:180,finishedAt:210,confirmedModel:'gpt-5.4'},
        {id:'rev2',kind:'review',access:'read',roleName:'审查员',state:'queued',startedAt:150,confirmedModel:'should-not-show'},
      ],
      verifications:[
        {id:'129ac1c6-3321-44a5-a576-63d771dcbf88',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,preReview:{lastWriteAt:120},startedAt:125,finishedAt:140},
      ],
    }],
  });
  assert.equal(reworkQueued.stageLabel,'等待审查');
  assert.equal(reworkQueued.stageTone,'warning');
  assert.deepEqual(reworkQueued.inspectTarget,{runId:'r-339',stepId:'rev2'});
  assert.equal(reworkQueued.actualModel,'');
  assert.equal(reworkQueued.receiptLabel,'暂无回执');
  assert.equal(reworkQueued.receiptTone,'neutral');
  assert.equal(reworkQueued.hasReceipt,false);

  const completedWithLatest=runStatusView({
    id:'t6',project:'C:/proj/a',
    runs:[{
      id:'r-339',state:'completed',
      steps:[
        {id:'dev1',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:100,finishedAt:120},
        {id:'rev1',kind:'review',access:'read',roleName:'审查员',state:'completed',verdict:'fail',preReviewVerificationId:'129ac1c6-3321-44a5-a576-63d771dcbf88',startedAt:150,finishedAt:170},
        {id:'dev2',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:180,finishedAt:210},
        {id:'rev2',kind:'review',access:'read',roleName:'审查员',state:'completed',verdict:'pass',repairOfStepId:'rev1',preReviewVerificationId:'new-passed-v2',startedAt:250,finishedAt:280,confirmedModel:'gpt-5.4'},
      ],
      verifications:[
        {id:'129ac1c6-3321-44a5-a576-63d771dcbf88',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,preReview:{lastWriteAt:120},startedAt:125,finishedAt:140},
        {id:'new-passed-v2',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,preReview:{lastWriteAt:210},startedAt:215,finishedAt:240},
      ],
    }],
  });
  assert.equal(completedWithLatest.stageLabel,'本轮已完成');
  assert.equal(completedWithLatest.receiptLabel,'已通过');
  assert.equal(completedWithLatest.receiptTone,'success');
  assert.deepEqual(completedWithLatest.verificationTarget,{runId:'r-339',recordId:'new-passed-v2'});

  const legacyNonWorkbench=runStatusView({
    id:'t7',project:'C:/proj/a',
    runs:[{
      id:'r-legacy',state:'completed',
      steps:[{id:'s1',kind:'work',state:'completed',startedAt:100,finishedAt:120}],
      verifications:[{id:'v-legacy',kind:'test',workbenchTest:false,state:'passed',exitCode:0,startedAt:130,finishedAt:140}],
    }],
  });
  assert.equal(legacyNonWorkbench.receiptLabel,'状态待确认');
  assert.equal(legacyNonWorkbench.receiptTone,'warning');
});

test('timing view reports completed round-344 durations without summing phases',async()=>{
  const {runStatusView}=await loadTimingHelpers();
  const base=1_700_000_000_000;
  const view=runStatusView({
    id:'t-344',project:'C:/proj/a',
    runs:[{
      id:'r-344',state:'completed',
      createdAt:base,startedAt:base,finishedAt:base+621132,
      steps:[
        {id:'s-plan',kind:'plan',access:'read',roleName:'架构师',state:'completed',startedAt:base+100,finishedAt:base+100+46857},
        {id:'s-dev',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:base+47000,finishedAt:base+47000+171911},
        {id:'s-rev',kind:'review',access:'read',roleName:'审查员',state:'completed',verdict:'pass',preReviewVerificationId:'v-344',startedAt:base+326100,finishedAt:base+326100+127936},
        {id:'s-sum',kind:'summary',access:'read',roleName:'架构师',state:'completed',startedAt:base+454200,finishedAt:base+454200+166705},
      ],
      verifications:[
        {id:'v-344',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,preReview:{},startedAt:base+219000,finishedAt:base+219000+107066},
      ],
    }],
  });
  assert.equal(view.timing.total.status,'completed');
  assert.equal(view.timing.total.durationMs,621132);
  assert.equal(view.timing.total.label,'10 分 21 秒');
  assert.deepEqual(
    view.timing.entries.map(item=>[item.phaseLabel,item.durationMs,item.parallel]),
    [
      ['规划',46857,false],
      ['开发',171911,false],
      ['工作台验证',107066,false],
      ['只读审查',127936,false],
      ['汇总',166705,false],
    ],
  );
  assert.equal(view.timing.entries[0].label,'46.9 秒');
});

test('timing view handles running, queued, parallel, missing timestamps, and reused receipts',async()=>{
  const {runStatusView,runTimingView}=await loadTimingHelpers();
  const base=1_700_000_000_000;

  const liveView=runStatusView({
    id:'t-live',project:'C:/proj/a',
    runs:[{
      id:'r-live',state:'running',startedAt:base,
      steps:[
        {id:'s1',kind:'plan',access:'read',roleName:'架构师',state:'completed',startedAt:base,finishedAt:base+5000},
        {id:'s2',kind:'work',access:'write',roleName:'开发工程师',state:'running',startedAt:base+6000},
        {id:'s3',kind:'review',access:'read',roleName:'审查员',state:'queued'},
      ],
      verifications:[
        {id:'v1',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'running',startedAt:base+8000},
      ],
    }],
  },{now:base+15000});

  assert.equal(liveView.timing.hasLive,true);
  assert.equal(liveView.timing.total.status,'running');
  assert.equal(liveView.timing.total.durationMs,15000);
  assert.equal(liveView.timing.total.finishedAt,null);

  const byId=Object.fromEntries(liveView.timing.entries.map(entry=>[entry.stepId || entry.verificationId,entry]));
  assert.equal(byId.s1.status,'completed');
  assert.equal(byId.s1.durationMs,5000);
  assert.equal(byId.s2.status,'running');
  assert.equal(byId.s2.durationMs,9000);
  assert.equal(byId.s2.label,'已用 9 秒');
  assert.equal(byId.s2.parallel,true);
  assert.equal(byId.v1.status,'running');
  assert.equal(byId.v1.durationMs,7000);
  assert.equal(byId.v1.parallel,true);
  assert.equal(byId.s3.status,'not-started');
  assert.equal(byId.s3.label,'未开始');

  const reusedAndMissing=runTimingView({
    id:'r-reuse',state:'completed',createdAt:base,
    steps:[
      {id:'dev1',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:base+100},
      {
        id:'rev1',kind:'review',access:'read',roleName:'审查员',state:'completed',verdict:'pass',
        preReviewVerificationId:'v-shared',startedAt:base+2000,finishedAt:base+4500,attempt:2,
        attemptHistory:[
          {attempt:1,state:'failed',verdict:'unverified',preReviewVerificationId:'v-shared',startedAt:base+1000,finishedAt:base+1400},
        ],
      },
      {id:'fix1',kind:'work',access:'write',roleName:'开发工程师',state:'completed',repairOfStepId:'rev1',startedAt:base+5000,finishedAt:base+6500},
    ],
    verifications:[
      {id:'v-shared',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,preReview:{},startedAt:base+500,finishedAt:base+900},
    ],
  });

  assert.equal(reusedAndMissing.total.status,'missing');
  assert.equal(reusedAndMissing.total.label,'暂无耗时');
  const sharedVerifs=reusedAndMissing.entries.filter(entry=>entry.verificationId==='v-shared');
  assert.equal(sharedVerifs.length,1);
  assert.equal(sharedVerifs[0].reuseCount,2);
  assert.equal(sharedVerifs[0].reused,true);
  assert.equal(sharedVerifs[0].durationMs,400);

  const missingDev=reusedAndMissing.entries.find(entry=>entry.stepId==='dev1');
  assert.equal(missingDev.status,'missing');
  assert.equal(missingDev.label,'暂无耗时');

  const repairDev=reusedAndMissing.entries.find(entry=>entry.stepId==='fix1');
  assert.equal(repairDev.isRepair,true);
  assert.equal(repairDev.durationMs,1500);
});

test('timing view freezes ended runs with stale running steps and isolates createdAt fallback to total',async()=>{
  const {runTimingView}=await loadTimingHelpers();
  const base=1_700_000_000_000;

  const endedWithStaleRunning=runTimingView({
    id:'r-ended-stale',state:'failed',createdAt:base,finishedAt:base+10000,
    steps:[
      {id:'written',kind:'work',access:'write',roleName:'开发工程师',state:'completed',startedAt:base+1000,finishedAt:base+4000},
      {id:'s1',kind:'work',access:'write',roleName:'开发工程师',state:'running',startedAt:base+2000},
    ],
    verifications:[
      {id:'v1',kind:'test',workbenchTest:true,state:'running',startedAt:base+3000},
      {id:'historical',kind:'test',workbenchTest:false,state:'passed',startedAt:base+6000,finishedAt:base+6100},
    ],
  },{now:base+99000});

  assert.equal(endedWithStaleRunning.hasLive,false);
  assert.equal(endedWithStaleRunning.total.status,'completed');
  assert.equal(endedWithStaleRunning.total.durationMs,10000);
  assert.equal(endedWithStaleRunning.total.isElapsedFromCreated,true);

  const staleStep=endedWithStaleRunning.entries.find(entry=>entry.stepId==='s1');
  assert.equal(staleStep.status,'missing');
  assert.equal(staleStep.label,'暂无耗时');
  assert.equal(staleStep.finishedAt,null);
  assert.equal(staleStep.parallel,false);

  const staleVerif=endedWithStaleRunning.entries.find(entry=>entry.verificationId==='v1');
  assert.equal(staleVerif.status,'missing');
  assert.equal(staleVerif.label,'暂无耗时');
  assert.equal(staleVerif.parallel,false);
  assert.equal(endedWithStaleRunning.entries.find(entry=>entry.stepId==='written').parallel,false);
  assert.equal(endedWithStaleRunning.entries.find(entry=>entry.verificationId==='historical').phaseLabel,'验证记录');
  assert.equal(staleVerif.finishedAt,null);
});
