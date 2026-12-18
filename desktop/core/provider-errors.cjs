'use strict';

class CodexWorkspaceRoutingError extends Error {}

const antigravityEmpty = 'Antigravity 已结束，但未返回文本答复。';
const antigravityEmptyAfterDenial = antigravityEmpty + '本轮观察到权限拒绝，具体操作及其与空正文的关系未确认。可在工作台的「项目验证」中运行项目测试并查看回执。';

const ANTIGRAVITY_DENIAL_REASONS = Object.freeze({
  'read-only-write': '只读职位尝试写入文件，已被职位权限拒绝',
  'workspace-path': '请求访问工作区允许范围以外的路径，已被路径检查拒绝',
  'unsupported-tool': '请求调用当前策略不支持的工具，已被权限策略拒绝',
  'write-conflict': '文件在授权检查或提交写入时检测到版本冲突，未允许或未提交写入',
  'missing-allow-once': 'CLI 未提供单次批准选项（allow_once），请求已取消',
});
const MAX_ANTIGRAVITY_DENIAL_REASONS = 5;

const ANTIGRAVITY_WRITE_CONFLICT_STAGES = Object.freeze({
  'permission-check': '编辑授权检查',
  'commit-write': '提交写入',
});
const ANTIGRAVITY_WRITE_CONFLICT_STAGE_UNKNOWN = '发生阶段未确认';

function normalizeAntigravityWriteConflictStage(stage) {
  return typeof stage === 'string' && Object.hasOwn(ANTIGRAVITY_WRITE_CONFLICT_STAGES, stage) ? stage : '';
}

function antigravityWriteConflictStageLabel(stage) {
  const normalized = normalizeAntigravityWriteConflictStage(stage);
  return normalized ? '发生阶段：' + ANTIGRAVITY_WRITE_CONFLICT_STAGES[normalized] : ANTIGRAVITY_WRITE_CONFLICT_STAGE_UNKNOWN;
}

const ANTIGRAVITY_WRITE_CONFLICT_REASONS = Object.freeze({
  appeared: '目标文件原本不存在，现已出现',
  disappeared: '目标文件已消失',
  'parent-changed': '父目录路径身份已变化',
  'content-changed': '文件内容已变化',
  'version-changed': '字节相同但文件版本已变化',
});
const ANTIGRAVITY_WRITE_CONFLICT_REASON_UNKNOWN = '具体变化未知';

function normalizeAntigravityWriteConflictReason(reason) {
  return typeof reason === 'string' && Object.hasOwn(ANTIGRAVITY_WRITE_CONFLICT_REASONS, reason) ? reason : '';
}

function antigravityWriteConflictReasonLabel(reason) {
  const normalized = normalizeAntigravityWriteConflictReason(reason);
  return normalized ? '具体变化：' + ANTIGRAVITY_WRITE_CONFLICT_REASONS[normalized] : ANTIGRAVITY_WRITE_CONFLICT_REASON_UNKNOWN;
}

