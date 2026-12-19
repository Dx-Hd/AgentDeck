'use strict';

class PartitionPool {
  constructor(prefix) {
    this.prefix = prefix;
    this.free = [];
    this.inUse = new Set();
    this.nextId = 0;
  }

  acquire() {
    const partition = this.free.length ? this.free.pop() : `${this.prefix}-${this.nextId++}`;
    this.inUse.add(partition);
    return partition;
  }

  release(partition, session) {
    if (!partition || !this.inUse.has(partition)) return Promise.resolve();
    this.inUse.delete(partition);
    try {
      if (typeof session?.webRequest?.onBeforeRequest === 'function') {
        session.webRequest.onBeforeRequest(null);
      }
    } catch {}
    try {
      if (typeof session?.removeAllListeners === 'function') {
        session.removeAllListeners('will-download');
      }
    } catch {}
    const tasks = [];
    try {
      if (typeof session?.clearStorageData === 'function') {
        tasks.push(session.clearStorageData());
      }
    } catch {}
    try {
      if (typeof session?.clearCache === 'function') {
        tasks.push(session.clearCache());
      }
    } catch {}
    return Promise.allSettled(tasks).finally(() => {
      if (!this.inUse.has(partition) && !this.free.includes(partition)) {
        this.free.push(partition);
      }
    });
  }
}

module.exports = { PartitionPool };
