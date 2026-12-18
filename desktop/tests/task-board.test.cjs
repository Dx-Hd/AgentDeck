'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getTaskBoard}=require('../core/task-board.cjs');
const {finalDeliveryView,readOnlyExecutionNote}=require('../core/final-delivery-view.cjs');

const run=(id,state='completed',extra={})=>({id,state,createdAt:100,steps:[],...extra});
const thread=(id,runs,visualEdits=[])=>({id,title:id,project:`C:/projects/${id}`,runs,visualEdits});
const edit=(id,runId,extra={})=>({id,runId,state:'ready',files:['index.html'],updatedAt:180,...extra});
const byRun=(rows,id)=>rows.find(row=>row.runId===id);

test('the board shows live tasks and operations with lightweight links to their exact project and step',()=>{
  const active=run('live','running',{prompt:'第一行\n第二行',steps:[
    {id:'finished',state:'completed',get output(){throw new Error('do not read transcript');}},
    {id:'current',state:'running',roleName:'开发工程师',startedAt:120},
  ]});
  const old=run('old','completed');
  Object.defineProperty(old,'steps',{get(){throw new Error('do not read unused history');}});
  const pending=run('queue','queued',{steps:[{id:'first',state:'queued',roleName:'审查员'}]});
  const verified=run('test','completed',{verifications:[{state:'running',startedAt:250,get log(){throw new Error('do not read logs');}}]});
  const records=new Map([['app',thread('app',[old,active])],['shop',thread('shop',[pending,verified])]]);
  const rows=getTaskBoard(records.values());
  assert.deepEqual(rows.map(row=>row.runId),['test','live','queue']);
  assert.deepEqual(rows[1],{id:'app/live',threadId:'app',runId:'live',kind:'run',status:'running',project:'C:/projects/app',
    title:'第一行 第二行',updatedAt:120,stepId:'current',detail:'开发工程师',
    runningProgress:{stageLabel:'正在开发',completedSteps:1,totalSteps:2,stageStartedAt:120}});
  assert.equal(rows[0].panel,'verification');
  assert.equal(rows[0].status,'running');
  assert.deepEqual(rows[0].runningProgress,{stageLabel:'正在项目验证',completedSteps:0,totalSteps:0,stageStartedAt:250});
  assert.equal(rows[2].stepId,'first');
  assert.equal(rows[2].status,'queued');
  assert.equal(rows[2].runningProgress,undefined);
});

test('running task rows report stage label, completed steps, and current stage start time across execution phases',()=>{
  const plan=run('plan','running',{steps:[
    {id:'p1',kind:'plan',state:'running',roleName:'架构师',startedAt:110},
    {id:'w1',kind:'work',state:'queued',roleName:'开发工程师'},
  ]});
  const review=run('review','running',{steps:[
    {id:'p1',kind:'plan',state:'completed'},
    {id:'w1',kind:'work',state:'completed'},
    {id:'r1',kind:'review',access:'write',state:'running',roleName:'审查员',startedAt:310},
  ]});
  const readonlyReview=run('readonly-review','running',{steps:[
    {id:'p1',kind:'plan',state:'completed'},
    {id:'w1',kind:'work',state:'completed'},
    {id:'r1',kind:'review',access:'read',state:'running',roleName:'审查员',startedAt:350},
  ]});
  const preReviewTest=run('prereview-test','running',{
    steps:[{id:'w1',kind:'work',state:'completed'},{id:'r1',kind:'review',access:'read',state:'queued'}],
    verifications:[{id:'v1',kind:'test',preReview:true,required:true,scriptId:'npm:test:review',state:'running',startedAt:370}],
  });
  const manualTest=run('manual-test','running',{
    steps:[{id:'w1',kind:'work',state:'completed'}],
    verifications:[{id:'v1',kind:'test',state:'running',startedAt:380}],
  });
  const summary=run('summary','running',{steps:[
    {id:'w1',kind:'work',state:'completed'},
    {id:'s1',kind:'summary',state:'running',roleName:'项目经理',startedAt:410},
  ]});
  const betweenSteps=run('between','running',{steps:[
    {id:'w1',kind:'work',state:'completed'},
    {id:'r1',kind:'review',access:'read',state:'queued',roleName:'审查员'},
  ]});
  const parallelCheck=run('parallel-check','completed',{parallel:{state:'ready',checks:[{id:'c1',phase:'combined',state:'running',startedAt:510}]}});
  const parallelApply=run('parallel-apply','completed',{parallel:{state:'applying'}});
  const visualApply=run('visual-apply','completed',{proposalId:'v1'});
  const rows=getTaskBoard([
    thread('t-plan',[plan]),
    thread('t-review',[review]),
    thread('t-ro-review',[readonlyReview]),
    thread('t-prereview',[preReviewTest]),
    thread('t-manual-test',[manualTest]),
    thread('t-summary',[summary]),
    thread('t-between',[betweenSteps]),
    thread('t-pcheck',[parallelCheck]),
    thread('t-papply',[parallelApply]),
    thread('t-visual',[visualApply],[edit('v1','visual-apply',{applying:true,updatedAt:610})]),
  ]);
  assert.deepEqual(byRun(rows,'plan').runningProgress,{stageLabel:'正在规划',completedSteps:0,totalSteps:2,stageStartedAt:110});
  assert.deepEqual(byRun(rows,'review').runningProgress,{stageLabel:'正在审查',completedSteps:2,totalSteps:3,stageStartedAt:310});
  assert.deepEqual(byRun(rows,'readonly-review').runningProgress,{stageLabel:'正在只读审查',completedSteps:2,totalSteps:3,stageStartedAt:350});
  assert.deepEqual(byRun(rows,'prereview-test').runningProgress,{stageLabel:'正在审查前测试',completedSteps:1,totalSteps:2,stageStartedAt:370});
  assert.deepEqual(byRun(rows,'manual-test').runningProgress,{stageLabel:'正在项目测试',completedSteps:1,totalSteps:1,stageStartedAt:380});
  assert.deepEqual(byRun(rows,'summary').runningProgress,{stageLabel:'正在汇总',completedSteps:1,totalSteps:2,stageStartedAt:410});
  assert.deepEqual(byRun(rows,'between').runningProgress,{stageLabel:'等待只读审查',completedSteps:1,totalSteps:2,stageStartedAt:null});
  assert.deepEqual(byRun(rows,'parallel-check').runningProgress,{stageLabel:'正在验证并行改动',completedSteps:0,totalSteps:0,stageStartedAt:510});
  assert.deepEqual(byRun(rows,'parallel-apply').runningProgress,{stageLabel:'正在采纳并行改动',completedSteps:0,totalSteps:0,stageStartedAt:null});
  assert.deepEqual(byRun(rows,'visual-apply').runningProgress,{stageLabel:'正在采纳网页试改',completedSteps:0,totalSteps:0,stageStartedAt:610});
});

test('unresolved and stale previews need review, while only the latest valid versions can be adopted',()=>{
  const revision=(id,proposalId)=>run(id,'completed',{proposalId});
  const parallel=(id,state,checks=[],conflicts=[])=>run(id,'completed',{parallel:{state,checks,review:{reviewKey:'current',files:['a'],conflicts}}});
  const passed=(reviewKey='current')=>({phase:'combined',state:'passed',reviewKey,finishedAt:200});
  const rows=getTaskBoard([
    thread('site',[
      revision('old-visual','visual-a'),revision('current-visual','visual-a'),revision('other-visual','visual-b'),
      revision('stale-visual','visual-c'),revision('accepted','visual-d'),revision('empty','visual-e'),
    ],[
      edit('visual-a','current-visual'),edit('visual-b','other-visual'),edit('visual-c','stale-visual',{reviewStale:true}),
      edit('visual-d','accepted',{state:'accepted'}),edit('visual-e','empty',{files:[]}),edit('orphan','missing'),
    ]),
    thread('code',[
      parallel('adopt','validated',[passed()]),parallel('stale','validated',[passed('old-key')]),parallel('waiting','ready'),
      parallel('conflict','conflicts',[],[{file:'a'}]),parallel('done','applied',[passed()]),parallel('abandoned','discarded'),
    ]),
  ]);
  const adopted=rows.filter(row=>row.status==='adopt').map(row=>row.runId).sort();
  assert.deepEqual(adopted,['adopt','current-visual','other-visual']);
  assert.equal(byRun(rows,'current-visual').proposalId,'visual-a');
  assert.equal(byRun(rows,'other-visual').proposalId,'visual-b');
  assert.equal(byRun(rows,'adopt').kind,'parallel');
  const review=rows.filter(row=>row.status==='review').map(row=>row.runId).sort();
  assert.deepEqual(review,['conflict','stale','stale-visual','waiting']);
  for(const id of ['old-visual','accepted','empty','missing','done','abandoned']) assert.equal(byRun(rows,id),undefined);
});

test('named drafts remain actionable across rounds until adopted, without exposing draft contents',()=>{
  const named=(id,state,extra={})=>run(id,'completed',{
    finishedAt:180,steps:[{id:'dev',access:'write',state:'completed'}],
    namedDraft:{state,get diff(){throw new Error('board must not read draft content');},...extra},
  });
  const drafts=thread('drafts',[
    named('ready','ready'),named('conflict','conflict',{error:'原文件已变化'}),
    named('adopted','adopted',{acceptedAt:420}),named('fallback','read-only'),
    run('later','completed',{finishedAt:320}),
  ]);
  const active=getTaskBoard([drafts]);
  assert.equal(active.length,2);
  assert.equal(byRun(active,'ready').status,'adopt');
  assert.equal(byRun(active,'ready').panel,'named-draft');
  assert.equal(byRun(active,'conflict').status,'attention');
  assert.equal(byRun(active,'conflict').panel,'named-draft');
  assert.match(byRun(active,'conflict').detail,/冲突/);
  const completed=getTaskBoard([drafts],{view:'completed'});
  assert.deepEqual(completed.map(row=>row.runId),['adopted','later','fallback']);
  assert.equal(completed[0].updatedAt,420);
  assert.match(completed[0].detail,/已采纳/);
});

test('named draft adoption never masks a running or unresolved verification',()=>{
  const record={id:'current',kind:'test',scriptId:'test',state:'running',startedAt:200};
  const item=run('draft','completed',{namedDraft:{state:'ready'},verifications:[record]});
  const draftThread=thread('shop',[item]);
  for(const [state,status] of [['running','running'],['failed','review']]) {
    record.state=state;
    const [row]=getTaskBoard([draftThread]);
    assert.equal(row.status,status);
    assert.equal(row.panel,'verification');
    assert.equal(row.recordId,record.id);
    assert.deepEqual(getTaskBoard([draftThread],{view:'completed'}),[]);
  }
});

test('current validation failures can be reopened and stale closed runs leave the review queue',()=>{
  const failed=run('bad-delivery','failed',{deliveryChecks:[{state:'failed',checkedAt:222}]});
  const branch=run('bad-branch','failed',{parallel:{state:'failed'},steps:[{id:'fix',state:'failed',failure:{kind:'delivery'}}]});
  const rowSet=[thread('reports',[failed]),thread('branches',[branch])];
  const initial=getTaskBoard(rowSet);
  assert.equal(byRun(initial,'bad-delivery').status,'review');
  assert.equal(byRun(initial,'bad-delivery').reason,undefined);
  assert.equal(byRun(initial,'bad-branch').stepId,'fix');
  assert.equal(byRun(initial,'bad-branch').kind,'parallel');
  assert.equal(byRun(initial,'bad-branch').reason,undefined);
  rowSet[0].runs.push(run('later','completed'));
  rowSet[1].runs.push(run('onward','queued'));
  assert.deepEqual(getTaskBoard(rowSet).map(row=>row.runId),['onward']);
});

