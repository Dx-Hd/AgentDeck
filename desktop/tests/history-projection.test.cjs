'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

test('历史摘要区分执行状态与缺证，搜索可按原路径定位逐项配置及不同轮次的证据',()=>{
  const {HistoryProjection}=require('../core/history-projection.cjs');
  const {searchContent}=require('../core/history-search-content.cjs');
  const run={id:'run',state:'failed',acceptance:{version:1,items:[
    {id:'file',kind:'file',text:'文件要求',path:'结果.md',required:true},
    {id:'page',kind:'browser',text:'网络分支',url:'http://localhost',required:true,steps:[
      {action:'fill',selector:'#search',value:'私密输入'},{action:'assertText',selector:'#error',value:'网络错误'}]},
  ]},deliveryChecks:[
    {checkedAt:10,state:'failed',items:[{id:'page',state:'failed',detail:'旧分支错误'}]},
    {checkedAt:20,state:'unverified',items:[{id:'page',state:'unverified',verificationId:'browser-id',detail:'未执行'},
      {id:'file',state:'passed',sha256:'摘要'}]},
  ]};
  const thread={id:'thread',project:'C:/project',runs:[run]};
  const history=new HistoryProjection({threads:new Map([[thread.id,thread]])});
  const summary=history.summary(thread.id);
  assert.equal(summary.latestRunState,'failed');
  assert.equal(summary.latestDeliveryState,'unverified');
  assert.doesNotMatch(JSON.stringify(summary),/网络分支|browser-id/);
  const entries=searchContent(thread);
  for(const value of ['文件要求','结果.md','网络分支','网络错误','旧分支错误','未执行','browser-id','摘要']) {
    const {location}=entries.find(entry=>entry.value===value);
    assert.equal(location.scope,'delivery');
    assert.equal(location.valuePath.reduce((object,key)=>object[key],thread),value);
  }
  assert.equal(entries.find(entry=>entry.value==='旧分支错误').location.recordId,'10');
  assert.equal(entries.find(entry=>entry.value==='未执行').location.recordId,'20');
  assert.ok(!entries.some(entry=>entry.value==='私密输入'));
});

