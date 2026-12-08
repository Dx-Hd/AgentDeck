'use strict';

const PROJECT_QUOTA_STOP_REASONS = new Set([
  'unsafe-handoff',
  'codex-quota',
  'saved-review',
  'saved-review-files',
  'parallel-workspace',
]);

function resolveMatchedRecoveryStop(run, step) {
  if (!run || typeof run !== 'object' || !step || typeof step !== 'object') return null;
  if (typeof step.id !== 'string' || !step.id) return null;
  if (!['failed', 'interrupted'].includes(step.state)) return null;
  if (run.state !== undefined && !['failed', 'interrupted'].includes(run.state)) return null;

  const recovery = run.recovery;
  const lastStop = recovery?.lastStop;
  if (!lastStop || typeof lastStop !== 'object' || Array.isArray(lastStop)) return null;
  if (lastStop.stepId !== step.id) return null;

  const reason = typeof lastStop.reason === 'string' ? lastStop.reason.trim() : '';
  const detail = typeof lastStop.detail === 'string' ? lastStop.detail.trim() : '';
  if (!reason || !detail) return null;

  const events = Array.isArray(recovery.events) ? recovery.events : [];
  const attempt = Number.isInteger(step.attempt) && step.attempt > 0 ? step.attempt : 1;
  const currentEvent = events.findLast(event => event && event.stepId === step.id && (event.attempt || 1) === attempt);

  const isProjectQuotaScope =
    recovery.scope === 'project-quota' ||
    currentEvent?.kind === 'project-quota' ||
    PROJECT_QUOTA_STOP_REASONS.has(reason);
  if (!isProjectQuotaScope) return null;

  if (currentEvent && ['reserved', 'running', 'completed'].includes(currentEvent.status)) return null;
  if (events.some(event => event && event.stepId === step.id && (event.attempt || 1) >= attempt && event.status === 'completed')) {
    return null;
  }

  const stopAt = Number.isFinite(lastStop.at) ? lastStop.at : null;
  const startedAt = Number.isFinite(step.startedAt) ? step.startedAt : null;
  if (startedAt !== null && (stopAt === null || stopAt < startedAt)) return null;

  if (Array.isArray(step.attemptHistory) && step.attemptHistory.length > 0 && attempt > step.attemptHistory.length) {
    let latestHistoryAt = 0;
    for (const item of step.attemptHistory) {
      if (Number.isFinite(item?.startedAt)) latestHistoryAt = Math.max(latestHistoryAt, item.startedAt);
      if (Number.isFinite(item?.finishedAt)) latestHistoryAt = Math.max(latestHistoryAt, item.finishedAt);
    }
    if (latestHistoryAt > 0 && (stopAt === null || stopAt <= latestHistoryAt)) return null;
  }

  const rawFiles = Array.isArray(step.changeEvidence?.files) && step.changeEvidence.files.length
    ? step.changeEvidence.files
    : Array.isArray(step.files) ? step.files : [];
  const files = rawFiles.filter(file => typeof file === 'string' && file.trim());
  const captureIncomplete = Boolean(step.handoffUnsafe || step.changeEvidence?.captureComplete === false);
  const unverifiedCount = Array.isArray(step.unverifiedFileChanges) ? step.unverifiedFileChanges.length : 0;

  return {
    stepId: step.id,
    reason,
    detail,
    at: stopAt,
    captureIncomplete,
    files: files.slice(0, 5),
    fileCount: files.length,
    unverifiedCount,
  };
}

module.exports = { resolveMatchedRecoveryStop };
