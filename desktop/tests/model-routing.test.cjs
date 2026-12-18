'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');

const readTask='@开发工程师 请只读分析搜索结果，禁止二次委派。';
const writeTask='@开发工程师 请修改搜索结果文案，禁止二次委派。';
const choice=(model,provider='codex')=>({provider,model,effort:''});
const backup=choice('backup','antigravity');

async function setup(context) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-group-'));
  const project=path.join(root,'shop');
  await fs.mkdir(project);
  const db=path.join(root,'workspace.sqlite');
  const fixture={project,calls:[],catalogs:[],tools:['codex','antigravity'].map(id=>({id,available:true,access:['read','write']})),
    models:{codex:['first','second','round'].map(id=>({id})),antigravity:[{id:'backup'}]},
    async answer(){return {text:'交付完成'};}};
  const open=async()=>{
    fixture.store=new Store(db);
    fixture.engine=new Engine(fixture.store,{
      probeTools:async()=>fixture.tools,
      listModels:async request=>{
        assert.equal(request.project,project);
        fixture.catalogs.push(request.provider);
        await fixture.probing?.(request);
        return {models:fixture.models[request.provider],defaultModel:fixture.models[request.provider][0]?.id};
      },
      runStep:async request=>{
        fixture.calls.push(request);
        request.beforePrompt?.(request.role);
        return fixture.answer(request);
      },
    });
    await fixture.engine.setProject(project);
    await fixture.engine.refreshTools();
  };
  const close=async()=>{await fixture.engine.stop();fixture.store.close();};
  fixture.reopen=async()=>{await close();await open();};
  fixture.configure=(options={})=>fixture.store.saveProjectTeam(project,{roleIds:['manager','developer'],
    profiles:{developer:choice('first')},modelGroups:{developer:{enabled:true,allowCrossProvider:false,
      allowPaid:false,maxRetries:2,candidates:[choice('second'),backup],...options}}});
  fixture.send=async(text=readTask,model)=>settle(fixture,await fixture.engine.send({text,modelOverrides:model?{developer:model}:undefined}));
  context.after(async()=>{await close();await fs.rm(root,{recursive:true,force:true,maxRetries:3});});
  await open();
  fixture.configure();
  return fixture;
}

async function settle(fixture,ids) {
  const {run}=fixture.engine.resolve(ids);
  const deadline=Date.now()+5000;
  while(fixture.engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
    if(Date.now()>deadline) throw new Error('等待模型组任务超时');
    await delay(5);
  }
  return run;
}

test('round overrides lead, project choice precedes ordered backups, defaults and groups can be restored independently',async context=>{
  const fixture=await setup(context);
  const userDefault=structuredClone(fixture.store.roles);
  let run=await fixture.send(readTask,choice('round'));
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.steps[0].modelDecision.selected.origin,'round');
  run=await fixture.send(readTask,choice('missing'));
  assert.equal(run.steps[0].modelDecision.selected.origin,'project');
  assert.equal(run.steps[0].modelDecision.skipped[0].reason,'model');
  fixture.models.codex[0].available=false;
  run=await fixture.send();
  assert.equal(run.steps[0].modelDecision.selected.model,'second');
  assert.equal(fixture.calls.at(-1).role.access,'read');
  fixture.configure({enabled:false});
  run=await fixture.send();
  assert.equal(run.steps[0].modelDecision,undefined);
  assert.equal(fixture.calls.at(-1).role.model,'first');
  assert.deepEqual(fixture.store.roles,userDefault);
  assert.equal(fixture.store.projectExperience.enabled(fixture.project),true);
});

