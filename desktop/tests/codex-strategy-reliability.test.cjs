'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const transport=require('../core/rpc.cjs');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');

const project=fs.realpathSync.native(__dirname);
const sessionId='isolated-thread';
const role={id:'developer',provider:'codex',access:'read',model:'standard',effort:''};
const options={binary:'never-spawn',role,project,sessionId,prompt:'只读核对',onUpdate(){}};
const probe={binary:options.binary,project};
const message=text=>({type:'agentMessage',id:'answer',phase:'final_answer',text});
const complete=(id,text)=>({turn:{id,status:'completed',items:[message(text)]}});
const failed=(id,items=[])=>({turn:{id,status:'failed',error:{message:'network ECONNRESET'},items}});

// Exercise the provider, its actual model normalization and Engine's retry path.
// Only the local transport is simulated. No CLI is started.
function fixture(t,{pages=[{data:[{id:'standard'},{id:'fallback'}]}],defaults={model:'standard'},formal={},turn}={}) {
  let submitted=0;
  const mock=t.mock.method(transport,'openRpc',handlers=>({
    stopped:transport.deferred().promise,notify(){},async close(){},
    async request(method,params) {
      if(method==='initialize' || method==='thread/unsubscribe') return {};
      if(method==='model/list') return pages[Number(params.cursor || 0)];
      if(method==='thread/start' || method==='thread/resume') {
        if(params.ephemeral) return defaults;
        return {thread:{id:sessionId,cwd:project},sandbox:{type:'readOnly'},model:params.model || defaults.model,...formal};
      }
      assert.equal(method,'turn/start');
      const index=++submitted;
      const emit=(name,body)=>handlers.onNotify(name,{threadId:sessionId,...body});
      if(turn && index===1) return turn(emit,handlers);
      emit('turn/completed',complete('fallback','被重新派发'));
      return {turn:{id:'fallback'}};
    },
  }));
  const file=require.resolve('../core/codex-provider.cjs'),cached=require.cache[file];
  delete require.cache[file];
  try {
    const provider=require(file);
    return {...provider,submissions:()=>submitted};
  } finally {
    mock.mock.restore();
    if(cached) require.cache[file]=cached;
    else delete require.cache[file];
  }
}

async function dispatch(t,provider,{automation=false,model='standard',autoFailover=true,allowPaid=false}={}) {
  const store=new Store(':memory:');
  const engine=new Engine(store,{
    listModels:request=>provider.listCodexModels({...request,binary:'never-spawn'}),
    runStep:call=>provider.runCodex({...call,binary:'never-spawn'}),
  });
  t.after(async()=>{await engine.stop();store.close();});
  await engine.setProject(project);
  const text='@开发工程师 只读检查当前项目，禁止二次委派。';
  if(!automation) store.saveProjectTeam(project,{roleIds:['developer'],profiles:{developer:{provider:'codex',model}},
    modelGroups:{developer:{enabled:true,maxRetries:1,allowPaid,allowCrossProvider:false,autoFailover,
      candidates:[{provider:'codex',model:'fallback'}]}}});
  const ids=automation?await engine.dispatchAutomation({project,text,roleId:'developer',
    source:{kind:'automation',name:'只读检查',trigger:'manual',id:'rule',occurrence:'manual:1',recoveryPolicy:{maxRetries:1}}}):
    await engine.send({text});
  const {run}=engine.resolve(ids);
  const deadline=Date.now()+5000;
  while(['running','queued'].includes(run.state) || engine.active.has(run.id)) {
    assert.ok(Date.now()<deadline,'等待本机模拟回执超时');
    await delay(5);
  }
  return store.readArchivedThread(ids.threadId).runs[0];
}

test('Codex hidden, ambiguous or unknown defaults never synthesize an unpriced candidate',async t=>{
  const matrix=[
    ['hidden',[{id:'standard',hidden:true,paid:true}]],
    ['hidden-alias',[{id:'standard',model:'canonical',hidden:true,requiresPayment:true}]],
    ['duplicate',[{id:'standard',paid:true},{id:'standard'}]],
    ['alias-collision',[{id:'standard',model:'paid',billing:'paid'},{id:'visible',model:'standard'}]],
    ['hidden-later',[{model:'standard'},{model:'STANDARD',hidden:true,paid:true}]],
    ['invalid-paid-alias',[{id:'standard',model:{},paid:true},{id:'standard'}]],
    ['unknown',[{id:'other',isDefault:true}]],
  ];
  for(const [name,claims] of matrix) await t.test(name,async t=>{
    const pages=[{data:[claims[0]],nextCursor:'1'},{data:[...claims.slice(1),{id:'fallback'}]}];
    const provider=fixture(t,{pages});
    const catalog=await provider.listCodexModels(probe);
    assert.ok(catalog.models.some(item=>item.id==='fallback'));
    assert.equal(catalog.defaultModel,'');
    assert.equal(catalog.models.some(item=>item.id.toLowerCase()==='standard'),false);
    const run=await dispatch(t,provider,{model:'',autoFailover:false});
    assert.equal(provider.submissions(),0);
    assert.equal(run.state,'failed');
  });
});

