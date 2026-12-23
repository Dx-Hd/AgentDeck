'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { openRpc, deferred, LocalReplyTimeout, LocalSessionResumeTimeout } = require('./rpc.cjs');
const { defaultPool } = require('./rpc-pool.cjs');
const { antigravityEmpty, AntigravityEmptyAfterDenial } = require('./provider-errors.cjs');
const { within } = require('./workspace.cjs');
const { catalogue, selectModel, stateOf, confirmedStateOf, selectedLimits } = require('./acp-models.cjs');
const { mergeModelLimits } = require('./model-limits.cjs');
const fileCommit = require('./antigravity-file-commit.cjs');
const { renameWithRetry } = require('./fs-atomic.cjs');
const { version } = require('../../package.json');

function antigravityQuotaFailure(text) {
  if(typeof text!=='string') return '';
  const trimmed=text.trim();
  const quotaMatch=/^⚠[\uFE0E\uFE0F]?\s*Third-party quota reached\.\s*Please switch to Gemini models or upgrade your subscription to increase your limits\.(?:\s*Resets in\s+(\d+[wdhms](?:\s*\d+[wdhms]){0,4})\.?)?$/iu.exec(trimmed);
  if(quotaMatch) {
    const reset=quotaMatch[1]?.replace(/\s+/g,'');
    return reset
      ? `Antigravity 第三方模型额度已达上限（Third-party quota reached）。请切换至 Gemini 模型或升级订阅以提高额度，预计 ${reset} 后恢复。`
      : 'Antigravity 第三方模型额度已达上限（Third-party quota reached）。请切换至 Gemini 模型或升级订阅以提高额度。';
  }
  const individualQuota=/^⚠[\uFE0E\uFE0F]?\s*Individual quota reached\.\s*Please upgrade your subscription to increase your limits\.(?:\s*Resets in\s+(\d+[wdhms](?:\s*\d+[wdhms]){0,4})\.?)?$/iu.exec(trimmed);
  if(individualQuota) {
    const reset=individualQuota[1]?.replace(/\s+/g,'');
    return reset
      ? `Antigravity 个人额度已达上限（Individual quota reached），服务预计 ${reset} 后恢复。`
      : 'Antigravity 个人额度已达上限（Individual quota reached）。';
  }
  return '';
}

// Some ACP end_turn replies contain only the CLI's service warning, with no model output.
function antigravityFailure(text) {
  if(typeof text!=='string') return '';
  const trimmed=text.trim();
  if(/^⚠[\uFE0E\uFE0F]?\s*Verification Required[.!]?$/iu.test(trimmed)) {
    return 'Antigravity 要求完成账号验证（Verification Required）。';
  }
  const quota=antigravityQuotaFailure(trimmed);
  if(quota) return quota;
  const match=/^⚠\uFE0F?\s*([A-Z][A-Z0-9_]{2,48})\s*\(code\s+([45]\d\d)\)\s*:\s*([^\r\n]{1,1400})$/u.exec(trimmed);
  if(!match) return '';
  const message=/user location is not supported/i.test(match[3])?'服务端拒绝了本次请求的地区资格。':match[3];
  return 'Antigravity 服务返回 '+match[2]+'（'+match[1]+'）。'+message;
}

const profileWrites = new Map();

