'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {automationDeliveryPlan,saveAutomationDeliveryRecord,saveDeliveryRecord}=require('../core/delivery-record.cjs');
const {finalDeliveryView}=require('../core/final-delivery-view.cjs');
const {HistorySearchIndex}=require('../core/history-search-index.cjs');
const windowsUiSuites=require('../core/windows-ui-suites.cjs');

const oldReply='  原话 🧭\r\n\r\n- 中文 Markdown  \r\n\r\n网页预览尚未实测\r\n';
const completedAt=Date.UTC(2026,11,3,9);
const commit='a'.repeat(40);
const failedId='667a3a06-7d3e-47d8-9159-cbeb61796528';
const passedId='c8fa7e53-e366-49ab-a255-168ff26f4603';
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
    {id:failedId,kind:'test',state:'failed',exitCode:1,scriptId:'npm:test',command:'npm test',
      finishedAt:completedAt-4,log:'内部运行日志'},
    {id:passedId,kind:'test',state:'passed',exitCode:0,scriptId:'npm:test',command:'npm test',finishedAt:completedAt-3},
    {id:'contradictory',kind:'test',state:'passed',exitCode:2,command:'npm run test:contradictory',finishedAt:completedAt-5},
    {id:'legacy-failed',legacy:true,kind:'test',state:'failed',exitCode:1,scriptId:'npm:test:legacy'},
    {kind:'test',state:'passed',exitCode:0,scriptId:'node:test',command:'node --test 私有位置'},
    {id:'unfinished',kind:'browser',state:'running',url:'http://隐私地址'},
    {id:'legacy-browser',legacy:true,kind:'browser',state:'passed',results:Array.from({length:9},()=>({state:'passed'}))},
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

test('逐项报告按原要求顺序绑定最新证据，保留选填失败和未验证，不复制输入值或测试日志',async t=>{
  const {root,archive}=await fixture(t);
  const thread=archive.readArchivedThread(ref.threadId);
  const run=thread.runs[0];
  run.acceptance={version:1,items:[
    {id:'doc',text:'更新说明',required:true,kind:'file',path:'说明.md',contains:'原文',freshness:'changed'},
    {id:'reply',text:'说明结果',required:true,kind:'reply',replyContains:'原话'},
    {id:'check',text:'跑测试',required:true,kind:'test',scriptId:'npm:test'},
    {id:'web',text:'网络错误',required:false,kind:'browser',url:'http://localhost/',steps:[
      {action:'fill',selector:'#input',value:'私密输入'},{action:'assertText',selector:'#error',value:'网络错误提示'}]},
    {id:'human',text:'核对页面',required:false,kind:'manual'},
  ]};
  run.deliveryChecks.push({state:'passed',checkedAt:completedAt,items:[
    {id:'human',state:'failed',manualNote:'布局错位'},
    {id:'web',state:'unverified',detail:'未执行网络分支'},
    {id:'check',state:'passed',verificationId:passedId,workspace:'原项目',attempt:2},
    {id:'reply',state:'passed',replyStepId:'summary',replySHA256:'c'.repeat(64)},
    {id:'doc',state:'passed',sha256:'d'.repeat(64),freshness:'created'},
  ].map(item=>({...item,checkedAt:completedAt}))});
  archive.save(thread);
  const output=path.join(root,'逐项.md');
  await saveDeliveryRecord(archive,ref,async()=>({filePath:output}));
  const body=await fs.readFile(output,'utf8');
  const report=body.slice(body.indexOf('交付验收'));
  assert.match(report,/更新说明.*说明结果.*跑测试.*选填 · 浏览器 · 未验证.*选填 · 人工确认 · 失败/s);
  for(const value of ['说明.md','created','d'.repeat(64),'summary','c'.repeat(64),passedId,'原项目','尝试','网络错误提示',
    '未执行网络分支','布局错位','2026-12-03T09:00:00.000Z']) assert.ok(report.includes(value),value);
  assert.doesNotMatch(body,/私密输入|内部运行日志|内部验收详情/);
});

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
  assert.deepEqual(view.collaboration.attentionChecks.map(record=>record.id),['legacy-failed']);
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
  for(const expected of ['第一轮','2026-12-03T09:00:00.000Z','结果.md','交付验收 · 通过',commit,'草稿 PR #22','https://github.com/example/app/pull/22']) {
    assert.ok(meta.includes(expected),expected);
  }
  const attempts=meta.split('\n').filter(line=>line.startsWith('- 项目测试（npm:test）'));
  assert.deepEqual(attempts,[
    '- 项目测试（npm:test） · 失败 · 退出码 1 · 2026-12-03T08:59:59.996Z · 回执 ID ` '+failedId+' `',
    '- 项目测试（npm:test） · 通过 · 退出码 0 · 2026-12-03T08:59:59.997Z · 回执 ID ` '+passedId+' `',
  ]);
  const index=new HistorySearchIndex({database:path.join(root,'workspace.sqlite')});
  try {
    for(const [position,line] of attempts.entries()) {
      const query=/回执 ID ` (.+) `$/.exec(line)[1];
      const {total,results:[hit]}=index.query({query,kind:'verification'});
      assert.equal(total,1);
      assert.deepEqual([hit.runId,hit.scope,hit.recordId,hit.valuePath],
        [ref.runId,'verification',query,['runs',0,'verifications',position,'id']]);
    }
  } finally {index.close();}
  assert.match(meta,/^- 项目测试（node:test） · 通过 · 退出码 0$/m);
  assert.match(meta,/^- 项目测试（npm:test:legacy） · 失败 · 退出码 1$/m);
  assert.match(meta,/^- 浏览器验证 · 通过 · 9 项通过$/m);
  assert.doesNotMatch(content,/第二轮|自称|阶段内容|内部|后台|声明|补交内容|隐私地址|验收条件原文|test:contradictory|私有位置|草稿 PR #21/);
  await assert.rejects(fs.access(path.join(root,'无效.md')),{code:'ENOENT'});
});

