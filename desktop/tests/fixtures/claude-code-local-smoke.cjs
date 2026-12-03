'use strict';

// Run manually with Node, the packaged resources/app directory, and the vendor's claude.exe.
const assert = require('node:assert/strict');
const { execFile, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const { nativeRestart } = require('./extensions-1.4-native.cjs');

const model = 'claude-sonnet-5-5';
const credential = 'agentdeck-local-fixture-only';
const roleName = 'Claude验收员';
const command = '@' + roleName + ' 请只读当前项目的 receipt.txt，原样回复文件中的编号。';

async function wait(label, check, ms = 15000) {
  const deadline = Date.now() + ms;
  do {
    const value = await check();
    if (value) return value;
    await delay(120);
  } while (Date.now() < deadline);
  throw new Error('等待超时：' + label);
}

function respond(res, request, block) {
  const tool = block.type === 'tool_use';
  const stopReason = tool ? 'tool_use' : 'end_turn';
  const message = { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: request.model,
    usage: { input_tokens: 20, output_tokens: 8 }, stop_reason: stopReason, stop_sequence: null, content: [block] };
  if (!request.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(message)); return; }
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const event = (type, data) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
  event('message_start', { message: { ...message, content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  event('content_block_start', { index: 0, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } });
  event('content_block_delta', { index: 0, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
  event('content_block_stop', { index: 0 });
  event('message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 8 } });
  event('message_stop', {}); res.end();
}

// The responder knows the filename but never receives the expected marker from the fixture.
// Its only source for the answer is the tool_result the real CLI sends in the next request.
async function loopback(project, editable) {
  const trace = { reads: 0, readResults: 0, schemas: 0, editResults: 0, messageCalls: 0, error: '' };
  const markerPattern = /DECK_LOCAL_[a-f0-9]{32}/;
  const server = http.createServer(async (req, res) => {
    try {
      const route = req.url.split('?')[0];
      if (req.method !== 'POST' || route !== '/v1/messages') {
        if (route === '/v1/messages/count_tokens') res.end('{"input_tokens":20}');
        else { res.writeHead(404); res.end(); }
        return;
      }
      assert.ok(req.headers.authorization === 'Bearer ' + credential || req.headers['x-api-key'] === credential, '隔离配置未使用测试凭据');
      let input = ''; for await (const part of req) { input += part; assert.ok(input.length < 4 * 1024 * 1024); }
      const packet = JSON.parse(input);
      assert.equal(packet.model, model); trace.messageCalls++;
      const blocks = packet.messages.flatMap(m => Array.isArray(m.content) ? m.content : []);
      const tools = packet.tools || [];
      assert.ok(tools.some(t => t.name === 'Read'), 'Claude CLI 未提供 Read');
      if (input.includes('DECK_EDIT_FIXTURE')) {
        assert.ok(tools.some(t => t.name === 'Edit') && !tools.some(t => ['Bash', 'PowerShell'].includes(t.name)));
        const file = path.join(editable, 'change.txt');
        const used = blocks.filter(b => b.type === 'tool_use');
        const last = used.at(-1);
        if (last) {
          const receipt = blocks.find(b => b.type === 'tool_result' && b.tool_use_id === last.id);
          assert.ok(receipt && !receipt.is_error, last.name + ' 未成功');
        }
        if (!last) return respond(res, packet, { type: 'tool_use', id: 'toolu_' + randomUUID(), name: 'Read', input: { file_path: file } });
        if (last.name === 'Read') return respond(res, packet, { type: 'tool_use', id: 'toolu_' + randomUUID(), name: 'Edit', input: { file_path: file, old_string: 'before', new_string: 'after' } });
        assert.equal(last.name, 'Edit'); trace.editResults++;
        return respond(res, packet, { type: 'text', text: '已编辑 change.txt' });
      }
      assert.ok(!tools.some(t => ['Bash', 'PowerShell', 'Edit', 'Write'].includes(t.name)), '只读任务出现多余工具');
      const read = blocks.findLast(b => b.type === 'tool_use' && b.name === 'Read');
      if (!read) {
        assert.ok(!markerPattern.test(input), '随机编号提前进入提示词');
        trace.reads++;
        return respond(res, packet, { type: 'tool_use', id: 'toolu_' + randomUUID(), name: 'Read', input: { file_path: path.join(project, 'receipt.txt') } });
      }
      const result = blocks.find(b => b.type === 'tool_result' && b.tool_use_id === read.id);
      assert.ok(result && !result.is_error, 'Claude CLI 文件读取失败');
      const token = JSON.stringify(result.content).match(markerPattern)?.[0];
      assert.ok(token, 'Read 回执未含有效的随机编号');
      trace.readResults++;
      const structured = tools.find(t => t.name === 'StructuredOutput');
      const schema = structured?.input_schema || packet.output_config?.format?.schema;
      if (schema?.properties?.stepId && !blocks.some(b => b.type === 'tool_use' && b.name === 'StructuredOutput')) {
        const receipt = { protocol: schema.properties.protocol.enum[0], stepId: schema.properties.stepId.enum[0], action: 'complete', targetRoleId: '', goal: '', reply: token };
        trace.schemas++;
        if (structured) return respond(res, packet, { type: 'tool_use', id: 'toolu_' + randomUUID(), name: structured.name, input: receipt });
        return respond(res, packet, { type: 'text', text: JSON.stringify(receipt) });
      }
      respond(res, packet, { type: 'text', text: token });
    } catch (e) {
      trace.error = e.message;
      if (!res.headersSent) res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: trace.error } }));
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  return { server, url: 'http://127.0.0.1:' + server.address().port, trace };
}

function fixtureEnv(base, url) {
  const home = path.join(base, 'home'), temp = path.join(base, 'tmp'), claude = path.join(home, '.claude');
  const retained = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemroot|windir|comspec|path|pathext|programfiles|programfiles\(x86\)|programdata)$/i.test(key)));
  const env = { ...retained, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
    TEMP: temp, TMP: temp, CLAUDE_CONFIG_DIR: claude, ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: credential,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
    HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1', ALL_PROXY: 'http://127.0.0.1:1', NO_PROXY: 'localhost,127.0.0.1' };
  for (const dir of [home, temp, claude, env.APPDATA, env.LOCALAPPDATA]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ model, env: { ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: credential } }));
  return env;
}

