'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const windowsUiSuites = require('../core/windows-ui-suites.cjs');

async function loadView() {
  return import('../ui/verification-view.mjs');
}

function makeReviewPassLog() {
  return [
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    `[Windows UI] 检查汇总（${windowsUiSuites.length} 套）`,
    ...windowsUiSuites.map(([name]) => `${name} · 通过 · 退出码 0 · 12ms`),
    `[Windows UI] 测试前源文件 SHA-256 ${'a'.repeat(64)}`,
    `[Windows UI] 测试后源文件 SHA-256 ${'a'.repeat(64)}`,
    '[Windows UI] 总退出码 0',
    '[Review] 阶段 2/2（npm run test:windows-ui）通过（退出码 0）。',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 746 · 通过 746 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    `[Review] Windows UI 统计 ${windowsUiSuites.length} 套`,
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
}

test('formatPassedReceiptSummary 输出通过的工作台组合测试回执编号、脚本、退出码、耗时与可核对分项结果', async () => {
  const { formatPassedReceiptSummary } = await loadView();
  const record = {
    id: 'receipt-pass-1',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'passed',
    startedAt: 1000,
    finishedAt: 2500,
    exitCode: 0,
    log: makeReviewPassLog(),
  };
  const summary = formatPassedReceiptSummary(record);
  assert.match(summary, /项目测试 · 通过/);
  assert.match(summary, /回执 ID：receipt-pass-1/);
  assert.match(summary, /脚本：npm:test:review/);
  assert.match(summary, /命令：npm run test:review/);
  assert.match(summary, /退出码：0/);
  assert.match(summary, /实际耗时：1\.5 秒/);
  assert.match(summary, /Node 统计：总数 746 · 通过 746 · 失败 0 · 跳过 0/);
  assert.match(summary, new RegExp(`Windows UI 统计：共 ${windowsUiSuites.length} 套 · 通过 ${windowsUiSuites.length} · 失败 0 · 未执行 0`));
  assert.match(summary, /分项结果：/);
  assert.match(summary, /- npm test · 通过 · 退出码 0 · 总数 746 · 通过 746 · 失败 0 · 跳过 0/);
  assert.match(summary, new RegExp(`- npm run test:windows-ui · 通过 · 退出码 0 · 共 ${windowsUiSuites.length} 套 · 通过 ${windowsUiSuites.length} · 失败 0 · 未执行 0`));
  assert.match(summary, /Windows UI 套件：/);
  const lines = summary.split('\n');
  assert.deepEqual(
    lines.slice(lines.indexOf('Windows UI 套件：')+1),
    windowsUiSuites.map(([name]) => `- ${name} · 通过 · 退出码 0 · 12 毫秒`),
  );
});

test('formatPassedReceiptSummary 缺失统计按事实省略，不输出占位文案', async () => {
  const { formatPassedReceiptSummary } = await loadView();
  const partialStatsLog = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 5 · 通过 5 · 失败 未取得 · 跳过 未取得',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 套数 未取得',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  const summary = formatPassedReceiptSummary({
    id: 'receipt-pass-partial-stats',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'passed',
    startedAt: 1000,
    finishedAt: 2000,
    exitCode: 0,
    log: partialStatsLog,
  });
  assert.match(summary, /回执 ID：receipt-pass-partial-stats/);
  assert.match(summary, /退出码：0/);
  assert.match(summary, /实际耗时：1\.0 秒/);
  assert.match(summary, /分项结果：/);
  assert.match(summary, /- npm test · 通过 · 退出码 0$/m);
  assert.match(summary, /- npm run test:windows-ui · 通过 · 退出码 0$/m);
  assert.doesNotMatch(summary, /Node 统计：/);
  assert.doesNotMatch(summary, /Windows UI 统计：/);
  assert.doesNotMatch(summary, /统计未完整取得/);
  assert.doesNotMatch(summary, /套数未取得/);
});

test('formatPassedReceiptSummary 对非组合脚本不误解析 Review 日志，对带 workbenchTest 但日志不完整的组合回执仅列已记录字段', async () => {
  const { formatPassedReceiptSummary } = await loadView();
  const otherScript = formatPassedReceiptSummary({
    id: 'receipt-other-1',
    kind: 'test',
    scriptId: 'npm:test',
    command: 'npm test',
    workbenchTest: true,
    state: 'passed',
    startedAt: 1000,
    finishedAt: 1500,
    exitCode: 0,
    log: makeReviewPassLog(),
  });
  assert.match(otherScript, /回执 ID：receipt-other-1/);
  assert.match(otherScript, /脚本：npm:test/);
  assert.match(otherScript, /退出码：0/);
  assert.match(otherScript, /实际耗时：500 毫秒/);
  assert.doesNotMatch(otherScript, /Node 统计：/);
  assert.doesNotMatch(otherScript, /Windows UI 统计：/);
  assert.doesNotMatch(otherScript, /分项结果：/);

  const incompleteReview = formatPassedReceiptSummary({
    id: 'receipt-review-incomplete-log',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'passed',
    startedAt: 1000,
    finishedAt: 1500,
    exitCode: 0,
    log: 'RAW-INCOMPLETE-LOG',
  });
  assert.match(incompleteReview, /回执 ID：receipt-review-incomplete-log/);
  assert.match(incompleteReview, /脚本：npm:test:review/);
  assert.match(incompleteReview, /退出码：0/);
  assert.match(incompleteReview, /实际耗时：500 毫秒/);
  assert.doesNotMatch(incompleteReview, /Node 统计：/);
  assert.doesNotMatch(incompleteReview, /Windows UI 统计：/);
  assert.doesNotMatch(incompleteReview, /分项结果：/);
});

test('formatPassedReceiptSummary 仅准入 kind=test、workbenchTest=true、exitCode=0 且非旧格式或占位编号的通过回执', async () => {
  const { formatPassedReceiptSummary } = await loadView();
  assert.equal(formatPassedReceiptSummary({
    id: 'browser-pass-1',
    kind: 'browser',
    state: 'passed',
    url: 'http://127.0.0.1:3000/',
    startedAt: 1000,
    finishedAt: 1200,
    steps: [{ action: 'assertCount', selector: '.card', value: 3 }],
    results: [{ action: 'assertCount', selector: '.card', expectedCount: 3, actualCount: 3, state: 'passed' }],
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: 'no-workbench-flag',
    kind: 'test',
    scriptId: 'npm:test',
    state: 'passed',
    exitCode: 0,
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: 'missing-exit-code',
    kind: 'test',
    scriptId: 'npm:test',
    workbenchTest: true,
    state: 'passed',
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: 'nonzero-exit-code',
    kind: 'test',
    scriptId: 'npm:test',
    workbenchTest: true,
    state: 'passed',
    exitCode: 1,
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: 'x',
    kind: 'test',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: 'x',
    kind: 'test',
    workbenchTest: true,
    state: 'running',
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: 'x',
    kind: 'test',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
    legacy: true,
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: 'index:0',
    kind: 'test',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
  }), '');
  assert.equal(formatPassedReceiptSummary({
    id: '   ',
    kind: 'test',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
  }), '');
});
