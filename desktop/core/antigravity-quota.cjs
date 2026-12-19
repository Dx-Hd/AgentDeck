'use strict';

const { antigravityQuotaFailure } = require('./antigravity-provider.cjs');

const THIRD_PARTY_QUOTA_RE = /^⚠[\uFE0E\uFE0F]?\s*Third-party quota reached\.\s*Please switch to Gemini models or upgrade your subscription to increase your limits\.(?:\s*Resets in\s+(\d+[wdhms](?:\s*\d+[wdhms]){0,4})\.?)?$/iu;
const INDIVIDUAL_QUOTA_RE = /^⚠[\uFE0E\uFE0F]?\s*Individual quota reached\.\s*Please upgrade your subscription to increase your limits\.(?:\s*Resets in\s+(\d+[wdhms](?:\s*\d+[wdhms]){0,4})\.?)?$/iu;

const DURATION_UNITS_MS = Object.freeze({
  w: 7 * 24 * 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
  h: 60 * 60 * 1000,
  m: 60 * 1000,
  s: 1000,
});

function parseResetDurationMs(resetText) {
  if (typeof resetText !== 'string') return null;
  const compact = resetText.replace(/\s+/g, '').toLowerCase();
  if (!compact || !/^(?:\d+[wdhms]){1,5}$/.test(compact)) return null;
  let total = 0;
  const partRe = /(\d+)([wdhms])/g;
  let match;
  while ((match = partRe.exec(compact)) !== null) {
    const amount = Number(match[1]);
    const unit = DURATION_UNITS_MS[match[2]];
    if (!Number.isSafeInteger(amount) || amount < 0 || !unit) return null;
    total += amount * unit;
    if (!Number.isSafeInteger(total)) return null;
  }
  return total > 0 ? total : null;
}

function parseAntigravityQuotaReceipt(rawOutput, errorText) {
  if (typeof rawOutput !== 'string') return null;
  const trimmed = rawOutput.trim();
  if (!trimmed) return null;
  const expectedMessage = antigravityQuotaFailure(trimmed);
  if (!expectedMessage) return null;
  if (errorText !== undefined && (typeof errorText !== 'string' || errorText !== expectedMessage)) {
    return null;
  }
  const thirdParty = THIRD_PARTY_QUOTA_RE.exec(trimmed);
  const individual = thirdParty ? null : INDIVIDUAL_QUOTA_RE.exec(trimmed);
  const match = thirdParty || individual;
  if (!match) return null;
  const rawReset = match[1] ? match[1].replace(/\s+/g, '') : '';
  const resetInMs = rawReset ? parseResetDurationMs(rawReset) : null;
  return {
    quotaKind: thirdParty ? 'third-party' : 'individual',
    message: expectedMessage,
    resetInMs,
    resetInLabel: resetInMs != null ? rawReset : '',
  };
}

function recordProvider(record, step) {
  return record?.requested?.provider || record?.role?.provider || step?.role?.provider || record?.provider || step?.provider || '';
}

function recordModelIdentity(record, step) {
  const confirmed = typeof record?.confirmedModel === 'string' ? record.confirmedModel.trim() : '';
  const runtime = typeof record?.model === 'string' ? record.model.trim() : '';
  const requested = typeof (record?.requested?.model ?? step?.role?.model) === 'string'
    ? (record?.requested?.model ?? step?.role?.model).trim()
    : '';
  const model = confirmed || runtime || requested;
  const confirmedEffort = typeof record?.confirmedEffort === 'string' ? record.confirmedEffort.trim() : '';
  const runtimeEffort = typeof record?.effort === 'string' ? record.effort.trim() : '';
  const requestedEffort = typeof (record?.requested?.effort ?? step?.role?.effort) === 'string'
    ? (record?.requested?.effort ?? step?.role?.effort).trim()
    : '';
  return {
    model,
    modelConfirmed: Boolean(confirmed || runtime),
    effort: confirmedEffort || runtimeEffort || requestedEffort,
  };
}

function reliableStepQuotaRecord(record, step, context) {
  if (!record || record.state !== 'failed') return null;
  if (recordProvider(record, step) !== 'antigravity') return null;
  const failure = record.failure;
  if (!failure || failure.kind !== 'quota' || failure.observedPermissionDenial === true) return null;
  if (Array.isArray(failure.denialReasons) && failure.denialReasons.length > 0) return null;
  if (!Number.isFinite(record.finishedAt) || record.finishedAt <= 0) return null;
  const receipt = parseAntigravityQuotaReceipt(record.rawOutput, record.error);
  if (!receipt) return null;
  const identity = recordModelIdentity(record, step);
  const detectedAt = record.finishedAt;
  const resetAt = receipt.resetInMs != null ? detectedAt + receipt.resetInMs : null;
  return {
    model: identity.model,
    modelConfirmed: identity.modelConfirmed,
    effort: identity.effort,
    quotaKind: receipt.quotaKind,
    detectedAt,
    resetAt,
    resetInLabel: receipt.resetInLabel,
    message: receipt.message,
    threadId: context.threadId,
    runId: context.runId,
    stepId: step.id || '',
  };
}

