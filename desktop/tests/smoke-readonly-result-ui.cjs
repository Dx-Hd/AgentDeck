'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow,dialog}=require('electron');

const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-readonly-result-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.realpathSync(root)!==root ||
  fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink() ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {
  console.error('需要未使用的隔离临时目录。');app.exit(1);return;
}

const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP);
const project=path.join(root,'project');
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(project);

const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite'));
const now=Date.now(),threadId='readonly-ui-chat';
const baseNote='本轮职位按只读权限执行。';
const testedNote='本轮职位按只读权限执行；必跑测试通过仅反映执行时的项目状态。';
try {
  store.set('project',project);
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
          {id:'mrp-sum',roleId:'manager',roleName:'项目经理',kind:'summary',access:'read',state:'completed',output:'多职位只读汇总结果。'},
        ],
      },
      {
        id:'single-analysis',prompt:'单职位只读分析',createdAt:now-7000,finishedAt:now-6500,state:'completed',
        steps:[
          {id:'sa-dev',roleId:'developer',roleName:'开发工程师',access:'read',state:'completed',output:'已完成只读分析。'},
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
        id:'legacy-unknown',prompt:'历史记录缺少权限字段',createdAt:now-4000,finishedAt:now-3500,state:'completed',
        steps:[
          {id:'lu-dev',roleId:'developer',roleName:'开发工程师',state:'completed',output:'历史回复。'},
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
} finally {store.close();}

dialog.showErrorBox=(title,message)=> {
  console.error(title+'：'+message);
  app.exit(1);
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
  console.log('PASS 对话结果：单职位与多职位只读提示及必跑测试范围说明准确显示，其余情形安全隐藏。');

  await click('nav-board');
  await wait('最近完成入口',()=>read('task-board-completed'));
  await click('task-board-completed');
  await wait('最近完成列表加载',()=>read('task-board-row-multi-required-pass'));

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
}

verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
