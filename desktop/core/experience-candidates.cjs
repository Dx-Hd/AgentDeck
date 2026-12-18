'use strict';

const {safeText}=require('./experience-policy.cjs');

const referenced=attempt=>Boolean(attempt.experienceRefs?.length || attempt.goalExperience?.matches?.length ||
  attempt.outputExperience?.matches?.length);

function userWrote(run,text) {
  // Workflow and relay prompts can embed generated material. Only the
  // operator's own instruction or an explicit supplement proves authorship.
  const request=run.source?.kind==='relay'?run.source.instruction:!run.source && !run.workflow?run.prompt:'';
  return request?.includes(text) || run.supplements?.some(item=>item.mode!=='next' && !item.withdrawnAt && item.text?.includes(text));
}

function excerpt(text,run,requiresOriginal) {
  // Quote only short portions of structured evidence, never raw prompts,
  // process logs, error stacks or complete CLI payloads.
  if(typeof text!=='string' || text.length>120 || !safeText(text,{generic:true}) ||
      /执行命令|执行脚本|授予|二次委派|\b(?:execute|run)\s+(?:the\s+)?(?:commands?|scripts?|shell)\b|\bdelegate\s+(?:this|the|all)\b/iu.test(text)) return '';
  const value=text.trim();
  if(requiresOriginal && !userWrote(run,value)) return '';
  return value.replace(/\s+/gu,' ');
}

function reviewReason(run,attempt) {
  const raw=attempt.rawOutput || attempt.output;
  if(typeof raw!=='string' || raw.length>10000) return '';
  try {
    const parsed=JSON.parse(raw);
    if(parsed?.verdict!==attempt.verdict) return '';
    const quote=value=>excerpt(value,run,referenced(attempt));
    const check=Array.isArray(parsed.checks) && parsed.checks.map(quote).find(Boolean);
    return check || quote(parsed.summary);
  } catch {return '';}
}

function candidatesFor(run) {
  if(!run || !['failed','completed'].includes(run.state)) return [];
  const items=[];
  const seen=new Set();
  function add(kind,label,topic,body,step,attempt) {
    if(items.length>=6 || seen.has(body)) return;
    seen.add(body);
    items.push({id:kind+'-'+items.length,kind,label,topic,body,
      ...(step?.id?{stepId:step.id,roleId:step.roleId,attempt:attempt?.attempt || step.attempt || 1}:{})});
  }
  const steps=[...(run.steps || [])].reverse();
  const requirements=run.acceptance?.items || [];
  // A review has its own attempt references. Repair and delivery evidence
  // belongs to the entire run, including attempts before retry.
  const usedExperience=steps.some(step=>referenced(step) || step.attemptHistory?.some(referenced));
  const requirementFor=id=>excerpt(requirements.find(entry=>entry.id===id)?.text,run,usedExperience);
  for(const step of steps) {
    if(step.kind!=='review') continue;
    for(const attempt of [step,...(step.attemptHistory || []).slice().reverse()]) {
      if(attempt.verdict==='fail') {
        const reason=reviewReason(run,attempt);
        add('review','审查退回','审查退回后的复验',reason
          ?'复核审查意见「'+reason+'」，修正后按原验收条件复验。'
          :'先核对退回依据，只修已确认的问题，并保留已通过的部分。',step,attempt);
      } else if(attempt.verdict==='unverified') {
        add('proof','审查缺证','补齐审查证据','缺少回执时先补齐同版本证据，再继续原审查，避免重复修改。',step,attempt);
      }
      if(items.length>=2) break;
    }
    if(items.length>=2) break;
  }
  const repair=steps.find(step=>step.deliveryRemediation || step.goalRepair || step.repairOfStepId);
  if(repair) {
    const target=repair.deliveryRemediation?.itemId || repair.goalTargets?.[0];
    const requirement=target && requirementFor(target);
    add('repair','实际返工','失败项返工',requirement
      ?'返工时对照「'+requirement+'」补齐缺口，并重新检查受影响的分支。'
      :'逐项定位失败原因，保留通过项，只重新验证可能受影响的内容。',repair);
  }
  const failed=(run.deliveryChecks || []).findLast(check=>check.state==='failed');
  if(failed) {
    const item=failed.items?.find(item=>item.state==='failed');
    const requirement=item && requirementFor(item.id);
    const reply=failed.failureKinds?.includes('reply');
    add('delivery','交付核验失败',reply?'答复原文核对':'核对交付条件',requirement
      ?'交付前单独核对「'+requirement+'」，为该条要求保留可追溯的证据。'
      :reply?'按最终答复逐项检查指定原文，不用执行计划代替交付。':'按本轮基线核对交付文件的实际内容和变化，不能只看修改时间。');
  }
  const test=run.verifications?.findLast(record=>record.state==='failed' || record.state==='interrupted');
  if(test) {
    const browser=test.kind==='browser';
    add('verification',browser?'浏览器验证未通过':'测试未通过',browser?'浏览器分支验证':'测试失败复验',browser
      ?'对每个目标分支单独执行浏览器步骤，并核对末步断言和实际页面。'
      :'修复后使用原测试配置复验，核对退出码和当前工作区版本。');
  }
  if(run.state==='completed') {
    const passed=run.deliveryChecks?.at(-1);
    const item=passed?.items?.find(entry=>entry.state==='passed');
    const condition=item && requirementFor(item.id);
    if(passed?.state==='passed' && condition) {
      add('delivery-pass','已通过的验收项','复用验收依据','遇到相同要求时，单独核对「'+condition+'」，为当前版本重新取证。');
    } else if(steps.some(step=>step.kind==='review' && step.verdict==='pass')) {
      add('review-pass','审查已通过','独立审查','交付前由只读审查职位对照原要求、实际文件和本轮测试回执核对。');
    } else if(!items.length) {
      const finished=steps.filter(step=>step.state==='completed');
      const writer=finished.find(step=>step.access==='write');
      if(writer) {
        add('write-task','文件修改任务','交付改动','交付前区分本轮改动与原有改动，列明已验证内容和待核对事项。',writer);
      } else if(finished.length && finished.every(step=>step.access==='read')) {
        add('read-task','只读任务','只读核对','只读核对时列明依据和未验证的部分，修改文件前另行确认权限。',finished[0]);
      }
    }
  }
  return items;
}

module.exports={candidatesFor};