test('filter read-only, wrong workspace, quota, paid and unapproved providers before dispatching even a single write',async context=>{
  const fixture=await setup(context);
  fixture.models.codex=[{id:'first',quotaExhausted:true},{id:'locked',workspaces:[path.dirname(fixture.project)]},
    {id:'readonly',access:['read']},{id:'paid',paid:true}];
  const candidates=[choice('locked'),choice('readonly'),choice('paid'),backup];
  fixture.configure({candidates});
  let run=await fixture.send(writeTask);
  assert.equal(run.state,'failed');
  assert.deepEqual(run.steps[0].modelDecision.skipped.slice(0,5).map(item=>item.reason),['quota','workspace','access','paid','provider']);
  assert.deepEqual(fixture.catalogs,['codex']);
  assert.equal(fixture.calls.length,0);
  fixture.tools[1].access=['read'];
  fixture.configure({candidates,allowCrossProvider:true});
  run=await fixture.send(writeTask);
  assert.equal(run.state,'failed');
  assert.equal(fixture.calls.length,0);
  run=await fixture.send(readTask);
  assert.deepEqual(fixture.calls.map(call=>[call.role.model,call.role.access]),[['readonly','read']]);
  fixture.configure({candidates,allowPaid:true});
  run=await fixture.send(writeTask);
  assert.equal(run.state,'completed',run.error);
  assert.equal(fixture.calls.at(-1).role.model,'paid');
});

test('tool unavailability, live account quota, then all unavailable and a stale project authorization stop before delivery',async context=>{
  const fixture=await setup(context);
  fixture.configure({allowCrossProvider:true});
  fixture.engine.adapters.readCodexRateLimits=async()=>({});
  fixture.engine.readAutomationQuota=async()=>({status:'ready',aboveReserve:false,windows:[{remainingPercent:0}]});
  let run=await fixture.send();
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.steps[0].modelDecision.selected.model,'backup');
  assert.equal(run.steps[0].modelDecision.skipped[0].reason,'quota');
  fixture.tools[0].available=false;
  fixture.tools[1].available=false;
  run=await fixture.send();
  assert.equal(run.state,'failed');
  assert.equal(run.steps[0].modelDecision.selected,null);
  assert.equal(fixture.calls.length,1);
  fixture.tools[1].available=true;
  fixture.probing=()=>fixture.configure({enabled:false});
  run=await fixture.send();
  assert.equal(run.state,'failed');
  assert.equal(run.steps[0].modelDecision.skipped.at(-1).reason,'changed');
  assert.equal(fixture.calls.length,1);
});

test('a model error switches once, network retries once on the same source, then exhausts the persisted budget',async context=>{
  const fixture=await setup(context);
  fixture.answer=async()=>{throw new Error('model unavailable');};
  let run=await fixture.send();
  assert.equal(run.state,'failed');
  assert.deepEqual(fixture.calls.map(call=>call.role.model),['first','second']);
  assert.equal(run.recovery.used,1);
  assert.equal(run.steps[0].attemptHistory[0].modelDecision.selected.model,'first');
  fixture.calls.length=0;
  fixture.answer=async()=>{throw new Error('network ECONNRESET');};
  run=await fixture.send();
  assert.deepEqual(fixture.calls.map(call=>call.role.model),['first','first','second']);
  assert.equal(run.recovery.used,2);
  assert.equal(run.recovery.lastStop.reason,'budget');
  assert.equal(run.steps[0].modelDecision.remaining,0);
  assert.deepEqual(run.recovery.events.map(event=>event.status),['failed','failed']);
  await fixture.reopen();
  assert.equal(fixture.engine.recoverAutomationRuns(),0);
  assert.equal(fixture.calls.length,3);
});

test('a refused permission, failed test, partial answer or attempted write cannot cause an automatic second dispatch',async context=>{
  const fixture=await setup(context);
  for(const message of ['permission denied: model unavailable','测试失败 network timeout','HTTP 403 model unavailable']) {
    fixture.answer=async()=>{throw new Error(message);};
    const run=await fixture.send();
    assert.equal(run.state,'failed');
    assert.equal(run.steps[0].attempt,1);
  }
  fixture.answer=async call=>{call.onUpdate({text:'partial'});throw new Error('network timeout');};
  await fixture.send();
  const receipt=path.join(fixture.project,'receipt.txt');
  fixture.answer=async()=>{await fs.appendFile(receipt,'one');throw new Error('network timeout');};
  const run=await fixture.send(writeTask);
  assert.equal(run.state,'failed');
  assert.equal(fixture.calls.length,5);
  assert.equal(await fs.readFile(receipt,'utf8'),'one');
  assert.equal(run.steps[0].attempt,1);
});

