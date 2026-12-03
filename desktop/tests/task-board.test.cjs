'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getTaskBoard}=require('../core/task-board.cjs');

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
