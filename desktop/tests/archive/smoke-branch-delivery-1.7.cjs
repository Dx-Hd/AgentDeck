'use strict';

// node desktop/tests/smoke-branch-delivery-1.7.cjs <release resources/app> <evidence directory>
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');

const sides=['north','south'];
const nick={north:'甲区编目',south:'乙区编目'};
const names={missing:'交接收货单补交',conflict:'联合仓单的两份承诺'};
const reportName='Windows 并行职位文件交付验收.json';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const hash=file=>sha(fs.readFileSync(file));
const save=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n');
const at=(project,file)=>path.join(project,...file.split('/'));
async function wait(label,fn,ms=22000){
  const end=Date.now()+ms;
  do{const data=await fn();if(data)return data;await delay(65);}while(Date.now()<end);
  throw Error('等待超时：'+label);
}
function releaseHashes(bundle){
  const core=path.join(bundle,'desktop/core'),files=fs.readdirSync(core).filter(s=>s.endsWith('.cjs')&&/parallel|delivery/.test(s));
  return Object.fromEntries(['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css','desktop/core/engine.cjs',
    ...files.map(file=>'desktop/core/'+file)].map(file=>[file,hash(path.join(bundle,file))]));
}
function ledger(trial,name){
  const file=path.join(trial,name+'.jsonl');
  return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
}
function tree(root){
  const result={};function walk(folder){
    for(const e of fs.readdirSync(folder,{withFileTypes:true})){
      const file=path.join(folder,e.name);
      if(e.isDirectory())walk(file);else result[path.relative(root,file).split(path.sep).join('/')]={sha256:hash(file),bytes:fs.statSync(file).size,mtimeMs:fs.statSync(file).mtimeMs};
    }
  }
  walk(root);return result;
}
function seed(bundle,trial){
  const profile=path.join(trial,'profile'),project=path.join(trial,'书店收货');
  fs.mkdirSync(project);fs.mkdirSync(path.join(project,'交接'));
  const shared='交接/联合清单.txt';
  const cfg={project,nonce:path.basename(trial),missing:{
    north:{file:'交接/甲区清单.txt',text:'甲区收货凭证 BR17-NORTH-OK'},
    south:{file:'交接/乙区清单.txt',text:'乙区收货凭证 BR17-SOUTH-OK'}},
    conflict:{north:{file:shared,text:'联合签收：甲区凭证 BR17-LEFT'},
      south:{file:shared,text:'联合签收：乙区凭证 BR17-RIGHT'}}};
  save(path.join(project,'fixture.json'),cfg);
  fs.writeFileSync(at(project,cfg.missing.south.file),'昨日乙区交接，今日凭证未填写。\n');
  fs.writeFileSync(at(project,shared),'联合签收：待编目\n');
  fs.writeFileSync(path.join(project,'旧版记录.txt'),'上版已归档的收货号 '+sha(cfg.nonce).slice(0,16)+'\n');
  fs.writeFileSync(path.join(project,'package.json'),JSON.stringify({name:'branch-delivery-fixture',version:'1.0.0',private:true,scripts:{test:'node verify.cjs'}}));
  fs.copyFileSync(path.join(__dirname,'fixtures/branch-delivery-1.7-project.cjs'),path.join(project,'verify.cjs'));
  const script=path.join(trial,'writer.cjs'),secondary=path.join(trial,'BranchSouth.exe');
  fs.copyFileSync(path.join(__dirname,'fixtures/branch-delivery-1.7-cli.cjs'),script);
  const node=fs.realpathSync(process.execPath);fs.copyFileSync(node,secondary);
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs')),store=new Store(path.join(profile,'workspace.sqlite'));
  const roles={};
  try{
    store.set('project',project);store.set('tools',{codex:path.join(trial,'unavailable-codex.exe'),antigravity:path.join(trial,'unavailable-agy.exe')});
    store.set('cliAdaptersV1',sides.map(side=>({schemaVersion:1,protocol:'agentdeck-cli-v1',id:'catalog-'+side,name:nick[side]+' CLI',
      executable:side==='north'?node:secondary,args:[script,side],access:['read','write'],revision:'fixture-17'})));
    store.updateRole({id:'manager',provider:'catalog-north',model:'catalog-north-v1',effort:''});
    for(const side of sides)roles[side]=store.createRole({name:nick[side],provider:'catalog-'+side,access:'write',model:'catalog-'+side+'-v1',effort:'',
      prompt:'按约定在自己的副本中编目并提交收货单。'}).id;
  }finally{store.close();}
  return {profile,project,cfg,roles,initialTree:tree(project)};
}

