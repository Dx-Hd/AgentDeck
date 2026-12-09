'use strict';

const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {request:shopRequest,shopCase}=require('./fixtures/dispatch-access-shop.cjs');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-dispatch-access-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite')) ||
    [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())) {
  console.error('派活权限回归需要新的隔离测试目录。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'),'desktop');
const project=path.join(fs.realpathSync(root),'project');
const delivery=path.join(project,'delivery.txt');
const {Store}=require(path.join(desktop,'core/store.cjs'));
const team={roleIds:['manager','developer','reviewer'],profiles:{
  developer:{provider:'codex',model:'project-developer'},reviewer:{provider:'codex',model:'project-reviewer'},
}};
fs.mkdirSync(project);
fs.mkdirSync(profile,{recursive:true});
const seed=new Store(path.join(profile,'workspace.sqlite'));
try {
  seed.set('project',project);
  seed.set('tools',{codex:path.join(root,'unused-codex.exe')});
  seed.saveProjectTeam(project,team);
} finally {seed.close();}

const calls=[];
let sampleProject,sample;
const providers=require(path.join(desktop,'core/providers.cjs'));
const createProviders=providers.createProviders;
providers.createProviders=(...args)=>({...createProviders(...args),async runStep({role,schema,project:cwd,prompt}) {
  assert.equal(cwd,sample?sampleProject:project);
  if(schema?.properties.tasks) return {text:JSON.stringify({reply:'已分工',tasks:[
    {key:'edit',role:'developer',access:'write',goal:'写入交付文件',after:[]},
    {key:'check',role:'reviewer',access:'write',goal:'核对交付文件',after:['edit']},
  ]})};
  if(role.id==='manager') return {text:'已汇总'};
  calls.push([role.id,role.access,role.model,Boolean(schema?.properties.action)]);
  let output='已完成';
  if(sample && role.id==='developer') {
    assert.equal(role.access,'write');
    output=sample.edit(prompt);
  } else if(sample) {
    assert.equal(role.access,'read');
    assert.match(prompt,/本次只读，不修改文件/);
    sample.verify();
  } else if(role.access==='write') fs.appendFileSync(delivery,role.id+'\n');
  else assert.match(prompt,/本次只读，不修改文件/);
  if(schema?.properties.verdict) return {text:JSON.stringify({verdict:'pass',summary:'已核对',checks:[]})};
  if(schema?.properties.action) return {text:JSON.stringify({
    protocol:schema.properties.protocol.enum[0],stepId:schema.properties.stepId.enum[0],
    action:'complete',reply:output,targetRoleId:'',goal:'',
  })};
  return {text:output};
}});
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+12000;
  while(Date.now()<end) {const value=await read();if(value)return value;await delay(30);}
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  await wait('工作台已加载',()=>dom(()=>Boolean(document.querySelector('[data-testid="new-thread"]'))));
  async function dispatch(label,text) {
    const ref=await dom(text=>window.agentDeck.send({text}),text);
    return wait(label,async()=>{
      const {thread}=await dom(threadId=>window.agentDeck.threadDetail({threadId}),ref.threadId);
      const current=thread?.runs.find(item=>item.id===ref.runId);
      return current && !['queued','running'].includes(current.state) && current;
    });
  }

  const named='@开发工程师 @审查员 ';
  const historical='这是 AgentDeck 自开发第 33 轮。给一个真实测试已通过、但还没把这份结果送回原待验证审查的任务补一个『用这次结果继续审查』入口。原只读审查仍为同一步同一次待验证。';
  const repair='请修复任务结果入口，原只读审查仍是同一步。';
  const cases=[
    ['补原审查入口',historical,'write'],
    ['引号内的备用审查描述','新增审查备用设置，要求「原审查保持只读，备用审查保持查看权限」。完成后请 @审查员 只读核对。禁止二次委派。','write',true],
    ['审查阶段仅查看',repair+'审查阶段仅查看/只读。','write'],
    ['后续质检同事只读验收','请修复入口，最后请质检同事只读验收。','write'],
    ['明确当前只分析',historical+'当前只分析。','read'],
    ['整轮仅核对','请仅核对该入口和原审查结果。','read'],
    ['同一句禁止写入','请修复该入口，最后请审查员只读核对，但本轮禁止写入项目文件。','read'],
    ['审查阶段只读且整轮禁改',repair+'审查阶段只读，别动任何文件。','read'],
    ['后续质检与整轮只读并存','请修复入口，最后请质检同事只读验收，但本轮全程只读。','read'],
    ...['现在不允许任何修改。','别动任何文件。','当前禁止写任何文件。','禁止现在写任何文件。',
      '本轮不写任何文件。','本轮禁止对项目文件做任何修改。'].map(limit=>[limit,repair+limit,'read']),
    ['先提交方案','请新增审查入口，但先提交方案。','read'],
    ['用户原话中的整轮禁改对照','请修复搜索，但本轮不要修改任何文件。','read'],
    ['先方案且禁止修改','先给方案，先不要修改项目。','read'],
    ['未限定对象的禁改','请修改前端文案，不要改动。','read'],
    ['同一个文案的改与保留','请修复空结果提示，不要修改查询无结果时的提示。','read'],
    ['后续实施与保留冲突','请修改搜索空结果提示，不要修改网络错误提示。同时也请修改网络错误提示。','read'],
    ['保留范围可能覆盖改动','请修改搜索空结果提示，不要修改项目里的文案。','read'],
    ['同句包含整轮禁改与单项禁改','请修改搜索空结果提示，不要修改文件也不要修改网络错误提示。','read'],
    ['顺便修改已保护的提示','请修改搜索空结果提示，不要修改网络错误提示。顺便修改网络错误提示。','read'],
    ['顺便带冒号继续修改已保护提示','请修改搜索空结果提示，不要修改网络错误提示。顺便：修改网络错误提示。','read'],
    ['接着带冒号继续修改已保护提示','请修改搜索空结果提示，不要修改网络错误提示。接着：修改网络错误提示。','read'],
    ['最后再改已保护提示','请修改搜索空结果提示，不要修改网络错误提示。最后修改网络错误提示。','read'],
    ['后文未明示动词开头但要求改已保护提示','请修改搜索空结果提示，不要修改网络错误提示。网络错误提示也改一改。','read'],
    ['替换文字后带另一条修改要求','请修改搜索空结果提示，不要修改网络错误提示。把订单页标题改成“订单”后请修改网络错误提示。','read'],
    ['受保护页面包含要改的提示','请修改设置页保存成功提示，不要修改设置页里的文案。','read'],
    ['修改空结果提示并保护网络错误提示','请修复商品搜索的空结果提示，不要修改网络错误提示。','write'],
    ['实现自动保存并保留文案','请实现自动保存。保留原有文案。','write'],
    ['重构设置页并保留文案','重构设置页，保留原有文案。','write'],
    ['完善任务看板显示权限拒绝原因','请完善 AgentDeck 任务看板。让看板在 Antigravity 没有返回正文时显示该步骤已经记录的权限拒绝原因，覆盖失败待处理和待验收。项目测试由工作台执行，审查员保持只读并依据工作台回执核对。','write'],
    ['简练完善任务看板显示状态','请完善任务看板，让看板显示步骤状态。项目测试由工作台执行，审查员保持只读。','write'],
    ['任务看板实施但本轮全程只读','请完善任务看板，让看板直接显示 Antigravity 空正文时记录到的权限拒绝原因，本轮全程只读。审查员保持只读并依据工作台回执核对。','read'],
    ['任务看板仅要求完善无工程结果','请完善任务看板。审查员保持只读。','read'],
    ['权限范围不明','讨论「备用审查保持查看权限」，看一下是否要实现。','read'],
  ];
  let content='已有交付\n';
  fs.writeFileSync(delivery,content);
  for(const [label,instruction,access,noDelegation=false] of cases) {
    const from=calls.length;
    const run=await dispatch(label,named+instruction);
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.reviewOnly,access==='read',label);
    assert.equal(run.noDelegation,noDelegation,label);
    const steps=run.steps.filter(step=>step.roleId!=='manager');
    assert.deepEqual(steps.map(step=>[step.roleId,step.access,step.state]),
      [['developer',access,'completed'],['reviewer','read','completed']],label);
    assert.ok(steps[1].dependsOn.includes(steps[0].id),label);
    assert.deepEqual(calls.slice(from).map(call=>call.slice(0,3)),
      [['developer',access,'project-developer'],['reviewer','read','project-reviewer']],label);
    if(noDelegation) assert.ok(calls.slice(from).every(call=>!call[3]),label);
    if(access==='write') content+='developer\n';
    assert.equal(fs.readFileSync(delivery,'utf8'),content,label);
    assert.deepEqual(fs.readdirSync(project),['delivery.txt'],label);
    console.log('PASS '+label+'：开发 '+access+'，审查 read，交付文件符合权限。');
  }
  sampleProject=await dom(()=>window.agentDeck.useSample());
  assert.equal(path.dirname(sampleProject),fs.realpathSync(path.join(root,'samples')));
  await dom((project,team)=>window.agentDeck.saveProjectTeam({project,team}),sampleProject,team);
  sample=shopCase(sampleProject);
  const from=calls.length;
  const run=await dispatch('示例商城指定空结果文案',shopRequest);
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.reviewOnly,false);
  assert.deepEqual(calls.slice(from).map(call=>call.slice(0,3)),
    [['developer','write','project-developer'],['reviewer','read','project-reviewer']]);
  assert.deepEqual(run.steps.find(step=>step.roleId==='developer').files,['search.js']);
  sample.verify();
  console.log('PASS 示例商城指定空结果文案：开发收到完整原话，只改空结果提示，三项测试通过，审查只读。');
  app.quit();
}

verify().catch(error=>{console.error(error);app.exit(1);});
