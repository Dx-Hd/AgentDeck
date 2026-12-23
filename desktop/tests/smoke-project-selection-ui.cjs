'use strict';

const {assertTestDisplay}=require('./fixtures/windows-ui-display.cjs');
const displayLabel=process.env.AGENTDECK_UI_TEST_PRIMARY==='1'?'主屏':'副屏';

const {app,BrowserWindow,dialog,screen}=require('electron');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');

const profile=path.resolve(app.commandLine.getSwitchValue('user-data-dir') || '.');
const root=path.dirname(profile);
const afterSelection=app.commandLine.hasSwitch('agentdeck-project-selection-reopened');
const afterRemoval=app.commandLine.hasSwitch('agentdeck-project-removal-reopened');
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-project-selection-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || fs.existsSync(database)!==(afterSelection || afterRemoval) ||
    [root,profile,database].some(file=>fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())) {
  console.error('隔离测试目录与启动阶段不匹配。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'),'desktop');
const {Store}=require(path.join(desktop,'core/store.cjs'));
const {projectTeamKey}=require(path.join(desktop,'core/project-team.cjs'));
const base=fs.realpathSync(root);
const projectA=path.join(base,'A','素材'),projectB=path.join(base,'B','素材');
const legacyProject=path.join(base,'历史项目'),legacyCurrent=path.join(base,'旧档案当前项目');
const unselected=path.join(base,'未选择'),roleFixture=path.join(base,'original-roles.json');
const alias=path.join(base,'A-link'),marker=path.join(projectA,'keep.txt');
const legacyThread='legacy-project-task',legacyRun='legacy-project-run';
const legacyPendingRun='legacy-project-failed-run';
const recentA='recent-sort-a',recentB='recent-sort-b',recentTie='recent-sort-tie';
const recentZero='recent-sort-zero',recentInverted='recent-sort-inverted',recentNoEnd='recent-sort-no-end';
const recentOutsideLimit='recent-sort-outside-limit';
const recentFillers=Array.from({length:33},(_,index)=>`recent-sort-filler-${index}`);
const executionOrder=[recentA,recentTie,recentB,...recentFillers,recentZero,legacyRun,recentInverted,recentNoEnd];
const portal='D:\\Work Space\\Portal',otherPortal='D:\\Archive\\Portal';
const oldPortal='D:\\Work Space\\Portal-old';
const appProjectA='D:/A/client/app',appProjectB='D:/B/client/app',soloProject='D:/sample/solo';
const boardStorageKeys=['agentdeck:task-board-project','agentdeck:task-board-status','agentdeck:task-board-recent-project'];
const managerModel='gpt-6.2-astra';
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');

function completedFixture(id,finishedAt,duration,verificationMs) {
  const startedAt=finishedAt-duration;
  const task={id,state:'completed',prompt:id,createdAt:startedAt,startedAt,finishedAt,steps:[]};
  if(verificationMs===undefined) return task;
  const receiptId=id+'-receipt';
  const verifiedAt=finishedAt-1000;
  task.verifications=[{id:receiptId,kind:'test',workbenchTest:true,scriptId:'npm:test:review',state:'passed',exitCode:0,
    startedAt:verifiedAt-verificationMs,finishedAt:verifiedAt}];
  task.steps=[{id:id+'-review',kind:'review',access:'read',state:'completed',verdict:'pass',preReviewVerificationId:receiptId,finishedAt}];
  return task;
}

if(!afterSelection && !afterRemoval) {
  for(const folder of [profile,projectA,projectB,legacyProject,legacyCurrent,unselected]) fs.mkdirSync(folder,{recursive:true});
  fs.symlinkSync(projectA,alias,'junction');
  fs.writeFileSync(marker,'本机文件');
  const seed=new Store(database);
  try {
    seed.set('project',legacyCurrent);
    seed.updateRole({...seed.roles.find(role=>role.id==='manager'),model:managerModel});
    fs.writeFileSync(roleFixture,JSON.stringify(seed.roles));
    const stamp=Date.now();
    seed.save({id:legacyThread,title:'已有任务',project:legacyProject,createdAt:stamp,updatedAt:stamp,
      runs:[
        completedFixture(recentOutsideLimit,stamp-20000,3600000),
        ...recentFillers.map((id,index)=>completedFixture(id,stamp-10000-index,1000)).reverse(),
        completedFixture(recentZero,stamp-8000,0),
        completedFixture(recentTie,stamp-7000,720000),
        completedFixture(recentA,stamp-6000,720000,60000),
        completedFixture(recentB,stamp-5000,300000,240000),
        {id:recentNoEnd,state:'completed',prompt:'缺少轮次结束时间',createdAt:stamp-9000,startedAt:stamp-9000,
          steps:[{id:'last-work',kind:'work',state:'completed',finishedAt:stamp-4000}]},
        {...completedFixture(recentInverted,stamp-3000,0),startedAt:stamp-2000},
        {id:legacyRun,state:'completed',prompt:'已保存的任务',createdAt:stamp,finishedAt:stamp,steps:[]},
        {id:legacyPendingRun,state:'failed',prompt:'待处理的任务',createdAt:stamp+1,finishedAt:stamp+1,steps:[]},
      ]});
    assert.equal(seed.settings.has('selectedProjectsV1'),false);
    assert.equal(seed.settings.has('pinnedProjectsV1'),false);
  } finally {seed.close();}
}

let fixtureEngine;
if(afterRemoval) {
  const workspace=require(path.join(desktop,'core/workspace.cjs'));
  const directory=workspace.directory;
  const fixtureDirs=new Map([
    [portal,path.join(base,'Work Space','Portal')],
    [otherPortal,path.join(base,'Archive','Portal')],
    [oldPortal,path.join(base,'Work Space','Portal-old')],
    [appProjectA,path.join(base,'A','client','app')],
    [appProjectB,path.join(base,'B','client','app')],
    [soloProject,path.join(base,'sample','solo')],
  ]);
  for(const folder of fixtureDirs.values()) fs.mkdirSync(folder,{recursive:true});
  // Validate real temporary folders while preserving the requested Windows paths in the app.
  workspace.directory=async value=>{
    const folder=fixtureDirs.get(value);
    if(!folder) return directory(value);
    await directory(folder);
    return value;
  };
  // The identity check before and after disconnect must inspect the same
  // real fixture as the folder picker, never a sample path on the user's D:.
  const locks=require(path.join(desktop,'core/relay-lock.cjs'));
  const directoryId=locks.directoryId;
  const ids=new Map([...fixtureDirs].map(([label,folder])=>[label,directoryId(folder)]));
  assert.equal(new Set(ids.values()).size,fixtureDirs.size);
  locks.directoryId=value=>{
    const actual=directoryId(fixtureDirs.get(value) || value);
    if(ids.has(value)) assert.equal(actual,ids.get(value));
    return actual;
  };
  const {Engine}=require(path.join(desktop,'core/engine.cjs'));
  const setProject=Engine.prototype.setProject;
  Engine.prototype.setProject=async function(value,options) {
    const selected=await setProject.call(this,value,options);
    if(fixtureDirs.has(selected)) fixtureEngine=this;
    return selected;
  };
}

const providers=require(path.join(desktop,'core/providers.cjs'));
const createProviders=providers.createProviders;
providers.createProviders=(...args)=>({...createProviders(...args),async probeTools(){return [];},
  async listModels({project}){
    const key=projectTeamKey(project);
    if(key===projectTeamKey(projectA)) return {models:[{id:'project-a-catalog-model'}]};
    if(key===projectTeamKey(projectB)) return {models:[{id:'project-b-catalog-model'}]};
    return {models:[]};
  },
  async runStep(){assert.fail('选择项目不应调用模型');},
});
let pickedFolder=null,dialogCalls=0;
let pickedFiles=[];
dialog.showOpenDialog=async(_window,options)=>{
  if(options.properties.includes('openFile')) {
    assert.deepEqual(options.properties,['openFile','multiSelections']);
    return {canceled:!pickedFiles.length,filePaths:pickedFiles};
  }
  assert.deepEqual(options.properties,['openDirectory']);
  dialogCalls++;
  return pickedFolder ? {canceled:false,filePaths:[pickedFolder]} : {canceled:true,filePaths:[]};
};
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+12000;
  while(Date.now()<end) {const value=await read();if(value)return value;await delay(30);}
  throw new Error('等待超时：'+label);
}

