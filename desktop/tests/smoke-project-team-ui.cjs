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
let catalogGate;
providers.createProviders=(...args)=>({...createProviders(...args),
  async probeTools() {
    return [{id:'codex',name:'Codex',available:true,path:'fixture-codex',access:['read','write']}];
  },
  async listModels({provider,project}) {
    assert.equal(provider,'codex');
    assert.ok([target,blank].includes(project),'模型目录应使用当前项目');
    if(catalogGate) {
      catalogGate.entered();
      await catalogGate.release;
    }
    return {defaultModel:'shared-reviewer',models:[
      {id:'target-reviewer'},{id:'source-developer',efforts:['high']},{id:'shared-reviewer',efforts:['low']},
    ]};
  },
});
dialog.showOpenDialog=async()=>({canceled:false,filePaths:[blank]});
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
  await close();
  console.log('PASS 旧项目默认待验证时补测，沿用保留当前两项测试和时机，跨项目脚本被拒绝，审查前时机可保存并重开。');

  await dom(()=>window.agentDeck.selectProject());
  await openTeam();
  await wait('新项目提供两个来源',async()=>await read(sourceControl,'tagName')==='SELECT');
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
  app.quit();
}

verify().catch(error=>{console.error(error);app.exit(1);});
