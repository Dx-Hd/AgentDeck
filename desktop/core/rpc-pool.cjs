'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_IDLE_MS = 10 * 60 * 1000;
function isRealOpenRpc(fn) {
  const set = globalThis[Symbol.for('agentdeck.realOpenRpcs')];
  return Boolean(set && set.has(fn));
}
const originalSpawn = require('node:child_process').spawn;

const tempRoots = (() => {
  const raw = path.resolve(os.tmpdir());
  const roots = [raw];
  try {
    const real = fs.realpathSync(raw);
    if (real !== raw) roots.push(real);
  } catch { /* Keep raw temp path. */ }
  return roots;
})();

function isDisposableTempCwd(cwd) {
  if (typeof cwd !== 'string' || !cwd) return false;
  const target = path.resolve(cwd);
  for (const root of tempRoots) {
    const rel = path.relative(root, target);
    if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)) return true;
  }
  return false;
}

class RpcPool {
  constructor({ idleMs = DEFAULT_IDLE_MS } = {}) {
    this.idleMs = idleMs;
    this.shared = new Map();
    this.idle = new Map();
    this.busy = new Set();
    this.closed = false;
    this._onExit = () => this.#killAllSync();
    this._exitBound = false;
  }

  #totalEntries() {
    let count = this.shared.size + this.busy.size;
    for (const list of this.idle.values()) count += list.length;
    return count;
  }

  #syncExitHook() {
    if (this.#totalEntries() > 0 && !this._exitBound) {
      process.once('exit', this._onExit);
      this._exitBound = true;
    } else if (this.#totalEntries() === 0 && this._exitBound) {
      process.removeListener('exit', this._onExit);
      this._exitBound = false;
    }
  }

  #killAllSync() {
    this._exitBound = false;
    for (const entry of this.shared.values()) {
      clearTimeout(entry.timer);
      entry.rpc?.killSync?.();
    }
    for (const list of this.idle.values()) {
      for (const entry of list) {
        clearTimeout(entry.timer);
        entry.rpc?.killSync?.();
      }
    }
    for (const entry of this.busy) {
      clearTimeout(entry.timer);
      entry.rpc?.killSync?.();
    }
  }

  canPool() {
    const rpcModule = require('./rpc.cjs');
    const cp = require('node:child_process');
    return !this.closed && isRealOpenRpc(rpcModule.openRpc) && cp.spawn === originalSpawn && !cp.spawn?.mock;
  }

  #scheduleIdle(entry) {
    clearTimeout(entry.timer);
    if (this.closed || this.idleMs <= 0) return;
    entry.timer = setTimeout(() => {
      if (entry.refs > 0 || entry.inUse) return;
      this.#remove(entry);
      void entry.rpc.close().catch(() => {});
    }, this.idleMs);
    entry.timer.unref?.();
  }

  #remove(entry) {
    clearTimeout(entry.timer);
    entry.timer = null;
    if (this.shared.get(entry.key) === entry) this.shared.delete(entry.key);
    const list = this.idle.get(entry.key);
    if (list) {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
      if (!list.length) this.idle.delete(entry.key);
    }
    this.busy.delete(entry);
    this.#syncExitHook();
  }

  async #spawn(spec, openOpts) {
    const rpcModule = require('./rpc.cjs');
    const rpc = rpcModule.openRpc(openOpts);
    const init = await spec.initialize(rpc);
    return { rpc, init };
  }

  #isAlive(entry) {
    if (entry.broken) return false;
    return typeof entry.rpc.isAlive === 'function' ? entry.rpc.isAlive() : true;
  }

  async withShared(spec, fn) {
    const rpcModule = require('./rpc.cjs');
    const openOpts = spec.open();
    const customOpen = Boolean(spec.openFn && !isRealOpenRpc(spec.openFn));
    if (customOpen || !this.canPool() || !spec.poolable || isDisposableTempCwd(openOpts.cwd)) {
      const rpc = (spec.openFn || rpcModule.openRpc)({ ...openOpts, ...(spec.signal ? { signal: spec.signal } : {}) });
      try {
        const init = await spec.initialize(rpc);
        return await fn(rpc, init);
      } finally {
        await rpc.close();
      }
    }

    const execute = async (allowRetry) => {
      let entry = this.shared.get(spec.key);
      if (entry && !this.#isAlive(entry)) {
        this.#remove(entry);
        void entry.rpc.close().catch(() => {});
        entry = null;
      }
      if (!entry) {
        const created = { key: spec.key, provider: spec.provider, refs: 0, broken: false, timer: null, rpc: null, init: null, ready: null };
        created.ready = this.#spawn(spec, openOpts).then(({ rpc, init }) => {
          created.rpc = rpc;
          created.init = init;
          return created;
        }).catch(error => {
          this.#remove(created);
          throw error;
        });
        this.shared.set(spec.key, created);
        this.#syncExitHook();
        entry = created;
      }
      clearTimeout(entry.timer);
      entry.timer = null;
      entry.rpc?.ref?.();
      entry.refs++;
      let reused = false;
      try {
        await entry.ready;
        reused = entry.usedOnce === true;
        entry.usedOnce = true;
        if (!spec.signal) return await fn(entry.rpc, entry.init);
        spec.signal.throwIfAborted();
        const task = Promise.resolve().then(() => fn(entry.rpc, entry.init));
        let onAbort;
        try {
          return await Promise.race([
            task,
            new Promise((_, reject) => {
              onAbort = () => {
                task.catch(() => {});
                reject(spec.signal.reason ?? Object.assign(new Error('任务已取消。'), { name: 'AbortError' }));
              };
              spec.signal.addEventListener('abort', onAbort, { once: true });
            }),
          ]);
        } finally {
          if (onAbort) spec.signal.removeEventListener('abort', onAbort);
        }
      } catch (error) {
        if (!this.#isAlive(entry) || /提前退出|连接已关闭|输入连接已中断/.test(String(error?.message || ''))) {
          entry.broken = true;
          this.#remove(entry);
          void entry.rpc?.close?.().catch(() => {});
          if (reused && allowRetry && !spec.signal?.aborted) return execute(false);
        }
        throw error;
      } finally {
        entry.refs = Math.max(0, entry.refs - 1);
        if (entry.refs === 0 && !entry.broken && this.shared.get(entry.key) === entry) {
          entry.rpc?.unref?.();
          this.#scheduleIdle(entry);
        }
      }
    };
    return execute(true);
  }

  async acquireExclusive(spec) {
    const rpcModule = require('./rpc.cjs');
    const openOpts = spec.open();
    const customOpen = Boolean(spec.openFn && !isRealOpenRpc(spec.openFn));
    const poolable = !customOpen && this.canPool() && spec.poolable !== false && !isDisposableTempCwd(openOpts.cwd);
    if (poolable) {
      const list = this.idle.get(spec.key);
      while (list?.length) {
        const entry = list.pop();
        clearTimeout(entry.timer);
        entry.timer = null;
        if (!list.length) this.idle.delete(spec.key);
        if (!this.#isAlive(entry)) {
          this.#syncExitHook();
          void entry.rpc.close().catch(() => {});
          continue;
        }
        entry.inUse = true;
        this.busy.add(entry);
        entry.rpc.ref?.();
        entry.rpc.setHandlers?.(spec.handlers || {});
        const release = async (healthy) => {
          entry.inUse = false;
          this.busy.delete(entry);
          entry.rpc.setHandlers?.({});
          if (!healthy || this.closed || !this.#isAlive(entry) || typeof entry.rpc.setHandlers !== 'function' || typeof entry.rpc.isAlive !== 'function') {
            this.#syncExitHook();
            await entry.rpc.close().catch(() => {});
            return;
          }
          const bucket = this.idle.get(entry.key) || [];
          if (bucket.length >= 2) {
            this.#syncExitHook();
            await entry.rpc.close().catch(() => {});
            return;
          }
          bucket.push(entry);
          this.idle.set(entry.key, bucket);
          entry.rpc.unref?.();
          this.#scheduleIdle(entry);
        };
        return { rpc: entry.rpc, init: entry.init, reused: true, release };
      }
    }

    const rpc = (spec.openFn || rpcModule.openRpc)({ ...openOpts, ...(spec.handlers || {}) });
    let init;
    try {
      init = await spec.initialize(rpc);
    } catch (error) {
      await rpc.close().catch(() => {});
      throw error;
    }
    const entry = { key: spec.key, provider: spec.provider, rpc, init, inUse: true, broken: false, timer: null };
    if (poolable) {
      this.busy.add(entry);
      this.#syncExitHook();
    }
    const release = async (healthy) => {
      entry.inUse = false;
      this.busy.delete(entry);
      if (!poolable || !healthy || this.closed || !this.#isAlive(entry) || typeof rpc.setHandlers !== 'function' || typeof rpc.isAlive !== 'function') {
        this.#syncExitHook();
        await rpc.close().catch(() => {});
        return;
      }
      rpc.setHandlers?.({});
      const bucket = this.idle.get(entry.key) || [];
      if (bucket.length >= 2) {
        this.#syncExitHook();
        await rpc.close().catch(() => {});
        return;
      }
      bucket.push(entry);
      this.idle.set(entry.key, bucket);
      rpc.unref?.();
      this.#scheduleIdle(entry);
    };
    return { rpc, init, reused: false, release };
  }

  async invalidate(provider) {
    const victims = [];
    for (const [key, entry] of this.shared) {
      if (!provider || entry.provider === provider) {
        this.shared.delete(key);
        victims.push(entry);
      }
    }
    for (const [key, list] of this.idle) {
      const keep = [];
      for (const entry of list) {
        if (!provider || entry.provider === provider) victims.push(entry);
        else keep.push(entry);
      }
      if (keep.length) this.idle.set(key, keep);
      else this.idle.delete(key);
    }
    this.#syncExitHook();
    await Promise.allSettled(victims.map(entry => {
      clearTimeout(entry.timer);
      entry.broken = true;
      return entry.rpc?.close?.();
    }));
  }

  async closeAll() {
    this.closed = true;
    const active = [...this.busy];
    this.busy.clear();
    await this.invalidate();
    if (this._exitBound) {
      process.removeListener('exit', this._onExit);
      this._exitBound = false;
    }
    await Promise.allSettled(active.map(entry => {
      clearTimeout(entry.timer);
      entry.broken = true;
      return entry.rpc?.close?.();
    }));
  }

  stats() {
    let idleCount = 0;
    for (const list of this.idle.values()) idleCount += list.length;
    return { shared: this.shared.size, idle: idleCount, busy: this.busy.size };
  }
}

const defaultPool = new RpcPool();

module.exports = { RpcPool, defaultPool, DEFAULT_IDLE_MS };
