'use strict';
const {writeManifest}=require('./manifest-intake.cjs');

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {randomUUID}=require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { directory } = require('./workspace.cjs');
const { runCodex, listCodexModels, compactCodex, readCodexContext, readCodexRateLimits } = require('./codex-provider.cjs');
const { runAntigravity, listAntigravityModels, compactAntigravity, readAntigravityContext } = require('./antigravity-provider.cjs');
const { abortError, printable } = require('./rpc.cjs');
const bridge = require('./cli-bridge.cjs');

const exec = promisify(execFile);
const labels = { codex: 'Codex', antigravity: 'Antigravity' };
const windows = process.platform === 'win32';
let lastAppPackage;
const npmVersions = new Map();

function usable(candidate) {
  if (!candidate || (windows && path.extname(candidate).toLowerCase() !== '.exe')) return false;
  try { fs.accessSync(candidate, windows ? fs.constants.F_OK : fs.constants.X_OK); return fs.statSync(candidate).isFile(); }
  catch { return false; }
}

function usableNpmCodex(candidate) {
  if (!usable(candidate)) return false;
  const info = fs.statSync(candidate), fingerprint = `${info.size}/${info.mtimeMs}`;
  const old = npmVersions.get(candidate);
  if (old?.fingerprint === fingerprint) return old.valid;
  let valid = false;
  try {
    const reply = execFileSync(candidate, ['--version'], { windowsHide: true, timeout: 3500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    valid = /codex-cli\s+\d/i.test(reply);
  } catch { /* An interrupted npm update can leave an incomplete executable. */ }
  npmVersions.set(candidate, { fingerprint, valid });
  return valid;
}

function findBinary(provider, override) {
  if (!Object.hasOwn(labels, provider)) return null;
  if (override) {
    const selected = typeof override === 'string' ? override.trim().replace(/^"(.*)"$/, '$1') : '';
    return path.isAbsolute(selected) && usable(selected) ? path.resolve(selected) : null;
  }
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
      for (const suffix of [['app', 'resources', 'codex.exe'], ['codex.exe']]) {
        const native = path.join(base, name, ...suffix);
        if (usable(native)) return native;
      }
    }
  }
  // Explorer normally cannot enumerate Program Files\WindowsApps. The AppX
  // registry returns the current user's actual installation across updates.
  if (usable(lastAppPackage)) return lastAppPackage;
  try {
    const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const query = '[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1 -ExpandProperty InstallLocation';
    const location = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', query], { windowsHide: true, timeout: 6000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (path.isAbsolute(location)) {
      const native = path.join(location, 'app', 'resources', 'codex.exe');
      if (usable(native)) { lastAppPackage = native; return native; }
    }
  } catch { /* Codex may be uninstalled or AppX may be unavailable. */ }
  return null;
}

async function probeTools(overrides = {}) {
  return Promise.all(Object.keys(labels).map(async id => {
    const binary = findBinary(id, overrides[id]);
    if (!binary) return { id, path: '', available: false, detail: overrides[id] ? '指定的 CLI 路径无效，请选择可执行文件。' : `未找到 ${labels[id]} CLI，可在设置中选择可执行文件。` };
    try {
      const options = { windowsHide: true, timeout: 12_000, maxBuffer: 128 * 1024 };
      const version = await exec(binary, ['--version'], options);
      const display = printable(version.stdout || version.stderr).split(/\r?\n/)[0];
      const protocol = await exec(binary, [id === 'codex' ? 'app-server' : 'acp', '--help'], options);
      if (!/\bstdio\b/i.test(protocol.stdout + protocol.stderr)) throw new Error('未识别此 CLI 的 stdio 协议支持。');
      if (id === 'codex') {
        let login;
        try { login = await exec(binary, ['login', 'status'], options); }
        catch { return { id, path: binary, available: false, detail: `${display} · 请先登录 Codex CLI。` }; }
        const authenticated = /logged in|已登录/i.test(login.stdout + login.stderr) && !/not logged in/i.test(login.stdout + login.stderr);
        if (!authenticated) return { id, path: binary, available: false, detail: `${display} · 未确认 Codex CLI 登录，请检查登录状态。` };
        return { id, path: binary, available: true, detail: `${display} · 已登录 · App Server` };
      }
      return { id, path: binary, available: true, detail: `${display} · ACP 就绪，可在下方实测模型回复。` };
    } catch (error) {
      return { id, path: binary, available: false, detail: `${labels[id]} CLI 探测失败。${printable(error.killed ? '等待程序响应超时。' : error.message)}` };
    }
  }));
}

