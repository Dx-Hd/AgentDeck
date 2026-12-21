'use strict';

// AgentDeck v1 adapter for the official Claude Code executable.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');
const {createInterface} = require('node:readline');
const {promisify} = require('node:util');

const protocol = 'agentdeck-cli-v1';
const id = 'claude-code';
const access = ['read', 'write'];
const effortLevels = ['low', 'medium', 'high', 'xhigh', 'max'];
const execute = promisify(execFile);
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function personalSettings() {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  if (!path.isAbsolute(dir)) throw new Error('CLAUDE_CONFIG_DIR 需要使用绝对路径。');
  const file = path.join(dir, 'settings.json');
  return fs.existsSync(file) ? ['--settings', file] : [];
}

function baseArgs() {
  // Restricted mode normally skips user settings. Let Claude itself load the
  // user's chosen routing and authentication, while keeping project hooks off.
  return ['--restricted', '--safe-mode', '--strict-mcp-config', ...personalSettings()];
}

function catalog(entries) {
  const models = new Map();
  let defaultModel;
  for (const item of entries || []) {
    // Aliases such as "haiku" can point to a completely different model.
    const model = item.resolvedModel;
    if (typeof model !== 'string' || !model.trim()) continue;
    const label = item.value === 'default' ? model : item.displayName || model;
    const efforts = effortLevels.filter(level => item.supportedEffortLevels?.includes(level));
    if (!models.has(model) || models.get(model).label === model) {
      models.set(model, {id: model, label, efforts});
    }
    if (item.value === 'default') defaultModel = model;
  }
  if (!defaultModel || !models.has(defaultModel)) throw new Error('Claude Code 没有返回当前配置的实际默认模型，请检查 CLI 版本和模型设置。');
  return {id, access, defaultModel, models: [...models.values()]};
}

function diagnostic(value) {
  return String(value || '').replace(/(?:Bearer\s+|sk-(?:ant-)?)[A-Za-z0-9._~+/=-]+/gi, '[已隐藏]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1').replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/gi, '$1')
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, ' ').trim().slice(0, 1200);
}

function launchSpec(target, args) {
  if (/\.[cm]?js$/i.test(target)) {
    const env = process.versions.electron ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' } : process.env;
    return { executable: process.execPath, args: [target, ...args], env };
  }
  return { executable: target, args, env: process.env };
}

function stream(binary, args, input, onEvent, closeAfterInput = true) {
  const spec = launchSpec(binary, args);
  return new Promise((resolve, reject) => {
    const child = spawn(spec.executable, spec.args, { env: spec.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
    let stderr = '', failure;
    function fail(error) {
      if (failure) return;
      failure = error;
      child.kill();
    }
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-3000); });
    child.once('error', fail);
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') fail(error); });
    lines.on('line', line => {
      if (failure || !line.trim()) return;
      try {
        const event = JSON.parse(line);
        onEvent(event, () => child.stdin.end());
      } catch (error) {
        fail(error instanceof SyntaxError ? new Error('Claude Code 返回了无效的流式 JSON。') : error);
      }
    });
    child.once('close', code => {
      if (failure) return reject(failure);
      if (code !== 0) return reject(new Error(diagnostic(stderr) || 'Claude Code 异常退出（' + code + '）。'));
      resolve();
    });
    if (closeAfterInput) child.stdin.end(input, 'utf8');
    else child.stdin.write(input, 'utf8');
  });
}

async function describe(binary) {
  const flags = baseArgs();
  let status;
  try {
    const spec = launchSpec(binary, [...flags, 'auth', 'status']);
    const {stdout} = await execute(spec.executable, spec.args, {env: spec.env, windowsHide: true, timeout: 4000});
    status = JSON.parse(stdout);
  } catch {
    throw new Error('Claude Code 登录检测失败，请在终端运行 claude auth status 检查账号或网关配置。');
  }
  if (!status.loggedIn) throw new Error('Claude Code 尚未登录，请先在 CLI 中配置账号或网关。');
  const request = {type: 'control_request', request_id: 'catalog', request: {subtype: 'initialize'}};
  let result;
  await stream(binary, [...flags, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
    '--verbose', '--no-session-persistence', '--permission-prompts', 'none', '--tools', ''],
  JSON.stringify(request) + '\n', (event, end) => {
    if (event.type !== 'control_response' || event.response?.request_id !== request.request_id) return;
    if (event.response.subtype !== 'success') throw new Error('Claude Code 拒绝读取模型目录。');
    result = catalog(event.response.response?.models);
    end();
  }, false);
  if (!result) throw new Error('Claude Code 没有返回模型目录。');
  return result;
}