function controls(dom){
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  const enabled=id=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return Boolean(el?.getClientRects().length && !el.disabled);},id);
  async function click(id){await wait(id,()=>enabled(id));await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);}
  async function input(id,value){
    await wait(id,()=>visible(id));
    await dom((id,value)=>{
      const el=document.querySelector('[data-testid="'+id+'"]');el.focus();
      if(el.tagName==='SELECT' && ![...el.options].some(o=>o.value===value))throw Error('缺少选项 '+id+' '+value);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    },id,value);
  }
  async function select(id,value){
    await wait(id+' 选项',()=>dom((id,value)=>[...(document.querySelector('[data-testid="'+id+'"]')?.options || [])].some(o=>o.value===value && !o.disabled),id,value));
    await input(id,value);
  }
  async function openDetails(id){
    await wait(id,()=>visible(id));
    await dom(id=>{const row=document.querySelector('[data-testid="'+id+'"]');if(row.tagName==='DETAILS' && !row.open)row.querySelector('summary').click();},id);
  }
  async function panel(ref){
    await click('thread-'+ref.threadId);await click('open-parallel-'+ref.runId);
    await wait('并行面板',()=>visible('parallel-pane'));
  }
  const text=id=>dom(id=>{const n=document.querySelector('[data-testid="'+id+'"]');return n?.getClientRects().length?n.innerText:'';},id);
  const state=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.dataset.state,id);
  const run=ref=>dom(async ref=>(await window.agentDeck.threadDetail({threadId:ref.threadId})).thread.runs.find(r=>r.id===ref.runId),ref);
  return {visible,enabled,click,input,select,openDetails,panel,text,state,run};
}
async function start(dom,ui,fixture,scenario){
  await ui.click('new-thread');await ui.click('composer-parallel');
  await ui.input('parallel-title',names[scenario]);
  for(const [i,side] of sides.entries()){
    const item=fixture.cfg[scenario][side],id=String(i);
    await ui.select('parallel-role-'+id,fixture.roles[side]);await ui.select('parallel-provider-'+id,'catalog-'+side);
    await ui.select('parallel-model-'+id,'catalog-'+side+'-v1');
    await ui.input('parallel-goal-'+id,'更新自己的收货登记文件，完成后交付。BR17-'+scenario.toUpperCase());
    await ui.click('parallel-delivery-toggle-'+id);
    await ui.input('parallel-delivery-file-'+id,item.file);
    await ui.input('parallel-delivery-text-'+id,item.text);
    await ui.select('parallel-delivery-freshness-'+id,'changed');
  }
  await ui.click('parallel-start');
  const ref=await wait('新的并行派活',()=>dom(async title=>{
    const ws=await window.agentDeck.workspaceState(),summary=ws.threads.find(t=>t.title===title);if(!summary)return;
    const detail=await window.agentDeck.threadDetail({threadId:summary.id}),r=detail.thread.runs.find(run=>run.parallel);
    if(r)return {threadId:summary.id,runId:r.id};
  },names[scenario]));
  await wait('两个职位的首次文件回执',async()=>{
    const r=await ui.run(ref);
    if(r.steps.some(s=>s.state==='failed' && s.failure?.kind!=='delivery'))throw Error(r.steps.find(s=>s.state==='failed').error);
    return r.steps.every(step=>step.branchChecks?.length && !['running','queued'].includes(step.state));
  });
  await ui.panel(ref);return ref;
}
const byRole=(run,fixture,side)=>run.steps.find(s=>s.roleId===fixture.roles[side]);
function lastReceipt(run,fixture,side){return byRole(run,fixture,side).branchChecks.at(-1);}
function keep(run){
  return {id:run.id,state:run.state,parallelState:run.parallel.state,projectChecks:run.parallel.checks,
    branches:run.steps.map(s=>({id:s.id,roleName:s.roleName,state:s.state,attempt:s.attempt,output:s.output,
      acceptance:s.branchAcceptance,baseline:s.branchBaseline,history:s.branchChecks,providerAttempt:s.branchProviderAttempt})),
    reviewKey:run.parallel.review?.reviewKey,applied:run.parallel.applied || null};
}
async function stageState(ui,ref,phase,expected,n){
  return wait(phase+' '+expected,async()=>{
    const r=await ui.run(ref),all=(r.parallel.checks || []).filter(c=>c.phase===phase);
    if(all.length!==n || all.at(-1).state==='running')return false;
    assert.equal(all.at(-1).state,expected,JSON.stringify(all.at(-1)));
    return all.at(-1);
  },45000);
}
async function evidenceView(ui,run,fixture){
  const branches={};
  for(const side of sides){
    const step=byRole(run,fixture,side),id=step.id;
    await ui.openDetails('parallel-branch-'+id);
    await wait('职位文件回执',()=>ui.visible('parallel-branch-receipt-'+id));
    if(await ui.visible('parallel-branch-history-'+id))await ui.openDetails('parallel-branch-history-'+id);
    branches[side]={state:await ui.state('parallel-branch-receipt-'+id),text:await ui.text('parallel-branch-receipt-'+id),
      history:await ui.text('parallel-branch-history-'+id),chat:await ui.text('parallel-step-receipt-'+id)};
  }
  return branches;
}
const requestCount=(trial,scenario)=>ledger(trial,'requests').filter(e=>e.event==='entered'&&e.scenario===scenario).length;

