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
    title:'第一行 第二行',updatedAt:120,stepId:'current',detail:'开发工程师'});
  assert.equal(rows[0].panel,'verification');
  assert.equal(rows[0].status,'running');
  assert.equal(rows[2].stepId,'first');
  assert.equal(rows[2].status,'queued');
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

test('current validation failures can be reopened and stale closed runs leave the review queue',()=>{
  const failed=run('bad-delivery','failed',{deliveryChecks:[{state:'failed',checkedAt:222}]});
  const branch=run('bad-branch','failed',{parallel:{state:'failed'},steps:[{id:'fix',state:'failed',failure:{kind:'delivery'}}]});
  const rowSet=[thread('reports',[failed]),thread('branches',[branch])];
  const initial=getTaskBoard(rowSet);
  assert.equal(byRun(initial,'bad-delivery').status,'review');
  assert.equal(byRun(initial,'bad-branch').stepId,'fix');
  assert.equal(byRun(initial,'bad-branch').kind,'parallel');
  rowSet[0].runs.push(run('later','completed'));
  rowSet[1].runs.push(run('onward','queued'));
  assert.deepEqual(getTaskBoard(rowSet).map(row=>row.runId),['onward']);
});

test('failed and interrupted steps open their exact destinations and older attempts leave attention',()=>{
  const failed=run('cli','failed',{steps:[{id:'dev',state:'completed'},{id:'check',state:'failed',roleName:'审查员',finishedAt:190}]});
  const stopped=run('stopped','interrupted',{steps:[{id:'writer',state:'interrupted'}]});
  const revised=run('draft','failed',{proposalId:'landing'});
  const historical=thread('old',[run('retired','failed'),run('resolved','completed')]);
  const rows=getTaskBoard([thread('app',[failed]),thread('shop',[stopped]),thread('visual',[revised],[edit('landing','draft',{state:'failed'})]),historical]);
  assert.deepEqual(rows.map(row=>row.status),['attention','attention','attention']);
  assert.equal(byRun(rows,'cli').stepId,'check');
  assert.equal(byRun(rows,'stopped').stepId,'writer');
  assert.equal(byRun(rows,'draft').panel,'preview');
  assert.equal(byRun(rows,'draft').proposalId,'landing');
  assert.equal(byRun(rows,'retired'),undefined);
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
    thread('failed',[pending('rejected',{verdict:'fail'})]),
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
  assert.equal(byRun(rows,'rejected').panel,undefined);
  assert.equal(byRun(rows,'rejected').stepId,'reviewer');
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
  assert.equal(all.at(-1).runId,'main-3');
  assert.deepEqual(getTaskBoard(records,{view:'completed',project:'c:\\PROJECTS\\archive\\'}),[{
    id:'archive/early',threadId:'archive',runId:'early',kind:'run',status:'completed',project:archive.project,title:'首轮实际交付',updatedAt:140,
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

  const boardRows=getTaskBoard([thread('readonly',[
    singleAnalysis,multiReadOnly,
    run('verified-board','completed',{
      finishedAt:335,requiredTest:'npm:test:review',
      steps:[lazyStep('vb1'),lazyStep('vb2',{roleId:'reviewer',roleName:'审查员'})],
      verifications:[lazyTest({id:'req-board',finishedAt:332})],
    }),
    nonWorkbenchReceipt,mixedWrite,unknownAccess,legacyNoSteps,onlySkipped,
    parallelRun,visualRun,workflowField,workflowSourceId,workflowSourceKind,
    ...legacyInvalidStepStates,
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
