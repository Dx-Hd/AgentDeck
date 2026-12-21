'use strict';
const displayLabel=process.env.AGENTDECK_UI_TEST_PRIMARY==='1'?'主屏':'右侧副屏';

// Real release UI and search worker with an owned temporary profile; delay replies to exercise races.
// Electron --user-data-dir=%TEMP%/agentdeck-search-ui-<32 hex>/profile
const {app,BrowserWindow,dialog,ipcMain,screen}=require('electron');
const {assertTestDisplay,parseDisplayConfig}=require('./fixtures/windows-ui-display.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {once}=require('node:events'),{createServer}=require('node:http');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const reopened=app.commandLine.hasSwitch('agentdeck-conflict-fallback-reopened');
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-search-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) ||
  fs.existsSync(database)!==reopened || fs.existsSync(path.join(root,'project'))!==reopened) {console.error('隔离测试目录与启动阶段不符。');app.exit(1);return;}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..')),project=path.join(root,'project');
const secondProject=path.join(root,'other-project');
const projectFilterKeyword='历史项目路径换序校验';
const filterProject=path.win32.join(root,'history-a','AgentDeck');
const filterProjectVariant=path.win32.dirname(filterProject).toLowerCase().replaceAll('\\','/')+'/./unused/../agentdeck/';
const filterProjectOther=path.win32.join(root,'history-b','AgentDeck');
const filterThreads=[['filter-path-first',filterProject],['filter-path-variant',filterProjectVariant],['filter-path-other',filterProjectOther]];
const projectLabelKeyword='同名项目来源跨页校验';
const projectLabels=['history-a\\AgentDeck','history-b\\AgentDeck'];
const supplementSearch='补充要求分页校验',supplementThread='supplement-search-pagination';
const boardReviewMarker='看板原任务必跑测试复审';
const boardReviewOutput='BOARD-REVIEW-ORIGINAL-PROJECT';
const conflictThread='write-conflict-search',conflictRun='write-conflict-live',conflictStep='write-conflict-live-step';
const ordinaryRun='write-conflict-ordinary',ordinaryStep='write-conflict-ordinary-step';
const conversationRun='write-conflict-conversation',detailRun='write-conflict-detail';
const comparisonRuns=[ordinaryRun,conversationRun,detailRun];
const comparisonTitle='写入冲突入口对照';
const fallbackProfile={provider:'codex',model:'gpt-5.3-codex',effort:'high'};
const fallbackReceipt={source:'project-conflict-fallback',attempt:2,fromAttempt:1};
const fallbackLabel='项目备用模型接续';
const saveError='测试注入：备用接续保存失败';
const adapterExit='本地工具 Pro / (预览)！ 异常退出（7）。';
const adapterError=adapterExit+'同一行适配器诊断\n第二行适配器诊断';
const scriptsProject=path.join(root,'scripts-project'),scriptsRun='team-script-retests';
const continuationReason='工作台关闭前未接回原审查。',duplicateReason='接续校验与测试失败原因完全一致。';
const duplicateReasonReceipt='script-search-duplicate-reason';
const archivedConflictPath='desktop/tests/engine.test.cjs',overlappingConflictPath='desktop/core/provider-errors.cjs';
const currentConflictPath='desktop\\tests\\有 空格的冲突.test.cjs',modifiedBesideConflict='desktop/tests/also-modified.test.cjs';
const gitFilePath='desktop/ui/TaskBoard.jsx',windowsFilePath=gitFilePath.replaceAll('/','\\');
const pathHistory=[['git-path-history',gitFilePath],['windows-path-history',windowsFilePath]];
const buildLocation=gitFilePath+':42:7',buildLocationReceipt='build-line-42';
const invalidConflictPaths=['C:/absolute-conflict.cjs','\\\\server\\share\\unc-conflict.cjs','/absolute-posix.cjs',
  '../outside-conflict.cjs','desktop/../escaped-conflict.cjs','desktop/tests/con.cjs',
  'desktop/.agentdeck-acp-private/backup.cjs','.agentdeck-apply-private/backup.cjs'];
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const now=Date.now();
const threadId='source-chat',runId='source-run',stepId='source-step',exact='  🔎 精确间隔 🧭  ',calls=[];
const testMarker='stock fixture passes on disk';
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
const draftPR7={...savedPR,url:savedPR.url.replace(/\/2$/,'/7'),number:7,checks:checks('SUCCESS')};
const closedPR7={...draftPR7,state:'CLOSED'};
const gitAppendedRepair='git-appended-repair';
const gitVerification=id=>({id,kind:'test',state:'passed',command:'npm test',exitCode:0,startedAt:now-19,finishedAt:now-18,log:id});
const gitEvidence=id=>[{id,kind:'test',state:'passed',panel:'verification',label:'npm test'}];
const appendedGit={...pushedGit,commit:newGitCommit,authorRunId:gitAppendedRepair,evidence:gitEvidence('git-repair-pass'),
  history:[{commit:gitCommit,pr:{...savedPR,checks:checks('FAILURE')},failure:{name:'旧 Windows 检查',excerpt:'旧失败日志'}}]};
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
  ['git-local',{...localGit,authorRunId:'git-local',evidence:gitEvidence('git-local-pass')},'已本地提交'],
  ['git-pushed',pushedGit,'已推送'],
  ['git-pr-missing',{...pushedGit,prCheckedAt:now-100},'已推送 · 未见 PR'],
  ['git-new-head',appendedGit,'已推送'],
  ['git-closed-draft',{...pushedGit,pr:closedPR7},'已关闭 PR #7 · 检查通过'],
  ['git-open-draft',{...pushedGit,pr:draftPR7},'草稿 PR #7 · 检查通过'],
  ['git-open-pr',{...pushedGit,pr:{...draftPR7,isDraft:false}},'PR #7 · 检查通过'],
  ['git-merged-pr',{...pushedGit,pr:{...draftPR7,state:'MERGED',isDraft:false}},'已合并 PR #7 · 检查通过'],
];

