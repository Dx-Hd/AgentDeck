'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../core/store.cjs');
const {schedule,phases,standard,check,checkExit,checkClosed}=require('./fixtures/night-power-evidence.cjs');
const {record,ledger,database}=require('./soak-night-power.cjs');
const proof=require('./fixtures/desktop-night-proof.cjs');

const minute=60000;
const start=Date.UTC(2026,11,31,15,20,5,321);
const runtime={entry:'resident',activation:'standard',relayTrial:null,
  features:{handoff:false,eventSync:false,mobile:false,longGoals:true}};
const options={runtime,display:28,complete:true};

// Pure data supplied to the independent validator. No Electron imports,
// timers, system power calls or change to the host clock.
function trace(mode='quick') {
  const plan=schedule(start,mode);
  const handles=[],rows=[];
  let version;
  for(const [i,phase] of phases(plan).entries()) {
    const at=phase==='sample'?plan.due[i-6]+100:phase==='deadline'?plan.until+100:start+(i+1)*1000;
    if(['manual-on','tray-on','active'].includes(phase))
      handles.push({id:handles.length,type:'prevent-app-suspension',startedAt:at-20,stoppedAt:null,started:true});
    if(['manual-off','tray-off','deadline'].includes(phase)) Object.assign(handles.at(-1),{stoppedAt:at-20,started:false});
    if(phase!=='sample') version=randomUUID();
    const active=!!handles.at(-1)?.started;
    const reason=phase==='initial'?'off':phase==='deadline'?'deadline':active?'running':'manual';
    rows.push({phase,at,elapsedMs:at-plan.start,pid:15,rendererPid:17,display:28,runtime:structuredClone(runtime),
      visible:!['tray-off','sample','deadline'].includes(phase),focused:false,
      state:{version,active,reason,until:active?plan.until:null,onBattery:false},
      threads:0,rules:0,calls:0,integrity:'ok',handles:structuredClone(handles),
      ...(phase==='active'?{image:'a'.repeat(64)}:{})});
  }
  return {plan,rows};
}

test('短测严格取至少 40 秒后的整分，跨夜锚定北京时间次日 07:20，不随日期或时区漂移',()=>{
  for(const ms of [0,1,19999,20000,20001,59999]) {
    const at=Date.UTC(2026,1,28,15,59)+ms;
    const plan=schedule(at,'quick');
    assert.ok(plan.until-at>=40000 && plan.until-at<100000);
    assert.equal(plan.until%minute,0);
    assert.deepEqual(plan.due,[plan.until-5000]);
  }
  const earliest=Date.UTC(2026,11,31,10,55),latest=Date.UTC(2026,11,31,15,35);
  for(const at of [earliest,start,latest]) {
    const plan=schedule(at,'overnight');
    assert.equal(plan.until,Date.UTC(2026,11,31,23,20));
    assert.equal(plan.deadline,plan.until+2*minute);
    assert.equal(plan.intervalMs,10*minute);
    assert.ok(plan.due.length>=46);
    for(const [i,due] of plan.due.entries()) assert.equal(due,at+(i+1)*10*minute);
    assert.ok(plan.due.at(-1)<plan.until-minute && plan.due.at(-1)+10*minute>=plan.until-minute);
  }
  for(const at of [earliest-1,latest+1]) assert.throws(()=>schedule(at,'overnight'));
  assert.throws(()=>schedule(start,'manual'));
});

test('标准接电流程保留零号句柄、三次请求与两种手动结束，末行缺失不能证明到点',()=>{
  for(const mode of ['quick','overnight']) {
    const {plan,rows}=trace(mode);
    const observed=check(plan,rows,options);
    assert.equal(observed.samples,plan.due.length);
    assert.equal(observed.startedAt,rows[5].handles[2].startedAt);
    assert.equal(observed.stoppedAt,plan.until+80);
    assert.equal(observed.maxDriftMs,0);
    const prefix=rows.slice(0,-1);
    assert.equal(check(plan,prefix,{...options,complete:false}).stoppedAt,null);
    assert.throws(()=>check(plan,prefix,options));
    assert.throws(()=>check({...plan,mode:mode==='overnight'?'quick':'overnight'},rows,options));
  }
});

test('试验开关、进程替换、焦点变化、缺图、调度或新增任务都不能形成接电证据',()=>{
  for(const bad of [{...runtime,activation:'isolated-trial'},{...runtime,relayTrial:'1'},
    {...runtime,features:{...runtime.features,longGoals:false}},{...runtime,features:{...runtime.features,mobile:true}}])
    assert.throws(()=>standard(bad));
  for(const change of [
    r=>{r[1].runtime.relayTrial='1';},r=>{r[4].pid++;},r=>{r[6].rendererPid++;},
    r=>{r[2].display++;},r=>{r[0].focused=true;},r=>{r[5].visible=false;},r=>{r[4].visible=true;},
    r=>{delete r[5].image;},r=>{r[6].threads++;},r=>{r[6].rules++;},r=>{r[6].calls++;},
    r=>{r[2].integrity='failed';},r=>{r[3].state.onBattery=true;},
  ]) {
    const {plan,rows}=trace();
    change(rows);
    assert.throws(()=>check(plan,rows,options));
  }
});

