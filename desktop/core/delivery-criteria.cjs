'use strict';

const {createHash}=require('node:crypto');
const {normalizeAcceptance,captureDeliveryBaseline,verifyDelivery}=require('./delivery-check.cjs');
const {checkedBrowser}=require('./local-browser.cjs');
const {isProjectTestScriptId,isLocalProjectTestId,completeCases}=require('./project-test-script.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {savedReviewWorkspaceKey}=require('./saved-review-files.cjs');
const {answerStep}=require('./delivery-remediation.cjs');

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const isChecklist=spec=>spec?.version===1 && Array.isArray(spec.items);

function normalizeCriteria(value) {
  if(!isChecklist(value)) return normalizeAcceptance(value);
  if(!value.items.length || value.items.length>20 || Object.keys(value).some(key=>!['version','items'].includes(key)))
    throw new Error('请设置 1 至 20 条验收要求，不要混用单项条件。');
  const seen=new Set();
  const items=value.items.map((input,index)=>{
    const {id,text,kind,required}=input || {};
    if(typeof id!=='string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id) || seen.has(id)) throw new Error('验收项标识无效或重复。');
    seen.add(id);
    if(typeof text!=='string' || !text.trim() || text.length>1000 || typeof required!=='boolean')
      throw new Error(`请核对第 ${index+1} 项的原文和必需标记。`);
    const item={id,text:text.trim(),kind,required};
    if(kind==='file') {
      const {path,contains,freshness}=input;
      return {...item,...normalizeAcceptance({path,contains,freshness})};
    }
    if(kind==='reply') return {...item,replyContains:normalizeAcceptance({replyContains:input.replyContains}).replyContains};
    if(kind==='browser') {
      const plan=checkedBrowser(input);
      if(!['assertText','assertCount'].includes(plan.steps.at(-1).action)) throw new Error('浏览器验收的最后一步必须是断言。');
      return {...item,...plan};
    }
    if(kind==='test' && isProjectTestScriptId(input.scriptId)) return {...item,scriptId:input.scriptId};
    if(kind==='manual') return item;
    throw new Error(`第 ${index+1} 项的类型或测试标识无效。`);
  });
  if(!items.some(item=>item.required)) throw new Error('请至少设置一条必需的验收要求。');
  return {version:1,items};
}

function baselineBinding(thread,run,items) {
  return digest([thread.id,projectTeamKey(thread.project),run.id,run.acceptance,items]);
}

async function captureCriteria(thread,run) {
  const items=[];
  for(const item of run.acceptance.items) {
    if(item.freshness!=='changed') continue;
    const baseline=await captureDeliveryBaseline(thread.project,item);
    if(baseline.state==='unreadable') throw new Error(`无法建立 ${item.path} 的运行前基线。${baseline.detail}`);
    items.push({id:item.id,...baseline});
  }
  return {version:1,items,binding:baselineBinding(thread,run,items)};
}

function verificationTarget(item) {
  if(item.kind==='test') return {kind:'test',scriptId:item.scriptId};
  if(item.kind==='browser') return {kind:'browser',url:item.url,steps:item.steps};
  throw new Error('只能补测项目测试或浏览器验收项。');
}

function matches(item,record) {
  return item.kind===record?.kind && (item.kind==='test'?item.scriptId===record.scriptId:
    item.kind==='browser' && item.url===record.url && JSON.stringify(item.steps)===JSON.stringify(record.steps));
}

function projectVersion(thread,run) {
  const participants=run.steps.filter(step=>step.access==='write' || step.kind!=='review');
  return digest([thread.id,projectTeamKey(thread.project),run.id,run.acceptance,
    participants.map(step=>[step.id,step.attempt,step.startedAt,step.finishedAt,step.state])]);
}

function verificationBinding(thread,run,record,workspace) {
  if(!workspace || run.namedDraft || run.proposalId || run.parallel || record.namedDraft || record.draftVersion) return null;
  const items=run.acceptance.items.filter(item=>matches(item,record));
  if(!items.length || run.steps.some(step=>step.access==='write' && (step.state!=='completed' || !step.finishedAt || step.finishedAt>record.startedAt))) return null;
  return digest([projectVersion(thread,run),workspace,record.id,record.startedAt,items.map(item=>item.id)]);
}

function verificationSeal(binding,record) {
  const parts=[binding,record.startedAt,record.finishedAt,record.state,record.workbenchTest,record.exitCode,
    record.finalUrl,record.results,record.imageSHA256];
  if(record.caseProof!=null) parts.push(record.caseProof,record.nodeTest,record.localTest);
  return digest(parts);
}

function verificationEvidence(thread,run,item,workspace) {
  const record=run.verifications?.findLast(entry=>matches(item,entry));
  const missing={state:'unverified',detail:'尚无本轮、当前版本与检查配置匹配的回执。'};
  const binding=record && verificationBinding(thread,run,record,workspace);
  if(!record?.id || !binding || record.criteriaBinding!==verificationSeal(binding,record) ||
      !Number.isFinite(record.finishedAt) || record.finishedAt<record.startedAt) return missing;
  const proof={verificationId:record.id,checkedAt:record.finishedAt};
  if(!['passed','failed'].includes(record.state)) return {...proof,...missing,detail:'验证未完成，请补测。'};
  if(item.kind==='test') {
    if(record.state==='passed' && (run.goal || isLocalProjectTestId(record.scriptId)) && !completeCases(record))
      return {...proof,...missing,detail:'测试用例结果不完整，请重新核对。'};
    if(!record.workbenchTest || !Number.isInteger(record.exitCode) || (record.exitCode===0)!==(record.state==='passed'))
      return {...proof,...missing,detail:'缺少工作台测试进程和退出码证据。'};
    return {...proof,state:record.state,detail:`${item.scriptId} · 退出码 ${record.exitCode}`};
  }
  const rows=record.results;
  if(record.finalUrl!==item.url || !Array.isArray(rows) || rows.length!==item.steps.length || !rows.every((row,index)=>
    row?.startedAt>=record.startedAt && row.finishedAt>=row.startedAt && row.finishedAt<=record.finishedAt &&
    row?.action===item.steps[index].action && row.selector===item.steps[index].selector &&
    row.state===(index===rows.length-1?record.state:'passed'))) return {...proof,...missing,detail:'未完整执行到指定断言，请核对网页及步骤后补测。'};
  const last=rows.at(-1);
  if(last.action==='assertText' && record.state==='failed' && !last.textMismatch)
    return {...proof,...missing,detail:'未取得页面文字断言结果，请确认页面可用后补测。'};
  if(last.action==='assertCount' && (!Number.isInteger(last.actualCount) || last.expectedCount!==item.steps.at(-1).value ||
      (last.actualCount===last.expectedCount)!==(record.state==='passed'))) return {...proof,...missing};
  return {...proof,state:record.state,detail:`第 ${rows.length} 步 ${last.selector} · ${record.state==='passed'?'断言通过':last.detail || '断言失败'}`.slice(0,500)};
}

function manualEvidence(item,manual,previous,version) {
  if(manual?.itemId===item.id) {
    if(!['passed','failed'].includes(manual.state) || typeof manual.note!=='string' || !manual.note.trim() || manual.note.length>1000)
      throw new Error('请提供人工核对结论及 1 至 1000 字的依据。');
    if(!version) throw new Error('无法确认原项目版本，请先核对项目文件。');
    return {state:manual.state,manualNote:manual.note.trim(),detail:'人工核对',checkedAt:Date.now()};
  }
  const prior=previous?.items.find(row=>row.id===item.id);
  if(version && prior?.manualNote && ['passed','failed'].includes(prior.state) && previous.versionKey===version) return prior;
  return {state:'unverified',detail:'等待人工核对当前版本。'};
}

async function assessCriteria(thread,run,manual) {
  const spec=normalizeCriteria(run.acceptance);
  if(manual!==undefined && !spec.items.some(item=>item.kind==='manual' && item.id===manual?.itemId))
    throw new Error('请选择本轮的人工验收项。');
  const previous=run.deliveryChecks?.at(-1);
  const answer=answerStep(run);
  const baselineSet=run.deliveryBaseline;
  const baselines=baselineSet?.version===1 && Array.isArray(baselineSet.items) &&
    baselineSet.binding===baselineBinding(thread,run,baselineSet.items)?baselineSet.items:[];
  const workspace=await savedReviewWorkspaceKey(thread.project);
  const scope=projectVersion(thread,run);
  const versionKey=workspace && digest([scope,workspace,answer?.id,answer?.attempt,answer?.output]);
  const attempt=run.steps.findLast(step=>step.access==='write')?.attempt || answer?.attempt || 1;
  const items=[];
  for(const item of spec.items) {
    let proof;
    if(run.goal && item.kind==='reply' && !answer) {
      proof={state:'unverified',detail:'无法确认本轮答复来源，请核对原流程的交付步骤。'};
    } else if(item.kind==='file' || item.kind==='reply') {
      const baseline=baselines.find(entry=>entry.id===item.id);
      proof=await verifyDelivery(thread.project,item,answer?.output,baseline,{fullDigest:true,distinguishMissingProof:true});
      if(item.freshness==='changed' && !baseline)
        Object.assign(proof,{state:'unverified',fileState:'unverified',detail:'缺少与本轮要求匹配的文件基线。'});
      if(item.kind==='reply') Object.assign(proof,{replyStepId:answer?.id,attempt:answer?.attempt || 1});
    } else if(item.kind==='manual') proof=manualEvidence(item,manual,previous,versionKey);
    else proof=verificationEvidence(thread,run,item,workspace);
    items.push({id:item.id,checkedAt:Date.now(),attempt,workspace:`原项目 · ${thread.project}`,workspaceVersion:workspace,...proof});
  }
  if(scope!==projectVersion(thread,run) || workspace && workspace!==await savedReviewWorkspaceKey(thread.project))
    throw new Error('核验期间原项目发生变化，请重新核验。');
  const required=items.filter((row,index)=>spec.items[index].required);
  const failed=required.filter(row=>row.state==='failed').length;
  const missing=required.filter(row=>row.state==='unverified').length;
  const state=failed?'failed':missing?'unverified':'passed';
  const detail=`必需 ${required.length} 项：通过 ${required.length-failed-missing}，失败 ${failed}，未验证 ${missing}。`;
  const revision=digest([scope,versionKey,items.map(row=>[row.id,row.state,row.sha256,row.replySHA256,row.verificationId,row.manualNote])]);
  return {state,detail,items,revision,versionKey,workspace,checkedAt:Date.now()};
}

module.exports={isChecklist,normalizeCriteria,captureCriteria,assessCriteria,verificationBinding,verificationSeal,verificationTarget,matches,projectVersion,baselineBinding};