test('failed and interrupted steps open their exact destinations and older attempts leave attention',()=>{
  const failed=run('cli','failed',{error:'上层汇总错误',steps:[
    {id:'dev',state:'interrupted',error:'另一个步骤的中断说明'},
    {id:'check',state:'failed',roleName:'审查员',finishedAt:190,error:'CLI 未返回最终答复。\r\n连接已关闭。\n    at run (tool.cjs:12:3)',
      get output(){throw new Error('do not read model output');},
      get rawOutput(){throw new Error('do not read execution output');}},
  ]});
  const stopped=run('stopped','interrupted',{steps:[{id:'writer',state:'interrupted',error:'应用关闭前该步骤尚未取得完成回执。'}]});
  const legacy=run('legacy','failed',{error:'另一步的错误',steps:[{id:'check',state:'failed',failure:{kind:'other',title:'请求未完成'}}]});
  const noStep=run('no-step','failed',{error:'尚有前置任务未完成。'});
  const revised=run('draft','failed',{proposalId:'landing'});
  const historical=thread('old',[run('retired','failed'),run('resolved','completed')]);
  const rows=getTaskBoard([thread('app',[failed]),thread('shop',[stopped]),thread('legacy',[legacy]),thread('no-step',[noStep]),
    thread('visual',[revised],[edit('landing','draft',{state:'failed'})]),historical]);
  assert.deepEqual(rows.map(row=>row.status),Array(5).fill('attention'));
  assert.equal(byRun(rows,'cli').stepId,'check');
  assert.equal(byRun(rows,'cli').detail,'审查员 · 模型执行失败');
  assert.equal(byRun(rows,'cli').reason,'CLI 未返回最终答复。 连接已关闭。');
  assert.equal(byRun(rows,'stopped').stepId,'writer');
  assert.equal(byRun(rows,'stopped').detail,'任务中断');
  assert.equal(byRun(rows,'stopped').reason,'应用关闭前该步骤尚未取得完成回执。');
  assert.equal(byRun(rows,'legacy').reason,'未记录具体原因');
  assert.equal(byRun(rows,'no-step').detail,'执行失败');
  assert.equal(byRun(rows,'no-step').reason,'尚有前置任务未完成。');
  assert.equal(byRun(rows,'draft').panel,'preview');
  assert.equal(byRun(rows,'draft').proposalId,'landing');
  assert.equal(byRun(rows,'draft').reason,undefined);
  assert.equal(byRun(rows,'retired'),undefined);
});

test('failure previews reuse a structured quota reason and bound plain error text',()=>{
  function failure(step) {
    return getTaskBoard([thread('project',[run('failed','failed',{steps:[{id:'step',state:'failed',...step}]})])])[0];
  }
  assert.equal(failure({failure:{kind:'quota',title:'当前账号或模型的额度受限'}}).reason,'当前账号或模型的额度受限');
  const ambiguous=failure({error:'rate limit 字样出现在错误信息中'});
  assert.equal(ambiguous.detail,'模型执行失败');
  assert.equal(ambiguous.reason,'rate limit 字样出现在错误信息中');
  assert.equal(failure({error:'\x1b[31m'+'𠮷'.repeat(121)+'\x1b[0m'}).reason,'𠮷'.repeat(119)+'…');
});

test('a failed automatic repair opens its own step while a failed re-review keeps the review entry',()=>{
  const first={id:'review',kind:'review',state:'completed',verdict:'fail',repairStepId:'fix'};
  const fix={id:'fix',kind:'work',access:'write',state:'failed',repairOfStepId:first.id,roleName:'开发工程师',
    error:'模型服务未返回答复。',finishedAt:250};
  const check={id:'check',kind:'review',access:'read',state:'queued',repairOfStepId:first.id,dependsOn:[fix.id]};
  const task=run('repair','failed',{steps:[first,fix,check],error:fix.error});
  const row=()=>getTaskBoard([thread('project',[task])])[0];
  assert.deepEqual([row().status,row().stepId,row().detail,row().reason,row().updatedAt],
    ['attention','fix','开发工程师 · 模型执行失败',fix.error,250]);

  fix.state='completed';
  Object.assign(check,{state:'failed',verdict:'unverified',error:'验收仍待验证。'});
  assert.equal(row().status,'review');
  assert.equal(row().stepId,'check');
  assert.equal(row().panel,'verification');
  assert.deepEqual(row().reviewContinuation,{stepId:'check',expectedAttempt:1});

  Object.assign(check,{verdict:'fail',error:'验收未通过。返工仍有遗漏。'});
  assert.equal(row().detail,'职位审查待复核 · 审查退回');
  assert.equal(row().reason,'返工仍有遗漏。');
  assert.equal(row().stepId,'check');
});

test('CLI early exits show only the exit explanation and preserve diagnostics in the record',()=>{
  const error='CLI 提前退出（1）。    at run (tool.cjs:12:3)';
  const step={id:'cli',state:'failed',error};
  const task=run('exit','failed',{steps:[step]});
  const legacy=run('legacy-exit','failed',{error:'CLI 提前退出（SIGTERM）。stderr last line'});
  const rows=getTaskBoard([thread('project',[task]),thread('legacy',[legacy])]);
  assert.equal(byRun(rows,'exit').reason,'CLI 提前退出（1）。');
  assert.equal(byRun(rows,'exit').stepId,'cli');
  assert.equal(byRun(rows,'legacy-exit').reason,'CLI 提前退出（SIGTERM）。');
  assert.equal(step.error,error);
  assert.equal(legacy.error,'CLI 提前退出（SIGTERM）。stderr last line');
});

test('imported CLI exits keep the public notice and leave the recorded diagnostics intact',()=>{
  const cases=[
    ['same-line','示例工具 Pro / (本地)！ 异常退出（7）。','adapter stderr on the same line'],
    ['multiline','CLI 提前退出辅助工具 异常退出（-1）。','first diagnostic\nsecond diagnostic'],
    ['no-stderr','示例工具 异常退出（8）。',''],
    ['signal','Adapter: Preview! 异常退出（null）。','terminated by signal\ncontext'],
    ['legacy','历史工具 (CLI) 异常退出（null）。','legacy diagnostic'],
  ];
  for(const [id,notice,diagnostic] of cases) {
    const error=notice+diagnostic;
    const failure={error};
    const task=id==='legacy'?run(id,'failed',failure):run(id,'failed',{
      steps:[Object.assign(failure,{id:'imported',state:'failed',provider:'adapter-preview'})],
    });
    const [row]=getTaskBoard([thread('project',[task])]);
    assert.equal(row.reason,notice,id);
    assert.equal(row.stepId,id==='legacy'?undefined:'imported',id);
    assert.equal((task.steps[0] || task).error,error,id);
  }
});

test('unresolved validation is tracked per script or browser plan, as well as after adopting parallel changes',()=>{
  const first={id:'lint0',kind:'test',scriptId:'lint',state:'failed',finishedAt:140};
  const other={id:'unit0',kind:'test',scriptId:'unit',state:'passed',finishedAt:160};
  const successful={...first,id:'lint1',state:'passed',finishedAt:170};
  const review=run('external-test','completed',{verifications:[first,other]});
  const accepted=run('merged','completed',{parallel:{state:'applied',applied:{reviewKey:'target'},checks:[
    {id:'combined',phase:'combined',state:'passed',reviewKey:'target'},
    {id:'project',phase:'project',state:'failed',reviewKey:'target',finishedAt:130},
    {id:'stale',phase:'project',state:'passed',reviewKey:'outdated'},
  ]}});
  const scope=[thread('manual',[review]),thread('parallel',[accepted,run('newer')])];

  assert.deepEqual(getTaskBoard(scope).map(row=>row.recordId),['lint0','project']);
  review.verifications.push(successful);
  assert.deepEqual(getTaskBoard(scope).map(row=>row.recordId),['project']);
  accepted.parallel.applied.undo={at:260};
  assert.deepEqual(getTaskBoard(scope),[]);
});

test('a required test opens its validation record while running or after it fails',()=>{
  const verification={id:'gate1',scriptId:'lint',kind:'test',required:true,state:'running',startedAt:150};
  const required=run('required-test','running',{requiredTest:'lint',steps:[{id:'writer',state:'completed'}],verifications:[verification]});
  const records=[thread('course',[required])];
  assert.equal(getTaskBoard(records)[0].recordId,'gate1');
  assert.equal(getTaskBoard(records)[0].panel,'verification');
  Object.assign(required,{state:'failed'});
  Object.assign(verification,{state:'failed',finishedAt:170});
  required.verifications.push({id:'manual',scriptId:'lint',kind:'test',state:'passed',finishedAt:180});
  assert.equal(getTaskBoard(records)[0].status,'review');
  assert.equal(getTaskBoard(records)[0].recordId,'gate1');
  assert.equal(getTaskBoard(records)[0].reason,undefined);
});

