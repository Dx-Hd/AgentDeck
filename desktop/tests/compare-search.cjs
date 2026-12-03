'use strict';

// Opt-in live run. Each participant gets a new isolated copy of the same shop.
// node desktop/tests/compare-search.cjs codex|agentdeck|t3 NEW_RESULT.json [packaged resources/app]
// For T3, start its local server with a disposable --base-dir and set AGENTDECK_BENCH_T3_EXE and AGENTDECK_BENCH_T3_DIR.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');

const model = 'gpt-6.2-sol';
const copy = '未找到相关商品，请换个关键词试试。';
const task = '请只改 search.js，把搜索不到商品的文案改成“' + copy +
  '”。保留网络错误提示和搜索有结果时的原行为。请运行现有测试，最后说明结果。请独立完成，禁止二次委派。';
const files = ['index.html', 'search.js', 'search.test.cjs'];
const sha = value => createHash('sha256').update(value).digest('hex');
const limit = 240000;

function execute(file, args, cwd, input, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { cwd, env, windowsHide: true, timeout: limit, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout) => error ? reject(new Error(path.basename(file) + ' 退出 ' + String(error.code || error.signal))) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function runDeck(root, bundle, project, binary) {
  const { Store } = require(path.join(bundle, 'desktop/core/store.cjs'));
  const { Engine } = require(path.join(bundle, 'desktop/core/engine.cjs'));
  const { createProviders } = require(path.join(bundle, 'desktop/core/providers.cjs'));
  const store = new Store(path.join(root, 'profile', 'workspace.sqlite'));
  const engine = new Engine(store, createProviders(store));
  try {
    await engine.setProject(project);
    store.set('tools', { codex: binary });
    const role = store.roles.find(item => item.id === 'developer');
    engine.saveRole({ ...role, provider: 'codex', model, effort: 'low' });
    const ids = await engine.send({ text: '@' + role.name + ' ' + task,
      acceptance: { path: 'search.js', contains: copy, freshness: 'changed' } });
    const until = Date.now() + limit;
    while (Date.now() < until) {
      const run = store.threads.get(ids.threadId)?.runs.find(item => item.id === ids.runId);
      if (run && !['queued', 'running'].includes(run.state)) {
        return { state: run.state, steps: run.steps.map(({ roleName, provider, model, state }) => ({ roleName, provider, model, state })),
          receipt: run.deliveryChecks?.at(-1) || null, error: run.error || run.steps.find(s => s.error)?.error || '' };
      }
      await delay(150);
    }
    throw new Error('等待职位交付超时');
  } finally {
    await engine.stop();
    store.close();
  }
}

async function compare() {
  const [participant, resultPath, bundleArg] = process.argv.slice(2);
  if (!['codex', 'agentdeck', 't3'].includes(participant) || !resultPath || !path.isAbsolute(resultPath)) {
    throw new Error('请指定 codex、agentdeck 或 t3 和新的绝对 JSON 输出路径。');
  }
  const bundle = path.resolve(bundleArg || path.join(__dirname, '../..'));
  const { findBinary } = require(path.join(bundle, 'desktop/core/providers.cjs'));
  const binary = findBinary('codex');
  if (!binary) throw new Error('本机未找到 Codex CLI');
  const parent = await fs.realpath(os.tmpdir());
  const root = await fs.mkdtemp(path.join(parent, 'agentdeck-search-comparison-'));
  const project = path.join(root, 'shop');
  const t3 = process.env.AGENTDECK_BENCH_T3_EXE, t3Dir = process.env.AGENTDECK_BENCH_T3_DIR;
  let registered = false;
  try {
    await fs.mkdir(path.dirname(resultPath), { recursive: true });
    const result = await fs.open(resultPath, 'wx');
    try {
      await fs.mkdir(project);
      const before = {};
      for (const name of files) {
        const bytes = await fs.readFile(path.join(bundle, 'desktop/sample', name));
        before[name] = sha(bytes);
        await fs.writeFile(path.join(project, name), bytes);
      }
      if (participant === 't3' && (!t3 || !t3Dir || !path.isAbsolute(t3) || !path.isAbsolute(t3Dir))) {
        throw new Error('请指定隔离的本机 T3 服务和程序。');
      }
      const report = { participant, version: participant === 't3' ? (await execute(t3, ['--version'], project)).trim() :
        participant === 'codex' ? (await execute(binary, ['--version'], project)).trim() :
        require(path.join(bundle, 'package.json')).version, model, effort: 'low', task, inputHashes: before, followups: 0 };
      if (participant === 't3') {
        await execute(t3, ['project', 'add', '--base-dir', t3Dir, project], project);
        registered = true;
      }
      const started = performance.now();
      try {
        if (participant === 'codex') {
          // Match a separately started PowerShell, even when the test itself was started inside Codex Desktop.
          const env = { ...process.env };
          delete env.CODEX_WINDOWS_REGISTERED_CORE;
          delete env.CODEX_WINDOWS_SANDBOX_PACKAGE_FAMILY;
          report.launch = '独立终端环境，workspace-write';
          const transcript = await execute(binary, ['exec', '--ephemeral', '--skip-git-repo-check', '-s', 'workspace-write', '-m', model,
            '-c', 'model_reasoning_effort="low"', '--color', 'never', '--json', '-'], project, task, env);
          const events = transcript.trim().split(/\r?\n/).flatMap(line => {
            try { return [JSON.parse(line)]; } catch { return []; }
          });
          const terminal = events.findLast(event => event.type === 'turn.completed' || event.type === 'turn.failed');
          const final = events.findLast(event => event.type === 'item.completed' && event.item?.type === 'agent_message');
          report.execution = { state: terminal?.type === 'turn.completed' ? 'completed' : 'unconfirmed',
            lastReply: String(final?.item.text || '').slice(0, 2000), completedActions: events.filter(e => e.type === 'item.completed').map(e => e.item?.type) };
        } else if (participant === 't3') {
          const output = await execute(t3, ['thread', 'start', '--base-dir', t3Dir, '--provider', 'codex',
            '--model', model, '--option', 'reasoningEffort=low', '--wait', '--json', project, '-'], project, task);
          const result = JSON.parse(output);
          report.execution = { state: 'completed', reply: String(result.output || result.reply || result.text || '').slice(0, 1800) };
        } else {
          report.execution = await runDeck(root, bundle, project, binary);
        }
      } catch (error) {
        report.execution = { state: 'failed', error: error.message };
      }
      report.deliverySeconds = Number(((performance.now() - started) / 1000).toFixed(2));
      const after = {};
      for (const name of files) {
        const bytes = await fs.readFile(path.join(project, name)).catch(() => null);
        after[name] = bytes && sha(bytes);
      }
      const changed = files.filter(name => before[name] !== after[name]);
      const extra = (await fs.readdir(project)).filter(name => !files.includes(name) && name !== '.git');
      const test = await execute(process.execPath, ['--test', 'search.test.cjs'], project).then(() => true, () => false);
      let states;
      try {
        const probe = "const v=require('./search.js').getSearchView;console.log(JSON.stringify([v([]),v([],true),v(['马克杯'])]));";
        states = JSON.parse(await execute(process.execPath, ['-e', probe], project));
      } catch { states = []; }
      const expected = [{ kind: 'empty', message: copy }, { kind: 'error', message: '网络连接失败，请重试。' }, { kind: 'results', message: '找到 1 件商品' }];
      report.verification = { changed, extra, existingTestsPassed: test, observed: states, afterHashes: after };
      report.firstPass = report.execution.state === 'completed' && test && changed.length === 1 && changed[0] === 'search.js' && !extra.length &&
        expected.every((item, index) => item.kind === states[index]?.kind && item.message === states[index]?.message) &&
        (participant !== 'agentdeck' || report.execution.receipt?.state === 'passed');
      report.verifiedSeconds = Number(((performance.now() - started) / 1000).toFixed(2));
      await result.writeFile(JSON.stringify(report, null, 2) + '\n');
      console.log(JSON.stringify({ participant, firstPass: report.firstPass, seconds: report.verifiedSeconds, resultPath }));
      if (!report.firstPass) process.exitCode = 1;
    } finally { await result.close(); }
  } finally {
    const resolved = await fs.realpath(root);
    if (path.dirname(resolved) === parent && path.basename(resolved).startsWith('agentdeck-search-comparison-')) {
      if (registered) await execute(t3, ['project', 'remove', '--base-dir', t3Dir, '--force', project], parent);
      await fs.rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
  }
}

compare().catch(error => { console.error(error.message); process.exitCode = 1; });
