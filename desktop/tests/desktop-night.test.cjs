'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {Automations}=require('../core/automations.cjs');
const {parse,environment}=require('./soak-workbench-night.cjs');
const {schedule,inspect,ruleState,verifyRule,verifyView,runtime,verifyRuntime}=require('./fixtures/desktop-night-proof.cjs');
const {beijing}=require('./fixtures/overnight-goal-record.cjs');

test('the desktop exercise needs an explicit mode, accepts no work profile and carries no model or account settings',()=>{
  assert.equal(parse([]).mode,'help');
  assert.equal(parse(['--quick']).mode,'quick');
  assert.equal(parse(['--overnight']).mode,'overnight');
  for(const args of [['--now'],['--quick','--overnight'],['--overnight','--profile','daily'],['--check'],['--check','--quick']])
    assert.throws(()=>parse(args));
  assert.throws(()=>inspect(process.cwd()));
  const env=environment('lab','lab/profile',4321);
  assert.equal(env.AGENTDECK_DATA_DIR,'lab/profile');
  assert.equal(env.AGENTDECK_SAMPLE_ROOT,path.join('lab','home','unused-sample'));
  assert.equal(env.AGENTDECK_UI_TEST_DISPLAY_ID,'4321');
  assert.equal(env.AGENTDECK_UI_TEST_PRESERVE_FOCUS,'1');
  assert.equal(env.AGENTDECK_UI_TEST_NATIVE_FOCUS,undefined);
  assert.equal(env.NODE_OPTIONS,undefined);
  assert.ok(Object.keys(env).every(key=>!/token|codex|api_key|antigravity|proxy|electron_run_as_node/i.test(key)));
});

test('the actual Windows workbench must start before midnight and reopen only in the morning',()=>{
  for(const [day,tomorrow] of [['2026-12-31','2027-01-01'],['2028-02-28','2028-02-29'],['2028-02-29','2028-03-01']]) {
    const at=Date.parse(day+'T18:50:01+08:00');
    const plan=schedule(at,'overnight');
    assert.equal(beijing(plan.wake),day+' 23:59:00');
    assert.equal(beijing(plan.due),tomorrow+' 00:02:00');
    assert.equal(beijing(plan.cutoff),tomorrow+' 00:12:00');
    assert.equal(beijing(plan.reopen),tomorrow+' 07:05:00');
    assert.equal(beijing(plan.deadline),tomorrow+' 07:10:00');
    const brief=schedule(at,'quick');
    assert.ok(brief.due>=at+30000 && brief.due<at+90000 && brief.reopen>brief.due);
    assert.ok(brief.deadline<brief.cutoff);
  }
  for(const time of ['00:01','23:58','23:59']) assert.throws(()=>schedule(Date.parse('2026-12-14T'+time+':00+08:00'),'overnight'));
  assert.throws(()=>schedule(Date.now(),'advance-clock'));
});

test('跨夜实窗与持续驻留分别绑定实际入口、完整开关和试验环境状态',()=>{
  const normal=require('../core/workbench-features.cjs').workbenchFeatures('','',{});
  for(const entry of ['resident','scheduled']) {
    const observed=runtime(entry);
    const trial=entry==='scheduled' && !normal.longGoals;
    const env=environment('lab','lab/profile',4321,entry);
    assert.equal(env.AGENTDECK_RELAY_TRIAL,trial?'1':undefined);
    assert.equal(observed.relayTrial,env.AGENTDECK_RELAY_TRIAL ?? null);
    assert.equal(observed.activation,trial?'isolated-trial':'standard');
    if(!trial) assert.deepEqual(observed.features,normal);
    else assert.ok(Object.values(observed.features).every(flag=>flag===true));
    verifyRuntime(entry,observed);
    for(const mutate of [
      v=>{v.entry=entry==='resident'?'scheduled':'resident';},
      v=>{v.relayTrial=trial?null:'1';},
      v=>{delete v.activation;},
      ...Object.keys(normal).map(key=>v=>{v.features[key]=!v.features[key];}),
    ]) {
      const changed=structuredClone(observed);
      mutate(changed);
      assert.throws(()=>verifyRuntime(entry,changed));
    }
  }
  assert.throws(()=>runtime('daily'));
});

