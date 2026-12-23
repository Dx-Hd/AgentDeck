import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import windowsUiSuites from '../core/windows-ui-suites.cjs';
import reviewStageProgress from '../core/review-stage-progress.cjs';
import windowsUiDisplay from '../tests/fixtures/windows-ui-display.cjs';
import selfDevelopment from '../core/self-development.cjs';

const desktop = path.resolve(import.meta.dirname, '..');
const repository = path.dirname(desktop);
const displayPreload = path.join(desktop, 'tests', 'fixtures', 'windows-ui-display.cjs');

export function buildDisplayTestEnv(baseEnv, preloadPath = displayPreload) {
  if (windowsUiDisplay.parseDisplayConfig(baseEnv).primaryOnly) {
    baseEnv = { ...baseEnv, AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1' };
  }
  const hasDisplay = typeof baseEnv.AGENTDECK_UI_TEST_DISPLAY_ID === 'string' && baseEnv.AGENTDECK_UI_TEST_DISPLAY_ID.trim() !== '';
  const preserveFocus = baseEnv.AGENTDECK_UI_TEST_PRESERVE_FOCUS === '1' && baseEnv.AGENTDECK_UI_TEST_NATIVE_FOCUS !== '1';
  if (!hasDisplay && !preserveFocus) return { ...baseEnv };
  const normalized = String(preloadPath).replaceAll('\\', '/');
  const requireFlag = `--require "${normalized}"`;
  const existing = typeof baseEnv.NODE_OPTIONS === 'string' ? baseEnv.NODE_OPTIONS.trim() : '';
  return {
    ...baseEnv,
    NODE_OPTIONS: existing ? `${existing} ${requireFlag}` : requireFlag,
  };
}
const stagedEntries = ['core', 'preload.cjs', 'extensions', 'sample', 'cli-examples', 'CLI-ADAPTERS.md', 'scripts/agentdeck.ico'];
const fingerprintInputs = [
  'package.json', 'package-lock.json',
  ...[...stagedEntries, 'CHANGELOG.md', 'main.cts', 'ui', 'scripts', 'tests'].map(entry => 'desktop/' + entry),
];
const suites = windowsUiSuites.map(([file, prefix, ...reopenSwitches]) => ({ file, prefix, reopenSwitches, state: '未执行' }));
export const HIDDEN_WINDOW_SUITES = new Set([
  'smoke-history-search-ui.cjs',
  'smoke-diff-review.cjs',
  // Balance the two default lanes. Composer includes device, goal and relay checks.
  'smoke-composer-order-ui.cjs',
  'smoke-delivery-record-ui.cjs',
]);

export const PARALLEL_SPLIT_SUITES = new Set([
  'smoke-history-search-ui.cjs',
  'smoke-named-browser-receipts.cjs',
]);

export const PARALLEL_SECOND_GROUP_SUITES = new Set([
  'smoke-verification-log-ui.cjs',
]);

export const PARALLEL_FOUR_GROUP_LANES = [
  new Set([
    'smoke-delivery-record-ui.cjs',
    'smoke-verification-log-ui.cjs',
  ]),
  new Set([
    'smoke-automation-delivery-record-ui.cjs',
    'smoke-history-search-ui.cjs',
  ]),
  new Set([
    'smoke-readonly-result-ui.cjs',
    'smoke-named-browser-receipts.cjs',
    'smoke-diff-review.cjs',
  ]),
];

export function shouldParallelizeHiddenSuites(env = process.env, platform = process.platform) {
  if (env?.AGENTDECK_UI_TEST_PRIMARY === '1') return false;
  const hasDisplay = typeof env?.AGENTDECK_UI_TEST_DISPLAY_ID === 'string' && env.AGENTDECK_UI_TEST_DISPLAY_ID.trim() !== '';
  const inactive = env?.AGENTDECK_UI_TEST_PRESERVE_FOCUS === '1' && env?.AGENTDECK_UI_TEST_NATIVE_FOCUS !== '1';
  return platform === 'win32' && hasDisplay && inactive;
}

export function resolveParallelGroupCount(env = process.env, platform = process.platform) {
  if (!shouldParallelizeHiddenSuites(env, platform)) return 1;
  if (env?.AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES === '3') return 4;
  if (env?.AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES === '2') return 3;
  return 2;
}

export function planWindowsUiSuites(suiteList, env = process.env, platform = process.platform) {
  const groupCount = resolveParallelGroupCount(env, platform);
  if (groupCount === 1) {
    return { parallel: false, groups: [suiteList] };
  }
  if (groupCount === 4) {
    const assigned = new Set(PARALLEL_FOUR_GROUP_LANES.flatMap(set => [...set]));
    const primary = suiteList.filter(suite => !assigned.has(suite.file));
    const lanes = PARALLEL_FOUR_GROUP_LANES.map(set => suiteList.filter(suite => set.has(suite.file)));
    const groups = [primary, ...lanes].filter(group => group.length > 0);
    if (groups.length <= 1) {
      return { parallel: false, groups: [suiteList] };
    }
    return { parallel: true, groups };
  }
  if (groupCount === 3) {
    const split = suiteList.filter(suite => PARALLEL_SPLIT_SUITES.has(suite.file));
    const hidden = suiteList.filter(suite =>
      (HIDDEN_WINDOW_SUITES.has(suite.file) || PARALLEL_SECOND_GROUP_SUITES.has(suite.file)) &&
      !PARALLEL_SPLIT_SUITES.has(suite.file)
    );
    const visible = suiteList.filter(suite =>
      !HIDDEN_WINDOW_SUITES.has(suite.file) &&
      !PARALLEL_SPLIT_SUITES.has(suite.file) &&
      !PARALLEL_SECOND_GROUP_SUITES.has(suite.file)
    );
    const groups = [visible, hidden, split].filter(group => group.length > 0);
    if (groups.length <= 1) {
      return { parallel: false, groups: [suiteList] };
    }
    return { parallel: true, groups };
  }
  const hidden = suiteList.filter(suite => HIDDEN_WINDOW_SUITES.has(suite.file));
  const visible = suiteList.filter(suite => !HIDDEN_WINDOW_SUITES.has(suite.file));
  if (hidden.length === 0 || visible.length === 0) {
    return { parallel: false, groups: [suiteList] };
  }
  return { parallel: true, groups: [visible, hidden] };
}

export async function scheduleWindowsUiSuites(suiteList, runSuite, { env = process.env, platform = process.platform } = {}) {
  const plan = planWindowsUiSuites(suiteList, env, platform);
  await Promise.all(plan.groups.map(async group => {
    for (const suite of group) {
      await runSuite(suite);
    }
  }));
  return plan;
}

const MAX_SUITE_STREAM_LINES = 60;
const MAX_SUITE_LINE_CHARS = 400;
const MAX_SUITE_EVIDENCE_CHARS = 220;

function truncateSuiteLine(text, limit = MAX_SUITE_LINE_CHARS) {
  const clean = stripVTControlCharacters(String(text ?? '')).replace(/\r+$/, '').trim();
  if (!clean) return '';
  if (clean.length <= limit) return clean;
  const cut = Math.max(0, limit - 1);
  const code = clean.charCodeAt(cut - 1);
  const safeEnd = code >= 0xd800 && code <= 0xdbff ? cut - 1 : cut;
  return clean.slice(0, safeEnd) + '…';
}

function isPrimaryErrorLine(line) {
  return /\bAssertionError\s*\[ERR_ASSERTION\]/.test(line) ||
    /^(?:AssertionError\b|TimeoutError\b|ETIMEDOUT\b|ERR_ASSERTION\b|ERR_(?:[A-Z0-9_]+_)?TIMEOUT\b|(?:[\w-]+\s+)?timed out\b|(?:等待)?超时)/i.test(line) ||
    (isSecondaryErrorLine(line) && /\b(?:timed out|ETIMEDOUT)\b|超时/i.test(line));
}

function isSecondaryErrorLine(line) {
  return /^(?:(?:[A-Z][a-zA-Z]*)?Error(?=\s*[:\[]|$)|ERR_[A-Z0-9_]+\b|FAIL\b|失败\s*[:：])/.test(line);
}

export function createBoundedSuiteStreamCollector(maxLines = MAX_SUITE_STREAM_LINES, maxLineChars = MAX_SUITE_LINE_CHARS) {
  const createStream = () => {
    const decoder = new StringDecoder('utf8');
    const tailLines = [];
    let primaryIndex = -1;
    let secondaryIndex = -1;
    let firstPrimary = '';
    let lastSecondary = '';
    let remainder = '';
    let skipping = false;

    const recordLine = raw => {
      const line = truncateSuiteLine(raw, maxLineChars);
      if (!line) return;
      tailLines.push(line);
      if (tailLines.length > maxLines) {
        tailLines.shift();
        if (primaryIndex >= 0) primaryIndex--;
        if (secondaryIndex >= 0) secondaryIndex--;
      }
      const idx = tailLines.length - 1;
      if (/^(?:PASS\b|\[\d+:\d+[/:])/.test(line)) return;
      if (isPrimaryErrorLine(line)) {
        if (!firstPrimary) firstPrimary = line;
        if (primaryIndex < 0) primaryIndex = idx;
      } else if (isSecondaryErrorLine(line)) {
        lastSecondary = line;
        secondaryIndex = idx;
      }
    };

    return {
      push(chunk) {
        const text = typeof chunk === 'string' ? chunk : decoder.write(chunk);
        let pos = 0;
        while (pos < text.length) {
          const nl = text.indexOf('\n', pos);
          if (skipping) {
            if (nl === -1) return;
            skipping = false;
            pos = nl + 1;
            continue;
          }
          if (nl === -1) {
            if (remainder.length + (text.length - pos) > 4096) {
              recordLine(remainder + text.slice(pos, pos + Math.max(0, 4096 - remainder.length)));
              remainder = '';
              skipping = true;
              return;
            }
            remainder += pos === 0 ? text : text.slice(pos);
            return;
          }
          const segment = text.slice(pos, nl);
          const line = remainder ? remainder + segment : segment;
          remainder = '';
          recordLine(line);
          pos = nl + 1;
        }
      },
      flush() {
        const tail = remainder + decoder.end();
        remainder = '';
        skipping = false;
        if (tail) recordLine(tail);
      },
      snapshot() {
        return {
          tailLines: [...tailLines],
          primaryIndex,
          secondaryIndex,
          firstPrimary,
          lastSecondary,
        };
      },
    };
  };

  const stdout = createStream();
  const stderr = createStream();
  return {
    stdout,
    stderr,
    flush() {
      stdout.flush();
      stderr.flush();
    },
    snapshot() {
      return { stdout: stdout.snapshot(), stderr: stderr.snapshot() };
    },
  };
}

function pickStreamEvidence(streamSnap) {
  if (!streamSnap) return null;
  const { tailLines, primaryIndex, firstPrimary, lastSecondary } = streamSnap;
  if (primaryIndex >= 0 && tailLines[primaryIndex]) {
    let combined = tailLines[primaryIndex];
    if (/Expected values to be strictly equal:\s*$/.test(combined)) {
      const extras = [];
      for (let i = primaryIndex + 1; i < tailLines.length && extras.length < 3; i++) {
        const next = tailLines[i];
        if (/^at\s+/.test(next)) break;
        if (/^[+-]\s+actual\s+-\s+expected$/.test(next)) continue;
        extras.push(next);
      }
      if (extras.length) combined += ' ' + extras.join(' ');
    }
    const text = truncateSuiteLine(combined, MAX_SUITE_EVIDENCE_CHARS);
    return text ? { tier: 3, text } : null;
  }
  if (firstPrimary) {
    const text = truncateSuiteLine(firstPrimary, MAX_SUITE_EVIDENCE_CHARS);
    return text ? { tier: 3, text } : null;
  }
  if (lastSecondary) {
    const text = truncateSuiteLine(lastSecondary, MAX_SUITE_EVIDENCE_CHARS);
    return text ? { tier: 2, text } : null;
  }
  return null;
}

function selectStrongerStreamEvidence(streams) {
  const stderrCandidate = pickStreamEvidence(streams?.stderr);
  const stdoutCandidate = pickStreamEvidence(streams?.stdout);
  if (!stderrCandidate && !stdoutCandidate) return null;
  if (!stderrCandidate) return { source: 'stdout', text: stdoutCandidate.text };
  if (!stdoutCandidate) return { source: 'stderr', text: stderrCandidate.text };
  if (stdoutCandidate.tier > stderrCandidate.tier) {
    return { source: 'stdout', text: stdoutCandidate.text };
  }
  return { source: 'stderr', text: stderrCandidate.text };
}

export function extractSuiteFailureEvidence(streams, result = {}) {
  const chosen = selectStrongerStreamEvidence(streams);
  if (result?.signal && result?.error?.code !== 'ETIMEDOUT') {
    const base = `进程被 ${result.signal} 终止。`;
    return {
      source: chosen ? chosen.source : 'stderr',
      text: truncateSuiteLine(chosen ? `${base} ${chosen.text}` : base, MAX_SUITE_EVIDENCE_CHARS),
    };
  }
  if (result?.error) {
    const base = result.error?.message || String(result.error);
    return {
      source: chosen ? chosen.source : 'stderr',
      text: truncateSuiteLine(chosen && !base.includes(chosen.text) ? `${base} ${chosen.text}` : base, MAX_SUITE_EVIDENCE_CHARS),
    };
  }
  return chosen;
}

function forwardAndCollect(readable, writable, streamCollector) {
  if (!readable) return;
  let waitingDrain = false;
  const onDrain = () => {
    waitingDrain = false;
    readable.resume();
  };
  readable.on('data', chunk => {
    streamCollector.push(chunk);
    if (writable.write(chunk) === false && !waitingDrain) {
      waitingDrain = true;
      readable.pause();
      writable.once('drain', onDrain);
    }
  });
  readable.once('close', () => {
    if (waitingDrain) {
      waitingDrain = false;
      writable.removeListener('drain', onDrain);
    }
  });
}

function spawnAsync(command, args, options) {
  return new Promise(resolve => {
    const { timeout, captureStreams, ...spawnOptions } = options;
    const child = spawn(command, args, spawnOptions);
    const collector = captureStreams ? createBoundedSuiteStreamCollector() : null;
    if (collector) {
      forwardAndCollect(child.stdout, process.stdout, collector.stdout);
      forwardAndCollect(child.stderr, process.stderr, collector.stderr);
    }
    let settled = false;
    let timedOut = false;
    let timer;
    let killTimer;
    const finish = result => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      collector?.flush();
      resolve({ pid: child.pid, ...(collector ? { streams: collector.snapshot() } : {}), ...result });
    };
    if (Number.isFinite(timeout) && timeout > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGTERM');
        } catch {}
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
        }, 2000);
      }, timeout);
    }
    child.once('error', error => {
      finish({ status: null, signal: null, error });
    });
    child.once('close', (status, signal) => {
      const error = timedOut
        ? Object.assign(new Error(`Command timed out after ${timeout}ms`), { code: 'ETIMEDOUT' })
        : undefined;
      finish({ status, signal, error });
    });
  });
}

