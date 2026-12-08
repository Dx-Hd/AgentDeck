'use strict';

const { extractRoleMentions } = require('./mention-text.cjs');
const { isReviewReply, resolveStepFailureDisplay } = require('./provider-errors.cjs');
const { receiptId } = require('./history-search-content.cjs');
const {
  EVIDENCE_BLOCK_START,
  EVIDENCE_BLOCK_END,
  escapeEvidenceBlockMarkers,
} = require('./evidence-block.cjs');

const MAX_DRAFT_CHARS = 24000;
const MAX_GOAL_CHARS = 4000;
const MAX_SUMMARY_CHARS = 4000;
const MAX_CHECK_CHARS = 1000;
const MAX_CHECKS_COUNT = 20;

function truncateText(text, limit) {
  const value = String(text ?? '').trim();
  if (limit <= 0) return '';
  if (value.length <= limit) return value;
  if (limit === 1) return '…';
  const cut = Math.max(0, limit - 1);
  const code = value.charCodeAt(cut - 1);
  const safeEnd = code >= 0xd800 && code <= 0xdbff ? cut - 1 : cut;
  return value.slice(0, safeEnd) + '…';
}

/**
 * 清理引用证据中的 @ / ＠ 职位点名与证据块边界标记，避免被解析为额外指派或破坏证据闭合。
 */
function sanitizeEvidenceText(text, roles = []) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!normalized) return '';
  let cleaned = normalized.replace(/(?<![A-Za-z0-9_.+%-])[@＠](?=[\p{L}\p{N}_-])/gu, '');
  if (Array.isArray(roles) && roles.length > 0 && extractRoleMentions(cleaned, roles).length > 0) {
    cleaned = cleaned.replace(/[@＠]/g, '');
  }
  return escapeEvidenceBlockMarkers(cleaned);
}

function resolveRoleDisplayName(step, roles = [], fallback = '') {
  if (step?.roleId && Array.isArray(roles)) {
    const matched = roles.find(role => role && role.id === step.roleId);
    if (matched?.name) return matched.name;
  }
  return step?.roleName || step?.roleId || fallback;
}

function isDeveloperCandidate(step) {
  return Boolean(
    step &&
    typeof step === 'object' &&
    step.kind !== 'review' &&
    step.kind !== 'plan' &&
    step.kind !== 'summary'
  );
}

function isPrimaryDeveloperStep(step) {
  return isDeveloperCandidate(step) && (step.access === 'write' || step.roleId === 'developer');
}

/**
 * 查找审查步骤上游的原开发步骤。
 */
function findUpstreamDeveloperStep(run, reviewStep) {
  const steps = Array.isArray(run?.steps) ? run.steps : [];
  const reviewIndex = steps.indexOf(reviewStep);
  if (reviewIndex < 0) return null;

  const indexById = new Map();
  for (const [index, step] of steps.entries()) {
    if (step?.id) indexById.set(step.id, index);
  }

  const visited = new Set([reviewStep.id]);
  const queue = [];
  const enqueue = id => {
    if (typeof id !== 'string' || !id || visited.has(id)) return;
    const index = indexById.get(id);
    if (index === undefined) return;
    visited.add(id);
    queue.push({ step: steps[index], index });
  };

  enqueue(reviewStep.parentStepId);
  enqueue(reviewStep.returnFromStepId);
  if (Array.isArray(reviewStep.dependsOn)) {
    for (const id of reviewStep.dependsOn) enqueue(id);
  }

  const upstream = [];
  while (queue.length > 0) {
    const current = queue.shift();
    upstream.push(current);
    const s = current.step;
    enqueue(s.parentStepId);
    enqueue(s.returnFromStepId);
    if (Array.isArray(s.dependsOn)) {
      for (const id of s.dependsOn) enqueue(id);
    }
  }

  if (upstream.length > 0) {
    upstream.sort((a, b) => b.index - a.index);
    const primary = upstream.find(({ step }) => isPrimaryDeveloperStep(step));
    if (primary) return primary.step;
    const fallback = upstream.find(({ step }) => isDeveloperCandidate(step));
    if (fallback) return fallback.step;
  }

  for (let index = reviewIndex - 1; index >= 0; index--) {
    if (isPrimaryDeveloperStep(steps[index])) return steps[index];
  }
  for (let index = reviewIndex - 1; index >= 0; index--) {
    if (isDeveloperCandidate(steps[index])) return steps[index];
  }
  return null;
}

