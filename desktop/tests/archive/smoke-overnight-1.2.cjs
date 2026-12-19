'use strict';

// node desktop/tests/smoke-overnight-1.2.cjs <packaged resources/app> <evidence folder>
// A live one-minute schedule, separate native fixture processes and a disposable profile.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const trialName=/^agentdeck-night-12-[a-f\d]{32}$/;
const reportName='夜间值守发布包验收.json';
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n');
const hash=data=>createHash('sha256').update(data).digest('hex');
const fileHash=file=>hash(fs.readFileSync(file));
const persisted=value=>JSON.parse(JSON.stringify(value));

function launch(){
  if(!process.argv[2] || !process.argv[3]) throw Error('Provide release resources/app and evidence folder');
  const bundle=fs.realpathSync(process.argv[2]),output=process.argv[3]==='--check-only'?'':path.resolve(process.argv[3]);
  assert.equal(read(path.join(bundle,'package.json')).version,'1.2.0');
  const tmp=fs.realpathSync(os.tmpdir()),trial=path.join(tmp,'agentdeck-night-12-'+randomUUID().replaceAll('-',''));fs.mkdirSync(trial);
  try {
    const env={...process.env,AGENTDECK_NIGHT_BUNDLE:bundle,AGENTDECK_FIXTURE_NODE:fs.realpathSync(process.execPath),ELECTRON_DISABLE_SECURITY_WARNINGS:'true'};
    for(const phase of ['first','restart']){
      const args=[__filename,'--user-data-dir='+path.join(trial,'profile'),'--night-phase='+phase];
      const child=require('node:child_process').spawnSync(require('electron'),args,{env,stdio:'inherit',windowsHide:true,timeout:210000});
      assert.equal(child.status,0,phase+' '+String(child.error || child.signal || 'exit '+child.status));
    }
    const stage=path.join(trial,'evidence'),report=read(path.join(stage,reportName));
    assert.ok(report.restart.verified);
    if(!output)return;
    fs.mkdirSync(output,{recursive:true});
    for(const file of [reportName,...report.screenshots.map(s=>s.file)]){
      assert.equal(path.basename(file),file);fs.copyFileSync(path.join(stage,file),path.join(output,file));
    }
    console.log('Evidence: '+path.join(output,reportName));
  } finally {
    const resolved=fs.realpathSync(trial);
    if(path.dirname(resolved)===tmp && trialName.test(path.basename(resolved))) fs.rmSync(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:180});
  }
}
if(!process.versions.electron){launch();return;}

const {app,BrowserWindow,nativeTheme}=require('electron');
const bundle=fs.realpathSync(process.env.AGENTDECK_NIGHT_BUNDLE),profile=app.commandLine.getSwitchValue('user-data-dir');
const trial=path.dirname(profile || ''),phase=app.commandLine.getSwitchValue('night-phase'),restart=phase==='restart';
const stage=path.join(trial,'evidence'),reportFile=path.join(stage,reportName),database=path.join(profile,'workspace.sqlite');
if(!['first','restart'].includes(phase) || path.dirname(trial)!==fs.realpathSync(os.tmpdir()) || !trialName.test(path.basename(trial)) ||
   path.basename(profile)!=='profile' || fs.existsSync(database)!==restart || fs.existsSync(reportFile)!==restart){
  console.error('Invalid isolated overnight trial');app.exit(1);return;
}
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(trial,'samples');
const A='night-primary',B='night-backup',mainModel='night-main',spareModel='night-spare';
const cfg={projects:{east:path.join(trial,'东河书店'),west:path.join(trial,'南山书店')},marker:'本轮书目盘点完成 K-12',jobs:{
  cycle:{tag:'NIGHT-CYCLE',project:'east',file:'轮换清单.txt',name:'东河交付与复核'},
  good:{tag:'NIGHT-GOOD',project:'west',file:'常规清单.txt',name:'南山常规交付',gate:true},
  budget:{tag:'NIGHT-BUDGET',project:'west',file:'限次清单.txt',name:'南山限次复核'},
  attention:{tag:'NIGHT-SIGN',project:'east',file:'待签清单.txt',name:'东河签认核对'},
}};
const missingSign='主管签认 MANUAL-12';
const fileFor=job=>path.join(cfg.projects[job.project],'夜间',job.file);
const ledger=()=>{const f=path.join(trial,'calls.jsonl');return fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];};
const callsFor=(job,n)=>ledger().filter(c=>c.scenario===job && c.occurrence===n);
const assets=['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/core/engine.cjs','desktop/core/automation-recovery.cjs',
  'desktop/core/run-recovery.cjs','desktop/core/automations.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css'];
