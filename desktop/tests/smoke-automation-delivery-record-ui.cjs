'use strict';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow,dialog}=require('electron');

const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-automation-delivery-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.realpathSync(root)!==root ||
  fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink() ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {
  console.error('需要未使用的隔离临时目录。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP);
const project=path.join(root,'project'),exportsDir=path.join(root,'exports'),unavailable=path.join(root,'unavailable');
for(const folder of [project,exportsDir,unavailable]) fs.mkdirSync(folder);
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
const fixture=path.join(root,'adapter.cjs'),journal=path.join(root,'invocations.jsonl');
const reply='已按旧规则核对已有的登记表。';
const scenario='ARCH-R24';
fs.copyFileSync(path.join(__dirname,'fixtures/delivery-1-cli.cjs'),path.join(root,'receipt-fixture.cjs'));
fs.writeFileSync(fixture,"setTimeout(()=>require('./receipt-fixture.cjs'),750);\n");
fs.writeFileSync(path.join(root,'case.json'),JSON.stringify({project,cases:{legacy:scenario}}));
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite'));
try {
  store.set('project',project);
  store.set('tools',{codex:path.join(root,'no-codex.exe'),antigravity:path.join(root,'no-agy.exe')});
  store.set('cliAdaptersV1',[{schemaVersion:1,protocol:'agentdeck-cli-v1',id:'receipt-fixture',name:'本机验收 CLI',
    executable:process.execPath,args:[fixture],access:['read','write'],revision:randomUUID()}]);
  store.updateRole({id:'reviewer',provider:'receipt-fixture',model:'receipt-local'});
} finally {store.close();}

dialog.showErrorBox=(title,message)=>{console.error(title+'：'+message);app.exit(1);};
require(path.join(bundle,'desktop/main.cjs'));

async function wait(label,read) {
  const deadline=Date.now()+18000;
  while(Date.now()<deadline) {
    const value=await read();
    if(value) return value;
    await delay(40);
  }
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const win=await wait('Electron 工作台',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const click=async id=>{
    await wait(id,()=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return Boolean(el && !el.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const type=(id,value)=>dom((id,value)=>{
    const el=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
    el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },id,value);
  const choose=async directory=>{
    const showOpenDialog=dialog.showOpenDialog;
    dialog.showOpenDialog=(parent,options)=>{
      assert.equal(parent,win);
      assert.equal(options.title,'选择交付记录保存目录');
      assert.deepEqual(options.properties,['openDirectory']);
      return {canceled:false,filePaths:[directory]};
    };
    try {
      await click('automation-choose-delivery-directory');
      await wait('保存目录显示在编辑器',async()=>await read('automation-delivery-directory','value')===directory);
    } finally {dialog.showOpenDialog=showOpenDialog;}
  };
  const readRule=async()=> (await snapshot()).automations.rules[0];

  await click('nav-automations');
  await click('automation-new');
  assert.equal(await read('automation-save-delivery-toggle','checked'),false);
  const title='核对登记表 '+scenario;
  await type('automation-name','轮次交付');
  await type('automation-text',title);
  await type('automation-type','interval');
  await click('automation-save-delivery-toggle');
  await choose(exportsDir);
  await click('automation-save');
  const rule=await wait('保存规则',readRule);
  assert.equal(rule.deliveryDirectory,exportsDir);

  win.showInactive();
  await wait('工作台可见',()=>win.isVisible());
  await click('automation-run-'+rule.id);
  win.close();
  await wait('工作台收纳到托盘',()=>!win.isDestroyed() && !win.isVisible());
  assert.deepEqual(fs.readdirSync(exportsDir),[]);
  await wait('窗口隐藏时写入隔离目录',()=>fs.readdirSync(exportsDir).find(file=>file.endsWith('.md')));
  assert.equal(win.isVisible(),false);
  const saved=await wait('运行记录保存成功',async()=> (await readRule()).history.find(entry=>entry.deliveryRecord?.state==='saved'));
  assert.equal(saved.state,'completed');
  const {filename}=saved.deliveryRecord;
  assert.deepEqual(fs.readdirSync(exportsDir),[filename]);
  const bytes=fs.readFileSync(path.join(exportsDir,filename));
  const markdown=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  assert.ok(markdown.startsWith('# '+title+'\n\n'));
  assert.ok(markdown.endsWith('## 最终回复原文\n\n'+reply));
  win.showInactive();
  await wait('重新打开后工作台可见',()=>win.isVisible());
  const status=await wait('界面显示保存回执',()=>read('automation-history-delivery-record-'+saved.runId));
  assert.equal(status,'交付记录已保存 · '+filename);

  await click('automation-edit-'+rule.id);
  assert.equal(await read('automation-save-delivery-toggle','checked'),true);
  assert.equal(await read('automation-delivery-directory','value'),exportsDir);
  await choose(unavailable);
  await click('automation-save');
  await wait('更新后的保存目录',async()=> (await readRule()).deliveryDirectory===unavailable);
  fs.rmdirSync(unavailable);
  await click('automation-run-'+rule.id);
  const failed=await wait('目录失效的保存回执',async()=> (await readRule()).history.find(entry=>entry.deliveryRecord?.state==='failed'));
  assert.equal(failed.state,'completed');
  assert.notEqual(failed.deliveryRecord.filename,filename);
  const failure=await wait('界面显示保存失败原因',()=>read('automation-history-delivery-record-'+failed.runId));
  assert.equal(failure,'交付记录保存失败 · '+failed.deliveryRecord.filename+' · 保存目录不存在或不可用。');
  assert.equal(fs.readFileSync(journal,'utf8').trim().split('\n').length,2);
  assert.deepEqual(fs.readdirSync(exportsDir),[filename]);
  console.log('PASS Electron 规则编辑、目录选择 IPC、托盘隐藏时真实写入 UTF-8 Markdown、运行记录显示文件名及目录失效原因。两轮 CLI 各执行一次。');
}

verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
