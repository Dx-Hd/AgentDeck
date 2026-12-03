'use strict';

// Explicit, live smoke check. Run with Electron and an isolated --user-data-dir.
// It calls the user's logged-in CLIs; it is deliberately excluded from npm test.
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const syncFs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const output=process.env.AGENTDECK_SMOKE_OUTPUT;
const data=app.commandLine.getSwitchValue('user-data-dir');
if(!data || !path.basename(data).startsWith('agentdeck-v05-ui-') || !output || !path.isAbsolute(output)) throw new Error('Provide an isolated agentdeck-v05-ui-* data directory and AGENTDECK_SMOKE_OUTPUT.');
function log(value) {console.log(JSON.stringify(value));syncFs.appendFileSync(path.join(data,'smoke-events.jsonl'),JSON.stringify(value)+'\n');}
// Keep the test window off the user's desktop while exercising the real main,
// preload, IPC handlers, compiled React view and provider adapters.
app.on('browser-window-created',(_event,window)=>{window.show=()=>{};});
require('../main.cjs');

async function waitFor(fn,label,timeout=75_000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {const value=await fn();if(value)return value;await delay(250);}
  throw new Error('Timed out: '+label);
}
async function main() {
  await app.whenReady();
  const win=await waitFor(()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')),'main window');
  const evaluate=expression=>win.webContents.executeJavaScript(expression,true);
  const click=id=>evaluate(`document.querySelector('[data-testid="${id}"]').click()`);
  const value=(id,text)=>evaluate(`(()=>{const input=document.querySelector('[data-testid="${id}"]');input.value=${JSON.stringify(text)};input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const state=()=>evaluate('window.agentDeck.snapshot()');
  await waitFor(()=>evaluate('Boolean(document.querySelector("[data-testid=nav-tools]"))'),'React view');
  await waitFor(async()=>(await state()).tools.filter(t=>t.available).length===2,'official CLIs');
  await click('nav-tools');
  for(const [provider,model] of [['codex','gpt-6.2-sol'],['antigravity','gemini-4-carbon']]) {
    await waitFor(()=>evaluate(`Array.from(document.querySelector('[data-testid="check-model-${provider}"]')?.options||[]).some(o=>o.value===${JSON.stringify(model)})`),provider+' model catalogue');
    await value('check-model-'+provider,model);
    await delay(30);
    if(provider==='antigravity') {
      await click('check-'+provider);
      await waitFor(async()=>(await state()).connectionChecks[provider]?.status==='checking','checking state');
      await click('cancel-check-'+provider);
      await waitFor(async()=>(await state()).connectionChecks[provider]?.status==='cancelled','cancel receipt');
      log({check:'cancel and restore controls',provider,passed:true});
    }
    await click('check-'+provider);
    const result=await waitFor(async()=>{const r=(await state()).connectionChecks[provider];return r?.finishedAt&&r.status!=='checking'?r:null;},provider+' response');
    assert.equal(result.status,'passed',JSON.stringify(result));assert.equal(result.model,model);
    await waitFor(()=>evaluate(`document.querySelector('[data-testid="check-result-${provider}"]')?.textContent.includes('模型回复正常')`),'visible success');
    const selectedEffort=await evaluate(`document.querySelector('[data-testid="check-effort-${provider}"]').selectedOptions[0].textContent`);
    if(provider==='codex'&&result.effort==='max') assert.ok(selectedEffort.includes('最高'),selectedEffort);
    log({check:'real model response',provider,model:result.model,elapsed:result.durationMs,passed:true});
  }
  await value('check-model-antigravity','');await delay(40);
  assert.ok(await evaluate('document.querySelector("[data-testid=connection-antigravity]").textContent.includes("当前选择未实测")'));
  assert.ok(await evaluate('document.querySelector("[data-testid=check-result-antigravity]").classList.contains("previous")'));
  await value('check-model-antigravity','gemini-4-carbon');await delay(40);
  assert.ok(await evaluate('document.querySelector("[data-testid=check-result-antigravity]").classList.contains("passed")'));
  win.setSize(800,620);await delay(150);
  assert.ok(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),'narrow layout must not overflow');
  win.setSize(1340,1160);await delay(200);
  await fs.mkdir(output,{recursive:true});
  await fs.writeFile(path.join(output,'AgentDeck_0.5_连接实测.png'),(await win.webContents.capturePage()).toPNG());
  const final=await state();
  await fs.writeFile(path.join(output,'连接实测验证.json'),JSON.stringify({version:'0.5.0',verifiedAt:new Date().toISOString(),checks:final.connectionChecks,modelChangeDoesNotReuseResult:true,cancellationVerified:true,narrowLayoutVerified:true},null,2)+'\n');
  log({check:'compiled UI, IPC, real models, cancellation, stale result and narrow layout',passed:true});
}
main().then(()=>app.quit(),error=>{log({passed:false,error:error.stack});process.exitCode=1;app.quit();});
