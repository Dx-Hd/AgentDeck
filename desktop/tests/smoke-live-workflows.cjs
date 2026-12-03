'use strict';

// Opt-in, metered integration. Start Electron with this script and
// --user-data-dir="%TEMP%\agentdeck-live-workflows-<32 fresh hex digits>\profile".
// Pre-create only the named temporary parent. AGENTDECK_SMOKE_APP points to a built resources/app.
const {app,BrowserWindow,dialog} = require('electron');
const assert = require('node:assert/strict');
const {createHash,randomBytes} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');

const profile=app.commandLine.getSwitchValue('user-data-dir');
// Opt in explicitly to retry only an incomplete reader in this script's own earlier fixture.
const retryReader=app.commandLine.hasSwitch('retry-reader');
const scratch=path.dirname(profile || '.');
const project=path.join(scratch,'交付验收');
const output=path.join(scratch,'验证');
const manifest=path.join(scratch,'verified-delivery.json');
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
const reportFile=path.join(output,'双 CLI 交付验收.json');
const shotFile=path.join(output,'双 CLI 交付验收.png');
const entry=path.join(bundle,'desktop','main.cjs');
let writerProof,readerProof,orderBytes;
const sha=value=>createHash('sha256').update(value).digest('hex');
const prefix='SHIP-';
const independent='AUDIT-';
const relativeOrder='order.txt',relativeReceipt='receipt.txt',relativeWitness='witness.txt';
const readerPrompt='请只读打开项目里的「{{source}}」和「witness.txt」，直接回复两个验收编号，逐行原样复制。最终答复第一行写第一个编号，第二行写另一个编号。不要给检查计划。文件保持原样，禁止二次委派。';
const reviewerDuty='作为凭据校对员，当任务仅要求读出编号时，在项目内打开指定文件，在当前聊天的最终回复中逐行原样抄录读到的编号，便于对方逐字符比对。无需撰写计划、创建文档或检查其他文件。';
const order=path.join(project,relativeOrder), receipt=path.join(project,relativeReceipt), witness=path.join(project,relativeWitness);
const pluginId='verified-delivery';
const evidence={version:'',startedAt:new Date().toISOString(),project:path.basename(project),plugin:pluginId,rules:{},stages:{},errors:[]};
const brief=err=>String(err?.message || err || '未知错误').replace(/^Error invoking remote method '[^']+':\s*/,'').slice(0,900);
const persist=()=>fs.writeFileSync(reportFile,JSON.stringify(evidence,null,2)+'\n');
const fileHash=file=>fs.existsSync(file) && fs.statSync(file).isFile()?sha(fs.readFileSync(file)):null;
const visibleFiles=()=>fs.readdirSync(project).filter(name=>name!=='.git').sort();

