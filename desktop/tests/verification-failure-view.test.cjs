'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const windowsUiSuites = require('../core/windows-ui-suites.cjs');
const { reviewReceiptSummary } = require('../core/project-test-log.cjs');

let reviewFailureItems;
test.before(async () => {
  const mod = await import(pathToFileURL(path.resolve(__dirname, '../ui/verification-view.mjs')).href);
  reviewFailureItems = mod.reviewFailureItems;
});

function buildWindowsUiBlock(exitCode, overrides = {}) {
  return [
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    `[Windows UI] 检查汇总（${windowsUiSuites.length} 套）`,
    ...windowsUiSuites.map(([name]) => `${name} · ${overrides[name] || '通过 · 退出码 0 · 12ms'}`),
    '[Windows UI] 测试前源文件 SHA-256 ' + 'a'.repeat(64),
    '[Windows UI] 测试后源文件 SHA-256 ' + 'a'.repeat(64),
    `[Windows UI] 总退出码 ${exitCode}`,
    `[Review] 阶段 2/2（npm run test:windows-ui）${exitCode ? `未通过（退出码 ${exitCode}）。` : '通过（退出码 0）。'}`,
  ];
}

test('342 failure shape extracts Node reason and real Windows UI failed suites while keeping distinct states', () => {
  const log = [
    '  ✖ node regression in review receipt',
    '[Review] 阶段 1/2（npm test）未通过（退出码 1）。',
    ...buildWindowsUiBlock(1, {
      'smoke-readonly-result-ui.cjs': '失败 · 退出码 1 · 12ms',
      'smoke-tray-overview.cjs': '未执行 · 退出码 未知',
      'smoke-diff-review.cjs': '中断 · 退出码 未知 · 12ms',
    }),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 1）',
    '[Review] Node 统计 总数 780 · 通过 779 · 失败 1 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    `[Review] Windows UI 统计 ${windowsUiSuites.length} 套`,
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');

  const record = {
    id: '82142aba-0d1a-41b5-9e36-2a8904d0c26f',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    log,
  };

  const summary = reviewReceiptSummary(record);
  assert.ok(summary);
  const result = reviewFailureItems(record, summary);
  assert.ok(result);
  assert.equal(result.incompleteBreakdown, false);
  assert.equal(result.skippedSuites, 1);
  assert.equal(result.hasOriginalOutput, true);
  assert.deepEqual(result.items.map((item) => [item.id, item.state, item.statusLabel]), [
    ['node', 'failed', '失败'],
    ['windows-ui:smoke-readonly-result-ui.cjs', 'failed', '失败'],
    ['windows-ui:smoke-diff-review.cjs', 'unverified', '待核实（中断）'],
  ]);
  assert.match(result.items[0].reason, /node regression in review receipt/);
  assert.equal(result.items[0].statsText, '总数 780 · 通过 779 · 失败 1 · 跳过 0');
});

test('passed review receipt does not produce failure details', () => {
  const log = [
    ...buildWindowsUiBlock(0),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 780 · 通过 780 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    `[Review] Windows UI 统计 ${windowsUiSuites.length} 套`,
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');

  const record = {
    id: 'pass-receipt',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
    log,
  };

  assert.ok(reviewReceiptSummary(record));
  assert.equal(reviewFailureItems(record), null);
});

test('old, non-workbench, interrupted, and incomplete receipts do not guess failure details', () => {
  const validFailLog = [
    '  ✖ failing test',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 1）',
    '[Review] Node 统计 总数 10 · 通过 9 · 失败 1 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
    '[Review] Windows UI 统计 未执行',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');

  const legacyUnbound = {
    id: 'legacy-1',
    kind: 'test',
    scriptId: 'npm:test:review',
    state: 'failed',
    exitCode: 1,
    log: validFailLog,
  };
  assert.equal(reviewReceiptSummary(legacyUnbound), null);
  assert.equal(reviewFailureItems(legacyUnbound), null);

  const nonReviewScript = {
    id: 'other-1',
    kind: 'test',
    scriptId: 'npm:test',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    log: validFailLog,
  };
  assert.equal(reviewReceiptSummary(nonReviewScript), null);
  assert.equal(reviewFailureItems(nonReviewScript), null);

  const interrupted = {
    id: 'interrupted-1',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'interrupted',
    log: 'partial output without summary',
  };
  assert.equal(reviewReceiptSummary(interrupted), null);
  assert.equal(reviewFailureItems(interrupted), null);

  const incompleteLog = {
    id: 'incomplete-1',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    log: 'old format log without [Review] 分项摘要',
  };
  assert.equal(reviewReceiptSummary(incompleteLog), null);
  assert.equal(reviewFailureItems(incompleteLog), null);
});
