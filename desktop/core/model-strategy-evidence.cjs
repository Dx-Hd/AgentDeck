'use strict';

const {recordIndex,validRecord,checklistRefs}=require('./project-evidence-view.cjs');
const {acceptanceFor,answerStep,hasGoalReply}=require('./delivery-answer.cjs');

const {modelExclusionKey}=require('./model-limits.cjs');

// Include actual writers even if an old workflow omitted a dependency. A
// previous failed writer can have left work on disk that is being reviewed.
function reviewBlock(run,step,choice) {
  const byId=new Map(run.steps.map(item=>[item.id,item]));
  const pending=[...(step.dependsOn || [])],ancestors=new Set();
  while(pending.length) {
    const id=pending.pop();
    if(ancestors.has(id)) continue;
    ancestors.add(id);
    const upstream=byId.get(id);
    if(!upstream) return 'unknown-author';
    pending.push(...(upstream.dependsOn || []));
  }
  // A summary normally reports progress. When it supplies the answer being
  // verified, both its author and a later correction's author contributed.
  const replies=new Set();
  if(hasGoalReply(run)) {
    const answer=answerStep(run);
    if(answer) {
      replies.add(answer.id);
      if(answer.goalRepair) replies.add(answer.dependsOn[0]);
    } else if(step.goalReview && acceptanceFor(run).items.some(item=>item.kind==='reply' && item.required))
      return 'unknown-author';
  }
  const authors=run.steps.filter(other=>other!==step && other.kind!=='plan' && other.kind!=='review' &&
    (replies.has(other.id) || other.kind!=='summary' && (other.access==='write' || other.goalWriter || ancestors.has(other.id))));
  for(const author of authors) {
    for(const attempt of [...(author.attemptHistory || []),author]) {
      if(attempt.state!=='completed' && !attempt.files?.length && !attempt.diff && !attempt.unverifiedFileChanges?.length) continue;
      const authorKey=modelExclusionKey(attempt.confirmedModel);
      if(!authorKey) return 'unknown-author';
      if(authorKey===modelExclusionKey(choice.model)) return 'same-author';
    }
  }
  return '';
}

// Carry local IDs and outcomes only. Test bodies, logs and raw service text
// remain with the original run and are not treated as executable instructions.
function evidenceRefs(run,step,thread) {
  if(!(step.attempt>1)) return [];
  const previous=step.attemptHistory?.at(-1);
  const bound=new Set([previous?.preReviewVerificationId,previous?.reviewVerificationId,step.preReviewVerificationId,step.reviewVerificationId].filter(Boolean));
  const index=recordIndex(run);
  const checks=checklistRefs(thread,run,run.deliveryChecks?.at(-1));
  const linked=new Set(checks.map(item=>item.verificationId).filter(Boolean));
  const refs=checks.filter(item=>!item.verificationId);
  for(const item of index.values()) {
    if(!validRecord(run,item,undefined,thread,index) || (item.preReview || item.automaticReview) && !bound.has(item.id) ||
        item.criteriaBinding && !linked.has(item.id) || item.automaticReview && item.reviewContinuation.stepId!==step.id) continue;
    const ref={id:item.id,kind:item.kind,state:item.state,finishedAt:item.finishedAt};
    if(item.kind==='test') Object.assign(ref,{scriptId:item.scriptId,exitCode:item.exitCode});
    refs.push(ref);
  }
  return refs.sort((a,b)=>Number(bound.has(b.id))-Number(bound.has(a.id)) || b.finishedAt-a.finishedAt)
    .slice(0,32);
}

function evidencePrompt(run,step) {
  const refs=step.modelDecision?.evidenceRefs;
  if(!refs?.length) return '';
  return '\n\n同一轮次已记录的验收回执，仅供接续定位，不证明本次尝试或当前文件已经通过。请核对实际版本和原始验收条件。\n'+
    JSON.stringify({runId:run.id,stepId:step.id,attempt:step.attempt,receipts:refs});
}

module.exports={reviewBlock,evidenceRefs,evidencePrompt,validRecord,checklistRefs};
