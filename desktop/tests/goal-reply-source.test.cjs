'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs/promises');
const path=require('node:path');
const {workspace,file,acceptance,review}=require('./fixtures/long-goal.cjs');
const {assessCriteria}=require('../core/delivery-criteria.cjs');
const {answerStep}=require('../core/delivery-remediation.cjs');
const {evidenceRun,checklistRefs}=require('../core/project-evidence-view.cjs');
const {firstCheck}=require('../core/efficiency.cjs');
const {finalDeliveryView}=require('../core/final-delivery-view.cjs');
const {saveDeliveryRecord,automationDeliveryPlan}=require('../core/delivery-record.cjs');
const {finalDeliveryCopy,finalDeliveryPreview,automationDeliveryPreview}=require('../core/automation-delivery-preview.cjs');

const reply={id:'response',kind:'reply',text:'最终答复必须有交付编号 AD-109',replyContains:'AD-109',required:true};
const audit={id:'audit',roleId:'reviewer',goal:'核对原验收项',kind:'review',access:'read',dependsOn:['title']};
const finish={id:'finish',roleId:'manager',goal:'报告交付编号',kind:'summary',access:'read',dependsOn:['title']};
const correct='交付编号 AD-109';
const write=(summary,content='完成')=>({text:JSON.stringify({summary,edits:[{path:file.path,content}]})});
const audited=summary=>({text:JSON.stringify({summary,checks:[],verdict:'pass'})});
const projected=f=>evidenceRun(f.thread(),f.run());

test('a workflow review quoting an inherited condition cannot supply the missing answer or authorize adoption',async t=>{
  const f=await workspace(t);
  f.workflow.steps.push(audit);
  f.workflow.acceptance={replyContains:reply.replyContains};
  f.handler=async kind=>kind==='write'?write('仅更新文件'):kind==='review'?review():audited('已核对要求 AD-109');
  await f.start({maxReworks:0});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.deepEqual(run.goal.rounds[0].failed,['inherited-reply']);
  assert.equal(run.deliveryChecks[0].items[1].replyStepId,run.steps[0].id);
  assert.equal(firstCheck(projected(f)),'failed');
  assert.equal(f.report().canAdopt,false);
  assert.equal(finalDeliveryView(run).saveableReply,undefined);
  await assert.rejects(f.change('adopt'));
  assert.equal(await f.read(),f.initial);
});

test('a file-only correction preserves the original summary and first failure across SQLite reopen',async t=>{
  const f=await workspace(t);
  f.workflow.steps.push(finish);
  let writes=0;
  f.handler=async kind=>kind==='write'?write('仅更新文件',writes++?'完成':'仍未达标'):
    kind==='review'?review():{text:correct};
  await f.start({maxActions:5,acceptance:acceptance(file,reply)});
  const run=await f.settle();
  const author=run.steps.find(step=>step.workflowStepId===finish.id);
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(f.calls,['write','analysis','review','write','review']);
  assert.deepEqual(run.goal.repairs,{[file.id]:1});
  assert.equal(run.goal.remaining,0);
  assert.deepEqual(run.deliveryChecks.map(row=>row.items[1].replyStepId),[author.id,author.id]);
  assert.notEqual(run.deliveryChecks[0].versionKey,run.deliveryChecks[1].versionKey);
  await f.reopen();
  const saved=projected(f);
  assert.equal(firstCheck(saved),'failed');
  assert.deepEqual(saved.deliveryChecks.map(row=>row.items.map(item=>item.state)),[['failed','passed'],['passed','passed']]);
  const latest=saved.deliveryChecks.at(-1);
  for(const deliveryChecks of [[structuredClone(latest),latest],[latest]]) {
    const missingFirst={...f.run(),deliveryChecks};
    const view=evidenceRun(f.thread(),missingFirst);
    assert.equal(firstCheck(view),'unverified');
    assert.deepEqual(checklistRefs(f.thread(),missingFirst,deliveryChecks[0]),[]);
    if(deliveryChecks.length===2) assert.equal(view.deliveryChecks.at(-1).state,'passed');
  }
  assert.equal(f.report().canAdopt,true);
  assert.equal(await f.read(),f.initial);
});

