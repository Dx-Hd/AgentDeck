'use strict';

const P = require('./planning.cjs');
const { namedFileRequest } = require('./named-file-request.cjs');

function validateQuickDevelopReview({
  text,
  roles = [],
  tools = [],
  source = null,
  continuesNamedDraft = false,
  isOrdinaryProject = true,
} = {}) {
  if (!isOrdinaryProject) {
    return { ok: false, error: '快速开发后审查仅适用于普通项目任务。' };
  }
  if (source && !['followup', 'automation'].includes(source.kind)) {
    return { ok: false, error: '快速开发后审查不适用于插件命令或特殊来源，请使用普通派活路径。' };
  }
  if (typeof text !== 'string' || !text.trim() || text.length > 24000) {
    return { ok: false, error: '请输入 1 至 24000 字的任务。' };
  }
  if (continuesNamedDraft || namedFileRequest(text)) {
    return { ok: false, error: '当前任务涉及具名文件保护范围，请使用普通派活路径。' };
  }
  let named;
  try {
    named = P.mentions(text, roles);
  } catch (error) {
    return { ok: false, error: error?.message || '请从职位列表中选择有效的协作职位。' };
  }
  const reviewRoles = named
    .map(id => roles.find(role => role.id === id))
    .filter(role => P.isReviewRole(role));
  const hasDeveloper = named.includes('developer');
  const hasExtra = named.some(id => id !== 'developer' && !reviewRoles.some(role => role.id === id));
  if (!hasDeveloper || reviewRoles.length !== 1 || hasExtra || named.length !== 2) {
    return { ok: false, error: '快速开发后审查仅支持恰好选中开发职位和单个可用审查职位。' };
  }
  const developerRole = roles.find(role => role.id === 'developer' && role.enabled !== false);
  const reviewerRole = reviewRoles.find(role => role && role.enabled !== false);
  const managerRole = roles.find(role => role.id === 'manager');
  if (!developerRole) {
    return { ok: false, error: '开发职位已停用或未纳入当前项目，无法使用快速开发后审查。' };
  }
  if (developerRole.access !== 'write') {
    return { ok: false, error: '快速开发后审查要求开发职位具备写入权限。' };
  }
  if (!reviewerRole) {
    return { ok: false, error: '所选审查职位已停用或未纳入当前项目，无法使用快速开发后审查。' };
  }
  if (!managerRole) {
    return { ok: false, error: '当前项目缺少项目经理职位，无法完成最终汇总。' };
  }
  if (Array.isArray(tools) && tools.length > 0) {
    const devTool = tools.find(tool => tool.id === developerRole.provider);
    if (!devTool?.available) {
      return { ok: false, error: `开发职位「${developerRole.name}」的执行工具未连接，无法使用快速开发后审查。` };
    }
    const revTool = tools.find(tool => tool.id === reviewerRole.provider);
    if (!revTool?.available) {
      return { ok: false, error: `审查职位「${reviewerRole.name}」的执行工具未连接，无法使用快速开发后审查。` };
    }
  }
  const permission = P.runPermissionPolicy(text, { allowContentPreservation: true });
  if (permission.reviewOnly) {
    return { ok: false, error: '任务内容包含只读或仅出方案约束，无法启用快速开发后审查。' };
  }
  if (permission.restrictedRoleIds.includes('developer')) {
    return { ok: false, error: '任务内容限制了开发职位的写入权限，无法启用快速开发后审查。' };
  }
  if (P.noDelegation(text)) {
    return { ok: false, error: '任务内容包含禁止协作或禁止分派要求，无法启用快速开发后审查。' };
  }
  return { ok: true, developerRole, reviewerRole, managerRole, named };
}

module.exports = { validateQuickDevelopReview };
