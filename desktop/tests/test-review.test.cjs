'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { collectTestLog, maxLog, parseReviewSummaryLog, reviewReceiptSummary, testLogTruncation } = require('../core/project-test-log.cjs');
const { observeReviewStages, reviewStageLine, reviewStageTokenEnv } = require('../core/review-stage-progress.cjs');
const windowsUiSuites = require('../core/windows-ui-suites.cjs');

const repository = path.resolve(__dirname, '..', '..');
const reviewScript = path.join(repository, 'desktop', 'scripts', 'test-review.mjs');

function runReviewWithFakeNpm(fakeScriptSource, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-test-review-'));
  const fakeNpm = path.join(dir, 'fake-npm.cjs');
  fs.writeFileSync(fakeNpm, fakeScriptSource, 'utf8');

  const env = { ...process.env };
  delete env.AGENTDECK_UI_TEST_DISPLAY_ID;
  delete env.AGENTDECK_UI_TEST_PRESERVE_FOCUS;
  delete env.AGENTDECK_UI_TEST_NATIVE_FOCUS;
  Object.assign(env, extraEnv, { npm_execpath: fakeNpm });

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [reviewScript], {
      cwd: repository,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const collector = collectTestLog();
    const stdout = [];
    const stderr = [];
    let fullOutput = '';
    const onData = text => {
      fullOutput += text;
      collector.append(text);
    };
    child.stdout.setEncoding('utf8').on('data', chunk => {
      stdout.push(chunk);
      onData(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', chunk => {
      stderr.push(chunk);
      onData(chunk);
    });
    child.once('error', reject);
    child.once('close', code => {
      resolve({
        dir,
        code,
        fullOutput,
        boundedOutput: collector.read(),
        stdout: stdout.join(''),
        stderr: stderr.join(''),
      });
    });
  }).finally(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test('preserves split Node summary and 18-suite Windows UI summary at tail after 64KiB log truncation', async () => {
  const fakeNpm = `
    const args = process.argv.slice(2);
    if (args[0] === 'test') {
      const prefixLine = '[Node] padding line ' + 'n'.repeat(100) + '\\n';
      const prefixCount = Math.ceil(4096 / prefixLine.length);
      for (let i = 0; i < prefixCount; i++) process.stdout.write(prefixLine);
      const chunks = ['# te', 'sts 722\\n# pa', 'ss 7', '22\\n# fail 0\\n# skip', 'ped 0\\n'];
      let idx = 0;
      const timer = setInterval(() => {
        if (idx < chunks.length) {
          process.stdout.write(chunks[idx++]);
        } else {
          clearInterval(timer);
        }
      }, 10);
    } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
      const line = '[Windows UI] padding line ' + 'x'.repeat(120) + '\\n';
      const count = Math.ceil((${maxLog} + 16384) / line.length);
      for (let i = 0; i < count; i++) process.stdout.write(line);
      process.stdout.write('[Windows UI] 检查汇总（18 套）\\n');
    } else {
      process.exitCode = 9;
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm, {
    AGENTDECK_REVIEW_SERIAL_PHASES: '1',
    [reviewStageTokenEnv]: 'serial-stages',
  });
  assert.equal(result.code, 0);
  assert.ok(result.fullOutput.length > maxLog, '模拟输出应超过 64KiB 上限');
  assert.ok(testLogTruncation(result.boundedOutput), '有界日志收集器应触发截断');
  assert.ok(!result.boundedOutput.includes('# tests 722'), '原始 Node 汇总应被长输出挤出摘要');
  const events = [];
  observeReviewStages('serial-stages', (...event) => {
    if (event[2] !== undefined) events.push(event);
  }).push(result.stdout);
  assert.deepEqual(events.map(event => event.slice(0, 2)), [
    ['node', 'start'], ['node', 'end'], ['windows-ui', 'start'], ['windows-ui', 'end'],
  ]);
  const stamps = events.map(event => event[2]);
  assert.ok(stamps.every(Number.isSafeInteger));
  assert.ok(stamps.every((stamp, index) => index === 0 || stamp >= stamps[index - 1]));

  for (const expected of [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 722 · 通过 722 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ]) {
    assert.ok(result.boundedOutput.includes(expected), `裁剪后日志应保留: ${expected}`);
  }
});

test('short-circuits on first-stage failure in serial mode and keeps missing stats unfabricated', async () => {
  const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-review-marker-'));
  const secondStageMarker = path.join(markerDir, 'second-stage-ran.txt');
  try {
    const fakeNpm = `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (process.env.${reviewStageTokenEnv}) process.exit(99);
      if (args[0] === 'test') {
        process.stdout.write('partial output without summary\\n');
        process.exit(2);
      } else {
        fs.writeFileSync(${JSON.stringify(secondStageMarker)}, 'ran');
        process.exit(0);
      }
    `;

    const result = await runReviewWithFakeNpm(fakeNpm, { [reviewStageTokenEnv]: 'short-circuit' });
    assert.equal(result.code, 2);
    assert.equal(fs.existsSync(secondStageMarker), false, '串行首阶段失败时不应执行第二阶段');
    const events = [];
    observeReviewStages('short-circuit', (...event) => {
      if (event[2] !== undefined) events.push(event);
    }).push(result.stdout);
    assert.ok(result.stdout.includes(reviewStageLine('short-circuit', 'node', 'start')));
    assert.ok(result.stdout.includes(reviewStageLine('short-circuit', 'node', 'end')));
    assert.deepEqual(events.map(event => event.slice(0, 2)), [['node', 'start'], ['node', 'end']]);
    assert.ok(events.every(event => Number.isSafeInteger(event[2])));
    assert.ok(events[1][2] >= events[0][2]);

    for (const expected of [
      '[Review] 分项摘要',
      '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
      '[Review] Node 统计 总数 未取得 · 通过 未取得 · 失败 未取得 · 跳过 未取得',
      '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
      '[Review] Windows UI 统计 未执行',
      '[Review] 审查前组合测试未通过（总退出码 2）。',
    ]) {
      assert.ok(result.boundedOutput.includes(expected), `应包含: ${expected}`);
    }
  } finally {
    fs.rmSync(markerDir, { recursive: true, force: true });
  }
});

test('keeps native-focus strategy serial even when display ID and preserve-focus are set', async () => {
  const markerDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-review-native-'));
  const secondStageMarker = path.join(markerDir, 'second-stage-ran.txt');
  try {
    const fakeNpm = `
      const fs = require('node:fs');
      const args = process.argv.slice(2);
      if (args[0] === 'test') {
        process.exit(3);
      } else {
        fs.writeFileSync(${JSON.stringify(secondStageMarker)}, 'ran');
        process.exit(0);
      }
    `;

    const result = await runReviewWithFakeNpm(fakeNpm, {
      AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
      AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
      AGENTDECK_UI_TEST_NATIVE_FOCUS: '1',
    });
    assert.equal(result.code, 3);
    assert.equal(fs.existsSync(secondStageMarker), false, '原生焦点模式应保持串行遇失败短路');
    assert.ok(!result.fullOutput.includes('两个阶段并行运行'));
  } finally {
    fs.rmSync(markerDir, { recursive: true, force: true });
  }
});

test('runs both stages in parallel on Windows secondary display and preserves real failures and suite count', { skip: process.platform !== 'win32' }, async () => {
  const fakeNpm = `
    const args = process.argv.slice(2);
    if (args[0] === 'test') {
      setTimeout(() => {
        process.stdout.write('\\u001b[36mℹ tests 100\\u001b[39m\\n');
        process.stdout.write('ℹ pass 98\\n');
        process.stdout.write('ℹ fail 1\\n');
        process.stdout.write('ℹ skipped 1\\n');
        process.exit(0);
      }, 40);
    } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
      const token = process.env[${JSON.stringify(reviewStageTokenEnv)}];
      process.stdout.write('\\n[AgentDeck review stage ' + token + '] windows-ui sui');
      setTimeout(() => {
        process.stdout.write('tes 0/18\\n');
        process.stdout.write('\\n[AgentDeck review stage ' + token + '] windows-ui suites 1/18 passed 1 failed 0\\n');
        process.stdout.write('\\n[AgentDeck review stage ' + token + '] windows-ui suites 2/18 passed 1 failed 1\\n');
        process.stdout.write('[Windows UI] 检查汇总（18 套）\\n');
        process.exitCode = 1;
      }, 15);
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm, {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    [reviewStageTokenEnv]: 'parallel-stages',
  });
  assert.equal(result.code, 1);
  assert.ok(result.fullOutput.includes('两个阶段并行运行'));
  const events = [];
  observeReviewStages('parallel-stages', (...event) => {
    if (event[2] !== undefined) events.push(event);
  }).push(result.stdout);
  const details = events.map(event => event[1] === 'suites' ? event : event.slice(0, 2));
  assert.deepEqual(details.slice(0, 2), [['node', 'start'], ['windows-ui', 'start']]);
  assert.deepEqual(details.filter(([id]) => id === 'windows-ui'), [
    ['windows-ui', 'start'], ['windows-ui', 'suites', 0, 18],
    ['windows-ui', 'suites', 1, 18, { passed: 1, failed: 0 }],
    ['windows-ui', 'suites', 2, 18, { passed: 1, failed: 1 }], ['windows-ui', 'end'],
  ]);
  assert.deepEqual(details.filter(([id]) => id === 'node'), [['node', 'start'], ['node', 'end']]);
  const boundaries = Object.fromEntries(events.filter(([,event]) => event !== 'suites')
    .map(([id, event, stamp]) => [id + ' ' + event, stamp]));
  assert.ok(Object.values(boundaries).every(Number.isSafeInteger));
  assert.ok(boundaries['node start'] <= boundaries['windows-ui start']);
  assert.ok(boundaries['windows-ui start'] <= Math.min(boundaries['node end'], boundaries['windows-ui end']));

  for (const expected of [
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 100 · 通过 98 · 失败 1 · 跳过 1',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ]) {
    assert.ok(result.boundedOutput.includes(expected), `并行模式摘要应保留: ${expected}`);
  }
});

test('treats real non-zero exit code as failed even when parsed counts show zero failures, and omits missing counts', async () => {
  const childError = 'Windows UI stderr: 中文断言\r\n  original indentation\r\n';
  const fakeNpm = `
    const args = process.argv.slice(2);
    if (args[0] === 'test') {
      process.stdout.write('# tests 5\\n# pass 5\\n');
      process.exit(0);
    } else {
      process.stdout.write('Windows UI body without summary\\n');
      process.stderr.write(${JSON.stringify(childError)});
      process.exitCode = 1;
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm);
  assert.equal(result.code, 1);
  assert.equal(result.stderr, childError);
  assert.ok(result.stdout.includes('Windows UI body without summary\n'));
  const summaryLines = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 5 · 通过 5 · 失败 未取得 · 跳过 未取得',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    '[Review] Windows UI 统计 套数 未取得',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ];
  assert.ok(result.stdout.endsWith('\n' + summaryLines.join('\n') + '\n'));
});

test('skips over-long lines until real newline without treating embedded fake summaries as new lines', async () => {
  const fakeNpm = `
    const args = process.argv.slice(2);
    if (args[0] === 'test') {
      process.stdout.write('a'.repeat(4096));
      process.stdout.write('# tests 999\\n');
      process.stdout.write('a'.repeat(5000) + '# pass 999' + 'a'.repeat(5000));
      const utf8Buf = Buffer.from('分段中文', 'utf8');
      process.stdout.write(utf8Buf.subarray(0, 4));
      process.stdout.write(utf8Buf.subarray(4));
      process.stdout.write('\\r\\n');
      process.stdout.write('# te');
      process.stdout.write('sts 12\\r\\n');
      process.stdout.write('ℹ pass 11\\n');
      process.stdout.write('# fail 1\\n');
      process.stdout.write('ℹ skipped 0\\n');
    } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
      process.stdout.write('b'.repeat(4096));
      process.stdout.write('[Windows UI] 检查汇总（99 套）\\n');
      const realSummary = Buffer.from('[Windows UI] 检查汇总（18 套）\\r\\n', 'utf8');
      process.stdout.write(realSummary.subarray(0, 20));
      process.stdout.write(realSummary.subarray(20));
    } else {
      process.exitCode = 9;
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm);
  assert.equal(result.code, 0);
  assert.ok(result.fullOutput.includes('# tests 999'), '原始 stdout 应完整转发超长行内容');
  assert.ok(result.fullOutput.includes('[Windows UI] 检查汇总（99 套）'), '原始 stdout 应完整转发 Windows UI 超长行内容');

  for (const expected of [
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 12 · 通过 11 · 失败 1 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ]) {
    assert.ok(result.boundedOutput.includes(expected), `真实换行后的摘要应准确保留: ${expected}`);
  }
});

test('reviewReceiptSummary parses standard npm:test:review tail with Node 746 and Windows 18 suites', () => {
  const log = [
    'some earlier test output',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 746 · 通过 746 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');

  const summary = reviewReceiptSummary({
    id: 'r1',
    kind: 'test',
    scriptId: 'npm:test:review',
    command: 'npm run test:review',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
    log,
  });
  assert.ok(summary);
  assert.equal(summary.node.state, 'passed');
  assert.equal(summary.node.exitCode, 0);
  assert.deepEqual(summary.node.completeStats, { tests: 746, pass: 746, fail: 0, skipped: 0 });
  assert.equal(summary.windowsUi.state, 'passed');
  assert.equal(summary.windowsUi.exitCode, 0);
  assert.equal(summary.windowsUi.suites, 18);
});

// The line order and counts are from the exported round 330 failure receipt.
const round330Summary = [
  '[Review] 分项摘要',
  '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
  '[Review] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0',
  '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
  '[Review] Windows UI 统计 18 套',
];
const round330Footer = '[Review] 审查前组合测试未通过（总退出码 1）。';
const round330Failure = 'smoke-readonly-result-ui.cjs · 失败 · 退出码 1 · 3338ms';
const round330Receipt = {
  kind: 'test',
  scriptId: 'npm:test:review',
  workbenchTest: true,
  state: 'failed',
  exitCode: 1,
};

function windowsReceiptLog(exitCode, overrides = {}) {
  const fingerprint = 'a'.repeat(64);
  return [
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    '[Windows UI] 检查汇总（18 套）',
    ...windowsUiSuites.map(([name]) => name + ' · ' + (overrides[name] || '通过 · 退出码 0 · 12ms')),
    '[Windows UI] 测试前源文件 SHA-256 ' + fingerprint,
    '[Windows UI] 测试后源文件 SHA-256 ' + fingerprint,
    '[Windows UI] 总退出码 ' + exitCode,
    '[Review] 阶段 2/2（npm run test:windows-ui）' + (exitCode ? '未通过（退出码 1）。' : '通过（退出码 0）。'),
  ].join('\n');
}

test('Windows breakdown comes from the full suite rows and the Windows exit code, independently of the Node failure', () => {
  const summarize=(windows,review)=>reviewReceiptSummary({
    ...round330Receipt, log:[windows,...review,round330Footer].join('\n'),
  });
  const round330=summarize(windowsReceiptLog(1,{'smoke-readonly-result-ui.cjs':'失败 · 退出码 1 · 3338ms'}),round330Summary);
  assert.deepEqual(round330.windowsUi.breakdown.counts,{passed:17,failed:1,skipped:0,unverified:0});
  assert.deepEqual(round330.windowsUi.breakdown.results.filter(row=>row.state==='failed'),[
    {name:'smoke-readonly-result-ui.cjs',status:'失败',state:'failed',exitCode:1,durationMs:3338},
  ]);

  const round331Summary=[
    round330Summary[0],
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 1）',
    '[Review] Node 统计 总数 774 · 通过 773 · 失败 1 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    round330Summary[4],
  ];
  const round331=summarize(windowsReceiptLog(0),round331Summary);
  assert.deepEqual(round331.windowsUi.breakdown.counts,{passed:18,failed:0,skipped:0,unverified:0});
  assert.equal(round331.node.state,'failed');
  assert.equal(new Set(round331.windowsUi.breakdown.results.map(row=>row.name)).size,18);

  const partial=summarize(windowsReceiptLog(1,{
    'smoke-readonly-result-ui.cjs':'未执行 · 退出码 未知',
    'smoke-delivery-record-ui.cjs':'中断 · 退出码 未知 · 10ms',
    'smoke-tray-overview.cjs':'未知 · 退出码 未知 · 11ms',
  }),round330Summary);
  assert.deepEqual(partial.windowsUi.breakdown.counts,{passed:15,failed:0,skipped:1,unverified:2});
  assert.deepEqual(partial.windowsUi.breakdown.results.filter(row=>row.state==='unverified').map(row=>row.name),[
    'smoke-delivery-record-ui.cjs','smoke-tray-overview.cjs',
  ]);
});

test('Windows breakdown falls back to the original suite total for unverified rows or stage evidence', () => {
  const prefix=windowsReceiptLog(1,{'smoke-readonly-result-ui.cjs':'失败 · 退出码 1 · 3338ms'});
  const invalid={
    missingRow:prefix.replace(/smoke-tray-overview\.cjs[^\n]+\n/,''),
    duplicateName:prefix.replace('smoke-tray-overview.cjs','smoke-delivery-record-ui.cjs'),
    unknownName:prefix.replace('smoke-tray-overview.cjs','other-suite.cjs'),
    wrongCount:prefix.replace('18 套','17 套'),
    wrongDriver:prefix.replace('desktop/scripts/test-windows-ui.mjs','fake.mjs'),
    wrongStage:prefix.replace('阶段 2/2：运行','阶段 1/2：运行'),
    duplicateStage:prefix.replace('[Windows UI] 检查汇总','[Review] 阶段 2/2：运行 npm run test:windows-ui\n[Windows UI] 检查汇总'),
    missingStageEnd:prefix.slice(0,prefix.lastIndexOf('\n')),
    misorderedStageEnd:prefix.replace(/(\[Windows UI\] 总退出码 1)\n(.*)$/, '$2\n$1'),
    unknownPassCode:prefix.replace('通过 · 退出码 0','通过 · 退出码 未知'),
    unknownFailedCode:prefix.replace('失败 · 退出码 1','失败 · 退出码 未知'),
    wrongExit:prefix.replace('总退出码 1','总退出码 0'),
    unknownExit:prefix.replace('总退出码 1','总退出码 未知'),
    noFingerprint:prefix.replace(/\[Windows UI\] 测试后[^\n]+\n/,''),
    laterWindowsOutput:prefix.replace('总退出码 1','总退出码 1\n[Windows UI] 开始运行另一套测试'),
    legacy:'',
  };
  for(const [reason,windows] of Object.entries(invalid)) {
    const summary=reviewReceiptSummary({
      ...round330Receipt,
      log:[windows,...round330Summary,round330Footer].join('\n'),
    });
    assert.equal(summary.windowsUi.suites,18,reason);
    assert.equal(summary.windowsUi.breakdown,undefined,reason);
  }
});

test('reviewReceiptSummary keeps both stage summaries with the failure footer before, inside, or after them', () => {
  for (const footerIndex of [0, 2, round330Summary.length]) {
    const lines = round330Summary.slice();
    lines.splice(footerIndex, 0, round330Footer);
    const log = [round330Failure, ...lines].join('\n');
    const summary = reviewReceiptSummary({ ...round330Receipt, log });

    assert.deepEqual(summary?.footer, { state: 'failed', exitCode: 1 });
    assert.deepEqual(summary.stages, [
      {
        id: 'node', label: 'npm test', state: 'passed', exitCode: 0,
        completeStats: { tests: 773, pass: 773, fail: 0, skipped: 0 }, failureReason: '',
      },
      {
        id: 'windows-ui', label: 'npm run test:windows-ui', state: 'failed', exitCode: 1,
        suites: 18, failureReason: '退出码 1 · ' + round330Failure,
      },
    ]);
  }
});

test('reviewReceiptSummary rejects forged, incomplete or contradictory interleaved failure summaries', () => {
  const [header, nodeState, nodeStats, winState, winStats] = round330Summary;
  const interleaved = [header, nodeState, round330Footer, nodeStats, winState, winStats];
  const log = interleaved.join('\n');
  const invalidLogs = {
    'missing footer': round330Summary,
    'duplicate footer inside summary': [header, nodeState, round330Footer, nodeStats, round330Footer, winState, winStats],
    'duplicate footer after summary': [...interleaved, round330Footer],
    'duplicate footer before summary': [round330Footer, ...interleaved],
    'footer detached from summary': [round330Footer, round330Failure, ...round330Summary],
    'missing stage stats': interleaved.slice(0, -1),
    'out-of-order stage lines': [header, nodeState, round330Footer, nodeStats, winStats, winState],
    'unrelated output inside summary': [header, nodeState, round330Footer, round330Failure, nodeStats, winState, winStats],
    'forged summary inside body': [...interleaved, 'unrelated output follows'],
    'stage exit code contradicts state': [header, nodeState, round330Footer, nodeStats, winState.replace('退出码 1', '退出码 0'), winStats],
    'stage exit code contradicts footer': [header, nodeState, round330Footer, nodeStats, winState.replace('退出码 1', '退出码 2'), winStats],
    'passing footer mixed with stage lines': [header, nodeState,
      '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。', nodeStats, winState, winStats],
  };
  for (const [reason, lines] of Object.entries(invalidLogs)) {
    assert.equal(reviewReceiptSummary({ ...round330Receipt, log: lines.join('\n') }), null, reason);
  }

  assert.equal(reviewReceiptSummary({ ...round330Receipt, log, workbenchTest: undefined }), null);
  assert.equal(reviewReceiptSummary({ ...round330Receipt, log, scriptId: 'npm:test' }), null);
  assert.equal(reviewReceiptSummary({ ...round330Receipt, log, state: 'running' }), null);
  assert.equal(reviewReceiptSummary({ ...round330Receipt, log, exitCode: 2 }), null);
  assert.equal(reviewReceiptSummary({ ...round330Receipt, output: log }), null);
});

test('reviewReceiptSummary keeps valid half when another stat is missing and extracts stage failure reason', () => {
  const partialLog = [
    '✖ broken login flow',
    '[Review] 阶段 1/2（npm test）未通过（退出码 2）。',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
    '[Review] Node 统计 总数 5 · 通过 4 · 失败 未取得 · 跳过 未取得',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
    '[Review] Windows UI 统计 未执行',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
    'npm error code 2',
  ].join('\n');

  const partial = reviewReceiptSummary({
    id: 'r2',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 2,
    log: partialLog,
  });
  assert.ok(partial);
  assert.equal(partial.node.state, 'failed');
  assert.equal(partial.node.exitCode, 2);
  assert.equal(partial.node.completeStats, null);
  assert.match(partial.node.failureReason, /退出码 2/);
  assert.match(partial.node.failureReason, /broken login flow/);
  assert.equal(partial.windowsUi.state, 'skipped');
  assert.equal(partial.windowsUi.exitCode, null);
  assert.equal(partial.windowsUi.suites, null);
  assert.equal(partial.windowsUi.failureReason, '');

  const winOnlyLog = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 1）',
    '[Review] Node 统计 总数 5 · 通过 4 · 失败 未取得 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');
  const winOnly = reviewReceiptSummary({
    id: 'r3',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    log: winOnlyLog,
  });
  assert.ok(winOnly);
  assert.equal(winOnly.node.completeStats, null);
  assert.equal(winOnly.windowsUi.suites, 18);
});

test('reviewReceiptSummary rejects non-workbench, non-review scripts, running records, and fake mid-log fragments', () => {
  const validTail = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 10 · 通过 10 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');

  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: false, state: 'passed', log: validTail }), null);
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test', workbenchTest: true, state: 'passed', log: validTail }), null);
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: true, state: 'running', log: validTail }), null);

  const midFake = validTail + '\nunrelated output printed after fake summary\n';
  assert.equal(parseReviewSummaryLog(midFake), null);

  const collector = collectTestLog();
  collector.append(validTail + '\n');
  collector.append('x'.repeat(maxLog + 1024));
  const headOnlyTruncated = collector.read();
  assert.ok(testLogTruncation(headOnlyTruncated));
  assert.equal(parseReviewSummaryLog(headOnlyTruncated), null);
});

