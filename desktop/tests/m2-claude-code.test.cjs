'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveClaudeTarget } = require('../cli-examples/claude-code.cjs');
const {
  findClaudeCodeBinary,
  findClaudeCodeBinaryAsync,
  bundledProviderManifest,
  bundledProviderSelection,
  createProviders,
} = require('../core/providers.cjs');
const { Store } = require('../core/store.cjs');
const { Engine } = require('../core/engine.cjs');

async function makeTemp(prefix) {
  const parent = await fsp.realpath(os.tmpdir());
  return fsp.mkdtemp(path.join(parent, prefix));
}

test('resolveClaudeTarget supports native exe, npm cmd shims, and cli.js while rejecting unsafe files', async t => {
  const root = await makeTemp('agentdeck-m2-resolve-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const pkgDir = path.join(root, 'node_modules', '@anthropic-ai', 'claude-code');
  const binDir = path.join(pkgDir, 'bin');
  await fsp.mkdir(binDir, { recursive: true });
  const exePath = path.join(binDir, 'claude.exe');
  const jsPath = path.join(pkgDir, 'cli.js');
  await fsp.writeFile(exePath, 'MZ');
  await fsp.writeFile(jsPath, '// cli');

  assert.equal(resolveClaudeTarget(exePath), exePath);
  assert.equal(resolveClaudeTarget(jsPath), jsPath);

  // npm shim pointing to bundled claude.exe
  const shimExe = path.join(root, 'claude.cmd');
  await fsp.writeFile(
    shimExe,
    '@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n'
  );
  assert.equal(resolveClaudeTarget(shimExe), exePath);

  // npm shim pointing to cli.js (in an isolated folder without bin/claude.exe)
  const jsRoot = path.join(root, 'js-only');
  const jsPkg = path.join(jsRoot, 'node_modules', '@anthropic-ai', 'claude-code');
  await fsp.mkdir(jsPkg, { recursive: true });
  const jsOnly = path.join(jsPkg, 'cli.js');
  await fsp.writeFile(jsOnly, '// cli');
  const shimJs = path.join(jsRoot, 'claude.cmd');
  await fsp.writeFile(
    shimJs,
    '@ECHO off\r\nnode "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n'
  );
  assert.equal(resolveClaudeTarget(shimJs), jsOnly);

  // Bundled manifest normalizes claude.cmd to real target and keeps exe filter first.
  const manifest = bundledProviderManifest('claude-code', shimExe);
  assert.equal(manifest.args[1], exePath);
  assert.deepEqual(bundledProviderSelection('claude-code').filters[0].extensions, ['exe']);
  assert.deepEqual(bundledProviderSelection('claude-code').filters[1].extensions, ['cmd', 'js']);

  // Reject unsafe targets: outside shim dir, unrelated exe, unrelated cli.js.
  const outsideExe = path.join(root, 'outside', 'claude.exe');
  await fsp.mkdir(path.dirname(outsideExe), { recursive: true });
  await fsp.writeFile(outsideExe, 'MZ');
  const evilRoot = path.join(root, 'evil');
  await fsp.mkdir(evilRoot, { recursive: true });
  const evilShim = path.join(evilRoot, 'claude.cmd');
  await fsp.writeFile(evilShim, '"%dp0%\\..\\outside\\claude.exe" %*\r\n');
  assert.throws(() => resolveClaudeTarget(evilShim), /claude\.exe/);

  const randomExe = path.join(root, 'other.exe');
  const randomJs = path.join(root, 'cli.js');
  await fsp.writeFile(randomExe, 'MZ');
  await fsp.writeFile(randomJs, '// other');
  assert.throws(() => resolveClaudeTarget(randomExe), /claude\.exe/);
  assert.throws(() => resolveClaudeTarget(randomJs), /claude\.exe/);
});

test('findClaudeCodeBinary prefers native exe and discovers npm global installations', async t => {
  const root = await makeTemp('agentdeck-m2-discover-');
  t.after(() => fsp.rm(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const appData = path.join(root, 'AppData', 'Roaming');
  const localAppData = path.join(root, 'AppData', 'Local');
  const npmBin = path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin');
  const npmJsDir = path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code');
  await fsp.mkdir(npmBin, { recursive: true });
  await fsp.mkdir(home, { recursive: true });
  await fsp.mkdir(localAppData, { recursive: true });

  const env = { PATH: '', APPDATA: appData, LOCALAPPDATA: localAppData };
  assert.equal(findClaudeCodeBinary(env, home), null);
  assert.equal(await findClaudeCodeBinaryAsync(env, home), null);

  // Only cli.js present -> discovers cli.js
  const cliJs = path.join(npmJsDir, 'cli.js');
  await fsp.writeFile(cliJs, '// js');
  assert.equal(findClaudeCodeBinary(env, home), cliJs);
  assert.equal(await findClaudeCodeBinaryAsync(env, home), cliJs);

  // npm bin/claude.exe present -> preferred over cli.js
  const npmExe = path.join(npmBin, 'claude.exe');
  await fsp.writeFile(npmExe, 'MZ');
  assert.equal(findClaudeCodeBinary(env, home), npmExe);
  assert.equal(await findClaudeCodeBinaryAsync(env, home), npmExe);

  // ~/.local/bin/claude.exe present -> higher priority than npm
  const localBin = path.join(home, '.local', 'bin');
  await fsp.mkdir(localBin, { recursive: true });
  const localExe = path.join(localBin, 'claude.exe');
  await fsp.writeFile(localExe, 'MZ');
  assert.equal(findClaudeCodeBinary(env, home), localExe);
  assert.equal(await findClaudeCodeBinaryAsync(env, home), localExe);
});

test('autoDiscoverBundled registers Claude Code, adapts single-CLI roles, respects manual removal, and builds auth login command', async t => {
  const root = await makeTemp('agentdeck-m2-auto-');
  const store = new Store(path.join(root, 'workspace.sqlite'));
  t.after(() => fsp.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));

  const appData = path.join(root, 'AppData', 'Roaming');
  const npmPkg = path.join(appData, 'npm', 'node_modules', '@anthropic-ai', 'claude-code');
  await fsp.mkdir(path.join(npmPkg, 'bin'), { recursive: true });
  const claudeExe = path.join(npmPkg, 'bin', 'claude.exe');
  await fsp.writeFile(claudeExe, 'MZ');

  const env = { PATH: '', APPDATA: appData, LOCALAPPDATA: path.join(root, 'local') };
  const adapters = createProviders(store, {
    async probeBuiltins() {
      return [
        { id: 'codex', path: '', available: false, detail: 'missing' },
        { id: 'antigravity', path: '', available: false, detail: 'missing' },
      ];
    },
  });

  // Override env-scoped discovery check directly for deterministic isolated test.
  const first = await adapters.autoDiscoverBundled({ env, home: path.join(root, 'home') });
  assert.equal(first.status, 'registered');
  assert.equal(first.path, claudeExe);
  assert.equal(adapters.hasProvider('claude-code'), true);

  const saved = store.settings.get('cliAdaptersV1');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].bundled, true);
  assert.equal(saved[0].autoDetected, true);
  assert.equal(saved[0].args[1], claudeExe);

  // Login command for bundled Claude Code exe uses `auth login`.
  const loginExe = adapters.loginCommand('claude-code');
  assert.equal(loginExe.binary, claudeExe);
  assert.deepEqual(loginExe.args, ['auth', 'login']);

  // Single-CLI auto adaptation binds default roles to Claude Code when it is the only available tool.
  const engine = new Engine(store, {
    autoDiscoverBundled: () => adapters.autoDiscoverBundled({ env, home: path.join(root, 'home') }),
    async probeTools() {
      return [
        { id: 'codex', path: '', available: false },
        { id: 'antigravity', path: '', available: false },
        { id: 'claude-code', path: claudeExe, available: true, external: true, canLogin: true, access: ['read', 'write'] },
      ];
    },
  });
  try {
    engine.autoDiscoverBundled = true;
    engine.autoAdaptInitialRoles = true;
    await engine.refreshTools();
    assert.ok(store.roles.every(role => role.provider === 'claude-code'));
  } finally {
    await engine.stop();
  }

  // Reassign roles away so removeProvider succeeds, then confirm removal sets dismissed flag.
  store.set('roles', store.roles.map(r => ({ ...r, provider: 'codex' })));
  store.roles = store.settings.get('roles');
  adapters.removeProvider('claude-code');
  assert.equal(store.settings.get('claudeCodeAutoDismissedV1'), true);
  assert.equal((await adapters.autoDiscoverBundled({ env, home: path.join(root, 'home') })).status, 'dismissed');

  // Force rediscovery clears dismissed flag and re-registers.
  const forced = await adapters.autoDiscoverBundled({ force: true, env, home: path.join(root, 'home') });
  assert.equal(forced.status, 'registered');
  assert.equal(store.settings.get('claudeCodeAutoDismissedV1'), false);

  store.close();
});
