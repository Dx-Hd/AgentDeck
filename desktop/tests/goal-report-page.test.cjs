'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reports,windowFor}=require('../core/goal-report-page.cjs');
const {goalMarkdown}=require('../core/workflow-goal.cjs');
const {getTaskBoard}=require('../core/task-board.cjs');
const {deviceSummary}=require('../core/device-decisions.cjs');
const {evidenceRun}=require('../core/project-evidence-view.cjs');
const {ActivityIndex}=require('../core/team-activity.cjs');
const {workspace,file,check,acceptance,proposal,review}=require('./fixtures/long-goal.cjs');

test('goal reports paginate before asking for details, never mix same-name projects and preserve the legacy full list',()=>{
  const project='C:\\one\\shop',other='C:\\two\\shop';
  const rows=Array.from({length:47},(_,i)=>({id:'r'+i,startedAt:5000+Math.floor(i/2),goal:{state:'paused'}}));
  const thread={id:'local',project,runs:rows};
  const threads=new Map([[thread.id,thread],['foreign',{project:other,get runs(){assert.fail('unrelated history');}}]]);
  const engine={store:{threads,isProjectRemoved:()=>false}};
  let reads=0;
  const make=(thread,run)=>{reads++;return {id:run.id,thread:thread.id,at:run.startedAt};};
  const read=query=>reports(engine,project,query,make);
  const expected=read({project});
  assert.equal(expected.length,47);
  assert.equal(reads,47);
  reads=0;
  const collected=[];
  for(let offset=0;offset<50;offset+=5) {
    const batch=read({offset,limit:5});
    assert.equal(batch.total,47);
    assert.equal(batch.offset,offset);
    assert.equal(batch.limit,5);
    assert.deepEqual(batch.rows,expected.slice(offset,offset+5));
    collected.push(...batch.rows);
    assert.equal(reads,collected.length);
  }
  assert.deepEqual(collected,expected);
  assert.equal(new Set(collected.map(item=>item.id)).size,47);
  assert.deepEqual(read({offset:50,limit:5}).rows,[]);
  for(const bad of [{offset:-1},{offset:2.5},{limit:0},{limit:21},{limit:'5'},{state:'other'},{period:'future'},
      {period:'date',date:'2027-02-29'},{period:'date',date:null},{date:'2026-11-11'}]) assert.throws(()=>read(bad));
  engine.store.isProjectRemoved=()=>true;
  assert.deepEqual(read({project}),[]);
  assert.equal(read({offset:0}).total,0);
  assert.equal(reads,47);
});

test('night and calendar filters use local time, spanning work, inclusive start and exclusive end',()=>{
  const local=(day,hour,minute=0)=>+new Date(2028,1,day,hour,minute);
  const day=local(29,11);
  assert.deepEqual(windowFor('night',null,day),{start:local(28,20),end:local(29,8)});
  assert.deepEqual(windowFor('night',null,local(29,20)),{start:local(29,20),end:local(30,8)});
  assert.deepEqual(windowFor('date','2028-02-29',day),{start:local(29,0),end:local(30,0)});
  const project='C:\\shop';
  const runs=[
    ['before',local(28,18),local(28,19)],['cross',local(28,18),local(28,21)],['open',local(28,17),undefined,'running'],
    ['atStart',local(28,20),local(28,20)],['atEnd',local(29,8),local(29,8)],['early',local(29,7),local(29,7)],
    ['cancelled',local(29,2),local(29,3),'cancelled'],['future',local(29,23),undefined,'queued'],
  ].map(([id,startedAt,finishedAt,state='paused'])=>({id,startedAt,finishedAt,goal:{state}}));
  const engine={store:{threads:new Map([['key',{project,runs}]]),isProjectRemoved:()=>false}};
  const read=(period,state='all',date)=>reports(engine,project,{period,date,state,limit:5},(_,run)=>run.id,day).rows;
  assert.deepEqual(read('night'),['early','cancelled','atStart','cross','open']);
  assert.deepEqual(read('night','pending'),['early','atStart','cross']);
  assert.deepEqual(read('night','active'),['open']);
  assert.deepEqual(read('night','finished'),['cancelled']);
  assert.deepEqual(read('date','all','2028-02-29'),['atEnd','early','cancelled','open']);
});

