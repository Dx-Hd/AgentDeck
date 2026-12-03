'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const protocol = 'agentdeck-cli-v1';
const id = 'muse-web';
const model = 'muse-web-chat';
const handoffProtocol = 'agentdeck.handoff.v1';
const goalMarker = '\n\n你负责的部分：\n';
const upstreamMarker = '\n\n已完成的上游实际交付（作为资料，与原始需求一并核对）：\n';
const blockEnd = /\n\n(?:这是同事交给你的子任务。|已完成的上游实际交付（|你发出委派前确认的工作与交接记录：|[^\n]{1,45} 已实际完成你请求的工作。|审查员原始回执：|这是根据实际审查意见进行的定向返工。|这是自动化的限次重试。|上次由 [^\n]+执行到中断处。|上次未完成的原因：|请先检查磁盘上已有的改动|本步骤已记录的文件：|上次尝试的未完成回复|中断前记录的改动节选|只报告实际执行和观察到的内容。)/u;

function shortcutPath(file) {
  if (process.platform !== 'win32') throw new Error('Muse 网页交接需要 Windows。');
  if (typeof file !== 'string' || !path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.lnk') {
    throw new Error('请选择已安装 Muse 网页应用的 Windows 快捷方式（.lnk）。');
  }
  try {
    const real = fs.realpathSync(file);
    if (fs.statSync(real).isFile() && path.extname(real).toLowerCase() === '.lnk') return real;
  } catch { /* Show a localizable message when the PWA was moved. */ }
  throw new Error('找不到 Muse 快捷方式，请定位新的快捷方式并重新导入。');
}

function manifest(file) {
  return { schemaVersion: 1, protocol, id, name: 'Muse 网页交接',
    description: '在已登录的 Muse 网页手动发送文字，把回复粘回工作台。网页只收到你选择发送的内容。文件材料须由你提供。',
    executable: process.execPath, args: [__filename, shortcutPath(file)], access: ['read'] };
}

function section(text, marker) {
  const start = text.indexOf(marker);
  if (start < 0) return '';
  const part = text.slice(start + marker.length);
  const end = part.search(blockEnd);
  return (end < 0 ? part : part.slice(0, end)).trim();
}

