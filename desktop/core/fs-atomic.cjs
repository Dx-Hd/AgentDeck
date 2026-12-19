'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const fsPromises = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const TRANSIENT_LOCK_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function defaultSleepSync(ms) {
  if (ms > 0) Atomics.wait(sleepBuffer, 0, 0, ms);
}

function isTransientLockError(error, platform = process.platform) {
  return platform === 'win32' && TRANSIENT_LOCK_CODES.has(error?.code);
}

async function renameWithRetry(source, destination, options = {}) {
  const maxAttempts = options.maxAttempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 15;
  const renameFn = options.renameFn ?? fsPromises.rename;
  const delayFn = options.delayFn ?? delay;
  const platform = options.platform ?? process.platform;
  for (let attempt = 0; ; attempt++) {
    try {
      await renameFn(source, destination);
      return;
    } catch (error) {
      if (!isTransientLockError(error, platform) || attempt >= maxAttempts) throw error;
      await delayFn(baseDelayMs * (2 ** attempt));
    }
  }
}

function renameSyncWithRetry(source, destination, options = {}) {
  const maxAttempts = options.maxAttempts ?? 5;
  const baseDelayMs = options.baseDelayMs ?? 10;
  const renameFn = options.renameFn ?? fs.renameSync;
  const sleepFn = options.sleepFn ?? defaultSleepSync;
  const platform = options.platform ?? process.platform;
  for (let attempt = 0; ; attempt++) {
    try {
      renameFn(source, destination);
      return;
    } catch (error) {
      if (!isTransientLockError(error, platform) || attempt >= maxAttempts) throw error;
      sleepFn(baseDelayMs * (2 ** attempt));
    }
  }
}

async function atomicWriteFile(file, data, options = {}) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  const mode = options.mode ?? 0o600;
  try {
    if (options.sync === true) {
      const handle = await fsPromises.open(tmp, 'wx', mode);
      try {
        await handle.writeFile(data, options.encoding ? { encoding: options.encoding } : undefined);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } else {
      await fsPromises.writeFile(tmp, data, {
        flag: 'wx',
        mode,
        ...(options.encoding ? { encoding: options.encoding } : {}),
      });
    }
    await renameWithRetry(tmp, file, options);
  } finally {
    await fsPromises.rm(tmp, { force: true }).catch(() => {});
  }
}

function atomicWriteFileSync(file, data, options = {}) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, '.' + path.basename(file) + '.' + randomUUID() + '.tmp');
  const mode = options.mode ?? 0o600;
  try {
    fs.writeFileSync(tmp, data, {
      flag: 'wx',
      mode,
      ...(options.encoding ? { encoding: options.encoding } : {}),
    });
    renameSyncWithRetry(tmp, file, options);
  } finally {
    try { fs.rmSync(tmp, { force: true }); } catch {}
  }
}

function trimIncompleteUtf8Tail(buffer) {
  const len = buffer.length;
  let back = 0;
  while (back < len && back < 4 && (buffer[len - 1 - back] & 0xC0) === 0x80) back++;
  if (back < len && back < 4) {
    const lead = buffer[len - 1 - back];
    let needed = 1;
    if ((lead & 0xE0) === 0xC0) needed = 2;
    else if ((lead & 0xF0) === 0xE0) needed = 3;
    else if ((lead & 0xF8) === 0xF0) needed = 4;
    if (back + 1 < needed) return buffer.subarray(0, len - 1 - back);
  }
  return buffer;
}

function readBoundedTextSync(file, maxBytes) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw Object.assign(new Error('读取字节上限无效。'), { code: 'EINVAL' });
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw Object.assign(new Error('目标不是常规文件。'), { code: 'EINVAL' });
  }
  const fd = fs.openSync(file, 'r');
  try {
    const fstat = fs.fstatSync(fd);
    if (!fstat.isFile()) {
      throw Object.assign(new Error('目标不是常规文件。'), { code: 'EINVAL' });
    }
    const targetSize = Math.min(Number(fstat.size), maxBytes + 1);
    const allocSize = Math.max(0, Math.min(targetSize, maxBytes + 1));
    const buffer = Buffer.allocUnsafe(allocSize);
    let total = 0;
    while (total < maxBytes + 1) {
      if (total >= buffer.length) {
        const probe = Buffer.allocUnsafe(1);
        const read = fs.readSync(fd, probe, 0, 1, null);
        if (read === 0) break;
        return {
          text: trimIncompleteUtf8Tail(buffer.subarray(0, Math.min(total, maxBytes))).toString('utf8'),
          truncated: true,
        };
      }
      const read = fs.readSync(fd, buffer, total, buffer.length - total, null);
      if (read === 0) break;
      total += read;
    }
    const truncated = total > maxBytes;
    const raw = buffer.subarray(0, truncated ? maxBytes : total);
    const clean = truncated ? trimIncompleteUtf8Tail(raw) : raw;
    return { text: clean.toString('utf8'), truncated };
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = {
  isTransientLockError,
  renameWithRetry,
  renameSyncWithRetry,
  atomicWriteFile,
  atomicWriteFileSync,
  readBoundedTextSync,
};