test('reviewReceiptSummary rejects missing/duplicate footer, skipped-vs-stats mismatch, stage state-vs-exitCode mismatch, and receipt-vs-tail conflict', () => {
  // 1. Missing or duplicate footer line (or npm error before footer)
  const noFooter = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 748 · 通过 748 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
  ].join('\n');
  assert.equal(parseReviewSummaryLog(noFooter), null);
  assert.equal(parseReviewSummaryLog(noFooter + '\nnpm error code 1'), null);

  const dupFooter = noFooter + '\n[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。\n[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。';
  assert.equal(parseReviewSummaryLog(dupFooter), null);

  // 2. Skipped stage with stats, or executed stage with "未执行" stats
  const skippedWinWithSuites = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
    '[Review] Node 统计 总数 748 · 通过 747 · 失败 1 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
  ].join('\n');
  assert.equal(parseReviewSummaryLog(skippedWinWithSuites), null);

  const executedWinWithSkippedStats = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 748 · 通过 748 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 未执行',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  assert.equal(parseReviewSummaryLog(executedWinWithSkippedStats), null);

  const skippedNodeWithStats = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未执行',
    '[Review] Node 统计 总数 748 · 通过 748 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  assert.equal(parseReviewSummaryLog(skippedNodeWithStats), null);

  // 3. Stage state vs exitCode contradiction
  const passWithNonZeroExit = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 1）',
    '[Review] Node 统计 总数 748 · 通过 748 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  assert.equal(parseReviewSummaryLog(passWithNonZeroExit), null);

  const failWithZeroExit = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 748 · 通过 748 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');
  assert.equal(parseReviewSummaryLog(failWithZeroExit), null);

  // 4. Real receipt state/exitCode vs tail summary conflict
  const validPassTail = noFooter + '\n[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。';
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: true, state: 'failed', exitCode: 1, log: validPassTail }), null);
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: true, state: 'passed', exitCode: 1, log: validPassTail }), null);
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: true, state: 'interrupted', exitCode: null, log: validPassTail }), null);
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: true, state: 'cancelled', exitCode: 0, log: validPassTail }), null);

  const validFailTail = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
    '[Review] Node 统计 总数 748 · 通过 747 · 失败 1 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
    '[Review] Windows UI 统计 未执行',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
  ].join('\n');
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: true, state: 'failed', exitCode: 3, log: validFailTail }), null);
  assert.equal(reviewReceiptSummary({ kind: 'test', scriptId: 'npm:test:review', workbenchTest: true, state: 'passed', exitCode: 0, log: validFailTail }), null);
});

