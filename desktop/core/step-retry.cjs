'use strict';

const {modelSettings} = require('./store.cjs');
const {projectConflictFallbackFor} = require('./provider-errors.cjs');

function requestedProfile(step) {
  const {provider, model = '', effort = ''} = step.role || step;
  return {provider, model, effort};
}

function sameProfile(a, b) {
  return a.provider === b.provider && a.model === b.model && a.effort === b.effort;
}

function retryChoice(step, input, hasProvider) {
  if (input === undefined) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      typeof input.provider !== 'string' || typeof input.model !== 'string' ||
      Object.keys(input).some(key => !['provider', 'model', 'effort'].includes(key))) {
    throw new Error('重试只接受执行工具、模型和思考强度。');
  }
  const current = requestedProfile(step);
  const selected = modelSettings(current, input, hasProvider);
  return sameProfile(current, selected) ? null : selected;
}

function requeueStep(step, replacement) {
  const attempt = step.attempt || 1;
  const attempted = Boolean(step.startedAt || step.state === 'failed' || step.output || step.rawOutput);
  if (attempted) {
    const projectConflictFallback=projectConflictFallbackFor(step);
    (step.attemptHistory ||= []).push({
      attempt, state:step.state, provider:step.provider, model:step.model, effort:step.effort,access:step.access,
      ...(step.confirmedModel?{confirmedModel:step.confirmedModel}:{}),
      ...(step.confirmedCost?{confirmedCost:step.confirmedCost}:{}),
      ...(step.confirmedEffort?{confirmedEffort:step.confirmedEffort}:{}),
      requested:requestedProfile(step), startedAt:step.startedAt, finishedAt:step.finishedAt,
      ...(step.experienceRefs?.length?{experienceRefs:step.experienceRefs}:{}),
      ...(step.modelDecision?{modelDecision:step.modelDecision}:{}),
      error:step.error || step.detail || '', files:[...(step.files || [])],
      ...(step.unverifiedFileChanges?.length?{unverifiedFileChanges:step.unverifiedFileChanges}:{}),
      ...(step.verdict?{verdict:step.verdict}:{}),
      ...(step.preReviewVerificationId?{preReviewVerificationId:step.preReviewVerificationId}:{}),
      ...(step.reviewVerificationId?{reviewVerificationId:step.reviewVerificationId}:{}),
      ...(step.namedBrowserVerificationId?{namedBrowserVerificationId:step.namedBrowserVerificationId}:{}),
      ...(step.namedBrowserReview?{namedBrowserReview:step.namedBrowserReview}:{}),
      ...(projectConflictFallback?{projectConflictFallback:structuredClone(projectConflictFallback)}:{}),
      ...(step.executionScope?{executionScope:step.executionScope}:{}),
      ...(step.reviewSessionRecovery?{reviewSessionRecovery:{...step.reviewSessionRecovery}}:{}),
      ...(step.summarySessionRecovery?{summarySessionRecovery:{...step.summarySessionRecovery}}:{}),
      ...(step.failure?{failure:{...step.failure}}:{}),...(step.sessionId?{sessionId:step.sessionId}:{}),
      output:(step.output || '').slice(0, 4000), ...(step.rawOutput?{rawOutput:step.rawOutput.slice(0,4000)}:{}), diff:(step.diff || '').slice(0, 6000),
    });
  }
  step.attempt = attempted ? attempt + 1 : attempt;
  delete step.experienceRefs;
  delete step.modelDecision;
  delete step.projectConflictFallback;
  delete step.reviewVerificationId;
  delete step.savedReviewQuota;
  delete step.preReviewVerificationId;
  delete step.preReviewModelSwitch;
  delete step.preReviewEvidenceReuse;
  delete step.namedBrowserVerificationId;
  delete step.namedBrowserReview;
  delete step.executionScope;
  delete step.reviewSessionRecovery;
  delete step.summarySessionRecovery;
  delete step.handoffUnsafe;
  delete step.unverifiedFileChanges;
  delete step.confirmedModel;
  delete step.confirmedCost;
  delete step.confirmedEffort;
  if (replacement) {
    // This is the step's run-time snapshot. A new delegation can resume the
    // same assignment with it. Other scheduled steps keep their own snapshot.
    step.role = {...step.role, ...replacement};
    step.sessionId = '';
    step.freshSessionAttempt = step.attempt;
  }
  Object.assign(step, requestedProfile(step), {
    state:'queued', lastError:step.error, error:'', failure:undefined, detail:'等待重试',
    output:'', rawOutput:'', verdict:undefined, visualEvidence:undefined,
    startedAt:undefined, finishedAt:undefined,
  });
}

module.exports = {requestedProfile, sameProfile, retryChoice, requeueStep};