test('Codex preserves payment restrictions on model IDs, aliases and the effective project default',async t=>{
  const cases=[
    ['alias',{data:[{id:'standard',model:'canonical',paid:true}]}],
    ['case-alias',{data:[{id:'STANDARD',requiresPayment:true}]}],
    ['page',{data:[{id:'standard'}],billing:'paid'}],
    ['default',{data:[{id:'standard'}]},{model:'standard',paid:true}],
  ];
  for(const [name,page,defaults] of cases) await t.test(name,async t=>{
    const provider=fixture(t,{pages:[page],defaults});
    const catalog=await provider.listCodexModels(probe);
    const selected=catalog.models.find(item=>item.id===catalog.defaultModel);
    assert.ok(selected && (selected.paid || catalog.paid));
    const run=await dispatch(t,provider,{model:'',autoFailover:false});
    assert.equal(provider.submissions(),0);
    assert.equal(run.steps[0].modelDecision.skipped[0].reason,'paid');
  });
});

test('a matching visible default and its effort survive pagination and are still selectable',async t=>{
  const provider=fixture(t,{pages:[{data:[{id:'premium',paid:true}],nextCursor:'1'},
    {data:[{id:'standard',supportedReasoningEfforts:[{reasoningEffort:'low'}],defaultReasoningEffort:'low'}]}],
    turn(emit) {
      emit('turn/completed',complete('active','已核对'));
      return {turn:{id:'active'}};
    }});
  const catalog=await provider.listCodexModels(probe);
  assert.equal(catalog.defaultModel,'standard');
  assert.equal(catalog.defaultEffort,'low');
  assert.deepEqual(catalog.models.find(item=>item.id==='standard').efforts,['low']);
  const run=await dispatch(t,provider,{model:''});
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.steps[0].confirmedModel,'standard');
  assert.equal(provider.submissions(),1);
});

test('a newly required payment at formal thread opening stops before submitting the prompt',async t=>{
  const provider=fixture(t,{formal:{requiresPayment:true}});
  const run=await dispatch(t,provider);
  assert.equal(provider.submissions(),0);
  assert.equal(run.state,'failed');
  assert.ok(run.steps[0].modelDecision.blocked);
});

test('catalogue pages, actual session metadata and duplicate effort entries retain the strictest constraints',async t=>{
  const provider=fixture(t,{
    pages:[{data:[{id:'first'}],remainingPercent:7,nextCursor:'1'},
      {data:[{id:'standard',supportedReasoningEfforts:[{reasoningEffort:'high',billing:'PAID'},
        {reasoningEffort:'high',remainingPercent:42},{reasoningEffort:'low',access:['read']}]}],
       limits:{remainingPercent:44,access:['read']}}],
    defaults:{model:'standard',reasoningEffort:'high',thread:{limits:{quotaExhausted:true}}},
  });
  const catalog=await provider.listCodexModels(probe);
  assert.equal(catalog.remainingPercent,7);
  assert.deepEqual(catalog.access,['read']);
  const row=catalog.models.find(item=>item.id==='standard');
  assert.deepEqual(row.efforts,['high','low']);
  assert.deepEqual(row.effortLimits.high,{paid:true,remainingPercent:42});
  assert.deepEqual(row.effortLimits.low,{access:['read']});
  assert.equal(row.quotaExhausted,true);
  const stopped=await dispatch(t,provider,{autoFailover:false});
  assert.equal(provider.submissions(),0);
  assert.equal(stopped.state,'failed');
});

test('new billing metadata inside thread/start cannot bypass a restricted group',async t=>{
  const provider=fixture(t,{formal:{thread:{id:sessionId,cwd:project,limits:{billing:'paid'}}}});
  const run=await dispatch(t,provider);
  assert.equal(provider.submissions(),0);
  assert.equal(run.state,'failed');
  assert.equal(run.recovery?.used || 0,0);
});

test('an explicitly authorized paid model can run and reports no invented charge',async t=>{
  const provider=fixture(t,{pages:[{data:[{id:'standard',paid:true}]}],formal:{requiresPayment:true},
    turn(emit) {
      emit('turn/completed',complete('paid','已核对'));
      return {turn:{id:'paid'}};
    }});
  const run=await dispatch(t,provider,{allowPaid:true});
  assert.equal(run.state,'completed',run.error);
  assert.equal(provider.submissions(),1);
  assert.equal(run.steps[0].confirmedCost,undefined);
});

