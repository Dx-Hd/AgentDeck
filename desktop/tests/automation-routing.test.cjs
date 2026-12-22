'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {realpathSync}=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {Automations}=require('../core/automations.cjs');

const project=realpathSync(path.join(__dirname,'../sample'));
const minute=60000;

async function fixture(t,roleId='reviewer') {
  const store=new Store(':memory:');
  const clock={now:Date.now(),calls:0};
  const engine=new Engine(store,{async runStep(){
    clock.calls++;
    throw new Error(clock.calls%2?'workspace routing discovery failed':
      'Error running remote compact task: workspace routing discovery timed out');
  }});
  const scheduler=()=>new Automations({store,now:()=>clock.now,dispatch:input=>engine.dispatchAutomation(input)});
  const rules=scheduler();
  t.after(async()=>{await rules.stop();await engine.stop();store.close();});
  const {id}=await rules.save({project,name:'检查',roleId,text:roleId==='developer'?'修改搜索逻辑':'只读检查',
    schedule:{type:'interval',minutes:1}});
  async function tick() {
    clock.now+=minute;
    await rules.tick();
    const entry=rules.get(id).history[0];
    if(!entry.runId) return;
    const run=store.threads.get(entry.threadId).runs[0];
    const end=Date.now()+5000;
    while(engine.active.size || run.state!=='failed') {
      if(Date.now()>end) assert.fail('等待模拟连接失败超时');
      await delay(5);
    }
    run.createdAt=clock.now;
    run.finishedAt=clock.now+100;
    return run;
  }
  await tick();
  const latest=await tick();
  assert.equal(clock.calls,2);
  return {clock,tick,rules,id,latest,scheduler};
}

test('scheduled Codex routing outage survives scheduler recreation and resumes on the first eligible slot',async t=>{
  const {clock,tick,rules,id,scheduler}=await fixture(t);
  clock.now+=minute;
  await scheduler().tick();
  assert.match(rules.get(id).history[0].error,/路由连接失败/);
  clock.now+=13*minute;
  await tick();
  assert.equal(clock.calls,2);
  await tick();
  assert.equal(clock.calls,3);
  assert.equal(rules.get(id).nextAt,clock.now+minute);
});

test('manual dispatch bypasses the routing pause',async t=>{
  const {rules,id,tick,clock}=await fixture(t);
  await tick();
  assert.equal(clock.calls,2);
  assert.ok((await rules.run(id)).runId);
  assert.equal(rules.get(id).history[0].trigger,'manual');
});

test('a complete write snapshot permits the pause but an unreadable prior receipt cannot trigger it',async t=>{
  const {rules,id,tick,clock}=await fixture(t,'developer');
  await tick();
  assert.equal(clock.calls,2);
  const threads=rules.store.threads;
  const prior=rules.get(id).history[1].threadId;
  // Emulate a cold row that changes after the existing busy check.
  const check=rules.dispatchBlock.bind(rules);
  rules.dispatchBlock=(...args)=>{
    const result=check(...args);
    threads.cold.set(prior,{});
    threads.read=()=>{threads.cold.delete(prior);throw new Error('stale row');};
    return result;
  };
  await tick();
  assert.equal(clock.calls,3);
});

test('incomplete write evidence, partial output, denied permission, or changed assignment retain scheduled dispatch',async t=>{
  for(const edit of [
    ({latest})=>{latest.steps[0].changeEvidence.captureComplete=false;},
    ({latest})=>{latest.steps[0].output='部分答复';},
    ({latest})=>{latest.steps[0].failure.observedPermissionDenial=true;},
    ({rules,id})=>rules.save({...rules.get(id),text:'另一任务'}),
    ({latest})=>{latest.source.occurrence='schedule:elsewhere';},
    ({latest})=>{latest.steps[0].error=latest.error='测试失败 workspace routing discovery failed';},
  ]) {
    const f=await fixture(t,'developer');
    assert.equal(f.latest.steps[0].access,'write');
    await edit(f);
    await f.tick();
    assert.equal(f.clock.calls,3);
  }
});
