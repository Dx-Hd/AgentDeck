'use strict';

const path=require('node:path');

const acceptanceFor=run=>run.acceptance ?? run.source?.acceptance ?? null;

function answerStep(run) {
  return run.steps.findLast(step=>step.state==='completed' && step.deliveryRemediation?.scopes.includes('reply'))
    || run.steps.findLast(step=>!step.deliveryRemediation && step.state==='completed');
}

function failureKinds(spec,evidence) {
  if(!spec || evidence?.state!=='failed') return [];
  if(Array.isArray(evidence.failureKinds)) return evidence.failureKinds;
  // 0.9 persisted per-reply results and localized file details, before per-file states existed.
  const kinds=[];
  if(spec.path && !/^(?:已找到指定文件。|已读到要求的原文。)/.test(evidence.detail || '')) kinds.push('file');
  if(evidence.replyMatched===false) kinds.push('reply');
  return kinds;
}

function fileKey(value,project) {
  const local=path.isAbsolute(value)?path.relative(project,value):value;
  const normalized=path.normalize(local).replaceAll('\\','/');
  return process.platform==='win32'?normalized.toLowerCase():normalized;
}

function remediationTargets(thread,run,roles) {
  const spec=acceptanceFor(run), evidence=run.deliveryChecks?.at(-1);
  const failures=failureKinds(spec,evidence);
  if(!failures.length) return [];
  const fileWanted=failures.includes('file') && !(spec.freshness==='changed' && !['missing','present'].includes(run.deliveryBaseline?.state));
  const replyWanted=failures.includes('reply');
  const original=run.steps.filter(step=>step.state==='completed' && !step.deliveryRemediation && step.role?.id);
  const enabled=new Map(roles.filter(role=>role.enabled!==false).map(role=>[role.id,role]));
  const writers=fileWanted?original.filter(s=>s.access==='write' && enabled.get(s.roleId)?.access==='write'):[];
  const expected=fileWanted?fileKey(spec.path,thread.project):'';
  const matched=writers.filter(step=>step.files?.some(f=>typeof f==='string' && fileKey(f,thread.project)===expected));
  const owner=matched.at(-1) || writers.at(-1);
  const writerByRole=new Map([...writers,...matched].map(s=>[s.roleId,s]));
  const last=answerStep(run);
  const final=replyWanted && enabled.has(last?.roleId)?last:null;
  const byRole=new Map();
  for(const step of original) {
    if(!enabled.has(step.roleId)) continue;
    // Select one original step per role. Prefer its recorded write against the actual path.
    const writer=writerByRole.get(step.roleId);
    if(!writer && !replyWanted) continue;
    const source=writer || step;
    const scopes=[...(writer?['file']:[]),...(replyWanted?['reply']:[])];
    const recommendedScopes=[];
    if(owner?.roleId===step.roleId) recommendedScopes.push('file');
    if(final?.roleId===step.roleId) recommendedScopes.push('reply');
    byRole.set(step.roleId,{stepId:source.id,roleId:step.roleId,roleName:source.roleName,access:source.access,
      scopes,recommendedScopes,recommended:Boolean(recommendedScopes.length)});
  }
  const targets=[...byRole.values()];
  // The previous answer author may have since been disabled. An already participating role can still answer.
  if(replyWanted && !final && targets.length) {
    const fallback=targets.find(t=>t.recommended) || targets.at(-1);
    fallback.recommendedScopes.push('reply');fallback.recommended=true;
  }
  return targets;
}

function correctionGoal(scopes,spec,check) {
  const text=['这是同一轮任务的交付补交。只处理以下未通过的部分，保留已有交付，由本职位直接完成。'];
  if(scopes.includes('file')) {
    text.push('核对并交付项目内文件 '+JSON.stringify(spec.path)+'。按原任务所要求的实际内容写入。');
    if(spec.freshness==='changed') text.push('核验会比较本轮开始前与交付时的文件内容。');
    if(spec.contains) text.push('按原始材料核对文件中应有的原文。');
  }
  if(scopes.includes('reply')) text.push('最终答复没有通过独立核验。请根据原任务和实际材料提供可核对的最终答复。');
  if(check.freshness==='unchanged' && scopes.includes('file')) text.push('前次核验发现文件内容与运行前相同。');
  return text.join('\n');
}

module.exports={acceptanceFor,answerStep,remediationTargets,correctionGoal};