test('手动保存保留本轮 PR 的编号和匹配链接、草稿标注及原话',async t=>{
  const {root,archive,thread}=await fixture(t);
  const {pr}=first.gitDelivery;
  const cases=[
    ...['OPEN','MERGED','CLOSED'].map(state=>({
      name:state,pr:{...pr,state,isDraft:false},prLine:'- PR #22 · <'+pr.url+'>',
    })),
    {name:'draft',pr:{...pr,state:'OPEN'},prLine:'- 草稿 PR #22 · <'+pr.url+'>'},
    {name:'mismatch',pr:{...pr,state:'OPEN',isDraft:false,url:pr.url.replace('/pull/22','/pull/23')},prLine:'- PR #22'},
    {name:'commit-only'},
  ];
  for(const {name,pr,prLine} of cases) {
    archive.save({...thread,runs:[{...first,gitDelivery:{...first.gitDelivery,pr}},second]});
    const output=path.join(root,name+'.md');
    assert.equal(await saveDeliveryRecord(archive,ref,async()=>({filePath:output})),true,name);
    const content=await fs.readFile(output,'utf8');
    const [meta,reply]=content.split('## 最终回复原文\n\n');
    const gitSection=meta.split('## Git 交付\n\n')[1]?.split('\n\n')[0];
    assert.equal(gitSection,['- 提交 '+commit,prLine].filter(Boolean).join('\n'),name);
    assert.equal(reply,oldReply,name);
  }
});

test('手动与自动保存按浏览器回执标出失败步骤并保留复测和原话',async t=>{
  const {root,archive,thread}=await fixture(t);
  const steps=[
    {action:'click',selector:'#start'},
    {action:'assertText',selector:'#result',value:'完成'},
    {action:'assertCount',selector:'.item',value:3},
  ];
  const run={
    id:'browser-retest',prompt:'浏览器复测交付',state:'completed',finishedAt:completedAt,
    source:{kind:'automation',name:'浏览器复测交付',deliveryDirectory:root},
    steps:[{id:'summary',kind:'summary',state:'completed',output:oldReply}],
    verifications:[
      {id:failedId,kind:'browser',state:'failed',steps,
        results:[{action:'click',state:'passed'},{action:'assertText',state:'failed'}]},
      {id:passedId,kind:'browser',state:'passed',steps,
        results:steps.map(({action})=>({action,state:'passed'}))},
      {id:'load-failure',kind:'browser',state:'failed',steps,results:[],error:'页面加载失败'},
      {id:'old-no-results',kind:'browser',state:'failed',steps},
    ],
  };
  archive.save({...thread,runs:[run]});
  const savedThread=archive.readArchivedThread(ref.threadId);
  const output=path.join(root,'浏览器复测手动交付.md');
  assert.equal(await saveDeliveryRecord(archive,{...ref,runId:run.id},async()=>({filePath:output})),true);
  const plan=automationDeliveryPlan(savedThread,savedThread.runs[0]);
  assert.ok(plan);
  assert.deepEqual(await saveAutomationDeliveryRecord(savedThread,plan),{state:'saved',filename:plan.filename});

  const bytes=await fs.readFile(output);
  assert.deepEqual(await fs.readFile(path.join(root,plan.filename)),bytes);
  const [meta,reply]=bytes.toString('utf8').split('## 最终回复原文\n\n');
  assert.equal(reply,savedThread.runs[0].steps[0].output);
  assert.deepEqual(meta.split('## 验证结果\n\n')[1].trim().split('\n'),[
    '- 浏览器验证 · 失败 · 回执 ID ` '+failedId+' `',
    '  - 第 2 步 · 断言文字',
    '- 浏览器验证 · 通过 · 3 项通过 · 回执 ID ` '+passedId+' `',
    '- 浏览器验证 · 失败 · 回执 ID ` load-failure `',
    '- 浏览器验证 · 失败 · 回执 ID ` old-no-results `',
  ]);
});