test('ordinary collaboration and the board keep failures by script type, browser page and browser steps',()=>{
  const test={kind:'test',scriptId:'npm:test:search'};
  const browser={kind:'browser',url:'http://localhost/',steps:[{action:'assertText',selector:'#ready',value:'ready'}]};
  const history=[
    {...test,state:'failed',id:'manual'},
    {...test,required:true,state:'failed',id:'required'},
    {...browser,state:'failed',id:'browser'},
    {...test,state:'passed',scriptId:'npm:test:format'},
    {...browser,state:'passed',url:'http://localhost/other'},
    {...browser,state:'passed',steps:[{...browser.steps[0],value:'done'}]},
    {...test,state:'running',id:'in-flight'},
  ];
  const steps=['developer','reviewer'].map(roleId=>({id:roleId,roleId,state:'completed',output:'done'}));
  const task=run('collaboration','completed',{steps,verifications:history});
  const failures=()=>finalDeliveryView(task).collaboration.attentionChecks?.map(record=>record.id);
  const row=()=>getTaskBoard([thread('project',[task])])[0];
  assert.deepEqual(failures(),['browser','required','manual']);
  assert.equal(row().recordId,'browser');
  assert.match(row().detail,/步骤 1 #ready/);
  assert.equal(row().reason,undefined);
  history.at(-1).state='passed';
  history.push({...browser,state:'passed'});
  assert.deepEqual(failures(),['required']);
  assert.equal(row().recordId,'required');
  history.push({...test,required:true,state:'passed'});
  assert.equal(row(),undefined);
  assert.equal(finalDeliveryView(task).collaboration.result.id,'reviewer');
});

test('ordinary collaboration reopens legacy failures by command until that command passes',()=>{
  const command='npm run test:search';
  const failure={kind:'test',command,state:'failed',exitCode:1,log:'search failed'};
  const retest={kind:'test',scriptId:'npm:test:search',command,state:'running'};
  const history=[failure,{kind:'test',command:'npm run test:format',state:'passed',exitCode:0}];
  const steps=['developer','reviewer'].map(roleId=>({id:roleId,roleId,state:'completed',output:'done'}));
  const task=run('legacy-commands','completed',{steps,verifications:history});
  const view=()=>finalDeliveryView(task).collaboration;
  const row=()=>getTaskBoard([thread('project',[task])])[0];
  assert.deepEqual(view().attentionChecks,[failure]);
  assert.equal(row().recordId,'index:0');
  assert.match(row().detail,/npm run test:search/);

  history.push(retest);
  assert.deepEqual(view().attentionChecks,[failure]);
  assert.equal(row().recordId,'index:0');

  Object.assign(retest,{state:'passed',exitCode:0});
  assert.equal(view().result.id,'reviewer');
  assert.equal(row(),undefined);
});

test('legacy npm aliases match script receipts while argument lists and unnamed failures stay distinct',()=>{
  const steps=['developer','reviewer'].map(roleId=>({id:roleId,roleId,state:'completed',output:'done'}));
  const commandFailure=command=>({kind:'test',command,state:'failed'});
  const npmTestPassed={kind:'test',scriptId:'npm:test',state:'passed'};
  const plain=commandFailure('npm test');
  const alias=commandFailure('npm run test');
  const withArgs=commandFailure('npm run test -- --watch');
  const unnamed=commandFailure();
  const history=[unnamed,withArgs,plain,alias,{kind:'test',state:'passed'}];
  const task=run('legacy-aliases','completed',{steps,verifications:history});
  const failures=()=>finalDeliveryView(task).collaboration.attentionChecks;
  const row=()=>getTaskBoard([thread('project',[task])])[0];
  assert.deepEqual(failures(),[alias,withArgs,unnamed]);
  assert.equal(row().recordId,'index:3');

  history.push({...npmTestPassed,required:true});
  assert.deepEqual(failures(),[alias,withArgs,unnamed]);
  history.push(npmTestPassed);
  assert.deepEqual(failures(),[withArgs,unnamed]);
  assert.equal(row().recordId,'index:1');

  history.push({...withArgs,state:'passed'});
  assert.deepEqual(failures(),[unnamed]);
  assert.equal(row().recordId,'index:0');
});

test('only the latest eligible ordinary review offers project verification with the original attempt',()=>{
  const writer={id:'writer',access:'write',state:'completed'};
  const review={id:'reviewer',kind:'review',access:'read',state:'failed',verdict:'unverified',attempt:3,finishedAt:210};
  const pending=(id,step={},extra={})=>run(id,'failed',{steps:[writer,{...review,...step}],...extra});
  const records=[
    thread('shop',[pending('old'),pending('current')]),
    thread('legacy',[pending('first-attempt',{attempt:undefined})]),
    thread('failed',[pending('rejected',{verdict:'fail',error:'验收未通过。候选包早于权限修复。\n请按通过复审的权限源码重新构建。'},
      {error:'其他汇总说明',verifications:[{id:'original',kind:'test',state:'passed'}]})]),
    thread('legacy-rejected',[pending('rejected-without-error',{verdict:'fail',output:'完整审查回执'})]),
    thread('parallel',[pending('parallel',{}, {parallel:{state:'failed'}})]),
    thread('visual',[pending('visual',{}, {proposalId:'draft'})],[edit('draft','visual',{state:'failed'})]),
    thread('required',[pending('required',{state:'completed'}, {requiredTest:'npm:test',
      verifications:[{id:'gate',kind:'test',required:true,scriptId:'npm:test',state:'failed'}]})]),
    thread('delivery',[pending('delivery',{}, {deliveryChecks:[{state:'failed'}]})]),
    thread('writer',[pending('unfinished',{}, {steps:[{...writer,state:'interrupted'},review]})]),
    thread('other-review',[pending('ongoing',{}, {steps:[review,{...review,id:'other-review',state:'running',verdict:undefined}]})]),
    thread('busy',[run('queued','queued'),pending('held')]),
    thread('write-review',[pending('write-review',{access:'write'})]),
  ];
  const rows=getTaskBoard(records);
  assert.equal(byRun(rows,'old'),undefined);
  assert.deepEqual(rows.filter(row=>row.reviewContinuation).map(row=>[row.runId,row.reviewContinuation]),[
    ['first-attempt',{stepId:'reviewer',expectedAttempt:1}],['current',{stepId:'reviewer',expectedAttempt:3}],
  ]);
  assert.equal(byRun(rows,'current').status,'review');
  assert.equal(byRun(rows,'current').panel,'verification');
  assert.equal(byRun(rows,'current').updatedAt,210);
  assert.equal(byRun(rows,'current').detail,'职位审查待复核');
  assert.equal(byRun(rows,'current').reason,undefined);
  assert.equal(byRun(rows,'rejected').panel,undefined);
  assert.equal(byRun(rows,'rejected').stepId,'reviewer');
  assert.equal(byRun(rows,'rejected').status,'review');
  assert.equal(byRun(rows,'rejected').detail,'职位审查待复核 · 审查退回');
  assert.equal(byRun(rows,'rejected').reason,'候选包早于权限修复。 请按通过复审的权限源码重新构建。');
  assert.equal(byRun(rows,'rejected-without-error').reason,'未记录具体原因');
  assert.equal(byRun(rows,'parallel').stepId,'reviewer');
  assert.equal(byRun(rows,'visual').panel,'preview');
  assert.equal(byRun(rows,'required').recordId,'gate');
  assert.equal(byRun(rows,'delivery').panel,'delivery');
});

test('recent completions are limited after project filtering and use run finish time across threads',()=>{
  const archive=thread('archive',[
    run('early','completed',{finishedAt:140,prompt:'首轮实际交付',steps:[{get output(){throw new Error('do not read transcript');}}]}),
    run('later','running',{startedAt:400}),
  ]);
  archive.updatedAt=5000;
  const main=thread('main',Array.from({length:42},(_,index)=>run('main-'+index,'completed',{
    createdAt:100+index,finishedAt:300+index,
  })));
  const other=thread('other',[run('newest','completed',{createdAt:90,finishedAt:600})]);
  const records=[archive,main,other];
  const all=getTaskBoard(records,{view:'completed'});
  assert.equal(all.length,40);
  assert.deepEqual(all.slice(0,2).map(row=>row.runId),['newest','main-41']);
  assert.equal(all[0].round,undefined);
  assert.equal(all[1].round,42);
  assert.equal(all.at(-1).runId,'main-3');
  assert.deepEqual(getTaskBoard(records,{view:'completed',project:'c:\\PROJECTS\\archive\\'}),[{
    id:'archive/early',threadId:'archive',runId:'early',kind:'run',status:'completed',project:archive.project,title:'首轮实际交付',updatedAt:140,round:1,
  }]);
  assert.equal(getTaskBoard(records,{view:'completed',project:main.project}).at(-1).runId,'main-2');
  assert.deepEqual(getTaskBoard(records,{view:'completed',project:'missing'}),[]);
  assert.deepEqual(getTaskBoard(records).map(row=>row.runId),['later']);
});

test('completed history requires settled adoption and verification, even for older runs',()=>{
  const testResult=(state,finishedAt)=>({kind:'test',scriptId:'lint',state,finishedAt});
  const merge=(id,state,checks=[])=>run(id,'completed',{finishedAt:180,parallel:{state,checks,
    applied:state==='applied'?{at:190,reviewKey:'current'}:undefined,
    review:{reviewKey:'current',files:['a']}}});
  const projectResult=(state,finishedAt,reviewKey='current')=>({phase:'project',reviewKey,state,finishedAt});
  const visual=(id)=>run(id,'completed',{finishedAt:170,proposalId:id});
  const records=[thread('site',[
    run('ok','completed',{finishedAt:150}),
    run('step-time','completed',{steps:[{state:'completed',finishedAt:130}]}),
    run('unknown-time'),run('failed','failed',{finishedAt:190}),run('cancelled','cancelled',{finishedAt:190}),
    run('required','completed',{finishedAt:200,requiredTest:'lint',verifications:[testResult('passed',201)]}),
    run('test-running','completed',{finishedAt:199,verifications:[testResult('running')]}),
    run('test-failed','completed',{finishedAt:201,verifications:[testResult('failed',205),{...testResult('passed',208),scriptId:'unit'}]}),
    run('test-retried','completed',{finishedAt:160,verifications:[testResult('failed',162),testResult('passed',168)]}),
    run('delivery-failed','completed',{finishedAt:190,deliveryChecks:[{state:'failed',checkedAt:196}]}),
    run('delivery-rechecked','completed',{finishedAt:145,deliveryChecks:[{state:'failed',checkedAt:180},{state:'passed',checkedAt:205}]}),
    merge('adoption-pending','ready'),merge('adoption-discarded','discarded'),merge('verify-missing','applied'),
    merge('verify-failed','applied',[projectResult('failed',196),projectResult('passed',200,'outdated')]),
    merge('merge-done','applied',[projectResult('passed',210)]),
    visual('draft-pending'),visual('draft-discarded'),visual('draft-done'),run('later','queued'),
  ],[edit('draft-pending','draft-pending'),edit('draft-discarded','draft-discarded',{state:'discarded'}),
    edit('draft-done','draft-done',{state:'accepted',acceptedAt:200,updatedAt:500})])];
  assert.deepEqual(getTaskBoard(records,{view:'completed'}).map(row=>[row.runId,row.updatedAt]),[
    ['merge-done',210],['delivery-rechecked',205],['draft-done',200],['test-retried',168],['ok',150],['step-time',130],
  ]);
});

test('a matching non-required retest restores a run to the latest 40 at the time it resolves the failure',()=>{
  const lint={kind:'test',scriptId:'npm:lint'};
  const browser={kind:'browser',url:'http://localhost/',steps:[{action:'assertText',selector:'#status',value:'ready'}]};
  const checked=run('rechecked','completed',{finishedAt:100,verifications:[
    {...lint,state:'failed',finishedAt:110},
    {...browser,state:'interrupted',finishedAt:120},
    {...lint,state:'passed',finishedAt:270},
    {...browser,steps:[{...browser.steps[0],value:'working'}],state:'passed',finishedAt:280},
  ]});
  const other=thread('other',Array.from({length:40},(_,index)=>run('ordinary-'+index,'completed',{finishedAt:200+index})));
  other.runs.at(-1).verifications=[{...lint,state:'passed',finishedAt:400}];
  const records=[thread('rechecked',[checked]),other];
  const recent=()=>getTaskBoard(records,{view:'completed'});
  assert.equal(recent().length,40);
  assert.equal(byRun(recent(),'rechecked'),undefined);
  assert.equal(byRun(getTaskBoard(records),'rechecked').status,'review');

  checked.verifications.push({...browser,state:'passed',finishedAt:300},{...browser,state:'passed',finishedAt:350});
  const rows=recent();
  assert.equal(rows.length,40);
  assert.deepEqual(rows.slice(0,2).map(row=>[row.runId,row.updatedAt]),[['rechecked',300],['ordinary-39',239]]);
  assert.equal(rows.at(-1).runId,'ordinary-1');
  assert.deepEqual(getTaskBoard(records),[]);
});

test('read-only execution note marks ordinary completed read-only runs and required test scope without reading bodies or logs',()=>{
  const baseNote='本轮职位按只读权限执行。';
  const testedNote='本轮职位按只读权限执行；必跑测试通过仅反映执行时的项目状态。';
  const lazyStep=(id,extra={})=>({
    id,roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',
    get output(){throw new Error('do not read step output');},
    get rawOutput(){throw new Error('do not read step rawOutput');},
    get diff(){throw new Error('do not read step diff');},
    ...extra,
  });
  const lazyTest=(extra={})=>({
    id:'req-1',kind:'test',required:true,scriptId:'npm:test:review',workbenchTest:true,state:'passed',exitCode:0,finishedAt:320,
    get log(){throw new Error('do not read verification log');},
    ...extra,
  });

  const singleAnalysis=run('single-analysis','completed',{finishedAt:300,steps:[lazyStep('s1')]});
  const multiReadOnly=run('multi-readonly','completed',{finishedAt:310,steps:[
    lazyStep('m1',{roleId:'developer',roleName:'开发工程师'}),
    lazyStep('m2',{roleId:'reviewer',roleName:'审查员',state:'skipped'}),
    lazyStep('m3',{roleId:'manager',roleName:'项目经理',kind:'summary'}),
  ]});
  const verifiedRequired=run('verified-required','completed',{
    finishedAt:330,requiredTest:'npm:test:review',
    steps:[lazyStep('v1'),lazyStep('v2',{roleId:'reviewer',roleName:'审查员'})],
    verifications:[
      lazyTest({id:'req-old',state:'failed',exitCode:1,finishedAt:305}),
      lazyTest({id:'req-latest',finishedAt:325}),
      lazyTest({id:'other-non-required',required:false,state:'failed',exitCode:1,scriptId:'npm:lint',finishedAt:328}),
    ],
  });
  const nonWorkbenchReceipt=run('non-workbench','completed',{
    finishedAt:340,requiredTest:'npm:test:review',
    steps:[lazyStep('nw1')],
    verifications:[lazyTest({workbenchTest:false})],
  });
  const nonZeroExitReceipt=run('nonzero-exit','completed',{
    finishedAt:345,requiredTest:'npm:test:review',
    steps:[lazyStep('nz1')],
    verifications:[lazyTest({exitCode:1})],
  });
  const missingWorkbenchFlag=run('missing-workbench','completed',{
    finishedAt:348,requiredTest:'npm:test:review',
    steps:[lazyStep('mw1')],
    verifications:[{kind:'test',required:true,scriptId:'npm:test:review',state:'passed',exitCode:0,finishedAt:347}],
  });
  const unmatchedRequired=run('unmatched-required','completed',{
    finishedAt:350,requiredTest:'npm:test:review',
    steps:[lazyStep('ur1')],
    verifications:[
      lazyTest({required:false}),
      lazyTest({scriptId:'npm:test'}),
    ],
  });
  const latestRequiredFailed=run('latest-required-failed','completed',{
    finishedAt:355,requiredTest:'npm:test:review',
    steps:[lazyStep('lrf1')],
    verifications:[
      lazyTest({id:'old-pass',finishedAt:350}),
      lazyTest({id:'new-fail',state:'failed',exitCode:1,finishedAt:352}),
    ],
  });

  assert.equal(readOnlyExecutionNote(singleAnalysis),baseNote);
  assert.equal(readOnlyExecutionNote(multiReadOnly),baseNote);
  assert.equal(readOnlyExecutionNote(verifiedRequired),testedNote);
  assert.equal(readOnlyExecutionNote(nonWorkbenchReceipt),baseNote);
  assert.equal(readOnlyExecutionNote(nonZeroExitReceipt),baseNote);
  assert.equal(readOnlyExecutionNote(missingWorkbenchFlag),baseNote);
  assert.equal(readOnlyExecutionNote(unmatchedRequired),baseNote);
  assert.equal(readOnlyExecutionNote(latestRequiredFailed),baseNote);

  const mixedWrite=run('mixed-write','completed',{finishedAt:360,steps:[
    lazyStep('w1',{access:'write'}),lazyStep('w2',{roleId:'reviewer',access:'read'}),
  ]});
  const unknownAccess=run('unknown-access','completed',{finishedAt:365,steps:[
    lazyStep('u1',{access:undefined}),
  ]});
  const legacyNoSteps=run('legacy-no-steps','completed',{finishedAt:370});
  delete legacyNoSteps.steps;
  const onlySkipped=run('only-skipped','completed',{finishedAt:375,steps:[lazyStep('sk1',{state:'skipped'})]});
  const failedRun=run('failed-run','failed',{finishedAt:380,steps:[lazyStep('f1')]});
  const cancelledRun=run('cancelled-run','cancelled',{finishedAt:385,steps:[lazyStep('c1')]});
  const runningRun=run('running-run','running',{steps:[lazyStep('r1')]});
  const parallelRun=run('parallel-run','completed',{finishedAt:390,parallel:{state:'unchanged'},steps:[lazyStep('p1')]});
  const visualRun=run('visual-run','completed',{finishedAt:395,proposalId:'draft-1',steps:[lazyStep('vs1')]});
  const workflowField=run('workflow-field','completed',{finishedAt:400,workflow:{id:'wf-1',name:'流程'},steps:[lazyStep('wf1')]});
  const workflowSourceId=run('workflow-source-id','completed',{finishedAt:405,source:{kind:'automation',workflowId:'wf-2'},steps:[lazyStep('wf2')]});
  const workflowSourceKind=run('workflow-source-kind','completed',{finishedAt:410,source:{kind:'workflow',id:'wf-3'},steps:[lazyStep('wf3')]});
  const legacyInvalidStepStates=[
    ['legacy-step-failed','failed'],
    ['legacy-step-cancelled','cancelled'],
    ['legacy-step-interrupted','interrupted'],
    ['legacy-step-running','running'],
    ['legacy-step-queued','queued'],
    ['legacy-step-unknown','mystery'],
    ['legacy-step-missing',undefined],
  ].map(([id,badState],index)=>run(id,'completed',{finishedAt:415+index,steps:[
    lazyStep(id+'-ok'),lazyStep(id+'-bad',{roleId:'reviewer',roleName:'审查员',state:badState}),
  ]}));

  for(const skipped of [mixedWrite,unknownAccess,legacyNoSteps,onlySkipped,failedRun,cancelledRun,runningRun,
    parallelRun,visualRun,workflowField,workflowSourceId,workflowSourceKind,...legacyInvalidStepStates]) {
    assert.equal(readOnlyExecutionNote(skipped),'',skipped.id);
  }

  const boardStep=(id,extra={})=>({id,roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',...extra});
  const stripStepGetters=item=>({...item,steps:(item.steps || []).map(step=>boardStep(step.id,{
    roleId:step.roleId,roleName:step.roleName,access:step.access,state:step.state,kind:step.kind,
  }))});
  const boardRows=getTaskBoard([thread('readonly',[
    stripStepGetters(singleAnalysis),stripStepGetters(multiReadOnly),
    run('verified-board','completed',{
      finishedAt:335,requiredTest:'npm:test:review',
      steps:[boardStep('vb1'),boardStep('vb2',{roleId:'reviewer',roleName:'审查员'})],
      verifications:[lazyTest({id:'req-board',finishedAt:332})],
    }),
    stripStepGetters(nonWorkbenchReceipt),stripStepGetters(mixedWrite),stripStepGetters(unknownAccess),
    legacyNoSteps,stripStepGetters(onlySkipped),
    stripStepGetters(parallelRun),stripStepGetters(visualRun),stripStepGetters(workflowField),
    stripStepGetters(workflowSourceId),stripStepGetters(workflowSourceKind),
    ...legacyInvalidStepStates.map(stripStepGetters),
  ],[edit('draft-1','visual-run',{state:'accepted',acceptedAt:396})])],{view:'completed'});

  assert.equal(byRun(boardRows,'single-analysis').detail,baseNote);
  assert.equal(byRun(boardRows,'multi-readonly').detail,baseNote);
  assert.equal(byRun(boardRows,'verified-board').detail,testedNote);
  assert.equal(byRun(boardRows,'non-workbench').detail,baseNote);
  for(const id of ['mixed-write','unknown-access','legacy-no-steps','only-skipped',
    'parallel-run','visual-run','workflow-field','workflow-source-id','workflow-source-kind',
    ...legacyInvalidStepStates.map(item=>item.id)]) {
    assert.equal(byRun(boardRows,id).detail,undefined,id);
  }

  const viewSingle=run('view-single','completed',{steps:[{id:'s1',roleId:'developer',access:'read',state:'completed',output:'分析完成'}]});
  const viewMulti=run('view-multi','completed',{requiredTest:'npm:test',steps:[
    {id:'d1',roleId:'developer',access:'read',state:'completed',output:'未修改文件'},
    {id:'r1',roleId:'reviewer',access:'read',state:'completed',verdict:'pass',output:'已核对'},
  ],verifications:[{kind:'test',required:true,scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0}]});
  const viewWrite=run('view-write','completed',{steps:[{id:'w1',roleId:'developer',access:'write',state:'completed',output:'已修改'}]});
  const viewLegacyBadStep=run('view-legacy-bad-step','completed',{steps:[
    {id:'lb1',roleId:'developer',access:'read',state:'completed',output:'分析完成'},
    {id:'lb2',roleId:'reviewer',access:'read',state:'failed',output:'异常步骤'},
  ]});
  assert.equal(finalDeliveryView(viewSingle).readOnlyNote,baseNote);
  assert.equal(finalDeliveryView(viewMulti).readOnlyNote,testedNote);
  assert.equal(finalDeliveryView(viewWrite).readOnlyNote,'');
  assert.equal(finalDeliveryView(viewLegacyBadStep).readOnlyNote,'');
});

test('ordinary Antigravity empty-body failures show safe known denial reasons on attention and unverified review rows',()=>{
  const genericError='Antigravity 已结束，但未返回文本答复。本轮观察到权限拒绝，具体操作及其与空正文的关系未确认。';
  const writerDenied=run('writer-denied','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
    error:genericError,
    failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,
      denialReasons:['workspace-path','workspace-path','unknown-code','__proto__','C:/secret/path.txt']},
  }]});
  const reviewUnverified=run('review-unverified','failed',{steps:[
    {id:'dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed'},
    {id:'rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'antigravity',access:'read',
      state:'failed',verdict:'unverified',attempt:2,finishedAt:310,error:genericError,
      failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,
        denialReasons:['read-only-write','unsupported-tool','read-only-write']}},
  ]});
  const manyReasons=run('many-reasons','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',role:{provider:'antigravity'},access:'write',state:'failed',
    failure:{kind:'empty',observedPermissionDenial:true,
      denialReasons:['read-only-write','workspace-path','unsupported-tool','write-conflict','missing-allow-once']},
  }]});
  const unknownOnly=run('unknown-only','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
    error:genericError,
    failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['injected',123,null]},
  }]});
  const legacyEmpty=run('legacy-empty','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
    failure:{kind:'empty',title:'Antigravity 未返回正文'},
  }]});
  const reviewUnknown=run('review-unknown','failed',{steps:[
    {id:'dev',access:'write',state:'completed'},
    {id:'rev',kind:'review',provider:'antigravity',access:'read',state:'failed',verdict:'unverified',
      failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['unknown-only']}},
  ]});
  const reviewRejected=run('review-rejected','failed',{steps:[
    {id:'dev',access:'write',state:'completed'},
    {id:'rev',kind:'review',provider:'antigravity',access:'read',state:'failed',verdict:'fail',
      error:'验收未通过。缺少真实测试回执。',
      failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['read-only-write']}},
  ]});
  const nonAntigravity=run('codex-empty','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',state:'failed',
    error:'工具没有返回有效正文。',
    failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['read-only-write']},
  }]});
  const quotaFailure=run('quota-failure','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
    failure:{kind:'quota',title:'当前账号或模型的额度受限',observedPermissionDenial:true,denialReasons:['read-only-write']},
  }]});
  const parallelRun=run('parallel-denied','failed',{
    parallel:{state:'failed'},
    steps:[{id:'dev',provider:'antigravity',state:'failed',failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['read-only-write']}}],
  });
  const namedDraftRun=run('named-denied','failed',{
    namedDraft:{state:'draft'},
    steps:[{id:'dev',provider:'antigravity',state:'failed',failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['read-only-write']}}],
  });

  const rows=getTaskBoard([
    thread('t1',[writerDenied]),thread('t2',[reviewUnverified]),thread('t3',[manyReasons]),
    thread('t4',[unknownOnly]),thread('t5',[legacyEmpty]),thread('t6',[reviewUnknown]),
    thread('t7',[reviewRejected]),thread('t8',[nonAntigravity]),thread('t9',[quotaFailure]),
    thread('t10',[parallelRun]),thread('t11',[namedDraftRun]),
  ]);

  assert.equal(byRun(rows,'writer-denied').status,'attention');
  assert.equal(byRun(rows,'writer-denied').stepId,'dev');
  assert.equal(byRun(rows,'writer-denied').detail,'开发工程师 · 模型执行失败');
  assert.equal(byRun(rows,'writer-denied').reason,
    'Antigravity 未返回正文。工作台记录到权限拒绝。请求访问工作区允许范围以外的路径，已被路径检查拒绝。');

  const reviewRow=byRun(rows,'review-unverified');
  assert.equal(reviewRow.status,'review');
  assert.equal(reviewRow.panel,'verification');
  assert.equal(reviewRow.stepId,'rev');
  assert.equal(reviewRow.detail,'职位审查待复核');
  assert.deepEqual(reviewRow.reviewContinuation,{stepId:'rev',expectedAttempt:2});
  assert.equal(reviewRow.reason,
    'Antigravity 未返回正文。工作台记录到权限拒绝。只读职位尝试写入文件，已被职位权限拒绝。请求调用当前策略不支持的工具，已被权限策略拒绝。');

  const bounded=byRun(rows,'many-reasons').reason;
  assert.equal(Array.from(bounded).length,120);
  assert.ok(bounded.endsWith('…'));
  assert.match(bounded,/^Antigravity 未返回正文。工作台记录到权限拒绝。/);

  assert.equal(byRun(rows,'unknown-only').reason,genericError);
  assert.equal(byRun(rows,'legacy-empty').reason,'Antigravity 未返回正文');
  assert.equal(byRun(rows,'review-unknown').reason,undefined);
  assert.equal(byRun(rows,'review-rejected').detail,'职位审查待复核 · 审查退回');
  assert.equal(byRun(rows,'review-rejected').reason,'缺少真实测试回执。');
  assert.equal(byRun(rows,'codex-empty').reason,'工具没有返回有效正文。');
  assert.equal(byRun(rows,'quota-failure').reason,'当前账号或模型的额度受限');
  assert.equal(byRun(rows,'parallel-denied').reason,undefined);
  assert.equal(byRun(rows,'named-denied').reason,undefined);
});

