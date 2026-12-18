'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

const project=i=>'D:\\work\\team-'+i+'\\sample';
const query={view:'projects',limit:20};

function setup(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE event_inbox_v1(projectKey TEXT,state TEXT,rule TEXT,priority TEXT)');
  const threads=new Map();
  let logReads=0;
  const getter={get(){logReads++;return '未展开的正文和完整工作台日志。'.repeat(20000);}};
  for(let i=0;i<43;i++) {
    const id='task-'+i;
    const state=i===0?'failed':i===1?'running':'completed';
    const step={id:id+'-step',roleId:'developer',roleName:'开发',kind:'work',access:'write',state,
      error:i===0?'等待确认工作目录':'',startedAt:1000};
    Object.defineProperty(step,'output',getter);
    const run={id:'run-'+i,state,prompt:'核对 '+i,steps:[step],startedAt:1000,finishedAt:i===1?null:1500};
    if(i===0) {
      const record={id:'review',kind:'test',state:'failed',scriptId:'npm:test:review',workbenchTest:true,
        exitCode:1,finishedAt:1500};
      Object.defineProperty(record,'log',getter);
      run.verifications=[record];
    }
    if(i===2) run.deliveryChecks=[{state:'passed'}];
    threads.set(id,{id,project:project(i),updatedAt:2000+i,runs:[run]});
  }
  const store={db,threads,selectedProjects:[project(1).toLowerCase(),project(43)],removedProjects:[projectTeamKey(project(42))]};
  const engine={store,threadSummary(id){
    const row=threads.get(id);
    return {id,project:row.project,active:row.runs.some(run=>run.state==='running')};
  }};
  const add=(i,state,priority)=>db.prepare('INSERT INTO event_inbox_v1 VALUES(?,?,?,?)')
    .run(projectTeamKey(project(i)),state,'issue',priority);
  add(2,'pending','high');add(2,'confirmed','high');add(2,'pending','normal');
  add(42,'pending','high');add(43,'dismissed','normal');
  const feed=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({})});
  return {store,feed,threads,reads:()=>logReads};
}

test('43 个同名项目分页、待办优先排序，真实失败、未验证和缺少费用分别显示，不读正文或测试日志',t=>{
  const {feed,reads}=setup(t);
  const first=feed.teamActivity(query);
  const second=feed.teamActivity({...query,offset:20});
  const third=feed.teamActivity({...query,offset:40});
  const rows=[...first.rows,...second.rows,...third.rows];
  assert.deepEqual([first.total,first.rows.length,second.rows.length,third.rows.length],[43,20,20,3]);
  assert.equal(new Set(rows.map(row=>row.id)).size,43);
  assert.equal(new Set(rows.map(row=>projectTeamKey(row.project))).size,43);
  assert.equal(rows.some(row=>row.project===project(42)),false);
  const [priority]=rows;
  assert.deepEqual([priority.project,priority.pending,priority.high,priority.todo],[project(2),2,1,2]);
  const find=i=>rows.find(row=>projectTeamKey(row.project)===projectTeamKey(project(i)));
  const failed=find(0);
  assert.equal(failed.blocker.runId,'run-0');
  assert.deepEqual([failed.metrics.known,failed.metrics.passed,failed.metrics.unverified],[1,0,0]);
  assert.equal(failed.metrics.passRate,0);
  assert.deepEqual([find(1).running,find(1).roles,find(1).metrics],[1,1,null]);
  assert.deepEqual([find(2).metrics.passRate,find(2).metrics.cost],[1,null]);
  assert.deepEqual([find(3).metrics.passRate,find(3).metrics.unverified],[null,1]);
  assert.equal(find(43).metrics,null);
  assert.equal(reads(),0);
  assert.throws(()=>feed.teamActivity({...query,limit:101}),/页码/);
});

test('切换项目、删除项目与同毫秒进度更新重新计算，取消授权的项目不会出现在后续页',t=>{
  const {feed,threads,store}=setup(t);
  const scoped=i=>feed.teamActivity({...query,project:project(i).toUpperCase()});
  assert.equal(scoped(1).rows[0].running,1);
  const item=threads.get('task-1'),run=item.runs[0];
  Object.assign(run,{state:'failed',finishedAt:2000,deliveryChecks:[{state:'failed'}]});
  Object.assign(run.steps[0],{state:'failed',finishedAt:2000,error:'需要核对需求'});
  feed.change(item.id);
  const [current]=scoped(1).rows;
  assert.equal(current.running,0);
  assert.equal(current.blocker.runId,'run-1');
  assert.equal(current.metrics.passRate,0);
  assert.equal(scoped(2).rows[0].pending,2);
  store.db.exec("UPDATE event_inbox_v1 SET state='dismissed'");
  assert.equal(scoped(2).rows[0].pending,0);
  store.removedProjects.push(projectTeamKey(project(1)));
  assert.deepEqual(scoped(1),{total:0,rows:[]});
  assert.equal(feed.teamActivity(query).total,42);
});

test('查看单一项目现场或比较时，未选择项目的冷归档不加载',t=>{
  const {feed,threads,reads}=setup(t);
  threads.cold=new Map([...threads].map(([id,row])=>[id,{id,project:row.project,updatedAt:row.updatedAt}]));
  const loaded=[];
  threads.read=id=>{loaded.push(id);return threads.get(id);};
  const scope={project:project(1)};
  assert.equal(feed.teamActivity({...query,...scope}).total,1);
  assert.equal(feed.teamActivity(scope).total,1);
  assert.ok(loaded.length>0 && loaded.every(id=>id==='task-1'));
  assert.equal(reads(),0);
});