async function missingDelivery(dom,ui,f,trial,report){
  const scenario='missing',ref=await start(dom,ui,f,scenario),run=await ui.run(ref);
  report.refs[scenario]=ref;
  const alpha=byRole(run,f,'north'),beta=byRole(run,f,'south');
  assert.equal(alpha.state,'completed');assert.equal(beta.state,'failed');assert.equal(beta.failure.kind,'delivery');
  assert.match(beta.output,/已全部完成/);
  assert.equal(alpha.branchAcceptance.path,f.cfg.missing.north.file);assert.equal(beta.branchAcceptance.contains,f.cfg.missing.south.text);
  const first=lastReceipt(run,f,'north'),miss=lastReceipt(run,f,'south');
  assert.equal(alpha.branchBaseline.state,'missing');assert.equal(first.state,'passed');assert.equal(first.freshness,'created');
  assert.equal(first.sha256,sha(f.cfg.missing.north.text+'\n'));
  assert.equal(beta.branchBaseline.state,'present');assert.equal(miss.state,'failed');assert.equal(miss.freshness,'unchanged');
  assert.equal(miss.sha256,f.initialTree[f.cfg.missing.south.file].sha256);assert.equal(miss.sha256,beta.branchBaseline.sha256);
  await ui.click('panel-close');
  await ui.click('parallel-step-receipt-'+beta.id);
  await wait('从聊天的失败回执直接展开相应职位',()=>dom(id=>{
    const row=document.querySelector('[data-testid="parallel-branch-'+id+'"]');
    return Boolean(row?.open && row.querySelector('[data-testid="parallel-branch-receipt-'+id+'"]')?.getClientRects().length);
  },beta.id));
  const rejected=await evidenceView(ui,run,f);assert.equal(rejected.north.state,'passed');assert.equal(rejected.south.state,'failed');
  assert.ok(rejected.south.text.includes(f.cfg.missing.south.file) || rejected.south.history.includes(f.cfg.missing.south.file));
  assert.ok(rejected.south.chat,'聊天应呈现乙区的文件状态');
  assert.equal(await ui.enabled('parallel-accept'),false);assert.equal(await ui.enabled('parallel-verify'),false);
  assert.equal(ledger(trial,'tests').length,0);assert.deepEqual(tree(f.project),f.initialTree);
  const original=ledger(trial,'requests');assert.equal(requestCount(trial,scenario),2);
  assert.equal(new Set(original.filter(e=>e.event==='entered').map(e=>e.exe)).size,2);
  const claim=original.find(e=>e.scenario===scenario && e.side==='south' && e.event==='returned');assert.deepEqual(claim.files,[]);
  const roots=new Set(original.filter(e=>e.event==='entered').map(e=>e.cwd));assert.equal(roots.size,2);
  const manual=fs.realpathSync(claim.cwd),owner=fs.realpathSync(path.join(f.profile,'proposal-workspaces'));
  const relative=path.relative(owner,manual);assert.ok(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative));
  assert.ok(await ui.visible('parallel-open-branch-'+beta.id));
  await ui.click('parallel-recheck-branch-'+beta.id);
  const again=await wait('未补齐文件时本地复核仍失败',async()=>{
    const r=await ui.run(ref),s=byRole(r,f,'south');return s.branchChecks.length>beta.branchChecks.length && s.branchChecks.at(-1).reason==='recheck' && s;
  });
  assert.equal(again.branchChecks.at(-1).state,'failed');assert.deepEqual(again.branchBaseline,beta.branchBaseline);
  assert.deepEqual(ledger(trial,'requests'),original);
  fs.writeFileSync(at(manual,f.cfg.missing.south.file),f.cfg.missing.south.text+'\n');
  const manualSHA=hash(at(manual,f.cfg.missing.south.file));assert.notEqual(manualSHA,miss.sha256);
  await ui.click('parallel-recheck-branch-'+beta.id);
  const fixed=await wait('补交后本地文件回执通过',async()=>{
    const r=await ui.run(ref),s=byRole(r,f,'south');
    return s.branchChecks.some(c=>c.reason==='recheck'&&c.state==='passed') && r.parallel.review && r;
  });
  const corrected=byRole(fixed,f,'south'),local=corrected.branchChecks.find(c=>c.reason==='recheck'&&c.state==='passed');
  assert.equal(local.sha256,manualSHA);assert.equal(local.freshness,'changed');assert.equal(corrected.attempt,beta.attempt);
  assert.deepEqual(corrected.branchBaseline,beta.branchBaseline);assert.equal(byRole(fixed,f,'north').attempt,alpha.attempt);
  assert.deepEqual(ledger(trial,'requests'),original);assert.deepEqual(tree(f.project),f.initialTree);
  await ui.select('parallel-test-script','npm:test');await ui.click('parallel-verify');
  const combined=await stageState(ui,ref,'combined','passed',1);assert.equal(combined.exitCode,0);
  assert.deepEqual(tree(f.project),f.initialTree);assert.deepEqual(ledger(trial,'tests').map(t=>t.stage),['combined']);
  assert.deepEqual(combined.deliveries.map(d=>[d.stepId,d.state,d.sha256]).sort(),[[alpha.id,'passed',first.sha256],[beta.id,'passed',manualSHA]].sort());
  await ui.click('parallel-accept');await ui.click('parallel-confirm-accept');
  const applied=await stageState(ui,ref,'project','passed',1);
  assert.equal(applied.exitCode,0);assert.deepEqual(applied.deliveries.map(d=>[d.stepId,d.state,d.sha256]),combined.deliveries.map(d=>[d.stepId,d.state,d.sha256]));
  assert.equal(hash(at(f.project,f.cfg.missing.north.file)),first.sha256);assert.equal(hash(at(f.project,f.cfg.missing.south.file)),manualSHA);
  const tests=ledger(trial,'tests');assert.deepEqual(tests.map(t=>[t.stage,t.exitCode]),[['combined',0],['project',0]]);
  assert.equal(tests[1].cwd,f.project);assert.notEqual(tests[0].cwd,f.project);assert.equal(tests[1].scriptSHA256,tests[0].scriptSHA256);
  assert.deepEqual(ledger(trial,'requests'),original);
  report.missing={firstConflict:rejected,northInitial:first,southInitial:miss,southRechecked:local,manualCopy:manual,
    combined,project:applied,earlierSHA:miss.sha256,manualSHA,requestsBefore:original.length,requestsAfter:ledger(trial,'requests').length};
  report.saved[scenario]=keep(await ui.run(ref));return tree(f.project);
}

