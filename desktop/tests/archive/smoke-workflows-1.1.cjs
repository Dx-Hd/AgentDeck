'use strict';

// node desktop/tests/smoke-workflows-1.1.cjs <release resources/app> <evidence folder>
// Test data stays in a disposable directory. Both Electron launches use the packaged application.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const trialName=/^agentdeck-workflows-11-[a-f0-9]{32}$/;
const reportName='流程发布包验收.json';
const readJSON=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const saveJSON=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n');
const hash=value=>createHash('sha256').update(value).digest('hex');
const digest=file=>hash(fs.readFileSync(file));

function launch() {
  if(!process.argv[2] || !process.argv[3]) throw Error('Provide release resources/app and evidence folder');
  const bundle=fs.realpathSync(process.argv[2]),output=path.resolve(process.argv[3]);
  assert.equal(readJSON(path.join(bundle,'package.json')).version,'1.1.0');
  const tmp=fs.realpathSync(os.tmpdir());
  const trial=path.join(tmp,'agentdeck-workflows-11-'+randomUUID().replaceAll('-',''));
  fs.mkdirSync(trial);
  try {
    const env={...process.env,AGENTDECK_WORKFLOW_BUNDLE:bundle,AGENTDECK_FIXTURE_NODE:fs.realpathSync(process.execPath),ELECTRON_DISABLE_SECURITY_WARNINGS:'true'};
    for(const phase of ['first','restart']) {
      const args=[__filename,'--user-data-dir='+path.join(trial,'profile'),'--workflow-phase='+phase];
      const result=require('node:child_process').spawnSync(require('electron'),args,{env,stdio:'inherit',windowsHide:true,timeout:180000});
      assert.equal(result.status,0,phase+' '+String(result.error || result.signal || 'exit '+result.status));
    }
    const stage=path.join(trial,'evidence'),report=readJSON(path.join(stage,reportName));
    assert.ok(report.restart.verified);
    fs.mkdirSync(output,{recursive:true});
    for(const name of [reportName,...report.screenshots.map(s=>s.file)]) {
      assert.equal(path.basename(name),name);fs.copyFileSync(path.join(stage,name),path.join(output,name));
    }
    console.log('Evidence: '+path.join(output,reportName));
  } finally {
    const resolved=fs.realpathSync(trial);
    if(path.dirname(resolved)===tmp && trialName.test(path.basename(resolved))) fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:150});
  }
}
if(!process.versions.electron){launch();return;}

const {app,BrowserWindow,dialog,nativeTheme}=require('electron');
const bundle=fs.realpathSync(process.env.AGENTDECK_WORKFLOW_BUNDLE);
const profile=app.commandLine.getSwitchValue('user-data-dir');
const trial=path.dirname(profile || ''),phase=app.commandLine.getSwitchValue('workflow-phase');
const restart=phase==='restart',stage=path.join(trial,'evidence'),reportFile=path.join(stage,reportName);
const database=path.join(profile,'workspace.sqlite');
if(!['first','restart'].includes(phase) || path.dirname(trial)!==fs.realpathSync(os.tmpdir()) || !trialName.test(path.basename(trial)) ||
   path.basename(profile)!=='profile' || fs.existsSync(database)!==restart || fs.existsSync(reportFile)!==restart) {
  console.error('Unexpected workflow smoke profile or phase');app.exit(1);return;
}
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(trial,'samples');
const cfg={
  origin:path.join(trial,'南山书店'),subject:path.join(trial,'东河书店'),
  originFile:'交付/南山发货清单.txt',manualFile:'交付/东河发货清单.txt',ruleFile:'交付/东河每日点收.txt',
  sourceDate:'2024-04-09',marker:'清点依据 书目总账 Q-11',flowName:'书店批次交接',ruleName:'东河每日点收',
  sourceProbe:'WF11-READ-ONLY-REFERENCE',sourceReply:'来源复核已签认 WF-11',
};
const localDay=value=>{const d=new Date(value);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-');};
const calls=()=>{const file=path.join(trial,'calls.jsonl');return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];};
function tree(root,dir=root) {
  const list=[];
  for(const node of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))) {
    const file=path.join(dir,node.name);
    if(node.isDirectory()){list.push(...tree(root,file));continue;}
    const st=fs.statSync(file);
    list.push({path:path.relative(root,file).replaceAll('\\','/'),bytes:st.size,mtime:st.mtimeMs,sha256:digest(file)});
  }
  return list;
}
const releaseFiles=['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/core/workflows.cjs','desktop/core/engine.cjs',
  'desktop/core/automations.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css'];