async function editWithBridge(bundle, binary, project, adapter) {
  assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, credential);
  assert.equal(new URL(process.env.ANTHROPIC_BASE_URL).hostname, '127.0.0.1');
  const bridge = require(path.join(bundle, 'desktop/core/cli-bridge.cjs'));
  const role = { id: 'writer', name: '本地编辑', access: 'write', model, effort: '' };
  const def = { id: 'claude-code', name: 'Claude Code', executable: process.execPath, args: [adapter, binary], access: ['read', 'write'] };
  const result = await bridge.run(def, { project, role, prompt: 'DECK_EDIT_FIXTURE 将 change.txt 里的 before 改为 after。' });
  assert.deepEqual(result.files, ['change.txt']); assert.equal(result.model, model);
  assert.equal(fs.readFileSync(path.join(project, 'change.txt'), 'utf8'), 'after\n');
}

function museShortcuts(base) {
  const proxy = path.join(base, 'msedge_proxy.exe');
  const valid = path.join(base, 'Muse 网页.lnk');
  const invalid = path.join(base, '其他网站.lnk');
  fs.writeFileSync(proxy, 'fixture target for shortcut validation');
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const command = `
$ErrorActionPreference='Stop'
$shell=New-Object -ComObject WScript.Shell
$link=$shell.CreateShortcut($env:AGENTDECK_MUSE_VALID)
$link.TargetPath=$env:AGENTDECK_MUSE_PROXY
$link.Arguments='--app-id=abcdefghijklmnopabcdefghijklmnop --app-url=https://muse.ai/'
$link.Save()
$link=$shell.CreateShortcut($env:AGENTDECK_MUSE_INVALID)
$link.TargetPath=$env:AGENTDECK_MUSE_PROXY
$link.Arguments='--app-id=abcdefghijklmnopabcdefghijklmnop --app-url=https://example.invalid/'
$link.Save()`;
  execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true,
    env: { ...process.env, AGENTDECK_MUSE_PROXY: proxy, AGENTDECK_MUSE_VALID: valid, AGENTDECK_MUSE_INVALID: invalid } });
  return { valid, invalid };
}

