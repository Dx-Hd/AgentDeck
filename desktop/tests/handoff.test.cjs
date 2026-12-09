'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { Store } = require('../core/store.cjs');
const { Engine } = require('../core/engine.cjs');
const { reviewOnly, noDelegation } = require('../core/planning.cjs');
const { ensureSample } = require('../core/workspace.cjs');
const { request: shopRequest, shopCase } = require('./fixtures/dispatch-access-shop.cjs');
const H = require('../core/handoff.cjs');

async function fixture(t, runStep) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-handoff-'));
  const db = path.join(dir, 'state.sqlite');
  const store = new Store(db), engine = new Engine(store, { runStep });
  await engine.setProject(dir);
  t.after(async () => { await engine.stop(); store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { dir, db, store, engine };
}

function receipt(call, action, reply, targetRoleId = '', goal = '') {
  const props = call.schema.properties;
  return { text: JSON.stringify({ protocol: props.protocol.enum[0], stepId: props.stepId.enum[0], action, targetRoleId, goal, reply }), sessionId: 'cli-' + call.role.id };
}

async function waitFor(predicate) {
  const deadline = Date.now() + 8000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('等待测试调度器超时');
    await delay(10);
  }
}

const done = run => !['queued', 'running'].includes(run.state);

test('a custom worker calls a colleague from its snapshot, resumes with exact text and files, and retries only the reviewer', async t => {
  let editor, designer, writes = 0, reviews = 0, designCalls = 0, returns = 0;
  const design = '文案原文\n' + '段落不应截断'.repeat(2600) + '\n结尾凭证-419';
  const { engine, dir, db } = await fixture(t, async call => {
    if (call.role.id === designer.id) {
      designCalls++;
      await fs.writeFile(path.join(call.project, 'copy.txt'), design);
      return receipt(call, 'complete', design);
    }
    if (call.role.id === 'reviewer') {
      assert.equal(call.role.access, 'read');
      assert.equal(await fs.readFile(path.join(call.project, 'page.txt'), 'utf8'), design);
      if (++reviews === 1) throw new Error('temporary review disconnect');
      return { text: JSON.stringify({ verdict: 'pass', summary: '核验通过', checks: ['page.txt 内容一致'] }) };
    }
    assert.equal(call.role.id, editor.id);
    if (call.role.access === 'read') {
      assert.equal(call.sessionId, undefined);
      returns++;
      assert.ok(call.prompt.includes('核验通过')); assert.ok(call.prompt.includes('page.txt'));
      return { text: '最终交付已通过独立核验。' };
    }
    if (!call.sessionId) {
      engine.setRoleEnabled(designer.id, false);
      return receipt(call, 'delegate', '需要同事交付原稿', designer.id, '在 copy.txt 提供可直接使用的原稿');
    }
    assert.equal(call.sessionId, 'cli-' + editor.id);
    assert.equal(call.role.access, 'write');
    assert.ok(call.prompt.includes(design)); assert.ok(call.prompt.includes('copy.txt'));
    writes++; await fs.writeFile(path.join(call.project, 'page.txt'), design);
    return receipt(call, 'review', '已完成写入 page.txt', 'reviewer', '请核对已写文件');
  });
  editor = engine.createRole({ name: '前端工程师', access: 'write', prompt: '维护页面' });
  designer = engine.createRole({ name: '点子王', provider: 'antigravity', access: 'write', prompt: '交付文案' });
  const ids = await engine.send({ text: '@前端工程师 请协商文案并写入页面，最后请审查员只读验收。' });
  const { run } = engine.resolve(ids);
  await waitFor(() => done(run)); assert.equal(run.state, 'failed');
  const [source, child, work, review, final] = run.steps;
  assert.equal(source.handoff.childStepId, child.id); assert.equal(child.parentStepId, source.id);
  assert.equal(work.returnFromStepId, child.id); assert.equal(work.resumeFromStepId, source.id);
  assert.equal(work.handoff.kind, 'review'); assert.equal(final.access, 'read');
  assert.equal(run.roles.find(role => role.id === designer.id).enabled, true);
  assert.equal(await fs.readFile(path.join(dir, 'page.txt'), 'utf8'), design);
  engine.retry({ ...ids, stepId: review.id });
  await waitFor(() => done(run)); assert.equal(run.state, 'completed', run.error);
  assert.deepEqual([designCalls, writes, reviews, returns], [1, 1, 2, 1]);
  assert.equal(review.verdict, 'pass'); assert.deepEqual(final.dependsOn, [review.id]);
  const saved = new Store(db);
  try { assert.deepEqual(saved.threads.get(ids.threadId).runs[0].steps.map(s => s.id), run.steps.map(s => s.id)); }
  finally { saved.close(); }
});

test('delegated rejection schedules one targeted repair and re-review before releasing the original worker', async t => {
  let writes = 0, checks = 0;
  const { engine } = await fixture(t, async call => {
    if (call.role.id === 'reviewer') {
      const ok = ++checks === 2;
      return { text: JSON.stringify({ verdict: ok ? 'pass' : 'fail', summary: ok ? '版本乙已通过' : '改用版本乙', checks: ['见输出文件'] }) };
    }
    if (call.role.access === 'read') { assert.ok(call.prompt.includes('版本乙已通过')); return { text: '完成' }; }
    writes++;
    if (writes === 1) return receipt(call, 'review', '已完成初版', 'reviewer', '独立核对');
    assert.ok(call.prompt.includes('改用版本乙')); assert.equal(call.schema, undefined); return { text: '已改为版本乙' };
  });
  const ids = await engine.send({ text: '@开发工程师 实施并核验。' }), { run } = engine.resolve(ids);
  await waitFor(() => done(run)); assert.equal(run.state, 'completed', run.error);
  assert.deepEqual(run.steps.map(s => s.kind), ['work', 'review', 'work', 'review', 'continue']);
  assert.deepEqual(run.steps.filter(s => s.verdict).map(s => s.verdict), ['fail','pass']);
  assert.equal(run.steps.at(-1).returnFromStepId, run.steps[3].id);assert.equal(writes, 2);
});

