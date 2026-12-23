'use strict';

const { spawn, execFile } = require('node:child_process');
const path = require('node:path');

function printable(value) {
  return String(value || '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\b(?:Bearer\s+|(?:sk-|ya29\.|eyJ))[A-Za-z0-9_.~+/=-]{10,}/gi, '[已隐藏凭据]')
    .replace(/((?:access_token|refresh_token|id_token|api[_-]?key|authorization|client_secret)\s*["']?\s*[:=]\s*["']?)[^\s"'&,}]+/gi, '$1[已隐藏]')
    .replace(/([?&](?:code|token|key|state)=)[^\s&]+/gi, '$1[已隐藏]')
    .trim().slice(0, 950);
}

function abortError() {
  return Object.assign(new Error('任务已取消。'), { name: 'AbortError' });
}

// Only the local provider timers create this type. RPC errors carry an
// untrusted code and are always reconstructed as plain Error instances.
class LocalReplyTimeout extends Error {
  code = 'LOCAL_REPLY_TIMEOUT';
}

class LocalSessionResumeTimeout extends Error {
  code = 'LOCAL_SESSION_RESUME_TIMEOUT';
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  // Process failure and cancellation can precede the consumer's first await.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

function openRpc({ binary, args, cwd, env, version, signal, onRequest, onNotify, onCancel, onLifecycle }) {
  if (signal?.aborted) throw abortError();
  const child = spawn(binary, args, { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
  const ended = deferred();
  const stopped = deferred();
  const pending = new Map();
  const handling = new Set();
  let seq = 0, buffer = '', diagnostic = '', failure, closing = false;
  let activeSignal = signal;
  let handlers = { onRequest, onNotify, onCancel, onLifecycle };

  function send(message, onWritten) {
    if (failure) throw failure;
    if (closing || !child.stdin.writable) throw new Error('CLI 的协议连接已关闭。');
    child.stdin.write(JSON.stringify(version ? { jsonrpc: '2.0', ...message } : message) + '\n', onWritten);
  }

  function fail(error) {
    if (failure) return;
    failure = error;
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    stopped.reject(error);
  }

  function request(method, params, timeout = 45_000, timeoutError, onResponse) {
    const id = ++seq;
    const item = deferred();
    let written = false;
    const timer = setTimeout(() => {
      const message = `${method} 等待 CLI 响应超时。`;
      item.reject(timeoutError?.(message, written) ?? new Error(message));
    }, timeout);
    pending.set(id, {...item,onResponse});
    try {
      const promptSubmission = method === 'session/prompt' && handlers.onLifecycle;
      send({id,method,params}, timeoutError || promptSubmission ? error => {
        if (error) return;
        written = true;
        if (promptSubmission) {
          try { promptSubmission({type:'submitted',pid:child.pid,method}); }
          catch (error) { item.reject(error); }
        }
      } : undefined);
      if (method === 'turn/start') handlers.onLifecycle?.({type:'submitted',pid:child.pid,method});
    } catch (error) { item.reject(error); }
    return item.promise.finally(() => { pending.delete(id); clearTimeout(timer); });
  }

  function notify(method, params = {}) { send({ method, params }); }

  async function receive(message) {
    if (!message || typeof message !== 'object' || closing || failure) return;
    const hasId = Object.hasOwn(message, 'id');
    if (typeof message.method === 'string') {
      if (!hasId) { handlers.onNotify?.(message.method, message.params || {}); return; }
      let response;
      try {
        const result = await handlers.onRequest?.(message.method, message.params || {});
        response = result === undefined
          ? { error: { code: -32601, message: 'This client does not provide this method.' } }
          : { result };
      } catch (error) {
        response = { error: { code: -32000, message: printable(error.message) } };
      }
      if (!closing && !failure) send({ id: message.id, ...response });
      return;
    }
    const waiting = hasId && pending.get(message.id);
    if (!waiting) return;
    waiting.onResponse?.();
    if (message.error) {
      const data = message.error.data;
      const detail = typeof data === 'string' ? data : typeof data?.message === 'string' ? data.message : '';
      const msg = [message.error.message, detail].filter(Boolean).join(' — ');
      waiting.reject(Object.assign(new Error(printable(msg) || 'CLI 返回协议错误。'), { code: message.error.code }));
    } else if (Object.hasOwn(message, 'result')) waiting.resolve(message.result);
    else waiting.reject(new Error('CLI 返回了缺少结果的协议响应。'));
  }

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      if (line.length > 32 * 1024 * 1024) { fail(new Error('CLI 协议消息超过大小限制。')); return; }
      try {
        const task = receive(JSON.parse(line)).catch(fail);
        handling.add(task);
        task.finally(() => handling.delete(task));
      }
      catch { fail(new Error('CLI 的标准输出含有无效的 JSON 协议消息，请检查所选程序和版本。')); return; }
    }
    if (buffer.length > 32 * 1024 * 1024) fail(new Error('CLI 协议消息超过大小限制。'));
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-3500); });
  child.stdin.on('error', error => { if (!closing) fail(new Error('CLI 输入连接已中断。' + printable(error.message))); });
  child.once('error', error => fail(new Error('无法启动 CLI。' + printable(error.message))));
  child.once('close', (code, sig) => {
    handlers.onLifecycle?.({type:'closed',pid:child.pid,code,signal:sig});
    ended.resolve();
    if (!closing) {
      const line = diagnostic.trim().split(/\r?\n/).filter(Boolean).at(-1);
      fail(new Error(`CLI 提前退出（${sig || code || 0}）。${printable(line)}`));
    }
  });

  const cancel = () => {
    if(child.pid && child.exitCode===null && child.signalCode===null) handlers.onLifecycle?.({type:'stopping',pid:child.pid,method:'stop-local-session'});
    try { handlers.onCancel?.({ request, notify }); } catch { /* The process may already have exited. */ }
    fail(abortError());
  };
  activeSignal?.addEventListener('abort', cancel, { once: true });

  function setHandlers(next = {}) {
    activeSignal?.removeEventListener('abort', cancel);
    activeSignal = next.signal;
    handlers = {
      onRequest: next.onRequest,
      onNotify: next.onNotify,
      onCancel: next.onCancel,
      onLifecycle: next.onLifecycle,
    };
    if (activeSignal?.aborted) cancel();
    else activeSignal?.addEventListener('abort', cancel, { once: true });
  }

  function isAlive() {
    return !closing && !failure && child.exitCode === null && child.signalCode === null && Boolean(child.stdin?.writable);
  }

  function unref() {
    child.unref?.();
    child.stdin?.unref?.();
    child.stdout?.unref?.();
    child.stderr?.unref?.();
  }

  function ref() {
    child.ref?.();
    child.stdin?.ref?.();
    child.stdout?.ref?.();
    child.stderr?.ref?.();
  }

  function killSync() {
    try {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    } catch { /* The process may already have exited during shutdown. */ }
  }

  async function close() {
    activeSignal?.removeEventListener('abort', cancel);
    activeSignal = undefined;
    closing = true;
    fail(new Error('CLI 的协议连接已关闭。'));
    child.stdin.end();
    const mustKill = () => child.pid && child.exitCode === null && child.signalCode === null;
    let termination;
    const timer = setTimeout(() => {
      if (!mustKill()) return;
      if (process.platform === 'win32') {
        const kill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
        termination = new Promise(resolve => execFile(kill, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: 4000 }, () => {
          if (mustKill()) child.kill();
          resolve();
        }));
      } else child.kill('SIGKILL');
    }, 500);
    try {
      await ended.promise;
      await termination;
      await Promise.allSettled([...handling]);
    } finally { clearTimeout(timer); }
  }

  return { request, notify, close, setHandlers, isAlive, unref, ref, killSync, stopped: stopped.promise };
}

const realOpenRpcs = (globalThis[Symbol.for('agentdeck.realOpenRpcs')] ||= new WeakSet());
realOpenRpcs.add(openRpc);

module.exports = { openRpc, deferred, printable, abortError, LocalReplyTimeout, LocalSessionResumeTimeout };