test('没有证据时只写任务、完成时间和最终回复',async t=>{
  const {root,archive}=await fixture(t);
  const output=path.join(root,'本轮.md');
  const saved=await saveDeliveryRecord(archive,{...ref,runId:'new',stepId:'new-final'},async()=>({filePath:output}));
  assert.equal(saved,true);
  assert.equal(await fs.readFile(output,'utf8'),'# 第二轮\n\n完成时间 · 2026-12-03T09:00:00.100Z\n\n## 最终回复原文\n\n第二轮原话');
});

test('手动按建议名保存清理后重名的两轮，分别保留对应的最终回复',async t=>{
  const {root,archive,thread}=await fixture(t);
  archive.save({...thread,runs:[{...first,prompt:'复核/交付'},{...second,prompt:'复核:交付'}]});
  const secondRef={...ref,runId:'new',stepId:'new-final'};
  const records=[[ref,'复核_交付.md',oldReply],[secondRef,'复核_交付-第2轮.md','第二轮原话']];
  for(const [selection,filename] of records) {
    assert.equal(await saveDeliveryRecord(archive,selection,async({defaultPath})=>{
      assert.equal(defaultPath,filename);
      return {filePath:path.join(root,defaultPath)};
    }),true);
  }
  for(const [,filename,reply] of records) {
    const body=await fs.readFile(path.join(root,filename),'utf8');
    assert.equal(body.split('## 最终回复原文\n\n')[1],reply);
  }
});