test('same-round answer and file repairs bind to the answer correction, including after a repeated workflow review',async t=>{
  const f=await workspace(t);
  f.workflow.steps.push(audit);
  let writes=0;
  f.handler=async (kind,input)=>kind==='write'?write('仅更新文件',writes++?'完成':'仍未达标'):
    kind==='review'?review():input.schema?.properties?.verdict?audited('核对完毕'):{text:correct};
  await f.start({maxActions:7,acceptance:acceptance(file,reply)});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  const [writer,answer]=run.steps.filter(step=>step.goalRepair);
  assert.deepEqual(writer.goalTargets,[file.id]);
  assert.deepEqual(answer.goalTargets,[reply.id]);
  assert.equal(answer.goalWriter,false);
  assert.equal(run.steps.filter(step=>step.goalCheckOf).length,1);
  assert.deepEqual(run.deliveryChecks.map(row=>row.items[1].replyStepId),[run.steps[0].id,answer.id]);
  assert.deepEqual(projected(f).deliveryChecks.map(row=>row.items.map(item=>item.state)),[['failed','failed'],['passed','passed']]);
  for(const replacement of [{roleId:'other'},{dependsOn:[]},{goalTargets:[file.id]},{state:'interrupted'},
      {goalWriter:true},{output:' '}]) {
    const steps=run.steps.map(step=>step===answer?{...step,...replacement}:step);
    assert.equal(answerStep({...run,steps}),undefined);
  }
  await f.reopen();
  assert.equal(f.report().canAdopt,true);
  assert.equal(firstCheck(projected(f)),'failed');
  assert.equal(checklistRefs(f.thread(),f.run(),f.run().deliveryChecks.at(-1)).length,2);
  await f.change('adopt');
  assert.equal(await f.read(),'完成');
});

test('planning and review alone cannot prove an answer or trigger an invented correction',async t=>{
  const f=await workspace(t);
  f.workflow.text='请只读审查原交付。';
  f.workflow.steps=[{...audit,dependsOn:[]}];
  f.handler=async (kind,input)=>kind==='review'?review():input.schema?.properties?.verdict?audited(correct):{text:correct};
  await f.start({decompose:true,allowedPaths:[],acceptance:acceptance(reply)});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.stage,'proof');
  assert.deepEqual(run.goal.rounds[0].missing,[reply.id]);
  assert.deepEqual(run.goal.rounds[0].failed,[]);
  assert.deepEqual(f.calls,['analysis','analysis']);
  const item=run.deliveryChecks[0].items[0];
  assert.equal(item.state,'unverified');
  assert.match(item.detail,/答复来源/);
  assert.equal(item.replyStepId,undefined);
  assert.equal(firstCheck(projected(f)),'unverified');
});

test('a read-only workflow answer remains authoritative when the auditor omits the requested text',async t=>{
  const f=await workspace(t);
  f.workflow.text='只读分析并报告交付编号。';
  f.workflow.steps[0].access='read';
  f.workflow.steps.push(audit);
  f.handler=async (kind,input)=>kind==='review'?review():input.schema?.properties?.verdict?audited('核对完毕'):{text:correct};
  await f.start({maxActions:3,allowedPaths:[],acceptance:acceptance(reply)});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(firstCheck(projected(f)),'passed');
  assert.equal(run.deliveryChecks[0].items[0].replyStepId,run.steps[0].id);
  assert.deepEqual(f.calls,['analysis','analysis','review']);
  assert.equal(f.report().canAdopt,false);
  for(const patch of [{binding:undefined},{planSeal:undefined},{rounds:[]}]) {
    const invalid={...run,goal:{...run.goal,...patch}};
    assert.equal(firstCheck(evidenceRun(f.thread(),invalid)),'unverified');
    assert.deepEqual(checklistRefs(f.thread(),invalid,invalid.deliveryChecks[0]),[]);
  }
});

test('historical approval of reviewer text cannot become a first pass or replace the workflow answer',async t=>{
  const f=await workspace(t);
  f.workflow.steps.push(audit);
  f.handler=async kind=>kind==='write'?write(correct):kind==='review'?review():audited('复核 AD-109');
  await f.start({maxActions:3,acceptance:acceptance(file,reply)});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(firstCheck(projected(f)),'passed');
  const ordinary={...run,goal:undefined,steps:run.steps.filter(step=>!step.goalReview)};
  const old=await assessCriteria({id:f.thread().id,project:run.goal.directory},ordinary);
  assert.equal(old.state,'passed');
  assert.equal(old.items[1].replyStepId,run.steps[1].id);
  const sparse={state:'passed',items:[{id:file.id,state:'passed',path:file.path,sha256:old.items[0].sha256,
    freshness:'changed'},{id:reply.id,state:'passed',replyStepId:run.steps[1].id}]};
  for(const receipt of [old,sparse]) {
    const historical={...run,deliveryChecks:[receipt]};
    const view=evidenceRun(f.thread(),historical);
    assert.equal(firstCheck(view),'unverified');
    assert.equal(view.goal.state,'unverified');
    assert.equal(receipt.items[1].state,'passed');
  }
  for(const replacement of [{state:'interrupted'},{output:' '},{workflowStepId:undefined}]) {
    const steps=run.steps.map((step,index)=>index?step:{...step,...replacement});
    assert.equal(answerStep({...run,steps}),undefined);
  }
  assert.equal(f.report().canAdopt,true);
});