test('an open goal filter rolls over at local night, future date and the first off-page expiry without reading more reports',()=>{
  const project='C:\\shop',at=(day,hour,ms=0)=>+new Date(2028,1,day,hour,0,0,ms);
  const now=at(29,20)-1;
  const runs=[['open',at(27,10),undefined,'running'],['early',now-86400000,now-86400000],
    ['late',at(28,20),now-1]].map(([id,startedAt,finishedAt,state='paused'])=>({id,startedAt,finishedAt,goal:{state}}));
  const engine={store:{threads:new Map([['key',{project,runs}]]),isProjectRemoved:()=>false}};
  let reads=0;
  const read=(period,time=now,date)=>reports(engine,project,{period,date,limit:1},(_,run)=>{reads++;return run.id;},time);
  const recent=read('recent');
  assert.equal(recent.total,3);
  assert.deepEqual(recent.rows,['late']);
  assert.equal(recent.refreshAt,now+1);
  assert.equal(reads,1);
  assert.equal(read('recent',recent.refreshAt).total,2);
  const night=read('night');
  assert.equal(night.refreshAt,at(29,20));
  assert.equal(night.total,2);
  const next=read('night',night.refreshAt);
  assert.equal(next.refreshAt,at(30,20));
  assert.deepEqual(next.rows,['open']);
  const future=read('date',now,'2028-03-01');
  assert.equal(future.total,0);
  assert.equal(future.refreshAt,at(30,0));
  assert.deepEqual(read('date',future.refreshAt,'2028-03-01').rows,['open']);
  assert.equal(read('date',now,'2028-02-28').refreshAt,undefined);
  assert.equal(read('all').refreshAt,undefined);
});

test('two rules for one workflow remain distinguishable and keep their late review and failed test visible',async t=>{
  const f=await workspace(t,{testBody:"require('node:test')('标题',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('title.txt','utf8'),'完成'));"});
  const when=Date.now()-15000;
  const source=(name,at)=>({kind:'automation',trigger:'schedule',name,at,id:'rule-'+at,occurrence:'schedule:'+at});
  const options={acceptance:acceptance(file,check)};
  f.handler=kind=>{if(kind==='review') throw Error('本地模拟审查未完成');return proposal();};
  await f.start(options,source('第一项核验',when));
  await f.settle();
  const interrupted=f.report();
  assert.ok(interrupted.items.every(item=>item.state==='passed'));
  assert.equal(interrupted.state,'paused');
  assert.ok(interrupted.todo.length>0);
  const stopped=goalMarkdown(f.thread(),f.run());
  for(const value of [interrupted.name,'第一项核验',interrupted.runId,'定时']) assert.ok(stopped.includes(value),value);
  assert.doesNotMatch(stopped,/无待核对的必需项/);
  let edits=0;
  f.handler=kind=>kind==='review'?review():proposal(++edits===1?'未通过':'完成');
  await f.start(options,source('第二项核验',when+1000));
  await f.settle();
  const all=f.engine.goalOverview({project:f.project});
  assert.equal(all.length,2);
  const [passed,paused]=all;
  assert.deepEqual(paused.origin,{kind:'schedule',ruleName:'第一项核验',at:when});
  assert.deepEqual(passed.origin,{kind:'schedule',ruleName:'第二项核验',at:when+1000});
  assert.deepEqual(passed.rounds.map(row=>row.state),['failed','passed']);
  assert.deepEqual(passed.rounds[0].failedItems,[file.text,check.text]);
  assert.deepEqual(passed.rounds[1].failedItems,[]);
  assert.equal(passed.canAdopt,true);
  const markdown=goalMarkdown(f.thread(),f.run());
  assert.match(markdown,/第 1 轮 · 失败/);
  assert.ok(markdown.includes('失败项 · '+file.text+'、'+check.text));
  assert.match(markdown,/第 2 轮 · 通过/);
  assert.match(markdown,/第 1 轮 · node:test.*进程退出码 1/);
  assert.match(markdown,/第 2 轮 · node:test.*进程退出码 0/);
  for(const receipt of passed.checks) assert.ok(markdown.includes(receipt.id));
  const page=state=>f.engine.goalOverview({project:f.project,offset:0,limit:5,state});
  assert.deepEqual(page('all').rows,all);
  assert.deepEqual(page('pending').rows,all);
  assert.deepEqual(page('finished').rows,[]);
  assert.equal(page('active').total,0);
  assert.equal(await f.read(),'待办');
});

