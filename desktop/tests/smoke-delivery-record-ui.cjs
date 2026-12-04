'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow,clipboard,dialog}=require('electron');

const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-delivery-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.realpathSync(root)!==root ||
  fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink() ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {
  console.error('需要未使用的隔离临时目录。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP);
const project=path.join(root,'project'),exportsDir=path.join(root,'exports');
const destination=path.join(exportsDir,'另存的交付.md');
const directDestination=path.join(exportsDir,'单职位交付.md');
const adapter=path.join(root,'copy-delivery-cli.cjs');
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
for(const folder of [project,exportsDir]) fs.mkdirSync(folder);
fs.copyFileSync(path.join(__dirname,'fixtures/copy-delivery-cli.cjs'),adapter);
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite'));
const now=Date.now(),threadId='delivery-chat',title='首轮界面交付',reply='  中文原话 🧭\r\n\r\n- 可打开的 Markdown  \r\n';
const directTitle='单职位旧轮交付',directReply='  开发工程师直接完成 🧭\r\n\r\n- 保留原文  \r\n';
const commit='a'.repeat(40);
const round=(id,prompt,output,properties={})=>({id,prompt,createdAt:now-5000,finishedAt:now-1000,state:'completed',steps:[
  {id:id+'-work',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',output:'实施过程',
    diff:'--- a/docs/记录.md\n+++ b/docs/记录.md\n@@ -1 +1 @@\n-旧\n+新'},
  {id:id+'-final',roleId:'manager',roleName:'项目经理',kind:'summary',state:'completed',output,rawOutput:'内部原文'},
],...properties});
const singleVerificationFailure=(id,source)=>round(id,'单职位验证失败','',{
  source,
  verifications:[{id:id+'-test',kind:'test',state:'failed',exitCode:1,command:'npm test'}],
  steps:[{id:id+'-work',roleId:'developer',roleName:'开发工程师',kind:'work',state:'completed',output:'验证前的回复'}],
});
try {
  store.set('project',project);
  store.set('cliAdaptersV1',[{schemaVersion:1,protocol:'agentdeck-cli-v1',id:'copy-delivery-test',name:'交付回执 CLI',
    executable:process.execPath,args:[adapter],access:['read','write']}]);
  for(const id of ['manager','developer','reviewer']) store.updateRole({id,provider:'copy-delivery-test',model:'copy-local'});
  store.save({id:threadId,title:'交付原对话',project,createdAt:now-5000,updatedAt:now,runs:[
    round('early',title,reply,{verifications:[
      {id:'early-test',kind:'test',state:'passed',exitCode:0,command:'npm test',
        startedAt:now-3000,finishedAt:now-2000,log:'运行日志内容'},
      {id:'early-browser',kind:'browser',state:'passed',results:[{state:'passed'}]},
    ],
    gitDelivery:{commit,pr:{number:22,isDraft:true,url:'https://github.com/example/app/pull/22'}}}),
    {id:'direct',prompt:directTitle,createdAt:now-4200,finishedAt:now-2100,state:'completed',steps:[
      {id:'direct-work',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'completed',attempt:1,output:directReply},
    ]},
    round('later','后续界面交付','后续回复'),
    round('unfinished','未完成','未交付',{state:'failed'}),
    round('attention','仍需处理','有正文但审查未通过',{deliveryChecks:[{state:'failed'}]}),
    singleVerificationFailure('direct-test-failed'),
    singleVerificationFailure('automation-test-failed',{kind:'automation',id:'test-rule',name:'单职位规则'}),
    round('empty','没有可用正文',' \r\n',{steps:[
      {id:'empty-work',roleId:'developer',roleName:'开发工程师',kind:'work',state:'completed',output:' \r\n'},
    ]}),
    round('parallel','并行待采纳','待采纳',{parallel:{state:'ready',branches:[],checks:[]}}),
    round('proposal','网页草稿','草稿回复',{proposalId:'draft'}),
  ]});
} finally {store.close();}

dialog.showErrorBox=(title,message)=> {
  console.error(title+'：'+message);
  app.exit(1);
};
const clipboardWrites=[];
let rejectClipboard=false;
const originalWriteText=clipboard.writeText;
clipboard.writeText=text=>{
  if(rejectClipboard) throw new Error('Isolated clipboard write failure');
  clipboardWrites.push(text);
};
require(path.join(bundle,'desktop/main.cjs'));

async function wait(label,read) {
  const deadline=Date.now()+12000;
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
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const entry='save-delivery-early';
  const thread='thread-'+threadId;
  await wait('交付原对话',()=>read(thread));
  await click(thread);
  await wait('首轮保存入口',()=>read(entry));
  assert.equal(await dom(()=>document.querySelector('[data-testid="final-result-early"] [data-testid="save-delivery-early"]')?.textContent),'保存交付记录');
  assert.equal(await read('save-delivery-later'),'保存交付记录');
  const directEntry='save-delivery-direct';
  assert.equal(await dom(()=>document.querySelector('[data-testid="reply-direct-work"][data-final-delivery] [data-testid="save-delivery-direct"]')?.textContent),'保存交付记录');
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="run-direct"] [data-testid^="save-delivery-"]').length),1);
  assert.equal(await read('final-result-direct'),undefined);
  for(const id of ['unfinished','parallel','proposal']) assert.equal(await read('save-delivery-'+id),undefined);
  for(const id of ['unfinished','attention','empty','parallel','proposal']) assert.equal(await read('copy-delivery-'+id),undefined,id);
  assert.ok(await read('run-attention-attention'));
  for(const id of ['direct-test-failed','automation-test-failed']) {
    assert.equal(await read('copy-delivery-'+id),undefined,id);
    assert.equal(await read('save-delivery-'+id),'保存交付记录',id);
  }
  assert.ok(await read('run-attention-automation-test-failed'));

  const originalShowSaveDialog=dialog.showSaveDialog;
  const requests=[];
  dialog.showSaveDialog=(parent,options)=> {
    const response=Promise.withResolvers();
    requests.push({parent,options,resolve:response.resolve});
    return response.promise;
  };

  async function chooseSavePath(callNumber,result,button=entry,taskTitle=title) {
    await click(button);
    const request=await wait('保存对话框请求 '+callNumber,()=>requests[callNumber-1]);
    assert.equal(requests.length,callNumber);
    assert.equal(request.parent,win);
    assert.deepEqual(request.options,{
      title:'保存交付记录',
      defaultPath:taskTitle+'.md',
      filters:[{name:'Markdown',extensions:['md']}],
    });
    await wait('保存请求等待路径选择',()=>read(button,'disabled'));
    request.resolve(result);
    await wait('保存请求结束后按钮恢复',async()=>await read(button,'disabled')===false);
  }

  try {
    await chooseSavePath(1,{canceled:true,filePath:''});
    assert.deepEqual(fs.readdirSync(exportsDir),[]);
    assert.equal(await dom(()=>document.querySelector('.notice')?.textContent),undefined);
    assert.equal(await read(entry),'保存交付记录');
    assert.ok(await read('final-result-early'));

    await chooseSavePath(2,{canceled:false,filePath:destination});
    await wait('保存成功提示',()=>dom(()=>document.querySelector('.notice[role="status"]')?.textContent==='交付记录已保存。'));
    await chooseSavePath(3,{canceled:false,filePath:directDestination},directEntry,directTitle);
  } finally {
    dialog.showSaveDialog=originalShowSaveDialog;
  }

  const bytes=fs.readFileSync(destination);
  const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  const [meta,raw]=content.split('## 最终回复原文\n\n');
  assert.ok(meta.startsWith('# '+title+'\n\n'));
  assert.equal(raw,reply);
  assert.deepEqual(bytes.subarray(-Buffer.byteLength(reply)),Buffer.from(reply,'utf8'));
  for(const expected of [title,new Date(now-1000).toISOString(),'docs/记录.md','项目测试（npm test） · 通过 · 退出码 0',
    '浏览器验证 · 通过 · 1 项通过',commit,'草稿 PR #22']) assert.ok(meta.includes(expected),expected);
  assert.doesNotMatch(content,/后续回复|内部原文|实施过程|运行日志内容/);
  assert.deepEqual(fs.readFileSync(directDestination),Buffer.from(
    '# '+directTitle+'\n\n完成时间 · '+new Date(now-2100).toISOString()+'\n\n## 最终回复原文\n\n'+directReply,'utf8'));
  assert.deepEqual(fs.readdirSync(exportsDir).sort(),[path.basename(destination),path.basename(directDestination)].sort());
  console.log('PASS 单职位旧轮最终正文仅显示一个保存按钮，DOM 点击经 IPC 实际写入完整 UTF-8 Markdown。');
  console.log('PASS Electron 交付记录 DOM 点击与 IPC，保存对话框参数、取消无写入、隔离目录实际写入、旧轮 UTF-8 原文及证据、成功反馈。');

  const send=text=>dom((threadId,text)=>window.agentDeck.send({threadId,text}),threadId,text);
  const readRun=runId=>dom(async (threadId,runId)=>{
    const {thread}=await window.agentDeck.threadDetail({threadId});
    return thread.runs.find(run=>run.id===runId);
  },threadId,runId);
  async function completed(runId) {
    const run=await wait('CLI 轮次结束 '+runId,async()=>{
      const current=await readRun(runId);
      return current && !['queued','running'].includes(current.state) && current;
    });
    assert.equal(run.state,'completed',run.error);
    return run;
  }
  const {runId:multiId}=await send('@开发工程师 @审查员 核对多职位交付。禁止二次委派。');
  await wait('汇总执行中',async()=>(await readRun(multiId))?.steps.some(step=>step.kind==='summary' && step.state==='running'));
  await wait('实际执行中的任务已显示',()=>read('run-'+multiId));
  assert.equal(await read('copy-delivery-'+multiId),undefined);
  fs.writeFileSync(path.join(root,'release-copy-summary'),'');
  const multi=await completed(multiId);
  const summary=multi.steps.find(step=>step.kind==='summary');
  assert.ok(multi.steps.some(step=>step.roleId==='developer' && step.state==='completed'));
  assert.ok(multi.steps.some(step=>step.roleId==='reviewer' && step.verdict==='pass'));
  assert.match(summary.output,/^  多职位最终回复 🧭\r\n\r\n/);
  assert.ok(summary.output.length>2200);
  assert.ok(summary.output.endsWith('\r\n结尾  \r\n'));

  const {runId:singleId}=await send('@开发工程师 提供普通单职位交付。');
  const single=await completed(singleId);
  assert.equal(single.steps.length,1);
  const [direct]=single.steps;
  assert.equal(direct.kind,'work');
  assert.equal(direct.output,'  普通单职位最终回复 🧭\r\n\r\n- 单独一轮  \n');
  assert.equal(JSON.parse(direct.rawOutput).reply,direct.output);

  async function verifyPosition(runId,container) {
    const button='copy-delivery-'+runId;
    await wait('复制入口 '+runId,()=>read(button));
    assert.equal(await dom((container,button)=>document.querySelector(
      '[data-testid="'+container+'"] [data-testid="'+button+'"]')?.textContent,container,button),'复制交付');
    assert.equal(await dom(runId=>document.querySelectorAll(
      '[data-testid="run-'+runId+'"] button[data-testid^="copy-delivery-"]').length,runId),1);
  }
  await verifyPosition(multiId,'final-result-'+multiId);
  assert.equal(await dom(runId=>document.querySelector('[data-testid="final-result-'+runId+'"] .rich-text').textContent.includes('结尾'),multiId),false);
  await verifyPosition(singleId,'reply-'+direct.id);
  const status=id=>read('copy-delivery-status-'+id);
  async function copy(runId,message) {
    await click('copy-delivery-'+runId);
    await wait(message+' '+runId,async()=>await status(runId)===message);
  }
  await copy(multiId,'已复制');
  assert.deepEqual(clipboardWrites,[summary.output]);
  assert.equal(await status(singleId),'');
  assert.equal(await status('later'),'');
  rejectClipboard=true;
  await copy(singleId,'复制失败');
  assert.deepEqual(clipboardWrites,[summary.output]);
  assert.equal(await status(multiId),'已复制');
  assert.equal(await read('save-delivery-'+singleId),'保存交付记录');
  rejectClipboard=false;
  await copy(singleId,'已复制');
  assert.deepEqual(clipboardWrites,[summary.output,direct.output]);
  assert.equal(await status(multiId),'已复制');
  console.log('PASS Electron 隔离剪贴板：执行中、待处理、无正文无复制入口。多职位长回复和普通单职位回复与实际 CLI 回执正文逐字一致，保留换行，逐轮提示成功、失败和重试结果。');
}

verify().finally(()=>{clipboard.writeText=originalWriteText;})
  .then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