async function listModels({ provider, project, overrides = {}, signal, profile }) {
  if (signal?.aborted) throw abortError();
  if (!Object.hasOwn(labels, provider)) throw new Error('请选择支持的 CLI。');
  const root = await directory(project);
  const binary = findBinary(provider, overrides[provider]);
  if (!binary) throw new Error(`未找到 ${labels[provider]} CLI，无法读取模型。`);
  return (provider === 'codex' ? listCodexModels : listAntigravityModels)({ binary, project: root, signal, profile });
}

async function runStep({ role, project, prompt, sessionId, signal, overrides = {}, onUpdate = () => {}, schema, onLifecycle, onSteerReady, beforePrompt, quotaHandoff }) {
  if (signal?.aborted) throw abortError();
  if (!role || !Object.hasOwn(labels, role.provider)) throw new Error('此职位尚未绑定支持的 CLI。');
  if (!['read', 'write'].includes(role.access)) throw new Error('请先设置职位的读写权限。');
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('职位任务不能为空。');
  const root = await directory(project);
  quotaHandoff?.assertCurrent();
  const binary = findBinary(role.provider, overrides[role.provider]);
  if (!binary) throw new Error(`找不到 ${labels[role.provider]} CLI，请在设置中安装或选择正确的可执行文件。`);
  const runner = role.provider === 'codex' ? runCodex : runAntigravity;
  return runner({ binary, role, project: root, prompt, sessionId, signal, onUpdate, schema, onLifecycle, onSteerReady, beforePrompt, quotaHandoff });
}

async function sessionOperation({role,project,sessionId,overrides={},signal,onUpdate=()=>{}},codex,antigravity) {
  if (signal?.aborted) throw abortError();
  if (!role || !Object.hasOwn(labels,role.provider) || !['read','write'].includes(role.access) || typeof sessionId!=='string' || !sessionId) throw new Error('请选择有有效 CLI 会话的步骤。');
  const root=await directory(project);
  const binary=findBinary(role.provider,overrides[role.provider]);
  if(!binary) throw new Error(`找不到 ${labels[role.provider]} CLI，请检查工具连接。`);
  const operation=role.provider==='codex'?codex:antigravity;
  return operation({binary,role,project:root,sessionId,signal,onUpdate});
}

const compactContext=options=>sessionOperation(options,compactCodex,compactAntigravity);
const readContext=options=>sessionOperation(options,readCodexContext,readAntigravityContext);
const builtins=Object.keys(labels);
const builtin=id=>Object.hasOwn(labels,id);
const storageKey='cliAdaptersV1';
const bundledProviders=new Map([
  ['claude-code',{script:require.resolve('../cli-examples/claude-code.cjs'),title:'选择 Claude Code 的 claude.exe',filter:{name:'Claude Code 程序',extensions:['exe']}}],
  ['muse-web',{script:require.resolve('../cli-examples/muse-web/adapter.cjs'),title:'选择 Muse 网页应用快捷方式',filter:{name:'Windows 快捷方式',extensions:['lnk']}}],
]);