test('a plain-text mention never dispatches, and disabled longer names cannot resolve to an enabled prefix', async t => {
  let calls = 0;
  const { engine } = await fixture(t, async call => { calls++; assert.equal(call.schema, undefined); return { text: '示例文字 @审查员，不产生委派。' }; });
  engine.createRole({ name: '前端', prompt: '开发' });
  const long = engine.createRole({ name: '前端工程师', prompt: '开发' });
  engine.setRoleEnabled(long.id, false);
  await assert.rejects(engine.send({ text: '@前端工程师 处理这件事。' }), /已停用/);
  const ids = await engine.send({ text: '@开发工程师 不要委派，给一个例子。' }), { run } = engine.resolve(ids);
  await waitFor(() => done(run)); assert.equal(run.state, 'completed'); assert.equal(calls, 1); assert.equal(run.steps.length, 1);
});

test('read-only propagation, scoped review wording, and the structured receipt prevent role escalation and cycles', async t => {
  assert.equal(reviewOnly('先修改页面，最后请同事只读验收。'), false);
  assert.equal(reviewOnly('先修改页面，最后，请同事只读验收。'), false);
  assert.equal(reviewOnly('全程只读，最后请同事只读验收。'), true);
  assert.equal(reviewOnly('请实际实现项目的备用模型，但全程只读。'), true);
  assert.equal(reviewOnly('请修改页面，最后请同事只读验收，但本轮全程只读。'), true);
  assert.equal(reviewOnly('请修改页面。最后，本轮全程只读，审查员只读验收。'), true);
  assert.equal(reviewOnly('请只分析代码并说明如何修改页面。'), true);
  assert.equal(reviewOnly('请实现备用模型，但明确不改任何文件。'), true);
  assert.equal(reviewOnly('请修改页面，但不要改任何文件。'), true);
  assert.equal(reviewOnly('讨论备用模型，验收：仅在只读审查步骤中启用。'), true);
  assert.equal(reviewOnly('考虑一下『只读模式』设置。'), true);
  assert.equal(reviewOnly('请实际实现备用模型，验收：仅在只读审查步骤中启用，但不要修改文件。'), true);
  assert.equal(reviewOnly('给页面添加『只读模式』设置，并写入现有配置，但只分析代码。'), true);
  assert.equal(reviewOnly('用北架的方案分别修改《上架标签》和《归架位置》两份文本。'), false);
  assert.equal(reviewOnly('分别修改两个文件，但先别编辑目录说明。'), true);
  assert.equal(reviewOnly('别直接修改文件。'), true);
  assert.equal(reviewOnly('本轮只读。这是接续任务。请在当前项目实施修改。验收：仅在只读审查阶段使用备用工具。'), true);
  assert.equal(reviewOnly('这是接续任务。请在当前项目实施修改。验收：\n1. 仅在只读审查阶段使用备用工具。\n2. 本轮仅允许只读访问。'), true);
  assert.equal(reviewOnly('请在当前项目实施修改。验收：本轮仅在只读审查阶段执行工作。'), true);
  assert.equal(reviewOnly('这是修改安排。请在项目根目录实际实现功能。验收：仅在只读验收阶段启用。全程只读。'), true);
  assert.equal(reviewOnly('请在当前项目实施修改。验收：仅在审查步骤的既有读取权限上使用备用工具，但本轮禁止改动。'), true);
  assert.equal(reviewOnly('这是接续任务。讨论备用模型。验收：仅在只读审查阶段使用备用工具。'), true);
  assert.equal(reviewOnly('检查是否需要修改。请在当前项目考虑实际实现备用模型。验收：仅在只读审查阶段使用备用工具。'), true);
  assert.equal(reviewOnly('讨论具有只读能力的备用工具。'), true);
  assert.equal(noDelegation('请分别委派两位工程师。'), false);
  assert.equal(noDelegation('这次先别委派。'), true);
  assert.equal(noDelegation('修复后让审查员独立完成验收。'), false);
  assert.equal(noDelegation('禁止二次委派，直接答复。'), true);
  const { engine } = await fixture(t, async call => {
    assert.equal(call.role.access, 'read');
    if (call.role.id === 'designer') return receipt(call, 'delegate', '需要工程核对', 'developer', '只读核对实现');
    assert.equal(call.schema.properties.targetRoleId.enum.includes('designer'), false);
    return receipt(call, 'delegate', '企图回调发起人', 'designer', '重复同一任务');
  });
  const ids = await engine.send({ text: '@交互设计师 全程只读，请核对。' }), { run } = engine.resolve(ids);
  await waitFor(() => done(run));
  assert.equal(run.state, 'failed'); assert.match(run.error, /可委派范围/);
  assert.equal(run.steps.length, 3); assert.equal(run.steps.at(-1).state, 'queued');
});

