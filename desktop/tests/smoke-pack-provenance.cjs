'use strict';

// Run with Electron and a new --user-data-dir=%TEMP%/agentdeck-pack-ui-<32 hex>/profile.
// All plugin/pack actions use the packaged bridge. The send handler only captures the draft.
const {app,BrowserWindow,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-pack-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite'))) {
  console.error('需要新的隔离临时目录。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
const project=path.join(root,'project');
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(project);
const fromCore=name=>require(path.join(bundle,'desktop/core',name+'.cjs'));
const {Store}=fromCore('store'),{Plugins}=fromCore('plugins'),{Workflows}=fromCore('workflows'),{ExtensionPacks}=fromCore('extension-packs');
const manifest=(id,version)=>({schemaVersion:1,id,name:id,version,description:'核对此版本的报告',commands:[
  {id:'review',name:'核对报告',roleId:'reviewer',template:'核对 '+version+' 的报告。',inputs:[]}
]});
const step={id:'step-1',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',goal:'复核报告',dependsOn:[]};
const info=version=>({schemaVersion:1,kind:'agentdeck-pack',id:'tools',name:'复核工具',version,description:'版本回归验收',
  requires:{plugins:[{id:'helper',version:'1.0.0'}]},plugins:[manifest('reader',version)],
  workflows:[{id:'report',name:'复核报告',text:'复核报告',steps:[step],acceptance:null}]});
const store=new Store(path.join(profile,'workspace.sqlite')),now=Date.now();
try {
  const plugins=new Plugins({store}),workflows=new Workflows({store}),packs=new ExtensionPacks({store,plugins,workflows});
  plugins.install(manifest('helper','1.0.0'));packs.install(info('1.0.0'));packs.install(info('2.0.0'));
  store.set('project',project);
  store.set('tools',{codex:path.join(root,'disabled-codex.exe'),antigravity:path.join(root,'disabled-agy.exe')});
  store.save({id:'chat',title:'旧版扩展包记录',project,createdAt:now,updatedAt:now,
    runs:[{id:'old',prompt:'复核报告',state:'completed',createdAt:now,finishedAt:now,
      source:{kind:'plugin',commands:[{pluginId:'tools.reader',pluginVersion:'1.0.0',commandId:'review',name:'核对报告',packId:'tools',packVersion:'1.0.0'}]},
      steps:[{...step,id:'old-step',provider:'codex',state:'completed',output:'已核对。'}]}]});
} finally {store.close();}
let submitted=null;
const register=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,handle)=>register(channel,channel==='deck:send'?(_event,input)=>{submitted=input;throw new Error('隔离验收已记录草稿。');}:handle);
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(label,read) {
  const until=Date.now()+12000;
  while(Date.now()<until){const value=await read();if(value)return value;await delay(45);}
  throw new Error('等待超时：'+label);
}
async function verify() {
  await app.whenReady();
  const win=await wait('主窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(940,710);const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const element=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const type=(id,value)=>dom((id,value)=>{const node=document.querySelector('[data-testid="'+id+'"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(node,value);node.dispatchEvent(new Event('input',{bubbles:true}));},id,value);
  const changeDependency=enabled=>dom(enabled=>window.agentDeck.togglePlugin({id:'helper',enabled}),enabled);
  const present=id=>wait(id,()=>element(id,'tagName'));
  await present('source-pack');assert.match(await element('source-pack'),/v1\.0\.0/);
  await click('source-pack');await present('pack-item-tools');assert.match(await element('pack-item-tools'),/v2\.0\.0/);
  await click('pack-open-plugin-tools.reader');await present('plugin-pack-origin');
  assert.equal(await element('plugin-remove-tools.reader','tagName'),undefined);
  await click('plugin-compose');await present('send');await click('send');await wait('已捕获的来源',()=>submitted);
  assert.deepEqual([submitted.pluginCommands[0].packId,submitted.pluginCommands[0].packVersion],['tools','2.0.0']);
  await click('source-pack');await present('pack-open-workflow-tools.report');await click('pack-open-workflow-tools.report');
  await present('workflow-pack-origin');assert.equal(await element('workflow-origin','tagName'),undefined);assert.equal(await element('workflow-remove','tagName'),undefined);
  await changeDependency(false);await present('workflow-pack-issues');
  assert.match(await element('workflow-pack-issues'),/helper.*1\.0\.0/);assert.equal(await element('workflow-run','disabled'),true);
  assert.equal(await element('workflow-automate','disabled'),true);
  await click('workflow-pack-origin');await present('pack-open-plugin-tools.reader');await click('pack-open-plugin-tools.reader');
  await present('plugin-pack-issues');assert.equal(await element('plugin-compose','disabled'),true);
  await changeDependency(true);await wait('插件恢复可用',async()=>await element('plugin-compose','disabled')===false);
  await click('plugin-pack-origin');await present('pack-export');await click('pack-export');await present('pack-export-dialog');
  await type('pack-name','临时分享');await type('pack-id','share');await click('pack-plugin-workspace-review');
  await click('pack-require-plugin-helper');await click('pack-require-pack-tools');assert.equal(await element('pack-export-save','disabled'),false);
  await type('pack-id','tools');await wait('阻止自身依赖',()=>element('pack-export-save','disabled'));
  assert.match(await element('pack-export-dialog'),/不能依赖自身/);
  await type('pack-id','share');await wait('改名后可导出',async()=>await element('pack-export-save','disabled')===false);
  await changeDependency(false);await wait('选定依赖已经停用',()=>element('pack-export-save','disabled'));
  assert.match(await element('pack-export-dialog'),/helper · 已停用/);
  await click('pack-require-plugin-helper');await click('pack-require-pack-tools');await wait('移除失效依赖',async()=>await element('pack-export-save','disabled')===false);
  assert.equal(await element('pack-require-plugin-helper','disabled'),true);
  await dom(()=>document.querySelector('[data-testid="pack-export-dialog"] button[aria-label="关闭"]').click());
  await changeDependency(true);
  const before=await dom(()=>window.agentDeck.snapshot());
  assert.equal(before.packs.find(pack=>pack.id==='tools').version,'2.0.0');
  await click('pack-rollback');await present('pack-confirm-rollback');await click('pack-confirm-rollback');
  await wait('回退至历史版本',async()=>(await element('pack-item-tools')).includes('v1.0.0'));
  await click('pack-open-plugin-tools.reader');await present('plugin-compose');await click('plugin-compose');
  const message=await wait('同一条命令跨版本插入提示',()=>dom(()=>document.body.innerText.includes('草稿中已有此命令的其他扩展包版本')));
  assert.equal(message,true);assert.ok(await element('plugin-pack-origin'));
  console.log('PASS historical v1 source / active v2 contents / draft pack version / workflow without source / disabled dependency blocks actions / live wizard self reference and dependency changes / mixed-version draft remains intact');
}
verify().then(()=>app.exit(0),error=>{console.error(error.stack || error);app.exit(1);});
