'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  renameWithRetry,
  renameSyncWithRetry,
  atomicWriteFile,
  atomicWriteFileSync,
  readBoundedTextSync,
} = require('../core/fs-atomic.cjs');
const { terminateProcessTree, awaitChildClose } = require('../core/process-tree.cjs');
const { PartitionPool } = require('../core/partition-pool.cjs');
const { LocalBrowser } = require('../core/local-browser.cjs');
const { ProjectPreview } = require('../core/preview.cjs');
const { ProjectVerification } = require('../core/project-verification.cjs');
const { createGlobalInstructions, MAX_PROJECT_PROMPT } = require('../core/global-instructions.cjs');
const { Store } = require('../core/store.cjs');

async function makeTemp(prefix) {
  const parent = await fsp.realpath(os.tmpdir());
  return fsp.mkdtemp(path.join(parent, prefix));
}

test('fs-atomic retries transient Windows lock errors and avoids retrying non-transient or POSIX errors', async () => {
  const delays = [];
  let calls = 0;
  await renameWithRetry('a', 'b', {
    platform: 'win32',
    baseDelayMs: 10,
    delayFn: async ms => { delays.push(ms); },
    renameFn: async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      if (calls === 2) throw Object.assign(new Error('perm'), { code: 'EPERM' });
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(delays, [10, 20]);

  calls = 0;
  await assert.rejects(
    renameWithRetry('a', 'b', {
      platform: 'win32',
      delayFn: async () => {},
      renameFn: async () => {
        calls++;
        throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      },
    }),
    error => error.code === 'ENOENT'
  );
  assert.equal(calls, 1);

  calls = 0;
  await assert.rejects(
    renameWithRetry('a', 'b', {
      platform: 'linux',
      delayFn: async () => {},
      renameFn: async () => {
        calls++;
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      },
    }),
    error => error.code === 'EBUSY'
  );
  assert.equal(calls, 1);

  const syncDelays = [];
  let syncCalls = 0;
  renameSyncWithRetry('a', 'b', {
    platform: 'win32',
    baseDelayMs: 5,
    sleepFn: ms => syncDelays.push(ms),
    renameFn: () => {
      syncCalls++;
      if (syncCalls === 1) throw Object.assign(new Error('access'), { code: 'EACCES' });
    },
  });
  assert.equal(syncCalls, 2);
  assert.deepEqual(syncDelays, [5]);
});

test('fs-atomic writes files atomically without leaving temp files and reads bounded UTF-8 text safely', async t => {
  const dir = await makeTemp('agentdeck-atomic-');
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  const asyncFile = path.join(dir, 'async.txt');
  await atomicWriteFile(asyncFile, '你好，世界', { encoding: 'utf8', sync: true });
  assert.equal(await fsp.readFile(asyncFile, 'utf8'), '你好，世界');

  const syncFile = path.join(dir, 'sync.txt');
  atomicWriteFileSync(syncFile, '第一版', { encoding: 'utf8' });
  atomicWriteFileSync(syncFile, '第二版', { encoding: 'utf8' });
  assert.equal(fs.readFileSync(syncFile, 'utf8'), '第二版');

  const leftover = (await fsp.readdir(dir)).filter(name => name.endsWith('.tmp'));
  assert.deepEqual(leftover, []);

  // Multi-byte UTF-8 truncation must not leave a trailing U+FFFD replacement char.
  const utf8File = path.join(dir, 'utf8.txt');
  await fsp.writeFile(utf8File, '中'.repeat(10), 'utf8');
  const sliced = readBoundedTextSync(utf8File, 11);
  assert.equal(sliced.truncated, true);
  assert.equal(sliced.text, '中'.repeat(3));
  assert.equal(sliced.text.includes('\uFFFD'), false);

  const exact = readBoundedTextSync(utf8File, 30);
  assert.equal(exact.truncated, false);
  assert.equal(exact.text, '中'.repeat(10));

  // Reject directory junction (non-regular file / symlink).
  const targetDir = path.join(dir, 'target-dir');
  const linkDir = path.join(dir, 'linked-dir');
  await fsp.mkdir(targetDir);
  await fsp.symlink(targetDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => readBoundedTextSync(linkDir, 100), error => error.code === 'EINVAL');
});

test('global-instructions writes atomically, bounds oversized project AGENTS.md, and rejects symlinked AGENT.md', async t => {
  const dir = await makeTemp('agentdeck-gi-p5-');
  const projectDir = path.join(dir, 'project');
  await fsp.mkdir(projectDir);
  const store = new Store(path.join(dir, 'state.sqlite'));
  const gi = createGlobalInstructions(store, dir);
  t.after(() => { store.close(); return fsp.rm(dir, { recursive: true, force: true }); });

  gi.save({ content: '规范 A', applyToTeam: true, applyToFreeChat: true, readProjectAgentsMd: true });
  gi.save({ content: '规范 B' });
  assert.equal(gi.read().content, '规范 B');
  assert.deepEqual((await fsp.readdir(dir)).filter(name => name.endsWith('.tmp')), []);

  const huge = '规'.repeat(MAX_PROJECT_PROMPT + 5000);
  await fsp.writeFile(path.join(projectDir, 'AGENTS.md'), huge, 'utf8');
  const loaded = gi.readProjectAgents(projectDir);
  assert.ok(loaded);
  assert.equal(loaded.name, 'AGENTS.md');
  assert.ok(loaded.text.endsWith('…（已截断）'));
  assert.ok(loaded.text.length <= MAX_PROJECT_PROMPT + 10);

  // Verify symlinked AGENT.md is ignored on read and rejected on save when file symlinks are permitted.
  const outside = path.join(dir, 'outside.md');
  await fsp.writeFile(outside, '外部机密', 'utf8');
  const agentPath = path.join(dir, 'AGENT.md');
  await fsp.rm(agentPath, { force: true });
  let symlinked = false;
  try {
    await fsp.symlink(outside, agentPath, 'file');
    symlinked = true;
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error?.code)) throw error;
  }
  if (symlinked) {
    assert.equal(gi.read().exists, false);
    assert.throws(() => gi.save({ content: '覆盖尝试' }), /符号链接/);
  }
});