async function conflictDelivery(dom,ui,f,trial,report,previous){
  const scenario='conflict',ref=await start(dom,ui,f,scenario),run=await ui.run(ref);
  report.refs[scenario]=ref;
  const file=f.cfg.conflict.north.file;
  for(const side of sides){
    const last=lastReceipt(run,f,side);assert.equal(last.state,'passed');assert.equal(last.sha256,sha(f.cfg.conflict[side].text+'\n'));
  }
  const initial=await wait('真实同文件冲突',async()=>{
    const r=await ui.run(ref);return r.parallel.review?.conflicts.some(c=>c.file===file)&&r.parallel.review;
  });
  assert.equal(initial.conflicts.length,1);assert.equal(await ui.enabled('parallel-accept'),false);
  const branches=await evidenceView(ui,run,f);
  assert.deepEqual(sides.map(s=>branches[s].state),['passed','passed']);
  const oldTests=ledger(trial,'tests'),oldCLI=ledger(trial,'requests');assert.equal(requestCount(trial,scenario),2);
  const results=[];
  for(const [i,chosen] of sides.entries()){
    const missing=chosen==='north'?'south':'north',owner=byRole(run,f,chosen),other=byRole(run,f,missing);
    await ui.select('parallel-conflict-'+file,owner.id);await ui.click('parallel-preview');
    const preview=await wait('采用'+nick[chosen]+'的整份文件',async()=>{
      const r=await ui.run(ref),p=r.parallel.review;return p && !p.conflicts.length && p.choices[file]===owner.id && p;
    });
    await ui.select('parallel-test-script','npm:test');await ui.click('parallel-verify');
    const check=await stageState(ui,ref,'combined','failed',i+1),yes=check.deliveries.find(d=>d.stepId===owner.id),no=check.deliveries.find(d=>d.stepId===other.id);
    assert.equal(check.exitCode==null,true);assert.equal(yes.state,'passed');assert.equal(no.state,'failed');
    assert.equal(no.path,file);assert.equal(no.roleName,nick[missing]);assert.equal(yes.sha256,sha(f.cfg.conflict[chosen].text+'\n'));assert.equal(no.sha256,yes.sha256);
    await ui.openDetails('parallel-check-'+check.id);
    await wait('合并结果包含缺交职位',()=>ui.visible('parallel-delivery-'+check.id+'-'+other.id));
    const text=await ui.text('parallel-deliveries-'+check.id);
    assert.ok(text.includes(other.roleName) && text.includes(file));
    const member='parallel-delivery-'+check.id+'-'+other.id;
    assert.equal(await ui.state(member),'failed');assert.equal(await ui.enabled('parallel-accept'),false);
    const missingText=await ui.text(member);
    assert.ok(missingText.includes(f.cfg.conflict[missing].text),'失败的职位条目没有显示它约定的必需原文：'+missingText);
    const refusal=await dom(async(ref,key)=>{
      try{await window.agentDeck.parallelAccept({...ref,reviewKey:key});return '';}catch(error){return error.message;}
    },ref,preview.reviewKey);assert.match(refusal,/验|通过/);
    assert.deepEqual(ledger(trial,'tests'),oldTests);assert.deepEqual(ledger(trial,'requests'),oldCLI);assert.deepEqual(tree(f.project),previous);
    results.push({selected:owner.roleName,missing:other.roleName,required:f.cfg.conflict[missing].text,failedItem:missingText,reviewKey:preview.reviewKey,ui:text,check,refusal});
  }
  report.conflict={initialBranches:branches,results,projectTestsAdded:0,cliRequestsAdded:0};
  report.saved[scenario]=keep(await ui.run(ref));
}