test('early replay from a resumed thread cannot settle, label or stream a different turn',async t=>{
  for(const order of ['before-ack','after-ack']) await t.test(order,async t=>{
    const provider=fixture(t,{turn(emit) {
      emit('turn/started',{turn:{id:'old'}});
      emit('item/agentMessage/delta',{turnId:'old',itemId:'answer',delta:'上轮分片'});
      emit('model/rerouted',{turnId:'old',toModel:'prior-model'});
      emit('turn/completed',complete('old','上轮结果'));
      const deliver=()=>{
        emit('turn/started',{turn:{id:'new'}});
        emit('item/agentMessage/delta',{turnId:'new',itemId:'answer',delta:'本轮分片'});
        emit('turn/completed',complete('new','本轮结果'));
      };
      if(order==='before-ack') deliver();
      else setImmediate(deliver);
      return {turn:{id:'new'}};
    }});
    const updates=[];
    const answer=await provider.runCodex({...options,onUpdate:patch=>updates.push(patch)});
    assert.equal(answer.text,'本轮结果');
    assert.equal(answer.confirmedModel,'standard');
    assert.doesNotMatch(JSON.stringify(updates),/上轮|prior-model/);
    assert.ok(updates.some(patch=>patch.text==='本轮分片'));
  });
});

test('missing or contradictory turn identity cannot acknowledge a delivery, authorize replay or leak its text',async t=>{
  for(const mode of ['missing-ack','missing-receipt','contradiction','other-thread','disconnect','initial-flood']) await t.test(mode,async t=>{
    const provider=fixture(t,{turn(emit) {
      const done=complete('active','归属不明的回复');
      if(mode==='missing-receipt') delete done.turn.id;
      if(mode==='contradiction') done.turnId='another';
      if(mode==='initial-flood') for(let i=0;i<4097;i++) emit('turn/started',{turn:{id:'old'}});
      emit('turn/completed',done);
      if(mode==='disconnect') throw new Error('network ECONNRESET');
      if(mode==='missing-ack') return {turn:{}};
      return {turn:{id:'active'},...(mode==='other-thread'?{threadId:'foreign'}:{})};
    }});
    const run=await dispatch(t,provider);
    assert.equal(run.state,'failed');
    assert.equal(provider.submissions(),1);
    assert.equal(run.steps[0].failure.unverifiedTurn,true);
    assert.equal(run.steps[0].failure.recoverableKind,undefined);
    assert.doesNotMatch(JSON.stringify(run),/归属不明的回复/);
  });
});

test('a failed turn preserves its partial answer and cannot trigger a model group retry or automation retry',async t=>{
  for(const automation of [false,true]) for(const mode of ['completion','started','delta','placeholder']) {
    await t.test((automation?'automation ':'group ')+mode,async t=>{
      const provider=fixture(t,{turn(emit) {
        emit('turn/started',{turn:{id:'active'}});
        if(mode==='started') emit('item/started',{turnId:'active',item:message('部分正文')});
        if(mode==='delta') emit('item/agentMessage/delta',{turnId:'active',itemId:'answer',delta:'部分正文'});
        if(mode==='placeholder') {
          for(const delta of ['部分','正文']) emit('item/agentMessage/delta',{turnId:'active',itemId:'answer',delta});
          emit('item/completed',{turnId:'active',item:message('')});
        }
        emit('turn/completed',failed('active',mode==='completion'?[message('部分正文')]:[]));
        return {turn:{id:'active'}};
      }});
      const run=await dispatch(t,provider,{automation});
      assert.equal(provider.submissions(),1);
      assert.equal(run.state,'failed');
      assert.equal(run.recovery?.used || 0,0);
      assert.equal(run.steps[0].rawOutput,'部分正文');
      assert.equal(run.steps[0].failure.sawReplyText,true);
      assert.equal(run.steps[0].failure.recoverableKind,undefined);
    });
  }
});

test('a matching envelope cannot validate a foreign nested turn or any item in its receipt',async t=>{
  for(const mode of ['turn','ack','ack-item','item-turn','item-thread','item/started','item/completed']) await t.test(mode,async t=>{
    const provider=fixture(t,{turn(emit) {
      const ack={turn:{id:'active'}},done=complete('active','不能先公布其中一条');
      const foreign={...message('其他会话正文'),id:'second',threadId:'foreign'};
      if(mode==='ack') ack.turn.threadId='foreign';
      if(mode==='ack-item') ack.turn.items=[foreign];
      if(mode==='turn') done.turn.threadId='foreign';
      if(mode==='item-turn') done.turn.items.push({...foreign,threadId:sessionId,turnId:'old'});
      if(mode==='item-thread') done.turn.items.push(foreign);
      if(mode.startsWith('item/')) emit(mode,{turnId:'active',item:foreign});
      emit('turn/completed',done);
      return ack;
    }});
    const run=await dispatch(t,provider);
    assert.equal(run.state,'failed');
    assert.equal(run.steps[0].failure.unverifiedTurn,true);
    assert.equal(provider.submissions(),1);
    assert.doesNotMatch(JSON.stringify(run),/其他会话正文|不能先公布/);
  });
});