test('round-345 shape: 64KiB truncation retains hidden-group schedule and window visibility evidence in diagnostics alongside 18-suite pass summary', { skip: process.platform !== 'win32' }, async () => {
  const fingerprint = 'c705a3e4dbe5448451430500e17ccf7c9b1de789f79a4c383c9c9af0d237ae65';
  const durations = [10489, 6709, 8653, 2104, 2953, 3862, 13229, 2942, 21446, 38738, 1581, 4064, 3812, 2463, 30830, 2088, 1609, 6070];
  const suiteLines = windowsUiSuites.map(([name], index) => `${name} · 通过 · 退出码 0 · ${durations[index]}ms`);
  const group = '[Windows UI] 并行调度：隐藏窗口组（3 套：smoke-history-search-ui.cjs, smoke-diff-review.cjs, smoke-verification-log-ui.cjs）与其余套件（15 套）并行运行，最多 2 个套件进程同时运行。';
  const visibility = 'PASS · 隔离副屏不激活模式下日志回归保持真实隐藏窗口（win.isVisible() === false）。';
  const receiptSearch = 'PASS · 回执 ID 搜索专项：通过复制摘要定位原回执；右侧副屏 413813444 可见且未激活，专项结束恢复隐藏。';
  const historySearch = 'PASS · 历史搜索恢复专项：右侧副屏 413813444（屏幕 x=2560，主屏 x=0），窗口 (2744,106,1160,760) 可见且未激活。';
  const scriptSearch = 'PASS · 脚本标识搜索专项：全部字段和验证记录各打开两轮，四次均在右侧副屏 413813444（屏幕 x=2560，主屏 x=0），窗口 (2744,106,1160,760) 可见且未激活。';
  const boardFailureWindow = 'PASS · 看板失败摘要窗口专项：复制后窗口在右侧副屏 413813444 可见，win.isFocused() === false，专项结束恢复隐藏。';
  const summaryFiles = 'PASS · 运行摘要导出专项：.agentdeck-overview-test/run-AbCdEf/（排队时.md、开始执行后.md）';
  const triggerSummaryFiles = 'PASS · 运行摘要触发方式专项：.agentdeck-overview-test/run-GhIjKl/（运行摘要.md、定时跳过摘要.md）';
  const browserDelivery = 'PASS · 浏览器交付记录专项：右侧副屏 413813444 可见未激活；手动与自动化 Markdown 逐字节一致；第 2 步 · 断言文字；3 项通过；回执 ID 667a3a06-7d3e-47d8-9159-cbeb61796528、c8fa7e53-e366-49ab-a255-168ff26f4603；最终回复 "已按旧规则核对已有的登记表。"';
  const browserDeliveryFiles = 'PASS · 浏览器交付记录文件：.agentdeck-overview-test/run-JkLmNo/（手动交付记录.md、自动交付记录.md）';
  const fakeNpm = `
    const args = process.argv.slice(2);
    if (args[0] === 'test') {
      process.stdout.write('ℹ tests 814\\nℹ pass 814\\nℹ fail 0\\nℹ skipped 0\\n');
    } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
      process.stdout.write('> node desktop/scripts/test-windows-ui.mjs\\n');
      // Match the saved 345 tail while placing the missing evidence in the omitted middle.
      for (let i = 0; i < 40; i++) process.stdout.write('[Windows UI] warmup ' + 'w'.repeat(80) + '\\n');
      process.stdout.write('[Windows UI] 测试显示器 413813444 · 不激活模式（不验证系统前台焦点）\\n');
      process.stdout.write(${JSON.stringify([group, visibility, receiptSearch, historySearch, scriptSearch, boardFailureWindow, summaryFiles, triggerSummaryFiles, browserDelivery, browserDeliveryFiles, ''].join('\n'))});
      const padLine = '[Windows UI] middle trace ' + 'm'.repeat(120) + '\\n';
      const padCount = Math.ceil((${maxLog} + 8192) / padLine.length);
      for (let i = 0; i < padCount; i++) process.stdout.write(padLine);
      process.stdout.write([
        '[Windows UI] 检查汇总（18 套）',
        ...${JSON.stringify(suiteLines)},
        '[Windows UI] 测试前源文件 SHA-256 ${fingerprint}',
        '[Windows UI] 测试后源文件 SHA-256 ${fingerprint}',
        '[Windows UI] 总退出码 0',
      ].join('\\n') + '\\n');
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm, {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  });
  assert.equal(result.code, 0);
  assert.equal(result.boundedOutput.length, maxLog);
  const truncation = testLogTruncation(result.boundedOutput);
  assert.ok(truncation);
  for (const line of [group, visibility, historySearch, scriptSearch, boardFailureWindow, summaryFiles, triggerSummaryFiles, browserDelivery, browserDeliveryFiles]) {
    assert.ok(result.stdout.split('\n').includes(line));
    assert.ok(!result.boundedOutput.split('\n').includes(line));
  }

  const summary = reviewReceiptSummary({
    id: 'round-345',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
    log: result.boundedOutput,
  });
  assert.ok(summary);
  assert.equal(summary.node.state, 'passed');
  assert.deepEqual(summary.node.completeStats, { tests: 814, pass: 814, fail: 0, skipped: 0 });
  assert.equal(summary.windowsUi.state, 'passed');
  assert.equal(summary.windowsUi.suites, 18);
  assert.deepEqual(summary.windowsUi.breakdown.counts, { passed: 18, failed: 0, skipped: 0, unverified: 0 });
  assert.deepEqual(summary.windowsUi.breakdown.results.map(row => row.name), windowsUiSuites.map(([name]) => name));
  assert.deepEqual(summary.windowsUi.breakdown.results.map(row => row.durationMs), durations);
  assert.ok(summary.diagnostics);
  assert.ok(summary.diagnostics.schedule.some(line => line.includes('两阶段并行') && line.includes('413813444')));
  assert.ok(summary.diagnostics.schedule.some(line => line.includes('隐藏窗口组（3 套')));
  assert.ok(summary.diagnostics.windowsEvidence.some(line => line.includes('win.isVisible() === false')));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${receiptSearch}`));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${historySearch}`));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${scriptSearch}`));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${boardFailureWindow}`));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${summaryFiles}`));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${triggerSummaryFiles}`));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${browserDelivery}`));
  assert.ok(summary.diagnostics.windowsEvidence.includes(`[stdout] ${browserDeliveryFiles}`));
  // Corrupt only the isolated suite evidence, leaving the raw matching fingerprints in place.
  const changed = result.boundedOutput.replace(
    `测试后源文件 SHA-256 ${fingerprint}","[Windows UI] 总退出码 0"]`,
    `测试后源文件 SHA-256 ${'d'.repeat(64)}","[Windows UI] 总退出码 0"]`
  );
  assert.notEqual(changed, result.boundedOutput);
  assert.equal(parseReviewSummaryLog(changed).windowsUi.breakdown, undefined);
});

