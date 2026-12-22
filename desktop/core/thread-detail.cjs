'use strict';

const {requestedProfile}=require('./step-retry.cjs');
const {contextView}=require('./session-context.cjs');
const {acceptanceFor}=require('./delivery-remediation.cjs');
const {goalReport}=require('./workflow-goal.cjs');
const {withWriteVersion}=require('./project-verification.cjs');

function parallelOverview(parallel) {
  const {review,checks,...state}=parallel;
  const overview={...state,checks:(checks || []).map(({log,...check})=>check)};
  if(review) {
    const {diff,branches,...files}=review;
    overview.review={...files,branches:(branches || []).map(({diff,...branch})=>branch)};
  }
  return overview;
}

// One public projection for both selected detail and legacy snapshots.
// Internal session records, role definitions and delivery proofs stay private.
function threadDetail(engine,threadId,lightParallel=true) {
  const thread=engine.store.threads.get(threadId);
  if(!thread) return null;
  const {sessionContexts,...visibleThread}=thread;
  return {...visibleThread,contextAction:engine.contextJobs.get(threadId)?.action,
    ...(engine.storageErrors.has(threadId)?{storageError:engine.storageErrors.get(threadId)}:{}),
    projectBusy:engine.busyProjects.has(thread.project?.toLowerCase()),
    visualEdits:(thread.visualEdits || []).map(({reviewDiff,...edit})=>edit),
    runs:thread.runs.map(({roles,deliveryRecordBody,deliveryRecordProof,experiencePlan,modelPlans,...run})=>{
      const acceptance=acceptanceFor(run);
      const controls=run.steps.flatMap(step=>{
        const control=engine.stepControls.get(step.id);
        return control?[{step,control}]:[];
      });
      return {...withWriteVersion(run),...(run.goal?{goal:goalReport(thread,{...run,roles,modelPlans},engine)}:{}),...(lightParallel && run.parallel?{parallel:parallelOverview(run.parallel)}:{}),
        ...(controls.length?{supplementLocks:[...new Set(controls.flatMap(({control})=>control.supplementIds))],
          steerSteps:controls.filter(({control})=>control.steer && !control.signal.aborted).map(({step})=>({id:step.id,roleName:step.roleName,attempt:step.attempt || 1}))}:{}),
        ...(acceptance?{acceptance,deliveryActions:engine.deliveryActions(thread,run)}:{}),
        steps:run.steps.map(step=>{
          const {role,...visible}=step;
          return {...visible,requestedProfile:requestedProfile(step),...contextView(thread,run,step)};
        })};
    })};
}

module.exports={threadDetail};
