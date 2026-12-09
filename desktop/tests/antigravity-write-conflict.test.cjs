'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const fileCommit = require('../core/antigravity-file-commit.cjs');
const {
  antigravityWriteConflictReceiptReason,
  antigravityWriteConflictReasonLabel,
  antigravityConfirmedWriteConflictPaths,
} = require('../core/provider-errors.cjs');

async function tempDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-conflict-'));
  const real = await fs.realpath(dir);
  t.after(async () => {
    await fs.rm(real, { recursive: true, force: true });
  });
  return real;
}

test('inspect, versionDifference, and commit classify real file conflict reasons', async t => {
  const dir = await tempDir(t);

  // 1. 原来不存在后创建 -> appeared
  const createdFile = path.join(dir, 'created.txt');
  const beforeCreate = await fileCommit.inspect(createdFile);
  assert.equal(beforeCreate.file, null);
  await fs.writeFile(createdFile, 'hello\n', 'utf8');
  const afterCreate = await fileCommit.inspect(createdFile);
  assert.equal(fileCommit.sameVersion(beforeCreate, afterCreate), false);
  assert.equal(fileCommit.versionDifference(beforeCreate, afterCreate), 'appeared');
  assert.equal(fileCommit.versionDifference(undefined, afterCreate), '');
  assert.equal(fileCommit.versionDifference({ directories: beforeCreate.directories }, afterCreate), '');
  if (process.platform === 'win32' && /^[a-z]:\\/i.test(createdFile)) {
    await assert.rejects(
      fileCommit.commit(createdFile, beforeCreate, Buffer.from('draft\n'), () => false, () => true),
      error => error.code === 'ACP_WRITE_CONFLICT' && error.conflictReason === 'appeared'
    );
  }
  assert.equal(await fs.readFile(createdFile, 'utf8'), 'hello\n');

  // 2. 同父路径写入不同字节 -> content-changed
  const contentFile = path.join(dir, 'content.txt');
  await fs.writeFile(contentFile, 'alpha\n', 'utf8');
  const beforeContent = await fileCommit.inspect(contentFile);
  await fs.writeFile(contentFile, 'bravo\n', 'utf8');
  const afterContent = await fileCommit.inspect(contentFile);
  assert.equal(fileCommit.sameVersion(beforeContent, afterContent), false);
  assert.equal(fileCommit.versionDifference(beforeContent, afterContent), 'content-changed');
  if (process.platform === 'win32' && /^[a-z]:\\/i.test(contentFile)) {
    await assert.rejects(
      fileCommit.commit(contentFile, beforeContent, Buffer.from('draft\n'), () => false, () => true),
      error => error.code === 'ACP_WRITE_CONFLICT' && error.conflictReason === 'content-changed'
    );
  }
  assert.equal(await fs.readFile(contentFile, 'utf8'), 'bravo\n');

  // 3. 仅改时间且字节相同 -> version-changed
  const touchedFile = path.join(dir, 'touched.txt');
  await fs.writeFile(touchedFile, 'same-bytes\n', 'utf8');
  const beforeTouch = await fileCommit.inspect(touchedFile);
  const stat = await fs.stat(touchedFile);
  const nextTime = new Date(stat.mtimeMs + 5000);
  await fs.utimes(touchedFile, nextTime, nextTime);
  const afterTouch = await fileCommit.inspect(touchedFile);
  assert.equal(fileCommit.sameVersion(beforeTouch, afterTouch), false);
  assert.equal(fileCommit.versionDifference(beforeTouch, afterTouch), 'version-changed');
  assert.equal(fileCommit.versionDifference({ ...beforeTouch, file: { version: beforeTouch.file.version } }, afterTouch), '');
  if (process.platform === 'win32' && /^[a-z]:\\/i.test(touchedFile)) {
    await assert.rejects(
      fileCommit.commit(touchedFile, beforeTouch, Buffer.from('draft\n'), () => false, () => true),
      error => error.code === 'ACP_WRITE_CONFLICT' && error.conflictReason === 'version-changed'
    );
  }
  assert.equal(await fs.readFile(touchedFile, 'utf8'), 'same-bytes\n');
  assert.equal(fileCommit.sameVersion(afterTouch, await fileCommit.inspect(touchedFile)), true);

  // 4. 目标消失 -> disappeared
  const deletedFile = path.join(dir, 'deleted.txt');
  await fs.writeFile(deletedFile, 'gone\n', 'utf8');
  const beforeDelete = await fileCommit.inspect(deletedFile);
  await fs.rm(deletedFile);
  const afterDelete = await fileCommit.inspect(deletedFile);
  assert.equal(afterDelete.file, null);
  assert.equal(fileCommit.sameVersion(beforeDelete, afterDelete), false);
  assert.equal(fileCommit.versionDifference(beforeDelete, afterDelete), 'disappeared');
  if (process.platform === 'win32' && /^[a-z]:\\/i.test(deletedFile)) {
    await assert.rejects(
      fileCommit.commit(deletedFile, beforeDelete, Buffer.from('draft\n'), () => false, () => true),
      error => error.code === 'ACP_WRITE_CONFLICT' && error.conflictReason === 'disappeared'
    );
  }
  await assert.rejects(fs.stat(deletedFile), { code: 'ENOENT' });

  // 5. 父目录路径身份不同 -> parent-changed
  const parentDir = path.join(dir, 'parent');
  const nestedFile = path.join(parentDir, 'target.txt');
  await fs.mkdir(parentDir);
  await fs.writeFile(nestedFile, 'nested\n', 'utf8');
  const beforeParent = await fileCommit.inspect(nestedFile);
  await fs.rename(parentDir, path.join(dir, 'previous-parent'));
  await fs.mkdir(parentDir);
  await fs.writeFile(nestedFile, 'nested\n', 'utf8');
  const afterParent = await fileCommit.inspect(nestedFile);
  assert.equal(fileCommit.sameVersion(beforeParent, afterParent), false);
  assert.equal(fileCommit.versionDifference(beforeParent, afterParent), 'parent-changed');
});

