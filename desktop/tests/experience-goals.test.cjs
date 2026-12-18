'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {Workflows}=require('../core/workflows.cjs');
const {Plugins}=require('../core/plugins.cjs');
const {ExtensionPacks}=require('../core/extension-packs.cjs');
const {candidatesFor}=require('../core/experience-candidates.cjs');
const {TaskRelay}=require('../core/task-relay.cjs');
const {contextOf,checkTask,checkResult}=require('../core/relay-context.cjs');
const {identity,receiveCode,open,hash}=require('../core/relay-envelope.cjs');

const body='录入前复核源单据中的空白单元格。';
const prompt='请只读核对表格内容。';
const cleanGoal='按原始需求核对表格。';
const copiedGoal=cleanGoal+body;

function fixture(t,scope='task',archive=false) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'ad-goal-experience-'));
  const project=path.join(root,'origin'),other=path.join(root,'recipient');
  for(const dir of [project,other]) fs.mkdirSync(dir);
  const file=archive?path.join(root,'workspace.sqlite'):':memory:';
  const store=new Store(file),calls=[];
  const engine=new Engine(store,{async runStep(call) {
    calls.push(call);
    call.beforePrompt(call.role);
    return f.respond(call);
  }});
  t.after(async()=>{
    await engine.stop();store.close();fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  store.set('project',project);
  store.set('selectedProjectsV1',[project,other]);
  const source={threadId:'thread-source',runId:'first'};
  store.save({id:source.threadId,project,title:'核验记录',createdAt:5,updatedAt:8,runs:[
    {id:source.runId,state:'completed',prompt:'整理表格',steps:[
      {id:'worker',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'completed',output:'已整理表格。'},
    ]},
  ]});
  const records=store.projectExperience;
  const change=input=>records.change({project,details:true,...input});
  const sourceRevision=records.info({project,details:true,...source}).source.revision;
  const [note]=change({action:'confirm',confirmed:true,...source,sourceRevision,scope,topic:'单元格',body,
    roleId:scope==='role'?'developer':''}).items;
  const f={engine,store,calls,project,other,file,flows:new Workflows({store}),
    forget() {change({action:'delete',id:note.id,scope,expectedVersion:note.version});},
    respond(call) {
      if(call.schema?.properties?.tasks) {
        assert.ok(call.prompt.includes(body));
        f.afterPlanPrompt?.();
        return {text:JSON.stringify({reply:'安排核对表格。',tasks:[
          {key:'one',role:'developer',goal:f.goal ?? copiedGoal,after:[]},
        ]})};
      }
      return {text:'已核对。'};
    },
    async settle(ids) {
      const {run}=engine.resolve(ids);
      const deadline=Date.now()+5000;
      while(engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
        if(Date.now()>deadline) throw new Error('等待任务结束超时');
        await delay(10);
      }
      return {ids,run};
    },
    async send(text=prompt) {return f.settle(await engine.send({text,threadId:source.threadId}));},
  };
  return f;
}

test('deleted task experience stays in the original review receipt but not in new suggestions after rework',async t=>{
  const f=fixture(t,'task',true);
  f.respond=call=>{
    if(call.schema?.properties?.tasks) return {text:JSON.stringify({reply:'安排核对。',tasks:[
      {key:'a',role:'developer',goal:'整理表格。',after:[]},
      {key:'b',role:'reviewer',goal:'核对表格。',after:['a']},
    ]})};
    if(call.role.id==='reviewer') {
      assert.equal(call.role.access,'read');
      assert.ok(call.prompt.includes(body));
      return {text:JSON.stringify({verdict:'fail',summary:body,checks:[body]})};
    }
    return {text:'已核对。'};
  };
  const {run,ids}=await f.send('请修改表格，并交审查员核对。');
  assert.equal(run.state,'failed');
  const reviews=run.steps.filter(step=>step.kind==='review');
  assert.equal(reviews.length,2);
  assert.ok(reviews.every(step=>step.rawOutput.includes(body) && step.experienceRefs[0].scope==='task'));
  const history=f.store.readArchivedThread(ids.threadId);
  f.forget();
  const info=f.store.projectExperience.info({project:f.project,details:true,...ids});
  assert.equal(info.items.length,0);
  assert.ok(info.candidates.some(item=>item.kind==='review' && item.roleId==='reviewer'));
  assert.ok(info.candidates.some(item=>item.kind==='repair'));
  assert.ok(!JSON.stringify(info.candidates).includes(body));
  assert.deepEqual(f.store.readArchivedThread(ids.threadId),history);
});

test('expired global text cannot reappear via a failed review attempt in another project after a clean retry',async t=>{
  const f=fixture(t,'task',true);
  const records=f.store.projectExperience;
  const note=records.info({project:f.project,details:true}).items[0];
  const shared='总体复核时关注汇总表中的缺失单元格。',clean='后续核对缺少抬头';
  const expiresAt=Date.now()+60000;
  records.change({project:f.project,action:'promote',id:note.id,expectedVersion:note.version,scope:note.scope,
    targetScope:'global',topic:'汇总核对',body:shared,confirmed:true,globalConfirmed:true,relatedOnly:false,expiresAt});
  await f.engine.setProject(f.other);
  f.respond=call=>{
    assert.equal(call.role.access,'read');
    assert.equal(call.project,f.other);
    const reason=f.calls.length===1?shared:clean;
    return {text:JSON.stringify({verdict:'fail',summary:reason,checks:[reason]}),sessionId:'fixture-'+f.calls.length};
  };
  const ids=await f.engine.dispatchWorkflow({project:f.other,workflow:{
    id:'review-table',name:'复核表格',text:prompt,project:f.other,
    steps:[{id:'check',roleId:'reviewer',kind:'review',access:'read',goal:cleanGoal,dependsOn:[]}],
  }});
  const {run}=await f.settle(ids);
  assert.equal(run.state,'failed');
  assert.ok(f.calls[0].prompt.includes(shared));
  assert.ok(!f.calls[0].prompt.includes(body));
  t.mock.method(Date,'now',()=>expiresAt);
  f.engine.retry({...ids,stepId:run.steps[0].id,expectedAttempt:1});
  await f.settle(ids);
  assert.equal(f.calls.length,2);
  assert.equal(f.calls[1].sessionId,undefined);
  assert.ok(!f.calls[1].prompt.includes(shared));
  const archive=new Store(f.file);
  try {
    const info=archive.projectExperience.info({project:f.other,details:true,...ids});
    assert.equal(info.items.length,0);
    assert.ok(info.candidates.some(row=>row.attempt===2 && row.body.includes(clean)));
    assert.ok(info.candidates.some(row=>row.attempt===1 && row.kind==='review'));
    assert.ok(!JSON.stringify(info.candidates).includes(shared));
    assert.ok(archive.readArchivedThread(ids.threadId).runs[0].steps[0].attemptHistory[0].rawOutput.includes(shared));
  } finally {archive.close();}
});

test('only independently authored excerpts survive in suggestions from referenced repair and delivery history',()=>{
  const run={state:'failed',prompt:'请对照编号核对汇总。',steps:[
    {id:'review',kind:'review',roleId:'reviewer',verdict:'fail',experienceRefs:[{id:'past',scope:'role',version:1}],
      rawOutput:JSON.stringify({verdict:'fail',summary:body,checks:[body,'对照编号核对汇总']})},
    {id:'fix',kind:'work',roleId:'developer',goalRepair:true,goalTargets:['part']},
  ],acceptance:{items:[{id:'part',text:body}]},deliveryChecks:[{state:'failed',items:[{id:'part',state:'failed'}]}]};
  const suggestions=candidatesFor(run);
  assert.deepEqual(suggestions.map(row=>row.kind),['review','repair','delivery']);
  assert.match(suggestions[0].body,/对照编号核对汇总/);
  assert.ok(!JSON.stringify(suggestions).includes(body));
  const template={...run,source:{kind:'automation'},prompt:body};
  assert.ok(!JSON.stringify(candidatesFor(template)).includes(body));
  const passed={...template,state:'completed',deliveryChecks:[{state:'passed',items:[{id:'part',state:'passed'}]}]};
  assert.ok(!JSON.stringify(candidatesFor(passed)).includes(body));
  delete run.steps[0].experienceRefs;
  assert.ok(candidatesFor(run).every(row=>row.body.includes(body)));
});

test('deleting a note during planning prevents its copied assignment from reaching the worker',async t=>{
  const f=fixture(t);
  f.afterPlanPrompt=f.forget;
  const {run}=await f.send();
  assert.deepEqual(f.calls.map(call=>call.role.id),['manager']);
  assert.equal(run.state,'failed');
  assert.match(run.error,/经验/);
  assert.ok(!run.error.includes(body));
});

test('a delegated goal cannot copy a role-only note to a colleague outside that role',async t=>{
  const f=fixture(t,'role');
  f.respond=call=>{
    const schema=call.schema.properties;
    const delegate=f.calls.length===1;
    return {text:JSON.stringify({protocol:schema.protocol.enum[0],stepId:schema.stepId.enum[0],
      action:delegate?'delegate':'complete',reply:'核对交接',targetRoleId:delegate?'designer':'',goal:delegate?copiedGoal:''})};
  };
  const {run}=await f.send('@开发工程师 请只读核对表格，先请同事提供展示标题。');
  assert.ok(f.calls[0].prompt.includes(body));
  assert.deepEqual(f.calls.map(call=>call.role.id),['developer']);
  assert.equal(run.state,'failed');
  assert.match(run.error,/经验/);
});

test('a valid task-scoped goal runs locally but requires explicit rewriting in both workflow drafts before replay',async t=>{
  const f=fixture(t);
  const {run,ids}=await f.send();
  assert.equal(run.state,'completed',run.error);
  const step=run.steps.find(item=>item.roleId==='developer');
  assert.equal(step.goal,copiedGoal);
  assert.equal(step.experienceRefs[0].scope,'task');
  assert.ok(f.calls.find(call=>call.role.id==='developer').prompt.includes(copiedGoal));
  const draft=f.flows.preview(ids);
  assert.ok(!JSON.stringify(draft).includes(body));
  assert.match(draft.steps[0].goal,/重新填写/);
  assert.equal(draft.literalDraft.steps[0].goal,draft.steps[0].goal);
  assert.equal(draft.steps[1].goal,run.steps.at(-1).goal);
  assert.throws(()=>f.flows.save({source:ids}),/重新填写/);
  assert.throws(()=>f.flows.save(draft),/重新填写/);
  f.forget();
  assert.ok(!JSON.stringify(f.flows.preview(ids)).includes(body));
  draft.steps[0].goal=copiedGoal;
  assert.throws(()=>f.flows.save(draft),/重新填写/);
  draft.steps[0].goal='新要求。'+body;
  assert.throws(()=>f.flows.save(draft),/重新填写/);
  draft.steps[0].goal=cleanGoal;
  const saved=f.flows.save(draft);
  assert.ok(!JSON.stringify(saved).includes(body));
  const workflow=f.flows.resolve({id:saved.id},{project:f.other});
  const replay=await f.settle(await f.engine.dispatchWorkflow({project:f.other,workflow}));
  assert.equal(replay.run.state,'completed',replay.run.error);
  const recipient=f.calls.filter(call=>call.project===f.other);
  assert.equal(recipient.length,2);
  assert.ok(recipient[0].prompt.includes(cleanGoal));
  assert.ok(recipient.every(call=>!call.prompt.includes(body)));
  assert.equal(step.goal,copiedGoal);
});

test('previous workflow copies traceable to an old manager assignment stay in history but cannot replay',async t=>{
  const f=fixture(t);
  const {run,ids}=await f.send();
  assert.equal(run.state,'completed',run.error);
  for(const step of run.steps) delete step.goalExperience;
  f.store.save(f.store.threads.get(ids.threadId));
  const draft=f.flows.preview(ids);
  const old={id:'old',source:ids,name:'旧工作流',text:prompt,steps:draft.steps,acceptance:null};
  old.steps[0].goal=copiedGoal;
  f.store.set('workflowsV1',[old]);
  assert.throws(()=>f.flows.resolve({id:old.id},{project:f.other}),/来源经验/);
  f.forget();
  assert.throws(()=>f.flows.resolve({id:old.id},{project:f.other}),/来源经验/);
  assert.equal(f.flows.local()[0].steps[0].goal,copiedGoal);
});

test('old parameterized assignments are checked from a cold archive without loading the thread or disturbing manual rewrites',async t=>{
  const f=fixture(t,'task',true);
  f.goal='按 2026-10-04 的单据核对。'+body;
  const {run,ids}=await f.send();
  assert.equal(run.state,'completed',run.error);
  for(const step of run.steps) delete step.goalExperience;
  f.store.save(f.store.threads.get(ids.threadId));
  const draft=f.flows.preview(ids);
  const old={id:'archived',source:ids,name:'旧模板',text:prompt,steps:draft.steps,acceptance:null};
  old.steps[0].goal=f.goal.replace('2026-10-04','{{date}}');
  const edited=structuredClone(old);
  edited.id='explicit';
  edited.steps[0].goal=cleanGoal;
  f.store.set('workflowsV1',[old,edited]);
  f.forget();
  const store=new Store(f.file);
  try {
    const flows=new Workflows({store});
    const packs=new ExtensionPacks({store,plugins:new Plugins({store}),workflows:flows});
    const manifest=id=>packs.export({id:'portable',name:'模版',version:'1.0.0',pluginIds:[],workflowIds:[id]});
    const read=t.mock.method(store,'readArchivedThread');
    assert.equal(store.threads.cold.has(ids.threadId),true);
    const [view,allowed]=flows.snapshot();
    assert.ok(!JSON.stringify(view).includes(body));
    assert.match(view.block,/来源经验/);
    assert.match(view.packIssues[0],/重新填写/);
    assert.equal(view.steps.at(-1).goal,old.steps.at(-1).goal);
    assert.deepEqual(allowed,edited);
    assert.deepEqual(flows.snapshot(),[view,allowed]);
    assert.equal(read.mock.callCount(),1);
    assert.equal(flows.local()[0].steps[0].goal,old.steps[0].goal);
    assert.throws(()=>manifest(old.id),/来源经验/);
    assert.equal(manifest(edited.id).workflows[0].steps[0].goal,cleanGoal);
    assert.throws(()=>flows.resolve({id:old.id},{project:f.other}),/来源经验/);
    assert.equal(flows.resolve({id:edited.id},{project:f.other}).steps[0].goal,cleanGoal);
    assert.equal(store.threads.cold.has(ids.threadId),true);
  } finally {store.close();}
});

test('an omitted local path can be rewritten for portability but never copied into the executable template',async t=>{
  const f=fixture(t);
  const localGoal='核对 C:\\archive\\record.txt 的内容。';
  f.goal=localGoal+body;
  const {run,ids}=await f.send();
  assert.equal(run.state,'completed',run.error);
  const draft=f.flows.preview(ids);
  assert.ok(!JSON.stringify(draft).includes('archive'));
  draft.steps[0].goal=localGoal;
  assert.throws(()=>f.flows.save(draft),/路径/);
  draft.steps[0].goal=cleanGoal;
  const saved=f.flows.save(draft);
  assert.equal(f.flows.resolve({id:saved.id},{project:f.other}).steps[0].goal,cleanGoal);
});

test('unrelated assignments and text explicitly supplied by the user survive deletion and workflow reuse unchanged',async t=>{
  for(const [request,goal] of [[prompt,cleanGoal],[prompt+body,copiedGoal]]) {
    const f=fixture(t);
    f.goal=goal;
    f.afterPlanPrompt=f.forget;
    const {run,ids}=await f.send(request);
    assert.equal(run.state,'completed',run.error);
    assert.ok(f.calls.find(call=>call.role.id==='developer').prompt.includes(goal));
    const saved=f.flows.save({source:ids});
    const replay=f.flows.resolve({id:saved.id},{project:f.other});
    assert.equal(replay.steps[0].goal,goal);
    assert.equal(replay.text,request);
  }
});

test('relay omits only source experience from the encrypted offer, rechecks changed previews and retains local history',async t=>{
  const f=fixture(t);
  const respond=f.respond;
  f.respond=call=>call.schema?.properties?.tasks?respond(call):
    {text:'交付成果仍可用。'+body+'\n'+body+'\nsecret=DEMO_REDACTED_123456'};
  const {run,ids}=await f.send();
  assert.equal(run.state,'completed',run.error);
  const last=run.steps.at(-1);
  const original=last.output;
  const relay=new TaskRelay(f.engine),peer=identity();
  // Keep this test focused on the context and offer confirmation. Real Git
  // snapshots are exercised separately by task-relay.test.cjs.
  t.mock.method(require('../core/relay-files.cjs'),'snapshot',async()=>({
    bundle:{base:'a'.repeat(40),digest:'b'.repeat(64),files:[]},indexHash:'index',identity:'root',
  }));
  const prepare=async()=> (await relay.control({project:f.project,operation:'prepare',...ids,code:receiveCode(peer.code)})).preview;
  const confirm=preview=>relay.control({project:f.project,operation:'confirm',token:preview.token,proof:preview.fingerprint});
  const previous=await prepare();
  assert.ok(!JSON.stringify(previous.task).includes(body));
  assert.match(previous.task.progress.steps[1].goal,/经验/);
  assert.match(previous.task.reply,/交付成果仍可用。.*经验/);
  assert.doesNotMatch(previous.task.reply,/DEMO_REDACTED/);
  last.output='预览后新增的交付。\n'+original;
  f.store.save(f.store.threads.get(ids.threadId));
  await assert.rejects(confirm(previous),/重新预览/);
  const revised=await prepare();
  assert.ok(!JSON.stringify(revised.task).includes(body));
  assert.match(revised.task.reply,/预览后新增的交付/);
  last.output=original;
  f.store.save(f.store.threads.get(ids.threadId));
  f.forget();
  const preview=await prepare();
  assert.deepEqual(preview.task,previous.task);
  await confirm(preview);
  const packet=relay.export({project:f.project,id:preview.id});
  assert.equal(hash(packet).slice(0,16).toUpperCase(),preview.fingerprint);
  const {task}=open(peer,packet).payload;
  checkTask(task);
  assert.deepEqual(task,preview.task);
  assert.equal(task.prompt,prompt);
  assert.equal(last.output,original);
  assert.equal(run.steps[1].goal,copiedGoal);
  const {progress,...legacy}=task;
  checkTask(legacy);
  checkResult({threadId:task.threadId,runId:task.runId,state:task.state,reply:task.reply});
});

test('relay return and legacy receipts keep user text and unrelated delivery but never grant local experience',async t=>{
  for(const [request,reply] of [[prompt,'正常结论。'],[prompt+body,'核对用户原话。'+body],[prompt,'保留结论。'+body]]) {
    const f=fixture(t);
    f.respond=()=>({text:reply+'\nsecret=DEMO_REDACTED_123456'});
    const {run,ids}=await f.send('@开发工程师 '+request+'禁止二次委派。');
    assert.equal(run.state,'completed',run.error);
    const step=run.steps.at(-1);
    assert.ok(f.calls[0].prompt.includes(body));
    const thread=f.store.threads.get(ids.threadId);
    const current=contextOf(thread,run,f.store.projectExperience);
    const expected=request.includes(body);
    assert.equal(current.reply.includes(body),expected);
    assert.ok(current.reply.includes(reply.split(body)[0]));
    assert.doesNotMatch(current.reply,/DEMO_REDACTED/);
    const legacy=structuredClone(run);
    delete legacy.steps.at(-1).outputExperience;
    const old=contextOf(thread,legacy,f.store.projectExperience);
    assert.equal(old.reply.includes(body),expected);
    assert.ok(old.reply.includes(reply.split(body)[0]));
    f.forget();
    run.source={kind:'relay',transferId:'return-local'};
    f.store.save(thread);
    const result=new TaskRelay(f.engine).continuation(f.project,run.source.transferId).result;
    checkResult(result);
    assert.equal(result.reply,current.reply);
    assert.equal(result.progress.steps[0].goal,'本机续做');
    assert.ok(step.output.includes(reply));
    if(!expected && reply.includes(body)) {
      step.output='变动导致旧区间错位。'+reply;
      const changed=contextOf(thread,run,f.store.projectExperience);
      assert.ok(!changed.reply.includes(body));
      assert.match(changed.reply,/无法核对/);
    }
  }
});

test('relay also filters a failed provider detail before truncating it for the progress preview',async t=>{
  const f=fixture(t);
  f.respond=()=>{throw new Error('工具未完成。'+'表'.repeat(163)+body);};
  const {run,ids}=await f.send('@开发工程师 请只读核对表格内容，禁止二次委派。');
  assert.equal(run.state,'failed');
  const thread=f.store.threads.get(ids.threadId);
  const detail=()=>contextOf(thread,run,f.store.projectExperience).progress.steps[0].detail;
  assert.ok(run.steps[0].error.includes(body));
  assert.ok(detail().startsWith('工具未完成。'));
  assert.ok(!detail().includes(body.slice(0,4)));
  f.forget();
  assert.match(detail(),/无法核对/);
});
