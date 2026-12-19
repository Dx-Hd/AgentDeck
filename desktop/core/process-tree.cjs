'use strict';

const { execFile } = require('node:child_process');
const path = require('node:path');

function isExited(child) {
  return !child || !child.pid || child.exitCode !== null || child.signalCode !== null;
}

function terminateProcessTree(child, options = {}) {
  if (isExited(child)) return Promise.resolve();
  if (process.platform !== 'win32') {
    if (options.detached) {
      try {
        process.kill(-child.pid, 'SIGKILL');
        return Promise.resolve();
      } catch {
        // Fall back to direct child kill below.
      }
    }
    try { child.kill('SIGKILL'); } catch {}
    return Promise.resolve();
  }
  const killer = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
  const timeout = options.timeoutMs ?? 5000;
  return new Promise(resolve => {
    execFile(killer, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout }, error => {
      if (error && !isExited(child)) {
        try { child.kill(); } catch {}
      }
      resolve();
    });
  });
}

async function waitOnce(promise, ms) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise).then(() => true, () => true),
      new Promise(resolve => {
        timer = setTimeout(() => resolve(false), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function awaitChildClose(child, closedPromise, timeoutMs = 5000, graceMs = 2000) {
  if (await waitOnce(closedPromise, timeoutMs)) {
    return { exited: true, timedOut: false };
  }
  if (!isExited(child)) {
    await terminateProcessTree(child);
    await waitOnce(closedPromise, graceMs);
  }
  return { exited: isExited(child), timedOut: true };
}

module.exports = {
  terminateProcessTree,
  awaitChildClose,
};