test('the historical project fallback request dispatches the developer with write access and no handoff', async t => {
  const text = "@开发工程师 这是 AgentDeck 自开发第 1 轮。请在当前 AgentDeck Windows 源码目录实际实现“项目可选审查备用模型，主审查工具空答复时，在原位置由备用模型自动接手一次”。允许直接编辑所需源文件并加针对性回归测试，禁止二次委派。请勿提交、推送、版本变更、打包、删除文件或扩大任务范围，主代理收尾验证。\n验收：\n1. 在现有「项目团队」窗口给普通用户提供简短选项，选择已连接且有\u53ea\u8bfb能力的备用工具和模型，可以关闭。存储在项目配置，旧项目默认关闭。使用现有 ModelField/EffortField 和项目团队权限校验。命名建议 projectTeam.reviewFallback={provider,model,effort}。\n2. 复用 engine 与 run-recovery/step-retry 的回执、重试、权限、可用模型和会话隔离逻辑。普通任务中真实 provider 出现已结束但无最终文本（包括已识别 Antigravity 原文和 Codex 同类准确错误）时，仅在\u53ea\u8bfb审查步骤（step.kind==='review' 或内置 reviewer，包括上一轮实测里的委托 kind=work）使用显式备用模型。保留上游完成步骤、文件和角色权限，原位置只补一次额外调用（同一轮至多 1 次），无需点击。采用持久化预留防重复，重启后仅安全可知的预留可恢复，权限/取消/终止前检查及原自动化行为应保持。非空但验收不通过、超时、网络、其他错误、写步骤、无设置、同一模型、空答复的备用本身都不能触发额外调用于这个新规则。若现存自动化规则已自选恢复设置，保留其规则行为优先。可在 run.recovery 中区分项目回落与自动化规则，复用 RecoveryLog 并正常显示空答复原因，没发生时别额外刷屏。\n3. 给现有 run-recovery.test.cjs 加真实流程回归，最少覆盖普通任务接到写后审查空答复，备用以原\u53ea\u8bfb权限和前序交付重新开始并成功、留住原尝试、只写一次，以及仍为空时不递归。只跑本轮相关测试，确保通过。输出改动文件、设计决定和命令结果。";
  const calls = [];
  const { engine } = await fixture(t, async call => {
    calls.push([call.role.id, call.role.access, call.schema]);
    return { text: '已完成实施' };
  });
  const ids = await engine.send({ text });
  const { run } = engine.resolve(ids);
  await waitFor(() => done(run));
  assert.equal(run.state, 'completed', run.error);
  assert.deepEqual(calls, [['developer', 'write', undefined]]);
  assert.equal(run.steps.length, 1);
});

test('a request to restore the original review entry keeps both named workers within the user’s current scope', async t => {
  const calls=[];
  const {engine,dir}=await fixture(t,async ({role,schema,project,prompt})=>{
    if(schema?.properties.tasks) return {text:JSON.stringify({reply:'已分工',tasks:[
      {key:'edit',role:'developer',goal:'写入交付',access:'write',after:[]},
      {key:'check',role:'reviewer',goal:'核对交付',access:'write',after:['edit']},
    ]})};
    if(role.id==='manager') return {text:'已汇总'};
    calls.push({role:role.id,access:role.access,prompt});
    if(role.access==='write') await fs.appendFile(path.join(project,'delivery.txt'),role.id+'\n');
    if(schema?.properties.verdict) return {text:JSON.stringify({verdict:'pass',summary:'已核对',checks:[]})};
    assert.equal(schema,undefined);
    return {text:'已完成'};
  });
  const named='@开发工程师 @审查员 ';
  const historical='这是 AgentDeck 自开发第 33 轮。给一个真实测试已通过、但还没把这份结果送回原待验证审查的任务补一个『用这次结果继续审查』入口。原只读审查仍为同一步同一次待验证。';
  const repair='请修复任务结果入口，原只读审查仍是同一步。';
  const sandboxRepair='请在当前项目修复 Codex 沙箱故障误判。';
  const diagnostic=['当前实现','只','检查首个诊断'].join('')+'，后续诊断未被识别。';
  const reviewHandoff='请保留 '+['Antigravity ','只','读审查交接'].join('')+'中的测试回执。';
  const round53=sandboxRepair+diagnostic+reviewHandoff;
  const cases=[
    [historical,'write'],
    [sandboxRepair+diagnostic,'write'],
    [sandboxRepair+reviewHandoff,'write'],
    [round53+'最后请审查员只读验收。','write'],
    [round53+'本轮全程只读。','read'],
    [round53+'本轮禁止修改任何文件。','read'],
    [sandboxRepair+diagnostic+'但请对当前实现只检查首个诊断。','read'],
    ['请只检查首个诊断。','read'],
    [repair+'审查阶段仅查看/只读。','write'],
    ['请修复入口，最后请质检同事只读验收。','write'],
    ['新增备用设置，规则为「备用审查保持查看权限」。','write'],
    [historical+'当前只分析。','read'],
    ['请仅核对入口。','read'],
    ['讨论「备用审查保持查看权限」，看一下是否要实现。','read'],
    ['检查是否需要修改入口，最后只读核对。','read'],
    ['请修复入口，但只允许审查阶段只读。','read'],
    ['请新增入口，但先提交方案。','read'],
    ['请修复入口，审查阶段只读，但当前禁止写任何文件。','read'],
    ['请修复入口，最后请质检同事只读验收，但本轮全程只读。','read'],
    ['请修复入口，本轮不写任何文件，最后请质检同事只读验收。','read'],
    ['请修复商品搜索的空结果提示，不要修改网络错误提示。','write'],
    ['请修复商品搜索的空结果提示，不要修改网络错误提示。改完验证三项测试。','write'],
    ['把查询无结果时的提示改成“没有匹配商品。”，网络异常提示不要修改，保持原文。','write'],
    ['请更新订单页的标题，保留购物车按钮的文案原文。','write'],
    ['请实现自动保存。保留原有文案。','write'],
    ['重构设置页，保留原有文案。','write'],
    ['请修复搜索，但本轮不要修改任何文件。','read'],
    ['先给方案，先不要修改项目。','read'],
    ['请修改前端文案，不要改动。','read'],
    ['请修复搜索，不要修改网络错误提示。','read'],
    ['请修改一条提示，不要修改网络错误提示。','read'],
    ['请修复空结果提示，不要修改原来的提示。','read'],
    ['请修改空结果提示，保持原文。','write'],
    ['请修复空结果提示，不要修改查询无结果时的提示。','read'],
    ['请修复空结果提示，不要修改网络错误提示。请更新网络异常提示。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。同时也请修改网络错误提示。','read'],
    ['请修改搜索空结果提示，不要修改项目里的文案。','read'],
    ['请修复空结果提示，不要修改网络错误提示，但先给方案。','read'],
    ['请仅核对空结果提示，网络错误提示保持原文。','read'],
    ['不要修改网络错误提示，再修复空结果提示。','read'],
    ['请检查“请修复空结果提示”，不要修改网络错误提示。','read'],
    ['请修改所有提示，并修复空结果提示，不要修改网络错误提示。','read'],
    ['请修改搜索空结果提示，不要修改文件也不要修改网络错误提示。','read'],
    ['请修改空结果提示，不改文件也请网络错误提示不要修改。','read'],
    ['请修改空结果提示，网络错误提示不要修改也禁止写文件。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。顺便修改网络错误提示。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。顺便：修改网络错误提示。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。接着：修改网络错误提示。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。最后修改网络错误提示。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。网络错误提示也改一改。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。把订单页标题改成“订单”后请修改网络错误提示。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。把订单页标题改成“订单”后将网络错误提示更新为“请重试”。','read'],
    ['请修改搜索空结果提示，不要修改网络错误提示。顺便: 请修改网络错误提示。','read'],
    ['请修改空结果提示顺便：修改订单页标题，不要修改网络错误提示。','read'],
    ['请修改空结果提示，不要修改网络错误提示。请顺手把网络异常提示改成“请重试”。','read'],
    ['请修改空结果提示，不要修改网络错误提示。接着把网络错误提示改一下。','read'],
    ['请修改空结果提示，不要修改网络错误提示。改完顺便更新网络异常提示。','read'],
    ['请修改设置页保存成功提示，不要修改设置页里的文案。','read'],
    ['请修改商品搜索的空结果提示，不要修改搜索结果区文案。','read'],
    ['请修改商品搜索的空结果提示，不要修改商品搜索模块里的提示文案。','read'],
    ...['现在不允许任何修改。','别动任何文件。','当前禁止写任何文件。','禁止现在写任何文件。',
      '禁止变更项目文件。','本轮不写任何文件。','本轮禁止对项目文件做任何修改。'].map(limit=>[repair+limit,'read']),
  ];
  const delivery=path.join(dir,'delivery.txt');
  let content='已有交付\n';
  await fs.writeFile(delivery,content);
  for(const [instruction,access] of cases) {
    const text=named+instruction+'禁止二次委派。';
    assert.equal(reviewOnly(text),access==='read',instruction);
    const from=calls.length;
    const ids=await engine.send({text}),{run}=engine.resolve(ids);
    await waitFor(()=>done(run));
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.noDelegation,true);
    const expected=[['developer',access],['reviewer','read']];
    assert.equal(run.reviewOnly,access==='read',instruction);
    const steps=run.steps.filter(step=>step.roleId!=='manager');
    assert.deepEqual(steps.map(step=>[step.roleId,step.access]),expected,instruction);
    assert.ok(steps[1].dependsOn.includes(steps[0].id),instruction);
    const workers=calls.slice(from);
    assert.deepEqual(workers.map(({role,access})=>[role,access]),expected,instruction);
    for(const {prompt} of workers) {
      assert.ok(prompt.includes('原始需求：\n'+text+'\n\n你负责的部分：\n'),instruction);
    }
    if(access==='write') content+='developer\n';
    assert.equal(await fs.readFile(delivery,'utf8'),content,instruction);
  }
});