async function fixture(t,adapters={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-history-')),project=path.join(root,'project'),database=path.join(root,'workspace.sqlite');
  await fs.mkdir(project);
  const store=new Store(database);
  store.set('project',project);
  const events=[];
  const engine=new Engine(store,adapters,(...args)=>events.push(args));
  t.after(async()=>{try {await engine.stop();} finally {store.close();await fs.rm(root,{recursive:true,force:true});}});
  return {project,database,store,events,engine};
}
const record=(id,project,updatedAt,runs=[])=>({id,title:id,project,createdAt:updatedAt-1,updatedAt,runs});
const run=(id,state='completed')=>({id,state,createdAt:100,steps:[]});
const step=id=>({id,state:'completed',roleId:'developer',provider:'codex',model:'m1',access:'write',sessionId:'session-1',output:'selected answer',role:{provider:'codex',model:'m1'}});
async function until(predicate) {
  const end=Date.now()+6000;
  while(!predicate()) {if(Date.now()>end) throw new Error('等待测试任务超时');await delay(10);}
}

test('the index and globals skip unrelated step and output getters; one selected detail retains the previous full and light snapshot shapes',async t=>{
  const {project,store,engine}=await fixture(t);
  const heavy=record('unrelated',project,20,[{...run('huge'),steps:[{...step('archive'),output:'s'.repeat(150000)}]},run('archive-2')]);
  const current=record('selected',project,25,[{...run('parallel'),roles:[{prompt:'internal'}],steps:[step('s')],
    source:{kind:'automation',id:'rule',name:'定时验收',prompt:'private source',recoveryPolicy:{maxRetries:2}},
    parallel:{state:'applied',checks:[{state:'passed',log:'full verification log'}],
      review:{reviewKey:'k',diff:'combined diff',branches:[{id:'s',files:['p.go'],diff:'full branch diff'}]}}}]);
  current.visualEdits=[{id:'visual',reviewDiff:{diff:'cached'}}];
  current.sessionContexts={[JSON.stringify(['','codex','session-1'])]:{contextUsage:{used:5,capacity:15}}};
  store.save(heavy);store.save(current);
  const full=engine.snapshot().threads.find(t=>t.id==='selected'),light=engine.snapshot(true).threads.find(t=>t.id==='selected');
  assert.equal(full.runs[0].parallel.checks[0].log,'full verification log');
  assert.equal(full.runs[0].parallel.review.branches[0].diff,'full branch diff');
  assert.ok(!('log' in light.runs[0].parallel.checks[0]));assert.ok(!('diff' in light.runs[0].parallel.review));
  assert.ok(!('diff' in light.runs[0].parallel.review.branches[0]));assert.ok(!('sessionContexts' in full));
  assert.ok(!('roles' in full.runs[0]));assert.ok(!('role' in full.runs[0].steps[0]));assert.ok(!('reviewDiff' in full.visualEdits[0]));
  assert.deepEqual(full.runs[0].steps[0].contextUsage,{used:5,capacity:15});assert.equal(full.runs[0].steps[0].requestedProfile.model,'m1');
  Object.defineProperty(heavy.runs[0].steps[0],'output',{get(){throw new Error('unrelated output was read');}});
  Object.defineProperty(heavy.runs[1],'steps',{get(){throw new Error('unrelated steps were visited');}});
  const index=engine.threadIndex();
  assert.deepEqual(index.map(r=>r.id),['selected','unrelated']);
  assert.deepEqual(Object.keys(index[0]).sort(),['id','title','project','searchProjectKey','createdAt','updatedAt','runCount','active','firstRun','latestRunState'].sort());
  assert.deepEqual(index[0].firstRun,{id:'parallel',createdAt:100,state:'completed',source:{kind:'automation',id:'rule',name:'定时验收'}});
  assert.equal(engine.threadSummary('selected'),index[0]);
  const scanning=t.mock.method(store.threads,'values',()=>{throw new Error('unexpected full-history scan');});
  try {
    assert.equal(engine.threadIndex(),index);
    assert.deepEqual(Object.keys(engine.globals()).sort(),['version','project','selectedProjects','roles','projectTeams','removedProjects','pinnedProjects','tools','connectionChecks'].sort());
    assert.deepEqual(engine.globals().pinnedProjects,[]);
    assert.deepEqual(engine.threadDetail('selected'),light);assert.deepEqual(engine.threadDetail('selected',false),full);
    assert.equal(engine.threadDetail('absent'),null);assert.equal(engine.threadSummary('absent'),null);
  } finally {scanning.mock.restore();}
  engine.pinProject(project,true);
  assert.deepEqual(engine.globals().pinnedProjects,[projectTeamKey(project)]);
  engine.pinProject(project,false);
  assert.deepEqual(engine.globals().pinnedProjects,[]);
});

test('the sorted cache observes same-millisecond saves, legacy direct writes, equal-size replacement, and reopened SQLite rows',async t=>{
  const {project,database,store,events,engine}=await fixture(t);
  const a=record('a',project,5,[run('a1')]),b=record('b',project,5);
  store.save(a);store.save(b);
  engine.threadSummary('b');
  const first=engine.threadIndex();assert.deepEqual(first.map(r=>r.id),['a','b']);assert.equal(first[1].firstRun,null);
  assert.equal(first[1].latestRunState,null);
  const clock=t.mock.method(Date,'now',()=>600);
  try {
    a.runs[0].state='queued';engine.save(a);
    const queued=engine.threadIndex();assert.equal(queued[0].active,true);assert.equal(queued[0].updatedAt,600);assert.equal(queued[1],first[1]);
    a.runs[0].state='completed';a.title='new title';engine.save(a);
    assert.deepEqual(events,[['a'],['a']]);
    const completed=engine.threadIndex();assert.notEqual(completed,queued);assert.equal(completed[0].active,false);assert.equal(completed[0].firstRun.state,'completed');
    assert.equal(completed[0].title,'new title');assert.equal(completed[0].updatedAt,600);assert.equal(queued[0].firstRun.state,'queued');
    a.runs[0].state='failed';
    a.runs.push(run('a2','failed'));engine.save(a);
    const failed=engine.threadIndex();
    assert.equal(failed[0].latestRunState,'failed');
    a.runs[1].state='completed';engine.save(a);
    const followed=engine.threadIndex();
    assert.notEqual(followed,failed);
    assert.deepEqual(followed[0].firstRun,failed[0].firstRun);
    assert.equal(followed[0].updatedAt,failed[0].updatedAt);
    assert.equal(followed[0].firstRun.state,'failed');
    assert.equal(followed[0].latestRunState,'completed');
    assert.equal(failed[0].latestRunState,'failed');
    b.runs.push({...run('b1'),source:{kind:'plugin',id:'private-plugin'}});b.title='legacy direct write';store.save(b);
    assert.deepEqual(engine.threadIndex()[1].firstRun,{id:'b1',createdAt:100,state:'completed'});assert.equal(engine.threadIndex()[1].title,b.title);
    store.db.prepare('DELETE FROM threads WHERE id=?').run('b');store.threads.delete('b');
    store.save(record('new',project,700));
    assert.deepEqual(engine.threadIndex().map(t=>t.id),['new','a']);assert.equal(engine.threadSummary('b'),null);
  } finally {clock.mock.restore();}
  const reopened=new Store(database);
  try {
    const upgraded=new Engine(reopened,{});
    assert.deepEqual(upgraded.threadIndex(),engine.threadIndex());
    assert.equal(upgraded.threadDetail('a').title,'new title');assert.equal(upgraded.threadDetail('new').runs.length,0);
  } finally {reopened.close();}
});

test('concurrent reads track only their requested thread and a busy project publishes one targeted eligibility change per transition',async t=>{
  const input=Promise.withResolvers(),reply=Promise.withResolvers(),read=Promise.withResolvers(),telemetry=Promise.withResolvers();
  const {project,store,events,engine}=await fixture(t,{runStep:call=>{input.resolve(call);return reply.promise;},readContext:()=>{read.resolve();return telemetry.promise;}});
  const existing=record('review',project,2,[{...run('review0'),steps:[step('s')],acceptance:{path:'report.txt'},deliveryChecks:[{state:'passed',checkedAt:1}]}]);
  store.save(existing);await fs.writeFile(path.join(project,'report.txt'),'done');
  assert.equal(engine.threadDetail('review').runs[0].deliveryActions.canRecheck,true);
  const ids=await engine.send({text:'请 @开发工程师 更新交付。'});await input.promise;
  assert.equal(engine.threadDetail('review').runs[0].deliveryActions.canRecheck,false);
  const reads=await Promise.all(Array.from({length:12},(_,i)=>Promise.resolve().then(()=>i%2?engine.threadSummary(ids.threadId):engine.threadDetail('review'))));
  assert.ok(reads.every((item,i)=>item.id===(i%2?ids.threadId:'review')));
  assert.ok(events.every(([id])=>id===ids.threadId));assert.deepEqual(events.filter(args=>args.length===2),[[ids.threadId,project]]);
  reply.resolve({text:'完成'});await until(()=>!engine.active.size);
  assert.equal(engine.threadDetail('review').runs[0].deliveryActions.canRecheck,true);
  assert.deepEqual(events.filter(args=>args.length===2),[[ids.threadId,project],[ids.threadId,project]]);
  events.length=0;
  const ctx=engine.readContext({threadId:'review',runId:'review0',stepId:'s',expectedSessionId:'session-1'});
  await read.promise;assert.equal(engine.threadDetail('review').contextAction,'read');assert.deepEqual(events,[['review']]);
  telemetry.resolve({contextUsage:{used:9,capacity:10}});await ctx;
  assert.deepEqual(events,[['review'],['review']]);assert.equal(engine.threadDetail('review').contextAction,undefined);
  events.length=0;await engine.recheckDelivery({threadId:'review',runId:'review0'});
  assert.deepEqual(events,[['review',project],['review'],['review',project]]);
  events.length=0;await engine.setProject(project);engine.saveRole({...store.roles[0],prompt:'manager role'});
  assert.deepEqual(events,[[],[]]);
});