test('Antigravity write-conflict rows show deduplicated bounded project-relative conflict files from the projected step only',()=>{
  const genericError='Antigravity 已结束，但未返回文本答复。本轮观察到权限拒绝，具体操作及其与空正文的关系未确认。';
  const expectedReason='Antigravity 未返回正文。工作台记录到权限拒绝。文件在授权检查或提交写入时检测到版本冲突，未允许或未提交写入。';
  const longSegment='deeply-nested-directory-segment-'.repeat(8);
  const longValidPath=`desktop/ui/${longSegment}HistorySearch.jsx`;

  // Mirrors the archived round-321 failure shape plus invalid/unverified/historical noise.
  const confirmed=run('conflict-confirmed','failed',{steps:[
    {id:'prior',roleId:'planner',access:'read',state:'completed',
      unverifiedFileChanges:[{status:'conflict',paths:['desktop/ui/OtherStep.jsx']}]},
    {id:'dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
      error:genericError,
      failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
      unverifiedFileChanges:[
        {toolCallId:'raw-edit',kinds:['edit'],status:'conflict',conflictStage:'commit-write',
          paths:['desktop/ui/UnverifiedToolCall.jsx']},
        {committed:true,paths:['desktop/ui/CommittedFile.jsx']},
        {status:'cancelled',paths:['desktop/ui/CancelledFile.jsx']},
        {status:'unknown',conflictStage:'commit-write',paths:['desktop/ui/UnknownFile.jsx']},
        {status:'conflict',conflictStage:'permission-check',paths:['desktop/ui/HistorySearch.jsx']},
        {status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
        {status:'conflict',conflictStage:'permission-check',conflictReason:'version-changed',paths:['desktop/core/task-board.cjs']},
        {status:'conflict',conflictStage:'commit-write',paths:['../outside.jsx']},
        {status:'conflict',paths:[
          'C:/secret/outside.jsx',
          '\\\\server\\share\\unc.jsx',
          '/etc/passwd',
          '../traversal.jsx',
          'desktop/../escape.jsx',
          './dot-segment.jsx',
          'desktop/ui/bad\nline.jsx',
          'desktop/ui/\x1b[31mansi.jsx',
          'desktop/ui/nul\0.jsx',
          'desktop/ui/colon:stream.jsx',
          'desktop/ui/con.jsx',
          longValidPath,
        ]},
        {status:'conflict',conflictStage:'__proto__',conflictReason:'__proto__',paths:['desktop/ui/task-board.css']},
        {status:'conflict',conflictStage:'commit-write',paths:['desktop/ui/ExtraIgnored.jsx']},
        {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['desktop\\ui\\HistorySearch.jsx']},
        {status:'conflict',conflictStage:'commit-write',conflictReason:'version-changed',paths:['desktop\\core\\task-board.cjs']},
      ],
      attemptHistory:[{attempt:1,state:'failed',provider:'antigravity',
        failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['write-conflict']},
        unverifiedFileChanges:[
          {status:'conflict',conflictStage:'commit-write',paths:['desktop/ui/HistorySearch.jsx']},
          {status:'conflict',conflictStage:'commit-write',paths:['desktop/ui/StaleAttempt.jsx']},
        ]}]},
  ]});

  const withoutPaths=run('conflict-no-paths','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
    error:genericError,
    failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
    unverifiedFileChanges:[
      {toolCallId:'raw-only',kinds:['edit'],paths:['desktop/ui/RawOnly.jsx']},
      {status:'conflict',paths:[]},
    ],
  }]});

  const wrongReason=run('conflict-wrong-reason','failed',{steps:[{
    id:'dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
    error:genericError,
    failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['workspace-path']},
    unverifiedFileChanges:[{status:'conflict',paths:['desktop/ui/ShouldNotShow.jsx']}],
  }]});

  const unverifiedReviewConflict=run('conflict-review','failed',{steps:[
    {id:'dev',access:'write',state:'completed'},
    {id:'rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'antigravity',access:'read',
      state:'failed',verdict:'unverified',attempt:2,finishedAt:320,
      failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
      unverifiedFileChanges:[{status:'conflict',paths:['desktop/ui/ReviewConflict.jsx']}]},
  ]});

  const rows=getTaskBoard([
    thread('t-confirmed',[confirmed]),
    thread('t-no-paths',[withoutPaths]),
    thread('t-wrong-reason',[wrongReason]),
    thread('t-review',[unverifiedReviewConflict]),
  ]);

  const confirmedRow=byRun(rows,'conflict-confirmed');
  assert.equal(confirmedRow.status,'attention');
  assert.equal(confirmedRow.stepId,'dev');
  assert.equal(confirmedRow.reason,expectedReason);
  assert.equal(confirmedRow.conflictFiles.length,5);
  assert.deepEqual(confirmedRow.conflictFiles.map(({stageLabel,reasonLabel})=>[stageLabel,reasonLabel]),[
    ['发生阶段：编辑授权检查','具体变化未知'],
    ['发生阶段：提交写入','具体变化：文件内容已变化'],
    ['发生阶段未确认','具体变化：字节相同但文件版本已变化'],
    ['发生阶段未确认','具体变化未知'],
    ['发生阶段未确认','具体变化未知'],
  ]);
  assert.equal(confirmedRow.conflictFiles[0].file,'desktop/ui/HistorySearch.jsx');
  assert.equal(confirmedRow.conflictFiles[1].file,'desktop/ui/TaskBoard.jsx');
  assert.equal(confirmedRow.conflictFiles[2].file,'desktop/core/task-board.cjs');
  const longPreview=confirmedRow.conflictFiles[3].file;
  assert.equal(Array.from(longPreview).length,240);
  assert.ok(longPreview.startsWith('desktop/ui/deeply-nested-directory-segment-'));
  assert.ok(longPreview.endsWith('HistorySearch.jsx'));
  assert.ok(longPreview.includes('…'));
  assert.equal(confirmedRow.conflictFiles[4].file,'desktop/ui/task-board.css');

  assert.equal(byRun(rows,'conflict-no-paths').reason,expectedReason+'发生阶段未确认。具体变化未知。');
  assert.equal(byRun(rows,'conflict-no-paths').conflictFiles,undefined);

  assert.equal(byRun(rows,'conflict-wrong-reason').conflictFiles,undefined);

  const reviewRow=byRun(rows,'conflict-review');
  assert.equal(reviewRow.status,'review');
  assert.equal(reviewRow.panel,'verification');
  assert.deepEqual(reviewRow.conflictFiles,[{file:'desktop/ui/ReviewConflict.jsx',stageLabel:'发生阶段未确认',reasonLabel:'具体变化未知'}]);
});

