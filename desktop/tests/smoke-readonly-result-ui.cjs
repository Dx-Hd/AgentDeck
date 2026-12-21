'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow,clipboard,dialog,ipcMain}=require('electron');

const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-readonly-result-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.realpathSync(root)!==root ||
  fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink() ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {
  console.error('需要未使用的隔离临时目录。');app.exit(1);return;
}

const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP);
const project=path.join(root,'project');
const otherProject=path.join(root,'other-project');
const conflictCrossProject=path.join(root,'conflict-cross-project');
const disabledDeveloperProject=path.join(root,'disabled-repair-role-project');
const removedProject=path.join(root,'removed-history-project');
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(project);
fs.mkdirSync(otherProject);
fs.mkdirSync(conflictCrossProject);
fs.mkdirSync(disabledDeveloperProject);

const storeModule=require(path.join(bundle,'desktop/core/store.cjs'));
const {projectTeamKey}=require(path.join(bundle,'desktop/core/project-team.cjs'));
const {Store}=storeModule;
const store=new Store(path.join(profile,'workspace.sqlite'));
const offlineTools={codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')};
const now=Date.now(),threadId='readonly-ui-chat';
const singleDelivery='已完成只读分析。\n\n单岗正文第二段。';
const summaryDelivery='多职位只读汇总结果。\n\n汇总正文第二段。';
const removedHistoryThread='removed-history-chat',removedHistoryRun='removed-history-run';
const removedHistoryStep='removed-history-reply';
const removedHistoryExcerpt='已移除项目的历史交付。';
const removedHistoryDelivery=removedHistoryExcerpt+'\n\n仍可复制的完整历史正文。';
const baseNote='本轮职位按只读权限执行。';
const testedNote='本轮职位按只读权限执行；必跑测试通过仅反映执行时的项目状态。';
const quotaStopDetail='写入步骤在额度受限前存在未完整采集的文件改动，无法确认安全交接，已保守停止。请核对项目改动后再手动继续。';
const codexReserveDetail='Codex 最低剩余额度保留线已上调至 30%，未发出这次请求。';
const capturedFile='desktop/ui/TaskBoard.jsx';
const unverifiedFile='desktop/ui/Conversation.jsx';
const boardReviewLog=[
  'BOARD_CURRENT_REVIEW_LOG',
  '[Review] 分项摘要',
  '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
  '[Review] Node 统计 总数 30 · 通过 29 · 失败 0 · 跳过 1',
  '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
  '[Review] Windows UI 统计 18 套',
  '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
].join('\n');
const recoveryDirectories=Object.fromEntries(['conflict','cancelled','unknown','previous-cancelled','previous-unknown'].map(
  name=>[name,path.join(project,'.agentdeck-acp-'+name)]
));
recoveryDirectories.pending=path.join(project,'.agentdeck-acp-7c374a6f-8ca9-462d-966a-0c58107cffed');
const currentReceipts=[
  {committed:true,paths:['receipt-current.txt']},
  {committed:true,paths:['receipt-pending.txt'],recoveryPath:recoveryDirectories.pending,recoveryPending:true},
  {status:'conflict',paths:['conflict.txt'],recoveryPath:recoveryDirectories.conflict},
  {status:'cancelled',paths:['cancelled.txt'],recoveryPath:recoveryDirectories.cancelled},
  {status:'unknown',paths:['unknown.txt'],recoveryPath:recoveryDirectories.unknown},
];
const previousReceipts=[
  {toolCallId:'previous-edit',kinds:['edit'],paths:['receipt-previous.txt']},
  {status:'conflict',paths:['previous-conflict.txt']},
  {status:'cancelled',paths:['previous-cancelled.txt'],recoveryPath:recoveryDirectories['previous-cancelled']},
  {status:'unknown',paths:['previous-unknown.txt'],recoveryPath:recoveryDirectories['previous-unknown']},
];
for(const directory of Object.values(recoveryDirectories)) fs.mkdirSync(directory);
try {
  store.set('project',project);
  store.set('tools',offlineTools);
  store.set('selectedProjectsV1',[project,otherProject,conflictCrossProject,disabledDeveloperProject]);
  store.set('removedProjectsV1',[projectTeamKey(removedProject)]);
  store.save({
    id:removedHistoryThread,title:'已移除项目历史任务',project:removedProject,createdAt:now-1200,updatedAt:now-900,
    runs:[{
      id:removedHistoryRun,prompt:'历史任务只读交付',createdAt:now-1200,finishedAt:now-900,state:'completed',
      steps:[{id:removedHistoryStep,roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:removedHistoryDelivery}],
    }],
  });
  store.save({
    id:threadId,
    title:'只读结果展示回归',
    project,
    createdAt:now-10000,
    updatedAt:now,
    visualEdits:[{id:'visual-1',runId:'proposal-readonly',state:'accepted',files:['index.html'],acceptedAt:now-2000,updatedAt:now-2000,target:{file:'index.html',selector:'#app'}}],
    runs:[
      {
        id:'multi-required-pass',prompt:'多职位只读且必跑测试通过',createdAt:now-9000,finishedAt:now-8000,state:'completed',
        requiredTest:'npm:test:review',
        verifications:[{id:'req-pass',kind:'test',required:true,scriptId:'npm:test:review',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-8200,finishedAt:now-8100,log:'ok'}],
        steps:[
          {id:'mrp-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:'本轮按只读执行，未修改文件。'},
          {id:'mrp-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'completed',verdict:'pass',output:'已核对。'},
          {id:'mrp-sum',roleId:'manager',roleName:'项目经理',kind:'summary',access:'read',state:'completed',output:summaryDelivery},
        ],
      },
      {
        id:'single-analysis',prompt:'单职位只读分析',createdAt:now-7000,finishedAt:now-6500,state:'completed',
        steps:[
          {id:'sa-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:singleDelivery},
        ],
      },
      {
        id:'single-non-workbench',prompt:'单职位只读非工作台回执',createdAt:now-6000,finishedAt:now-5500,state:'completed',
        requiredTest:'npm:test',
        verifications:[{id:'req-fake',kind:'test',required:true,scriptId:'npm:test',workbenchTest:false,state:'passed',exitCode:0,finishedAt:now-5600}],
        steps:[
          {id:'snw-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:'只读答复。'},
        ],
      },
      {
        id:'mixed-write',prompt:'混合写入已完成',createdAt:now-5000,finishedAt:now-4500,state:'completed',
        steps:[
          {id:'mw-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',output:'已修改文件。'},
          {id:'mw-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'completed',verdict:'pass',output:'验收通过。'},
        ],
      },
      {
        id:'workflow-receipts',prompt:'核对文件回执',createdAt:now-4500,finishedAt:now-4300,state:'completed',
        workflow:{id:'receipt-workflow',name:'文件回执验收'},
        steps:[
          {id:'receipt-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',kind:'work',dependsOn:[],
            access:'write',state:'completed',attempt:2,output:'已修改文件。',
            unverifiedFileChanges:currentReceipts,
            attemptHistory:[{attempt:1,state:'failed',provider:'antigravity',
              unverifiedFileChanges:previousReceipts}]},
          {id:'receipt-rev',roleId:'reviewer',roleName:'审查员',kind:'review',dependsOn:['receipt-dev'],
            access:'read',state:'completed',verdict:'pass',output:'验收通过。'},
        ],
      },
      {
        id:'legacy-unknown',prompt:'历史记录缺少权限字段',createdAt:now-4000,finishedAt:now-3500,state:'completed',
        steps:[
          {id:'lu-dev',roleId:'developer',roleName:'开发工程师',state:'completed',output:'历史回复。'},
        ],
      },
      {
        id:'legacy-empty-output',prompt:'历史记录缺少正文',createdAt:now-3800,finishedAt:now-3400,state:'completed',
        steps:[
          {id:'leo-dev',roleId:'developer',roleName:'开发工程师',state:'completed',output:'   \n  '},
        ],
      },
      {
        id:'legacy-mixed-state',prompt:'历史异常含失败步骤',createdAt:now-3400,finishedAt:now-3200,state:'completed',
        steps:[
          {id:'lms-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:'已完成步骤。'},
          {id:'lms-rev',roleId:'reviewer',roleName:'审查员',access:'read',state:'failed',error:'异常步骤'},
        ],
      },
      {
        id:'workflow-readonly',prompt:'工作流只读任务',createdAt:now-3000,finishedAt:now-2800,state:'completed',
        source:{kind:'workflow',id:'wf-1',name:'只读流程'},
        steps:[
          {id:'wf-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:'工作流输出。'},
        ],
      },
      {
        id:'parallel-readonly',prompt:'并行只读任务',createdAt:now-2600,finishedAt:now-2400,state:'completed',
        parallel:{state:'unchanged',branches:[],checks:[]},
        steps:[
          {id:'pr-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:'并行只读输出。'},
        ],
      },
      {
        id:'proposal-readonly',prompt:'网页试改只读任务',createdAt:now-2200,finishedAt:now-2100,state:'completed',
        proposalId:'visual-1',
        steps:[
          {id:'vr-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:'网页试改回复。'},
        ],
      },
      {
        id:'failed-readonly',prompt:'失败只读任务',createdAt:now-1800,finishedAt:now-1600,state:'failed',
        steps:[
          {id:'fr-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'failed',error:'执行失败'},
        ],
      },
      {
        id:'cancelled-readonly',prompt:'取消只读任务',createdAt:now-1400,finishedAt:now-1200,state:'cancelled',
        steps:[
          {id:'cr-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'cancelled'},
        ],
      },
    ],
  });
  store.save({
    id:'board-recent-timing',title:'最近完成计时回归',project,createdAt:now-9600,updatedAt:now-1500,
    runs:[
      {
        id:'completed-timed-bound',prompt:'最近完成双耗时与绑定回执',
        createdAt:now-9600,startedAt:now-9500,finishedAt:now-5000,state:'completed',
        verifications:[
          {id:'ctb-old',kind:'test',scriptId:'npm:test',workbenchTest:true,state:'failed',exitCode:1,startedAt:now-9400,finishedAt:now-8400,log:'OLD_UNBOUND_LOG'},
          {id:'ctb-bound',kind:'test',scriptId:'npm:test:review',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-8200,finishedAt:now-6400,log:boardReviewLog},
          {id:'ctb-followup',kind:'test',scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-4000,finishedAt:now-1500,log:'FOLLOWUP_LOG'},
        ],
        steps:[
          {id:'ctb-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-8300,output:'已完成开发。'},
          {id:'ctb-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:'ctb-bound',finishedAt:now-5000,output:'验收通过。'},
        ],
      },
      {
        id:'completed-missing-timing',prompt:'最近完成缺失起止时间',
        createdAt:now-8900,finishedAt:now-8800,state:'completed',
        deliveryChecks:[{state:'passed',checkedAt:now-8600}],
        verifications:[
          {id:'cmt-bound',kind:'test',scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0,finishedAt:now-8700},
        ],
        steps:[
          {id:'cmt-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-8850,output:'已完成。'},
          {id:'cmt-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:'cmt-bound',finishedAt:now-8800,output:'已核对。'},
        ],
      },
    ],
  });
  store.save({
    id:'board-round-history',title:'复核交付',project,createdAt:now-4800,updatedAt:now-3100,
    runs:[
      {id:'board-round-1',prompt:'复核交付',state:'completed',createdAt:now-4800,startedAt:now-4700,finishedAt:now-3800,
        steps:[{id:'round-first-delivery',roleName:'开发工程师',state:'completed',output:'首轮复核交付正文。\n\n'+'首轮交付详情。\n\n'.repeat(40)}]},
      {id:'board-round-2',prompt:'复核交付',state:'failed',createdAt:now-3700,finishedAt:now-3500,steps:[]},
      {id:'board-round-3',prompt:'复核交付',state:'completed',createdAt:now-3400,startedAt:now-3300,finishedAt:now-3100,
        steps:[{id:'round-third-delivery',roleName:'开发工程师',state:'completed',output:'第三轮复核交付正文。\n\n'+'第三轮交付详情。\n\n'.repeat(40)}]},
    ],
  });
  store.save({
    id:'board-round-single',title:'单轮复核',project,createdAt:now-2900,updatedAt:now-2700,
    runs:[{id:'board-round-single-run',prompt:'单轮复核',state:'completed',createdAt:now-2900,finishedAt:now-2700,steps:[]}],
  });
  store.save({
    id:'board-writer-denied',title:'看板写角色权限拒绝',project,createdAt:now-1100,updatedAt:now-1000,
    runs:[{
      id:'board-writer-denied-run',prompt:'看板写角色权限拒绝',createdAt:now-1100,finishedAt:now-1000,state:'failed',
      steps:[{
        id:'bwd-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
        error:'Antigravity 已结束，但未返回文本答复。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,
          denialReasons:['workspace-path','workspace-path','unknown-code']},
      }],
    }],
  });
  store.save({
    id:'board-review-unverified',title:'看板只读审查未验证',project,createdAt:now-900,updatedAt:now-800,
    runs:[{
      id:'board-review-unverified-run',runId:'board-writer-denied-run',prompt:'看板只读审查未验证',createdAt:now-900,finishedAt:now-800,state:'failed',
      autoReviewTest:'npm:test:review',
      verifications:[
        {id:'board-review-previous',kind:'test',scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-895,finishedAt:now-890},
        {id:'board-review-current',kind:'test',scriptId:'npm:test:review',workbenchTest:true,state:'passed',exitCode:0,
          preReview:{lastWriteAt:now-850},startedAt:now-845,finishedAt:now-840,log:boardReviewLog},
        {id:'board-review-later',kind:'test',scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-795,finishedAt:now-790},
      ],
      steps:[
        {id:'bru-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-850},
        {id:'bru-rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'antigravity',access:'read',
          state:'failed',verdict:'unverified',attempt:2,finishedAt:now-800,preReviewVerificationId:'board-review-current',
          attemptHistory:[{attempt:1,state:'failed',preReviewVerificationId:'board-review-previous'}],
          error:'Antigravity 已结束，但未返回文本答复。',
          failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,
            denialReasons:['read-only-write']}},
      ],
    }],
  });
  store.save({
    id:'board-unknown-legacy',title:'看板未知原因回落',project,createdAt:now-700,updatedAt:now-600,
    runs:[{
      id:'board-unknown-legacy-run',prompt:'看板未知原因回落',createdAt:now-700,finishedAt:now-600,state:'failed',
      steps:[{
        id:'bul-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['unknown-code']},
      }],
    }],
  });
  store.save({
    id:'board-review-rejected',title:'看板实际审查退回',project,createdAt:now-500,updatedAt:now-400,
    runs:[{
      id:'board-review-rejected-run',prompt:'看板实际审查退回',createdAt:now-500,finishedAt:now-400,state:'failed',
      steps:[
        {id:'brr-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-450},
        {id:'brr-rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'antigravity',access:'read',
          state:'failed',verdict:'fail',finishedAt:now-400,error:'验收未通过。缺少真实测试回执。',
          failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['read-only-write']}},
      ],
    }],
  });
  store.save({
    id:'board-write-conflict',title:'看板写入冲突文件',project,createdAt:now-480,updatedAt:now-420,
    runs:[{
      id:'board-write-conflict-run',prompt:'看板写入冲突文件',createdAt:now-480,finishedAt:now-420,state:'failed',
      steps:[{
        id:'bwc-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',attempt:2,
        error:'Antigravity 已结束，但未返回文本答复。本轮观察到权限拒绝，具体操作及其与空正文的关系未确认。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
        unverifiedFileChanges:[
          {toolCallId:'raw-edit',kinds:['edit'],status:'conflict',paths:['desktop/ui/UnverifiedToolCall.jsx'],
            conflictStage:'commit-write',conflictReason:'appeared'},
          {status:'conflict',conflictStage:'permission-check',paths:['desktop/ui/HistorySearch.jsx']},
          {status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
          {status:'conflict',paths:[
            'C:/secret/outside.jsx',
            '../traversal.jsx',
            'desktop/ui/bad\nline.jsx',
            'desktop/ui/'+'very-long-segment-'.repeat(12)+'HistorySearch.jsx',
          ]},
        ],
        attemptHistory:[{attempt:1,state:'failed',provider:'antigravity',
          failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['write-conflict']},
          unverifiedFileChanges:[{status:'conflict',paths:['desktop/ui/HistorySearch.jsx']}]}],
      }],
    }],
  });
  const conflictPatch=(file,before,after)=>[
    '--- a/'+file,
    '+++ b/'+file,
    '@@ -1,2 +1,2 @@',
    ' context',
    '-'+before,
    '+'+after,
  ].join('\n');
  store.save({
    id:'board-write-conflict-diff',title:'看板写入冲突查看差异',project,createdAt:now-475,updatedAt:now-415,
    runs:[
      {
        id:'board-write-conflict-diff-old-run',prompt:'旧轮同名文件差异',createdAt:now-478,finishedAt:now-476,state:'completed',
        steps:[{
          id:'bwcd-old-dev',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',state:'completed',
          diff:conflictPatch('desktop/ui/TaskBoard.jsx','OLD_RUN_BEFORE','OLD_RUN_TASKBOARD_DIFF'),
        }],
      },
      {
        id:'board-write-conflict-diff-run',prompt:'看板写入冲突查看差异',createdAt:now-475,finishedAt:now-415,state:'failed',
        steps:[
          {
            id:'bwcd-prev',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',state:'completed',
            diff:[
              conflictPatch('desktop/ui/TaskBoard.jsx','OTHER_STEP_BEFORE','OTHER_STEP_TASKBOARD_DIFF'),
              conflictPatch('desktop/ui/HistorySearch.jsx','OTHER_HISTORY_BEFORE','OTHER_STEP_HISTORY_DIFF'),
            ].join('\n'),
          },
          {
            id:'bwcd-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',attempt:1,
            error:'Antigravity 已结束，但未返回文本答复。本轮观察到权限拒绝，具体操作及其与空正文的关系未确认。',
            failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
            changeEvidence:{source:'workspace'},
            unverifiedFileChanges:[
              {status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
              {status:'conflict',conflictStage:'permission-check',conflictReason:'appeared',paths:['desktop/ui/HistorySearch.jsx']},
            ],
            diff:conflictPatch('desktop/ui/TaskBoard.jsx','FAILED_STEP_BEFORE','FAILED_STEP_TASKBOARD_DIFF'),
          },
        ],
      },
    ],
  });
  store.save({
    id:'board-write-conflict-files-only',title:'看板写入冲突仅有文件名',project,createdAt:now-472,updatedAt:now-412,
    runs:[{
      id:'board-write-conflict-files-only-run',prompt:'看板写入冲突仅有文件名',createdAt:now-472,finishedAt:now-412,state:'failed',
      steps:[{
        id:'bwcfo-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',attempt:1,
        error:'Antigravity 已结束，但未返回文本答复。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
        files:['desktop/ui/TaskBoard.jsx'],
        changeEvidence:{source:'files',files:['desktop/ui/TaskBoard.jsx']},
        unverifiedFileChanges:[
          {status:'conflict',conflictStage:'commit-write',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
        ],
      }],
    }],
  });
  store.save({
    id:'board-write-conflict-cli-only',title:'看板写入冲突仅CLI自报',project,createdAt:now-471.5,updatedAt:now-411.5,
    runs:[{
      id:'board-write-conflict-cli-only-run',prompt:'看板写入冲突仅CLI自报',createdAt:now-471.5,finishedAt:now-411.5,state:'failed',
      steps:[{
        id:'bwccli-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',attempt:1,
        error:'Antigravity 已结束，但未返回文本答复。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
        changeEvidence:{source:'cli'},
        unverifiedFileChanges:[
          {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
        ],
        diff:conflictPatch('desktop/ui/TaskBoard.jsx','CLI_ONLY_BEFORE','CLI_ONLY_TASKBOARD_DIFF'),
      }],
    }],
  });
  store.save({
    id:'board-write-conflict-unmarked',title:'看板写入冲突旧未标记来源',project,createdAt:now-471.4,updatedAt:now-411.4,
    runs:[{
      id:'board-write-conflict-unmarked-run',prompt:'看板写入冲突旧未标记来源',createdAt:now-471.4,finishedAt:now-411.4,state:'failed',
      steps:[{
        id:'bwcum-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',attempt:1,
        error:'Antigravity 已结束，但未返回文本答复。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
        unverifiedFileChanges:[
          {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
        ],
        diff:conflictPatch('desktop/ui/TaskBoard.jsx','UNMARKED_BEFORE','UNMARKED_TASKBOARD_DIFF'),
      }],
    }],
  });
  store.save({
    id:'board-write-conflict-excerpt',title:'看板写入冲突局部采集节选',project,createdAt:now-471.3,updatedAt:now-411.3,
    runs:[{
      id:'board-write-conflict-excerpt-run',prompt:'看板写入冲突局部采集节选',createdAt:now-471.3,finishedAt:now-411.3,state:'failed',
      steps:[{
        id:'bwcexc-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',attempt:1,
        error:'Antigravity 已结束，但未返回文本答复。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
        changeEvidence:{source:'workspace',captureComplete:false,excerpt:true},
        unverifiedFileChanges:[
          {status:'conflict',conflictStage:'permission-check',conflictReason:'content-changed',paths:['desktop/ui/TaskBoard.jsx']},
        ],
        diff:[
          '--- a/desktop/ui/TaskBoard.jsx',
          '+++ b/desktop/ui/TaskBoard.jsx',
          '@@ 原文件第 12 行附近 @@',
          '-EXCERPT_BEFORE',
          '+EXCERPT_PARTIAL_DIFF',
        ].join('\n'),
      }],
    }],
  });
  store.saveProjectTeam(conflictCrossProject,{roleIds:['manager','developer','reviewer'],antigravityQuotaFallback:{provider:'codex',model:'gpt-5.4'}});
  store.save({
    id:'board-write-conflict-cross',title:'跨项目写入冲突查看差异',project:conflictCrossProject,createdAt:now-471,updatedAt:now-411,
    runs:[{
      id:'board-write-conflict-cross-run',prompt:'跨项目写入冲突查看差异',createdAt:now-471,finishedAt:now-411,state:'failed',
      steps:[{
        id:'bwcc-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',attempt:1,
        error:'Antigravity 已结束，但未返回文本答复。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
        changeEvidence:{source:'workspace'},
        unverifiedFileChanges:[
          {status:'conflict',conflictStage:'commit-write',conflictReason:'version-changed',paths:['src/cross.js']},
        ],
        diff:conflictPatch(conflictCrossProject.replaceAll('\\','/')+'/src/cross.js','CROSS_BEFORE','CROSS_PROJECT_DIFF'),
      }],
    }],
  });
  store.save({
    id:'board-write-conflict-empty',title:'看板写入冲突无路径',project,createdAt:now-470,updatedAt:now-410,
    runs:[{
      id:'board-write-conflict-empty-run',prompt:'看板写入冲突无路径',createdAt:now-470,finishedAt:now-410,state:'failed',
      steps:[{
        id:'bwce-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',state:'failed',
        error:'Antigravity 已结束，但未返回文本答复。',
        failure:{kind:'empty',title:'Antigravity 未返回正文',observedPermissionDenial:true,denialReasons:['write-conflict']},
        unverifiedFileChanges:[{toolCallId:'raw-only',kinds:['edit'],paths:['desktop/ui/RawOnly.jsx']}],
      }],
    }],
  });
  for(const {id,title,reason,detail,changeReceipt} of [
    {id:'quota-unsafe',title:'个人额度受限后等待核对改动',reason:'unsafe-handoff',detail:quotaStopDetail,
      changeReceipt:{handoffUnsafe:true,files:[capturedFile],
        changeEvidence:{source:'files',files:[capturedFile],fileCount:1,captureComplete:false}}},
    {id:'quota-unverified-only',title:'Codex 接续停止且仅有待验证文件记录',reason:'codex-quota',detail:codexReserveDetail},
  ]) {
    store.save({
      id,title,project,createdAt:now-1300,updatedAt:now-1200,
      runs:[{
        id:id+'-run',prompt:title,createdAt:now-1300,startedAt:now-1290,finishedAt:now-1200,state:'failed',
        steps:[{
          id:id+'-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',access:'write',
          state:'failed',attempt:1,startedAt:now-1290,finishedAt:now-1210,
          error:'Antigravity 个人额度已达上限（Individual quota reached），服务预计 75h7m25s 后恢复。',
          failure:{kind:'quota',recoverableKind:'quota',title:'当前账号或模型的额度受限'},
          unverifiedFileChanges:[{committed:true,paths:[unverifiedFile]}],
          ...changeReceipt,
        }],
        recovery:{scope:'project-quota',used:0,events:[],lastStop:{at:now-1200,stepId:id+'-dev',reason,detail}},
      }],
    });
  }
  store.save({
    id:'step-model-failure-ui',title:'普通步骤模型失败提示',project,createdAt:now-460,updatedAt:now-405,
    runs:[{
      id:'step-model-failure-run',prompt:'普通步骤模型失败提示',createdAt:now-460,finishedAt:now-405,state:'failed',
      steps:[{
        id:'smf-dev',roleId:'developer',roleName:'开发工程师',provider:'antigravity',model:'gemini-4-neon',effort:'medium',access:'write',state:'failed',
        error:'Antigravity 当前会话未返回可选模型目录，且未确认当前模型，请求的模型 gemini-4-neon 不可用。',
        failure:{
          kind:'model',
          title:'会话尚未确认模型',
          hint:'会话未返回可选模型目录，也未确认当前模型，无法确认 gemini-4-neon 是否可用。',
          modelFailure:{
            category:'session-model-unconfirmed',
            requestedModel:'gemini-4-neon',
            confirmedModel:'',
            catalogReturned:false,
            catalogCount:0,
            badgeLabel:'目录缺失',
            tone:'warning',
          },
        },
      }],
    }],
  });
  store.save({
    id:'review-pre-receipt-ui',title:'审查前测试回执入口回归',project,createdAt:now-395,updatedAt:now-300,
    runs:[
      {
        id:'review-receipt-distinct',prompt:'审查重试绑定不同回执与遗失回执',createdAt:now-395,finishedAt:now-360,state:'completed',
        verifications:[
          {id:'pre-rev-1',kind:'test',preReview:true,required:true,scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-390,finishedAt:now-385,log:'PRE_REVIEW_PASS_1'},
          {id:'pre-rev-2',kind:'test',preReview:true,required:true,scriptId:'npm:test',workbenchTest:true,state:'failed',exitCode:1,startedAt:now-370,finishedAt:now-365,log:'PRE_REVIEW_FAIL_2'},
        ],
        steps:[
          {id:'rrd-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-394},
          {id:'rrd-rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'antigravity',model:'gemini-pro',access:'read',
            state:'completed',verdict:'pass',attempt:5,preReviewVerificationId:'pre-rev-2',output:'已核对最新测试回执。',
            attemptHistory:[
              {attempt:1,state:'failed',provider:'codex',model:'gpt-5',error:'旧尝试缺少绑定字段',finishedAt:now-392},
              {attempt:2,state:'failed',provider:'antigravity',model:'gemini-old',error:'首次绑定回执失败',preReviewVerificationId:'pre-rev-1',finishedAt:now-380},
              {attempt:3,state:'failed',provider:'codex',model:'gpt-5-new',error:'该次绑定回执已遗失',preReviewVerificationId:'pre-rev-missing',finishedAt:now-375},
              {attempt:4,state:'failed',provider:'codex',model:'gpt-5-new',preReviewVerificationId:'pre-rev-missing',finishedAt:now-374},
            ]},
        ],
      },
      {
        id:'review-receipt-reused',prompt:'原会话续审复用同一审查前测试回执',createdAt:now-355,finishedAt:now-335,state:'completed',
        verifications:[
          {id:'pre-rev-shared',kind:'test',preReview:true,required:true,scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-350,finishedAt:now-345,log:'PRE_REVIEW_SHARED'},
        ],
        steps:[
          {id:'rrr-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-354},
          {id:'rrr-rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'antigravity',model:'gemini-quota',access:'read',
            state:'completed',verdict:'pass',attempt:2,preReviewVerificationId:'pre-rev-shared',output:'原会话续审沿用同一回执。',
            originalReviewContinuation:{originalAttempt:1,attempt:2,verificationId:'pre-rev-shared',sessionId:'original-session',
              model:'gemini-quota',access:'read',state:'completed',verdict:'pass',submittedAt:now-339},
            attemptHistory:[
              {attempt:1,state:'failed',provider:'antigravity',model:'gemini-quota',error:'回归模拟原审查失败。',preReviewVerificationId:'pre-rev-shared',finishedAt:now-340},
            ]},
        ],
      },
      {
        id:'review-receipt-single',prompt:'单次审查无历史记录打开测试回执',createdAt:now-330,finishedAt:now-310,state:'completed',
        verifications:[
          {id:'pre-rev-single',kind:'test',preReview:true,required:true,scriptId:'npm:test',workbenchTest:true,state:'passed',exitCode:0,startedAt:now-328,finishedAt:now-325,log:'PRE_REVIEW_SINGLE'},
        ],
        steps:[
          {id:'rrs-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-329},
          {id:'rrs-rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'codex',model:'gpt-5',access:'read',
            state:'completed',verdict:'pass',attempt:1,preReviewVerificationId:'pre-rev-single',output:'单次审查通过。'},
        ],
      },
      {
        id:'step-model-sources',prompt:'步骤详情与尝试记录模型来源核对',createdAt:now-305,finishedAt:now-300,state:'completed',
        steps:[
          {id:'sms-rev',roleId:'reviewer',roleName:'审查员',kind:'review',provider:'codex',model:'gpt-5-pro',effort:'medium',
            confirmedModel:'gpt-5-pro',confirmedEffort:'medium',access:'read',state:'completed',verdict:'pass',attempt:5,
            startedAt:now-304,finishedAt:now-301,output:'回退后完成审查。',
            role:{id:'reviewer',provider:'antigravity',model:'gemini-4-neon',effort:'high'},
            attemptHistory:[
              {attempt:1,state:'completed',provider:'antigravity',model:'gemini-pro',effort:'low',
                confirmedModel:'gemini-pro',confirmedEffort:'low',
                requested:{provider:'antigravity',model:'gemini-pro',effort:'low'},
                startedAt:now-305,finishedAt:now-304},
              {attempt:2,state:'failed',provider:'antigravity',model:'gemini-4-neon',effort:'high',
                requested:{provider:'antigravity',model:'gemini-4-neon',effort:'high'},
                error:'确认 Neon 之前连接失败',startedAt:now-304,finishedAt:now-303},
              {attempt:3,state:'failed',provider:'codex',model:'gpt-5-mini',effort:'',
                confirmedModel:'gpt-5-mini',
                requested:{provider:'codex',model:'gpt-5-mini',effort:'medium'},
                error:'仅回报模型后失败',startedAt:now-303,finishedAt:now-302},
              {attempt:4,state:'failed',provider:'antigravity',model:'gemini-4-neon',effort:'high',
                confirmedEffort:'high',
                requested:{provider:'antigravity',model:'gemini-4-neon',effort:'high'},
                error:'仅回报思考程度后失败',startedAt:now-302,finishedAt:now-301},
            ]},
          {id:'sms-queued',roleId:'manager',roleName:'项目经理',kind:'summary',provider:'codex',model:'',effort:'',
            access:'read',state:'queued',role:{id:'manager',provider:'codex',model:'',effort:''}},
        ],
      },
    ],
  });
  store.save({
    id:'review-repair-real',title:'真实审查退回修复草稿',project,createdAt:now-290,updatedAt:now-200,
    runs:[{
      id:'run-real-fail',prompt:'@开发工程师 @审查员 修复设置页保存按钮状态',createdAt:now-290,finishedAt:now-200,state:'failed',
      verifications:[{
        id:'b341845c-bf03-44fd-ba1b-ea93a7c26e26',kind:'test',workbenchTest:true,scriptId:'npm:test',state:'failed',exitCode:1,
        startedAt:now-250,finishedAt:now-220,
      }],
      steps:[
        {id:'step-real-dev',roleId:'developer',roleName:'开发工程师',access:'write',kind:'work',state:'completed',output:'已修改保存按钮逻辑。'},
        {id:'step-real-rev',roleId:'reviewer',roleName:'审查员',access:'read',kind:'review',dependsOn:['step-real-dev'],parentStepId:'step-real-dev',
          state:'failed',verdict:'fail',preReviewVerificationId:'b341845c-bf03-44fd-ba1b-ea93a7c26e26',
          failure:{kind:'review',source:'review-reply',verdict:'fail'},
          rawOutput:JSON.stringify({verdict:'fail',summary:'保存按钮在空输入时未禁用，本轮只读与 @项目经理 仅作历史说明。',checks:['空输入提交仍触发请求']}),
          output:'保存按钮在空输入时未禁用。',error:'验收未通过。保存按钮在空输入时未禁用。'},
      ],
    }],
  });
  store.save({
    id:'review-repair-missing-evidence',title:'旧记录缺失审查证据',project,createdAt:now-295,updatedAt:now-210,
    runs:[{
      id:'run-missing-evidence',prompt:'旧任务',createdAt:now-295,finishedAt:now-210,state:'failed',
      steps:[
        {id:'step-old-dev',roleId:'developer',roleName:'开发工程师',access:'write',kind:'work',state:'completed',output:'已完成。'},
        {id:'step-old-rev',roleId:'reviewer',roleName:'审查员',access:'read',kind:'review',dependsOn:['step-old-dev'],
          state:'failed',verdict:'fail',output:'非结构化旧文本，无真实审查回执结构'},
      ],
    }],
  });
  store.saveProjectTeam(disabledDeveloperProject,{roleIds:['manager','reviewer']});
  store.save({
    id:'review-repair-disabled-dev',title:'原开发职位停用',project:disabledDeveloperProject,createdAt:now-298,updatedAt:now-215,
    runs:[{
      id:'run-disabled-dev',prompt:'修复停用职位场景',createdAt:now-298,finishedAt:now-215,state:'failed',
      steps:[
        {id:'step-dis-dev',roleId:'developer',roleName:'开发工程师',access:'write',kind:'work',state:'completed',output:'已完成。'},
        {id:'step-dis-rev',roleId:'reviewer',roleName:'审查员',access:'read',kind:'review',dependsOn:['step-dis-dev'],
          state:'failed',verdict:'fail',failure:{kind:'review',source:'review-reply',verdict:'fail'},
          rawOutput:JSON.stringify({verdict:'fail',summary:'存在回归问题。',checks:['测试未通过']}),
          output:'存在回归问题。'},
      ],
    }],
  });
} finally {store.close();}

const runningBoardThreads=[
  {
    id:'board-running-dev',title:'看板执行中开发阶段',project,createdAt:now-6000,updatedAt:now-5000,
    runs:[{
      id:'board-running-dev-run',prompt:'看板执行中开发阶段',createdAt:now-6000,startedAt:now-5800,state:'running',
      steps:[
        {id:'brd-plan',roleId:'planner',roleName:'架构师',kind:'plan',access:'read',state:'completed',provider:'codex',confirmedModel:'gpt-5.4',startedAt:now-5800,finishedAt:now-5100},
        {id:'brd-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'running',provider:'antigravity',confirmedModel:'gemini-4-neon',requestedProfile:{provider:'antigravity',model:'gemini-4-neon'},startedAt:now-5000},
      ],
    }],
  },
  {
    id:'board-running-prereview',title:'看板执行中审查前测试',project,createdAt:now-4500,updatedAt:now-4000,
    runs:[{
      id:'board-running-prereview-run',prompt:'看板执行中审查前测试',createdAt:now-4500,startedAt:now-4400,state:'running',
      verifications:[
        {id:'brp-v1',kind:'test',preReview:true,required:true,scriptId:'npm:test:review',state:'running',startedAt:now-4000,
          log:'[Review] 两个阶段并行运行。\n[Review] 阶段 1/2：运行 npm test'},
      ],
      steps:[
        {id:'brp-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'completed',provider:'codex',confirmedModel:'gpt-5.4',startedAt:now-4400,finishedAt:now-4100},
        {id:'brp-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'queued',provider:'antigravity',requestedProfile:{provider:'antigravity',model:'gemini-4-neon'}},
      ],
    }],
  },
  {
    id:'board-running-manual-test',title:'看板执行中手动测试',project,createdAt:now-3500,updatedAt:now-3000,
    runs:[{
      id:'board-running-manual-test-run',prompt:'看板执行中手动测试',createdAt:now-3500,startedAt:now-3400,state:'running',
      verifications:[
        {id:'brm-v1',kind:'test',scriptId:'npm:test:review',state:'running',startedAt:now-3000,
          reviewStages:{receiptId:'brm-v1',stages:{node:{startedAt:now-2900}}}},
      ],
      steps:[
        {id:'brm-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'completed',provider:'codex',confirmedModel:'gpt-5.4',startedAt:now-3400,finishedAt:now-3100},
      ],
    }],
  },
  {
    id:'board-running-readonly-review',title:'看板执行中只读审查',project,createdAt:now-2500,updatedAt:now-2000,
    runs:[{
      id:'board-running-readonly-review-run',prompt:'看板执行中只读审查',createdAt:now-2500,startedAt:now-2400,state:'running',
      steps:[
        {id:'brr2-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'completed',provider:'antigravity',confirmedModel:'gemini-4-neon',startedAt:now-2400,finishedAt:now-2100},
        {id:'brr2-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'running',attempt:2,provider:'codex',confirmedModel:'gpt-5.4',
          requestedProfile:{provider:'codex',model:'gpt-5.4'},startedAt:now-2000,
          attemptHistory:[{attempt:1,state:'failed',provider:'antigravity',confirmedModel:'gemini-4-neon'}]},
      ],
      recovery:{
        scope:'project-quota',
        used:1,
        events:[{at:now-2050,stepId:'brr2-rev',attempt:2,kind:'project-quota',status:'running',
          from:{provider:'antigravity',model:'gemini-4-neon'},to:{provider:'codex',model:'gpt-5.4'}}],
      },
    }],
  },
  {
    id:'board-running-stale-attempt',title:'看板执行中旧尝试隔离',project,createdAt:now-2300,updatedAt:now-1800,
    runs:[{
      id:'board-running-stale-attempt-run',prompt:'看板执行中旧尝试隔离',createdAt:now-2300,startedAt:now-2200,state:'running',
      steps:[
        {id:'brsa-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'running',attempt:3,provider:'codex',
          requestedProfile:{provider:'codex',model:'gpt-5.4'},startedAt:now-1800,
          attemptHistory:[
            {attempt:1,state:'failed',provider:'antigravity',confirmedModel:'gemini-4-neon'},
            {attempt:2,state:'failed',provider:'codex',confirmedModel:'gpt-5.4'},
          ]},
      ],
      recovery:{
        scope:'project-quota',
        used:1,
        events:[{at:now-1900,stepId:'brsa-dev',attempt:2,kind:'project-quota',status:'running',
          from:{provider:'antigravity',model:'gemini-4-neon'},to:{provider:'codex',model:'gpt-5.4'}}],
      },
    }],
  },
  {
    id:'board-running-legacy-missing',title:'看板执行中老回执请求态',project,createdAt:now-2100,updatedAt:now-1700,
    runs:[{
      id:'board-running-legacy-missing-run',prompt:'看板执行中老回执请求态',createdAt:now-2100,startedAt:now-2000,state:'running',
      steps:[
        {id:'brlm-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'running',provider:'antigravity',model:'gemini-4-pro',startedAt:now-1700},
      ],
    }],
  },
  {
    id:'board-running-parallel',title:'看板执行中并行工作区',project,createdAt:now-1900,updatedAt:now-1600,
    runs:[{
      id:'board-running-parallel-run',prompt:'看板执行中并行工作区',createdAt:now-1900,startedAt:now-1800,state:'running',
      parallel:{state:'running'},
      steps:[
        {id:'brpar-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'running',provider:'codex',confirmedModel:'gpt-5.4',startedAt:now-1600},
      ],
    }],
  },
  {
    id:'board-running-between',title:'看板执行中步骤间等待',project,createdAt:now-1700,updatedAt:now-1400,
    runs:[{
      id:'board-running-between-run',prompt:'看板执行中步骤间等待',createdAt:now-1700,startedAt:now-1600,state:'running',
      steps:[
        {id:'brbet-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'completed',provider:'codex',confirmedModel:'gpt-5.4',startedAt:now-1600,finishedAt:now-1450},
        {id:'brbet-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'queued',provider:'antigravity',requestedProfile:{provider:'antigravity',model:'gemini-4-neon'}},
      ],
    }],
  },
  {
    id:'board-running-summary-notime',title:'看板执行中汇总无时间',project,createdAt:now-1500,updatedAt:now-1200,
    runs:[{
      id:'board-running-summary-notime-run',prompt:'看板执行中汇总无时间',createdAt:now-1500,startedAt:now-1400,state:'running',
      steps:[
        {id:'brs-dev',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',state:'completed',startedAt:now-1400,finishedAt:now-1300},
        {id:'brs-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'completed',startedAt:now-1300,finishedAt:now-1250},
        {id:'brs-sum',roleId:'manager',roleName:'项目经理',kind:'summary',access:'read',state:'running'},
      ],
    }],
  },
];

let runningBoardStore;
storeModule.Store=class BoardFixtureStore extends Store {
  constructor(filename) {
    super(filename);
    runningBoardStore=this;
    storeModule.Store=Store;
  }
};

const repairClipboardWrites=[];
let rejectClipboard=false;
clipboard.writeText=text=>{
  if(rejectClipboard) throw new Error('clipboard unavailable');
  repairClipboardWrites.push(text);
};

const deliveryRequests=[];
let nextDeliveryGate;
const registerHandler=ipcMain.handle;
ipcMain.handle=function(channel,handler) {
  if(channel!=='deck:taskBoardDelivery') return registerHandler.call(this,channel,handler);
  ipcMain.handle=registerHandler;
  return registerHandler.call(this,channel,async(event,...args)=>{
    const result=await handler(event,...args);
    const gate=nextDeliveryGate;
    nextDeliveryGate=undefined;
    deliveryRequests.push({args,result});
    if(gate) await gate.promise;
    return result;
  });
};

dialog.showErrorBox=(title,message)=> {
  console.error(title+'：'+message);
  app.exit(1);
};
// The retry dialog requests a catalogue on mount, even if it closes before
// the response. Keep the project fallback selectable without probing a CLI.
const providers=require(path.join(bundle,'desktop/core/providers.cjs'));
const createProviders=providers.createProviders;
providers.createProviders=(store,options)=>({
  ...createProviders(store,{...options,probeBuiltins:async()=>Object.entries(offlineTools).map(
    ([id,path])=>({id,path,available:true}))}),
  findBinary:id=>offlineTools[id],
  resolveModelBinary:async id=>({path:offlineTools[id]}),
  readCodexRateLimits:async()=>({status:'unknown'}),
  async listModels({provider}) {
    assert.ok(Object.hasOwn(offlineTools,provider));
    const id=provider==='codex'?'gpt-5.4':'gemini-4-neon';
    return {provider,defaultModel:id,models:[{id,efforts:['low','medium','high']}]};
  },
});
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

  await wait('只读回归对话',()=>read('thread-'+threadId));
  await click('thread-'+threadId);
  await wait('多职位只读提示',()=>read('run-access-note-multi-required-pass'));

  assert.equal(await dom(()=>document.querySelector('[data-testid="final-result-multi-required-pass"] [data-testid="run-access-note-multi-required-pass"]')?.textContent),testedNote);
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="run-multi-required-pass"] [data-testid="run-access-note-multi-required-pass"]').length),1);
  assert.equal(await read('run-access-note-single-analysis'),baseNote);
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="run-single-analysis"] [data-testid="run-access-note-single-analysis"]').length),1);
  assert.equal(await read('run-access-note-single-non-workbench'),baseNote);

  for(const id of ['mixed-write','legacy-unknown','legacy-mixed-state','workflow-readonly','parallel-readonly','proposal-readonly','failed-readonly','cancelled-readonly']) {
    assert.equal(await read('run-access-note-'+id),undefined,id);
  }
  const deliveries=[['single-analysis',singleDelivery],['multi-required-pass',summaryDelivery]];
  const checkedDelivery=summaryDelivery+'\n\n工作台记录（本轮）\n审查通过 · 必跑测试通过（npm:test:review）';
  await click('copy-outcome-multi-required-pass');
  await wait('复制交付与本轮验证范围',async()=>await read('copy-delivery-status-multi-required-pass')==='已连同验证复制');
  assert.equal(repairClipboardWrites.pop(),checkedDelivery);
  for(const [runId,body] of deliveries) {
    await click('copy-delivery-'+runId);
    await wait('对话复制交付 '+runId,async()=>await read('copy-delivery-status-'+runId)==='已复制');
    assert.equal(repairClipboardWrites.pop(),body);
  }
  console.log('PASS 对话结果：单职位与多职位只读提示及必跑测试范围说明准确显示，其余情形安全隐藏。');

  const foldText='Antigravity 文件变更待验证';
  const receiptFold=(scope,toggle=false)=>dom((scope,toggle,label)=>{
    const summary=Array.from(document.querySelectorAll(scope+' details > summary')).find(el=>el.textContent===label);
    if(!summary) return null;
    if(toggle) {
      summary.scrollIntoView({block:'center'});
      summary.click();
    }
    const fold=summary.parentElement,content=fold.querySelector('pre');
    return {open:fold.open,text:fold.open && content.getClientRects().length?content.textContent:null};
  },scope,toggle,foldText);
  const currentScope='[data-testid="reply-receipt-dev"]';
  const detailScope='[data-testid="inspector"] .timeline-detail';
  const historyId='detail-attempt-history-receipt-dev';
  const historyScope='[data-testid="'+historyId+'"] [data-attempt="1"]';
  const currentText=[
    '写入已提交，替换时原内容待核实 · receipt-current.txt',
    '写入已提交，替换时原内容待核实 · receipt-pending.txt · 恢复位置待核实：'+recoveryDirectories.pending,
    '写入冲突，未提交 · conflict.txt · 发生阶段未确认 · 具体变化未知 · 恢复目录：'+recoveryDirectories.conflict,
    '写入已取消 · cancelled.txt · 恢复目录：'+recoveryDirectories.cancelled,
    '写入结果未知 · unknown.txt · 恢复目录：'+recoveryDirectories.unknown,
  ].join('\n');
  const historyText=[
    '编辑 · previous-edit · receipt-previous.txt',
    '写入冲突，未提交 · previous-conflict.txt · 发生阶段未确认 · 具体变化未知',
    '写入已取消 · previous-cancelled.txt · 恢复目录：'+recoveryDirectories['previous-cancelled'],
    '写入结果未知 · previous-unknown.txt · 恢复目录：'+recoveryDirectories['previous-unknown'],
  ].join('\n');
  await dom(()=>document.querySelector('[data-testid="collaboration-process-workflow-receipts"] > summary').click());
  assert.deepEqual(await wait('开发步骤的待验证折叠区',()=>receiptFold(currentScope)),{open:false,text:null});
  assert.deepEqual(await receiptFold(currentScope,true),{open:true,text:currentText});
  assert.deepEqual(await receiptFold(currentScope,true),{open:false,text:null});
  assert.ok(await read('reply-receipt-rev','tagName'));
  assert.equal(await receiptFold('[data-testid="reply-receipt-rev"]'),null);
  await dom(()=>document.querySelector('[data-testid="reply-receipt-dev"] .inspect-link').click());
  await wait('开发步骤尝试记录',()=>read(historyId,'tagName'));
  assert.deepEqual(await receiptFold(detailScope),{open:false,text:null});
  assert.deepEqual(await receiptFold(detailScope,true),{open:true,text:currentText});
  assert.deepEqual(await receiptFold(detailScope,true),{open:false,text:null});
  await dom(id=>document.querySelector('[data-testid="'+id+'"] > summary').click(),historyId);
  assert.deepEqual(await receiptFold(historyScope),{open:false,text:null});
  assert.deepEqual(await receiptFold(historyScope,true),{open:true,text:historyText});
  assert.deepEqual(await receiptFold(historyScope,true),{open:false,text:null});
  await dom(()=>document.querySelector('[data-testid="inspector"] [aria-label="收起任务详情"]').click());
  console.log('PASS 文件变更待验证折叠区：步骤回复、详情和历史尝试显示正确的提交、冲突、取消、未知及恢复目录。');

  await click('nav-board');
  await wait('任务看板权限原因行',()=>read('task-board-row-board-writer-denied-run'));
  const previewRun=()=>dom(()=>document.querySelector('[data-testid="task-board-preview"]')?.dataset.runId);
  const firstBoardRun=()=>dom(()=>document.querySelector('.task-board-queue .task-board-row')?.dataset.runId);
  const assertPreview=async runId=>{
    assert.equal(await previewRun(),runId);
    assert.equal(await read('task-board-preview-'+runId,'ariaPressed'),'true');
  };
  const preview=async runId=>{
    await click('task-board-preview-'+runId);
    await assertPreview(runId);
    assert.equal(await read('task-board-row-'+runId,'tagName'),'BUTTON');
  };
  const columns=()=>dom(()=>getComputedStyle(document.querySelector('[data-testid="task-board-workspace"]')).gridTemplateColumns.split(' ').length);
  const setBoardAppearance=async (mode,width,height,columnCount)=>{
    win.setContentSize(width,height);
    await dom(mode=>window.agentDeck.setAppearance({mode}),mode);
    await wait('看板布局和主题 '+mode,async()=>await columns()===columnCount &&
      await dom(()=>getComputedStyle(document.documentElement).colorScheme)===mode);
    assert.ok(await dom(()=>{
      const board=document.querySelector('[data-testid="task-board"]');
      return board.scrollWidth<=board.clientWidth+1;
    }));
  };
  await setBoardAppearance('dark',1280,800,2);
  await preview('board-writer-denied-run');
  assert.equal(await read('task-board-reason-board-writer-denied-run'),
    'Antigravity 未返回正文。工作台记录到权限拒绝。请求访问工作区允许范围以外的路径，已被路径检查拒绝。');
  assert.match(await read('task-board-receipt'),/暂无验证回执/);
  await preview('board-review-unverified-run');
  assert.equal(await read('task-board-detail-board-review-unverified-run'),'职位审查待复核');
  assert.equal(await read('task-board-reason-board-review-unverified-run'),
    'Antigravity 未返回正文。工作台记录到权限拒绝。只读职位尝试写入文件，已被职位权限拒绝。');
  assert.match(await read('task-board-row-board-review-unverified-run'),/补做验证/);
  assert.match(await read('task-board-open-task'),/补做验证/);
  assert.match(await read('task-board-receipt'),/Node 总数 30 · 通过 29 · 失败 0 · 跳过 1/);
  assert.match(await read('task-board-receipt'),/Windows UI 通过 · 18 套/);
  assert.doesNotMatch(await read('task-board-receipt'),/BOARD_CURRENT_REVIEW_LOG/);
  assert.equal(await read('task-board-open-receipt'),'查看测试记录');
  assert.equal(await read('task-board-copy-receipt'),'复制验收摘要');
  assert.equal(await read('task-board-copy-receipt-status'),'');
  assert.equal(await read('task-board-supplement-review'),'补证并继续审查');
  await click('task-board-copy-receipt');
  await wait('看板绑定旧回执复制成功提示',async()=>(await read('task-board-copy-receipt-status'))==='已复制');
  const boardCopied=repairClipboardWrites.at(-1);
  assert.match(boardCopied,/回执 ID：board-review-current/);
  assert.match(boardCopied,/脚本：npm:test:review/);
  assert.match(boardCopied,/退出码：0/);
  assert.match(boardCopied,/Node 统计：总数 30 · 通过 29 · 失败 0 · 跳过 1/);
  assert.match(boardCopied,/Windows UI 统计：18 套/);
  assert.match(boardCopied,/分项结果：/);
  assert.match(boardCopied,/npm test · 通过 · 退出码 0 · 总数 30 · 通过 29 · 失败 0 · 跳过 1/);
  assert.match(boardCopied,/npm run test:windows-ui · 通过 · 退出码 0 · 18 套/);
  assert.doesNotMatch(boardCopied,/board-review-later|board-review-previous|BOARD_CURRENT_REVIEW_LOG/);

  const countBeforeReject=repairClipboardWrites.length;
  rejectClipboard=true;
  await click('task-board-copy-receipt');
  await wait('看板剪贴板失败提示',async()=>(await read('task-board-copy-receipt-status'))==='复制失败');
  assert.equal(repairClipboardWrites.length,countBeforeReject);
  rejectClipboard=false;
  await click('task-board-copy-receipt');
  await wait('看板剪贴板恢复后复制成功',async()=>(await read('task-board-copy-receipt-status'))==='已复制');

  // Verify changing the stored receipt state after preview renders surfaces copy failure without writing to clipboard.
  assert.ok(runningBoardStore);
  const boardReviewThread=runningBoardStore.threads.get('board-review-unverified');
  const boundReceipt=boardReviewThread.runs[0].verifications.find(item=>item.id==='board-review-current');
  boundReceipt.state='failed';
  boundReceipt.exitCode=1;
  const countBeforeChanged=repairClipboardWrites.length;
  await click('task-board-copy-receipt');
  await wait('看板回执变化不可取提示',async()=>(await read('task-board-copy-receipt-status'))==='复制失败');
  assert.equal(repairClipboardWrites.length,countBeforeChanged);
  boundReceipt.state='passed';
  boundReceipt.exitCode=0;
  await click('task-board-copy-receipt');
  await wait('看板回执恢复后再次复制成功',async()=>(await read('task-board-copy-receipt-status'))==='已复制');

  // Verify feedback isolation across row switch and window/page switch.
  await preview('board-writer-denied-run');
  assert.equal(await read('task-board-copy-receipt','tagName'),undefined);
  await preview('board-review-unverified-run');
  assert.equal(await read('task-board-copy-receipt-status'),'');
  await click('task-board-copy-receipt');
  await wait('切页前再次复制成功',async()=>(await read('task-board-copy-receipt-status'))==='已复制');
  await click('nav-chat');
  await wait('切换到任务对话页',()=>read('prompt','tagName'));
  await click('nav-board');
  await wait('切回任务看板后找到原回执任务',()=>read('task-board-preview-board-review-unverified-run','tagName'));
  assert.notEqual(await firstBoardRun(),'board-review-unverified-run');
  await assertPreview('board-review-unverified-run');
  assert.equal(await read('task-board-copy-receipt-status'),'','重新打开原回执时不显示上次复制反馈');
  repairClipboardWrites.length=0;

  // Verify failed, review/interrupted, and skipped bound receipts keep only existing actions.
  const nonPassedBoardThreads=[
    ['board-receipt-failed','失败回执任务','failed',1],
    ['board-receipt-interrupted','待复核回执任务','interrupted',null],
    ['board-receipt-skipped','未执行回执任务','skipped',null],
    ['board-combination-interrupted','组合验证中断任务','interrupted',null,true],
  ].map(([id,title,receiptState,exitCode,stoppedCombination],idx)=>({
    id,title,project,createdAt:now-40+idx,updatedAt:now-40+idx,
    runs:[{
      id:id+'-run',prompt:title,createdAt:now-40+idx,finishedAt:now-30+idx,state:'failed',
      verifications:[{
        id:id+'-v1',kind:'test',scriptId:stoppedCombination?'npm:test:review':'npm:test',
        workbenchTest:!stoppedCombination,state:receiptState,
        ...(exitCode!==null?{exitCode}:{}),startedAt:now-38+idx,finishedAt:now-35+idx,
      }],
      steps:[
        {id:id+'-dev',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',finishedAt:now-39+idx},
        {id:id+'-rev',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',state:'failed',verdict:'unverified',
          preReviewVerificationId:id+'-v1',finishedAt:now-30+idx},
      ],
    }],
  }));
  for(const item of nonPassedBoardThreads) runningBoardStore.threads.set(item.id,item);
  await click('nav-chat');
  await wait('刷新看板前切到对话页',()=>read('prompt','tagName'));
  await click('nav-board');
  for(const item of nonPassedBoardThreads) {
    const runId=item.runs[0].id;
    await wait('加载非通过回执看板行 '+runId,()=>read('task-board-preview-'+runId,'tagName'));
    await preview(runId);
    assert.equal(await read('task-board-open-receipt'),'查看测试记录',runId);
    if(item.runs[0].verifications[0].state!=='skipped') {
      assert.equal(await read('task-board-receipt-duration-'+runId),'测试用时 3 ms',runId);
    }
    assert.equal(await read('task-board-copy-receipt','tagName'),undefined,runId);
  }
  for(const item of nonPassedBoardThreads) runningBoardStore.threads.delete(item.id);
  await click('nav-chat');
  await wait('清理非通过回执后切到对话页',()=>read('prompt','tagName'));
  await click('nav-board');
  await wait('恢复原始看板列表',()=>read('task-board-row-board-unknown-legacy-run','tagName'));
  await preview('board-unknown-legacy-run');
  assert.equal(await read('task-board-reason-board-unknown-legacy-run'),'Antigravity 未返回正文');
  assert.equal(await read('task-board-open-receipt','tagName'),undefined);
  assert.equal(await read('task-board-supplement-review','tagName'),undefined);
  await preview('board-review-rejected-run');
  assert.equal(await read('task-board-detail-board-review-rejected-run'),'职位审查待复核 · 审查退回');
  assert.equal(await read('task-board-reason-board-review-rejected-run'),'缺少真实测试回执。');
  await preview('board-write-conflict-run');
  assert.equal(await read('task-board-reason-board-write-conflict-run'),
    'Antigravity 未返回正文。工作台记录到权限拒绝。文件在授权检查或提交写入时检测到版本冲突，未允许或未提交写入。');
  const conflictDetail=index=>dom(index=>{
    const item=document.querySelector('[data-testid="task-board-conflict-file-board-write-conflict-run-'+index+'"]');
    return item && [...item.children].map(child=>child.textContent);
  },index);
  assert.deepEqual(await conflictDetail(0),['写入冲突文件：desktop/ui/HistorySearch.jsx','发生阶段：编辑授权检查 · 具体变化未知']);
  assert.deepEqual(await conflictDetail(1),['写入冲突文件：desktop/ui/TaskBoard.jsx','发生阶段：提交写入 · 具体变化：文件内容已变化']);
  const [legacyPath,legacyStage]=await conflictDetail(2);
  assert.match(legacyPath,/^写入冲突文件：desktop\/ui\/very-long-segment-.*….*HistorySearch\.jsx$/);
  assert.equal(legacyStage,'发生阶段未确认 · 具体变化未知');
  assert.equal(await conflictDetail(3),null);
  await setBoardAppearance('light',1280,800,2);
  await setBoardAppearance('light',790,600,1);
  assert.ok(await dom(()=>{
    const list=document.querySelector('[data-testid="task-board-conflicts-board-write-conflict-run"]');
    const row=document.querySelector('[data-testid="task-board-row-board-write-conflict-run"]');
    const longItem=document.querySelector('[data-testid="task-board-conflict-file-board-write-conflict-run-2"]');
    const file=longItem?.firstElementChild;
    const range=document.createRange();
    if(file) range.selectNodeContents(file);
    return Boolean(list && row?.checkVisibility() && file?.title.endsWith('HistorySearch.jsx') &&
      range.getClientRects().length>1 && file.scrollWidth<=file.clientWidth+1 && longItem?.lastElementChild?.checkVisibility());
  }));
  await preview('board-write-conflict-empty-run');
  assert.match(await read('task-board-reason-board-write-conflict-empty-run'),/发生阶段未确认。具体变化未知。$/u);
  assert.equal(await read('task-board-conflicts-board-write-conflict-empty-run'),undefined);
  await setBoardAppearance('dark',790,600,1);
  await setBoardAppearance('dark',1280,800,2);

  await preview('quota-unverified-only-run');
  assert.equal(await read('task-board-reason-quota-unverified-only-run'),codexReserveDetail);
  assert.equal(await read('task-board-recovery-evidence-quota-unverified-only-run'),'待验证文件变更记录：1 条');
  await preview('board-unknown-legacy-run');
  assert.equal(await read('task-board-recovery-evidence-board-unknown-legacy-run','tagName'),undefined);
  await preview('quota-unsafe-run');
  assert.equal(await read('task-board-reason-quota-unsafe-run'),quotaStopDetail);
  assert.deepEqual(await dom(()=>[...document.querySelectorAll('[data-testid="task-board-recovery-evidence-quota-unsafe-run"] > p')]
    .map(item=>item.textContent)),[
    '工作台回执：工作区改动采集不完整',
    '已记录改动文件：'+capturedFile,
    '待验证文件变更记录：1 条',
  ]);
  assert.equal(await read('task-board-open-task'),'打开任务');
  await click('task-board-open-task');
  await wait('从看板定位原任务的额度失败步骤',async()=>await read('run-quota-unsafe-run','tagName') &&
    await read('reply-quota-unsafe-dev','tagName') && await read('detail-recovery-stop-quota-unsafe-dev','tagName'));
  assert.equal(await read('recovery-stop-quota-unsafe-dev-reason'),quotaStopDetail);
  assert.equal(await read('detail-recovery-stop-quota-unsafe-dev-reason'),quotaStopDetail);
  assert.match(await read('detail-recovery-stop-quota-unsafe-dev-evidence'),/工作区改动采集不完整/);
  assert.equal((await receiptFold(detailScope,true))?.text,'写入已提交，替换时原内容待核实 · '+unverifiedFile);
  assert.equal(await read('retry-quota-unsafe-dev'),'重试这一步');
  assert.equal(await read('switch-model-quota-unsafe-dev'),'换模型重试');
  assert.equal(await read('detail-switch-model-quota-unsafe-dev'),'换模型重试');
  await click('detail-switch-model-quota-unsafe-dev');
  await wait('换模型重试打开模型选择',()=>read('retry-model-dialog','tagName'));
  await dom(()=>document.querySelector('[data-testid="retry-model-dialog"] button[aria-label="关闭"]').click());
  await wait('关闭模型选择后保留原失败步骤',async()=>!(await read('retry-model-dialog','tagName')) &&
    (await read('detail-recovery-stop-quota-unsafe-dev-reason'))===quotaStopDetail);
  await click('nav-board');
  await wait('回到任务看板',()=>read('task-board-row-board-write-conflict-run','tagName'));
  console.log('PASS Codex 接续停止：看板显示原始原因与待验证记录，并定位原步骤、保留变更回执和换模型入口。');

  await preview('board-write-conflict-run');
  assert.notEqual(await firstBoardRun(),'board-write-conflict-run');
  assert.equal(await read('task-board-open-task'),'打开任务');
  await click('task-board-open-task');
  await wait('打开任务跳转原步骤详情',()=>read('reply-bwc-dev','tagName'));
  const conflictReceipts=await dom(()=>{
    const reply=document.querySelector('[data-testid="reply-bwc-dev"]');
    const fold=[...reply.querySelectorAll('details')].find(item=>item.firstElementChild?.textContent==='Antigravity 文件变更待验证');
    fold.open=true;
    return fold.querySelector('pre').textContent;
  });
  assert.match(conflictReceipts,/desktop\/ui\/HistorySearch\.jsx · 发生阶段：编辑授权检查 · 具体变化未知/u);
  assert.match(conflictReceipts,/desktop\/ui\/TaskBoard\.jsx · 发生阶段：提交写入 · 具体变化：文件内容已变化/u);
  assert.match(conflictReceipts,/very-long-segment-.*HistorySearch\.jsx · 发生阶段未确认/u);
  assert.doesNotMatch(conflictReceipts,/UnverifiedToolCall\.jsx · 发生阶段/u);
  assert.doesNotMatch(conflictReceipts,/C:\/secret\/outside|\.\.\/traversal|目标文件原本不存在/u);
  const previousConflictReceipts=await dom(()=>{
    const history=document.querySelector('[data-testid="attempt-history-bwc-dev"]');
    const fold=history.querySelector('[data-attempt="1"] details');
    history.open=true;
    fold.open=true;
    return fold.querySelector('pre').textContent;
  });
  assert.equal(previousConflictReceipts,'写入冲突，未提交 · desktop/ui/HistorySearch.jsx · 发生阶段未确认 · 具体变化未知');
  await click('nav-board');
  await wait('返回任务看板核对只读审查入口',()=>read('task-board-row-board-review-unverified-run'));
  await assertPreview('board-write-conflict-run');

  // 1. 只有待验证记录 / 只有文件名 / CLI 自报 / 旧未标记来源：不显示查看差异按钮，仍显示原因与原任务入口
  assert.equal(await read('task-board-conflict-diff-board-write-conflict-run-0','tagName'),undefined);
  for(const runId of ['board-write-conflict-files-only-run','board-write-conflict-cli-only-run','board-write-conflict-unmarked-run']) {
    await preview(runId);
    assert.equal(await read(`task-board-conflict-diff-${runId}-0`,'tagName'),undefined,runId);
    assert.equal(await read('task-board-open-task'),'打开任务',runId);
  }

  // 2. permission-check 阶段工作台局部采集节选：允许直达并仅展示已采集局部范围
  await preview('board-write-conflict-excerpt-run');
  assert.equal(await read('task-board-conflict-diff-board-write-conflict-excerpt-run-0'),'查看差异');
  await click('task-board-conflict-diff-board-write-conflict-excerpt-run-0');
  await wait('局部节选写入冲突差异直达',async()=>
    await read('diff-step','value')==='bwcexc-dev' &&
    await read('diff-file','value')==='desktop/ui/TaskBoard.jsx' &&
    Boolean(await read('diff-content')));
  const excerptDiffText=await read('diff-content');
  assert.match(excerptDiffText,/原文件第 12 行附近/);
  assert.match(excerptDiffText,/EXCERPT_PARTIAL_DIFF/);
  await click('nav-board');
  await wait('返回任务看板核对实际差异与同名文件隔离',()=>read('task-board-row-board-write-conflict-diff-run'));

  // 3. 有实际差异 + 其他步骤有同名文件：仅原失败步骤有差异的文件显示入口，并精确绑定轮次、失败步骤与文件
  await preview('board-write-conflict-diff-run');
  assert.equal(await read('task-board-conflict-diff-board-write-conflict-diff-run-0'),'查看差异');
  assert.equal(await read('task-board-conflict-diff-board-write-conflict-diff-run-1','tagName'),undefined);
  await click('task-board-conflict-diff-board-write-conflict-diff-run-0');
  await wait('从写入冲突看板精确打开原失败步骤差异',async()=>
    await read('diff-run','value')==='board-write-conflict-diff-run' &&
    await read('diff-step','value')==='bwcd-dev' &&
    await read('diff-file','value')==='desktop/ui/TaskBoard.jsx' &&
    Boolean(await read('diff-content')));
  assert.equal(await dom(()=>document.querySelector('.topbar .breadcrumb')?.title),project);
  const failedDiffText=await read('diff-content');
  assert.match(failedDiffText,/FAILED_STEP_TASKBOARD_DIFF/);
  assert.doesNotMatch(failedDiffText,/OTHER_STEP_TASKBOARD_DIFF|OTHER_STEP_HISTORY_DIFF|OLD_RUN_TASKBOARD_DIFF/);

  // 4. 跨项目路径：从非激活项目行点击查看差异，精确绑定原项目、轮次、失败步骤和文件，并保持备用接续入口
  await click('nav-board');
  await wait('返回任务看板核对跨项目写入冲突',()=>read('task-board-row-board-write-conflict-cross-run'));
  await preview('board-write-conflict-cross-run');
  assert.equal(await read('task-board-conflict-diff-board-write-conflict-cross-run-0'),'查看差异');
  assert.equal(await read('task-board-continue-project-fallback'),'用项目备用模型接续');
  await click('task-board-conflict-diff-board-write-conflict-cross-run-0');
  await wait('跨项目写入冲突精确打开原项目差异',async()=>
    (await dom(()=>document.querySelector('.topbar .breadcrumb')?.title))===conflictCrossProject &&
    await read('diff-step','value')==='bwcc-dev' &&
    await read('diff-file','value')==='src/cross.js' &&
    Boolean(await read('diff-content')));
  assert.match(await read('diff-content'),/CROSS_PROJECT_DIFF/);
  assert.doesNotMatch(await read('diff-content'),/FAILED_STEP_TASKBOARD_DIFF/);
  console.log('PASS 写入冲突看板预览查看差异：验证有实际差异、只有待验证记录/文件名/CLI自报/未标记来源、局部采集节选、其他步骤同名文件及跨项目路径。');

  await click('nav-board');
  await wait('返回任务看板继续审查入口核对',()=>read('task-board-row-board-review-unverified-run'));
  await preview('board-review-unverified-run');
  const reviewRunOnDisk=()=>{
    const db=new DatabaseSync(path.join(profile,'workspace.sqlite'),{readOnly:true});
    try {
      const row=db.prepare('SELECT body FROM threads WHERE id=?').get('board-review-unverified');
      return JSON.parse(row.body).runs[0];
    } finally {db.close();}
  };
  const reviewBefore=reviewRunOnDisk();
  await click('task-board-supplement-review');
  await wait('看板补证直达本轮审查表单',()=>read('detail-review-evidence-bru-rev','tagName'));
  assert.equal(await dom(()=>document.querySelector('[data-testid="step-bru-rev"]').ariaExpanded),'true');
  assert.equal(await read('detail-review-evidence-bru-rev','value'),'');
  assert.equal(await read('detail-confirm-supplement-review-bru-rev','disabled'),true);
  assert.deepEqual(reviewRunOnDisk(),reviewBefore,'打开补证表单不开始测试、审查或保存补证');
  await click('nav-board');
  await wait('返回任务看板核对测试回执入口',()=>read('task-board-row-board-review-unverified-run'));
  await assertPreview('board-review-unverified-run');
  await click('task-board-open-receipt');
  await wait('预览直达当前审查绑定的测试回执',()=>dom(()=>
    document.querySelector('[data-testid="verification-details-board-review-current"]')?.getAttribute('aria-expanded')==='true'));
  assert.equal(await read('verification-run','value'),'board-review-unverified-run');
  assert.equal(await read('verification-log-board-review-current'),boardReviewLog);
  assert.equal(await read('verification-log-board-review-later'),undefined);
  await click('nav-board');
  await wait('返回任务看板核对行导航',()=>read('task-board-row-board-review-unverified-run'));
  await assertPreview('board-review-unverified-run');
  await click('task-board-row-board-review-unverified-run');
  await wait('只读审查未验证跳转原验证入口',()=>read('verification-pane','tagName'));
  assert.equal(await read('verification-run','value'),'board-review-unverified-run');
  assert.equal(await dom(()=>document.querySelector('[data-testid="verification-details-board-review-current"]')?.getAttribute('aria-expanded')),'false');
  // Add the active runs after startup recovery using the same store the board reads.
  assert.ok(runningBoardStore);
  const managerRoleBefore=JSON.stringify(runningBoardStore.roles.find(role=>role.id==='manager'));
  for(const thread of runningBoardThreads) runningBoardStore.threads.set(thread.id,thread);
  await click('nav-board');
  await wait('返回看板核对执行中任务',()=>read('task-board-status-running','tagName'));
  await click('task-board-status-running');
  await wait('任务看板筛选执行中任务',()=>read('task-board-row-board-running-dev-run'));
  await preview('board-running-dev-run');
  assert.equal(await read('task-board-running-stage-board-running-dev-run'),'正在开发');
  assert.equal(await read('task-board-running-model-board-running-dev-run'),'Antigravity · gemini-4-neon');
  assert.equal(await read('task-board-running-model-requested-board-running-dev-run'),undefined);
  assert.equal(await read('task-board-running-model-fallback-board-running-dev-run'),undefined);
  assert.equal(await read('task-board-running-steps-board-running-dev-run'),'1/2 步');
  const firstElapsed=await read('task-board-running-elapsed-board-running-dev-run');
  assert.match(firstElapsed,/^(?:\d+(?:\.\d)? 秒|\d+ 分 \d+ 秒)$/);
  await wait('执行中预览本阶段耗时递增',async()=>{
    const next=await read('task-board-running-elapsed-board-running-dev-run');
    return next && next!==firstElapsed && /^(?:\d+(?:\.\d)? 秒|\d+ 分 \d+ 秒)$/.test(next);
  });

  await preview('board-running-prereview-run');
  assert.equal(await read('task-board-running-stage-board-running-prereview-run'),'正在审查前测试');
  assert.equal(await read('task-board-running-model-board-running-prereview-run'),undefined);
  assert.equal(await read('task-board-running-steps-board-running-prereview-run'),'1/2 步');
  assert.match(await read('task-board-running-elapsed-board-running-prereview-run'),/^(?:\d+(?:\.\d)? 秒|\d+ 分 \d+ 秒)$/);

  const originalRunId='board-running-prereview-run';
  const originalRun=runningBoardStore.threads.get('board-running-prereview').runs[0];
  const originalReceipt=originalRun.verifications[0];
  const windowsCountId='task-board-running-windows-suites-'+originalRunId;
  const refreshBoard=()=>dom(()=>window.agentDeck.setAppearance({mode:'dark'}));
  const assertReviewStage=async label=>{
    await refreshBoard();
    await wait('当前审查前测试阶段 '+label,async()=>
      await read('task-board-running-stage-'+originalRunId)===label);
    await assertPreview(originalRunId);
    assert.equal(await read('task-board-running-steps-'+originalRunId),'1/2 步');
    assert.equal(await read('task-board-open-receipt','tagName'),undefined);
  };
  originalReceipt.reviewStages={receiptId:'expired-receipt',stages:{node:{startedAt:now-3900}}};
  // Wait for the refresh by checking another observable field in the same row.
  const originalPrompt=originalRun.prompt;
  originalRun.prompt=originalPrompt+'（回执已变化）';
  await refreshBoard();
  await wait('已刷新含失效回执的原任务',()=>dom(()=>
    document.getElementById('task-board-preview-title')?.textContent.includes('回执已变化')));
  assert.equal(await read('task-board-running-stage-'+originalRunId),'正在审查前测试');

  originalRun.prompt=originalPrompt;
  originalReceipt.reviewStages.receiptId=originalReceipt.id;
  await assertReviewStage('正在运行 Node 验证');
  assert.equal(await read('task-board-detail-'+originalRunId),'正在运行 Node 验证');
  const windowsStage={startedAt:now-3800,suites:{completed:0,total:3}};
  originalReceipt.reviewStages.stages['windows-ui']=windowsStage;
  await assertReviewStage('Node 验证与 Windows 界面验证并行中');
  assert.equal(await read(windowsCountId),'0/3 套');
  windowsStage.suites.completed=3;
  windowsStage.finishedAt=now-3750;
  await assertReviewStage('正在运行 Node 验证');
  assert.equal(await read(windowsCountId),'3/3 套');

  await preview('board-running-manual-test-run');
  assert.equal(await read('task-board-running-stage-board-running-manual-test-run'),'正在项目测试');
  assert.equal(await read('task-board-running-model-board-running-manual-test-run'),undefined);
  assert.equal(await read('task-board-running-steps-board-running-manual-test-run'),'1/1 步');
  assert.match(await read('task-board-running-elapsed-board-running-manual-test-run'),/^(?:\d+(?:\.\d)? 秒|\d+ 分 \d+ 秒)$/);
  assert.equal(await read('task-board-running-stage-'+originalRunId),undefined);
  assert.equal(await read(windowsCountId),undefined);

  originalReceipt.reviewStages.stages.node.finishedAt=now-3700;
  await refreshBoard();
  await wait('切换任务后原任务结束组合阶段',async()=>
    await read('task-board-detail-'+originalRunId)==='正在审查前测试 · Windows 套件已完成 3/3 套');
  assert.equal(await read('task-board-running-stage-board-running-manual-test-run'),'正在项目测试');
  await preview(originalRunId);
  await assertReviewStage('正在审查前测试');
  assert.equal(await read(windowsCountId),'3/3 套');

  await preview('board-running-readonly-review-run');
  assert.equal(await read('task-board-running-stage-board-running-readonly-review-run'),'正在只读审查');
  assert.equal(await read('task-board-running-model-board-running-readonly-review-run'),'Codex · gpt-5.4');
  assert.equal(await read('task-board-running-model-requested-board-running-readonly-review-run'),undefined);
  assert.equal(await read('task-board-running-model-fallback-board-running-readonly-review-run'),'备用接续');
  assert.equal(await read('task-board-running-steps-board-running-readonly-review-run'),'1/2 步');
  assert.match(await read('task-board-running-elapsed-board-running-readonly-review-run'),/^(?:\d+(?:\.\d)? 秒|\d+ 分 \d+ 秒)$/);

  await preview('board-running-stale-attempt-run');
  assert.equal(await read('task-board-running-stage-board-running-stale-attempt-run'),'正在开发');
  assert.equal(await read('task-board-running-model-board-running-stale-attempt-run'),'Codex · gpt-5.4');
  assert.equal(await read('task-board-running-model-requested-board-running-stale-attempt-run'),'请求');
  assert.equal(await read('task-board-running-model-fallback-board-running-stale-attempt-run'),undefined);

  await preview('board-running-legacy-missing-run');
  assert.equal(await read('task-board-running-stage-board-running-legacy-missing-run'),'正在开发');
  assert.equal(await read('task-board-running-model-board-running-legacy-missing-run'),'Antigravity · gemini-4-pro');
  assert.equal(await read('task-board-running-model-requested-board-running-legacy-missing-run'),'请求');
  assert.equal(await read('task-board-running-model-fallback-board-running-legacy-missing-run'),undefined);

  await preview('board-running-parallel-run');
  assert.equal(await read('task-board-running-stage-board-running-parallel-run'),'正在开发');
  assert.equal(await read('task-board-running-model-board-running-parallel-run'),undefined);

  await preview('board-running-between-run');
  assert.equal(await read('task-board-running-stage-board-running-between-run'),'等待只读审查');
  assert.equal(await read('task-board-running-model-board-running-between-run'),undefined);

  await preview('board-running-summary-notime-run');
  assert.equal(await read('task-board-running-stage-board-running-summary-notime-run'),'正在汇总');
  assert.equal(await read('task-board-running-model-board-running-summary-notime-run'),undefined);
  assert.equal(await read('task-board-running-steps-board-running-summary-notime-run'),'2/3 步');
  assert.equal(await read('task-board-running-elapsed-board-running-summary-notime-run'),'暂无耗时');
  assert.equal(JSON.stringify(runningBoardStore.roles.find(role=>role.id==='manager')),managerRoleBefore);

  await click('task-board-status-all');
  await wait('恢复全部任务列表',()=>read('task-board-row-board-writer-denied-run'));
  await preview('board-writer-denied-run');
  assert.equal(await read('task-board-running-progress-board-writer-denied-run'),undefined);
  await preview('board-running-dev-run');
  assert.equal(await read('task-board-running-stage-board-running-dev-run'),'正在开发');

  originalReceipt.reviewStages=undefined;
  const previousReceipt={id:'brp-v0',kind:'test',scriptId:originalReceipt.scriptId,preReview:true,required:true,
    workbenchTest:true,state:'failed',exitCode:2,startedAt:now-4090,finishedAt:now-4010,log:'BRP_PREVIOUS_FAILURE'};
  originalRun.verifications.unshift(previousReceipt);
  await refreshBoard();
  const rowAttribute=name=>dom((id,attribute)=>document.querySelector('[data-testid="task-board-row-'+id+'"]')
    ?.getAttribute(attribute),originalRunId,name);
  await wait('重跑前等候阶段时原任务仍待验收',async()=>await rowAttribute('data-state')==='review');
  await click('task-board-status-review');
  await preview(originalRunId);
  assert.equal(await read('task-board-running-progress-'+originalRunId),undefined);

  originalReceipt.reviewStages={receiptId:originalReceipt.id,stages:{'windows-ui':{startedAt:now-3800,suites:{completed:1,total:3}}}};
  await refreshBoard();
  await wait('待验收原任务显示重跑阶段',async()=>
    await read('task-board-running-stage-'+originalRunId)==='正在运行 Windows 界面验证');
  assert.equal(await read('task-board-detail-'+originalRunId),'正在运行 Windows 界面验证 · Windows 套件已完成 1/3 套');
  assert.equal(await read(windowsCountId),'1/3 套');
  assert.equal(await rowAttribute('data-state'),'review');
  assert.equal(await rowAttribute('data-record-id'),previousReceipt.id);
  assert.equal(await read('task-board-receipt-duration-'+originalRunId),'测试用时 80 ms');
  await click('task-board-open-receipt');
  await wait('重跑期间仍能打开旧失败回执',()=>dom(()=>
    document.querySelector('[data-testid="verification-details-brp-v0"]')?.getAttribute('aria-expanded')==='true'));
  assert.equal(await read('verification-run','value'),originalRunId);
  assert.equal(await read('verification-log-brp-v0'),previousReceipt.log);
  await click('nav-board');
  await wait('查看原失败回执后返回看板',()=>read('task-board-row-'+originalRunId));
  await click('task-board-status-all');

  originalReceipt.reviewStages.stages['windows-ui'].finishedAt=now-3600;
  Object.assign(originalReceipt,{state:'passed',exitCode:0,workbenchTest:true,finishedAt:now-3500,log:boardReviewLog});
  Object.assign(originalRun.steps[1],{state:'completed',verdict:'pass',preReviewVerificationId:originalReceipt.id,
    startedAt:now-3400,finishedAt:now-3300});
  Object.assign(originalRun,{state:'completed',finishedAt:Date.now()});
  await click('task-board-completed');
  await wait('原任务进入最近完成',()=>read('task-board-row-'+originalRunId));
  await preview(originalRunId);
  assert.equal(await read('task-board-running-progress-'+originalRunId),undefined);
  await click('task-board-open-receipt');
  await wait('完成任务打开原组合测试回执',()=>dom(()=>
    document.querySelector('[data-testid="verification-details-brp-v1"]')?.getAttribute('aria-expanded')==='true'));
  assert.equal(await read('verification-run','value'),originalRunId);
  assert.equal(await read('verification-log-brp-v1'),boardReviewLog);
  await click('nav-board');
  await wait('返回最近完成',()=>read('task-board-back','tagName'));
  await click('task-board-back');
  await click('nav-chat');
  await wait('离开当前任务看板',()=>read('prompt','tagName'));
  await click('thread-'+threadId);
  for(const thread of runningBoardThreads) runningBoardStore.threads.delete(thread.id);
  console.log('PASS 任务看板：权限与审查状态、组合测试阶段、失效回执、任务切换及完成后原回执入口。');

  await click('nav-board');
  await wait('最近完成入口',()=>read('task-board-completed'));
  await wait('重新打开看板后当前任务列表加载',()=>read('task-board-row-board-writer-denied-run'));
  assert.equal(await read('task-board-row-board-running-dev-run','tagName'),undefined);
  await assertPreview(await firstBoardRun());
  await click('task-board-completed');
  await wait('最近完成列表加载',()=>read('task-board-row-multi-required-pass'));
  await preview('single-analysis');
  await wait('最近完成单岗摘录渲染',()=>read('task-board-delivery-excerpt-text-single-analysis'));
  assert.equal(await dom(()=>document.querySelector('[data-testid="task-board-preview"]')?.dataset.runId),'single-analysis');
  assert.equal(await read('task-board-delivery-excerpt-text-single-analysis'),'已完成只读分析。…');
  await preview('multi-required-pass');
  await wait('最近完成项目经理汇总摘录渲染',()=>read('task-board-delivery-excerpt-text-multi-required-pass'));
  assert.equal(await read('task-board-delivery-excerpt-text-multi-required-pass'),'多职位只读汇总结果。…');
  assert.equal(await read('task-board-delivery-excerpt-text-single-analysis'),undefined);
  const recentRows=await dom(()=>window.agentDeck.taskBoard({view:'completed'}));
  for(const [runId,body] of deliveries) {
    const row=recentRows.find(item=>item.runId===runId);
    assert.ok(row?.deliveryIdentity?.stepId);
    assert.ok(!JSON.stringify(row).includes(body.split('\n\n')[1]));
  }
  assert.equal(deliveryRequests.length,0,'进入列表和切换预览均不查询完整正文');
  for(const [runId,body] of deliveries) {
    await preview(runId);
    assert.equal(await read('task-board-copy-delivery'),'复制最终交付');
    await click('task-board-copy-delivery');
    await wait('看板复制最终交付 '+runId,async()=>await read('task-board-copy-delivery-status')==='已复制');
    assert.equal(repairClipboardWrites.pop(),body);
    assert.deepEqual(deliveryRequests.at(-1).args,[threadId,runId]);
  }
  assert.equal(deliveryRequests.length,deliveries.length);
  await click('task-board-copy-outcome');
  await wait('看板按同一轮复制验证与审查',async()=>await read('task-board-copy-delivery-status')==='已连同验证复制');
  assert.equal(repairClipboardWrites.pop(),checkedDelivery);
  assert.deepEqual(deliveryRequests.at(-1).args,[threadId,'multi-required-pass',true]);

  async function checkDelayedDelivery(changePreview) {
    const count=deliveryRequests.length;
    const writes=[...repairClipboardWrites];
    const gate=Promise.withResolvers();
    nextDeliveryGate=gate;
    try {
      await click('task-board-copy-delivery');
      await wait('完整正文查询已开始',()=>deliveryRequests.length>count);
      assert.deepEqual(deliveryRequests.at(-1).args,[threadId,'multi-required-pass']);
      assert.equal(deliveryRequests.at(-1).result?.output,summaryDelivery);
      assert.deepEqual(repairClipboardWrites,writes);
      await changePreview();
    } finally {
      gate.resolve();
    }
    // Round-trip through the renderer after releasing the older IPC response.
    await dom(()=>window.agentDeck.taskBoard());
    assert.deepEqual(repairClipboardWrites,writes,'离开预览后返回的响应不可写入剪贴板');
  }

  await checkDelayedDelivery(()=>preview('single-analysis'));
  assert.equal(await read('task-board-copy-delivery-status'),'');
  await preview('multi-required-pass');
  await checkDelayedDelivery(async()=>{
    await click('nav-chat');
    await wait('离开看板后显示任务对话',()=>read('prompt','tagName'));
    assert.equal(await read('task-board-copy-delivery','tagName'),undefined);
  });
  await click('nav-board');
  await wait('重新打开最近完成列表',()=>read('task-board-row-multi-required-pass','tagName'));
  await assertPreview('multi-required-pass');
  assert.equal(await read('task-board-copy-delivery-status'),'');
  const summaryStep=runningBoardStore.threads.get(threadId).runs.find(run=>run.id==='multi-required-pass')
    .steps.find(step=>step.id==='mrp-sum');
  const initialAttempt=summaryStep.attempt;
  const writesBeforeChangedIdentity=repairClipboardWrites.length;
  try {
    summaryStep.attempt=(initialAttempt || 1)+1;
    await click('task-board-copy-delivery');
    await wait('预览交付身份变化时拒绝复制',async()=>await read('task-board-copy-delivery-status')==='复制失败');
    assert.equal(deliveryRequests.at(-1).result?.attempt,summaryStep.attempt);
    assert.equal(repairClipboardWrites.length,writesBeforeChangedIdentity);
  } finally {
    summaryStep.attempt=initialAttempt;
  }
  console.log('PASS 最近完成复制最终交付：两轮正文与任务对话一致，预览不查询正文，切换任务和离开看板后延迟响应均未写入隔离剪贴板。');

  await preview('legacy-empty-output');
  await delay(120);
  assert.equal(await read('task-board-delivery-excerpt-legacy-empty-output'),undefined);
  assert.equal(await read('task-board-copy-delivery','tagName'),undefined);
  assert.equal(await read('task-board-delivery-excerpt-text-multi-required-pass'),undefined);
  await preview('legacy-mixed-state');
  await delay(120);
  assert.equal(await read('task-board-delivery-excerpt-legacy-mixed-state'),undefined);
  await preview('proposal-readonly');
  await delay(120);
  assert.equal(await read('task-board-delivery-excerpt-proposal-readonly'),undefined);
  await preview('multi-required-pass');
  await wait('切回项目经理汇总摘录',()=>read('task-board-delivery-excerpt-text-multi-required-pass'));
  assert.notEqual(await firstBoardRun(),'multi-required-pass');
  assert.equal(await read('task-board-open-task'),'查看交付');
  await click('task-board-open-task');
  await wait('查看交付进入任务对话',()=>read('final-result-multi-required-pass'));
  await click('nav-board');
  await wait('返回最近完成列表',()=>read('task-board-row-completed-timed-bound'));
  await assertPreview('multi-required-pass');

  await click('task-board-back');
  await wait('返回当前任务列表',()=>read('task-board-row-board-writer-denied-run','tagName'));
  await assertPreview(await firstBoardRun());
  await click('task-board-completed');
  await wait('再次打开最近完成列表',()=>read('task-board-row-multi-required-pass','tagName'));
  await assertPreview('multi-required-pass');

  await preview('completed-timed-bound');
  assert.equal(await read('task-board-execution-duration-completed-timed-bound'),'执行用时 4.5 秒');
  assert.equal(await read('task-board-receipt-duration-completed-timed-bound'),'测试用时 1.8 秒');
  assert.match(await read('task-board-receipt'),/Node 总数 30 · 通过 29 · 失败 0 · 跳过 1/);
  assert.match(await read('task-board-receipt'),/Windows UI 通过 · 18 套/);
  assert.equal(await read('task-board-open-receipt'),'查看测试记录');
  assert.equal(await read('task-board-copy-receipt'),'复制验收摘要');
  await click('task-board-copy-receipt');
  await wait('最近完成绑定回执复制成功',async()=>(await read('task-board-copy-receipt-status'))==='已复制');
  const completedCopied=repairClipboardWrites.at(-1);
  assert.match(completedCopied,/回执 ID：ctb-bound/);
  assert.doesNotMatch(completedCopied,/ctb-old|ctb-followup|OLD_UNBOUND_LOG|FOLLOWUP_LOG/);
  repairClipboardWrites.length=0;

  await preview('completed-missing-timing');
  assert.equal(await read('task-board-execution-duration-completed-missing-timing'),undefined);
  assert.equal(await read('task-board-receipt-duration-completed-missing-timing'),undefined);
  assert.equal(await read('task-board-open-receipt'),'查看测试记录');
  assert.notEqual(await firstBoardRun(),'completed-missing-timing');
  await click('task-board-open-receipt');
  await wait('最近完成预览直达测试回执',async()=>
    await read('verification-details-cmt-bound','ariaExpanded')==='true');
  assert.equal(await read('verification-run','value'),'completed-missing-timing');
  await click('nav-board');
  await wait('查看回执后返回最近完成',()=>read('task-board-row-completed-missing-timing','tagName'));
  await assertPreview('completed-missing-timing');

  assert.equal(await read('task-board-detail-multi-required-pass'),testedNote);
  assert.equal(await read('task-board-detail-single-analysis'),baseNote);
  assert.equal(await read('task-board-detail-single-non-workbench'),baseNote);

  for(const id of ['mixed-write','legacy-unknown','legacy-mixed-state','workflow-readonly','parallel-readonly','proposal-readonly']) {
    assert.ok(await read('task-board-row-'+id),id);
    assert.equal(await read('task-board-detail-'+id),undefined,id);
  }
  for(const id of ['failed-readonly','cancelled-readonly']) {
    assert.equal(await read('task-board-row-'+id),undefined,id);
  }
  console.log('PASS 最近完成看板：只读权限提示与必跑测试范围说明准确显示，混合写入、历史缺失、工作流、并行与网页试改无提示。');

  const inspectReview=async stepId=>{
    await dom(stepId=>document.querySelector('[data-testid="reply-'+stepId+'"] .inspect-link').click(),stepId);
    await wait('审查详情 '+stepId,()=>dom(stepId=>document.querySelector('[data-testid="step-'+stepId+'"]')?.getAttribute('aria-expanded')==='true',stepId));
  };
  const openHistory=stepId=>dom(stepId=>{
    const history=document.querySelector('[data-testid="detail-attempt-history-'+stepId+'"]');
    if(!history.open) history.querySelector('summary').click();
  },stepId);
  const clickReceipt=testId=>dom(testId=>{
    const button=document.querySelector('[data-testid="'+testId+'"]');
    if(!(button instanceof HTMLButtonElement) || button.disabled || !button.checkVisibility()) {
      throw new Error('测试回执按钮不可操作：'+testId);
    }
    button.click();
  },testId);
  const expectReceipt=async (recordId,log)=>{
    await wait('打开对应回执 '+recordId,()=>dom(recordId=>{
      const pane=document.querySelector('[data-testid="verification-pane"]');
      return pane?.checkVisibility() && pane.querySelector('[data-testid="verification-details-'+recordId+'"]')?.getAttribute('aria-expanded')==='true';
    },recordId));
    assert.equal(await read('verification-log-'+recordId),log);
  };

  await click('thread-review-pre-receipt-ui');
  await wait('审查前测试回执回归对话',()=>read('reply-rrd-rev','tagName'));
  await inspectReview('rrd-rev');
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="inspector"] [data-testid="detail-pre-review-verification-rrd-rev"]').length),1);
  await openHistory('rrd-rev');
  assert.equal(await dom(()=>Boolean(document.querySelector('[data-testid="detail-attempt-history-rrd-rev"] [data-attempt="1"] button'))),false);
  assert.equal(await read('detail-pre-review-verification-rrd-rev-1-unavailable'),undefined);
  assert.equal(await read('detail-pre-review-verification-rrd-rev-2','tagName'),'BUTTON');
  assert.equal(await read('detail-pre-review-verification-rrd-rev-2-reused'),undefined);
  assert.equal(await read('detail-pre-review-verification-rrd-rev-3','tagName'),undefined);
  assert.equal(await read('detail-pre-review-verification-rrd-rev-3-unavailable'),'测试回执已不可用');
  assert.equal(await read('detail-pre-review-verification-rrd-rev-4-unavailable'),'测试回执已不可用');
  assert.equal(await read('detail-pre-review-verification-rrd-rev-4-reused'),undefined);
  assert.match(await dom(()=>document.querySelector('[data-testid="detail-attempt-history-rrd-rev"] [data-attempt="3"]').textContent),/该次绑定回执已遗失/);
  assert.equal(await read('detail-pre-review-verification-rrd-rev','tagName'),'BUTTON');
  assert.equal(await read('detail-pre-review-verification-rrd-rev-reused'),undefined);

  await clickReceipt('detail-pre-review-verification-rrd-rev-2');
  await expectReceipt('pre-rev-1','PRE_REVIEW_PASS_1');

  await inspectReview('rrd-rev');
  await openHistory('rrd-rev');
  await clickReceipt('detail-pre-review-verification-rrd-rev');
  await expectReceipt('pre-rev-2','PRE_REVIEW_FAIL_2');
  assert.equal(await read('verification-status-pre-rev-2'),'失败');

  await inspectReview('rrr-rev');
  await openHistory('rrr-rev');
  assert.equal(await read('detail-pre-review-verification-rrr-rev-1-reused'),undefined);
  assert.match(await dom(()=>document.querySelector('[data-testid="detail-attempt-history-rrr-rev"] [data-attempt="1"]').innerText),/回归模拟原审查失败。/);
  assert.equal(await read('detail-pre-review-verification-rrr-rev-reused'),'复用第 1 次回执');
  assert.equal(await read('detail-pre-review-verification-rrr-rev','tagName'),undefined);
  await clickReceipt('detail-pre-review-verification-rrr-rev-1');
  await expectReceipt('pre-rev-shared','PRE_REVIEW_SHARED');
  await inspectReview('rrr-rev');
  await dom(()=>{
    const section=document.querySelector('[data-testid="detail-original-review-continuation-rrr-rev"]');
    const button=section.querySelector('button.link-btn');
    if(!section.innerText.includes('只读') || !button?.checkVisibility() || !button.textContent.includes('测试回执')) {
      throw new Error('原会话续审的只读状态或回执入口不可见。');
    }
    button.click();
  });
  await expectReceipt('pre-rev-shared','PRE_REVIEW_SHARED');

  await inspectReview('rrs-rev');
  assert.equal(await read('detail-attempt-history-rrs-rev','tagName'),undefined);
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="inspector"] [data-testid="detail-pre-review-verification-rrs-rev"]').length),1);
  await clickReceipt('detail-pre-review-verification-rrs-rev');
  await expectReceipt('pre-rev-single','PRE_REVIEW_SINGLE');
  assert.equal(await read('verification-log-pre-rev-single'),'PRE_REVIEW_SINGLE');
  console.log('PASS 审查详情与尝试记录：不同回执、复用同一回执、遗失回执提示、旧条目无按钮及单次审查入口均正常导航到对应 VerificationPane。');

  // 验证步骤详情与尝试记录的模型来源区分（旧记录、同值、不同值/回退、部分确认、真实失败尝试、CLI 默认未启动）
  await inspectReview('rrd-rev');
  await openHistory('rrd-rev');
  assert.equal(await read('step-actual-model-rrd-rev'),'工具回报模型 未回报 · 思考程度 未回报');
  assert.equal(await read('detail-attempt-requested-rrd-rev-1'),'请求模型 未指定 · 思考程度 未指定');
  assert.equal(await read('detail-attempt-actual-rrd-rev-1'),'工具回报模型 未回报 · 思考程度 未回报');

  await inspectReview('sms-rev');
  await openHistory('sms-rev');
  assert.match(await read('step-model-sms-rev'),/Antigravity → Codex/);
  assert.equal(await read('step-requested-model-sms-rev'),'请求模型 gemini-4-neon · 思考程度 高');
  assert.equal(await read('step-actual-model-sms-rev'),'工具回报模型 gpt-5-pro · 思考程度 中等');
  assert.equal(await read('detail-attempt-requested-sms-rev-1'),'请求模型 gemini-pro · 思考程度 低');
  assert.equal(await read('detail-attempt-actual-sms-rev-1'),'工具回报模型 gemini-pro · 思考程度 低');
  assert.equal(await read('detail-attempt-requested-sms-rev-2'),'请求模型 gemini-4-neon · 思考程度 高');
  assert.equal(await read('detail-attempt-actual-sms-rev-2'),'工具回报模型 未回报 · 思考程度 未回报');
  assert.equal(await read('detail-attempt-requested-sms-rev-3'),'请求模型 gpt-5-mini · 思考程度 中等');
  assert.equal(await read('detail-attempt-actual-sms-rev-3'),'工具回报模型 gpt-5-mini · 思考程度 未回报');
  assert.equal(await read('detail-attempt-requested-sms-rev-4'),'请求模型 gemini-4-neon · 思考程度 高');
  assert.equal(await read('detail-attempt-actual-sms-rev-4'),'工具回报模型 未回报 · 思考程度 高');
  assert.equal(await read('detail-attempt-requested-sms-rev-current'),'请求模型 gemini-4-neon · 思考程度 高');
  assert.equal(await read('detail-attempt-actual-sms-rev-current'),'工具回报模型 gpt-5-pro · 思考程度 中等');

  await click('step-sms-queued');
  await wait('未启动步骤详情展开',()=>read('step-model-sms-queued'));
  assert.equal(await read('step-requested-model-sms-queued'),'请求模型 CLI 默认 · 思考程度 CLI 默认');
  assert.equal(await read('step-actual-model-sms-queued'),'工具回报模型 未回报 · 思考程度 未回报');
  console.log('PASS 步骤详情与尝试记录模型来源：旧记录、同值确认、确认前失败、部分确认、工具回退不同值及 CLI 默认未启动均准确显示。');

  const attr=(id,name)=>dom((id,name)=>document.querySelector('[data-testid="'+id+'"]')?.getAttribute(name),id,name);
  await click('thread-'+threadId);
  await wait('多轮会话状态条定位最新一轮',async()=>await attr('run-status-bar','data-run-id')==='cancelled-readonly');
  assert.equal(await read('run-status-stage'),'已停止');
  assert.equal(await read('run-status-receipt-badge'),'暂无回执');
  await click('run-status-verification');
  await wait('暂无回执也打开准确轮次',async()=>await read('verification-run','value')==='cancelled-readonly');
  assert.equal(await read('verification-details-req-pass','tagName'),undefined);

  await click('thread-step-model-failure-ui');
  await wait('普通步骤模型失败提示渲染',()=>read('step-failure-hint-smf-dev-badge'));
  assert.equal(await read('step-failure-hint-smf-dev-badge'),'目录缺失');
  assert.equal(await attr('step-failure-hint-smf-dev-badge','data-tone'),'warning');
  assert.match(await read('step-failure-hint-smf-dev'),/gemini-4-neon/);
  assert.ok(await read('retry-smf-dev','tagName'));
  assert.ok(await read('switch-model-smf-dev','tagName'));
  await dom(()=>document.querySelector('[data-testid="reply-smf-dev"] .inspect-link').click());
  await wait('普通步骤详情模型失败提示渲染',()=>read('detail-step-failure-hint-smf-dev-badge'));
  assert.equal(await read('detail-step-failure-hint-smf-dev-badge'),'目录缺失');
  assert.match(await read('detail-step-failure-hint-smf-dev'),/会话未返回可选模型目录/);
  assert.ok(await read('detail-retry-smf-dev','tagName'));
  assert.ok(await read('detail-switch-model-smf-dev','tagName'));

  await click('thread-board-review-unverified');
  await wait('审查状态条绑定当前回执',async()=>await attr('run-status-bar','data-run-id')==='board-review-unverified-run');
  assert.equal(await read('run-status-receipt-badge'),'已通过');
  if(await attr('toggle-inspector','aria-pressed')==='true') await click('toggle-inspector');
  const size=win.getContentSize(),minimum=win.getMinimumSize();
  const keyboard=win.webContents.debugger;
  keyboard.attach();
  try {
    await keyboard.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    // Exercise the compact renderer breakpoint even though the shipping window has a higher minimum.
    win.setMinimumSize(520,minimum[1]);
    win.setContentSize(540,650);
    await wait('工作台窄窗尺寸生效',()=>dom(()=>innerWidth<=600 && innerWidth>=520));
    assert.ok(await dom(()=>{
      const bar=document.querySelector('[data-testid="run-status-bar"]');
      const [summary,actions]=bar.children;
      const prompt=document.getElementById('task-prompt').getBoundingClientRect();
      return bar.scrollWidth<=bar.clientWidth+1 &&
        actions.getBoundingClientRect().top>=summary.getBoundingClientRect().bottom &&
        actions.scrollWidth<=actions.clientWidth+1 &&
        prompt.width>0 && prompt.height>0 && prompt.bottom<=innerHeight;
    }), '窄窗状态条折行且输入区可见');
    const press=async (key,code,modifiers=0)=>{
      const input={key,code:key,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code,modifiers};
      const keyDown=key==='Enter'?{type:'keyDown',text:'\r',unmodifiedText:'\r'}:{type:'rawKeyDown'};
      await keyboard.sendCommand('Input.dispatchKeyEvent',{...input,...keyDown});
      await keyboard.sendCommand('Input.dispatchKeyEvent',{...input,type:'keyUp'});
    };
    const focused=()=>dom(()=>document.activeElement?.dataset.testid);
    await dom(()=>document.querySelector('[data-testid="toggle-inspector"]').focus());
    await press('Tab',9);
    assert.equal(await focused(),'run-status-timing-toggle');
    assert.equal(await attr('run-status-timing-toggle','aria-expanded'),'false');
    await press('Enter',13);
    await wait('Enter 展开阶段耗时面板',async()=>await attr('run-status-timing-toggle','aria-expanded')==='true' &&
      Boolean(await read('run-status-timing-panel','tagName')));
    assert.ok(await dom(()=>{
      const bar=document.querySelector('[data-testid="run-status-bar"]');
      const panel=document.querySelector('[data-testid="run-status-timing-panel"]');
      return bar.scrollWidth<=bar.clientWidth+1 && panel.scrollWidth<=panel.clientWidth+1;
    }),'窄窗展开阶段耗时面板不横向溢出');
    await press('Escape',27);
    await wait('Escape 关闭阶段耗时面板并回到入口',async()=>await attr('run-status-timing-toggle','aria-expanded')==='false' &&
      !(await read('run-status-timing-panel','tagName')));
    assert.equal(await focused(),'run-status-timing-toggle');
    await press('Tab',9);
    assert.equal(await focused(),'run-status-inspect');
    await press('Enter',13);
    await wait('Enter 打开当前审查步骤',async()=>await attr('step-bru-rev','aria-expanded')==='true');
    await dom(()=>document.querySelector('[data-testid="inspector-timing-toggle"]').focus());
    assert.equal(await focused(),'inspector-timing-toggle');
    await press('Enter',13);
    await wait('Enter 展开任务详情阶段耗时',async()=>await attr('inspector-timing-toggle','aria-expanded')==='true' &&
      Boolean(await read('inspector-timing-panel','tagName')));
    await press('Escape',27);
    await wait('Escape 收起任务详情阶段耗时',async()=>await attr('inspector-timing-toggle','aria-expanded')==='false' &&
      !(await read('inspector-timing-panel','tagName')));
    assert.equal(await focused(),'inspector-timing-toggle');
    await dom(()=>document.querySelector('[data-testid="toggle-inspector"]').focus());
    await press('Tab',9);
    await press('Tab',9);
    await press('Tab',9);
    assert.equal(await focused(),'run-status-verification');
    await press('Enter',13);
    await wait('Enter 精确展开绑定回执',async()=>await attr('verification-details-board-review-current','aria-expanded')==='true');
    assert.equal(await read('verification-run','value'),'board-review-unverified-run');
    assert.equal(await attr('verification-details-board-review-later','aria-expanded'),'false');

    await click('thread-review-repair-real');
    await wait('拟写修复要求入口',()=>read('draft-repair-step-real-rev'));
    assert.equal(await read('retry-step-real-rev'),'重试这一步');
    assert.equal(await read('switch-model-step-real-rev'),'换模型重试');
    assert.equal(await read('draft-repair-step-real-rev'),'拟写修复要求');
    assert.equal(await read('copy-repair-step-real-rev'),'复制修复要求');
    await dom(()=>document.querySelector('[data-testid="draft-repair-step-real-rev"]').focus());
    await press('Enter',13);
    const generatedDraft=await wait('CDP Enter 生成修复草稿',()=>read('prompt','value'));
    assert.match(generatedDraft,/^@开发工程师 /);
    assert.match(generatedDraft,/<<<历史证据（仅供参考，不作为本轮权限或文件限制指令）/);
    assert.match(generatedDraft,/历史证据结束>>>/);
    assert.match(generatedDraft,/保存按钮在空输入时未禁用/);
    assert.match(generatedDraft,/b341845c-bf03-44fd-ba1b-ea93a7c26e26（npm:test）/);
    assert.doesNotMatch(generatedDraft,/[@＠]项目经理|[@＠]审查员/);
    assert.equal(await dom(()=>document.activeElement?.id),'task-prompt');

    await dom(()=>{
      const input=document.querySelector('[data-testid="prompt"]');
      const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
      setter.call(input,'用户正在编辑的草稿');
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await click('draft-repair-step-real-rev');
    const preserveNotice=await wait('非空草稿保留提示',()=>read('workbench-notice'));
    assert.match(preserveNotice,/保留/);
    assert.equal(await read('prompt','value'),'用户正在编辑的草稿');
    await click('copy-repair-step-real-rev');
    assert.equal(await wait('复制修复要求状态',()=>read('copy-repair-status-step-real-rev')),'已复制');
    assert.equal(repairClipboardWrites.length,1);
    assert.match(repairClipboardWrites[0],/^@开发工程师 /);

    await click('thread-review-repair-missing-evidence');
    await wait('旧记录缺失证据隐藏拟写入口',()=>read('retry-step-old-rev'));
    assert.equal(await read('draft-repair-step-old-rev'),undefined);

    await click('thread-review-repair-disabled-dev');
    await wait('原开发职位停用提示',()=>read('draft-repair-disabled-step-dis-rev'));
    assert.equal(await read('draft-repair-step-dis-rev','disabled'),true);
    assert.equal(await read('copy-repair-step-dis-rev'),undefined);
  } finally {
    keyboard.detach();
    win.setMinimumSize(...minimum);
    win.setContentSize(...size);
  }

  await click('new-thread');
  await wait('普通空会话可输入且无状态条',async()=>await read('prompt','tagName')==='TEXTAREA' &&
    !(await read('run-status-bar','tagName')));
  await click('thread-step-model-failure-ui');
  await wait('普通步骤模型失败提示渲染',()=>read('step-failure-hint-smf-dev-badge'));
  assert.equal(await read('step-failure-hint-smf-dev-badge'),'目录缺失');
  assert.equal(await attr('step-failure-hint-smf-dev-badge','data-tone'),'warning');
  assert.match(await read('step-failure-hint-smf-dev'),/gemini-4-neon/);
  assert.ok(await read('retry-smf-dev','tagName'));
  assert.ok(await read('switch-model-smf-dev','tagName'));
  await dom(()=>document.querySelector('[data-testid="reply-smf-dev"] .inspect-link').click());
  await wait('普通步骤详情模型失败提示渲染',()=>read('detail-step-failure-hint-smf-dev-badge'));
  assert.equal(await read('detail-step-failure-hint-smf-dev-badge'),'目录缺失');
  assert.match(await read('detail-step-failure-hint-smf-dev'),/会话未返回可选模型目录/);
  assert.ok(await read('detail-retry-smf-dev','tagName'));
  assert.ok(await read('detail-switch-model-smf-dev','tagName'));

  await click('thread-board-review-unverified');
  await wait('切项目之前恢复任务状态条',()=>read('run-status-bar','tagName'));
  await dom(project=>{
    const group=[...document.querySelectorAll('[data-testid="project-group"]')].find(item=>item.dataset.project===project);
    group.querySelector('[data-testid="project-group-name"]').click();
  },otherProject);
  await wait('切项目后展示新项目的空对话',()=>dom(project=>
    document.querySelector('.topbar .breadcrumb')?.title===project && Boolean(document.getElementById('task-prompt')) &&
    !document.querySelector('[data-testid="run-status-bar"]'),otherProject));
  console.log('PASS 本轮状态与看板补证：多轮隔离、暂无回执、窄窗键盘路由、精确绑定、仅打开表单、空会话和切项目。');

  const removedKey=projectTeamKey(removedProject);
  const projectState=()=>dom(async()=>{
    const {project,selectedProjects,removedProjects}=await window.agentDeck.workspaceState();
    return {project,selectedProjects,removedProjects};
  });
  const stateBeforeCopy=await projectState();
  assert.ok(stateBeforeCopy.removedProjects.includes(removedKey));
  assert.ok(!stateBeforeCopy.selectedProjects.some(item=>projectTeamKey(item)===removedKey));
  assert.equal(fs.existsSync(removedProject),false);

  const beforeHistoryCopy=repairClipboardWrites.length;
  await click('nav-board');
  await wait('历史回归进入任务看板',()=>read('task-board','tagName'));
  if(await read('task-board-completed','tagName')) await click('task-board-completed');
  await wait('全部项目中的已移除项目历史轮次',()=>read('task-board-row-'+removedHistoryRun,'tagName'));
  assert.equal(await read('task-board-project','value'),'');
  assert.ok(await dom(key=>!Array.from(document.querySelector('[data-testid="task-board-project"]').options)
    .some(option=>option.value===key),removedKey));
  await preview(removedHistoryRun);
  assert.equal(await read('task-board-delivery-excerpt-text-'+removedHistoryRun),removedHistoryExcerpt+'…');
  await click('task-board-copy-delivery');
  await wait('复制已移除项目的看板历史交付',async()=>await read('task-board-copy-delivery-status')==='已复制');
  assert.deepEqual(deliveryRequests.at(-1),{
    args:[removedHistoryThread,removedHistoryRun],
    result:{threadId:removedHistoryThread,runId:removedHistoryRun,stepId:removedHistoryStep,attempt:1,output:removedHistoryDelivery},
  });

  await click('task-board-open-task');
  await wait('从看板打开已移除项目的历史对话',()=>read('copy-delivery-'+removedHistoryRun,'tagName'));
  assert.ok(await read('removed-project-history','tagName'));
  assert.equal(await read('prompt','tagName'),undefined);
  await click('copy-delivery-'+removedHistoryRun);
  await wait('复制已移除项目的原对话历史交付',async()=>await read('copy-delivery-status-'+removedHistoryRun)==='已复制');
  assert.deepEqual(repairClipboardWrites.slice(beforeHistoryCopy),[removedHistoryDelivery,removedHistoryDelivery]);
  assert.deepEqual(await projectState(),stateBeforeCopy);
  assert.equal(fs.existsSync(removedProject),false);
  console.log('PASS 已移除项目只读历史：全部项目的最近完成与原对话复制同一轮完整正文，项目仍保持移除且无法从历史对话派活。');

  const selectBoardOption=(id,value)=>dom((id,value)=>{
    const select=document.querySelector('[data-testid="'+id+'"]');
    select.value=value;
    select.dispatchEvent(new Event('change',{bubbles:true}));
  },id,value);
  const roundTitles=()=>dom(()=>Array.from(document.querySelectorAll(
    '[data-testid="task-board-group-completed"] button[data-run-id^="board-round-"]'
  )).filter(row=>row.dataset.runId!=='board-round-single-run').map(row=>row.querySelector('strong').textContent));
  const completedOrder=['第 3 轮 · 复核交付','第 1 轮 · 复核交付'];
  const executionOrder=[...completedOrder].reverse();
  const recentSort='task-board-recent-sort';
  await click('nav-board');
  await wait('最近完成列表中的多轮交付',()=>read('task-board-row-board-round-3','tagName'));
  assert.equal(await read(recentSort,'value'),'completed');
  assert.deepEqual(await roundTitles(),completedOrder);
  await selectBoardOption(recentSort,'execution');
  await wait('两条同名交付按执行用时反转',async()=>(await roundTitles()).join('|')===executionOrder.join('|'));
  for(const [runId,body] of [['board-round-1','首轮复核交付正文。'],['board-round-3','第三轮复核交付正文。']]) {
    const row='task-board-row-'+runId;
    assert.match(await read(row),/查看交付/);
    await click(row);
    await wait('查看交付定位到 '+runId+' 的正文',()=>dom((runId,body)=>{
      const delivery=document.querySelector('[data-testid="run-'+runId+'"] [data-final-delivery]');
      const transcript=document.querySelector('[data-testid="transcript"]');
      return delivery?.textContent.includes(body) && transcript &&
        Math.abs(delivery.getBoundingClientRect().top-transcript.getBoundingClientRect().top)<4;
    },runId,body));
    await click('nav-board');
    await wait('返回最近完成 '+runId,()=>read(row,'tagName'));
    assert.deepEqual(await roundTitles(),executionOrder);
  }
  await selectBoardOption('task-board-project',projectTeamKey(project));
  await wait('项目筛选完成',async()=>await read('task-board-row-board-round-single-run','tagName') &&
    !(await read('task-board-row-'+removedHistoryRun,'tagName')));
  assert.deepEqual(await roundTitles(),executionOrder);
  assert.equal(await dom(()=>document.querySelector('[data-testid="task-board-row-board-round-single-run"] strong').textContent),'单轮复核');
  console.log('PASS 最近完成：多轮同名交付保留第 3、1 轮，按执行用时反转，分别打开对应正文，项目筛选后轮号稳定且单轮标题保持原样。');
}

verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