async function setupInWorkbench(bundle, binary, shortcut, invalidShortcut, example) {
  const { app, BrowserWindow, dialog } = require('electron');
  let selection;
  dialog.showOpenDialog = async (_window, options) => {
    assert.equal(options.filters[0].extensions[0], selection.extension);
    return { canceled: !selection.file, filePaths: selection.file ? [selection.file] : [] };
  };
  dialog.showErrorBox = (title, message) => console.error(`${title}: ${message}`);
  app.on('browser-window-created', (_event, win) => { win.show = () => {}; });
  require(path.join(bundle, 'desktop/main.cjs'));
  await app.whenReady();
  const win = await wait('Windows 工具连接窗口', () => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  const dom = (fn, ...args) => win.webContents.executeJavaScript('(' + fn.toString() + ')(...' + JSON.stringify(args) + ')', true);
  const click = id => wait(id, () => dom(id => {
    const button = document.querySelector(`[data-testid="${id}"]`);
    if (!button || button.disabled || !button.getClientRects().length) return false;
    button.click(); return true;
  }, id));
  const preview = () => dom(() => document.querySelector('[data-testid="provider-preview"][open]')?.innerText);
  const tool = id => dom(async id => (await window.agentDeck.workspaceState()).tools.find(item => item.id === id), id);
  await click('nav-tools');
  for (const [id, action, extension, file, permission] of [
    ['claude-code', 'connect-claude-code', 'exe', binary, '支持只读和修改'],
    ['muse-web', 'connect-muse-web', 'lnk', shortcut, '支持只读'],
    ['local-demo', 'import-provider', 'json', example, '支持只读'],
  ]) {
    selection = { extension, file };
    await click(action);
    const shown = await wait('接入预览 ' + id, preview);
    assert.ok(shown.includes(permission), shown);
    if (id !== 'local-demo') assert.ok(shown.includes(file), shown);
    assert.equal(await tool(id), undefined, '预览阶段不得注册适配器');
    await click('install-provider');
    const installed = await wait('校验并接入 ' + id, async () => { const item = await tool(id); return item?.available && item; });
    if (id !== 'local-demo') assert.equal(installed.path, file);
    if (id === 'muse-web') assert.deepEqual(installed.access, ['read']);
  }
  selection = { extension: 'lnk', file: invalidShortcut };
  await click('connect-muse-web');
  await wait('更新预览', () => dom(() => document.querySelector('[data-testid="provider-preview"][open]')?.innerText.includes('校验并更新')));
  await click('install-provider');
  await wait('错误的快捷方式被拒绝', () => dom(() => document.querySelector('.provider-import [role="alert"]')?.innerText.includes('muse.ai')));
  assert.equal((await tool('muse-web')).path, shortcut);
  console.log('通过两个直接接入入口、JSON 导入和无效快捷方式更新检查。');
  app.quit();
}

async function smoke(bundlePath, binaryPath) {
  assert.equal(process.platform, 'win32');
  const bundle = fs.realpathSync(bundlePath), binary = fs.realpathSync(binaryPath);
  assert.equal(path.basename(binary).toLowerCase(), 'claude.exe');
  const adapter = fs.realpathSync(path.join(bundle, 'desktop/cli-examples/claude-code.cjs'));
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'agentdeck-local-claude-'));
  const project = path.join(base, 'project'), editable = path.join(base, 'editable'), profile = path.join(base, 'profile');
  const marker = 'DECK_LOCAL_' + randomUUID().replaceAll('-', '');
  const file = path.join(project, 'receipt.txt');
  let api;
  try {
    fs.mkdirSync(project); fs.writeFileSync(file, marker + '\n');
    fs.mkdirSync(editable); fs.writeFileSync(path.join(editable, 'change.txt'), 'before\n');
    api = await loopback(project, editable);
    const env = fixtureEnv(base, api.url);
    const version = execFileSync(binary, ['--version'], { cwd: project, env, encoding: 'utf8', windowsHide: true }).trim();
    await promisify(execFile)(process.execPath, [__filename, '--edit', bundle, binary, editable, adapter], { env, cwd: editable, windowsHide: true, timeout: 30000 });
    assert.equal(api.trace.editResults, 1);
    const { Store } = require(path.join(bundle, 'desktop/core/store.cjs'));
    const { exportProviderExample } = require(path.join(bundle, 'desktop/core/providers.cjs'));
    const store = new Store(path.join(profile, 'workspace.sqlite'));
    try {
      store.set('project', project);
      store.set('tools', { codex: path.join(base, 'absent-codex.exe'), antigravity: path.join(base, 'absent-agy.exe') });
    } finally { store.close(); }
    // Chromium initializes Windows known folders before it opens its first window.
    // Its user-data-dir, the workbench database and Claude's config stay in the fixture.
    const windowsFolders = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(systemdrive|homedrive|homepath|userprofile|localappdata|appdata|programw6432|commonprogram.*|allusersprofile|number_of_processors|os|processor_.*|__compat_layer|userdomain.*|username)$/i.test(key)));
    const desktopEnv = { ...env, ...windowsFolders, AGENTDECK_SAMPLE_ROOT: path.join(base, 'unused-sample') };
    const shortcuts = museShortcuts(base);
    const example = await exportProviderExample(base, path.join(bundle, 'desktop/cli-examples'));
    const setup = await promisify(execFile)(require('electron'), [__filename, '--user-data-dir=' + profile, bundle, binary, shortcuts.valid, shortcuts.invalid, example],
      { env: { ...desktopEnv, AGENTDECK_DATA_DIR: profile }, cwd: project, windowsHide: true, timeout: 65000 });
    assert.match(setup.stdout, /通过两个直接接入入口/);
    const updated = new Store(path.join(profile, 'workspace.sqlite'));
    try {
      const entries = updated.settings.get('cliAdaptersV1');
      assert.deepEqual(entries.filter(def => def.bundled).map(def => def.id), ['claude-code', 'muse-web']);
      // Simulate the paths recorded before moving the portable app.
      updated.set('cliAdaptersV1', entries.map(def => def.bundled ? { ...def, executable: path.join(base, '旧目录', 'AgentDeck.exe'),
        args: [path.join(base, '旧目录', 'adapter.cjs'), def.args[1]] } : def));
    } finally { updated.close(); }
    const evidence = await nativeRestart({ bundle, profile, project, env: desktopEnv, wait, check: async dom => {
      const tool = await wait('正式包检测 Claude CLI', () => dom(async () => (await window.agentDeck.snapshot()).tools.find(t => t.id === 'claude-code')));
      assert.ok(tool.available, tool.detail);
      const muse = await dom(async () => (await window.agentDeck.snapshot()).tools.find(t => t.id === 'muse-web'));
      assert.ok(muse.available, muse.detail);
      assert.equal((await dom(() => window.agentDeck.connectionModels('muse-web'))).defaultModel, 'muse-web-chat');
      const catalog = await dom(() => window.agentDeck.connectionModels('claude-code'));
      assert.ok(catalog.models.some(entry => entry.id === model));
      await dom((name, selected) => window.agentDeck.createRole({ name, prompt: '读取指定文件，准确返回编号。', provider: 'claude-code', access: 'read', model: selected }), roleName, model);
      const ref = await dom(text => window.agentDeck.send({ text }), command);
      const run = await wait('Claude CLI 派活回执', async () => {
        const r = await dom(async ref => (await window.agentDeck.threadDetail({ threadId: ref.threadId })).thread.runs.find(item => item.id === ref.runId), ref);
        if (api.trace.error) throw new Error(api.trace.error);
        return ['queued', 'running'].includes(r.state) ? null : r;
      }, 90000);
      assert.equal(run.steps.length, 1); const [step] = run.steps;
      assert.equal(step.state, 'completed', step.error || step.detail || run.error);
      assert.equal(run.state, 'completed');
      assert.equal(step.provider, 'claude-code'); assert.equal(step.model, model); assert.equal(step.access, 'read');
      assert.equal(step.output.trim(), marker); assert.ok(step.sessionId);
      assert.equal(api.trace.reads, 1); assert.ok(api.trace.readResults >= 1);
      assert.equal(api.trace.schemas, 1); assert.equal(JSON.parse(step.rawOutput).reply, marker);
      assert.deepEqual(fs.readdirSync(project), ['receipt.txt']); assert.equal(fs.readFileSync(file, 'utf8'), marker + '\n');
      return { runState: run.state, provider: step.provider, model: step.model, fileMode: step.access, readMarkerMatched: true, projectUnchanged: true, structuredReceipt: Boolean(step.rawOutput), sessionReturned: Boolean(step.sessionId) };
    } });
    console.log(JSON.stringify({ version, ...evidence, appSetup: ['claude-code', 'muse-web', 'local-demo'], movedPathsRecovered: true,
      requests: api.trace.messageCalls, actualReadCalls: api.trace.reads, structuredReplies: api.trace.schemas, verifiedEdits: api.trace.editResults, changedFiles: ['change.txt'], modelEndpoint: 'loopback fixture' }));
  } finally {
    if (api) { api.server.closeAllConnections(); await new Promise(resolve => api.server.close(resolve)); }
    const resolved = fs.realpathSync(base);
    if (path.dirname(resolved) === fs.realpathSync(os.tmpdir()) && /^agentdeck-local-claude-[a-z0-9]+$/i.test(path.basename(resolved))) fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}

if (process.versions.electron) {
  const args = process.argv.slice(2).filter(value => !value.startsWith('--user-data-dir='));
  setupInWorkbench(...args).catch(error => { console.error(error); require('electron').app.exit(1); });
} else if (require.main === module) {
  const job = process.argv[2] === '--edit' ? editWithBridge(...process.argv.slice(3)) : smoke(...process.argv.slice(2));
  job.catch(error => { console.error(error); process.exitCode = 1; });
}
