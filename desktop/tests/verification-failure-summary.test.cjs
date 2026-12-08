'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const windowsUiSuites = require('../core/windows-ui-suites.cjs');

async function loadView() {
  return import('../ui/verification-view.mjs');
}

function makeWindowsSummary(exitCode, overrides = {}) {
  return [
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    `[Windows UI] 检查汇总（${windowsUiSuites.length} 套）`,
    ...windowsUiSuites.map(([name]) => `${name} · ${overrides[name] || '通过 · 退出码 0 · 12ms'}`),
    '[Windows UI] 测试前源文件 SHA-256 ' + 'a'.repeat(64),
    '[Windows UI] 测试后源文件 SHA-256 ' + 'a'.repeat(64),
    '[Windows UI] 总退出码 ' + exitCode,
    `[Review] 阶段 2/2（npm run test:windows-ui）${exitCode ? '未通过（退出码 1）。' : '通过（退出码 0）。'}`,
  ];
}

test('formatFailureReceiptSummary returns empty string for non-failed or legacy receipts without real id', async () => {
  const { formatFailureReceiptSummary } = await loadView();
  assert.equal(formatFailureReceiptSummary(null), '');
  assert.equal(formatFailureReceiptSummary({ id: 'pass-1', kind: 'test', state: 'passed', exitCode: 0 }), '');
  assert.equal(formatFailureReceiptSummary({ id: 'int-1', kind: 'test', state: 'interrupted', log: 'RAW' }), '');
  assert.equal(formatFailureReceiptSummary({ id: 'run-1', kind: 'test', state: 'running' }), '');
  assert.equal(formatFailureReceiptSummary({ kind: 'test', state: 'failed', exitCode: 1 }), '');
  assert.equal(formatFailureReceiptSummary({ id: '   ', kind: 'test', state: 'failed', exitCode: 1 }), '');
  assert.equal(formatFailureReceiptSummary({ id: 'index:0', legacy: true, kind: 'test', state: 'failed', exitCode: 1 }), '');
});

test('formatFailureReceiptSummary includes real id, exit code, actual duration, failure items and status distinctions without raw log', async () => {
  const { formatFailureReceiptSummary } = await loadView();
  const mixedLog = [
    'RAW-SENSITIVE-LINE-SHOULD-NOT-BE-COPIED-WHOLE',
    ...makeWindowsSummary(1, {
      'smoke-readonly-result-ui.cjs': '失败 · 退出码 1 · 12ms',
      'smoke-tray-overview.cjs': '未执行 · 退出码 未知',
      'smoke-diff-review.cjs': '中断 · 退出码 未知 · 12ms',
    }),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    `[Review] Windows UI 统计 ${windowsUiSuites.length} 套`,
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');

  const text = formatFailureReceiptSummary({
    id: 'review-mixed',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    startedAt: 1000,
    finishedAt: 2500,
    log: mixedLog,
  });

  assert.match(text, /项目测试 · 失败/);
  assert.match(text, /回执 ID：review-mixed/);
  assert.match(text, /脚本：npm:test:review/);
  assert.match(text, /命令：npm run test:review/);
  assert.match(text, /退出码：1/);
  assert.match(text, /实际耗时：1\.5 秒/);
  assert.match(text, /Node 统计：总数 773 · 通过 773 · 失败 0 · 跳过 0/);
  assert.match(text, /Windows UI 统计：共 18 套 · 通过 15 · 失败 1 · 未执行 1 · 中断\/未知 1/);
  assert.match(text, /- smoke-readonly-result-ui\.cjs · 失败 · 退出码 1/);
  assert.match(text, /- smoke-diff-review\.cjs · 待核实（中断） · 退出码 未知/);
  assert.match(text, /另有 1 套 Windows UI 未执行（已跳过）。/);
  assert.doesNotMatch(text, /RAW-SENSITIVE-LINE-SHOULD-NOT-BE-COPIED-WHOLE/);
});

test('formatFailureReceiptSummary reports incomplete stats and legacy missing evidence honestly without fabricating', async () => {
  const { formatFailureReceiptSummary } = await loadView();
  const partialLog = [
    '✖ failing case in smoke fixture',
    '[Review] 阶段 1/2（npm test）未通过（退出码 2）。',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
    '[Review] Node 统计 总数 5 · 通过 4 · 失败 未取得 · 跳过 未取得',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
    '[Review] Windows UI 统计 未执行',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
  ].join('\n');

  const partialText = formatFailureReceiptSummary({
    id: 'review-partial-fail',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 2,
    startedAt: 1000,
    finishedAt: 1500,
    log: partialLog,
  });
  assert.match(partialText, /回执 ID：review-partial-fail/);
  assert.match(partialText, /退出码：2/);
  assert.match(partialText, /实际耗时：500 毫秒/);
  assert.match(partialText, /Node 统计：统计未完整取得/);
  assert.match(partialText, /- npm test · 失败 · 退出码 2 · failing case in smoke fixture/);

  const legacyReviewText = formatFailureReceiptSummary({
    id: 'legacy-review-1',
    kind: 'test',
    command: 'npm run test:review',
    state: 'failed',
    log: 'OLD-RAW-LOG-CONTENT-SHOULD-NOT-APPEAR',
  });
  assert.match(legacyReviewText, /回执 ID：legacy-review-1/);
  assert.match(legacyReviewText, /命令：npm run test:review/);
  assert.match(legacyReviewText, /回执摘要不完整或为旧格式，仅记录已保存的确定内容，未推断失败项/);
  assert.doesNotMatch(legacyReviewText, /退出码/);
  assert.doesNotMatch(legacyReviewText, /实际耗时/);
  assert.doesNotMatch(legacyReviewText, /OLD-RAW-LOG-CONTENT-SHOULD-NOT-APPEAR/);
});

test('formatFailureReceiptSummary handles failed browser verification receipts', async () => {
  const { formatFailureReceiptSummary } = await loadView();
  const text = formatFailureReceiptSummary({
    id: 'browser-fail-1',
    kind: 'browser',
    state: 'failed',
    url: 'http://127.0.0.1:3000/',
    startedAt: 1000,
    finishedAt: 1040,
    error: '第 2 步断言数量不符（期望 0，实际 3）',
    steps: [
      { action: 'assertText', selector: '#ok', value: 'yes' },
      { action: 'assertCount', selector: '.card', value: 0 },
    ],
    results: [
      { action: 'assertText', selector: '#ok', state: 'passed', detail: '包含预期文字' },
      { action: 'assertCount', selector: '.card', expectedCount: 0, actualCount: 3, state: 'failed', detail: '期望 0，实际 3' },
    ],
  });
  assert.match(text, /浏览器验证 · 失败/);
  assert.match(text, /回执 ID：browser-fail-1/);
  assert.match(text, /页面：http:\/\/127\.0\.0\.1:3000\//);
  assert.match(text, /实际耗时：40 毫秒/);
  assert.match(text, /- 步骤 2 · 断言数量 \.card · 失败 · 期望数量 0 · 实际数量 3 · 期望 0，实际 3/);
  assert.match(text, /错误：第 2 步断言数量不符（期望 0，实际 3）/);
});