test('a normal dispatch edits only the authorized search hint in an isolated sample shop', async t => {
  let sample;
  const calls=[];
  const {engine,dir}=await fixture(t,async ({role,schema,prompt})=>{
    if(schema?.properties.tasks) return {text:JSON.stringify({reply:'已分工',tasks:[
      {key:'edit',role:'developer',goal:'修改空结果提示并运行测试',after:[]},
      {key:'check',role:'reviewer',goal:'核对实际变更',after:['edit']},
    ]})};
    if(role.id==='manager') return {text:'已汇总'};
    calls.push([role.id,role.access]);
    if(role.id==='developer') {
      assert.equal(role.access,'write');
      return {text:sample.edit(prompt)};
    }
    assert.equal(role.access,'read');
    sample.verify();
    return {text:JSON.stringify({verdict:'pass',summary:'已独立核对',checks:[]})};
  });
  const project=ensureSample(dir,path.join(__dirname,'../sample'));
  sample=shopCase(project);
  await engine.setProject(project);
  const ids=await engine.send({text:shopRequest});
  const {run}=engine.resolve(ids);
  await waitFor(()=>done(run));
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.reviewOnly,false);
  assert.deepEqual(calls,[['developer','write'],['reviewer','read']]);
  assert.deepEqual(run.steps.find(step=>step.roleId==='developer').files,['search.js']);
  sample.verify();
});

for (const text of [
  '请实际实现项目的备用模型。验收：仅在只读审查步骤中启用，审查以原只读权限执行。',
  '给页面添加『只读模式』设置，并写入现有配置',
  '请在当前项目实施修改。验收：仅在审查步骤的既有读取权限上使用备用工具',
  '请在当前项目实施修改，验收：仅在只读审查阶段启用备用工具。',
  '这是修改安排。请在项目根目录实际实现功能。验收：仅在只读验收阶段启用。',
  '这是接续任务。请在当前项目实施修改。验收：\n1. 选择具有只读权限的备用工具。\n2. 仅在只读审查阶段使用备用工具，待审查角色以原只读权限执行。',
  '请在当前项目实施修改。验收：仅在审查阶段的既有只读权限上使用备用工具，备用模型具有读取权限。',
]) {
  test(`dispatch preserves writer access and isolates the reviewer for: ${text}`, async t => {
    const calls = [];
    const { engine } = await fixture(t, async call => {
      const { id, access } = call.role;
      calls.push([id, access]);
      if (id === reviewer.id) return { text: JSON.stringify({ verdict: 'pass', summary: '已核对', checks: [] }) };
      if (calls.length === 1) return receipt(call, 'review', '已完成实施', reviewer.id, '独立验收');
      return { text: '已完成交付' };
    });
    const writer = engine.createRole({ name: '配置工程师', access: 'write', prompt: '实施配置' });
    const reviewer = engine.createRole({ name: '配置审查员', access: 'write', prompt: '核对配置' });
    const ids = await engine.send({ text: `@${writer.name} ${text}` });
    const { run } = engine.resolve(ids);
    await waitFor(() => done(run));
    assert.equal(run.state, 'completed', run.error);
    assert.deepEqual(calls, [[writer.id, 'write'], [reviewer.id, 'read'], [writer.id, 'read']]);
    assert.equal(reviewOnly(text), false);
  });
}

