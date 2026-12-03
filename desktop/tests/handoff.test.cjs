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
  assert.equal(reviewOnly('全程只读，最后请同事只读验收。'), true);
  assert.equal(reviewOnly('用北架的方案分别修改《上架标签》和《归架位置》两份文本。'), false);
  assert.equal(reviewOnly('分别修改两个文件，但先别编辑目录说明。'), true);
  assert.equal(reviewOnly('别直接修改文件。'), true);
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
