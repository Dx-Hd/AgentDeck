'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {workspace,acceptance,file,proposal,review}=require('./fixtures/long-goal.cjs');

const choice=model=>({provider:'codex',model,effort:''});
const reply={id:'number',kind:'reply',required:true,text:'需要交付编号',replyContains:'AD-109'};

async function runReview(t,{retry=false,unconfirmed=false,onlyAuthors=false,autoFailover=true,
    requireReply=true,repair=false}={}) {
  const f=await workspace(t);
  f.workflow.steps.push({id:'report',roleId:'manager',kind:'summary',access:'read',
    goal:'报告交付编号',dependsOn:['title']});
  const primary=retry?'reviewer':'answer';
  const candidates=onlyAuthors?['dev']:retry?['answer','next']:repair?['revision','reviewer']:['reviewer'];
  f.store.saveProjectTeam(f.project,{roleIds:['manager','developer'],
    profiles:{manager:choice(primary),developer:choice('dev')},
    modelGroups:{manager:{enabled:true,independentReview:true,autoFailover,maxRetries:1,
      allowCrossProvider:false,allowPaid:false,candidates:candidates.map(choice)}}});
  const reviews=[],answers=[];
  f.engine.adapters.listModels=async()=>({provider:'codex',defaultModel:primary,
    models:[primary,...candidates,...(onlyAuthors?[]:['dev'])].map(id=>({id,
      available:!(retry && !answers.length && id==='reviewer' ||
        repair && reviews.length===1 && answers.length===1 && id==='answer')}))});
  f.handler=async (kind,input)=>{
    const confirmedModel=input.role.model;
    if(kind==='write') return {...proposal(),confirmedModel};
    if(kind==='analysis') {
      answers.push(confirmedModel);
      return {text:repair && answers.length===1?'编号尚缺':'交付编号 AD-109',confirmedModel:unconfirmed?undefined:confirmedModel};
    }
    reviews.push(confirmedModel);
    if(retry && confirmedModel==='reviewer') throw new Error('model unavailable');
    return {...review(),confirmedModel};
  };
  await f.start({acceptance:requireReply?acceptance(file,reply):acceptance(file)});
  const run=await f.settle();
  assert.equal(await f.read(),f.initial);
  assert.equal(run.steps.find(step=>step.goalReview)?.modelDecision?.independentReview,true,run.error);
  return {run,answers,reviews,report:f.report()};
}

test('independent goal review excludes the actual summary author but leaves an unrelated status summary alone',async t=>{
  const ordinary=await runReview(t,{requireReply:false});
  assert.equal(ordinary.run.goal.state,'passed',ordinary.run.error);
  assert.deepEqual(ordinary.reviews,['answer']);
  const {run,answers,reviews,report}=await runReview(t);
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(run.deliveryChecks[0].items[1].replyStepId,run.steps[1].id);
  assert.deepEqual(answers,['answer']);
  assert.deepEqual(reviews,['reviewer']);
  assert.equal(report.canAdopt,true);
});

for(const [label,options,reason] of [
  ['unknown author',{unconfirmed:true},'unknown-author'],
  ['only authors available',{onlyAuthors:true},'same-author'],
  ['automatic replacement disabled',{autoFailover:false},'same-author'],
]) test('independent goal review pauses before submission with '+label,async t=>{
  const {run,reviews,report}=await runReview(t,options);
  assert.deepEqual(reviews,[]);
  assert.equal(run.goal.state,'paused');
  assert.equal(report.canAdopt,false);
  assert.equal(run.steps.at(-1).modelDecision.skipped[0].reason,reason);
});

test('a failed independent reviewer cannot fall back to the actual summary author',async t=>{
  const {run,answers,reviews,report}=await runReview(t,{retry:true});
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(answers,['answer']);
  assert.deepEqual(reviews,['reviewer','next']);
  assert.equal(run.recovery.used,1);
  assert.equal(run.recovery.events[0].to.model,'next');
  assert.equal(run.steps.at(-1).attemptHistory[0].modelDecision.selected.model,'reviewer');
  assert.equal(report.canAdopt,true);
});

test('review after a reply repair excludes both the actual original summary author and its replacement',async t=>{
  const {run,answers,reviews,report}=await runReview(t,{repair:true});
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(answers,['answer','revision']);
  assert.deepEqual(reviews,['revision','reviewer']);
  assert.deepEqual(run.deliveryChecks.map(row=>row.items[1].state),['failed','passed']);
  assert.equal(report.canAdopt,true);
});

async function regular(t,{delegate=false}={}) {
  const f=await workspace(t);
  f.store.saveProjectTeam(f.project,{roleIds:['manager','developer','reviewer'],
    profiles:{developer:choice('alpha'),reviewer:choice('assistant')},
    modelGroups:{developer:{enabled:true,allowCrossProvider:false,allowPaid:false,maxRetries:2,
      candidates:[choice('beta'),choice('gamma')]}}});
  f.beta={id:'beta'};
  f.engine.adapters.listModels=async()=>({provider:'codex',defaultModel:'alpha',models:[{id:'alpha'},f.beta,{id:'gamma'}]});
  f.engine.adapters.runStep=async input=>{
    input.beforePrompt(input.role);
    f.calls.push(input.role.model);
    return f.respond(input);
  };
  f.send=async options=>{
    const text='@开发工程师 只读分析本项目。'+(delegate?'可委派审查。':'禁止二次委派。');
    f.ids=await f.engine.send({text,...options});
    return f.settle();
  };
  f.retry=async()=>{
    f.respond=()=>{throw new Error('permission denied');};
    const failed=await f.send();
    assert.equal(failed.state,'failed');
    assert.deepEqual(f.calls,['alpha']);
    const step=failed.steps[0];
    f.respond=f.replacement;
    f.engine.retry({...f.ids,stepId:step.id,expectedAttempt:step.attempt,modelOverride:choice('beta')});
    return f.settle();
  };
  return f;
}