test('conflict reason whitelist rejects tool-reported, legacy, and unsafe values', () => {
  const cases = [
    ['appeared', '具体变化：目标文件原本不存在，现已出现'],
    ['disappeared', '具体变化：目标文件已消失'],
    ['parent-changed', '具体变化：父目录路径身份已变化'],
    ['content-changed', '具体变化：文件内容已变化'],
    ['version-changed', '具体变化：字节相同但文件版本已变化'],
    ['', '具体变化未知'],
    ['unknown-reason', '具体变化未知'],
    ['__proto__', '具体变化未知'],
  ];
  for (const [reason, expected] of cases) {
    assert.equal(antigravityWriteConflictReasonLabel(reason), expected);
  }

  // Tool-reported records must never become confirmed evidence.
  assert.equal(antigravityWriteConflictReceiptReason({
    toolCallId: 'call-1',
    kinds: ['edit'],
    status: 'conflict',
    conflictStage: 'permission-check',
    conflictReason: 'content-changed',
    paths: ['desktop/core/provider-errors.cjs'],
  }), '');

  // Legacy round-332 receipt without conflictReason stays unknown.
  const step = {
    state: 'failed',
    provider: 'antigravity',
    failure: { kind: 'empty', observedPermissionDenial: true, denialReasons: ['write-conflict'] },
    unverifiedFileChanges: [
      { status: 'conflict', conflictStage: 'permission-check', paths: ['desktop/core/provider-errors.cjs'] },
      { status: 'conflict', conflictStage: 'commit-write', conflictReason: 'content-changed', paths: ['desktop/ui/TaskBoard.jsx'] },
      { status: 'conflict', conflictStage: 'permission-check', conflictReason: 'sha256:abc', paths: ['desktop/ui/Conversation.jsx'] },
      { status: 'conflict', conflictReason: 'disappeared', paths: ['desktop/core/task-board.cjs'] },
      { toolCallId: 'reported', kinds: ['edit'], status: 'conflict', conflictStage: 'commit-write', conflictReason: 'appeared', paths: ['desktop/core/ignored.cjs'] },
    ],
  };
  assert.deepEqual(
    antigravityConfirmedWriteConflictPaths(step).map(({ relative, stage, reason }) => ({ relative, stage, reason })),
    [
      { relative: 'desktop/core/provider-errors.cjs', stage: 'permission-check', reason: '' },
      { relative: 'desktop/ui/TaskBoard.jsx', stage: 'commit-write', reason: 'content-changed' },
      { relative: 'desktop/ui/Conversation.jsx', stage: 'permission-check', reason: '' },
      { relative: 'desktop/core/task-board.cjs', stage: '', reason: '' },
    ]
  );
});