test('a passing Windows UI stage keeps stderr in the raw log without reporting omitted failure details', async () => {
  const stderr = Array.from({ length: 8 }, (_, index) => `Error: recovered Windows UI warning ${index}\n`).join('');
  const visibility = 'PASS · 窗口保持隐藏（win.isVisible() === false）。';
  const fakeNpm = `
    if (process.argv[2] === 'test') {
      process.stdout.write('# tests 1\\n# pass 1\\n# fail 0\\n# skipped 0\\n');
    } else {
      process.stderr.write(${JSON.stringify(stderr)});
      process.stdout.write(${JSON.stringify(visibility + '\n')});
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, stderr);
  assert.doesNotMatch(result.stdout, /\[Review\] 诊断 提示：部分明细因长度上限已省略/);
  const { windowsUi, diagnostics } = parseReviewSummaryLog(result.boundedOutput);
  assert.equal(windowsUi.state, 'passed');
  assert.equal(diagnostics.windowsUi.sourceLabel, 'stdout+stderr');
  assert.deepEqual(diagnostics.windowsUi.errors, []);
  assert.deepEqual(diagnostics.windowsEvidence, [`[stdout] ${visibility}`]);
  assert.equal(diagnostics.truncated, false);
});

test('Node failure summary includes stderr alongside one failure while Windows keeps its suite evidence', async () => {
  const nodeError = '[stderr] Error: Node cleanup failed';
  const windowsError = '[stderr] Error: unrelated Windows error';
  const suite = 'smoke-composer-order-ui.cjs (失败 · 退出码 1)';
  const log = [
    '[Review] 诊断开始',
    '[Review] 诊断 阶段 1/2 node：状态 未通过（退出码 2） · 来源 stdout+stderr',
    '[Review] 诊断 阶段 2/2 windows-ui：状态 未通过（退出码 1） · 来源 stdout+stderr',
    '[Review] 诊断 失败 node [stdout]：broken login',
    `[Review] 诊断 报错 node：${nodeError}`,
    `[Review] 诊断 失败 windows-ui [stderr]：${suite}`,
    `[Review] 诊断 报错 windows-ui：${windowsError}`,
    '[Review] 诊断结束',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
    '[Review] Node 统计 总数 1 · 通过 0 · 失败 1 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
  ].join('\n');
  const record = {
    id: 'node-stderr-summary',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 2,
    log,
  };
  const summary = reviewReceiptSummary(record);
  const nodeReason = `退出码 2 · [stdout] broken login；${nodeError}`;
  assert.equal(summary.node.failureReason, nodeReason);
  assert.deepEqual(summary.diagnostics.node.errors, [nodeError]);
  assert.equal(summary.windowsUi.failureReason, `退出码 1 · [stderr] ${suite}`);
  assert.deepEqual(summary.diagnostics.windowsUi.errors, [windowsError]);

  const { formatFailureReceiptSummary, reviewFailureItems } = await import('../ui/verification-view.mjs');
  const nodeItem = reviewFailureItems(record, summary).items.find(item => item.stageId === 'node');
  assert.equal(nodeItem.reason, nodeReason);
  const copiedLines = formatFailureReceiptSummary(record).split('\n');
  assert.ok(copiedLines.find(line => line.startsWith('- npm test · '))?.includes(nodeReason));
  const nodeDiagnosticsIndex = copiedLines.findIndex(line => line.startsWith('Node 阶段诊断'));
  assert.ok(nodeDiagnosticsIndex >= 0);
  assert.equal(copiedLines[nodeDiagnosticsIndex + 2], `- ${nodeError}`);
});

test('multi-stage mid-log failures with parallel interleaving and fake lookalike lines before/after truncation keep stage isolation', { skip: process.platform !== 'win32' }, async () => {
  const fingerprint = 'c'.repeat(64);
  const suiteLines = windowsUiSuites.map(([name]) =>
    name === 'smoke-readonly-result-ui.cjs'
      ? `${name} · 失败 · 退出码 1 · 3338ms`
      : `${name} · 通过 · 退出码 0 · 20ms`
  );
  const fakeNpm = `
    const args = process.argv.slice(2);
    const fs = require('node:fs');
    const marker = require('node:path').join(__dirname, 'node-tail');
    if (args[0] === 'test') {
      // Early head padding with fake lookalike diagnostic/summary lines inside head (kept before truncation).
      process.stdout.write('[Review] 诊断开始\\n[Review] 诊断 失败 node [stdout]：✖ head-fake-node\\n[Review] 诊断结束\\n');
      for (let i = 0; i < 40; i++) process.stdout.write('[Node] head padding ' + 'h'.repeat(80) + '\\n');
      // Real failure located in the omitted middle section.
      process.stdout.write('✖ mid-log node case (14.2ms)\\n');
      process.stdout.write('  AssertionError [ERR_ASSERTION]: node middle failure\\n');
      for (let i = 0; i < 8; i++) {
        process.stdout.write('✖ extra node case ' + i + ' ' + 'x'.repeat(220) + '\\n');
        process.stdout.write('AssertionError: ' + 'y'.repeat(220) + '\\n');
      }
      const padLine = '[Node] middle padding ' + 'n'.repeat(120) + '\\n';
      const padCount = Math.ceil((${maxLog} + 4096) / padLine.length);
      for (let i = 0; i < padCount; i++) process.stdout.write(padLine);
      process.stdout.write([
        '[Windows UI] 检查汇总（18 套）',
        '[Windows UI] smoke-readonly-result-ui.cjs 执行失败 fake Windows error from Node stream',
        '# tests 790', '# pass 789', '# fail 1', '# skipped 0', '',
      ].join('\\n'), () => fs.writeFileSync(marker, ''));
      process.exitCode = 2;
    } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
      process.stdout.write('> node desktop/scripts/test-windows-ui.mjs\\n');
      process.stderr.write('[Windows UI] smoke-readonly-result-ui.cjs 执行失败 AssertionError: win middle failure\\n');
      process.stderr.write('Error: unlabelled Windows-stage error\\n');
      const deadline = Date.now() + 5000;
      const ready = setInterval(() => {
        if (!fs.existsSync(marker)) {
          if (Date.now() >= deadline) { clearInterval(ready); process.exitCode = 99; }
          return;
        }
        clearInterval(ready);
        process.stdout.write([
          '✖ fake node from windows stream (1.0ms)',
          'ℹ fail 876',
          '[Review] 审查前组合测试未通过（总退出码 99）。',
          '[Windows UI] 检查汇总（18 套）',
          ...${JSON.stringify(suiteLines)},
          '[Windows UI] 测试前源文件 SHA-256 ${fingerprint}',
          '[Windows UI] 测试后源文件 SHA-256 ${fingerprint}',
          '[Windows UI] 总退出码 1',
        ].join('\\n') + '\\n');
        process.exitCode = 1;
      }, 10);
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm, {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  });
  assert.equal(result.code, 2);
  const truncation = testLogTruncation(result.boundedOutput);
  assert.ok(truncation);
  assert.match(result.boundedOutput.slice(0, truncation.headEnd), /head-fake-node/);
  assert.match(result.boundedOutput.slice(truncation.tailStart), /✖ fake node from windows stream/);
  assert.doesNotMatch(result.boundedOutput, /^✖ mid-log node case/m);

  const record = JSON.parse(JSON.stringify({
    id: 'multi-fail-mid',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 2,
    log: result.boundedOutput,
  }));
  const summary = reviewReceiptSummary(record);
  assert.ok(summary);
  assert.deepEqual(parseReviewSummaryLog(result.fullOutput), summary);
  assert.equal(summary.node.state, 'failed');
  assert.deepEqual(summary.node.completeStats, { tests: 790, pass: 789, fail: 1, skipped: 0 });
  assert.match(summary.node.failureReason, /mid-log node case/);
  assert.match(summary.node.failureReason, /node middle failure/);
  assert.doesNotMatch(summary.node.failureReason, /fake node from windows stream/);
  assert.doesNotMatch(summary.node.failureReason, /head-fake-node/);

  assert.equal(summary.windowsUi.state, 'failed');
  assert.deepEqual(summary.windowsUi.breakdown.counts, { passed: 17, failed: 1, skipped: 0, unverified: 0 });
  assert.match(summary.windowsUi.failureReason, /smoke-readonly-result-ui\.cjs/);
  assert.match(summary.windowsUi.failureReason, /win middle failure/);
  assert.doesNotMatch(summary.windowsUi.failureReason, /fake Windows error from Node stream/);
  assert.ok(summary.diagnostics);
  assert.equal(summary.diagnostics.truncated, true);
  assert.ok(summary.diagnostics.windowsUi.errors.includes('[stderr] Error: unlabelled Windows-stage error'));
  assert.ok(!summary.diagnostics.node.failures.some(item => item.includes('fake node from windows stream')));
  assert.ok(!summary.diagnostics.node.failures.some(item => item.includes('head-fake-node')));
  const { formatFailureReceiptSummary, reviewFailureItems } = await import('../ui/verification-view.mjs');
  const windowsFailure = reviewFailureItems(record, summary).items.find(item => item.stageId === 'windows-ui');
  assert.match(windowsFailure.reason, /\[stderr\] AssertionError: win middle failure/);
  const copiedSummary = formatFailureReceiptSummary(record);
  assert.match(copiedSummary, /Node 阶段诊断[\s\S]*node middle failure/);
  assert.match(copiedSummary, /smoke-readonly-result-ui\.cjs[\s\S]*win middle failure/);
  assert.doesNotMatch(copiedSummary, /unlabelled Windows-stage error/);
});