const releaseDigest=()=>Object.fromEntries(releaseFiles.map(name=>[name,digest(path.join(bundle,name))]));
function seed() {
  fs.mkdirSync(stage);
  for(const root of [cfg.origin,cfg.subject]) {
    fs.mkdirSync(path.join(root,'交付'),{recursive:true});
    fs.writeFileSync(path.join(root,'README.md'),path.basename(root)+'的独立工作区。\n');
  }
  cfg.origin=fs.realpathSync(cfg.origin);cfg.subject=fs.realpathSync(cfg.subject);
  saveJSON(path.join(trial,'case.json'),cfg);
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const store=new Store(database);
  try {
    store.set('project',cfg.origin);
    store.set('tools',{codex:path.join(trial,'no-codex.exe'),antigravity:path.join(trial,'no-agy.exe')});
    const adapters=['reader','writer'].map(name=>{
      const writer=name==='writer',script=path.join(trial,name+'.cjs');
      fs.copyFileSync(path.join(__dirname,'fixtures/workflow-1.1-cli.cjs'),script);
      return {schemaVersion:1,protocol:'agentdeck-cli-v1',id:'workflow-'+name,name:writer?'书店交付 CLI':'书目校对 CLI',
        description:'离线验收适配器',executable:fs.realpathSync(writer?process.execPath:process.env.AGENTDECK_FIXTURE_NODE),
        args:[script],access:writer?['read','write']:['read'],revision:randomUUID()};
    });
    assert.notEqual(adapters[0].executable.toLowerCase(),adapters[1].executable.toLowerCase());
    store.set('cliAdaptersV1',adapters);
    for(const role of [...store.roles]) {
      const writer=role.id==='developer';
      store.updateRole({id:role.id,access:role.access,provider:writer?'workflow-writer':'workflow-reader',model:writer?'local-author':'local-reader',effort:''});
    }
  } finally {store.close();}
}
if(!restart) seed();
const report=restart?readJSON(reportFile):{version:readJSON(path.join(bundle,'package.json')).version,bundle,releaseSHA256:releaseDigest(),
  electron:process.versions.electron,runner:'隐藏 Electron 加载指定发布包，两个独立离线原生 CLI、独立 SQLite 和两个一次性项目',checks:[],screenshots:[],runs:{}};
assert.equal(report.version,'1.1.0');
assert.deepEqual(releaseDigest(),report.releaseSHA256);
const pickers=[];
dialog.showOpenDialog=async(_parent,options)=>{
  assert.ok(options.properties?.includes('openDirectory'),'Unexpected picker '+options.title);
  pickers.push(options.title);return {canceled:false,filePaths:[cfg.subject]};
};
nativeTheme.themeSource='light';
app.on('browser-window-created',(_event,w)=>{w.show=()=>{};});
let finished=false;
app.on('will-quit',event=>{if(!finished){event.preventDefault();console.error('Workbench quit before verification');app.exit(1);}});
require(path.join(bundle,'desktop/main.cjs'));

