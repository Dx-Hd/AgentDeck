'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow,dialog}=require('electron');

const profile=app.commandLine.getSwitchValue('user-data-dir');
const root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-named-browser-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || profile!==process.env.AGENTDECK_DATA_DIR ||
    [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) ||
    fs.existsSync(path.join(profile,'workspace.sqlite'))) {
  console.error('商城回归需要未使用的隔离测试目录。');app.exit(1);return;
}

async function wait(label,read,timeout=12000) {
  const end=Date.now()+timeout;
  do {
    const value=await read();
    if(value) return value;
    await delay(50);
  } while(Date.now()<end);
  throw new Error('等待超时：'+label);
}

async function driveWorkbench({ids,review,later,development,binding,summary,first,other,expectReview},fixture) {
  console.log('[Named browser] 打开工作台，旧草稿首次审查失败且只读汇总仍在排队');
  const providers=require(path.join(process.env.AGENTDECK_SMOKE_APP,'desktop','core','providers.cjs'));
  const createProviders=providers.createProviders;
  let cliDiscoveryCalls=0;
  // The mocked Codex transport uses Electron's executable as a stand-in.
  // Keep startup discovery from launching Electron with app-server arguments.
  fixture.mock.method(providers,'createProviders',(store,options)=>createProviders(store,{
    ...options,
    probeBuiltins:async overrides=>{
      assert.equal(overrides.codex,process.execPath);
      cliDiscoveryCalls++;
      return [{id:'codex',path:overrides.codex,available:true,detail:'Codex RPC fixture'}];
    },
  }));
  dialog.showErrorBox=(title,error)=>{console.error(title+'：'+error);app.exit(1);};
  require(path.join(process.env.AGENTDECK_SMOKE_APP,'desktop','main-named-browser-smoke.cjs'));
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`,true);
  const selector=id=>`[data-testid="${id}"]`;
  const click=query=>wait('点击 '+query,()=>dom(query=>{
    const el=document.querySelector(query);
    if(!el?.checkVisibility({visibilityProperty:true}) || el.disabled) return false;
    el.click();return true;
  },query));
  const exists=id=>dom(query=>Boolean(document.querySelector(query)),selector(id));
  const readValue=query=>dom(query=>document.querySelector(query)?.value,query);
  const edit=(query,value)=>dom((query,value)=>{
    const input=document.querySelector(query);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },query,value);
  const detail=()=>dom(ref=>window.agentDeck.threadDetail(ref),{threadId:ids.threadId});
  const oldRun=async()=>(await detail()).thread.runs.find(run=>run.id===ids.runId);
  const version=first.draftVersion;
  const acceptance=()=>dom(ref=>window.agentDeck.acceptNamedDraft(ref),{...ids,version});
  const retry=step=>dom(ref=>window.agentDeck.retry(ref),{...ids,stepId:step.id,expectedAttempt:step.attempt});
  const acceptButton=selector('named-draft-'+ids.runId)+' button';
  const openVerification=()=>click(`${selector('run-'+ids.runId)} [data-testid^="open-verification-${ids.runId}"]`);

  await wait('对话已有后续轮次',()=>exists('run-'+later.id));
  const initial=await oldRun();
  assert.equal(initial.namedDraft.state,'draft');
  assert.equal(initial.namedDraft.reviewStepId,undefined);
  assert.equal(initial.steps.find(step=>step.id===summary.id).state,'queued');
  assert.equal(initial.steps.find(step=>step.id===review.id).verdict,'unverified');
  assert.equal(await dom(query=>Boolean(document.querySelector(query)),acceptButton),false);
  const receipts=[{record:first,latest:true},{record:other,latest:true}];
  const reviewAgain=async({failedId}={})=>{
    expectReview(receipts);
    const attempt=(await oldRun()).steps.find(step=>step.id===review.id).attempt;
    await click(selector('retry-named-review-'+review.id));
    const reviewed=await wait('原轮次重新审查完成',async()=>{
      const run=await oldRun();
      const step=run.steps.find(step=>step.id===review.id);
      return step.attempt===attempt+1 && !['queued','running'].includes(run.state) && run;
    },25000);
    const result=reviewed.steps.find(step=>step.id===review.id);
    assert.equal(result.access,'read');
    assert.deepEqual(result.namedBrowserReview,{version,ids:receipts.map(({record})=>record.id)});
    const {directory,allowed,protected:protectedFiles}=reviewed.namedDraft;
    assert.deepEqual({directory,allowed,protected:protectedFiles},binding);
    assert.equal(result.executionScope.directory,binding.directory);
    const writers=reviewed.steps.filter(step=>step.access==='write');
    assert.deepEqual(writers.map(({id,attempt,startedAt,finishedAt})=>({id,attempt,startedAt,finishedAt})),
      [development].map(({id,attempt,startedAt,finishedAt})=>({id,attempt,startedAt,finishedAt})));
    const savedSummary=reviewed.steps.find(step=>step.id===summary.id);
    assert.equal(savedSummary.access,'read');
    assert.deepEqual(savedSummary.requestedProfile,{provider:summary.role.provider,model:summary.role.model,
      effort:summary.role.effort || ''});
    assert.equal(savedSummary.attempt,summary.attempt);
    if(failedId) {
      assert.equal(reviewed.state,'failed');
      assert.equal(result.verdict,'unverified');
      assert.ok(result.error.includes(failedId),result.error);
      assert.equal(savedSummary.state,'queued');
    } else {
      assert.equal(reviewed.namedDraft.state,'ready',reviewed.error);
      assert.equal(savedSummary.state,'completed');
      assert.ok(savedSummary.startedAt>=result.finishedAt);
      assert.equal(savedSummary.executionScope.directory,binding.directory);
      assert.deepEqual(savedSummary.executionScope.writableRoots,[]);
    }
  };

  await openVerification();
  await wait('修正前的当前失败回执可原样重跑',()=>dom(query=>{
    window.__namedDraftOldRerun=document.querySelector(query);
    return Boolean(window.__namedDraftOldRerun && !window.__namedDraftOldRerun.disabled);
  },selector('verification-rerun-'+first.id)));
  const editor=record=>selector('verification-correction-'+record.id)+' ';
  const correct=record=>click(selector('verification-correct-'+record.id));
  await correct(first);
  assert.equal(await readValue(editor(first)+selector('verification-correction-page')),'index.html');
  assert.equal(await readValue(editor(first)+selector('verification-step-selector-0')),'#stauts');
  await edit(editor(first)+selector('verification-step-selector-0'),'#status');
  await click(editor(first)+selector('verification-correction-cancel'));
  assert.deepEqual((await oldRun()).verifications.find(record=>record.id===first.id),first);
  assert.equal((await oldRun()).verifications.filter(record=>record.kind==='browser' && record.draftVersion===version).length,2);
  await correct(first);
  assert.equal(await readValue(editor(first)+selector('verification-step-selector-0')),'#stauts');
  const fix=async(record,input,value)=>{
    await edit(editor(record)+selector(input),value);
    await click(editor(record)+selector('verification-correction-submit'));
    const replacement=await wait('修正复测已保存',async()=>(await oldRun()).verifications.find(item=>
      item.correctsBrowserId===record.id && Number.isFinite(item.finishedAt)),20000);
    assert.equal(replacement.state,'passed',replacement.error);
    assert.ok(replacement.results.length && replacement.results.every(result=>result.state==='passed'));
    assert.equal(replacement.draftVersion,version);
    receipts.find(item=>item.record.id===record.id).latest=false;
    receipts.push({record:replacement,latest:true});
    return replacement;
  };
  const fixed=await fix(first,'verification-step-selector-0','#status');
  await wait('新回执显示来源',()=>exists('verification-correction-source-'+fixed.id));
  const originalResult=selector('verification-result-'+first.id+'-0');
  if(!await exists('verification-result-'+first.id+'-0')) await click(selector('verification-details-'+first.id));
  assert.ok(await wait('原失败步骤可查看',()=>dom(query=>document.querySelector(query)?.textContent.includes('#stauts'),originalResult)));
  await wait('历史失败回执不再提供修正入口',async()=>!await exists('verification-correct-'+first.id));
  await wait('历史失败回执不再提供重跑入口',async()=>!await exists('verification-rerun-'+first.id));
  const count=(await oldRun()).verifications.length;
  await dom(()=>{window.__namedDraftOldRerun.click();delete window.__namedDraftOldRerun;});
  const staleError=await dom(async ref=>{
    try {await window.agentDeck.verifyProject(ref);return '';}
    catch(error) {return error.message;}
  },{...ids,kind:'browser',browserRerunId:first.id});
  assert.match(staleError,/该计划最新的回执/u);
  assert.equal((await oldRun()).verifications.length,count);
  await click(selector('verification-rerun-'+fixed.id));
  const reran=await wait('当前修正回执原样重跑已保存',async()=>(await oldRun()).verifications.find(record=>
    record.rerunsBrowserId===fixed.id && Number.isFinite(record.finishedAt)),20000);
  assert.equal(reran.state,'passed',reran.error);
  assert.equal(reran.draftVersion,version);
  assert.deepEqual(reran.steps,fixed.steps);
  receipts.find(({record})=>record.id===fixed.id).latest=false;
  receipts.push({record:reran,latest:true});

  await assert.rejects(retry(development),/请选择失败或中断的步骤/u);
  await assert.rejects(retry(summary),/请选择失败或中断的步骤/u);
  await reviewAgain({failedId:other.id});
  await assert.rejects(acceptance(),/缺少当前草稿版本/u);
  assert.equal(await dom(query=>Boolean(document.querySelector(query)),acceptButton),false);
  await openVerification();
  await correct(other);
  assert.equal(await readValue(editor(other)+selector('verification-step-value-0')),'2');
  await fix(other,'verification-step-value-0','1');
  await assert.rejects(acceptance(),/缺少当前草稿版本/u);
  await reviewAgain();
  await click(selector('nav-board'));
  await click(selector('task-board-row-'+ids.runId)+'[data-state="adopt"]');
  await wait('从看板定位并展开原轮次的待采纳草稿',()=>dom(query=>document.querySelector(query)?.open,selector('named-draft-'+ids.runId)));
  await click(acceptButton);
  await wait('原轮次采纳',async()=>(await oldRun()).namedDraft.state==='adopted');
  assert.equal(await dom(async runId=>(await window.agentDeck.taskBoard()).some(row=>row.runId===runId),ids.runId),false);
  assert.equal((await detail()).thread.runs.at(-1).id,later.id);
  assert.ok(cliDiscoveryCalls>0,'The workbench must use the fixture CLI discovery.');
}

app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  fs.mkdirSync(profile,{recursive:true});
  const {checkNamedDraft}=require('./named-file-draft.test.cjs');
  const cleanup=[];
  const fixture={after:callback=>cleanup.push(callback),diagnostic:message=>console.log('[Named browser] '+message),
    mock:{method(target,key,replacement){
      const original=target[key];target[key]=replacement;
      cleanup.push(()=>{target[key]=original;});
    }}};
  const finish=async code=>{
    for(const callback of cleanup.reverse()) {
      try {await callback();} catch(error) {console.error(error);code=1;}
    }
    app.exit(code);
  };
  try {
    console.log('[Named browser] 开始真实 Chromium 商城回归');
    await checkNamedDraft(fixture,{profile,driveWorkbench:input=>driveWorkbench(input,fixture)});
    console.log('[Named browser] 旧轮次补测、只读审查和回执绑定通过');
  } catch(error) {
    console.error(error);
    await finish(1);
    return;
  }
  app.once('will-quit',event=>{event.preventDefault();void finish(0);});
  app.quit();
}).catch(error=>{console.error(error);app.exit(1);});
