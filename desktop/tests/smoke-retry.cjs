'use strict';

// Opt-in live Electron test using the two logged-in CLIs. The only files in
// the workspace are the order, its receipt, and the independent review input.
const {app, BrowserWindow} = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID, createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');

const profile = app.commandLine.getSwitchValue('user-data-dir');
const root = path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname, '../..'));
const output = process.env.AGENTDECK_SMOKE_OUTPUT;
if (!profile || !path.isAbsolute(profile) || !output || !path.isAbsolute(output)) throw new Error('An isolated profile and output directory are required.');
const scratch = path.dirname(profile);
if (path.dirname(scratch)!==path.resolve(os.tmpdir()) || !path.basename(scratch).startsWith('agentdeck-retry-smoke-') || path.basename(profile)!=='profile') throw new Error('Unexpected smoke profile path.');
if (fs.existsSync(path.join(profile,'workspace.sqlite'))) throw new Error('Use a fresh profile for each live test.');
const {Store} = require(path.join(root,'desktop/core/store.cjs'));
const project = path.join(scratch,'示例订单');
fs.mkdirSync(project);
const order = 'ORDER-'+randomUUID().slice(0,8)+'\n';
fs.writeFileSync(path.join(project,'order.txt'),order);
const store = new Store(path.join(profile,'workspace.sqlite'));
store.set('project',project);
for (const role of store.roles) {
  const reviewer = role.id==='reviewer';
  store.updateRole({...role,provider:reviewer?'antigravity':'codex',model:reviewer?'gemini-4-carbon':'gpt-6.2-sol',effort:'low'});
}
store.close();

app.on('browser-window-created',(_event,window)=>{window.show=()=>{};});
require(path.join(root,'desktop/main.cjs'));

async function waitFor(label,condition,timeout=180_000) {
  const deadline=Date.now()+timeout;
  while (Date.now()<deadline) {
    const result=await condition();
    if (result) return result;
    await delay(220);
  }
  throw new Error('Timed out: '+label);
}
const digest=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');

