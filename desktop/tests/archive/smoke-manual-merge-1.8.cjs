'use strict';

// node desktop/tests/smoke-manual-merge-1.8.cjs <1.8 resources/app> <evidence directory> [1.7 resources/app]
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');
const {captureFor}=require('./fixtures/history-1.6-capture.cjs');

const sides=['north','south'],roles={north:'甲区编目',south:'乙区编目'};
const titles={main:'联合仓单 · 手编归档',stale:'编辑期间的仓单来件',binary:'仓标 · 采用原件'};
const required={north:'甲区签收联 BR18-甲',south:'乙区签收联 BR18-乙'};
const baseText='今日收货：待签收\n归档说明：核实后保留两区的签收联。\n';
const variants={north:'今日收货：由甲区签收\n'+required.north+'\n',south:'今日收货：由乙区签收\n'+required.south+'\n'};
const merged='今日收货：甲乙联合签收\n'+required.north+'\n'+required.south+'\n经手人手写备注：中文与行尾都要保留。\n';
const changed='编辑中新增：甲区补寄资料\n'+required.north+'\n';
const unsaved='我正在编辑的未保存稿\n这段文字需要保留以便复制。';
// A valid WebAssembly module with a custom section whose final payload byte is LF.
const wasmPrefix='\0asm\x01\0\0\0\0\x05\x01A';
const binaryBase=Buffer.from(wasmPrefix+'B0\n'),bin={north:wasmPrefix+'N1',south:wasmPrefix+'S2'};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=file=>hash(fs.readFileSync(file));
const bomCRLF=s=>Buffer.from('\uFEFF'+s.replaceAll('\n','\r\n'),'utf8');
const json=(file,data)=>fs.writeFileSync(file,JSON.stringify(data,null,2)+'\n');
const outputs={report:'Windows 手工合并验收记录.json',summary:'合并编辑验收摘要.md'};
function releaseVersion(bundle){return JSON.parse(fs.readFileSync(path.join(bundle,'package.json'),'utf8')).version;}
function prior(current,argument){
  const root=path.resolve(current,'../../..');
  const match=[argument,path.join(root,'Windows-1.7.0','resources','app'),path.join(root,'Windows','resources','app')].filter(Boolean)
    .find(dir=>fs.existsSync(path.join(dir,'package.json'))&&releaseVersion(dir)==='1.7.0');
  if(!match)throw Error('请提供原始 1.7.0 resources/app。');return fs.realpathSync(match);
}
function releaseFiles(bundle){
  const core=fs.readdirSync(path.join(bundle,'desktop/core')).filter(name=>/parallel|manual|branch-delivery/.test(name)&&name.endsWith('.cjs'));
  return Object.fromEntries(['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css','desktop/core/engine.cjs',
    ...core.map(name=>'desktop/core/'+name)].map(file=>[file,digest(path.join(bundle,file))]));
}
async function wait(label,fn,ms=22000){const until=Date.now()+ms;do{const result=await fn();if(result)return result;await delay(60);}while(Date.now()<until);throw Error('等待超时：'+label);}
function ledger(trial,name){const filename=path.join(trial,name+'.jsonl');return fs.existsSync(filename)?fs.readFileSync(filename,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];}
function projectTree(root){
  const tree={};function visit(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
    const file=path.join(dir,entry.name);if(entry.isDirectory())visit(file);else tree[path.relative(root,file).split(path.sep).join('/')]={sha256:digest(file),mtime:fs.statSync(file).mtimeMs};
  }}visit(root);return tree;
}
function fixture(bundle,trial){
  // The two unmodified 1.7 native adapters validate the original disposable-folder prefix.
  const project=path.join(trial,'书店收货'),profile=path.join(trial,'profile'),folder=path.join(project,'交接');
  fs.mkdirSync(folder,{recursive:true});
  for(const bytes of [binaryBase,...sides.map(side=>Buffer.from(bin[side]+'\n'))])assert.ok(WebAssembly.validate(bytes));
  const textFile='交接/收货清单.txt',binaryFile='交接/货柜仓标.wasm',cfg={nonce:path.basename(trial),project,textFile,binaryFile,
    scenario:'text',expectedTextSHA:hash(bomCRLF(merged)),expectedBinarySHA:hash(Buffer.from(bin.south+'\n')),
    conflict:Object.fromEntries(sides.map(side=>[side,{file:textFile,text:bomCRLF(variants[side]).toString('utf8').slice(0,-1)}]))};
  json(path.join(project,'fixture.json'),cfg);
  fs.writeFileSync(path.join(project,textFile),bomCRLF(baseText));fs.writeFileSync(path.join(project,binaryFile),binaryBase);
  fs.writeFileSync(path.join(project,'package.json'),JSON.stringify({name:'manual-merge-qa',version:'1.0.0',private:true,scripts:{test:'node verify.cjs'}}));
  fs.copyFileSync(path.join(__dirname,'fixtures/manual-merge-1.8-project.cjs'),path.join(project,'verify.cjs'));
  const writer=path.join(trial,'writer.cjs'),second=path.join(trial,'BranchSouth.exe'),node=fs.realpathSync(process.execPath);
  fs.copyFileSync(path.join(__dirname,'fixtures/branch-delivery-1.7-cli.cjs'),writer);fs.copyFileSync(node,second);
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs')),store=new Store(path.join(profile,'workspace.sqlite')),ids={};
  try{
    store.set('project',project);store.set('tools',{codex:path.join(trial,'absent-codex.exe'),antigravity:path.join(trial,'absent-agy.exe')});
    store.set('cliAdaptersV1',sides.map(side=>({schemaVersion:1,id:'catalog-'+side,name:roles[side]+' CLI',protocol:'agentdeck-cli-v1',
      executable:side==='north'?node:second,args:[writer,side],access:['read','write'],revision:'fixture-18'})));
    store.updateRole({id:'manager',provider:'catalog-north',model:'catalog-north-v1'});
    for(const side of sides)ids[side]=store.createRole({name:roles[side],access:'write',prompt:'填写并核实本分区收货单。',provider:'catalog-'+side,model:'catalog-'+side+'-v1'}).id;
  }finally{store.close();}
  return {trial,profile,project,textFile,binaryFile,ids,cfg};
}
function controls(dom){
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  const enabled=id=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return Boolean(el?.getClientRects().length&&!el.disabled);},id);
  const value=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.value,id);
  const text=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.innerText || '',id);
  async function click(id){await wait(id,()=>enabled(id));await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);}
  async function input(id,val){
    await wait(id,()=>visible(id));await dom((id,val)=>{const el=document.querySelector('[data-testid="'+id+'"]');el.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,val);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,val);
  }
  async function select(id,val){await wait(id+' 选项 '+val,()=>dom((id,val)=>[...(document.querySelector('[data-testid="'+id+'"]')?.options||[])].some(o=>!o.disabled&&o.value===val),id,val));await input(id,val);}
  async function panel(ref){await click('thread-'+ref.threadId);await click('open-parallel-'+ref.runId);await wait('并行面板',()=>visible('parallel-pane'));}
  const run=ref=>dom(async ref=>(await window.agentDeck.threadDetail({threadId:ref.threadId})).thread.runs.find(r=>r.id===ref.runId),ref);
  const rejectKey=(ref,key)=>dom(async(ref,key)=>{try{await window.agentDeck.parallelAccept({...ref,reviewKey:key});return '';}catch(e){return e.message;}},ref,key);
  return {dom,visible,enabled,value,text,click,input,select,panel,run,rejectKey};
}
const stepFor=(run,f,side)=>run.steps.find(s=>s.roleId===f.ids[side]);
async function start(ui,f,scenario){
  const before=ledger(f.trial,'requests').length;
  await ui.click('new-thread');await ui.click('composer-parallel');await ui.input('parallel-title',titles[scenario]);
  const file=scenario==='binary'?f.binaryFile:f.textFile;
  for(const [index,side] of sides.entries()){
    await ui.select('parallel-role-'+index,f.ids[side]);await ui.select('parallel-provider-'+index,'catalog-'+side);await ui.select('parallel-model-'+index,'catalog-'+side+'-v1');
    await ui.input('parallel-goal-'+index,'按本区登记修改仓单，在自己的副本提交。BR17-CONFLICT');
    await ui.click('parallel-delivery-toggle-'+index);await ui.input('parallel-delivery-file-'+index,file);
    if(scenario!=='binary')await ui.input('parallel-delivery-text-'+index,required[side]);
    await ui.select('parallel-delivery-freshness-'+index,'changed');
  }
  await ui.click('parallel-start');
  const ref=await wait('生成并行任务',()=>ui.dom(async title=>{
    const state=await window.agentDeck.workspaceState(),summary=state.threads.find(t=>t.title===title);if(!summary)return;
    const r=(await window.agentDeck.threadDetail({threadId:summary.id})).thread.runs.find(r=>r.parallel);if(r)return {threadId:summary.id,runId:r.id};
  },titles[scenario]));
  const run=await wait('两个原生职位各自完成并出现同文件冲突',async()=>{
    const r=await ui.run(ref);if(r.state==='failed')throw Error(r.error);return r.parallel.review?.conflicts?.some(c=>c.file===file)&&r;
  });
  const records=ledger(f.trial,'requests').slice(before);assert.equal(records.filter(r=>r.event==='entered').length,2);
  const paths={};
  for(const side of sides){
    const entry=records.find(r=>r.side===side&&r.event==='returned');assert.ok(entry);
    paths[side]=fs.realpathSync(entry.cwd);
    const rel=path.relative(fs.realpathSync(path.join(f.profile,'proposal-workspaces')),paths[side]);assert.ok(rel&&!rel.startsWith('..')&&!path.isAbsolute(rel));
    assert.equal(stepFor(run,f,side).branchChecks.at(-1).state,'passed');
  }
  assert.notEqual(paths.north,paths.south);await ui.panel(ref);
  return {ref,run,paths};
}
async function chooseWhole(ui,ref,file,step){
  await ui.select('parallel-conflict-'+file,step.id);await ui.click('parallel-preview');
  return wait('整份文件选择已记入预览',async()=>{const r=await ui.run(ref),p=r.parallel.review;return !p.conflicts.length&&p.choices[file]===step.id&&p;});
}
async function checkRecord(ui,ref,phase,result,index){
  return wait(phase+' '+result,async()=>{
    const r=await ui.run(ref),checks=r.parallel.checks.filter(c=>c.phase===phase);
    if(checks.length!==index || checks.at(-1).state==='running')return false;
    assert.equal(checks.at(-1).state,result,JSON.stringify(checks.at(-1)));return checks.at(-1);
  },46000);
}
async function validate(ui,ref,result,index){await ui.select('parallel-test-script','npm:test');await ui.click('parallel-verify');return checkRecord(ui,ref,'combined',result,index);}
async function adopt(ui,ref){await ui.click('parallel-accept');await ui.click('parallel-confirm-accept');return checkRecord(ui,ref,'project','passed',1);}
async function openEditor(ui,file){await ui.click('parallel-edit-conflict-'+file);await wait('文本冲突编辑器',()=>ui.visible('parallel-conflict-editor'));}
async function closeEditor(ui,discard=false){
  await ui.click('parallel-conflict-close');if(discard && await ui.visible('parallel-conflict-discard-draft'))await ui.click('parallel-conflict-discard-draft');
  await wait('关闭编辑器',async()=>!await ui.visible('parallel-conflict-editor'));
}
async function reference(ui,key,expected){
  await ui.select('parallel-conflict-reference',key);
  await wait('完整来源文本 '+key,async()=>(await ui.value('parallel-conflict-reference-text'))===expected);
  return {key,text:await ui.value('parallel-conflict-reference-text')};
}
const branchFiles=(info,file)=>Object.fromEntries(sides.map(side=>[side,digest(path.join(info.paths[side],file))]));
const branchTrees=info=>Object.fromEntries(sides.map(side=>[side,projectTree(info.paths[side])]));