// --cli_dir_name is a subdirectory of the official CLI's data directory, not an
// absolute path. Each role policy is isolated from the user's normal settings.
async function installProfile(writable,account) {
  const name = `agentdeck-${writable ? 'write' : 'read'}-v1`;
  const directory = path.join(account?.gemini||path.join(os.homedir(),'.gemini'),'antigravity-cli',name);
  const destination = path.join(directory, 'settings.json');
  const key = process.platform === 'win32' ? destination.toLowerCase() : destination;
  const previous = profileWrites.get(key) || Promise.resolve();
  const task = previous.catch(() => {}).then(async () => {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const denied = ['command(*)', 'unsandboxed(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'];
    if (!writable) denied.push('write_file(*)');
    const settings = JSON.stringify({
      agentMode: writable ? '' : 'plan', allowNonWorkspaceAccess: false,
      permissions: { deny: denied, ask: writable ? ['write_file(*)'] : [] },
    }, null, 2) + '\n';
    if (await fs.readFile(destination, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; }) === settings) return name;
    const tmp = path.join(directory, `settings-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, settings, { flag: 'wx', mode: 0o600 });
      await renameWithRetry(tmp, destination);
    } finally { await fs.rm(tmp, { force: true }); }
    return name;
  });
  profileWrites.set(key, task);
  return task.finally(() => {
    if (profileWrites.get(key) === task) profileWrites.delete(key);
  });
}

function fileAccessDenied(message) {
  return Object.assign(new Error(message), { code: 'EACCES' });
}

class WorkspacePathDenied extends Error {
  code = 'EACCES';
}

function resolveRequestedFile(root, filename) {
  // Antigravity can report the pathname of a Windows file URL alongside a
  // native or project-relative path. Keep the ordinary file checks below.
  const local = process.platform === 'win32' && /^\/[a-z]:\//i.test(filename) ? filename.slice(1) : filename;
  return path.resolve(root, local);
}

async function safeFile(root, filename, writing) {
  if (typeof filename !== 'string' || !filename || /[\0\r\n]/.test(filename)) throw new Error('文件请求缺少有效路径。');
  const resolved = resolveRequestedFile(root, filename);
  const relative = path.relative(root, resolved);
  if (!relative || !within(root, resolved)) throw new WorkspacePathDenied('文件位于项目目录以外。');
  if (process.platform === 'win32' && (relative.includes(':') || relative.split(/[\\/]/).some(part => /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) {
    throw new WorkspacePathDenied('文件不是常规 Windows 路径。');
  }
  // Check every existing component. Neither a junction outside the project nor
  // a dangling symlink may be used to redirect a later write.
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) { if (error.code === 'ENOENT' && writing) break; throw error; }
    if (stat.isSymbolicLink() || !within(root, await fs.realpath(current))) throw new WorkspacePathDenied('项目中的链接不能用于此文件请求。');
  }
  return resolved;
}

async function fileVersionKey(file) {
  if (process.platform !== 'win32') return file;
  try {
    return await fs.realpath(file);
  } catch (error) {
    if (error.code === 'ENOENT') return file;
    throw error;
  }
}

const WRITE_KINDS = new Set(['edit', 'move', 'delete']);
function toolPaths(call = {}) {
  const paths = new Set();
  const add = value => { if (typeof value === 'string' && value) paths.add(value); };
  for (const item of Array.isArray(call.locations) ? call.locations : []) add(item?.path);
  for (const item of Array.isArray(call.content) ? call.content : []) if (item?.type === 'diff') add(item.path);
  for (const [key, value] of Object.entries(call.rawInput || {})) {
    if (/^(?:path|file|filename|targetfile|filepath|source|destination|sourceFilePath|destinationFilePath|oldPath|newPath)$/i.test(key)) add(value);
  }
  return [...paths];
}

function openAntigravity(binary, project, profile, signal, account, handlers = {}) {
  return openRpc({ binary, env:account?.env, args: ['acp', ...(account?.args||[]), '--sandbox', '--include-default-customizations=false', '--cli_dir_name', profile],
    cwd: project, version: true, signal, ...handlers });
}

async function initializeAntigravity(rpc, fileAccess) {
  const hello = await rpc.request('initialize', {
    protocolVersion: 1, clientInfo: { name: 'AgentDeck', version },
    clientCapabilities: { fs: { readTextFile: fileAccess, writeTextFile: fileAccess }, terminal: false },
  });
  if (hello.protocolVersion !== 1) throw new Error('此 Antigravity CLI 不支持 ACP 协议版本 1。');
  return hello;
}

// ACP usage_update describes the contents of the context window. Prompt
// responses also contain token accounting, which measures a different thing.
function contextPatch(update, allowZero) {
  if (update?.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)) {
    return { canCompact: update.availableCommands.some(command => command?.name === 'compact') };
  }
  if (update?.sessionUpdate !== 'usage_update' || !Number.isSafeInteger(update.used) ||
      update.used < 0 || (!allowZero && update.used === 0)) return;
  const capacity = Number.isSafeInteger(update.size) && update.size > 0 ? update.size : null;
  return { contextUsage: { used: update.used, capacity } };
}

function resumeMethod(capabilities, replay) {
  const methods = capabilities?.sessionCapabilities;
  const load = methods?.load || capabilities?.loadSession;
  if (replay && load) return 'session/load';
  if (methods?.resume) return 'session/resume';
  if (load) return 'session/load';
  throw new Error('此 Antigravity CLI 不支持恢复会话。');
}

function setModeTarget(writable) {
  return writable ? 'default' : 'plan';
}

async function setRoleMode(rpc, session, sessionId, writable) {
  const wanted = setModeTarget(writable);
  if (!session.modes?.availableModes?.some(mode => mode.id === wanted)) throw new Error('Antigravity 未提供职位需要的权限模式。');
  if (session.modes.currentModeId !== wanted) return rpc.request('session/set_mode', { sessionId, modeId: wanted });
}

// ACP configOptions in session responses, set_config_option responses, and
// config_option_update notifications are full snapshots; omitted fields are
// not clears, while explicit arrays (including []) replace prior state.
function createConfigObserver(expectedSessionId) {
  let seqCounter = 0;
  let activeSessionId = '';
  let sessionResponseSeq = 0;
  let latestSeq = 0;
  let latestConfigOptions;
  let hasConfig = false;
  let latestFromNotification = false;
  let limits={};
  const early = new Map();

  function observeNotification(sessionId, update) {
    if (typeof sessionId !== 'string' || !sessionId) return false;
    if (update?.sessionUpdate !== 'config_option_update' || !Array.isArray(update.configOptions)) return false;
    const seq = ++seqCounter;
    if (!activeSessionId) {
      if ((!expectedSessionId || sessionId === expectedSessionId) && (early.has(sessionId) || early.size < 8)) {
        early.set(sessionId, {seq,configOptions:update.configOptions,limits:mergeModelLimits(early.get(sessionId)?.limits,update)});
      }
      return false;
    }
    if (sessionId !== activeSessionId) return false;
    limits=mergeModelLimits(limits,update);
    latestSeq = seq;
    latestConfigOptions = update.configOptions;
    hasConfig = true;
    latestFromNotification = true;
    return true;
  }

  function beginSessionRequest() {
    return ++seqCounter;
  }

  function acceptSessionResponse(sessionId, responseConfigOptions, responseSeq) {
    activeSessionId = sessionId;
    const effectiveResponseSeq = responseSeq || ++seqCounter;
    sessionResponseSeq = effectiveResponseSeq;
    const earlyEntry = early.get(sessionId);
    if(earlyEntry) limits=mergeModelLimits(limits,earlyEntry.limits);
    early.clear();
    const hasResponseConfig = Array.isArray(responseConfigOptions);
    if (earlyEntry && (!hasResponseConfig || earlyEntry.seq > effectiveResponseSeq)) {
      latestSeq = earlyEntry.seq;
      latestConfigOptions = earlyEntry.configOptions;
      hasConfig = true;
      latestFromNotification = true;
      return { source: 'notification', configOptions: latestConfigOptions };
    }
    if (hasResponseConfig) {
      latestSeq = effectiveResponseSeq;
      latestConfigOptions = responseConfigOptions;
      hasConfig = true;
      latestFromNotification = false;
      return { source: 'response', configOptions: latestConfigOptions };
    }
    return { source: 'none', configOptions: undefined };
  }

  function nextResponseToken() {
    const responseSeq = ++seqCounter;
    return configOptions => {
      if (responseSeq < latestSeq) return false;
      latestSeq = responseSeq;
      if (Array.isArray(configOptions)) {
        latestConfigOptions = configOptions;
        hasConfig = true;
        latestFromNotification = false;
      }
      return true;
    };
  }

  function applyToSession(session) {
    if (!hasConfig) return session;
    const next = { ...session, ...mergeModelLimits(session,limits),configOptions: latestConfigOptions };
    if (latestFromNotification && latestSeq > sessionResponseSeq && next.models) delete next.models;
    return next;
  }

  return {
    observeNotification,
    beginSessionRequest,
    acceptSessionResponse,
    nextResponseToken,
    applyToSession,
    get latestSeq() { return latestSeq; },
    get hasConfig() { return hasConfig; },
  };
}

function metadataObserver() {
  const values = {}, commands = deferred(), usage = deferred();
  return { values, commands: commands.promise, usage: usage.promise, observe(update) {
    const patch = contextPatch(update, false);
    if (!patch) return;
    Object.assign(values, patch);
    if (patch.contextUsage) usage.resolve();
    else commands.resolve();
  }};
}

async function waitForMetadata(promise, rpc) {
  // Announcements often follow the response. Older CLIs may never send them.
  let timer;
  try {
    await Promise.race([promise, rpc.stopped, new Promise(resolve => { timer = setTimeout(resolve, 2200); })]);
  } finally { clearTimeout(timer); }
}

async function existingContext({ agyProfile,binary, role, project, sessionId, signal, onUpdate, beforeCompact }, compact) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('请先选择已有的 Antigravity 会话。');
  const writable = role.access === 'write';
  await agyProfile?.validate?.(binary);
  const profile = await installProfile(writable,agyProfile);
  const params = { cwd: project, mcpServers: [], sessionId };
  let observer = metadataObserver(), commandActive = false, commandMessage = '';
  const configObserver = compact ? createConfigObserver(sessionId) : null;
  const rpc = openAntigravity(binary, project, profile, signal, agyProfile, {
    onRequest(method) {
      if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
    },
    onNotify(method, message) {
      if (method !== 'session/update' || message.sessionId !== sessionId) return;
      const update = message.update;
      observer.observe(update);
      configObserver?.observeNotification(message.sessionId, update);
      if (commandActive && update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        commandMessage = (commandMessage + update.content.text).slice(0, 3000);
      }
    },
    onCancel(client) { if (commandActive) client.notify('session/cancel', { sessionId }); },
  });
  try {
    const hello = await initializeAntigravity(rpc, false);
    const method = resumeMethod(hello.agentCapabilities, !compact);
    let sessionResponseSeq = 0;
    let session = await rpc.request(method, params, undefined, undefined, compact ? () => {
      sessionResponseSeq = configObserver.beginSessionRequest();
    } : undefined);
    if (session.sessionId && session.sessionId !== sessionId) throw new Error('Antigravity 返回了另一条会话。');
    if (!compact) {
      const observations = method === 'session/load' ? [observer.commands, observer.usage] : [observer.commands];
      await waitForMetadata(Promise.all(observations), rpc);
      return observer.values;
    }

    configObserver.acceptSessionResponse(sessionId, session.configOptions, sessionResponseSeq);
    session = configObserver.applyToSession({ ...session, sessionId });
    await setRoleMode(rpc, session, sessionId, writable);
    session = configObserver.applyToSession(session);
    await selectModel(rpc, session, role.model, role.effort);
    await waitForMetadata(observer.commands, rpc);
    if (observer.values.canCompact !== true) {
      if (observer.values.canCompact === false) onUpdate?.({ canCompact: false });
      throw new Error('这个 Antigravity 会话没有提供原生压缩命令。');
    }
    beforeCompact?.();
    commandActive = true;
    const result = await rpc.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: '/compact' }] }, 120_000);
    commandActive = false;
    const warning = antigravityFailure(commandMessage);
    if (warning) throw new Error(warning);
    if (result.stopReason !== 'end_turn') throw new Error('Antigravity 未完成压缩，结束原因为 ' + (result.stopReason || '未知') + '。');

    // During /compact, usage may still describe its summarization turn. Load
    // the same session again and use only the window occupancy it now reports.
    if (resumeMethod(hello.agentCapabilities, true) !== 'session/load' || signal?.aborted) return {};
    observer = metadataObserver();
    try {
      const loaded = await rpc.request('session/load', params, 12_000);
      if (loaded.sessionId && loaded.sessionId !== sessionId) return {};
      await waitForMetadata(observer.usage, rpc);
      return observer.values.contextUsage ? { contextUsage: observer.values.contextUsage } : {};
    } catch { return {}; } // The command already finished; a missing measurement is unknown.
  } catch (error) {
    if (commandActive) error.contextUncertain = true;
    throw error;
  } finally { await rpc.close(); }
}

function readAntigravityContext(options) { return existingContext(options, false); }
function compactAntigravity(options) { return existingContext(options, true); }

async function listAntigravityModels({ agyProfile,binary, project, signal }) {
  await agyProfile?.validate?.(binary);
  const profile = await installProfile(false,agyProfile);
  const configObserver = createConfigObserver();
  const leased = await defaultPool.acquireExclusive({
    key: JSON.stringify(['antigravity', 'models', binary, profile, agyProfile?.gemini || '']),
    provider: 'antigravity',
    poolable: true,
    openFn: openRpc,
    open: () => ({
      binary, env: agyProfile?.env,
      args: ['acp', ...(agyProfile?.args || []), '--sandbox', '--include-default-customizations=false', '--cli_dir_name', profile],
      cwd: project, version: true,
    }),
    initialize: rpc => initializeAntigravity(rpc, false),
    handlers: {
      signal,
      onNotify(method, params) {
        if (method !== 'session/update' || !params.sessionId) return;
        configObserver.observeNotification(params.sessionId, params.update || {});
      },
    },
  });
  const rpc = leased.rpc;
  const hello = leased.init;
  let session, canClose = Boolean(hello.agentCapabilities?.sessionCapabilities?.close), healthy = false;
  try {
    let sessionResponseSeq = 0;
    session = await rpc.request('session/new', { cwd: project, mcpServers: [] }, undefined, undefined, () => {
      sessionResponseSeq = configObserver.beginSessionRequest();
    });
    if (!session.sessionId) throw new Error('Antigravity 未建立模型列表查询会话。');
    configObserver.acceptSessionResponse(session.sessionId, session.configOptions, sessionResponseSeq);
    session = configObserver.applyToSession(session);
    const result = await catalogue(rpc, session, configObserver);
    healthy = true;
    return result;
  } finally {
    if (canClose && session?.sessionId && !signal?.aborted) await rpc.request('session/close', { sessionId: session.sessionId }, 1500).catch(() => { healthy = false; });
    await leased.release(healthy && !signal?.aborted);
  }
}

async function runAntigravity({ agyProfile,binary, role, project, prompt, sessionId, signal, onUpdate, schema, onLifecycle, beforePrompt, persistFileReceipts }) {
  const writable = role.access === 'write';
  await agyProfile?.validate?.(binary);
  const profile = await installProfile(writable,agyProfile);
  const calls = new Map();
  const anonymousCalls = new Map();
  const fileVersions = new Map();
  const approvedEditCalls = new Map();
  const writeReceipts = new Map();
  const context = {}, earlyContext = new Map();
  const configObserver = createConfigObserver(sessionId);
  let activeSession, model, effort, confirmedModel = '', confirmedEffort = '', promptStarted = false, streaming = false, text = '';
  let deniedDuringPrompt = false, suppressReplyTimeoutRecovery = false, commitWriteConflict = false;
  const denialReasons = new Set();

  function observeDenial(duringPrompt, reason) {
    if (!duringPrompt || !streaming) return;
    deniedDuringPrompt = true;
    if (reason) denialReasons.add(reason);
  }

  function recordDenial(duringPrompt, reason) {
    suppressReplyTimeoutRecovery = true;
    observeDenial(duringPrompt, reason);
  }

  function observeToolCall(call, notified) {
    const id = typeof call.toolCallId === 'string' && call.toolCallId ? call.toolCallId : '';
    const kind = WRITE_KINDS.has(call.kind) ? call.kind : '';
    const hasDiff = Array.isArray(call.content) && call.content.some(item => item?.type === 'diff');
    const paths = toolPaths(call);
    for (const [key, value] of Object.entries(call.rawInput || {})) {
      if (/^(?:sourcePath|destinationPath|targetPath|from|to)$/i.test(key) && typeof value === 'string' && value) paths.push(value);
    }
    if (!id && (!notified || (!call.kind && !paths.length && !hasDiff))) return;
    const records = id ? calls : anonymousCalls;
    const key = id || JSON.stringify([call.kind, hasDiff, paths]);
    let record = records.get(key);
    if (!record) records.set(key, record = { toolCallId: id, kinds: new Set(), paths: new Set() });
    record.notified ||= notified;
    record.hasDiff ||= hasDiff;
    record.kindKnown ||= typeof call.kind === 'string' && Boolean(call.kind) && call.kind !== 'other';
    if (kind) record.kinds.add(kind);
    for (const filename of paths) {
      const absolute = resolveRequestedFile(project, filename);
      const relative = path.relative(project, absolute).split(path.sep).join('/');
      record.paths.add(relative && within(project, absolute) ? relative : filename);
    }
  }

  function fileReceipt() {
    // fs/write_text_file carries no toolCallId. Even a matching path cannot
    // tell us whether the agent performed another edit through its native tools.
    const reportedCalls = [...calls.values(), ...anonymousCalls.values()]
      .filter(call => call.notified && (call.kinds.size || call.hasDiff || (!call.kindKnown && call.paths.size)))
      .map(({ toolCallId, kinds, paths }) => ({ toolCallId, kinds: [...kinds], paths: [...paths] }));
    const unverifiedFileChanges = [
      ...uniqueWriteReceipts(),
      ...reportedCalls,
    ];
    return { files: [], ...(unverifiedFileChanges.length ? { unverifiedFileChanges } : {}) };
  }

  function uniqueWriteReceipts() {
    return [...new Map([...writeReceipts.values()].map(receipt => [JSON.stringify(receipt), receipt])).values()];
  }

  function recordWrite(file, outcome, operation) {
    const filename = path.relative(project, file).split(path.sep).join('/');
    if (outcome) {
      const receipt = { ...outcome, paths: [filename] };
      writeReceipts.set(operation || JSON.stringify(receipt), receipt);
    } else writeReceipts.delete(operation);
    if (!persistFileReceipts) return undefined;
    try { return persistFileReceipts(uniqueWriteReceipts()) === true; }
    catch { return false; }
  }

  async function onRequest(method, params) {
    if (params.sessionId !== activeSession || !activeSession) throw new Error('当前会话无权执行这项操作。');
    const duringPrompt = streaming;
    if (method === 'session/request_permission') {
      const call = params.toolCall || {};
      if (duringPrompt) observeToolCall(call, false);
      const options = params.options || [];
      const targets = toolPaths(call);
      const writing = WRITE_KINDS.has(call.kind);
      const supported = call.kind === 'read' || call.kind === 'search' || writing;
      const approved = new Map();
      let denialDetail, reason;
      if (writing && !writable) reason = 'read-only-write';
      else if (!supported && typeof call.kind === 'string' && call.kind && call.kind !== 'other') reason = 'unsupported-tool';
      let permitted = streaming && targets.length > 0 && supported && (!writing || writable);
      if (permitted) {
        try {
          for (const target of targets) {
            const file = await safeFile(project, target, writing);
            if (call.kind !== 'edit') continue;
            const { bytes, ...version } = await fileCommit.inspect(file);
            const key = await fileVersionKey(file);
            const observed = fileVersions.get(key);
            if (observed && !fileCommit.sameVersion(observed, version)) {
              const conflictReason = fileCommit.versionDifference(observed, version);
              recordWrite(file, {
                status: 'conflict',
                conflictStage: 'permission-check',
                ...(conflictReason ? { conflictReason } : {}),
              });
              throw fileCommit.conflict(conflictReason);
            }
            approved.set(key, version);
          }
          permitted = streaming && !signal?.aborted;
        }
        catch (error) {
          permitted = false;
          if (error.code === 'ACP_WRITE_CONFLICT') {
            denialDetail = error.message;
            reason = 'write-conflict';
          } else if (error instanceof WorkspacePathDenied) reason = 'workspace-path';
        }
      }
      const option = options.find(choice => choice.kind === (permitted ? 'allow_once' : 'reject_once'));
      if (permitted && option) {
        const callId = typeof call.toolCallId === 'string' && call.toolCallId ? call.toolCallId : '';
        const tracked = callId && approved.size ? (approvedEditCalls.get(callId) || new Map()) : null;
        for (const [key, version] of approved) {
          if (!fileVersions.has(key)) fileVersions.set(key, version);
          if (tracked) tracked.set(key, fileVersions.get(key));
        }
        if (tracked?.size) approvedEditCalls.set(callId, tracked);
      }
      if (!permitted || !option) {
        recordDenial(duringPrompt, permitted ? 'missing-allow-once' : reason);
        onUpdate({ detail: denialDetail || '已按职位权限拒绝 Antigravity 的工具请求。' });
      }
      return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
    }
    if (method === 'fs/read_text_file') {
      try {
        const file = await safeFile(project, params.path, false);
        const { bytes, ...version } = await fileCommit.inspect(file, { requireFile: true });
        const content = bytes.toString('utf8');
        if (content.includes('\0')) throw new Error('无法把二进制文件作为文本读取。');
        if (writable && duringPrompt && streaming) fileVersions.set(await fileVersionKey(file), version);
        if (!params.line && !params.limit) return { content };
        const start = Math.max(0, (params.line || 1) - 1);
        return { content: content.split('\n').slice(start, params.limit ? start + params.limit : undefined).join('\n') };
      } catch (error) {
        if (duringPrompt && (error.code === 'EACCES' || error.code === 'EPERM')) {
          recordDenial(duringPrompt, error instanceof WorkspacePathDenied ? 'workspace-path' : undefined);
        }
        throw error;
      }
    }
    if (method === 'fs/write_text_file') {
      if (!writable || !streaming) {
        recordDenial(duringPrompt, writable ? undefined : 'read-only-write');
        throw new Error('这个职位无权写入文件。');
      }
      if (typeof params.content !== 'string') throw new Error('无效的文件内容。');
      try {
        const file = await safeFile(project, params.path, true);
        const key = await fileVersionKey(file);
        const operation = Symbol();
        let recorded = false;
        try {
          const expected = fileVersions.get(key);
          if (!expected) throw fileAccessDenied('写入前需要读取目标文件或获准编辑该路径。');
          for (const [callId, pending] of approvedEditCalls) {
            if (pending.get(key) === expected) {
              pending.delete(key);
              if (!pending.size) approvedEditCalls.delete(callId);
            }
          }
          await fileCommit.commit(file, expected, Buffer.from(params.content), () => Boolean(signal?.aborted || !streaming), outcome => {
            recorded = Boolean(outcome);
            return recordWrite(file, outcome, operation);
          });
          // A subsequent edit needs an updated read or permission. An
          // unlocked post-commit read here could adopt somebody else's save.
          if (fileVersions.get(key) === expected) fileVersions.delete(key);
        } catch (error) {
          if (!recorded && error.code === 'ACP_WRITE_CONFLICT') {
            const conflictReason = typeof error.conflictReason === 'string' && error.conflictReason ? error.conflictReason : '';
            recordWrite(file, {
              status: 'conflict',
              conflictStage: 'commit-write',
              ...(conflictReason ? { conflictReason } : {}),
            });
          } else if (!recorded && error.code === 'EBUSY') {
            recordWrite(file, { status: 'conflict' });
          }
          throw error;
        }
      } catch (error) {
        if (duringPrompt && streaming && error.code === 'ACP_WRITE_CONFLICT') {
          commitWriteConflict = true;
        } else if (error.code === 'EACCES' || error.code === 'EPERM') {
          observeDenial(duringPrompt, error instanceof WorkspacePathDenied ? 'workspace-path' : undefined);
        }
        throw error;
      }
      return {};
    }
    return undefined;
  }

  function applySnapshotState(snapshot, emitUpdate) {
    const actual = stateOf(snapshot);
    const confirmed = confirmedStateOf(snapshot);
    confirmedModel = confirmed.model;
    confirmedEffort = confirmed.effort;
    const updatePatch = {
      confirmedModel: confirmedModel || null,
      confirmedEffort: confirmedEffort || null,
    };
    if (actual.model) {
      model = actual.model;
      effort = actual.effort;
      updatePatch.model = model;
      updatePatch.effort = effort;
    }
    if (emitUpdate) onUpdate(updatePatch);
  }

  function onNotify(method, params) {
    if (method !== 'session/update' || !params.sessionId) return;
    const update = params.update || {};
    const patch = contextPatch(update, !sessionId);
    // ACP permits metadata notifications before session/new finishes. Match
    // the advertised session ID once the server confirms which session opened.
    if (!activeSession) {
      if (patch && (!sessionId || params.sessionId === sessionId) && (earlyContext.has(params.sessionId) || earlyContext.size < 8)) {
        earlyContext.set(params.sessionId, Object.assign(earlyContext.get(params.sessionId) || {}, patch));
      }
      configObserver.observeNotification(params.sessionId, update);
      return;
    }
    if (params.sessionId !== activeSession) return;
    if (patch) {
      Object.assign(context, patch);
      if (streaming) onUpdate(patch);
    }
    if ((!promptStarted || streaming) && configObserver.observeNotification(params.sessionId, update)) {
      applySnapshotState(update, streaming);
      return;
    }
    const toolUpdate = update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update';
    if (promptStarted && toolUpdate) observeToolCall(update, true);
    if (streaming && toolUpdate && typeof update.toolCallId === 'string' && update.toolCallId) {
      const pending = approvedEditCalls.get(update.toolCallId);
      if (pending) {
        if (update.status === 'completed') {
          approvedEditCalls.delete(update.toolCallId);
          for (const [key, baseline] of pending) {
            if (fileVersions.get(key) === baseline) fileVersions.delete(key);
          }
        } else if (update.status === 'failed' || update.status === 'cancelled') {
          approvedEditCalls.delete(update.toolCallId);
        }
      }
    }
    if (!streaming) return;
    if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      text += update.content.text || '';
      onUpdate({ text });
    } else if (update.sessionUpdate === 'tool_call') {
      onUpdate({ detail: `Antigravity 正在使用${update.kind === 'read' || update.kind === 'search' ? '项目读取工具' : '工具'}。` });
    }
  }

  const leased = await defaultPool.acquireExclusive({
    key: JSON.stringify(['antigravity', 'exec', binary, profile, agyProfile?.gemini || '']),
    provider: 'antigravity',
    poolable: true,
    openFn: openRpc,
    open: () => ({
      binary, env: agyProfile?.env,
      args: ['acp', ...(agyProfile?.args || []), '--sandbox', '--include-default-customizations=false', '--cli_dir_name', profile],
      cwd: project, version: true,
    }),
    initialize: rpc => initializeAntigravity(rpc, true),
    handlers: {
      signal, onRequest, onNotify, onLifecycle,
      onCancel(client) { if (activeSession) client.notify('session/cancel', { sessionId: activeSession }); },
    },
  });
  const rpc = leased.rpc;
  const hello = leased.init || {};
  const canClose = Boolean(hello.agentCapabilities?.sessionCapabilities?.close);
  let response, promptError, healthy = false;
  try {
    const sessionParams = { cwd: project, mcpServers: [] };
    let session, sessionResponseSeq = 0;
    if (!sessionId) {
      session = await rpc.request('session/new', sessionParams, undefined, undefined, () => {
        sessionResponseSeq = configObserver.beginSessionRequest();
      });
    } else {
      const method = resumeMethod(hello.agentCapabilities, false);
      session = await rpc.request(method, { ...sessionParams, sessionId }, undefined,
        message => !signal?.aborted && !text.trim() ? new LocalSessionResumeTimeout(message) : undefined,
        () => { sessionResponseSeq = configObserver.beginSessionRequest(); });
    }
    activeSession = session.sessionId || sessionId;
    if (!activeSession || (sessionId && activeSession !== sessionId)) throw new Error('Antigravity 未返回所请求的会话。');
    Object.assign(context, earlyContext.get(activeSession));
    earlyContext.clear();
    const opened=session;
    configObserver.acceptSessionResponse(activeSession, session.configOptions, sessionResponseSeq);
    session = configObserver.applyToSession({ ...session, sessionId: activeSession });
    ({ model, effort } = stateOf(session));
    ({ model: confirmedModel, effort: confirmedEffort } = confirmedStateOf(session));
    const mode=await setRoleMode(rpc, session, activeSession, writable);
    session = configObserver.applyToSession({...session,...mergeModelLimits(session,mode)});
    const configured=session;

    const seqBeforeSelect = configObserver.latestSeq;
    session = await selectModel(rpc, session, role.model, role.effort, () => {
      // A notification in the same stdout chunk can arrive before the response's await resumes.
      const applyToken = configObserver.nextResponseToken();
      return updated => {
        if (!applyToken(updated.configOptions)) return;
        ({ model, effort } = stateOf(updated));
        ({ model: confirmedModel, effort: confirmedEffort } = confirmedStateOf({ configOptions: updated.configOptions }));
      };
    });
    if (configObserver.latestSeq === seqBeforeSelect) {
      ({ model, effort } = stateOf(session));
      ({ model: confirmedModel, effort: confirmedEffort } = confirmedStateOf(session));
    }
    onUpdate({ sessionId: activeSession, model, effort, confirmedModel: confirmedModel || null,
      confirmedEffort: confirmedEffort || null, detail: 'Antigravity 已连接。', ...context });
    // An ACP option, its parent or a late matching-session notification may
    // narrow the catalogue preview before the first token is ever submitted.
    const latest=configObserver.latestSeq===seqBeforeSelect?session:configObserver.applyToSession(session);
    const limits=mergeModelLimits(selectedLimits(opened,model,effort),selectedLimits(configured,model,effort),
      selectedLimits(session,model,effort),selectedLimits(latest,model,effort));
    beforePrompt?.({sessionId:activeSession,model,effort,...(limits.paid?{paid:true}:{}),
      ...(Object.keys(limits).length?{limits}:{})});
    signal?.throwIfAborted();
    promptStarted = streaming = true;
    const requestText = schema ? `${prompt}\n\n请只返回符合以下 JSON Schema 的 JSON 对象。\n${JSON.stringify(schema)}` : prompt;
    // The ready session is established above. ACP sends no separate prompt
    // acknowledgment, so require a successful local write of this request.
    const result = await rpc.request('session/prompt', { sessionId: activeSession, prompt: [{ type: 'text', text: requestText }] }, 30 * 60_000,
      (message, written) => written && !signal?.aborted && !text.trim()
        ? new LocalReplyTimeout(message) : undefined, () => { streaming = false; });
    if (result.stopReason !== 'end_turn') throw new Error(`Antigravity 提前结束，结束原因为 ${result.stopReason || '未知'}。`);
    if (!text.trim()) {
      if (deniedDuringPrompt || commitWriteConflict) {
        const reasons = [...denialReasons];
        if (commitWriteConflict) reasons.push('write-conflict');
        throw new AntigravityEmptyAfterDenial(activeSession,model,effort,reasons);
      }
      throw new Error(antigravityEmpty);
    }
    const failure=antigravityFailure(text);
    if(failure) throw Object.assign(new Error(failure),{providerOutput:text,observedPermissionDenial:deniedDuringPrompt});
    response = { text, sessionId: activeSession, model, effort,
      confirmedModel: confirmedModel || null, confirmedEffort: confirmedEffort || null, ...context };
    healthy = true;
  } catch (error) {
    promptError = error;
  } finally {
    streaming = false;
    if (canClose && activeSession && !signal?.aborted) {
      await rpc.request('session/close', { sessionId: activeSession }, 1500).catch(() => { healthy = false; });
    }
    try { await leased.release(healthy && !signal?.aborted && !promptError); } catch (error) { promptError ||= error; }
  }
  const receipt = fileReceipt();
  if (!promptError) return { ...response, ...receipt };
  // The existing reply-timeout policy includes setup denials. A pending read
  // can also be denied while close drains RPC handlers.
  if (promptError instanceof LocalReplyTimeout && suppressReplyTimeoutRecovery) promptError = new Error(promptError.message);
  throw Object.assign(promptError, receipt);
}

module.exports = { runAntigravity, listAntigravityModels, antigravityFailure, antigravityQuotaFailure, readAntigravityContext, compactAntigravity };