test('手动保存避开较早轮次已经建议的文件名，包括带轮次后缀的标题',async t=>{
  const {root,archive,thread}=await fixture(t);
  const rounds=[
    ['复核交付','复核交付.md'],
    ['复核交付','复核交付-第2轮.md'],
    ['复核交付-第2轮','复核交付-第2轮-第3轮.md'],
    ['复核交付-第5轮','复核交付-第5轮.md'],
    ['复核交付','复核交付-2-第5轮.md'],
  ];
  const runs=rounds.map(([prompt],index)=>({
    id:'round-'+(index+1),prompt,state:'completed',
    steps:[{id:'summary',kind:'summary',state:'completed',output:'第 '+(index+1)+' 轮原话\r\n'}],
  }));
  archive.save({...thread,runs});
  for(const index of [2,1,0,4,3]) {
    const selection={...ref,runId:runs[index].id};
    assert.equal(await saveDeliveryRecord(archive,selection,async({defaultPath})=>{
      assert.equal(defaultPath,rounds[index][1]);
      return {filePath:path.join(root,defaultPath)};
    }),true);
  }
  for(const [index,[,filename]] of rounds.entries()) {
    const body=await fs.readFile(path.join(root,filename),'utf8');
    assert.equal(body.split('## 最终回复原文\n\n')[1],runs[index].steps[0].output);
  }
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

test('职位执行信息区分请求值与工具回报，不把初始请求值冒充已确认，并保留缺开始时间的失败记录',async t=>{
  const {root,archive,thread}=await fixture(t);
  const run={
    id:'exec-info',
    prompt:'私密提示词原文',
    state:'completed',
    finishedAt:completedAt+200,
    steps:[
      {
        id:'dev',
        roleId:'developer',
        roleName:'开发*_[工程师]#`~<1>&',
        kind:'work',
        state:'completed',
        startedAt:completedAt+120,
        finishedAt:completedAt+150,
        provider:'codex',
        model:'gpt-5',
        effort:'medium',
        sessionId:'secret-session-id-1',
        goal:'私密步骤目标',
        role:{id:'developer',name:'开发工程师',provider:'codex',model:'gpt-5',effort:'medium'},
        attempt:3,
        attemptHistory:[
          {
            attempt:1,
            state:'failed',
            provider:'antigravity',
            model:'claude-sonnet',
            effort:'high',
            requested:{provider:'antigravity',model:'claude-sonnet',effort:'high'},
            error:'私密错误详情',
            sessionId:'secret-session-id-0',
          },
          {
            attempt:2,
            state:'failed',
            startedAt:completedAt+105,
            finishedAt:completedAt+110,
            provider:'antigravity',
            model:'claude-sonnet',
            effort:'high',
            requested:{provider:'antigravity',model:'claude-sonnet',effort:'high'},
          },
        ],
      },
      {
        id:'rev',
        roleId:'reviewer',
        roleName:'审查员',
        kind:'review',
        state:'completed',
        startedAt:completedAt+160,
        finishedAt:completedAt+180,
        provider:'antigravity',
        model:'gemini-pro',
        effort:'low',
        confirmedModel:'gemini-pro',
        confirmedEffort:'low',
        role:{id:'reviewer',name:'审查员',provider:'antigravity',model:'gemini-pro',effort:'low'},
        attempt:1,
      },
      {
        id:'rerouted-both',
        roleId:'developer',
        roleName:'后端开发',
        kind:'work',
        state:'completed',
        startedAt:completedAt+180,
        finishedAt:completedAt+181,
        provider:'codex',
        model:'gpt-5-pro',
        effort:'high',
        confirmedModel:'gpt-5-pro',
        confirmedEffort:'high',
        role:{id:'developer',name:'后端开发',provider:'codex',model:'gpt-5',effort:'low'},
        attempt:1,
      },
      {
        id:'partial-model',
        roleId:'developer',
        roleName:'前端开发',
        kind:'work',
        state:'completed',
        startedAt:completedAt+181,
        finishedAt:completedAt+185,
        provider:'codex',
        model:'gpt-5-mini',
        effort:'',
        confirmedModel:'gpt-5-mini',
        role:{id:'developer',name:'前端开发',provider:'codex',model:'gpt-5-mini',effort:'medium'},
        attempt:1,
      },
      {
        id:'partial-effort',
        roleId:'designer',
        roleName:'动效设计',
        kind:'work',
        state:'completed',
        startedAt:completedAt+186,
        finishedAt:completedAt+190,
        provider:'antigravity',
        model:'gemini-4-neon',
        effort:'high',
        confirmedEffort:'high',
        role:{id:'designer',name:'动效设计',provider:'antigravity',model:'gemini-4-neon',effort:'high'},
        attempt:1,
      },
      {
        id:'legacy-diff-without-confirm',
        roleId:'reviewer',
        roleName:'历史审查',
        kind:'review',
        state:'completed',
        startedAt:completedAt+191,
        finishedAt:completedAt+195,
        provider:'antigravity',
        model:'gemini-pro-actual',
        effort:'high',
        role:{id:'reviewer',name:'历史审查',provider:'antigravity',model:'gemini-pro',effort:'low'},
        attempt:1,
      },
      {
        id:'unstarted',
        roleId:'designer',
        roleName:'交互设计师',
        kind:'work',
        state:'skipped',
        provider:'codex',
        model:'gpt-5-mini',
        effort:'low',
        role:{id:'designer',name:'交互设计师',provider:'codex',model:'gpt-5-mini',effort:'low'},
        attempt:1,
      },
      {
        id:'legacy',
        roleId:'planner',
        roleName:'规划师',
        kind:'plan',
        state:'completed',
        provider:'codex',
        model:'legacy-model',
        attempt:2,
        attemptHistory:[
          {attempt:1,state:'failed',provider:'codex',model:'legacy-model'},
        ],
      },
      {
        id:'final',
        roleId:'manager',
        kind:'summary',
        state:'completed',
        output:oldReply,
      },
    ],
  };
  archive.save({...thread,runs:[run]});
  const output=path.join(root,'职位执行信息.md');
  assert.equal(await saveDeliveryRecord(archive,{threadId:ref.threadId,runId:run.id,stepId:'final',attempt:1},
    async()=>({filePath:output})),true);
  const content=await fs.readFile(output,'utf8');
  const [meta,reply]=content.split('## 最终回复原文\n\n');
  assert.ok(meta.startsWith('# 私密提示词原文\n\n'));
  assert.equal(reply,oldReply);
  const section=meta.split('## 职位执行信息\n\n')[1];
  assert.ok(section);
  const lines=section.trim().split('\n');
  assert.deepEqual(lines,[
    '- 开发\\*\\_\\[工程师\\]\\#\\`\\~&lt;1&gt;&amp; · 第 1 次（首次） · 工具 antigravity · 请求模型 claude-sonnet · 请求思考程度 high · 实际模型 未确认 · 实际思考程度 未确认 · 失败',
    '- 开发\\*\\_\\[工程师\\]\\#\\`\\~&lt;1&gt;&amp; · 第 2 次（重试） · 工具 antigravity · 请求模型 claude-sonnet · 请求思考程度 high · 实际模型 未确认 · 实际思考程度 未确认 · 失败',
    '- 开发\\*\\_\\[工程师\\]\\#\\`\\~&lt;1&gt;&amp; · 第 3 次（切换模型） · 工具 codex · 请求模型 gpt-5 · 请求思考程度 medium · 实际模型 未确认 · 实际思考程度 未确认 · 已完成',
    '- 审查员 · 第 1 次（首次） · 工具 antigravity · 请求模型 gemini-pro · 请求思考程度 low · 实际模型 gemini-pro（工具回报） · 实际思考程度 low（工具回报） · 已完成',
    '- 后端开发 · 第 1 次（首次） · 工具 codex · 请求模型 gpt-5 · 请求思考程度 low · 实际模型 gpt-5-pro（工具回报） · 实际思考程度 high（工具回报） · 已完成',
    '- 前端开发 · 第 1 次（首次） · 工具 codex · 请求模型 gpt-5-mini · 请求思考程度 medium · 实际模型 gpt-5-mini（工具回报） · 实际思考程度 未确认 · 已完成',
    '- 动效设计 · 第 1 次（首次） · 工具 antigravity · 请求模型 gemini-4-neon · 请求思考程度 high · 实际模型 未确认 · 实际思考程度 high（工具回报） · 已完成',
    '- 历史审查 · 第 1 次（首次） · 工具 antigravity · 请求模型 gemini-pro · 请求思考程度 low · 实际模型 未确认 · 实际思考程度 未确认 · 已完成',
    '- 交互设计师 · 第 1 次（首次） · 工具 codex · 请求模型 gpt-5-mini · 请求思考程度 low · 实际模型 未确认 · 实际思考程度 未确认 · 已跳过（未启动）',
    '- 规划师 · 第 1 次（首次） · 工具 codex · 请求模型 未提供 · 请求思考程度 未提供 · 实际模型 未确认 · 实际思考程度 未确认 · 失败',
    '- 规划师 · 第 2 次（后续尝试） · 工具 codex · 请求模型 未提供 · 请求思考程度 未提供 · 实际模型 未确认 · 实际思考程度 未确认 · 已完成',
  ]);
  assert.doesNotMatch(section,/secret-session-id|私密提示词原文|私密步骤目标|私密错误详情/);
  assert.doesNotMatch(content,/secret-session-id|私密步骤目标|私密错误详情/);
});

test('重试、重路由与回退保留原尝试确认依据且不跨尝试串值',async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-confirm-lifecycle-')));
  const db=path.join(root,'state.sqlite');
  let devAttempt=0;
  const store=new Store(db);
  const engine=new Engine(store,{
    probeTools:async()=>[],
    runStep:async({role,schema,onUpdate})=>{
      if(role.id==='manager') {
        if(schema?.properties?.tasks) {
          return {
            text:JSON.stringify({reply:'分派开发',tasks:[{key:'dev',role:'developer',goal:'完成修改',after:[]}]}),
            model:'gpt-5',
            effort:'medium',
            confirmedModel:'gpt-5',
            confirmedEffort:'medium',
          };
        }
        return {
          text:'最终交付汇总',
          model:'gpt-5',
          effort:'medium',
          confirmedModel:'gpt-5',
          confirmedEffort:'medium',
        };
      }
      if(role.id==='developer') {
        devAttempt++;
        if(devAttempt===1) {
          onUpdate({model:'gpt-5',effort:'high',confirmedModel:'gpt-5',confirmedEffort:'high'});
          throw new Error('第一次尝试中断');
        }
        // 第二次尝试：先有旧确认，随后重路由为新模型但未回报思考程度
        onUpdate({model:'gpt-5',effort:'high',confirmedModel:'gpt-5',confirmedEffort:'high'});
        onUpdate({model:'gpt-5-mini',effort:'',confirmedModel:'gpt-5-mini',confirmedEffort:null});
        return {
          text:'已完成开发',
          model:'gpt-5-mini',
          effort:'',
          confirmedModel:'gpt-5-mini',
          confirmedEffort:null,
        };
      }
      throw new Error(`意外的职位调用: ${role.id}`);
    },
  });
  t.after(async()=>{await engine.stop();store.close();await fs.rm(root,{recursive:true,force:true});});
  await engine.setProject(root);
  store.updateRole({id:'manager',provider:'codex',model:'gpt-5',effort:'medium'});
  store.updateRole({id:'developer',provider:'codex',model:'gpt-5',effort:'high'});

  const ids=await engine.send({text:'请 @项目经理 统筹并安排 @开发工程师 完成修改。'});
  for(let i=0;i<200;i++) {
    const {run}=engine.resolve(ids);
    if(run.state==='failed' && !engine.active.has(run.id)) break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  const devStep=engine.resolve(ids).run.steps.find(step=>step.roleId==='developer');
  assert.equal(devStep.state,'failed');
  assert.equal(devStep.confirmedModel,'gpt-5');
  assert.equal(devStep.confirmedEffort,'high');

  engine.retry({...ids,stepId:devStep.id});
  for(let i=0;i<200;i++) {
    const {run}=engine.resolve(ids);
    if(run.state==='completed' && !engine.active.has(run.id)) break;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  const finalRun=engine.resolve(ids).run;
  assert.equal(finalRun.state,'completed');
  const summaryStep=finalRun.steps.find(step=>step.kind==='summary');
  const output=path.join(root,'生命周期.md');
  assert.equal(await saveDeliveryRecord(store,{threadId:ids.threadId,runId:finalRun.id,stepId:summaryStep.id,attempt:1},
    async()=>({filePath:output})),true);
  const content=await fs.readFile(output,'utf8');
  const lines=content.split('## 职位执行信息\n\n')[1].split('\n\n## 最终回复原文')[0].trim().split('\n');
  assert.deepEqual(lines,[
    '- 项目经理 · 第 1 次（首次） · 工具 codex · 请求模型 gpt-5 · 请求思考程度 medium · 实际模型 gpt-5（工具回报） · 实际思考程度 medium（工具回报） · 已完成',
    '- 开发工程师 · 第 1 次（首次） · 工具 codex · 请求模型 gpt-5 · 请求思考程度 high · 实际模型 gpt-5（工具回报） · 实际思考程度 high（工具回报） · 失败',
    '- 开发工程师 · 第 2 次（重试） · 工具 codex · 请求模型 gpt-5 · 请求思考程度 high · 实际模型 gpt-5-mini（工具回报） · 实际思考程度 未确认 · 已完成',
    '- 项目经理 · 第 1 次（首次） · 工具 codex · 请求模型 gpt-5 · 请求思考程度 medium · 实际模型 gpt-5（工具回报） · 实际思考程度 medium（工具回报） · 已完成',
  ]);
});

test('手动与自动导出都按组合测试回执保留分项、统计、阶段耗时和中断原因',async t=>{
  const {root,archive,thread}=await fixture(t);
  const timings=(receiptId,startedAt,nodeMs,windowsMs)=>{
    const windowsStartedAt=startedAt+nodeMs;
    return {startedAt,reviewStages:{receiptId,stages:{
      node:{startedAt,finishedAt:windowsStartedAt},
      'windows-ui':{startedAt:windowsStartedAt,finishedAt:windowsMs===undefined?undefined:windowsStartedAt+windowsMs},
    }}};
  };
  const windowsSummary=exitCode=>[
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    '[Windows UI] 检查汇总（18 套）',
    ...windowsUiSuites.map(([name])=>name+' · '+(exitCode && name==='smoke-readonly-result-ui.cjs'
      ?'失败 · 退出码 1 · 3338ms':'通过 · 退出码 0 · 12ms')),
    '[Windows UI] 测试前源文件 SHA-256 '+'a'.repeat(64),
    '[Windows UI] 测试后源文件 SHA-256 '+'a'.repeat(64),
    '[Windows UI] 总退出码 '+exitCode,
    '[Review] 阶段 2/2（npm run test:windows-ui）'+(exitCode?'未通过（退出码 1）。':'通过（退出码 0）。'),
  ];
  const failedLog=[
    'D:\\secret-workspace\\smoke-readonly-result-ui.cjs · 失败 · 退出码 1 · 3338ms',
    ...windowsSummary(1),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
    '[Review] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    '[Review] Windows UI 统计 18 套',
  ].join('\n');
  const passedLog=[
    ...windowsSummary(0),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  const legacyCommandLog=[
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 12 · 通过 12 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 4 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  const run={
    id:'review-rework',
    prompt:'组合测试失败后修复',
    state:'completed',
    finishedAt:completedAt+10000,
    source:{kind:'automation',name:'组合测试交付',deliveryDirectory:root},
    steps:[
      {id:'dev',roleId:'developer',kind:'work',state:'completed',access:'write',output:'已修复'},
      {id:'summary',roleId:'manager',kind:'summary',state:'completed',output:oldReply},
    ],
    verifications:[
      {
        id:'v-interrupted',kind:'test',preReview:{writeVersion:'w0'},scriptId:'npm:test:review',
        command:'npm run test:review',workbenchTest:true,state:'interrupted',reviewInterruption:'cancelled',
        ...timings('v-interrupted',completedAt-25000,1500),finishedAt:completedAt-20000,
      },
      {
        id:'v-reopened',kind:'test',preReview:{writeVersion:'w0'},scriptId:'npm:test:review',
        command:'npm run test:review',workbenchTest:true,state:'interrupted',reviewInterruption:'reopened',
        ...timings('v-reopened',completedAt-20000,900),finishedAt:completedAt-18000,
      },
      {
        id:'v-timeout',kind:'test',preReview:{writeVersion:'w0'},scriptId:'npm:test:review',
        command:'npm run test:review',workbenchTest:true,state:'failed',reviewInterruption:'timeout',
        ...timings('v-timeout',completedAt-18000,2000),finishedAt:completedAt-16000,
      },
      {
        id:'v-legacy-interrupted',kind:'test',preReview:{writeVersion:'w0'},scriptId:'npm:test:review',
        command:'npm run test:review',workbenchTest:true,state:'interrupted',
        finishedAt:completedAt-15000,log:'测试超时',
      },
      {
        id:'v-fail-real',kind:'test',preReview:{writeVersion:'w1'},scriptId:'npm:test:review',
        command:'npm run test:review',workbenchTest:true,state:'failed',exitCode:1,
        ...timings('v-fail-real',completedAt-15000,800,4100),
        finishedAt:completedAt-10000,log:failedLog,stderrExcerpt:'内部 stderr 报错',
      },
      {
        id:'v-pass-real',kind:'test',preReview:{writeVersion:'w2'},scriptId:'npm:test:review',
        command:'npm run test:review',workbenchTest:true,state:'passed',exitCode:0,
        ...timings('v-pass-real',completedAt-8000,1200,6400),
        finishedAt:completedAt+200,log:passedLog,
      },
      {
        id:'v-legacy-cmd-ok',kind:'test',command:'npm run test:review',
        workbenchTest:true,state:'passed',exitCode:0,finishedAt:completedAt+250,log:legacyCommandLog,
      },
      {
        id:'v-fake-fields',kind:'test',scriptId:'npm:test:review',command:'npm run test:review',
        workbenchTest:false,state:'passed',exitCode:0,finishedAt:completedAt+300,log:passedLog,
        node:{state:'passed',exitCode:0,completeStats:{tests:999,pass:999,fail:0,skipped:0}},
        windowsUi:{state:'passed',exitCode:0,suites:99},
      },
      {
        id:'v-legacy-no-exit',kind:'test',scriptId:'npm:test:review',
        workbenchTest:true,state:'passed',finishedAt:completedAt+350,log:passedLog,
      },
      {
        id:'v-unparseable',kind:'test',scriptId:'npm:test:review',
        workbenchTest:true,state:'passed',exitCode:0,finishedAt:completedAt+400,
        log:passedLog+'\nunrelated output after summary',
      },
      {
        id:'v-mismatched-timing',kind:'test',scriptId:'npm:test:review',command:'npm run test:review',
        workbenchTest:true,state:'passed',exitCode:0,finishedAt:completedAt+3000,log:passedLog,
        ...timings('v-pass-real',completedAt+500,1000,1200),
      },
    ],
  };
  archive.save({...thread,runs:[run]});
  const output=path.join(root,'组合测试失败后修复.md');
  assert.equal(await saveDeliveryRecord(archive,{threadId:ref.threadId,runId:run.id,stepId:'summary',attempt:1},
    async()=>({filePath:output})),true);
  const content=await fs.readFile(output,'utf8');
  const plan=automationDeliveryPlan({...thread,runs:[run]},run);
  assert.ok(plan);
  assert.deepEqual(await saveAutomationDeliveryRecord({...thread,runs:[run]},plan),{state:'saved',filename:plan.filename});
  assert.deepEqual(await fs.readFile(path.join(root,plan.filename)),await fs.readFile(output));
  assert.equal(content.split('## 最终回复原文\n\n')[1],oldReply);
  const section=content.split('## 验证结果\n\n')[1].split('\n\n## ')[0].trim().split('\n');
  assert.deepEqual(section,[
    '- 审查前测试（npm:test:review） · 已中断 · 2026-12-03T08:59:40.000Z · 回执 ID ` v-interrupted `',
    '  - 中断原因：用户取消，审查前测试已停止。',
    '  - Node 阶段耗时 1.5 秒',
    '- 审查前测试（npm:test:review） · 已中断 · 2026-12-03T08:59:42.000Z · 回执 ID ` v-reopened `',
    '  - 中断原因：工作台重新打开时，上次审查前测试尚未记录最终结果。',
    '  - Node 阶段耗时 900 毫秒',
    '- 审查前测试（npm:test:review） · 失败 · 2026-12-03T08:59:44.000Z · 回执 ID ` v-timeout `',
    '  - 中断原因：测试已超时并停止。',
    '  - Node 阶段耗时 2.0 秒',
    '- 审查前测试（npm:test:review） · 已中断 · 2026-12-03T08:59:45.000Z · 回执 ID ` v-legacy-interrupted `',
    '- 审查前测试（npm:test:review） · 失败 · 退出码 1 · 2026-12-03T08:59:50.000Z · 回执 ID ` v-fail-real `',
    '  - Node（npm test） · 通过 · 退出码 0 · 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '  - Windows UI（npm run test:windows-ui） · 失败 · 退出码 1 · 共 18 套 · 通过 17 · 失败 1 · 未执行 0',
    '  - Node 阶段耗时 800 毫秒',
    '  - Windows UI 阶段耗时 4.1 秒',
    '- 审查前测试（npm:test:review） · 通过 · 退出码 0 · 2026-12-03T09:00:00.200Z · 回执 ID ` v-pass-real `',
    '  - Node（npm test） · 通过 · 退出码 0 · 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '  - Windows UI（npm run test:windows-ui） · 通过 · 退出码 0 · 共 18 套 · 通过 18 · 失败 0 · 未执行 0',
    '  - Node 阶段耗时 1.2 秒',
    '  - Windows UI 阶段耗时 6.4 秒',
    '- 项目测试（npm run test:review） · 通过 · 退出码 0 · 2026-12-03T09:00:00.250Z · 回执 ID ` v-legacy-cmd-ok `',
    '  - Node（npm test） · 通过 · 退出码 0 · 总数 12 · 通过 12 · 失败 0 · 跳过 0',
    '  - Windows UI（npm run test:windows-ui） · 通过 · 退出码 0 · 4 套',
    '- 项目测试（npm:test:review） · 通过 · 退出码 0 · 2026-12-03T09:00:00.300Z · 回执 ID ` v-fake-fields `',
    '- 项目测试（npm:test:review） · 通过 · 2026-12-03T09:00:00.350Z · 回执 ID ` v-legacy-no-exit `',
    '- 项目测试（npm:test:review） · 通过 · 退出码 0 · 2026-12-03T09:00:00.400Z · 回执 ID ` v-unparseable `',
    '- 项目测试（npm:test:review） · 通过 · 退出码 0 · 2026-12-03T09:00:03.000Z · 回执 ID ` v-mismatched-timing `',
    '  - Node（npm test） · 通过 · 退出码 0 · 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '  - Windows UI（npm run test:windows-ui） · 通过 · 退出码 0 · 共 18 套 · 通过 18 · 失败 0 · 未执行 0',
  ]);
  assert.doesNotMatch(content,/secret-workspace|smoke-readonly-result-ui|内部 stderr|999|99 套/);
});

test('组合测试失败回执区分完整统计与缺项统计且不伪造未取得数量',async t=>{
  const {root,archive,thread}=await fixture(t);
  const nodePartialWinSkippedLog=[
    '✖ broken login flow',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
    '[Review] Node 统计 总数 5 · 通过 4 · 失败 未取得 · 跳过 未取得',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
    '[Review] Windows UI 统计 未执行',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
  ].join('\n');
  const winMissingSuitesLog=[
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 5 · 通过 5 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    '[Review] Windows UI 统计 套数 未取得',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');
  const run={
    id:'review-partial-stats',
    prompt:'失败与可知统计差别',
    state:'completed',
    finishedAt:completedAt+600,
    steps:[{id:'summary',roleId:'manager',kind:'summary',state:'completed',output:oldReply}],
    verifications:[
      {
        id:'v-node-partial',kind:'test',scriptId:'npm:test:review',workbenchTest:true,
        state:'failed',exitCode:2,finishedAt:completedAt+100,log:nodePartialWinSkippedLog,
      },
      {
        id:'v-win-no-suites',kind:'test',scriptId:'npm:test:review',workbenchTest:true,
        state:'failed',exitCode:1,finishedAt:completedAt+200,log:winMissingSuitesLog,
      },
    ],
  };
  archive.save({...thread,runs:[run]});
  const output=path.join(root,'可知统计差别.md');
  assert.equal(await saveDeliveryRecord(archive,{threadId:ref.threadId,runId:run.id,stepId:'summary',attempt:1},
    async()=>({filePath:output})),true);
  const content=await fs.readFile(output,'utf8');
  const section=content.split('## 验证结果\n\n')[1].split('\n\n## ')[0].trim().split('\n');
  assert.deepEqual(section,[
    '- 项目测试（npm:test:review） · 失败 · 退出码 2 · 2026-12-03T09:00:00.100Z · 回执 ID ` v-node-partial `',
    '  - Node（npm test） · 失败 · 退出码 2',
    '  - Windows UI（npm run test:windows-ui） · 未执行',
    '- 项目测试（npm:test:review） · 失败 · 退出码 1 · 2026-12-03T09:00:00.200Z · 回执 ID ` v-win-no-suites `',
    '  - Node（npm test） · 通过 · 退出码 0 · 总数 5 · 通过 5 · 失败 0 · 跳过 0',
    '  - Windows UI（npm run test:windows-ui） · 失败 · 退出码 1',
  ]);
  assert.doesNotMatch(content,/broken login flow|未取得/);
});