test('marks canSupplementReview only when 2.5.127 reusable pre-review receipt applies',()=>{
  const passedReceipt={
    id:'pre-v1',kind:'test',workbenchTest:true,state:'passed',exitCode:0,
    scriptId:'npm:test',preReview:{checkedAt:150},
  };
  const applicable=run('supplement-ok','failed',{
    autoReviewTest:'npm:test',
    verifications:[passedReceipt],
    steps:[
      {id:'dev',access:'write',state:'completed',finishedAt:120},
      {id:'rev',kind:'review',access:'read',state:'failed',verdict:'unverified',attempt:1,preReviewVerificationId:'pre-v1',finishedAt:200},
    ],
  });
  const missingPreReview=run('supplement-no-receipt','failed',{
    autoReviewTest:'npm:test',
    verifications:[{...passedReceipt,state:'failed',exitCode:1}],
    steps:[
      {id:'dev',access:'write',state:'completed',finishedAt:120},
      {id:'rev',kind:'review',access:'read',state:'failed',verdict:'unverified',attempt:1,preReviewVerificationId:'pre-v1',finishedAt:200},
    ],
  });
  const rows=getTaskBoard([
    thread('t-ok',[applicable]),
    thread('t-no',[missingPreReview]),
  ]);
  const okRow=byRun(rows,'supplement-ok');
  assert.equal(okRow.canSupplementReview,true);
  assert.equal(okRow.panel,'verification');
  assert.equal(okRow.stepId,'rev');
  assert.equal(byRun(rows,'supplement-no-receipt').canSupplementReview,undefined);
});