const releaseHashes=()=>Object.fromEntries(assets.map(f=>[f,fileHash(path.join(bundle,f))]));
const projectHashes=()=>Object.fromEntries(Object.entries(cfg.jobs).map(([name,j])=>[name,{sha256:fileHash(fileFor(j)),mtime:fs.statSync(fileFor(j)).mtimeMs}]));
function seed(){
  fs.mkdirSync(stage);
  for(const [id,project] of Object.entries(cfg.projects)){
    fs.mkdirSync(path.join(project,'夜间'),{recursive:true});
    cfg.projects[id]=fs.realpathSync(project);fs.writeFileSync(path.join(project,'README.md'),path.basename(project)+'离线示例。\n');
  }
  save(path.join(trial,'case.json'),cfg);
  const defs=['a','b'].map(id=>{
    const script=path.join(trial,'night-'+id+'.cjs');
    fs.copyFileSync(path.join(__dirname,'fixtures/overnight-1.2-cli.cjs'),script);
    return {schemaVersion:1,protocol:'agentdeck-cli-v1',id:id==='a'?A:B,name:id==='a'?'本机盘点 CLI A':'备用审查 CLI B',description:'本机离线值守验收',
      executable:fs.realpathSync(id==='a'?process.env.AGENTDECK_FIXTURE_NODE:process.execPath),args:[script],access:['read','write'],revision:randomUUID()};
  });
  assert.notEqual(defs[0].executable.toLowerCase(),defs[1].executable.toLowerCase());
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));const store=new Store(database);
  try {store.set('project',cfg.projects.east);store.set('tools',{codex:path.join(trial,'absent-codex.exe'),antigravity:path.join(trial,'absent-agy.exe')});store.set('cliAdaptersV1',defs);}
  finally {store.close();}
}
if(!restart)seed();
const report=restart?read(reportFile):{version:read(path.join(bundle,'package.json')).version,bundle,releaseSHA256:releaseHashes(),electron:process.versions.electron,
  runner:'两个独立的离线原生 CLI，真实本地 1 分钟调度器。故障由测试 CLI 注入。临时 SQLite、两个临时项目，窗口全程隐藏。',
  zone:Intl.DateTimeFormat().resolvedOptions().timeZone,checks:[],screenshots:[],rules:{},runs:{}};
