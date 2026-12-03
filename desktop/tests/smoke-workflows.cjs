'use strict';

// Isolated two-launch Electron smoke. The exported local-demo CLI is the only model runner used.
// Run again with --verify-restart and the same --user-data-dir after the first process exits.
const {app,BrowserWindow,dialog,nativeTheme}=require('electron');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {tracingChannel}=require('node:diagnostics_channel');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

const profile=app.commandLine.getSwitchValue('user-data-dir');
const restart=app.commandLine.hasSwitch('verify-restart');
const trial=path.dirname(profile || '.');
const output=path.join(trial,'验收');
const reportFile=path.join(output,'协作流程验收.json');
const database=path.join(profile,'workspace.sqlite');
if (path.dirname(trial)!==path.resolve(os.tmpdir()) || !/^agentdeck-workflows-[a-f0-9]{32}$/.test(path.basename(trial)) ||
    path.basename(profile)!=='profile' || fs.existsSync(database)!==restart || fs.existsSync(reportFile)!==restart) {
  console.error('Use a fresh %TEMP%/agentdeck-workflows-<32 hex digits>/profile for the first launch.');
  app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
const project=path.join(trial,'纸鸢书店');
const exportDir=path.join(trial,'导入导出');
const pluginFile=path.join(exportDir,'团队交付检查.json');
const artifact='交付物/验收单.txt';
const marker='交付已核对 WORKFLOW-09';
const draft='请将检查结果留在这个对话里。';
const ruleName='书店交付复核';
const hash=data=>createHash('sha256').update(data).digest('hex');
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(trial,'sample-root');
if (!restart) {
  for(const dir of [project,exportDir,output]) fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(project,'README.md'),'# 纸鸢书店\n\n本地验收专用示例。\n');
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const store=new Store(database);
  try {
    store.set('tools',{codex:path.join(trial,'absent-codex.exe'),antigravity:path.join(trial,'absent-agy.exe')});
  } finally {store.close();}
}
const report=restart?JSON.parse(fs.readFileSync(reportFile,'utf8')):{checks:[],screenshots:[],runner:'导出的 local-demo / local-echo，只读离线执行'};
function exportedManifest() {
  const folders=fs.readdirSync(exportDir,{withFileTypes:true}).filter(entry=>entry.isDirectory() && entry.name.startsWith('agentdeck-cli-example-'));
  if (folders.length!==1) return null;
  const file=path.join(exportDir,folders[0].name,'agentdeck-cli.json');
  return fs.existsSync(file)?file:null;
}
let adapterScript=restart?JSON.parse(fs.readFileSync(exportedManifest(),'utf8')).args[0]:'';
const invocations=[];
// Observe Node's published child-process event; never replace the bridge or edit the exported adapter.
tracingChannel('child_process.spawn').start.subscribe(({options})=>{
  if(adapterScript && options.cwd && path.resolve(String(options.cwd))===project && options.args?.includes(adapterScript)) invocations.push(Date.now());
});
const pickerLog=[];
dialog.showOpenDialog=async(_parent,options)=>{
  const file={'选择 CLI 示例保存目录':exportDir,'选择 CLI 适配器清单':exportedManifest(),'选择插件清单':pluginFile,'选择本机项目':project,'选择项目文件夹':project}[options.title];
  if(!file || !fs.existsSync(file)) throw new Error('Unexpected workflow picker '+options.title);
  pickerLog.push(options.title);return {canceled:false,filePaths:[file]};
};
dialog.showSaveDialog=async(_parent,options)=>{
  assert.equal(options.title,'保存插件示例');pickerLog.push(options.title);
  return {canceled:false,filePath:pluginFile};
};
let done=false;
nativeTheme.themeSource='light';
app.on('browser-window-created',(_e,w)=>{w.show=()=>{};});
app.on('will-quit',event=>{if(!done){event.preventDefault();console.error('The app quit before the workflow smoke finished.');app.exit(1);}});
require(path.join(bundle,'desktop/main.cjs'));