function normalizeConflictRelativePath(value) {
  if(typeof value!=='string' || !value || /[\x00-\x1f\x7f]/.test(value)) return '';
  const slashed=value.replaceAll('\\','/');
  if(slashed.startsWith('/') || slashed.endsWith('/') || /^[a-zA-Z]:/.test(slashed) || slashed.includes(':')) return '';
  const parts=slashed.split('/');
  for(const part of parts) {
    if(!part || part==='.' || part==='..' || /[<>:"|?*]/.test(part)) return '';
    if(/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) return '';
    if(/^\.agentdeck-(?:acp|apply)-/i.test(part)) return '';
  }
  return slashed;
}

function antigravityWriteConflictReceiptStage(record) {
  if(!isConfirmedAntigravityWriteConflictRecord(record) || record.paths.length!==1 ||
      !normalizeConflictRelativePath(record.paths[0])) return '';
  return normalizeAntigravityWriteConflictStage(record.conflictStage);
}

function antigravityWriteConflictReceiptReason(record) {
  if(!antigravityWriteConflictReceiptStage(record)) return '';
  return normalizeAntigravityWriteConflictReason(record.conflictReason);
}

function isAntigravityEmptyDenialStep(step) {
  const provider = step?.role?.provider || step?.requestedProfile?.provider || step?.provider || step?.requested?.provider;
  return step?.state === 'failed' && provider === 'antigravity' &&
    step.failure?.kind === 'empty' && step.failure?.observedPermissionDenial !== false;
}

function isConfirmedAntigravityWriteConflictRecord(record) {
  return Boolean(record && typeof record === 'object' && !Array.isArray(record) &&
    record.status === 'conflict' && record.committed !== true &&
    !Object.hasOwn(record, 'toolCallId') && !Object.hasOwn(record, 'kinds') &&
    Array.isArray(record.paths));
}

function antigravityConfirmedWriteConflictPaths(step) {
  if (!isAntigravityEmptyDenialStep(step)) return [];
  const { denialReasons } = step.failure;
  if (!Array.isArray(denialReasons) || !denialReasons.includes('write-conflict')) return [];
  if (!Array.isArray(step.unverifiedFileChanges)) return [];
  const results = [];
  for (const [recordIndex, record] of step.unverifiedFileChanges.entries()) {
    if (!isConfirmedAntigravityWriteConflictRecord(record)) continue;
    const stage = antigravityWriteConflictReceiptStage(record);
    const reason = antigravityWriteConflictReceiptReason(record);
    for (const [pathIndex, rawPath] of record.paths.entries()) {
      const relative = normalizeConflictRelativePath(rawPath);
      if (!relative) continue;
      results.push({ recordIndex, pathIndex, rawPath, relative, stage, reason });
    }
  }
  return results;
}

function normalizeAntigravityDenialReasons(reasons) {
  if (!Array.isArray(reasons)) return [];
  const seen = new Set();
  for (const reason of reasons) {
    if (typeof reason !== 'string' || !Object.hasOwn(ANTIGRAVITY_DENIAL_REASONS, reason)) continue;
    seen.add(reason);
    if (seen.size >= MAX_ANTIGRAVITY_DENIAL_REASONS) break;
  }
  return [...seen];
}

function antigravityDenialReasonLabels(reasons) {
  return normalizeAntigravityDenialReasons(reasons).map(reason => ANTIGRAVITY_DENIAL_REASONS[reason]);
}

class AntigravityEmptyAfterDenial extends Error {
  constructor(sessionId, model, effort, denialReasons = []) {
    super(antigravityEmptyAfterDenial);
    const normalized = normalizeAntigravityDenialReasons(denialReasons);
    this.sessionId=sessionId;
    this.model=model;
    this.effort=effort;
    if (normalized.length) this.denialReasons=normalized;
  }
}

const MODEL_FAILURE_CATEGORIES = new Set([
  'session-model-unconfirmed',
  'model-not-in-catalog',
  'effort-unconfirmed',
  'effort-not-in-catalog',
  'variant-effort-mismatch',
]);

function boundedId(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function nonNegativeInt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeModelSelectionFailure(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!MODEL_FAILURE_CATEGORIES.has(raw.category)) return null;
  const requestedModel = boundedId(raw.requestedModel);
  return {
    category: raw.category === 'model-not-in-catalog' && !requestedModel ? 'session-model-unconfirmed' : raw.category,
    requestedModel,
    confirmedModel: boundedId(raw.confirmedModel),
    requestedEffort: boundedId(raw.requestedEffort, 64),
    confirmedEffort: boundedId(raw.confirmedEffort, 64),
    catalogReturned: raw.catalogReturned === true,
    catalogCount: nonNegativeInt(raw.catalogCount),
    effortCatalogReturned: raw.effortCatalogReturned === true,
    effortCatalogCount: nonNegativeInt(raw.effortCatalogCount),
  };
}

function modelSelectionFailureDetails(raw) {
  const failure = normalizeModelSelectionFailure(raw);
  if (!failure) return null;
  const {
    category,
    requestedModel,
    confirmedModel,
    requestedEffort,
    confirmedEffort,
    catalogReturned,
    catalogCount,
    effortCatalogReturned,
  } = failure;
  if (category === 'session-model-unconfirmed') {
    if (!catalogReturned && !confirmedModel) {
      return {
        kind: 'model',
        title: '会话尚未确认模型',
        hint: requestedModel
          ? `会话未返回可选模型目录，也未确认当前模型，无法确认 ${requestedModel} 是否可用。`
          : '会话未返回可选模型目录，也未确认当前模型。',
        modelFailure: { ...failure, badgeLabel: '目录缺失', tone: 'warning' },
      };
    }
    if (!catalogReturned && confirmedModel && requestedModel) {
      return {
        kind: 'model',
        title: '会话尚未确认所选模型',
        hint: `会话仅确认当前模型为 ${confirmedModel}，未返回可选模型目录，无法切换为 ${requestedModel}。`,
        modelFailure: { ...failure, badgeLabel: '目录缺失', tone: 'warning' },
      };
    }
    if (!requestedModel) {
      return {
        kind: 'model',
        title: '会话尚未确认模型',
        hint: '尚未确认当前模型，无法为会话选择思考档位。请先明确选择模型。',
        modelFailure: { ...failure, badgeLabel: '模型未确认', tone: 'warning' },
      };
    }
    return {
      kind: 'model',
      title: '会话尚未确认所选模型',
      hint: confirmedModel
        ? `已请求 ${requestedModel}，但会话当前仍确认为 ${confirmedModel}。`
        : `已请求 ${requestedModel}，但会话尚未确认该模型。`,
      modelFailure: { ...failure, badgeLabel: '模型未确认', tone: 'warning' },
    };
  }
  if (category === 'model-not-in-catalog') {
    return {
      kind: 'model',
      title: '所选模型不在当前目录中',
      hint: `工具本次返回的 ${catalogCount} 个模型中不包含 ${requestedModel}${confirmedModel ? `（当前已确认：${confirmedModel}）` : ''}，请换选目录内的模型。`,
      modelFailure: { ...failure, badgeLabel: '目录不支持', tone: 'danger' },
    };
  }
  if (category === 'effort-unconfirmed') {
    const modelLabel = confirmedModel || requestedModel;
    if (!effortCatalogReturned) {
      return {
        kind: 'model',
        title: '模型已确认，档位未回报',
        hint: confirmedEffort
          ? `模型 ${modelLabel} 已确认，但未返回可选档位目录，当前档位仍为 ${confirmedEffort}（请求：${requestedEffort}）。`
          : `模型 ${modelLabel} 已确认，但未回报推理档位 ${requestedEffort}。`,
        modelFailure: { ...failure, badgeLabel: '档位未确认', tone: 'warning' },
      };
    }
    return {
      kind: 'model',
      title: '模型已确认，档位未确认',
      hint: confirmedEffort
        ? `模型 ${modelLabel} 已确认，但会话未确认切换至 ${requestedEffort}（当前仍为 ${confirmedEffort}）。`
        : `模型 ${modelLabel} 已确认，但会话未确认推理档位 ${requestedEffort}。`,
      modelFailure: { ...failure, badgeLabel: '档位未确认', tone: 'warning' },
    };
  }
  if (category === 'variant-effort-mismatch') {
    return {
      kind: 'model',
      title: '所选档位与历史模型变体不一致',
      hint: `历史模型变体 ${requestedModel} 固定对应档位 ${confirmedEffort}，与当前所选档位 ${requestedEffort} 不一致。`,
      modelFailure: { ...failure, badgeLabel: '档位冲突', tone: 'danger' },
    };
  }
  return {
    kind: 'model',
    title: '所选档位不在当前目录中',
    hint: `模型 ${confirmedModel || requestedModel} 已确认，但其返回的思考档位中不包含 ${requestedEffort}${confirmedEffort ? `（当前：${confirmedEffort}）` : ''}。`,
    modelFailure: { ...failure, badgeLabel: '档位不支持', tone: 'danger' },
  };
}

function providerFailure(error,{allowQuota=true}={}) {
  const modelFailure = modelSelectionFailureDetails(error?.modelSelectionFailure);
  if (modelFailure) return modelFailure;
  const message=String(error?.message || error || '请求未完成').slice(0,3000);
  if(/Antigravity 要求完成账号验证|(?:^|\n)\s*⚠[\uFE0E\uFE0F]?\s*Verification Required[.!]?\s*$/iu.test(message)) {
    return {kind:'verification',title:'Antigravity 要求账号验证',hint:'打开 Antigravity 官方 CLI 查看验证提示，完成后只重试这个职位。'};
  }
  if(/user location|detected location|location.{0,60}(?:eligible|supported)|地区(?:不支持|资格)|地域限制/i.test(message)) {
    return {kind:'region',title:'服务端拒绝了本次请求的地区资格',hint:'检查 CLI 实际使用的网络出口与账号资格。切换线路后先到「工具连接」实测，再重试这一步。'};
  }
  if(/(?:\b401\b|UNAUTHENTICATED|not logged in|login required|authentication required|token.{0,25}(?:expired|invalid)|请先登录|未登录)/i.test(message)) {
    return {kind:'login',title:'需要重新确认登录',hint:'在「工具连接」打开对应 CLI 的官方登录，完成后重新实测。'};
  }
  if(allowQuota && /\b429\b|RESOURCE_EXHAUSTED|quota|rate.?limit|额度|配额/i.test(message)) {
    return {kind:'quota',title:'当前账号或模型的额度受限',hint:'根据服务返回的额度说明等待恢复，或选择账号内其他可用模型后实测。'};
  }
  if(/(?:model|模型).{0,70}(?:not found|unsupported|unavailable|unknown|不存在|不可用|不支持)|unknown model|invalid model|当前账户没有模型/i.test(message)) {
    return {kind:'model',title:'当前模型不可用',hint:'刷新本机模型目录，选择账号实际可用的模型后再试。'};
  }
  if(/CONNECTION_CHECK_TIMEOUT|timed?\s*out|timeout|超时|ECONN|ENOTFOUND|EAI_AGAIN|fetch failed|TLS|certificate|network|网络连接/i.test(message)) {
    return {kind:'network',title:'连接未能完成',hint:'确认当前网络和代理分流能供该 CLI 使用，再重新实测。'};
  }
  if(/找不到.*CLI|未找到.*CLI|CLI 路径|ENOENT/i.test(message)) {
    return {kind:'cli',title:'CLI 尚未就绪',hint:'选择本机官方 CLI 程序，重新检测后再试。'};
  }
  if(message===antigravityEmpty || message===antigravityEmptyAfterDenial) {
    return {kind:'empty',title:'Antigravity 未返回正文',hint:'可以重试当前步骤，也可以换模型继续。'};
  }
  if(message==='Codex 已结束，但未返回最终答复。' || message==='工具没有返回有效正文。') {
    return {kind:'empty',title:'工具未返回最终答复',hint:'可以重试当前步骤，也可以换模型继续。'};
  }
  return {kind:'other',title:'请求未完成',hint:'展开服务返回的信息核对原因，处理后可重新实测或重试当前步骤。'};
}

function isReviewReply(reply) {
  return ['pass','fail','unverified'].includes(reply?.verdict) &&
    typeof reply.summary==='string' && Boolean(reply.summary.trim()) &&
    Array.isArray(reply.checks) && reply.checks.every(check=>typeof check==='string');
}

class ReviewOutcomeError extends Error {
  constructor({verdict,summary}) {
    super((verdict==='fail'?'验收未通过。':'验收仍待验证。')+summary);
    this.verdict=verdict;
  }
}

function reviewVerdictFailure(verdict) {
  if(verdict==='fail') return {kind:'review',verdict,title:'审查退回',hint:'审查员已返回退回意见，请根据退回原因处理后重试或返工。'};
  if(verdict==='unverified') return {kind:'review',verdict,title:'待复核',hint:'审查员认为当前证据不足或尚待验证，请补齐验证或核对后继续。'};
  return null;
}

function savedReviewFailure(step) {
  if(step?.state!=='failed') return null;
  const failure=reviewVerdictFailure(step.verdict);
  if(!failure) return null;
  const text=step.rawOutput || step.output;
  if(typeof text!=='string') return null;
  try {
    const reply=JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,''));
    return isReviewReply(reply) && reply.verdict===step.verdict?failure:null;
  } catch {
    return null;
  }
}