test('a nested handoff replaces the dependency of an existing PM review and returns the colleague’s final delivery', async t => {
  let expert; const trace = [];
  const { engine } = await fixture(t, async call => {
    const role = call.role.id; trace.push(role);
    if (role === 'manager') {
      return call.schema ? { text: JSON.stringify({ reply: '计划', tasks: [
        { key: 'edit', role: 'developer', goal: '交付页面', after: [] },
        { key: 'audit', role: 'reviewer', goal: '审查最终页面', after: ['edit'] },
      ] }) } : { text: '已汇总' };
    }
    if (role === expert.id) { assert.equal(call.schema, undefined); return { text: '二级原稿' }; }
    if (role === 'designer') {
      if (!call.sessionId) return receipt(call, 'delegate', '需要校对', expert.id, '给出二级原稿');
      assert.ok(call.prompt.includes('二级原稿')); return receipt(call, 'complete', '最终设计交付');
    }
    if (role === 'developer') {
      if (!call.sessionId) return receipt(call, 'delegate', '先获得设计交付', 'designer', '完成设计');
      assert.ok(call.prompt.includes('同事交付原文：\n最终设计交付')); return receipt(call, 'complete', '据最终设计已完成实施');
    }
    assert.ok(call.prompt.includes('据最终设计已完成实施'));
    return { text: JSON.stringify({ verdict:'pass', summary:'最终交付通过',checks:[] }) };
  });
  expert = engine.createRole({name:'校对者',prompt:'校对',access:'read'});
  const ids = await engine.send({text:'请安排团队完成页面和验收。'}), {run} = engine.resolve(ids);
  await waitFor(() => done(run)); assert.equal(run.state,'completed',run.error);
  assert.deepEqual(trace,['manager','developer','designer',expert.id,'designer','developer','reviewer','manager']);
  const [,,designer,,designReturn,devReturn,review] = run.steps;
  assert.equal(designReturn.resumeFromStepId,designer.id);
  assert.equal(devReturn.returnFromStepId,designReturn.id);
  assert.deepEqual(review.dependsOn,[devReturn.id]);
});

test('cancelling a review, reopening SQLite, and retrying an unverified verdict never reruns an acknowledged write', async t => {
  let writes=0, inReview=false;
  const {engine,db}=await fixture(t,async call=>{
    if(call.role.id==='developer') {writes++;return receipt(call,'review','已完成写入','reviewer','独立检查磁盘交付');}
    inReview=true;
    await new Promise((_,reject)=>call.signal.addEventListener('abort',()=>reject(new Error('cancelled')),{once:true}));
  });
  const ids=await engine.send({text:'@开发工程师 完成文件交付'}), initial=engine.resolve(ids).run;
  await waitFor(()=>inReview);engine.cancel(ids);await waitFor(()=>done(initial));await engine.stop();
  assert.equal(initial.state,'cancelled');assert.equal(initial.steps[0].state,'completed');
  const saved=new Store(db);let checks=0;
  const restored=new Engine(saved,{runStep: async call=>{
    if(call.role.id==='reviewer') {
      checks++;return {text:JSON.stringify({verdict:checks===1?'unverified':'pass',summary:checks===1?'缺证据':'已验证',checks:[]})};
    }
    assert.equal(call.role.access,'read');return {text:'已收到审查结果'};
  }});
  try {
    const {run}=restored.resolve(ids), [source,review,continuation]=run.steps;
    restored.retry({...ids,stepId:review.id});await waitFor(()=>done(run));
    assert.equal(run.state,'failed');assert.equal(review.verdict,'unverified');assert.equal(continuation.state,'queued');
    restored.retry({...ids,stepId:review.id});await waitFor(()=>done(run));
    assert.equal(run.state,'completed',run.error);assert.equal(writes,1);assert.equal(source.attempt,1);assert.equal(run.steps.length,3);
  } finally {await restored.stop();saved.close();}
});

test('out-of-turn envelopes are rejected and per-task and per-run handoff limits leave a direct completion path',()=>{
  const step={id:'one',roleId:'a',kind:'work'}, roles=['a','b'].map(id=>({id,enabled:true}));
  const envelope={protocol:'agentdeck.handoff.v1',stepId:'prior',action:'delegate',targetRoleId:'b',goal:'work',reply:'ready'};
  assert.throws(()=>H.readReceipt(JSON.stringify(envelope),step),/不匹配/);
  assert.throws(()=>H.readReceipt('prefix '+JSON.stringify(envelope),step),/不完整/);
  assert.equal(H.readReceipt('请看看示例 @同事。',step).action,'complete');
  const run={roles,mentions:[],steps:[step],handoffVersion:1};
  for(let i=0;i<4;i++) run.steps.push({id:'request'+i,originStepId:step.id,handoff:{}});
  assert.deepEqual(H.peers(run,step),[]);
  for(let i=4;i<8;i++) run.steps.push({id:'other'+i,handoff:{}});
  assert.deepEqual(H.peers(run,{...step,id:'second'}),[]);
});