function runArgs(p) {
  if (!access.includes(p.access) || typeof p.prompt !== 'string' || !p.prompt.trim()) throw new Error('无效的职位任务或文件权限。');
  const tools = ['Read', 'Glob', 'Grep'];
  if (p.access === 'write') tools.push('Edit', 'Write');
  if (p.outputSchema) tools.push('StructuredOutput');
  const args = [...baseArgs(), '-p', '--output-format', 'stream-json', '--verbose', '--permission-prompts', 'none',
    '--permission-mode', p.access === 'read' ? 'dontAsk' : 'acceptEdits', '--tools', tools.join(','),
    '--allowedTools', tools.filter(tool => tool !== 'Edit' && tool !== 'Write').join(',')];
  if (p.model) {
    if (typeof p.model !== 'string' || p.model.startsWith('-') || /[\x00-\x1f]/.test(p.model)) throw new Error('无效的 Claude Code 模型。');
    args.push('--model', p.model);
  }
  if (p.effort) {
    if (!effortLevels.includes(p.effort)) throw new Error('Claude Code 不支持所选思考档位。');
    args.push('--effort', p.effort);
  }
  if (p.sessionId) {
    if (!uuid.test(p.sessionId)) throw new Error('无效的 Claude Code 会话 ID。');
    args.push('--resume', p.sessionId);
  }
  if (p.outputSchema) args.push('--json-schema', JSON.stringify(p.outputSchema));
  return args;
}

// The CLI may strip the [1m] context-window selector from its turn receipt.
const modelKey = value => String(value || '').replace(/\[1m\]$/i, '');

async function run(binary, p) {
  const root = fs.realpathSync(p.project);
  if (root !== fs.realpathSync(process.cwd())) throw new Error('任务目录与工作台指定的项目不一致。');
  let result, selectedModel, assistantModel;
  const pendingWrites = new Map(), files = new Set();
  await stream(binary, runArgs(p), p.prompt, event => {
    if (event.type === 'system' && event.subtype === 'init') selectedModel = event.model;
    if (event.type === 'assistant') {
      if (event.message?.model) assistantModel = event.message.model;
      for (const block of event.message?.content || []) {
        if (block.type === 'tool_use' && ['Edit', 'Write'].includes(block.name) && typeof block.input?.file_path === 'string') {
          pendingWrites.set(block.id, block.input.file_path);
        }
      }
    }
    if (event.type === 'user' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block.type !== 'tool_result' || !pendingWrites.has(block.tool_use_id)) continue;
        if (!block.is_error) {
          const relative = path.relative(root, path.resolve(root, pendingWrites.get(block.tool_use_id)));
          if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new Error('CLI 回报了项目目录之外的改动。');
          files.add(relative);
        }
        pendingWrites.delete(block.tool_use_id);
      }
    }
    if (event.type === 'result') {
      if (event.is_error || event.subtype !== 'success') {
        throw new Error(diagnostic(event.result || event.errors?.join(' / ') || event.stop_reason || event.subtype) || 'Claude Code 执行失败。');
      }
      result = event;
    }
  });
  if (!result) throw new Error('Claude Code 在完成回执前退出。');
  const reportedModel = assistantModel || Object.keys(result.modelUsage || {}).find(key => modelKey(key) === modelKey(selectedModel)) || selectedModel;
  if (!reportedModel) throw new Error('Claude Code 没有回报本轮模型。');
  if (p.model && modelKey(reportedModel) !== modelKey(p.model)) throw new Error('模型与选择不符，CLI 实际回报 ' + reportedModel + '。');
  if (p.outputSchema && (result.structured_output === undefined || result.structured_output === null)) throw new Error('Claude Code 未返回本轮要求的结构化交付。');
  const text = p.outputSchema ? JSON.stringify(result.structured_output) : result.result;
  if (typeof text !== 'string' || !text.trim()) throw new Error('Claude Code 未返回任务正文。');
  return {text, model: p.model || reportedModel, effort: p.effort || '', access: p.access,
    sessionId: result.session_id || '', files: [...files]};
}