function bundledProviderSelection(id) {
  const provider=bundledProviders.get(id);
  if(!provider) throw new Error('请选择可从工作台接入的适配器。');
  const options={title:provider.title,properties:['openFile'],filters:[provider.filter]};
  if(id==='claude-code') {
    const dirs=(process.env.PATH || '').split(path.delimiter).map(dir=>dir.replace(/^"(.*)"$/,'$1')).filter(dir=>path.isAbsolute(dir));
    dirs.push(path.join(os.homedir(),'.local','bin'));
    options.defaultPath=dirs.map(dir=>path.join(dir,'claude.exe')).find(usable);
  }
  return options;
}

function bundledProviderManifest(id,file) {
  const provider=bundledProviders.get(id);
  if(!provider) throw new Error('请选择可从工作台接入的适配器。');
  const definition=require(provider.script).manifest(file);
  if(id==='claude-code' && path.basename(definition.args[1]).toLowerCase()!=='claude.exe') throw new Error('请选择官方 Claude Code 的 claude.exe。');
  return definition;
}

function currentAdapter(def) {
  const bundled=def?.bundled && bundledProviders.get(def.id);
  return bundled ? {...def,executable:process.execPath,args:[bundled.script,def.args[1]]} : def;
}

function createProviders(store,{probeBuiltins=probeTools}={}) {
  const installing=new Set();
  const definitions=()=>store.settings.get(storageKey) || [];
  const external=id=>currentAdapter(definitions().find(def=>def.id===id));
  const known=id=>builtin(id) || Boolean(external(id));
  const revisionOf=def=>def?.revision || (def?.registeredAt ? String(def.registeredAt) : '');
  function assertUnused(id,removing,access) {
    const role=store.roles.find(r=>r.provider===id && (removing || !access.includes(r.access)));
    if (role) throw new Error('职位「'+role.name+'」仍使用此 CLI，请先调整其执行工具或权限。');
    for(const t of store.threads.values()) {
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
    const tool={id:def.id,name:def.name,path:def.bundled?def.args[1]:def.executable,access:def.access,external:true,canLogin:false,
      protocol:def.protocol,revision:revisionOf(def),configKey:revisionOf(def),description:def.description};
    try {
      const data=await bridge.describe(def);
      return {...tool,available:true,detail:'接口握手通过 · '+data.models.length+' 个模型'};
    } catch (error) {return {...tool,available:false,detail:printable(error.message)};}
  }
  return {
    isBuiltin:builtin,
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
        await bridge.describe(def);
        if(external(def.id)) assertUnused(def.id,false,def.access);
        const next=definitions().filter(item=>item.id!==def.id);
        const registration={...def,revision:randomUUID()};
        if(bundled) registration.bundled=true;
        store.set(storageKey,[...next,registration]);
        return def.id;
      } finally {installing.delete(def.id);}
    },
    removeProvider(id) {
      need(id);
      if(installing.has(id)) throw new Error('该适配器正在校验，请稍候。');
      assertUnused(id,true,[]);
      store.set(storageKey,definitions().filter(item=>item.id!==id));
      return id;
    },
    findBinary(id,override) {
      if(builtin(id)) return findBinary(id,override);
      const def=external(id);
      try {return def ? bridge.executablePath(def.executable) : null;} catch {return null;}
    },
    readCodexRateLimits,
    loginCommand(id,override) {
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
      return builtin(options.provider)?listModels(options):bridge.describe(need(options.provider),options.signal);
    },
    async runStep(options) {
      return builtin(options.role?.provider)?runStep(options):bridge.run(need(options.role?.provider),options);
    },
    async compactContext(options) {
      if(!builtin(options.role?.provider)) throw new Error('此适配器协议未提供手动压缩。');
      return compactContext(options);
    },
    async readContext(options) {
      if(!builtin(options.role?.provider)) throw new Error('此适配器只在执行期间回报上下文用量。');
      return readContext(options);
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

module.exports = {findBinary,probeTools,runStep,listModels,compactContext,readContext,createProviders,exportProviderExample,
  bundledProviderSelection,bundledProviderManifest};