function seed() {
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
fs.writeFileSync(path.join(project,'stock.txt'),'stock = 3\n');
fs.writeFileSync(path.join(project,'stock.test.cjs'),`
require('node:test')(${JSON.stringify(testMarker)},()=>{
  require('node:assert/strict').equal(require('node:fs').readFileSync('stock.txt','utf8').trim(),'stock = 3');
});
`);
const store=new Store(database);
const step={id:stepId,roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',provider:'codex',goal:'核对',state:'completed',attempt:2,
  output:'历史\n'.repeat(1700)+exact+'\n旧结果关键字',dependsOn:[],diff:'',files:['docs/source-original.md'],
  attemptHistory:[{attempt:1,state:'failed',output:'第一轮答复，复查旧尝试。',provider:'codex'}]};
const parallel={state:'applied',prepared:true,checks:[{id:'project-check',state:'passed',phase:'project',type:'test',command:'npm test',
  startedAt:now-500,finishedAt:now-50,log:'真实归档\n'.repeat(180)+'并行项目日志末尾'}],choices:{},
  branches:[{id:stepId,roleId:step.roleId,roleName:step.roleName,goal:step.goal}],review:{reviewKey:'review-archived',files:['docs/merge.md'],
    diff:'合并差异\n'.repeat(260)+'+合并版本末尾',conflicts:[],allConflicts:[],branches:[{id:stepId,files:['docs/left.md'],diff:'职位改动\n'.repeat(270)+'+职位版本末尾'}]}};
const run={id:runId,createdAt:now-5000,finishedAt:now-50,state:'completed',prompt:'归档任务',steps:[step],parallel};
try {
  store.save({id:threadId,title:'来源会话',project,createdAt:now,updatedAt:now,runs:[run]});
  const member=(id,roleName,output,properties={})=>({id,roleName,output,provider:'codex',state:'completed',...properties});
  for(const [i,[id,file]] of pathHistory.entries()) {
    const createdAt=now-2000-i;
    store.save({id,title:'历史文件路径 '+id,project,createdAt,updatedAt:createdAt,runs:[
      {id:id+'-run',prompt:'检查历史文件路径',state:'completed',createdAt,finishedAt:createdAt,
        steps:[member(id+'-step','开发工程师',i===0?'已修改 '+file:'已完成修改',{kind:'work',access:'write',files:[file]})],
        ...(i===0?{verifications:[
          {id:buildLocationReceipt,kind:'test',state:'failed',command:'npm run build',log:'ERROR '+buildLocation},
          {id:'build-line-43',kind:'test',state:'failed',command:'npm run build',log:'ERROR '+gitFilePath+':43:7'},
        ]}:{})},
    ]});
  }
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
  saveRun('board-cli-failed',[
    {id:'board-cli-step',roleName:'开发工程师',provider:'local-preview',state:'failed',error:adapterError},
  ],{state:'failed'});
  saveRun('board-other-failed',[
    {id:'board-other-step',roleName:'开发工程师',provider:'local-preview',state:'failed',
      error:'本地工具 Pro / (预览)！ 异常退出（null）。信号终止诊断'},
  ],{state:'failed'},[],secondProject);
  const gitRun=(id,properties={})=>({id,prompt:id,state:'completed',createdAt:now-30,finishedAt:now-20,
    steps:[member(id+'-work','开发工程师','完成修改'),member(id+'-close','项目经理','交付',{kind:'summary'})],...properties});
  const scriptSearchRun=(id,reviewContinuation)=>({
    id,prompt:id,state:'completed',createdAt:1,finishedAt:2,steps:[],
    verifications:[{id:id+'-receipt',kind:'test',state:'passed',exitCode:0,scriptId:'npm:test:review',
      command:'npm run test:review',startedAt:1,finishedAt:2,log:'项目测试完成',reviewContinuation}],
  });
  const secondScriptRun=scriptSearchRun('script-search-second',{state:'skipped',error:continuationReason});
  secondScriptRun.verifications.push({id:duplicateReasonReceipt,kind:'test',state:'failed',startedAt:2,finishedAt:3,
    error:duplicateReason,reviewContinuation:{state:'skipped',error:duplicateReason}});
  store.save({id:'script-search-main',title:'脚本搜索回执',project,createdAt:1,updatedAt:2,
    runs:[scriptSearchRun('script-search-first'),secondScriptRun]});
  store.save({id:'script-search-other',title:'另一项目脚本回执',project:secondProject,createdAt:1,updatedAt:2,
    runs:[scriptSearchRun('script-search-third')]});
  store.save({id:scriptsRun,title:scriptsRun,project:scriptsProject,createdAt:now,updatedAt:now,runs:[gitRun(scriptsRun)]});
  store.save({id:gitThread,title:'Git 交付回放',project,createdAt:now-30,updatedAt:now-2,runs:[
    ...gitCases.map(([id,gitDelivery])=>gitRun(id,{gitDelivery,
      verifications:id==='git-new-head'?[gitVerification('git-original-pass')]:id==='git-local'?[gitVerification('git-local-pass')]:[]})),
    gitRun('git-no-receipt',{taskChanges:['search.js'],verifications:[gitVerification('git-preview-pass')]}),
    gitRun(gitRepair,{source:{kind:'ci-repair',runId:gitOriginal,prNumber:2,check:'Windows'},gitDelivery:{...localGit,commit:newGitCommit}}),
    gitRun(gitAppendedRepair,{source:{kind:'ci-repair',runId:'git-new-head',commit:gitCommit,prNumber:2,check:'Windows'},
      gitDelivery:appendedGit,verifications:[gitVerification('git-repair-pass')]}),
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
    member('rejected-review','审查员','审查未通过',{state:'failed',kind:'review',access:'read',verdict:'fail',
      error:'验收未通过。候选包早于权限修复。\n请按通过复审的权限源码重新构建。'}),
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
  const conflictFailure={kind:'empty',observedPermissionDenial:true,denialReasons:['write-conflict']};
  const conflict=path=>({status:'conflict',paths:[path]});
  const failedWrite={state:'failed',provider:'antigravity',failure:conflictFailure};
  const conflictDeveloper={...store.roles.find(role=>role.id==='developer'),
    provider:'antigravity',model:'gemini-4-hydrogen',effort:'medium'};
  // Replay the file and attempt fields from the round 326 continuation and round 332 workbench receipts.
  store.save({id:'write-conflict-search',title:'写入冲突文件定位',project,createdAt:now-20,updatedAt:now-1,runs:[
    {id:'write-conflict-326',state:'completed',createdAt:now-20,steps:[
      member('write-conflict-retried','开发工程师','接续完成',{attempt:2,kind:'work',access:'write',
        files:['desktop/core/planning.cjs',archivedConflictPath],attemptHistory:[{
          ...failedWrite,attempt:1,files:['desktop/core/planning.cjs'],unverifiedFileChanges:[
            conflict(archivedConflictPath),{toolCallId:'reported-326',kinds:['edit'],paths:[archivedConflictPath]},
          ],
        }]}),
    ]},
    {id:'write-conflict-332',state:'failed',createdAt:now-10,steps:[
      member('write-conflict-overlap','开发工程师','',{...failedWrite,attempt:1,kind:'work',access:'write',
        files:[overlappingConflictPath],unverifiedFileChanges:[
          {...conflict(overlappingConflictPath),conflictStage:'permission-check'},
          {toolCallId:'reported-332',kinds:['edit'],paths:['desktop/core/task-board.cjs']},
        ]}),
    ]},
    {id:'write-conflict-live',state:'failed',createdAt:now-5,prompt:'检查 desktop/tests/prompt-guess-only.cjs',
      roles:[conflictDeveloper],steps:[
      member('write-conflict-live-step','开发工程师','',{...failedWrite,attempt:1,kind:'work',access:'write',
        roleId:conflictDeveloper.id,role:conflictDeveloper,model:conflictDeveloper.model,effort:conflictDeveloper.effort,
        goal:'接续原任务的文件修改',dependsOn:[],
        sessionId:'write-conflict-private-session',files:[modifiedBesideConflict],unverifiedFileChanges:[
          {...conflict(currentConflictPath),conflictStage:'commit-write'},
          conflict(currentConflictPath.replaceAll('\\','/')),
          conflict('DESKTOP\\tests\\ALSO-MODIFIED.test.cjs'),
          ...invalidConflictPaths.map(conflict),
          {...conflict('desktop/tests/reported-only.cjs'),toolCallId:'reported',kinds:['edit']},
          {status:'unknown',paths:['desktop/tests/unknown-only.cjs'],recoveryPath:'private-recovery-path'},
        ]}),
    ]},
  ]});
  for(const [index,id] of comparisonRuns.entries()) {
    const date=now-100-index;
    const title=comparisonTitle+' '+(index+1);
    store.save({id,title,project,createdAt:date,updatedAt:date,runs:[{
      id,state:'failed',createdAt:date,prompt:title,roles:[conflictDeveloper],steps:[
        member(id+'-step','开发工程师','',{...failedWrite,attempt:1,kind:'work',access:'write',
          roleId:conflictDeveloper.id,role:conflictDeveloper,model:conflictDeveloper.model,effort:conflictDeveloper.effort,
          goal:'继续原开发步骤',dependsOn:[],unverifiedFileChanges:[conflict('ordinary-retry.cjs')]}),
      ],
    }]});
  }
  for(let i=0;i<37;i++)store.save({id:'item-'+i,title:'分页资料 '+String(i).padStart(2,'0'),project,createdAt:now-i-5,updatedAt:now-i-5,runs:[]});
  for(const [i,[id,project]] of filterThreads.entries()) {
    store.save({id,title:projectFilterKeyword+' '+(i+1),project,createdAt:now-6000-i,updatedAt:now-6000-i,runs:[]});
  }
  const pagedProjects=[filterProject,...Array(29).fill(project),filterProjectOther];
  for(const [i,project] of pagedProjects.entries()) {
    store.save({id:'project-label-page-'+i,title:projectLabelKeyword+' '+(i+1),project,createdAt:now-7000-i,updatedAt:now-7000-i,runs:[]});
  }
  const dated=now-3000;
  store.save({id:supplementThread,title:'补充要求分页',project,createdAt:dated,updatedAt:dated,runs:[{
    id:supplementThread+'-run',prompt:'核对历史补充要求',state:'completed',createdAt:dated,finishedAt:dated,steps:[],
    supplements:Array.from({length:61},(_,i)=>({
      id:'page-note-'+(i+1),text:supplementSearch+' '+(i+1),mode:'steps',createdAt:dated,
    })),
  }]});
  store.set('project',project);store.set('tools',{codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')});
} finally {store.close();}
}
if(!reopened) seed();
let hold='',releaseSearch,failNext=false,changeAttempt=false,replacePath=false,summaryMutation='',summaryMutationApplied=0,returnedKey='',retriedReview,staleBoard;
let paginationChange='',firstPageTail;
let swapFilterThreads=false;
let longCurrentBoard;
let boardReadGate;
let fakeCodexAvailable=false,finishConflictRetry=null,failConflictSave=false;
const reviewDispatches=new Map(),writerDispatches=new Map(),conflictRetryInputs=[],conflictRetryCalls=[];
const saveThread=Store.prototype.save;
Store.prototype.save=function(thread) {
  if(failConflictSave && thread.id===conflictThread && thread.runs.at(-1).steps[0].attempt===2) {
    failConflictSave=false;
    assert.deepEqual(thread.runs.at(-1).steps[0].projectConflictFallback,fallbackReceipt);
    throw new Error(saveError);
  }
  return saveThread.call(this,thread);
};
const providers=require(path.join(bundle,'desktop/core/providers.cjs'));
const createProviders=providers.createProviders;
providers.createProviders=(...args)=>{
  const adapters=createProviders(...args),runStep=adapters.runStep,probeTools=adapters.probeTools;
  return {...adapters,
    async probeTools(...probeArgs) {
      const tools=await probeTools.apply(adapters,probeArgs);
      if(!fakeCodexAvailable) return tools;
      return tools.map(tool=>tool.id==='codex'?{...tool,available:true,access:['read','write']}:tool);
    },
    async runStep(call) {
      if(call.prompt.includes(boardReviewMarker)) {
        const {role,project}=call;
        assert.equal(project,secondProject);
        assert.equal(role.provider,'codex');
        if(call.schema?.properties?.tasks) return {text:JSON.stringify({reply:'实施后核对',tasks:[
          {key:'edit',role:'developer',goal:'写入原项目',after:[]},
          {key:'check',role:'reviewer',goal:'独立核对原项目',after:['edit']},
        ]})};
        if(role.id==='developer') {
          assert.equal(role.access,'write');
          writerDispatches.set(boardReviewMarker,(writerDispatches.get(boardReviewMarker) || 0)+1);
          fs.appendFileSync(path.join(project,'board-review-delivery.txt'),'original project\n');
        }
        if(role.id==='reviewer') {
          assert.equal(role.access,'read');
          const calls=reviewDispatches.get(boardReviewMarker) || [];
          calls.push({role,project,prompt:call.prompt});
          reviewDispatches.set(boardReviewMarker,calls);
          return {sessionId:'board-original-review',text:JSON.stringify({verdict:'pass',summary:'已核对原项目',checks:[]})};
        }
        return {text:'原项目步骤已交付'};
      }
      if(call.prompt.includes('desktop/tests/prompt-guess-only.cjs') || call.prompt.includes(comparisonTitle)) {
        conflictRetryCalls.push({role:call.role,project:call.project});
        await new Promise((resolve,reject)=>{finishConflictRetry=error=>{
          finishConflictRetry=null;
          if(error) reject(error);else resolve();
        };});
        return {text:'接续原开发步骤完成',model:call.role.model};
      }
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
    },
  };
};
const handle=ipcMain.handle.bind(ipcMain);
const gitCalls=[];
let finishGitRefresh;
const {GitDelivery}=require(path.join(bundle,'desktop/core/git-delivery.cjs'));
GitDelivery.prototype.pullRequestStatus=async ({receipt,remote})=>{
  assert.equal(receipt.commit,gitCommit);
  assert.equal(remote,'origin');
  const pr=await new Promise(resolve=>{finishGitRefresh=resolve;});
  const checkedAt=Date.now();
  return {...receipt,pr:{...(pr || {...receipt.pr,checks:checks('IN_PROGRESS')}),checkedAt},prCheckedAt:checkedAt};
};
ipcMain.handle=(channel,original)=>{
  if(channel==='deck:workspaceState')return handle(channel,async(...args)=>{
    const state=await original(...args);
    if(!swapFilterThreads) return state;
    const threads=[...state.threads];
    const first=threads.findIndex(row=>row.id===filterThreads[0][0]);
    const second=threads.findIndex(row=>row.id===filterThreads[1][0]);
    assert.ok(first>=0 && second>first,'刷新前两个路径写法的顺序');
    [threads[first],threads[second]]=[threads[second],threads[first]];
    return {...state,threads};
  });
  if(channel.startsWith('deck:gitDelivery'))return handle(channel,(event,input)=>{
    gitCalls.push({channel,input});
    if(channel==='deck:gitDeliveryPreview' && input.runId==='git-no-receipt') return {
      selectedFiles:['search.js'],reviewKey:'saved-preview',files:[{file:'search.js',kind:'change',status:'available'}],evidence:gitEvidence('git-preview-pass'),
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
    if(input.query==='分页资料' && input.kind==='title' && page?.results?.length) {
      if(input.offset===0)firstPageTail=page.results.at(-1);
      if(input.offset===30 && paginationChange) {
        const results=page.results.filter(hit=>hit.threadId!=='item-32');
        const moved=page.results.find(hit=>hit.threadId==='item-32');
        return {...page,results:[...results,paginationChange==='reorder'?moved:firstPageTail]};
      }
    }
    return page;
  });
  if(channel==='deck:listModels')return handle(channel,(_event,provider)=>({models:provider==='codex'
    ?[{id:fallbackProfile.model,efforts:[fallbackProfile.effort]}]:[]}));
  if(channel==='deck:taskBoard')return handle(channel,async(event,options)=>{
    const view=options?.view==='completed'?'completed':'current';
    const gate=boardReadGate?.view===view?boardReadGate:null;
    if(gate) {
      gate.started=true;
      await gate.promise;
    }
    const rows=staleBoard || await original(event,options);
    const filtered=gate?.omittedRun?rows.filter(row=>row.runId!==gate.omittedRun):rows;
    const longBoard=view==='current'?longCurrentBoard:null;
    if(!longBoard) return filtered;
    const index=filtered.findIndex(row=>row.runId===longBoard.runId);
    if(index<0) return filtered;
    const anchor=filtered[index];
    const readNumber=++longBoard.reads;
    const fill=Array.from({length:28},(_,number)=>{
      const id=`board-scroll-fixture-${number}`;
      const title=number===0?`长列表隔离任务 1 · 第 ${readNumber} 次读取`:`长列表隔离任务 ${number+1}`;
      return {...anchor,id,runId:id,title};
    });
    return [...filtered.slice(0,index),...fill,...filtered.slice(index)];
  });
  if(channel==='deck:retry')return handle(channel,(event,input)=>{
    if(input.runId==='team-failed') {retriedReview=input;return;}
    if(input.runId===conflictRun || comparisonRuns.includes(input.runId)) conflictRetryInputs.push(input);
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
function persistedStep(threadId,runId) {
  const db=new DatabaseSync(database,{readOnly:true});
  try {
    const row=db.prepare('SELECT body FROM threads WHERE id=?').get(threadId);
    return JSON.parse(row.body).runs.find(run=>run.id===runId).steps[0];
  } finally {db.close();}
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
  const switchTo=async(threadId,runId=threadId)=>{
    const row='thread-'+threadId;
    if(comparisonRuns.includes(threadId)) {
      await click('project-search-toggle');
      await present('project-search');
      await type('project-search',comparisonTitle);
    }
    await present(row);
    await click(row);
    await present('run-'+runId);
  };
  const findRun=(threadId,runId)=>dom((threadId,runId)=>window.agentDeck.threadDetail({threadId})
    .then(({thread})=>thread.runs.find(run=>run.id===runId)),threadId,runId);
  const attemptLabels=async(id,expected)=>{
    const rows=await wait('尝试记录已更新 '+id,async()=>{
      const labels=await dom((id,label)=>[...document.querySelectorAll('[data-testid="'+id+'"] > ol > li')]
        .map(row=>[...row.children].some(child=>child.classList.contains('ui-bdgc') && child.textContent===label)),id,fallbackLabel);
      return labels.length===expected.length && labels;
    });
    assert.deepEqual(rows,expected,id);
  };
  if(reopened) {
    for(const [threadId,runId,stepId,labels] of [
      [conflictThread,conflictRun,conflictStep,[false,true,false]],
      [ordinaryRun,ordinaryRun,ordinaryStep,[false,false]],
      [conversationRun,conversationRun,conversationRun+'-step',[false,true]],
      [detailRun,detailRun,detailRun+'-step',[false,true]],
    ]) {
      await switchTo(threadId,runId);
      await attemptLabels('attempt-history-'+stepId,labels);
      const [step]=(await findRun(threadId,runId)).steps;
      assert.deepEqual([...(step.attemptHistory || []),step].map(item=>item.projectConflictFallback),
        labels.map(hasSource=>hasSource?fallbackReceipt:undefined));
    }
    console.log('PASS 重开工作台后，项目备用接续来源仍对应原步骤的正确尝试，普通换模型重试保持无标记。');
    return;
  }

  const input='history-search-input',kind='history-search-kind',result='history-search-result-0',match='history-search-match';
  const projectFilter='history-search-project',count='history-search-count';
  const waitForPage=range=>wait('第 '+range+' 个结果',async()=>String(await read(count)).includes(range));
  const selectedResult=()=>dom(()=>document.querySelector('.history-search-row.current')?.dataset.threadId);
  async function expectRestoredResult(index,threadId) {
    await waitForPage('31–37');
    assert.equal(await read(input,'value'),'分页资料');
    assert.equal(await read(projectFilter,'value'),project);
    assert.equal(await read(kind,'value'),'title');
    assert.equal(await dom((input,index,threadId)=>{
      const row=document.querySelector('.history-search-row.current'),list=row?.parentElement;
      if(row?.dataset.threadId!==threadId || Number(row.dataset.resultIndex)!==index ||
        document.activeElement?.dataset.testid!==input)return false;
      const bounds=row.getBoundingClientRect(),viewport=list.getBoundingClientRect();
      return bounds.height>0 && bounds.top>=viewport.top-1 && bounds.bottom<=viewport.bottom+1;
    },input,index,threadId),true,'返回后选中指定结果、滚动到可见范围并保留输入焦点');
  }
  async function query(value,field='all') {
    await type(kind,field);await type(input,value);
    await wait(value,async()=>String(await read(result)).includes(value));
  }
  await present('nav-search');await shortcut();await present(input);
  hold='旧结果关键字';await type(input,hold);await wait('旧读取已扣留',()=>releaseSearch);
  await query(exact,'reply');releaseSearch();await wait('旧读取已返回',()=>returnedKey==='旧结果关键字');await delay(55);
  assert.ok(calls.some(call=>call.query===exact));assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-result-0"] mark').textContent),exact);
  assert.equal(await dom(id=>document.querySelector('[data-testid="'+id+'"] .history-result-origin').textContent,result),
    `第 1 轮 · ${path.basename(project)} · 开发工程师 · 第 2 次执行`);
  await click(result);await present(match);assert.equal(await read(match),exact);
  assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.step-response')?.dataset.testid),'reply-'+stepId);
  assert.equal(await read('collaboration-process-'+runId,'tagName'),undefined);
  assert.ok(await read('open-parallel-'+runId,'tagName'));
  await shortcut();await present(input);assert.equal(await read(input,'value'),exact);
  const {displayId,preserveFocus}=parseDisplayConfig();
  const checkDisplay=displayId!==null && preserveFocus;
  function paginationWindowEvidence(scenario='分页恢复') {
    const bounds=win.getBounds(),display=screen.getDisplayMatching(bounds),primary=screen.getPrimaryDisplay();
    assert.equal(display.id,displayId,`${scenario}窗口应在配置的${process.env.AGENTDECK_UI_TEST_PRIMARY==='1'?'主屏':'副屏'}`);
    if(process.env.AGENTDECK_UI_TEST_PRIMARY!=='1') assert.notEqual(display.id,primary.id,`${scenario}窗口应在主屏右侧`);
    assertTestDisplay(display,primary,{fullRight:false});
    assert.equal(win.isVisible(),true,`${scenario}期间窗口应可见`);
    assert.equal(win.isFocused(),false,`${scenario}期间窗口应保持未激活`);
    return `${displayLabel} ${display.id}（屏幕 x=${display.bounds.x}，主屏 x=${primary.bounds.x}），窗口 (${bounds.x},${bounds.y},${bounds.width},${bounds.height}) 可见且未激活`;
  }
  let windowEvidence='';
  try {
    if(checkDisplay) {
      win.showInactive();
      await wait('分页恢复窗口可见',()=>win.isVisible());
      paginationWindowEvidence();
    }
    const optionPaths=()=>dom(id=>[...document.querySelector('[data-testid="'+id+'"]').options].map(option=>option.value),projectFilter);
    const fixtureOptions=async()=> (await optionPaths()).filter(value=>filterThreads.some(([,path])=>path===value)).sort();
    const resultLabels=()=>dom(()=>Object.fromEntries([...document.querySelectorAll('.history-search-row')]
      .map(row=>[row.dataset.threadId,row.querySelector('.history-result-origin').textContent])));
    const expectProjectResults=async(selectedPath,rows)=>{
      const expected=rows.map(([id])=>id).sort();
      await wait('历史项目筛选返回 '+expected.join(', '),async()=>{
        const results=await dom(()=>[...document.querySelectorAll('.history-search-row')].map(row=>row.dataset.threadId).sort());
        return JSON.stringify(results)===JSON.stringify(expected);
      });
      assert.equal(await read(projectFilter,'value'),selectedPath);
      assert.equal(await read(input,'value'),projectFilterKeyword);
      assert.equal(await read(kind,'value'),'title');
    };
    const toggleFixturePin=async()=>{
      assert.equal(await dom(project=>{
        const group=[...document.querySelectorAll('[data-testid="project-group"]')].find(row=>row.dataset.project===project);
        const button=group?.querySelector('[data-testid="project-actions"]');
        button?.click();
        return Boolean(button);
      },project),true);
      await present('project-pin');
      await click('project-pin');
    };
    await query(projectFilterKeyword,'title');
    assert.deepEqual(await fixtureOptions(),[filterProject,filterProjectOther].sort());
    await expectProjectResults('',filterThreads);
    assert.deepEqual(await resultLabels(),{
      'filter-path-first':projectLabels[0],'filter-path-variant':projectLabels[0],'filter-path-other':projectLabels[1],
    });
    await type(projectFilter,filterProject);
    await expectProjectResults(filterProject,filterThreads.slice(0,2));
    // Pinning refreshes the mounted search page's workspace state.
    swapFilterThreads=true;
    try {
      await toggleFixturePin();
      await wait('刷新后选项采用另一种路径写法',async()=> (await optionPaths()).includes(filterProjectVariant));
      assert.deepEqual(await fixtureOptions(),[filterProjectVariant,filterProjectOther].sort());
      await expectProjectResults(filterProjectVariant,filterThreads.slice(0,2));
      await type(projectFilter,filterProjectOther);
      await expectProjectResults(filterProjectOther,filterThreads.slice(2));
      await click(result);
      await present(match);
      assert.equal(await dom(id=>document.querySelector('[data-testid="'+id+'"]').dataset.threadId,match),'filter-path-other');
      await shortcut();await expectProjectResults(filterProjectOther,filterThreads.slice(2));
      assert.equal(await selectedResult(),'filter-path-other');
      await type(projectFilter,'');
      await expectProjectResults('',filterThreads);
    } finally {
      swapFilterThreads=false;
      await toggleFixturePin();
    }
    await wait('恢复交换前的项目选项',async()=> (await optionPaths()).includes(filterProject));
    const filterWindowEvidence=checkDisplay?' · '+paginationWindowEvidence():'';
    console.log('PASS 历史搜索刷新后，同目录路径只占一个项目选项并保持选中；切换同名项目和全部项目时保留关键词与对话标题范围。'+filterWindowEvidence);

    await query(projectLabelKeyword,'title');
    await waitForPage('1–30');
    const firstPageLabels=await resultLabels();
    assert.equal(firstPageLabels['project-label-page-0'],projectLabels[0]);
    assert.deepEqual(Object.values(firstPageLabels).slice(1),Array(29).fill(path.basename(project)));
    await click('history-search-next');await waitForPage('31–31');
    assert.deepEqual(await resultLabels(),{'project-label-page-30':projectLabels[1]});
    await click('history-search-prev');await waitForPage('1–30');
    assert.deepEqual(await resultLabels(),firstPageLabels);
    console.log('PASS 同名历史项目的行内来源跨页一致，等价路径使用同一标签，唯一项目保留简称；筛选后打开原记录并恢复选中。'+filterWindowEvidence);

    await type(projectFilter,project);
    await query('分页资料','title');await present('history-search-next');
    await key(input,'PageDown');await waitForPage('31–37');
    await key(input,'ArrowDown');await key(input,'ArrowDown');
    const openedThread='item-32';
    assert.equal(await selectedResult(),openedThread);
    const expectOpened=async()=>{
      await present(match);
      assert.equal(await dom(id=>document.querySelector('[data-testid="'+id+'"]').dataset.threadId,match),openedThread);
    };
    await key(input,'Enter');await expectOpened();
    await shortcut();await expectRestoredResult(2,openedThread);
    await key(input,'Enter');await expectOpened();

    await click('nav-search');await expectRestoredResult(2,openedThread);
    await click('history-search-result-2');await expectOpened();
    paginationChange='reorder';
    await click('nav-search');await expectRestoredResult(6,openedThread);
    await click('history-search-result-6');await expectOpened();
    paginationChange='move-off-page';
    await click('nav-search');await expectRestoredResult(0,'item-30');
    paginationChange='';

    await key(input,'PageUp');await waitForPage('1–30');assert.equal(await selectedResult(),'item-0');
    await key(input,'PageDown');await waitForPage('31–37');assert.equal(await selectedResult(),'item-30');
    await type(kind,'all');await waitForPage('1–30');assert.equal(await selectedResult(),'item-0');
    await type(kind,'title');await waitForPage('1–30');
    await key(input,'PageDown');await waitForPage('31–37');
    await type(projectFilter,'');await waitForPage('1–30');assert.equal(await selectedResult(),'item-0');

    const editedNote='page-note-61',revisedKeyword='编辑后的唯一补充要求';
    const noteId=(selector)=>dom(selector=>document.querySelector(selector)?.dataset.recordId,selector);
    const openedNote=async id=>{
      await present(match);
      assert.equal(await noteId('[data-testid="history-search-match"]'),id);
    };
    const editNote=async text=>{
      assert.equal(await dom(id=>{
        const button=document.querySelector('[data-testid="supplement-'+id+'"] .supplement-actions button');
        if(!button || button.disabled)return false;
        button.click();
        return true;
      },editedNote),true,'补充要求可编辑');
      const editor='edit-supplement-'+editedNote;
      await present(editor);
      await type(editor,text);
      assert.equal(await dom(id=>{
        const submit=document.querySelector('[data-testid="'+id+'"]').form.querySelector('button[type="submit"]');
        if(submit.disabled)return false;
        submit.click();
        return true;
      },editor),true,'保存修改后的补充要求');
      await wait('补充要求保存完成',async()=>!(await read(editor,'tagName')));
    };
    await type(projectFilter,project);
    await query(supplementSearch,'prompt');
    await waitForPage('1–30');
    const prev='history-search-prev',next='history-search-next';
    const focus=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').focus(),id);
    const expectFocus=async id=>assert.equal(await dom(()=>document.activeElement?.dataset.testid),id);
    const press=async(key,code,windowsVirtualKeyCode,text)=>{
      const params={key,code,windowsVirtualKeyCode};
      await web.debugger.sendCommand('Input.dispatchKeyEvent',{...params,type:'keyDown',text});
      await web.debugger.sendCommand('Input.dispatchKeyEvent',{...params,type:'keyUp'});
    };
    web.debugger.attach('1.3');
    try {
      await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
      await focus('history-search-result-29');
      await press('Tab','Tab',9);
      await expectFocus(next);
      await press('Enter','Enter',13,'\r');await waitForPage('31–60');
      await expectFocus(next);
      await press('Enter','Enter',13,'\r');await waitForPage('61–61');
      assert.equal(await read(next,'disabled'),true);
      await expectFocus(prev);
      await press(' ','Space',32,' ');await waitForPage('31–60');
      await expectFocus(prev);
      await press(' ','Space',32,' ');await waitForPage('1–30');
      assert.equal(await read(prev,'disabled'),true);
      await expectFocus(next);

      hold=supplementSearch;releaseSearch=null;
      await press('Enter','Enter',13,'\r');
      await present('history-search-loading');
      await wait('分页结果已扣留',()=>releaseSearch);
      await focus(projectFilter);
      releaseSearch();releaseSearch=null;
      await waitForPage('31–60');
      await expectFocus(projectFilter);

      await focus(input);
      await press('PageUp','PageUp',33);await waitForPage('1–30');
      await expectFocus(input);
      await press('PageDown','PageDown',34);await waitForPage('31–60');
      await expectFocus(input);
      await press('PageDown','PageDown',34);await waitForPage('61–61');
      await expectFocus(input);
      assert.equal(await read(input,'value'),supplementSearch);
      assert.equal(await read(projectFilter,'value'),project);
      assert.equal(await read(kind,'value'),'prompt');
      if(checkDisplay)paginationWindowEvidence();
    } finally {
      hold='';
      releaseSearch?.();
      releaseSearch=null;
      web.debugger.detach();
    }
    console.log('PASS 61 条历史结果可用 Tab、Enter 和空格连续翻页，首末页切换焦点，输入框翻页及加载期间切换筛选框保留焦点。');
    assert.equal(await read(count),'共 61 个匹配 · 第 61–61 个');
    await key(input,'Enter');await openedNote(editedNote);
    await editNote(revisedKeyword);
    await shortcut();await waitForPage('31–60');
    assert.equal(await read(count),'共 60 个匹配 · 第 31–60 个');
    assert.equal(await read(input,'value'),supplementSearch);
    assert.equal(await read(projectFilter,'value'),project);
    assert.equal(await read(kind,'value'),'prompt');
    assert.equal(await read('history-search-next','disabled'),true);

    await key(input,'ArrowDown');
    await key(input,'Enter');await openedNote('page-note-32');
    await shortcut();await waitForPage('31–60');
    assert.equal(await noteId('.history-search-row.current'),'page-note-32');
    await key(input,'Enter');await openedNote('page-note-32');

    await shortcut();await present(input);
    await query(revisedKeyword,'prompt');
    await key(input,'Enter');await openedNote(editedNote);
    await editNote('移除唯一查询词后的补充要求');
    await shortcut();await present('history-search-empty');
    assert.equal(await read('history-search-empty'),'没有匹配的历史记录。');
    await query(supplementSearch,'prompt');
    await waitForPage('1–30');
    assert.equal(await read(count),'共 60 个匹配 · 第 1–30 个');
    console.log('PASS 编辑补充要求后，越界页回到末页并保留筛选，有效页恢复原选中项，零匹配后新词从首页开始。');

    await type(projectFilter,'');
    await query('分页资料','title');
    await waitForPage('1–30');
    if(checkDisplay) windowEvidence=paginationWindowEvidence();
  } finally {
    paginationChange='';
    if(checkDisplay) win.hide();
  }
  if(windowEvidence) console.log('PASS · 历史搜索恢复专项：'+windowEvidence+'。');
  console.log('PASS 键盘和鼠标返回历史搜索时恢复原结果，结果重排后仍可见，移出本页后回退首条。');

  const compose=(phase,value=null,data='')=>dom((id,phase,value,data)=>{
    const el=document.querySelector('[data-testid="'+id+'"]');
    if(value!==null)Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
    el.dispatchEvent(new CompositionEvent('composition'+phase,{bubbles:true,data}));
    if(value!==null)el.dispatchEvent(new InputEvent('input',{
      bubbles:true,data,inputType:phase==='end'?'insertText':'insertCompositionText',isComposing:phase!=='end',
    }));
  },input,phase,value,data);
  const committed='分页资料 31';
  await shortcut();await present(input);
  await type(projectFilter,project);
  await wait('项目过滤已应用',async()=>calls.at(-1)?.project===project && String(await read(count)).includes('1–30'));
  await key(input,'PageDown');
  await wait('组合前已打开第二页',async()=>String(await read(count)).includes('31–37'));
  const previousResult=await read(result);
  const beforeComposition=calls.length;
  await compose('start');
  await compose('update','分页资料 s','s');
  await compose('update','分页资料 sanshiyi','sanshiyi');
  await wait('输入法草稿仍在输入框',async()=>await read(input,'value')==='分页资料 sanshiyi');
  assert.equal(await key(input,'Enter'),true);
  assert.equal(await key(input,'PageUp'),true);
  await delay(200);
  assert.deepEqual(calls.slice(beforeComposition),[]);
  assert.equal(await read(result),previousResult);
  assert.match(await read(count),/31–37/);

  await compose('end','分页资料');
  await delay(200);
  assert.equal(await read(input,'value'),'分页资料');
  assert.deepEqual(calls.slice(beforeComposition),[]);
  assert.match(await read(count),/31–37/);

  await compose('start');
  await compose('update','分页资料 sanshiyi','sanshiyi');
  await delay(200);
  assert.deepEqual(calls.slice(beforeComposition),[]);
  await compose('end',committed,'31');
  await wait('已上屏完整关键词命中唯一结果',async()=>String(await read(count)).includes('共 1 个匹配') &&
    await dom(id=>document.querySelector('[data-testid="'+id+'"] mark')?.textContent,result)===committed);
  await delay(200);
  assert.equal(await read(input,'value'),committed);
  assert.deepEqual(calls.slice(beforeComposition),[{query:committed,kind:'title',project,offset:0,limit:30,includeArchived:true}]);

  await compose('start');
  await compose('update',committed+' cao','cao');
  await click('nav-roles');
  await shortcut();await present(input);
  assert.equal(await read(input,'value'),committed);
  assert.equal(await read(projectFilter,'value'),project);
  assert.equal(await read(kind,'value'),'title');
  assert.equal(await dom(id=>document.activeElement?.dataset.testid===id,input),true);
  await wait('返回后只恢复上次已提交的查询',async()=>String(await read(count)).includes('共 1 个匹配'));
  assert.deepEqual(calls.slice(beforeComposition+1),[{query:committed,kind:'title',project,offset:0,limit:30,includeArchived:true}]);
  await type(projectFilter,'');
  console.log('PASS 中文输入法组合和取消期间无多余查询，上屏后完整词只查询一次，离开后恢复原查询和筛选。');

  await shortcut();await present(input);failNext=true;await type(input,'错误重试随访');await present('history-search-retry');
  await click('history-search-retry');await present('history-search-empty');
  hold='旧结果关键字';releaseSearch=null;returnedKey='';await type(kind,'reply');await type(input,hold);await wait('离开时请求尚未返回',()=>releaseSearch);
  await click('nav-roles');releaseSearch();await wait('离开后的请求已返回',()=>returnedKey==='旧结果关键字');
  assert.equal(await read('history-search-page','tagName'),undefined);await shortcut();await present(input);
  await query('复查旧尝试','reply');await click(result);await present(match);assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').dataset.attempt),'1');

  const pathResults=()=>dom(()=>Array.from(document.querySelectorAll('[data-result-index]'),row=>({
    id:row.dataset.testid,thread:row.dataset.threadId,field:row.dataset.field,marked:row.querySelector('mark')?.textContent,
  })));
  const fileMatches=pathHistory.map(([thread,marked])=>({thread,field:'file',marked}));
  async function openFilePathHit(row) {
    await click(row.id);await present(match);
    assert.deepEqual(await dom(id=>{
      const mark=document.querySelector('[data-testid="'+id+'"]');
      return [mark.dataset.threadId,mark.dataset.runId,mark.dataset.stepId,mark.textContent,Boolean(mark.closest('.artifact'))];
    },match),[row.thread,row.thread+'-run',row.thread+'-step',row.marked,true]);
  }
  for(const [term,index] of [[gitFilePath,1],[windowsFilePath,0],[gitFilePath+':42',1],[windowsFilePath+':42:7',1]]) {
    await shortcut();await present(input);await type(kind,'file');await type(input,term);
    await present('history-search-count');
    const rows=await pathResults();
    assert.deepEqual(rows.map(({thread,field,marked})=>({thread,field,marked})),fileMatches);
    await openFilePathHit(rows[index]);
  }
  await shortcut();await present(input);await type(kind,'all');
  const gitThreadId=pathHistory[0][0];
  const gitMatch=(field,marked)=>({thread:gitThreadId,field,marked});
  for(const [term,expected] of [[windowsFilePath,fileMatches],
    [gitFilePath,[gitMatch('reply',gitFilePath),fileMatches[0],gitMatch('verification',gitFilePath),gitMatch('verification',gitFilePath),fileMatches[1]]],
    [buildLocation,[fileMatches[0],gitMatch('verification',buildLocation),fileMatches[1]]]]) {
    await type(input,term);await present('history-search-count');
    assert.deepEqual((await pathResults()).map(({thread,field,marked})=>({thread,field,marked})),expected);
  }
  await openFilePathHit((await pathResults())[0]);
  await shortcut();await present(input);await present(count);
  await click((await pathResults()).find(row=>row.field==='verification').id);await present(match);
  assert.equal(await read(match),buildLocation);
  assert.deepEqual(await dom(id=>{
    const mark=document.querySelector('[data-testid="'+id+'"]');
    return [mark.dataset.runId,mark.dataset.recordId,mark.closest('.verify-log')?.dataset.testid];
  },match),[gitThreadId+'-run',buildLocationReceipt,'verification-log-'+buildLocationReceipt]);
  console.log('PASS 两种斜杠写法均可定位原步骤并高亮路径原文，全部字段中的职位答复保留字面匹配。');
  console.log('PASS 文件路径带行号或行列号时仍打开同一原步骤并高亮原路径，全部字段精确定位第 42 行验证日志并排除第 43 行。');

  async function openConflictSearchHit({term,runId,scope,attempt,total,conflict}) {
    await shortcut();await present(input);await query(term,'file');
    assert.match(await read(count),new RegExp('共 '+total+' 个匹配'));
    const row=await dom(({runId,scope,attempt})=>Array.from(document.querySelectorAll('[data-result-index]')).find(element=>
      element.dataset.runId===runId && element.dataset.scope===scope && element.dataset.attempt===attempt)?.dataset.testid,
    {runId,scope,attempt});
    assert.ok(row,`${runId} ${scope} ${attempt}`);
    assert.equal(await dom(id=>document.querySelector('[data-testid="'+id+'"] .history-result-top small').textContent,row),
      conflict?'写入冲突':'文件路径');
    await click(row);await present(match);
    assert.equal(await read(match),term);
    assert.deepEqual(await dom(()=>{
      const matches=document.querySelectorAll('[data-testid="history-search-match"]'),mark=matches[0];
      const details=mark.closest('.unverified-file-changes');
      return [matches.length,mark.dataset.runId,mark.dataset.scope,mark.dataset.attempt,details?.open ?? false,
        Boolean(mark.closest('.artifact')),mark.closest('.attempt-history')?.open ?? false];
    }),[1,runId,scope,attempt,conflict,!conflict,scope==='attempt']);
  }
  await openConflictSearchHit({term:archivedConflictPath,runId:'write-conflict-326',scope:'attempt',attempt:'1',total:2,conflict:true});
  await openConflictSearchHit({term:archivedConflictPath,runId:'write-conflict-326',scope:'step',attempt:'2',total:2,conflict:false});
  await openConflictSearchHit({term:overlappingConflictPath,runId:'write-conflict-332',scope:'step',attempt:'1',total:1,conflict:false});
  await openConflictSearchHit({term:currentConflictPath,runId:'write-conflict-live',scope:'step',attempt:'1',total:1,conflict:true});
  await openConflictSearchHit({term:modifiedBesideConflict,runId:'write-conflict-live',scope:'step',attempt:'1',total:1,conflict:false});
  await shortcut();await present(input);
  for(const term of [...invalidConflictPaths,'desktop/core/task-board.cjs','desktop/tests/reported-only.cjs',
    'desktop/tests/unknown-only.cjs','desktop/tests/prompt-guess-only.cjs','private-recovery-path','write-conflict-private-session']) {
    await type(kind,term==='desktop/tests/prompt-guess-only.cjs'?'file':'all');
    await type(input,term);await present('history-search-empty');
  }
  console.log('PASS 第 326 轮重放分别定位第 1 次写入冲突和第 2 次真实修改；第 332 轮重放保留同次正常文件结果；当前冲突在原详情高亮并排除无效路径。');

  for(const [term,field,scope] of [['合并版本末尾','diff','parallel-review'],['职位版本末尾','diff','parallel-branch'],['并行项目日志末尾','verification','parallel-check']]) {
    await shortcut();await present(input);await query(term,field);await click(result);await present(match);
    assert.equal(await read(match),term);assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-match"]').dataset.scope),scope);
  }
  {
    const scriptId='npm:test:review',runIds=['script-search-first','script-search-second'];
    const rounds=['第 1 轮','第 2 轮'];
    let scriptWindowEvidence='',visibleScriptHits=0;
    const rows=()=>dom(()=>[...document.querySelectorAll('[data-result-index]')]
      .map(row=>({button:row.dataset.testid,run:row.dataset.runId,origin:row.querySelector('.history-result-origin').textContent,
        selected:row.classList.contains('current')})));
    async function openTestHit(round,verificationRun,term,fieldTestId) {
      const record=verificationRun+'-receipt';
      const origin=`${round} · ${path.basename(project)}`;
      const row=(await rows()).find(row=>row.origin===origin);
      assert.ok(row,origin);
      const checkWindow=checkDisplay && term===scriptId;
      if(checkWindow) paginationWindowEvidence('脚本标识搜索');
      await click(row.button);await present(match);
      assert.equal(await read('verification-run','value'),verificationRun);
      assert.deepEqual(await dom(()=>{
        const marks=document.querySelectorAll('[data-testid="history-search-match"]'),mark=marks[0];
        return [marks.length,mark.dataset.runId,mark.dataset.recordId,mark.textContent,mark.closest('code')?.dataset.testid];
      }),[1,verificationRun,record,term,fieldTestId]);
      if(checkWindow) {
        scriptWindowEvidence=paginationWindowEvidence('脚本标识搜索');
        visibleScriptHits++;
      }
      await shortcut();await present(input);await present(count);
      assert.equal((await rows()).find(row=>row.selected)?.origin,origin);
    }
    const restoreHiddenWindow=checkDisplay && !win.isVisible();
    try {
      if(restoreHiddenWindow) {
        win.showInactive();
        await wait('脚本标识搜索窗口可见',()=>win.isVisible());
      }
      await shortcut();await present(input);
      await type(projectFilter,'');
      await query(scriptId);
      assert.match(await read(count),/共 3 个匹配/);
      await type(projectFilter,project);
      for(const field of ['all','verification']) {
        for(const [i,verificationRun] of runIds.entries()) {
          await query(scriptId,field);
          await waitForPage('1–2');
          assert.deepEqual((await rows()).map(row=>row.origin),rounds.map(round=>`${round} · ${path.basename(project)}`));
          await openTestHit(rounds[i],verificationRun,scriptId,'verification-script-id-'+verificationRun+'-receipt');
        }
      }
    } finally {
      if(restoreHiddenWindow) {
        win.hide();
        await wait('脚本标识搜索窗口恢复隐藏',()=>!win.isVisible());
      }
    }
    if(checkDisplay) {
      assert.equal(visibleScriptHits,4);
      console.log('PASS · 脚本标识搜索专项：全部字段和验证记录各打开两轮，四次均在'+scriptWindowEvidence+'。');
    }
    await query('npm run test:review','verification');
    assert.deepEqual((await rows()).map(row=>row.run),runIds);
    const secondReceipt=runIds[1]+'-receipt';
    await query(secondReceipt,'verification');
    assert.match(await read(count),/共 1 个匹配/);
    await openTestHit(rounds[1],runIds[1],secondReceipt,'verification-receipt-id-'+secondReceipt);
    for(const field of ['error','all']) {
      for(const [term,id,status,sourceClass] of [
        ['关闭前未接回',secondReceipt,'通过','verify-note'],
        ['与测试失败原因完全一致',duplicateReasonReceipt,'失败','inline-error'],
      ]) {
        await query(term,field);
        assert.match(await read(count),/共 1 个匹配/);
        assert.deepEqual((await rows()).map(row=>[row.run,row.origin]),[[runIds[1],`${rounds[1]} · ${path.basename(project)}`]]);
        await click(result);await present(match);
        assert.equal(await read('verification-run','value'),runIds[1]);
        assert.equal(await read('verification-details-'+id,'ariaExpanded'),'true');
        assert.equal(await read('verification-status-'+id),status);
        assert.equal(await read('verification-review-status-'+id),'未接回原审查');
        assert.deepEqual(await dom(()=>[...document.querySelectorAll('[data-testid="history-search-match"]')]
          .map(mark=>[mark.dataset.recordId,mark.textContent,mark.closest('p')?.className])),[[id,term,sourceClass]]);
        await shortcut();await present(input);
      }
    }
    console.log('PASS 接续原因按错误原因和全部字段搜索，直达第 2 轮回执并高亮原文；重复原因保留原测试错误定位。');
    await query('脚本搜索回执','title');
    assert.deepEqual((await rows()).map(row=>row.origin),[path.basename(project)]);
    await type(projectFilter,'');
    console.log('PASS 脚本搜索显示原对话轮次，按可见轮次打开后高亮对应回执并恢复选中，单搜第二条回执仍显示第 2 轮，标题命中仅显示项目。');
  }
  changeAttempt=true;await shortcut();await present(input);await query(exact,'reply');await click(result);
  await wait('旧执行拒绝定位',()=>dom(()=>document.querySelector('.notice')?.textContent.includes('请重新搜索')));assert.equal(await read(match,'tagName'),undefined);
  changeAttempt=false;replacePath=true;await shortcut();await present(input);await query('docs/source','file');await click(result);
  await wait('原文邻近内容已变',()=>dom(()=>document.querySelector('.notice')?.textContent.includes('请重新搜索')));assert.equal(await read(match,'tagName'),undefined);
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
      if(tab==='verification') assert.equal(await read('task-board-reason-'+runId,'tagName'),undefined);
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
      // Archived tests without a workbench identity and exit code cannot
      // substantiate a pass. Browser records have no process exit code.
      const attention=await read('run-attention-'+legacyRun);
      if(other==='项目测试') {
        assert.match(attention,/项目测试待核实/);
        assert.doesNotMatch(attention,/项目测试通过/);
      } else assert.match(attention,/浏览器验证通过/);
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

    await click('nav-board');await present('task-board-row-team-rejected');
    await click('task-board-preview-team-rejected');
    assert.equal(await read('task-board-detail-team-rejected'),'职位审查待复核 · 审查退回');
    assert.equal(await read('task-board-reason-team-rejected'),'候选包早于权限修复。 请按通过复审的权限源码重新构建。');
    assert.equal(await dom(()=>document.querySelector('[data-testid="task-board-row-team-rejected"]').dataset.stepId),'rejected-review');
    assert.equal(await read('task-board-detail-team-failed'),'职位审查待复核');
    await click('task-board-preview-team-failed');
    assert.equal(await read('task-board-reason-team-failed','tagName'),undefined);
    assert.equal(await read('task-board-detail-board-late'),'开发工程师 · 任务中断');
    await click('task-board-preview-board-late');
    assert.equal(await read('task-board-reason-board-late'),'未记录具体原因');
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
    const cliRow='task-board-row-board-cli-failed',otherFailure='task-board-row-board-other-failed';
    const projectKey=project.toLowerCase(),otherKey=secondProject.toLowerCase();
    const otherCompletedRuns=['board-other-run','script-search-third'];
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
      assert.equal(await read(boardProject,'value'),'');
      await present(cliRow);await present(otherFailure);
      const previewRun=()=>dom(()=>document.querySelector('[data-testid="task-board-preview"]')?.dataset.runId);
      const firstBoardRun=()=>dom(()=>document.querySelector('.task-board-queue .task-board-row')?.dataset.runId);
      async function switchWithPendingBoardRead(view,switchView,afterRead,omittedRun) {
        const gate={view,omittedRun,started:false,...Promise.withResolvers()};
        boardReadGate=gate;
        try {
          await switchView();
          await wait('等待目标看板发出新列表请求',()=>gate.started);
          assert.equal(await read('task-board','ariaBusy'),'true');
          for(const id of ['task-board-workspace','task-board-preview','task-board-open-task','task-board-open-receipt']) {
            assert.equal(await read(id,'tagName'),undefined,'等待新列表时不显示 '+id);
          }
          gate.resolve();
          await afterRead();
        } finally {
          gate.resolve();
          boardReadGate=undefined;
        }
      }
      await click('task-board-preview-board-late');
      assert.equal(await previewRun(),'board-late');
      const allCount=await read(all);
      await click(action);await present(failed);
      const actionCount=await read(action);
      assert.equal(await read(late,'tagName'),undefined);
      assert.equal(await previewRun(),await firstBoardRun());
      await click('task-board-preview-board-other-failed');
      assert.equal(await previewRun(),'board-other-failed');
      await type(boardProject,projectKey);
      assert.equal(await read(otherFailure,'tagName'),undefined);
      assert.equal(await previewRun(),await firstBoardRun());
      const projectActionCount=await read(action);
      const cliReason='task-board-reason-board-cli-failed';
      await click('task-board-preview-board-cli-failed');
      assert.equal(await read(cliReason),adapterExit);
      assert.equal(await read(cliReason,'title'),adapterExit);
      await click(cliRow);await present('run-board-cli-failed');await present('step-model-board-cli-step');
      assert.equal(await read('step-board-cli-step','ariaExpanded'),'true');
      assert.equal(await dom(()=>document.querySelector('[data-testid="step-model-board-cli-step"]')
        .closest('.timeline-detail').querySelector('.inline-error').textContent),adapterError);
      await click('nav-board');await present(cliRow);
      assert.equal(await read(boardProject,'value'),projectKey);
      assert.equal(await read(action,'ariaPressed'),'true');
      assert.equal(await read(action),projectActionCount);
      assert.equal(await read(late,'tagName'),undefined);
      assert.equal(await read(otherFailure,'tagName'),undefined);
      assert.equal(await previewRun(),'board-cli-failed');
      const queuePosition=()=>dom(id=>{
        const queue=document.querySelector('.task-board-queue');
        const row=document.querySelector('[data-testid="'+id+'"]');
        if(!queue || !row) return null;
        const viewport=queue.getBoundingClientRect(),item=row.getBoundingClientRect();
        return {scrollTop:queue.scrollTop,visible:item.top>=viewport.top-1 && item.bottom<=viewport.bottom+1};
      },cliRow);
      const longBoard={runId:'board-cli-failed',reads:0};
      const setOtherPinned=pinned=>dom((folder,pinned)=>window.agentDeck.pinProject({project:folder,pinned}),secondProject,pinned);
      const originallyPinned=await dom(folder=>[...document.querySelectorAll('[data-testid="project-group"]')]
        .some(group=>group.dataset.project===folder && group.dataset.pinned==='true'),secondProject);
      let changedPin=false;
      longCurrentBoard=longBoard;
      try {
        await click('nav-settings');
        await present('settings-back');
        await switchWithPendingBoardRead('current',()=>click('settings-back'),async()=>{
          await present('task-board-row-board-scroll-fixture-27');
          await wait('从设置返回时长列表定位到原任务',async()=>{
            const position=await queuePosition();
            return position?.visible && position.scrollTop>0 && await previewRun()==='board-cli-failed';
          });
        });
        await click('task-board-open-task');
        await present('run-board-cli-failed');
        await switchWithPendingBoardRead('current',()=>click('nav-board'),async()=>{
          await wait('打开任务再返回时长列表定位到原卡片',async()=>{
            const position=await queuePosition();
            return position?.visible && position.scrollTop>0 && await previewRun()==='board-cli-failed';
          });
        });
        await dom(()=>{document.querySelector('.task-board-queue').scrollTo({top:0,behavior:'instant'});});
        const beforeRefresh=await queuePosition();
        // Fractional scroll coordinates can differ at the top on a scaled display.
        const scrollTolerance=1;
        assert.ok(beforeRefresh && Math.abs(beforeRefresh.scrollTop)<=scrollTolerance,
          '手动滚动后队列应位于顶部：'+JSON.stringify(beforeRefresh));
        assert.equal(beforeRefresh.visible,false,'刷新前原任务卡片应在队列可见区域之外');
        const reads=longBoard.reads;
        await setOtherPinned(!originallyPinned);
        changedPin=true;
        await wait('后台读取的新列表已渲染',async()=>{
          const readNumber=longBoard.reads;
          return readNumber>reads && String(await read('task-board-row-board-scroll-fixture-0'))
            .includes(`长列表隔离任务 1 · 第 ${readNumber} 次读取`);
        });
        await dom(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
        const afterRefresh=await queuePosition();
        assert.ok(afterRefresh && Math.abs(afterRefresh.scrollTop-beforeRefresh.scrollTop)<=scrollTolerance,
          '后台刷新应保留手动滚动位置：'+JSON.stringify({beforeRefresh,afterRefresh}));
        assert.equal(afterRefresh.visible,false,'后台刷新不应把原任务卡片滚入可见区域');
        assert.equal(await previewRun(),'board-cli-failed');
      } finally {
        longCurrentBoard=null;
        if(changedPin) await setOtherPinned(originallyPinned);
      }
      await wait('还原没有隔离数据的正常看板',async()=>!await read('task-board-row-board-scroll-fixture-27','tagName'));
      console.log('PASS · 长任务队列从设置与任务返回后恢复选中项位置，后台刷新保留手动滚动。');
      await type(boardProject,'');await present(otherFailure);
      assert.equal(await previewRun(),'board-other-failed');
      await type(boardProject,projectKey);await present(cliRow);
      assert.equal(await previewRun(),'board-cli-failed');
      await click(recent);await present(early);await present(other);
      const runs=await boardRows();
      assert.ok(runs.indexOf('board-other-run')<runs.indexOf('board-early'));
      for(const id of ['board-late','team-failed','team-cancelled','team-visual','team-legacy-test']) assert.ok(!runs.includes(id));
      await click('task-board-preview-board-early');
      assert.equal(await previewRun(),'board-early');
      await switchWithPendingBoardRead('current',()=>click(back),async()=>{
        await present(cliRow);
        assert.equal(await previewRun(),'board-cli-failed');
      });
      await switchWithPendingBoardRead('completed',()=>click(recent),async()=>{
        await present(early);
        assert.equal(await previewRun(),'board-early');
      });
      await click('nav-settings');
      await present('settings-back');
      await switchWithPendingBoardRead('completed',()=>click('settings-back'),async()=>{
        await present(early);
        assert.equal(await previewRun(),'board-early');
      });
      await type(boardProject,otherKey);
      await wait('只返回另一项目的已完成轮次',async()=>JSON.stringify(await boardRows())===JSON.stringify(otherCompletedRuns));
      await click(back);await present(failed);
      assert.equal(await read(action,'ariaPressed'),'true');
      assert.equal(await read(action),projectActionCount);
      assert.equal(await read(boardProject,'value'),projectKey);
      assert.equal(await read(otherFailure,'tagName'),undefined);
      assert.equal(await previewRun(),'board-cli-failed');
      await click(recent);await present(other);
      assert.equal(await read(boardProject,'value'),otherKey);
      await type(boardProject,'');await present(early);
      assert.equal(await previewRun(),'board-early');
      await type(boardProject,otherKey);await present(other);
      await click(other);await present('reply-board-other-final');
      assert.equal(await dom(()=>document.querySelector('.breadcrumb')?.title),secondProject);
      assert.equal(await dom(()=>document.querySelector('[data-testid="thread-board-other"]')?.getAttribute('aria-current')),'page');
      await click('nav-board');await present(back);await present(other);
      assert.equal(await read(boardProject,'value'),otherKey);
      assert.deepEqual(await boardRows(),otherCompletedRuns);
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
      await click('task-board-preview-board-early');
      await click(back);await present(cliRow);
      await switchWithPendingBoardRead('completed',()=>click(recent),async()=>{
        await wait('新列表回退到首个有效预览',async()=>{
          const first=await firstBoardRun();
          return first && first!=='board-early' && await previewRun()===first;
        });
        assert.equal(await read(early,'tagName'),undefined);
        await click(back);
      },'board-early');
      await present(cliRow);await present(failed);await present(recent);
      assert.equal(await read(boardProject,'value'),projectKey);
      assert.equal(await read(action,'ariaPressed'),'true');
      assert.equal(await read(action),projectActionCount);
      assert.equal(await read(otherFailure,'tagName'),undefined);
      assert.equal(await read(late,'tagName'),undefined);
      await type(boardProject,'');await click(all);await present(late);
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
  for(const [entryRun,targetRun,recordId] of [
    ['git-no-receipt','git-no-receipt','git-preview-pass'],
    ['git-local','git-local','git-local-pass'],
    ['git-new-head',gitAppendedRepair,'git-repair-pass'],
    [gitAppendedRepair,gitAppendedRepair,'git-repair-pass'],
  ]) {
    if(entryRun!=='git-no-receipt') await click('open-git-'+entryRun);
    await present('git-delivery-evidence');
    if(targetRun===gitAppendedRepair) {
      assert.equal(await dom(()=>document.querySelector('.git-delivery-run select')?.value),entryRun);
    }
    assert.equal(await dom(()=>{
      const button=document.querySelector('[data-testid="git-delivery-evidence"] button');
      if(button?.textContent!=='查看验证记录') return false;
      button.click();
      return true;
    }),true,entryRun);
    await wait(entryRun+' 跳转并展开 '+recordId,async()=>await read('panel-tab-verification','ariaSelected')==='true' &&
      await read('verification-run','value')===targetRun &&
      await read('verification-details-'+recordId,'ariaExpanded')==='true');
  }
  console.log('PASS 提交预览和普通提交展开本轮回执，原任务和返工轮的追加提交均展开该返工轮的回执。');
  const readPRStatus=()=>dom(()=>document.querySelector('.git-delivery-pr > p')?.textContent);
  const restoreHiddenGitWindow=checkDisplay && !win.isVisible();
  try {
    if(restoreHiddenGitWindow) {
      win.showInactive();
      await wait('Git 交付回放窗口可见',()=>win.isVisible());
    }
    if(checkDisplay) paginationWindowEvidence('Git 交付回放');
    for(const [id,status] of [
      ['git-closed-draft','已关闭'],['git-open-pr','打开'],['git-merged-pr','已合并'],['git-open-draft','草稿'],
    ]) {
      await click('open-git-'+id);
      await wait(`PR #7 ${status}`,async()=>await readPRStatus()===`PR #7 ${status}`);
    }
    assert.equal(gitCalls.length,2,'打开已保存回执不应刷新 PR');
    finishGitRefresh=undefined;
    await click('git-delivery-pr-status');
    await wait('草稿 PR #7 正在刷新',()=>finishGitRefresh);
    assert.deepEqual(gitCalls.at(-1),{channel:'deck:gitDeliveryStatus',input:{threadId:gitThread,runId:'git-open-draft',remote:'origin'}});
    finishGitRefresh(closedPR7);
    await wait('刷新后的草稿 PR #7 显示已关闭',async()=>await readPRStatus()==='PR #7 已关闭' &&
      await read('open-git-git-open-draft')==='已关闭 PR #7 · 检查通过');
    const gitWindowEvidence=checkDisplay?' · '+paginationWindowEvidence('Git 交付回放'):'';
    console.log('PASS Windows 从最终交付打开已关闭草稿 PR #7，复核草稿、打开、已合并，并刷新同一草稿 PR 为已关闭'+gitWindowEvidence+'。');
  } finally {
    if(restoreHiddenGitWindow) win.hide();
  }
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

  const otherFailure='task-board-row-board-other-failed',boardProject='task-board-project',action='task-board-status-action';
  await click('nav-board');await present(otherFailure);
  await click('task-board-preview-board-other-failed');
  assert.equal(await read('task-board-reason-board-other-failed','title'),'本地工具 Pro / (预览)！ 异常退出（null）。');
  await type(boardProject,secondProject.toLowerCase());await click(action);
  assert.equal(await read('task-board-row-board-cli-failed','tagName'),undefined);
  await click(otherFailure);await present('step-model-board-other-step');
  assert.equal(await dom(project=>{
    const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(group=>group.dataset.project===project);
    const menu=group?.querySelector('[data-testid="project-actions"]');
    menu?.click();
    return Boolean(menu);
  },secondProject),true);
  await present('project-remove');await click('project-remove');await present('confirm-project-remove');await click('confirm-project-remove');
  await wait('工作台已移除筛选项目',()=>dom(key=>window.agentDeck.workspaceState()
    .then(state=>state.removedProjects.includes(key)),secondProject.toLowerCase()));
  await click('nav-board');await present('task-board-row-board-cli-failed');
  assert.equal(await read(boardProject,'value'),'');
  assert.equal(await read(action,'ariaPressed'),'true');
  assert.equal(await read(otherFailure,'tagName'),undefined);

  const selectFolder=dialog.showOpenDialog;
  try {
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[secondProject]});
    assert.equal(await dom(()=>window.agentDeck.selectProject()),secondProject);
  } finally {dialog.showOpenDialog=selectFolder;}
  await present(otherFailure);
  assert.equal(await read(boardProject,'value'),'');
  assert.equal(await read(action,'ariaPressed'),'true');
  await present('task-board-row-board-cli-failed');
  console.log('PASS 活动失败卡片往返、两组看板筛选、原任务步骤及适配器诊断、项目移除后回退与重选。');

  const fallbackButton='task-board-continue-project-fallback';
  const fallbackDisabled='task-board-continue-project-fallback-disabled';
  const openTaskButton='task-board-open-task';
  const conflictRow='task-board-row-write-conflict-live';
  await click('task-board-preview-board-cli-failed');
  assert.equal(await read(fallbackButton,'tagName'),undefined);
  await present(openTaskButton);
  await click('task-board-preview-team-rejected');
  assert.equal(await read(fallbackButton,'tagName'),undefined);

  await dom(project=>window.agentDeck.saveProjectTeam({
    project,
    team:{roleIds:['manager','developer','reviewer'],antigravityQuotaFallback:{provider:'codex',model:'gpt-5.3-codex',effort:'high'}},
  }),project);
  await click('task-board-preview-write-conflict-live');
  await wait('Codex 不可用时显示禁用的备用模型接续按钮',async()=>await read(fallbackButton,'disabled')===true);
  assert.match(await read(fallbackDisabled),/Codex CLI 当前不可用/);
  assert.equal(await read(openTaskButton,'disabled'),false);

  fakeCodexAvailable=true;
  await dom(()=>window.agentDeck.refreshTools());
  await click(otherFailure);
  await present('step-model-board-other-step');
  await click('nav-board');
  await present(conflictRow);
  await click('task-board-preview-write-conflict-live');
  await wait('跨项目聊天时仍使用行所属项目的可用备用模型',async()=>await read(fallbackButton,'disabled')===false);
  assert.equal(await read(fallbackDisabled,'tagName'),undefined);

  await click(openTaskButton);
  await present('reply-write-conflict-live-step');
  await click('nav-board');
  await present(conflictRow);
  await click('task-board-preview-write-conflict-live');
  await wait('返回看板后备用模型按钮仍可用',async()=>await read(fallbackButton,'disabled')===false);

  const assertOriginalConflict=async()=>{
    for(const step of [(await findRun(conflictThread,conflictRun)).steps[0],persistedStep(conflictThread,conflictRun)]) {
      assert.equal(step.id,conflictStep);
      assert.equal(step.state,'failed');
      assert.equal(step.attempt,1);
      assert.equal(step.provider,'antigravity');
      assert.equal(step.projectConflictFallback,undefined);
      assert.equal(step.attemptHistory?.length || 0,0);
    }
  };
  staleBoard=await dom(()=>window.agentDeck.taskBoard());
  await dom(project=>window.agentDeck.saveProjectTeam({
    project,
    team:{roleIds:['manager','developer','reviewer'],antigravityQuotaFallback:{provider:'codex',model:'gpt-5.4-codex',effort:'medium'}},
  }),project);
  await click(fallbackButton);
  await wait('旧预览点击被后端拒绝并提示设置已更新',()=>dom(()=>document.querySelector('[role="alert"]')?.textContent.includes('项目备用模型设置已更新')));
  assert.equal(conflictRetryInputs.length,1);
  assert.deepEqual(conflictRetryInputs[0],{
    threadId:'write-conflict-search',
    runId:'write-conflict-live',
    stepId:'write-conflict-live-step',
    expectedAttempt:1,
    modelOverride:{provider:'codex',model:'gpt-5.3-codex',effort:'high'},
    useProjectConflictFallback:true,
  });
  assert.equal(conflictRetryCalls.length,0);
  assert.equal(await read('task-board','tagName'),'SECTION');
  await assertOriginalConflict();

  await dom(()=>document.querySelector('[data-testid="dismiss-notice"]')?.click());
  await dom(project=>window.agentDeck.saveProjectTeam({
    project,
    team:{roleIds:['manager','developer','reviewer']},
  }),project);
  await click(fallbackButton);
  await wait('清空备用模型后旧预览点击同样被拒绝',()=>dom(()=>document.querySelector('[role="alert"]')?.textContent.includes('项目备用模型设置已变化')));
  assert.equal(conflictRetryInputs.length,2);
  assert.equal(conflictRetryCalls.length,0);
  assert.equal(await read('task-board','tagName'),'SECTION');
  await assertOriginalConflict();

  staleBoard=null;
  await dom(()=>document.querySelector('[data-testid="dismiss-notice"]')?.click());
  await dom(project=>window.agentDeck.saveProjectTeam({
    project,
    team:{roleIds:['manager','developer','reviewer'],antigravityQuotaFallback:{provider:'codex',model:'gpt-5.3-codex',effort:'high'}},
  }),project);
  await wait('恢复配置后看板按钮重新可用',async()=>await read(fallbackButton,'disabled')===false);

  failConflictSave=true;
  await click(fallbackButton);
  await wait('备用接续保存失败后留在看板',()=>dom(text=>document.querySelector('[role="alert"]')?.textContent.includes(text),saveError));
  assert.equal(failConflictSave,false);
  assert.equal(conflictRetryCalls.length,0);
  assert.equal(await read('task-board','tagName'),'SECTION');
  await assertOriginalConflict();
  await click('dismiss-notice');
  await wait('保存失败后可重新提交原步骤',async()=>await read(fallbackButton,'disabled')===false);

  await dom(id=>{
    const button=document.querySelector('[data-testid="'+id+'"]');
    button.click();
    button.click();
  },fallbackButton);
  await wait('接续步骤已开始执行并进入原任务',()=>finishConflictRetry);
  assert.equal(conflictRetryInputs.length,4);
  assert.equal(conflictRetryCalls.length,1);
  assert.deepEqual(
    {provider:conflictRetryCalls[0].role.provider,model:conflictRetryCalls[0].role.model,effort:conflictRetryCalls[0].role.effort},
    {provider:'codex',model:'gpt-5.3-codex',effort:'high'},
  );
  const stepModel='step-model-'+conflictStep;
  await wait('原步骤执行详情显示备用接续',async()=>String(await read(stepModel)).includes(fallbackLabel));
  await attemptLabels('detail-attempt-history-'+conflictStep,[false,true]);
  assert.deepEqual(persistedStep(conflictThread,conflictRun).projectConflictFallback,fallbackReceipt);

  const previewRunningModel=async runId=>{
    await click('nav-board');
    await present('task-board-status-running');
    if(await read('task-board-status-running','ariaPressed')!=='true') await click('task-board-status-running');
    const preview='task-board-preview-'+runId;
    await present(preview);
    await click(preview);
    const model='task-board-running-model-'+runId;
    await present(model);
    assert.match(await read(model),/gpt-5\.3-codex/);
    return read('task-board-running-model-fallback-'+runId);
  };
  assert.equal(await previewRunningModel(conflictRun),fallbackLabel);
  finishConflictRetry(new Error('测试注入：接续工具执行失败'));
  await wait('已保存来源的接续步骤执行失败',async()=>(await findRun(conflictThread,conflictRun)).state==='failed');
  await switchTo(conflictThread,conflictRun);
  await attemptLabels('attempt-history-'+conflictStep,[false,true]);
  const plainRetry='retry-'+conflictStep;
  await wait('后续重试按钮可用',async()=>await read(plainRetry,'disabled')===false);
  await click(plainRetry);
  await wait('同一步的第三次尝试已开始',()=>finishConflictRetry);
  assert.equal(conflictRetryInputs[4].expectedAttempt,2);
  assert.equal(conflictRetryInputs[4].useProjectConflictFallback,undefined);
  assert.equal(await previewRunningModel(conflictRun),undefined);
  finishConflictRetry();
  await wait('同一步的第三次尝试完成',async()=>(await findRun(conflictThread,conflictRun)).state==='completed');
  await switchTo(conflictThread,conflictRun);
  await attemptLabels('attempt-history-'+conflictStep,[false,true,false]);
  const retriedStep=persistedStep(conflictThread,conflictRun);
  assert.equal(retriedStep.attempt,3);
  assert.equal(retriedStep.projectConflictFallback,undefined);
  assert.deepEqual(retriedStep.attemptHistory[1].projectConflictFallback,fallbackReceipt);

  await switchTo(ordinaryRun);
  await click('switch-model-'+ordinaryStep);
  await present('retry-model-dialog');
  if(await read('retry-provider','value')!==fallbackProfile.provider) await type('retry-provider',fallbackProfile.provider);
  await wait('普通换模型目录包含同一备用模型',()=>dom(model=>[...document.querySelector('[data-testid="retry-model"]').options]
    .some(option=>option.value===model),fallbackProfile.model));
  await type('retry-model',fallbackProfile.model);
  await present('retry-effort');
  await type('retry-effort',fallbackProfile.effort);
  await click('confirm-retry-model');
  await wait('普通换模型重试已启动',()=>finishConflictRetry);
  assert.deepEqual(conflictRetryInputs.at(-1).modelOverride,fallbackProfile);
  assert.equal(conflictRetryInputs.at(-1).useProjectConflictFallback,undefined);
  await wait('普通换模型弹窗已关闭',async()=>!await read('retry-model-dialog','tagName'));
  assert.equal(await previewRunningModel(ordinaryRun),undefined);
  finishConflictRetry();
  await wait('普通换模型重试已完成',async()=>(await findRun(ordinaryRun,ordinaryRun)).state==='completed');
  await switchTo(ordinaryRun);
  await attemptLabels('attempt-history-'+ordinaryStep,[false,false]);
  assert.equal(persistedStep(ordinaryRun,ordinaryRun).projectConflictFallback,undefined);

  for(const [runId,prefix] of [[conversationRun,''],[detailRun,'detail-']]) {
    await switchTo(runId);
    const stepId=runId+'-step';
    if(prefix) assert.equal(await dom(id=>{
      const inspect=document.querySelector('[data-testid="reply-'+id+'"] .inspect-link');
      inspect?.click();
      return Boolean(inspect);
    },stepId),true);
    const button=prefix+'continue-project-fallback-'+stepId;
    await wait('原步骤接续按钮可用 '+button,async()=>await read(button,'disabled')===false);
    assert.equal(await read(button),'用项目备用模型接续');
    await click(button);
    await wait('备用模型已从原步骤按钮启动 '+button,()=>finishConflictRetry);
    const {threadId,runId:retriedRun,stepId:retriedId,expectedAttempt,modelOverride,useProjectConflictFallback}=conflictRetryInputs.at(-1);
    assert.deepEqual([threadId,retriedRun,retriedId,expectedAttempt,modelOverride,useProjectConflictFallback],
      [runId,runId,stepId,1,fallbackProfile,true]);
    finishConflictRetry();
    await wait('原步骤接续已完成 '+button,async()=>(await findRun(runId,runId)).state==='completed');
    await attemptLabels(prefix+'attempt-history-'+stepId,[false,true]);
    assert.deepEqual(persistedStep(runId,runId).projectConflictFallback,fallbackReceipt);
  }
  fakeCodexAvailable=false;
  await dom(()=>window.agentDeck.refreshTools());
  console.log('PASS 看板、对话和步骤详情按钮接续原步骤，来源写入正确尝试；过期请求、保存失败、普通换模型和后续重试均未新增来源标记。');

  const boardReviewGate=path.join(root,'board-review-test.wait');
  const boardReviewScript='npm:test:board-review';
  fs.writeFileSync(path.join(secondProject,'package.json'),JSON.stringify({scripts:{'test:board-review':'node board-review.cjs'}}));
  fs.writeFileSync(path.join(secondProject,'board-review.cjs'),`
    const fs=require('node:fs');
    const {setTimeout}=require('node:timers/promises');
    (async()=>{
      require('node:assert/strict').equal(fs.readFileSync('board-review-delivery.txt','utf8'),'original project\\n');
      console.log(${JSON.stringify(boardReviewOutput)});
      while(fs.existsSync(${JSON.stringify(boardReviewGate)})) await setTimeout(30);
    })().catch(error=>{console.error(error);process.exitCode=1;});
  `);
  const saveBoardReviewTeam=includeReviewer=>dom(input=>window.agentDeck.saveProjectTeam(input),{
    project:secondProject,team:{roleIds:['developer',...(includeReviewer?['reviewer']:[])],requiredTest:boardReviewScript},
  });
  await saveBoardReviewTeam(true);
  fs.writeFileSync(boardReviewGate,'');
  const boardReviewRef=await dom(input=>window.agentDeck.send(input),{
    threadId:'board-other',text:boardReviewMarker+'。请 @开发工程师 写文件，再请 @审查员 核对。',
  });
  const boardReviewRun=()=>findRun(boardReviewRef.threadId,boardReviewRef.runId);
  const runningBoardReviewTest=(count)=>wait('原项目真实测试正在执行',async()=>{
    const records=(await boardReviewRun()).verifications || [];
    const receipt=records.at(-1);
    return records.length===count && receipt?.state==='running' && receipt.log?.includes(boardReviewOutput) && receipt;
  });
  const requiredBeforeReview=await runningBoardReviewTest(1);
  assert.equal(requiredBeforeReview.required,true);
  assert.equal(requiredBeforeReview.preReview,undefined);
  assert.equal(reviewDispatches.get(boardReviewMarker).length,1);
  await dom(ref=>window.agentDeck.verificationCancel(ref),{...boardReviewRef,id:requiredBeforeReview.id});
  const interruptedRun=await wait('审查后必跑测试已中断',async()=>{
    const current=await boardReviewRun();
    return current.state==='failed' && current.verifications.at(-1).state==='interrupted' && current;
  });
  const originalReview=interruptedRun.steps.find(step=>step.kind==='review');
  const originalWriter=interruptedRun.steps.find(step=>step.access==='write');
  assert.equal(originalReview.verdict,'pass');
  const boardReviewButton='task-board-re-review';
  web.debugger.attach('1.3');
  await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const clickBoardReview=async()=>{
    const point=await wait('真实复审按钮可点击',()=>dom((id,runId)=>{
      const button=document.querySelector('[data-testid="'+id+'"]');
      if(!button || button.disabled || button.closest('#task-board-preview')?.dataset.runId!==runId) return null;
      button.scrollIntoView({block:'center'});
      const rect=button.getBoundingClientRect(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      return button.contains(document.elementFromPoint(x,y))?{x,y}:null;
    },boardReviewButton,boardReviewRef.runId));
    for(const type of ['mousePressed','mouseReleased']) {
      await web.debugger.sendCommand('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
    }
  };
  async function openBoardReviewPreview() {
    await click('nav-board');
    await present('task-board-project');
    await type('task-board-project','');
    await click('task-board-status-all');
    const preview='task-board-preview-'+boardReviewRef.runId;
    await present(preview);
    await click(preview);
    await wait('原任务复审按钮可用',async()=>await read(boardReviewButton,'disabled')===false);
  }
  const boardNotice=message=>wait(message,()=>dom(message=>document.querySelector('[role="alert"]')?.textContent.includes(message),message));
  const openOtherProjectFromBoard=async()=>{
    await click('nav-board');
    await present('task-board-row-board-cli-failed');
    await click('task-board-row-board-cli-failed');
    await wait('已进入另一个项目的任务',()=>dom(project=>document.querySelector('.breadcrumb')?.title===project,project));
  };
  await openBoardReviewPreview();
  await click('task-board-open-task');
  await present('verification-record-'+requiredBeforeReview.id);
  await openOtherProjectFromBoard();
  await openBoardReviewPreview();
  staleBoard=await dom(()=>window.agentDeck.taskBoard());
  try {
    await dom(()=>window.agentDeck.setRoleEnabled('reviewer',false));
    await clickBoardReview();
    await boardNotice('原审查职位已停用、移出原项目');
    assert.equal((await boardReviewRun()).verifications.length,1);
  } finally {
    staleBoard=undefined;
    await dom(()=>window.agentDeck.setRoleEnabled('reviewer',true));
  }

  await clickBoardReview();
  const blockedTest=await runningBoardReviewTest(2);
  await saveBoardReviewTeam(false);
  fs.unlinkSync(boardReviewGate);
  await wait('测试通过后复审入队拒绝已移出的职位',async()=>{
    const current=await boardReviewRun(),receipt=current.verifications.at(-1);
    return receipt.id===blockedTest.id && receipt.state==='passed' && receipt.workbenchTest &&
      receipt.reviewContinuation?.state==='skipped' && receipt.reviewContinuation.error.includes('原审查职位已停用');
  });
  assert.equal(reviewDispatches.get(boardReviewMarker).length,1);
  assert.deepEqual((await boardReviewRun()).steps,interruptedRun.steps);
  await saveBoardReviewTeam(true);
  await openBoardReviewPreview();
  const beforeBoardReReview=await dom(()=>window.agentDeck.taskBoard());
  await clickBoardReview();
  const reviewed=await wait('真正的看板测试通过并派发原只读审查',async()=>{
    const current=await boardReviewRun();
    return current.state==='completed' && current.verifications.length===3 && current;
  });
  const newReceipt=reviewed.verifications.at(-1);
  assert.deepEqual([newReceipt.state,newReceipt.exitCode,newReceipt.workbenchTest,newReceipt.required,newReceipt.scriptId],
    ['passed',0,true,true,boardReviewScript]);
  assert.match(newReceipt.log,new RegExp(boardReviewOutput));
  assert.deepEqual(newReceipt.reviewContinuation,{stepId:originalReview.id,roleId:'reviewer',
    expectedAttempt:originalReview.attempt,state:'resumed'});
  assert.equal(reviewed.verifications[0].id,requiredBeforeReview.id);
  assert.equal(reviewed.verifications[0].state,'interrupted');
  const reviewedStep=reviewed.steps.find(step=>step.id===originalReview.id);
  assert.equal(reviewedStep.preReviewVerificationId,newReceipt.id);
  assert.equal(reviewedStep.attempt,originalReview.attempt+1);
  assert.equal(reviewedStep.attemptHistory.at(-1).verdict,'pass');
  assert.deepEqual(reviewed.steps.find(step=>step.id===originalWriter.id),originalWriter);
  assert.equal(writerDispatches.get(boardReviewMarker),1);
  const reviewCalls=reviewDispatches.get(boardReviewMarker);
  assert.deepEqual(reviewCalls.map(call=>[call.project,call.role.id,call.role.access]),
    [[secondProject,'reviewer','read'],[secondProject,'reviewer','read']]);
  assert.ok(reviewCalls[1].prompt.includes(newReceipt.id));
  const storedReceipt=await dom(ref=>window.agentDeck.verificationRecord(ref),{...boardReviewRef,id:newReceipt.id});
  assert.equal(storedReceipt.id,newReceipt.id);

  staleBoard=beforeBoardReReview;
  try {
    await openOtherProjectFromBoard();
    await openBoardReviewPreview();
    await clickBoardReview();
    await boardNotice('任务预览已过期');
    assert.equal((await boardReviewRun()).verifications.length,3);
    assert.equal(reviewDispatches.get(boardReviewMarker).length,2);
  } finally {staleBoard=undefined;web.debugger.detach();}
  console.log('PASS 看板复审按钮处理原审查后必跑测试中断，保留旧回执并绑定原项目的真实通过回执；停用职位、移出职位及过期预览均由后端拒绝。');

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
      const db=new DatabaseSync(database,{readOnly:true});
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