let keyboardFailureEvidence;

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const exists=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')),id);
  const focusState=(sampleBeforeKey=false)=>dom(sampleBeforeKey=>{
    const el=document.activeElement;
    const menu=document.querySelector('[role="menu"]');
    const modelDialog=document.querySelector('[data-testid="project-models-dialog"][open]');
    const roundPanel=document.querySelector('[data-testid="round-model-panel"]');
    const keyboard=window.projectMenuKeyboard;
    const hasFocus=document.hasFocus();
    const stable=sampleBeforeKey && hasFocus && keyboard.active===el &&
      keyboard.sampleRevision===keyboard.focusRevision && keyboard.sampleKeydownCount===keyboard.keydowns.length;
    if(sampleBeforeKey) {
      keyboard.active=hasFocus ? el : null;
      keyboard.sampleRevision=keyboard.focusRevision;
      keyboard.sampleKeydownCount=keyboard.keydowns.length;
    }
    return {
      hasFocus,
      testid:el?.dataset?.testid || '',
      tag:el?.tagName || '',
      project:el?.closest?.('[data-testid="project-group"]')?.dataset?.project || '',
      menuOpen:Boolean(menu),
      menuProject:menu?.closest?.('[data-testid="project-group"]')?.dataset?.project || '',
      roundOpen:Boolean(roundPanel),
      modelDialogOpen:Boolean(modelDialog),
      surface:modelDialog?.contains(el) ? 'project-models-dialog' : roundPanel?.contains(el) ? 'round-model-panel' : '',
      dialogProject:modelDialog?.querySelector('.project-models-path')?.textContent || '',
      focusRevision:keyboard?.focusRevision ?? 0,
      windowBlurs:keyboard?.windowBlurs ?? 0,
      stable,
      keydownCount:keyboard?.keydowns.length ?? 0,
    };
  },sampleBeforeKey);
  const activeInfo=async()=>{
    const {testid,project}=await focusState();
    return {testid,project};
  };
  const click=(id,project)=>dom((id,project)=>{
    const scope=project ? Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(group=>group.dataset.project===project) : document;
    scope.querySelector('[data-testid="'+id+'"]').click();
  },id,project);
  const groups=()=>dom(()=>Array.from(document.querySelectorAll('[data-testid="project-group"]'),group=>({
    project:group.dataset.project,name:group.querySelector('strong').textContent,parent:group.querySelector('small')?.textContent,
    pinned:group.dataset.pinned==='true',
  })));
  const pinProject=async(project,expectedText)=>{
    await click('project-actions',project);
    await wait('项目固定操作按钮',()=>dom((project,expectedText)=>{
      const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(item=>item.dataset.project===project);
      return group?.querySelector('[data-testid="project-pin"]')?.textContent===expectedText;
    },project,expectedText));
    await click('project-pin',project);
  };
  const state=()=>dom(()=>window.agentDeck.workspaceState());
  const composerProject=()=>dom(()=>document.querySelector('[data-testid="select-project"]')?.title);
  const boardProject=()=>dom(()=>document.querySelector('[data-testid="task-board-project"]')?.value);
  const boardStatus=id=>dom(id=>document.querySelector('[data-testid="task-board-status-'+id+'"]')?.getAttribute('aria-pressed')==='true',id);
  const boardPreferences=()=>dom(keys=>keys.map(key=>localStorage.getItem(key)),boardStorageKeys);
  const boardRecentSort=()=>dom(()=>document.querySelector('[data-testid="task-board-recent-sort"]')?.value);
  const selectBoardRecentSort=value=>dom(value=>{
    const select=document.querySelector('[data-testid="task-board-recent-sort"]');
    select.value=value;
    select.dispatchEvent(new Event('change',{bubbles:true}));
  },value);
  const recentRows=()=>dom(()=>Array.from(document.querySelectorAll('[data-testid="task-board-group-completed"] [data-run-id]'),row=>row.dataset.runId));
  const recentPair=async()=> (await recentRows()).filter(id=>id===recentA || id===recentB);
  const recentSortLabel=value=>dom(value=>document.querySelector(`[data-testid="task-board-recent-sort"] option[value="${value}"]`)?.textContent,value);
  const recentRowAction=id=>dom(id=>document.querySelector(`[data-testid="task-board-row-${id}"] .task-board-row-action`)?.textContent,id);
  const boardProjectOptions=()=>dom(()=>Array.from(document.querySelectorAll('[data-testid="task-board-project"] option'))
    .filter(option=>option.value)
    .map(option=>({value:option.value,text:option.textContent,title:option.title,pinned:option.dataset.pinned==='true'})));
  const selectBoardProject=value=>dom(value=>{
    const select=document.querySelector('[data-testid="task-board-project"]');
    select.value=value;
    select.dispatchEvent(new Event('change',{bubbles:true}));
  },value);
  const prompt=()=>dom(()=>document.querySelector('[data-testid="prompt"]')?.value);
  const dialogPath=(testId,pathClass)=>dom((testId,pathClass)=>
    document.querySelector(`[data-testid="${testId}"][open] ${pathClass}`)?.textContent,testId,pathClass);
  const developerCatalogHas=model=>dom(model=>Array.from(document.querySelectorAll(
    '[data-testid="project-team-model-developer"] option')).some(option=>option.value===model),model);
  async function openSidebarModels(project) {
    await click('project-actions',project);
    await wait('项目菜单显示项目模型入口',()=>dom(project=>{
      const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(item=>item.dataset.project===project);
      return Boolean(group?.querySelector('[data-testid="project-models"]'));
    },project));
    await click('project-models',project);
    await wait('侧栏项目模型弹层显示 '+project,async()=>await dialogPath('project-models-dialog','.project-models-path')===project);
  }
  async function closeSidebarModels(project) {
    await click('project-models-close');
    await wait('关闭项目模型弹层并归还焦点到项目操作按钮',async()=>{
      const active=await activeInfo();
      return !(await exists('project-models-dialog')) && active.project===project && active.testid==='project-actions';
    });
  }
  const readyForProject=project=>dom(project=>document.querySelector('[data-testid="select-project"]')?.title===project &&
    document.querySelector('[data-testid="composer-parallel"]')?.disabled===false,project);
  const draft=value=>dom(value=>{
    const input=document.querySelector('[data-testid="prompt"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,value);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },value);
  const permissionScope=()=>dom(()=>document.querySelector('[data-testid="dispatch-permission-preview"]')?.dataset.scope);
  const legacyRow='thread-'+legacyThread;
  await wait('旧档案任务显示在侧栏',()=>exists(legacyRow));
  async function chooseFolder(folder,expected=folder) {
    pickedFolder=folder;
    const calls=dialogCalls;
    await wait('项目选择按钮',()=>exists('select-project'));
    await click('select-project');
    await wait('目录选择已处理',async()=>dialogCalls===calls+1 && await readyForProject(expected));
    assert.equal((await state()).project,expected);
  }
  async function assertGroups(...expected) {
    assert.deepEqual((await groups()).map(group=>group.project).sort(),[legacyProject,legacyCurrent,...expected].sort());
    assert.deepEqual((await state()).threads.map(thread=>thread.id),[legacyThread]);
  }
  async function assertRoles() {
    const archive=new DatabaseSync(database,{readOnly:true});
    const original=JSON.parse(fs.readFileSync(roleFixture,'utf8'));
    try {
      const stored=JSON.parse(archive.prepare("SELECT body FROM settings WHERE key='roles'").get().body);
      assert.deepEqual(stored,original);
      assert.deepEqual((await state()).roles,original);
      assert.equal(stored.find(role=>role.id==='manager').model,managerModel);
    } finally {archive.close();}
  }
  async function openLegacyTask() {
    await click(legacyRow);
    await wait('已有任务正常打开',()=>exists('run-'+legacyRun));
    await click('new-thread');
  }

  async function verifyProjectDisambiguation() {
    await click('nav-chat');
    const projects=[appProjectA,appProjectB,soloProject];
    for(const project of projects) await chooseFolder(project);
    await pinProject(appProjectB,'固定到顶部');
    await wait('B 下的 app 在侧栏置顶',async()=>{
      const [first]=await groups();
      return first?.project===appProjectB && first.pinned;
    });
    assert.deepEqual((await groups()).filter(group=>projects.includes(group.project)),[
      {project:appProjectB,name:'app',parent:'B / client',pinned:true},
      {project:appProjectA,name:'app',parent:'A / client',pinned:false},
      {project:soloProject,name:'solo',parent:undefined,pinned:false},
    ]);
    await click('nav-board');
    await wait('B 下的 app 在任务看板项目列表置顶',async()=>{
      const [first]=await boardProjectOptions();
      return first?.title===appProjectB && first.pinned;
    });
    assert.deepEqual((await boardProjectOptions()).filter(option=>projects.includes(option.title)),[
      {value:projectTeamKey(appProjectB),title:appProjectB,text:'app · B / client',pinned:true},
      {value:projectTeamKey(appProjectA),title:appProjectA,text:'app · A / client',pinned:false},
      {value:projectTeamKey(soloProject),title:soloProject,text:'solo',pinned:false},
    ]);
    console.log('PASS 侧栏和任务看板均将 B 下的 app 置顶，两个 app 显示区分父路径，solo 仅显示项目名。');
  }

  async function verifySidebarProjectSearch() {
    const threadId='atlas-portal-task',runId='atlas-portal-run',title='上线清单';
    const otherThreadId='other-portal-task',followupRunId='atlas-portal-followup';
    await click('nav-chat');
    await chooseFolder(portal);
    await chooseFolder(otherPortal);
    const registered=await state();
    assert.ok([portal,otherPortal].every(project=>registered.selectedProjects.includes(project)));
    assert.deepEqual(registered.threads.filter(thread=>[portal,otherPortal].includes(thread.project)),[]);

    async function search(query,expectedProjects) {
      if(!await exists('project-search')) {
        await click('project-search-toggle');
        await wait('侧栏搜索框',()=>exists('project-search'));
      }
      await dom(value=>{
        const input=document.querySelector('[data-testid="project-search"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
        input.dispatchEvent(new Event('input',{bubbles:true}));
        return new Promise(resolve=>requestAnimationFrame(()=>resolve()));
      },query);
      await wait('侧栏搜索 '+query+' 的项目结果',async()=>{
        const paths=(await groups()).map(group=>group.project);
        return paths.length===expectedProjects.length && paths.every((path,index)=>path===expectedProjects[index]);
      });
    }
    async function closeSearch() {
      await click('project-search-toggle');
      await wait('侧栏搜索已关闭',async()=>!(await exists('project-search')));
    }

    const multiWordQueries=['Work Portal','PORTAL   WORK'];
    const pathQueries=[portal,'D:/Work Space/Portal','D:/Work Space\\Portal'];
    const quotedPathQueries=[`"${portal}"`,'"d:/work space/portal"'];
    for(const query of multiWordQueries) {
      assert.equal((await state()).project,otherPortal);
      await search(query,[portal]);
      await click('project-group-name',portal);
      await wait('点击搜索结果后切换到 Portal',async()=>await readyForProject(portal) && !(await exists('project-search')));
      assert.equal((await state()).project,portal);
      await click('project-group-name',otherPortal);
      await wait('返回 Archive 下的 Portal',()=>readyForProject(otherPortal));
    }
    await search('Portal',[portal,otherPortal]);
    await search('Work',[portal]);
    await closeSearch();
    for(const query of pathQueries) await search(query,[portal]);
    await closeSearch();
    for(const query of quotedPathQueries) {
      await search(query,[portal]);
      await closeSearch();
    }
    await search('Work missing',[]);
    assert.equal(await dom(()=>document.querySelector('.sidebar .history-empty[role="status"]')?.textContent),
      '没有匹配的项目或任务');
    await closeSearch();
    console.log('PASS 两个同名空项目可按三种斜杠写法区分，多词搜索可点击切换项目，单词和无匹配提示正确。');

    const stamp=Date.now();
    assert.ok(fixtureEngine,'已取得隔离工作台的项目引擎');
    const task={id:threadId,title,project:portal,createdAt:stamp,updatedAt:stamp,
      runs:[{id:runId,state:'failed',prompt:'Portal 上线前核对',createdAt:stamp,finishedAt:stamp,steps:[]}]};
    fixtureEngine.persistThread(task);
    await wait('Portal 新增对话出现在侧栏',()=>exists('thread-'+threadId));
    for(const query of [...multiWordQueries,...pathQueries,...quotedPathQueries]) {
      await search(query,[portal]);
      assert.equal(await exists('thread-'+threadId),true);
      await closeSearch();
    }
    await search(title,[portal]);
    await click('thread-'+threadId,portal);
    await wait('按对话标题搜索后打开原对话',()=>dom(({threadId,runId})=>
      Boolean(document.querySelector('[data-testid="run-'+runId+'"]')) &&
      document.querySelector('[data-testid="thread-'+threadId+'"]')?.getAttribute('aria-current')==='page',
    {threadId,runId}));
    console.log('PASS Portal 加入首条对话后，多词及三种斜杠写法仍命中，按对话标题搜索可打开原对话。');

    fixtureEngine.persistThread({id:otherThreadId,title:'素材归档',project:otherPortal,createdAt:stamp,updatedAt:stamp,
      runs:[{id:'other-portal-run',state:'failed',prompt:'素材归档',createdAt:stamp,finishedAt:stamp,steps:[]}]});
    const rule='atlas-portal-nightly', olderTitle='独有巡检记录';
    const records=Array.from({length:240},(_,index)=>({
      threadId:`${rule}-thread-${index}`,runId:`${rule}-run-${index}`,
      at:index===0?new Date(2025,3,3,9,1,12).getTime():stamp+index+1,
    }));
    const oldest=records[0],latest=records.at(-1);
    for(const record of records) {
      const title=record===oldest?olderTitle:'定时巡检';
      fixtureEngine.persistThread({id:record.threadId,title,project:portal,createdAt:record.at,updatedAt:record.at,
        runs:[{id:record.runId,state:record===latest?'failed':'completed',prompt:title,createdAt:record.at,finishedAt:record.at,steps:[],
          source:{kind:'automation',id:rule,name:'定时巡检'}}]},undefined,{archive:false});
    }
    const toggleId='automation-history-expand-'+rule;
    const readRuns=()=>dom((portal,rule,toggleId)=>{
      const group=[...document.querySelectorAll('[data-testid="project-group"]')].find(group=>group.dataset.project===portal);
      const toggle=group?.querySelector(`[data-testid="${toggleId}"]`);
      return {
        ids:[...group?.querySelectorAll(`[data-testid^="thread-${rule}-thread-"]`) || []].map(row=>row.dataset.testid.slice(7)),
        expanded:toggle?.getAttribute('aria-expanded') ?? null,
        label:toggle?.textContent,
        manual:Boolean(group?.querySelector('[data-testid="thread-atlas-portal-task"]')),
      };
    },portal,rule,toggleId);
    async function expectRuns(label,expected,expanded) {
      const view=await wait(label,async()=>{
        const current=await readRuns();
        return current.expanded===expanded && current.ids.length===expected.length && current;
      });
      assert.deepEqual(view.ids,expected,label);
      return view;
    }
    async function expectOpen(record) {
      await wait('原对话已打开 '+record.runId,()=>dom(({threadId,runId})=>
        Boolean(document.querySelector(`[data-testid="run-${runId}"]`)) &&
        document.querySelector(`[data-testid="thread-${threadId}"]`)?.getAttribute('aria-current')==='page',record));
    }

    const latestOnly=[latest.threadId];
    const allRuns=records.toReversed().map(record=>record.threadId);
    await wait('侧栏已显示 239 条较早运行的计数',async()=> (await readRuns()).label==='较早运行 · 239');
    await expectRuns('规则初始收起',latestOnly,'false');
    await search('Archive 失败',[otherPortal]);
    assert.equal(await exists('thread-'+otherThreadId),true);
    await search('Work 失败',[portal]);
    assert.equal((await expectRuns('失败搜索保留同项目的失败自动化',latestOnly,null)).manual,true);
    assert.equal(await exists('thread-'+otherThreadId),false);
    await search(title+' 失败',[portal]);
    assert.equal((await expectRuns('标题与状态组合只命中普通任务',[],null)).manual,true);
    await search('Work 失败',[portal]);
    const followupAt=stamp+records.length+1;
    fixtureEngine.persistThread({...task,updatedAt:followupAt,runs:[...task.runs,
      {id:followupRunId,state:'completed',prompt:'复核上线清单',createdAt:followupAt,finishedAt:followupAt,steps:[]}]});
    await wait('续轮完成后从失败结果中消失',async()=>!(await readRuns()).manual);
    await expectRuns('续轮完成后仍命中失败自动化',latestOnly,null);
    await search('Work 已完成',[portal]);
    await wait('普通任务按最近完成状态命中',async()=> (await readRuns()).manual);
    await search(title,[portal]);
    await click('thread-'+threadId,portal);
    await expectOpen({threadId,runId});
    await expectOpen({threadId,runId:followupRunId});
    const portalDraft='核对上线清单后再提交。';
    await wait('Portal 对话输入区就绪',()=>readyForProject(portal));
    await draft(portalDraft);
    await wait('Portal 对话保留未发送内容',async()=>await prompt()===portalDraft);
    console.log('PASS 侧栏按最近一轮状态筛选普通任务，支持项目词和标题词，保留失败自动化及原对话。');
    await click('thread-'+latest.threadId,portal);
    await expectOpen(latest);
    for(const query of ['Work','Work Portal']) {
      await search(query,[portal]);
      const collapsed=await expectRuns(query+' 搜索保留收起状态',latestOnly,'false');
      assert.match(collapsed.label,/较早运行 · 239/);
      await click(toggleId,portal);
      await expectRuns(query+' 搜索中展开全部运行',allRuns,'true');
      await click(toggleId,portal);
      await expectRuns(query+' 搜索中再次收起',latestOnly,'false');
      await closeSearch();
    }
    for(const query of pathQueries) {
      await search(query,[portal]);
      await expectRuns(query+' 搜索保留收起状态',latestOnly,'false');
    }
    await closeSearch();
    await click(toggleId,portal);
    await expectRuns('搜索前展开规则',allRuns,'true');
    for(const query of pathQueries) {
      await search(query,[portal]);
      await expectRuns(query+' 搜索保留已展开状态',allRuns,'true');
    }
    await click(toggleId,portal);
    await expectRuns('搜索中收起已展开规则',latestOnly,'false');
    await closeSearch();

    await search('Space/Portal '+olderTitle,[portal]);
    const filtered=await expectRuns('项目词和标题词只命中旧运行',[oldest.threadId],null);
    assert.equal(filtered.manual,false);
    await click('thread-'+oldest.threadId,portal);
    await expectOpen(oldest);
    await search(portal,[portal]);
    await expectRuns('收起时保留最新与选中的旧运行',[latest.threadId,oldest.threadId],'false');
    await closeSearch();
    await search('定时巡检 2025-04-03 09:01:12',[portal]);
    await expectRuns('规则名与触发时间只命中旧运行',[oldest.threadId],null);
    await closeSearch();
    console.log('PASS 项目搜索保留 240 次自动化运行的折叠状态，混合标题搜索可打开原对话。');

    const daily={id:'sidebar-daily-thread',title:'数据核对',project:portal,createdAt:stamp,updatedAt:stamp+1,
      runs:[
        {id:'sidebar-daily-first',state:'completed',prompt:'核对日报',createdAt:stamp,finishedAt:stamp,steps:[],
          source:{kind:'automation',id:'sidebar-daily-rule',name:'日报核对'}},
        {id:'sidebar-daily-second',state:'failed',prompt:'继续核对',createdAt:stamp+1,finishedAt:stamp+1,steps:[]},
      ]};
    fixtureEngine.persistThread(daily,undefined,{archive:false});
    const dailyRow='thread-'+daily.id;
    const dailyResultCount=()=>dom(id=>document.querySelectorAll(`[data-testid="${id}"]`).length,dailyRow);
    for(const query of ['日报 失败','日报 已完成']) {
      await click('new-thread');
      await search(query,[portal]);
      assert.equal(await dailyResultCount(),1,query);
      await click(dailyRow,portal);
      for(const run of daily.runs) await expectOpen({threadId:daily.id,runId:run.id});
    }
    await search('日报 失败',[portal]);
    const interrupted={id:'sidebar-daily-third',state:'interrupted',prompt:'再次核对',createdAt:stamp+2,finishedAt:stamp+2,steps:[]};
    fixtureEngine.persistThread({...daily,updatedAt:stamp+2,runs:[...daily.runs,interrupted]},undefined,{archive:false});
    await wait('第三轮中断后旧的失败搜索无结果',async()=> (await groups()).length===0);
    await search('日报 已中断',[portal]);
    assert.equal(await dailyResultCount(),1);
    await click(dailyRow,portal);
    await expectOpen({threadId:daily.id,runId:interrupted.id});
    console.log('PASS 侧栏按首轮与最近一轮状态唯一命中同一自动化对话，点击打开原对话，第三轮中断后第二轮失败退出搜索。');

    await chooseFolder(oldPortal);
    assert.ok((await state()).selectedProjects.includes(oldPortal));
    for(const query of quotedPathQueries) {
      await search(query,[portal]);
      await closeSearch();
    }
    console.log('PASS · 侧栏路径搜索：带双引号的含空格路径在新增首条对话前后一致命中，大小写和斜杠等价，排除 Portal-old。');
    await search(quotedPathQueries[0]+' '+title,[portal]);
    assert.equal(await exists('thread-'+daily.id),false);
    await click('thread-'+threadId,portal);
    await expectOpen({threadId,runId});
    await wait('精确路径加标题返回原项目并恢复草稿',async()=>await readyForProject(portal) && await prompt()===portalDraft);
    console.log('PASS 带引号路径追加任务标题后可跨项目返回原对话并恢复草稿。');
    const namedTask={id:'portal-named-task',title:'Portal 发布核对',project:portal,createdAt:stamp,updatedAt:stamp,
      runs:[{id:'portal-named-run',state:'completed',prompt:'发布核对',createdAt:stamp,finishedAt:stamp,steps:[]}]};
    fixtureEngine.persistThread(namedTask);
    await wait('同名任务出现在侧栏',()=>exists('thread-'+namedTask.id));
    await search(quotedPathQueries[0]+' Portal',[portal]);
    assert.equal(await exists('thread-'+namedTask.id),true);
    assert.equal(await exists(dailyRow),false);
    assert.equal(await exists('thread-'+threadId),false);
    await closeSearch();
    console.log('PASS 精确路径后追加目录同名词只命中对应任务。');
  }

  async function verifySidebarSearchComposition() {
    const shop=path.join(base,'示例商城'),ops=path.join(base,'运维面板');
    const keyword='监控告警交接';
    const stamp=Date.now();
    fixtureEngine.persistThread({id:'sidebar-ime-shop',title:'商品清单',project:shop,createdAt:stamp,updatedAt:stamp,runs:[]});
    fixtureEngine.persistThread({id:'sidebar-ime-ops',title:keyword,project:ops,createdAt:stamp,updatedAt:stamp,runs:[]});
    const projectPaths=async()=>(await groups()).map(group=>group.project);
    await wait('侧栏显示示例商城和运维面板',async()=>{
      const paths=await projectPaths();
      return paths.includes(shop) && paths.includes(ops);
    });
    const all=await projectPaths();

    const displayId=process.env.AGENTDECK_UI_TEST_DISPLAY_ID?.trim();
    const inactive=displayId && process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS==='1' &&
      process.env.AGENTDECK_UI_TEST_NATIVE_FOCUS!=='1';
    function assertInactiveDisplay() {
      assert.equal(win.isVisible(),true);
      assert.equal(win.isFocused(),false);
      const display=screen.getDisplayMatching(win.getBounds());
      assert.equal(display.id,Number(displayId));
      if(process.env.AGENTDECK_UI_TEST_PRIMARY==='1') assertTestDisplay(display,screen.getPrimaryDisplay(),{fullRight:false});
    }
    if(inactive) assertInactiveDisplay();

    const debuggerSession=win.webContents.debugger;
    debuggerSession.attach('1.3');
    const cdp=(method,params)=>debuggerSession.sendCommand(method,params);
    const compose=text=>cdp('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
    const value=()=>dom(()=>document.querySelector('[data-testid="project-search"]')?.value);
    async function expectSearch(label,query,projects) {
      await dom(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve())));
      assert.equal(await value(),query,label+'：输入框');
      assert.deepEqual(await projectPaths(),projects,label+'：项目列表');
    }
    async function clearSearch() {
      await dom(()=>document.querySelector('[data-testid="project-search"]').select());
      const key={key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8};
      await cdp('Input.dispatchKeyEvent',{...key,type:'rawKeyDown'});
      await cdp('Input.dispatchKeyEvent',{...key,type:'keyUp'});
      await expectSearch('清空搜索框', '',all);
    }
    try {
      await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
      await click('project-search-toggle');
      await wait('侧栏搜索框已聚焦',()=>dom(()=>document.hasFocus() && document.activeElement?.dataset.testid==='project-search'));
      await expectSearch('初始搜索结果', '',all);
      for(const pinyin of ['shang','shangcheng']) {
        await compose(pinyin);
        await expectSearch('中文选词中',pinyin,all);
      }
      await cdp('Input.insertText',{text:'商城'});
      await expectSearch('确认候选词','商城',[shop]);

      await dom(()=>{
        const input=document.activeElement;
        input.setSelectionRange(input.value.length,input.value.length);
      });
      await compose('pin');
      await expectSearch('已有查询后继续选词','商城pin',[shop]);
      await dom(()=>document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{
        key:'Escape',bubbles:true,cancelable:true,
      })));
      assert.equal(await exists('project-search'),true,'选词中的 Escape 不关闭侧栏搜索');
      await compose('');
      await expectSearch('取消选词后恢复原查询','商城',[shop]);

      await clearSearch();
      for(const char of 'solo') await cdp('Input.dispatchKeyEvent',{type:'char',text:char});
      await expectSearch('普通英文输入','solo',[soloProject]);

      await dom(text=>{
        const input=document.activeElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,text);
        input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertFromPaste',data:text}));
      },keyword);
      await expectSearch('粘贴任务关键词',keyword,[ops]);
      assert.equal(await exists('thread-sidebar-ime-ops'),true);
      await clearSearch();
      if(inactive) assertInactiveDisplay();
      console.log('PASS 侧栏搜索：拼音选词期间保留原列表，确认商城后筛选，取消追加选词恢复商城，英文输入、粘贴输入事件和清空即时筛选。'+
        (inactive ? ` ${displayLabel} ${displayId} 可见且未激活。` : ''));
    } finally {
      debuggerSession.detach();
    }
  }

  if(!afterSelection && !afterRemoval) {
    await assertGroups();
    await openLegacyTask();
    await chooseFolder(projectA);
    pickedFiles=[marker];
    await click('composer-files');
    await wait('插入相对路径且不读取正文',()=>dom(()=>document.querySelector('#task-prompt')?.value.trim()==='`keep.txt`'));
    pickedFiles=[marker,roleFixture];
    await click('composer-files');
    await wait('拒绝夹带项目外的文件',()=>dom(()=>document.querySelector('[data-testid="workbench-notice"]')?.textContent.includes('当前项目文件夹')));
    assert.equal(await dom(()=>document.querySelector('#task-prompt').value.trim()),'`keep.txt`');
    pickedFiles=[];
    await click('dismiss-notice');
    await draft('本轮只读。');
    await wait('A 的草稿有只读限制',async()=>await permissionScope()==='round-read-only');
    await chooseFolder(projectB);
    await draft('请修复示例入口。');
    await assertGroups(projectA,projectB);
    const sameName=(await groups()).filter(group=>group.name==='素材');
    assert.deepEqual(sameName.map(group=>group.parent).sort(),['A','B']);
    for(const project of [projectA,projectB,projectA,projectB]) {
      await click('project-group-name',project);
      await wait('从侧栏切回 '+project,()=>readyForProject(project));
      assert.equal(await permissionScope(),project===projectA?'round-read-only':undefined,'只展示当前项目草稿的权限');
      await assertGroups(projectA,projectB);
    }
    assert.deepEqual((await groups()).map(group=>group.project),[legacyProject,legacyCurrent,projectA,projectB]);
    assert.equal((await groups()).some(group=>group.pinned),false);
    const debuggerSession=win.webContents.debugger;
    debuggerSession.attach('1.3');
    const ensureFocusEmulation=async()=>{
      await debuggerSession.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
      await wait('Chromium 焦点仿真已就绪',async()=>(await focusState()).hasFocus);
    };
    await dom(()=>{
      const keyboard=window.projectMenuKeyboard={keydowns:[],focusEvents:[],active:null,focusRevision:0,windowBlurs:0};
      const describe=el=>({
        testid:el?.dataset?.testid || '',tag:el?.tagName || '',
        project:el?.closest?.('[data-testid="project-group"]')?.dataset?.project || '',
      });
      const recordFocus=event=>{
        keyboard.focusEvents.push({
          revision:++keyboard.focusRevision,type:event.type,
          target:describe(event.target),relatedTarget:describe(event.relatedTarget),
          hasFocus:document.hasFocus(),
        });
        if(keyboard.focusEvents.length>8) keyboard.focusEvents.shift();
      };
      document.addEventListener('focusin',recordFocus,true);
      document.addEventListener('focusout',recordFocus,true);
      window.addEventListener('blur',event=>{
        if(event.target===window) {
          keyboard.windowBlurs++;
          recordFocus(event);
        }
      });
      document.addEventListener('keydown',event=>{
        if(!event.isTrusted) return;
        keyboard.keydowns.push({
          key:event.key,
          isTrusted:event.isTrusted,
          testid:event.target?.dataset?.testid || '',
          tag:event.target?.tagName || '',
          project:event.target?.closest?.('[data-testid="project-group"]')?.dataset?.project || '',
          sameTarget:event.target===keyboard.active && event.target===document.activeElement,
          hasFocus:document.hasFocus(),
        });
      },true);
    });
    let lastKey,projectFocusSetup;
    const readKeydowns=offset=>dom(offset=>window.projectMenuKeyboard.keydowns.slice(offset),offset);
    keyboardFailureEvidence=async()=>({
      key:lastKey,
      ...(lastKey?.before?.stable && {keydownsSinceSample:await readKeydowns(lastKey.before.keydownCount)}),
      current:await focusState(),
      projectFocusSetup,
      recentFocusEvents:await dom(()=>window.projectMenuKeyboard.focusEvents),
      nativeWindowFocused:win.isFocused(),
    });
    const assertWindowFocus=current=>{
      assert.ok(current.hasFocus && current.windowBlurs===lastKey.before.windowBlurs,
        `按键 ${lastKey.key} 触发后 Chromium 窗口仿真焦点丢失`);
    };
    const waitAfterKey=(label,read)=>wait(label,async()=>{
      const current=await focusState();
      assertWindowFocus(current);
      return read(current);
    });
    const waitMenuFocus=(label,project,testid,afterKey=true)=>{
      const matches=current=>current.hasFocus && current.project===project && current.testid===testid &&
        (testid==='project-actions' ? !current.menuOpen : current.menuProject===project);
      return afterKey ? waitAfterKey(label,matches) : wait(label,async()=>matches(await focusState()));
    };
    const focusProjectActions=async project=>{
      projectFocusSetup={project,attempts:[]};
      await ensureFocusEmulation();
      const attemptFocus=retry=>dom(async({project,retry})=>{
        const keyboard=window.projectMenuKeyboard;
        const nextFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
        const snapshot=button=>({
          hasFocus:document.hasFocus(),
          activeTestid:document.activeElement?.dataset?.testid || '',
          activeProject:document.activeElement?.closest('[data-testid="project-group"]')?.dataset?.project || '',
          targetActive:Boolean(button && document.activeElement===button),
          menuOpen:Boolean(document.querySelector('[role="menu"]')),
          focusRevision:keyboard.focusRevision,
          keydownCount:keyboard.keydowns.length,
        });
        // Let pending composer focus callbacks run before choosing the project trigger.
        await nextFrame();
        await nextFrame();
        const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(item=>item.dataset.project===project);
        const button=group?.querySelector('[data-testid="project-actions"]');
        const target={found:Boolean(button),connected:Boolean(button?.isConnected),
          disabled:button?.disabled ?? null,hasLayout:Boolean(button?.getClientRects().length)};
        const before=snapshot(button);
        if(retry && before.keydownCount!==0) return {target,before,stable:false,skipped:true};
        if(target.connected && !target.disabled) button.focus({preventScroll:true});
        const afterFocus=snapshot(button);
        await nextFrame();
        await nextFrame();
        const afterFrames=snapshot(button);
        const stable=afterFocus.targetActive && afterFocus.hasFocus && afterFrames.targetActive && afterFrames.hasFocus &&
          !afterFrames.menuOpen && afterFocus.focusRevision===afterFrames.focusRevision &&
          afterFrames.keydownCount===before.keydownCount;
        return {target,before,afterFocus,afterFrames,stable};
      },{project,retry});
      let result=await attemptFocus(false);
      projectFocusSetup.attempts.push(result);
      if(!result.stable && !lastKey && result.afterFrames.keydownCount===0) {
        if(!result.afterFrames.hasFocus) await ensureFocusEmulation();
        result=await attemptFocus(true);
        projectFocusSetup.attempts.push(result);
      }
      assert.ok(result.stable,`未能稳定聚焦 ${project} 项目操作按钮`);
      if(projectFocusSetup.attempts.length>1) {
        console.log(`首个按键前重新聚焦项目操作按钮 | ${JSON.stringify(projectFocusSetup)}`);
      }
      projectFocusSetup=null;
    };
    const keyCodes={ArrowDown:40,ArrowUp:38,Escape:27,Enter:13};
    const pressKey=async(key,expectedFrom)=>{
      const keyCode=keyCodes[key];
      assert.ok(keyCode,'未覆盖的菜单按键 '+key);
      const input={key,code:key,windowsVirtualKeyCode:keyCode,nativeVirtualKeyCode:keyCode};
      const down=key==='Enter'?{type:'keyDown',text:'\r',unmodifiedText:'\r'}:{type:'rawKeyDown'};
      lastKey={key,expectedFrom,initial:await focusState(),before:null,received:[],afterDown:null,afterUp:null};
      // Let the renderer finish moving focus before sending the Chromium key pair.
      await wait(`按键 ${key} 前焦点稳定在预期位置`,async()=>{
        const current=lastKey.before=await focusState(true);
        if(!current.hasFocus) {
          await debuggerSession.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          return false;
        }
        return current.stable && Object.entries(expectedFrom).every(([field,value])=>current[field]===value);
      });
      await debuggerSession.sendCommand('Input.dispatchKeyEvent',{...input,...down});
      lastKey.afterDown=await focusState();
      await debuggerSession.sendCommand('Input.dispatchKeyEvent',{...input,type:'keyUp'});
      lastKey.afterUp=await focusState();
      await wait(`收到可信 ${key} keydown`,async()=>{
        lastKey.received=await readKeydowns(lastKey.before.keydownCount);
        return lastKey.received.length>0;
      });
      assert.equal(lastKey.received.length,1,`按键 ${key} 应只送达一次`);
      const [received]=lastKey.received;
      assert.equal(received.key,key,'可信 keydown 按键不符');
      assert.ok(received.sameTarget && received.hasFocus,`可信 ${key} 未送达预期焦点`);
      assertWindowFocus(lastKey.afterDown);
      assertWindowFocus(lastKey.afterUp);
    };
    await focusProjectActions(projectB);
    await pressKey('ArrowDown',{project:projectB,testid:'project-actions'});
    await waitMenuFocus('方向键打开 B 项目菜单并聚焦固定按钮',projectB,'project-pin');
    assert.deepEqual(await dom(project=>{
      const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(item=>item.dataset.project===project);
      return Array.from(group?.querySelectorAll('[role="menuitem"]') || [],item=>({testid:item.dataset.testid,text:item.textContent}));
    },projectB),[
      {testid:'project-pin',text:'固定到顶部'},
      {testid:'project-tasks',text:'查看项目任务'},
      {testid:'project-models',text:'项目模型'},
      {testid:'project-remove',text:'删除项目'},
    ]);
    await pressKey('ArrowDown',{project:projectB,testid:'project-pin'});
    await waitMenuFocus('下方向键移动到查看项目任务',projectB,'project-tasks');
    await pressKey('ArrowDown',{project:projectB,testid:'project-tasks'});
    await waitMenuFocus('下方向键移动到项目模型',projectB,'project-models');
    await pressKey('ArrowDown',{project:projectB,testid:'project-models'});
    await waitMenuFocus('下方向键移动到删除项目',projectB,'project-remove');
    await pressKey('ArrowDown',{project:projectB,testid:'project-remove'});
    await waitMenuFocus('下方向键从删除项目循环回到固定到顶部',projectB,'project-pin');
    await pressKey('ArrowUp',{project:projectB,testid:'project-pin'});
    await waitMenuFocus('上方向键从固定到顶部循环到删除项目',projectB,'project-remove');
    await pressKey('ArrowUp',{project:projectB,testid:'project-remove'});
    await waitMenuFocus('上方向键回到项目模型',projectB,'project-models');
    await pressKey('ArrowUp',{project:projectB,testid:'project-models'});
    await waitMenuFocus('上方向键回到查看项目任务',projectB,'project-tasks');
    await pressKey('ArrowUp',{project:projectB,testid:'project-tasks'});
    await waitMenuFocus('上方向键回到固定到顶部',projectB,'project-pin');
    await pressKey('Escape',{project:projectB,testid:'project-pin'});
    await waitMenuFocus('Escape 关闭菜单并回到 B 操作按钮',projectB,'project-actions');
    await pressKey('ArrowDown',{project:projectB,testid:'project-actions'});
    await waitMenuFocus('再次打开 B 菜单并聚焦固定按钮',projectB,'project-pin');
    await pressKey('Enter',{project:projectB,testid:'project-pin'});
    let lastPinDiag=null;
    try {
      await waitAfterKey('键盘固定 B 到顶部且焦点回到 B 操作按钮',async active=>{
        const current=await groups();
        const groupB=current.find(group=>group.project===projectB);
        lastPinDiag={
          topProject:current[0]?.project || '',
          topPinned:Boolean(current[0]?.pinned),
          projectBPinned:Boolean(groupB?.pinned),
          projectBIndex:current.findIndex(group=>group.project===projectB),
          activeProject:active.project,
          activeTestid:active.testid,
        };
        return current[0]?.project===projectB && current[0]?.pinned===true &&
          !active.menuOpen && active.project===projectB && active.testid==='project-actions';
      });
    } catch(error) {
      throw new Error(`${error.message} | diag=${JSON.stringify(lastPinDiag)}`);
    }
    await pressKey('ArrowDown',{project:projectB,testid:'project-actions',menuOpen:false});
    await waitMenuFocus('再次打开已固定 B 的菜单',projectB,'project-pin');
    await pressKey('Enter',{project:projectB,testid:'project-pin',menuProject:projectB});
    await waitAfterKey('键盘取消固定 B 且焦点回到 B 操作按钮',async active=>{
      const current=await groups();
      return !current.some(group=>group.pinned) && !active.menuOpen && active.project===projectB && active.testid==='project-actions';
    });
    await pinProject(projectB,'固定到顶部');
    await wait('固定 B 到顶部',async()=>{
      const current=await groups();
      return current[0]?.project===projectB && current[0]?.pinned===true;
    });
    assert.equal((await groups()).find(group=>group.project===projectA)?.pinned,false,'同名项目 A 不受固定 B 影响');
    await pinProject(projectA,'固定到顶部');
    await wait('固定 A 到顶部',async()=>{
      const current=await groups();
      return current[0]?.project===projectA && current[0]?.pinned===true && current[1]?.project===projectB && current[1]?.pinned===true;
    });
    assert.deepEqual((await state()).pinnedProjects,[projectTeamKey(projectA),projectTeamKey(projectB)]);
    await pinProject(projectB,'取消固定');
    await wait('取消固定 B',async()=>{
      const current=await groups();
      return current.map(group=>group.project).join('|')===[projectA,legacyProject,legacyCurrent,projectB].join('|') &&
        current.filter(group=>group.pinned).map(group=>group.project).join('|')===projectA;
    });
    assert.deepEqual((await state()).pinnedProjects,[projectTeamKey(projectA)]);
    assert.equal(await prompt(),'请修复示例入口。');
    const savedTeamA=await dom((project,team)=>window.agentDeck.saveProjectTeam({project,team}),projectA,{
      roleIds:['manager','developer','reviewer'],
      profiles:{developer:{provider:'codex',model:'project-a-dev',effort:'high'}},
    });
    const savedTeamB=await dom((project,team)=>window.agentDeck.saveProjectTeam({project,team}),projectB,{
      roleIds:['manager','developer','reviewer'],
      profiles:{developer:{provider:'codex',model:'project-b-dev',effort:'low'}},
    });
    await click('composer-model');
    await wait('本轮模型面板打开并聚焦模型选择',async()=>{
      const current=await focusState();
      return current.hasFocus && current.surface==='round-model-panel' && current.testid==='round-model';
    });
    await dom(()=>{
      const roleSelect=document.querySelector('[data-testid="round-role"]');
      roleSelect.value='developer';
      roleSelect.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await dom(()=>{
      const providerSelect=document.querySelector('[data-testid="round-provider"]');
      providerSelect.value='antigravity';
      providerSelect.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await pressKey('Escape',{surface:'round-model-panel',testid:'round-model',project:''});
    await waitAfterKey('关闭本轮模型面板并归还焦点到本轮模型按钮',current=>
      !current.roundOpen && current.testid==='composer-model');
    await click('project-models-button');
    await wait('原工具栏项目模型弹层打开且焦点进入弹层',()=>dom(()=>{
      const dialog=document.querySelector('[data-testid="project-models-dialog"]');
      return Boolean(dialog?.open && dialog.contains(document.activeElement));
    }));
    assert.equal(await dom(()=>document.querySelector('[data-testid="project-models-dialog"] .project-models-path')?.textContent),projectB);
    assert.match(await dom(()=>document.querySelector('[data-testid="project-models-role-developer"]')?.textContent || ''),/project-b-dev/);
    assert.equal(await exists('project-models-override-developer'),true,'原工具栏入口应展示当前对话的本轮临时调整');
    assert.match(await dom(()=>document.querySelector('[data-testid="project-models-role-manager"]')?.textContent || ''),/gpt-6\.2-astra/);
    await pressKey('Escape',{surface:'project-models-dialog',dialogProject:projectB});
    await waitAfterKey('Escape 关闭原工具栏弹层并归还焦点',current=>
      !current.modelDialogOpen && current.testid==='project-models-button');
    await focusProjectActions(projectA);
    await pressKey('ArrowDown',{project:projectA,testid:'project-actions'});
    await waitMenuFocus('打开 A 菜单并聚焦固定按钮',projectA,'project-pin');
    await pressKey('ArrowDown',{project:projectA,testid:'project-pin'});
    await waitMenuFocus('方向键移动到 A 的查看项目任务',projectA,'project-tasks');
    await pressKey('ArrowDown',{project:projectA,testid:'project-tasks'});
    await waitMenuFocus('方向键移动到 A 的项目模型入口',projectA,'project-models');
    await pressKey('Enter',{project:projectA,testid:'project-models'});
    await waitAfterKey('侧栏项目模型弹层打开、显示 A 路径且焦点进入弹层',current=>
      current.dialogProject===projectA && current.surface==='project-models-dialog');
    assert.match(await dom(()=>document.querySelector('[data-testid="project-models-dialog"] h2')?.textContent || ''),/项目模型 · 素材/);
    assert.match(await dom(()=>document.querySelector('[data-testid="project-models-role-developer"]')?.textContent || ''),/project-a-dev.*高/);
    assert.match(await dom(()=>document.querySelector('[data-testid="project-models-role-manager"]')?.textContent || ''),/gpt-6\.2-astra/);
    assert.equal(await exists('project-models-override-developer'),false,'侧栏打开其他项目时不应显示当前对话临时覆盖');
    await pressKey('Escape',{surface:'project-models-dialog',dialogProject:projectA});
    await waitAfterKey('Escape 关闭侧栏弹层并归还焦点到 A 操作按钮',current=>
      !current.modelDialogOpen && current.project===projectA && current.testid==='project-actions');
    assert.equal((await state()).project,projectB,'打开并关闭其他项目模型不改变当前对话项目');
    assert.equal(await prompt(),'请修复示例入口。');
    assert.deepEqual((await state()).projectTeams,{[projectTeamKey(projectA)]:savedTeamA,[projectTeamKey(projectB)]:savedTeamB});
    await click('nav-board');
    const pendingRow='task-board-row-'+legacyPendingRun;
    await wait('跨项目当前看板显示待处理任务',async()=>await exists('task-board-completed') && await exists(pendingRow));
    assert.deepEqual(await boardProjectOptions(),[
      {value:projectTeamKey(projectA),text:'素材 · A',title:projectA,pinned:true},
      {value:projectTeamKey(legacyProject),text:'历史项目',title:legacyProject,pinned:false},
      {value:projectTeamKey(legacyCurrent),text:'旧档案当前项目',title:legacyCurrent,pinned:false},
      {value:projectTeamKey(projectB),text:'素材 · B',title:projectB,pinned:false},
    ],'当前任务看板下拉沿用工作台已登记项目、固定项目置顶且同名区分');
    await click('task-board-status-attention');
    await click('task-board-completed');
    await wait('进入跨项目最近完成页',async()=>await exists('task-board-back') && await exists('task-board-row-'+legacyRun));
    assert.equal(await boardProject(),'');
    assert.equal(await boardRecentSort(),'completed','未设置排序时按完成时间排列');
    assert.deepEqual(await boardProjectOptions(),[
      {value:projectTeamKey(projectA),text:'素材 · A',title:projectA,pinned:true},
      {value:projectTeamKey(legacyProject),text:'历史项目',title:legacyProject,pinned:false},
      {value:projectTeamKey(legacyCurrent),text:'旧档案当前项目',title:legacyCurrent,pinned:false},
      {value:projectTeamKey(projectB),text:'素材 · B',title:projectB,pinned:false},
    ],'最近完成看板下拉沿用工作台已登记项目、固定项目置顶且同名区分');
    await selectBoardProject(projectTeamKey(projectA));
    await wait('最近完成页可选中无任务已登记项目 A',async()=>await boardProject()===projectTeamKey(projectA) && await exists('task-board-empty'));
    await selectBoardProject(projectTeamKey(legacyProject));
    await wait('最近完成页按规范路径筛选有任务项目',async()=>await boardProject()===projectTeamKey(legacyProject) && await exists('task-board-row-'+legacyRun));
    assert.equal(await recentSortLabel('execution'),'执行用时从长到短');
    assert.deepEqual(await recentPair(),[recentB,recentA],'较晚完成的 B 排在 A 前');
    await selectBoardRecentSort('execution');
    assert.deepEqual(await recentRows(),executionOrder,'仅排序项目最近 40 轮，等时保留完成顺序，0 毫秒排在无效用时之前');
    assert.match(await recentRowAction(recentA),/执行用时 12 分 0 秒/);
    assert.match(await recentRowAction(recentZero),/执行用时 0 ms/);
    await selectBoardRecentSort('completed');
    assert.deepEqual(await recentPair(),[recentB,recentA],'切回完成时间时 B 排在 A 前');
    await selectBoardRecentSort('duration');
    assert.deepEqual(await recentPair(),[recentB,recentA],'切回验证耗时时 B 排在 A 前');
    assert.match(await recentRowAction(recentB),/验证耗时 4 分 0 秒/);
    await selectBoardRecentSort('execution');
    console.log('PASS 最近完成按执行用时排序，覆盖原有排序、项目最近 40 轮、同用时、0 毫秒与缺失或倒置时间。');
    await selectBoardProject(projectTeamKey(projectB));
    await wait('最近完成页可选中同名无任务项目 B',async()=>await boardProject()===projectTeamKey(projectB) && await exists('task-board-empty'));
    await click('project-actions',projectA);
    await waitMenuFocus('A 项目菜单聚焦固定操作',projectA,'project-pin',false);
    await pressKey('ArrowDown',{project:projectA,testid:'project-pin'});
    await waitMenuFocus('A 项目菜单聚焦查看项目任务',projectA,'project-tasks');
    await pressKey('Enter',{project:projectA,testid:'project-tasks'});
    await waitAfterKey('Enter 从最近完成页切到 A 的当前任务看板',async()=>!(await exists('task-board-back')) &&
      await boardProject()===projectTeamKey(projectA) && await exists('task-board-empty'));
    keyboardFailureEvidence=null;
    debuggerSession.detach();
    assert.equal(await dom(()=>document.querySelector('[data-testid="task-board-status-attention"]')?.getAttribute('aria-pressed')),'true');
    assert.equal(await exists(pendingRow),false,'A 的筛选排除历史项目的待处理任务');
    assert.equal((await state()).project,projectB,'查看 A 项目任务不改变当前对话项目');
    await click('project-actions',projectB);
    await wait('B 菜单显示查看项目任务',()=>dom(project=>{
      const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(item=>item.dataset.project===project);
      return Boolean(group?.querySelector('[data-testid="project-tasks"]'));
    },projectB));
    await click('project-tasks',projectB);
    await wait('同名项目 B 的看板过滤器准确区分路径',async()=>
      await boardProject()===projectTeamKey(projectB) && await exists('task-board-empty'));
    await click('project-actions',legacyProject);
    await click('project-tasks',legacyProject);
    await wait('切换到历史项目显示它的待处理任务',async()=>await boardProject()===projectTeamKey(legacyProject) && await exists(pendingRow));
    assert.equal((await state()).project,projectB);
    await openSidebarModels(projectB);
    assert.match(await dom(()=>document.querySelector('[data-testid="project-models-role-developer"]')?.textContent || ''),/project-b-dev/);
    assert.equal(await exists('project-models-override-developer'),false,'任务看板打开项目模型不应显示对话临时覆盖');
    await closeSidebarModels(projectB);
    assert.equal(await boardProject(),projectTeamKey(legacyProject),'关闭项目模型后保留原任务看板筛选');
    assert.equal(await exists(pendingRow),true,'关闭项目模型后保留看板任务');
    await click('task-board-completed');
    await wait('切回最近完成页保留各自独立项目筛选 B',async()=>await exists('task-board-back') && await boardProject()===projectTeamKey(projectB));
    await selectBoardProject('');
    await wait('恢复最近完成页全部项目筛选',async()=>await boardProject()==='' && await exists('task-board-row-'+legacyRun));
    await selectBoardProject(projectTeamKey(projectA));
    await click('task-board-back');
    await wait('返回当前任务页保留各自项目筛选与状态筛选',async()=>!(await exists('task-board-back')) &&
      await boardProject()===projectTeamKey(legacyProject) && await boardStatus('attention'));
    assert.equal((await state()).project,projectB);
    await click('nav-chat');
    await wait('返回对话后保留原项目与草稿',async()=>await readyForProject(projectB) && await prompt()==='请修复示例入口。');
    const rule=await dom(project=>window.agentDeck.saveAutomation({
      name:'无任务项目关联规则',project,roleId:'reviewer',text:'例行核对',enabled:true,schedule:{type:'interval',minutes:43200},
    }),projectA);
    assert.equal(rule.enabled,true);
    await assertRoles();
    assert.deepEqual(await boardPreferences(),[legacyProject,'attention',projectA]);
    console.log('PASS 当前任务项目、状态及最近完成项目分别保存到界面偏好。');
    console.log('PASS 两个同名项目各自显示岗位模型；侧栏和工具栏关闭后分别归还焦点，保留任务看板与原草稿，其他项目不显示当前对话的本轮模型。');
    console.log('PASS 通过 Enter 从跨项目最近完成页打开项目任务，保留状态筛选，按路径区分同名项目，返回后保留原项目和草稿。');
    console.log('PASS 通过工作台选 A、B，反复点回无任务项目无重复，同名目录可区分，两项目固定与取消固定正常，旧任务可打开。');
  } else if(afterSelection) {
    await assertGroups(projectA,projectB);
    assert.deepEqual((await groups()).map(group=>group.project),[projectA,legacyProject,legacyCurrent,projectB]);
    assert.deepEqual((await groups()).filter(group=>group.pinned).map(group=>group.project),[projectA]);
    assert.deepEqual((await state()).pinnedProjects,[projectTeamKey(projectA)]);
    await wait('重启后 B 的新任务输入区已就绪',()=>readyForProject(projectB));
    await click('nav-board');
    await wait('重启后恢复当前任务项目和状态',async()=>await exists('task-board-completed') &&
      await boardProject()===projectTeamKey(legacyProject) && await boardStatus('attention') &&
      await exists('task-board-row-'+legacyPendingRun));
    await click('task-board-completed');
    await wait('重启后恢复最近完成页自己的项目',async()=>await exists('task-board-back') &&
      await boardProject()===projectTeamKey(projectA) && await exists('task-board-empty'));
    assert.equal(await boardRecentSort(),'execution','重启后恢复按执行用时排序');
    await selectBoardProject(projectTeamKey(legacyProject));
    await wait('重启后的排序应用于有任务的项目',()=>exists('task-board-row-'+recentA));
    assert.deepEqual(await recentRows(),executionOrder,'重启后按恢复的执行用时排序重排最近 40 轮');
    await selectBoardProject(projectTeamKey(projectA));
    await selectBoardRecentSort('duration');
    await click('task-board-back');
    await wait('返回当前任务时重启恢复的筛选仍有效',async()=>await boardProject()===projectTeamKey(legacyProject) &&
      await boardStatus('attention'));
    assert.deepEqual(await boardPreferences(),[legacyProject,'attention',projectA]);
    await click('nav-chat');
    await wait('恢复筛选检查结束后返回 B 的新任务输入区',()=>readyForProject(projectB));
    console.log('PASS 进程重启恢复两个看板各自的项目和当前任务状态筛选。');
    await draft('请修复示例入口。');
    await wait('已写入本次进程中 B 的新任务草稿',async()=>await prompt()==='请修复示例入口。');
    await click(legacyRow);
    await wait('打开历史对话的输入区',async()=>await exists('run-'+legacyRun) && await readyForProject(legacyProject));
    await draft('历史对话的跟进草稿。');
    await wait('历史对话草稿已写入',async()=>await prompt()==='历史对话的跟进草稿。');
    await openSidebarModels(projectA);
    assert.match(await dom(()=>document.querySelector('[data-testid="project-models-role-developer"]')?.textContent || ''),/project-a-dev.*高/);
    await closeSidebarModels(projectA);
    assert.equal(await exists('run-'+legacyRun),true);
    assert.equal(await composerProject(),legacyProject);
    assert.equal(await prompt(),'历史对话的跟进草稿。');
    await openSidebarModels(projectA);
    await click('project-models-edit-team');
    await wait('历史对话中打开 A 的团队编辑器',async()=>await dialogPath('project-team-editor','.team-path')===projectA);
    await wait('编辑器显示 A 项目独有的模型目录项',()=>developerCatalogHas('project-a-catalog-model'));
    assert.equal(await developerCatalogHas('project-b-catalog-model'),false);
    await click('project-team-cancel');
    await wait('关闭 A 的团队编辑器',async()=>!(await exists('project-team-editor')));
    await click('project-actions',projectA);
    await wait('A 菜单显示查看项目任务',()=>dom(project=>{
      const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(item=>item.dataset.project===project);
      return group?.querySelector('[data-testid="project-tasks"]')?.textContent==='查看项目任务';
    },projectA));
    await click('project-tasks',projectA);
    await wait('从历史对话打开 A 的当前任务看板',async()=>await exists('task-board-status-all') &&
      await boardProject()===projectTeamKey(projectA));
    assert.equal((await state()).project,projectB);
    const beforeEdit=(await state()).projectTeams;
    async function editB() {
      await openSidebarModels(projectB);
      assert.match(await dom(()=>document.querySelector('[data-testid="project-models-role-developer"]')?.textContent || ''),/project-b-dev.*低/);
      await click('project-models-edit-team');
      await wait('B 项目团队编辑器打开',async()=>await dialogPath('project-team-editor','.team-path')===projectB);
      await wait('编辑器显示 B 项目独有的模型目录项',()=>developerCatalogHas('project-b-catalog-model'));
      assert.equal(await developerCatalogHas('project-a-catalog-model'),false);
      await dom(()=>{
        const field=document.querySelector('[data-testid="project-team-model-developer"]');
        field.value='project-b-catalog-model';
        field.dispatchEvent(new Event('change',{bubbles:true}));
      });
      await wait('仅在编辑器草稿中选中 B 的另一个模型',()=>dom(()=>
        document.querySelector('[data-testid="project-team-model-developer"]')?.value==='project-b-catalog-model'));
    }
    const editorClosed=async()=>{
      const active=await activeInfo();
      return !(await exists('project-team-editor')) && active.project===projectB && active.testid==='project-actions';
    };
    await editB();
    await click('project-team-cancel');
    await wait('取消编辑并归还焦点到 B 操作按钮',editorClosed);
    assert.deepEqual((await state()).projectTeams,beforeEdit);
    await editB();
    await click('project-team-save');
    await wait('显式保存后关闭 B 的团队编辑器',async()=>!(await exists('project-team-editor')));
    try {
      await wait('保存后归还焦点到 B 操作按钮',editorClosed);
    } catch(error) {
      throw new Error(`${error.message}（当前焦点 ${JSON.stringify(await activeInfo())}）`,{cause:error});
    }
    assert.deepEqual((await state()).projectTeams,{
      ...beforeEdit,[projectTeamKey(projectB)]:{...beforeEdit[projectTeamKey(projectB)],
        profiles:{developer:{provider:'codex',model:'project-b-catalog-model',effort:''}}},
    });
    assert.equal(await boardProject(),projectTeamKey(projectA),'关闭项目团队后保留 A 的任务看板筛选');
    assert.equal((await state()).project,projectB);
    await click('nav-chat');
    await wait('返回后继续编辑原历史对话和草稿',async()=>await exists('run-'+legacyRun) &&
      await readyForProject(legacyProject) && await prompt()==='历史对话的跟进草稿。');
    console.log('PASS 从历史对话查看 A 后保留原对话与草稿；在 A 的看板取消编辑 B 时两项目均不变，显式保存只更新 B。');
    await click('new-thread');
    await wait('B 的新任务草稿仍可恢复',async()=>await readyForProject(projectB) && await prompt()==='请修复示例入口。');
    assert.deepEqual(await boardPreferences(),[projectA,'attention',projectA]);
    await click('project-actions',projectA);
    await click('project-remove',projectA);
    await wait('删除项目确认',()=>dom(()=>document.querySelector('[data-testid="remove-project-dialog"]')?.open));
    await click('cancel-project-remove');
    await wait('取消删除后保留项目和草稿',async()=>!(await exists('remove-project-dialog')) &&
      (await groups()).some(group=>group.project===projectA && group.pinned) && await prompt()==='请修复示例入口。');
    await click('project-actions',projectA);
    await click('project-remove',projectA);
    await wait('删除项目确认',()=>dom(()=>document.querySelector('[data-testid="remove-project-dialog"]')?.open));
    await click('confirm-project-remove');
    await wait('A 从侧栏移除',async()=>!(await groups()).some(group=>group.project===projectA));
    await assertGroups(projectB);
    const removed=await state();
    assert.equal(removed.project,projectB);
    assert.equal(await composerProject(),projectB);
    assert.deepEqual(removed.removedProjects,[projectTeamKey(projectA)]);
    assert.deepEqual(removed.pinnedProjects,[]);
    assert.deepEqual([removed.automations.rules[0].enabled,removed.automations.rules[0].nextAt],[false,null]);
    assert.equal(fs.readFileSync(marker,'utf8'),'本机文件');
    await assertRoles();
    await click('nav-board');
    await wait('删除 A 后当前任务看板下拉不再出现 A 且重置筛选',async()=>{
      const options=await boardProjectOptions();
      return await exists('task-board-completed') && await boardProject()==='' && await boardStatus('attention') &&
        options.length===3 && !options.some(option=>option.value===projectTeamKey(projectA)) &&
        options.some(option=>option.value===projectTeamKey(projectB) && option.text==='素材');
    });
    await click('task-board-completed');
    await wait('删除 A 后最近完成看板下拉不再出现 A 且保留全部历史',async()=>{
      const options=await boardProjectOptions();
      return await exists('task-board-back') && await boardProject()==='' &&
        options.length===3 && !options.some(option=>option.value===projectTeamKey(projectA)) &&
        await exists('task-board-row-'+legacyRun);
    });
    await click('nav-chat');
    await wait('切回对话后继续后续移除校验',()=>readyForProject(projectB));
    assert.deepEqual(await boardPreferences(),['','attention','']);
    console.log('PASS 进程重启保留 A 的固定状态与 A、B 项目，删除已固定且非当前的 A 后 B 仍为当前项目，旧固定偏好已清除，关联规则暂停，本机文件保留。');
  } else {
    await assertGroups(projectB);
    assert.deepEqual((await state()).pinnedProjects,[]);
    assert.equal((await state()).project,projectB);
    await click('nav-board');
    await wait('删除后再重启，当前任务项目为全部且仍保留状态',async()=>await exists('task-board-completed') &&
      await boardProject()==='' && await boardStatus('attention') &&
      !(await boardProjectOptions()).some(option=>option.value===projectTeamKey(projectA)));
    await click('task-board-completed');
    await wait('删除后再重启，最近完成项目为全部且已删除项目不可选',async()=>await exists('task-board-back') &&
      await boardProject()==='' && !(await boardProjectOptions()).some(option=>option.value===projectTeamKey(projectA)) &&
      await exists('task-board-row-'+legacyRun));
    assert.equal(await boardRecentSort(),'duration','再次重启后恢复最后选择的验证耗时排序');
    console.log('PASS 最近完成默认按完成时间排序，两次进程重启分别恢复最后选择的执行用时及验证耗时排序。');
    await click('task-board-back');
    assert.deepEqual(await boardPreferences(),['','attention','']);
    await openLegacyTask();
    await chooseFolder(alias,projectA);
    await chooseFolder(projectB);
    await chooseFolder(projectA);
    await assertGroups(projectA,projectB);
    const restored=await state();
    assert.deepEqual(restored.selectedProjects,[legacyCurrent,projectB,projectA]);
    assert.deepEqual(restored.removedProjects,[]);
    assert.deepEqual(restored.pinnedProjects,[]);
    assert.equal((await groups()).some(group=>group.pinned),false);
    assert.equal(restored.automations.rules[0].enabled,false);
    assert.equal(fs.readFileSync(marker,'utf8'),'本机文件');
    await assertRoles();
    await click('project-actions',legacyProject);
    await click('project-remove',legacyProject);
    await wait('删除历史项目确认',()=>dom(()=>document.querySelector('[data-testid="remove-project-dialog"]')?.open));
    await click('confirm-project-remove');
    await wait('历史项目从侧栏移除',async()=>!(await groups()).some(group=>group.project===legacyProject));
    await click('nav-board');
    await wait('已移除历史项目从当前任务看板和下拉移除',async()=>{
      const options=await boardProjectOptions();
      return await exists('task-board-completed') &&
        !options.some(option=>option.value===projectTeamKey(legacyProject)) &&
        !(await exists('task-board-row-'+legacyPendingRun));
    });
    await click('task-board-completed');
    await wait('已移除项目的历史交付仍保留在最近完成全部历史中且下拉不可选',async()=>{
      const options=await boardProjectOptions();
      return await exists('task-board-back') &&
        !options.some(option=>option.value===projectTeamKey(legacyProject)) &&
        await exists('task-board-row-'+legacyRun);
    });
    console.log('PASS 进程重启保留删除状态且不会因旧固定偏好重现，经目录联接和原路径重选只恢复一条记录且保持未固定，规则保持暂停，旧任务和职位保留。');
    console.log('PASS 删除项目清理两个看板的项目偏好，重启保持全部项目及原状态筛选。');

    await dom((keys,values)=>keys.forEach((key,index)=>localStorage.setItem(key,values[index])),boardStorageKeys,
      [legacyProject,'unknown-status',unselected]);
    const reloaded=once(win.webContents,'did-finish-load');
    win.reload();
    await reloaded;
    await wait('重新加载后默认打开任务对话',()=>readyForProject(projectA));
    await click('nav-board');
    await wait('已删除的保存项目和未知状态均回到全部',async()=>await exists('task-board-completed') &&
      await boardProject()==='' && await boardStatus('all'));
    await click('task-board-completed');
    await wait('最近完成页的未知保存项目回到全部',async()=>await exists('task-board-back') &&
      await boardProject()==='' && await exists('task-board-row-'+legacyRun));
    assert.deepEqual(await boardPreferences(),['','','']);
    console.log('PASS 重新加载界面时，保存的已删除项目、未知项目及未知状态均回到全部。');
    await verifyProjectDisambiguation();
    await verifySidebarProjectSearch();
    await verifySidebarSearchComposition();
  }
  app.quit();
}

verify().catch(async error=>{
  if(keyboardFailureEvidence) {
    try {
      console.error(`${error.name}: ${error.message} | 键盘焦点证据 ${JSON.stringify(await keyboardFailureEvidence())}`);
    } catch(evidenceError) {
      console.error('读取键盘焦点证据失败',evidenceError);
    }
  }
  console.error(error);
  app.exit(1);
});