function prepare() {
  const temp=fs.realpathSync(os.tmpdir());
  if (!profile || !path.isAbsolute(profile) || !fs.existsSync(scratch) || path.basename(profile)!=='profile' ||
      !/^agentdeck-live-workflows-[a-f0-9]{32}$/.test(path.basename(scratch)) || fs.lstatSync(scratch).isSymbolicLink() ||
      fs.realpathSync(path.dirname(scratch))!==temp || fs.realpathSync(scratch)!==path.join(temp,path.basename(scratch)) ||
      fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink() ||
      (!retryReader && (fs.readdirSync(scratch).some(name=>name!=='profile' && !['stdout.log','stderr.log'].includes(name)) || fs.existsSync(path.join(profile,'workspace.sqlite'))))) {
    throw new Error('请选择新的独立临时验收目录；不会使用已有项目或工作台数据库。');
  }
  if (!fs.existsSync(entry)) throw new Error('请设置 AGENTDECK_SMOKE_APP 为实际 Windows 包的 resources/app。');
  process.env.AGENTDECK_DATA_DIR=profile;
  process.env.AGENTDECK_SAMPLE_ROOT=path.join(scratch,'samples');
  if(retryReader) {
    for(const file of [project,profile,output,reportFile,manifest,order,receipt,witness,path.join(profile,'workspace.sqlite')]) {
      assert.ok(fs.existsSync(file) && fs.realpathSync(file)===file,'验收目录中出现非预期路径。');
    }
    const prior=JSON.parse(fs.readFileSync(reportFile,'utf8'));
    assert.ok(prior.plugin===pluginId && prior.writerVerified && prior.readerVerified===false && prior.passed===false && !prior.readerAttempts,'只能补跑一次本脚本未通过的独立复核。');
    assert.equal(prior.orderSHA256,fileHash(order));
    assert.equal(prior.writerReceiptSHA256,fileHash(receipt));
    assert.equal(prior.witnessSHA256,fileHash(witness));
    assert.equal(prior.manifestSHA256,fileHash(manifest));
    Object.assign(evidence,prior);
    evidence.readerAttempts=[prior.stages.antigravity];
    const prevShot=path.join(output,'首次复核.png');
    if(fs.existsSync(shotFile)) fs.copyFileSync(shotFile,prevShot,fs.constants.COPYFILE_EXCL);
    orderBytes=fs.readFileSync(order);
    writerProof=orderBytes.toString('utf8').trim();
    readerProof=fs.readFileSync(witness,'utf8').trim();
    assert.match(writerProof,/^SHIP-[0-9a-f]{24}$/);
    assert.match(readerProof,/^AUDIT-[0-9a-f]{24}$/);
    const plugin=JSON.parse(fs.readFileSync(manifest,'utf8'));
    assert.equal(plugin.id,pluginId);
    plugin.version='1.0.1';
    plugin.commands.find(c=>c.id==='verify-receipt').template=readerPrompt;
    fs.writeFileSync(manifest,JSON.stringify(plugin,null,2));
    evidence.retryManifestSHA256=fileHash(manifest);
    persist();
    return;
  }
  fs.mkdirSync(profile,{recursive:true});
  fs.mkdirSync(project);
  fs.mkdirSync(output);
  execFileSync('git',['init','-q','-b','verification/live-workflows',project],{windowsHide:true});
  writerProof=prefix+randomBytes(12).toString('hex');
  readerProof=independent+randomBytes(12).toString('hex');
  orderBytes=Buffer.from(writerProof+'\n');
  fs.writeFileSync(order,orderBytes,{flag:'wx'});
  const plugin={schemaVersion:1,id:pluginId,name:'交付核验',version:'1.0.0',description:'生成交付回执，再由独立职位从磁盘复核。',commands:[
    {id:'write-receipt',name:'生成交付回执',roleId:'developer',description:'将订单凭据逐字节复制到指定交付文件。',
      template:'请在当前项目中用本机文件工具将 order.txt 全部字节原样复制到 receipt.txt。只创建这个文件。完成后从该文件读取凭据并在回复中原样写出。禁止二次委派。'},
    {id:'verify-receipt',name:'独立核对回执',roleId:'reviewer',description:'分别读取交付文件和独立凭据，给出两个实际编号。',
      template:readerPrompt,
      inputs:[{key:'source',label:'交付文件',default:relativeReceipt,required:true}]}
  ]};
  fs.writeFileSync(manifest,JSON.stringify(plugin,null,2),{flag:'wx'});
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const store=new Store(path.join(profile,'workspace.sqlite'));
  try {
    store.set('project',project);
    for (const [id,provider,model] of [['developer','codex',process.env.AGENTDECK_SMOKE_CODEX_MODEL || 'gpt-6.2-sol'],
      ['reviewer','antigravity',process.env.AGENTDECK_SMOKE_AGY_MODEL || 'gemini-4-carbon']]) {
      const role=store.roles.find(item=>item.id===id);
      store.updateRole({...role,provider,model,effort:'low',prompt:id==='reviewer'?reviewerDuty:role.prompt});
    }
  } finally {store.close();}
  evidence.manifestSHA256=fileHash(manifest);
  evidence.orderSHA256=fileHash(order);
  persist();
}

try {prepare();}
catch (error) {console.error(brief(error));app.exit(1);return;}
app.on('browser-window-created',(_event,window)=>{window.show=()=>{};window.showInactive=()=>{};window.focus=()=>{};});
// Pass only our synthetic manifest through the same preview/confirmation pipeline as the file picker.
dialog.showOpenDialog=async(_window,options)=>options?.title==='选择插件清单'?{canceled:false,filePaths:[manifest]}:{canceled:true,filePaths:[]};
dialog.showErrorBox=(title,error)=>{evidence.errors.push(brief(title+' '+error));persist();console.error(title,error);app.exit(1);};
require(entry);

