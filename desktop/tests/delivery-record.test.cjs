'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {Store}=require('../core/store.cjs');
const {saveDeliveryRecord}=require('../core/delivery-record.cjs');
const {finalDeliveryView}=require('../core/final-delivery-view.cjs');

const oldReply='  原话 🧭\r\n\r\n- 中文 Markdown  \r\n\r\n网页预览尚未实测\r\n';
const completedAt=Date.UTC(2026,11,3,9);
const commit='a'.repeat(40);
const patch='--- a/docs/结果.md\n+++ b/docs/结果.md\n@@ -1 +1 @@\n-旧\n+新';
const first={
  id:'old',prompt:'第一轮：验收 / 记录',state:'completed',finishedAt:completedAt,
  steps:[
    {id:'work',roleId:'writer',state:'completed',access:'write',output:'阶段内容',diff:patch,
      files:['只有声明.md'],sessionId:'后台账号'},
    {id:'summary',roleId:'manager',kind:'summary',state:'completed',output:oldReply,rawOutput:'后台原始答复'},
    {id:'remediation',roleId:'writer',state:'completed',output:'文件补交内容',deliveryRemediation:{scopes:['file']}},
  ],
  verifications:[
    {id:'failed',kind:'test',state:'failed',exitCode:1,command:'npm test',finishedAt:completedAt-4,log:'内部运行日志'},
    {id:'passed',kind:'test',required:true,state:'passed',exitCode:0,scriptId:'npm:test:windows-ui',
      command:'npm run test:windows-ui',finishedAt:completedAt-3},
    {id:'contradictory',kind:'test',state:'passed',exitCode:2,command:'npm run test:contradictory',finishedAt:completedAt-5},
    {id:'legacy-failed',kind:'test',state:'failed',exitCode:1,scriptId:'npm:test:legacy'},
    {id:'legacy-test',kind:'test',state:'passed',exitCode:0,scriptId:'node:test',command:'node --test 私有位置'},
    {id:'unfinished',kind:'browser',state:'running',url:'http://隐私地址'},
    {id:'legacy-browser',kind:'browser',state:'passed',results:Array.from({length:9},()=>({state:'passed'}))},
  ],
  acceptance:{replyContains:'验收条件原文'},
  deliveryChecks:[{state:'passed',checkedAt:completedAt-2,replyStepId:'summary',detail:'内部验收详情'}],
  gitDelivery:{commit,pr:{number:22,isDraft:true,url:'https://github.com/example/app/pull/22'},
    history:[{commit:'b'.repeat(40),pr:{number:21,isDraft:true}}],failure:{excerpt:'内部检查日志'}},
};
const second={id:'new',prompt:'第二轮',state:'completed',finishedAt:completedAt+100,
  steps:[{id:'new-work',roleId:'writer',state:'completed',output:'自称全部通过',files:['无证据.md']},
    {id:'new-final',roleId:'manager',kind:'summary',state:'completed',output:'第二轮原话'}]};
const directReply='  开发工程师直接回复 🧭\r\n\r\n- 保留原话  \r\n';
const direct={id:'direct',prompt:'单职位旧轮',state:'completed',finishedAt:completedAt-1000,
  steps:[{id:'direct-work',kind:'work',roleName:'开发工程师',state:'completed',output:directReply}]};
const ref={threadId:'conversation',runId:'old',stepId:'summary',attempt:1};

async function fixture(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-delivery-record-')));
  let archive;
  t.after(async()=>{
    archive?.close();
    assert.equal(await fs.realpath(root),root);
    await fs.rm(root,{recursive:true,force:true});
  });
  const database=path.join(root,'workspace.sqlite');
  const store=new Store(database);
  const thread={id:ref.threadId,title:'对话标题',project:root,createdAt:completedAt-1000,updatedAt:completedAt+100,runs:[first,direct,second]};
  store.save(thread);
  store.close();
  archive=new Store(database);
  // The in-memory run can change before a new reply is archived.
  archive.threads.get(ref.threadId).runs[0].steps[1].output='尚未写入归档';
  return {root,archive,thread};
}

