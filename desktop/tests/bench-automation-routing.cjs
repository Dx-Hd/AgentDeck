'use strict';

// Offline replay: keep the recorded timestamps and failures, inject one
// scheduled assignment. An incomplete write snapshot must never cause a skip.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {Automations}=require('../core/automations.cjs');

async function replay(data,complete) {
  const store=new Store(':memory:');
  const project=fs.realpathSync(path.join(__dirname,'../sample'));
  let now=data[0].createdAt-60000,record,calls=0,skipped=0;
  const role=store.rolesForRun(undefined,project).find(r=>r.id==='developer');
  const rules=new Automations({store,now:()=>now,dispatch:async input=>{
    const step=record.steps[0];
    const run={id:record.id,source:input.source,createdAt:record.createdAt,finishedAt:record.finishedAt,
      state:'failed',error:record.error,prompt:input.text,steps:[{...step,role,model:role.model,
        changeEvidence:{...step.changeEvidence,captureComplete:complete}}]};
    store.save({id:run.id,project,runs:[run]});
    calls++;
    return {threadId:run.id,runId:run.id};
  }});
  try {
    const {id}=await rules.save({roleId:'developer',text:'修改搜索逻辑',project,name:'重复连接故障',schedule:{type:'interval',minutes:1}});
    for(const run of data){
      record=run;
      now=run.createdAt;
      await rules.tick();
      const first=rules.get(id).history[0];
      if(first.state==='skipped') {
        assert.match(first.error,/路由/);
        skipped++;
      } else assert.equal(first.runId,run.id);
    }
    assert.equal(calls+skipped,data.length);
    if(!complete) assert.equal(skipped,0);
    return {complete,calls,skipped};
  } finally {
    await rules.stop();
    store.close();
  }
}

async function main(directory) {
  assert.ok(directory,'Usage: node desktop/tests/bench-automation-routing.cjs <receipt-directory>');
  const data=Array.from({length:285},(_,i)=>{
    const file=path.join(directory,'423-续修-'+(i+2)+'-工作台回执.json');
    const {run,before,after}=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    assert.ok(before && before===after && run.state==='failed' && run.steps[0].changeEvidence.captureComplete===false);
    return run;
  });
  console.log({original:data.length,incomplete:await replay(data,false),simulatedComplete:await replay(data,true)});
}

main(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;});