function previousRelease(bundle,supplied){
  const base=path.resolve(bundle,'../../..');
  for(const dir of [supplied,path.join(base,'Windows-1.6.0','resources','app'),path.join(base,'Windows','resources','app')].filter(Boolean)){
    const meta=path.join(dir,'package.json');
    if(fs.existsSync(meta)&&JSON.parse(fs.readFileSync(meta,'utf8')).version==='1.6.0')return fs.realpathSync(dir);
  }
  throw Error('请以第四个参数提供正式 1.6.0 resources/app 目录。');
}
async function runPrior(dom,exe,page,f,trial){
  const ui=controls(dom),answer=fs.readFileSync(path.join(f.project,'旧版记录.txt'),'utf8').trim();
  await wait('1.6 的旧任务执行工具',()=>dom(async()=>(await window.agentDeck.workspaceState()).tools.some(t=>t.id==='catalog-north' && t.available)));
  await ui.click('new-thread');await ui.input('prompt','@甲区编目 请只读核对项目的旧版记录，并原样回复。BR17-LEGACY');await ui.click('send');
  const record=await wait('真实 1.6 程序完成旧回复',()=>dom(async expected=>{
    const ws=await window.agentDeck.workspaceState(),id=ws.threads.find(t=>t.title.includes('旧版记录'))?.id;if(!id)return;
    const detail=await window.agentDeck.threadDetail({threadId:id}),run=detail.thread.runs.at(-1);
    if(run?.state==='failed')throw Error(run.error);
    return run?.state==='completed' && run.steps[0].output===expected && {threadId:id,runId:run.id,stepId:run.steps[0].id,output:expected};
  },answer));
  assert.deepEqual(ledger(trial,'legacy').map(e=>e.event),['entered','returned']);
  return {exe,sha256:hash(exe),page,record,at:new Date().toISOString()};
}
async function assertUpgraded(dom,prior,baseline,trial){
  const ui=controls(dom),ids=prior.record;
  await ui.click('thread-'+ids.threadId);
  await wait('1.7 中显示原 1.6 回复',async()=> (await ui.text('reply-'+ids.stepId)).includes(ids.output));
  const stored=await ui.run(ids);assert.equal(stored.state,'completed');assert.equal(stored.steps[0].output,ids.output);
  assert.deepEqual(ledger(trial,'legacy'),baseline);
}

