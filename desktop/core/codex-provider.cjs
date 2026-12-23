'use strict';
const {mergeModelLimits}=require('./model-limits.cjs');

const path = require('node:path');
const { openRpc, deferred, printable, LocalReplyTimeout } = require('./rpc.cjs');
const { defaultPool } = require('./rpc-pool.cjs');
const { CodexWorkspaceRoutingError } = require('./provider-errors.cjs');
const { within } = require('./workspace.cjs');
const { version } = require('../../package.json');

const windowsRuntimeError = /app runtime provisioning service is unavailable|registered core process has no package identity|windows sandbox: setup refresh failed/i;

function clientEnvironment() {
  if (process.platform !== 'win32') return undefined;
  // A process launched by this independent client does not have the MSIX core
  // identity of a parent Codex Desktop window. Other settings and login carry over.
  const env = { ...process.env };
  delete env.CODEX_WINDOWS_REGISTERED_CORE;
  delete env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY;
  return env;
}

function openCodex(binary, project, signal, handlers = {}) {
  return openRpc({
    binary, args: ['app-server', '--listen', 'stdio://', '-c', 'mcp_servers={}', '-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.hooks=false'],
    cwd: project, env: clientEnvironment(), signal, ...handlers,
  });
}

async function initializeCodex(rpc) {
  await rpc.request('initialize', { clientInfo: { name: 'agentdeck', title: 'AgentDeck', version }, capabilities: {} });
  rpc.notify('initialized');
}

function decimalParts(value) {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return {digits: BigInt(whole + fraction), places: fraction.length - Number(exponent)};
}

function decimalText(digits, places) {
  if (places === 0) return String(digits);
  const text = String(digits).padStart(places + 1, '0');
  const whole = text.slice(0, -places);
  const fraction = text.slice(-places).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

function compareReserve(usedPercent, reservePercent) {
  const used = decimalParts(usedPercent);
  const reserve = decimalParts(reservePercent);
  const places = Math.max(0, used.places, reserve.places);
  const scale = number => number.digits * 10n ** BigInt(places - number.places);
  const remaining = 100n * 10n ** BigInt(places) - scale(used);
  return {aboveReserve: remaining > scale(reserve), remainingPercentText: decimalText(remaining, places)};
}

function codexRateLimitsResult(result, reservePercent) {
  const codex = result?.rateLimitsByLimitId?.codex;
  const snapshot = codex ?? result?.rateLimits;
  if (!snapshot || (snapshot.limitId != null && snapshot.limitId !== 'codex')) return null;
  const windows = [];
  const triggeredWindows = [];
  let highestUsedPercent = 0;
  for (const kind of ['primary', 'secondary']) {
    const window = snapshot[kind];
    if (window == null) continue;
    const {usedPercent, windowDurationMins, resetsAt} = window;
    if (!Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100 ||
        (windowDurationMins != null && (!Number.isSafeInteger(windowDurationMins) || windowDurationMins <= 0)) ||
        (resetsAt != null && (!Number.isSafeInteger(resetsAt) || resetsAt < 0 || resetsAt > 8_640_000_000_000))) return null;
    const details = {kind,
      ...(windowDurationMins != null ? {windowDurationMins} : {}),
      ...(resetsAt != null ? {resetsAt} : {})};
    windows.push({...details, remainingPercent: 100 - usedPercent});
    if (reservePercent !== undefined) {
      const {aboveReserve, remainingPercentText} = compareReserve(usedPercent, reservePercent);
      if (!aboveReserve) triggeredWindows.push({...details, remainingPercentText});
    }
    highestUsedPercent = Math.max(highestUsedPercent, usedPercent);
  }
  if (windows.length === 0) return null;
  if (reservePercent === undefined) return {status: 'ready', windows};
  const {aboveReserve, remainingPercentText} = compareReserve(highestUsedPercent, reservePercent);
  return {status: 'ready', windows, aboveReserve, minimumRemainingPercentText: remainingPercentText, triggeredWindows};
}

function codexSharedSpec(binary, cwd, signal) {
  return {
    key: JSON.stringify(['codex', 'shared', binary]),
    provider: 'codex',
    poolable: true,
    openFn: openRpc,
    signal,
    open: () => ({
      binary,
      args: ['app-server', '--listen', 'stdio://', '-c', 'mcp_servers={}', '-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.hooks=false'],
      cwd,
      env: clientEnvironment(),
    }),
    initialize: initializeCodex,
  };
}

function codexExclusiveSpec(binary, project, signal, handlers) {
  return {
    key: JSON.stringify(['codex', 'exec', binary]),
    provider: 'codex',
    poolable: true,
    openFn: openRpc,
    open: () => ({
      binary,
      args: ['app-server', '--listen', 'stdio://', '-c', 'mcp_servers={}', '-c', 'features.apps=false', '-c', 'features.plugins=false', '-c', 'features.hooks=false'],
      cwd: project,
      env: clientEnvironment(),
    }),
    initialize: initializeCodex,
    handlers: { ...handlers, signal },
  };
}

async function readCodexRateLimits({binary, cwd, signal, reservePercent}) {
  if (reservePercent !== undefined && (!Number.isFinite(reservePercent) || reservePercent < 0 || reservePercent > 100)) return {status: 'invalid'};
  const deadline = AbortSignal.timeout(8000);
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    if (bounded.aborted) return {status: signal?.aborted ? 'cancelled' : 'timeout'};
    const result = await defaultPool.withShared(codexSharedSpec(binary, cwd, bounded), async rpc => {
      bounded.throwIfAborted();
      return rpc.request('account/rateLimits/read', undefined, 8000);
    });
    return codexRateLimitsResult(result, reservePercent) ?? {status: 'invalid'};
  } catch (error) {
    if (signal?.aborted) return {status: 'cancelled'};
    if (deadline.aborted) return {status: 'timeout'};
    if (error.code === -32601 || /unknown (?:method|variant).*account\/rateLimits\/read/i.test(error.message)) return {status: 'unsupported'};
    if (/\b401\b|unauthenticated|not (?:logged in|authenticated)|(?:login|authentication) required|requires (?:a )?chatgpt|chatgpt.*(?:login|sign.in)|no (?:auth|account)|请先登录|未登录/i.test(error.message)) {
      return {status: 'login-required'};
    }
    if (/缺少结果|无效的 JSON 协议消息/.test(error.message)) return {status: 'invalid'};
    return {status: 'failed'};
  }
}

