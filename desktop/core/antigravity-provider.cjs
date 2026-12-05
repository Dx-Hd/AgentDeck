'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { openRpc, abortError, deferred, LocalReplyTimeout, LocalSessionResumeTimeout } = require('./rpc.cjs');
const { antigravityEmpty, AntigravityEmptyAfterDenial } = require('./provider-errors.cjs');
const { within } = require('./workspace.cjs');
const { catalogue, selectModel, stateOf } = require('./acp-models.cjs');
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

// --cli_dir_name is a subdirectory of the official CLI's data directory, not an
// absolute path. Each role policy is isolated from the user's normal settings.
async function installProfile(writable) {
  const name = `agentdeck-${writable ? 'write' : 'read'}-v1`;
  const directory = path.join(os.homedir(), '.gemini', 'antigravity-cli', name);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const denied = ['command(*)', 'unsandboxed(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'];
  if (!writable) denied.push('write_file(*)');
  const settings = JSON.stringify({
    agentMode: writable ? '' : 'plan', allowNonWorkspaceAccess: false,
    permissions: { deny: denied, ask: writable ? ['write_file(*)'] : [] },
  }, null, 2) + '\n';
  const destination = path.join(directory, 'settings.json');
  if (await fs.readFile(destination, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; }) === settings) return name;
  const tmp = path.join(directory, `settings-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(tmp, settings, { flag: 'wx', mode: 0o600 });
    await fs.rename(tmp, destination);
  } finally { await fs.rm(tmp, { force: true }); }
  return name;
}

function fileAccessDenied(message) {
  return Object.assign(new Error(message), { code: 'EACCES' });
}

async function safeFile(root, filename, writing) {
  if (typeof filename !== 'string' || !filename || /[\0\r\n]/.test(filename)) throw new Error('文件请求缺少有效路径。');
  const resolved = path.resolve(root, filename);
  const relative = path.relative(root, resolved);
  if (!relative || !within(root, resolved)) throw fileAccessDenied('文件位于项目目录以外。');
  if (process.platform === 'win32' && (relative.includes(':') || relative.split(/[\\/]/).some(part => /[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))) {
    throw fileAccessDenied('文件不是常规 Windows 路径。');
  }
  // Check every existing component. Neither a junction outside the project nor
  // a dangling symlink may be used to redirect a later write.
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = await fs.lstat(current); }
    catch (error) { if (error.code === 'ENOENT' && writing) break; throw error; }
    if (stat.isSymbolicLink() || !within(root, await fs.realpath(current))) throw fileAccessDenied('项目中的链接不能用于此文件请求。');
  }
  return resolved;
}

const WRITE_KINDS = new Set(['edit', 'move', 'delete']);
function toolPaths(call = {}) {
  const paths = new Set();
  const add = value => { if (typeof value === 'string' && value) paths.add(value); };
  for (const item of call.locations || []) add(item.path);
  for (const item of call.content || []) if (item.type === 'diff') add(item.path);
  for (const [key, value] of Object.entries(call.rawInput || {})) {
    if (/^(?:path|file|filename|targetfile|filepath|source|destination|sourceFilePath|destinationFilePath|oldPath|newPath)$/i.test(key)) add(value);
  }
  return [...paths];
}

function openAntigravity(binary, project, profile, signal, handlers = {}) {
  return openRpc({ binary, args: ['acp', '--sandbox', '--include-default-customizations=false', '--cli_dir_name', profile],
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

async function setRoleMode(rpc, session, sessionId, writable) {
  const wanted = writable ? 'default' : 'plan';
  if (!session.modes?.availableModes?.some(mode => mode.id === wanted)) throw new Error('Antigravity 未提供职位需要的权限模式。');
  if (session.modes.currentModeId !== wanted) await rpc.request('session/set_mode', { sessionId, modeId: wanted });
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

async function existingContext({ binary, role, project, sessionId, signal, onUpdate }, compact) {
  if (typeof sessionId !== 'string' || !sessionId.trim()) throw new Error('请先选择已有的 Antigravity 会话。');
  const writable = role.access === 'write';
  const profile = await installProfile(writable);
  const params = { cwd: project, mcpServers: [], sessionId };
  let observer = metadataObserver(), commandActive = false, commandMessage = '';
  const rpc = openAntigravity(binary, project, profile, signal, {
    onRequest(method) {
      if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } };
    },
    onNotify(method, message) {
      if (method !== 'session/update' || message.sessionId !== sessionId) return;
      const update = message.update;
      observer.observe(update);
      if (commandActive && update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
        commandMessage = (commandMessage + update.content.text).slice(0, 3000);
      }
    },
    onCancel(client) { if (commandActive) client.notify('session/cancel', { sessionId }); },
  });
  try {
    const hello = await initializeAntigravity(rpc, false);
    const method = resumeMethod(hello.agentCapabilities, !compact);
    const session = await rpc.request(method, params);
    if (session.sessionId && session.sessionId !== sessionId) throw new Error('Antigravity 返回了另一条会话。');
    if (!compact) {
      const observations = method === 'session/load' ? [observer.commands, observer.usage] : [observer.commands];
      await waitForMetadata(Promise.all(observations), rpc);
      return observer.values;
    }

    await setRoleMode(rpc, session, sessionId, writable);
    await selectModel(rpc, { ...session, sessionId }, role.model, role.effort);
    await waitForMetadata(observer.commands, rpc);
    if (observer.values.canCompact !== true) {
      if (observer.values.canCompact === false) onUpdate?.({ canCompact: false });
      throw new Error('这个 Antigravity 会话没有提供原生压缩命令。');
    }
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

async function listAntigravityModels({ binary, project, signal }) {
  const profile = await installProfile(false);
  const rpc = openAntigravity(binary, project, profile, signal);
  let session, canClose = false;
  try {
    const hello = await initializeAntigravity(rpc, false);
    canClose = Boolean(hello.agentCapabilities?.sessionCapabilities?.close);
    session = await rpc.request('session/new', { cwd: project, mcpServers: [] });
    if (!session.sessionId) throw new Error('Antigravity 未建立模型列表查询会话。');
    return await catalogue(rpc, session);
  } finally {
    if (canClose && session?.sessionId && !signal?.aborted) await rpc.request('session/close', { sessionId: session.sessionId }, 1500).catch(() => {});
    await rpc.close();
  }
}

async function runAntigravity({ binary, role, project, prompt, sessionId, signal, onUpdate, schema, onLifecycle, beforePrompt }) {
  const writable = role.access === 'write';
  const profile = await installProfile(writable);
  const files = new Set();
  const calls = new Map();
  const context = {}, earlyContext = new Map();
  let activeSession, model, effort, streaming = false, text = '';
  let deniedDuringPrompt = false, suppressReplyTimeoutRecovery = false;

  function recordDenial(duringPrompt) {
    suppressReplyTimeoutRecovery = true;
    deniedDuringPrompt ||= duringPrompt;
  }

  async function onRequest(method, params) {
    if (params.sessionId !== activeSession || !activeSession) throw new Error('当前会话无权执行这项操作。');
    const duringPrompt = streaming;
    if (method === 'session/request_permission') {
      const call = params.toolCall || {};
      const options = params.options || [];
      const targets = toolPaths(call);
      const writing = WRITE_KINDS.has(call.kind);
      let permitted = streaming && targets.length > 0 && (call.kind === 'read' || call.kind === 'search' || (writable && writing));
      if (permitted) {
        try { await Promise.all(targets.map(file => safeFile(project, file, writing))); }
        catch { permitted = false; }
      }
      const option = options.find(choice => choice.kind === (permitted ? 'allow_once' : 'reject_once'));
      if (!permitted || !option) {
        recordDenial(duringPrompt && streaming);
        onUpdate({ detail: '已按职位权限拒绝 Antigravity 的工具请求。' });
      }
      return { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } };
    }
    if (method === 'fs/read_text_file') {
      try {
        const file = await safeFile(project, params.path, false);
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('仅支持读取项目内小于 4 MiB 的文本文件。');
        const content = await fs.readFile(file, 'utf8');
        if (content.includes('\0')) throw new Error('无法把二进制文件作为文本读取。');
        if (!params.line && !params.limit) return { content };
        const start = Math.max(0, (params.line || 1) - 1);
        return { content: content.split('\n').slice(start, params.limit ? start + params.limit : undefined).join('\n') };
      } catch (error) {
        if (duringPrompt && (error.code === 'EACCES' || error.code === 'EPERM')) recordDenial(streaming);
        throw error;
      }
    }
    if (method === 'fs/write_text_file') {
      if (!writable || !streaming) {
        recordDenial(duringPrompt);
        throw new Error('这个职位无权写入文件。');
      }
      if (typeof params.content !== 'string') throw new Error('无效的文件内容。');
      try {
        const file = await safeFile(project, params.path, true);
        await fs.mkdir(path.dirname(file), { recursive: true });
        const priorMode = await fs.stat(file).then(s => s.mode, e => { if (e.code !== 'ENOENT') throw e; return 0o644; });
        // Replace our own temporary file so an existing hard link cannot redirect
        // writes to a file outside the workspace.
        const tmp = path.join(path.dirname(file), `.agentdeck-${randomUUID()}.tmp`);
        try {
          await fs.writeFile(tmp, params.content, { flag: 'wx', mode: priorMode });
          await safeFile(project, file, true);
          if (signal?.aborted || !streaming) throw abortError();
          await fs.rename(tmp, file);
        } finally { await fs.rm(tmp, { force: true }); }
        files.add(path.relative(project, file).split(path.sep).join('/'));
      } catch (error) {
        if (error.code === 'EACCES' || error.code === 'EPERM') deniedDuringPrompt = true;
        throw error;
      }
      onUpdate({ files: [...files] });
      return {};
    }
    return undefined;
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
      return;
    }
    if (params.sessionId !== activeSession) return;
    if (patch) {
      Object.assign(context, patch);
      if (streaming) onUpdate(patch);
    }
    if (!streaming) return;
    if (update.sessionUpdate === 'config_option_update' && Array.isArray(update.configOptions)) {
      const actual = stateOf(update);
      if (actual.model) {
        model = actual.model;
        effort = actual.effort;
        onUpdate({ model, effort });
      }
    } else if (update.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
      text += update.content.text || '';
      onUpdate({ text });
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const call = { ...calls.get(update.toolCallId), ...update };
      calls.set(update.toolCallId, call);
      if (update.sessionUpdate === 'tool_call') onUpdate({ detail: `Antigravity 正在使用${call.kind === 'read' || call.kind === 'search' ? '项目读取工具' : '工具'}。` });
      if (writable && call.status === 'completed' && WRITE_KINDS.has(call.kind)) {
        for (const filename of toolPaths(call)) {
          const absolute = path.resolve(project, filename);
          if (within(project, absolute)) files.add(path.relative(project, absolute).split(path.sep).join('/'));
        }
        if (files.size) onUpdate({ files: [...files] });
      }
    }
  }

  const rpc = openAntigravity(binary, project, profile, signal, {
    onRequest, onNotify, onLifecycle,
    onCancel(client) { if (activeSession) client.notify('session/cancel', { sessionId: activeSession }); },
  });
  let replyTimeout;
  try {
    const hello = await initializeAntigravity(rpc, true);
    const sessionParams = { cwd: project, mcpServers: [] };
    let session;
    if (!sessionId) session = await rpc.request('session/new', sessionParams);
    else {
      const method = resumeMethod(hello.agentCapabilities, false);
      session = await rpc.request(method, { ...sessionParams, sessionId }, undefined,
        message => !signal?.aborted && !text.trim() ? new LocalSessionResumeTimeout(message) : undefined);
    }
    activeSession = session.sessionId || sessionId;
    if (!activeSession || (sessionId && activeSession !== sessionId)) throw new Error('Antigravity 未返回所请求的会话。');
    Object.assign(context, earlyContext.get(activeSession));
    earlyContext.clear();
    await setRoleMode(rpc, session, activeSession, writable);

    session = await selectModel(rpc, { ...session, sessionId: activeSession }, role.model, role.effort);
    ({ model, effort } = stateOf(session));
    onUpdate({ sessionId: activeSession, model, effort, detail: 'Antigravity 已连接。', ...context });
    beforePrompt?.({sessionId:activeSession,model,effort});
    signal?.throwIfAborted();
    streaming = true;
    const requestText = schema ? `${prompt}\n\n请只返回符合以下 JSON Schema 的 JSON 对象。\n${JSON.stringify(schema)}` : prompt;
    // The ready session is established above. ACP sends no separate prompt
    // acknowledgment, so require a successful local write of this request.
    const result = await rpc.request('session/prompt', { sessionId: activeSession, prompt: [{ type: 'text', text: requestText }] }, 30 * 60_000,
      (message, written) => written && !signal?.aborted && !text.trim()
        ? new LocalReplyTimeout(message) : undefined, () => { streaming = false; });
    if (result.stopReason !== 'end_turn') throw new Error(`Antigravity 提前结束，结束原因为 ${result.stopReason || '未知'}。`);
    if (!text.trim()) {
      if (deniedDuringPrompt) throw new AntigravityEmptyAfterDenial(activeSession,model,effort);
      throw new Error(antigravityEmpty);
    }
    const failure=antigravityFailure(text);
    if(failure) throw Object.assign(new Error(failure),{providerOutput:text,observedPermissionDenial:deniedDuringPrompt});
    return { text, sessionId: activeSession, model, effort, files: [...files], ...context };
  } catch (error) {
    if (!(error instanceof LocalReplyTimeout)) throw error;
    replyTimeout = error;
  } finally {
    streaming = false;
    await rpc.close();
  }
  // The existing reply-timeout policy includes setup denials. A pending read
  // can also be denied while close drains RPC handlers.
  throw suppressReplyTimeoutRecovery ? new Error(replyTimeout.message) : replyTimeout;
}

module.exports = { runAntigravity, listAntigravityModels, antigravityFailure, antigravityQuotaFailure, readAntigravityContext, compactAntigravity };