async function originalTask(dom,f,report){
  const ui=controls(dom);
  await wait('1.7 本机写者',()=>dom(async()=>(await window.agentDeck.workspaceState()).tools.filter(t=>t.id.startsWith('catalog-')&&t.available).length===2));
  const main=await start(ui,f,'main'),step=stepFor(main.run,f,'north');
  const preview=await chooseWhole(ui,main.ref,f.textFile,step),fail=await validate(ui,main.ref,'failed',1);
  const failed=fail.deliveries.find(check=>check.state==='failed');assert.equal(failed.roleName,roles.south);
  assert.equal(ledger(f.trial,'npm18').length,0);
  const files=branchFiles(main,f.textFile);
  for(const side of sides)assert.equal(files[side],hash(bomCRLF(variants[side])));
  assert.equal(digest(path.join(f.project,f.textFile)),hash(bomCRLF(baseText)));
  report.main={ref:main.ref,paths:main.paths,branchSHA:files,initialBranches:branchTrees(main),originalInitial:projectTree(f.project),wholeChoice:preview.reviewKey,wholeCheck:fail,initialCLI:ledger(f.trial,'requests')};
}
async function manualInPreview(dom,f,report){
  const ui=controls(dom),main=report.main,ref=main.ref;
  await ui.panel(ref);assert.deepEqual(ledger(f.trial,'requests'),main.initialCLI);
  await openEditor(ui,f.textFile);
  const run=await ui.run(ref),sources={base:await reference(ui,'base',baseText)};
  for(const side of sides)sources[side]=await reference(ui,stepFor(run,f,side).id,variants[side]);
  await ui.click('parallel-conflict-use-reference');
  assert.equal(await ui.value('parallel-conflict-text'),variants.south);
  const partial=merged.replace(required.south+'\n','');
  await ui.input('parallel-conflict-text',partial);
  await dom((token,cursor)=>{
    const ref=document.querySelector('[data-testid="parallel-conflict-reference-text"]'),draft=document.querySelector('[data-testid="parallel-conflict-text"]');
    draft.focus();draft.setSelectionRange(cursor,cursor);
    ref.focus();const start=ref.value.indexOf(token);if(start<0)throw Error('来源中没有乙区回执');
    ref.setSelectionRange(start,start+token.length);
    ref.dispatchEvent(new Event('select',{bubbles:true}));document.dispatchEvent(new Event('selectionchange',{bubbles:true}));
    ref.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  },required.south+'\n',partial.indexOf('经手人'));
  await ui.click('parallel-conflict-insert-selection');
  await wait('把选中签收联插入结果光标',async()=>(await ui.value('parallel-conflict-text'))===merged);
  await ui.select('parallel-conflict-eol','crlf');
  const bom=await dom(()=>document.querySelector('[data-testid="parallel-conflict-bom"]').checked);
  if(!bom)await ui.click('parallel-conflict-bom');
  await ui.click('parallel-conflict-save');
  await wait('手稿保存后回到合并预览',async()=>!await ui.visible('parallel-conflict-editor'));
  const selected='manual:'+hash(bomCRLF(merged));
  const preview=await wait('保存后的自定义结果及 SHA',async()=>{
    const r=await ui.run(ref),p=r.parallel.review;
    return p?.choices?.[f.textFile]===selected && !p.conflicts.length && p;
  });
  assert.notEqual(preview.reviewKey,main.wholeChoice);
  await wait('合并预览显示两份签收联',async()=>{const shown=await ui.text('parallel-diff');return shown.includes(required.north)&&shown.includes(required.south);});
  assert.equal(await ui.value('parallel-conflict-'+f.textFile),selected);assert.equal(await ui.enabled('parallel-accept'),false);
  const rejection=await ui.rejectKey(ref,main.wholeChoice);assert.match(rejection,/预览.*更新|重新.*预览/);
  assert.deepEqual(projectTree(f.project),main.originalInitial);assert.deepEqual(branchTrees(main),main.initialBranches);
  assert.deepEqual(ledger(f.trial,'requests'),main.initialCLI);assert.equal(ledger(f.trial,'npm18').length,0);
  Object.assign(main,{sources,insertedFromReference:required.south,manualChoice:selected,manualReviewKey:preview.reviewKey,oldKeyRejection:rejection,pendingState:(await ui.run(ref)).parallel.state});
}
async function resumeManual(ui,f,report){
  const main=report.main,ref=main.ref;
  assert.deepEqual(ledger(f.trial,'requests'),main.initialCLI);assert.equal(ledger(f.trial,'npm18').length,0);
  assert.deepEqual(projectTree(f.project),main.originalInitial);assert.deepEqual(branchTrees(main),main.initialBranches);
  await ui.panel(ref);
  const reopened=await ui.run(ref),p=reopened.parallel;assert.equal(p.state,main.pendingState);assert.equal(p.review.reviewKey,main.manualReviewKey);
  assert.equal(p.review.choices[f.textFile],main.manualChoice);
  await openEditor(ui,f.textFile);await reference(ui,'manual',merged);assert.equal(await ui.value('parallel-conflict-text'),merged);
  assert.equal(await ui.value('parallel-conflict-eol'),'crlf');
  assert.equal(await ui.dom(()=>document.querySelector('[data-testid="parallel-conflict-bom"]').checked),true);
  await closeEditor(ui);
  const combined=await validate(ui,ref,'passed',2);assert.equal(combined.exitCode,0);
  for(const receipt of combined.deliveries){assert.equal(receipt.state,'passed');assert.equal(receipt.sha256,hash(bomCRLF(merged)));}
  assert.deepEqual(projectTree(f.project),main.originalInitial);assert.deepEqual(branchTrees(main),main.initialBranches);
  const stale=await ui.rejectKey(ref,main.wholeChoice);assert.match(stale,/预览.*更新|重新.*预览/);
  const applied=await adopt(ui,ref);assert.equal(applied.exitCode,0);
  assert.deepEqual(fs.readFileSync(path.join(f.project,f.textFile)),bomCRLF(merged));
  assert.deepEqual(ledger(f.trial,'requests'),main.initialCLI);assert.deepEqual(branchTrees(main),main.initialBranches);
  const tests=ledger(f.trial,'npm18');assert.deepEqual(tests.map(t=>[t.stage,t.exitCode,t.textSHA256]),[['combined',0,hash(bomCRLF(merged))],['project',0,hash(bomCRLF(merged))]]);
  assert.ok(tests.every(t=>t.bom==='efbbbf'&&t.crlf===4));assert.equal(tests[0].scriptSHA256,tests[1].scriptSHA256);
  Object.assign(main,{coldRead:{text:merged,eol:'crlf',bom:true,addedCLI:0,addedNpm:0},combined,applied,mergedSHA:hash(bomCRLF(merged)),actualTests:tests});
}
async function staleEditor(ui,f,report){
  const original=projectTree(f.project),stale=await start(ui,f,'stale'),ref=stale.ref,run=await ui.run(ref),before=ledger(f.trial,'requests');
  const stageBefore=branchFiles(stale,f.textFile),old=run.parallel.review.reviewKey;
  await openEditor(ui,f.textFile);await wait('可编辑的第三份草稿',()=>ui.visible('parallel-conflict-text'));
  await ui.input('parallel-conflict-text',unsaved);
  const target=path.join(stale.paths.north,f.textFile);fs.writeFileSync(target,bomCRLF(changed));
  await ui.click('parallel-conflict-save');
  const error=await wait('旧编辑所依据的职位文本已变',async()=>(await ui.text('parallel-conflict-stale'))||(await ui.text('parallel-conflict-save-error')));
  assert.match(error,/变|更新|过期|预览/);
  const copy=await ui.dom(()=>{const el=document.querySelector('[data-testid="parallel-conflict-text"]');if(!el || el.disabled)return '';
    el.focus();el.select();return el.value.slice(el.selectionStart,el.selectionEnd);});
  assert.equal(copy,unsaved);assert.equal(digest(target),hash(bomCRLF(changed)));
  assert.deepEqual(projectTree(f.project),original);assert.equal(digest(path.join(stale.paths.south,f.textFile)),stageBefore.south);
  await closeEditor(ui,true);await ui.click('parallel-preview');
  const fresh=await wait('重新预览后采用最新的真实职位输入',async()=>{const r=await ui.run(ref),p=r.parallel.review;return p?.reviewKey!==old && p;});
  assert.ok(!fresh.choices[f.textFile]?.startsWith('manual:'));
  await openEditor(ui,f.textFile);await reference(ui,stepFor(run,f,'north').id,changed);
  const anyManual=await ui.dom(()=>[...document.querySelector('[data-testid="parallel-conflict-reference"]').options].some(o=>o.value==='manual'));
  assert.equal(anyManual,false);await closeEditor(ui);
  const rejection=await ui.rejectKey(ref,old);assert.match(rejection,/预览.*更新|重新.*预览/);
  await ui.click('parallel-discard');await ui.click('parallel-confirm-discard');
  await wait('放弃过期草稿的轮次',async()=>(await ui.run(ref)).parallel.state==='discarded');
  assert.deepEqual(projectTree(f.project),original);assert.deepEqual(ledger(f.trial,'requests'),before);
  report.stale={ref,oldKey:old,newKey:fresh.reviewKey,error,copy,originalBranchSHA:stageBefore.north,currentBranchSHA:digest(target),otherBranchSHA:stageBefore.south,
    oldKeyRejection:rejection,userClipboardModified:false,dbHasRejectedManual:false};
}
async function binaryChoice(ui,f,report){
  // Configure only the owned fixture for the separate binary scenario before opening its task.
  f.cfg.scenario='binary';
  f.cfg.conflict=Object.fromEntries(sides.map(side=>[side,{file:f.binaryFile,text:bin[side]}]));
  json(path.join(f.project,'fixture.json'),f.cfg);
  const original=projectTree(f.project),item=await start(ui,f,'binary'),ref=item.ref,cli=ledger(f.trial,'requests');
  const reasonId='parallel-edit-unavailable-'+f.binaryFile;
  let reason;
  if(await ui.visible(reasonId)) reason=await ui.text(reasonId);
  else{
    await openEditor(ui,f.binaryFile);
    await wait('二进制明确提示仅支持整份文件',()=>ui.visible('parallel-conflict-unavailable'));
    reason=await ui.text('parallel-conflict-unavailable');
    assert.equal(await ui.visible('parallel-conflict-text'),false);assert.equal(await ui.visible('parallel-conflict-save'),false);
    await closeEditor(ui);
  }
  assert.match(reason,/二进制|文本|编码|UTF-8/);
  const before=branchFiles(item,f.binaryFile),selected=stepFor(item.run,f,'south');
  for(const side of sides)assert.equal(before[side],hash(Buffer.from(bin[side]+'\n')));
  const reviewed=await chooseWhole(ui,ref,f.binaryFile,selected),tested=await validate(ui,ref,'passed',1);
  assert.equal(tested.exitCode,0);assert.deepEqual(projectTree(f.project),original);
  const applied=await adopt(ui,ref);assert.equal(applied.exitCode,0);
  assert.deepEqual(fs.readFileSync(path.join(f.project,f.binaryFile)),Buffer.from(bin.south+'\n'));
  assert.deepEqual(ledger(f.trial,'requests'),cli);assert.deepEqual(branchFiles(item,f.binaryFile),before);
  report.binary={ref,reason,selected:selected.id,wholeReviewKey:reviewed.reviewKey,actualSHA:digest(path.join(f.project,f.binaryFile)),branchSHA:before,combined:tested,applied};
}