const resetFormat = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false,
});

function describeQuotaWindow({kind, windowDurationMins, remainingPercentText, resetsAt}, checkedAt) {
  const window = kind === 'primary' ? '主窗口' : '次窗口';
  const minutes = windowDurationMins;
  let duration = '';
  if (minutes) {
    if (minutes % 1440 === 0) duration = `${minutes / 1440} 天`;
    else if (minutes % 60 === 0) duration = `${minutes / 60} 小时`;
    else duration = `${minutes} 分钟`;
  }
  const resetTime = resetsAt * 1000;
  const reset = resetTime > checkedAt ? `，检查时账户报告重置于 ${resetFormat.format(resetTime)}（本机时间）` : '';
  return `${window}${duration ? `（${duration}）` : ''}剩余 ${remainingPercentText}%${reset}`;
}

const quotaReadFailures = {
  'login-required': '读取额度需要登录 ChatGPT 账户。请在「工具」中打开 Codex 登录后重试。',
  timeout: '读取 Codex 额度超时。请稍后重试。',
  unsupported: '当前 Codex CLI 不支持读取额度。请更新或选择新版 CLI 后重试。',
  unavailable: '当前自动化无法使用所选 Codex CLI。请在「工具」中重新检测或选择 CLI 后重试。',
  invalid: 'Codex 未返回有效的额度数据。请在「工具」中重新读取额度后重试。',
  failed: 'Codex 额度读取失败。请在「工具」中检查 Codex CLI 是否可用后重试。',
};

async function checkCodexQuota(read, signal, reserve) {
  const reserveText=`${reserve}%`;
  try {
    const result=await read?.(signal,reserve);
    const status=result?.status;
    const windows=result?.windows;
    if (!signal.aborted && status==='ready' && typeof result.aboveReserve==='boolean' &&
        Array.isArray(windows) && windows.length &&
        windows.every(window=>Number.isFinite(window?.remainingPercent) && window.remainingPercent>=0 && window.remainingPercent<=100)) {
      if (result.aboveReserve) return null;
      const remaining=result.minimumRemainingPercentText;
      if (typeof remaining==='string' && remaining) {
        const error = `Codex 最低剩余额度 ${remaining}%，保留 ${reserveText}，本次已跳过。`;
        if (!result.triggeredWindows?.length) return {error};
        const checkedAt = Date.now();
        const codexQuota = {checkedAt, reservePercent:reserve, windows:result.triggeredWindows};
        const details = codexQuota.windows.map(window => describeQuotaWindow(window, checkedAt));
        return {error:`${error}${details.join('。')}。`, codexQuota};
      }
    }
    if (!signal.aborted && typeof status==='string' && Object.hasOwn(result,'status') && Object.hasOwn(quotaReadFailures,status)) {
      return {error:`无法确认 Codex 剩余额度（保留 ${reserveText}）。${quotaReadFailures[status]}`};
    }
  } catch {
    // A failed quota read never authorizes delivery.
  }
  if (signal.aborted) return {error:`Codex 额度读取已取消（保留 ${reserveText}），可重试。`};
  return {error:`无法确认 Codex 剩余额度（保留 ${reserveText}），可重试。`};
}

function sessionOptions(role, project) {
  const config = { sandbox_workspace_write: {
    writable_roots: [project], network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true,
  } };
  if (role.effort) config.model_reasoning_effort = role.effort;
  return { cwd: project, sandbox: role.access === 'write' ? 'workspace-write' : 'read-only', approvalPolicy: 'never',
    config, ...(role.model ? { model: role.model } : {}) };
}