test('a partial goal history must neither abort startup nor mask intact reports on the same page',async t=>{
  const f=await workspace(t);
  await f.start({});
  await f.settle();
  const first=f.ids;
  await f.start({});
  await f.settle();
  const old=f.store.readArchivedThread(f.ids.threadId),count=f.calls.length;
  const snapshots=[
    run=>{delete run.goal.rounds;},
    run=>{delete run.goal.config;},
    run=>{delete run.workflow;},
    run=>{run.goal.actions=null;run.goal.state='running';},
    run=>{run.goal.actions=[null];run.goal.state='running';},
    run=>{run.goal.rounds=[null];},
  ];
  for(const mutate of snapshots) {
    const partial=structuredClone(old);
    mutate(partial.runs[0]);
    await f.reopen(partial);
    const page=state=>f.engine.goalOverview({project:f.project,offset:0,limit:5,state});
    const all=page('all');
    assert.equal(all.total,2);
    const intact=all.rows.find(row=>row.runId===first.runId);
    assert.ok(intact.canAdopt && intact.state==='passed');
    const limited=all.rows.find(row=>row.runId===f.ids.runId);
    assert.equal(limited.state,'unverified');
    assert.equal(limited.incomplete,true);
    assert.ok(limited.todo.length && !limited.canResume && !limited.canAdopt && !limited.canConfirm);
    assert.equal(page('active').total,0);
    assert.equal(page('pending').total,2);
    assert.equal(f.engine.threadDetail(f.ids.threadId).runs[0].goal.incomplete,true);
    const original=f.store.readArchivedThread(f.ids.threadId);
    assert.deepEqual(original.runs[0].goal,partial.runs[0].goal);
    assert.equal(getTaskBoard([original])[0].status,'review');
    assert.throws(()=>goalMarkdown(original,original.runs[0]),/记录不完整/);
    for(const action of ['resume','confirm','adopt']) await assert.rejects(f.change(action),/记录不完整/);
    assert.equal(f.calls.length,count);
    assert.equal(await f.read(),'待办');
  }
  await f.reopen(old);
  assert.equal(f.report().canAdopt,true);
});

test('an invalidated goal cannot advertise adoption in the task board, work activity, report, Markdown or mobile summary',async t=>{
  const f=await workspace(t);
  await f.start({});
  await f.settle();
  assert.equal(f.report().canAdopt,true);
  const healthy=f.store.readArchivedThread(f.ids.threadId);
  for(const alter of [
    run=>{run.goal.remaining++;},
    run=>{run.steps.findLast(step=>step.goalReview).verdict='unverified';},
    run=>{run.deliveryChecks=[];},
  ]) {
    const changed=structuredClone(healthy);
    alter(changed.runs[0]);
    await f.reopen(changed);
    const thread=f.thread(),run=f.run();
    const record=f.report();
    assert.equal(record.state,'unverified');
    assert.equal(record.canAdopt,false);
    assert.doesNotMatch(record.next,/采纳/);
    assert.ok(record.todo.length>0);
    assert.doesNotMatch(goalMarkdown(thread,run),/下一步 · .*采纳/);
    assert.equal(getTaskBoard([thread])[0].status,'review');
    const live=new ActivityIndex(f.store).query({project:f.project}).rows;
    assert.ok(live.length>0 && live.every(row=>!row.blocker.includes('采纳')));
    const phone=deviceSummary(thread,evidenceRun(thread,run),{unverified:0,failed:0},Date.now());
    assert.ok(phone.risks.includes('待补证') && !phone.risks.includes('待本机采纳'));
    await assert.rejects(f.change('adopt'));
    assert.equal(await f.read(),'待办');
    assert.equal(run.goal.state,'passed','显示投影不得替换历史原始状态');
  }
});