function readable(report){
  const m=report.missing;
  const table=['| 检查时点 | 职位和文件 | 结果 | SHA-256 |','| --- | --- | --- | --- |'];
  const row=(time,side,item)=>table.push('| '+time+' | '+nick[side]+' · '+item.path+' | '+(item.state==='passed'?'通过':'未通过')+' | \`'+item.sha256+'\` |');
  row('首次真实交付','north',m.northInitial);
  row('回复完成，文件仍为旧内容','south',m.southInitial);
  row('手工补齐副本后本地复核','south',m.southRechecked);
  const failures=report.conflict.results.map(item=>'- 采用'+item.selected+'的整份联合清单时，候选缺少'+item.missing+'约定的原文。界面记录未通过，采纳被拒绝。');
  return ['# Windows 1.7 职位交付验收','','两轮并行派活共启动四个真实的本机 CLI 写入进程。文件检查和重新验收均在各职位的隔离副本执行。','',
    ...table,'','补交后，合并副本与明确采纳后的原项目各执行了一次 npm test，退出码都是 0。原项目在确认采纳前保留了原有的乙区清单。','',
    ...failures,'','两次缺文都在启动项目脚本前被拦住。正式程序重启后保留了各次证据、SHA-256 和测试记录，新增的职位和项目测试调用均为 0。','',
    '升级前由正式 1.6 程序执行一条只读编目任务。1.7 首次打开同一配置和之后的再次冷启都保留了原回复，旧任务未被重派。','',
    '[查看运行台账、文件摘要和界面原文](Windows%20并行职位文件交付验收.json)',''].join('\n');
}