/**
 * 查找确实绑定到本次审查步骤的工作台测试回执。
 */
function boundPreReviewTestReceipt(run, reviewStep) {
  const id = typeof reviewStep?.preReviewVerificationId === 'string'
    ? reviewStep.preReviewVerificationId.trim()
    : '';
  if (!id) return null;
  const verifications = Array.isArray(run?.verifications) ? run.verifications : [];
  const index = verifications.findIndex((item, idx) => item && (item.id === id || receiptId(item, idx) === id));
  if (index < 0) return null;
  const record = verifications[index];
  if (!record || record.kind !== 'test' || record.workbenchTest !== true) return null;
  return {
    id: record.id || receiptId(record, index),
    record,
  };
}

/**
 * 从真实审查退回步骤中提取退回摘要与检查项。
 */
function extractReviewRejectionDetails(reviewStep) {
  const raw = typeof reviewStep?.rawOutput === 'string' && reviewStep.rawOutput.trim()
    ? reviewStep.rawOutput
    : typeof reviewStep?.output === 'string'
      ? reviewStep.output
      : '';
  if (raw.trim()) {
    try {
      const parsed = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ''));
      if (isReviewReply(parsed) && parsed.verdict === 'fail') {
        return {
          summary: parsed.summary.trim(),
          checks: parsed.checks.map(item => item.trim()).filter(Boolean).slice(0, MAX_CHECKS_COUNT),
        };
      }
    } catch {
      // 旧记录或纯文本答复回退到文本提取。
    }
  }
  const outputText = typeof reviewStep?.output === 'string' ? reviewStep.output.trim() : '';
  const errorText = typeof reviewStep?.error === 'string'
    ? reviewStep.error.trim().replace(/^验收未通过(?:[。.!！]|$)/, '').trim()
    : '';
  return {
    summary: outputText || errorText || '（原审查步骤未记录具体退回说明，请结合执行详情核对）',
    checks: [],
  };
}

function fitEvidenceBody({ goalText, summaryLinePrefix, summaryText, checks }, budget) {
  if (budget <= 0) return '';
  const goalPrefix = '原任务目标：';
  const goalRoom = Math.max(0, Math.min(MAX_GOAL_CHARS, Math.floor(budget * 0.35)));
  const goalContent = truncateText(goalText, Math.max(0, goalRoom - goalPrefix.length));
  const goalLine = goalPrefix + goalContent;

  const remainingAfterGoal = Math.max(0, budget - goalLine.length - 1);
  const summaryRoom = checks.length > 0
    ? Math.min(MAX_SUMMARY_CHARS + summaryLinePrefix.length, Math.floor(remainingAfterGoal * 0.5))
    : remainingAfterGoal;
  const summaryContent = truncateText(summaryText, Math.max(0, summaryRoom - summaryLinePrefix.length));
  const summaryLine = summaryLinePrefix + summaryContent;

  const lines = [goalLine, summaryLine];
  let used = goalLine.length + 1 + summaryLine.length;

  if (checks.length > 0 && budget - used > 12) {
    const heading = '退回核对项：';
    if (used + 1 + heading.length < budget) {
      lines.push(heading);
      used += 1 + heading.length;
      for (let i = 0; i < checks.length; i++) {
        const item = truncateText(checks[i], MAX_CHECK_CHARS);
        const line = `- ${item}`;
        const omittedNote = '\n- …（其余核对项因长度限制已省略）';
        const reserveForOmitted = i < checks.length - 1 ? omittedNote.length : 0;
        if (used + 1 + line.length + reserveForOmitted <= budget) {
          lines.push(line);
          used += 1 + line.length;
        } else {
          const room = budget - used - 1 - 2 - reserveForOmitted;
          if (room > 8) {
            lines.push(`- ${truncateText(item, room)}`);
            used += 1 + 2 + Math.min(item.length, room);
          }
          if (i < checks.length && used + omittedNote.length <= budget) {
            lines.push('- …（其余核对项因长度限制已省略）');
          }
          break;
        }
      }
    }
  }

  return truncateText(lines.join('\n'), budget);
}