test('silent failing stage reports explicit missing evidence and diagnostics stay bounded under limit', async () => {
  const manyFailures = Array.from({ length: 20 }, (_, i) =>
    `process.stdout.write('✖ long-case-${i} ' + 'x'.repeat(220) + '\\n  AssertionError: detail-${i} ' + 'y'.repeat(220) + '\\n');`
  ).join('\n');
  const fakeNpm = `
    const args = process.argv.slice(2);
    if (args[0] === 'test') {
      ${manyFailures}
      process.exitCode = 1;
    } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
      // Truly silent failure on stdout and stderr.
      process.exit(1);
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm, {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  });
  assert.equal(result.code, 1);
  const diagStart = result.stdout.indexOf('[Review] 诊断开始');
  const diagEnd = result.stdout.indexOf('[Review] 诊断结束');
  assert.ok(diagStart >= 0 && diagEnd > diagStart);
  const diagBlock = result.stdout.slice(diagStart, diagEnd + '[Review] 诊断结束'.length);
  assert.ok(diagBlock.length <= 4096, `诊断块应不超过 4096 字符，实际 ${diagBlock.length}`);

  const summary = reviewReceiptSummary({
    id: 'silent-win',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    log: result.boundedOutput,
  });
  assert.ok(summary);
  assert.ok(summary.diagnostics);
  assert.equal(summary.diagnostics.truncated, true);
  assert.equal(summary.diagnostics.node.failures.length, 6);
  assert.ok(summary.diagnostics.node.failures.every(item => item.length <= '[stdout] '.length + 160 + 3 + 180));
  if (process.platform === 'win32') {
    assert.equal(summary.diagnostics.windowsUi.sourceLabel, '无输出');
    assert.match(summary.diagnostics.windowsUi.missingEvidence, /无输出/);
    assert.match(summary.windowsUi.failureReason, /无输出/);
  }
});

test('legacy review receipt without diagnostic block still parses normally with undefined diagnostics', () => {
  const legacyLog = [
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 746 · 通过 746 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  const summary = reviewReceiptSummary({
    id: 'legacy-ok',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
    log: legacyLog,
  });
  assert.ok(summary);
  assert.equal(summary.diagnostics, undefined);
  assert.deepEqual(summary.node.completeStats, { tests: 746, pass: 746, fail: 0, skipped: 0 });
  assert.equal(summary.windowsUi.suites, 18);
});

test('extractSuiteFailureEvidence keeps bounded AssertionError across long suite logs and handles timeout', async () => {
  const { createBoundedSuiteStreamCollector, extractSuiteFailureEvidence } = await import('../scripts/test-windows-ui.mjs');
  const collector = createBoundedSuiteStreamCollector(10, 200);
  collector.stderr.push('AssertionError [ERR_ASSERTION]: 键盘 Tab 选择断言\n');
  for (let i = 0; i < 40; i++) {
    collector.stderr.push(`cleanup log ${i} ${'z'.repeat(120)}\n`);
  }
  collector.flush();
  const snap = collector.snapshot();
  assert.equal(snap.stderr.tailLines.length, 10);
  const evidence = extractSuiteFailureEvidence(snap, { status: 1 });
  assert.equal(evidence?.source, 'stderr');
  assert.match(evidence?.text || '', /AssertionError \[ERR_ASSERTION\]: 键盘 Tab 选择断言/);

  const timeoutEvidence = extractSuiteFailureEvidence(snap, {
    error: Object.assign(new Error('Command timed out after 90000ms'), { code: 'ETIMEDOUT' }),
  });
  assert.match(timeoutEvidence?.text || '', /Command timed out after 90000ms/);
});

test('the first Windows build failure survives raw log truncation with all 18 suites unrun', async () => {
  const location = '../core/delivery-remediation.cjs:3:19';
  const reason = 'Could not resolve "node:path"';
  const rawEsbuild = [
    'X [ERROR] ' + reason,
    '',
    '    ' + location + ':',
    "      3 │ const path=require('node:path');",
    '        ╵                    ~~~~~~~~~~~',
  ];
  const buildErrors = [
    rawEsbuild,
    ['[Windows UI] Error: Build failed with 1 error:', location + ': ERROR: ' + reason],
    ['[Windows UI] Error: Build failed with 1 error: ' + location + ': ERROR: ' + reason],
  ];
  const fingerprint = 'f'.repeat(64);
  const suiteSummary = [
    '[Windows UI] 检查汇总（18 套）',
    ...windowsUiSuites.map(([name]) => name + ' · 未执行 · 退出码 未知'),
    '[Windows UI] 测试前源文件 SHA-256 ' + fingerprint,
    '[Windows UI] 测试后源文件 SHA-256 ' + fingerprint,
    '[Windows UI] 总退出码 1',
  ].join('\n') + '\n';
  const { formatFailureReceiptSummary, reviewFailureItems } = await import('../ui/verification-view.mjs');
  for (const buildLines of buildErrors) {
    const padding = 'build trace '.padEnd(120, 'x') + '\n';
    const fakeNpm = [
      "if (process.argv[2] === 'test') {",
      '  process.stdout.write(' + JSON.stringify('ℹ tests 884\nℹ pass 884\nℹ fail 0\nℹ skipped 0\n') + ');',
      '} else {',
      '  const pad = ' + JSON.stringify(padding) + '.repeat(' + Math.ceil(maxLog / padding.length) + ');',
      '  process.stderr.write(pad);',
      '  process.stderr.write(' + JSON.stringify(buildLines.join('\n') + '\n') + ');',
      '  process.stderr.write(' + JSON.stringify('X [ERROR] later build failure\n    later.js:5:8:\n') + ');',
      '  process.stderr.write(pad);',
      '  process.stdout.write(' + JSON.stringify(suiteSummary) + ');',
      '  process.exitCode = 1;',
      '}',
    ].join('\n');
    const result = await runReviewWithFakeNpm(fakeNpm);
    assert.equal(result.code, 1, result.stderr.slice(-500));
    assert.ok(testLogTruncation(result.boundedOutput));
    assert.ok(result.fullOutput.includes(buildLines[0]));
    assert.ok(!result.boundedOutput.includes(buildLines[0]));
    const record = {
      id: 'windows-build-failure', kind: 'test', scriptId: 'npm:test:review', workbenchTest: true,
      state: 'failed', exitCode: 1, log: result.boundedOutput,
    };
    const summary = reviewReceiptSummary(record);
    assert.ok(summary);
    assert.equal(summary.node.state, 'passed');
    const diagnostic = '[stderr] ' + location + ': ERROR: ' + reason;
    assert.deepEqual(summary.diagnostics.windowsUi.errors, [diagnostic]);
    assert.deepEqual(summary.windowsUi.breakdown.counts, { passed: 0, failed: 0, skipped: 18, unverified: 0 });
    const failures = reviewFailureItems(record, summary);
    assert.equal(failures.skippedSuites, 18);
    assert.equal(failures.items.length, 1);
    assert.ok(failures.items[0].reason.includes(diagnostic));
    const copied = formatFailureReceiptSummary(record);
    assert.ok(copied.includes(diagnostic));
    assert.match(copied, /18 套 Windows UI 未执行/);
  }
});

test('parallel passing suite simulated Error does not displace failing suite assertion after 64KiB truncation, and legacy receipt without suite evidence stays openable', { skip: process.platform !== 'win32' }, async () => {
  const fingerprint = 'e'.repeat(64);
  const suiteLines = windowsUiSuites.map(([name]) =>
    name === 'smoke-composer-order-ui.cjs'
      ? `${name} · 失败 · 退出码 1 · 4120ms`
      : `${name} · 通过 · 退出码 0 · 25ms`
  );
  const fakeNpm = `
    const args = process.argv.slice(2);
    if (args[0] === 'test') {
      process.stdout.write('ℹ tests 820\\nℹ pass 820\\nℹ fail 0\\nℹ skipped 0\\n');
    } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
      process.stdout.write('> node desktop/scripts/test-windows-ui.mjs\\n');
      process.stdout.write('[Windows UI] 测试显示器 413813444 · 不激活模式（不验证系统前台焦点）\\n');
      // Parallel passing suite emits simulated Error to stderr.
      process.stderr.write('Error: Isolated clipboard write failure\\n');
      process.stderr.write('X [ERROR] simulated esbuild error\\n\\n    fixture.js:9:2:\\n');
      process.stderr.write('[Windows UI] Error: Build failed with 1 error: fixture.js:9:2: ERROR: simulated esbuild error\\n');
      // Failing suite emits its isolated bounded evidence line.
      process.stderr.write('[Windows UI] smoke-composer-order-ui.cjs 执行失败 (失败 · 退出码 1) [stderr] AssertionError [ERR_ASSERTION]: 键盘 Tab 选择断言\\n');
      const padLine = '[Windows UI] parallel trace ' + 'p'.repeat(120) + '\\n';
      const padCount = Math.ceil((${maxLog} + 8192) / padLine.length);
      for (let i = 0; i < padCount; i++) process.stdout.write(padLine);
      process.stdout.write([
        '[Windows UI] 检查汇总（18 套）',
        ...${JSON.stringify(suiteLines)},
        '[Windows UI] 测试前源文件 SHA-256 ${fingerprint}',
        '[Windows UI] 测试后源文件 SHA-256 ${fingerprint}',
        '[Windows UI] 总退出码 1',
      ].join('\\n') + '\\n');
      process.exitCode = 1;
    }
  `;

  const result = await runReviewWithFakeNpm(fakeNpm, {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  });
  assert.equal(result.code, 1);
  assert.ok(testLogTruncation(result.boundedOutput), '长日志应触发 64KiB 截断');
  assert.ok(result.fullOutput.includes('Isolated clipboard write failure'), '原始日志应保留通过套件的模拟 Error');

  const record = {
    id: '5a02481f-new',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    log: result.boundedOutput,
  };
  const summary = reviewReceiptSummary(record);
  assert.ok(summary, '标准汇总应可解析');
  assert.deepEqual(summary.windowsUi.breakdown.counts, { passed: 17, failed: 1, skipped: 0, unverified: 0 });
  assert.deepEqual(summary.windowsUi.breakdown.results.map(r => r.name), windowsUiSuites.map(([name]) => name));
  assert.match(summary.windowsUi.failureReason, /smoke-composer-order-ui\.cjs/);
  assert.match(summary.windowsUi.failureReason, /键盘 Tab 选择断言/);
  assert.doesNotMatch(summary.windowsUi.failureReason, /Isolated clipboard write failure/);
  assert.ok(result.fullOutput.includes('simulated esbuild error'));
  assert.ok(!summary.diagnostics.windowsUi.errors.some(error => error.includes('simulated esbuild error')));

  const { formatFailureReceiptSummary, reviewFailureItems } = await import('../ui/verification-view.mjs');
  const failureItems = reviewFailureItems(record, summary);
  assert.equal(failureItems.items.length, 1);
  assert.equal(failureItems.items[0].label, 'smoke-composer-order-ui.cjs');
  assert.match(failureItems.items[0].reason, /退出码 1 · \[stderr\] AssertionError \[ERR_ASSERTION\]: 键盘 Tab 选择断言/);
  assert.doesNotMatch(failureItems.items[0].reason, /Isolated clipboard write failure/);

  const copiedSummary = formatFailureReceiptSummary(record);
  assert.match(copiedSummary, /smoke-composer-order-ui\.cjs · 失败 · 退出码 1 · \[stderr\] AssertionError \[ERR_ASSERTION\]: 键盘 Tab 选择断言/);
  assert.doesNotMatch(copiedSummary, /Isolated clipboard write failure/);

  // Legacy receipt without suite-level evidence still opens cleanly and omits stage-level stderr from failure reason & copied summary.
  const legacyLogWithStageStderr = [
    windowsReceiptLog(1, { 'smoke-composer-order-ui.cjs': '失败 · 退出码 1 · 4120ms' }),
    '[Review] 诊断开始',
    '[Review] 诊断 阶段 1/2 node：状态 通过（退出码 0） · 来源 stdout',
    '[Review] 诊断 阶段 2/2 windows-ui：状态 未通过（退出码 1） · 来源 stdout+stderr',
    `[Review] 诊断 套件 windows-ui [stdout]：${JSON.stringify(['[Windows UI] 检查汇总（18 套）', ...suiteLines, `[Windows UI] 测试前源文件 SHA-256 ${fingerprint}`, `[Windows UI] 测试后源文件 SHA-256 ${fingerprint}`, '[Windows UI] 总退出码 1'])}`,
    '[Review] 诊断 失败 windows-ui [stdout]：smoke-composer-order-ui.cjs (失败 · 退出码 1)',
    '[Review] 诊断 报错 windows-ui：[stderr] Error: Isolated clipboard write failure',
    '[Review] 诊断结束',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 820 · 通过 820 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');
  const legacyRecord = {
    id: '5a02481f-b2a7-4a9c-8e9e-62444bacd480',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'failed',
    exitCode: 1,
    log: legacyLogWithStageStderr,
  };
  const legacySummary = reviewReceiptSummary(legacyRecord);
  assert.ok(legacySummary, '缺少套件直连证据的旧回执应可正常打开解析');
  assert.deepEqual(legacySummary.windowsUi.breakdown.counts, { passed: 17, failed: 1, skipped: 0, unverified: 0 });
  const legacyFailures = reviewFailureItems(legacyRecord, legacySummary);
  assert.equal(legacyFailures.items.length, 1);
  assert.equal(legacyFailures.items[0].label, 'smoke-composer-order-ui.cjs');
  assert.equal(legacyFailures.items[0].reason, '退出码 1');
  const legacyCopied = formatFailureReceiptSummary(legacyRecord);
  assert.match(legacyCopied, /smoke-composer-order-ui\.cjs · 失败 · 退出码 1/);
  assert.doesNotMatch(legacyCopied, /Isolated clipboard write failure/);
});

test('windowsUi.breakdown.slowest extracts up to 3 slowest executed suites and omits unexecuted or untimed rows', () => {
  const durations = [10489, 6709, 8653, 2104, 2953, 3862, 13229, 2942, 21446, 38738, 1581, 4064, 3812, 2463, 30830, 2088, 1609, 6070];
  const passOverrides = Object.fromEntries(windowsUiSuites.map(([name], index) => [name, `通过 · 退出码 0 · ${durations[index]}ms`]));
  const passSummary = reviewReceiptSummary({
    id: 'slowest-pass',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
    log: [
      windowsReceiptLog(0, passOverrides),
      '[Review] 分项摘要',
      '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
      '[Review] Node 统计 总数 820 · 通过 820 · 失败 0 · 跳过 0',
      '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
      '[Review] Windows UI 统计 18 套',
      '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
    ].join('\n'),
  });
  assert.deepEqual(
    passSummary.windowsUi.breakdown.slowest.map(({ name, durationMs }) => [name, durationMs]),
    [
      ['smoke-verification-log-ui.cjs', 38738],
      ['smoke-history-search-ui.cjs', 30830],
      ['smoke-named-browser-receipts.cjs', 21446],
    ]
  );

  // Fewer than 3 timed suites (others skipped without durationMs) and legacy rows without durationMs.
  const partialOverrides = Object.fromEntries(windowsUiSuites.map(([name], index) => {
    if (index === 0) return [name, '失败 · 退出码 1 · 4200ms'];
    if (index === 1) return [name, '通过 · 退出码 0 · 1500ms'];
    return [name, '未执行 · 退出码 未知'];
  }));
  const partialSummary = reviewReceiptSummary({
    ...round330Receipt,
    log: [windowsReceiptLog(1, partialOverrides), ...round330Summary, round330Footer].join('\n'),
  });
  assert.deepEqual(
    partialSummary.windowsUi.breakdown.slowest.map(({ name, state, durationMs }) => [name, state, durationMs]),
    [
      [windowsUiSuites[0][0], 'failed', 4200],
      [windowsUiSuites[1][0], 'passed', 1500],
    ]
  );

  const untimedOverrides = Object.fromEntries(windowsUiSuites.map(([name]) => [name, '通过 · 退出码 0']));
  const untimedSummary = reviewReceiptSummary({
    id: 'slowest-untimed',
    kind: 'test',
    scriptId: 'npm:test:review',
    workbenchTest: true,
    state: 'passed',
    exitCode: 0,
    log: [
      windowsReceiptLog(0, untimedOverrides),
      '[Review] 分项摘要',
      '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
      '[Review] Node 统计 总数 820 · 通过 820 · 失败 0 · 跳过 0',
      '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
      '[Review] Windows UI 统计 18 套',
      '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
    ].join('\n'),
  });
  assert.deepEqual(untimedSummary.windowsUi.breakdown.slowest, []);

  // Oversized (> MAX_SAFE_INTEGER) durationMs must only omit that row's ranking duration, keeping breakdown intact;
  // "启动错误" with durationMs must not enter slowest; equal durations preserve original suite order.
  const edgeOverrides = Object.fromEntries(windowsUiSuites.map(([name], index) => {
    if (index === 0) return [name, '通过 · 退出码 0 · 9007199254740992ms'];
    if (index === 1) return [name, '启动错误 · 退出码 未知 · 9500ms'];
    if (index === 2) return [name, '通过 · 退出码 0 · 2500ms'];
    if (index === 3) return [name, '通过 · 退出码 0 · 2500ms'];
    if (index === 4) return [name, '通过 · 退出码 0 · 2500ms'];
    if (index === 5) return [name, '失败 · 退出码 1 · 1800ms'];
    if (index === 6) return [name, '通过 · 退出码 0 · 0ms'];
    if (index === 7) return [name, '未执行 · 退出码 未知 · 9000ms'];
    if (index === 8) return [name, '通过 · 退出码 0 · -1ms'];
    return [name, '通过 · 退出码 0 · 100ms'];
  }));
  const edgeSummary = reviewReceiptSummary({
    ...round330Receipt,
    log: [windowsReceiptLog(1, edgeOverrides), ...round330Summary, round330Footer].join('\n'),
  });
  assert.deepEqual(edgeSummary.windowsUi.breakdown.counts, { passed: 15, failed: 1, skipped: 1, unverified: 1 });
  assert.equal(edgeSummary.windowsUi.breakdown.results.length, 18);
  assert.deepEqual(
    edgeSummary.windowsUi.breakdown.results.slice(0, 9).map(row => row.durationMs),
    [undefined, undefined, 2500, 2500, 2500, 1800, 0, undefined, undefined]
  );
  assert.deepEqual(
    edgeSummary.windowsUi.breakdown.slowest.map(({ name, durationMs }) => [name, durationMs]),
    [
      [windowsUiSuites[2][0], 2500],
      [windowsUiSuites[3][0], 2500],
      [windowsUiSuites[4][0], 2500],
    ]
  );
});

test('review diagnostics report real parallel group count and 18-suite count for 2, 3, and 4 lanes', { skip: process.platform !== 'win32' }, async () => {
  const fingerprint = 'f'.repeat(64);
  const suiteLines = windowsUiSuites.map(([name]) => `${name} · 通过 · 退出码 0 · 20ms`);
  for (const [lanesValue, expectedLabel, scheduleLine] of [
    ['', '2 组并行', '[Windows UI] 并行调度：隐藏窗口组（4 套：smoke-delivery-record-ui.cjs, smoke-verification-log-ui.cjs, smoke-history-search-ui.cjs, smoke-diff-review.cjs）与其余套件（14 套）并行运行，最多 2 个套件进程同时运行。'],
    ['2', '3 组并行', '[Windows UI] 并行调度：三组并行（组1（12 套）、组2（4 套）、组3（2 套）），最多 3 个套件进程同时运行。'],
    ['3', '4 组并行', '[Windows UI] 并行调度：四组并行（组1（11 套）、组2（2 套）、组3（2 套）、组4（3 套）），最多 4 个套件进程同时运行。'],
  ]) {
    const fakeNpm = `
      const args = process.argv.slice(2);
      if (args[0] === 'test') {
        process.stdout.write('ℹ tests 820\\nℹ pass 820\\nℹ fail 0\\nℹ skipped 0\\n');
      } else if (args[0] === 'run' && args[1] === 'test:windows-ui') {
        process.stdout.write('> node desktop/scripts/test-windows-ui.mjs\\n');
        process.stdout.write('[Windows UI] 测试显示器 413813444 · 不激活模式（不验证系统前台焦点）\\n');
        process.stdout.write(${JSON.stringify(scheduleLine + '\n')});
        process.stdout.write([
          '[Windows UI] 检查汇总（18 套）',
          ...${JSON.stringify(suiteLines)},
          '[Windows UI] 测试前源文件 SHA-256 ${fingerprint}',
          '[Windows UI] 测试后源文件 SHA-256 ${fingerprint}',
          '[Windows UI] 总退出码 0',
        ].join('\\n') + '\\n');
      }
    `;
    const result = await runReviewWithFakeNpm(fakeNpm, {
      AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
      AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
      AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: lanesValue,
    });
    assert.equal(result.code, 0);
    const summary = reviewReceiptSummary({
      id: `lanes-${lanesValue || 'default'}`,
      kind: 'test',
      scriptId: 'npm:test:review',
      workbenchTest: true,
      state: 'passed',
      exitCode: 0,
      log: result.boundedOutput,
    });
    assert.ok(summary);
    assert.equal(summary.windowsUi.suites, 18);
    assert.ok(summary.diagnostics.schedule.some(line => line.includes(expectedLabel)), `应包含 ${expectedLabel}`);
    assert.ok(summary.diagnostics.schedule.some(line => line.includes(scheduleLine.replace('[Windows UI] ', ''))), '应保留 Windows UI 并行调度组数明细');
  }
});
