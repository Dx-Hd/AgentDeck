'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../core/store.cjs');
const { Engine } = require('../core/engine.cjs');
const { FreeChat } = require('../core/free-chat.cjs');
const {
  createSkillRegistry,
  parseSkillMarkdown,
  MAX_PROMPT_CHARS,
} = require('../core/skills.cjs');

async function makeTempDir(prefix = 'agentdeck-m3-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix));
}

async function writeSkill(root, folder, content) {
  const dir = path.join(root, folder);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, 'SKILL.md'), content, 'utf8');
  return dir;
}

test('parseSkillMarkdown parses frontmatter, multiline folded/literal blocks, BOM+CRLF, and fallback', () => {
  const folded = '\uFEFF---\r\nname: "API Review"\r\ndescription: >\r\n  检查 REST 接口\r\n  与错误码规范\r\n---\r\n\r\n# 标题\r\n正文第一行\r\n';
  const r1 = parseSkillMarkdown(folded, 'api-review-dir');
  assert.equal(r1.name, 'API Review');
  assert.equal(r1.id, 'api-review');
  assert.equal(r1.description, '检查 REST 接口 与错误码规范');
  assert.equal(r1.body, '# 标题\n正文第一行');

  const literal = '---\nname: sql-audit\ndescription: |\n  第一行\n  第二行\n---\n检查索引';
  const r2 = parseSkillMarkdown(literal, 'fallback');
  assert.equal(r2.id, 'sql-audit');
  assert.equal(r2.description, '第一行 第二行');
  assert.equal(r2.body, '检查索引');

  const plain = '# 忽略标题\n\n这是没有 frontmatter 的技能简介。\n第二行细节。';
  const r3 = parseSkillMarkdown(plain, 'plain-skill');
  assert.equal(r3.id, 'plain-skill');
  assert.equal(r3.name, 'plain-skill');
  assert.equal(r3.description, '这是没有 frontmatter 的技能简介。');
});

