'use strict';

const P = require('./planning.cjs');
const managerPrompt=require('./store.cjs').defaults.find(role=>role.id==='manager').prompt;
const maxSourceChars=10000;
const maxSummaryChars=12000;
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

// The quick route is a fixed dependency graph, independent of any planner reply.
function quickSteps(run,createStep) {
  const developer=run.roles.find(role=>role.id==='developer');
  const reviewer=run.roles.find(role=>run.mentions.includes(role.id) && P.isReviewRole(role));
  const manager=run.roles.find(role=>role.id==='manager');
  if(developer?.access!=='write' || !reviewer || !manager)
    throw new Error('快速开发后审查需要可用的写入开发职位、单个审查职位和项目经理。');
  const work=createStep(developer,'work',run.prompt);
  work.noDelegation=true;
  const review=createStep(reviewer,'review','独立核对原始需求、开发交付物与工作台测试回执。',[work.id],true);
  const summary=createStep(manager,'summary','汇总各职位实际完成的工作、产物和验证结果',[work.id,review.id],true);
  return [work,review,summary];
}

// Only a user-selected, straight-through pass can use the local renderer.
// Preserve both replies verbatim, including qualifications and unverified items.
function localReviewSummary(run,step) {
  if(run.localSummaryRequested!==true || run.quickDevelopReview!==true || run.steps.length!==3 ||
      run.source || run.acceptance || run.chatContext || run.recovery || run.supplements?.length ||
      run.skillIds?.length || run.autoReviewTiming!=='before-review' || run.verifications?.length!==1 ||
      (run.requiredTest && run.requiredTest!==run.autoReviewTest) || run.steps[2]!==step ||
      step.kind!=='summary' || step.roleId!=='manager' || step.access!=='read' ||
      step.role?.prompt!==managerPrompt || /项目经理|汇总|总结|(?:只|仅)(?:回复|输出|返回)/u.test(run.prompt) ||
      run.steps.some(s=>s.attempt!==1 || s.attemptHistory?.length || s.repairOfStepId || s.toolTransfers?.length ||
        s.unverifiedFileChanges || s.experienceRefs?.length || s.error)) return;
  const [work,review]=run.steps;
  if(work.kind!=='work' || work.access!=='write' || work.roleId!=='developer' || work.state!=='completed' ||
      review.kind!=='review' || review.state!=='completed' || review.verdict!=='pass' ||
      !review.dependsOn?.includes(work.id) || !step.dependsOn?.includes(work.id) || !step.dependsOn.includes(review.id) ||
      !work.output?.trim() || !review.output?.trim() || work.output.length+review.output.length>maxSourceChars ||
      !Number.isFinite(review.startedAt) || !Number.isFinite(review.finishedAt) || !Number.isFinite(work.finishedAt)) return;
  const [record]=run.verifications;
  const files=work.files || [];
  const tool=s=>[s.roleName,s.provider,s.confirmedModel].filter(Boolean).join(' · ');
  let headerLines;
  if(record?.scriptId==='npm:test:review') {
    const evidence=P.verifiedQuickReview(record,run,review);
    if(!evidence) return;
    const {stats,duration,windows}=evidence;
    if(stats.pass+stats.skipped!==stats.tests) return;
    headerLines=[
      '工作台本地汇总 · 独立审查通过',
      '组合测试 '+record.scriptId+' 通过 · 退出码 0 · '+duration,
      'Node 共 '+stats.tests+' 项，通过 '+stats.pass+'，失败 0，跳过 '+stats.skipped,
      'Windows UI '+windows,
      '测试回执 '+record.id,
    ];
  } else {
    const evidence=P.verifiedStandardQuickReview(record,run,review);
    if(!evidence) return;
    headerLines=[
      '工作台本地汇总 · 独立审查通过',
      '项目测试 '+evidence.scriptId+' 通过 · 退出码 0 · '+evidence.duration,
      '测试回执 '+record.id,
    ];
  }
  const output=[
    ...headerLines,
    files.length?'已记录文件 '+files.join('、'):'未记录文件清单',
    work.changeEvidence?.captureComplete!==true?'工作区采集不完整，请结合开发原文与差异核对。':'',
    '\n'+tool(work)+'\n'+work.output,
    '\n'+tool(review)+'\n'+review.output,
  ].filter(Boolean).join('\n');
  if(output.length<=maxSummaryChars) return output;
}

module.exports = {validateQuickDevelopReview,quickSteps,localReviewSummary};
