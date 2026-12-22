'use strict';

const {app,BrowserWindow,dialog}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-project-team-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite')) ||
    [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())) {
  console.error('项目团队回归需要新的隔离测试目录。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'),'desktop');
const {Store}=require(path.join(desktop,'core/store.cjs'));
const {AntigravityEmptyAfterDenial,antigravityEmptyAfterDenial}=require(path.join(desktop,'core/provider-errors.cjs'));
const {projectTeamKey}=require(path.join(desktop,'core/project-team.cjs'));
const base=fs.realpathSync(root);
const target=path.join(base,'target'),source=path.join(base,'source'),blank=path.join(base,'blank');
const targetKey=projectTeamKey(target),sourceKey=projectTeamKey(source),blankKey=projectTeamKey(blank);
const database=path.join(profile,'workspace.sqlite');
process.env.AGENTDECK_DATA_DIR=profile;
for(const folder of [target,source,blank,profile]) fs.mkdirSync(folder,{recursive:true});
function writeScripts(folder,names) {
  fs.writeFileSync(path.join(folder,'package.json'),JSON.stringify({scripts:Object.fromEntries(names.map(name=>[name,'node --version']))}));
}
writeScripts(target,['test:target','test:target-review']);
writeScripts(source,['test:source','test:source-review']);
const sourceFiles=fs.readFileSync(path.join(source,'package.json'),'utf8');
const initial={roleIds:['manager','reviewer'],profiles:{reviewer:{provider:'codex',model:'target-reviewer',effort:''}},
  requiredTest:'npm:test:target',autoReviewTest:'npm:test:target-review'};
const seed=new Store(database);
try {
  seed.set('project',target);
  seed.saveProjectTeam(target,initial);
  seed.setRoleEnabled('designer',false);
} finally {seed.close();}

