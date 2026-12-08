'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildReuseQuickDraftText,
  resolveReuseQuickDispatch,
} = require('../core/reuse-quick-dispatch.cjs');

const baseRoles = [
  { id: 'manager', name: '项目经理', provider: 'antigravity', access: 'read', enabled: true },
  { id: 'developer', name: '开发工程师', provider: 'codex', access: 'write', enabled: true },
  { id: 'reviewer', name: '审查员', provider: 'codex', access: 'read', enabled: true },
  { id: 'rev2', name: '验收员', provider: 'codex', access: 'read', enabled: true },
  { id: 'designer', name: '交互设计师', provider: 'antigravity', access: 'read', enabled: true },
];

const baseTools = [
  { id: 'codex', available: true },
  { id: 'antigravity', available: true },
];

function quickThread(revRoleId = 'reviewer', revRoleName = '审查员', extraRuns = []) {
  return {
    id: 'thread-1',
    runs: [
      {
        id: 'run-1',
        quickDevelopReview: true,
        mentions: ['developer', revRoleId],
        roles: [
          { id: 'developer', name: '开发工程师', access: 'write' },
          { id: revRoleId, name: revRoleName, access: 'read' },
        ],
        steps: [
          { id: 's1', kind: 'work', roleId: 'developer', roleName: '开发工程师' },
          { id: 's2', kind: 'review', roleId: revRoleId, roleName: revRoleName },
          { id: 's3', kind: 'summary', roleId: 'manager', roleName: '项目经理' },
        ],
      },
      ...extraRuns,
    ],
  };
}

test('resolveReuseQuickDispatch only allows reuse when the latest run in thread used quickDevelopReview', () => {
  assert.equal(resolveReuseQuickDispatch({ thread: null, roles: baseRoles, tools: baseTools }), null);
  assert.equal(resolveReuseQuickDispatch({ thread: { id: 't', runs: [{ id: 'r1' }] }, roles: baseRoles, tools: baseTools }), null);

  const olderQuickLatestNormal = quickThread('reviewer', '审查员', [
    {
      id: 'run-2',
      quickDevelopReview: false,
      mentions: ['developer'],
      steps: [{ id: 's4', kind: 'work', roleId: 'developer', roleName: '开发工程师' }],
    },
  ]);
  assert.equal(
    resolveReuseQuickDispatch({ thread: olderQuickLatestNormal, roles: baseRoles, allRoles: baseRoles, tools: baseTools }),
    null,
  );
});

test('resolveReuseQuickDispatch maps latest quick run by role ID to current project role names and permissions', () => {
  const renamedRoles = baseRoles.map(role => {
    if (role.id === 'developer') return { ...role, name: '全栈开发' };
    if (role.id === 'reviewer') return { ...role, name: '质量门禁' };
    return role;
  });
  const result = resolveReuseQuickDispatch({
    thread: quickThread('reviewer', '审查员'),
    text: '',
    roles: renamedRoles,
    allRoles: renamedRoles,
    tools: baseTools,
  });
  assert.equal(result.available, true);
  assert.equal(result.devRole.id, 'developer');
  assert.equal(result.devRole.name, '全栈开发');
  assert.equal(result.revRole.id, 'reviewer');
  assert.equal(result.revRole.name, '质量门禁');

  const draft = buildReuseQuickDraftText('', result.devRole, result.revRole, renamedRoles);
  assert.equal(draft.text, '@全栈开发 @质量门禁 ');
  assert.equal(draft.caret, draft.text.length);
});

test('buildReuseQuickDraftText preserves existing draft text and avoids duplicate mentions', () => {
  const dev = baseRoles[1];
  const rev = baseRoles[2];

  const withBody = buildReuseQuickDraftText('请修复登录按钮样式', dev, rev, baseRoles);
  assert.equal(withBody.text, '@开发工程师 @审查员 请修复登录按钮样式');

  const withOneMention = buildReuseQuickDraftText('请 @开发工程师 修复按钮', dev, rev, baseRoles);
  assert.equal(withOneMention.text, '@审查员 请 @开发工程师 修复按钮');

  const withBothMentions = buildReuseQuickDraftText('@开发工程师 @审查员 请修复按钮', dev, rev, baseRoles);
  assert.equal(withBothMentions.text, '@开发工程师 @审查员 请修复按钮');

  const whitespace = buildReuseQuickDraftText('\n  ', dev, rev, baseRoles);
  assert.equal(whitespace.text, '@开发工程师 @审查员\n  ');
});