async function main(){
  if(!process.argv[2]||!process.argv[3])throw Error('Provide Windows resources/app and evidence directory.');
  const bundle=fs.realpathSync(process.argv[2]),out=path.resolve(process.argv[3]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bundle,'package.json'),'utf8')).version,'1.7.0');
  const tmp=fs.realpathSync(os.tmpdir()),trial=fs.mkdtempSync(path.join(tmp,'agentdeck-branch17-'));
  try{
    const previous=previousRelease(bundle,process.argv[4]);
    const f=seed(previous,trial),report={version:'1.7.0',bundle,release:releaseHashes(bundle),
      method:'两个正式 Windows AgentDeck.exe 进程、一个临时项目、分别由 node.exe 和独立原生副本执行的两个离线 CLI。两个职位实际读取自己的工作副本，npm test 真实执行。',
      contracts:{missing:f.cfg.missing,conflict:f.cfg.conflict},refs:{},saved:{}};
    const env={...process.env,AGENTDECK_SAMPLE_ROOT:path.join(trial,'samples')},parameters={bundle,profile:f.profile,project:f.project,env,wait};
    let original;
    report.upgrade={from:'1.6.0',to:'1.7.0',profile:'同一隔离 SQLite 配置',
      previous:await nativeRestart({...parameters,bundle:previous,check:(dom,exe,page)=>runPrior(dom,exe,page,f,trial)})};
    report.upgrade.legacyRequests=ledger(trial,'legacy');
    report.first=await nativeRestart({...parameters,check:async(dom,exe,page)=>{
      const ui=controls(dom);
      await wait('两个原生 CLI 已就绪',()=>dom(async()=>{const w=await window.agentDeck.workspaceState();return w.tools.filter(t=>t.id.startsWith('catalog-')&&t.available).length===2;}));
      await assertUpgraded(dom,report.upgrade.previous,report.upgrade.legacyRequests,trial);
      assert.equal(ledger(trial,'requests').length,0);assert.equal(ledger(trial,'tests').length,0);report.upgrade.newRequestsOnFirstStart=0;
      original=await missingDelivery(dom,ui,f,trial,report);
      await conflictDelivery(dom,ui,f,trial,report,original);
      return {exe,sha256:hash(exe),page,at:new Date().toISOString()};
    }});
    report.ledger={cli:ledger(trial,'requests'),projectTests:ledger(trial,'tests')};
    assert.equal(report.ledger.cli.filter(e=>e.event==='entered').length,4);assert.equal(report.ledger.projectTests.length,2);
    report.restart=await nativeRestart({...parameters,check:async(dom,exe,page)=>{
      const ui=controls(dom),states={};
      await assertUpgraded(dom,report.upgrade.previous,report.upgrade.legacyRequests,trial);
      for(const scenario of ['missing','conflict']){
        const ref=report.refs[scenario];
        assert.deepEqual(keep(await ui.run(ref)),report.saved[scenario]);
        await ui.panel(ref);const r=await ui.run(ref);states[scenario]=await evidenceView(ui,r,f);
        assert.deepEqual(sides.map(s=>states[scenario][s].state),['passed','passed']);
        if(scenario==='conflict'){
          assert.equal(await ui.enabled('parallel-accept'),false);
          const last=r.parallel.checks.at(-1);await ui.openDetails('parallel-check-'+last.id);
          assert.equal(await ui.state('parallel-delivery-'+last.id+'-'+byRole(r,f,'north').id),'failed');
        }
        assert.deepEqual(keep(await ui.run(ref)),report.saved[scenario]);
      }
      assert.deepEqual(tree(f.project),original);assert.deepEqual(ledger(trial,'requests'),report.ledger.cli);assert.deepEqual(ledger(trial,'tests'),report.ledger.projectTests);
      return {exe,sha256:hash(exe),page,at:new Date().toISOString(),ui:states,newCLIRequests:0,newProjectChecks:0};
    }});
    assert.deepEqual(report.release,releaseHashes(bundle));assert.equal(report.first.sha256,report.restart.sha256);
    report.originalAtStart=f.initialTree;report.originalAtEnd=original;
    fs.mkdirSync(out,{recursive:true});const file=path.join(out,reportName);save(file,report);
    fs.writeFileSync(path.join(out,'交付核验摘要.md'),readable(report));
    console.log(JSON.stringify({file,sha256:hash(file),branchRuns:4,actualNpm:2,missingFileFixedWithoutRerunning:report.missing.manualSHA,
      rejectedOwners:report.conflict.results.map(r=>r.missing),newRunsOnRestart:report.restart.newCLIRequests}));
  }finally{
    const checked=fs.realpathSync(trial);assert.equal(path.dirname(checked),tmp);assert.match(path.basename(checked),/^agentdeck-branch17-[A-Za-z0-9]{6}$/);
    fs.rmSync(checked,{recursive:true,force:true,maxRetries:8,retryDelay:180});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
