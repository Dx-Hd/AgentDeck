import { spawn } from 'node:child_process';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import projectTestLog from '../core/project-test-log.cjs';
import testOutputLines from '../core/test-output-lines.cjs';
import reviewStageProgress from '../core/review-stage-progress.cjs';
import windowsUiSuites from '../core/windows-ui-suites.cjs';
import { resolveParallelGroupCount } from './test-windows-ui.mjs';

const repository = path.resolve(import.meta.dirname, '..', '..');
const { maxReviewDiagnostics: MAX_DIAG_BLOCK_CHARS, parseWindowsUiResults } = projectTestLog;
const { createLineParser, MAX_SUMMARY_LINE_LENGTH } = testOutputLines;
const { reviewStageTokenEnv, reviewStageLine, observeReviewStages } = reviewStageProgress;
const windowsSuiteNames = new Set(windowsUiSuites.map(([name]) => name));

export { MAX_DIAG_BLOCK_CHARS, createLineParser, MAX_SUMMARY_LINE_LENGTH };
const MAX_STAGE_ITEMS = 6;
const MAX_DIAG_LINE_CHARS = 240;

function truncateDiagText(text, limit = MAX_DIAG_LINE_CHARS) {
  const clean = String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (clean.length <= limit) return clean;
  const cut = Math.max(0, limit - 1);
  const code = clean.charCodeAt(cut - 1);
  const safeEnd = code >= 0xd800 && code <= 0xdbff ? cut - 1 : cut;
  return clean.slice(0, safeEnd) + '…';
}

function runNpm(args, windowsToken) {
  const env = { ...process.env };
  delete env.AGENTDECK_REVIEW_SERIAL_PHASES;
  delete env[reviewStageTokenEnv];
  delete env.AGENTDECK_SAVE_OVERVIEW_TEST_EVIDENCE;
  if (args[1] === 'test:windows-ui') env.AGENTDECK_SAVE_OVERVIEW_TEST_EVIDENCE = '1';
  else delete env.AGENTDECK_UI_TEST_PRIMARY;
  if (windowsToken) env[reviewStageTokenEnv] = windowsToken;
  const options = { cwd: repository, env, stdio: ['inherit', 'pipe', 'pipe'], windowsHide: true };
  const npmCli = process.env.npm_execpath;
  if (npmCli && /\.(?:c|m)?js$/i.test(npmCli)) {
    return spawn(process.execPath, [npmCli, ...args], options);
  }
  const onWindows = process.platform === 'win32';
  return spawn(onWindows ? 'npm.cmd' : 'npm', args, { ...options, shell: onWindows });
}

