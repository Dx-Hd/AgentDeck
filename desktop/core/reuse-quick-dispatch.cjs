'use strict';

const { extractRoleMentions } = require('./mention-text.cjs');
const { compactReferenceEvidenceBlocks } = require('./evidence-block.cjs');
const { mentions, isReviewRole, noDelegation } = require('./permission-policy.cjs');
const { resolveDispatchPermissions } = require('./dispatch-permissions.cjs');

const MAX_DRAFT_CHARS = 24000;

function quickDraftRestriction(text, roles, continuesNamedDraft = false) {
  const prompt = String(text ?? '').trim();
  const permission = resolveDispatchPermissions(prompt, roles, { continuesNamedDraft });
  if (permission.namedRequest) {
    return '当前草稿涉及具名文件保护范围，无法使用快速开发后审查';
  }
  if (permission.reviewOnly || permission.restrictedRoleIds.includes('developer') || noDelegation(prompt)) {
    return '当前草稿包含只读、禁改或禁止协作约束，无法启用快速开发后审查';
  }
  return '';
}

function buildReuseQuickDraftText(text, devRole, revRole, mentionRoles = []) {
  const current = String(text ?? '');
  const lookupRoles = Array.isArray(mentionRoles) && mentionRoles.length ? mentionRoles : [devRole, revRole].filter(Boolean);
  const ids = new Set(extractRoleMentions(compactReferenceEvidenceBlocks(current), lookupRoles));
  const missing = [devRole, revRole].filter(role => role && !ids.has(role.id));
  if (!missing.length) {
    return { text: current, caret: current.length };
  }
  const names = missing.map(role => '@' + role.name).join(' ');
  if (!current) {
    const nextText = names + ' ';
    return { text: nextText, caret: nextText.length };
  }
  const separator = /^\s/.test(current) ? '' : ' ';
  const nextText = names + separator + current;
  return { text: nextText, caret: nextText.length };
}

function findLastQuickDispatchRun(thread) {
  const runs = Array.isArray(thread?.runs) ? thread.runs : [];
  const latest = runs.at(-1);
  return latest?.quickDevelopReview === true ? latest : null;
}

