import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const desktop = path.resolve(import.meta.dirname, '..');
const repository = path.dirname(desktop);

async function stageApp(bundle) {
  const { buildMain } = await import('./build-main.mjs');
  const { buildUI } = await import('./build-ui.mjs');
  const target = path.join(bundle, 'desktop');
  await mkdir(target, { recursive: true });
  await cp(path.join(repository, 'package.json'), path.join(bundle, 'package.json'));
  for (const entry of ['core', 'preload.cjs', 'extensions', 'sample', 'cli-examples', 'CLI-ADAPTERS.md', 'scripts/agentdeck.ico']) {
    await cp(path.join(desktop, entry), path.join(target, entry), { recursive: true });
  }
  await buildMain(path.join(target, 'main.cjs'));
  await buildUI(path.join(target, 'compiled'));
}

async function runSmoke(file, execute) {
  console.log('\n[Windows UI] ' + file);
  try {
    const result = await execute(path.join(desktop, 'tests', file));
    if (result.error) throw result.error;
    if (result.signal) throw new Error('进程被 ' + result.signal + ' 终止。');
    console.log(`[Windows UI] ${file} 退出码 ${result.status}`);
    if (result.status !== 0) process.exitCode = 1;
  } catch (error) {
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
  const env = { ...process.env, TEMP: scratch, TMP: scratch, ELECTRON_OVERRIDE_DIST_PATH: dist };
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
    await runSmoke('smoke-delivery-record-ui.cjs', runElectron('agentdeck-delivery-ui-'));
    await runSmoke('smoke-automation-delivery-record-ui.cjs', runElectron('agentdeck-automation-delivery-ui-'));
    await runSmoke('smoke-tray-overview.cjs', runElectron('ad-tray-'));
    await runSmoke('smoke-recovery-pages.cjs', runElectron('agentdeck-recovery-pages-', '--agentdeck-overview-reopened', '--agentdeck-rules-reopened'));
    await runSmoke('smoke-saved-review-ui.cjs', runElectron('agentdeck-saved-review-', '--agentdeck-saved-review-reopened'));
    await runSmoke('smoke-dispatch-access-ui.cjs', runElectron('agentdeck-dispatch-access-'));
    await runSmoke('smoke-composer-order-ui.cjs', runElectron('agentdeck-composer-order-'));
    await runSmoke('smoke-project-team-ui.cjs', runElectron('agentdeck-project-team-'));
    await runSmoke('smoke-history-search-ui.cjs', runElectron('agentdeck-search-ui-'));
    await runSmoke('smoke-codex-rate-limits.cjs', runElectron('agentdeck-codex-rate-ui-'));
    await runSmoke('smoke-diff-review.cjs', script => spawnSync(process.execPath, [script], { ...options, env }));
  } finally {
    if (path.relative(scratch, await realpath(scratch))) {
      throw new Error('临时目录的位置发生变化：' + scratch);
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
}

try {
  await main();
} catch (error) {
  console.error('[Windows UI]', error);
  process.exitCode = 1;
}