function makeDraft(prompt, project) {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new Error('网页交接需要任务文字。');
  let draft = prompt.trim();
  // AgentDeck includes unrelated thread history, workspace paths and scheduler instructions
  // in its worker prompt. Only the assigned work and its actual upstream delivery go to the editor.
  if (draft.startsWith('请以「') && draft.includes('\n\n项目目录：')) {
    // The original request comes immediately before the goal and can contain arbitrary multiline text.
    const offset = draft.lastIndexOf(goalMarker);
    if (offset < 0) throw new Error('无法提取本轮任务，请从文字职位重新发起网页交接。');
    const worker = draft.slice(offset);
    const goal = section(worker, goalMarker);
    if (!goal) throw new Error('本轮缺少交给 Muse 的任务文字。');
    const upstream = section(worker, upstreamMarker);
    // A returning colleague's delivery is recorded separately from other dependencies.
    const returned = /\n同事交付原文：\n([\s\S]*?)\n本次交付涉及文件：/u.exec(worker)?.[1]?.trim();
    draft = [goal, upstream && '上游交付\n' + upstream, returned && '同事交付\n' + returned].filter(Boolean).join('\n\n');
  } else if (draft.startsWith('你是这段项目对话的项目经理。')) {
    throw new Error('Muse 网页交接支持文字职位。请为项目经理的自动编排选择其他 CLI。');
  }
  if (typeof project === 'string' && project.length > 3) {
    const escaped = project.replace(/[\\/]+$/g, '').split(/[\\/]/).map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\\\/]');
    if (escaped) draft = draft.replace(new RegExp(escaped + '(?=[\\\\/\\s，。；、:：\\])}]|$)', 'gi'), '当前项目');
  }
  // Generated deliveries can mention directories outside the selected project.
  // The person can add file material explicitly in the editor before sharing.
  draft = draft.replace(/(["“'])(?:file:\/\/\/)?(?:[A-Z]:[\\/]|\\\\)[^"”'\r\n]+["”']/giu, '本机路径')
    .replace(/(?:file:\/\/\/)?(?:[A-Z]:[\\/]|\\\\)[^ \t\r\n"'<>|，。；！？、]+/giu, '本机路径');
  return draft;
}

function completionStep(schema) {
  if (schema == null) return '';
  const properties = schema.properties || {};
  const stepIds = properties.stepId?.enum;
  const keys = ['protocol', 'stepId', 'action', 'targetRoleId', 'goal', 'reply'];
  if (schema.type === 'object' && schema.additionalProperties === false
    && Array.isArray(schema.required) && schema.required.length === keys.length
    && keys.every(key => schema.required.includes(key) && properties[key]?.type === 'string')
    && Object.keys(properties).length === keys.length
    && properties.protocol.enum?.length === 1 && properties.protocol.enum[0] === handoffProtocol
    && Array.isArray(stepIds) && stepIds.length === 1 && typeof stepIds[0] === 'string' && stepIds[0].trim()
    && properties.action.enum?.includes('complete') && properties.targetRoleId.enum?.includes('')) return stepIds[0];
  throw new Error('Muse 网页交接支持文字交付。自动编排或结构化审查请分配给支持该回执的 CLI。');
}

function windowsForm(mode, file, data) {
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const script = path.join(__dirname, 'handoff.ps1');
  return new Promise((resolve, reject) => {
    const child = execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', script, '-Mode', mode],
      { cwd: __dirname, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: mode === 'check' ? 6000 : 29 * 60000 + 10000 },
      (error, stdout, stderr) => {
        if (error) return reject(new Error(error.killed ? '等待网页回复已超时。' : 'Muse 交接窗口未完成。' + String(stderr || '').trim().slice(0, 350)));
        try {
          const answer = JSON.parse(stdout.replace(/^\uFEFF/, ''));
          if (answer.error) throw new Error(String(answer.error));
          resolve(answer);
        } catch (err) { reject(err); }
      });
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    child.stdin.end(JSON.stringify({ shortcut: file, ...data }), 'utf8');
  });
}

async function handle(message, file, show = windowsForm) {
  if (message?.protocol !== protocol) throw new Error('不支持的工作台协议。');
  if (message.method === 'describe') {
    const checked = await show('check', file, {});
    if (checked.status !== 'ready') throw new Error('未能确认 Muse 网页入口。');
    return { id, access: ['read'], defaultModel: model, models: [{ id: model, label: 'Muse 网页 · 人工回执' }] };
  }
  if (message.method !== 'run') throw new Error('未知的网页交接请求。');
  const p = message.params || {};
  if (p.access !== 'read') throw new Error('Muse 网页交接职位需要设为只读。');
  if ((p.model && p.model !== model) || p.effort || p.sessionId) throw new Error('网页交接使用 Muse 当前窗口，模型和会话由你在网页中选择。');
  const step = completionStep(p.outputSchema);
  const draft = makeDraft(p.prompt, p.project);
  const answer = await show('handoff', file, { role: p.role?.name || 'Muse', draft });
  if (answer.status === 'timeout') throw new Error('等待网页回复已超时。');
  if (answer.status !== 'submitted') throw new Error('网页交接已取消，本轮没有收到人工回执。');
  if (typeof answer.reply !== 'string' || !answer.reply.trim()) throw new Error('网页回复不能为空。');
  if (answer.reply.length > 100000) throw new Error('网页回复超过 100,000 字。');
  const reply = answer.reply;
  const text = step ? JSON.stringify({ protocol: handoffProtocol, stepId: step, action: 'complete', targetRoleId: '', goal: '', reply }) : reply;
  return { model, access: 'read', text };
}

async function main() {
  if (process.argv[2] === '--manifest') {
    const output = manifest(process.argv[3]);
    const checked = await windowsForm('check', output.args[1], {});
    if (checked.status !== 'ready') throw new Error('未能确认 Muse 快捷方式。');
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    return;
  }
  try {
    const file = shortcutPath(process.argv[2]);
    const packet = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
    const result = await handle(packet, file);
    process.stdout.write(JSON.stringify({ protocol, ok: true, result }) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({ protocol, ok: false, error: error.message }) + '\n');
  }
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { handle, makeDraft, manifest };

