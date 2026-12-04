import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const desktop = path.resolve(import.meta.dirname, '..');
const repository = path.dirname(desktop);
const displayPreload = path.join(desktop, 'tests', 'fixtures', 'windows-ui-display.cjs');

export function buildDisplayTestEnv(baseEnv, preloadPath = displayPreload) {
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
const suites = [
  ['smoke-delivery-record-ui.cjs', 'agentdeck-delivery-ui-'],
  ['smoke-readonly-result-ui.cjs', 'agentdeck-readonly-result-'],
  ['smoke-automation-delivery-record-ui.cjs', 'agentdeck-automation-delivery-ui-'],
  ['smoke-tray-overview.cjs', 'ad-tray-'],
  ['smoke-recovery-pages.cjs', 'agentdeck-recovery-pages-', '--agentdeck-overview-reopened', '--agentdeck-rules-reopened'],
  ['smoke-saved-review-ui.cjs', 'agentdeck-saved-review-', '--agentdeck-saved-review-reopened'],
  ['smoke-verification-log-ui.cjs', 'agentdeck-verification-log-'],
  ['smoke-dispatch-access-ui.cjs', 'agentdeck-dispatch-access-'],
  ['smoke-composer-order-ui.cjs', 'agentdeck-composer-order-'],
  ['smoke-project-team-ui.cjs', 'agentdeck-project-team-'],
  ['smoke-history-search-ui.cjs', 'agentdeck-search-ui-'],
  ['smoke-codex-rate-limits.cjs', 'agentdeck-codex-rate-ui-'],
  ['smoke-diff-review.cjs'],
].map(([file, prefix, ...reopenSwitches]) => ({ file, prefix, reopenSwitches, state: '未执行' }));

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

async function stageApp(bundle) {
  const { buildMain } = await import('./build-main.mjs');
  const { buildUI } = await import('./build-ui.mjs');
  const target = path.join(bundle, 'desktop');
  await mkdir(target, { recursive: true });
  await cp(path.join(repository, 'package.json'), path.join(bundle, 'package.json'));
  for (const entry of stagedEntries) {
    await cp(path.join(desktop, entry), path.join(target, entry), { recursive: true });
  }
  await buildMain(path.join(target, 'main.cjs'));
  await buildUI(path.join(target, 'compiled'));
}

async function runSmoke(suite, execute) {
  const { file } = suite;
  console.log('\n[Windows UI] ' + file);
  let result;
  try {
    result = await execute(path.join(desktop, 'tests', file));
    if (Number.isInteger(result.status)) suite.exitCode = result.status;
    if (result.error) throw result.error;
    if (result.signal) throw new Error('进程被 ' + result.signal + ' 终止。');
    suite.state = suite.exitCode === undefined ? '未知' : suite.exitCode === 0 ? '通过' : '失败';
    console.log(`[Windows UI] ${file} 退出码 ${result.status}`);
    if (result.status !== 0) process.exitCode = 1;
  } catch (error) {
    if (result?.signal || error?.code === 'ETIMEDOUT') {
      suite.state = '中断';
    } else {
      suite.state = result?.pid ? '未知' : '启动错误';
    }
    console.error(`[Windows UI] ${file} 执行失败`, error);
    process.exitCode = 1;
  }
}

async function main() {
  if (process.platform !== 'win32') throw new Error('Windows 界面回归仅支持 Windows。');
  const localElectron = path.join(repository, 'node_modules', 'electron');
  const dist = path.join(localElectron, 'dist');
  const electron = path.join(dist, 'electron.exe');
  if ((await readFile(path.join(localElectron, 'path.txt'), 'utf8').catch(() => '')).trim() !== 'electron.exe' ||
      !(await stat(electron).catch(() => null))?.isFile()) {
    throw new Error('仓库未安装 Windows Electron，请先在仓库根目录完成 npm ci。');
  }

  const temp = await realpath(os.tmpdir());
  const scratch = await mkdtemp(path.join(temp, 'agentdeck-windows-ui-'));
  const env = buildDisplayTestEnv({ ...process.env, TEMP: scratch, TMP: scratch, ELECTRON_OVERRIDE_DIST_PATH: dist });
  const inactive = env.AGENTDECK_UI_TEST_PRESERVE_FOCUS === '1' && env.AGENTDECK_UI_TEST_NATIVE_FOCUS !== '1';
  if (env.AGENTDECK_UI_TEST_DISPLAY_ID || inactive) {
    console.log('[Windows UI] ' + (env.AGENTDECK_UI_TEST_DISPLAY_ID ? '测试显示器 ' + env.AGENTDECK_UI_TEST_DISPLAY_ID : '默认显示器') +
      (inactive ? ' · 不激活模式（不验证系统前台焦点）' : ' · 原生焦点模式'));
  }
  const options = { cwd: repository, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, timeout: 90_000 };
  try {
    const bundle = path.join(scratch, 'app');
    await stageApp(bundle);
    const runElectron = (prefix, ...reopenSwitches) => async script => {
      const root = path.join(scratch, prefix + randomUUID().replaceAll('-', ''));
      const profile = path.join(root, 'profile');
      await mkdir(root);
      const electronEnv = {
        ...env,
        AGENTDECK_SMOKE_APP: bundle,
        AGENTDECK_DATA_DIR: profile,
        AGENTDECK_SAMPLE_ROOT: path.join(root, 'samples'),
      };
      delete electronEnv.ELECTRON_RUN_AS_NODE;
      const args = [script, '--user-data-dir=' + profile];
      let result = spawnSync(electron, args, { ...options, env: electronEnv });
      for (const reopenSwitch of reopenSwitches) {
        if (result.status !== 0) break;
        result = spawnSync(electron, [...args, reopenSwitch], { ...options, env: electronEnv });
      }
      return result;
    };
    for (const suite of suites) {
      const execute = suite.prefix
        ? runElectron(suite.prefix, ...suite.reopenSwitches)
        : script => spawnSync(process.execPath, [script], { ...options, env });
      await runSmoke(suite, execute);
    }
  } finally {
    if (path.relative(scratch, await realpath(scratch))) {
      throw new Error('临时目录的位置发生变化：' + scratch);
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
}

async function run() {
  let fingerprint, finalFingerprint;
  try {
    fingerprint = await sourceFingerprint();
    await main();
  } catch (error) {
    console.error('[Windows UI]', error);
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
    ...suites.map(({ file, state, exitCode }) => `${file} · ${state} · 退出码 ${exitCode ?? '未知'}`),
    `[Windows UI] 测试前源文件 SHA-256 ${fingerprint ?? '未知'}`,
    `[Windows UI] 测试后源文件 SHA-256 ${finalFingerprint ?? '未知'}`,
    `[Windows UI] 总退出码 ${process.exitCode ?? 0}`,
  ].join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv[2] === '--fingerprint') console.log(await sourceFingerprint());
  else await run();
}