test('a corrected summary supplies the displayed, copied, automated and manually saved answer',async t=>{
  const f=await workspace(t);
  f.workflow.steps.push(finish);
  let summaries=0;
  f.handler=async kind=>kind==='write'?write('已更新文件'):kind==='review'?review():{text:summaries++?correct:'临时编号'};
  await f.start({maxActions:5,acceptance:acceptance(file,reply)},
    {kind:'automation',id:'delivery',occurrence:'once',name:'交付答复',trigger:'manual',deliveryDirectory:f.root});
  const run=await f.settle();
  await Promise.all([...f.engine.deliveryRecordJobs.values()]);
  const author=run.steps.find(step=>step.goalRepair);
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(author.output,correct);
  const shown=f.engine.threadDetail(f.ids.threadId).runs.at(-1);
  assert.equal(finalDeliveryView(shown).collaboration.result.id,author.id);
  assert.equal(finalDeliveryView(shown).saveableReply.id,author.id);
  assert.equal(finalDeliveryCopy(f.thread(),run.id).output,correct);
  assert.equal(finalDeliveryPreview(f.thread(),run.id).deliveryExcerpt,correct);
  assert.equal(automationDeliveryPreview(run,{},f.thread()).deliveryPreview,correct);
  assert.equal(automationDeliveryPreview(run).deliveryPreview,undefined);
  assert.equal(run.deliveryRecord?.state,'saved');
  const auto=await fs.readFile(path.join(f.root,run.deliveryRecord.filename),'utf8');
  assert.ok(auto.endsWith('## 最终回复原文\n\n'+correct));
  const ref={...f.ids,stepId:author.id,attempt:author.attempt};
  const filePath=path.join(f.root,'manual.md');
  await assert.rejects(saveDeliveryRecord(f.store,{...ref,stepId:run.steps[1].id},()=>assert.fail()),/不可保存/);
  assert.equal(await saveDeliveryRecord(f.store,ref,()=>({filePath})),true);
  assert.ok((await fs.readFile(filePath,'utf8')).endsWith('## 最终回复原文\n\n'+correct));
  const pending={...run,deliveryRecord:undefined};
  assert.equal(automationDeliveryPlan(f.thread(),pending).ref.stepId,author.id);
  const retry={...run,deliveryRecord:{...run.deliveryRecord,state:'failed'},deliveryRecordBody:auto};
  assert.ok(automationDeliveryPlan(f.thread(),retry,{retry:true}));
  assert.equal(automationDeliveryPlan(f.thread(),{...retry,deliveryRecordBody:'## 最终回复原文\n\n临时编号'},{retry:true}),null);
  for(const change of [{state:'unverified'},{state:'paused'},{state:'cancelled'}]) {
    const stale={...pending,goal:{...run.goal,...change}};
    assert.equal(finalDeliveryView(stale).saveableReply,undefined);
    assert.equal(automationDeliveryPlan(f.thread(),stale),null);
  }
  const broken=structuredClone(pending);
  broken.deliveryChecks.at(-1).revision='1'.repeat(64);
  const historical={...f.thread(),runs:[broken]};
  assert.equal(automationDeliveryPlan(historical,broken),null);
  await assert.rejects(saveDeliveryRecord({readArchivedThread:()=>historical},ref,()=>assert.fail()),/不可保存/);
  assert.equal(finalDeliveryCopy(historical,run.id),null);
  assert.equal(finalDeliveryPreview(historical,run.id),null);
  assert.equal(automationDeliveryPreview(broken,{},historical).deliveryPreview,undefined);
  assert.equal(historical.runs[0].steps.find(step=>step.id===author.id).output,correct);
});