for(const [reason,limits] of [['connection',{available:false}],['quota',{quotaExhausted:true}],['paid',{paid:true}]]) {
  test('manual replacement cannot silently call the original model when the requested model is blocked by '+reason,async t=>{
    const f=await regular(t);
    Object.assign(f.beta,limits);
    f.replacement=input=>({text:'不应派发',confirmedModel:input.role.model});
    const run=await f.retry();
    assert.deepEqual(f.calls,['alpha']);
    assert.equal(run.state,'failed');
    assert.equal(run.steps[0].modelDecision.selected,null);
    assert.equal(run.steps[0].modelDecision.skipped[0].reason,reason);
    assert.equal(run.steps[0].attemptHistory[0].modelDecision.selected.model,'alpha');
  });
}

test('a temporary first-round preference retains the existing ordered fallback when enabled',async t=>{
  const f=await regular(t);
  f.beta.available=false;
  f.respond=input=>({text:'按项目顺序执行',confirmedModel:input.role.model});
  const run=await f.send({modelOverrides:{developer:choice('beta')}});
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(f.calls,['alpha']);
  assert.equal(run.steps[0].modelDecision.skipped[0].reason,'connection');
});

for(const [failure,calls] of [['model unavailable',['alpha','beta']],['network ECONNRESET',['alpha','beta','beta']]]) {
  test('an explicit retry may repeat the same model once for a network failure only · '+failure,async t=>{
    const f=await regular(t);
    f.replacement=input=>{
      if(input.role.model==='beta') throw new Error(failure);
      return {text:'不应自动改派',confirmedModel:input.role.model};
    };
    const run=await f.retry();
    assert.deepEqual(f.calls,calls);
    assert.equal(run.state,'failed');
    assert.equal(run.recovery?.used ?? 0,calls.length-2);
    assert.equal(run.steps[0].modelDecision.selected.model,'beta');
  });
}

for(const unavailable of [false,true]) {
  test('a delegated task returns to the explicitly selected model · '+(unavailable?'selection revoked':'available'),async t=>{
    const f=await regular(t,{delegate:true});
    f.replacement=input=>{
      const confirmedModel=input.role.model;
      if(f.calls.length===2) return {confirmedModel,model:'unconfirmed-label',text:JSON.stringify({
        protocol:'agentdeck.handoff.v1',stepId:input.schema.properties.stepId.enum[0],
        action:'review',targetRoleId:'reviewer',goal:'只读核对依据',reply:'请复核'})};
      if(input.role.id==='reviewer') {
        if(unavailable) f.beta.available=false;
        return {confirmedModel,text:JSON.stringify({verdict:'pass',summary:'核对通过',checks:[]})};
      }
      return {confirmedModel,text:'已按核对意见收尾'};
    };
    const run=await f.retry();
    assert.deepEqual(f.calls,unavailable?['alpha','beta','assistant']:['alpha','beta','assistant','beta']);
    assert.equal(run.state,unavailable?'failed':'completed',run.error);
    assert.equal(run.steps[1].explicitRetryModel,undefined);
    assert.equal(run.steps[2].kind,'continue');
    assert.deepEqual(run.steps[2].explicitRetryModel,choice('beta'));
    if(unavailable) assert.equal(run.steps[2].modelDecision.skipped[0].reason,'connection');
    else assert.equal(run.steps[2].confirmedModel,'beta');
  });
}

test('restart only resumes an unsent network retry still bound to the manual model selection',async t=>{
  const f=await regular(t);
  const save=f.store.save.bind(f.store);
  let snapshot;
  f.store.save=(thread,...args)=>{
    if(thread.runs.at(-1)?.recovery?.events[0]?.status==='reserved') snapshot??=structuredClone(thread);
    return save(thread,...args);
  };
  f.replacement=input=>{
    if(!snapshot) throw new Error('network ECONNRESET');
    return {text:'已完成',confirmedModel:input.role.model};
  };
  const original=await f.retry();
  assert.equal(original.state,'completed',original.error);
  assert.deepEqual(f.calls,['alpha','beta','beta']);
  const adapters=f.engine.adapters;
  for(const changed of [true,false]) {
    const checkpoint=structuredClone(snapshot);
    if(changed) checkpoint.runs[0].steps[0].explicitRetryModel.model='gamma';
    f.store.save(checkpoint);
    await f.close();
    await f.open();
    f.engine.adapters=adapters;
    f.calls.length=0;
    const resumed=f.engine.recoverAutomationRuns();
    assert.equal(f.engine.recoverAutomationRuns(),0);
    const saved=await f.settle();
    assert.equal(resumed,changed?0:1);
    assert.equal(saved.state,changed?'interrupted':'completed',saved.error);
    assert.equal(saved.recovery.used,1);
    assert.deepEqual(f.calls,changed?[]:['beta']);
  }
});