async function waitFor(label,read,timeout=16000,poll=75) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {const value=await read();if(value) return value;await delay(poll);}
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const w=await waitFor('实际发布版工作台',()=>BrowserWindow.getAllWindows().find(x=>x.webContents.getURL().endsWith('/compiled/index.html')));
  w.webContents.setBackgroundThrottling(false);
  w.webContents.debugger.attach('1.3');
  await w.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>w.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const visible=id=>dom(id=>!!document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length,id);
  const click=async id=>{
    await waitFor(id+' 可操作',()=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return el?.getClientRects().length && !el.disabled;},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const type=async(id,value)=>{
    await waitFor(id,()=>visible(id));
    await dom((id,value)=>{const el=document.querySelector('[data-testid="'+id+'"]');el.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,value);
  };
  const selected=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.getAttribute('aria-current'),id);
  const shot=async name=>{
    await dom(()=>document.querySelector('.notice.success button[aria-label="关闭提示"]')?.click());
    await dom(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
    await delay(120);
    const img=await w.webContents.capturePage();assert.ok(!img.isEmpty());
    fs.writeFileSync(path.join(output,name+'.png'),img.toPNG());
    if(!report.screenshots.includes(name+'.png')) report.screenshots.push(name+'.png');
  };
  const rule=async()=>(await snapshot()).automations.rules.find(item=>item.id===report.ruleId);
  const lookup=(state,entry)=>state.threads.find(th=>th.id===entry.threadId)?.runs.find(run=>run.id===entry.runId);
  const check=label=>{if(!report.checks.includes(label)) report.checks.push(label);console.log('PASS '+label);};
  await waitFor('侧栏',()=>visible('nav-plugins'));
  const initial=await snapshot();
  report.version=initial.version;
  assert.equal(initial.tools.filter(tool=>['codex','antigravity'].includes(tool.id) && tool.available).length,0);
  if (restart) {
    assert.equal(initial.project,project);
    assert.ok(initial.tools.some(tool=>tool.id==='local-demo' && tool.available));
    assert.ok(initial.plugins.some(plugin=>plugin.id==='team-checklist' && plugin.enabled && !plugin.builtin));
    const reviewer=initial.roles.find(r=>r.id==='reviewer');
    assert.deepEqual([reviewer.provider,reviewer.model,reviewer.access],['local-demo','local-echo','read']);
    const kept=await rule();
    assert.equal(kept.enabled,false);
    assert.equal(kept.history.length,2);
    assert.deepEqual(kept.history.map(h=>[h.trigger,h.state]),[['schedule','completed'],['manual','completed']]);
    assert.equal(initial.threads.flatMap(th=>th.runs).length,3);
    assert.equal(lookup(initial,report.manual).deliveryChecks.length,2);
    assert.equal(lookup(initial,report.timer).deliveryChecks[0].sha256,report.fileSHA256);
    assert.equal(invocations.length,0);
    await click('nav-automations');await click('automation-open-'+report.timer.runId);
    await waitFor('冷启动任务及文件回执',()=>visible('delivery-receipt'));
    await click('source-plugin');
    await waitFor('冷启动回查来源插件',async()=>(await selected('plugin-select-team-checklist'))==='true');
    check('冷启动恢复第三 CLI、职位、插件、已暂停规则、两次自动化记录和文件证据');
    await click('nav-settings');await click('theme-dark');await click('accent-teal');
    await waitFor('工作台深色主题',()=>dom(()=>document.documentElement.dataset.theme==='dark' && document.documentElement.dataset.accent==='teal'));
    await click('settings-back');await waitFor('返回插件面板',()=>visible('plugin-input-target'));
    await type('plugin-input-target',artifact);await type('plugin-input-criteria',marker);await shot('插件命令');
    w.setContentSize(790,600);await waitFor('窄窗口',()=>dom(()=>innerWidth<=800));
    const fits=id=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return el && document.documentElement.scrollWidth<=innerWidth+1 && el.scrollWidth<=el.clientWidth+1;},id);
    assert.ok(await fits('plugins-page'));await click('nav-automations');await waitFor('窄窗口规则页',()=>visible('automations-page'));
    assert.ok(await fits('automations-page'));
    check('发布包在 790 × 600 深色窗口中可操作插件与自动化，两个页面均无横向溢出');
  } else {
    await click('select-project');
    await waitFor('选中的独立项目',async()=>(await snapshot()).project===project);
    await type('prompt',draft);
    await click('nav-tools');await click('export-provider-example');
    const adapterFile=await waitFor('已导出的适配器清单',exportedManifest);
    const manifest=JSON.parse(fs.readFileSync(adapterFile,'utf8'));
    assert.equal(manifest.id,'local-demo');adapterScript=manifest.args[0];
    assert.equal(hash(fs.readFileSync(adapterScript)),hash(fs.readFileSync(path.join(bundle,'desktop/cli-examples/adapter.cjs'))));
    await click('import-provider');await waitFor('适配器清单预览',()=>visible('provider-preview'));
    assert.ok(await dom(()=>document.querySelector('[data-testid="provider-preview"]').innerText.includes('local-demo')));
    await click('install-provider');
    await waitFor('适配器可用',async()=>(await snapshot()).tools.find(item=>item.id==='local-demo' && item.available));
    await waitFor('导入窗口关闭',async()=>!(await visible('provider-preview')));
    check('导出原样回显适配器，经预览和握手后成为第三个 CLI');
    await click('nav-roles');await click('edit-role-reviewer');await type('role-provider','local-demo');
    await waitFor('外部 CLI 模型目录',()=>dom(()=>[...document.querySelector('[data-testid="role-model"]').options].some(item=>item.value==='local-echo')));
    await type('role-model','local-echo');await type('role-access','read');await click('save-role');
    await waitFor('只读职位保存',async()=>{const r=(await snapshot()).roles.find(item=>item.id==='reviewer');return r.provider==='local-demo' && r.model==='local-echo' && r.access==='read';});
    await waitFor('职位编辑关闭',async()=>!(await visible('role-editor')));
    check('职位管理中选用第三 CLI 的真实模型和只读权限');
    await click('nav-plugins');await click('plugin-export');
    await waitFor('插件示例已导出',()=>fs.existsSync(pluginFile));
    const pkg=JSON.parse(fs.readFileSync(pluginFile,'utf8'));
    assert.equal(pkg.id,'team-checklist');
    await click('plugin-import');await click('plugin-install-cancel');
    assert.ok(!(await snapshot()).plugins.some(item=>item.id===pkg.id));
    await click('plugin-import');await click('plugin-install-confirm');
    await waitFor('导入插件已选中',async()=>(await selected('plugin-select-team-checklist'))==='true');
    await click('plugin-toggle-team-checklist');
    await waitFor('停用后阻止派活',()=>dom(()=>document.querySelector('[data-testid="plugin-automate"]').disabled && document.querySelector('[data-testid="plugin-toggle-team-checklist"]').getAttribute('aria-checked')==='false'));
    await click('plugin-toggle-team-checklist');await type('plugin-input-target',artifact);await type('plugin-input-criteria',marker);
    await shot('插件命令');
    check('导出声明式插件，预览允许取消，确认后可停用和恢复');
    await click('plugin-compose');await waitFor('插件参数进入原草稿',()=>dom((d,p)=>{const s=document.querySelector('#task-prompt')?.value;return s?.startsWith(d) && s.includes('@审查员') && s.includes(p);},draft,artifact));
    await click('send');
    const pluginRun=await waitFor('真实独立 CLI 回显',async()=>{const state=await snapshot();return state.threads.flatMap(th=>th.runs).find(run=>run.source?.kind==='plugin' && run.state==='completed');});
    assert.deepEqual(pluginRun.source.commands.map(c=>[c.pluginId,c.commandId]),[['team-checklist','check-delivery']]);
    assert.equal(pluginRun.steps.length,1);
    const step=pluginRun.steps[0];assert.equal(step.provider,'local-demo');assert.equal(step.model,'local-echo');
    assert.ok(step.output.includes('本地回显示例') && step.access==='read');assert.equal(invocations.length,1);
    await click('source-plugin');await waitFor('从任务打开原插件',async()=>(await selected('plugin-select-team-checklist'))==='true');
    check('原草稿追加插件命令后由 local-demo 派活，任务可追溯插件来源');
    await type('plugin-input-target',artifact);await type('plugin-input-criteria',marker);await click('plugin-automate');
    await waitFor('插件绑定的规则编辑器',()=>visible('automation-editor'));
    assert.ok(await dom(()=>document.querySelector('[data-testid="automation-use-command"]').checked));
    await type('automation-name',ruleName);await type('automation-type','manual');
    await click('automation-verification-toggle');await type('automation-verification-file',artifact);await type('automation-verification-text',marker);await click('automation-save');
    const saved=await waitFor('规则已保存',async()=>(await snapshot()).automations.rules.find(item=>item.name===ruleName));
    assert.equal(saved.project,project);assert.equal(saved.roleId,'reviewer');assert.equal(saved.command.pluginId,'team-checklist');
    assert.equal(saved.command.values.target,artifact);report.ruleId=saved.id;
    await click('automation-run-'+saved.id);
    const manual=await waitFor('文件缺失导致交付验收失败',async()=>{const entry=(await rule()).history.find(h=>h.trigger==='manual' && h.state==='failed' && h.threadId);return entry&&lookup(await snapshot(),entry)?.deliveryChecks?.length?entry:null;});
    report.manual={threadId:manual.threadId,runId:manual.runId};
    await click('automation-open-'+manual.runId);await waitFor('失败回执',()=>visible('delivery-receipt'));
    const failed=lookup(await snapshot(),manual);assert.equal(failed.deliveryChecks[0].state,'failed');assert.equal(failed.steps[0].state,'completed');
    const countBefore=invocations.length;assert.equal(countBefore,2);
    const witness=path.join(project,artifact);fs.mkdirSync(path.dirname(witness),{recursive:true});fs.writeFileSync(witness,marker+'\n');report.fileSHA256=hash(fs.readFileSync(witness));
    await click('recheck-delivery');
    const passed=await waitFor('文件重新核验通过',async()=>{const run=lookup(await snapshot(),manual);return run.state==='completed' && run.deliveryChecks.length===2?run:null;});
    assert.deepEqual(passed.steps,failed.steps);assert.equal(invocations.length,countBefore);
    assert.deepEqual(passed.deliveryChecks.map(c=>c.state),['failed','passed']);assert.equal(passed.deliveryChecks.at(-1).sha256,report.fileSHA256);
    await dom(()=>document.querySelector('.file-receipt summary').click());await shot('文件交付验收');
    check('手动运行的文件验收先失败，补入独立凭据后同一任务转为通过，CLI 启动数未增加');
    await click('source-automation');await waitFor('来源规则选中',async()=>(await selected('automation-rule-'+saved.id))==='true');
    await click('automation-open-'+manual.runId);await click('source-plugin');await waitFor('来源插件选中',async()=>(await selected('plugin-select-team-checklist'))==='true');
    check('规则历史能打开具体任务，任务也能跳回原插件和规则');
    await click('nav-automations');await click('automation-edit-'+saved.id);
    await type('automation-type','interval');await type('automation-minutes','1');await click('automation-save');
    const timed=await waitFor('一分钟定时规则已就绪',async()=>{const current=await rule();return current.schedule.type==='interval' && current.nextAt>Date.now()?current:null;});
    await waitFor('规则编辑器关闭',async()=>!(await visible('automation-editor')));
    const closedAt=Date.now();let keptInTray=false;
    w.once('close',event=>{keptInTray=event.defaultPrevented;});w.close();await delay(150);
    assert.ok(keptInTray && !w.isDestroyed() && !w.isVisible(),'计划已启用时关闭工作台应驻托盘');
    console.log('WAIT 已入托盘，等待实际一分钟计划触发。');
    const scheduled=await waitFor('托盘计时自动运行',async()=>{const current=await rule();return current.history.find(h=>h.trigger==='schedule' && h.state==='completed');},85000,450);
    const actual=lookup(await snapshot(),scheduled);assert.ok(actual.createdAt>=timed.nextAt && actual.createdAt>closedAt);
    assert.equal(actual.steps[0].provider,'local-demo');assert.equal(actual.deliveryChecks[0].sha256,report.fileSHA256);
    assert.equal(invocations.length,3);assert.equal((await rule()).history.filter(h=>h.trigger==='schedule').length,1);
    report.timer={threadId:scheduled.threadId,runId:scheduled.runId,scheduledFor:new Date(timed.nextAt).toISOString(),startedAt:new Date(actual.createdAt).toISOString(),secondsAfterClose:Math.round((actual.createdAt-closedAt)/1000)};
    await click('automation-toggle-'+saved.id);await waitFor('暂停后台规则',async()=>!(await rule()).enabled);
    await shot('自动化运行记录');
    check('真实关闭事件被托盘接管，窗口隐藏满一分钟后按时运行并通过文件验收');
    report.projectRuns=invocations.length;report.dialogs=pickerLog;
  }
  fs.writeFileSync(reportFile,JSON.stringify(report,null,2)+'\n');
}

verify().then(()=>{done=true;app.quit();}).catch(error=>{done=true;console.error(error);app.exit(1);});