const providers=require(path.join(desktop,'core/providers.cjs'));
const createProviders=providers.createProviders;
const continueReview=Promise.withResolvers();
const reviewSession='fixture-original-review';
let catalogGate,reviewCalls=0,listModelsCalls=0;
let modelGroupProvider;
providers.createProviders=(...args)=>({...createProviders(...args),
  findBinary:()=>process.execPath,
  async probeTools() {
    return ['codex','antigravity'].map(id=>({id,name:id,available:true,path:process.execPath,access:['read','write']}));
  },
  async listModels({provider,project}) {
    listModelsCalls++;
    if(modelGroupProvider && project===modelGroupProvider.project) return modelGroupProvider.listModels({provider,project});
    assert.ok([target,blank].includes(project),'模型目录应使用当前项目');
    if(provider==='antigravity') return {defaultModel:'gemini-4-neon',models:[{id:'gemini-4-neon'}]};
    if(catalogGate) {
      catalogGate.entered();
      await catalogGate.release;
    }
    return {defaultModel:'shared-reviewer',models:[
      {id:'target-reviewer'},{id:'source-developer',efforts:['high']},{id:'shared-reviewer',efforts:['low']},
    ]};
  },
  async readCodexRateLimits() {
    return {status:'ready',aboveReserve:true,windows:[{remainingPercent:100}]};
  },
  async runStep(call) {
    if(modelGroupProvider) return modelGroupProvider.runStep(call);
    if(call.role.id==='reviewer' && call.prompt.includes('权限原因显示夹具')) {
      assert.deepEqual([call.role.provider,call.role.access],['antigravity','read']);
      throw new AntigravityEmptyAfterDenial('fixture-denial-card','gemini-4-neon','',
        ['read-only-write','workspace-path','unsupported-tool','read-only-write','../private-target-429.txt']);
    }
    if(call.schema?.properties.tasks) return {text:JSON.stringify({reply:'实施后审查',tasks:[
      {key:'edit',role:'developer',goal:'写入交付文件',after:[]},
      {key:'check',role:'reviewer',goal:'核对测试回执',after:['edit']},
    ]})};
    if(call.role.access==='write') fs.writeFileSync(path.join(call.project,'delivery.txt'),'ready');
    if(!call.schema?.properties.verdict) return {text:'已完成'};
    assert.deepEqual([call.role.provider,call.role.access,call.project],['antigravity','read',target]);
    const profile={sessionId:reviewSession,model:'gemini-4-neon',effort:''};
    call.onUpdate(profile);
    if(++reviewCalls===1) throw new AntigravityEmptyAfterDenial(profile.sessionId,profile.model,profile.effort,['read-only-write']);
    assert.equal(call.sessionId,reviewSession);
    call.beforePrompt(profile);
    call.onLifecycle({type:'submitted',pid:process.pid,method:'session/prompt'});
    await Promise.race([continueReview.promise,delay(12000,undefined,{ref:false})]);
    return {...profile,text:JSON.stringify({verdict:'pass',summary:'已核对测试资料',checks:[]})};
  },
});
let pickedFolder=blank;
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[pickedFolder]});
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+12000;
  while(Date.now()<end) {const value=await read();if(value)return value;await delay(30);}
  throw new Error('等待超时：'+label);
}
function savedTeams() {
  const db=new DatabaseSync(database,{readOnly:true});
  try {return JSON.parse(db.prepare("SELECT body FROM settings WHERE key='projectTeamsV1'").get().body);}
  finally {db.close();}
}

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const id=name=>'[data-testid="'+name+'"]';
  const read=(name,property)=>dom((selector,key)=>document.querySelector(selector)?.[key],id(name),property);
  const choose=name=>dom(selector=>document.querySelector(selector).click(),id(name));
  const field=name=>'project-team-'+name;
  const close=()=>choose(field('cancel'));
  const value=name=>read(field(name),'value');
  const sourceControl=field('source');
  const continuationSwitch=field('continue-original-review');
  async function openTeam() {
    await wait('项目团队入口',()=>read('edit-project-team','tagName'));
    await choose('edit-project-team');
    await wait('项目测试清单',async()=>(await read(field('required-test'),'disabled'))===false);
  }
  async function saveTeam() {
    await choose(field('save'));
    await wait('团队已保存',async()=>!await read(field('editor'),'open'));
  }
  async function checkTests(timing='after-unverified') {
    assert.equal(await value('required-test'),initial.requiredTest);
    assert.equal(await value('auto-review-test'),initial.autoReviewTest);
    assert.equal(await value('auto-review-timing'),timing);
  }
  await wait('职位页入口',()=>read('nav-roles','tagName'));
  await choose('nav-roles');
  await openTeam();
  assert.equal(await read(sourceControl,'tagName'),undefined);
  assert.equal(await read(continuationSwitch,'checked'),false);
  assert.match(await dom(selector=>document.querySelector(selector).closest('section').textContent,id(continuationSwitch)),/增加一次模型调用/);
  await checkTests();
  await close();

  const originalSource=await dom((project,team)=>window.agentDeck.saveProjectTeam({project,team}),source,{
    roleIds:['designer','developer','reviewer'],
    profiles:{developer:{provider:'codex',model:'source-developer',effort:'high'},reviewer:{provider:'codex',model:'obsolete',effort:''}},
    reviewFallback:{provider:'codex',model:'shared-reviewer',effort:'low'},
    requiredTest:'npm:test:source',autoReviewTest:'npm:test:source-review',
    autoReviewTiming:'before-review',
  });
  await assert.rejects(dom((project,team)=>window.agentDeck.saveProjectTeam({project,team}),target,{
    ...initial,autoReviewTest:'npm:test:source-review',autoReviewTiming:'before-review',
  }),/已不在项目测试清单/);
  await assert.rejects(dom((project,source)=>window.agentDeck.projectTeamDraft(project,source),target,blankKey),/找不到可沿用/);
  await assert.rejects(dom((project,source)=>window.agentDeck.projectTeamDraft(project,source),target,targetKey),/找不到可沿用/);

  await openTeam();
  await wait('唯一来源一步可选',async()=>await read(sourceControl,'tagName')==='BUTTON');
  assert.match(await read(sourceControl,'textContent'),/从其他项目沿用团队 · source/);
  let entered=false;
  const gate=Promise.withResolvers();
  catalogGate={entered:()=>{entered=true;},release:gate.promise};
  try {
    await dom(()=>window.agentDeck.refreshTools());
    await choose(sourceControl);
    await wait('模型目录读取中',()=>entered);
    await close();
    await openTeam();
    assert.equal(await read(field('role-developer'),'checked'),false);
    await checkTests();
    assert.deepEqual(savedTeams(),{[targetKey]:initial,[sourceKey]:originalSource});
  } finally {
    catalogGate=null;
    gate.resolve();
  }
  console.log('PASS 唯一来源一步可选，模型目录读取中可取消，项目团队与测试选择仍为原值。');

  await choose(sourceControl);
  const result=await wait('沿用来源及跳过项',()=>read(field('source-result'),'textContent'));
  assert.ok(result.includes(sourceKey));
  assert.match(result,/交互设计师.*已停用/);
  assert.match(result,/审查员.*模型已不在目录中/);
  assert.equal(await read(field('role-developer'),'checked'),true);
  assert.equal(await read(field('role-designer'),'checked'),false);
  assert.equal(await value('model-developer'),'source-developer');
  assert.equal(await value('effort-developer'),'high');
  assert.equal(await value('review-fallback-model'),'shared-reviewer');
  assert.equal(await value('review-fallback-effort'),'low');
  await checkTests();
  assert.deepEqual(savedTeams()[targetKey],initial);
  await close();
  assert.deepEqual(savedTeams()[targetKey],initial);

  await openTeam();
  assert.equal(await value('model-reviewer'),'target-reviewer');
  await choose(sourceControl);
  await wait('沿用完成',()=>read(field('source-result'),'textContent'));
  // Even a previously saved script that disappeared from the target manifest stays selected.
  writeScripts(target,['test:target']);
  await saveTeam();
  const saved={...initial,roleIds:['manager','developer','reviewer'],
    profiles:{developer:{provider:'codex',model:'source-developer',effort:'high'}},
    reviewFallback:originalSource.reviewFallback};
  assert.deepEqual(savedTeams(),{[targetKey]:saved,[sourceKey]:originalSource});
  assert.equal(fs.readFileSync(path.join(source,'package.json'),'utf8'),sourceFiles);
  await openTeam();
  await checkTests();
  assert.equal(await value('model-developer'),'source-developer');
  writeScripts(target,['test:target','test:target-review']);
  await dom(selector=>{
    const field=document.querySelector(selector);
    field.value='before-review';
    field.dispatchEvent(new Event('change',{bubbles:true}));
  },id(field('auto-review-timing')));
  await saveTeam();
  saved.autoReviewTiming='before-review';
  assert.deepEqual(savedTeams()[targetKey],saved);
  await openTeam();
  await checkTests('before-review');
  await choose(continuationSwitch);
  await saveTeam();
  assert.equal(savedTeams()[targetKey].continueOriginalReview,true);
  await openTeam();
  assert.equal(await read(continuationSwitch,'checked'),true);
  await close();
  console.log('PASS 旧项目默认待验证时补测，沿用保留当前两项测试和时机，跨项目脚本被拒绝，审查前时机可保存并重开。');

  const ref=await dom(()=>window.agentDeck.send({text:'请 @开发工程师 写交付文件，再请 @审查员 核对测试。',
    modelOverrides:{reviewer:{provider:'antigravity'}}}));
  const threadButton='thread-'+ref.threadId;
  await wait('新任务入口',()=>read(threadButton,'tagName'));
  await choose(threadButton);
  const current=async()=>(await dom(threadId=>window.agentDeck.threadDetail({threadId}),ref.threadId)).thread.runs.find(run=>run.id===ref.runId);
  const ongoing=await wait('已发送继续请求',async()=>{
    const run=await current(),step=run.steps.find(item=>item.originalReviewContinuation?.submittedAt);
    return step && {run,step};
  });
  await assert.rejects(dom(project=>window.agentDeck.removeProject(project),target),/还有任务或验证正在执行/);
  const statusId='original-review-continuation-'+ongoing.step.id;
  const receipt=ongoing.run.verifications[0];
  assert.deepEqual([receipt.scriptId,receipt.workbenchTest,receipt.state,receipt.exitCode],['npm:test:target-review',true,'passed',0]);
  assert.match(await wait('继续状态可见',()=>read(statusId,'textContent')),/正在继续.*第 1 次观察到权限拒绝.*第 2 次.*已发送/);
  continueReview.resolve();
  await wait('继续审查完成',async()=>(await current()).state==='completed');
  await wait('完成状态可见',async()=>/继续后已完成审查/.test(await read(statusId,'textContent')));
  await dom(selector=>[...document.querySelectorAll(selector+' button')].find(button=>button.textContent.includes('尝试记录')).click(),id(statusId));
  await wait('尝试详情可见',()=>read('detail-original-review-continuation-'+ongoing.step.id,'textContent'));
  await wait('原尝试事实仍可见',async()=>/本轮观察到权限拒绝/.test(await read('detail-attempt-history-'+ongoing.step.id,'textContent')));
  assert.match(await read('detail-attempt-history-'+ongoing.step.id,'textContent'),/只读职位尝试写入文件/);
  await dom(selector=>[...document.querySelectorAll(selector+' button')].find(button=>button.textContent.includes('测试回执')).click(),id(statusId));
  await wait('打开关联测试回执',()=>read('verification-record-'+receipt.id,'textContent'));
  const settled=await current();
  assert.equal(reviewCalls,2);
  assert.equal(settled.verifications.filter(item=>item.preReview).length,1);
  assert.equal(settled.steps.find(step=>step.id===ongoing.step.id).verdict,'pass');
  await choose('nav-roles');
  await openTeam();
  await choose(continuationSwitch);
  await saveTeam();
  assert.deepEqual(savedTeams()[targetKey],saved);
  await openTeam();
  assert.equal(await read(continuationSwitch,'checked'),false);
  const quotaSwitch=field('antigravity-quota-fallback');
  assert.equal(await read(quotaSwitch,'checked'),false);
  assert.match(await dom(selector=>document.querySelector(selector).closest('section').textContent,id(quotaSwitch)),/仅在 Antigravity 真实调用因额度受限/);
  await choose(quotaSwitch);
  await wait('Codex 接续模型列表就绪',()=>dom(selector=>Boolean(document.querySelector(selector+' option[value="source-developer"]')),id(field('antigravity-quota-fallback-model'))));
  assert.match(await read(field('antigravity-quota-fallback-summary'),'textContent'),/CLI 默认/);
  await dom(selector=>{
    const el=document.querySelector(selector);
    el.value='source-developer';
    el.dispatchEvent(new Event('change',{bubbles:true}));
  },id(field('antigravity-quota-fallback-model')));
  await dom(selector=>{
    const el=document.querySelector(selector);
    el.value='high';
    el.dispatchEvent(new Event('change',{bubbles:true}));
  },id(field('antigravity-quota-fallback-effort')));
  assert.match(await read(field('antigravity-quota-fallback-summary'),'textContent'),/source-developer.*高/);
  const quotaReserveToggle=field('antigravity-quota-reserve-toggle');
  const quotaReserveInput=field('antigravity-quota-reserve-percent');
  assert.equal(await read(quotaReserveToggle,'checked'),false);
  await choose(quotaReserveToggle);
  await wait('保留百分比输入框可见',async()=>await value('antigravity-quota-reserve-percent')==='30');
  assert.match(await read(field('antigravity-quota-fallback-summary'),'textContent'),/最低保留 30% 剩余额度/);
  await saveTeam();
  assert.deepEqual(savedTeams()[targetKey].antigravityQuotaFallback,{provider:'codex',model:'source-developer',effort:'high',codexReservePercent:30});
  assert.deepEqual(savedTeams()[targetKey].reviewFallback,saved.reviewFallback);
  await openTeam();
  assert.equal(await read(quotaSwitch,'checked'),true);
  assert.equal(await value('antigravity-quota-fallback-model'),'source-developer');
  assert.equal(await value('antigravity-quota-fallback-effort'),'high');
  assert.equal(await read(quotaReserveToggle,'checked'),true);
  assert.equal(await read(quotaReserveInput,'value'),'30');
  await choose(quotaSwitch);
  await saveTeam();
  assert.equal(savedTeams()[targetKey].antigravityQuotaFallback,undefined);
  assert.deepEqual(savedTeams()[targetKey],saved);
  console.log('PASS 工作台可开关自动继续与 Antigravity 额度不足 Codex 接续，原设置保持不变。');

  await choose(threadButton);
  const projectControl='select-project';
  await wait('旧任务与项目已打开',async()=>await read(projectControl,'title')===target &&
    await read('run-'+ref.runId,'tagName'));
  await choose(projectControl);
  await wait('已切换到新项目并退出旧任务',async()=>await read(projectControl,'title')===blank &&
    !await read('run-'+ref.runId,'tagName'));
  const denialRef=await dom(()=>window.agentDeck.send({text:'@审查员 请只读核对权限原因显示夹具，不要委派。',
    modelOverrides:{reviewer:{provider:'antigravity'}}}));
  const denialThread='thread-'+denialRef.threadId;
  await wait('权限原因任务入口',()=>read(denialThread,'tagName'));
  await choose(denialThread);
  const denied=await wait('权限原因任务失败',async()=>{
    const {thread}=await dom(threadId=>window.agentDeck.threadDetail({threadId}),denialRef.threadId);
    const run=thread.runs.find(run=>run.id===denialRef.runId);
    return run?.state==='failed' && run.steps.find(step=>step.roleId==='reviewer');
  });
  const checkDenialText=text=>{
    assert.ok(text.includes(antigravityEmptyAfterDenial));
    assert.match(text,/只读职位尝试写入文件.*路径检查拒绝.*不支持的工具/u);
    assert.equal(text.match(/只读职位尝试写入文件/gu).length,1);
    assert.doesNotMatch(text,/private-target-429/u);
  };
  checkDenialText(await wait('会话失败卡显示权限原因',async()=>{
    const content=await read('reply-'+denied.id,'textContent');
    return content?.includes('本轮观察到的权限拒绝原因') && content;
  }));
  await dom(selector=>document.querySelector(selector+' .run-inspect').click(),id('run-'+denialRef.runId));
  await wait('右侧执行步骤入口',()=>read('step-'+denied.id,'tagName'));
  await choose('step-'+denied.id);
  checkDenialText(await wait('步骤详情显示权限原因',async()=>{
    const content=await read('inspector','textContent');
    return content?.includes('本轮观察到的权限拒绝原因') && content;
  }));
  console.log('PASS 会话失败卡、右侧执行详情和续接历史显示已知的权限拒绝原因。');

  await choose('nav-roles');
  await openTeam();
  assert.equal(await dom(selector=>document.querySelector(selector).querySelector('.team-path').title,id(field('editor'))),blank);
  await wait('新项目提供两个来源',async()=>await read(sourceControl,'tagName')==='SELECT');
  assert.deepEqual(await dom(selector=>[...document.querySelector(selector).options]
    .map(option=>option.value).filter(Boolean).sort(),id(sourceControl)),[sourceKey,targetKey].sort());
  assert.equal(await read(field('role-developer'),'checked'),true);
  assert.equal(await value('model-developer'),undefined);
  assert.equal(await value('review-fallback-provider'),'');
  assert.equal(await value('required-test'),'');
  assert.equal(await value('auto-review-test'),'');
  await dom((selector,source)=>{
    const element=document.querySelector(selector);
    element.value=source;
    element.dispatchEvent(new Event('change',{bubbles:true}));
  },id(sourceControl),sourceKey);
  const secondResult=await wait('多来源选中指定项目',()=>read(field('source-result'),'textContent'));
  assert.ok(secondResult.includes(sourceKey));
  assert.equal(await value('auto-review-timing'),undefined);
  await saveTeam();
  const teams=savedTeams();
  assert.ok(teams[blankKey]);
  for(const key of ['requiredTest','autoReviewTest','autoReviewTiming']) assert.equal(teams[blankKey][key],undefined);
  assert.deepEqual(teams[targetKey],saved);
  assert.deepEqual(teams[sourceKey],originalSource);
  console.log('PASS 新空白项目默认关闭，沿用并保存后没有来源项目的脚本或时机。');

  // A Python/Web project offers its own script. Inspecting or saving the
  // recommendation must never execute code from the project directory.
  fs.writeFileSync(path.join(blank,'verify.py'),"open('unexpected-test.txt','w').close()\n");
  fs.writeFileSync(path.join(blank,'index.html'),'<title>QA fixture</title>');
  const qaSwitch=field('smart-qa');
  const selectOption=(name,value)=>dom((selector,value)=>{
    const element=document.querySelector(selector);
    element.value=value;
    element.dispatchEvent(new Event('change',{bubbles:true}));
  },id(field(name)),value);
  await openTeam();
  assert.equal(await read(qaSwitch,'checked'),false);
  assert.equal(await value('auto-review-test'),'');
  assert.match(await read(field('recommendation'),'textContent'),/verify\.py.*浏览器/);
  assert.match(await read(field('capability-developer'),'textContent'),/可修改文件.*受限终端/);
  await selectOption('provider-developer','antigravity');
  await wait('选择 Antigravity 后显示执行边界',async()=>
    /可修改文件.*无终端和浏览器/.test(await read(field('capability-developer'),'textContent')));
  await choose(qaSwitch);
  await choose(field('apply-recommendation'));
  await close();
  await wait('取消不应保存测试设置',async()=>!await read(field('editor'),'open'));
  assert.deepEqual(savedTeams(),teams);
  await openTeam();
  assert.equal(await read(qaSwitch,'checked'),false);
  assert.equal(await value('auto-review-test'),'');
  await choose(qaSwitch);
  await choose(field('apply-recommendation'));
  await wait('采用审查前推荐脚本',async()=>await value('auto-review-test')==='python:verify' &&
    await value('auto-review-timing')==='before-review');
  await saveTeam();
  assert.deepEqual(savedTeams()[blankKey],{...teams[blankKey],smartQA:true,autoReviewTest:'python:verify',autoReviewTiming:'before-review'});
  await openTeam();
  assert.equal(await read(qaSwitch,'checked'),true);
  assert.equal(await value('auto-review-test'),'python:verify');
  assert.equal(await value('auto-review-timing'),'before-review');
  assert.match(await read(field('recommendation'),'textContent'),/已选为审查前测试/);
  assert.equal(fs.existsSync(path.join(blank,'unexpected-test.txt')),false);
  await choose(qaSwitch);
  await selectOption('auto-review-test','');
  await saveTeam();
  assert.deepEqual(savedTeams(),teams);
  console.log('PASS 智能验收按项目开关，推荐脚本可取消、保存和重开，选择项目工具后刷新岗位能力，未执行脚本。');

  const owned=await dom(project=>window.agentDeck.saveAutomation({
    name:'待删除项目的定时任务',project,roleId:'reviewer',text:'例行核对',enabled:true,schedule:{type:'interval',minutes:43200},
  }),target);
  const independent=await dom(project=>window.agentDeck.saveAutomation({
    name:'其他项目的定时任务',project,roleId:'reviewer',text:'例行核对',enabled:true,schedule:{type:'interval',minutes:43200},
  }),blank);
  const manifestPath=path.join(target,'package.json');
  const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
  manifest.scripts['test:deletion-board']='node -e "process.exit(1)"';
  const savedManifest=JSON.stringify(manifest);
  fs.writeFileSync(manifestPath,savedManifest);
  const failure=await dom(ref=>window.agentDeck.verifyProject({...ref,kind:'test',scriptId:'npm:test:deletion-board'}),ref);
  assert.equal(failure.exitCode,1);
  const attention=()=>dom(()=>window.agentDeck.taskBoard());
  assert.ok((await attention()).some(row=>row.threadId===ref.threadId));
  const groupExists=project=>dom(project=>Array.from(document.querySelectorAll('[data-testid="project-group"]'))
    .some(group=>group.dataset.project===project),project);
  async function openRemoval(project) {
    await wait('删除菜单所在的项目已显示',()=>groupExists(project));
    await dom(project=>Array.from(document.querySelectorAll('[data-testid="project-group"]'))
      .find(group=>group.dataset.project===project).querySelector('[data-testid="project-actions"]').click(),project);
    await wait('项目操作菜单',()=>read('project-remove','tagName'));
    await choose('project-remove');
    await wait('项目删除确认',()=>read('remove-project-dialog','open'));
  }
  await openRemoval(target);
  assert.match(await read('remove-project-dialog','textContent'),/关联自动化会暂停。本机项目文件和历史对话会保留/);
  await choose('cancel-project-remove');
  await wait('关闭删除确认',async()=>!await read('remove-project-dialog','open'));
  assert.equal(await groupExists(target),true);
  assert.equal(await dom(id=>window.agentDeck.snapshot().then(s=>s.automations.rules.find(rule=>rule.id===id).enabled),owned.id),true);

  await openRemoval(target);
  await choose('confirm-project-remove');
  await wait('历史项目已从左侧删除',async()=>!await groupExists(target));
  const state=await dom(()=>window.agentDeck.workspaceState());
  assert.deepEqual(state.removedProjects,[targetKey]);
  assert.equal(state.project,blank);
  assert.equal(state.automations.rules.find(rule=>rule.id===owned.id).enabled,false);
  assert.equal(state.automations.rules.find(rule=>rule.id===owned.id).nextAt,null);
  assert.equal(state.automations.rules.find(rule=>rule.id===independent.id).enabled,true);
  assert.ok(!(await attention()).some(row=>row.threadId===ref.threadId));
  await assert.rejects(dom(id=>window.agentDeck.runAutomation(id),owned.id),/已从工作台删除/);
  await assert.rejects(dom(threadId=>window.agentDeck.send({threadId,text:'请继续核对'}),ref.threadId),/已从工作台删除/);
  const hits=await dom(()=>window.agentDeck.searchHistory({query:'写交付文件'}));
  assert.ok(hits.results.some(hit=>hit.threadId===ref.threadId),'removed project remains searchable');
  await choose('nav-search');
  await wait('历史搜索可用',()=>read('history-search-input','tagName'));
  await dom(selector=>{
    const field=document.querySelector(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'写交付文件');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  },id('history-search-input'));
  await wait('搜到已删除项目的历史',()=>read('history-search-result-0','tagName'));
  await choose('history-search-result-0');
  await wait('已删除项目的历史可打开',()=>read('removed-project-history','textContent'));
  assert.equal(await read('prompt','tagName'),undefined);
  assert.equal(fs.readFileSync(path.join(target,'delivery.txt'),'utf8'),'ready');
  assert.equal(fs.readFileSync(manifestPath,'utf8'),savedManifest);

  await openRemoval(blank);
  await choose('confirm-project-remove');
  await wait('当前无任务项目已删除',async()=>!await groupExists(blank));
  assert.equal((await dom(()=>window.agentDeck.workspaceState())).project,'');
  const reopened=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
  win.webContents.reload();
  await reopened;
  await wait('工作台重新加载',()=>read('new-thread','tagName'));
  assert.equal(await groupExists(target),false);
  assert.equal(await groupExists(blank),false);
  assert.equal((await dom(()=>window.agentDeck.workspaceState())).project,'');
  const persisted=new DatabaseSync(database,{readOnly:true});
  try {
    assert.deepEqual(JSON.parse(persisted.prepare("SELECT body FROM settings WHERE key='removedProjectsV1'").get().body),[targetKey,blankKey]);
    assert.equal(JSON.parse(persisted.prepare("SELECT body FROM settings WHERE key='project'").get().body),'');
  } finally { persisted.close(); }

  await choose('new-thread');
  pickedFolder=target;
  await wait('选择文件夹入口',()=>read('select-project','tagName'));
  await choose('select-project');
  await wait('重新选择文件夹后恢复项目',()=>groupExists(target));
  assert.equal(await groupExists(blank),false);
  assert.equal(await read(threadButton,'tagName'),'BUTTON');
  assert.deepEqual(savedTeams(),teams);
  const restored=await dom(()=>window.agentDeck.workspaceState());
  assert.deepEqual(restored.removedProjects,[blankKey]);
  assert.equal(restored.automations.rules.find(rule=>rule.id===owned.id).enabled,false);
  console.log('PASS 项目删除可取消，工作进行中会拦截，历史和本机文件保留，同项目规则暂停，重选路径可恢复。');

  const readonlyTeam={...saved,antigravityQuotaFallback:{provider:'codex',model:'source-developer',effort:'high',codexReservePercent:25}};
  await dom((project,team)=>window.agentDeck.saveProjectTeam({project,team}),target,readonlyTeam);
  await wait('任务对话项目模型入口就绪',()=>read('project-models-button','tagName'));
  await delay(100);
  const callsBeforeReadonly=listModelsCalls;
  const keyboard=win.webContents.debugger;
  keyboard.attach('1.3');
  await keyboard.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const press=async (key,code)=>{
    const input={key,code:key,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code};
    const keyDown=key==='Enter'?{type:'keyDown',text:'\r',unmodifiedText:'\r'}:{type:'rawKeyDown'};
    await keyboard.sendCommand('Input.dispatchKeyEvent',{...input,...keyDown});
    await keyboard.sendCommand('Input.dispatchKeyEvent',{...input,type:'keyUp'});
  };
  await dom(selector=>document.querySelector(selector).focus(),id('project-models-button'));
  await press('Enter',13);
  await wait('只读项目模型弹层打开',()=>read('project-models-dialog','open'));
  await delay(100);
  assert.equal(listModelsCalls,callsBeforeReadonly,'打开只读项目模型弹层不应发起 listModels 请求');
  assert.match(await read('project-models-role-manager','textContent'),/继承全局/);
  assert.match(await read('project-models-role-developer','textContent'),/项目设定.*source-developer.*高/);
  assert.match(await read('project-models-role-reviewer','textContent'),/继承全局/);
  assert.equal(await read('project-models-role-designer','tagName'),undefined);
  assert.match(await read('project-models-disabled-note','textContent'),/1 个已停用岗位（不参与执行）/);
  assert.match(await read('project-models-quota-fallback','textContent'),/source-developer.*高.*最低保留 25% 剩余额度/);
  assert.match(await read('project-models-review-fallback','textContent'),/shared-reviewer.*低/);
  await press('Escape',27);
  await wait('Escape 关闭只读项目模型弹层',async()=>!await read('project-models-dialog','open'));
  await wait('焦点归还到项目模型入口',()=>dom(selector=>document.activeElement===document.querySelector(selector),id('project-models-button')));
  assert.equal(listModelsCalls,callsBeforeReadonly,'关闭只读项目模型弹层不应发起 listModels 请求');
  await choose('project-models-button');
  await wait('再次打开只读项目模型弹层',()=>read('project-models-dialog','open'));
  assert.equal(listModelsCalls,callsBeforeReadonly,'再次打开只读项目模型弹层不应发起 listModels 请求');
  await choose('project-models-edit-team');
  await wait('从只读弹层进入项目团队编辑',async()=>!await read('project-models-dialog','open') && Boolean(await read(field('editor'),'open')));
  await close();
  await wait('关闭项目团队编辑',async()=>!await read(field('editor'),'open'));
  keyboard.detach();
  console.log('PASS 任务对话只读项目模型入口不触发目录请求，展示启用岗位与接续配置，Escape 归还焦点并可进入编辑界面。');
  const {createModelGroupProvider,exerciseModelGroups}=require('./fixtures/model-groups-ui.cjs');
  pickedFolder=path.join(base,'model-groups');
  fs.mkdirSync(pickedFolder);
  modelGroupProvider=createModelGroupProvider(pickedFolder);
  function replaceProject() {
    const previous=path.join(base,'model-groups-previous');
    assert.equal(fs.realpathSync.native(pickedFolder),path.join(base,'model-groups'));
    assert.equal(fs.existsSync(previous),false);
    fs.renameSync(pickedFolder,previous);
    fs.mkdirSync(pickedFolder);
  }
  await exerciseModelGroups({provider:modelGroupProvider,projectKey:projectTeamKey(pickedFolder),dom,read,choose,wait,saveTeam,savedTeams,win,replaceProject});
  app.quit();
}

verify().catch(error=>{console.error(error);app.exit(1);});
