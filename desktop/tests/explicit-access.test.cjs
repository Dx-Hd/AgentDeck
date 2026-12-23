'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveDispatchPermissions } = require('../core/dispatch-permissions.cjs');
const { runPermissionPolicy } = require('../core/permission-policy.cjs');
const { isReviewRole, mentions } = require('../core/role-mentions.cjs');
const { Engine } = require('../core/engine.cjs');
const { Store } = require('../core/store.cjs');

const roles = [
  { id: 'manager', name: '项目经理', access: 'read', provider: 'codex' },
  { id: 'developer', name: '开发工程师', access: 'write', provider: 'codex' },
  { id: 'reviewer', name: '审查员', access: 'read', provider: 'codex' },
];

test('explicitAccess read/write bypasses regex heuristics while preserving hard security bounds', async () => {
  const { dispatchPreview } = await import('../ui/dispatch-preview.mjs');
  const writePrompt = '@开发工程师 @审查员 请修复 README.md。';
  const readRes = resolveDispatchPermissions(writePrompt, roles, { explicitAccess: 'read' });
  assert.equal(readRes.reviewOnly, true);
  assert.equal(readRes.explicitAccess, 'read');

  const readPrompt = '@开发工程师 请只读分析当前架构。';
  const writeRes = resolveDispatchPermissions(readPrompt, roles, { explicitAccess: 'write' });
  assert.equal(writeRes.reviewOnly, false);
  assert.equal(writeRes.explicitAccess, 'write');

  // Hard bounds: aside/inbox/device and named file requests always override explicitAccess: 'write'.
  for (const kind of ['aside', 'inbox', 'device']) {
    const bound = resolveDispatchPermissions(writePrompt, roles, { source: { kind }, explicitAccess: 'write' });
    assert.equal(bound.reviewOnly, true);
    assert.equal(bound.explicitAccess, undefined);
  }
  const namedPrompt = '@开发工程师 @审查员 请在 delivery.txt 更新交付内容。acceptance.cjs 是独立验收条件，请不要修改。';
  const namedRead = resolveDispatchPermissions(namedPrompt, roles, { explicitAccess: 'read' });
  assert.equal(namedRead.reviewOnly, true);
  assert.equal(namedRead.explicitAccess, 'read');
  assert.equal(namedRead.namedRequest, null);
  const named = resolveDispatchPermissions(namedPrompt, roles, { explicitAccess: 'write' });
  assert.equal(named.reviewOnly, true);
  assert.ok(named.namedRequest);

  // Preview reflects explicit modes.
  const previewRead = dispatchPreview({ text: writePrompt, roles, explicitAccess: 'read' });
  assert.equal(previewRead.permission.kind, 'round-read-only');
  assert.equal(previewRead.permission.explicit, true);
  assert.equal(previewRead.access, '只读');

  const previewWrite = dispatchPreview({ text: readPrompt, roles, explicitAccess: 'write' });
  assert.equal(previewWrite.permission.kind, 'explicit-write');
  assert.equal(previewWrite.access, '可直接修改项目');

  // role-mentions stays lightweight and accurate.
  assert.equal(isReviewRole(roles[2]), true);
  assert.equal(isReviewRole(roles[1]), false);
  assert.deepEqual(mentions(writePrompt, roles), ['developer', 'reviewer']);
});

test('runPermissionPolicy memoization returns cloned arrays without cross-caller mutation', () => {
  const prompt = '@开发工程师 请修改 README.md，完成后仅审查员保持只读。';
  const first = runPermissionPolicy(prompt);
  first.restrictedRoleIds.push('mutated');
  const second = runPermissionPolicy(prompt);
  assert.ok(!second.restrictedRoleIds.includes('mutated'));
});

test('Engine.send enforces explicitAccess read/write while preserving role access ceilings', async t => {
  const project = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'ad-explicit-access-')));
  t.after(() => fs.rm(project, { recursive: true, force: true }));
  const store = new Store(':memory:');
  const engine = new Engine(store, {
    listModels: async () => ({ models: [{ id: 'm1' }], defaultModel: 'm1' }),
    runStep: async () => ({ text: 'ok' }),
  });
  t.after(async () => { await engine.stop(); store.close(); });
  await engine.setProject(project);

  const r1 = await engine.send({ text: '@开发工程师 修改 README.md。', explicitAccess: 'read' });
  const run1 = engine.resolve(r1).run;
  assert.equal(run1.reviewOnly, true);
  assert.equal(run1.explicitAccess, 'read');

  const r2 = await engine.send({ text: '@开发工程师 @审查员 只读分析。', explicitAccess: 'write' });
  const run2 = engine.resolve(r2).run;
  assert.equal(run2.reviewOnly, false);
  assert.equal(run2.explicitAccess, 'write');
  assert.equal(run2.roles.find(role => role.id === 'reviewer').access, 'read');
  assert.equal(run2.roles.find(role => role.id === 'developer').access, 'write');
});