function resolveReuseQuickDispatch({
  thread = null,
  text = '',
  roles = [],
  allRoles = [],
  mentionRoles = null,
  tools = [],
  overrides = {},
  activeRun = null,
  pending = false,
  hasPluginCommands = false,
  continuesNamedDraft = false,
} = {}) {
  const lastQuickRun = findLastQuickDispatchRun(thread);
  if (!lastQuickRun) return null;

  const steps = Array.isArray(lastQuickRun.steps) ? lastQuickRun.steps : [];
  const devStep = steps.find(step => step && step.kind !== 'review' && step.kind !== 'plan' && step.kind !== 'summary');
  const revStep = steps.find(step => step && step.kind === 'review');
  const runRoles = Array.isArray(lastQuickRun.roles) ? lastQuickRun.roles : [];
  const runMentions = Array.isArray(lastQuickRun.mentions) ? lastQuickRun.mentions : [];
  const lookupAllRoles = Array.isArray(allRoles) && allRoles.length ? allRoles : roles;
  const lookupMentionRoles = Array.isArray(mentionRoles) && mentionRoles.length ? mentionRoles : lookupAllRoles;

  const devRoleId = devStep?.roleId || runMentions.find(id => id === 'developer') || 'developer';
  const revRoleId = revStep?.roleId || runMentions.find(id => {
    if (id === devRoleId || id === 'manager') return false;
    const role = runRoles.find(item => item.id === id) || lookupAllRoles.find(item => item.id === id);
    return role ? isReviewRole(role) : true;
  }) || '';
  if (!devRoleId || !revRoleId) return null;

  const devRole = roles.find(role => role.id === devRoleId) || null;
  const matchedRevRole = roles.find(role => role.id === revRoleId) || null;
  const revRole = matchedRevRole && isReviewRole(matchedRevRole) ? matchedRevRole : null;
  const managerRole = roles.find(role => role.id === 'manager') || null;

  const devName = devRole?.name || lookupAllRoles.find(role => role.id === devRoleId)?.name || devStep?.roleName || runRoles.find(role => role.id === devRoleId)?.name || devRoleId;
  const revName = matchedRevRole?.name || lookupAllRoles.find(role => role.id === revRoleId)?.name || revStep?.roleName || runRoles.find(role => role.id === revRoleId)?.name || revRoleId;

  const base = {
    runId: lastQuickRun.id || '',
    devRoleId,
    revRoleId,
    devName,
    revName,
    devRole,
    revRole,
  };

  if (activeRun) {
    return { ...base, available: false, reason: '当前对话有任务正在执行，完成后可沿用' };
  }
  if (pending) {
    return { ...base, available: false, reason: '正在处理上一项操作，请稍候' };
  }
  if (!devRole && !matchedRevRole) {
    return { ...base, available: false, reason: `上轮职位「${devName}」「${revName}」已停用或未纳入当前项目` };
  }
  if (!devRole) {
    return { ...base, available: false, reason: `上轮开发职位「${devName}」已停用或未纳入当前项目` };
  }
  if (!matchedRevRole) {
    return { ...base, available: false, reason: `上轮审查职位「${revName}」已停用或未纳入当前项目` };
  }
  if (!revRole) {
    return { ...base, available: false, reason: `上轮审查职位「${matchedRevRole.name}」当前不是审查职位，无法沿用` };
  }
  if (devRole.access !== 'write') {
    return { ...base, available: false, reason: `开发职位「${devRole.name}」当前没有写入权限` };
  }
  if (!managerRole) {
    return { ...base, available: false, reason: '当前项目缺少项目经理职位，无法完成最终汇总' };
  }

  const providerFor = role => overrides?.[role.id]?.provider || role.provider;
  const hasTool = role => Boolean(role && Array.isArray(tools) && tools.some(tool => tool.id === providerFor(role) && tool.available));
  if (!hasTool(devRole)) {
    return { ...base, available: false, reason: `开发职位「${devRole.name}」的执行工具未连接` };
  }
  if (!hasTool(revRole)) {
    return { ...base, available: false, reason: `审查职位「${revRole.name}」的执行工具未连接` };
  }

  if (hasPluginCommands) {
    return { ...base, available: false, reason: '当前草稿含插件命令，请先移除或使用普通入口' };
  }
  if (continuesNamedDraft) {
    return { ...base, available: false, reason: '当前对话涉及具名文件保护范围，无法使用快速开发后审查' };
  }

  const currentText = String(text ?? '');
  let draftMentionIds;
  try {
    draftMentionIds = mentions(currentText, lookupMentionRoles);
  } catch (error) {
    return { ...base, available: false, reason: error.message };
  }
  const extraIds = draftMentionIds.filter(id => id !== devRole.id && id !== revRole.id);
  if (extraIds.length > 0) {
    const extraNames = extraIds.map(id => (lookupMentionRoles.find(role => role.id === id) || roles.find(role => role.id === id))?.name || id);
    return { ...base, available: false, reason: `当前草稿已点名其他职位（${extraNames.join('、')}）` };
  }

  const nextDraft = buildReuseQuickDraftText(currentText, devRole, revRole, lookupMentionRoles);
  if (nextDraft.text.length > MAX_DRAFT_CHARS) {
    return { ...base, available: false, reason: '加入职位点名后将超过 24000 字，请先精简草稿' };
  }
  const restriction = quickDraftRestriction(nextDraft.text, roles);
  if (restriction) return { ...base, available: false, reason: restriction };

  return { ...base, available: true, reason: '' };
}

module.exports = {
  buildReuseQuickDraftText,
  findLastQuickDispatchRun,
  quickDraftRestriction,
  resolveReuseQuickDispatch,
};