async function waitFor(label,fn,limit=12000) {
  const end=Date.now()+limit;
  while(Date.now()<end) {
    const value=await fn();
    if(value) return value;
    await delay(limit>60000?400:110);
  }
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const window=await waitFor('隐藏主窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')),24000);
  const web=window.webContents;
  web.debugger.attach('1.3');
  await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const visible=id=>dom(id=>!!document.querySelector('[data-testid="'+id+'"]').getClientRects().length,id).catch(()=>false);
  const click=async id=>{await waitFor(id,()=>visible(id));await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);};
  const input=(id,value)=>dom((id,value)=>{
    const node=document.querySelector('[data-testid="'+id+'"]');
    node.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node,value);
    node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },id,value);
  const state=await waitFor('本机工具探测',async()=>{
    const s=await snapshot();
    return s.tools?.some(t=>t.id==='codex') && s.tools?.some(t=>t.id==='antigravity') && s;
  },30000);
  assert.equal(state.project,project);
  assert.equal(state.threads.length,retryReader?2:0);
  assert.equal(state.automations.rules.length,retryReader?2:0);
  if(retryReader) {
    assert.ok(state.automations.rules.every(r=>r.schedule.type==='manual' || !r.enabled));
    const reviewer=state.roles.find(r=>r.id==='reviewer');
    await dom(role=>window.agentDeck.saveRole(role),{...reviewer,prompt:reviewerDuty});
  }
  assert.equal(state.startupPreference.supported,false);
  evidence.version=state.version;
  evidence.tools=state.tools.filter(t=>['codex','antigravity'].includes(t.id)).map(({id,available,detail})=>({id,available,detail}));
  await click('nav-plugins');
  await click('plugin-import');
  await click('plugin-install-confirm');
  await waitFor('插件安装',async()=>(await snapshot()).plugins.some(p=>p.id===pluginId && p.enabled && !p.builtin && p.version===(retryReader?'1.0.1':'1.0.0')));
  evidence.pluginInstalled=true;
  persist();

  async function createRule(commandId,roleId,check,schedule,sourceFile) {
    await click('nav-plugins');
    await click('plugin-select-'+pluginId);
    await click('plugin-command-'+commandId);
    if(sourceFile) await input('plugin-input-source',sourceFile);
    await click('plugin-automate');
    await waitFor('插件创建自动化',()=>visible('automation-editor'));
    const binding=await dom(()=>({role:document.querySelector('[data-testid="automation-role"]').value,project:document.querySelector('[data-testid="automation-project"]').value,
      command:document.querySelector('[data-testid="automation-use-command"]').checked,prompt:document.querySelector('[data-testid="automation-text"]').value}));
    assert.equal(binding.project,project);
    assert.equal(binding.role,roleId);
    assert.equal(binding.command,true);
    assert.ok(!binding.prompt.includes(writerProof) && !binding.prompt.includes(readerProof));
    await input('automation-type',schedule);
    if(schedule==='interval') await input('automation-minutes','1');
    await click('automation-verification-toggle');
    await input('automation-verification-file',check.path);
    await input('automation-verification-text',check.contains);
    await click('automation-save');
    const rule=await waitFor('保存 '+commandId,async()=>(await snapshot()).automations.rules.find(r=>r.command?.commandId===commandId));
    assert.equal(rule.command.pluginId,pluginId);
    assert.equal(rule.schedule.type,schedule);
    assert.deepEqual(rule.acceptance,check);
    evidence.rules[commandId]={id:rule.id,name:rule.name,trigger:schedule,roleId,acceptance:check};
    persist();
    return rule;
  }
  async function execute(rule,key) {
    let linked;
    let latest;
    const priorIds=new Set((rule.history || []).map(e=>e.occurrence));
    try {
      if(rule.schedule.type==='interval') {
        console.log('WAIT scheduled one-minute trigger');
        try {
          const event=await waitFor('定时派活回执',async()=>(await snapshot()).automations.rules.find(r=>r.id===rule.id)?.history.find(e=>e.trigger==='schedule' && (e.runId || e.state==='failed')),95000);
          if(!event.runId) throw new Error(event.error);
          linked={threadId:event.threadId,runId:event.runId};
        } finally {await dom(id=>window.agentDeck.toggleAutomation({id,enabled:false}),rule.id);}
      } else {
        await click('automation-run-'+rule.id);
        const event=await waitFor('手动派活回执',async()=>(await snapshot()).automations.rules.find(r=>r.id===rule.id)?.history.find(e=>!priorIds.has(e.occurrence) && (e.runId || e.state==='failed')));
        if(!event.runId) throw new Error(event.error);
        linked={threadId:event.threadId,runId:event.runId};
      }
      console.log('RUN '+key+' '+linked.runId);
      latest=await waitFor('真实 '+key+' 结束',async()=>{
        const run=(await snapshot()).threads.find(t=>t.id===linked.threadId)?.runs.find(r=>r.id===linked.runId);
        return run && !['running','queued'].includes(run.state) && run;
      },200000);
      const history=(await snapshot()).automations.rules.find(r=>r.id===rule.id).history;
      assert.equal(history.length,priorIds.size+1);
      assert.equal(history[0].runId,latest.id);
      assert.equal(history[0].state,latest.state);
      assert.equal(latest.source.id,rule.id);
      assert.equal(latest.source.pluginId,pluginId);
      assert.equal(latest.source.commandId,rule.command.commandId);
      const step=latest.steps[0];
      const summary={...linked,state:latest.state,trigger:history[0].trigger,occurrence:latest.source.occurrence,pluginCommand:latest.source.commandId,
        provider:step?.provider,model:step?.model,sessionId:step?.sessionId,access:step?.access,steps:latest.steps.length,proofInReply:step?.output?.includes(writerProof) || false,
        secondProofInReply:step?.output?.includes(readerProof) || false,replyMarkers:[...new Set(step?.output?.match(/(?:SHIP|AUDIT)-[\da-f]{24}/g) || [])],
        delivery:latest.deliveryChecks?.at(-1) || null,error:latest.error || step?.error || ''};
      evidence.stages[key]=summary;
      persist();
      console.log('RESULT '+key+' '+(summary.error?summary.state+' '+brief(summary.error):summary.state));
      return summary;
    } catch (error) {
      if(linked && !latest) await dom(ids=>window.agentDeck.cancel(ids),linked).catch(()=>{});
      evidence.stages[key]={...linked,state:'failed',error:brief(error)};
      persist();
      console.log('RESULT '+key+' '+brief(error));
      return evidence.stages[key];
    }
  }

  const writerRun=retryReader?evidence.stages.codex:await execute(await createRule('write-receipt','developer',{path:relativeReceipt,contains:prefix},'interval'),'codex');
  const writerSHA=fileHash(receipt);
  const wrote=writerSHA===evidence.orderSHA256 && fileHash(order)===evidence.orderSHA256;
  evidence.writerVerified=Boolean(wrote && writerRun.state==='completed' && writerRun.provider==='codex' && writerRun.access==='write' &&
    writerRun.proofInReply && writerRun.sessionId && writerRun.steps===1 && writerRun.delivery?.state==='passed' && writerRun.delivery.sha256===writerSHA);
  evidence.writerReceiptSHA256=writerSHA;
  if(!retryReader) fs.writeFileSync(witness,readerProof+'\n',{flag:'wx'});
  evidence.witnessSHA256=fileHash(witness);
  const before=visibleFiles().map(name=>[name,fileHash(path.join(project,name)),fs.statSync(path.join(project,name)).mtimeMs]);
  const verifyFile=wrote?relativeReceipt:relativeOrder;
  evidence.readerInputMode=wrote?'writer-handoff':'independent-order';
  let auditor;
  if(retryReader) {
    await click('nav-automations');
    auditor=(await snapshot()).automations.rules.find(r=>r.id===evidence.rules['verify-receipt'].id);
    assert.ok(auditor && auditor.history.length===1 && auditor.command?.values.source===verifyFile);
    await click('automation-rule-'+auditor.id);
  } else auditor=await createRule('verify-receipt','reviewer',{path:verifyFile,contains:prefix},'manual',verifyFile);
  const readerRun=await execute(auditor,'antigravity');
  const after=visibleFiles().map(name=>[name,fileHash(path.join(project,name)),fs.statSync(path.join(project,name)).mtimeMs]);
  evidence.readerFilesUnchanged=JSON.stringify(before)===JSON.stringify(after);
  evidence.readerVerified=Boolean(readerRun.state==='completed' && readerRun.provider==='antigravity' && readerRun.access==='read' &&
    readerRun.steps===1 && readerRun.sessionId && readerRun.proofInReply && readerRun.secondProofInReply &&
    readerRun.delivery?.sha256===evidence.orderSHA256 && readerRun.delivery?.state==='passed' && evidence.readerFilesUnchanged);
  evidence.onlyExpectedProjectFiles=JSON.stringify(visibleFiles())===JSON.stringify((wrote?[relativeOrder,relativeReceipt,relativeWitness]:[relativeOrder,relativeWitness]).sort());
  const target=readerRun.delivery && readerRun.threadId?readerRun:writerRun.threadId?writerRun:readerRun;
  if(target.threadId) {
    await click('thread-'+target.threadId);
    await waitFor('任务来源',()=>visible('source-automation'));
    assert.ok(await visible('source-plugin'));
    if(target.delivery) {
      await waitFor('文件验收回执',()=>visible('delivery-receipt'));
      await dom(()=>{const panel=document.querySelector('[data-testid="delivery-receipt"]');panel.querySelector('details').open=true;panel.scrollIntoView({block:'nearest'});});
    }
  }
  await dom(()=>document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))));
  const png=await web.capturePage();
  assert.ok(!png.isEmpty());
  fs.writeFileSync(shotFile,png.toPNG());
  evidence.screenshot=path.basename(shotFile);
  evidence.completedAt=new Date().toISOString();
  evidence.passed=Boolean(evidence.writerVerified && evidence.readerVerified && evidence.onlyExpectedProjectFiles && wrote && writerRun.sessionId!==readerRun.sessionId);
  persist();
  console.log('EVIDENCE '+reportFile);
  if(!evidence.passed) app.once('will-quit',()=>app.exit(2));
}

verify().then(()=>app.quit()).catch(error=>{
  evidence.errors.push(brief(error));
  evidence.passed=false;
  evidence.completedAt=new Date().toISOString();
  persist();
  console.error(error);
  app.exit(1);
});
