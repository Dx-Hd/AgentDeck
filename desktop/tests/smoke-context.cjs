'use strict';

// Opt-in integration with a disposable Git repository and two real local CLIs.
// Run with Electron and a fresh isolated profile. Only these test sessions are compacted.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {DatabaseSync}=require('node:sqlite');

const profile=app.commandLine.getSwitchValue('user-data-dir');
const historical=app.commandLine.hasSwitch('verify-historical-context');
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
const scratch=path.dirname(profile || '.');
if(!profile || !path.isAbsolute(profile) || path.dirname(scratch)!==path.resolve(os.tmpdir()) ||
  !path.basename(scratch).startsWith('agentdeck-panel-smoke-') || path.basename(profile)!==(historical?'historical-profile':'profile') ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || (!historical && fs.existsSync(path.join(scratch,'示例商城')))) {
  console.error('Use a fresh isolated --user-data-dir inside an agentdeck-panel-smoke- temporary directory.');
  app.exit(1);
  return;
}
const project=path.join(scratch,'示例商城');
const fixture=path.join(project,'验收单.txt');
if(!historical) {
  fs.mkdirSync(project);
  execFileSync('git',['init','-q','-b','feature/context-panel',project],{windowsHide:true});
  fs.writeFileSync(fixture,'验收编号 DECK-'+randomUUID().slice(0,8)+'\n');
}
const marker=fs.readFileSync(fixture,'utf8').match(/^验收编号 (DECK-[a-f\d]{8})\n$/)[1];
const hash=()=>createHash('sha256').update(fs.readFileSync(fixture)).digest('hex');
const startHash=hash(),startTime=fs.statSync(fixture,{bigint:true}).mtimeNs;
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite'));
store.set('project',project);
for(const role of store.roles) {
  const agy=role.id==='designer';
  store.updateRole({...role,provider:agy?'antigravity':'codex',model:agy?'gemini-4-carbon':'gpt-6.2-sol',effort:'low'});
}
if(historical) {
  const source=new DatabaseSync(path.join(scratch,'profile','workspace.sqlite'),{readOnly:true});
  try {
    const rows=source.prepare('SELECT body FROM threads').all();
    assert.equal(rows.length,1);
    const thread=JSON.parse(rows[0].body);
    assert.equal(thread.project,project);
    assert.equal(thread.runs.length,2);
    assert.ok(thread.runs.every(run=>run.steps.length===1 && run.steps[0].output.includes(marker)));
    delete thread.sessionContexts; // 0.6 stored session IDs and delivery text, with no usage telemetry.
    store.save(thread);
  } finally {source.close();}
}
store.close();
app.on('browser-window-created',(_event,window)=>{window.show=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));

async function waitFor(label,read,maxMs=190000) {
  const deadline=Date.now()+maxMs;
  while(Date.now()<deadline) {
    const value=await read();
    if(value) return value;
    await delay(150);
  }
  throw new Error('等待超时 '+label);
}