async function resolveDisplayTestEnv(electron, scratch, baseEnv, options, workbenchReview) {
  if (selfDevelopment.isSelfDevelopment(repository)) {
    // A direct npm run also probes the current layout. Ignore stale or conflicting shell overrides.
    baseEnv = { ...baseEnv, AGENTDECK_UI_TEST_PRIMARY: '0', AGENTDECK_UI_TEST_NATIVE_FOCUS: '0',
      AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1', AGENTDECK_UI_TEST_DISPLAY_ID: '' };
    workbenchReview = true;
  }
  const { displayId, preserveFocus, primaryOnly } = windowsUiDisplay.parseDisplayConfig(baseEnv);
  const workbenchInactive = workbenchReview && baseEnv.AGENTDECK_UI_TEST_NATIVE_FOCUS !== '1';
  if (!workbenchInactive && (displayId === null || !preserveFocus)) return buildDisplayTestEnv(baseEnv);
  const env = { ...baseEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const probe = path.join(desktop, 'tests', 'fixtures', 'windows-ui-display-probe.cjs');
  const profile = path.join(scratch, 'display-probe');
  await mkdir(profile);
  const report = path.join(scratch, 'display-layout.json');
  const result = await spawnAsync(electron, [
    probe, '--user-data-dir=' + profile, '--agentdeck-display-probe-output=' + report,
  ], { ...options, env, timeout: 15_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('无法读取 Electron 当前显示器布局。');
  const layout = JSON.parse(await readFile(report, 'utf8'));
  const resolvedId = windowsUiDisplay.resolveInactiveDisplayId(layout, displayId, primaryOnly);
  if (!primaryOnly) {
    const target = layout.displays.find(display => display.id === resolvedId);
    windowsUiDisplay.assertTestDisplay(target, layout.primary, { fullRight: true });
  }
  if (displayId === null) {
    console.log(`[Windows UI] 自动选用唯一的右侧副屏 ${resolvedId}。`);
  } else if (resolvedId !== displayId) {
    console.log(`[Windows UI] 配置的显示器 ${displayId} 已不可用，使用当前唯一的右侧副屏 ${resolvedId}。`);
  }
  return buildDisplayTestEnv({
    ...baseEnv, AGENTDECK_UI_TEST_DISPLAY_ID: String(resolvedId), AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  });
}

async function sourceFiles(relative) {
  const absolute = path.join(repository, relative);
  if (!(await stat(absolute)).isDirectory()) return [relative];
  const entries = await readdir(absolute);
  return (await Promise.all(entries.map(name => sourceFiles(relative + '/' + name)))).flat();
}

async function sourceFingerprint() {
  const files = [...new Set((await Promise.all(fingerprintInputs.map(sourceFiles))).flat())].sort();
  const fingerprint = createHash('sha256');
  for (const file of files) {
    const contentDigest = createHash('sha256').update(await readFile(path.join(repository, file))).digest('hex');
    fingerprint.update(JSON.stringify([file, contentDigest]) + '\n');
  }
  return fingerprint.digest('hex');
}

async function stageApp(bundle, fingerprint) {
  const { buildMain } = await import('./build-main.mjs');
  const { buildUI } = await import('./build-ui.mjs');
  const target = path.join(bundle, 'desktop');
  await mkdir(target, { recursive: true });
  await cp(path.join(repository, 'package.json'), path.join(bundle, 'package.json'));
  for (const entry of stagedEntries) {
    await cp(path.join(desktop, entry), path.join(target, entry), { recursive: true });
  }
  const cacheRoot = path.join(os.tmpdir(), 'agentdeck-stage-cache-v2');
  const cacheDir = fingerprint ? path.join(cacheRoot, fingerprint) : '';
  const cacheMarker = cacheDir ? path.join(cacheDir, '.ready') : '';
  if (cacheDir && await stat(cacheMarker).then(s => s.isFile()).catch(() => false)) {
    await mkdir(path.join(target, 'core'), { recursive: true });
    await Promise.all([
      cp(path.join(cacheDir, 'main.cjs'), path.join(target, 'main.cjs')),
      cp(path.join(cacheDir, 'compiled'), path.join(target, 'compiled'), { recursive: true }),
      cp(path.join(cacheDir, 'main-named-browser-smoke.cjs'), path.join(target, 'main-named-browser-smoke.cjs')),
      cp(path.join(cacheDir, 'core', 'device-network-client.js'), path.join(target, 'core', 'device-network-client.js')),
      cp(path.join(cacheDir, 'core', 'device-network-licenses.txt'), path.join(target, 'core', 'device-network-licenses.txt')),
    ]);
    return;
  }
  await buildMain(path.join(target, 'main.cjs'));
  await buildUI(path.join(target, 'compiled'));
  // The named-draft smoke shares the model transport fixture with the real main handlers.
  const { transform } = await import('esbuild');
  const main = await readFile(path.join(desktop, 'main.cts'), 'utf8');
  const { code } = await transform(main, { loader: 'ts', format: 'cjs', target: 'node24' });
  await writeFile(path.join(target, 'main-named-browser-smoke.cjs'), code);
  if (cacheDir) {
    try {
      await mkdir(cacheRoot, { recursive: true });
      const stageCache = await mkdtemp(path.join(cacheRoot, 'tmp-'));
      await mkdir(path.join(stageCache, 'core'), { recursive: true });
      await Promise.all([
        cp(path.join(target, 'main.cjs'), path.join(stageCache, 'main.cjs')),
        cp(path.join(target, 'compiled'), path.join(stageCache, 'compiled'), { recursive: true }),
        cp(path.join(target, 'main-named-browser-smoke.cjs'), path.join(stageCache, 'main-named-browser-smoke.cjs')),
        cp(path.join(target, 'core', 'device-network-client.js'), path.join(stageCache, 'core', 'device-network-client.js')),
        cp(path.join(target, 'core', 'device-network-licenses.txt'), path.join(stageCache, 'core', 'device-network-licenses.txt')),
      ]);
      await writeFile(path.join(stageCache, '.ready'), fingerprint + '\n');
      await rm(cacheDir, { recursive: true, force: true }).catch(() => {});
      await rename(stageCache, cacheDir).catch(() => rm(stageCache, { recursive: true, force: true }));
    } catch { /* Caching is best-effort only. */ }
  }
}

async function runSmoke(suite, execute) {
  const { file } = suite;
  console.log('\n[Windows UI] ' + file);
  const startedAt = performance.now();
  let result;
  try {
    result = await execute(path.join(desktop, 'tests', file));
    if (Number.isInteger(result.status)) suite.exitCode = result.status;
    if (result.error) throw result.error;
    if (result.signal) throw new Error('进程被 ' + result.signal + ' 终止。');
    suite.state = suite.exitCode === undefined ? '未知' : suite.exitCode === 0 ? '通过' : '失败';
    console.log(`[Windows UI] ${file} 退出码 ${result.status}`);
    if (result.status !== 0) {
      const evidence = extractSuiteFailureEvidence(result.streams, result);
      const statusTag = `(${suite.state} · 退出码 ${suite.exitCode ?? '未知'})`;
      console.error(evidence
        ? `[Windows UI] ${file} 执行失败 ${statusTag} [${evidence.source}] ${evidence.text}`
        : `[Windows UI] ${file} 执行失败 ${statusTag}`);
      process.exitCode = 1;
    }
  } catch (error) {
    if (result?.signal || error?.code === 'ETIMEDOUT') {
      suite.state = '中断';
    } else {
      suite.state = result?.pid ? '未知' : '启动错误';
    }
    const evidence = extractSuiteFailureEvidence(result?.streams, { error, signal: result?.signal });
    const statusTag = `(${suite.state} · 退出码 ${suite.exitCode ?? '未知'})`;
    console.error(evidence
      ? `[Windows UI] ${file} 执行失败 ${statusTag} [${evidence.source}] ${evidence.text}`
      : `[Windows UI] ${file} 执行失败 ${statusTag} ${error?.message || error}`);
    process.exitCode = 1;
  } finally {
    suite.durationMs = Math.max(0, Math.round(performance.now() - startedAt));
  }
}

async function main(suites, fingerprint) {
  if (process.platform !== 'win32') throw new Error('Windows 界面回归仅支持 Windows。');
  const { reviewStageTokenEnv, reviewStageLine } = reviewStageProgress;
  const token = process.env[reviewStageTokenEnv];
  let passed = 0, failed = 0;
  const publishProgress = () => {
    if (token) {
      process.stdout.write(reviewStageLine(token, 'windows-ui',
        `suites ${passed + failed}/${suites.length} passed ${passed} failed ${failed}`));
    }
  };
  publishProgress();
  const localElectron = path.join(repository, 'node_modules', 'electron');
  const dist = path.join(localElectron, 'dist');
  const electron = path.join(dist, 'electron.exe');
  if ((await readFile(path.join(localElectron, 'path.txt'), 'utf8').catch(() => '')).trim() !== 'electron.exe' ||
      !(await stat(electron).catch(() => null))?.isFile()) {
    throw new Error('仓库未安装 Windows Electron，请先在仓库根目录完成 npm ci。');
  }

  const temp = await realpath(os.tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'agentdeck-windows-ui-'));
  const options = { cwd: repository, stdio: ['ignore', 'pipe', 'pipe'], captureStreams: true, windowsHide: true, timeout: 90_000 };
  try {
    const baseEnv = { ...process.env, TEMP: scratch, TMP: scratch, ELECTRON_OVERRIDE_DIST_PATH: dist };
    const saveOverviewEvidence = baseEnv.AGENTDECK_SAVE_OVERVIEW_TEST_EVIDENCE === '1';
    delete baseEnv.AGENTDECK_SAVE_OVERVIEW_TEST_EVIDENCE;
    delete baseEnv[reviewStageTokenEnv];
    const env = await resolveDisplayTestEnv(electron, scratch, baseEnv, options, Boolean(token));
    const inactive = env.AGENTDECK_UI_TEST_PRESERVE_FOCUS === '1' && env.AGENTDECK_UI_TEST_NATIVE_FOCUS !== '1';
    if (env.AGENTDECK_UI_TEST_DISPLAY_ID || inactive) {
      console.log('[Windows UI] ' + (env.AGENTDECK_UI_TEST_DISPLAY_ID ? '测试显示器 ' + env.AGENTDECK_UI_TEST_DISPLAY_ID : '默认显示器') +
        (env.AGENTDECK_UI_TEST_PRIMARY === '1' ? ' · 主屏' : '') +
        (inactive ? ' · 不激活模式（不验证系统前台焦点）' : ' · 原生焦点模式'));
    }
    const bundle = path.join(scratch, 'app');
    await stageApp(bundle, fingerprint);
    const runElectron = (prefix, ...reopenSwitches) => async script => {
      const root = path.join(scratch, prefix + randomUUID().replaceAll('-', ''));
      const profile = path.join(root, 'profile');
      await mkdir(root);
      const electronEnv = {
        ...env,
        AGENTDECK_SMOKE_APP: bundle,
        AGENTDECK_SMOKE_NODE: process.execPath,
        AGENTDECK_DATA_DIR: profile,
        AGENTDECK_SAMPLE_ROOT: path.join(root, 'samples'),
      };
      delete electronEnv.ELECTRON_RUN_AS_NODE;
      const args = [script, '--user-data-dir=' + profile];
      // This suite also runs device, long-goal and relay scenarios in sequence.
      const timeout = path.basename(script) === 'smoke-composer-order-ui.cjs' ? 180_000 : options.timeout;
      let result = await spawnAsync(electron, args, { ...options, timeout, env: electronEnv });
      for (const reopenSwitch of reopenSwitches) {
        if (result.status !== 0 || result.error || result.signal) break;
        result = await spawnAsync(electron, [...args, reopenSwitch], { ...options, env: electronEnv });
      }
      const overviewEvidence = path.basename(script) === 'smoke-codex-rate-limits.cjs'
        ? { label: '运行摘要导出专项', directory: profile, files: ['排队时.md', '开始执行后.md'] }
        : path.basename(script) === 'smoke-recovery-pages.cjs'
          ? { label: '运行摘要触发方式专项', directory: root, files: ['运行摘要.md', '定时跳过摘要.md'] }
          : null;
      const deliveryEvidence = inactive && env.AGENTDECK_UI_TEST_DISPLAY_ID
        ? path.basename(script) === 'smoke-automation-delivery-record-ui.cjs'
          ? { label: '浏览器交付记录文件', directory: path.join(root, 'delivery-evidence'), files: ['手动交付记录.md', '自动交付记录.md'] }
          : path.basename(script) === 'smoke-delivery-record-ui.cjs'
            ? { label: '正式 PR 交付记录文件', directory: path.join(root, 'exports'), files: ['OPEN.md', 'MERGED.md', 'CLOSED.md'] }
            : null
        : null;
      const evidence = deliveryEvidence || (saveOverviewEvidence ? overviewEvidence : null);
      if (evidence && result.status === 0 && !result.error && !result.signal) {
        const evidenceRoot = path.join(repository, '.agentdeck-overview-test');
        await mkdir(evidenceRoot, { recursive: true });
        if (path.relative(evidenceRoot, await realpath(evidenceRoot))) {
          throw new Error('运行摘要证据目录的位置发生变化：' + evidenceRoot);
        }
        const destination = await mkdtemp(path.join(evidenceRoot, 'run-'));
        const { label, directory, files } = evidence;
        for (const file of files) await cp(path.join(directory, file), path.join(destination, file));
        const relative = path.relative(repository, destination).split(path.sep).join('/');
        console.log(`PASS · ${label}：${relative}/（${files.join('、')}）`);
        await pruneOverviewRuns(evidenceRoot, 20).catch(() => {});
      }
      return result;
    };
    const plan = planWindowsUiSuites(suites, env);
    if (plan.parallel) {
      if (plan.groups.length >= 3) {
        const label = plan.groups.length === 4 ? '四组并行' : plan.groups.length === 3 ? '三组并行' : `${plan.groups.length} 组并行`;
        const groupDetails = plan.groups.map((group, index) => `组${index + 1}（${group.length} 套）`).join('、');
        console.log(`[Windows UI] 并行调度：${label}（${groupDetails}），最多 ${plan.groups.length} 个套件进程同时运行。`);
      } else {
        const hiddenNames = plan.groups[1].map(suite => suite.file).join(', ');
        console.log(`[Windows UI] 并行调度：隐藏窗口组（${plan.groups[1].length} 套：${hiddenNames}）与其余套件（${plan.groups[0].length} 套）并行运行，最多 2 个套件进程同时运行。`);
      }
    }
    const staggerMs = plan.groups.length === 4 ? [0, 2000, 3000, 1000] : [];
    await Promise.all(plan.groups.map(async (group, groupIndex) => {
      if (staggerMs[groupIndex] > 0) await delay(staggerMs[groupIndex]);
      for (const suite of group) {
        const execute = suite.prefix
          ? runElectron(suite.prefix, ...suite.reopenSwitches)
          : script => spawnAsync(process.execPath, [script], { ...options, env });
        await runSmoke(suite, execute);
        // The suite has a known exit code after its applicable reopen checks.
        if (suite.state === '通过' || suite.state === '失败') {
          if (suite.state === '通过') passed++;
          else failed++;
          publishProgress();
        }
      }
    }));
  } finally {
    if (path.relative(scratch, await realpath(scratch))) {
      throw new Error('临时目录的位置发生变化：' + scratch);
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
}

async function pruneOverviewRuns(evidenceRoot, keep = 20) {
  const entries = await readdir(evidenceRoot, { withFileTypes: true });
  const runs = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^run-/.test(entry.name)) continue;
    const full = path.join(evidenceRoot, entry.name);
    const info = await stat(full);
    runs.push({ name: entry.name, path: full, mtimeMs: info.mtimeMs });
  }
  runs.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  for (const old of runs.slice(keep)) {
    await rm(old.path, { recursive: true, force: true, maxRetries: 4, retryDelay: 150 });
  }
}

export function formatWindowsUiFailure(error) {
  const errors = Array.isArray(error?.errors) ? error.errors : null;
  if (!errors?.length) return '';
  const first = errors[0];
  const loc = first?.location;
  const locationText = loc?.file
    ? `${loc.file}${Number.isInteger(loc.line) ? `:${loc.line}${Number.isInteger(loc.column) ? `:${loc.column}` : ''}` : ''}`
    : '';
  const reason = String(first?.text || first?.message || '').trim();
  const detail = [locationText, reason ? `ERROR: ${reason}` : ''].filter(Boolean).join(': ');
  if (!detail) return '';
  const count = errors.length;
  return `Error: Build failed with ${count} error${count === 1 ? '' : 's'}: ${detail}`;
}

async function run(suites) {
  let fingerprint, finalFingerprint;
  try {
    fingerprint = await sourceFingerprint();
    await main(suites, fingerprint);
  } catch (error) {
    const formatted = formatWindowsUiFailure(error);
    if (formatted) {
      console.error('[Windows UI]', formatted);
      if (typeof error?.stack === 'string') {
        const frames = error.stack.split(/\r?\n/).filter(line => /^\s+at\s+/.test(line));
        if (frames.length) console.error(frames.join('\n'));
      }
    } else {
      console.error('[Windows UI]', error);
    }
    process.exitCode = 1;
  }
  if (fingerprint) {
    try {
      finalFingerprint = await sourceFingerprint();
      if (finalFingerprint !== fingerprint) throw new Error('测试源文件在执行期间发生变化，结果无法绑定到同一快照。');
    } catch (error) {
      console.error('[Windows UI]', error);
      process.exitCode = 1;
    }
  }
  console.log([
    `[Windows UI] 检查汇总（${suites.length} 套）`,
    ...suites.map(({ file, state, exitCode, durationMs }) =>
      `${file} · ${state} · 退出码 ${exitCode ?? '未知'}` +
      (Number.isFinite(durationMs) ? ` · ${durationMs}ms` : '')
    ),
    `[Windows UI] 测试前源文件 SHA-256 ${fingerprint ?? '未知'}`,
    `[Windows UI] 测试后源文件 SHA-256 ${finalFingerprint ?? '未知'}`,
    `[Windows UI] 总退出码 ${process.exitCode ?? 0}`,
  ].join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv[2] === '--fingerprint') console.log(await sourceFingerprint());
  else if (process.argv[2] === '--suite') {
    // This two-launch theme check is supplemental. Keep it outside the
    // standard review receipt and use the same isolated build and profile.
    const appearance = { file: 'smoke-appearance.cjs', prefix: 'agentdeck-appearance-smoke-',
      reopenSwitches: ['--verify-restart'], state: '未执行' };
    const experience = { file: 'smoke-run-experience.cjs', prefix: 'agentdeck-run-experience-', reopenSwitches: [], state: '未执行' };
    const target = [...suites, appearance, experience].find(suite => suite.file === process.argv[3]);
    if (!target || process.argv.length !== 4 || process.env[reviewStageProgress.reviewStageTokenEnv])
      throw new Error('单套窗口测试仅供独立运行，请指定已登记的套件文件名。');
    console.log('[Windows UI] 独立定向测试', target.file);
    await run([target]);
  } else await run(suites);
}
