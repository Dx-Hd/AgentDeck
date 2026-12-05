'use strict';

const {modelSettings} = require('./store.cjs');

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
    (step.attemptHistory ||= []).push({
      attempt, state:step.state, provider:step.provider, model:step.model, effort:step.effort,
      requested:requestedProfile(step), startedAt:step.startedAt, finishedAt:step.finishedAt,
      error:step.error || step.detail || '', files:[...(step.files || [])],
      ...(step.verdict?{verdict:step.verdict}:{}),
      ...(step.preReviewVerificationId?{preReviewVerificationId:step.preReviewVerificationId}:{}),
      ...(step.reviewSessionRecovery?{reviewSessionRecovery:{...step.reviewSessionRecovery}}:{}),
      ...(step.summarySessionRecovery?{summarySessionRecovery:{...step.summarySessionRecovery}}:{}),
      ...(step.failure?{failure:{...step.failure}}:{}),...(step.sessionId?{sessionId:step.sessionId}:{}),
      output:(step.output || '').slice(0, 4000), ...(step.rawOutput?{rawOutput:step.rawOutput.slice(0,4000)}:{}), diff:(step.diff || '').slice(0, 6000),
    });
  }
  step.attempt = attempted ? attempt + 1 : attempt;
  delete step.reviewVerificationId;
  delete step.savedReviewQuota;
  delete step.preReviewVerificationId;
  delete step.reviewSessionRecovery;
  delete step.summarySessionRecovery;
  delete step.handoffUnsafe;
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
