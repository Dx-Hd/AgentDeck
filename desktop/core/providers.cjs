'use strict';
const {writeManifest}=require('./manifest-intake.cjs');

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomUUID}=require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { performance } = require('node:perf_hooks');
const { directory,within } = require('./workspace.cjs');
const { runCodex, listCodexModels, compactCodex, readCodexContext, readCodexRateLimits } = require('./codex-provider.cjs');
const { runAntigravity, listAntigravityModels, compactAntigravity, readAntigravityContext } = require('./antigravity-provider.cjs');
const { abortError, printable } = require('./rpc.cjs');
const { fileIdentity } = require('./file-identity.cjs');
const bridge = require('./cli-bridge.cjs');
const { resolveClaudeTarget } = require('../cli-examples/claude-code.cjs');

const exec = promisify(execFile);
const labels = { codex: 'Codex', antigravity: 'Antigravity' };
const windows = process.platform === 'win32';
let lastAppPackage;
const npmVersions = new Map();
const codexPackage = /^OpenAI\.Codex_(\d{1,5}(?:\.\d{1,5}){3})_(x64|arm64)__2p2nqsd0c76g0$/i;
const codexFamily = 'openai.codex_2p2nqsd0c76g0';
const codexResource = ['app', 'resources', 'codex.exe'];
const cliProbeOptions = { windowsHide: true, timeout: 12_000, maxBuffer: 128 * 1024 };
const codexVersion = /\bcodex-cli\s+\d/i;
const stdioProtocol = /\bstdio\b/i;
// Keep bursts cheap while rechecking registration on the next lookup after expiry.
const recoveryTtlMs = 5000;
const packageProbeOptions = { ...cliProbeOptions, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
const recoveryCliOptions = { ...packageProbeOptions, timeout: 3500 };
let cachedRecovery;
const pendingRecoveries = new Map();

function usable(candidate) {
  if (!candidate || (windows && path.extname(candidate).toLowerCase() !== '.exe')) return false;
  try { fs.accessSync(candidate, windows ? fs.constants.F_OK : fs.constants.X_OK); return fs.statSync(candidate).isFile(); }
  catch { return false; }
}

async function usableAsync(candidate) {
  if (!candidate || (windows && path.extname(candidate).toLowerCase() !== '.exe')) return false;
  if (!fs.promises?.access || !fs.promises?.stat) return usable(candidate);
  try {
    await fs.promises.access(candidate, windows ? fs.constants.F_OK : fs.constants.X_OK);
    return (await fs.promises.stat(candidate)).isFile();
  } catch { return false; }
}

async function usableNpmCodexAsync(candidate) {
  if (!await usableAsync(candidate)) return false;
  const info = await fs.promises.stat(candidate), fingerprint = `${info.size}/${info.mtimeMs}`;
  const old = npmVersions.get(candidate);
  if (old?.fingerprint === fingerprint) return old.valid;
  let valid = false;
  try {
    const { stdout } = await exec(candidate, ['--version'], { windowsHide: true, timeout: 3500, encoding: 'utf8' });
    valid = codexVersion.test(stdout);
  } catch { /* An interrupted npm update can leave an incomplete executable. */ }
  npmVersions.set(candidate, { fingerprint, valid });
  return valid;
}

let cachedPackages;
const packagesTtlMs = 5_000;
async function registeredCodexPackagesAsync() {
  if (cachedPackages && cachedPackages.env === process.env.PATH && performance.now() < cachedPackages.expires) return cachedPackages.rows;
  try {
    const { stdout } = await exec(...codexPackageCommand());
    const rows = parseCodexPackages(stdout);
    cachedPackages = { rows, env: process.env.PATH, expires: performance.now() + packagesTtlMs };
    return rows;
  } catch { return []; }
}

function usableNpmCodex(candidate) {
  if (!usable(candidate)) return false;
  const info = fs.statSync(candidate), fingerprint = `${info.size}/${info.mtimeMs}`;
  const old = npmVersions.get(candidate);
  if (old?.fingerprint === fingerprint) return old.valid;
  let valid = false;
  try {
    const reply = execFileSync(candidate, ['--version'], { windowsHide: true, timeout: 3500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    valid = codexVersion.test(reply);
  } catch { /* An interrupted npm update can leave an incomplete executable. */ }
  npmVersions.set(candidate, { fingerprint, valid });
  return valid;
}

function codexPackageCommand() {
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const query = '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); ' +
    '$packages = @(Get-AppxPackage -Name OpenAI.Codex -PackageTypeFilter Main -ErrorAction Stop | ' +
    'Select-Object Name,PackageFullName,PackageFamilyName,InstallLocation,IsDevelopmentMode,IsPartiallyStaged,' +
    '@{n="Architecture";e={[string]$_.Architecture}},@{n="SignatureKind";e={[string]$_.SignatureKind}},@{n="Status";e={[string]$_.Status}}); ' +
    'ConvertTo-Json -InputObject $packages -Compress';
  return [shell, ['-NoProfile', '-NonInteractive', '-Command', query], { ...packageProbeOptions, timeout: 6000 }];
}

function parseCodexPackages(output) {
  const packages = JSON.parse(output);
  return Array.isArray(packages) ? packages.filter(pkg => pkg && typeof pkg === 'object') : [];
}

function registeredCodexPackages() {
  try {
    return parseCodexPackages(execFileSync(...codexPackageCommand()));
  } catch { return []; }
}

function compareVersions(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function recoveryTarget(selected) {
  const fixed = selected.replace(/\//g, '\\');
  if (!/^[a-z]:\\/i.test(fixed) || path.normalize(fixed) !== fixed) return null;
  const packageDir = path.dirname(path.dirname(path.dirname(fixed)));
  const root = path.dirname(packageDir);
  const previous = codexPackage.exec(path.basename(packageDir));
  if (!previous || path.basename(root).toLowerCase() !== 'windowsapps' ||
      path.join(packageDir, ...codexResource).toLowerCase() !== fixed.toLowerCase()) return null;
  try { fs.lstatSync(fixed); return null; }
  catch (error) { if (error.code !== 'ENOENT') return null; }

  return { key: fixed.toLowerCase(), root, oldVersion: previous[1].split('.').map(Number), architecture: previous[2].toLowerCase() };
}

function registeredReplacement({ root, oldVersion, architecture }, packages) {
  const candidates = [];
  // A previous replacement can remain on disk after its registration is removed.
  for (const pkg of packages) {
    if (typeof pkg.PackageFullName !== 'string') continue;
    const current = codexPackage.exec(pkg.PackageFullName);
    if (!current || pkg.Name !== 'OpenAI.Codex' || typeof pkg.PackageFamilyName !== 'string' ||
        pkg.PackageFamilyName.toLowerCase() !== codexFamily || typeof pkg.Architecture !== 'string' ||
        pkg.Architecture.toLowerCase() !== architecture || current[2].toLowerCase() !== architecture ||
        pkg.SignatureKind !== 'Store' || pkg.Status !== 'Ok' || pkg.IsDevelopmentMode !== false || pkg.IsPartiallyStaged !== false ||
        typeof pkg.InstallLocation !== 'string' ||
        pkg.InstallLocation.toLowerCase() !== path.join(root, pkg.PackageFullName).toLowerCase()) continue;
    const version = current[1].split('.').map(Number);
    if (compareVersions(version, oldVersion) > 0) candidates.push({ version, location: pkg.InstallLocation });
  }
  candidates.sort((a, b) => compareVersions(b.version, a.version));
  return candidates.length ? path.join(candidates[0].location, ...codexResource) : null;
}

function recoveryFingerprint(binary) {
  if (!binary) return null;
  try {
    fs.accessSync(binary, fs.constants.F_OK);
    if (fs.realpathSync.native(binary).toLowerCase() !== binary.toLowerCase()) return null;
    const info = fs.statSync(binary, { bigint: true });
    if (!info.isFile()) return null;
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.birthtimeNs].join('/');
  } catch { return null; }
}

function cachedReplacement(key) {
  if (cachedRecovery?.key !== key) return null;
  const { expires, result } = cachedRecovery;
  if (performance.now() < expires && recoveryFingerprint(result.path) === result.fingerprint) return result;
  cachedRecovery = undefined;
  return null;
}

function verifiedReplacement(binary, fingerprint, version, protocol) {
  if (!stdioProtocol.test(protocol) || recoveryFingerprint(binary) !== fingerprint) return null;
  return { path: binary, fingerprint, recoveredVersion: printable(version).split(/\r?\n/)[0] };
}

function recoverCodexPackage(selected) {
  const target = recoveryTarget(selected);
  if (!target) return null;
  const cached = cachedReplacement(target.key);
  if (cached) return cached;
  pendingRecoveries.delete(target.key);
  const binary = registeredReplacement(target, registeredCodexPackages());
  const fingerprint = recoveryFingerprint(binary);
  if (!fingerprint) return null;
  try {
    const version = execFileSync(binary, ['--version'], recoveryCliOptions);
    if (!codexVersion.test(version)) return null;
    const protocol = execFileSync(binary, ['app-server', '--help'], recoveryCliOptions);
    const result = verifiedReplacement(binary, fingerprint, version, protocol);
    if (result) cachedRecovery = { key: target.key, result, expires: performance.now() + recoveryTtlMs };
    return result;
  } catch { return null; }
}

async function recoverCodexPackageAsync(selected, force) {
  const target = recoveryTarget(selected);
  if (!target) return null;
  const { key } = target;
  if (force) {
    if (cachedRecovery?.key === key) cachedRecovery = undefined;
  } else {
    const cached = cachedReplacement(key);
    if (cached) return cached;
    if (pendingRecoveries.has(key)) return pendingRecoveries.get(key);
  }
  const request = (async () => {
    try {
      const { stdout } = await exec(...codexPackageCommand());
      const binary = registeredReplacement(target, parseCodexPackages(stdout));
      const fingerprint = recoveryFingerprint(binary);
      if (!fingerprint) return null;
      const { stdout: version } = await exec(binary, ['--version'], recoveryCliOptions);
      if (!codexVersion.test(version)) return null;
      const { stdout: protocol } = await exec(binary, ['app-server', '--help'], recoveryCliOptions);
      return verifiedReplacement(binary, fingerprint, version, protocol);
    } catch { return null; }
  })().then(result => {
    if (pendingRecoveries.get(key) !== request) return resolveBinaryAsync('codex', selected);
    pendingRecoveries.delete(key);
    if (!recoveryTarget(selected)) return resolveBinary('codex', selected, () => null);
    if (result) cachedRecovery = { key, result, expires: performance.now() + recoveryTtlMs };
    return result;
  });
  pendingRecoveries.set(key, request);
  return request;
}

function findBinary(provider, override) {
  return resolveBinary(provider, override)?.path ?? null;
}

function resolveBinary(provider, override, recover = recoverCodexPackage) {
  if (!Object.hasOwn(labels, provider)) return null;
  if (override) {
    const selected = typeof override === 'string' ? override.trim().replace(/^"(.*)"$/, '$1') : '';
    if (path.isAbsolute(selected) && usable(selected)) return { path: path.resolve(selected) };
    if (!windows || provider !== 'codex') return null;
    return recover(selected);
  }
  const binary = findAutomaticBinary(provider);
  return binary ? { path: binary } : null;
}

async function findBinaryAsync(provider, override) {
  return (await resolveBinaryAsync(provider, override))?.path ?? null;
}

async function resolveBinaryAsync(provider, override, force = false) {
  if (!Object.hasOwn(labels, provider)) return null;
  if (override) {
    return resolveBinary(provider, override, selected => recoverCodexPackageAsync(selected, force));
  }
  const binary = await findAutomaticBinaryAsync(provider);
  return binary ? { path: binary } : null;
}

async function findAutomaticBinaryAsync(provider) {
  const short = provider === 'codex' ? 'codex' : 'agy';
  const executable = `${short}${windows ? '.exe' : ''}`;
  const dirs = (process.env.PATH || '').split(path.delimiter).map(dir => dir.replace(/^"(.*)"$/, '$1')).filter(dir => path.isAbsolute(dir));
  const home = os.homedir(), local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  dirs.push(path.join(home, '.local', 'bin'), path.join(home, '.' + short, 'bin'));
  if (windows && provider === 'antigravity') dirs.push(path.join(local, 'agy', 'bin'), path.join(local, 'agy'), path.join(local, 'Programs', 'agy', 'bin'));
  let found;
  for (const dir of dirs) {
    const candidate = path.join(dir, executable);
    if (await usableAsync(candidate)) { found = candidate; break; }
  }
  if (!windows || provider !== 'codex') return found || null;
  if (found && !/[\\/]WindowsApps[\\/]/i.test(found)) return found;

  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const triple = `${arch}-pc-windows-msvc`;
  if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
  for (const dir of dirs) {
    const npm = path.join(dir, 'node_modules', '@openai');
    const packageName = `codex-win32-${process.arch}`;
    for (const base of [path.join(npm, 'codex'), path.join(npm, 'codex', 'node_modules', '@openai', packageName), path.join(npm, packageName)]) {
      for (const subdir of ['bin', 'codex']) {
        const native = path.join(base, 'vendor', triple, subdir, 'codex.exe');
        if (await usableNpmCodexAsync(native)) return native;
      }
    }
  }
  if (found) return found;
  const appDirs = [path.join(local, 'Microsoft', 'WindowsApps'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps')];
  for (const base of appDirs) {
    let packages;
    try { packages = (await fs.promises.readdir(base)).filter(name => /^OpenAI\.Codex_/i.test(name)); } catch { continue; }
    packages.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const name of packages) {
      for (const suffix of [codexResource, ['codex.exe']]) {
        const native = path.join(base, name, ...suffix);
        if (await usableAsync(native)) return native;
      }
    }
  }
  if (await usableAsync(lastAppPackage)) return lastAppPackage;
  for (const {InstallLocation:location} of await registeredCodexPackagesAsync()) {
    if (typeof location !== 'string' || !path.isAbsolute(location)) continue;
    const native = path.join(location, ...codexResource);
    if (await usableAsync(native)) { lastAppPackage = native; return native; }
  }
  return null;
}

function findAutomaticBinary(provider) {
  const short = provider === 'codex' ? 'codex' : 'agy';
  const executable = `${short}${windows ? '.exe' : ''}`;
  const dirs = (process.env.PATH || '').split(path.delimiter).map(dir => dir.replace(/^"(.*)"$/, '$1')).filter(dir => path.isAbsolute(dir));
  const home = os.homedir(), local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  dirs.push(path.join(home, '.local', 'bin'), path.join(home, '.' + short, 'bin'));
  if (windows && provider === 'antigravity') dirs.push(path.join(local, 'agy', 'bin'), path.join(local, 'agy'), path.join(local, 'Programs', 'agy', 'bin'));
  const found = dirs.map(dir => path.join(dir, executable)).find(usable);
  if (!windows || provider !== 'codex') return found || null;
  if (found && !/[\\/]WindowsApps[\\/]/i.test(found)) return found;

  // npm's .cmd entrypoint cannot safely host a persistent stdio protocol on
  // Windows. Locate the official native binary beside the npm launcher instead.
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const triple = `${arch}-pc-windows-msvc`;
  if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'));
  for (const dir of dirs) {
    const npm = path.join(dir, 'node_modules', '@openai');
    const packageName = `codex-win32-${process.arch}`;
    for (const base of [path.join(npm, 'codex'), path.join(npm, 'codex', 'node_modules', '@openai', packageName), path.join(npm, packageName)]) {
      for (const subdir of ['bin', 'codex']) {
        const native = path.join(base, 'vendor', triple, subdir, 'codex.exe');
        if (usableNpmCodex(native)) return native;
      }
    }
  }
  if (found) return found;
  const appDirs = [path.join(local, 'Microsoft', 'WindowsApps'), path.join(process.env.ProgramFiles || 'C:\\Program Files', 'WindowsApps')];
  for (const base of appDirs) {
    let packages;
    try { packages = fs.readdirSync(base).filter(name => /^OpenAI\.Codex_/i.test(name)); } catch { continue; }
    packages.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const name of packages) {
      for (const suffix of [codexResource, ['codex.exe']]) {
        const native = path.join(base, name, ...suffix);
        if (usable(native)) return native;
      }
    }
  }
  // Explorer normally cannot enumerate Program Files\WindowsApps. The AppX
  // registry returns the current user's actual installation across updates.
  if (usable(lastAppPackage)) return lastAppPackage;
  for (const {InstallLocation:location} of registeredCodexPackages()) {
    if (typeof location !== 'string' || !path.isAbsolute(location)) continue;
    const native = path.join(location, ...codexResource);
    if (usable(native)) { lastAppPackage = native; return native; }
  }
  return null;
}

async function probeTools(overrides = {}) {
  return Promise.all(Object.keys(labels).map(async id => {
    const resolved = await resolveBinaryAsync(id, overrides[id], true);
    if (!resolved) return { id, path: '', available: false, detail: overrides[id] ? '指定的 CLI 路径无效，请重新选择可执行文件。' : `未找到 ${labels[id]} CLI，可在设置中选择可执行文件。` };
    const binary = resolved.path;
    const recovery = resolved.recoveredVersion === undefined ? {} : { recovered: true };
    const detail = message => recovery.recovered ? '保存的旧版 Codex 路径已失效，正在使用当前账号注册的同源 MSIX CLI。' + message : message;
    try {
      const options = cliProbeOptions;
      let display = resolved.recoveredVersion;
      if (display === undefined) {
        const version = await exec(binary, ['--version'], options);
        display = printable(version.stdout || version.stderr).split(/\r?\n/)[0];
        const protocol = await exec(binary, [id === 'codex' ? 'app-server' : 'acp', '--help'], options);
        if (!stdioProtocol.test(protocol.stdout + protocol.stderr)) throw new Error('未识别此 CLI 的 stdio 协议支持。');
      }
      if (id === 'codex') {
        let login;
        try { login = await exec(binary, ['login', 'status'], options); }
        catch { return { id, path: binary, ...recovery, available: false, detail: detail(`${display} · 请先登录 Codex CLI。`) }; }
        const authenticated = /logged in|已登录/i.test(login.stdout + login.stderr) && !/not logged in/i.test(login.stdout + login.stderr);
        if (!authenticated) return { id, path: binary, ...recovery, available: false, detail: detail(`${display} · 未确认 Codex CLI 登录，请检查登录状态。`) };
        return { id, path: binary, ...recovery, available: true, detail: detail(`${display} · 已登录 · App Server`) };
      }
      return { id, path: binary, available: true, detail: `${display} · ACP 就绪，可在下方实测模型回复。` };
    } catch (error) {
      return { id, path: binary, available: false, detail: detail(`${labels[id]} CLI 探测失败。${printable(error.killed ? '等待程序响应超时。' : error.message)}`) };
    }
  }));
}

async function listModels({ agyProfile,provider, project, overrides = {}, signal, profile, expectedBinary, expectedFingerprint }) {
  if (signal?.aborted) throw abortError();
  if (!Object.hasOwn(labels, provider)) throw new Error('请选择支持的 CLI。');
  const root = await directory(project);
  const resolved = await resolveBinaryAsync(provider, overrides[provider]);
  const binary = resolved?.path;
  if (!binary) throw new Error(`未找到 ${labels[provider]} CLI，无法读取模型。`);
  if (expectedBinary !== undefined && expectedBinary !== binary) throw new Error('CLI 路径已变更，请重新读取模型。');
  if (expectedBinary !== undefined && expectedFingerprint !== resolved.fingerprint) throw new Error('CLI 文件已变更，请重新读取模型。');
  if (signal?.aborted) throw abortError();
  return (provider === 'codex' ? listCodexModels : listAntigravityModels)({ agyProfile,binary, project: root, signal, profile });
}

async function runStep({ agyProfile,role, project, prompt, sessionId, signal, overrides = {}, onUpdate = () => {}, schema, onLifecycle, onSteerReady, beforePrompt, quotaHandoff, persistFileReceipts, namedScope }) {
  if (signal?.aborted) throw abortError();
  if (!role || !Object.hasOwn(labels, role.provider)) throw new Error('此职位尚未绑定支持的 CLI。');
  if (!['read', 'write'].includes(role.access)) throw new Error('请先设置职位的读写权限。');
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('职位任务不能为空。');
  const root = await directory(project);
  if(namedScope && (role.provider!=='codex' || root!==namedScope.directory ||
      within(namedScope.original,root) || within(root,namedScope.original))) throw new Error('具名草稿的实际执行目录或工具无效。');
  quotaHandoff?.assertCurrent();
  const resolved = await resolveBinaryAsync(role.provider, overrides[role.provider]);
  const binary = resolved?.path;
  if (signal?.aborted) throw abortError();
  if (!binary) throw new Error(`找不到 ${labels[role.provider]} CLI，请在设置中安装或选择正确的可执行文件。`);
  const runner = role.provider === 'codex' ? runCodex : runAntigravity;
  return runner({ agyProfile,binary, role, project: root, prompt, sessionId, signal, onUpdate, schema, onLifecycle, onSteerReady, beforePrompt, quotaHandoff, persistFileReceipts, namedScope });
}

async function sessionOperation({agyProfile,role,project,sessionId,overrides={},signal,onUpdate=()=>{},beforeCompact},codex,antigravity) {
  if (signal?.aborted) throw abortError();
  if (!role || !Object.hasOwn(labels,role.provider) || !['read','write'].includes(role.access) || typeof sessionId!=='string' || !sessionId) throw new Error('请选择有有效 CLI 会话的步骤。');
  const root=await directory(project);
  const resolved=await resolveBinaryAsync(role.provider,overrides[role.provider]);
  const binary=resolved?.path;
  if(signal?.aborted) throw abortError();
  if(!binary) throw new Error(`找不到 ${labels[role.provider]} CLI，请检查工具连接。`);
  const operation=role.provider==='codex'?codex:antigravity;
  beforeCompact?.();
  return operation({agyProfile,binary,role,project:root,sessionId,signal,onUpdate,beforeCompact});
}

const compactContext=options=>sessionOperation(options,compactCodex,compactAntigravity);
const readContext=options=>sessionOperation(options,readCodexContext,readAntigravityContext);
const builtins=Object.keys(labels);
const builtin=id=>Object.hasOwn(labels,id);
const storageKey='cliAdaptersV1';
const claudeDismissedKey = 'claudeCodeAutoDismissedV1';
const claudeNpmPkgParts = ['node_modules', '@anthropic-ai', 'claude-code'];

function claudeCandidatePaths(env = process.env, home = os.homedir()) {
  const pathDirs = (env.PATH || '')
    .split(path.delimiter)
    .map(dir => dir.replace(/^"(.*)"$/, '$1'))
    .filter(dir => path.isAbsolute(dir));
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const directExe = [
    ...pathDirs.map(dir => path.join(dir, 'claude.exe')),
    path.join(home, '.local', 'bin', 'claude.exe'),
    path.join(local, 'Programs', 'claude-code', 'claude.exe'),
    path.join(local, 'AnthropicClaude', 'claude.exe'),
  ];
  const npmDirs = [...new Set([
    path.join(appData, 'npm'),
    path.join(local, 'npm'),
    ...pathDirs,
  ])];
  const npmExe = npmDirs.map(dir => path.join(dir, ...claudeNpmPkgParts, 'bin', 'claude.exe'));
  const npmShims = npmDirs.map(dir => path.join(dir, 'claude.cmd'));
  const npmJs = npmDirs.map(dir => path.join(dir, ...claudeNpmPkgParts, 'cli.js'));
  return { exeFirst: [...directExe, ...npmExe], shims: npmShims, jsLast: npmJs };
}

function findClaudeCodeBinary(env = process.env, home = os.homedir()) {
  const { exeFirst, shims, jsLast } = claudeCandidatePaths(env, home);
  const tryResolve = candidate => {
    try { return resolveClaudeTarget(candidate); } catch { return null; }
  };
  for (const candidate of exeFirst) {
    const resolved = tryResolve(candidate);
    if (resolved) return resolved;
  }
  const fallbackJs = [];
  for (const shim of shims) {
    const resolved = tryResolve(shim);
    if (!resolved) continue;
    if (path.extname(resolved).toLowerCase() === '.exe') return resolved;
    fallbackJs.push(resolved);
  }
  for (const candidate of [...fallbackJs, ...jsLast]) {
    const resolved = tryResolve(candidate);
    if (resolved) return resolved;
  }
  return null;
}

async function findClaudeCodeBinaryAsync(env = process.env, home = os.homedir()) {
  const { exeFirst, shims, jsLast } = claudeCandidatePaths(env, home);
  const tryResolve = async candidate => {
    try {
      await fs.promises.access(candidate, fs.constants.F_OK);
      return resolveClaudeTarget(candidate);
    } catch { return null; }
  };
  for (const candidate of exeFirst) {
    const resolved = await tryResolve(candidate);
    if (resolved) return resolved;
  }
  const fallbackJs = [];
  for (const shim of shims) {
    const resolved = await tryResolve(shim);
    if (!resolved) continue;
    if (path.extname(resolved).toLowerCase() === '.exe') return resolved;
    fallbackJs.push(resolved);
  }
  for (const candidate of [...fallbackJs, ...jsLast]) {
    const resolved = await tryResolve(candidate);
    if (resolved) return resolved;
  }
  return null;
}

function resolveBundledScript(rel) {
  const base = typeof __dirname === 'string' ? __dirname : (typeof module === 'object' && module?.filename ? path.dirname(module.filename) : '');
  for (const candidate of [
    path.join(base, 'cli-examples', rel),
    path.join(base, '..', 'cli-examples', rel),
  ]) {
    if (fs.existsSync?.(candidate)) return candidate;
  }
  return path.join(base, '..', 'cli-examples', rel);
}

const bundledProviders=new Map([
  ['claude-code',{script:resolveBundledScript('claude-code.cjs'),title:'选择 Claude Code 的 claude.exe 或 npm 入口',filter:{name:'Claude Code 程序',extensions:['exe']}}],
  ['muse-web',{script:resolveBundledScript(path.join('muse-web','adapter.cjs')),title:'选择 Muse 网页应用快捷方式',filter:{name:'Windows 快捷方式',extensions:['lnk']}}],
]);

function bundledProviderSelection(id) {
  const provider=bundledProviders.get(id);
  if(!provider) throw new Error('请选择可从工作台接入的适配器。');
  const filters=id==='claude-code'
    ? [provider.filter,{name:'Claude Code npm 入口',extensions:['cmd','js']}]
    : [provider.filter];
  const options={title:provider.title,properties:['openFile'],filters};
  if(id==='claude-code') {
    options.defaultPath=findClaudeCodeBinary() || undefined;
  }
  return options;
}

function bundledProviderManifest(id,file) {
  const provider=bundledProviders.get(id);
  if(!provider) throw new Error('请选择可从工作台接入的适配器。');
  const definition=require(provider.script).manifest(file);
  if(id==='claude-code') {
    const target=resolveClaudeTarget(definition.args[1]);
    definition.args[1]=target;
  }
  return definition;
}

function currentAdapter(def) {
  const bundled=def?.bundled && bundledProviders.get(def.id);
  return bundled ? {...def,executable:process.execPath,args:[bundled.script,def.args[1]]} : def;
}

function createProviders(store,{probeBuiltins=probeTools,agyAccounts}={}) {
  const routed=(options,run)=>(options.role?.provider||options.provider)==='antigravity'&&agyAccounts
    ?agyAccounts.dispatch(options,run):run(options);
  const installing=new Set();
  const definitions=()=>store.settings.get(storageKey) || [];
  const external=id=>currentAdapter(definitions().find(def=>def.id===id));
  const known=id=>builtin(id) || Boolean(external(id));
  const revisionOf=def=>def?.revision || (def?.registeredAt ? String(def.registeredAt) : '');
  function assertUnused(id,removing,access) {
    const role=store.roles.find(r=>r.provider===id && (removing || !access.includes(r.access)));
    if (role) throw new Error('职位「'+role.name+'」仍使用此 CLI，请先调整其执行工具或权限。');
    store.assertThreadSetCurrent?.();
    for(const t of store.threads.loaded?.() || store.threads.values()) {
      if(t.runs.some(r=>['queued','running'].includes(r.state) && (r.steps.some(s=>s.provider===id) || r.roles?.some(v=>v.provider===id)))) {
        throw new Error('此 CLI 还在进行中的任务里，请在任务结束后操作。');
      }
    }
  }
  function need(id) {
    const def=external(id);
    if (!def) throw new Error('CLI 尚未注册或已移除，请在工具连接中重新导入。');
    return def;
  }
  async function installed(saved) {
    const def=currentAdapter(saved);
    const isBundledClaude=def.id==='claude-code' && Boolean(def.bundled);
    const tool={id:def.id,name:def.name,path:def.bundled?def.args[1]:def.executable,access:def.access,external:true,canLogin:isBundledClaude,
      protocol:def.protocol,revision:revisionOf(def),configKey:revisionOf(def),description:def.description};
    try {
      const data=await bridge.describe(def);
      return {...tool,available:true,detail:'接口握手通过 · '+data.models.length+' 个模型'};
    } catch (error) {return {...tool,available:false,detail:printable(error.message)};}
  }
  async function dispatchStep(options) {
    if(options.namedScope && options.role?.provider!=='codex') throw new Error('此工具的具名草稿执行边界无法验证。');
    return builtin(options.role?.provider)?routed(options,runStep):bridge.run(need(options.role?.provider),options);
  }
  dispatchStep.reportsSubmission=true;
  function defaultFindBinary(id,override) {
    if(builtin(id)) return findBinary(id,override);
    const def=external(id);
    try {return def ? bridge.executablePath(def.executable) : null;} catch {return null;}
  }
  return {
    isBuiltin:builtin,
    meteredGoals:true,
    goalChargeBound:(role,config)=>require('./goal-cost.cjs').bound(external(role.provider),config),
    hasProvider:known,
    providerRevision:id=>revisionOf(external(id)),
    listProviderIds:()=>[...builtins,...definitions().map(d=>d.id)],
    previewProvider(input) {
      const def=bridge.manifest(input);
      return {...def,replacing:Boolean(external(def.id))};
    },
    async installProvider(input,{bundled=false}={}) {
      const def=bridge.manifest(bundled?bundledProviderManifest(input.id,input.args[1]):input);
      if(installing.has(def.id)) throw new Error('该适配器正在校验，请稍候。');
      installing.add(def.id);
      try {
        const {costControl}=await bridge.describe(def);
        if(external(def.id)) assertUnused(def.id,false,def.access);
        const next=definitions().filter(item=>item.id!==def.id);
        const registration={...def,revision:randomUUID(),...(costControl?{costControl}:{})};
        if(bundled) registration.bundled=true;
        store.set(storageKey,[...next,registration]);
        if(def.id==='claude-code' && store.settings.has(claudeDismissedKey)) {
          store.set(claudeDismissedKey,false);
        }
        return def.id;
      } finally {installing.delete(def.id);}
    },
    async autoDiscoverBundled({force=false,env,home}={}) {
      if(!force && store.settings.get(claudeDismissedKey)) return {status:'dismissed'};
      const existing=definitions().find(def=>def.id==='claude-code');
      if(existing) {
        const currentTarget=existing.bundled ? existing.args?.[1] : existing.executable;
        if(usable(currentTarget)) return {status:'existing',path:currentTarget};
        if(!existing.autoDetected && !force) return {status:'manual'};
      }
      const detected=await findClaudeCodeBinaryAsync(env,home);
      if(!detected) return {status:'not-found'};
      const manifest=bundledProviderManifest('claude-code',detected);
      const next=definitions().filter(item=>item.id!=='claude-code');
      const registration={...manifest,bundled:true,autoDetected:true,revision:randomUUID()};
      store.set(storageKey,[...next,registration]);
      if(force && store.settings.has(claudeDismissedKey)) store.set(claudeDismissedKey,false);
      return {status:'registered',path:detected};
    },
    removeProvider(id) {
      need(id);
      if(installing.has(id)) throw new Error('该适配器正在校验，请稍候。');
      assertUnused(id,true,[]);
      store.set(storageKey,definitions().filter(item=>item.id!==id));
      if(id==='claude-code') store.set(claudeDismissedKey,true);
      return id;
    },
    findBinary:defaultFindBinary,
    cliIdentity(id,override) {
      if(builtin(id)) {
        const binary=typeof this?.findBinary==='function'?this.findBinary(id,override):findBinary(id,override);
        return {binary:binary || '',identity:fileIdentity(binary)};
      }
      const def=external(id);
      if(!def) return {binary:'',identity:null};
      let binary='';
      try {binary=bridge.executablePath(def.executable);} catch {binary='';}
      if(!binary) return {binary:'',identity:null};
      const program=fileIdentity(binary);
      if(!program) return {binary,identity:null};
      const files=(def.args || [])
        .filter(arg=>/\.(?:[cm]?js|py|exe|cmd|bat|ps1|sh|jar|dll)$/i.test(arg))
        .map(fileIdentity);
      return {binary,identity:{path:program.path,signature:program.signature,files}};
    },
    async resolveModelBinary(id,override) {
      if(this && this.findBinary!==defaultFindBinary && typeof this.findBinary==='function') {
        const binary=this.findBinary(id,override);
        if(!binary) return null;
        return (await resolveBinaryAsync(id,binary)) || {path:binary};
      }
      return resolveBinaryAsync(id,override);
    },
    async findBinaryAsync(id,override) {
      if(this && this.findBinary!==defaultFindBinary && typeof this.findBinary==='function') {
        return this.findBinary(id,override);
      }
      return builtin(id)?findBinaryAsync(id,override):defaultFindBinary(id,override);
    },
    readCodexRateLimits,
    loginCommand(id,override) {
      if(id==='claude-code') {
        const existing=external('claude-code');
        const target=(existing?.bundled ? existing.args?.[1] : null) || findClaudeCodeBinary();
        if(!target) throw new Error('未找到 Claude Code 程序，请先安装或在「工具连接」手动接入。');
        const resolved=resolveClaudeTarget(target);
        if(/\.[cm]?js$/i.test(resolved)) {
          const env=process.versions.electron?{...process.env,ELECTRON_RUN_AS_NODE:'1'}:undefined;
          return {binary:process.execPath,args:[resolved,'auth','login'],...(env?{env}:{})};
        }
        return {binary:resolved,args:['auth','login']};
      }
      if(!builtin(id)) throw new Error('请在该 CLI 自己的登录界面完成授权。');
      const binary=findBinary(id,override);
      if(!binary) throw new Error('请先选择该 CLI 的官方可执行文件。');
      return {binary,args:id==='codex'?['login']:['acp','--login']};
    },
    async probeTools(overrides) {
      const [original, custom]=await Promise.all([probeBuiltins(overrides),Promise.all(definitions().map(installed))]);
      return [...original.map(t=>({...t,name:labels[t.id],external:false,canLogin:true,
        access:['read','write'],protocol:t.id==='codex'?'codex app-server':'agy acp'})),...custom];
    },
    async listModels(options) {
      return builtin(options.provider)?routed(options,listModels):bridge.describe(need(options.provider),options.signal);
    },
    runStep:dispatchStep,
    invalidatePools:provider=>require('./rpc-pool.cjs').defaultPool.invalidate(provider),
    closePools:()=>require('./rpc-pool.cjs').defaultPool.closeAll(),
    async compactContext(options) {
      if(!builtin(options.role?.provider)) throw new Error('此适配器协议未提供手动压缩。');
      return routed(options,compactContext);
    },
    async readContext(options) {
      if(!builtin(options.role?.provider)) throw new Error('此适配器只在执行期间回报上下文用量。');
      return routed(options,readContext);
    },
  };
}

async function exportProviderExample(destination,templateDir) {
  const root=await directory(destination);
  const folder=await fs.promises.mkdtemp(path.join(root,'agentdeck-cli-example-'));
  try {
    const script=path.join(folder,'adapter.cjs');
    await fs.promises.copyFile(path.join(templateDir,'adapter.cjs'),script,fs.constants.COPYFILE_EXCL);
    const source=JSON.parse(await fs.promises.readFile(path.join(templateDir,'adapter.example.json'),'utf8'));
    const nativeNode=(process.env.PATH || '').split(path.delimiter).filter(p=>path.isAbsolute(p))
      .map(p=>path.join(p,windows?'node.exe':'node')).find(usable);
    const data={...source,executable:nativeNode || process.execPath,args:[script]};
    const output=path.join(folder,'agentdeck-cli.json');
    await writeManifest(output,data);
    return output;
  } catch (error) {
    await fs.promises.rm(folder,{recursive:true,force:true});
    throw error;
  }
}

module.exports = {findBinary,findBinaryAsync,findClaudeCodeBinary,findClaudeCodeBinaryAsync,probeTools,runStep,listModels,compactContext,readContext,createProviders,exportProviderExample,
  bundledProviderSelection,bundledProviderManifest};