test('reuse validates the resulting draft against the normal dispatch permissions', () => {
  const input = {
    thread: quickThread('reviewer', '审查员'),
    roles: baseRoles,
    allRoles: baseRoles,
    tools: baseTools,
  };
  const protectedDraft = resolveReuseQuickDispatch({ ...input, text: '保留现有包名 team.v2 并完成修复。' });
  assert.equal(protectedDraft.available, false);
  assert.match(protectedDraft.reason, /具名文件保护范围/u);
  const reviewOnlyRole = resolveReuseQuickDispatch({
    ...input, text: '请修改 AgentDeck，在对话界面新增「按钮」入口。审查员保持只读。',
  });
  assert.equal(reviewOnlyRole.available, true);
  const unfinishedMention = resolveReuseQuickDispatch({ ...input, text: '@未选择 请修复按钮。' });
  assert.equal(unfinishedMention.available, false);
  assert.match(unfinishedMention.reason, /从职位列表中选择/u);
});

test('resolveReuseQuickDispatch reports disabled roles, non-review rename, active run, other mentions, and permission blocks', () => {
  const thread = quickThread('rev2', '验收员');

  const running = resolveReuseQuickDispatch({
    thread,
    roles: baseRoles,
    allRoles: baseRoles,
    tools: baseTools,
    activeRun: { id: 'run-3', state: 'running' },
  });
  assert.equal(running.available, false);
  assert.match(running.reason, /正在执行/);

  const withoutRev2 = baseRoles.filter(role => role.id !== 'rev2');
  const disabled = resolveReuseQuickDispatch({
    thread,
    roles: withoutRev2,
    allRoles: baseRoles,
    tools: baseTools,
  });
  assert.equal(disabled.available, false);
  assert.match(disabled.reason, /验收员.*停用或未纳入/);

  const nonReviewRenamed = baseRoles.map(role => (role.id === 'rev2' ? { ...role, name: '普通助手' } : role));
  const notReviewerAnymore = resolveReuseQuickDispatch({
    thread,
    roles: nonReviewRenamed,
    allRoles: nonReviewRenamed,
    tools: baseTools,
  });
  assert.equal(notReviewerAnymore.available, false);
  assert.match(notReviewerAnymore.reason, /普通助手.*不是审查职位/);

  const readOnlyDev = baseRoles.map(role => (role.id === 'developer' ? { ...role, access: 'read' } : role));
  const noWrite = resolveReuseQuickDispatch({
    thread,
    roles: readOnlyDev,
    allRoles: readOnlyDev,
    tools: baseTools,
  });
  assert.equal(noWrite.available, false);
  assert.match(noWrite.reason, /写入权限/);

  const otherMention = resolveReuseQuickDispatch({
    thread,
    text: '@交互设计师 请看看布局',
    roles: baseRoles,
    allRoles: baseRoles,
    tools: baseTools,
  });
  assert.equal(otherMention.available, false);
  assert.match(otherMention.reason, /交互设计师/);

  const readOnlyDraft = resolveReuseQuickDispatch({
    thread,
    text: '本轮只读，不要修改文件',
    roles: baseRoles,
    allRoles: baseRoles,
    tools: baseTools,
  });
  assert.equal(readOnlyDraft.available, false);
  assert.match(readOnlyDraft.reason, /只读/);

  const noDelegationDraft = resolveReuseQuickDispatch({
    thread,
    text: '禁止委派，修复问题。',
    roles: baseRoles,
    allRoles: baseRoles,
    tools: baseTools,
  });
  assert.equal(noDelegationDraft.available, false);
  assert.match(noDelegationDraft.reason, /禁止协作/);
});
