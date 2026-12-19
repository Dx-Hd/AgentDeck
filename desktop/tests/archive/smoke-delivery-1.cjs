'use strict';

// node desktop/tests/smoke-delivery-1.cjs <release resources/app> <evidence folder>
// Two fresh Electron processes load the candidate's actual main, preload and renderer.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');

const sha=value=>createHash('sha256').update(value).digest('hex');
const fileHash=file=>sha(fs.readFileSync(file));
const readJSON=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const writeJSON=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const trialName=/^agentdeck-delivery-1-[0-9a-f]{32}$/;
const reportName='发布包交付回归.json';

function launcher() {
  const {spawnSync}=require('node:child_process');
  if(!process.argv[2] || !process.argv[3]) throw Error('Usage: node smoke-delivery-1.cjs <release resources/app> <evidence folder>');
  const bundle=fs.realpathSync(process.argv[2]);
  const output=path.resolve(process.argv[3]);
  assert.equal(readJSON(path.join(bundle,'package.json')).version,'1.0.0');
  const tmp=fs.realpathSync(os.tmpdir());
  const trial=path.join(tmp,'agentdeck-delivery-1-'+randomUUID().replaceAll('-',''));
  fs.mkdirSync(trial);
  try {
    const env={...process.env,AGENTDECK_DELIVERY_BUNDLE:bundle,ELECTRON_DISABLE_SECURITY_WARNINGS:'true'};
    for(const phase of ['first','restart']) {
      const args=[__filename,'--user-data-dir='+path.join(trial,'profile'),'--delivery-phase='+phase];
      const result=spawnSync(require('electron'),args,{env,stdio:'inherit',windowsHide:true,timeout:180000});
      assert.equal(result.status,0,'Electron '+phase+': '+String(result.error || result.signal || 'exit '+result.status));
    }
    const stage=path.join(trial,'evidence'),report=readJSON(path.join(stage,reportName));
    assert.equal(report.restart.verified,true);
    fs.mkdirSync(output,{recursive:true});
    for(const file of [reportName,...report.screenshots.map(s=>s.file)]) {
      assert.equal(path.basename(file),file);
      fs.copyFileSync(path.join(stage,file),path.join(output,file));
    }
    console.log('Evidence: '+path.join(output,reportName));
  } finally {
    const actual=fs.realpathSync(trial);
    if(path.dirname(actual)===tmp && trialName.test(path.basename(actual))) fs.rmSync(actual,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}
if(!process.versions.electron) {launcher();return;}

const {app,BrowserWindow,nativeTheme}=require('electron');
const bundle=fs.realpathSync(process.env.AGENTDECK_DELIVERY_BUNDLE);
const profile=app.commandLine.getSwitchValue('user-data-dir');
const trial=path.dirname(profile || '');
const phase=app.commandLine.getSwitchValue('delivery-phase');
const restart=phase==='restart';
const output=path.join(trial,'evidence');
const reportFile=path.join(output,reportName);
const database=path.join(profile,'workspace.sqlite');
if(!['first','restart'].includes(phase) || path.dirname(trial)!==fs.realpathSync(os.tmpdir()) ||
   !trialName.test(path.basename(trial)) || path.basename(profile)!=='profile' ||
   fs.existsSync(database)!==restart || fs.existsSync(reportFile)!==restart) {
  console.error('Invalid disposable delivery-test profile or phase.');app.exit(1);return;
}
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(trial,'sample');
const project=path.join(trial,'南山书店');
const cfg={
  project,file:'交付/发货单.txt',newFile:'交付/点收单.txt',legacyFile:'交付/旧版登记表.txt',
  fileMarker:'书目核对 B-17',replyMarker:'已核对单号 R-109',legacyMarker:'归档 L-09',
  upstream:'离库前请核对书名与装箱数量。',cases:{file:'SHIP-A17',reply:'SIGN-R109',created:'CHECK-N27',legacy:'ARCH-L09'},
};
cfg.oldText=cfg.fileMarker+'\n旧批次待交接。\n';
cfg.changedText=cfg.fileMarker+'\n'+cfg.upstream+'\n';
cfg.newText='新建点收单：共七箱。\n';
const toy='receipt-fixture',model='receipt-local',legacyId='legacy-existing-file';
const actualFile=rel=>path.join(project,...rel.split('/'));
const journalFile=path.join(trial,'invocations.jsonl');
const ledger=()=>fs.existsSync(journalFile)?fs.readFileSync(journalFile,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
const signatures=()=>Object.fromEntries(['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/core/delivery-check.cjs','desktop/core/engine.cjs','desktop/compiled/ui.js'].map(f=>[f,fileHash(path.join(bundle,f))]));
function seed() {
  fs.mkdirSync(path.join(project,'交付'),{recursive:true});
  fs.mkdirSync(output);
  fs.writeFileSync(actualFile(cfg.file),cfg.oldText);
  fs.writeFileSync(actualFile(cfg.legacyFile),cfg.legacyMarker+'\n');
  fs.copyFileSync(path.join(__dirname,'fixtures/delivery-1-cli.cjs'),path.join(trial,'adapter.cjs'));
  writeJSON(path.join(trial,'case.json'),cfg);
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const store=new Store(database);
  try {
    const at=Date.now()-60000;
    store.set('project',project);
    store.set('tools',{codex:path.join(trial,'no-codex.exe'),antigravity:path.join(trial,'no-agy.exe')});
    store.set('cliAdaptersV1',[{schemaVersion:1,protocol:'agentdeck-cli-v1',id:toy,name:'本机验收 CLI',description:'离线受控进程',
      executable:process.execPath,args:[path.join(trial,'adapter.cjs')],access:['read','write'],revision:randomUUID()}]);
    for(const role of [...store.roles]) store.updateRole({id:role.id,provider:toy,model,effort:'',access:role.access});
    // A 0.9 rule has no freshness field. Existing matching bytes should continue to pass.
    store.set('automations.v1',[{id:legacyId,createdAt:at,updatedAt:at,name:'旧版库存登记',project,roleId:'reviewer',
      text:'核对登记表并直接回复，任务代号 '+cfg.cases.legacy+'。',enabled:true,schedule:{type:'manual'},nextAt:null,
      zone:Intl.DateTimeFormat().resolvedOptions().timeZone,pending:null,history:[],acceptance:{path:cfg.legacyFile,contains:cfg.legacyMarker}}]);
  } finally {store.close();}
}
if(!restart) seed();
const report=restart?readJSON(reportFile):{
  version:readJSON(path.join(bundle,'package.json')).version,bundle,releaseSHA256:signatures(),electron:process.versions.electron,
  runner:'隐藏 Electron 窗口加载指定发布包；受控本机原生 CLI，独立临时 SQLite 与示例项目',checks:[],screenshots:[],scenarios:{},
};
assert.equal(report.version,'1.0.0');
assert.deepEqual(signatures(),report.releaseSHA256,'Two launches must use the same candidate');
nativeTheme.themeSource='light';
app.on('browser-window-created',(_event,w)=>{w.show=()=>{};});
let finished=false;
app.on('will-quit',event=>{if(!finished){event.preventDefault();console.error('Workbench exited before the smoke finished');app.exit(1);}});
require(path.join(bundle,'desktop/main.cjs'));

async function waitFor(label,read,ms=18000) {
  const until=Date.now()+ms;
  do {const value=await read();if(value) return value;await delay(60);} while(Date.now()<until);
  throw Error('等待超时：'+label);
}
function check(label) {report.checks.push(label);console.log('PASS '+label);}
function historyEvidence(run) {
  return {runId:run.id,state:run.state,acceptance:run.acceptance || run.source?.acceptance,
    baseline:run.deliveryBaseline || null,evidence:run.deliveryChecks,steps:run.steps.map(s=>({
      id:s.id,kind:s.kind,role:s.roleId,access:s.access,state:s.state,attempt:s.attempt,
      outputSHA256:sha(s.output || ''),remediation:s.deliveryRemediation || null,
    }))};
}
function originalSteps(run) {
  return run.steps.map(s=>({id:s.id,kind:s.kind,attempt:s.attempt,state:s.state,startedAt:s.startedAt,
    finishedAt:s.finishedAt,output:s.output,sessionId:s.sessionId,files:s.files}));
}

async function verify() {
  await app.whenReady();
  const w=await waitFor('发布包窗口',()=>BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith('/compiled/index.html')));
  w.webContents.setBackgroundThrottling(false);
  w.webContents.debugger.attach('1.3');
  await w.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>w.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const visible=id=>dom(id=>!!document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length,id);
  const click=async id=>{
    await waitFor(id,()=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return Boolean(el?.getClientRects().length && !el.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const value=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').value,id);
  const type=async(id,text)=>{
    await waitFor(id,()=>visible(id));
    await dom((id,text)=>{const el=document.querySelector('[data-testid="'+id+'"]');el.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,text);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,text);
  };
  const shot=async(file,target)=>{
    if(target) await dom(id=>document.querySelector('[data-testid="'+id+'"]')?.scrollIntoView({block:'nearest'}),target);
    await dom(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
    const image=await w.webContents.capturePage();
    assert.ok(!image.isEmpty());const bytes=image.toPNG();
    fs.writeFileSync(path.join(output,file),bytes);
    report.screenshots.push({file,sha256:sha(bytes),...image.getSize()});
  };
  const configured=async(spec)=>{
    await click('composer-verification');await waitFor('聊天验收条件',()=>visible('composer-verification-dialog'));
    await type('composer-verification-file',spec.path || '');
    await type('composer-verification-text',spec.contains || '');
    await type('composer-verification-reply',spec.replyContains || '');
    if(spec.freshness) await type('composer-verification-freshness',spec.freshness);
    if(spec.path===cfg.file) await shot('01-普通对话的交付条件.png','composer-verification-dialog');
    await click('composer-verification-save');
    await waitFor('条件写回本轮草稿',async()=>!(await visible('composer-verification-dialog')));
  };
  const submit=async(roles,prompt,spec)=>{
    await click('new-thread');
    for(const [id,name] of roles) {
      await click('insert-mention');await click('mention-'+id);
      await waitFor('选中 @'+name,async()=>(await value('prompt')).includes('@'+name+' '));
    }
    const mentions=await value('prompt');
    await type('prompt',mentions+prompt);
    await configured(spec);await click('send');
    return waitFor('普通输入框建立运行',async()=>{
      for(const thread of (await snapshot()).threads) {
        const run=thread.runs.find(item=>item.prompt?.endsWith(prompt));
        if(run) return {threadId:thread.id,runId:run.id};
      }
    });
  };
  const fromSnapshot=(state,ids)=>state.threads.find(t=>t.id===ids.threadId)?.runs.find(r=>r.id===ids.runId);
  const runWhen=(ids,predicate,label)=>waitFor(label,async()=>{
    const run=fromSnapshot(await snapshot(),ids);
    return run && predicate(run) && run;
  });
  const receipt=async(ids,state,minChecks)=>runWhen(ids,r=>r.state===state && r.deliveryChecks?.length>=minChecks,state+'回执 '+minChecks);
  const confirmRole=async(run,role)=>{
    const target=run.deliveryActions.targets.find(t=>t.roleId===role && (role!=='developer' || t.access==='write'));
    assert.ok(target,'Expected remediation target '+role);
    if(await visible('delivery-remediate-role')) await type('delivery-remediate-role',target.stepId);
    else assert.equal(run.deliveryActions.targets.length,1);
    return target;
  };
  await waitFor('本机测试适配器就绪',async()=>(await snapshot()).tools.some(t=>t.id===toy && t.available));
  assert.equal(w.isVisible(),false);
  const initial=await snapshot();
  assert.equal(initial.version,'1.0.0');assert.equal(initial.project,project);
  assert.ok(initial.tools.filter(t=>['codex','antigravity'].includes(t.id)).every(t=>!t.available));
  assert.ok(initial.roles.every(r=>r.provider===toy));
  if(!restart) {
    assert.equal(initial.threads.length,0);
    const file=await submit([['designer','交互设计师'],['developer','开发工程师']],
      '请先确认发货文案，再更新发货单。任务代号 '+cfg.cases.file+'。',{path:cfg.file,contains:cfg.fileMarker,freshness:'changed'});
    const failed=await receipt(file,'failed',1);
    assert.equal(failed.source?.kind,undefined);assert.equal(failed.acceptance.freshness,'changed');
    assert.equal(failed.deliveryBaseline.state,'present');assert.equal(failed.deliveryBaseline.sha256,sha(cfg.oldText));
    const miss=failed.deliveryChecks[0];
    assert.equal(miss.freshness,'unchanged');assert.deepEqual(miss.failureKinds,['file']);
    assert.equal(miss.sha256,fileHash(actualFile(cfg.file)));assert.ok(failed.steps.every(s=>s.state==='completed'));
    assert.deepEqual(failed.steps.map(s=>s.roleId),['manager','designer','developer','manager']);
    const beforeSteps=originalSteps(failed),beforeCalls=ledger().length;
    assert.deepEqual(ledger().map(c=>c.stage),['plan','designer','developer','summary']);
    await waitFor('显示旧文件与基线',async()=>await visible('delivery-baseline') && await visible('delivery-change'));
    await shot('02-旧文件未变未通过.png','delivery-receipt');
    await click('recheck-delivery');
    const duplicate=await receipt(file,'failed',2);
    assert.equal(duplicate.deliveryChecks[1].freshness,'unchanged');assert.equal(ledger().length,beforeCalls);
    const target=await confirmRole(duplicate,'developer');
    await click('delivery-remediate');
    const passed=await receipt(file,'completed',3);
    assert.deepEqual(passed.deliveryBaseline,failed.deliveryBaseline);
    assert.deepEqual(passed.deliveryChecks.slice(0,2),duplicate.deliveryChecks);
    assert.equal(passed.deliveryChecks.at(-1).freshness,'changed');
    assert.equal(fileHash(actualFile(cfg.file)),sha(cfg.changedText));assert.equal(passed.deliveryChecks.at(-1).sha256,sha(cfg.changedText));
    assert.deepEqual(originalSteps(passed).slice(0,beforeSteps.length),beforeSteps);
    assert.deepEqual(ledger().slice(beforeCalls).map(c=>[c.role,c.access]),[['developer','write']]);
    const added=passed.steps.slice(beforeSteps.length);
    assert.equal(added.length,1);assert.equal(added[0].deliveryRemediation.stepId,target.stepId);
    await shot('03-仅开发工程师补交通过.png','delivery-receipt');
    report.scenarios.file={...file,...historyEvidence(passed),oldSHA256:sha(cfg.oldText),actualSHA256:fileHash(actualFile(cfg.file))};
    check('普通输入框实际 @ 两个职位；旧文件含约定文字仍未通过；重查不派活，仅开发工程师补交后磁盘哈希变化');

    const created=await submit([['developer','开发工程师']],'请新建点收单，独立直接完成。任务代号 '+cfg.cases.created+'。',
      {path:cfg.newFile,freshness:'changed'});
    const made=await receipt(created,'completed',1);
    assert.equal(made.deliveryBaseline.state,'missing');assert.equal(made.deliveryChecks[0].freshness,'created');
    assert.equal(made.deliveryChecks[0].sha256,fileHash(actualFile(cfg.newFile)));assert.equal(fileHash(actualFile(cfg.newFile)),sha(cfg.newText));
    report.scenarios.created={...created,...historyEvidence(made)};
    check('不存在的交付目标由受控 CLI 实际新建，回执记录 created 与真实文件哈希');

    const reply=await submit([['reviewer','审查员']],'请只读核对发货单并附签收语句，直接回复。任务代号 '+cfg.cases.reply+'。',
      {replyContains:cfg.replyMarker});
    const omitted=await receipt(reply,'failed',1);
    assert.equal(omitted.steps[0].access,'read');assert.deepEqual(omitted.deliveryChecks[0].failureKinds,['reply']);
    assert.equal(omitted.deliveryChecks[0].replyMatched,false);assert.equal(omitted.deliveryChecks[0].replySHA256,sha(omitted.steps.at(-1).output));
    await shot('04-只读答复漏项.png','delivery-receipt');
    report.scenarios.reply={...reply,initial:historyEvidence(omitted)};
    report.beforeRestart={calls:ledger(),threads:initial.threads.length+3,files:{shipping:fileHash(actualFile(cfg.file)),created:fileHash(actualFile(cfg.newFile)),legacy:fileHash(actualFile(cfg.legacyFile))}};
    check('只读答复漏掉签收语句，回执保存缺项与实际回复摘要，关闭窗口前保留待补交状态');
  } else {
    assert.deepEqual(ledger(),report.beforeRestart.calls);assert.equal(initial.threads.length,report.beforeRestart.threads);
    const file=fromSnapshot(initial,report.scenarios.file),pending=fromSnapshot(initial,report.scenarios.reply);
    assert.deepEqual(file.deliveryChecks,report.scenarios.file.evidence);assert.deepEqual(file.deliveryBaseline,report.scenarios.file.baseline);
    assert.deepEqual(pending.deliveryChecks,report.scenarios.reply.initial.evidence);
    await click('thread-'+report.scenarios.reply.threadId);
    await waitFor('冷启恢复只读补交按钮',()=>visible('delivery-remediate'));
    const beforeCalls=ledger().length;
    const target=await confirmRole(pending,'reviewer');
    await click('delivery-remediate');
    const signed=await receipt(report.scenarios.reply,'completed',2);
    const second=signed.deliveryChecks.at(-1);
    assert.equal(second.replyMatched,true);assert.equal(second.replySHA256,sha(signed.steps.at(-1).output));
    assert.equal(signed.steps.at(-1).deliveryRemediation.stepId,target.stepId);
    assert.deepEqual(originalSteps(signed).slice(0,1),originalSteps(pending));
    assert.deepEqual(ledger().slice(beforeCalls).map(c=>[c.role,c.access,c.files]),[['reviewer','read',[]]]);
    assert.deepEqual({shipping:fileHash(actualFile(cfg.file)),created:fileHash(actualFile(cfg.newFile)),legacy:fileHash(actualFile(cfg.legacyFile))},report.beforeRestart.files);
    await shot('05-冷启动后只读补交通过.png','delivery-receipt');
    report.scenarios.reply.completed=historyEvidence(signed);
    check('第二次启动恢复两项文件证据和待补交答复；冷启动未重派，补交仅调用原只读职位且全部文件字节不变');

    await click('nav-automations');await click('automation-rule-'+legacyId);
    const oldRule=(await snapshot()).automations.rules.find(r=>r.id===legacyId);
    assert.equal(oldRule.acceptance.freshness,undefined);
    await click('automation-run-'+legacyId);
    const entry=await waitFor('旧规则执行完成',async()=>(await snapshot()).automations.rules.find(r=>r.id===legacyId)?.history.find(h=>h.state==='completed' && h.runId));
    await click('automation-open-'+entry.runId);await waitFor('旧规则回执',()=>visible('delivery-receipt'));
    const legacy=await receipt(entry,'completed',1);
    assert.equal(legacy.deliveryChecks[0].sha256,fileHash(actualFile(cfg.legacyFile)));
    assert.equal(fileHash(actualFile(cfg.legacyFile)),report.beforeRestart.files.legacy);
    assert.equal(legacy.source.id,legacyId);assert.equal(legacy.steps[0].access,'read');
    await shot('06-旧规则核验已有文件.png','delivery-receipt');
    report.scenarios.legacy={threadId:entry.threadId,...historyEvidence(legacy)};
    report.restart={verified:true,builtinsAvailable:initial.tools.filter(t=>['codex','antigravity'].includes(t.id) && t.available).map(t=>t.id),calls:ledger(),completedAt:new Date().toISOString()};
    check('正常页面手动运行 0.9 旧规则，既有匹配文件继续通过，文件未写入');
  }
  writeJSON(reportFile,report);
}
verify().then(()=>{finished=true;app.quit();}).catch(error=>{
  finished=true;console.error(error);console.error('Native fixture invocations:',JSON.stringify(ledger()));
  const w=BrowserWindow.getAllWindows()[0];
  if(!w || w.isDestroyed()){app.exit(1);return;}
  w.webContents.executeJavaScript('document.querySelector("main")?.innerText.slice(-1800)').then(text=>console.error(text)).finally(()=>app.exit(1));
});
