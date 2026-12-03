'use strict';

// Run with Electron and a fresh %TEMP%/agentdeck-workflow-fields-<32 hex>/profile.
// Exercises the shipped renderer and IPC without submitting any CLI task.
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-workflow-fields-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite'))) {
  console.error('需要新的隔离测试目录。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
const first=path.join(root,'原项目'),second=path.join(root,'第二个项目');
for(const dir of [first,second,profile]) fs.mkdirSync(dir,{recursive:true});
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite'));
const prompt='在 '+first+' 检查 /api/orders 与 {{order.total}}，写入 2024-01-08 的 weekly.md。';
const at=Date.now(),custom='人工要求：保留 /api/orders 与 {{order.total}}。';
try {
  store.set('project',first);
  store.set('tools',{codex:path.join(root,'unavailable-codex.exe'),antigravity:path.join(root,'unavailable-agy.exe')});
  const old={id:'success',state:'completed',createdAt:at,updatedAt:at,prompt,source:{kind:'plugin',commands:[]},
    acceptance:{path:'reports/weekly.md',contains:'报告 2024-01-08',replyContains:'完成 weekly.md',freshness:'changed'},
    deliveryChecks:[{state:'passed',checkedAt:at,detail:'测试夹具已完成。'}],
    steps:[{id:'writer',kind:'work',roleId:'developer',roleName:'开发工程师',access:'write',provider:'codex',state:'completed',goal:prompt,dependsOn:[],output:'这是过去的答复。'},
      {id:'review',kind:'review',roleId:'reviewer',roleName:'审查员',access:'read',provider:'codex',state:'completed',goal:'只读核对 weekly.md',dependsOn:['writer'],output:'完成 weekly.md'}]};
  store.save({id:'origin',title:'已验收的报告',project:first,createdAt:at,updatedAt:at,runs:[old]});
} finally {store.close();}

app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));

async function wait(name,read) {
  const end=Date.now()+10000;
  while(Date.now()<end) {const value=await read();if(value)return value;await delay(45);}
  throw new Error('等待超时：'+name);
}

async function verify() {
  await app.whenReady();
  const win=await wait('发布版窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const state=()=>dom(()=>window.agentDeck.snapshot());
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const read=(id,key='value')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const type=(id,value)=>dom((id,value)=>{
    const field=document.querySelector('[data-testid="'+id+'"]');field.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
    field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },id,value);
  await wait('插件任务可保存',()=>read('workflow-capture-success','textContent'));
  await click('workflow-capture-success');
  await wait('模板弹窗',()=>read('workflow-save-dialog','open'));
  assert.match(await read('workflow-template'),/\{\{project\}\}/);
  assert.match(await read('workflow-template'),/\{\{date\}\}/);
  assert.equal(await read('workflow-file-template'),'reports/{{filename}}');
  await type('workflow-name','报告复核');
  await type('workflow-step-step-2',custom);
  await click('workflow-parameterize-date');
  await wait('仅关闭日期建议',async()=>(await read('workflow-template')).includes('2024-01-08'));
  assert.equal(await read('workflow-step-step-2'),custom);
  assert.equal(await read('workflow-text-template'),'报告 2024-01-08');
  await click('workflow-parameterize-filename');
  await wait('恢复旧文件名',async()=>(await read('workflow-file-template'))==='reports/weekly.md');
  await click('workflow-parameterize-filename');
  await wait('还原文件名参数',async()=>(await read('workflow-file-template'))==='reports/{{filename}}');
  await click('workflow-save');
  const flow=await wait('真实保存流程',async()=>(await state()).workflows.find(item=>item.name==='报告复核'));
  assert.deepEqual(flow.parameters.map(p=>p.id),['project','filename']);
  assert.equal(flow.steps[1].goal,custom);
  assert.deepEqual(flow.steps[1].dependsOn,[flow.steps[0].id]);
  assert.equal(flow.acceptance.freshness,'changed');
  assert.ok(flow.text.includes('/api/orders') && flow.text.includes('{{order.total}}'));
  await wait('流程库',()=>read('workflow-project','tagName'));
  await type('workflow-project',second);
  await type('workflow-value-filename','../escape.md');
  await wait('非法文件名反馈',()=>read('workflow-error','textContent'));
  await type('workflow-value-filename','new.md');
  await wait('预览实际项目和文件',async()=>{const preview=await read('workflow-plan','textContent');return preview?.includes(second) && preview.includes('reports/new.md');});
  await click('workflow-automate');
  await wait('规则继承模板',async()=>(await read('automation-workflow'))===flow.id);
  assert.equal(await read('automation-workflow-value-filename'),'new.md');
  assert.equal(await read('automation-project'),second);
  assert.equal(await read('automation-role','tagName'),undefined);
  await type('automation-type','manual');
  await type('automation-workflow-value-filename','scheduled.md');
  await click('automation-save');
  const rule=await wait('真实保存流程规则',async()=>(await state()).automations.rules.find(item=>item.workflow?.id===flow.id));
  assert.equal(rule.workflow.values.filename,'scheduled.md');
  assert.equal(rule.project,second);
  assert.equal(rule.schedule.type,'manual');
  await wait('规则中的来源按钮',()=>read('automation-workflow-'+rule.id,'textContent'));
  await click('automation-workflow-'+rule.id);
  await wait('打开流程来源',()=>read('workflow-origin','textContent'));
  await click('workflow-origin');
  await wait('返回此前的原轮次',()=>read('run-success','textContent'));
  assert.equal((await state()).threads.length,1);
  console.log('PASS · 实际 IPC：插件成功轮、独立日期/文件名建议、保留已编辑步骤和技术模板、跨项目预览、流程规则与来源双向跳转。');
}
verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