test('process-tree terminates live child and awaitChildClose bounds unresponsive processes', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    windowsHide: true,
    stdio: 'ignore',
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  const result = await awaitChildClose(child, closed, 150, 4000);
  assert.equal(result.timedOut, true);
  assert.equal(result.exited, true);
  // Idempotent on already-exited child.
  await terminateProcessTree(child);
});

test('PartitionPool and LocalBrowser reuse bounded partitions and clean session state on close', async () => {
  const pool = new PartitionPool('agentdeck-test');
  const p0 = pool.acquire();
  const p1 = pool.acquire();
  assert.equal(p0, 'agentdeck-test-0');
  assert.equal(p1, 'agentdeck-test-1');
  await pool.release(p0, null);
  await pool.release(p0, null); // duplicate release ignored
  assert.equal(pool.acquire(), 'agentdeck-test-0');

  const events = [];
  const createdPartitions = [];
  class FakeWindow extends EventEmitter {
    constructor(opts) {
      super();
      createdPartitions.push(opts.webPreferences.partition);
      const session = new EventEmitter();
      session.webRequest = {
        onBeforeRequest(handler) {
          events.push(handler === null ? 'detach-before-request' : 'attach-before-request');
        },
      };
      session.setPermissionRequestHandler = () => {};
      session.setPermissionCheckHandler = () => {};
      session.clearStorageData = async () => { events.push('clear-storage'); };
      session.clearCache = async () => { events.push('clear-cache'); };
      const origRemoveAll = session.removeAllListeners.bind(session);
      session.removeAllListeners = name => {
        if (name === 'will-download') events.push('remove-will-download');
        return origRemoveAll(name);
      };
      this.webContents = Object.assign(new EventEmitter(), {
        session,
        setWindowOpenHandler() {},
      });
      this.destroyed = false;
    }
    removeMenu() {}
    isDestroyed() { return this.destroyed; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit('closed');
    }
  }

  const browser = new LocalBrowser(FakeWindow);
  for (let i = 0; i < 5; i++) {
    const win = browser.create('http://127.0.0.1:4173/', false);
    win.destroy();
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(createdPartitions, [
    'agentdeck-local-0',
    'agentdeck-local-0',
    'agentdeck-local-0',
    'agentdeck-local-0',
    'agentdeck-local-0',
  ]);
  assert.ok(events.includes('detach-before-request'));
  assert.ok(events.includes('remove-will-download'));
  assert.ok(events.includes('clear-storage'));
  assert.ok(events.includes('clear-cache'));

  const wA = browser.create('http://127.0.0.1:4173/', false);
  const wB = browser.create('http://127.0.0.1:4173/', false);
  assert.notEqual(createdPartitions.at(-2), createdPartitions.at(-1));
  assert.deepEqual(createdPartitions.slice(-2).sort(), ['agentdeck-local-0', 'agentdeck-local-1']);
  wA.destroy();
  wB.destroy();
});

test('ProjectPreview.revoke invalidates only the revoked project including deleted directories', async t => {
  const dir = await makeTemp('agentdeck-preview-revoke-');
  const projA = path.join(dir, 'a');
  const projB = path.join(dir, 'b');
  await fsp.mkdir(projA);
  await fsp.mkdir(projB);
  await fsp.writeFile(path.join(projA, 'index.html'), '<p>A</p>');
  await fsp.writeFile(path.join(projB, 'index.html'), '<p>B</p>');

  const preview = new ProjectPreview();
  t.after(async () => {
    await preview.close();
    await fsp.rm(dir, { recursive: true, force: true });
  });

  const openA = await preview.open(projA);
  const openB = await preview.open(projB);
  assert.equal(preview.allowsFrameUrl(openA.url), true);
  assert.equal(preview.allowsFrameUrl(openB.url), true);

  await fsp.rm(projA, { recursive: true, force: true });
  assert.equal(await preview.revoke(projA), true);
  assert.equal(await preview.revoke(projA), false);
  assert.equal(preview.allowsFrameUrl(openA.url), false);
  assert.equal((await fetch(openA.url)).status, 404);
  assert.equal(preview.allowsFrameUrl(openB.url), true);
  assert.equal((await fetch(openB.url)).status, 200);
});

test('ProjectVerification prunes oldest jpg images by count and bytes without touching cold threads and deletes UUIDs only', async t => {
  const dir = await makeTemp('agentdeck-verify-prune-');
  const imagesDir = path.join(dir, 'verification-images');
  await fsp.mkdir(imagesDir, { recursive: true });
  t.after(() => fsp.rm(dir, { recursive: true, force: true }));

  const fakeEngine = {
    store: {
      threads: {
        values() { throw new Error('pruneImages must not wake cold threads'); },
      },
    },
  };
  const verification = new ProjectVerification({ engine: fakeEngine, commands: {}, browser: {}, dataDir: dir });

  const id1 = '11111111-1111-4111-8111-111111111111';
  const id2 = '22222222-2222-4222-8222-222222222222';
  const id3 = '33333333-3333-4333-8333-333333333333';
  const base = Date.now() - 10000;
  for (const [index, id] of [id1, id2, id3].entries()) {
    const file = path.join(imagesDir, `${id}.jpg`);
    await fsp.writeFile(file, Buffer.alloc(100, index + 1));
    const time = new Date(base + index * 2000);
    await fsp.utimes(file, time, time);
  }
  await fsp.writeFile(path.join(imagesDir, 'keep.txt'), 'not a jpg');

  const countPrune = await verification.pruneImages({ maxImages: 2, maxImageBytes: 1000 });
  assert.equal(countPrune.removed, 1);
  assert.equal(countPrune.kept, 2);
  assert.equal(fs.existsSync(path.join(imagesDir, `${id1}.jpg`)), false);
  assert.equal(fs.existsSync(path.join(imagesDir, `${id2}.jpg`)), true);
  assert.equal(fs.existsSync(path.join(imagesDir, `${id3}.jpg`)), true);
  assert.equal(fs.existsSync(path.join(imagesDir, 'keep.txt')), true);

  const bytePrune = await verification.pruneImages({ maxImages: 10, maxImageBytes: 150 });
  assert.equal(bytePrune.removed, 1);
  assert.equal(bytePrune.kept, 1);
  assert.equal(fs.existsSync(path.join(imagesDir, `${id2}.jpg`)), false);
  assert.equal(fs.existsSync(path.join(imagesDir, `${id3}.jpg`)), true);

  await verification.deleteImages(['../keep', id3, 'not-a-uuid']);
  assert.equal(fs.existsSync(path.join(imagesDir, `${id3}.jpg`)), false);
  assert.equal(fs.existsSync(path.join(imagesDir, 'keep.txt')), true);
});
