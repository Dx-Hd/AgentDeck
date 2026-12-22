'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {recoverCompletion}=require('../core/handoff.cjs');
function body(id,reply,overrides={}) {
  return JSON.stringify({protocol:'agentdeck.handoff.v1',stepId:id,action:'complete',goal:'',targetRoleId:'',reply,...overrides});
}
const message='已完成前端修改，保留旧稿。'.repeat(30);
const mixed=id=>body(id,message+'原前一次修改')+'\n附加说明，结束符为 '+String.fromCharCode(96)+'}'+String.fromCharCode(96)+'。\n'+body(id,message+'前一次修改');
test('discard extraneous prose only for complete, unambiguous and correctly bound envelopes',()=>{
  const step={id:'owner'},a=body(step.id,message);
  assert.equal(recoverCompletion(mixed(step.id),step).recovery.count,2);
  assert.equal(recoverCompletion(a+'额外说明',step).reply,message);
  for(const input of [a.slice(0,-1),'quoted: '+a,a+'{}',a+body('wrong',message),a+body(step.id,'结果相反'),
    a+body(step.id,message,{action:'delegate',targetRoleId:'developer',goal:'run'}),
    a+body(step.id,message,{action:'review'}),a.replace('{','{"action":"delegate",'),
    a+body(step.id,message+'不'),a+' ["other"]']) assert.equal(recoverCompletion(input,step),null);
});
for(const mode of ['automatic','saved','invalid','startup','changed']) test('completion recovery '+mode+' never repeats a writer or skips a review',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ad-receipt-'));
  const project=path.join(dir,'app');await fs.mkdir(project);
  const db=path.join(dir,'db.sqlite');let store=new Store(db),engine;
  const calls=[];
  const adapters={runStep:async({role,schema,prompt})=>{
    calls.push(role.id);
    if(schema?.properties.tasks) return {text:JSON.stringify({reply:'执行',tasks:[
      {key:'dev',role:'developer',goal:'写入',after:[]},
      {key:'check',role:'reviewer',goal:'核对',after:['dev']}]})};
    if(role.id==='developer'){
      await fs.writeFile(path.join(project,'done.txt'),'original',{flag:'wx'});
      const id=schema.properties.stepId.enum[0];
      return {text:mode==='automatic'?mixed(id):body(id,message).slice(0,-2)};
    }
    if(role.id==='reviewer') {
      assert.match(prompt,/已完成前端修改/);assert.doesNotMatch(prompt,/附加说明/);
      return {text:JSON.stringify({verdict:'pass',summary:'已核对',checks:[]})};
    }
    return {text:'汇总'};
  }};
  engine=new Engine(store,adapters);
  t.after(async()=>{await engine.stop();store.close();await fs.rm(dir,{force:true,recursive:true,maxRetries:3});});
  await engine.setProject(project);
  const ref=await engine.send({text:'请修改代码并审查。'});
  const settle=async()=>{for(let n=0;n<500;n++){
    const {run}=engine.resolve(ref);if(!['queued','running'].includes(run.state)&&!engine.active.has(run.id))return run;
    await delay(10);
  }throw Error('timeout')};
  let run=await settle();
  if(mode!=='automatic'){
    assert.equal(run.state,'failed');
    const step=run.steps[1],ids={...ref,stepId:step.id,expectedAttempt:1};
    if(mode==='invalid'){
      assert.throws(()=>engine.retry(ids),/未重复开发/);assert.deepEqual(calls,['manager','developer']);return;
    }
    step.output=mixed(step.id);
    engine.save(engine.resolve(ref).thread);
    const resume=require('../core/receipt-resume.cjs');
    if(mode!=='saved') await fs.writeFile(path.join(dir,resume.filename),JSON.stringify(await resume.prepare(engine,ids,project)));
    await engine.stop();store.close();
    store=new Store(db);engine=new Engine(store,adapters);
    if(mode==='saved') engine.retry(ids);
    else {
      if(mode==='changed') await fs.writeFile(path.join(project,'done.txt'),'later');
      assert.equal(await resume.resumeOnce(engine,dir),mode==='startup');
      assert.equal(await resume.resumeOnce(engine,dir),false);
      if(mode==='changed'){assert.deepEqual(calls,['manager','developer']);return;}
    }
    assert.throws(()=>engine.retry(ids));run=await settle();
  }
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(calls,['manager','developer','reviewer','manager']);
  assert.equal(run.steps[1].attempt,1);
  assert.equal(run.steps[1].receiptRecovery.count,2);
  assert.equal(run.steps[1].rawOutput,mixed(run.steps[1].id));
  assert.equal(await fs.readFile(path.join(project,'done.txt'),'utf8'),'original');
});
