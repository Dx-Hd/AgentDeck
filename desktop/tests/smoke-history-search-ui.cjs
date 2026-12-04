'use strict';

// Real release UI and search worker with an owned temporary profile; delay replies to exercise races.
// Electron --user-data-dir=%TEMP%/agentdeck-search-ui-<32 hex>/profile
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {once}=require('node:events'),{createServer}=require('node:http');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-search-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {console.error('需要未使用的隔离临时目录。');app.exit(1);return;}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..')),project=path.join(root,'project');
const secondProject=path.join(root,'other-project');
const scriptsProject=path.join(root,'scripts-project'),scriptsRun='team-script-retests';
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(project);fs.mkdirSync(secondProject);
fs.mkdirSync(scriptsProject);
fs.writeFileSync(path.join(scriptsProject,'package.json'),JSON.stringify({scripts:{
  'test:search':'node verify.cjs search','test:format':'node verify.cjs format',
}}));
fs.writeFileSync(path.join(scriptsProject,'verify.cjs'),`
const {existsSync,appendFileSync}=require('node:fs');
const {setTimeout}=require('node:timers/promises');
const script=process.argv[2];
(async()=>{
  if(existsSync(script+'.live')) {
    appendFileSync(script+'.starts','1');
    console.log('PROJECT-LIVE-HEAD');
    while(existsSync(script+'.live')) await setTimeout(30);
    await new Promise((resolve,reject)=>process.stdout.write('x'.repeat(70000)+'\\n',error=>error?reject(error):resolve()));
    console.error('PROJECT-LIVE-BLOCK');
  }
  while(existsSync(script+'.wait')) await setTimeout(50);
  const failed=existsSync(script+'.fail');
  console.log(script+' fixture '+(failed?'failed':'passed'));
  process.exitCode=failed?1:0;
})();
`);
const testMarker='stock fixture passes on disk';
fs.writeFileSync(path.join(project,'stock.txt'),'stock = 3\n');
fs.writeFileSync(path.join(project,'stock.test.cjs'),`
require('node:test')(${JSON.stringify(testMarker)},()=>{
  require('node:assert/strict').equal(require('node:fs').readFileSync('stock.txt','utf8').trim(),'stock = 3');
});
`);
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite')),now=Date.now();
const threadId='source-chat',runId='source-run',stepId='source-step',exact='  🔎 精确间隔 🧭  ',calls=[];
const step={id:stepId,roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',provider:'codex',goal:'核对',state:'completed',attempt:2,
  output:'历史\n'.repeat(1700)+exact+'\n旧结果关键字',dependsOn:[],diff:'',files:['docs/source-original.md'],
  attemptHistory:[{attempt:1,state:'failed',output:'第一轮答复，复查旧尝试。',provider:'codex'}]};
const parallel={state:'applied',prepared:true,checks:[{id:'project-check',state:'passed',phase:'project',type:'test',command:'npm test',
  startedAt:now-500,finishedAt:now-50,log:'真实归档\n'.repeat(180)+'并行项目日志末尾'}],choices:{},
  branches:[{id:stepId,roleId:step.roleId,roleName:step.roleName,goal:step.goal}],review:{reviewKey:'review-archived',files:['docs/merge.md'],
    diff:'合并差异\n'.repeat(260)+'+合并版本末尾',conflicts:[],allConflicts:[],branches:[{id:stepId,files:['docs/left.md'],diff:'职位改动\n'.repeat(270)+'+职位版本末尾'}]}};