test('marks conflictFallback in failure preview using project fallback model and role/tool checks',()=>{
  const conflictStep=(extra={})=>({
    id:'dev',
    roleId:'developer',
    roleName:'开发工程师',
    provider:'antigravity',
    access:'write',
    state:'failed',
    attempt:2,
    finishedAt:300,
    failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
    unverifiedFileChanges:[{status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']}],
    ...extra,
  });
  const baseRoles=[
    {id:'manager',name:'项目经理',access:'read',enabled:true},
    {id:'developer',name:'开发工程师',access:'write',enabled:true},
    {id:'reviewer',name:'审查员',access:'read',enabled:true},
  ];
  const availableTools=[
    {id:'antigravity',available:true,access:['read','write']},
    {id:'codex',available:true,access:['read','write']},
  ];
  const teamWithFallback={
    roleIds:['manager','developer','reviewer'],
    profiles:{},
    antigravityQuotaFallback:{provider:'codex',model:'gpt-5.3-codex',effort:'high'},
  };

  const okThread=thread('fallback-ok',[run('run-ok','failed',{steps:[conflictStep()]})]);
  const disabledRoleThread=thread('fallback-disabled-role',[run('run-disabled-role','failed',{steps:[conflictStep()]})]);
  const noTeamThread=thread('fallback-no-team',[run('run-no-team','failed',{steps:[conflictStep()]})]);
  const reviewConflictThread=thread('fallback-review',[run('run-review','failed',{steps:[
    {id:'dev',access:'write',state:'completed'},
    conflictStep({id:'rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',verdict:'unverified'}),
  ]})]);

  const rows=getTaskBoard(
    [okThread,disabledRoleThread,noTeamThread,reviewConflictThread],
    undefined,
    [],
    {
      projectTeam:project=>{
        if(project===okThread.project) return teamWithFallback;
        if(project===disabledRoleThread.project) return {...teamWithFallback,roleIds:['manager','reviewer']};
        if(project===reviewConflictThread.project) return teamWithFallback;
        return null;
      },
      roles:baseRoles,
      tools:availableTools,
    },
  );

  const okRow=byRun(rows,'run-ok');
  assert.deepEqual(okRow.conflictFallback,{
    eligible:true,
    available:true,
    modelOverride:{provider:'codex',model:'gpt-5.3-codex',effort:'high'},
    expectedAttempt:2,
  });

  const disabledRoleRow=byRun(rows,'run-disabled-role');
  assert.equal(disabledRoleRow.conflictFallback.eligible,true);
  assert.equal(disabledRoleRow.conflictFallback.available,false);
  assert.match(disabledRoleRow.conflictFallback.disabledReason,/停用/);
  assert.deepEqual(disabledRoleRow.conflictFallback.modelOverride,{provider:'codex',model:'gpt-5.3-codex',effort:'high'});
  assert.equal(disabledRoleRow.conflictFallback.expectedAttempt,2);

  assert.equal(byRun(rows,'run-no-team').conflictFallback,undefined);
  assert.equal(byRun(rows,'run-review').conflictFallback,undefined);

  const unavailableToolRows=getTaskBoard([okThread],undefined,[],{
    projectTeams:{'c:\\projects\\fallback-ok':teamWithFallback},
    roles:baseRoles,
    tools:[{id:'codex',available:false}],
  });
  const noToolRow=byRun(unavailableToolRows,'run-ok');
  assert.equal(noToolRow.conflictFallback.eligible,true);
  assert.equal(noToolRow.conflictFallback.available,false);
  assert.match(noToolRow.conflictFallback.disabledReason,/Codex CLI 当前不可用/);
});

test('boundVerificationReceipt exposes lightweight metadata without log payload and marks legacy receipts',()=>{
  const runWithReceipts=(id,verifications,preReviewVerificationId)=>run(id,'failed',{
    verifications,
    steps:[
      {id:'dev',access:'write',state:'completed',finishedAt:100},
      {id:'rev',kind:'review',access:'read',state:'failed',verdict:'unverified',preReviewVerificationId,finishedAt:200},
    ],
  });
  const passedWithLog=runWithReceipts('passed-log',[
    {id:'v-old',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,log:'FULL_LOG_SHOULD_NOT_BE_LOADED',startedAt:110,finishedAt:120},
    {id:'v-later',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,startedAt:130,finishedAt:140},
  ],'v-old');
  const legacyPassed=runWithReceipts('legacy-passed',[
    {id:'v-legacy',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,legacy:true,startedAt:110,finishedAt:120},
  ],'v-legacy');

  const rows=getTaskBoard([thread('t-log',[passedWithLog]),thread('t-legacy',[legacyPassed])]);
  const passedRow=byRun(rows,'passed-log');
  assert.equal(passedRow.verificationReceipt.recordId,'v-old');
  assert.equal(passedRow.verificationReceipt.state,'passed');
  assert.equal(passedRow.verificationReceipt.exitCode,0);
  assert.equal('log' in passedRow.verificationReceipt,false);
  assert.equal(passedRow.verificationReceipt.legacy,undefined);

  const legacyRow=byRun(rows,'legacy-passed');
  assert.equal(legacyRow.verificationReceipt.recordId,'v-legacy');
  assert.equal(legacyRow.verificationReceipt.legacy,true);
});

test('recent completed view exposes actual execution and bound verification durations without estimate fallbacks',()=>{
  const timedBound=run('timed-bound','completed',{
    createdAt:100,
    startedAt:1000,
    finishedAt:4500,
    verifications:[
      {id:'v-earlier',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'failed',exitCode:1,startedAt:1500,finishedAt:3500},
      {id:'v-bound',kind:'test',workbenchTest:true,scriptId:'npm:test:review',state:'passed',exitCode:0,startedAt:2000,finishedAt:3200,
        reviewStages:{receiptId:'v-bound',stages:{node:{startedAt:2100,finishedAt:2900},'windows-ui':{startedAt:2400,finishedAt:3100}}}},
      {id:'v-followup',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,startedAt:5000,finishedAt:9000},
    ],
    steps:[
      {id:'dev',access:'write',state:'completed',finishedAt:1900},
      {id:'rev',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:'v-bound',finishedAt:4400},
    ],
  });
  const missingStarted=run('missing-started','completed',{
    createdAt:100,
    finishedAt:4000,
    proposalId:'vis-1',
    deliveryChecks:[{state:'passed',checkedAt:4100}],
    verifications:[
      {id:'v-untimed',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,finishedAt:3900},
    ],
    steps:[
      {id:'dev',access:'write',state:'completed',finishedAt:3800},
      {id:'rev',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:'v-untimed',finishedAt:4000},
    ],
  });
  const invalidOrder=run('invalid-order','completed',{
    createdAt:100,
    startedAt:5000,
    finishedAt:4000,
    verifications:[
      {id:'v-bad',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'passed',exitCode:0,startedAt:3000,finishedAt:2000},
    ],
    steps:[
      {id:'rev',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:'v-bad',finishedAt:4000},
    ],
  });

  const rows=getTaskBoard(
    [
      thread('t-timed',[timedBound]),
      thread('t-missing',[missingStarted],[edit('vis-1','missing-started',{state:'accepted',acceptedAt:4200})]),
      thread('t-invalid',[invalidOrder]),
    ],
    {view:'completed'},
  );

  const timedRow=byRun(rows,'timed-bound');
  assert.equal(timedRow.executionDurationMs,3500);
  assert.equal(timedRow.verificationReceipt.recordId,'v-bound');
  assert.equal(timedRow.verificationReceipt.durationMs,1200);
  assert.deepEqual(timedRow.verificationReceipt.stageTimings,[
    {id:'node',label:'Node',durationMs:800},
    {id:'windows-ui',label:'Windows UI',durationMs:700},
  ]);

  const missingRow=byRun(rows,'missing-started');
  assert.equal(missingRow.executionDurationMs,undefined);
  assert.equal(missingRow.verificationReceipt.recordId,'v-untimed');
  assert.equal(missingRow.verificationReceipt.durationMs,undefined);

  const invalidRow=byRun(rows,'invalid-order');
  assert.equal(invalidRow.executionDurationMs,undefined);
  assert.equal(invalidRow.verificationReceipt.recordId,'v-bad');
  assert.equal(invalidRow.verificationReceipt.durationMs,undefined);
});

test('board project options reuse registered groups, pin order, disambiguate same names, and keep removed completed history in all-projects view', async()=>{
  const {projectTeamKey}=require('../core/project-team.cjs');
  const {finalDeliveryCopy}=require('../core/automation-delivery-preview.cjs');
  const {projectGroups,boardProjectOptions}=await import('../ui/project-groups.mjs');
  const projectA='C:\\Work\\A\\素材';
  const projectB='C:\\Work\\B\\素材';
  const activeOnly='C:\\Work\\当前项目';
  const taskProject='C:\\Work\\历史项目';
  const removedProject='C:\\Work\\已移除项目';
  const unassociated=thread('unassociated',[run('u1','completed',{finishedAt:150})]);
  unassociated.project='';
  unassociated.updatedAt=150;
  const activeTaskThread={id:'t-task',title:'任务',project:taskProject,updatedAt:200,runs:[run('r-task','completed',{finishedAt:200})]};
  const removedOutput='已移除项目的历史答复。\n\n完整交付正文。';
  const removedThread={id:'t-removed',title:'已移除任务',project:removedProject,updatedAt:300,runs:[
    run('r-removed','completed',{finishedAt:300,steps:[
      {id:'s-removed',roleId:'developer',access:'read',state:'completed',output:removedOutput},
    ]}),
  ]};

  const groups=projectGroups(
    [unassociated,activeTaskThread,removedThread],
    activeOnly,
    [projectA,projectB,removedProject],
    [projectTeamKey(removedProject)],
    [projectTeamKey(projectB)],
  );
  const options=boardProjectOptions(groups);
  assert.deepEqual(options.map(item=>({key:item.key,path:item.path,label:item.label,pinned:item.pinned})),[
    {key:projectTeamKey(projectB),path:projectB,label:'素材 · B',pinned:true},
    {key:projectTeamKey(taskProject),path:taskProject,label:'历史项目',pinned:false},
    {key:projectTeamKey(projectA),path:projectA,label:'素材 · A',pinned:false},
    {key:projectTeamKey(activeOnly),path:activeOnly,label:'当前项目',pinned:false},
  ]);

  const completedAll=getTaskBoard([activeTaskThread,removedThread],{view:'completed'},[projectTeamKey(removedProject)]);
  assert.deepEqual(completedAll.map(row=>row.runId),['r-removed','r-task']);
  const removedRow=byRun(completedAll,'r-removed');
  assert.equal(removedRow.deliveryExcerpt,'已移除项目的历史答复。…');
  assert.deepEqual(removedRow.deliveryIdentity,{stepId:'s-removed',attempt:1});
  assert.deepEqual(finalDeliveryCopy(removedThread,removedRow.runId),{
    threadId:removedRow.threadId,runId:removedRow.runId,...removedRow.deliveryIdentity,output:removedOutput,
  });
  const currentAll=getTaskBoard([{...removedThread,runs:[run('r-fail','failed')]}],{},[projectTeamKey(removedProject)]);
  assert.deepEqual(currentAll,[]);
});

test('completed task board excerpts and full copies reuse final delivery selection rules across runs',()=>{
  const {finalDeliveryExcerpt,finalDeliveryCopy}=require('../core/automation-delivery-preview.cjs');
  const longText='第一段核心交付内容，包含详细说明。'.repeat(20)+'\n\n第二段补充细节。';
  const multiRoleRun=run('run-multi','completed',{finishedAt:500,steps:[
    {id:'s-plan',kind:'plan',roleId:'manager',state:'completed',output:'计划内容'},
    {id:'s-dev',kind:'work',roleId:'developer',state:'completed',output:'开发中途意见'},
    {id:'s-rev',kind:'review',roleId:'reviewer',state:'completed',verdict:'pass',output:'审查通过意见'},
    {id:'s-sum',attempt:2,kind:'summary',roleId:'manager',state:'completed',output:longText},
  ]});
  const singleRoleRun=run('run-single','completed',{finishedAt:400,steps:[
    {id:'s-only',kind:'work',roleId:'developer',state:'completed',output:'单岗最终答复。\n\n附带说明。'},
  ]});
  const handoffOnlyRun=run('run-handoff','completed',{finishedAt:350,steps:[
    {id:'s-handoff',kind:'work',roleId:'developer',state:'completed',handoff:{targetRoleId:'reviewer'},output:'交接给审查员'},
  ]});
  const failedReviewRun=run('run-failed-review','completed',{finishedAt:340,steps:[
    {id:'s-dev',kind:'work',roleId:'developer',state:'completed',output:'开发已完成'},
    {id:'s-rev',kind:'review',roleId:'reviewer',state:'completed',verdict:'fail',output:'审查未通过说明'},
  ]});
  const emptyLegacyRun=run('run-empty','completed',{finishedAt:330,steps:[
    {id:'s-empty',kind:'work',roleId:'developer',state:'completed',output:'   \n  '},
  ]});
  const parallelRun=run('run-parallel','completed',{finishedAt:320,parallel:{state:'unchanged'},steps:[
    {id:'s-p',kind:'work',roleId:'developer',state:'completed',output:'并行分支输出'},
  ]});
  const verificationFailedRun=run('run-verify-fail','completed',{
    finishedAt:310,
    verifications:[{id:'v1',kind:'test',state:'failed',finishedAt:315}],
    steps:[{id:'s-vf',kind:'work',roleId:'developer',state:'completed',output:'不应展示未过验证的回复'}],
  });
  const acceptancePendingRun=run('run-accept-pending','completed',{
    finishedAt:305,
    acceptance:{paths:['a.txt']},
    deliveryCheckPending:true,
    steps:[{id:'s-ap',kind:'work',roleId:'developer',state:'completed',output:'不应展示待验收的回复'}],
  });
  const olderRun=run('run-older','completed',{finishedAt:200,steps:[
    {id:'s-old',kind:'work',roleId:'developer',state:'completed',output:'旧轮次答复'},
  ]});
  const sampleThread=thread('excerpt-thread',[
    olderRun,acceptancePendingRun,verificationFailedRun,parallelRun,emptyLegacyRun,failedReviewRun,handoffOnlyRun,singleRoleRun,multiRoleRun,
  ]);

  const multiExcerpt=finalDeliveryExcerpt(sampleThread,'run-multi');
  assert.ok(multiExcerpt.startsWith('第一段核心交付内容'));
  assert.ok(multiExcerpt.endsWith('…'));
  assert.ok(Array.from(multiExcerpt).length<=160);
  assert.doesNotMatch(multiExcerpt,/第二段补充细节|开发中途意见/);

  assert.equal(finalDeliveryExcerpt(sampleThread,'run-older'),'旧轮次答复');
  assert.equal(finalDeliveryExcerpt(sampleThread,'run-single'),'单岗最终答复。…');
  assert.notEqual(finalDeliveryExcerpt(sampleThread,'run-older'),finalDeliveryExcerpt(sampleThread,'run-single'));
  assert.notEqual(finalDeliveryExcerpt(sampleThread,'run-single'),multiExcerpt);
  assert.equal(finalDeliveryExcerpt(sampleThread,'run-handoff'),'');
  assert.equal(finalDeliveryExcerpt(sampleThread,'run-failed-review'),'');
  assert.equal(finalDeliveryExcerpt(sampleThread,'run-empty'),'');
  assert.equal(finalDeliveryExcerpt(sampleThread,'run-parallel'),'');
  assert.equal(finalDeliveryExcerpt(sampleThread,'run-verify-fail'),'');
  assert.equal(finalDeliveryExcerpt(sampleThread,'run-accept-pending'),'');
  assert.equal(finalDeliveryExcerpt(sampleThread,'missing-run'),'');
  assert.equal(finalDeliveryExcerpt(null,'run-single'),'');

  const completedRows=getTaskBoard([sampleThread],{view:'completed'});
  const summaryRow=byRun(completedRows,'run-multi');
  assert.equal(summaryRow.deliveryExcerpt,multiExcerpt);
  assert.deepEqual(summaryRow.deliveryIdentity,{stepId:'s-sum',attempt:2});
  assert.ok(!JSON.stringify(summaryRow).includes('第二段补充细节。'));
  assert.deepEqual(finalDeliveryCopy(sampleThread,'run-multi'),{
    threadId:sampleThread.id,runId:'run-multi',stepId:'s-sum',attempt:2,output:longText,
  });
  assert.deepEqual(finalDeliveryCopy(sampleThread,'run-single'),{
    threadId:sampleThread.id,runId:'run-single',stepId:'s-only',attempt:1,output:'单岗最终答复。\n\n附带说明。',
  });
  for(const runId of ['run-handoff','run-failed-review','run-empty','run-parallel','run-verify-fail','run-accept-pending','missing-run']) {
    assert.equal(finalDeliveryCopy(sampleThread,runId),null,runId);
  }
  assert.equal(byRun(completedRows,'run-single').deliveryExcerpt,'单岗最终答复。…');
  assert.equal(byRun(completedRows,'run-older').deliveryExcerpt,'旧轮次答复');
  assert.equal(byRun(completedRows,'run-handoff').deliveryExcerpt,undefined);
  assert.equal(byRun(completedRows,'run-failed-review').deliveryExcerpt,undefined);
  assert.equal(byRun(completedRows,'run-empty').deliveryExcerpt,undefined);
  assert.equal(byRun(completedRows,'run-parallel').deliveryExcerpt,undefined);
});

test('recent completed view defers bound verification receipt parsing and excerpt generation until after sorting and slicing top 40',()=>{
  const completedRuns=[];
  for(let index=1;index<=45;index++) {
    const finishedAt=index*100;
    const isTruncated=index<=5;
    const receipt={
      id:`v-${index}`,
      kind:'test',
      workbenchTest:true,
      scriptId:'npm:test:review',
      state:'passed',
      exitCode:0,
      startedAt:finishedAt-40,
      finishedAt:finishedAt-10,
    };
    if(isTruncated) {
      Object.defineProperty(receipt,'log',{
        get(){throw new Error(`do not parse receipt log for truncated run ${index}`);},
      });
    }
    const outputStep=isTruncated
      ? {
          id:'dev',
          kind:'work',
          access:'write',
          state:'completed',
          get output(){throw new Error(`do not read excerpt output for truncated run ${index}`);},
        }
      : {id:'dev',kind:'work',access:'write',state:'completed',output:`第 ${index} 轮最终交付`};
    completedRuns.push(run(`recent-${index}`,'completed',{
      startedAt:finishedAt-80,
      finishedAt,
      verifications:[receipt],
      steps:[
        outputStep,
        {id:'rev',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:`v-${index}`,finishedAt:finishedAt-5},
      ],
    }));
  }

  const legacyTruncated=run('recent-legacy-truncated','completed',{
    finishedAt:50,
    verifications:[{
      id:'v-legacy-old',
      kind:'test',
      workbenchTest:true,
      scriptId:'npm:test',
      state:'passed',
      exitCode:0,
      legacy:true,
      get log(){throw new Error('do not parse legacy receipt log for truncated run');},
    }],
    steps:[
      {id:'rev',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:'v-legacy-old',finishedAt:50},
    ],
  });

  const rows=getTaskBoard(
    [thread('same-name',[...completedRuns,legacyTruncated]),thread('other-project',[run('other-1','completed',{finishedAt:99999})])],
    {view:'completed',project:'C:/projects/same-name'},
  );

  assert.equal(rows.length,40);
  assert.equal(rows[0].runId,'recent-45');
  assert.equal(rows[39].runId,'recent-6');
  assert.equal(byRun(rows,'recent-45').verificationReceipt.recordId,'v-45');
  assert.equal(byRun(rows,'recent-45').verificationReceipt.durationMs,30);
  assert.equal(byRun(rows,'recent-45').deliveryExcerpt,'第 45 轮最终交付');
  assert.equal(byRun(rows,'recent-5'),undefined);
  assert.equal(byRun(rows,'recent-legacy-truncated'),undefined);
  assert.equal(byRun(rows,'other-1'),undefined);
});

test('matched project-quota lastStop shows real stop reason and workbench evidence without leaking stale, resumed, empty, or other-step stops',()=>{
  const {resolveMatchedRecoveryStop}=require('../core/recovery-stop-view.cjs');
  const unsafeDetail='写入步骤在额度受限前存在未完整采集的文件改动，无法确认安全交接，已保守停止。请核对项目改动后再手动继续。';
  const quotaError='Antigravity 个人额度已达上限（Individual quota reached），服务预计 75h7m25s 后恢复。';

  const unsafeStep={
    id:'dev',
    roleId:'developer',
    roleName:'开发工程师',
    provider:'antigravity',
    access:'write',
    state:'failed',
    attempt:1,
    startedAt:100,
    finishedAt:200,
    error:quotaError,
    failure:{kind:'quota',recoverableKind:'quota',title:'当前账号或模型的额度受限'},
    handoffUnsafe:true,
    files:['desktop/ui/TaskBoard.jsx','desktop/ui/Conversation.jsx'],
    changeEvidence:{source:'files',files:['desktop/ui/TaskBoard.jsx','desktop/ui/Conversation.jsx'],fileCount:2,captureComplete:false},
  };
  const unsafeRun=run('quota-unsafe','failed',{
    steps:[unsafeStep],
    recovery:{scope:'project-quota',used:0,events:[],lastStop:{at:210,stepId:'dev',reason:'unsafe-handoff',detail:unsafeDetail}},
  });

  const retriedStaleRun=run('retried-stale','failed',{
    steps:[{
      id:'dev',
      roleId:'developer',
      roleName:'开发工程师',
      provider:'codex',
      access:'write',
      state:'failed',
      attempt:2,
      startedAt:300,
      finishedAt:350,
      error:'工具没有返回有效正文。',
      failure:{kind:'empty',title:'工具未返回最终答复'},
      attemptHistory:[{attempt:1,state:'failed',provider:'antigravity',startedAt:100,finishedAt:200,error:quotaError}],
    }],
    recovery:{scope:'project-quota',used:0,events:[],lastStop:{at:210,stepId:'dev',reason:'unsafe-handoff',detail:unsafeDetail}},
  });

  const otherStepRun=run('other-step','failed',{
    steps:[
      {id:'dev',roleId:'developer',roleName:'开发工程师',state:'completed',startedAt:100,finishedAt:150},
      {id:'rev',roleId:'reviewer',roleName:'审查员',state:'failed',attempt:1,startedAt:160,finishedAt:200,error:'普通错误'},
    ],
    recovery:{scope:'project-quota',used:0,events:[],lastStop:{at:210,stepId:'dev',reason:'unsafe-handoff',detail:unsafeDetail}},
  });

  const resumedRun=run('resumed-ok','completed',{
    finishedAt:400,
    steps:[{id:'dev',roleId:'developer',roleName:'开发工程师',state:'completed',attempt:2,startedAt:300,finishedAt:400}],
    recovery:{
      scope:'project-quota',
      used:1,
      events:[{at:220,stepId:'dev',attempt:2,kind:'project-quota',status:'completed',finishedAt:400}],
      lastStop:{at:210,stepId:'dev',reason:'unsafe-handoff',detail:unsafeDetail},
    },
  });

  const emptyPlainRun=run('empty-plain','failed',{
    steps:[{
      id:'dev',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',
      state:'failed',attempt:1,startedAt:100,finishedAt:200,error:'工具没有返回有效正文。',
      failure:{kind:'empty',title:'工具未返回最终答复'},
    }],
  });

  const unverifiedOnlyRun=run('quota-unverified-only','failed',{
    steps:[{
      id:'dev',
      roleId:'developer',
      roleName:'开发工程师',
      provider:'antigravity',
      access:'write',
      state:'failed',
      attempt:1,
      startedAt:100,
      finishedAt:200,
      error:quotaError,
      failure:{kind:'quota',recoverableKind:'quota',title:'当前账号或模型的额度受限'},
      unverifiedFileChanges:[{committed:true,paths:['desktop/ui/TaskBoard.jsx']}],
    }],
    recovery:{scope:'project-quota',used:0,events:[],lastStop:{at:210,stepId:'dev',reason:'codex-quota',detail:'Codex 最低剩余额度保留线已上调至 30%，未发出这次请求。'}},
  });

  const rows=getTaskBoard([
    thread('t-unsafe',[unsafeRun]),
    thread('t-stale',[retriedStaleRun]),
    thread('t-other',[otherStepRun]),
    thread('t-resumed',[resumedRun]),
    thread('t-empty',[emptyPlainRun]),
    thread('t-unverified-only',[unverifiedOnlyRun]),
  ]);

  const unsafeRow=byRun(rows,'quota-unsafe');
  assert.equal(unsafeRow.status,'attention');
  assert.equal(unsafeRow.stepId,'dev');
  assert.equal(unsafeRow.reason,unsafeDetail);
  assert.deepEqual(unsafeRow.recoveryEvidence,{
    captureIncomplete:true,
    files:['desktop/ui/TaskBoard.jsx','desktop/ui/Conversation.jsx'],
    fileCount:2,
    unverifiedCount:0,
  });

  const unverifiedOnlyRow=byRun(rows,'quota-unverified-only');
  assert.equal(unverifiedOnlyRow.status,'attention');
  assert.equal(unverifiedOnlyRow.stepId,'dev');
  assert.equal(unverifiedOnlyRow.reason,unverifiedOnlyRun.recovery.lastStop.detail);
  assert.deepEqual(unverifiedOnlyRow.recoveryEvidence,{
    captureIncomplete:false,
    files:[],
    fileCount:0,
    unverifiedCount:1,
  });

  assert.equal(byRun(rows,'retried-stale').reason,'工具没有返回有效正文。');
  assert.equal(byRun(rows,'retried-stale').recoveryEvidence,undefined);
  assert.equal(byRun(rows,'other-step').reason,'普通错误');
  assert.equal(byRun(rows,'other-step').recoveryEvidence,undefined);
  assert.equal(byRun(rows,'resumed-ok'),undefined);
  assert.equal(byRun(rows,'empty-plain').reason,'工具没有返回有效正文。');
  assert.equal(byRun(rows,'empty-plain').recoveryEvidence,undefined);

  assert.equal(resolveMatchedRecoveryStop(unsafeRun,unsafeStep)?.detail,unsafeDetail);
  assert.equal(resolveMatchedRecoveryStop(retriedStaleRun,retriedStaleRun.steps[0]),null);
  assert.equal(resolveMatchedRecoveryStop(otherStepRun,otherStepRun.steps[1]),null);
  assert.equal(resolveMatchedRecoveryStop(resumedRun,resumedRun.steps[0]),null);
  assert.equal(resolveMatchedRecoveryStop(emptyPlainRun,emptyPlainRun.steps[0]),null);
});

test('runningProgress reports current step actual provider, confirmed model, requested-only flag, and matched continuation receipt without borrowing',()=>{
  const confirmed=run('confirmed','running',{steps:[
    {id:'plan',kind:'plan',state:'completed',provider:'antigravity',confirmedModel:'gemini-4-pro',startedAt:90,finishedAt:100},
    {id:'dev',kind:'work',roleName:'开发工程师',state:'running',provider:'codex',confirmedModel:'gpt-5.4',
      requestedProfile:{provider:'antigravity',model:'gemini-4-neon'},startedAt:120},
  ]});

  const requestedOnly=run('requested-only','running',{steps:[
    {id:'dev',kind:'work',roleName:'开发工程师',state:'running',provider:'antigravity',model:'gemini-4-neon',
      requestedProfile:{provider:'antigravity',model:'gemini-4-neon'},startedAt:130,
      attemptHistory:[{attempt:1,state:'failed',provider:'codex',confirmedModel:'gpt-5.4'}]},
  ]});

  const requestedDefault=run('requested-default','running',{steps:[
    {id:'dev',kind:'work',roleName:'开发工程师',state:'running',provider:'codex',
      role:{provider:'codex',model:''},startedAt:135},
  ]});

  const legacyUnconfirmed=run('legacy-unconfirmed','running',{steps:[
    {id:'dev',kind:'work',roleName:'开发工程师',state:'running',provider:'codex',model:'gpt-5.4',startedAt:140},
  ]});

  const activeFallback=run('active-fallback','running',{
    steps:[
      {id:'dev',kind:'work',roleName:'开发工程师',state:'completed',provider:'antigravity',confirmedModel:'gemini-4-neon',startedAt:100,finishedAt:150},
      {id:'rev',kind:'review',access:'read',roleName:'审查员',state:'running',attempt:2,provider:'codex',confirmedModel:'gpt-5.4',
        requestedProfile:{provider:'codex',model:'gpt-5.4'},startedAt:200,
        attemptHistory:[{attempt:1,state:'failed',provider:'antigravity',confirmedModel:'gemini-4-neon'}]},
    ],
    recovery:{
      scope:'project-quota',
      used:1,
      events:[{at:190,stepId:'rev',attempt:2,kind:'project-quota',status:'running',
        from:{provider:'antigravity',model:'gemini-4-neon'},to:{provider:'codex',model:'gpt-5.4'}}],
    },
  });

  const staleAttemptReceipt=run('stale-attempt-receipt','running',{
    steps:[
      {id:'dev',kind:'work',roleName:'开发工程师',state:'running',attempt:3,provider:'codex',
        requestedProfile:{provider:'codex',model:'gpt-5.4'},startedAt:250,
        attemptHistory:[
          {attempt:1,state:'failed',provider:'antigravity',confirmedModel:'gemini-4-neon'},
          {attempt:2,state:'failed',provider:'codex',confirmedModel:'gpt-5.4'},
        ]},
    ],
    recovery:{
      scope:'project-quota',
      used:1,
      events:[{at:190,stepId:'dev',attempt:2,kind:'project-quota',status:'running',
        from:{provider:'antigravity',model:'gemini-4-neon'},to:{provider:'codex',model:'gpt-5.4'}}],
    },
  });

  const sameModelRetry=run('same-model-retry','running',{
    steps:[
      {id:'dev',kind:'work',roleName:'开发工程师',state:'running',attempt:2,provider:'codex',confirmedModel:'gpt-5.4',
        requestedProfile:{provider:'codex',model:'gpt-5.4'},startedAt:260},
    ],
    recovery:{
      scope:'automation',
      maxRetries:2,
      used:1,
      events:[{at:255,stepId:'dev',attempt:2,status:'running',reason:'network',
        from:{provider:'codex',model:'gpt-5.4'},to:{provider:'codex',model:'gpt-5.4'}}],
    },
  });

  const manualSource={source:'project-conflict-fallback',attempt:2,fromAttempt:1};
  const manualStep={id:'dev',kind:'work',state:'running',attempt:2,provider:'codex',confirmedModel:'gpt-5.4',startedAt:260};
  const manualFallback=run('manual-fallback','running',{steps:[{...manualStep,projectConflictFallback:manualSource}]});
  const staleManualFallback=run('stale-manual-fallback','running',{steps:[{
    ...manualStep,attempt:3,projectConflictFallback:manualSource,
    attemptHistory:[{attempt:2,state:'failed',projectConflictFallback:manualSource}],
  }]});
  const incompleteManualFallback=run('incomplete-manual-fallback','running',{steps:[{
    ...manualStep,projectConflictFallback:{source:manualSource.source,attempt:2},
  }]});

  const waitingTest=run('waiting-test','running',{
    steps:[
      {id:'dev',kind:'work',state:'completed',provider:'codex',confirmedModel:'gpt-5.4',startedAt:100,finishedAt:150},
      {id:'rev',kind:'review',access:'read',state:'queued',provider:'antigravity',requestedProfile:{provider:'antigravity',model:'gemini-4-neon'}},
    ],
    verifications:[{id:'v1',kind:'test',preReview:true,required:true,scriptId:'npm:test:review',state:'running',startedAt:270}],
  });

  const betweenQueued=run('between-queued','running',{
    steps:[
      {id:'dev',kind:'work',state:'completed',provider:'codex',confirmedModel:'gpt-5.4',startedAt:100,finishedAt:150},
      {id:'rev',kind:'review',access:'read',state:'queued',provider:'antigravity',requestedProfile:{provider:'antigravity',model:'gemini-4-neon'}},
    ],
  });

  const queuedRun=run('queued-run','queued',{
    steps:[{id:'dev',kind:'work',state:'queued',provider:'codex',requestedProfile:{provider:'codex',model:'gpt-5.4'}}],
  });

  const parallelWork=run('parallel-work','completed',{
    steps:[{id:'dev',kind:'work',state:'completed',provider:'codex',confirmedModel:'gpt-5.4',startedAt:100,finishedAt:150}],
    parallel:{state:'ready',checks:[{id:'c1',phase:'combined',state:'running',startedAt:280}]},
  });

  const parallelRunning=run('parallel-running','running',{
    steps:[{id:'dev',kind:'work',roleName:'开发工程师',state:'running',provider:'codex',confirmedModel:'gpt-5.4',startedAt:290}],
    parallel:{state:'running'},
  });

  const rows=getTaskBoard([
    thread('t-confirmed',[confirmed]),
    thread('t-requested',[requestedOnly]),
    thread('t-req-default',[requestedDefault]),
    thread('t-legacy',[legacyUnconfirmed]),
    thread('t-fallback',[activeFallback]),
    thread('t-stale-attempt',[staleAttemptReceipt]),
    thread('t-same-retry',[sameModelRetry]),
    thread('t-manual-fallback',[manualFallback]),
    thread('t-stale-manual-fallback',[staleManualFallback]),
    thread('t-incomplete-manual-fallback',[incompleteManualFallback]),
    thread('t-waiting-test',[waitingTest]),
    thread('t-between',[betweenQueued]),
    thread('t-queued',[queuedRun]),
    thread('t-parallel',[parallelWork]),
    thread('t-parallel-running',[parallelRunning]),
  ]);

  assert.deepEqual(byRun(rows,'confirmed').runningProgress.currentModel,{
    provider:'codex',model:'gpt-5.4',requested:false,fallback:false,
  });
  assert.deepEqual(byRun(rows,'requested-only').runningProgress.currentModel,{
    provider:'antigravity',model:'gemini-4-neon',requested:true,fallback:false,
  });
  assert.deepEqual(byRun(rows,'requested-default').runningProgress.currentModel,{
    provider:'codex',model:'',requested:true,fallback:false,
  });
  assert.deepEqual(byRun(rows,'legacy-unconfirmed').runningProgress.currentModel,{
    provider:'codex',model:'gpt-5.4',requested:true,fallback:false,
  });
  assert.deepEqual(byRun(rows,'active-fallback').runningProgress.currentModel,{
    provider:'codex',model:'gpt-5.4',requested:false,fallback:true,
  });
  assert.deepEqual(byRun(rows,'stale-attempt-receipt').runningProgress.currentModel,{
    provider:'codex',model:'gpt-5.4',requested:true,fallback:false,
  });
  assert.deepEqual(byRun(rows,'same-model-retry').runningProgress.currentModel,{
    provider:'codex',model:'gpt-5.4',requested:false,fallback:false,
  });
  assert.deepEqual(byRun(rows,'manual-fallback').runningProgress.currentModel,{
    provider:'codex',model:'gpt-5.4',requested:false,fallback:false,projectConflictFallback:manualSource,
  });
  assert.equal(byRun(rows,'stale-manual-fallback').runningProgress.currentModel.projectConflictFallback,undefined);
  assert.equal(byRun(rows,'incomplete-manual-fallback').runningProgress.currentModel.projectConflictFallback,undefined);
  assert.equal(byRun(rows,'waiting-test').runningProgress.currentModel,undefined);
  assert.equal(byRun(rows,'between-queued').runningProgress.currentModel,undefined);
  assert.equal(byRun(rows,'queued-run').runningProgress,undefined);
  assert.equal(byRun(rows,'parallel-work').runningProgress.currentModel,undefined);
  assert.equal(byRun(rows,'parallel-running').runningProgress.currentModel,undefined);
});


test('conflictFiles attaches diffFile only when the failed step itself has a readable workbench diff for that confirmed conflict file',()=>{
  const longSegment='deeply-nested-segment-'.repeat(12);
  const longRelative=`desktop/ui/${longSegment}LongTarget.jsx`;
  const patch=(file,label)=>[
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -1,2 +1,2 @@',
    ' context',
    `-${label}-before`,
    `+${label}-after`,
  ].join('\n');
  const conflictFailure={kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']};

  const withReadableDiff=run('conflict-with-diff','failed',{
    steps:[
      {
        id:'prev-step',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',state:'completed',
        diff:[patch('desktop/ui/UnmatchedOtherStep.jsx','other-step'),patch('desktop/ui/TaskBoard.jsx','prev-step')].join('\n'),
      },
      {
        id:'failed-step',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
        failure:conflictFailure,
        changeEvidence:{source:'workspace'},
        unverifiedFileChanges:[
          {status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
          {status:'conflict',conflictStage:'permission-check',conflictReason:'appeared',paths:['desktop/ui/UnmatchedOtherStep.jsx']},
          {status:'conflict',conflictStage:'commit-write',conflictReason:'version-changed',paths:[longRelative]},
        ],
        diff:[
          patch('C:/projects/diff-project/desktop/ui/TaskBoard.jsx','failed-step'),
          patch(longRelative,'long-target'),
        ].join('\n'),
      },
    ],
  });

  const filesOnlyWithText=run('conflict-files-only','failed',{
    steps:[{
      id:'failed-files-only',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
      failure:conflictFailure,
      files:['desktop/ui/TaskBoard.jsx'],
      changeEvidence:{source:'files',files:['desktop/ui/TaskBoard.jsx']},
      unverifiedFileChanges:[
        {status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
      ],
      diff:patch('desktop/ui/TaskBoard.jsx','should-ignore-files-only'),
    }],
  });

  const cliReportedWithText=run('conflict-cli-reported','failed',{
    steps:[{
      id:'failed-cli',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
      failure:conflictFailure,
      changeEvidence:{source:'cli'},
      unverifiedFileChanges:[
        {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
      ],
      diff:patch('desktop/ui/TaskBoard.jsx','should-ignore-cli-reported'),
    }],
  });

  const unmarkedSourceWithText=run('conflict-unmarked','failed',{
    steps:[{
      id:'failed-unmarked',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
      failure:conflictFailure,
      unverifiedFileChanges:[
        {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
      ],
      diff:patch('desktop/ui/TaskBoard.jsx','should-ignore-unmarked'),
    }],
  });

  const workspaceExcerpt=run('conflict-workspace-excerpt','failed',{
    steps:[{
      id:'failed-excerpt',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
      failure:conflictFailure,
      changeEvidence:{source:'workspace',captureComplete:false,excerpt:true},
      unverifiedFileChanges:[
        {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
      ],
      diff:[
        '--- a/desktop/ui/TaskBoard.jsx',
        '+++ b/desktop/ui/TaskBoard.jsx',
        '@@ 原文件第 12 行附近 @@',
        '-excerpt-before',
        '+excerpt-after',
      ].join('\n'),
    }],
  });

  const rows=getTaskBoard([
    {id:'diff-project',title:'diff-project',project:'C:/projects/diff-project',runs:[withReadableDiff]},
    thread('files-only',[filesOnlyWithText]),
    thread('cli-reported',[cliReportedWithText]),
    thread('unmarked',[unmarkedSourceWithText]),
    thread('workspace-excerpt',[workspaceExcerpt]),
  ]);

  const diffRow=byRun(rows,'conflict-with-diff');
  assert.equal(diffRow.stepId,'failed-step');
  assert.equal(diffRow.conflictFiles[0].file,'desktop/ui/TaskBoard.jsx');
  assert.equal(diffRow.conflictFiles[0].diffFile,'desktop/ui/TaskBoard.jsx');
  assert.equal(diffRow.conflictFiles[1].file,'desktop/ui/UnmatchedOtherStep.jsx');
  assert.equal(diffRow.conflictFiles[1].diffFile,undefined);
  assert.ok(diffRow.conflictFiles[2].file.includes('…'));
  assert.equal(diffRow.conflictFiles[2].diffFile,longRelative);

  for(const [runId,expectedStage] of [
    ['conflict-files-only','发生阶段：提交写入'],
    ['conflict-cli-reported','发生阶段：编辑授权检查'],
    ['conflict-unmarked','发生阶段：编辑授权检查'],
  ]) {
    assert.deepEqual(byRun(rows,runId).conflictFiles,[{
      file:'desktop/ui/TaskBoard.jsx',
      stageLabel:expectedStage,
      reasonLabel:'具体变化：文件内容已变化',
    }],runId);
  }

  assert.deepEqual(byRun(rows,'conflict-workspace-excerpt').conflictFiles,[{
    file:'desktop/ui/TaskBoard.jsx',
    stageLabel:'发生阶段：编辑授权检查',
    reasonLabel:'具体变化：文件内容已变化',
    diffFile:'desktop/ui/TaskBoard.jsx',
  }]);
});