test('重复句柄、篡改前次状态、未解除、手动冒充截止和延长原期限均被拒绝',()=>{
  for(const change of [
    r=>{r[1].handles[0].id=-1;},r=>{r[1].handles[0].type='prevent-display-sleep';},
    r=>{r[1].handles[0].started=false;},r=>{r[2].handles[0].stoppedAt=null;},
    r=>{r[3].handles[1].id=0;},r=>{r[4].handles[0].startedAt++;},
    r=>{r[5].handles[2].startedAt=r[2].at;},r=>{r[6].handles.pop();},
    r=>{r[6].handles[2].id++;},r=>{r[6].state.version=randomUUID();},
    r=>{r[6].state.until+=minute;},r=>{r[2].state.version=r[0].state.version;},
    r=>{r[7].state.reason='manual';},r=>{r[7].handles[2].started=true;},
    r=>{r[7].handles[2].stoppedAt=r[7].at-101;},r=>{r[7].handles[2].stoppedAt=r[7].at+1;},
  ]) {
    const {plan,rows}=trace();
    change(rows);
    assert.throws(()=>check(plan,rows,options));
  }
});

test('跨夜样本不允许漏报、过早、追补、墙钟跳动后恢复或修改计划',()=>{
  for(const change of [
    ({rows})=>rows.splice(14,1),({rows})=>{rows[8].at-=101;},
    ({rows})=>{rows[12].at+=minute;rows[12].elapsedMs+=minute;},
    ({rows})=>{rows[7].elapsedMs-=31000;rows[10].elapsedMs+=31000;},
    ({plan})=>plan.due.pop(),({plan})=>{plan.until+=minute;},({plan})=>{plan.deadline+=minute;},
  ]) {
    const entry=trace('overnight');
    change(entry);
    assert.throws(()=>check(entry.plan,entry.rows,options));
  }
});

test('关库、完整性、退出状态、最终截图与接电过程必须归属同一次观测',()=>{
  const {plan,rows}=trace();
  const result=check(plan,rows,options),previous='d'.repeat(64),shutdown='e'.repeat(64);
  const now=plan.until+500;
  const exit={phase:'power',pid:15,previous,at:now-50,databaseClosed:true};
  const closed={previous,shutdown,pid:15,at:now,elapsedMs:now-start,exitCode:0,image:result.image,
    integrity:'ok',foreignKeys:0,threads:0,streams:0,rules:0,calls:0,projectUnchanged:true};
  checkExit(exit,previous,rows,now);
  checkClosed(closed,plan,result,previous,shutdown,now);
  for(const bad of [{phase:'resident'},{pid:99},{previous:shutdown},{at:now+1},{at:plan.until},{databaseClosed:false}])
    assert.throws(()=>checkExit({...exit,...bad},previous,rows,now));
  for(const bad of [{pid:99},{shutdown:previous},{exitCode:1},{threads:1},{streams:1},{rules:1},{calls:1},
    {foreignKeys:1},{integrity:'failed'},{projectUnchanged:false},{image:previous},{at:now+1},{elapsedMs:1}])
    assert.throws(()=>checkClosed({...closed,...bad},plan,result,previous,shutdown,now));
});

function temporary(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-night-window-'));
  const id=proof.rootId(root);
  t.after(()=>{
    assert.equal(proof.rootId(root),id);
    for(const file of fs.readdirSync(root)) {
      assert.match(file,/^(?:power-(?:open|\d{3})(?:\.pending)?\.json|workspace\.sqlite(?:-wal|-shm)?)$/);
      fs.unlinkSync(path.join(root,file));
    }
    fs.rmdirSync(root);
  });
  return {root,id};
}

test('并发只读检查仅观察已发布前缀，同一行不可覆盖且拒绝中间缺口',t=>{
  const {root,id}=temporary(t),{plan,rows}=trace();
  const body={id,plan},meta={body,sha256:proof.save(root,'power-open',body)};
  const hash=record(root,0,meta.sha256,rows[0]);
  assert.throws(()=>record(root,0,meta.sha256,rows[0]));
  assert.throws(()=>record(root,1,meta.sha256,rows[1]));
  fs.writeFileSync(path.join(root,'power-001.pending.json'),'{',{flag:'wx'});
  assert.deepEqual(ledger(root,meta),{rows:[rows[0]],previous:hash,complete:false});
  proof.save(root,'power-002',{index:2,previous:hash,row:rows[2]});
  assert.throws(()=>ledger(root,meta));
});

test('只读独立重开真实临时库，拒绝错项目、出现规则和多余任务',t=>{
  const {root}=temporary(t),file=path.join(root,'workspace.sqlite'),project=path.join(root,'project');
  const seed=new Store(file);
  try {seed.set('project',project);} finally {seed.close();}
  assert.deepEqual(database(root,project),{integrity:'ok',foreignKeys:0,threads:0,streams:0,rules:0});
  assert.throws(()=>database(root,root));
  function write(sql) {
    const db=new DatabaseSync(file);
    try {db.exec(sql);} finally {db.close();}
  }
  write("INSERT OR REPLACE INTO settings(key,body) VALUES('automations.v1','[{}]')");
  assert.throws(()=>database(root,project));
  write("UPDATE settings SET body='[]' WHERE key='automations.v1'; INSERT INTO threads(id,body) VALUES('unexpected','{}')");
  assert.throws(()=>database(root,project));
});