const run={id:runId,createdAt:now-5000,finishedAt:now-50,state:'completed',prompt:'归档任务',steps:[step],parallel};
// PR URL, head SHA and success conclusion from the 2.5.15 comparison export
// 20-GitHub检查需要另开面板.json. The other receipts exercise saved-state variations.
const gitThread='team-git',gitOriginal='git-draft-pass',gitRepair='git-related-repair';
const gitCommit='130feb4568622e8cb6d2413cbb7c973366a0fa7b';
const newGitCommit='a'.repeat(40);
const savedPR={url:'https://github.com/Dx-Hd/AgentDeck/pull/2',number:2,state:'OPEN',isDraft:true,checkedAt:now-100};
const localGit={commit:gitCommit,branch:'agentdeck/delivery-replay',baseBranch:'main',baseCommit:'b'.repeat(40),files:[]};
const pushedGit={...localGit,remote:'origin',pushedAt:now-200,remotes:[{name:'origin',single:true,github:true}]};
const checks=(...states)=>states.map((state,index)=>({name:index?'检查 '+index:'Windows',state}));
const withChecks=(...states)=>({...pushedGit,pr:{...savedPR,checks:checks(...states)}});
const gitCases=[
  [gitOriginal,withChecks('SUCCESS'),'草稿 PR #2 · 检查通过'],
  ['git-failed-running',withChecks('SUCCESS','FAILURE','IN_PROGRESS'),'草稿 PR #2 · 检查失败'],
  ['git-running',withChecks('SUCCESS','PENDING'),'草稿 PR #2 · 检查运行中'],
  ['git-cancelled',withChecks('SUCCESS','CANCELLED'),'草稿 PR #2 · 检查已取消'],
  ['git-skipped',withChecks('SKIPPED'),'草稿 PR #2 · 检查状态未知'],
  ['git-unknown',withChecks('UNKNOWN'),'草稿 PR #2 · 检查状态未知'],
  ['git-success-unknown',withChecks('SUCCESS','UNKNOWN'),'草稿 PR #2 · 检查状态未知'],
  ['git-empty',withChecks(),'草稿 PR #2 · 检查状态未知'],
  ['git-missing-checks',{...pushedGit,pr:savedPR},'草稿 PR #2 · 检查状态未知'],
  ['git-invalid-checks',{...pushedGit,pr:{...savedPR,checks:{length:1}}},'草稿 PR #2 · 检查状态未知'],
  ['git-invalid-state',{...pushedGit,pr:{...savedPR,checks:[...checks('SUCCESS'),null,{name:'旧记录',state:{}}]}},'草稿 PR #2 · 检查状态未知'],
  ['git-local',localGit,'已本地提交'],
  ['git-pushed',pushedGit,'已推送'],
  ['git-pr-missing',{...pushedGit,prCheckedAt:now-100},'已推送 · 未见 PR'],
  ['git-new-head',{...pushedGit,commit:newGitCommit,history:[{commit:gitCommit,
    pr:{...savedPR,checks:checks('FAILURE')},failure:{name:'旧 Windows 检查',excerpt:'旧失败日志'}}]},'已推送'],
];
try {
  store.save({id:threadId,title:'来源会话',project,createdAt:now,updatedAt:now,runs:[run]});
  const member=(id,roleName,output,properties={})=>({id,roleName,output,provider:'codex',state:'completed',...properties});
  store.save({id:'board-history',title:'看板多轮对话',project,createdAt:now-900,updatedAt:now,runs:[
    {id:'board-early',prompt:'首轮已完成',state:'completed',createdAt:now-900,finishedAt:now-600,steps:[
      member('board-work','开发工程师','阶段性结果'),
      member('board-final','项目经理','首轮最终交付原文\n'+'首轮长交付正文\n'.repeat(100),{kind:'summary'}),
    ]},
    {id:'board-late',prompt:'晚轮项目验证',state:'interrupted',createdAt:now-500,finishedAt:now-400,steps:[
      member('board-late-step','开发工程师','晚轮内容',{state:'interrupted'}),
    ]},
  ]});
  store.save({id:'board-other',title:'另一项目对话',project:secondProject,createdAt:now-900,updatedAt:now-200,runs:[
    {id:'board-other-run',prompt:'另一项目交付',state:'completed',createdAt:now-900,finishedAt:now-300,steps:[
      member('board-other-final','开发工程师','另一项目最终交付原文'),
    ]},
  ]});
  function saveRun(id,steps,properties={},visualEdits=[],folder=project) {
    store.save({id,title:id,project:folder,createdAt:now-2,updatedAt:now-2,visualEdits,
      runs:[{id,steps,prompt:id,createdAt:now-2,state:'completed',...properties}]});
  }
  const gitRun=(id,properties={})=>({id,prompt:id,state:'completed',createdAt:now-30,finishedAt:now-20,
    steps:[member(id+'-work','开发工程师','完成修改'),member(id+'-close','项目经理','交付',{kind:'summary'})],...properties});
  store.save({id:scriptsRun,title:scriptsRun,project:scriptsProject,createdAt:now,updatedAt:now,runs:[gitRun(scriptsRun)]});
  store.save({id:gitThread,title:'Git 交付回放',project,createdAt:now-30,updatedAt:now-2,runs:[
    ...gitCases.map(([id,gitDelivery])=>gitRun(id,{gitDelivery})),
    gitRun('git-no-receipt',{taskChanges:['search.js']}),
    gitRun(gitRepair,{source:{kind:'ci-repair',runId:gitOriginal,prNumber:2,check:'Windows'},gitDelivery:{...localGit,commit:newGitCommit}}),
  ]});
  saveRun('team-summary',[
    member('team-plan','项目经理','派活说明',{kind:'plan'}),
    member('team-work','开发工程师','历史过程唯一关键词'),
    member('team-old-review','审查员','上次审查未通过',{kind:'review',verdict:'fail',repairStepId:'team-fix'}),
    member('team-fix','开发工程师','修正已交付',{repairOfStepId:'team-old-review'}),
    member('team-review','审查员','复核已通过',{kind:'review',verdict:'pass',repairOfStepId:'team-old-review'}),
    member('team-close','项目经理','项目经理收尾\n'+'较长交付正文\n'.repeat(500),{kind:'summary'}),
  ]);
  saveRun('team-return',[
    member('team-dispatch','负责人','请同事处理',{handoff:{targetRoleName:'开发工程师',goal:'处理',childStepId:'team-child'}}),
    member('team-child','开发工程师','过程交付'),
    member('team-resume','负责人','返回后实际交付',{kind:'continue',relation:'return',returnFromStepId:'team-child'}),
    member('team-file','开发工程师','补齐文件',{deliveryRemediation:{stepId:'team-child',scopes:['file']}}),
  ]);
  saveRun('team-failed',[
    member('failed-work','开发工程师','编写回执'),
    member('failed-review','审查员','还有待核对的检查',{state:'failed',kind:'review',verdict:'unverified',finishedAt:now-1,error:'验收仍待验证'}),
    member('failed-close','项目经理','',{state:'queued',kind:'summary'}),
  ],{state:'failed',createdAt:now-10,error:'验收仍待验证',
    verifications:[{id:'old-review-test',kind:'test',state:'passed',finishedAt:now-5}]});
  saveRun('team-rejected',[
    member('rejected-work','开发工程师','已交付改动',{access:'write'}),
    member('rejected-review','审查员','审查未通过',{state:'failed',kind:'review',access:'read',verdict:'fail'}),
  ],{state:'failed'});
  saveRun('team-cancelled',[
    member('cancelled-work','开发工程师','已交付上游文件'),
    member('cancelled-review','审查员','',{state:'cancelled',error:'已停止审查'}),
  ],{state:'cancelled'});
  saveRun('team-verification',[
    member('verify-work','开发工程师','编写回执'),
    member('verify-close','项目经理','收尾',{kind:'summary'}),
  ],{state:'failed',requiredTest:'node:test',verifications:[{id:'verify-result',kind:'test',required:true,scriptId:'node:test',state:'failed'}]});
  saveRun('team-visual',[
    member('visual-work','开发工程师','草稿建议'),
    member('visual-review','审查员','草稿审查通过',{kind:'review',verdict:'pass'}),
  ],{proposalId:'visual-edit'},[{id:'visual-edit',runId:'team-visual',state:'ready',target:{file:'index.html',selector:'main'},files:['index.html']}]);
  saveRun('team-browser',[
    member('browser-work','开发工程师','已完成商城改动'),
    member('browser-close','项目经理','网页预览尚未实测',{kind:'summary'}),
  ]);
  for(const kind of ['browser','test']) {
    const id='team-legacy-'+kind,other=kind==='browser'?'test':'browser';
    const legacyTest=kind==='test'?{id:'',command:'npm run test:search',log:'归档搜索脚本失败日志'}:{};
    saveRun(id,[
      member(id+'-work','开发工程师','完成归档项目改动'),
      member(id+'-close','项目经理','归档项目原话',{kind:'summary'}),
    ],{verifications:[
      {id:id+'-old-pass',kind,state:'passed',startedAt:now-6},
      null,
      {kind,...legacyTest,state:'failed',error:id+'-failure',startedAt:now-5},
      {id:id+'-other-pass',kind:other,state:'passed',startedAt:now-4},
      ...(kind==='test'?[{kind,command:'npm run test:format',state:'passed',exitCode:0,startedAt:now-3}]:[]),
      {},
    ]},[],kind==='test'?scriptsProject:project);
  }
  const filePatch=(file,before,after)=>['--- a/'+file,'+++ b/'+file,'@@ -1 +1 @@','-'+before,'+'+after].join('\n');
  const notes='docs/search-notes.md';
  store.save({id:'team-diffs',title:'team-diffs',project,createdAt:now-100,updatedAt:now-2,runs:[
    {id:'team-diffs-early',prompt:'首轮商城改动',state:'completed',createdAt:now-100,finishedAt:now-50,steps:[
      member('diff-first','开发工程师','首次开发',{kind:'work',access:'write',finishedAt:now-70,
        diff:filePatch('search.js','原版搜索','首轮初稿')}),
      member('diff-revision','开发工程师','完成首轮修订',{kind:'work',access:'write',finishedAt:now-60,
        files:['search.js',notes,'docs/example.md','docs/extra.md','logo.png','path-only.txt'],
        diff:[filePatch('search.js','首轮初稿','首轮定稿'),filePatch(notes,'原版说明','首轮说明'),
          filePatch('docs/example.md','原版示例','首轮示例'),filePatch('docs/extra.md','原版补充','首轮补充'),
          'diff --git a/logo.png b/logo.png\nBinary files a/logo.png and b/logo.png differ'].join('\n')}),
      member('diff-close-early','项目经理','首轮交付',{kind:'summary',access:'read'}),
    ],verifications:[{id:'diff-early-test',kind:'test',state:'passed',command:'npm test',startedAt:now-59,finishedAt:now-55,log:'首轮测试记录'}]},
    {id:'team-diffs-late',prompt:'第二轮商城改动',state:'completed',createdAt:now-30,finishedAt:now-2,steps:[
      member('diff-work-late','开发工程师','完成第二轮',{kind:'work',access:'write',finishedAt:now-10,
        diff:filePatch('search.js','首轮定稿','第二轮定稿')}),
      member('diff-close-late','项目经理','第二轮交付',{kind:'summary',access:'read'}),
    ]},
  ]});
  store.save({id:'summary-recovery-search',title:'汇总恢复搜索定位',project,createdAt:now-20,updatedAt:now-1,runs:[
    {id:'summary-recovery-run',prompt:'汇总本轮进度',state:'failed',createdAt:now-20,finishedAt:now-1,steps:[
      {
        ...member('recovery-step','项目经理','',{kind:'summary',access:'read',state:'failed',attempt:2,error:'当前步骤宿主失败'}),
        summarySessionRecovery:{
          state:'failed',
          error:'当前汇总触发超时原因-UI',
          recoveryError:'当前汇总新会话失败原因-UI',
        },
        attemptHistory:[
          {
            attempt:1,
            provider:'antigravity',
            model:'gemini-2.5-pro',
            state:'failed',
            finishedAt:now-10,
            error:'历史尝试宿主失败',
            summarySessionRecovery:{
              state:'failed',
              error:'历史尝试汇总触发原因-UI',
              recoveryError:'历史尝试汇总恢复失败原因-UI',
            },
          },
        ],
      },
    ]},
  ]});
  for(let i=0;i<37;i++)store.save({id:'item-'+i,title:'分页资料 '+String(i).padStart(2,'0'),project,createdAt:now-i-5,updatedAt:now-i-5,runs:[]});
  store.set('project',project);store.set('tools',{codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')});
} finally {store.close();}
let hold='',releaseSearch,failNext=false,changeAttempt=false,replacePath=false,summaryMutation='',summaryMutationApplied=0,returnedKey='',retriedReview,staleBoard;
const reviewDispatches=new Map(),writerDispatches=new Map();
const providers=require(path.join(bundle,'desktop/core/providers.cjs'));
const createProviders=providers.createProviders;
providers.createProviders=(...args)=>{
  const adapters=createProviders(...args),runStep=adapters.runStep;
  return {...adapters,async runStep(call) {
    const marker=call.prompt.match(/窗口接回审查-(成功|改轮|自动)/)?.[0];
    if(!marker) return runStep(call);
    if(call.schema?.properties?.tasks) return {text:JSON.stringify({reply:'实施后核对',tasks:[
      {key:'edit',role:'developer',goal:'写文件',after:[]},
      {key:'check',role:'reviewer',goal:'核对窗口证据',after:['edit']},
    ]})};
    if(call.role.id==='developer' && call.role.access==='write') {
      writerDispatches.set(marker,(writerDispatches.get(marker) || 0)+1);
      fs.appendFileSync(path.join(call.project,marker+'.txt'),'实际写入\n');
    }
    if(call.schema?.properties?.verdict) {
      const calls=reviewDispatches.get(marker) || [];
      calls.push({prompt:call.prompt,sessionId:call.sessionId,role:call.role});
      reviewDispatches.set(marker,calls);
      const passed=marker.endsWith('自动')?call.prompt.includes('自动补测 · 通过 · node:test') && call.prompt.includes(testMarker):
        call.prompt.includes('浏览器验证 · 通过');
      return {sessionId:marker,text:JSON.stringify({
        verdict:passed?'pass':'unverified',summary:passed?'已独立核对窗口回执':'缺少窗口回执',checks:[],
      })};
    }
    return {text:'本职位已完成'};
  }};
};
const handle=ipcMain.handle.bind(ipcMain);
const gitCalls=[];
let finishGitRefresh;
const {GitDelivery}=require(path.join(bundle,'desktop/core/git-delivery.cjs'));
GitDelivery.prototype.pullRequestStatus=async ({receipt,remote})=>{
  assert.equal(receipt.commit,gitCommit);
  assert.equal(remote,'origin');
  await new Promise(resolve=>{finishGitRefresh=resolve;});
  const checkedAt=Date.now();
  return {...receipt,pr:{...receipt.pr,checkedAt,checks:checks('IN_PROGRESS')},prCheckedAt:checkedAt};
};
ipcMain.handle=(channel,original)=>{
  if(channel.startsWith('deck:gitDelivery'))return handle(channel,(event,input)=>{
    gitCalls.push({channel,input});
    if(channel==='deck:gitDeliveryPreview' && input.runId==='git-no-receipt') return {
      selectedFiles:['search.js'],reviewKey:'saved-preview',files:[{file:'search.js',kind:'change',status:'available'}],
    };
    assert.equal(channel,'deck:gitDeliveryStatus','打开任务或面板不应调用 Git 交付操作');
    return original(event,input);
  });
  if(channel==='deck:threadDetail' || channel==='deck:selectedDetail')return handle(channel,async(...args)=>{
    const data=structuredClone(await original(...args));
    if(data.thread?.id===threadId) {
      // Searching captured index 0. The same ID is now at index 1 in both arrays.
      const target=data.thread.runs[0],current=target.steps[0];
      if(changeAttempt)current.attempt=3;
      if(replacePath)current.files=['docs/source-replacement.md'];
      target.steps.unshift({...current,id:'inserted-step',output:'另一位职位的正文',files:[],attemptHistory:[]});
      data.thread.runs.unshift({...target,id:'inserted-run',parallel:null,prompt:'另一轮',steps:[]});
    }
    if(data.thread?.id==='summary-recovery-search' && summaryMutation) {
      const current=data.thread.runs[0].steps[0],old=current.attemptHistory[0];
      if(summaryMutation==='step-duplicate') current.error=current.summarySessionRecovery.error;
      if(summaryMutation==='step-completed') current.summarySessionRecovery.state='completed';
      if(summaryMutation==='attempt-duplicate') old.error=old.summarySessionRecovery.error;
      if(summaryMutation==='attempt-completed') old.summarySessionRecovery.state='completed';
      summaryMutationApplied++;
    }
    return data;
  });
  if(channel==='deck:searchHistory')return handle(channel,async(...args)=>{
    const input=args[1];calls.push(input);
    if(failNext){failNext=false;throw new Error('临时索引不可读。');}
    const page=await original(...args);
    if(hold && input.query===hold){hold='';await new Promise(resolve=>{releaseSearch=resolve;});returnedKey=input.query;}
    return page;
  });
  if(channel==='deck:listModels')return handle(channel,()=>({models:[]}));
  if(channel==='deck:taskBoard')return handle(channel,(event,options)=>staleBoard || original(event,options));
  if(channel==='deck:retry')return handle(channel,(event,input)=>{
    if(input.runId==='team-failed') {retriedReview=input;return;}
    return original(event,input);
  });
  return handle(channel,original);
};
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(label,read) {
  const end=Date.now()+12000;while(Date.now()<end){const value=await read();if(value)return value;await delay(28);}
  throw new Error('等待超时：'+label);
}
async function verify() {
  await app.whenReady();
  const win=await wait('发布窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(1160,760);const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=async(fn,...args)=>{
    const result=await web.executeJavaScript(`(async()=>{
      try {return {value:await (${fn.toString()})(...${JSON.stringify(args)})};}
      catch(error) {return {error:error.stack || String(error)};}
    })()`,true);
    assert.ok(!result.error,`界面操作 ${fn}: ${result.error}`);
    return result.value;
  };
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const click=async id=>{
    assert.equal(await dom(id=>{
      const element=document.querySelector('[data-testid="'+id+'"]');
      if(!element) return false;
      element.click();
      return true;
    },id),true,'可点击 '+id);
  };
  const present=id=>wait(id,()=>read(id,'tagName'));
  const type=(id,value)=>dom((id,value)=>{const el=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,value);
  const key=(id,key)=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]').dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true})),id,key);
  const shortcut=()=>dom(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true})));
  const input='history-search-input',kind='history-search-kind',result='history-search-result-0',match='history-search-match';
  async function query(value,field='all') {
    await type(kind,field);await type(input,value);
    await wait(value,async()=>String(await read(result)).includes(value));
  }
  await present('nav-search');await shortcut();await present(input);
  hold='旧结果关键字';await type(input,hold);await wait('旧读取已扣留',()=>releaseSearch);
  await query(exact,'reply');releaseSearch();await wait('旧读取已返回',()=>returnedKey==='旧结果关键字');await delay(55);
  assert.ok(calls.some(call=>call.query===exact));assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-result-0"] mark').textContent),exact);
  await click(result);await present(match);assert.equal(await read(match),exact);
  assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.step-response')?.dataset.testid),'reply-'+stepId);
  assert.equal(await read('collaboration-process-'+runId,'tagName'),undefined);
  assert.ok(await read('open-parallel-'+runId,'tagName'));
  await shortcut();await present(input);assert.equal(await read(input,'value'),exact);
  await query('分页资料','title');await present('history-search-next');await key(input,'PageDown');await wait('第二页',async()=>String(await read('history-search-count')).includes('31–37'));
  await key(input,'PageUp');await wait('第一页',async()=>String(await read('history-search-count')).includes('1–30'));
  await key(input,'ArrowDown');const expect=await dom(()=>document.querySelector('[data-testid="history-search-result-1"]').dataset.threadId);
  await key(input,'Enter');await present(match);assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').dataset.threadId),expect);
  await shortcut();await present(input);failNext=true;await type(input,'错误重试随访');await present('history-search-retry');
  await click('history-search-retry');await present('history-search-empty');
  hold='旧结果关键字';releaseSearch=null;returnedKey='';await type(kind,'reply');await type(input,hold);await wait('离开时请求尚未返回',()=>releaseSearch);
  await click('nav-roles');releaseSearch();await wait('离开后的请求已返回',()=>returnedKey==='旧结果关键字');
  assert.equal(await read('history-search-page','tagName'),undefined);await shortcut();await present(input);
  await query('复查旧尝试','reply');await click(result);await present(match);assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').dataset.attempt),'1');
  for(const [term,field,scope] of [['合并版本末尾','diff','parallel-review'],['职位版本末尾','diff','parallel-branch'],['并行项目日志末尾','verification','parallel-check']]) {
    await shortcut();await present(input);await query(term,field);await click(result);await present(match);
    assert.equal(await read(match),term);assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').dataset.scope),scope);
  }
  changeAttempt=true;await shortcut();await present(input);await query(exact,'reply');await click(result);
  await wait('旧执行拒绝定位',()=>dom(()=>document.querySelector('.notice')?.textContent.includes('请重新搜索')));assert.equal(await read(match,'tagName'),undefined);
  changeAttempt=false;replacePath=true;await shortcut();await present(input);await query('docs/source','file');await click(result);
  await wait('原文邻近内容已变',()=>dom(()=>document.querySelector('.notice')?.textContent.includes('请重新搜索')));assert.equal(await read(match,'tagName'),undefined);
  const switchTo=async (threadId,runId=threadId)=>{
    await click('thread-'+threadId);
    await present('run-'+runId);
  };
  const processId='collaboration-process-team-summary',final='final-result-team-summary';
  await switchTo('team-summary');
  assert.equal(await dom(()=>document.querySelector('[data-testid="final-result-team-summary"]').dataset.stepId),'team-close');
  assert.equal(await read(processId,'open'),false);
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="reply-team-close"]').length),1);
  await wait('首屏露出长交付开头',()=>dom(()=>{
    const heading=document.querySelector('[data-testid="final-result-team-summary"] h3').getBoundingClientRect();
    const transcript=document.querySelector('[data-testid="transcript"]').getBoundingClientRect();
    return heading.top>=transcript.top-1 && heading.bottom<=transcript.bottom;
  }));
  await dom(()=>document.querySelector('[data-testid="collaboration-process-team-summary"] > summary').click());
  await wait('协作过程手动展开',()=>read(processId,'open'));
  assert.match(await read(processId),/派活说明/);
  await switchTo('team-return');assert.match(await read('final-result-team-return'),/返回后实际交付/);
  await switchTo('team-summary');assert.equal(await read(processId,'open'),false);assert.ok(await read(final));
  await shortcut();await present(input);await query('历史过程唯一关键词','reply');await click(result);await present(match);
  assert.equal(await read(processId,'open'),true);
  assert.equal(await read(match),'历史过程唯一关键词');
  assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('details')?.dataset.testid),processId);
  await switchTo('team-failed');
  assert.match(await read('run-attention-team-failed'),/验收仍待验证/);
  assert.ok(await read('retry-failed-review','tagName'));
  assert.equal(await read('final-result-team-failed','tagName'),undefined);
  await switchTo('team-cancelled');
  assert.match(await read('run-attention-team-cancelled'),/任务已取消.*已停止审查/s);
  assert.ok(await read('retry-cancelled-review','tagName'));
  await switchTo('team-verification');
  assert.match(await read('run-attention-team-verification'),/必跑测试（node:test）失败/);
  await switchTo('team-visual');
  assert.match(await read('view-proposal-team-visual'),/待你采纳/);
  assert.equal(await read('final-result-team-visual','tagName'),undefined);
  assert.equal(await read('collaboration-process-team-visual','tagName'),undefined);
  const earlyDiff='team-diffs-early',lateDiff='team-diffs-late',diffLink=(run,file)=>'open-file-diff-'+run+'-'+file;
  await click('thread-team-diffs');
  await present('final-result-'+lateDiff);
  await present(diffLink(lateDiff,'search.js'));
  assert.equal(await dom(id=>document.querySelector('[data-testid="final-result-'+id+'"] .run-result-changes details').open,earlyDiff),false);
  for(const file of ['logo.png','path-only.txt']) assert.equal(await read(diffLink(earlyDiff,file),'tagName'),undefined);
  const earlySearch=diffLink(earlyDiff,'search.js');
  await click(earlySearch);
  await present('diff-content');
  assert.equal(await read('diff-run','value'),earlyDiff);
  assert.equal(await read('diff-step','value'),'diff-revision');
  assert.equal(await read('diff-file','value'),'search.js');
  assert.match(await read('diff-content'),/\+首轮定稿/);
  assert.doesNotMatch(await read('diff-content'),/\+首轮初稿|第二轮定稿/);
  await click(diffLink(earlyDiff,'docs/search-notes.md'));
  await wait('同一步骤切换到另一文件',async()=>(await read('diff-file','value'))==='docs/search-notes.md');
  assert.equal(await read('diff-run','value'),earlyDiff);
  assert.equal(await read('diff-step','value'),'diff-revision');
  assert.match(await read('diff-content'),/\+首轮说明/);
  await dom(id=>document.querySelector('[data-testid="final-result-'+id+'"] .run-result-changes summary').click(),earlyDiff);
  await click(diffLink(earlyDiff,'docs/extra.md'));
  await wait('折叠内的文件可定位',async()=>(await read('diff-file','value'))==='docs/extra.md');
  await click(earlySearch);
  await wait('回到首轮搜索文件',async()=>(await read('diff-file','value'))==='search.js');
  await type('diff-step','diff-first');
  await wait('仍可查看首轮先前步骤',async()=>/\+首轮初稿/.test(await read('diff-content')));
  await click(earlySearch);
  await wait('再次点击同一入口恢复指定步骤',async()=>(await read('diff-step','value'))==='diff-revision');
  await click('open-verification-'+earlyDiff+'-test');
  await wait('打开首轮验证记录',()=>dom(()=>
    document.querySelector('[data-testid="verification-details-diff-early-test"]')?.getAttribute('aria-expanded')==='true'));
  assert.equal(await read('verification-run','value'),earlyDiff);
  assert.match(await read('verification-record-diff-early-test'),/首轮测试记录/);
  const browserRun='team-browser',browserLink='open-verification-'+browserRun+'-browser',
    testLink='open-verification-'+browserRun+'-test';
  const originalReply='reply-browser-close';
  await switchTo(browserRun);
  assert.match(await read(originalReply),/网页预览尚未实测/);
  assert.equal(await read(browserLink,'tagName'),undefined);
  assert.equal(await read(testLink,'tagName'),undefined);
  if(!await read('panel-tab-verification','tagName'))await click('toggle-inspector');
  await present('panel-tab-verification');await click('panel-tab-verification');
  await present('verification-url');
  function stockPage(response) {
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    response.end('<!doctype html><meta charset="utf-8"><p id="stock">库存 3 件</p>');
  }
  let pendingStock;
  const server=createServer((request,response)=>{
    if(request.url==='/board-verification')return; // Keep this real Chromium check in flight until cancelled.
    if(['/continue-cancel','/continue-new-round'].includes(request.url)) {pendingStock=response;return;}
    stockPage(response);
  });
  server.listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const base='http://127.0.0.1:'+server.address().port;
    const records=async(runId=browserRun)=>(await dom(ref=>window.agentDeck.verificationInfo(ref),{threadId:runId,runId})).records;
    const settled=(label,count,runId)=>wait(label,async()=>{
      const items=await records(runId);
      return items.length===count && items.at(-1).state!=='running' && items.at(-1);
    });
    const openRecord=async(link,record,runId=browserRun)=>{
      await click(link);
      await wait('直达验证存档 '+record.id,async()=>(await read('verification-details-'+record.id,'ariaExpanded'))==='true');
      assert.equal(await read('verification-run','value'),runId);
      assert.deepEqual(await dom(()=>Array.from(document.querySelectorAll('.verify-disclosure[aria-expanded="true"]'),
        button=>button.dataset.testid)),['verification-details-'+record.id]);
    };
    const failureLink=(runId,recordId)=>'open-verification-'+runId+'-'+recordId;
    const search='npm:test:search',format='npm:test:format';
    const scriptField='verification-test-script',runButton='verification-test-run';
    const selectedScript=id=>wait('选中 '+id,async()=>await read(scriptField,'value')===id);
    const hasScript=id=>dom((field,id)=>Array.from(document.querySelector('[data-testid="'+field+'"]')?.options || [])
      .some(option=>option.value===id),scriptField,id);
    const selectScript=async id=>{
      await wait('已加载 '+id,()=>hasScript(id));
      await type(scriptField,id);
    };
    const runTest=async(count,runId,button='verification-test-run')=>{
      await wait('可运行项目测试',async()=>(await read(button,'disabled'))===false);
      await click(button);
      const record=await settled('真实项目测试',count,runId);
      assert.equal(record.kind,'test');
      assert.equal(record.state,'passed',record.log);
      assert.equal(record.exitCode,0);
      assert.ok(record.log.includes(testMarker));
      return record;
    };
    await type('verification-step-selector-0','#stock');
    await type('verification-step-value-0','库存 3 件');
    const runBrowser=async (route,count,state='passed')=>{
      await type('verification-url',base+'/'+route);
      await wait('可以验证 '+route,async()=>(await read('verification-browser-run','disabled'))===false);
      await click('verification-browser-run');
      const record=await settled('Chromium 验证 '+route,count);
      assert.equal(record.kind,'browser');
      assert.equal(record.state,state,JSON.stringify(record.results));
      assert.equal(record.results[0].state,state);
      assert.match(record.results[0].detail,/库存 3 件/);
      return record;
    };
    const earlier=await runBrowser('first-stock-check',1),latest=await runBrowser('latest-stock-check',2);
    assert.notEqual(earlier.id,latest.id);
    await switchTo('team-summary');await switchTo(browserRun);
    await wait('交付旁显示浏览器通过',async()=>(await read(browserLink))==='浏览器验证通过');
    assert.equal(await read(testLink,'tagName'),undefined);
    await openRecord(browserLink,latest);
    const projectTest=await runTest(3);
    await wait('交付旁显示项目测试通过',async()=>(await read(testLink))==='项目测试通过');
    assert.equal(await read(browserLink),'浏览器验证通过');
    assert.match(await read(originalReply),/网页预览尚未实测/);
    assert.deepEqual(await dom(id=>{
      const run=document.querySelector('[data-testid="run-'+id+'"]');
      const heading=run.querySelector('.run-result-heading');
      return Array.from(run.querySelectorAll('[data-testid^="open-verification-"]'),
        button=>[button.dataset.testid,button.parentElement===heading]);
    },browserRun),[[browserLink,true],[testLink,true]]);
    await shortcut();await present(input);await query('first-stock-check','verification');await click(result);await present(match);
    assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.verify-record')?.dataset.testid),
      'verification-record-'+earlier.id);
    await openRecord(browserLink,latest);
    assert.match(await read('verification-record-'+latest.id),/latest-stock-check/);
    await openRecord(testLink,projectTest);
    assert.ok((await read('verification-log-'+projectTest.id)).includes(testMarker));

    await type('verification-step-selector-0','#stock');
    await type('verification-step-value-0','库存 4 件');
    const failedBrowser=await runBrowser('failed-stock-check',4,'failed');
    const failedBrowserLink=failureLink(browserRun,failedBrowser.id);
    await wait('最新浏览器失败进入待处理区',async()=>/浏览器验证（.*failed-stock-check · 步骤 1 #stock）失败/.test(await read(failedBrowserLink)));
    const laterTest=await runTest(5);
    await wait('待处理区保留不同种类的状态',async()=>
      /浏览器验证（.*）失败.*项目测试通过/s.test(await read('run-attention-'+browserRun)));
    assert.equal(await read('final-result-'+browserRun,'tagName'),undefined);
    await openRecord(testLink,laterTest);
    await openRecord(failedBrowserLink,failedBrowser);
    assert.equal(await read('verification-status-'+failedBrowser.id),'失败');
    assert.match(await read('verification-record-'+failedBrowser.id),/failed-stock-check/);
    await selectedScript('node:test');
    assert.equal(await read('verification-url','value'),base+'/failed-stock-check');
    assert.equal(await read('verification-step-value-0','value'),'库存 4 件');
    await shortcut();await present(input);await query('failed-stock-check','verification');await click(result);await present(match);
    assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.verify-record')?.dataset.testid),
      'verification-record-'+failedBrowser.id);

    const boardAction=runId=>dom(id=>document.querySelector('[data-testid="task-board-row-'+id+'"] .task-board-row-action')?.textContent,runId);
    async function clickBoardRow(runId,action,tab) {
      const row='task-board-row-'+runId;
      await click('nav-board');await present(row);
      assert.equal(await boardAction(runId),action);
      await click(row);
      await wait('看板单击打开 '+tab,async()=>(await read('panel-tab-'+tab,'ariaSelected'))==='true');
    }
    const requiredRun='team-verification',requiredLink='open-verification-'+requiredRun+'-test',
      requiredFailureLink=failureLink(requiredRun,'verify-result');
    await clickBoardRow(requiredRun,'打开验收','verification');
    await present('verification-record-verify-result');
    assert.equal(await read('verification-run','value'),requiredRun);
    assert.equal(await read('verification-continue-review','tagName'),undefined);
    await switchTo(requiredRun);
    await openRecord(requiredFailureLink,{id:'verify-result'},requiredRun);
    await runTest(2,requiredRun);
    assert.equal(await read(requiredFailureLink),'必跑测试（node:test）失败');
    await openRecord(requiredFailureLink,{id:'verify-result'},requiredRun);
    const required=await runTest(3,requiredRun,'verification-rerun-verify-result');
    assert.equal(required.required,true);
    await wait('最终交付包含真实必跑测试回执',async()=>(await read(requiredLink))==='必跑测试通过');
    assert.match(await read('final-result-'+requiredRun),/必跑测试通过/);
    await openRecord(requiredLink,required,requiredRun);

    for(const [kind,label,other] of [['browser','浏览器验证','项目测试'],['test','项目测试','浏览器验证']]) {
      const legacyRun='team-legacy-'+kind,link=failureLink(legacyRun,'index:2');
      const failureLabel=label+(kind==='test'?'（npm run test:search）':'')+'失败';
      await switchTo(legacyRun);
      assert.ok((await read('run-attention-'+legacyRun)).includes(failureLabel));
      assert.match(await read('run-attention-'+legacyRun),new RegExp(other+'通过'));
      assert.equal(await read(link),failureLabel);
      assert.equal(await read('final-result-'+legacyRun,'tagName'),undefined);
      if(kind==='test') {
        await click('panel-tab-verification');
        await selectScript(format);
        await selectedScript(format);
      }
      await openRecord(link,{id:'index:2'},legacyRun);
      assert.match(await read('verification-record-index:2'),new RegExp(legacyRun+'-failure'));
      if(kind==='test') {
        await selectedScript(search);
        assert.equal(await read('verification-log-index:2'),'归档搜索脚本失败日志');
        await clickBoardRow(legacyRun,'打开验收','verification');
        await wait('历史看板直达原搜索日志',async()=>(await read('verification-log-index:2'))==='归档搜索脚本失败日志');
      }
      await shortcut();await present(input);await query(legacyRun+'-failure');await click(result);await present(match);
      assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.verify-record')?.dataset.testid),
        'verification-record-index:2');
    }

    const boardRow='task-board-row-'+scriptsRun,attention='run-attention-'+scriptsRun;
    const marker=name=>path.join(scriptsProject,name);
    const scriptResult=async(count,id,state)=>{
      const record=await settled(id,count,scriptsRun);
      assert.deepEqual([record.scriptId,record.state,record.exitCode],[id,state,state==='passed'?0:1]);
      return record;
    };
    const startScript=async id=>{
      await selectScript(id);
      await wait('可运行 '+id,async()=>(await read('verification-test-run','disabled'))===false);
      await click('verification-test-run');
    };
    const runningScript=(count,marker)=>wait('看到项目测试的运行中日志 '+marker,async()=>{
      const items=await records(scriptsRun);
      const record=items.at(-1);
      if(items.length!==count || record?.state!=='running' || !record.log?.includes(marker)) return;
      const details='verification-details-'+record.id;
      if(await read(details,'ariaExpanded')==='false') await click(details);
      if(!(await read('verification-log-'+record.id))?.includes(marker)) return;
      assert.equal(await read('verification-status-'+record.id),'执行中');
      assert.equal(await read(runButton,'disabled'),true);
      assert.equal(record.exitCode,undefined);
      return record;
    });
    const openBoardFailure=async record=>{
      await click('nav-board');
      await wait('看板指向相同回执 '+record.id,()=>dom((id,recordId)=>
        document.querySelector('[data-testid="'+id+'"]')?.dataset.recordId===recordId,boardRow,record.id));
      assert.match(await read(boardRow),new RegExp(record.scriptId));
      await openRecord(boardRow,record,scriptsRun);
    };
    await switchTo(scriptsRun);
    if(!await read('panel-tab-verification','tagName')) await click('toggle-inspector');
    await click('panel-tab-verification');
    fs.writeFileSync(marker('search.fail'),'');
    fs.writeFileSync(marker('search.live'),'');
    fs.writeFileSync(marker('search.wait'),'');
    let liveSearch;
    try {
      await startScript(search);
      liveSearch=await runningScript(1,'PROJECT-LIVE-HEAD');
      const details='verification-details-'+liveSearch.id;
      await click(details);await click(details);
      assert.equal((await runningScript(1,'PROJECT-LIVE-HEAD')).id,liveSearch.id);
      fs.unlinkSync(marker('search.live'));
      const long=await runningScript(1,'PROJECT-LIVE-BLOCK');
      assert.equal(long.id,liveSearch.id);
      assert.equal(long.log.length,65536);
      assert.match(await read('verification-log-'+long.id),/PROJECT-LIVE-HEAD.*中间输出已省略.*PROJECT-LIVE-BLOCK/s);
      assert.equal(fs.readFileSync(marker('search.starts'),'utf8'),'1');
    } finally {
      fs.rmSync(marker('search.live'),{force:true});
      fs.rmSync(marker('search.wait'),{force:true});
    }
    const failedSearch=await scriptResult(1,search,'failed');
    assert.equal(failedSearch.id,liveSearch.id);
    await wait('同一条项目测试记录显示真实失败',async()=>(await read('verification-status-'+liveSearch.id))==='失败');
    assert.match(await read('verification-record-'+liveSearch.id),/退出码 1/);
    await startScript(format);
    await scriptResult(2,format,'passed');
    await switchTo('team-summary');
    await switchTo(scriptsRun);
    assert.match(await read(attention),/需要处理.*项目测试（npm:test:search）失败/s);
    assert.equal(await read('final-result-'+scriptsRun),undefined);
    assert.equal(await dom((attention,runId)=>document.querySelector('[data-testid="'+attention+'"]').lastElementChild?.dataset.testid,
      attention,scriptsRun),'save-delivery-'+scriptsRun);
    await openBoardFailure(failedSearch);
    assert.match(await read('verification-log-'+failedSearch.id),/search fixture failed/);

    fs.writeFileSync(marker('format.fail'),'');
    await startScript(format);
    const failedFormat=await scriptResult(3,format,'failed');
    for(const [record,log] of [[failedSearch,/search fixture failed/],[failedFormat,/format fixture failed/]]) {
      await openRecord(failureLink(scriptsRun,record.id),record,scriptsRun);
      await selectedScript(record.scriptId);
      await wait('打开失败记录后可手动复跑',async()=>await read(runButton,'disabled')===false);
      assert.match(await read('verification-log-'+record.id),log);
      assert.equal((await records(scriptsRun)).length,3);
    }

    const manifest=marker('package.json'),originalManifest=fs.readFileSync(manifest,'utf8');
    const reduced=JSON.parse(originalManifest);
    delete reduced.scripts['test:search'];
    fs.writeFileSync(manifest,JSON.stringify(reduced));
    try {
      await openRecord(failureLink(scriptsRun,failedSearch.id),failedSearch,scriptsRun);
      await wait('打开记录时刷新已移除的脚本',async()=>!await hasScript(search));
      await selectedScript(format);
      assert.equal((await records(scriptsRun)).length,3);
    } finally {fs.writeFileSync(manifest,originalManifest);}

    await shortcut();await present(input);await query('failed-stock-check','verification');await click(result);await present(match);
    assert.equal(await read('verification-run','value'),browserRun);
    await selectedScript('node:test');
    assert.equal(await hasScript(search),false);
    await switchTo(scriptsRun);
    await openRecord(failureLink(scriptsRun,failedFormat.id),failedFormat,scriptsRun);
    await selectedScript(format);
    await type('verification-url',base+'/script-draft');
    await type('verification-step-selector-0','#draft');
    fs.unlinkSync(marker('search.fail'));
    fs.writeFileSync(marker('search.wait'),'');
    try {
      await openRecord(failureLink(scriptsRun,failedSearch.id),failedSearch,scriptsRun);
      await selectedScript(search);
      assert.equal(await read('verification-url','value'),base+'/script-draft');
      assert.equal(await read('verification-step-selector-0','value'),'#draft');
      await wait('原搜索脚本等待用户复跑',async()=>await read(runButton,'disabled')===false);
      await click(runButton);
      await wait('search 复测进行中',async()=>(await records(scriptsRun)).at(-1)?.state==='running');
      assert.match(await read(attention),/npm:test:search）失败/);
      await openRecord(failureLink(scriptsRun,failedFormat.id),failedFormat,scriptsRun);
      assert.equal(await read(scriptField,'value'),search);
      assert.equal(await read(runButton,'disabled'),true);
      await openBoardFailure(failedFormat);
    } finally {fs.unlinkSync(marker('search.wait'));}
    await scriptResult(4,search,'passed');
    await wait('search 复测通过仅移除自己的失败',async()=>!(await read(failureLink(scriptsRun,failedSearch.id),'tagName')));
    assert.match(await read(attention),/npm:test:format）失败/);
    await openBoardFailure(failedFormat);
    fs.unlinkSync(marker('format.fail'));
    await click('verification-rerun-'+failedFormat.id);
    await scriptResult(5,format,'passed');
    await present('final-result-'+scriptsRun);
    assert.equal(await read(attention),undefined);
    await click('nav-board');
    await wait('两条失败都解决后退出看板',async()=>!(await dom(()=>window.agentDeck.taskBoard())).some(row=>row.runId===scriptsRun));
    console.log('PASS 真实 npm 项目验证：不同脚本通过保留失败，每条失败打开对应日志，复测运行时保留失败，同脚本通过只清除对应失败。');
    console.log('PASS 第 47 轮失败记录预选：两个真实 npm 脚本、旧命令、脚本移除、跨项目日志、浏览器选项、运行中及通过后的原状态。');

    await clickBoardRow('team-rejected','打开验收','run');
    assert.equal(await read('verification-pane','tagName'),undefined);

    const failedRun='team-failed',reviewLink='open-verification-'+failedRun;
    await switchTo(failedRun);
    assert.equal(await read(reviewLink),'补做项目验证');
    assert.deepEqual(await dom(id=>{
      const links=[...document.querySelectorAll('[data-testid="open-verification-'+id+'"]')];
      return links.map(link=>link.closest('[data-testid="reply-failed-review"]')?.dataset.testid);
    },failedRun),['reply-failed-review']);
    if(await read('toggle-inspector','ariaPressed')==='true')await click('toggle-inspector');
    await click(reviewLink);
    await wait('直接切换到项目验证标签',async()=>(await read('panel-tab-verification','ariaSelected'))==='true');
    await present('verification-url');
    assert.equal(await read('verification-run','value'),failedRun);
    await present('verification-test-run');
    await type('verification-url',base+'/review-stock-check');
    await type('verification-step-selector-0','#stock');
    await type('verification-step-value-0','库存 3 件');
    await wait('可补做浏览器验证',async()=>(await read('verification-browser-run','disabled'))===false);
    await click('verification-browser-run');
    const receipt=await wait('审查后的浏览器验证完成',async()=>{
      const info=await dom(ref=>window.agentDeck.verificationInfo(ref),{threadId:failedRun,runId:failedRun});
      return info.records.find(record=>record.kind==='browser' && record.state==='passed');
    });
    await wait('审查旁出现新验证回执',async()=>(await read(reviewLink))==='浏览器验证通过');
    await click('toggle-inspector');
    await click(reviewLink);
    await wait('从审查直达新验证回执',()=>dom(id=>
      document.querySelector('[data-testid="verification-details-'+id+'"]')?.getAttribute('aria-expanded')==='true',receipt.id));
    await click('toggle-inspector');
    await click('retry-failed-review');
    await wait('原审查重试送达 IPC',()=>retriedReview);
    assert.deepEqual(retriedReview,{threadId:failedRun,runId:failedRun,stepId:'failed-review',expectedAttempt:1,previewNote:undefined});

    const boardRef={threadId:'board-history',runId:'board-late'};
    const boardRows=()=>dom(()=>Array.from(document.querySelectorAll('[data-testid="task-board-group-completed"] [data-run-id]'),row=>row.dataset.runId));
    const boardProject='task-board-project',recent='task-board-completed',back='task-board-back';
    const early='task-board-row-board-early',late='task-board-row-board-late',other='task-board-row-board-other-run';
    const action='task-board-status-action',all='task-board-status-all',failed='task-board-row-team-failed';
    await dom((ref,url)=>{
      window.boardVerification=window.agentDeck.verifyProject({...ref,kind:'browser',url,
        steps:[{action:'assertText',selector:'#stock',value:'库存 3 件'}]}).catch(error=>({state:'error',error:error.message}));
    },boardRef,base+'/board-verification');
    const running=await wait('晚轮真实浏览器验证已开始',async()=>{
      const info=await dom(ref=>window.agentDeck.verificationInfo(ref),boardRef);
      return info.records.find(record=>record.state==='running');
    });
    try {
      await click('nav-board');await present(late);
      assert.equal(await dom(id=>document.querySelector('[data-testid="'+id+'"]').dataset.state,late),'running');
      assert.equal(await read(early,'tagName'),undefined);
      assert.equal(await read(other,'tagName'),undefined);
      assert.equal(await read(all,'ariaPressed'),'true');
      const allCount=await read(all);
      await click(action);await present(failed);
      const actionCount=await read(action);
      assert.equal(await read(late,'tagName'),undefined);
      await click(recent);await present(early);await present(other);
      const runs=await boardRows();
      assert.ok(runs.indexOf('board-other-run')<runs.indexOf('board-early'));
      for(const id of ['board-late','team-failed','team-cancelled','team-visual','team-legacy-test']) assert.ok(!runs.includes(id));
      const otherKey=secondProject.toLowerCase();
      await type(boardProject,otherKey);
      await wait('只返回另一项目的已完成轮次',async()=>JSON.stringify(await boardRows())===JSON.stringify(['board-other-run']));
      await click(back);await present(failed);
      assert.equal(await read(action,'ariaPressed'),'true');
      assert.equal(await read(action),actionCount);
      assert.equal(await read(boardProject,'value'),'');
      await click(recent);await present(other);
      assert.equal(await read(boardProject,'value'),otherKey);
      await click(other);await present('reply-board-other-final');
      assert.equal(await dom(()=>document.querySelector('.breadcrumb')?.title),secondProject);
      assert.equal(await dom(()=>document.querySelector('[data-testid="thread-board-other"]')?.getAttribute('aria-current')),'page');
      await click('nav-board');await present(back);await present(other);
      assert.equal(await read(boardProject,'value'),otherKey);
      assert.deepEqual(await boardRows(),['board-other-run']);
      const projectKey=project.toLowerCase();
      await type(boardProject,projectKey);
      await wait('切到首个项目后移除另一项目交付',async()=>{
        const rows=await boardRows();return rows.includes('board-early') && !rows.includes('board-other-run');
      });
      await click(early);await present('final-result-board-early');await present('run-board-late');
      assert.match(await read('final-result-board-early'),/首轮最终交付原文/);
      await wait('长交付标题滚到首轮视口顶部',()=>dom(()=>{
        const result=document.querySelector('[data-testid="final-result-board-early"]').getBoundingClientRect();
        const transcript=document.querySelector('[data-testid="transcript"]').getBoundingClientRect();
        return Math.abs(result.top-transcript.top)<4;
      }));
      await click('nav-board');await present(back);await present(early);
      assert.equal(await read(boardProject,'value'),projectKey);
      assert.ok(!(await boardRows()).includes('board-other-run'));
      await click(back);await present(late);await present(failed);await present(recent);
      assert.equal(await read(all,'ariaPressed'),'true');
      assert.equal(await read(all),allCount);
      assert.equal(await read(action),actionCount);
      assert.equal(await read(boardProject,'value'),'');
      assert.equal(await read(early,'tagName'),undefined);
    } finally {
      await dom(ref=>window.agentDeck.verificationCancel(ref),{...boardRef,id:running.id});
      assert.equal((await dom(()=>window.boardVerification)).state,'interrupted');
    }
    const choice='verification-continue-review',runBrowserButton='verification-browser-run';
    const runDetail=async ref=>(await dom(threadId=>window.agentDeck.threadDetail({threadId}),ref.threadId))
      .thread.runs.find(run=>run.id===ref.runId);
    const send=input=>dom(input=>window.agentDeck.send(input),input);
    async function openReview(marker) {
      const refs=await send({text:marker+'。请 @开发工程师 写文件，再请 @审查员 核对。'});
      const run=await wait('原审查待验证',async()=>{
        const current=await runDetail(refs);
        return current?.state==='failed' && current;
      });
      const review=run.steps.find(step=>step.kind==='review');
      assert.equal(review.verdict,'unverified');
      await switchTo('board-other','board-other-run');
      await clickBoardRow(refs.runId,'补做验证','verification');
      await present(choice);
      assert.equal(await read('verification-run','value'),refs.runId);
      assert.equal(await dom(()=>document.querySelector('.verify-heading span')?.title),project);
      assert.equal(await dom(id=>document.querySelector('[data-testid="thread-'+id+'"]')?.getAttribute('aria-current'),refs.threadId),'page');
      assert.equal(await read(choice,'checked'),false);
      assert.deepEqual((await runDetail(refs)).verifications || [],[]);
      return {...refs,review};
    }
    async function submitBrowser(route,selector,optIn=true) {
      await type('verification-url',base+route);
      await type('verification-step-selector-0',selector);
      await type('verification-step-value-0','库存 3 件');
      await wait('窗口可提交本次验证',async()=>(await read(runBrowserButton,'disabled'))===false);
      if(optIn) await click(choice);
      await click(runBrowserButton);
    }
    async function verificationReceipt(ref,count,state) {
      return wait('窗口验证结束 '+state,async()=>{
        const items=(await runDetail(ref))?.verifications || [];
        return items.length===count && items.at(-1)?.state===state && items.at(-1);
      });
    }
    async function assertReviewStatus(record,status) {
      const id='verification-review-status-'+record.id;
      await wait(status,async()=>(await read(id))===status);
    }
    const passMarker='窗口接回审查-成功',passRef=await openReview(passMarker);
    await submitBrowser('/continue-default','#stock',false);
    assert.equal((await verificationReceipt(passRef,1,'passed')).reviewContinuation,undefined);
    assert.equal(reviewDispatches.get(passMarker).length,1);
    await submitBrowser('/continue-failed','[');
    const failedReceipt=await verificationReceipt(passRef,2,'failed');
    await assertReviewStatus(failedReceipt,'未接回原审查');
    assert.equal(await read(choice,'checked'),false);
    assert.equal(reviewDispatches.get(passMarker).length,1);
    await submitBrowser('/continue-cancel','#stock');
    await wait('真实浏览器已访问待取消地址',()=>pendingStock?.req.url==='/continue-cancel');
    await present('verification-active-stop');
    await click('verification-active-stop');
    const cancelledReceipt=await verificationReceipt(passRef,3,'interrupted');
    await assertReviewStatus(cancelledReceipt,'未接回原审查');
    assert.equal(await read(choice,'checked'),false);
    assert.equal(reviewDispatches.get(passMarker).length,1);
    await submitBrowser('/continue-passed','#stock');
    const passedReceipt=await verificationReceipt(passRef,4,'passed');
    await assertReviewStatus(passedReceipt,'已接回原审查');
    const completed=await wait('原审查复审完成',async()=>{
      const run=await runDetail(passRef);
      return run.state==='completed' && run;
    });
    const original=completed.steps.find(step=>step.id===passRef.review.id);
    assert.equal(original.attempt,2);
    assert.equal(original.verdict,'pass');
    assert.equal(original.attemptHistory[0].verdict,'unverified');
    assert.deepEqual(passedReceipt.reviewContinuation,{state:'resumed',stepId:original.id,expectedAttempt:1});
    const calls=reviewDispatches.get(passMarker);
    assert.equal(calls.length,2);
    assert.equal(calls[1].sessionId,passMarker);
    assert.deepEqual(calls[1].role,calls[0].role);
    assert.match(calls[1].prompt,/浏览器验证 · 通过/);
    assert.equal(writerDispatches.get(passMarker),1);
    assert.equal(fs.readFileSync(path.join(project,passMarker+'.txt'),'utf8'),'实际写入\n');

    const nextMarker='窗口接回审查-改轮',nextRef=await openReview(nextMarker);
    const beforeNewRound=await dom(()=>window.agentDeck.taskBoard());
    await submitBrowser('/continue-new-round','#stock');
    await wait('真实浏览器已访问待释放地址',()=>pendingStock?.req.url==='/continue-new-round');
    const next=await send({threadId:nextRef.threadId,text:'请 @开发工程师 只读说明窗口改轮。'});
    assert.notEqual(next.runId,nextRef.runId);
    stockPage(pendingStock);
    const staleReceipt=await verificationReceipt(nextRef,1,'passed');
    await assertReviewStatus(staleReceipt,'未接回原审查');
    assert.match(staleReceipt.reviewContinuation.error,/新对话/);
    assert.equal((await runDetail(nextRef)).steps.find(step=>step.id===nextRef.review.id).attempt,1);
    assert.equal(reviewDispatches.get(nextMarker).length,1);
    assert.equal(writerDispatches.get(nextMarker),1);
    assert.ok(!(await dom(()=>window.agentDeck.taskBoard())).some(row=>row.runId===nextRef.runId));
    staleBoard=beforeNewRound;
    try {
      await clickBoardRow(nextRef.runId,'补做验证','verification');
      await present('verification-record-'+staleReceipt.id);
      assert.equal(await read('verification-run','value'),nextRef.runId);
      assert.equal(await read(choice,'tagName'),undefined);
    } finally {staleBoard=undefined;}

    const autoSetting='project-team-auto-review-test',requiredSetting='project-team-required-test';
    async function openTeam() {
      await click('edit-project-team');
      await wait('项目测试清单可选',async()=>(await read(autoSetting,'disabled'))===false);
    }
    async function saveTeam() {
      await click('project-team-save');
      await wait('已保存并关闭项目团队',async()=>!await read('project-team-editor','tagName'));
    }
    await click('nav-roles');
    await present('edit-project-team');
    await openTeam();
    assert.equal(await read(autoSetting,'value'),'');
    await assert.rejects(dom(project=>window.agentDeck.saveProjectTeam({
      project,team:{roleIds:['manager','developer','reviewer'],autoReviewTest:'npm:test:unknown'},
    }),project),/不在项目测试清单/);
    await type(requiredSetting,'node:test');
    await type(autoSetting,'node:test');
    await saveTeam();
    await openTeam();
    assert.equal(await read(requiredSetting,'value'),'node:test');
    assert.equal(await read(autoSetting,'value'),'node:test');
    await type(requiredSetting,'');
    await saveTeam();
    await click('new-thread');
    await present('prompt');
    const autoMarker='窗口接回审查-自动';
    await type('prompt',autoMarker+'。请 @开发工程师 写文件，再请 @审查员 核对。');
    await wait('任务可发送',async()=>(await read('send','disabled'))===false);
    await click('send');
    const autoRef=await wait('自动补测轮次完成并显示最终交付',()=>dom(()=>{
      const result=document.querySelector('[data-testid^="final-result-"]');
      const thread=document.querySelector('[data-testid^="thread-"][aria-current="page"]');
      if(result && thread) return {runId:result.dataset.testid.slice('final-result-'.length),threadId:thread.dataset.testid.slice('thread-'.length)};
    }));
    const autoRun=await runDetail(autoRef);
    assert.equal(autoRun.state,'completed');
    const [autoReceipt]=autoRun.verifications;
    assert.deepEqual([autoRun.verifications.length,autoReceipt.automaticReview,autoReceipt.exitCode,autoReceipt.reviewContinuation.state],[1,true,0,'resumed']);
    const autoReview=autoRun.steps.find(step=>step.kind==='review');
    assert.deepEqual([autoReview.attempt,autoReview.verdict,autoReview.attemptHistory[0].verdict],[2,'pass','unverified']);
    assert.equal(writerDispatches.get(autoMarker),1);
    assert.equal(reviewDispatches.get(autoMarker).length,2);
    const autoLink='open-verification-'+autoRef.runId+'-test';
    assert.equal(await read(autoLink),'自动补测通过');
    await click(autoLink);
    await present('verification-record-'+autoReceipt.id);
    await wait('打开实际运行日志',async()=>String(await read('verification-log-'+autoReceipt.id)).includes(testMarker));
    await click('nav-roles');
    await openTeam();
    assert.equal(await read(requiredSetting,'value'),'');
    assert.equal(await read(autoSetting,'value'),'node:test');
    await type(autoSetting,'');
    await saveTeam();
    await openTeam();
    assert.equal(await read(autoSetting,'value'),'');
    assert.equal(await read(requiredSetting,'value'),'');
    await saveTeam();
    console.log('PASS 项目团队默认关闭，拒绝清单外脚本，独立保存与清除；真实 Electron 派活、实际脚本退出码 0、原审查复审和自动补测回执。');
    await switchTo(scriptsRun);
    if(!await read('panel-tab-verification','tagName')) await click('toggle-inspector');
    await click('panel-tab-verification');
    fs.writeFileSync(marker('format.live'),'');
    try {
      await startScript(format);
      const live=await runningScript(6,'PROJECT-LIVE-HEAD');
      await click('verification-cancel-'+live.id);
      const stopped=await settled('真实项目测试已取消',6,scriptsRun);
      assert.deepEqual([stopped.id,stopped.state],[live.id,'interrupted']);
      await wait('同一条运行记录显示已中断',async()=>(await read('verification-status-'+live.id))==='已中断');
      assert.match(await read('verification-log-'+live.id),/PROJECT-LIVE-HEAD/);
    } finally {fs.rmSync(marker('format.live'),{force:true});}
    console.log('PASS 普通项目测试在同一条记录中显示分块长日志、最终失败和取消，反复查看只启动一次。');
  } finally {server.close();}
  if(await read('toggle-inspector','ariaPressed')==='true')await click('toggle-inspector');
  await switchTo(gitThread,gitOriginal);
  for(const [id,receipt,label] of gitCases) {
    const entry='open-git-'+id;
    assert.equal(await read(entry),label,id);
    assert.equal(await dom((entry,id)=>{
      const buttons=document.querySelectorAll('[data-testid="'+entry+'"]');
      return buttons.length===1 && buttons[0].previousElementSibling?.textContent==='最终交付' &&
        buttons[0].closest('[data-testid="final-result-'+id+'"]')!==null;
    },entry,id),true,id);
    assert.equal((await read(entry,'title')).startsWith('上次读取 PR 状态'),Boolean(receipt.pr?.checkedAt || receipt.prCheckedAt),id);
  }
  for(const [id,label] of [['git-no-receipt','Git 交付'],[gitRepair,'查看 Git 提交']]) {
    assert.equal(await read('open-git-'+id),label);
    assert.equal(await dom(id=>document.querySelector('[data-testid="open-git-'+id+'"]').parentElement.className,id),'run-foot');
  }
  assert.deepEqual(gitCalls,[]);
  const primaryEntry='open-git-'+gitOriginal;
  assert.ok(await dom(id=>{
    const button=document.querySelector('[data-testid="'+id+'"]');
    const rect=button.getBoundingClientRect(),heading=button.previousElementSibling.getBoundingClientRect();
    return heading.right<=rect.left && heading.top<rect.bottom && heading.bottom>rect.top;
  },primaryEntry),'Git 入口应与最终交付标题同排');
  await click(primaryEntry);
  await present('git-delivery-sha');
  assert.equal(await read('git-delivery-sha'),gitCommit);
  assert.match(await read('git-delivery'),/PR #2 草稿.*Windows通过/s);
  assert.deepEqual(gitCalls,[]);
  await dom(id=>{
    const select=document.querySelector('.git-delivery-run select');
    select.value=id;select.dispatchEvent(new Event('change',{bubbles:true}));
  },gitRepair);
  await wait('切换到返工记录',async()=>await read('git-delivery-sha')===newGitCommit);
  await click(primaryEntry);
  await wait('再次从标题返回原任务提交',async()=>await read('git-delivery-sha')===gitCommit);
  await click('open-git-git-new-head');
  await wait('新提交的历史保留在面板',async()=>await read('git-delivery-sha')===newGitCommit && /旧 Windows 检查/.test(await read('git-delivery')));
  for(const id of ['git-invalid-checks','git-invalid-state']) {
    await click('open-git-'+id);
    await wait('异常旧回执可以打开',async()=>await read('git-delivery-sha')===gitCommit);
  }
  await click('open-git-git-pushed');
  await present('git-delivery-pr-create');
  await dom(()=>{
    const field=document.querySelector('.git-delivery .field input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'待创建的草稿标题');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await click('open-git-git-pushed');
  assert.equal(await dom(()=>document.querySelector('.git-delivery .field input').value),'待创建的草稿标题');
  assert.deepEqual(gitCalls,[]);
  await click(primaryEntry);
  await present('git-delivery-pr-status');
  await click('git-delivery-pr-status');
  await wait('显式刷新在进行',()=>finishGitRefresh);
  await click(primaryEntry);
  assert.equal(await read('git-delivery-pr-status'),'正在读取…');
  assert.equal(await read('git-delivery-pr-status','disabled'),true);
  finishGitRefresh();
  await wait('显式刷新更新面板及最终交付状态',async()=>await read(primaryEntry)==='草稿 PR #2 · 检查运行中' &&
    /Windows运行中/.test(await read('git-delivery')));
  assert.deepEqual(gitCalls,[{channel:'deck:gitDeliveryStatus',input:{threadId:gitThread,runId:gitOriginal,remote:'origin'}}]);
  await click('open-git-git-no-receipt');
  await present('git-delivery-preview');
  await click('git-delivery-preview');
  await wait('提交预览显示选中文件',()=>dom(()=>document.querySelector('.git-delivery-choices input')?.checked));
  await dom(()=>document.querySelector('.git-delivery-choices input').click());
  await click('open-git-git-no-receipt');
  assert.equal(await dom(()=>document.querySelector('.git-delivery-choices input')?.checked),false);
  assert.deepEqual(gitCalls.map(call=>call.channel),['deck:gitDeliveryStatus','deck:gitDeliveryPreview']);
  console.log('PASS Windows 最终交付 Git 入口，私有仓库草稿 PR #2 回放、检查状态、历史隔离、单击定位原任务及显式刷新。');
  console.log('PASS 最近完成跨项目排序与筛选，交付回看后保留视图和项目筛选，主动返回看板后待办入口与计数正常。');
  console.log('PASS 审查待验证入口打开现有面板，真实 Chromium 回执可直达，返回后原审查重试送达 IPC。');
  console.log('PASS Windows 看板从另一项目单击抵达待验证轮次，默认未勾选且没有自动验证。审查不通过、必跑测试及过期行保留原处理。');
  console.log('PASS 真实 Chromium 补测通过仅接回一次原审查，写入只执行一次。默认验证、失败、取消、在途改轮均未额外派发。');
  console.log('PASS 真实 Chromium 与项目测试在同一轮各自直达最新存档，保留原话和历史搜索。浏览器失败不会被后续项目测试覆盖，必跑测试保留独立状态。');
  console.log('PASS 双轮最终交付单击直达首轮文件和实际开发步骤，同轮切换文件、展开其他改动和打开旧轮验证。');
  console.log('PASS 多职位结果、折叠展开、历史搜索定位、切换返回、失败与取消、项目验证及网页草稿入口。');
  console.log('PASS real search worker, exact Unicode and spaces, delayed and abandoned replies, keyboard paging and selection, error/retry, moved run/step, old attempt, full parallel diffs and check log, rejecting changed attempt and similar replacement path.');

  await shortcut();await present(input);await query('当前汇总新会话失败原因-UI','error');await click(result);await present(match);
  assert.equal(await read(match),'当前汇总新会话失败原因-UI');
  assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.detail-section')?.dataset.testid),'detail-summary-session-recovery-recovery-step');
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="history-search-match"]').length),1);

  await shortcut();await present(input);await query('历史尝试汇总恢复失败原因-UI','error');await click(result);await present(match);
  assert.equal(await read(match),'历史尝试汇总恢复失败原因-UI');
  assert.equal(await read('detail-attempt-history-recovery-step','open'),true);
  assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.detail-section')?.dataset.testid),'detail-attempt-summary-session-recovery-recovery-step-1');
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="history-search-match"]').length),1);

  for(const [term,mutation] of [
    ['当前汇总触发超时原因-UI','step-duplicate'],
    ['当前汇总新会话失败原因-UI','step-completed'],
    ['历史尝试汇总触发原因-UI','attempt-duplicate'],
    ['历史尝试汇总恢复失败原因-UI','attempt-completed'],
  ]) {
    await shortcut();await present(input);await query(term,'error');
    await dom(()=>document.querySelector('.notice button[title="关闭提示"]')?.click());
    await wait('旧提示已关闭',()=>dom(()=>!document.querySelector('.notice')));
    const before=summaryMutationApplied;summaryMutation=mutation;await click(result);
    await wait('已读取变化后的恢复记录',()=>summaryMutationApplied>before);
    await wait('恢复记录已隐藏，搜索结果提示过期',()=>dom(()=>document.querySelector('.notice')?.textContent.includes('请重新搜索')));
    assert.equal(await read(match,'tagName'),undefined);
    summaryMutation='';
  }
  console.log('PASS 汇总恢复错误在当前步骤和历史尝试中隐藏后，旧结果分别提示重新搜索。');

  await switchTo(scriptsRun);
  if(!await read('panel-tab-verification','tagName')) await click('toggle-inspector');
  await click('panel-tab-verification');
  const shutdownGate=path.join(scriptsProject,'format.live');
  fs.writeFileSync(shutdownGate,'');
  await wait('已加载关闭工作台用的脚本',()=>dom(()=>Array.from(
    document.querySelector('[data-testid="verification-test-script"]')?.options || []).some(option=>option.value==='npm:test:format')));
  await type('verification-test-script','npm:test:format');
  await wait('可启动关闭工作台用的真实测试',async()=>(await read('verification-test-run','disabled'))===false);
  assert.equal(await read('verification-test-script','value'),'npm:test:format');
  await click('verification-test-run');
  const shutdownRecord=await wait('退出前已有运行日志',async()=>{
    const {records}=await dom(ref=>window.agentDeck.verificationInfo(ref),{threadId:scriptsRun,runId:scriptsRun});
    const latest=records.at(-1);
    return records.length===7 && latest.state==='running' && latest.log?.includes('PROJECT-LIVE-HEAD') && latest;
  });
  app.once('will-quit',()=>{
    try {
      const {DatabaseSync}=require('node:sqlite');
      const db=new DatabaseSync(path.join(profile,'workspace.sqlite'),{readOnly:true});
      try {
        const {body}=db.prepare('SELECT body FROM threads WHERE id=?').get(scriptsRun);
        const receipts=JSON.parse(body).runs.find(run=>run.id===scriptsRun).verifications;
        const final=receipts.at(-1);
        assert.deepEqual([receipts.length,final.id,final.state],[7,shutdownRecord.id,'interrupted']);
        assert.match(final.log,/PROJECT-LIVE-HEAD/);
        assert.doesNotMatch(final.log,/PROJECT-LIVE-BLOCK|format fixture passed/);
      } finally {db.close();}
      console.log('PASS 工作台退出后，同一条运行中的真实测试保存为已中断，保留退出前日志。');
    } catch(error) {console.error(error);app.exit(1);}
  });
}
verify().then(()=>app.quit(),error=>{console.error(error.stack || error);app.exit(1);});
