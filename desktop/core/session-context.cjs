'use strict';

function measuredUsage(value) {
  if (!Number.isSafeInteger(value?.used) || value.used < 0) return undefined;
  const capacity = Number.isSafeInteger(value.capacity) && value.capacity > 0 ? value.capacity : null;
  return {used:value.used, capacity};
}

// A CLI session can span several steps and rounds. Draft copies have their
// own sessions, even when they refer to the same role and original project.
function sessionRecord(thread, run, step, create = false) {
  if (!step.sessionId) return undefined;
  const key = JSON.stringify([run.proposalId || '', step.provider, step.sessionId]);
  if (create) return (thread.sessionContexts ||= {})[key] ||= {};
  return thread.sessionContexts?.[key];
}

function contextView(thread, run, step) {
  const record = sessionRecord(thread,run,step);
  return {...record, canCompact:Boolean(step.sessionId && (record?.canCompact ?? (step.provider === 'codex'))),
    compactSupportKnown:Boolean(step.sessionId && (typeof record?.canCompact==='boolean' || step.provider==='codex'))};
}

function observeContext(thread, run, step, patch) {
  const usage = measuredUsage(patch.contextUsage);
  if (!step.sessionId || (!usage && typeof patch.canCompact !== 'boolean')) return;
  const record = sessionRecord(thread,run,step,true);
  if (usage) record.contextUsage = usage;
  if (typeof patch.canCompact === 'boolean') record.canCompact = patch.canCompact;
}

function recoverCompactions(thread) {
  let changed = false;
  for (const record of Object.values(thread.sessionContexts || {})) {
    if (record.compaction?.state !== 'running') continue;
    record.compaction = {state:'interrupted', at:Date.now(), error:'应用关闭时尚未收到 CLI 的压缩结果。'};
    delete record.contextUsage;
    changed = true;
  }
  return changed;
}

module.exports = {measuredUsage, sessionRecord, contextView, observeContext, recoverCompactions};