function verifySession(response, role, project, sessionId) {
  const { thread, model, reasoningEffort, sandbox } = response;
  if (!thread?.id || (sessionId && thread.id !== sessionId)) throw new Error('Codex 未返回所请求的会话。');
  if ((role.model && model !== role.model) || (role.effort && reasoningEffort !== role.effort)) throw new Error('Codex 未采用职位指定的模型或推理档位。');
  const cwd = response.cwd || thread.cwd;
  const writable = role.access === 'write';
  const extraRoot = writable && (sandbox?.writableRoots || []).some(root => !within(project, root));
  if (!cwd || path.relative(project, cwd) || sandbox?.type !== (writable ? 'workspaceWrite' : 'readOnly') || sandbox.networkAccess || extraRoot ||
      (writable && (!sandbox.excludeTmpdirEnvVar || !sandbox.excludeSlashTmp))) {
    throw new Error('Codex 未采用选定的项目目录和职位沙箱，任务已停止。');
  }
}

async function verifyHandoffProfile(rpc, quotaHandoff, role, project) {
  const defaults = await rpc.request('thread/start', {
    ...sessionOptions({ ...quotaHandoff.selection, access: 'read' }, project), ephemeral: true,
  });
  if (defaults?.model !== role.model || defaults?.reasoningEffort !== role.effort) {
    quotaHandoff.profileChanged();
  }
}

function declineApproval(method) {
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return { decision: 'decline' };
  if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
  if (method === 'applyPatchApproval' || method === 'execCommandApproval') return { decision: 'abort' };
  if (method === 'item/tool/requestUserInput') return { answers: {} };
  return undefined;
}

function contextUsageOf(tokenUsage) {
  // 'total' accumulates every inference, including repeated input. 'last'
  // also carries the CLI's new context size after native compaction.
  const used = tokenUsage?.last?.totalTokens;
  if (!Number.isSafeInteger(used) || used < 0) return undefined;
  const capacity = tokenUsage.modelContextWindow;
  return { used, capacity: Number.isSafeInteger(capacity) && capacity > 0 ? capacity : null };
}

const modelKey = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';
const sessionLimits=value=>mergeModelLimits(value,value?.limits,value?.thread,value?.thread?.limits);

function effortOptions(model) {
  const all=model.supportedReasoningEfforts ?? [];
  if(!Array.isArray(all) || all.length>128) return {efforts:[],available:false};
  const allowed=new Set(),limits=new Map();
  for(const entry of all) {
    const id=typeof entry==='string'?entry:entry?.reasoningEffort;
    if(typeof id!=='string' || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(id)) return {efforts:[],available:false};
    allowed.add(id);
    const limit=mergeModelLimits(limits.get(id),entry,entry?.limits,entry?.hidden?{available:false}:null);
    if(Object.keys(limit).length) limits.set(id,limit);
  }
  return {efforts:[...allowed],...(limits.size?{effortLimits:Object.fromEntries(limits)}:{})};
}