async function waitFor(label,fn,ms=18000) {
  const limit=Date.now()+ms;
  do {const value=await fn();if(value)return value;await delay(55);} while(Date.now()<limit);
  throw Error('等待超时：'+label);
}
function check(label){report.checks.push(label);console.log('PASS '+label);}
function record(thread,run) {
  return {threadId:thread.id,runId:run.id,project:thread.project,state:run.state,source:run.source || null,workflow:run.workflow || null,
    acceptance:run.acceptance || run.source?.acceptance,prompt:run.prompt,baseline:run.deliveryBaseline || null,evidence:run.deliveryChecks,
    steps:run.steps.map(s=>({id:s.id,role:s.roleId,kind:s.kind,access:s.access,provider:s.provider,dependsOn:s.dependsOn,outputSHA256:hash(s.output || '')}))};
}
function compareReplay(flow,thread,run,target,date,start) {
  assert.equal(thread.project,cfg.subject);assert.equal(run.workflow.id,flow.id);assert.equal(run.state,'completed');
  assert.ok(!run.steps.some(s=>s.kind==='plan'),'A replay introduced a new planning step');
  assert.deepEqual(run.steps.map(s=>[s.roleId,s.kind,s.access]),flow.steps.map(s=>[s.roleId,s.kind,s.access]));
  for(const [i,s] of flow.steps.entries()){
    const expected=s.dependsOn.map(id=>run.steps[flow.steps.findIndex(x=>x.id===id)].id);
    assert.deepEqual(run.steps[i].dependsOn,expected);
  }
  const spec=run.acceptance || run.source?.acceptance;
  assert.deepEqual([spec.path,spec.contains,spec.replyContains,spec.freshness],[target,cfg.marker,'交付签认 '+date,'changed']);
  const last=run.deliveryChecks.at(-1);
  assert.equal(last.state,'passed');assert.equal(last.replyMatched,true);assert.equal(last.freshness,'created');
  assert.equal(last.sha256,digest(path.join(cfg.subject,target)));
  const actions=calls().slice(start);
  assert.deepEqual(actions.map(c=>c.role),flow.steps.map(s=>s.roleId));
  assert.ok(actions.every(c=>c.project===cfg.subject && c.target===target && c.date===date));
  assert.ok(actions.some(c=>c.id==='workflow-reader' && c.stage==='copy') && actions.some(c=>c.id==='workflow-writer' && c.stage==='write'));
  assert.ok(!run.prompt.includes(cfg.originFile) && !run.prompt.includes(cfg.origin));
  assert.ok(fs.readFileSync(path.join(cfg.subject,target),'utf8').includes(path.basename(cfg.subject)+'已核对书名与箱数'));
  assert.deepEqual(tree(cfg.origin),report.originAfterSource,'The original project was changed by replay');
}