const INVALID_TARGET_MSG = '请选择官方 Claude Code 的 claude.exe（或 npm 安装的 claude.cmd / cli.js）。';
const CLAUDE_NPM_RELATIVES = [
  ['node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'],
  ['node_modules', '@anthropic-ai', 'claude-code', 'cli.js'],
];

function isWithinDir(parent, child) {
  const rel = path.relative(parent, child);
  return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function isOfficialClaudeJs(realPath) {
  const normalized = realPath.replaceAll('\\', '/').toLowerCase();
  return path.basename(normalized) === 'cli.js' && normalized.includes('/@anthropic-ai/claude-code/');
}

function parseClaudeCmdTarget(shimPath, shimDir) {
  const stat = fs.statSync(shimPath);
  if (!stat.isFile() || stat.size > 8192) throw new Error(INVALID_TARGET_MSG);
  const text = fs.readFileSync(shimPath, 'utf8');
  const dp0Matches = [...text.matchAll(/%dp0%[\\/]([^"'\r\n]+?\.(?:exe|js))/gi)];
  const candidates = [];
  for (const match of dp0Matches) {
    const rawRel = match[1].trim().replaceAll('/', path.sep).replace(/^\\+/, '');
    if (rawRel) candidates.push(path.resolve(shimDir, rawRel));
  }
  for (const parts of CLAUDE_NPM_RELATIVES) candidates.push(path.join(shimDir, ...parts));
  for (const candidate of candidates) {
    try {
      const targetReal = fs.realpathSync(candidate);
      if (!isWithinDir(shimDir, targetReal) || !fs.statSync(targetReal).isFile()) continue;
      const base = path.basename(targetReal).toLowerCase();
      if (base === 'claude.exe' || isOfficialClaudeJs(targetReal)) return targetReal;
    } catch {}
  }
  throw new Error(INVALID_TARGET_MSG);
}

function resolveClaudeTarget(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) {
    throw new Error('找不到 Claude Code 程序，请选择已安装的 claude.exe。');
  }
  let real;
  try {
    real = fs.realpathSync(file);
    if (!fs.statSync(real).isFile()) throw new Error('missing');
  } catch {
    throw new Error('找不到 Claude Code 程序，请选择已安装的 claude.exe。');
  }
  const base = path.basename(real).toLowerCase();
  if (base === 'claude.exe') return real;
  if (isOfficialClaudeJs(real)) return real;
  if (base === 'claude.cmd') return parseClaudeCmdTarget(real, path.dirname(real));
  throw new Error(INVALID_TARGET_MSG);
}

function binaryPath(file) {
  return resolveClaudeTarget(file);
}

function manifest(file) {
  return {schemaVersion: 1, protocol, id, name: 'Claude Code',
    description: '使用本机 Claude Code 的账号、网关和模型目录。可按职位权限读取或编辑项目文件。',
    executable: process.execPath, args: [__filename, binaryPath(file)], access};
}

async function main() {
  if (process.argv[2] === '--manifest') return manifest(process.argv[3]);
  const binary = binaryPath(process.argv[2]);
  const request = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (request.protocol !== protocol) throw new Error('不支持的适配器协议。');
  if (!['describe', 'run'].includes(request.method)) throw new Error('不支持的 Claude Code 请求。');
  const result = request.method === 'describe' ? await describe(binary) : await run(binary, request.params);
  return {protocol, ok: true, result};
}

if (require.main === module) {
  main().then(value => process.stdout.write(JSON.stringify(value) + '\n')).catch(error => {
    if (process.argv[2] === '--manifest') {
      process.stderr.write(diagnostic(error.message) + '\n');
      process.exitCode = 1;
    } else process.stdout.write(JSON.stringify({protocol, ok: false, error: diagnostic(error.message)}) + '\n');
  });
}

module.exports = {manifest, resolveClaudeTarget};