assert.equal(report.version,'1.2.0');assert.deepEqual(releaseHashes(),report.releaseSHA256);
nativeTheme.themeSource='light';app.on('browser-window-created',(_e,w)=>{w.show=()=>{};});
let finished=false;app.on('will-quit',e=>{if(!finished){e.preventDefault();console.error('App quit during verification');app.exit(1);}});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(label,readValue,ms=20000){
  const deadline=Date.now()+ms;do{const v=await readValue();if(v)return v;await delay(80);}while(Date.now()<deadline);
  throw Error('等待超时：'+label);
}
function check(label){report.checks.push(label);console.log('PASS '+label);}
function compact(thread,run,entry){
  return {threadId:thread.id,runId:run.id,project:thread.project,source:run.source,state:run.state,error:run.error,
    category:entry.category,at:entry.at,trigger:entry.trigger,recovery:run.recovery || null,evidence:run.deliveryChecks || [],
    steps:run.steps.map(s=>({id:s.id,role:s.roleId,provider:s.provider,access:s.access,attempt:s.attempt,state:s.state,
      failure:s.failure?.kind || null,attemptHistory:s.attemptHistory || [],files:s.files || [],outputSHA256:hash(s.output || '')}))};
}
function verifyWriter(result,name,n){
  const {thread,run}=result,log=callsFor(name,n);
  const job=cfg.jobs[name],writer=run.steps.find(s=>s.roleId==='developer');
  assert.equal(thread.project,cfg.projects[job.project]);assert.equal(writer.provider,A);assert.equal(writer.attempt,1);assert.equal(writer.state,'completed');
  assert.equal(log.filter(c=>c.stage==='plan').length,1);const writes=log.filter(c=>c.stage==='write');
  assert.equal(writes.length,1);assert.equal(writes[0].provider,A);assert.equal(writes[0].access,'write');
  const actual=fileHash(fileFor(job));assert.equal(writes[0].fileSHA256,actual);
  assert.ok(log.filter(c=>c.stage==='review').every(c=>c.access==='read' && c.fileSHA256===actual));
  assert.ok(log.filter(c=>c.provider===B).every(c=>c.stage==='review' && c.access==='read'));
}
async function verify(){
  await app.whenReady();const w=await wait('发布包窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  w.webContents.setBackgroundThrottling(false);w.webContents.debugger.attach('1.3');
  await w.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>w.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  const click=async id=>{
    await wait(id,()=>dom(id=>{const e=document.querySelector('[data-testid="'+id+'"]');return Boolean(e?.getClientRects().length && !e.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const input=async(id,val)=>{
    await wait(id,()=>visible(id));
    await dom((id,val)=>{const e=document.querySelector('[data-testid="'+id+'"]');e.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,val);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,val);
  };
  const option=async(id,val)=>{
    await wait(id+' option '+val,()=>dom((id,val)=>Array.from(document.querySelector('[data-testid="'+id+'"]')?.options || []).some(o=>o.value===val),id,val));
    await input(id,val);
  };
  const shot=async(file,target)=>{
    if(target)await dom(id=>document.querySelector('[data-testid="'+id+'"]')?.scrollIntoView({block:'nearest'}),target);
    await dom(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
    const image=await w.webContents.capturePage();assert.ok(!image.isEmpty());const bytes=image.toPNG();
    fs.writeFileSync(path.join(stage,file),bytes);report.screenshots.push({file,sha256:hash(bytes),...image.getSize()});
  };
  const rulesPage=async()=>{await click('nav-automations');await click('automation-rules-tab');};
  const overviewPage=async()=>{await click('nav-automations');await click('automation-overview-tab');};
  const getRule=async id=>(await snapshot()).automations.rules.find(r=>r.id===id);
  const pickRule=async id=>{await rulesPage();await click('automation-rule-'+id);};
  async function setPolicy(max){
    await option('automation-recovery-max',String(max));
    if(!max)return;
    await option('automation-recovery-provider',B);await option('automation-recovery-model',spareModel);await option('automation-recovery-effort','high');
  }
  async function makeRule(name,max){
    const j=cfg.jobs[name];await rulesPage();await click('automation-new');
    await input('automation-name',j.name);await input('automation-project',cfg.projects[j.project]);await option('automation-role','manager');
    await input('automation-text','请 @开发工程师 写入盘点表，再由 @审查员 核对磁盘中的交付。任务标识 '+j.tag+'。');
    await option('automation-type','manual');await click('automation-verification-toggle');
    await input('automation-verification-file','夜间/'+j.file);await option('automation-verification-freshness','changed');
    await input('automation-verification-text',name==='attention'?missingSign:cfg.marker);await setPolicy(max);
    if(name==='cycle')await shot('01-规则预算和备用模型.png','automation-recovery-effort');
    await click('automation-save');
    const rule=await wait('保存 '+j.name,async()=>(await snapshot()).automations.rules.find(r=>r.name===j.name));
    if(max){assert.equal(rule.recoveryPolicy.maxRetries,max);assert.deepEqual(rule.recoveryPolicy.fallback,{provider:B,model:spareModel,effort:'high'});}
    else assert.ok(!rule.recoveryPolicy);
    report.rules[name]=rule.id;return rule.id;
  }
  async function findRun(id,trigger,previous=[],state,used){
    return wait('规则 '+id+' '+trigger+' '+(state || '已派发'),async()=>{
      const s=await snapshot(),entry=s.automations.overview.entries.find(e=>e.ruleId===id && e.trigger===trigger && e.runId && !previous.includes(e.runId) && (!state || e.state===state));
      if(!entry)return;
      const thread=s.threads.find(t=>t.id===entry.threadId),run=thread?.runs.find(r=>r.id===entry.runId);
      if(!run || (state && run.state!==state) || (used!=null && (run.recovery?.used || 0)!==used)) return;
      if(state && run.recovery?.events?.some(e=>['reserved','running'].includes(e.status)))return;
      return {thread,run,entry};
    },trigger==='schedule'?92000:24000);
  }
  async function openTask(result){await overviewPage();await option('automation-overview-project','');await click('automation-overview-all');
    await click('automation-entry-task-'+result.run.id);await wait('打开选中的执行',()=>visible('run-'+result.run.id));}
  async function recoveryProfile(result,by,providers){
    const run=result.run,events=run.recovery.events;
    assert.deepEqual(events.map(e=>e.reason),by);assert.deepEqual(events.map(e=>e.to.provider),providers);
    assert.ok(events.every(e=>e.stepId===run.steps.find(s=>s.roleId==='reviewer').id));
    assert.ok(events.every(e=>e.to.provider===B?e.to.model===spareModel && e.to.effort==='high':e.to.model===mainModel));
    const review=run.steps.find(s=>s.roleId==='reviewer');
    assert.equal(review.attempt,events.length+1);assert.equal(review.attemptHistory.length,events.length);
  }
  function keep(key,result){report.runs[key]=compact(result.thread,result.run,result.entry);}
  const rows=()=>dom(()=>Array.from(document.querySelectorAll('li[data-testid^="automation-entry-"]')).map(n=>n.dataset.testid.replace('automation-entry-','')).sort());
  const filter=async(category,project,expected)=>{
    await option('automation-overview-project',project);await click('automation-overview-'+category);
    const sorted=[...expected].sort();await wait('筛选 '+category,async()=>JSON.stringify(await rows())===JSON.stringify(sorted));
  };
  await wait('两种本机 CLI 已就绪',async()=>(await snapshot()).tools.filter(t=>[A,B].includes(t.id) && t.available).length===2);
  assert.equal(w.isVisible(),false);const initial=await snapshot();
  assert.ok(initial.tools.filter(t=>['codex','antigravity'].includes(t.id)).every(t=>!t.available));
  if(!restart){
    assert.equal(initial.threads.length,0);
    await click('nav-roles');
    for(const id of ['manager','developer','reviewer']){
      await click('edit-role-'+id);await option('role-provider',A);await option('role-model',mainModel);await option('role-effort','low');await click('save-role');
      await wait('原步骤主用模型 '+id,async()=>{const r=(await snapshot()).roles.find(r=>r.id===id);return r.provider===A && r.model===mainModel && r.effort==='low';});
    }
    const cycle=await makeRule('cycle',2);await click('automation-run-'+cycle);
    const network=await findRun(cycle,'manual',[],'completed',2);
    await recoveryProfile(network,['network','network'],[A,B]);verifyWriter(network,'cycle',1);
    assert.equal(network.entry.category,'recovered');
    assert.deepEqual(callsFor('cycle',1).filter(c=>c.stage==='review').map(c=>[c.provider,c.outcome]),[[A,'error'],[A,'error'],[B,'ok']]);
    assert.ok(network.run.deliveryChecks[0].sha256===fileHash(fileFor(cfg.jobs.cycle)));keep('network',network);
    await openTask(network);
    const history='recovery-log-'+network.run.id;await wait('审查恢复历史',()=>visible(history));
    await dom(id=>{const root=document.querySelector('[data-testid="'+id+'"]');if(root.tagName==='DETAILS')root.open=true;},history);
    await shot('02-仅审查员从主用切换备用.png',history);
    check('原职位主用 A、规则备用 B 的界面配置实际生效；网络故障先原模型重试再仅切审查员，写入只有一次');

    await pickRule(cycle);await click('automation-edit-'+cycle);await option('automation-type','interval');await input('automation-minutes','1');await click('automation-save');
    const scheduled=await wait('真实一分钟定时器已启动',async()=>{const r=await getRule(cycle);return r?.enabled && r.schedule.type==='interval' && r.nextAt && r;});
    report.schedule={nextAt:scheduled.nextAt,armedAt:Date.now(),manualRunId:network.run.id};
    assert.ok(scheduled.nextAt>report.schedule.armedAt-1000 && scheduled.nextAt<=report.schedule.armedAt+61000);
    const good=await makeRule('good',0);await click('automation-run-'+good);
    const live=await findRun(good,'manual');await overviewPage();await filter('running',cfg.projects.west,[live.run.id]);
    await shot('03-跨项目值守中的运行任务.png','automation-entry-'+live.run.id);
    fs.writeFileSync(path.join(trial,'writer-allowed'),'release\n');
    const normal=await findRun(good,'manual',[],'completed',0);assert.equal(normal.entry.category,'delivered');verifyWriter(normal,'good',1);keep('delivered',normal);

    const budget=await makeRule('budget',1);await click('automation-run-'+budget);
    const capped=await findRun(budget,'manual',[],'failed',1);
    await recoveryProfile(capped,['network'],[A]);verifyWriter(capped,'budget',1);
    assert.equal(capped.entry.category,'attention');assert.deepEqual(callsFor('budget',1).filter(c=>c.stage==='review').map(c=>c.provider),[A,A]);keep('budget',capped);
    const sign=await makeRule('attention',2);await click('automation-run-'+sign);
    const attention=await findRun(sign,'manual',[],'failed',0);verifyWriter(attention,'attention',1);
    assert.equal(attention.entry.category,'attention');assert.ok(attention.run.steps.every(s=>s.state==='completed'));
    assert.ok(attention.run.deliveryChecks.at(-1).failureKinds.includes('file'));
    assert.ok(!fs.readFileSync(fileFor(cfg.jobs.attention),'utf8').includes(missingSign));keep('needsSignature',attention);
    await openTask(attention);await wait('文件签认缺项回执',()=>visible('delivery-receipt'));
    await shot('04-交付缺少人工签认.png','delivery-receipt');
    check('一轮预算到上限立即停止；实际文件缺少要求的签认时保留交付失败，不启动模型自动重试');

    const region=await findRun(cycle,'schedule',[],'completed',1);
    verifyWriter(region,'cycle',2);await recoveryProfile(region,['region'],[B]);assert.equal(region.entry.category,'recovered');
    assert.deepEqual(callsFor('cycle',2).filter(c=>c.stage==='review').map(c=>c.provider),[A,B]);
    assert.equal(region.entry.at,scheduled.nextAt);assert.ok(region.run.createdAt>=scheduled.nextAt-250);
    report.schedule.actualAt=region.run.createdAt;report.schedule.local=new Date(region.entry.at).toLocaleString('zh-CN',{hour12:false});keep('region',region);
    await pickRule(cycle);await click('automation-edit-'+cycle);await option('automation-type','manual');await setPolicy(0);await click('automation-save');
    await wait('撤销自动恢复与定时',async()=>{const r=await getRule(cycle);return r.schedule.type==='manual' && !r.recoveryPolicy;});
    await click('automation-run-'+cycle);
    const off=await findRun(cycle,'manual',[network.run.id],'failed',0);verifyWriter(off,'cycle',3);
    assert.ok(!off.run.source.recoveryPolicy);assert.deepEqual(callsFor('cycle',3).filter(c=>c.stage==='review').map(c=>c.provider),[A]);keep('disabled',off);
    assert.deepEqual(region.run.source.recoveryPolicy,network.run.source.recoveryPolicy);
    check('真实 1 分钟定时触发新一轮，地区限制直接切 B；同一规则的每轮预算独立，停用恢复后新一轮只尝试 A');
    await overviewPage();await option('automation-overview-range','week');
    await filter('delivered','',[normal.run.id]);await filter('recovered','',[network.run.id,region.run.id]);
    await shot('05-跨项目已恢复运行.png','automation-entry-'+region.run.id);
    await filter('attention','',[capped.run.id,attention.run.id,off.run.id]);
    await filter('attention',cfg.projects.west,[capped.run.id]);
    await shot('06-按项目筛选待处理失败.png','automation-entry-'+capped.run.id);
    await click('automation-entry-task-'+capped.run.id);await wait('筛选后打开正确任务',()=>visible('run-'+capped.run.id));
    await overviewPage();await filter('all','',Object.values(report.runs).map(x=>x.runId));
    await click('automation-entry-rule-'+region.run.id);await wait('从运行打开来源规则',()=>visible('automation-run-'+cycle));
    const overview=(await snapshot()).automations.overview;
    assert.deepEqual(overview.counts,{delivered:1,recovered:2,attention:3,running:0,skipped:0});
    const calls=ledger();assert.equal(new Set(calls.map(c=>c.native)).size,2);
    const missing=[capped.run.id,attention.run.id,off.run.id].sort();
    await click('automation-attention-shortcut');
    await wait('打开最近七天的全部待处理记录',async()=>JSON.stringify(await rows())===JSON.stringify(missing));
    assert.equal(await dom(()=>document.querySelector('[data-testid="automation-overview-range"]').value),'week');
    report.summary={rules:Object.keys(report.rules).length,projects:Object.keys(cfg.projects).length,manual:overview.entries.filter(e=>e.trigger==='manual').length,
      scheduled:overview.entries.filter(e=>e.trigger==='schedule').length,calls:calls.length,writes:calls.filter(c=>c.stage==='write').length,
      backupReviews:calls.filter(c=>c.provider===B && c.stage==='review').length,triggerDelayMs:region.run.createdAt-scheduled.nextAt};
    report.before={files:projectHashes(),calls,entries:overview.entries,counts:overview.counts};
    check('跨两个项目的已交付、已恢复、待处理和运行中筛选逐项相符，并能直接打开对应任务及规则');
  } else {
    assert.deepEqual(ledger(),report.before.calls);assert.deepEqual(projectHashes(),report.before.files);
    assert.deepEqual(initial.automations.overview.counts,report.before.counts);
    assert.deepEqual(persisted(initial.automations.overview.entries),report.before.entries);
    for(const saved of Object.values(report.runs)){
      const thread=initial.threads.find(t=>t.id===saved.threadId),run=thread?.runs.find(r=>r.id===saved.runId);
      const item=initial.automations.overview.entries.find(e=>e.runId===saved.runId);
      assert.deepEqual(persisted(compact(thread,run,item)),saved);
    }
    await overviewPage();await option('automation-overview-range','today');
    await filter('recovered',cfg.projects.east,[report.runs.network.runId,report.runs.region.runId]);
    await click('automation-entry-task-'+report.runs.region.runId);await wait('冷启查看实际定时记录',()=>visible('recovery-log-'+report.runs.region.runId));
    await overviewPage();await filter('all','',Object.values(report.runs).map(x=>x.runId));
    await shot('07-冷启动恢复跨项目总览.png','automation-overview-range');
    report.restart={verified:true,callsAfterRestart:ledger().length-report.before.calls.length,at:new Date().toISOString()};
    check('第二次打开保留六轮状态、策略历史、恢复日志和文件证据；无额外模型调用或磁盘变更');
  }
  save(reportFile,report);
}
verify().then(()=>{finished=true;app.quit();}).catch(error=>{
  finished=true;console.error(error);console.error('CLI ledger:',JSON.stringify(ledger().map(c=>[c.scenario,c.occurrence,c.stage,c.provider,c.outcome])));
  const w=BrowserWindow.getAllWindows()[0];if(!w || w.isDestroyed()){app.exit(1);return;}
  const diagnose=async()=>{
    const state=await window.agentDeck.snapshot();
    return {text:document.querySelector('main')?.innerText.slice(-1800),overview:state.automations.overview?.entries.map(e=>[e.ruleName,e.state,e.category,e.recovery?.used,e.error]),
      latest:state.threads[0]?.runs.at(-1)?.steps.map(s=>[s.roleId,s.kind,s.state,s.failure?.kind,s.error])};
  };
  w.webContents.executeJavaScript('('+diagnose.toString()+')()').then(data=>console.error(JSON.stringify(data))).catch(console.error).finally(()=>app.exit(1));
});
