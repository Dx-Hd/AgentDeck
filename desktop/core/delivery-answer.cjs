'use strict';

const acceptanceFor=run=>run.acceptance ?? run.source?.acceptance ?? null;
function hasGoalReply(run) {
  const items=run.goal && acceptanceFor(run)?.items;
  return Array.isArray(items) && items.some(item=>item?.kind==='reply');
}

// Use the same owner as goal-plan.changesFor. A reviewer quoting the
// requirement, or a later file repair summary, is not a replacement answer.
function goalAnswerStep(run,items) {
  const owner=run.steps.findLast(step=>step.workflowStepId && step.kind!=='review');
  const delivered=step=>step?.id && step.roleId && step.state==='completed' &&
    !step.handoff && !step.goalReview && !step.goalAnalysis && !step.goalCheckOf && !step.deliveryRemediation &&
    typeof step.output==='string' && step.output.trim() && run.steps.filter(row=>row.id===step.id).length===1;
  if(!delivered(owner) || owner.goalRepair || !['work','continue','summary'].includes(owner.kind)) return;
  const replies=new Set(items.filter(item=>item.kind==='reply').map(item=>item.id));
  const repair=run.steps.findLast(step=>step.goalRepair &&
    (!step.goalWriter || Array.isArray(step.goalTargets) && step.goalTargets.some(id=>replies.has(id))));
  if(!repair) return owner;
  if(delivered(repair) && repair.kind==='work' && repair.goalWriter===false && repair.roleId===owner.roleId &&
      repair.dependsOn?.[0]===owner.id && run.steps.indexOf(repair)>run.steps.indexOf(owner) &&
      Array.isArray(repair.goalTargets) && repair.goalTargets.length && repair.goalTargets.every(id=>replies.has(id))) return repair;
}

function answerStep(run) {
  if(hasGoalReply(run)) return goalAnswerStep(run,acceptanceFor(run).items);
  return run.steps.findLast(step=>step.state==='completed' && step.deliveryRemediation?.scopes.includes('reply'))
    || run.steps.findLast(step=>!step.deliveryRemediation && !step.goalReview && step.state==='completed');
}

module.exports={acceptanceFor,answerStep,hasGoalReply};