function resolveStepFailureDisplay(step) {
  const failure=step?.failure;
  // A typed failure is stored only when applyReview terminates on a parsed reply.
  if(failure?.kind==='review' && failure.source==='review-reply' && step.state==='failed' &&
      failure.verdict===step.verdict) return failure;
  return savedReviewFailure(step) || (failure?.kind!=='review'?failure:null) || null;
}

function projectConflictFallbackFor(attempt) {
  const record=attempt?.projectConflictFallback;
  const number=attempt?.attempt;
  return record?.source==='project-conflict-fallback' && Number.isSafeInteger(number) && number>1 &&
    record.attempt===number && record.fromAttempt===number-1?record:undefined;
}

/**
 * 判定已确认文件版本冲突的 Antigravity 开发步骤是否可使用项目配置的 Codex 备用模型接续。
 */
function resolveAntigravityWriteConflictFallback({
  run,
  step,
  projectTeam,
  enabledRoles = [],
  allRoles = [],
  tools = [],
  projectRemoved = false,
} = {}) {
  if (projectRemoved || !run || !step || step.state !== 'failed' || ['relay','device'].includes(run.source?.kind)) {
    return { eligible: false, available: false, conflicts: [] };
  }
  if (step.access !== 'write' || ['review', 'plan', 'summary'].includes(step.kind)) {
    return { eligible: false, available: false, conflicts: [] };
  }
  if (run.namedDraft || (run.parallel && ['discarded', 'applied', 'applying'].includes(run.parallel.state))) {
    return { eligible: false, available: false, conflicts: [] };
  }

  const conflicts = antigravityConfirmedWriteConflictPaths(step);
  if (!conflicts.length) {
    return { eligible: false, available: false, conflicts: [] };
  }

  const fallback = projectTeam?.antigravityQuotaFallback;
  if (!fallback || typeof fallback !== 'object' || fallback.provider !== 'codex') {
    return { eligible: false, available: false, conflicts };
  }

  const modelOverride = {
    provider: 'codex',
    model: typeof fallback.model === 'string' ? fallback.model.trim() : '',
    effort: typeof fallback.effort === 'string' ? fallback.effort : '',
  };

  const roleId = step.roleId || step.role?.id || '';
  const enabledRole = Array.isArray(enabledRoles)
    ? enabledRoles.find(role => role && role.id === roleId && role.enabled !== false)
    : null;
  const knownRole = Array.isArray(allRoles)
    ? allRoles.find(role => role && role.id === roleId)
    : null;
  const roleEnabled = Boolean(enabledRole && enabledRole.access === 'write');
  const disabledRoleName = !roleEnabled ? (knownRole?.name || step.roleName || roleId) : '';

  const codexTool = Array.isArray(tools) ? tools.find(tool => tool && tool.id === 'codex') : null;
  const toolAvailable = Boolean(
    codexTool &&
    codexTool.available === true &&
    (!Array.isArray(codexTool.access) || codexTool.access.includes('write'))
  );

  const available = roleEnabled && toolAvailable;
  let disabledReason = '';
  if (!roleEnabled) {
    disabledReason = knownRole && enabledRole && enabledRole.access !== 'write'
      ? `原开发职位「${disabledRoleName}」已不再具有写入权限，无法使用项目备用模型接续。`
      : `原开发职位「${disabledRoleName}」已停用，无法使用项目备用模型接续。`;
  } else if (!toolAvailable) {
    disabledReason = codexTool?.available
      ? 'Codex 当前未声明写入权限，无法接续此开发步骤。'
      : 'Codex CLI 当前不可用，请先在「工具连接」中确认已连接后再接续。';
  }

  return {
    eligible: true,
    available,
    roleEnabled,
    toolAvailable,
    disabledRoleName,
    disabledReason,
    modelOverride,
    conflicts,
  };
}

module.exports={providerFailure,ReviewOutcomeError,isReviewReply,reviewVerdictFailure,resolveStepFailureDisplay,CodexWorkspaceRoutingError,antigravityEmpty,antigravityEmptyAfterDenial,AntigravityEmptyAfterDenial,
  normalizeAntigravityDenialReasons,antigravityDenialReasonLabels,normalizeConflictRelativePath,
  antigravityWriteConflictReceiptStage,antigravityWriteConflictStageLabel,
  antigravityWriteConflictReceiptReason,antigravityWriteConflictReasonLabel,
  isAntigravityEmptyDenialStep,isConfirmedAntigravityWriteConflictRecord,antigravityConfirmedWriteConflictPaths,
  resolveAntigravityWriteConflictFallback,projectConflictFallbackFor,normalizeModelSelectionFailure};