function summarizeThreadAntigravityQuota(thread) {
  let latestQuota = null;
  const successByModel = new Map();
  if (!thread || !Array.isArray(thread.runs)) {
    return { latestQuota, successByModel };
  }
  const threadId = thread.id || '';
  for (const run of thread.runs) {
    if (!run || !Array.isArray(run.steps)) continue;
    const runId = run.id || '';
    for (const step of run.steps) {
      if (!step) continue;
      const records = Array.isArray(step.attemptHistory) && step.attemptHistory.length
        ? [...step.attemptHistory, step]
        : [step];
      for (const record of records) {
        if (!record) continue;
        if (record.state === 'failed') {
          const candidate = reliableStepQuotaRecord(record, step, { threadId, runId });
          if (candidate && (!latestQuota || candidate.detectedAt >= latestQuota.detectedAt)) {
            latestQuota = candidate;
          }
        } else if (
          record.state === 'completed' &&
          recordProvider(record, step) === 'antigravity' &&
          Number.isFinite(record.finishedAt) &&
          record.finishedAt > 0
        ) {
          const { model } = recordModelIdentity(record, step);
          const previous = successByModel.get(model) || 0;
          if (record.finishedAt > previous) successByModel.set(model, record.finishedAt);
        }
      }
    }
  }
  return { latestQuota, successByModel };
}

function latestConnectionRetest(connectionCheck, model, afterAt) {
  if (!connectionCheck || typeof connectionCheck !== 'object') return null;
  const candidates = Array.isArray(connectionCheck.history)
    ? [...connectionCheck.history, connectionCheck]
    : [connectionCheck];
  let bestAt = 0;
  for (const item of candidates) {
    if (!item || typeof item !== 'object') continue;
    if (item.provider && item.provider !== 'antigravity') continue;
    if (item.status !== 'passed') continue;
    if (!Number.isFinite(item.finishedAt) || item.finishedAt <= afterAt) continue;
    const itemModel = (typeof item.model === 'string' && item.model.trim())
      || (typeof item.requestedModel === 'string' && item.requestedModel.trim())
      || '';
    if (itemModel !== model) continue;
    if (item.finishedAt > bestAt) bestAt = item.finishedAt;
  }
  return bestAt > 0 ? { at: bestAt, model, source: 'connection-check' } : null;
}

class AntigravityQuotaIndex {
  constructor(store) {
    this.store = store;
    this.byThread = new Map();
    this.revisions = new Map();
    this.loaded = false;
    this.knownWrites = 0;
    this.stamp = 0;
    this.counter = Number.isSafeInteger(store.threads?.revision)
      ? null
      : store.db?.prepare('SELECT total_changes() AS stamp');
  }

  noteThreadWrite(thread, isStream = false) {
    if (!this.loaded) return;
    this.knownWrites++;
    if (isStream || !thread?.id) return;
    this.byThread.set(thread.id, summarizeThreadAntigravityQuota(thread));
    this.revisions.set(thread.id, this.store.journal?.known?.get(thread.id) ?? null);
  }

  sync() {
    const threads = this.store.threads;
    const stamp = threads.revision ?? this.counter?.get().stamp;
    if (!this.loaded || this.byThread.size !== threads.size || stamp !== this.stamp + this.knownWrites) {
      for (const id of this.byThread.keys()) {
        if (!threads.has(id)) {
          this.byThread.delete(id);
          this.revisions.delete(id);
        }
      }
      for (const id of threads.keys()) {
        const rev = this.store.journal?.known?.get(id) ?? null;
        if (threads.cold?.has(id)) {
          if (rev !== null && this.byThread.has(id) && this.revisions.get(id) === rev) continue;
          const thread = threads.read ? threads.read(id) : threads.get(id);
          if (thread) {
            this.byThread.set(id, summarizeThreadAntigravityQuota(thread));
            this.revisions.set(id, rev);
          }
        } else {
          const thread = threads.get(id);
          if (thread) {
            this.byThread.set(id, summarizeThreadAntigravityQuota(thread));
            this.revisions.set(id, rev);
          }
        }
      }
      this.loaded = true;
    }
    this.stamp = stamp ?? 0;
    this.knownWrites = 0;
  }

  status(connectionCheck, nowMs = Date.now()) {
    this.sync();
    let latestQuota = null;
    for (const entry of this.byThread.values()) {
      const candidate = entry.latestQuota;
      if (candidate && (!latestQuota || candidate.detectedAt >= latestQuota.detectedAt)) {
        latestQuota = candidate;
      }
    }
    if (!latestQuota) {
      return { status: 'none', record: null, retest: null, checkedAt: nowMs };
    }

    let stepRetestAt = 0;
    for (const entry of this.byThread.values()) {
      const at = entry.successByModel.get(latestQuota.model);
      if (Number.isFinite(at) && at > latestQuota.detectedAt && at > stepRetestAt) {
        stepRetestAt = at;
      }
    }
    const stepRetest = stepRetestAt > 0
      ? { at: stepRetestAt, model: latestQuota.model, source: 'step' }
      : null;
    const checkRetest = latestConnectionRetest(connectionCheck, latestQuota.model, latestQuota.detectedAt);
    const retest = checkRetest && (!stepRetest || checkRetest.at >= stepRetest.at)
      ? checkRetest
      : stepRetest;

    let status = 'limited';
    if (retest) {
      status = 'retested';
    } else if (latestQuota.resetAt != null && nowMs >= latestQuota.resetAt) {
      status = 'estimate-elapsed';
    }

    return {
      status,
      record: { ...latestQuota },
      retest,
      checkedAt: nowMs,
    };
  }
}

module.exports = {
  parseResetDurationMs,
  parseAntigravityQuotaReceipt,
  summarizeThreadAntigravityQuota,
  AntigravityQuotaIndex,
};