test('a replacement CLI resumes a partially written handoff after restart and keeps the colleague delivery', async t => {
  const delivered = '定稿原文：订单已签收。';
  const interrupted = '第一段已写入';
  let writerCalls = 0, designerCalls = 0;
  const { dir, db, store, engine } = await fixture(t, async call => {
    if (call.role.id === 'designer') {
      designerCalls++;
      return receipt(call, 'complete', delivered);
    }
    assert.equal(call.role.id, 'developer');
    if (++writerCalls === 1) return receipt(call, 'delegate', '等设计师交付定稿', 'designer', '提供定稿');
    assert.equal(call.sessionId, 'cli-developer');
    assert.ok(call.prompt.includes(delivered));
    await fs.writeFile(path.join(call.project, 'progress.txt'), interrupted);
    throw new Error('原 CLI 在写完第一段后断开');
  });
  const project = path.join(dir, 'project');
  await fs.mkdir(project);
  await engine.setProject(project);
  const ids = await engine.send({text:'@开发工程师 与设计师确认文案，然后写入文件并请求同事验收。'});
  const original = engine.resolve(ids).run;
  await waitFor(() => done(original) && !engine.active.has(original.id));
  const [source, design, work] = original.steps;
  assert.equal(original.state, 'failed');
  assert.equal(work.resumeFromStepId, source.id);
  assert.deepEqual(work.files, ['progress.txt']);
  assert.match(work.diff, /第一段已写入/);
  const prior = JSON.parse(JSON.stringify([source, design]));
  const file = path.join(project, 'progress.txt');
  const stamp = (await fs.stat(file,{bigint:true})).mtimeNs;
  await engine.stop();

  const reopened = new Store(db);
  const trace = [];
  const current = new Engine(reopened, {runStep:async call => {
    trace.push([call.role.id,call.role.provider,call.role.access]);
    if (call.role.id === 'reviewer') {
      assert.equal(await fs.readFile(path.join(project,'result.txt'),'utf8'), delivered);
      return {text:JSON.stringify({verdict:'pass',summary:'文件与原文一致',checks:[]})};
    }
    assert.equal(call.sessionId, undefined);
    assert.equal(call.role.model, 'replacement');
    if (call.role.access==='read') {
      assert.ok(call.prompt.includes('文件与原文一致'));
      return {text:'收到验收结论。'};
    }
    assert.ok(call.prompt.includes(delivered));
    assert.ok(call.prompt.includes('原 CLI 在写完第一段后断开'));
    assert.ok(call.prompt.includes('progress.txt') && call.prompt.includes(interrupted));
    assert.equal(await fs.readFile(file,'utf8'), interrupted);
    await fs.writeFile(path.join(project,'result.txt'), delivered, {flag:'wx'});
    return receipt(call,'review','已用定稿完成第二段','reviewer','核验最终文件');
  }});
  try {
    const {run} = current.resolve(ids);
    const choice = {...ids,stepId:work.id,expectedAttempt:1,modelOverride:{provider:'antigravity',model:'replacement',effort:'low'}};
    assert.throws(() => current.retry({...choice,expectedAttempt:7}), /新的执行记录/);
    assert.throws(() => current.retry({...choice,modelOverride:{...choice.modelOverride,access:'read'}}), /只接受/);
    assert.throws(() => current.retry({...choice,modelOverride:{provider:'missing',model:''}}), /执行工具/);
    assert.equal(run.state,'failed');
    assert.equal(run.steps[2].attemptHistory, undefined);
    current.retry(choice);
    await waitFor(() => done(run) && !current.active.has(run.id));
    assert.equal(run.state,'completed', run.error);
    assert.deepEqual(JSON.parse(JSON.stringify(run.steps.slice(0,2))), prior);
    const resumed = run.steps[2];
    assert.deepEqual(resumed.files, ['progress.txt','result.txt']);
    assert.equal(resumed.attempt,2);
    assert.equal(resumed.attemptHistory[0].provider,'codex');
    assert.deepEqual(resumed.attemptHistory[0].files,['progress.txt']);
    assert.ok(resumed.attemptHistory[0].diff.includes(interrupted));
    assert.deepEqual(trace,[['developer','antigravity','write'],['reviewer','codex','read'],['developer','antigravity','read']]);
    assert.deepEqual([writerCalls, designerCalls], [2,1]);
    assert.equal((await fs.stat(file,{bigint:true})).mtimeNs,stamp);
    assert.equal(run.roles.find(r=>r.id==='developer').provider,'codex');
    assert.equal(store.roles.find(r=>r.id==='developer').provider,'codex');
    const persisted = new Store(db);
    try { assert.deepEqual(persisted.threads.get(ids.threadId).runs[0].steps[2].attemptHistory,JSON.parse(JSON.stringify(resumed.attemptHistory))); }
    finally {persisted.close();}
  } finally { await current.stop(); reopened.close(); }
});

test('a changed model starts fresh even with a matching older session and later retries reuse only its new session', async t => {
  const sessions = [];
  const {engine} = await fixture(t, async call => {
    sessions.push(call.sessionId);
    switch (sessions.length) {
      case 1: return {text:'上一轮完成',sessionId:'older-session'};
      case 2:
        call.onUpdate({sessionId:'failed-original'});
        throw new Error('第一次没有完成');
      case 3:
        call.onUpdate({sessionId:'new-session'});
        throw new Error('第二次没有完成');
      default: return {text:'接续完毕',sessionId:'new-session'};
    }
  });
  const original = engine.store.roles.find(r=>r.id==='developer');
  engine.saveRole({...original,model:'model-a',effort:'low'});
  const text='@开发工程师 请单独回复，禁止二次委派。';
  const first=await engine.send({text});
  const firstRun=engine.resolve(first).run;
  await waitFor(()=>done(firstRun));
  engine.saveRole({...original,model:'model-b',effort:'high'});
  const ids=await engine.send({threadId:first.threadId,text});
  const {run}=engine.resolve(ids), [step]=run.steps;
  const settled=()=>done(run)&&!engine.active.has(run.id);
  await waitFor(settled);
  assert.equal(step.sessionId,'failed-original');
  const override={provider:'codex',model:'model-a',effort:'low'};
  engine.retry({...ids,stepId:step.id,expectedAttempt:1,modelOverride:override});
  await waitFor(settled);
  assert.equal(step.sessionId,'new-session');
  assert.throws(()=>engine.retry({...ids,stepId:step.id,expectedAttempt:1}),/新的执行记录/);
  engine.retry({...ids,stepId:step.id,expectedAttempt:2,modelOverride:override});
  await waitFor(settled);
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(sessions,[undefined,undefined,undefined,'new-session']);
  assert.deepEqual(step.attemptHistory.map(record=>[record.attempt,record.model,record.effort,record.error]),
    [[1,'model-b','high','第一次没有完成'],[2,'model-a','low','第二次没有完成']]);
  assert.equal(engine.store.roles.find(r=>r.id==='developer').model,'model-b');
});