test('multi-source discovery respects priority override, source toggles, and shadows', async () => {
  const root = await makeTempDir();
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const projectDir = path.join(root, 'project');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(homeDir, { recursive: true });
  await fsp.mkdir(projectDir, { recursive: true });

  const store = new Store(path.join(dataDir, 'workspace.sqlite'));
  try {
    await writeSkill(path.join(projectDir, '.agents', 'skills'), 'shared-skill', '---\nname: shared-skill\ndescription: from project\n---\nPROJECT_BODY');
    await writeSkill(path.join(dataDir, 'skills'), 'shared-skill', '---\nname: shared-skill\ndescription: from workbench\n---\nWORKBENCH_BODY');
    await writeSkill(path.join(homeDir, '.agents', 'skills'), 'shared-skill', '---\nname: shared-skill\ndescription: from agents\n---\nAGENTS_BODY');
    await writeSkill(path.join(homeDir, '.codex', 'skills'), 'codex-only', '---\nname: codex-only\ndescription: codex helper\n---\nCODEX_BODY');
    await writeSkill(path.join(homeDir, '.gemini', 'config', 'skills'), 'gemini-only', '---\nname: gemini-only\ndescription: gemini helper\n---\nGEMINI_BODY');

    const registry = createSkillRegistry(store, dataDir, { homeDir });
    const first = registry.list(projectDir);
    const shared = first.skills.find(s => s.id === 'shared-skill');
    assert.ok(shared);
    assert.equal(shared.source, 'project');
    assert.equal(shared.description, 'from project');
    assert.deepEqual(shared.shadowedSources, ['workbench', 'agents']);
    assert.ok(first.skills.some(s => s.id === 'codex-only'));
    assert.ok(first.skills.some(s => s.id === 'gemini-only'));

    const afterToggle = registry.saveConfig({ sources: { codex: false } }, projectDir);
    assert.equal(afterToggle.skills.some(s => s.id === 'codex-only'), false);
    assert.equal(afterToggle.skills.some(s => s.id === 'gemini-only'), true);

    const wbBody = registry.readBody('shared-skill', '');
    assert.equal(wbBody.source, 'workbench');
    assert.match(wbBody.body, /WORKBENCH_BODY/);
  } finally {
    store.close();
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('security boundaries reject symlink/junction dirs, symlink SKILL.md, oversized files, and non-workbench delete', async () => {
  const root = await makeTempDir();
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const outside = path.join(root, 'outside');
  await fsp.mkdir(path.join(dataDir, 'skills'), { recursive: true });
  await fsp.mkdir(homeDir, { recursive: true });
  await writeSkill(outside, 'secret-skill', '---\nname: secret-skill\ndescription: outside\n---\nLEAK');
  await writeSkill(path.join(homeDir, '.agents', 'skills'), 'ext-skill', '---\nname: ext-skill\ndescription: external\n---\nEXT');

  const store = new Store(path.join(dataDir, 'workspace.sqlite'));
  try {
    const linkDir = path.join(dataDir, 'skills', 'junction-skill');
    fs.symlinkSync(path.join(outside, 'secret-skill'), linkDir, process.platform === 'win32' ? 'junction' : 'dir');

    const bigBody = 'A'.repeat(45000);
    await writeSkill(path.join(dataDir, 'skills'), 'huge-skill', `---\nname: huge-skill\ndescription: huge\n---\n${bigBody}`);

    // Best-effort file symlink check (may require privilege on some Windows hosts).
    const fileLinkDir = path.join(dataDir, 'skills', 'file-link-skill');
    await fsp.mkdir(fileLinkDir, { recursive: true });
    let fileSymlinkCreated = false;
    try {
      fs.symlinkSync(path.join(outside, 'secret-skill', 'SKILL.md'), path.join(fileLinkDir, 'SKILL.md'), 'file');
      fileSymlinkCreated = true;
    } catch {
      // Skip file symlink assertion when OS denies creating file symlinks.
    }

    const registry = createSkillRegistry(store, dataDir, { homeDir });
    const list = registry.list('');
    assert.equal(list.skills.some(s => s.id === 'secret-skill'), false);
    assert.equal(list.skills.some(s => s.id === 'junction-skill'), false);
    if (fileSymlinkCreated) {
      assert.equal(list.skills.some(s => s.id === 'file-link-skill'), false);
    }

    const huge = list.skills.find(s => s.id === 'huge-skill');
    assert.ok(huge);
    assert.equal(huge.truncated, true);

    assert.throws(() => registry.removeWorkbenchSkill('ext-skill'), /只能删除工作台自身创建的技能/);
    assert.throws(() => registry.createWorkbenchSkill({ name: '..', description: 'x', body: 'y' }), /目录名/);
  } finally {
    store.close();
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('createWorkbenchSkill writes atomically and removeWorkbenchSkill cleans up config', async () => {
  const root = await makeTempDir();
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(homeDir, { recursive: true });

  const store = new Store(path.join(dataDir, 'workspace.sqlite'));
  try {
    const registry = createSkillRegistry(store, dataDir, { homeDir });
    const created = registry.createWorkbenchSkill({
      name: 'PR Checklist',
      description: '提交 PR 前检查测试与边界条件',
      body: '1. 运行单测\n2. 核对 diff',
    });
    const skill = created.skills.find(s => s.id === 'pr-checklist');
    assert.ok(skill);
    assert.equal(skill.source, 'workbench');
    assert.equal(skill.removable, true);

    assert.throws(() => registry.createWorkbenchSkill({
      name: 'PR Checklist',
      description: 'dup',
      body: 'dup',
    }), /已存在同名/);

    registry.saveConfig({
      disabledIds: ['pr-checklist'],
      roleBindings: { 'pr-checklist': ['reviewer'] },
    });
    const afterRemove = registry.removeWorkbenchSkill('pr-checklist');
    assert.equal(afterRemove.skills.some(s => s.id === 'pr-checklist'), false);
    assert.deepEqual(afterRemove.config.disabledIds, []);
    assert.deepEqual(afterRemove.config.roleBindings, {});
  } finally {
    store.close();
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('two-tier prompt assembly handles explicit IDs, /skill mentions, role bindings, autoMatch, budgets, and off switch', async () => {
  const root = await makeTempDir();
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(homeDir, { recursive: true });

  const store = new Store(path.join(dataDir, 'workspace.sqlite'));
  try {
    const registry = createSkillRegistry(store, dataDir, { homeDir });
    registry.createWorkbenchSkill({
      name: 'sec-audit',
      description: '安全漏洞与权限注入审计检查清单',
      body: 'SEC_AUDIT_BODY ' + 'x'.repeat(200),
    });
    registry.createWorkbenchSkill({
      name: 'ui-polish',
      description: '前端排版对比度与响应式间距打磨',
      body: 'UI_POLISH_BODY ' + 'y'.repeat(200),
    });
    for (let i = 1; i <= 18; i++) {
      registry.createWorkbenchSkill({
        name: `extra-${i}`,
        description: `补充规则 ${i} 用于验证紧凑目录数量与字符预算`,
        body: `EXTRA_BODY_${i}`,
      });
    }
    registry.saveConfig({ roleBindings: { 'sec-audit': ['reviewer'] } });

    const devPrompt = registry.promptForTeam({
      roleId: 'developer',
      prompt: '请帮我调整 /sec-audit 和 /ui-polish',
    });
    assert.doesNotMatch(devPrompt, /SEC_AUDIT_BODY/);
    assert.match(devPrompt, /UI_POLISH_BODY/);
    assert.ok(devPrompt.length <= MAX_PROMPT_CHARS);

    const reviewerPrompt = registry.promptForTeam({
      roleId: 'reviewer',
      prompt: '审查这个模块',
      explicitIds: ['sec-audit'],
    });
    assert.match(reviewerPrompt, /SEC_AUDIT_BODY/);

    const autoMatched = registry.promptForFree({
      prompt: '帮我检查一下登录接口的安全漏洞与权限注入风险',
    });
    assert.match(autoMatched, /自动匹配技能：sec-audit/);
    assert.match(autoMatched, /可用技能目录/);

    const catalogLines = autoMatched.split('\n').filter(line => line.startsWith('- /'));
    assert.ok(catalogLines.length <= 15);

    registry.saveConfig({ applyToFreeChat: false });
    assert.equal(registry.promptForFree({ prompt: 'test', explicitIds: ['sec-audit'] }), '');

    registry.saveConfig({ applyToFreeChat: true, enabled: false });
    assert.equal(registry.promptForTeam({ roleId: 'reviewer', prompt: '/sec-audit' }), '');
  } finally {
    store.close();
    await fsp.rm(root, { recursive: true, force: true });
  }
});

test('Engine and FreeChat inject SKILL.md prompt end-to-end', async () => {
  const root = await makeTempDir();
  const dataDir = path.join(root, 'data');
  const homeDir = path.join(root, 'home');
  const projectDir = path.join(root, 'project');
  await fsp.mkdir(dataDir, { recursive: true });
  await fsp.mkdir(homeDir, { recursive: true });
  await fsp.mkdir(projectDir, { recursive: true });

  const store = new Store(path.join(dataDir, 'workspace.sqlite'));
  let engine;
  try {
    const registry = createSkillRegistry(store, dataDir, { homeDir });
    registry.createWorkbenchSkill({
      name: 'release-check',
      description: '发布前构建、类型检查与变更说明核对',
      body: 'RELEASE_CHECK_MARKER',
    });

    const captured = [];
    const adapters = {
      listModels: async ({ provider }) => ({
        provider,
        defaultModel: 'm1',
        models: [{ id: 'm1', label: 'Model 1', efforts: [] }],
      }),
      runStep: async ({ role, prompt }) => {
        captured.push({ roleId: role.id, prompt });
        if (role.id === 'manager') {
          return { text: JSON.stringify({ reply: 'ok', tasks: [{ key: 's1', role: 'developer', goal: 'done', after: [] }] }), files: [], sessionId: '' };
        }
        return { text: 'COMPLETED_REPLY', files: [], sessionId: '' };
      },
    };

    const tools = [{ id: 'codex', name: 'Codex', available: true, path: 'codex.exe', access: ['read', 'write'] }];
    adapters.probeTools = async () => tools;
    adapters.hasProvider = id => id === 'codex';
    engine = new Engine(store, adapters, () => {}, null, null);
    engine.tools = tools;
    engine.skills = registry;
    store.set('project', projectDir);
    store.set('selectedProjects', [projectDir]);
    const baseRoles = store.roles.map(r => ({ ...r, provider: 'codex', model: 'm1', effort: '' }));
    store.set('roles', baseRoles);
    if (typeof store.reloadRoles === 'function') store.reloadRoles();
    else store.roles = baseRoles;

    const sent = await engine.send({ text: '帮我准备发布版本', skillIds: ['release-check'] });
    const deadline = Date.now() + 5000;
    let runState = 'queued';
    while (Date.now() < deadline) {
      const thread = store.threads.get(sent.threadId);
      const run = thread?.runs?.find(r => r.id === sent.runId);
      runState = run?.state || 'missing';
      if (['completed', 'failed', 'cancelled', 'interrupted'].includes(runState)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const managerCall = captured.find(c => c.roleId === 'manager');
    const devCall = captured.find(c => c.roleId === 'developer');
    assert.equal(runState, 'completed', `run ended with ${runState}; captured=${JSON.stringify(captured.map(c => c.roleId))}`);
    assert.ok(managerCall && managerCall.prompt.includes('RELEASE_CHECK_MARKER'), 'expected manager prompt to include skill');
    assert.ok(devCall && devCall.prompt.includes('RELEASE_CHECK_MARKER'), 'expected developer prompt to include skill');

    captured.length = 0;
    const free = new FreeChat(engine, { chatAccounts: async () => [] }, null, dataDir, null, registry);
    const { ticket } = await free.options({ provider: 'codex' });
    const chat = free.start({
      ticket,
      text: '整理发布清单',
      model: 'm1',
      project: projectDir,
      access: 'read',
      skillIds: ['release-check'],
    });
    await free.jobs.get(chat.id)?.done;
    const freeCall = captured.find(c => c.roleId === 'free-chat');
    assert.ok(freeCall && freeCall.prompt.includes('RELEASE_CHECK_MARKER'));
    const saved = free.read(chat.id);
    assert.deepEqual(saved.messages[0].skillIds, ['release-check']);
  } finally {
    await engine?.stop?.();
    store.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});
