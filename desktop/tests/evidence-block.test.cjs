'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  EVIDENCE_BLOCK_START,
  EVIDENCE_BLOCK_END,
  maskReferenceEvidenceBlocks,
  compactReferenceEvidenceBlocks,
} = require('../core/evidence-block.cjs');
const {
  mentions,
  runPermissionPolicy,
  noDelegation,
} = require('../core/permission-policy.cjs');
const { namedFileRequest } = require('../core/named-file-request.cjs');
const { resolveDispatchPermissions } = require('../core/dispatch-permissions.cjs');

const roles = [
  { id: 'manager', name: '项目经理', access: 'read', enabled: true },
  { id: 'developer', name: '开发工程师', access: 'write', enabled: true },
  { id: 'reviewer', name: '审查员', access: 'read', enabled: true },
];

test('compactReferenceEvidenceBlocks 省去已闭合块内填充空格并保留原换行与块外指令', () => {
  const source = [
    '@开发工程师 请修复问题。',
    EVIDENCE_BLOCK_START,
    '本轮只读，禁止修改 package.json',
    '第二行证据内容\r',
    EVIDENCE_BLOCK_END,
    '审查员保持只读。',
  ].join('\n');

  const masked = maskReferenceEvidenceBlocks(source);
  const compacted = compactReferenceEvidenceBlocks(source);

  assert.equal(masked.length, source.length);
  assert.equal(compacted, '@开发工程师 请修复问题。\n\n\n\r\n\n审查员保持只读。');
  assert.deepEqual(runPermissionPolicy(compacted), runPermissionPolicy(masked));
  assert.deepEqual(mentions(compacted, roles), mentions(masked, roles));
  assert.equal(noDelegation(compacted), noDelegation(masked));
});

test('compactReferenceEvidenceBlocks 保持未闭合块、嵌套块与块外指令按现有规则处理', () => {
  const unclosed = [
    '@开发工程师 请修复问题。',
    EVIDENCE_BLOCK_START,
    '本轮只读',
  ].join('\n');
  assert.equal(compactReferenceEvidenceBlocks(unclosed), unclosed);
  assert.equal(runPermissionPolicy(unclosed).reviewOnly, true);

  const nestedClosed = [
    '@开发工程师 请修复问题。',
    EVIDENCE_BLOCK_START,
    '外层第一行',
    EVIDENCE_BLOCK_START,
    '内层证据',
    EVIDENCE_BLOCK_END,
    '内层结束后的外层内容：本轮只读，禁止修改 package.json',
    EVIDENCE_BLOCK_END,
    '请仅修改提示语后结束。',
  ].join('\n');
  assert.equal(
    compactReferenceEvidenceBlocks(nestedClosed),
    '@开发工程师 请修复问题。\n\n\n\n\n\n\n\n请仅修改提示语后结束。'
  );
  assert.equal(runPermissionPolicy(nestedClosed).reviewOnly, false);
  assert.equal(namedFileRequest(nestedClosed), null);

  const nestedUnclosed = [
    '@开发工程师 请修复问题。',
    EVIDENCE_BLOCK_START,
    EVIDENCE_BLOCK_START,
    '内层闭合',
    EVIDENCE_BLOCK_END,
    '外层未闭合中的本轮只读',
  ].join('\n');
  assert.equal(compactReferenceEvidenceBlocks(nestedUnclosed), nestedUnclosed);
  assert.equal(runPermissionPolicy(nestedUnclosed).reviewOnly, true);
});

test('多段已闭合历史证据块交错时仍精确保留具名文件保护的位置索引与授权判断', () => {
  const edit = '请在 delivery.txt 更新交付内容，并让唯一页面调用该函数。';
  const source = [
    EVIDENCE_BLOCK_START,
    '历史证据一：不要修改 src/fake.js，请在 src/other.js 更新。',
    EVIDENCE_BLOCK_END,
    edit,
    EVIDENCE_BLOCK_START,
    '历史证据二：禁止修改 desktop/main.cjs。\n本轮只读。',
    EVIDENCE_BLOCK_END,
    'acceptance.cjs 是独立验收条件，请不要修改。',
  ].join('\n');

  const request = namedFileRequest(source);
  assert.ok(request);
  assert.equal(request.eligible, true);
  assert.equal(request.protected.length, 1);
  assert.equal(request.protected[0].path, 'acceptance.cjs');
  assert.equal(source.slice(request.protected[0].start, request.protected[0].end), 'acceptance.cjs');

  assert.equal(request.allowed.length, 1);
  assert.equal(request.allowed[0].path, 'delivery.txt');
  assert.equal(source.slice(request.allowed[0].start, request.allowed[0].end), 'delivery.txt');

  assert.deepEqual(request.clause, {
    start: source.indexOf(edit) + edit.length,
    end: source.lastIndexOf('。'),
  });
  assert.ok(request.page);
  assert.equal(source.slice(request.page.start, request.page.end), '并让唯一页面调用该函数');

  const permission = resolveDispatchPermissions(source, roles);
  assert.equal(permission.reviewOnly, true);
  assert.deepEqual(permission.namedRequest, request);
});
