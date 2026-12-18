'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {planAt,inspect,checkExecution}=require('./soak-scheduled-goal.cjs');
const {inventory,clean,stamp}=require('./fixtures/overnight-goal-files.cjs');
const {beijing,checkReportSection}=require('./fixtures/overnight-goal-record.cjs');

test('scheduled evidence binds the two rules, v2 limits and actual dispatches across process boundaries',()=>{
  // In-memory examples only. No journal, real timer or acceptance receipt.
  const plan={due:[100,200],deadline:300};
  const scope={scope:'isolated-node-core',entry:'Automations.start',activation:'fixture-override',
    goalTrial:true,standardLongGoals:require('../core/workbench-features.cjs').workbenchFeatures('','',{}).longGoals,
    provider:'simulated'};
  const armed={scope,ruleIds:['first','second']};
  function example(index) {
    const run='run-'+index,start=plan.due[index],remaining=index?0:3;
    const config={version:2,deadline:300,durationMinutes:30,parallelism:2,decompose:false,maxActions:6,maxRounds:2,
      maxReworks:1,allowedPaths:['title.txt']};
    const checks=[],actions=[],dispatches=[];
    for(const [i,kind] of ['work','verify','review','rework','verify','review'].slice(0,6-remaining).entries()) {
      const id=(index*6+i).toString(16).repeat(64),startedAt=start+10*i,finishedAt=startedAt+8;
      const action={id,startedAt,finishedAt,kind,round:i<3?1:2,
        state:!index && i===2?'interrupted':index && i===1?'failed':'passed'};
      if(kind==='verify') {
        action.verificationId=run+'-test-'+i;
        action.scriptId='node:test';
        checks.push({id:action.verificationId,startedAt:startedAt+1,finishedAt:finishedAt-1});
      } else {
        action.dispatchedAt=startedAt+1;
        action.roleId=kind==='review'?'manager':'developer';
        action.stepId=run+'-step-'+i;
        action.attempt=1;
        dispatches.push({at:startedAt+2,kind:kind==='review'?'review':'write',roleId:action.roleId,runId:run,actionId:id,version:2});
      }
      actions.push(action);
    }
    return {run,at:start+70,execution:{runId:run,ruleId:armed.ruleIds[index],workflowId:'night-sequence',
      origin:'automation',trigger:'schedule',occurrence:'schedule:'+start,remaining,spent:0,config,actions},
      detail:{remaining,checks,startedAt:start,finishedAt:start+60},dispatches,calls:dispatches.map(row=>row.kind)};
  }
  const sent=example(0),completed=example(1);
  const recovered={...structuredClone(sent),scope:{...scope},dispatches:[],calls:0};
  const review=sent.execution.actions.at(-1);
  sent.at=125;
  sent.action=review.id;
  review.state='running';
  delete review.finishedAt;
  const proof={armed,sent,recovered,completed,rechecked:structuredClone(recovered),
    verified:{...structuredClone(completed),dispatches:[],calls:[]}};
  checkExecution(plan,proof);
  for(const mutate of [
    value=>{value.armed.scope.activation='standard';},
    value=>{value.rechecked.scope.goalTrial=false;},
    value=>{value.armed.ruleIds.reverse();},
    value=>{value.recovered.execution.actions[2].id='b'.repeat(64);},
    value=>{value.rechecked.dispatches.push(value.sent.dispatches[1]);},
    value=>{value.sent.execution.actions[2].state='passed';},
    value=>{value.sent.dispatches[0].version=1;},
    value=>{value.completed.dispatches[3].roleId='developer';},
    value=>{value.completed.dispatches[2].actionId=value.completed.dispatches[0].actionId;},
    value=>{value.completed.detail.checks[1].id=value.completed.detail.checks[0].id;},
    ...[exec=>{exec.config.version=1;},exec=>{exec.config.maxReworks=2;},exec=>{exec.remaining++;},
      exec=>{exec.trigger='manual';},exec=>{exec.actions[3].kind='work';},exec=>{exec.spent=1;}]
      .map(change=>value=>{for(const row of [value.completed,value.verified]) change(row.execution);}),
  ]) {
    const copy=structuredClone(proof);
    mutate(copy);
    assert.notDeepEqual(copy,proof);
    assert.throws(()=>checkExecution(plan,copy),assert.AssertionError);
  }
});