async function listCodexModels({ binary, project, signal, profile }) {
  return defaultPool.withShared(codexSharedSpec(binary, project, signal), async rpc => {
    const rows = [], aliases = new Map(), cursors = new Set();
    let cursor, limits={};
    do {
      signal?.throwIfAborted();
      const page = await rpc.request('model/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(page.data)) throw new Error('Codex 未返回有效的模型目录。');
      limits=mergeModelLimits(limits,page,page.limits);
      for (const option of page.data) {
        const id = option?.model || option?.id;
        const names = new Set([modelKey(id), modelKey(option?.id)].filter(Boolean));
        if (!names.size) continue;
        // Register hidden aliases too. Neither a later page nor the default
        // returned by thread/start may strip a name's original restrictions.
        const row = { id, option, excluded: Boolean(option.hidden) || !modelKey(id) || id.length > 120 ||
          id !== id.trim() || /[\x00-\x1f\x7f]/.test(id) };
        rows.push(row);
        for (const key of names) {
          const other = aliases.get(key);
          if (other) { other.excluded = true; row.excluded = true; }
          else aliases.set(key, row);
        }
      }
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error('Codex 模型目录返回了重复的分页标记。');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const visible = rows.filter(row => !row.excluded);
    if (!visible.length) throw new Error('Codex 当前账户未返回可确认的可选模型。');
    // An ephemeral thread resolves the effective project defaults without
    // exposing the user's global config or sending a turn to a model.
    const options = { cwd: project, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true };
    const thread = await rpc.request('thread/start', options);
    const recommended = visible.filter(row => row.option.isDefault === true);
    const resolved = thread.model ? aliases.get(modelKey(thread.model)) : recommended.length === 1 ? recommended[0] : null;
    const selected = resolved && !resolved.excluded ? resolved : null;
    const defaultModel = selected?.id || '';
    const defaultEffort = selected ? thread.reasoningEffort || selected.option.defaultReasoningEffort || '' : '';
    const models = visible.map(row => {
      const {id, option} = row;
      const entry = { id, label: option.displayName || id,
        ...mergeModelLimits(option,option.limits,row===selected?sessionLimits(thread):null),...effortOptions(option) };
      if (option.defaultReasoningEffort) entry.defaultEffort = option.defaultReasoningEffort;
      return entry;
    });
    const catalog = { provider: 'codex', defaultModel, defaultEffort, models, ...limits };
    if (profile) {
      const probed = profile.model || profile.effort
        ? await rpc.request('thread/start', { ...sessionOptions({ ...profile, access: 'read' }, project), ephemeral: true })
        : thread;
      catalog.resolvedProfile = { model: probed.model, effort: probed.reasoningEffort,...sessionLimits(probed) };
    }
    return catalog;
  });
}

function workspaceRoutingError(error) {
  return /^workspace routing discovery failed(?:\s*$|\s*[:—])/i.test(error.message);
}

function reportedSandboxFailure(text) {
  const unableToDeliver = /^(?:(?:因此|所以|导致)\s*)?(?:(?:本轮|本次|我)\s*)?(?:未能|无法|不能)\s*(?:交付|完成\s*(?:(?:本轮|本次|当前|该)\s*)?(?:任务|交付|请求|(?:代码)?修改(?:和|及)测试))|^(?:(?:so|as a result)\s*,?\s+)?(?:(?:I|we)\s+)?(?:could not|couldn't|cannot|can't|was unable to|were unable to)\s+(?:deliver\b|complete\s+(?:(?:this|the|my)\s+)?(?:task|request|delivery)\b)/i;
  const currentFailure = /^(?:(?:(?:本轮|本次)\s*(?:执行|操作|命令)?|我)\s*(?:执行失败|执行受阻|失败|遇到了?|因|被)(?:\s*Windows 沙箱(?:故障|报错)?)?|(?:Codex 的 )?Windows 沙箱(?:未能|无法)执行项目操作|(?:this (?:turn|run)|the current (?:turn|run))\s+(?:failed(?: with)?|was blocked by|hit|encountered)|(?:I|we)\s+(?:hit|encountered))$/i;
  const directCause = /(?:原因(?:是)?|(?:是)?因为|由于|因|because(?: of)?|due to)(?:\s*(?:Windows 沙箱(?:报错|故障)?|a Windows sandbox error))?$/i;
  const startupFailure = /^(?:(?<outcome>.+?)\s*[，,]\s*)?(?:本轮|本次)?\s*本地执行环境启动失败\s*[，,]\s*(?:报错(?:为|是)?|错误(?:为|是)?)$/u;
  const historicalHeading = /^(?:上一轮|此前|旧|历史)[^，,：:]*?(?:回执|示例)(?:如下)?\s*[:：]$/u;
  const historicalAttribution = /^(?:以上|上述|前述|上面)(?:内容|描述|说法|结论)?\s*(?:是|为|系|来自|摘自|引用自|转述自)[^，,]*?(?:旧回执|历史回执|此前的回执|上一轮的回执)[^，,]*(?:[，,]\s*|$)/u;
  const diagnostic = new RegExp(windowsRuntimeError.source, `${windowsRuntimeError.flags}g`);
  const statements = text.split(/[。！？；.!?;\r\n]+/u).map(statement => statement.trim()).filter(Boolean);

  for (const [index, statement] of statements.entries()) {
    const previous = statements[index - 1] || '';
    const next = statements[index + 1] || '';
    const report = statement.replace(historicalAttribution, '');
    let precedingEnd = 0;
    for (const issue of report.matchAll(diagnostic)) {
      const before = report.slice(precedingEnd, issue.index).trim().replace(/[（(:：`]+$/u, '').trimEnd();
      precedingEnd = issue.index + issue[0].length;
      const after = report.slice(precedingEnd).replace(/^[\s`）)，,.:：]+/u, '');
      const outcome = before.replace(directCause, '').replace(/[\s，,]+$/u, '');
      const blockedBefore = directCause.test(before) && unableToDeliver.exec(outcome)?.[0] === outcome;
      const blockedAfter = (!before || currentFailure.test(before)) && unableToDeliver.test(after || next);
      const startup = startupFailure.exec(before);
      const inlineOutcome = startup?.groups.outcome;
      const startupOutcome = inlineOutcome || previous;
      const blockedAtStartup = startup && unableToDeliver.exec(startupOutcome)?.[0] === startupOutcome;
      if (!blockedBefore && !blockedAfter && !blockedAtStartup) continue;

      // Adjacent attribution can identify a blocker as part of a historical receipt.
      const heading = blockedAtStartup && !inlineOutcome ? statements[index - 2] || '' : previous;
      const conclusion = blockedAfter ? (after ? next : statements[index + 2] || '') : after || next;
      if (historicalHeading.test(heading.replace(/^\*\*\s*(.*?)\s*\*\*$/u, '$1')) || historicalAttribution.test(conclusion)) continue;
      return issue[0];
    }
  }
  return '';
}

const turnNotifications = new Set(['turn/started', 'turn/completed', 'error', 'model/rerouted', 'thread/tokenUsage/updated',
  'turn/diff/updated', 'item/started', 'item/completed', 'item/agentMessage/delta', 'item/commandExecution/outputDelta']);

// Check an entire receipt before publishing even its first item. A matching
// envelope does not make a nested result from a different turn trustworthy.
function inconsistentTurn(params, threadId, turnId) {
  const different = value => value != null && (value.threadId != null && value.threadId !== threadId ||
    value.thread?.id != null && value.thread.id !== threadId || value.turnId != null && value.turnId !== turnId);
  const {turn, item} = params;
  return different(params) || different(turn) || different(item) || turn?.id != null && turn.id !== turnId ||
    turn?.items != null && (!Array.isArray(turn.items) || turn.items.some(different));
}

async function runCodex({ binary, role, project, prompt, sessionId, signal, onUpdate, schema, onLifecycle, onSteerReady, beforePrompt, quotaHandoff, namedScope }) {
  const writable = role.access === 'write';
  const turnSandbox = writable
    ? { type: 'workspaceWrite', writableRoots: [project], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }
    : { type: 'readOnly', networkAccess: false };
  const completed = deferred();
  const messages = new Map();
  const files = new Set();
  const seenTools = new Set();
  const deniedApprovalTurns = new Set();
  const runtimeErrorsByItem = new Map();
  // thread/resume may replay an older turn on this same connection before
  // turn/start returns. Buffer only until that request names our own turn.
  const early = [];
  let earlySize = 0, overflow = false, otherCompletion = false;
  const unverifiedTurn = () => Object.assign(new Error('Codex 回执的任务编号无法核对，本轮未验证。请核对原任务后继续。'),
    {unverifiedTurn:true});
  let sandboxFailure = '', successfulTool = false;
  let threadId, turnId, model, effort, confirmedModel = '', confirmedEffort = '', contextUsage, diff = '', lastError = '', awaitingTurn = false;
  let turnFinished=false, sawReplyText=false, sawTurnError=false;
  // If the connection fails before turn/start is acknowledged, a same-thread
  // denial cannot safely be ruled out as belonging to this request.
  const approvalDenied = () => deniedApprovalTurns.has(undefined) ||
    (turnId ? deniedApprovalTurns.has(turnId) : deniedApprovalTurns.size > 0);

  function recordMessage(id, text, phase, delta) {
    // Empty terminal placeholders must not erase an earlier partial answer.
    // Use only the terminal text when judging a *successful* delivery.
    const prior = messages.get(id)?.partial;
    const partial = (delta ?? text).trim() || delta != null && prior ? text : prior;
    sawReplyText ||= Boolean(partial);
    messages.set(id, { text, phase, partial });
  }

  function recordItem(item) {
    if (item && ['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall'].includes(item.type) && !seenTools.has(item.id)) {
      seenTools.add(item.id);
      const rawParts = item.result?.content || item.contentItems;
      const resultText = Array.isArray(rawParts) ? rawParts.map(part => part?.text || '').join(' ') : '';
      const diagnostic = [item.aggregatedOutput, item.error?.message, resultText, runtimeErrorsByItem.get(item.id)].filter(Boolean).join(' ');
      const successful = item.status === 'completed' && (item.exitCode == null || item.exitCode === 0) && item.success !== false && !item.error && !item.result?.isError;
      if (!successful && windowsRuntimeError.test(diagnostic)) {
        sandboxFailure = diagnostic.match(windowsRuntimeError)[0];
        successfulTool = false;
      } else if (successful) successfulTool = true;
    }
    if (item?.type === 'agentMessage' && typeof item.text === 'string') {
      recordMessage(item.id, item.text, item.phase);
      if (item.text) onUpdate({ text: item.text });
    } else if (item?.type === 'fileChange' && item.status === 'completed') {
      for (const change of item.changes || []) {
        if (typeof change.path !== 'string') continue;
        const dest = path.resolve(project, change.path);
        if (within(project, dest)) files.add(path.relative(project, dest).split(path.sep).join('/'));
      }
      if (files.size) onUpdate({ files: [...files] });
    }
  }

  function onNotify(method, params) {
    if (!awaitingTurn || turnFinished || params.threadId !== threadId || !turnNotifications.has(method)) return;
    if (!turnId) {
      if (overflow) return;
      earlySize += JSON.stringify(params).length;
      if (early.length >= 4096 || earlySize > 32 * 1024 * 1024) { overflow = true; return; }
      early.push([method, params]);
      return;
    }
    const explicit = params.turnId, nested = params.turn?.id;
    const eventTurn = explicit ?? nested;
    if (eventTurn && eventTurn !== turnId && nested !== turnId) {
      if (method === 'turn/completed') otherCompletion = true;
      return;
    }
    const conflict = inconsistentTurn(params, threadId, turnId);
    if (!eventTurn || conflict) {
      if (conflict || method === 'turn/completed' || method === 'model/rerouted' || method === 'item/agentMessage/delta' ||
          params.item?.type === 'agentMessage') {
        turnFinished = true;
        completed.reject(unverifiedTurn());
      }
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      // Resuming a thread replays usage from the previous turn, sometimes
      // after turn/start has been requested but before its turn actually starts.
      if (!turnId || params.turnId !== turnId) return;
      const usage = contextUsageOf(params.tokenUsage);
      if (usage) { contextUsage = usage; onUpdate({ contextUsage }); }
      return;
    }
    if (method === 'model/rerouted' && typeof params.toModel === 'string' && params.toModel.trim()) {
      model = params.toModel.trim();
      effort = typeof params.reasoningEffort === 'string' ? params.reasoningEffort.trim() : '';
      confirmedModel = model;
      confirmedEffort = effort;
      onUpdate({ model, effort, confirmedModel, confirmedEffort: confirmedEffort || null,
        detail: `Codex 已将本次请求转交给 ${model}。` });
      return;
    }
    if (method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
      const part = messages.get(params.itemId) || { text: '' };
      const text = part.text + params.delta;
      recordMessage(params.itemId, text, part.phase, params.delta);
      onUpdate({ text });
    } else if (method === 'item/started' && params.item?.type === 'agentMessage') {
      if (typeof params.item.text === 'string' && params.item.text.trim()) recordItem(params.item);
      else if (!messages.has(params.item.id)) recordMessage(params.item.id, '', params.item.phase);
    } else if (method === 'item/started' && params.item?.type === 'commandExecution') {
      onUpdate({ detail: 'Codex 正在项目沙箱中运行命令。' });
    } else if (method === 'item/commandExecution/outputDelta' && windowsRuntimeError.test(params.delta || '')) {
      runtimeErrorsByItem.set(params.itemId, params.delta.match(windowsRuntimeError)[0]);
    } else if (method === 'item/completed') {
      recordItem(params.item);
    } else if (method === 'turn/diff/updated' && typeof params.diff === 'string') {
      diff = params.diff;
      onUpdate({ diff });
    } else if (method === 'error') {
      sawTurnError = true;
      lastError = printable(params.error?.message);
      if (windowsRuntimeError.test(lastError)) { sandboxFailure = lastError.match(windowsRuntimeError)[0]; successfulTool = false; }
      if (lastError) onUpdate({ detail: lastError });
    } else if (method === 'turn/completed') {
      turnFinished=true;
      const current = params.turn;
      if (Array.isArray(current?.items)) for (const item of current.items) {
        // A failed terminal snapshot can contain an empty placeholder for an
        // answer that had already started streaming. Keep the available text.
        if (current.status !== 'completed' && item?.type === 'agentMessage' &&
            (typeof item.text !== 'string' || !item.text.trim())) continue;
        recordItem(item);
      }
      if (current?.status !== 'completed') {
        const error = new Error(printable(current?.error?.message) || lastError || `Codex 任务${current?.status === 'interrupted' ? '被中止' : '执行失败'}。`);
        completed.reject(current?.status==='failed' && !sawReplyText && !approvalDenied() && workspaceRoutingError(error)
          ? new CodexWorkspaceRoutingError(error.message) : error);
        return;
      }
      const ordered = [...messages.values()].filter(entry => entry.text.trim());
      const answer = ordered.filter(entry => entry.phase === 'final_answer').at(-1) || ordered.filter(entry => !entry.phase).at(-1);
      const executionIssue = !successfulTool && !files.size ? sandboxFailure : '';
      const issue = executionIssue || (answer && reportedSandboxFailure(answer.text));
      if (issue) completed.reject(new Error(`Codex 的 Windows 沙箱未能执行项目操作（${issue}）。请重试该步骤。`));
      else if (!answer) completed.reject(new Error('Codex 已结束，但未返回最终答复。'));
      else completed.resolve({ text: answer.text, sessionId: threadId, model, effort,
        confirmedModel: confirmedModel || null, confirmedEffort: confirmedEffort || null,
        files: [...files], diff,
        ...(contextUsage ? { contextUsage } : {}) });
    }
  }

  const leased = await defaultPool.acquireExclusive(codexExclusiveSpec(binary, project, signal, {
    onNotify, onLifecycle,
    onRequest(method, params) {
      const response = declineApproval(method);
      const requestThread = params.threadId ?? params.conversationId;
      if (awaitingTurn && !turnFinished && (!requestThread || requestThread === threadId) &&
          (response?.decision === 'decline' || response?.decision === 'abort' || response?.permissions)) {
        deniedApprovalTurns.add(params.turnId || undefined);
      }
      return response;
    },
    onCancel(client) { if (threadId && turnId) client.request('turn/interrupt', { threadId, turnId }, 3000).catch(() => {}); },
  }));
  const rpc = leased.rpc;

  let deadline, closeProfileProbe, healthy = false;
  try {
    const selection = quotaHandoff?.selection;
    const usesCliDefaults = selection && (!selection.model || !selection.effort);
    if (usesCliDefaults) await verifyHandoffProfile(rpc, quotaHandoff, role, project);
    const options = sessionOptions(role, project);
    let requestedSession = sessionId;
    let thread;
    if (requestedSession) {
      try {
        thread = await rpc.request('thread/resume', { ...options, threadId: requestedSession });
      } catch (error) {
        // A disconnected reader can leave the old session unavailable. This
        // step already carries the original task and its upstream deliveries.
        if (writable || !/already has an active writer|thread (?:not found|.* does not exist)|no rollout found/i.test(error.message)) throw error;
        requestedSession = undefined;
        onUpdate({ detail: '原会话不可用，正在用新的只读会话接收已有交付。' });
      }
    }
    if (!thread) thread = await rpc.request('thread/start', options);
    threadId = thread.thread?.id;
    model = thread.model;
    effort = thread.reasoningEffort || '';
    verifySession(thread, role, project, requestedSession);
    confirmedModel = typeof thread.model === 'string' ? thread.model.trim() : '';
    confirmedEffort = typeof thread.reasoningEffort === 'string' ? thread.reasoningEffort.trim() : '';
    onUpdate({ sessionId: threadId, model, effort, confirmedModel: confirmedModel || null,
      confirmedEffort: confirmedEffort || null, detail: 'Codex 已连接。' });
    if(namedScope) {
      const shell=path.join(process.env.SystemRoot || 'C:\\Windows','System32','cmd.exe');
      const probe=await rpc.request('command/exec',{
        cwd:project,command:[shell,'/d','/c','echo agentdeck-scoped-runtime'],
        sandboxPolicy:turnSandbox,
      },12000);
      if(probe?.exitCode!==0 || probe.stdout?.trim()!=='agentdeck-scoped-runtime') {
        throw new Error('Codex 未能在具名草稿的沙箱内启动命令。'+printable(probe?.stderr || '').slice(0,400));
      }
      signal?.throwIfAborted();
      onUpdate({namedRuntimeStarted:true});
    }
    if (quotaHandoff) {
      await quotaHandoff.verifyFiles();
      if (usesCliDefaults) {
        quotaHandoff.assertCurrent();
        // Compare the freshest CLI defaults with the reserved model and effort.
        // Once validated, this attempt uses the explicit snapshot even if the
        // global defaults change during the remaining file checks.
        const probe = openCodex(binary, project, signal);
        try {
          await initializeCodex(probe);
          await verifyHandoffProfile(probe, quotaHandoff, role, project);
        } finally {
          closeProfileProbe = probe.close();
        }
        await quotaHandoff.verifyFiles();
      }
      // Recheck mutable project state synchronously before submitting the turn.
      quotaHandoff.assertCurrent();
      signal?.throwIfAborted();
    }
    const limits=sessionLimits(thread);
    beforePrompt?.({sessionId:threadId,model,effort,...(limits.paid ? {paid:true} : {}),...(Object.keys(limits).length?{limits}:{})});
    awaitingTurn = true;
    const turn = await rpc.request('turn/start', {
      threadId, input: [{ type: 'text', text: prompt }], cwd: project, sandboxPolicy: turnSandbox, approvalPolicy: 'never',
      ...(role.model ? { model: role.model } : {}), ...(role.effort ? { effort: role.effort } : {}), ...(schema ? { outputSchema: schema } : {}),
    }, 90_000);
    if (overflow || typeof turn?.turn?.id !== 'string' || !turn.turn.id.trim() ||
        inconsistentTurn(turn, threadId, turn.turn.id)) throw unverifiedTurn();
    turnId = turn.turn.id;
    for (const [method, params] of early) onNotify(method, params);
    early.length = 0;
    if(!turnFinished && !signal?.aborted) onSteerReady?.(async text=>{
      if(turnFinished || signal?.aborted) throw new Error('当前 Codex 回合已结束。');
      const expectedTurnId=turnId;
      let result;
      try { result=await rpc.request('turn/steer',{threadId,expectedTurnId,input:[{type:'text',text}]},12000); }
      catch(error) {
        if(error.code===-32601) {onSteerReady?.(null);throw new Error('当前 Codex CLI 版本未提供即时补充。');}
        throw error;
      }
      if(result?.turnId!==expectedTurnId) throw new Error('Codex 未确认当前回合收到补充。');
    });
    deadline = setTimeout(() => {
      const message = '等待 Codex 完成超过 30 分钟。';
      if (otherCompletion) return completed.reject(unverifiedTurn());
      completed.reject(!signal?.aborted && !sawReplyText && !sawTurnError && !sandboxFailure && !approvalDenied()
        ? new LocalReplyTimeout(message) : new Error(message));
    }, 30 * 60_000);
    const outcome = await Promise.race([completed.promise, rpc.stopped]);
    healthy = true;
    return outcome;
  } catch (error) {
    if (approvalDenied()) error.observedPermissionDenial = true;
    if (!turnId && (overflow || early.some(([method]) => method !== 'thread/tokenUsage/updated')) ||
        !turnFinished && otherCompletion) error.unverifiedTurn = true;
    if (sawReplyText) {
      let partial = '';
      for (const {partial:text} of messages.values()) {
        if (!text) continue;
        const separator = partial ? '\n' : '';
        partial += separator + text.slice(0,160000 - partial.length - separator.length);
        if (partial.length === 160000) break;
      }
      error.sawReplyText = true;
      error.providerOutput = partial;
    }
    if (!signal?.aborted && !approvalDenied() && !error.unverifiedTurn && !sawReplyText && !turnId && !turnFinished && workspaceRoutingError(error)) {
      throw new CodexWorkspaceRoutingError(error.message);
    }
    throw error;
  } finally {
    awaitingTurn = false;
    onSteerReady?.(null);
    clearTimeout(deadline);
    if (threadId && !signal?.aborted) await rpc.request('thread/unsubscribe', {threadId}, 1500).catch(() => { healthy = false; });
    await Promise.all([leased.release(healthy && !signal?.aborted && !otherCompletion), closeProfileProbe]);
  }
}

// Open the specific stored thread only. Unlike an ordinary read-only job,
// context operations cannot substitute a new session when one is unavailable.
async function withExistingSession({ binary, project, sessionId, role, signal }, { replayUsage, timeoutMs, ...handlers }, perform) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('这个步骤尚无 Codex 会话。');
  const deadline = AbortSignal.timeout(timeoutMs);
  const bounded = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const rpc = openCodex(binary, project, bounded, { onRequest: declineApproval, ...handlers });
  let attached = false;
  try {
    await initializeCodex(rpc);
    // Check the existing project before resume, since resume accepts a new cwd.
    const { thread } = await rpc.request('thread/read', { threadId: sessionId, includeTurns: false });
    if (thread?.id !== sessionId || !thread.cwd || path.relative(project, thread.cwd)) throw new Error('Codex 会话与该步骤的工作目录不匹配。');
    if (thread.status?.type === 'active') throw new Error('这个 Codex 会话仍在执行，请稍后再试。');
    // Codex emits the persisted usage snapshot only when it hydrates history.
    const response = await rpc.request('thread/resume', { ...sessionOptions(role, project), threadId: sessionId, excludeTurns: !replayUsage });
    attached = response.thread?.id === sessionId;
    verifySession(response, role, project, sessionId);
    if (response.thread.status?.type === 'active') throw new Error('这个 Codex 会话仍在执行，请稍后再试。');
    return await perform(rpc);
  } catch (error) {
    if (deadline.aborted && !signal?.aborted) throw new Error('等待 Codex 处理上下文超时，请重新读取会话确认状态。');
    throw error;
  } finally {
    if (attached && !bounded.aborted) await rpc.request('thread/unsubscribe', { threadId: sessionId }, 1500).catch(() => {});
    await rpc.close();
  }
}

async function readCodexContext(options) {
  const received = deferred();
  let contextUsage;
  function onNotify(method, params) {
    if (method !== 'thread/tokenUsage/updated' || params.threadId !== options.sessionId) return;
    const usage = contextUsageOf(params.tokenUsage);
    if (usage) { contextUsage = usage; received.resolve(); }
  }
  // Reading usage should not change a historical session's model or effort.
  const readOptions = { ...options, role: { access: options.role.access } };
  return withExistingSession(readOptions, { onNotify, replayUsage: true, timeoutMs: 30_000 }, async rpc => {
    if (!contextUsage) {
      let timer;
      try {
        const empty = new Promise(resolve => { timer = setTimeout(resolve, 1800); });
        await Promise.race([received.promise, rpc.stopped, empty]);
      } finally { clearTimeout(timer); }
    }
    return { canCompact: true, ...(contextUsage ? { contextUsage } : {}) };
  });
}

async function compactCodex(options) {
  const { sessionId, onUpdate } = options;
  const completed = deferred();
  let listening = false, turnId, contextUsage, compacted = false;
  function onNotify(method, params) {
    if (!listening || params.threadId !== sessionId) return;
    const eventTurn = params.turnId || params.turn?.id;
    if (!eventTurn || (turnId && eventTurn !== turnId)) return;
    const compactionItem = params.item?.type === 'contextCompaction';
    const completedWithItem = method === 'turn/completed' && params.turn?.items?.some(item => item.type === 'contextCompaction');
    if (!turnId) {
      if (method === 'turn/started' || ((method === 'item/started' || method === 'item/completed') && compactionItem) ||
          method === 'thread/compacted' || completedWithItem) turnId = eventTurn;
      else return; // Ignore old usage replayed by thread/resume.
    }
    if (method === 'thread/tokenUsage/updated') {
      const usage = contextUsageOf(params.tokenUsage);
      if (usage) contextUsage = usage;
    } else if ((method === 'item/completed' && compactionItem) || method === 'thread/compacted') {
      compacted = true;
    } else if (method === 'error' && params.willRetry === false) {
      completed.reject(new Error(printable(params.error?.message) || 'Codex 压缩失败。'));
    } else if (method === 'turn/completed') {
      if (params.turn?.status !== 'completed') completed.reject(new Error(printable(params.turn?.error?.message) || 'Codex 压缩回合未完成。'));
      else if (!compacted && !completedWithItem) completed.reject(new Error('Codex 已结束回合，但没有确认完成上下文压缩。'));
      else completed.resolve();
    }
  }
  function onCancel(client) {
    if (turnId) client.request('turn/interrupt', { threadId: sessionId, turnId }, 3000).catch(() => {});
  }
  return withExistingSession(options, { onNotify, onCancel, timeoutMs: 180_000 }, async rpc => {
    options.beforeCompact?.();
    listening = true;
    await rpc.request('thread/compact/start', { threadId: sessionId });
    await Promise.race([completed.promise, rpc.stopped]);
    if (contextUsage) onUpdate?.({ contextUsage });
    return contextUsage ? { contextUsage } : {};
  }).catch(error => {
    if (listening) error.contextUncertain = true;
    throw error;
  });
}

module.exports = { runCodex, listCodexModels, readCodexContext, compactCodex, readCodexRateLimits, checkCodexQuota };