async function verify(){
  await app.whenReady();
  const win=await waitFor('发布窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  win.webContents.debugger.attach('1.3');
  await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const visible=id=>dom(id=>!!document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length,id);
  const click=async id=>{
    await waitFor(id,()=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return Boolean(el?.getClientRects().length && !el.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const val=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.value,id);
  const type=async(id,text)=>{
    await waitFor(id,()=>visible(id));
    await dom((id,text)=>{const el=document.querySelector('[data-testid="'+id+'"]');el.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,text);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,text);
  };
  const shot=async(name,target)=>{
    if(target) await dom(id=>document.querySelector('[data-testid="'+id+'"]')?.scrollIntoView({block:'nearest'}),target);
    await dom(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
    const img=await win.webContents.capturePage();assert.ok(!img.isEmpty());
    const file=name+'.png',bytes=img.toPNG();fs.writeFileSync(path.join(stage,file),bytes);
    report.screenshots.push({file,sha256:hash(bytes),...img.getSize()});
  };
  const completed=(label,find)=>waitFor(label,async()=>{
    for(const thread of (await snapshot()).threads) {
      const run=thread.runs.find(r=>find(r,thread));
      if(!run)continue;
      if(['failed','interrupted','cancelled'].includes(run.state)) throw Error(label+' '+run.state+' '+(run.error || JSON.stringify(run.deliveryChecks)));
      if(run.state==='completed' && run.deliveryChecks?.length)return {thread,run};
    }
  });
  const library=async id=>{await click('nav-workflows');await click('workflow-item-'+id);};
  await waitFor('两个本机测试 CLI 就绪',async()=>(await snapshot()).tools.filter(t=>['workflow-reader','workflow-writer'].includes(t.id) && t.available).length===2);
  const initial=await snapshot();
  assert.equal(initial.version,'1.1.0');assert.equal(win.isVisible(),false);
  assert.ok(initial.tools.filter(t=>['codex','antigravity'].includes(t.id)).every(t=>!t.available));
  if(!restart){
    assert.equal(initial.threads.length,0);assert.deepEqual(initial.workflows,[]);
    await click('new-thread');
    for(const [role,name] of [['designer','交互设计师'],['developer','开发工程师']]){
      await click('insert-mention');await click('mention-'+role);
      await waitFor('写入 @'+name,async()=>(await val('prompt')).includes('@'+name+' '));
    }
    const mentions=await val('prompt');
    const instruction='请先提供一条交接文案，再把它和核对标记写入登记表。';
    await type('prompt',mentions+instruction+'项目='+cfg.origin+'。目标文件='+cfg.originFile+'。批次日期='+cfg.sourceDate+'。');
    await click('composer-verification');
    await type('composer-verification-file',cfg.originFile);
    await type('composer-verification-freshness','changed');
    await type('composer-verification-text',cfg.marker);await type('composer-verification-reply','交付签认 '+cfg.sourceDate);
    await click('composer-verification-save');await click('send');
    const source=await completed('双 CLI 完成原对话',r=>!r.source && r.prompt.includes(cfg.originFile));
    assert.deepEqual(calls().map(c=>c.stage),['plan','copy','write','summary']);
    assert.equal(new Set(calls().map(c=>c.native)).size,2);
    assert.equal(source.run.deliveryChecks[0].sha256,digest(path.join(cfg.origin,cfg.originFile)));
    report.runs.original=record(source.thread,source.run);report.originAfterSource=tree(cfg.origin);
    await shot('01-双职位完成原始交付','delivery-receipt');
    await click('workflow-capture-'+source.run.id);await waitFor('存为流程',()=>visible('workflow-save-dialog'));
    const inferredPrompt=await val('workflow-template');
    for(const slot of ['project','filename','date']) assert.ok(inferredPrompt.includes('{{'+slot+'}}'),'Missing converted parameter '+slot);
    assert.equal(await val('workflow-file-template'),'交付/{{filename}}');
    assert.equal(await val('workflow-reply-template'),'交付签认 {{date}}');
    await type('workflow-name',cfg.flowName);
    const promptTemplate=mentions+instruction+'项目={{project}}。目标文件=交付/{{filename}}。批次日期={{date}}。';
    await type('workflow-template',promptTemplate);
    await type('workflow-file-template','交付/{{filename}}');await type('workflow-text-template',cfg.marker);await type('workflow-reply-template','交付签认 {{date}}');
    await dom(()=>{document.querySelector('[data-testid="workflow-save-dialog"] .dialog-body').scrollTop=0;});
    await shot('02-保存职位步骤和验收模板','workflow-name');
    await click('workflow-save');
    const flow=await waitFor('模板已持久化',async()=>(await snapshot()).workflows.find(f=>f.name===cfg.flowName));
    assert.deepEqual(flow.source,{threadId:source.thread.id,runId:source.run.id});
    assert.ok(!flow.steps.some(s=>s.kind==='plan'));assert.deepEqual(flow.steps.filter(s=>s.roleId!=='manager').map(s=>s.roleId),['designer','developer']);
    assert.ok(flow.steps.some(s=>s.roleId==='developer' && s.goal.includes('{{filename}}')),'Captured writing goal retained the old file');
    assert.ok(!JSON.stringify(flow.steps).includes(cfg.originFile));
    assert.deepEqual(new Set(flow.parameters.map(p=>p.id)),new Set(['project','filename','date']));
    assert.equal(flow.acceptance.freshness,'changed');
    report.template=flow;
    check('两个不同的原生 CLI 完成真实普通对话，经聊天中的存为流程保留依赖、权限和交付条件');
    await library(flow.id);
    await click('workflow-choose-project');
    await waitFor('选中第二个项目',async()=>(await val('workflow-project'))===cfg.subject);
    assert.equal(pickers.length,1);
    assert.equal(await val('workflow-value-date'),localDay(Date.now()));
    await type('workflow-value-filename',path.basename(cfg.manualFile));
    await waitFor('运行预览使用第二个项目、文件和实际日期',()=>dom((root,file,date)=>{
      const text=document.querySelector('[data-testid="workflow-plan"]')?.innerText || '';
      return text.includes(root) && text.includes(file) && text.includes(date) && !text.includes('{{filename}}');
    },cfg.subject,cfg.manualFile,localDay(Date.now())));
    await shot('03-换项目和交付文件','workflow-run');
    const start=calls().length;
    await click('workflow-run');
    const manual=await completed('直接按模板完成',r=>r.source?.kind==='workflow' && r.source.id===flow.id);
    compareReplay(flow,manual.thread,manual.run,cfg.manualFile,localDay(manual.run.createdAt),start);
    report.runs.manual=record(manual.thread,manual.run);
    await waitFor('直接运行可回到流程来源',()=>visible('source-workflow'));
    await shot('04-新项目直接运行并验收','delivery-receipt');
    await click('source-workflow');await waitFor('来源定位到流程库',()=>visible('workflow-automate'));
    check('换项目和文件后仅重放固定步骤，两种 CLI 按依赖交接，磁盘哈希与原项目全量快照一致');
    await type('workflow-value-filename',path.basename(cfg.ruleFile));
    await click('workflow-automate');
    await waitFor('绑定流程的自动化编辑器',()=>visible('automation-workflow'));
    assert.equal(await val('automation-workflow'),flow.id);
    assert.equal(await val('automation-workflow-value-filename'),path.basename(cfg.ruleFile));
    assert.equal(await val('automation-project'),cfg.subject);
    await type('automation-name',cfg.ruleName);await type('automation-project',cfg.subject);
    await type('automation-workflow-value-filename',path.basename(cfg.ruleFile));await type('automation-type','manual');
    await shot('05-自动化绑定模板参数','automation-workflow');
    await click('automation-save');
    const rule=await waitFor('保存关联规则',async()=>(await snapshot()).automations.rules.find(r=>r.name===cfg.ruleName));
    assert.equal(rule.workflow.id,flow.id);assert.equal(rule.workflow.values.filename,path.basename(cfg.ruleFile));
    assert.ok(!Object.hasOwn(rule.workflow.values,'date'),'Local date must be evaluated at execution');
    assert.equal(rule.project,cfg.subject);assert.equal(rule.history.length,0);
    const count=calls().length;await click('automation-run-'+rule.id);
    const auto=await completed('自动化按其绑定模板执行',r=>r.source?.kind==='automation' && r.source.id===rule.id);
    const bound=(await snapshot()).automations.rules.find(r=>r.id===rule.id);
    const event=bound.history.find(h=>h.runId===auto.run.id);
    assert.equal(event.threadId,auto.thread.id);assert.equal(event.trigger,'manual');assert.equal(event.state,'completed');
    const at=localDay(event.at);
    compareReplay(flow,auto.thread,auto.run,cfg.ruleFile,at,count);
    assert.equal(auto.run.source.workflowId,flow.id);assert.equal(auto.run.source.occurrence,event.occurrence);
    assert.notEqual(at,cfg.sourceDate);
    report.runs.automation=record(auto.thread,auto.run);report.rule={id:rule.id,workflow:rule.workflow,project:rule.project,history:bound.history};
    report.date={source:cfg.sourceDate,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,triggerAt:event.at,local:at,utc:new Date(event.at).toISOString().slice(0,10)};
    await click('automation-open-'+event.runId);await waitFor('自动化任务关联两个来源',async()=>await visible('source-workflow') && await visible('source-automation'));
    await shot('06-自动化交付和本地日期','source-workflow');
    check('从同一流程保存自动化，手动运行按触发时本地日期展开，规则、模板与真实对话双向关联');

    const plugin='workspace-review',command='review-changes';
    const openPlugin=async()=>{
      await click('nav-plugins');await click('plugin-select-'+plugin);await click('plugin-command-'+command);
      await type('plugin-input-focus',cfg.sourceProbe+'，给出本轮签认。');
    };
    async function saveSource(origin,label) {
      const name=label+'来源复核';
      await click('workflow-capture-'+origin.run.id);await type('workflow-name',name);await click('workflow-save');
      const flow=await waitFor(label+'成功对话已存为流程',async()=>(await snapshot()).workflows.find(f=>f.name===name));
      assert.deepEqual(flow.source,{threadId:origin.thread.id,runId:origin.run.id});
      assert.equal(flow.steps.length,1);assert.equal(flow.steps[0].roleId,'reviewer');
      assert.equal(flow.acceptance.replyContains,cfg.sourceReply);
      return flow;
    }
    await click('new-thread');await openPlugin();await click('plugin-compose');await waitFor('插件草稿进入对话',()=>visible('send'));
    await click('composer-verification');await type('composer-verification-reply',cfg.sourceReply);await click('composer-verification-save');await click('send');
    const plug=await completed('插件命令完成只读签认',r=>r.source?.kind==='plugin' && r.prompt.includes(cfg.sourceProbe));
    assert.ok(plug.run.source.commands.some(ref=>ref.pluginId===plugin && ref.commandId===command));
    const plugTemplate=await saveSource(plug,'插件');
    report.runs.pluginSource=record(plug.thread,plug.run);
    await openPlugin();await click('plugin-automate');await type('automation-name','原始自动化复核');await type('automation-type','manual');
    await click('automation-verification-toggle');await type('automation-verification-reply',cfg.sourceReply);await click('automation-save');
    const ordinary=await waitFor('普通自动化规则',async()=>(await snapshot()).automations.rules.find(r=>r.name==='原始自动化复核'));
    assert.ok(!ordinary.workflow);assert.equal(ordinary.command.pluginId,plugin);
    await click('automation-run-'+ordinary.id);
    const ordinaryRun=await completed('尚未绑定流程的自动化成功',r=>r.source?.kind==='automation' && r.source.id===ordinary.id);
    assert.ok(!ordinaryRun.run.workflow);assert.equal(ordinaryRun.run.source.pluginId,plugin);
    await click('automation-open-'+ordinaryRun.run.id);
    const ruleTemplate=await saveSource(ordinaryRun,'自动化');
    report.runs.automationSource=record(ordinaryRun.thread,ordinaryRun.run);
    report.extraSources={plugin:plugTemplate,automation:ruleTemplate};
    assert.deepEqual(tree(cfg.origin),report.originAfterSource);
    check('通过内置插件运行和普通自动化运行的两份成功对话均实际保存为流程，保留原职位、签认条件和来源');
    report.after={origin:tree(cfg.origin),subject:tree(cfg.subject),calls:calls(),threads:(await snapshot()).threads.length};
  } else {
    assert.equal(initial.threads.length,report.after.threads);assert.deepEqual(calls(),report.after.calls);
    assert.deepEqual(tree(cfg.origin),report.after.origin);assert.deepEqual(tree(cfg.subject),report.after.subject);
    const flow=initial.workflows.find(f=>f.id===report.template.id),rule=initial.automations.rules.find(r=>r.id===report.rule.id);
    assert.deepEqual(flow,report.template);assert.deepEqual(rule.workflow,report.rule.workflow);assert.deepEqual(rule.history,report.rule.history);
    for(const extra of Object.values(report.extraSources)) assert.deepEqual(initial.workflows.find(f=>f.id===extra.id),extra);
    for(const [key,saved] of Object.entries(report.runs)){
      const thread=initial.threads.find(t=>t.id===saved.threadId);assert.ok(thread,key);
      const run=thread.runs.find(r=>r.id===saved.runId);
      assert.deepEqual(record(thread,run),saved,key+' evidence across restart');
    }
    await click('nav-automations');await click('automation-rule-'+rule.id);
    await waitFor('冷启动可见绑定和运行记录',()=>visible('automation-workflow-'+rule.id));
    await click('automation-open-'+report.runs.automation.runId);await waitFor('历史任务保留文件回执',()=>visible('delivery-receipt'));
    await click('source-workflow');await waitFor('冷启动从历史对话回到模板',()=>visible('workflow-automate'));
    await shot('07-重启保留流程与原始任务关联','workflows-page');
    await click('workflow-origin');
    await waitFor('模板来源仍是最初成功的普通对话',()=>visible('workflow-capture-'+report.runs.original.runId));
    report.restart={verified:true,replayedCalls:calls().length-report.after.calls.length,verifiedAt:new Date().toISOString()};
    check('二次冷启完整恢复三个模板、五个对话的回执和步骤、自动化绑定和历史，未再次派活');
  }
  saveJSON(reportFile,report);
}
verify().then(()=>{finished=true;app.quit();}).catch(error=>{
  finished=true;console.error(error);console.error('Accepted adapter runs:',JSON.stringify(calls()));
  const win=BrowserWindow.getAllWindows()[0];
  if(!win || win.isDestroyed()){app.exit(1);return;}
  win.webContents.executeJavaScript('JSON.stringify({visible:document.querySelector("main")?.innerText.slice(-1800),testids:Array.from(document.querySelectorAll("[data-testid]")).filter(el=>el.getClientRects().length).map(el=>el.dataset.testid).filter(id=>id.includes("workflow")).slice(-24)})')
    .then(console.error).finally(()=>app.exit(1));
});