test('an interrupted review and a successful test remain distinct in the scheduled report',()=>{
  // Symbolic excerpts, independent of the live SQLite exercise.
  const report={name:'测试目标',runId:'example',state:'paused',origin:{kind:'schedule',ruleName:'第一项'},
    config:{maxRounds:2,maxActions:6},round:1,remaining:3,elapsedMs:150,
    rounds:[{number:1,state:'passed',detail:'文件与测试通过',durationMs:112,failedItems:[],missingItems:[]}],
    checks:[{id:'test-one',round:1,scriptId:'node:test',state:'passed',exitCode:0}],
    changes:[{path:'title.txt',before:'original',after:'draft'}],
    items:[{text:'执行回归',state:'passed',detail:'退出码 0',required:true,verificationId:'test-one'}],
    todo:['核对中断'],reason:'审查中断',next:'需人工判断'};
  const lines=['流程 · 测试目标 · 运行号 example','来源 · 定时运行 · 第一项 · 本地时间',
    '状态 · 已暂停 · 第 1 / 2 轮 · 用时 150 毫秒 · 剩余 3 / 6 次动作',
    '位置 · 隔离草稿 · 修改 title.txt','- 修改 title.txt · SHA-256 original → draft',
    '- 必需 · 执行回归 · 通过 · 退出码 0 · 回执 test-one','第 1 轮 · 通过 · 文件与测试通过 · 112 毫秒',
    '- 第 1 轮 · node:test · test-one · 进程退出码 0 · 通过','### 待处理','- 核对中断',
    '停止原因 · 审查中断','下一步 · 需人工判断'];
  const section=lines.join('\n');
  checkReportSection(section,report);
  for(const [from,to] of [['定时运行','手动触发'],['第一项','第二项'],['执行回归 · 通过','执行回归 · 失败'],
    ['停止原因 · 审查中断','停止原因 · 无'],['已暂停','通过'],['test-one','test-two'],['3 / 6','0 / 6']])
    assert.throws(()=>checkReportSection(section.replace(from,to),report),assert.AssertionError);
});

test('both daily tasks point to the following Beijing day across month, year and leap-day boundaries',()=>{
  for(const [date,tomorrow] of [
    ['2026-12-31T23:59:59.999+08:00','2027-01-01'],
    ['2028-02-28T06:36:00+08:00','2028-02-29'],
    ['2028-02-29T12:46:00Z','2028-03-01'],
  ]) {
    const plan=planAt(Date.parse(date),'overnight');
    assert.deepEqual(plan.due.map(beijing),[tomorrow+' 00:15:00',tomorrow+' 06:35:00']);
    assert.equal(beijing(plan.deadline),tomorrow+' 06:41:00');
  }
  for(const time of ['00:01','00:15','03:00','06:35']) {
    assert.throws(()=>planAt(Date.parse('2026-12-14T'+time+':00+08:00'),'overnight'),/06:35/);
  }
  const quick=planAt(Date.parse('2026-12-31T23:59:46+08:00'),'quick');
  assert.deepEqual(quick.due.map(beijing),['2027-01-01 00:01:00','2027-01-01 00:02:00']);
  assert.throws(()=>planAt(Date.now(),'manual'));
  assert.throws(()=>planAt(NaN,'quick'));
  assert.throws(()=>inspect(process.cwd()));
});

test('the scheduled check preserves unexpected files and refuses non-unique or replaced fixture files',t=>{
  const temp=fs.realpathSync.native(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(temp,'ad-timed-check-'));
  const root=path.join(dir,'lab'),initial=stamp(dir);
  fs.mkdirSync(root);
  const project=path.join(root,'project');
  fs.mkdirSync(project);
  const file=path.join(project,'title.txt'),extra=path.join(project,'keep.txt'),alias=path.join(dir,'alias');
  fs.writeFileSync(file,'待办',{flag:'wx'});
  const data={root,guards:[dir,root,project,file].map(item=>[item,stamp(item)]),closed:true};
  const known=inventory(data);
  t.after(()=>{
    assert.equal(stamp(dir),initial);
    assert.equal(path.dirname(dir),temp);
    assert.equal(fs.realpathSync.native(dir),dir);
    assert.deepEqual(fs.readdirSync(dir),[]);
    fs.rmdirSync(dir);
  });
  fs.writeFileSync(extra,'keep',{flag:'wx'});
  assert.throws(()=>clean(data),/未登记内容/);
  assert.equal(fs.readFileSync(extra,'utf8'),'keep');
  fs.unlinkSync(extra);
  fs.linkSync(file,alias);
  assert.throws(()=>clean(data));
  assert.equal(fs.readFileSync(alias,'utf8'),'待办');
  fs.unlinkSync(alias);
  fs.renameSync(file,alias);
  fs.writeFileSync(file,'待办',{flag:'wx'});
  assert.throws(()=>clean(data));
  assert.equal(fs.readFileSync(file,'utf8'),'待办');
  fs.unlinkSync(file);
  fs.renameSync(alias,file);
  assert.deepEqual(inventory(data),known);
  assert.throws(()=>clean({...data,closed:false}));
  clean(data);
});