export function parseNodeSummaryLine(line, stats) {
  const clean = stripVTControlCharacters(line).trim();
  const match = /^(?:ℹ|#)\s+(tests|pass|fail|skipped)\s+(\d+)$/.exec(clean);
  if (!match) return false;
  stats[match[1]] = Number(match[2]);
  return true;
}

export function parseWindowsUiSummaryLine(line, stats) {
  const clean = stripVTControlCharacters(line).trim();
  const match = /^\[Windows UI\]\s*检查汇总（(\d+)\s*套）$/.exec(clean);
  if (!match) return false;
  stats.suites = Number(match[1]);
  return true;
}

const stages = [
  { id: 'node', label: 'npm test', args: ['test'], createStats: () => ({ tests: null, pass: null, fail: null, skipped: null }), parseLine: parseNodeSummaryLine },
  { id: 'windows-ui', label: 'npm run test:windows-ui', args: ['run', 'test:windows-ui'], createStats: () => ({ suites: null }), parseLine: parseWindowsUiSummaryLine },
];

export function createStageDiagnosticsCollector(stageId) {
  let hasStdout = false;
  let hasStderr = false;
  const failures = [];
  const failureIndexByKey = new Map();
  const extraErrors = [];
  const seenExtraErrors = new Set();
  const scheduleNotes = [];
  const seenSchedule = new Set();
  const visibilityEvidence = [];
  const seenVisibility = new Set();
  const namedWindowEvidence = new Map();
  const nodeFailureByStream = {};
  const windowsTail = [];
  let omittedEvidence = false;
  let omittedFailures = false;

  const keepUnique = (list, seen, value, max = MAX_STAGE_ITEMS) => {
    const text = truncateDiagText(value);
    if (!text || seen.has(text)) return true;
    if (list.length >= max) return false;
    seen.add(text);
    list.push(text);
    return true;
  };

  const recordError = text => {
    if (!keepUnique(extraErrors, seenExtraErrors, text)) omittedFailures = true;
  };

  let windowsSuiteStarted = false;
  let buildError = '';
  let buildHeader = '';
  let pendingBuildHeader = false;
  let pendingEsbuildReason = '';

  const buildHeaderPattern = /^(?:Error:\s*)?Build failed with \d+ errors?:\s*(.*)$/i;
  const esbuildReasonPattern = /^(?:[✘X]\s+)?\[ERROR\]\s+(.+)$/;
  const buildDetailPattern = /^(.+?:\d+(?::\d+)?):\s*ERROR:\s*(.+)$/i;
  const buildLocationPattern = /^(.+?:\d+(?::\d+)?):$/;

  const handleStderrBuildLine = error => {
    if (!error) return false;
    const header = buildHeaderPattern.exec(error);
    const detail = buildDetailPattern.exec(header?.[1] || error);
    const location = pendingEsbuildReason && buildLocationPattern.exec(error);
    if (detail && (header || pendingBuildHeader)) {
      buildError ||= truncateDiagText('[stderr] ' + detail[0]);
    } else if (location) {
      buildError ||= truncateDiagText('[stderr] ' + location[1] + ': ERROR: ' + pendingEsbuildReason);
    }
    if (header) buildHeader ||= truncateDiagText('[stderr] ' + error);
    pendingBuildHeader = Boolean(header && !header[1]);
    pendingEsbuildReason = esbuildReasonPattern.exec(error)?.[1] || '';
    return Boolean(header || detail || location || pendingEsbuildReason);
  };

  const upsertFailure = (key, title, source) => {
    const cleanTitle = truncateDiagText(title, 160);
    if (!cleanTitle) return null;
    if (failureIndexByKey.has(key)) {
      return failures[failureIndexByKey.get(key)];
    }
    if (failures.length >= MAX_STAGE_ITEMS) { omittedFailures = true; return null; }
    const item = { title: cleanTitle, error: '', source };
    failureIndexByKey.set(key, failures.length);
    failures.push(item);
    return item;
  };

  const looksLikeErrorDetail = clean =>
    /^(?:\[?[a-z]*Error(?:[\s:[\]]|$)|ERR_[A-Z0-9_]+\b|npm (?:error|ERR!) code\b)/i.test(clean);

  const markOutput = streamName => {
    if (streamName === 'stdout') hasStdout = true;
    else if (streamName === 'stderr') hasStderr = true;
  };

  return {
    markOutput,
    recordLaunchError(text) {
      recordError(`[包装器] ${text}`);
    },
    onLine(streamName, rawLine) {
      markOutput(streamName);
      const clean = stripVTControlCharacters(rawLine).trim();

      if (stageId === 'node') {
        const failMatch = /^✖\s+(.+)$/.exec(clean);
        if (failMatch && failMatch[1].trim() !== 'failing tests:') {
          const title = failMatch[1].trim();
          const key = title.replace(/\s*\(\d+(?:\.\d+)?ms\)$/, '');
          nodeFailureByStream[streamName] = upsertFailure(key, title, streamName);
          return;
        }
        const activeFailure = nodeFailureByStream[streamName];
        if (activeFailure && !activeFailure.error && looksLikeErrorDetail(clean) && !/^npm /.test(clean)) {
          activeFailure.error = truncateDiagText(clean, 180);
          return;
        }
        delete nodeFailureByStream[streamName];
        if (streamName === 'stderr' && looksLikeErrorDetail(clean)) {
          recordError(`[stderr] ${clean}`);
        }
        return;
      }

      // windows-ui stage: only processes lines from the windows-ui child streams.
      if (streamName === 'stdout') {
        if (!clean) return;
        if (clean.startsWith('[Windows UI] ') && windowsSuiteNames.has(clean.slice('[Windows UI] '.length))) {
          windowsSuiteStarted = true;
        }
        windowsTail.push(clean);
        if (windowsTail.length > windowsUiSuites.length + 4) windowsTail.shift();
        const displayMatch = /^\[Windows UI\]\s+((?:测试显示器|默认显示器)\s+.+)$/.exec(clean);
        if (displayMatch) {
          if (!keepUnique(scheduleNotes, seenSchedule, displayMatch[1], 2)) omittedEvidence = true;
          return;
        }
        const parallelMatch = /^\[Windows UI\]\s+(并行调度：.+)$/.exec(clean);
        if (parallelMatch) {
          if (!keepUnique(scheduleNotes, seenSchedule, parallelMatch[1], 2)) omittedEvidence = true;
          return;
        }
        const passMatch = /^PASS\s+·\s+(.+)$/.exec(clean);
        const windowCheck = /^(回执 ID 搜索专项|历史搜索恢复专项|脚本标识搜索专项|看板失败摘要窗口专项|运行摘要导出专项|运行摘要触发方式专项|浏览器交付记录专项|浏览器交付记录文件|正式 PR 交付记录专项|正式 PR 交付记录文件)：/.exec(passMatch?.[1] || '');
        if (windowCheck) {
          namedWindowEvidence.set(windowCheck[1], truncateDiagText(passMatch[0]));
          return;
        }
        if (passMatch && /(?:^中断摘要专项：|isVisible\(\)|隔离[主副]屏不激活模式下.*隐藏窗口)/.test(passMatch[1])) {
          if (!keepUnique(visibilityEvidence, seenVisibility, passMatch[0], 2)) omittedEvidence = true;
          return;
        }
      }

      const winExecFail = /^\[Windows UI\]\s+([^\s]+\.cjs)\s+执行失败(?:\s+(.*))?$/.exec(clean);
      if (winExecFail && windowsSuiteNames.has(winExecFail[1])) {
        windowsSuiteStarted = true;
        const suiteName = winExecFail[1];
        let rest = (winExecFail[2] || '').trim();
        let detailSource = streamName;
        const statusPrefix = /^\(([^)]+)\)\s*(.*)$/.exec(rest);
        if (statusPrefix) {
          rest = statusPrefix[2].trim();
        }
        const sourcePrefix = /^\[(stdout|stderr)\]\s*(.*)$/.exec(rest);
        if (sourcePrefix) {
          detailSource = sourcePrefix[1];
          rest = sourcePrefix[2].trim();
        }
        const item = upsertFailure(suiteName, suiteName, detailSource);
        if (item && rest && !item.error) {
          item.source = detailSource;
          item.error = truncateDiagText(rest, 180);
        }
        return;
      }

      const error = clean.replace(/^\[Windows UI\]\s*/, '');
      if (streamName === 'stderr' && !handleStderrBuildLine(error) && looksLikeErrorDetail(error)) {
        recordError(`[stderr] ${error}`);
      }
    },
    snapshot(exitCode, stats) {
      const windowsResults = stageId === 'windows-ui' && parseWindowsUiResults(windowsTail, stats.suites, exitCode, true);
      // The build runs before any suite. Suite stderr can contain simulated esbuild output.
      const buildDiagnostic = exitCode !== 0 && !windowsSuiteStarted &&
        (!windowsResults || windowsResults.counts.skipped === stats.suites) && (buildError || buildHeader);
      if (windowsResults) {
        const suiteByName = new Map(windowsResults.results.map(suite => [suite.name, suite]));
        for (let i = failures.length - 1; i >= 0; i--) {
          const item = failures[i];
          const suiteName = item.title.split(/\s|\(/, 1)[0];
          const matched = suiteByName.get(suiteName);
          if (matched && matched.state === 'passed') {
            failures.splice(i, 1);
          }
        }
        for (const suite of windowsResults.results) {
          if (suite.state === 'failed' || suite.state === 'unverified') {
            const code = suite.exitCode ?? '未知';
            const title = `${suite.name} (${suite.status} · 退出码 ${code})`;
            const existing = failures.find(item => item.title === suite.name || item.title.startsWith(suite.name + ' ('));
            if (existing) {
              existing.title = title;
            } else {
              upsertFailure(suite.name, title, 'stdout');
            }
          }
        }
      }
      const sources = [];
      if (hasStdout) sources.push('stdout');
      if (hasStderr) sources.push('stderr');
      return {
        hasOutput: hasStdout || hasStderr,
        sourceLabel: sources.length ? sources.join('+') : '无输出',
        failures: failures.map(item => ({ ...item })),
        extraErrors: buildDiagnostic ? [buildDiagnostic] : [...extraErrors],
        scheduleNotes: [...scheduleNotes],
        visibilityEvidence: [...visibilityEvidence, ...namedWindowEvidence.values()],
        windowsResults: windowsResults ? windowsTail : null,
        omittedEvidence,
        omittedFailures: !buildDiagnostic && omittedFailures,
      };
    },
  };
}

export function formatReviewDiagnostics(stageList, resultsById, scheduleInfo = '') {
  const lines = ['[Review] 诊断开始'];
  if (scheduleInfo) {
    lines.push(`[Review] 诊断 调度：${truncateDiagText(scheduleInfo, 220)}`);
  }
  const stageDetails = [];
  let omittedDetails = false;
  for (const [index, stage] of stageList.entries()) {
    const result = resultsById.get(stage.id);
    if (!result) {
      lines.push(`[Review] 诊断 阶段 ${index + 1}/${stageList.length} ${stage.id}：状态 未执行 · 来源 未运行`);
      continue;
    }
    const diag = result.diagnostics || {
      hasOutput: false,
      sourceLabel: '无输出',
      failures: [],
      extraErrors: [],
      scheduleNotes: [],
      visibilityEvidence: [],
    };
    const outcome = result.exitCode === 0 ? '通过' : '未通过';
    lines.push(
      `[Review] 诊断 阶段 ${index + 1}/${stageList.length} ${stage.id}：状态 ${outcome}（退出码 ${result.exitCode}） · 来源 ${diag.sourceLabel}`
    );
    if (stage.id === 'windows-ui') {
      omittedDetails ||= Boolean(diag.omittedEvidence);
      for (const note of diag.scheduleNotes) {
        lines.push(`[Review] 诊断 调度 ${stage.id} [stdout]：${note}`);
      }
      for (const ev of diag.visibilityEvidence) {
        lines.push(`[Review] 诊断 证据 ${stage.id} [stdout]：${ev}`);
      }
      const suiteResults = diag.windowsResults ? JSON.stringify(diag.windowsResults) : '';
      if (suiteResults.length > 1700) omittedDetails = true;
      else if (suiteResults) lines.push(`[Review] 诊断 套件 windows-ui [stdout]：${suiteResults}`);
    }
    if (!diag.hasOutput) {
      lines.push(`[Review] 诊断 缺证据 ${stage.id}：该阶段进程流无输出，无法提取明细`);
    } else if (result.exitCode !== 0 && !diag.failures.length && !diag.extraErrors.length) {
      lines.push(`[Review] 诊断 缺证据 ${stage.id}：进程流有输出但未捕获到具体失败项或报错行`);
    }
    if (result.exitCode !== 0) {
      omittedDetails ||= Boolean(diag.omittedFailures);
      const details = [];
      for (const item of diag.failures) {
        const reason = item.error ? ` | ${item.error}` : '';
        details.push(`[Review] 诊断 失败 ${stage.id} [${item.source}]：${item.title}${reason}`);
      }
      for (const err of diag.extraErrors) {
        details.push(`[Review] 诊断 报错 ${stage.id}：${err}`);
      }
      stageDetails.push(details);
    }
  }

  const footer = '[Review] 诊断结束';
  const limitNotice = '[Review] 诊断 提示：部分明细因长度上限已省略';
  let remaining = MAX_DIAG_BLOCK_CHARS - lines.join('\n').length - footer.length - limitNotice.length - 2;
  // Alternate stages so a busy Node stream cannot displace Windows failure details.
  for (let i = 0; i < Math.max(0, ...stageDetails.map(details => details.length)); i++) {
    for (const details of stageDetails) {
      const line = details[i];
      if (!line) continue;
      const cost = line.length + 1;
      if (cost > remaining) { omittedDetails = true; continue; }
      lines.push(line);
      remaining -= cost;
    }
  }
  if (omittedDetails) lines.push(limitNotice);
  lines.push(footer);
  return lines;
}

const formatCount = value => (Number.isInteger(value) ? String(value) : '未取得');

export function formatReviewSummary(stageList, resultsById) {
  const lines = ['[Review] 分项摘要'];
  for (const [index, stage] of stageList.entries()) {
    const result = resultsById.get(stage.id);
    const title = `[Review] 阶段 ${index + 1}/${stageList.length} ${stage.label}`;
    if (!result) {
      lines.push(`${title} 状态 未执行`);
      lines.push(stage.id === 'node' ? '[Review] Node 统计 未执行' : '[Review] Windows UI 统计 未执行');
      continue;
    }
    const outcome = result.exitCode === 0 ? '通过' : '未通过';
    lines.push(`${title} 状态 ${outcome}（退出码 ${result.exitCode}）`);
    if (stage.id === 'node') {
      const { tests, pass, fail, skipped } = result.stats;
      lines.push(`[Review] Node 统计 总数 ${formatCount(tests)} · 通过 ${formatCount(pass)} · 失败 ${formatCount(fail)} · 跳过 ${formatCount(skipped)}`);
    } else {
      const { suites } = result.stats;
      lines.push(`[Review] Windows UI 统计 ${Number.isInteger(suites) ? `${suites} 套` : '套数 未取得'}`);
    }
  }
  return lines;
}

async function runStage(stage, index) {
  const { id, label, args, createStats, parseLine } = stage;
  const prefix = `[Review] 阶段 ${index + 1}/${stages.length}`;
  console.log(`\n${prefix}：运行 ${label}`);
  const stats = createStats();
  const diagnostics = createStageDiagnosticsCollector(id);
  const stdoutParser = createLineParser(line => {
    parseLine(line, stats);
    diagnostics.onLine('stdout', line);
  });
  const stderrParser = createLineParser(line => {
    diagnostics.onLine('stderr', line);
  });
  const token = process.env[reviewStageTokenEnv];
  const reportBoundary = (event, at) => {
    if (!token) return;
    // Keep the original marker for workbench builds already running this checkout.
    process.stdout.write(reviewStageLine(token, id, `${event} ${at}`) + reviewStageLine(token, id, event));
  };
  // Read the Windows stream before it can be interleaved with Node's output.
  const windowsToken = token && id === 'windows-ui' ? `${token}:windows-ui` : undefined;
  const windowsProgress = windowsToken && observeReviewStages(windowsToken, (_, event, completed, total, breakdown) => {
    if (event !== 'suites') return;
    const counts = breakdown ? ` passed ${breakdown.passed} failed ${breakdown.failed}` : '';
    process.stdout.write(reviewStageLine(token, id, `suites ${completed}/${total}${counts}`));
  });
  let exitCode = 1;
  try {
    const child = runNpm(args, windowsToken);
    let spawned = false;
    child.once('spawn', () => {
      spawned = true;
      reportBoundary('start', Date.now());
    });
    if (child.stdout) {
      child.stdout.on('data', chunk => {
        process.stdout.write(chunk);
        windowsProgress?.push(chunk);
        diagnostics.markOutput('stdout');
        stdoutParser.push(chunk);
      });
      child.stdout.once('end', () => stdoutParser.flush());
    }
    if (child.stderr) {
      child.stderr.on('data', chunk => {
        process.stderr.write(chunk);
        diagnostics.markOutput('stderr');
        stderrParser.push(chunk);
      });
      child.stderr.once('end', () => stderrParser.flush());
    }
    exitCode = await new Promise(resolve => {
      let startError;
      child.once('error', error => { startError = error; });
      child.once('close', (status, signal) => {
        const finishedAt = Date.now();
        stdoutParser.flush();
        stderrParser.flush();
        windowsProgress?.flush();
        if (spawned) reportBoundary('end', finishedAt);
        if (startError) {
          console.error(`${prefix} 启动失败：`, startError);
          diagnostics.recordLaunchError(`启动失败：${startError?.message || startError}`);
        }
        if (signal) {
          console.error(`${prefix} 被信号终止：`, signal);
          diagnostics.recordLaunchError(`被信号终止：${signal}`);
        }
        resolve(startError || signal ? 1 : status ?? 1);
      });
    });
  } catch (error) {
    stdoutParser.flush();
    stderrParser.flush();
    console.error(`${prefix} 启动失败：`, error);
    diagnostics.recordLaunchError(`启动失败：${error?.message || error}`);
  }
  const outcome = exitCode === 0 ? '通过' : '未通过';
  console.log(`${prefix}（${label}）${outcome}（退出码 ${exitCode}）。`);
  return { id, label, exitCode, stats, diagnostics: diagnostics.snapshot(exitCode, stats) };
}

export async function main() {
  const { AGENTDECK_UI_TEST_DISPLAY_ID, AGENTDECK_UI_TEST_NATIVE_FOCUS, AGENTDECK_REVIEW_SERIAL_PHASES } = process.env;
  const displayId = AGENTDECK_UI_TEST_DISPLAY_ID?.trim() || '';
  const nativeFocus = AGENTDECK_UI_TEST_NATIVE_FOCUS === '1';
  const primaryOnly = process.env.AGENTDECK_UI_TEST_PRIMARY === '1';
  const screenLabel = primaryOnly ? '主屏' : '副屏';
  const uiGroupCount = resolveParallelGroupCount(process.env, process.platform);
  const parallel = uiGroupCount > 1 && AGENTDECK_REVIEW_SERIAL_PHASES !== '1';
  const workbenchInactive = process.platform === 'win32' && Boolean(process.env[reviewStageTokenEnv]) && !nativeFocus;
  const uiMode = uiGroupCount > 1
    ? `测试${screenLabel}显示器 ID ${displayId} · Windows UI 不激活模式 · ${uiGroupCount} 组并行`
    : primaryOnly ? `测试主屏显示器 ID ${displayId} · Windows UI 不激活模式`
    : workbenchInactive ? 'Windows UI 探测副屏并使用不激活模式'
    : nativeFocus ? '原生焦点模式' : displayId ? `显示器 ID ${displayId}` : '默认模式';
  const scheduleInfo = parallel
    ? `两阶段并行（${uiMode}）`
    : `两阶段串行（${uiMode} · 遇首阶段失败短路）`;

  const resultsById = new Map();
  let failed = 0;
  if (parallel) {
    console.log(`[Review] 两个阶段并行运行。已配置测试${screenLabel}（显示器 ID ${displayId}），Windows UI 使用不激活模式。`);
    const results = await Promise.all(stages.map(runStage));
    for (const result of results) resultsById.set(result.id, result);
    failed = results.find(result => result.exitCode !== 0)?.exitCode ?? 0;
  } else {
    for (const [index, stage] of stages.entries()) {
      const result = await runStage(stage, index);
      resultsById.set(result.id, result);
      failed = result.exitCode;
      if (failed) break;
    }
  }

  const diagLines = formatReviewDiagnostics(stages, resultsById, scheduleInfo);
  const summaryLines = formatReviewSummary(stages, resultsById);
  const totalLine = failed
    ? `[Review] 审查前组合测试未通过（总退出码 ${failed}）。`
    : '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。';

  process.exitCode = failed;
  process.stdout.write(`\n${[...diagLines, ...summaryLines, totalLine].join('\n')}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await main();
}