test('按所选过去轮次写入 UTF-8 原话和可核对的交付凭据',async t=>{
  const {root,archive}=await fixture(t);
  const view=finalDeliveryView(archive.readArchivedThread(ref.threadId).runs[0]);
  assert.deepEqual(view.collaboration.attentionChecks.map(record=>record.id),['legacy-failed','failed']);
  assert.equal(view.collaboration.result,undefined);
  assert.equal(view.saveableReply.output,oldReply);
  const output=path.join(root,'交付.md');
  await fs.writeFile(output,'待覆盖');
  const saved=await saveDeliveryRecord(archive,{...ref,filePath:path.join(root,'无效.md'),body:'替换原话'},async options=>{
    assert.deepEqual(options,{title:'保存交付记录',defaultPath:'第一轮：验收 _ 记录.md',
      filters:[{name:'Markdown',extensions:['md']}]});
    return {canceled:false,filePath:output};
  });
  assert.equal(saved,true);
  const content=new TextDecoder('utf-8',{fatal:true}).decode(await fs.readFile(output));
  const [meta,reply]=content.split('## 最终回复原文\n\n');
  assert.equal(reply,oldReply);
  for(const expected of ['第一轮','2026-12-03T09:00:00.000Z','结果.md','项目测试（npm test） · 失败 · 退出码 1',
    '必跑测试（npm:test:windows-ui） · 通过 · 退出码 0','交付验收 · 通过',commit,'草稿 PR #22','https://github.com/example/app/pull/22']) {
    assert.ok(meta.includes(expected),expected);
  }
  assert.match(meta,/^- 项目测试（node:test） · 通过 · 退出码 0$/m);
  assert.match(meta,/^- 项目测试（npm:test:legacy） · 失败 · 退出码 1$/m);
  assert.match(meta,/^- 浏览器验证 · 通过 · 9 项通过$/m);
  assert.doesNotMatch(content,/第二轮|自称|阶段内容|内部|后台|声明|补交内容|隐私地址|验收条件原文|test:contradictory|私有位置|草稿 PR #21/);
  await assert.rejects(fs.access(path.join(root,'无效.md')),{code:'ENOENT'});
});

test('没有证据时只写任务、完成时间和最终回复',async t=>{
  const {root,archive}=await fixture(t);
  const output=path.join(root,'本轮.md');
  const saved=await saveDeliveryRecord(archive,{...ref,runId:'new',stepId:'new-final'},async()=>({filePath:output}));
  assert.equal(saved,true);
  assert.equal(await fs.readFile(output,'utf8'),'# 第二轮\n\n完成时间 · 2026-12-03T09:00:00.100Z\n\n## 最终回复原文\n\n第二轮原话');
});

test('保存单职位旧轮的归档原话，兼容缺少尝试号和交付凭据的记录',async t=>{
  const {root,archive}=await fixture(t);
  const output=path.join(root,'单职位.md');
  archive.threads.get(ref.threadId).runs[1].steps[0].output='尚未归档的回复';
  assert.equal(await saveDeliveryRecord(archive,{...ref,runId:'direct',stepId:'direct-work'},
    async()=>({filePath:output})),true);
  assert.equal(await fs.readFile(output,'utf8'),
    '# 单职位旧轮\n\n完成时间 · 2026-12-03T08:59:59.000Z\n\n## 最终回复原文\n\n'+directReply);
});

test('单职位只接受该轮最终正文的实际尝试',async t=>{
  const {root,archive,thread}=await fixture(t);
  const final={...direct.steps[0],attempt:2,attemptHistory:[{attempt:1,state:'failed',output:'失败的尝试'}]};
  const handoff={...final,id:'handoff',handoff:{kind:'review'},output:'协作过程意见'};
  const run={...direct,steps:[handoff,final]};
  archive.save({...thread,runs:[run,second]});
  const current={...ref,runId:direct.id,stepId:final.id,attempt:2};
  const never=async()=>assert.fail('不应打开保存对话框');
  const output=path.join(root,'重试交付.md');
  assert.equal(await saveDeliveryRecord(archive,current,async()=>({filePath:output})),true);
  const content=await fs.readFile(output,'utf8');
  assert.equal(content.split('## 最终回复原文\n\n')[1],directReply);
  assert.doesNotMatch(content,/失败的尝试|协作过程意见/);
  for(const invalid of [{attempt:1},{stepId:handoff.id},{runId:second.id}]) {
    await assert.rejects(saveDeliveryRecord(archive,{...current,...invalid},never),/不可保存/);
  }
  for(const changes of [{state:'running'},{state:'failed'},{state:'cancelled'},
    {parallel:{state:'ready'}},{proposalId:'draft'},{steps:[{...handoff,id:final.id}]}]) {
    archive.save({...thread,runs:[{...run,...changes}]});
    await assert.rejects(saveDeliveryRecord(archive,current,never),/不可保存/);
  }
});

test('只接受可见最终步骤，取消后保持归档和文件不变',async t=>{
  const {root,archive,thread}=await fixture(t);
  const output=path.join(root,'原文件.md');
  await fs.writeFile(output,'保留原文件');
  const choose=async()=>({canceled:true,filePath:output});
  assert.equal(await saveDeliveryRecord(archive,ref,choose),false);
  assert.equal(await fs.readFile(output,'utf8'),'保留原文件');
  assert.equal(archive.readArchivedThread(ref.threadId).runs[0].steps[1].output,oldReply);
  const never=async()=>assert.fail('不应打开保存对话框');
  for(const invalid of [{stepId:'work'},{runId:'new'},{threadId:'other'},{attempt:2}]) {
    await assert.rejects(saveDeliveryRecord(archive,{...ref,...invalid},never),/不可保存/);
  }
  const shelved=structuredClone(thread);
  for(const changes of [
    {state:'running'},{parallel:{state:'ready'}},{proposalId:'draft'},
    {deliveryChecks:[{state:'failed'}]},
    {steps:first.steps.map(step=>step.id==='work'?{...step,state:'failed'}:step)},
  ]) {
    archive.save({...shelved,runs:[{...first,...changes}]});
    await assert.rejects(saveDeliveryRecord(archive,ref,never),/不可保存/);
  }
});

test('优先使用归档的净改动并忽略当前提交之外的 PR',async t=>{
  const {root,archive,thread}=await fixture(t);
  const recorded={...first,taskChanges:[
    {file:'src/当前.ts',before:null,after:'1'.repeat(64)},
    {file:'../越界.txt',before:null,after:'1'.repeat(64)},
    {file:'冲突.txt',before:null,after:'1'.repeat(64),conflict:true},
    {file:'复原.txt',before:'1'.repeat(64),after:'1'.repeat(64)},
  ],gitDelivery:{commit,history:first.gitDelivery.history}};
  archive.save({...thread,runs:[recorded,second]});
  const output=path.join(root,'净改动.md');
  await saveDeliveryRecord(archive,ref,async()=>({filePath:output}));
  const content=await fs.readFile(output,'utf8');
  assert.ok(content.includes('当前.ts'));
  assert.doesNotMatch(content,/越界|冲突.txt|复原.txt|结果.md|草稿 PR/);
});