test('an automation recovery policy shares its lower cap with a project group and never takes an unauthorized fallback',async context=>{
  const fixture=await setup(context);
  fixture.answer=async()=>{throw new Error('network timeout');};
  const ids=await fixture.engine.dispatchAutomation({project:fixture.project,text:readTask,roleId:'developer',
    source:{kind:'automation',name:'组测试',id:'group',occurrence:'a1',recoveryPolicy:{maxRetries:1,fallback:backup}}});
  const run=await settle(fixture,ids);
  assert.equal(run.recovery.used,1);
  assert.equal(run.steps[0].modelDecision.remaining,0);
  assert.deepEqual(fixture.calls.map(call=>call.role.provider),['codex','codex']);
  const disabled=await fixture.engine.dispatchAutomation({project:fixture.project,text:readTask,roleId:'developer',
    source:{kind:'automation',name:'禁用重试',id:'group',occurrence:'a2'}});
  const one=await settle(fixture,disabled);
  assert.equal(one.steps[0].attempt,1);
  assert.equal(one.steps[0].modelDecision.remaining,0);
  assert.equal(fixture.calls.length,3);
});

test('model selection validates authorization again before a prompt and declines a changed tool or model',async context=>{
  const fixture=await setup(context);
  let sent=0;
  fixture.engine.adapters.runStep=async request=>{
    fixture.configure({enabled:false});
    request.beforePrompt(request.role);
    sent++;
    return {text:'unexpected'};
  };
  const run=await fixture.send();
  assert.equal(run.state,'failed');
  assert.match(run.error,/授权已变化/);
  assert.equal(sent,0);
  fixture.configure();
  fixture.engine.adapters.runStep=async request=>{
    request.beforePrompt({model:'different'});
    sent++;
    return {text:'unexpected'};
  };
  const changed=await fixture.send();
  assert.equal(changed.state,'failed');
  assert.equal(sent,0);
});

test('restart resumes only an unsubmitted reserved read, once, with the same budget and the current group authorization',async context=>{
  const fixture=await setup(context);
  const snapshots={};
  const save=fixture.store.save.bind(fixture.store);
  fixture.store.save=thread=>{
    const event=thread.runs.at(-1)?.recovery?.events[0];
    if(event) snapshots[event.status] ||= structuredClone(thread);
    return save(thread);
  };
  fixture.answer=async call=>{
    if(call.role.model==='first') throw new Error('model not found');
    return {text:'保留结果'};
  };
  const original=await fixture.send();
  assert.equal(original.state,'completed',original.error);
  assert.ok(snapshots.reserved && snapshots.running);
  const ids={threadId:snapshots.reserved.id,runId:original.id};
  const restore=async status=>{
    fixture.store.save(structuredClone(snapshots[status]));
    await fixture.reopen();
    fixture.calls.length=0;
    return fixture.engine.recoverAutomationRuns();
  };
  assert.equal(await restore('reserved'),1);
  assert.equal(fixture.engine.recoverAutomationRuns(),0);
  const resumed=await settle(fixture,ids);
  assert.equal(resumed.state,'completed',resumed.error);
  assert.equal(resumed.recovery.used,1);
  assert.deepEqual(fixture.calls.map(call=>call.role.model),['second']);
  assert.equal(await restore('running'),0);
  assert.equal(fixture.calls.length,0);
  fixture.configure({enabled:false});
  assert.equal(await restore('reserved'),0);
  assert.equal(fixture.calls.length,0);
});