async function verify() {
  await app.whenReady();
  const window=await waitFor('桌面窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')),12000);
  const dom=(fn,...args)=>window.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const current=async()=>(await snapshot()).threads[0];
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  const panelText=()=>dom(()=>document.querySelector('[data-testid=environment-panel]')?.innerText || '');
  const usageText=()=>dom(()=>document.querySelector('[data-testid=context-usage]')?.innerText || '');
  await waitFor('工具',async()=>(await snapshot()).tools.filter(tool=>tool.available).length===2);
  await waitFor('项目面板入口',()=>visible('toggle-inspector'),10000);
  assert.equal(await visible('environment-panel'),false);
  await click('toggle-inspector');
  await waitFor('打开面板后默认显示环境',()=>visible('environment-panel'),10000);
  await waitFor('本机 Git 分支',async()=>(await panelText()).includes('feature/context-panel'),10000);
  const environment=await dom(()=>window.agentDeck.environment({}));
  assert.equal(environment.directory,project);
  assert.equal(environment.git.kind,'main');
  const evidence={version:(await snapshot()).version,environment:{workspace:environment.workspace,git:environment.git.kind,branch:environment.git.branch},sessions:{}};
  const output=path.join(scratch,'验证');
  fs.mkdirSync(output,{recursive:true});
  async function send(name,count) {
    await dom(text=>{
      const box=document.querySelector('[data-testid=prompt]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(box,text);
      box.dispatchEvent(new Event('input',{bubbles:true}));
    },'@'+name+' 请只读打开项目里的「验收单.txt」，直接回复验收编号。文件保持原样，禁止二次委派。');
    await waitFor('发送可用',()=>dom(()=>document.querySelector('[data-testid=send]')?.disabled===false),8000);
    await click('send');
    const run=await waitFor(name+'执行',async()=>{
      const thread=await current(),last=thread?.runs.at(-1);
      return thread?.runs.length===count && !['queued','running'].includes(last.state) ? last : null;
    });
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.steps.length,1);
    const step=run.steps[0];
    assert.ok(step.output.includes(marker),name+' 未回报真实验收编号');
    assert.ok(step.contextUsage?.used>0 && step.contextUsage.capacity>0,name+' 缺少 CLI 真实计数');
    assert.ok(step.canCompact && step.sessionId);
    return step;
  }
  async function focusStep(step) {
    if(!await visible('environment-panel')) await click('panel-tab-environment');
    await dom(id=>{
      const select=document.querySelector('[data-testid=environment-session]');
      if(!select || select.tagName!=='SELECT') return false;
      const option=[...select.options].find(o=>o.value===id || o.value.endsWith(id));
      if(!option) return false;
      select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}));
      return true;
    },step.id);
    const providerName=step.provider==='codex'?'Codex':'Antigravity';
    await waitFor('选中 '+step.roleName,()=>dom(provider=>document.querySelector('[data-testid=environment-tool]')?.innerText.includes(provider),providerName),8000);
  }
  async function capturePanel() {
    await dom(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
    const rect=await dom(()=>{
      const panel=document.querySelector('[data-testid=environment-panel]');
      const rail=document.querySelector('[data-testid=project-panel]').getBoundingClientRect();
      const git=document.querySelector('[data-testid=environment-git] .environment-tag').getBoundingClientRect();
      const bottom=panel.querySelector('.environment-context').getBoundingClientRect().bottom;
      return {overflow:panel.scrollWidth-panel.clientWidth,badgeFits:git.right<=rail.right && git.width>0,
        x:Math.ceil(rail.left),y:Math.ceil(rail.top),width:Math.floor(rail.width),height:Math.ceil(bottom-rail.top+25)};
    });
    assert.ok(rect.overflow<2 && rect.badgeFits,JSON.stringify(rect));
    const {x,y,width,height}=rect;
    fs.writeFileSync(path.join(output,'环境侧栏.png'),(await window.webContents.capturePage({x,y,width,height})).toPNG());
    fs.writeFileSync(path.join(output,'环境与上下文.png'),(await window.webContents.capturePage()).toPNG());
  }
  if(historical) {
    const thread=await current();
    await click('thread-'+thread.id);
    const previous=JSON.parse(fs.readFileSync(path.join(output,'环境与压缩验收.json'),'utf8'));
    const restored={};
    for(const {steps:[step]} of thread.runs) {
      await focusStep(step);
      assert.equal(step.contextUsage,undefined);
      await waitFor('旧版任务补读入口',()=>visible('read-context'),10000);
      await click('read-context');
      const measured=await waitFor('旧会话用量 '+step.provider,async()=>{
        const refreshed=(await current()).runs.flatMap(run=>run.steps).find(item=>item.id===step.id);
        return refreshed.contextUsage && refreshed.canCompact?refreshed:null;
      },35000);
      assert.equal(measured.sessionId,step.sessionId);
      assert.equal(measured.output,step.output);
      assert.deepEqual(measured.contextUsage,previous.sessions[step.provider].after);
      restored[step.provider]=measured.contextUsage;
    }
    await focusStep(thread.runs[0].steps[0]);
    await waitFor('上下文百分比',async()=>(await usageText()).includes('%'),10000);
    await capturePanel();
    assert.equal((await current()).runs.length,2);
    const file=path.join(output,'环境与压缩验收.json');
    previous.historicalRead=restored;
    fs.writeFileSync(file,JSON.stringify(previous,null,2)+'\n');
    console.log('HISTORICAL_PANEL_OK '+JSON.stringify(restored));
    return;
  }
  async function compact(step) {
    await focusStep(step);
    const before=step.contextUsage,originalOutput=step.output;
    await waitFor('压缩可用',()=>dom(()=>document.querySelector('[data-testid=context-compact]')?.disabled===false),10000);
    if(step.provider==='codex') {
      await capturePanel();
    }
    await click('context-compact');
    await waitFor('压缩中锁定重复点击',()=>dom(()=>{
      const button=document.querySelector('[data-testid=context-compact]');
      return button?.disabled && button.textContent.includes('压缩中');
    }),8000);
    const after=await waitFor('官方压缩回执 '+step.provider,async()=>{
      const th=await current();
      const actual=th.runs.flatMap(r=>r.steps).find(s=>s.id===step.id);
      return actual.compaction && actual.compaction.state!=='running'?actual:null;
    },260000);
    assert.equal(after.compaction.state,'completed',after.compaction.error);
    assert.equal(after.sessionId,step.sessionId);
    assert.equal(after.attempt,1);assert.equal(after.output,originalOutput);
    evidence.sessions[step.provider]={model:step.model,before,after:after.contextUsage || null,compaction:after.compaction.state,sameSession:true,deliveryPreserved:true};
    console.log(JSON.stringify({provider:step.provider,...evidence.sessions[step.provider]}));
  }
  const codex=await send('审查员',1);
  const agy=await send('交互设计师',2);
  await compact(codex);
  assert.deepEqual((await current()).runs[1].steps[0].contextUsage,agy.contextUsage);
  await compact(agy);
  const finished=await current();
  assert.equal(finished.runs.length,2);
  assert.equal(hash(),startHash);
  assert.equal(fs.statSync(fixture,{bigint:true}).mtimeNs,startTime);
  evidence.projectFileUnchanged=true;evidence.verifiedAt=new Date().toISOString();
  fs.writeFileSync(path.join(output,'环境与压缩验收.json'),JSON.stringify(evidence,null,2)+'\n');
  console.log('PANEL_SMOKE_OK');
}
verify().then(()=>app.quit(),err=>{console.error(err.stack);process.exitCode=1;app.quit();});