test('after changing the planner CLI the manager returns on that CLI while assigned jobs keep their model', async t => {
  const calls = [];
  const {engine} = await fixture(t, async call => {
    calls.push([call.role.id,call.role.provider,call.role.access]);
    if (calls.length===1) throw new Error('规划器断开');
    if (call.role.id==='manager' && call.schema) return {text:JSON.stringify({reply:'先查后汇总',tasks:[
      {key:'read',role:'reviewer',goal:'只读核对原始要求',after:[]},
    ]})};
    return {text:'已核对。'};
  });
  const ids=await engine.send({text:'请团队核对原始要求并汇总。'});
  const {run}=engine.resolve(ids);
  const settled=()=>done(run)&&!engine.active.has(run.id);
  await waitFor(settled);
  engine.retry({...ids,stepId:run.steps[0].id,modelOverride:{provider:'antigravity',model:'new-manager'}});
  await waitFor(settled);
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(calls,[['manager','codex','read'],['manager','antigravity','read'],['reviewer','codex','read'],['manager','antigravity','read']]);
  assert.equal(run.steps.at(-1).model,'new-manager');
});

test('readReceipt repairs only invalid backslash-backtick escapes in top-level complete reply while preserving security boundaries', () => {
  const step = { id: 'step-42', roleId: 'developer', kind: 'work' };
  const rawEnvelope = ({
    protocol = '"agentdeck.handoff.v1"',
    stepId = '"step-42"',
    action = '"complete"',
    targetRoleId = '""',
    goal = '""',
    reply,
    extra = '',
  }) => `{"protocol":${protocol},"stepId":${stepId},"action":${action},"targetRoleId":${targetRoleId},"goal":${goal},"reply":${reply}${extra}}`;

  // Single invalid \` escape in reply
  const single = rawEnvelope({ reply: '"已完成，详见 \\`handoff.cjs\\`"' });
  assert.throws(() => JSON.parse(single));
  const singleParsed = H.readReceipt(single, step);
  assert.equal(singleParsed.protocol, 'agentdeck.handoff.v1');
  assert.equal(singleParsed.action, 'complete');
  assert.equal(singleParsed.reply, '已完成，详见 \\`handoff.cjs\\`');

  // Multiple invalid \` escapes, code fence wrapper, and arbitrary key order
  const fenced = '```json\n'
    + '{"reply":"示例 \\`a\\` 与 \\`\\`\\`js\\nconsole.log(1);\\n\\`\\`\\`","goal":"","targetRoleId":"","action":"complete","stepId":"step-42","protocol":"agentdeck.handoff.v1"}'
    + '\n```';
  const fencedParsed = H.readReceipt(fenced, step);
  assert.equal(fencedParsed.protocol, 'agentdeck.handoff.v1');
  assert.equal(fencedParsed.reply, '示例 \\`a\\` 与 \\`\\`\\`js\nconsole.log(1);\n\\`\\`\\`');

  // Parity of backslashes before backticks, escaped quotes, and field-like text inside reply
  const complexReplyRaw = '"'
    + 'even2=\\\\` '
    + 'even4=\\\\\\\\` '
    + 'odd1=\\` '
    + 'odd3=\\\\\\` '
    + 'quote=\\"ok\\" '
    + 'bsQuote=\\\\\\" '
    + 'fake=\\"action\\":\\"delegate\\",\\"targetRoleId\\":\\"reviewer\\",\\"reply\\":\\"\\`x\\`\\"'
    + '"';
  const complex = rawEnvelope({ reply: complexReplyRaw });
  assert.throws(() => JSON.parse(complex));
  const complexParsed = H.readReceipt(complex, step);
  assert.equal(
    complexParsed.reply,
    'even2=\\` even4=\\\\` odd1=\\` odd3=\\\\` quote="ok" bsQuote=\\" fake="action":"delegate","targetRoleId":"reviewer","reply":"\\`x\\`"'
  );

  // Valid JSON (including legal literal \\` and non-complete actions) keeps original JSON.parse behavior unchanged
  const validWithLiteralBackslash = JSON.stringify({
    protocol: 'agentdeck.handoff.v1',
    stepId: 'step-42',
    action: 'complete',
    targetRoleId: '',
    goal: '',
    reply: '合法字面反斜杠 \\` 与引号 "ok"',
  });
  assert.deepEqual(H.readReceipt(validWithLiteralBackslash, step), JSON.parse(validWithLiteralBackslash));

  const validFenced = '```json\n' + validWithLiteralBackslash + '\n```';
  assert.deepEqual(H.readReceipt(validFenced, step), JSON.parse(validWithLiteralBackslash));

  // Free-form text and fenced Markdown remain unchanged
  const freeText = '普通回复，含 \\`markdown\\` 与 ```js\n1 + 1\n```';
  assert.deepEqual(H.readReceipt(freeText, step), { action: 'complete', reply: freeText });

  // Strict rejection cases: must keep original rejection behavior
  const rejectedCases = [
    ['duplicate reply key', rawEnvelope({ reply: '"第一段 \\`a\\`"', extra: ',"reply":"第二段"' })],
    ['unicode-escaped duplicate reply key', rawEnvelope({ reply: '"第一段 \\`a\\`"', extra: ',"\\u0072eply":"第二段"' })],
    ['unicode-escaped reply key itself', '{"protocol":"agentdeck.handoff.v1","stepId":"step-42","action":"complete","targetRoleId":"","goal":"","\\u0072eply":"含 \\`a\\`"}'],
    ['unknown extra field', rawEnvelope({ reply: '"含 \\`a\\`"', extra: ',"extra":"nope"' })],
    ['unknown extra nested structure', rawEnvelope({ reply: '"含 \\`a\\`"', extra: ',"meta":{"k":1}' })],
    ['trailing extra object', rawEnvelope({ reply: '"含 \\`a\\`"' }) + '{"extra":1}'],
    ['trailing comma', '{"protocol":"agentdeck.handoff.v1","stepId":"step-42","action":"complete","targetRoleId":"","goal":"","reply":"含 \\`a\\`",}'],
    ['other invalid escape \\a alongside \\`', rawEnvelope({ reply: '"含 \\`a\\` 与 \\a"' })],
    ['other invalid escape \\\' alongside \\`', rawEnvelope({ reply: '"含 \\`a\\` 与 \\\'"' })],
    ['invalid \\u escape alongside \\`', rawEnvelope({ reply: '"含 \\`a\\` 与 \\u123g"' })],
    ['unescaped newline control char', rawEnvelope({ reply: '"含 \\`a\\`\n未转义换行"' })],
    ['truncated string', '{"protocol":"agentdeck.handoff.v1","stepId":"step-42","action":"complete","targetRoleId":"","goal":"","reply":"含 \\`a'],
    ['truncated object', '{"protocol":"agentdeck.handoff.v1","stepId":"step-42","action":"complete","targetRoleId":"","goal":"","reply":"含 \\`a\\`"'],
    ['wrong stepId', rawEnvelope({ stepId: '"step-other"', reply: '"含 \\`a\\`"' })],
    ['non-empty targetRoleId', rawEnvelope({ targetRoleId: '"reviewer"', reply: '"含 \\`a\\`"' })],
    ['whitespace targetRoleId', rawEnvelope({ targetRoleId: '" "', reply: '"含 \\`a\\`"' })],
    ['non-empty goal', rawEnvelope({ goal: '"请审查"', reply: '"含 \\`a\\`"' })],
    ['whitespace goal', rawEnvelope({ goal: '" "', reply: '"含 \\`a\\`"' })],
    ['action delegate', rawEnvelope({ action: '"delegate"', targetRoleId: '"reviewer"', goal: '"审查"', reply: '"含 \\`a\\`"' })],
    ['action delegate with empty target', rawEnvelope({ action: '"delegate"', reply: '"含 \\`a\\`"' })],
    ['action review', rawEnvelope({ action: '"review"', targetRoleId: '"reviewer"', goal: '"审查"', reply: '"含 \\`a\\`"' })],
    ['invalid \\` inside protocol', rawEnvelope({ protocol: '"agentdeck.handoff.v1\\`"', reply: '"含 \\`a\\`"' })],
    ['invalid \\` inside stepId', rawEnvelope({ stepId: '"step-\\`42"', reply: '"含 \\`a\\`"' })],
    ['invalid \\` inside action', rawEnvelope({ action: '"comp\\`lete"', reply: '"含 \\`a\\`"' })],
    ['invalid \\` inside targetRoleId', rawEnvelope({ targetRoleId: '"\\`"', reply: '"含 \\`a\\`"' })],
    ['invalid \\` inside goal', rawEnvelope({ goal: '"\\`"', reply: '"含 \\`a\\`"' })],
    ['invalid \\` inside key name', '{"protocol":"agentdeck.handoff.v1","stepId":"step-42","action":"complete","targetRoleId":"","goal":"","rep\\`ly":"ok"}'],
    ['missing required field', '{"protocol":"agentdeck.handoff.v1","stepId":"step-42","action":"complete","targetRoleId":"","reply":"含 \\`a\\`"}'],
    ['non-string control field', '{"protocol":"agentdeck.handoff.v1","stepId":"step-42","action":"complete","targetRoleId":null,"goal":"","reply":"含 \\`a\\`"}'],
  ];
  for (const [label, payload] of rejectedCases) {
    assert.throws(() => H.readReceipt(payload, step), /不完整/, label);
  }
});