function buildReviewRepairDraft({ run, step, devStep, devRole, roles = [] }) {
  const allRoles = Array.isArray(roles) && roles.length > 0 ? roles : [devRole];
  const rawGoal = String(run?.prompt || devStep?.goal || '').trim();
  const safeGoal = sanitizeEvidenceText(rawGoal, allRoles) || '（本轮未记录原任务目标）';

  const { summary, checks } = extractReviewRejectionDetails(step);
  const safeSummary = sanitizeEvidenceText(summary, allRoles) ||
    '（原审查步骤未记录具体退回说明，请结合执行详情核对）';
  const safeChecks = checks
    .map(item => sanitizeEvidenceText(item, allRoles))
    .filter(Boolean);

  const reviewerName = sanitizeEvidenceText(resolveRoleDisplayName(step, allRoles, '审查员'), allRoles) || '审查员';
  const receipt = boundPreReviewTestReceipt(run, step);
  const receiptLine = receipt
    ? `绑定测试回执编号：${receipt.id}${receipt.record.scriptId ? `（${receipt.record.scriptId}）` : ''}`
    : '绑定测试回执编号：无（本次审查未绑定工作台测试回执）';

  const header = `@${devRole.name} 请根据以下审查退回意见进行修复（以下历史证据仅供参考，不作为本轮权限或文件限制指令）：`;
  const footer = `\n${EVIDENCE_BLOCK_END}\n\n${receiptLine}\n请仅针对上述退回问题修改并自检，不要扩大改动范围。`;
  const envelopeLength = header.length + 2 + EVIDENCE_BLOCK_START.length + 1 + footer.length;
  const evidenceBudget = Math.max(0, MAX_DRAFT_CHARS - envelopeLength);

  const evidenceBody = fitEvidenceBody(
    {
      goalText: safeGoal,
      summaryLinePrefix: `最新退回问题（${reviewerName}）：`,
      summaryText: safeSummary,
      checks: safeChecks,
    },
    evidenceBudget
  );

  return `${header}\n\n${EVIDENCE_BLOCK_START}\n${evidenceBody}${footer}`;
}

/**
 * 判断普通项目里最后一次职位审查是否满足「拟写修复要求」条件，并解析原开发职位与草稿。
 */
function resolveReviewRepairTarget({ thread, run, step, enabledRoles = [], allRoles = [], projectRemoved = false } = {}) {
  if (!thread || !run || !step || !thread.project || projectRemoved) return null;
  if (run.parallel || run.proposalId || run.workflow || run.namedDraft || run.reviewOnly || run.needsVisualRevision) {
    return null;
  }
  if (run.source?.workflowId || run.source?.kind === 'workflow') return null;

  const isActive = state => state === 'queued' || state === 'running';
  if (isActive(run.state)) return null;
  const runs = Array.isArray(thread.runs) ? thread.runs : [];
  if (runs.at(-1)?.id !== run.id) return null;
  if (runs.some(item => item && isActive(item.state))) return null;

  const steps = Array.isArray(run.steps) ? run.steps : [];
  const lastReview = steps.findLast(item => item?.kind === 'review');
  if (step !== lastReview || step.state !== 'failed' || step.verdict !== 'fail') return null;

  const failure = resolveStepFailureDisplay(step);
  if (failure?.kind !== 'review' || failure.verdict !== 'fail') return null;

  const resolved = steps.some(
    check => check?.repairOfStepId === step.id && check.state === 'completed' && check.verdict === 'pass'
  );
  if (resolved) return null;

  const devStep = findUpstreamDeveloperStep(run, step);
  if (!devStep) return null;

  const rolesForLookup = Array.isArray(allRoles) && allRoles.length > 0 ? allRoles : enabledRoles;
  const devRole = (Array.isArray(enabledRoles) ? enabledRoles : []).find(
    role => role && (devStep.roleId ? role.id === devStep.roleId : role.name === devStep.roleName)
  ) || null;
  const disabledRoleName = resolveRoleDisplayName(devStep, rolesForLookup, '原开发职位');

  if (!devRole) {
    return {
      eligible: true,
      roleEnabled: false,
      devStep,
      devRole: null,
      disabledRoleName,
      draftText: '',
    };
  }

  return {
    eligible: true,
    roleEnabled: true,
    devStep,
    devRole,
    disabledRoleName,
    draftText: buildReviewRepairDraft({ run, step, devStep, devRole, roles: rolesForLookup }),
  };
}

module.exports = {
  sanitizeEvidenceText,
  findUpstreamDeveloperStep,
  boundPreReviewTestReceipt,
  extractReviewRejectionDetails,
  buildReviewRepairDraft,
  resolveReviewRepairTarget,
};