function summary(report){
  return ['# Windows 手工合并验收','','使用同一份临时 SQLite 配置，从正式 1.7 的未解决仓单冲突进入 1.8。两位编目职位由本机原生 CLI 实际执行。',
    '','| 操作 | 实际结果 |','| --- | --- |',
    '| 选择甲的整份仓单 | 缺少乙的签收联，未启动项目测试。 |',
    '| 查看基线、甲、乙，手写第三份 | 新预览同时保留两份签收联。保存时两个职位目录和原项目逐文件未经改动。 |',
    '| 保存预览后退出并重启 | 读回相同手稿、CRLF 和 UTF-8 BOM。未采纳，也未调用 CLI 或项目测试。 |',
    '| 确认采纳 | 合并副本和原项目各实际运行一次 npm test，退出码为 0。 |',
    '| 编辑期间甲的副本发生变化 | 拒绝保存旧稿，编辑框仍能完整选中输入。重开后读到新资料。 |',
    '| 文件含二进制数据 | 界面提示使用整份文件。选择乙的版本后，原文件和乙副本的字节完全相同。 |',
    '','最终手编文本 SHA-256 为 \`'+report.main.mergedSHA+'\`。三轮并行派活共六次 CLI 调用。',
    '最后一次正式程序冷启后，执行记录与已采纳的两份文件均保持一致。',
    '','[查看完整界面结果和进程台账](Windows%20手工合并验收记录.json)',''].join('\n');
}
async function main(){
  if(!process.argv[2]||!process.argv[3])throw Error('请提供正式 1.8 resources/app 和任务证据目录。');
  const bundle=fs.realpathSync(process.argv[2]),out=path.resolve(process.argv[3]);assert.equal(releaseVersion(bundle),'1.8.0');
  const before=prior(bundle,process.argv[4]),root=fs.realpathSync(os.tmpdir()),trial=fs.mkdtempSync(path.join(root,'agentdeck-branch17-'));
  try{
    const f=fixture(before,trial),report={version:'1.8.0',bundle,release:releaseFiles(bundle),binaries:{},method:'1.7 和 1.8 的正式 Windows EXE 使用同一份隔离配置。复用 1.7 的两个离线原生写者。两个职位分别真实写入基于同一基线的不同版本。'};
    const args={profile:f.profile,project:f.project,env:{...process.env,AGENTDECK_SAMPLE_ROOT:path.join(trial,'sample')},wait};
    const runtime=(exe,page)=>({exe,sha256:digest(exe),page,at:new Date().toISOString()});
    report.binaries.prior=await nativeRestart({...args,bundle:before,check:async(dom,exe,page)=>{await originalTask(dom,f,report);return runtime(exe,page);}});
    report.binaries.save=await nativeRestart({...args,bundle,check:async(dom,exe,page)=>{
      // A hidden native window needs renderer focus emulation for real text selection events.
      const focus=await captureFor(exe,f.profile,page);
      try{await manualInPreview(dom,f,report);return runtime(exe,page);}finally{focus.close();}
    }});
    report.binaries.resume=await nativeRestart({...args,bundle,check:async(dom,exe,page)=>{
      const ui=controls(dom);await resumeManual(ui,f,report);await staleEditor(ui,f,report);await binaryChoice(ui,f,report);return runtime(exe,page);
    }});
    report.ledger={cli:ledger(trial,'requests'),tests:ledger(trial,'npm18')};
    assert.equal(report.ledger.cli.filter(e=>e.event==='entered').length,6);
    assert.deepEqual(report.ledger.tests.map(t=>[t.scenario,t.stage,t.exitCode]),[['text','combined',0],['text','project',0],['binary','combined',0],['binary','project',0]]);
    const finalTree=projectTree(f.project);
    report.binaries.final=await nativeRestart({...args,bundle,check:async(dom,exe,page)=>{
      const ui=controls(dom),screens={};
      for(const [scenario,info] of [['main',report.main],['stale',report.stale],['binary',report.binary]]){
        await ui.panel(info.ref);const view=await ui.run(info.ref);
        const expected=scenario==='stale'?'discarded':'applied';assert.equal(view.parallel.state,expected);
        if(scenario==='main')assert.equal(view.parallel.review.choices[f.textFile],report.main.manualChoice);
        screens[scenario]={state:view.parallel.state,label:await ui.text('parallel-state'),checks:view.parallel.checks.map(c=>({id:c.id,state:c.state,phase:c.phase,exitCode:c.exitCode}))};
      }
      assert.deepEqual(projectTree(f.project),finalTree);assert.deepEqual(ledger(trial,'requests'),report.ledger.cli);assert.deepEqual(ledger(trial,'npm18'),report.ledger.tests);
      return {...runtime(exe,page),screens,newCLIRequests:0,newProjectTests:0};
    }});
    assert.deepEqual(releaseFiles(bundle),report.release);assert.equal(report.binaries.save.sha256,report.binaries.final.sha256);
    fs.mkdirSync(out,{recursive:true});
    const file=path.join(out,outputs.report);json(file,report);fs.writeFileSync(path.join(out,outputs.summary),summary(report));
    console.log(JSON.stringify({file,sha256:digest(file),manual:report.main.mergedSHA,cli:6,actualNpm:4,oldKeyRefused:report.main.oldKeyRejection,
      staleDraftPreserved:report.stale.copy===unsaved,binary:report.binary.reason,newRequestsOnCold:report.binaries.final.newCLIRequests}));
  }finally{
    const actual=fs.realpathSync(trial);assert.equal(path.dirname(actual),root);assert.match(path.basename(actual),/^agentdeck-branch17-[A-Za-z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true,maxRetries:8,retryDelay:180});
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;});