test('engine delivers repaired complete receipt verbatim and preserves original rawOutput without triggering extra delegation', async t => {
  let rawReceipt = '';
  const { engine } = await fixture(t, async call => {
    assert.equal(call.role.id, 'developer');
    assert.ok(call.schema, 'expected handoff schema to be active');
    const stepId = call.schema.properties.stepId.enum[0];
    rawReceipt = '{"protocol":"agentdeck.handoff.v1","stepId":"' + stepId + '","action":"complete","targetRoleId":"","goal":"","reply":"已核对 \\`desktop/core/handoff.cjs\\` 与 \\\\`字面反斜杠\\\\` 和 \\\\\\`三反斜杠，并保留 \\"引号\\"。"}';
    assert.throws(() => JSON.parse(rawReceipt));
    return { text: rawReceipt, sessionId: 'antigravity-sess-1' };
  });
  const developer = engine.store.roles.find(r => r.id === 'developer');
  engine.saveRole({ ...developer, provider: 'antigravity' });
  const ids = await engine.send({ text: '@开发工程师 请核对说明并直接回复。' });
  const { run } = engine.resolve(ids);
  await waitFor(() => done(run));
  assert.equal(run.state, 'completed', run.error);
  assert.equal(run.steps.length, 1);
  const [step] = run.steps;
  assert.equal(step.output, '已核对 \\`desktop/core/handoff.cjs\\` 与 \\`字面反斜杠\\` 和 \\\\`三反斜杠，并保留 "引号"。');
  assert.equal(step.rawOutput, rawReceipt);
  assert.deepEqual(step.files, []);
});

test('engine rejects malformed delegate receipt with invalid backslash-backtick escape and never dispatches a child step', async t => {
  const { engine } = await fixture(t, async call => {
    const stepId = call.schema.properties.stepId.enum[0];
    return {
      text: '{"protocol":"agentdeck.handoff.v1","stepId":"' + stepId + '","action":"delegate","targetRoleId":"reviewer","goal":"核对改动","reply":"详见 \\`handoff.cjs\\`"}',
      sessionId: 'antigravity-sess-2',
    };
  });
  const ids = await engine.send({ text: '@开发工程师 请核对说明并按需协作。' });
  const { run } = engine.resolve(ids);
  await waitFor(() => done(run));
  assert.equal(run.state, 'failed');
  assert.match(run.error, /不完整/);
  assert.equal(run.steps.length, 1);
});