async function verify() {
  await app.whenReady();
  const window=await waitFor('window',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  const dom=(fn,...args)=>window.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const select=(id,value)=>dom((id,value)=>{
    const field=document.querySelector('[data-testid="'+id+'"]');
    field.value=value;
    field.dispatchEvent(new Event('change',{bubbles:true}));
  },id,value);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const run=async()=>(await snapshot()).threads[0]?.runs[0];
  await waitFor('task composer',()=>dom(()=>Boolean(document.querySelector('[data-testid=prompt]'))));
  await waitFor('application ready',async()=>(await snapshot()).tools.filter(t=>t.available).length===2);
  const task='@开发工程师 请将 order.txt 的完整内容逐字写入 receipt.txt，保留换行。你负责的交付文件只有 receipt.txt。写完后直接通过工作台的 review 回执交给审查员验收，再回来汇报。验收人员会独立提供 witness.txt。审查员请实际读取三个文件，只有 order.txt、receipt.txt、witness.txt 内容完全相同才通过，缺少验收凭据时返回 unverified。';
  await dom(text=>{
    const input=document.querySelector('[data-testid=prompt]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,text);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },task);
  await waitFor('send button',()=>dom(()=>document.querySelector('[data-testid=send]')?.disabled===false));
  await click('send');
  const first=await waitFor('first review',async()=>{const r=await run();return r && ['failed','completed','cancelled'].includes(r.state)?r:null;});
  const review=first.steps.find(s=>s.kind==='review');
  assert.equal(first.state,'failed',JSON.stringify(first.steps.map(s=>[s.kind,s.state,s.error])));
  assert.equal(review?.state,'failed',first.error);
  assert.ok(review.verdict==='unverified' || ['empty','region'].includes(review.failure?.kind),review.error);
  assert.equal(review.provider,'antigravity');
  assert.equal(fs.existsSync(path.join(project,'witness.txt')),false,'witness must come from the tester');
  const receipt=path.join(project,'receipt.txt');
  assert.equal(fs.readFileSync(receipt,'utf8'),order);
  const beforeHash=digest(receipt),beforeStamp=fs.statSync(receipt,{bigint:true}).mtimeNs;
  const writer=first.steps.find(s=>s.access==='write'&&s.files.includes('receipt.txt'));
  assert.ok(writer,'no recorded writer for receipt.txt');
  console.log(JSON.stringify({stage:'awaiting recovery',writer:writer.provider,reviewer:review.provider,reason:review.error}));

  const switchButton='switch-model-'+review.id;
  await waitFor('switch action',()=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')),switchButton));
  await click(switchButton);
  await dom(()=>document.querySelector('[data-testid=retry-model-dialog] button[aria-label="关闭"]').click());
  assert.equal((await run()).steps.find(s=>s.id===review.id).attempt,1,'closing the picker must not retry');
  await click(switchButton);
  await select('retry-provider','codex');
  await waitFor('model catalogue',()=>dom(()=>Array.from(document.querySelector('[data-testid=retry-model]')?.options||[]).some(o=>o.value==='gpt-6.2-sol')));
  await select('retry-model','gpt-6.2-sol');
  await waitFor('effort options',()=>dom(()=>Array.from(document.querySelector('[data-testid=retry-effort]')?.options||[]).some(o=>o.value==='low')));
  await select('retry-effort','low');
  await waitFor('selection',()=>dom(()=>document.querySelector('[data-testid=retry-effort]')?.value==='low' && document.querySelector('[data-testid=confirm-retry-model]')?.disabled===false));
  await dom(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
  const modalImage=(await window.webContents.capturePage()).toPNG();
  fs.writeFileSync(path.join(project,'witness.txt'),order,{flag:'wx'});
  await click('confirm-retry-model');
  const recovered=await waitFor('recovered run',async()=>{
    const r=await run();
    return r.steps.some(s=>s.id===review.id&&s.attempt===2) && ['completed','failed','cancelled'].includes(r.state)?r:null;
  });
  assert.equal(recovered.state,'completed',recovered.error);
  const second=recovered.steps.find(s=>s.id===review.id);
  assert.equal(second.provider,'codex');
  assert.equal(second.model,'gpt-6.2-sol');
  assert.equal(second.access,'read');
  assert.equal(second.verdict,'pass');
  assert.equal(second.attemptHistory.length,1);
  assert.equal(second.attemptHistory[0].provider,review.provider);
  assert.equal(second.attemptHistory[0].error,review.error);
  const stableWriter=recovered.steps.find(s=>s.id===writer.id);
  assert.deepEqual(stableWriter,writer,'recovery replayed or rewrote the writer step');
  assert.equal(digest(receipt),beforeHash);
  assert.equal(fs.statSync(receipt,{bigint:true}).mtimeNs,beforeStamp);
  const final=await snapshot();
  assert.equal(final.roles.find(r=>r.id==='reviewer').provider,'antigravity');
  const historyId='attempt-history-'+review.id;
  const history=await dom(id=>{
    const el=document.querySelector('[data-testid="'+id+'"]');
    el.querySelector('summary').click();
    return el.textContent;
  },historyId);
  assert.ok(history.includes('Antigravity')&&history.includes('Codex')&&history.includes(review.error));
  fs.mkdirSync(output,{recursive:true});
  fs.writeFileSync(path.join(output,'换模型重试.png'),modalImage);
  fs.writeFileSync(path.join(output,'续跑验收.json'),JSON.stringify({
    version:final.version,verifiedAt:new Date().toISOString(),scenario:'测试人员在首次验收后提供独立凭据，使用原步骤更换模型并继续。',
    writer:{provider:writer.provider,model:writer.model,attempt:stableWriter.attempt,file:'receipt.txt',sha256:beforeHash,modificationTimePreserved:true},
    firstReview:{provider:review.provider,model:review.model,verdict:review.verdict,failure:review.failure?.kind,error:review.error},
    secondReview:{provider:second.provider,model:second.model,access:second.access,verdict:second.verdict,attempt:second.attempt,output:second.output},
    runState:recovered.state,reviewerDefault:final.roles.find(r=>r.id==='reviewer').provider,
  },null,2)+'\n');
  console.log(JSON.stringify({stage:'completed',writerAttempts:stableWriter.attempt,reviewAttempts:second.attempt,verdict:second.verdict}));
}
verify().then(()=>app.quit(),error=>{console.error(error.stack);process.exitCode=1;app.quit();});
