import { spawnSync } from 'node:child_process';
import path from 'node:path';

const repository = path.resolve(import.meta.dirname, '..', '..');

function runNpm(args) {
  const npmCli = process.env.npm_execpath;
  if (npmCli && /\.(?:c|m)?js$/i.test(npmCli)) {
    return spawnSync(process.execPath, [npmCli, ...args], {
      cwd: repository,
      env: process.env,
      stdio: 'inherit',
      windowsHide: true,
    });
  }
  return spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: repository,
    env: process.env,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    windowsHide: true,
  });
}

const stages = [
  { label: 'npm test', args: ['test'] },
  { label: 'npm run test:windows-ui', args: ['run', 'test:windows-ui'] },
];

for (let i = 0; i < stages.length; i++) {
  const { label, args } = stages[i];
  console.log(`\n[Review] 阶段 ${i + 1}/${stages.length}：运行 ${label}`);
  const result = runNpm(args);
  if (result.error) console.error(`[Review] 阶段 ${i + 1}/${stages.length} 启动失败：`, result.error);
  if (result.signal) console.error(`[Review] 阶段 ${i + 1}/${stages.length} 被信号终止：${result.signal}`);
  const exitCode = Number.isInteger(result.status) ? result.status : 1;
  if (result.error || result.signal || exitCode !== 0) {
    const code = exitCode === 0 ? 1 : exitCode;
    console.error(`[Review] 阶段 ${i + 1}/${stages.length}（${label}）未通过（退出码 ${code}），已停止。`);
    process.exitCode = code;
    break;
  }
  console.log(`[Review] 阶段 ${i + 1}/${stages.length}（${label}）通过（退出码 0）。`);
}

if (!process.exitCode) {
  console.log('[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。');
}
