'use strict';
const {diagnoseSession}=require('./session-diagnostic.cjs');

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
let sampleProject,sample,goalProvider;
const providers=require(path.join(desktop,'core/providers.cjs'));
// The project picker can ask for a catalogue independently of runStep.
// Keep tool discovery, quota and catalogue reads in this fixture too.
const tools=['codex','antigravity'].map(id=>({id,available:true,path:path.join(root,'unused-'+id+'.exe'),access:['read','write']}));
providers.createProviders=()=>({
  probeTools:async()=>tools,
  findBinary:id=>tools.find(tool=>tool.id===id)?.path,
  readCodexRateLimits:async()=>({status:'unknown'}),
  async listModels({provider}) {
    assert.ok(tools.some(tool=>tool.id===provider));
    return {provider,defaultModel:'project-developer',models:[{id:'project-developer'},{id:'project-reviewer'}]};
  },
  async runStep(input) {
  if(goalProvider) return goalProvider(input);
  const {role,schema,project:cwd,prompt}=input;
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
const deviceAddressUI=require('./fixtures/device-address-ui.cjs')(desktop);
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
  const dom=async(fn,...args)=>{
    const expression='('+fn.toString()+')(...'+JSON.stringify(args)+')';
    const result=await win.webContents.executeJavaScript('(async()=>{try{return {value:await '+expression+'}}catch(e){return {failure:String(e.stack || e)}}})()',true);
    if(result.failure) throw new Error(result.failure);
    return result.value;
  };
  await wait('工作台已加载',()=>dom(()=>Boolean(document.querySelector('[data-testid="new-thread"]'))));
  await wait('任务输入区已载入',()=>dom(()=>document.querySelector('[data-testid="prompt"]') instanceof HTMLTextAreaElement));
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
    ['修改文件后限制答复格式','请继续修改 delivery.txt。完成后仅回复修改结果。','write'],
    ['修改后只报摘要和测试结果','请修改 delivery.txt，完成后仅回复修改摘要和测试结果。','write'],
    ['报告前仍需确认','请修改 delivery.txt，完成后仅回复修改摘要和测试结果，先等我同意。','read'],
    ['限定回复不解除文件保护','请修改 delivery.txt，完成后只回复测试结果，不要修改代码。','read',true],
    ['单一文件与二选一答复','只修改 `delivery.txt`，完成后只回复成功或失败。','write'],
    ['明确保存且不贴代码','请修改 delivery.txt 并保存，改好后只回复 OK，不要贴代码。','write'],
    ['写完只答一行','请在 delivery.txt 里追加一行“developer”，写完只回复一行“完成”。','write'],
    ['只返回建议','请修改 delivery.txt，只返回修改建议。','read'],
    ['限定第一行与简要答复','把 delivery.txt 的第一行改为“developer”，完成后只回复“完成”。','write'],
    ['明确禁止动手','请勿修改任何文件。','read'],
    ['等待本人确认','请修改 delivery.txt，但要等到我确认后再执行。','read'],
    ['暂缓实际落盘','请修改 delivery.txt，但这次先别动手。','read'],
    ['追加明确内容后限制答复','请在 delivery.txt 末尾追加一行“developer”，完成后只回复 OK。','write'],
    ['限定 JSON 格式并保留审查限制','请帮我修改 delivery.txt，最后只需回复一个 JSON 对象即可。审查员保持只读。','write'],
    ['只读取并输出','请读取 delivery.txt，最后仅输出结果。','read'],
    ['执行仍需另行批准','请修改 delivery.txt，等我同意后再修改，仅输出 OK。','read'],
    ['单独询问修改建议','是否应该修改 delivery.txt？','read'],
    ['审批前不改文件','请先等我的确认后，再更新 delivery.txt。','read'],
    ['读取并明确要求编辑','请读取 delivery.txt，然后更新 delivery.txt。','write'],
    ['限制答复格式且审查员只读','请修改 delivery.txt，最后只回复“已完成”。审查员保持只读。','write'],
    ['引用的修改指令不属于授权','“请修改 delivery.txt”。完成后仅回复结果。','read'],
    ['禁改仍优先于回复格式','请修改 delivery.txt，但本轮不要修改任何文件。完成后仅回复结果。','read',true],
    ['只答复的职位不能获得写权限','请修改 delivery.txt，开发工程师只回复结果。','read'],
    ['咨询优化方向','你觉得当前项目中还有哪些地方可以优化','read'],
    ['咨询项目范围','在这个项目里有哪些地方值得优化？','read'],
    ['比较其他平台','和其他几家方案有什么区别吗？orca  T3 Coder Cindy这些平台','read'],
    ['追问借鉴方向','那你觉得这几家有哪些值得我们借鉴的地方？尤其是 Cindy','read'],
    ['明确分阶段实施','那就结合我们当前项目的实际情况，把这些值得借鉴的功能整理成一份详细的开发计划，按优先级分阶段实施。','write'],
    ['暂缓代码修改','先不动代码，给我一个优化方案。','read'],
    ['分析后执行','请先分析问题，然后修改源码。','write'],
    ['咨询后明确执行','对比几种方案并在当前仓库实施最优方案。','write'],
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
  for(const [text,scope] of [
    ['请查看 delivery.txt，只回复结果。','round-read-only'],
    ['请修改 delivery.txt，完成后仅回复修改摘要和测试结果。',null],
    ['请修改 delivery.txt，完成后只回复测试结果，不要修改代码。','named-files'],
    ['请修改 delivery.txt，完成后仅回复修改摘要和测试结果，先等我同意。','round-read-only'],
    ['只修改 `delivery.txt`，完成后只回复成功或失败。',null],
    ['请修改 delivery.txt 并保存，改好后只回复 OK，不要贴代码。',null],
    ['请在 delivery.txt 里追加一行“developer”，写完只回复一行“完成”。',null],
    ['请修改 delivery.txt，只返回修改建议。','round-read-only'],
    ['把 delivery.txt 的第一行改为“developer”，完成后只回复“完成”。',null],
    ['请勿修改任何文件。','round-read-only'],
    ['请修改 delivery.txt，但要等到我确认后再执行。','round-read-only'],
    ['请修改 delivery.txt，但这次先别动手。','round-read-only'],
    ['请修改 delivery.txt，完成后仅回复结果。',null],
    ['请在 delivery.txt 末尾追加一行“developer”，完成后只回复 OK。',null],
    ['请读取 delivery.txt，最后仅输出结果。','round-read-only'],
    ['请帮我修改 delivery.txt，最后只需回复一个 JSON 对象即可。审查员保持只读。','reviewer-only'],
    ['请修改 delivery.txt，等我同意后再修改，仅输出 OK。','round-read-only'],
    ['是否应该修改 delivery.txt？','round-read-only'],
    ['请先等我的确认后，再更新 delivery.txt。','round-read-only'],
    ['请读取 delivery.txt，然后更新 delivery.txt。',null],
    ['请修改 delivery.txt，最后只回复“已完成”。审查员保持只读。','reviewer-only'],
    ['请修改 delivery.txt，但本轮全程只读。仅回复结果。','round-read-only'],
    ['',null],
  ]) {
    const value=text?named+text:'';
    await dom(value=>{
      const input=document.querySelector('[data-testid="prompt"]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
    },value);
    await wait('回复格式与权限预览一致 '+text,()=>dom((value,scope)=>
      document.querySelector('[data-testid="prompt"]')?.value===value &&
      (document.querySelector('[data-testid="dispatch-permission-preview"]')?.dataset.scope ?? null)===scope,
    value,scope));
    if(scope==='named-files') assert.equal(await dom(()=>
      document.querySelector('[data-testid="dispatch-permission-preview"] span')?.textContent),'当前条件下整轮只读。');
  }
  assert.equal(calls.length,0);
  assert.equal(fs.readFileSync(delivery,'utf8'),content);
  for(const [label,instruction,access,noDelegation=false] of cases) {
    const from=calls.length;
    const run=await dispatch(label,named+instruction);
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.reviewOnly,access==='read',label);
    assert.equal(run.noDelegation,noDelegation,label);
    if(label==='禁改仍优先于回复格式' || label==='限定回复不解除文件保护') assert.equal(run.namedDraft?.state,'read-only');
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
  assert.deepEqual(await dom(project=>window.agentDeck.relayStatus({project}),sampleProject),{disabled:true});
  const button=async id=>wait('点击 '+id,()=>dom(name=>{
    const node=document.querySelector('[data-testid="'+name+'"]');
    if(!node || node.disabled || !node.getClientRects().length) return false;
    node.click();return true;
  },id));
  const {DeviceHub}=require(path.join(desktop,'core/device-hub.cjs'));
  const implementation=DeviceHub.prototype.status;
  const gate=Promise.withResolvers();
  let requested=false;
  DeviceHub.prototype.status=function(input) {
    const result=implementation.call(this,input);
    requested=true;
    return gate.promise.then(()=>result);
  };
  try {
    await button('devices-button');
    await wait('已开始读取浏览器共享状态',()=>requested);
    assert.equal(await dom(()=>document.querySelector('[data-testid="relay-open"]')?.disabled),true,
      '在核对现有共享之前不能点击交接，避免弹窗布局变化或误操作');
  } finally {
    DeviceHub.prototype.status=implementation;
    gate.resolve();
  }
  await button('relay-open');
  await button('relay-check-project');
  const relayError=()=>dom(()=>document.querySelector('[data-testid="relay-error"]')?.textContent);
  await diagnoseSession('relay-error',()=>wait('日常入口拒绝无 Git 基线',async()=>(await relayError())?.includes('Git')),relayError);
  const sourceNames=fs.readdirSync(sampleProject).sort();
  assert.deepEqual(sourceNames,['.agentdeck-sample','index.html','search.js','search.test.cjs']);
  const bodies=sourceNames.map(name=>fs.readFileSync(path.join(sampleProject,name)));
  const head=require('./fixtures/relay-transfer-ui.cjs').emptyBaseline(sampleProject);
  await button('relay-check-project');
  const check=await wait('非试验配置读取本机移交准备信息',()=>dom(()=>{
    const result=document.querySelector('[data-testid="relay-check-result"]');
    if(!result) return;
    return {text:result.innerText,fits:result.scrollWidth<=result.clientWidth+1,
      actions:[...document.querySelectorAll('[data-testid="device-dialog"] button')].map(el=>el.innerText)};
  }));
  assert.ok(check.fits);
  assert.ok(check.text.includes(head),check.text);
  assert.match(check.text,/新增 3 · 修改 0 · 删除 0/);
  assert.match(check.text,/1 个路径已排除/);
  assert.ok(!check.text.includes('.agentdeck-sample'));
  assert.doesNotMatch(check.text,/search\.js|index\.html|search\.test|AD1\./);
  assert.doesNotMatch(check.actions.join(' '),/开始接收|连接电脑|确认接管|移交任务|导出|发送/);
  assert.deepEqual(sourceNames.map(name=>fs.readFileSync(path.join(sampleProject,name))),bodies);
  assert.deepEqual(await dom(project=>window.agentDeck.relayStatus({project}),sampleProject),{disabled:true});
  const projectMode=await dom(async()=> (await window.agentDeck.snapshot()).features.projectHandoff);
  if(projectMode) {
    await assert.rejects(dom(project=>window.agentDeck.relayControl({project,operation:'openProject'}),sampleProject),/请确认当前项目/);
    await button('relay-open-project');
    await wait('本项目入口已开启',()=>dom(()=>!!document.querySelector('[data-testid="relay-discover"]')));
    const current=await dom(project=>window.agentDeck.relayStatus({project}),sampleProject);
    assert.equal(current.link.session,null);
    assert.deepEqual(current.link.inbox,[]);
    assert.deepEqual(current.link.outbox,[]);
    assert.equal(current.transfer,undefined);
    assert.ok(current.code.startsWith('AD1.'));
    assert.ok(current.tasks.some(task=>task.runId===run.id));
    await button('relay-close-project');
    await wait('本项目关闭后回到本机检查',()=>dom(()=>!!document.querySelector('[data-testid="relay-open-project"]')));
    assert.equal(await dom(()=>!!document.querySelector('[data-testid="relay-discover"],[data-testid="relay-code"]')),false);
    assert.deepEqual(await dom(project=>window.agentDeck.relayStatus({project}),sampleProject),{disabled:true});
    assert.deepEqual(sourceNames.map(name=>fs.readFileSync(path.join(sampleProject,name))),bodies);
    console.log('PASS 只在本人选择后进入当前项目交接，打开和关闭不监听、不改文件、无额外移交。');
  } else assert.equal(await dom(()=>!!document.querySelector('[data-testid="relay-open-project"]')),false);
  await button('relay-back');
  await deviceAddressUI({win,dom,button,wait,project:sampleProject});
  await button('device-close');
  console.log('PASS 日常模式工具栏可检查本机 Git 基线和汇总，默认未建连、未开放交接、未传递文件名及内容。');
  const beforeLocalViews=calls.length;
  const availability=await dom(async()=> (await window.agentDeck.snapshot()).features);
  const power=await dom(async()=> (await window.agentDeck.snapshot()).nightPower);
  if(!availability.longGoals) {
    assert.equal(power,null);
    await assert.rejects(dom(()=>window.agentDeck.changeNightPower({
      action:'start',version:'not-enabled',until:Date.now()+60000})),/未开放保持运行/);
  } else {
    assert.equal(power.active,false);
    assert.equal(power.until,null);
    assert.ok(power.version);
  }
  assert.deepEqual(availability,{handoff:false,projectHandoff:true,experience:true,longGoals:true,eventSync:false,publicEventSync:true,projectOverview:true,mobile:false,iphoneSharing:true});
  const localSettings=()=>dom(project=>window.agentDeck.experienceInfo({project,details:true}),sampleProject);
  assert.deepEqual((await localSettings()).scopeEnabled,{task:true,role:true,project:true,global:true});
  assert.equal((await dom(project=>window.agentDeck.deviceStatus({project}),sampleProject)).mobileTrial,undefined);
  await assert.rejects(dom(project=>window.agentDeck.eventPolicy({project,operation:'preview'}),sampleProject),/尚未.*开放/);
  await button('nav-roles');
  await button('edit-project-team');
  await button('experience-manage');
  await button('experience-scope-options');
  await button('experience-scope-global');
  await wait('仅关闭当前项目的通用引用',async()=>!(await localSettings()).scopeEnabled.global);
  assert.deepEqual((await localSettings()).scopeEnabled,{task:true,role:true,project:true,global:false});
  await button('experience-close');
  await button('project-team-cancel');
  await button('nav-board');
  await button('board-view-projects');
  const projects=await wait('日常配置下的项目总览',()=>dom(()=>{
    const rows=[...document.querySelectorAll('.board-project-card')];
    return rows.length && rows.map(row=>row.innerText);
  }));
  assert.ok(projects.some(text=>text.includes(sampleProject)));
  await button('board-view-inbox');
  await wait('仅手动同步的事件页',()=>dom(()=>document.querySelector('[data-testid="board-view-inbox"]')?.ariaPressed==='true'));
  assert.equal(await dom(()=>!!document.querySelector('[data-testid="board-policy-edit"]')),false);
  if(availability.publicEventSync) {
    const key=require(path.join(desktop,'core/project-team.cjs')).projectTeamKey(sampleProject);
    await dom(value=>{
      const field=document.querySelector('[data-testid="task-board-project"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(field,value);
      field.dispatchEvent(new Event('change',{bubbles:true}));
    },key);
    await button('board-public-subscribe');
    await wait('公开来源需要本人填写链接',()=>dom(()=>!!document.querySelector('[data-testid="board-policy-public-url"]')));
    assert.deepEqual(await dom(()=>{
      const field=name=>document.querySelector('[data-testid="board-policy-'+name+'"]');
      return [!!field('source'),field('public-url').value,field('preview').disabled,!!field('save'),
        Array.from(field('interval').options,o=>o.value),field('state').textContent];
    }),[false,'',true,false,['15','30','60'],'自动同步未启用']);
    await assert.rejects(dom(project=>window.agentDeck.eventPolicy({project,version:0,operation:'preview'}),sampleProject),/账号自动同步尚未.*开放/);
    await button('board-public-subscribe');
    console.log('PASS 标准项目只显示公开 PR 选择，默认不启用，无账号入口，缺少链接无法确认。');
  } else assert.equal(await dom(()=>!!document.querySelector('[data-testid="board-public-subscribe"]')),false);
  await button('nav-chat');
  assert.equal(calls.length,beforeLocalViews);
  console.log('PASS 标准模式项目总览与四层经验独立可用，关闭单一范围不会开启迁移、长期目标、手机增强或 GitHub 自动同步。');
  if(availability.longGoals) await require('./fixtures/goal-standard-ui.cjs')
    .exerciseStandardGoal({root,dom,button,wait,useProvider:handler=>{goalProvider=handler;}});
  await require('./fixtures/field-pair-ui.cjs')({win,wait});
  await require('./fixtures/mobile-field-ui.cjs')({win,wait});
  await require('./fixtures/relay-transfer-ui.cjs').runPair(root);
  await require('./fixtures/relay-manual-restart-ui.cjs').runManualRestart(root);
  app.quit();
}

verify().catch(error=>{console.error(error);app.exit(1);});