test('an expired label alone cannot prove that the scheduler retired the stored rule',async t=>{
  // In-memory policy test only. No desktop session or acceptance log.
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const key='automations.v1';
  const store={settings:new Map(),set(name,value) {
    db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(name,JSON.stringify(value));
    this.settings.set(name,value);
  }};
  const start=Date.parse('2026-12-14T18:00:00+08:00'),plan=schedule(start,'overnight');
  const ids={threadId:'example-thread',runId:'example-run'};
  const bounds={deadline:plan.cutoff,version:2,durationMinutes:10,parallelism:2,decompose:false,
    allowedPaths:['search.js'],prohibited:['不得改动测试'],maxRounds:2,maxReworks:1,maxActions:6};
  const row={id:'example-rule',enabled:true,goal:bounds,updatedAt:start,
    nextAt:null,pending:null,schedule:{type:'daily',time:'00:02'},
    history:[{at:plan.due,occurrence:'schedule:'+plan.due,trigger:'schedule',...ids}]};
  store.set(key,[row]);
  const scheduler=new Automations({store,now:()=>plan.reopen});
  assert.equal(scheduler.present(row).goalWindow,'expired');
  const verify=()=>verifyRule(ruleState(db),'report',plan,row.id,ids,plan.reopen);
  assert.throws(verify);
  await scheduler.tick();
  verify();
  const [actual]=store.settings.get(key);
  assert.equal(actual.enabled,false);
  for(const invalid of [{updatedAt:plan.reopen-1},{updatedAt:plan.reopen+1},{nextAt:plan.due},
      {pending:{}},{goal:{...bounds,deadline:plan.cutoff+1}},{history:[]},{history:row.history.concat(row.history)},
      ...[{version:1},{durationMinutes:11},{parallelism:1},{decompose:true},{allowedPaths:['title.txt']},
        {prohibited:[]},{maxActions:9},{maxReworks:2},{maxRounds:3},{allowMetered:true},{maxCost:1},
        {billing:{}}].map(patch=>({goal:{...bounds,...patch}})),
      {history:[{...row.history[0],runId:'different'}]}]) {
    store.set(key,[{...actual,...invalid}]);
    assert.throws(verify);
  }
  store.set(key,[actual,actual]);
  assert.throws(verify);
});

test('the morning view must cover the actual night with both expired controls disabled',()=>{
  const start=Date.parse('2026-12-31T18:00:00+08:00'),plan=schedule(start,'overnight');
  const format=at=>new Date(at).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});
  const span=day=>'本机时间 '+format(Date.parse(day+'T20:00:00+08:00'))+' 至 '+
    format(Date.parse(day+'T20:00:00+08:00')+12*3600000);
  const view={period:'night',range:span('2026-12-31'),runDisabled:true,toggleDisabled:true,next:'已到截止时间，不再触发'};
  verifyView(view,plan);
  for(const change of [{period:'recent'},{range:span('2026-12-30')},{runDisabled:false},{toggleDisabled:false},
    {next:'截止前没有下次计划'}]) assert.throws(()=>verifyView({...view,...change},plan));
  const quick=schedule(start,'quick');
  assert.throws(()=>verifyView(view,quick));
  verifyView({period:'recent',range:'本机时间 '+format(quick.reopen-86400000)+' 至 '+format(quick.reopen),
    runDisabled:false,toggleDisabled:false,next:'截止前没有下次计划'},quick);
});

test('the report card must expose the failed round, its retest, the draft change and the pending decision',()=>{
  // In-memory UI examples only. No window receipt or clock observation.
  const {digest}=require('./fixtures/overnight-goal-record.cjs');
  const {original,corrected}=require('./fixtures/desktop-night-proof.cjs');
  const plan=schedule(Date.now(),'quick');
  const execution={receipts:[{id:'first-example',exitCode:1},{id:'second-example',exitCode:0}],
    detail:{todo:['待本机决定是否采纳'],rounds:[{failedItems:['条件甲','条件乙']},{failedItems:[]}]}};
  const view={period:'recent',range:'本机时间',runDisabled:false,toggleDisabled:false,next:'截止前没有下次计划',
    details:{rounds:[
      ['第 1 轮 · 失败 · 1 秒','失败项 · 条件甲、条件乙','node:test · 进程退出码 1 · 失败 · 回执 first-example'],
      ['第 2 轮 · 通过 · 2 秒','node:test · 进程退出码 0 · 通过 · 回执 second-example'],
    ],changes:['修改 search.js · SHA-256 '+digest(original).slice(0,12)+' → '+digest(corrected).slice(0,12)],
    todo:execution.detail.todo,adoptEnabled:true,retainEnabled:true}};
  verifyView(view,plan,execution);
  for(const mutate of [
    details=>{details.rounds.reverse();},
    details=>{details.rounds[0].splice(1,1);},
    details=>{details.rounds[1][1]=details.rounds[0][2];},
    details=>{details.changes=['修改 search.js'];},
    details=>{details.todo=[];},
    details=>{details.adoptEnabled=false;},
    details=>{details.retainEnabled=false;},
  ]) {
    const changed=structuredClone(view);
    mutate(changed.details);
    assert.throws(()=>verifyView(changed,plan,execution),assert.AssertionError);
  }
});
