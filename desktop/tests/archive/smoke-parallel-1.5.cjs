'use strict';

// node desktop/tests/smoke-parallel-1.5.cjs <release resources/app> <evidence folder>
// Three independent Git projects with both tracked and untracked local work.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');
const fileName='并行工作区发布包验收.json',trialPattern=/^agentdeck-par-15-[a-f0-9]{32}$/;
const jobs={combine:'两架合并',conflict:'标签冲突',external:'外部在改'};
const conflictFiles=['上架标签.txt','归架位置.txt'];
const provider=side=>'inventory-'+side,model=side=>provider(side)+'-v1';
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n'),read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=value=>createHash('sha256').update(value).digest('hex'),digest=file=>sha(fs.readFileSync(file));
const plain=value=>JSON.parse(JSON.stringify(value));
const wait=async(label,fn,ms=22000)=>{const end=Date.now()+ms;do{const v=await fn();if(v)return v;await delay(60);}while(Date.now()<end);throw Error('等待超时：'+label);};
const list=(trial,ledger)=>{const f=path.join(trial,ledger+'.jsonl');return fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];};
function paths(dir){
  const trial=fs.realpathSync(dir);assert.match(path.basename(trial),trialPattern);assert.equal(path.dirname(trial),fs.realpathSync(os.tmpdir()));
  const profile=path.join(trial,'profile'),stage=path.join(trial,'evidence');
  return {trial,profile,stage,report:path.join(stage,fileName),config:path.join(trial,'trial.json'),tools:path.join(trial,'tools'),
    projects:Object.fromEntries(Object.entries(jobs).map(([key,name])=>[key,path.join(trial,name)]))};
}
function release(bundle){
  const core=fs.readdirSync(path.join(bundle,'desktop/core')).filter(name=>name.startsWith('parallel')&&name.endsWith('.cjs')).sort();
  assert.ok(core.length,'缺少并行核心');const files=['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/core/engine.cjs','desktop/core/planning.cjs','desktop/core/project-commands.cjs',
    'desktop/core/windows-job/AgentDeck.ProjectJob.exe','desktop/core/proposal-workspace.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css',...core.map(name=>'desktop/core/'+name)];
  return Object.fromEntries(files.map(file=>[file,digest(path.join(bundle,file))]));
}
function git(project,args){
  const r=spawnSync('git',['-c','core.autocrlf=false','-c','core.quotepath=false','-c','user.name=AgentDeck Local Test','-c','user.email=fixture@localhost',
    '-c','commit.gpgsign=false',...args],{cwd:project,windowsHide:true,encoding:'utf8'});assert.equal(r.status,0,r.stderr);return r.stdout;
}
function tree(dir){
  const entries={};
  function walk(p,relative=''){for(const node of fs.readdirSync(p,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){
    if(node.name==='.git')continue;const file=path.join(p,node.name),name=relative?relative+'/'+node.name:node.name;
    if(node.isDirectory())walk(file,name);else {const stat=fs.statSync(file);entries[name]={sha256:digest(file),mtime:stat.mtimeMs,bytes:stat.size};}
  }}walk(dir);return entries;
}
function seed(f,bundle){
  fs.mkdirSync(f.tools);fs.mkdirSync(f.stage);fs.mkdirSync(path.join(f.trial,'rendezvous'));
  const script=path.join(f.tools,'writer.cjs');fs.copyFileSync(path.join(__dirname,'fixtures/parallel-1.5-cli.cjs'),script);
  const primary=fs.realpathSync(process.execPath),secondary=path.join(f.tools,'SouthDesk.exe');fs.copyFileSync(primary,secondary);
  const config={roles:{},seeds:{}};
  for(const [scenario,project] of Object.entries(f.projects)){
    fs.mkdirSync(project);save(path.join(project,'fixture.json'),{nonce:path.basename(f.trial),scenario,projectName:path.basename(project)});
    fs.copyFileSync(path.join(__dirname,'fixtures/parallel-1.5-project.cjs'),path.join(project,'verify.cjs'));
    save(path.join(project,'package.json'),{name:'parallel-stock-fixture',version:'1.0.0',private:true,scripts:{test:'node verify.cjs'}});
    const base={north:'北架待盘',note:'提交时的说明',display:'不需要改的陈列信息',section:'中央藏书',south:'南架待盘',owner:'值班书店'};
    save(path.join(project,'库存.json'),base);
    fs.writeFileSync(path.join(project,conflictFiles[0]),'标签待归档\n');fs.writeFileSync(path.join(project,conflictFiles[1]),'位置未定\n');
    git(project,['init','--quiet']);git(project,['add','--all']);git(project,['commit','--quiet','-m','测试初始版本']);
    save(path.join(project,'库存.json'),{...base,note:'工作树中的手改说明 15'});fs.writeFileSync(path.join(project,'值班便笺.txt'),'只在工作区的便笺 15\n');
    const status=git(project,['status','--porcelain','-z']);assert.ok(status.includes(' M 库存.json')&&status.includes('?? 值班便笺.txt'),status);
    assert.equal(JSON.parse(git(project,['show','HEAD:库存.json'])).note,'提交时的说明');
    config.seeds[scenario]={status:status.split('\0').filter(Boolean),head:git(project,['rev-parse','HEAD']).trim(),tree:tree(project)};
  }
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs')),store=new Store(path.join(f.profile,'workspace.sqlite'));
  try{
    store.set('project',f.projects.combine);store.set('tools',{codex:path.join(f.trial,'no-codex.exe'),antigravity:path.join(f.trial,'no-agy.exe')});
    const defs=['left','right'].map(side=>({id:provider(side),schemaVersion:1,protocol:'agentdeck-cli-v1',name:side==='left'?'北架 CLI':'南架 CLI',
      executable:side==='left'?primary:secondary,args:[script,side],access:['read','write'],revision:randomUUID()}));
    store.set('cliAdaptersV1',defs);
    for(const side of ['left','right'])config.roles[side]=store.createRole({name:side==='left'?'北架编辑':'南架编辑',prompt:'在自己的副本中盘点书架。',
      access:'write',provider:provider(side),model:model(side),effort:'low'}).id;
  }finally{store.close();}
  save(f.config,config);
}
function ui(dom){
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  const click=async id=>{
    await wait(id,()=>dom(id=>{const n=document.querySelector('[data-testid="'+id+'"]');return Boolean(n?.getClientRects().length&&!n.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const input=async(id,val)=>{
    await wait(id,()=>visible(id));await dom((id,val)=>{const e=document.querySelector('[data-testid="'+id+'"]');e.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,val);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,val);
  };
  const option=async(id,val)=>{await wait(id+' '+val,()=>dom((id,val)=>Array.from(document.querySelector('[data-testid="'+id+'"]')?.options||[]).some(o=>o.value===val&&!o.disabled),id,val));await input(id,val);};
  const enabled=id=>dom(id=>{const n=document.querySelector('[data-testid="'+id+'"]');return Boolean(n?.getClientRects().length && !n.disabled);},id);
  const state=()=>dom(()=>window.agentDeck.snapshot());
  const panel=async(ref)=>{await click('thread-'+ref.threadId);if(await visible('open-parallel-'+ref.runId))await click('open-parallel-'+ref.runId);
    else{if(!await visible('panel-tab-parallel'))await click('toggle-inspector');await click('panel-tab-parallel');}
    await wait('并行工作区',()=>visible('parallel-pane'));};
  return {state,input,option,enabled,visible,click,panel};
}
const findRun=(snapshot,ref)=>snapshot.threads.find(t=>t.id===ref.threadId)?.runs.find(r=>r.id===ref.runId);
function keep(run){return plain({id:run.id,state:run.state,parallel:run.parallel,steps:run.steps.map(s=>({id:s.id,roleId:s.roleId,provider:s.provider,model:s.model,effort:s.effort,access:s.access,state:s.state,output:s.output}))});}

async function renderer(){
  const {app,BrowserWindow,nativeTheme,dialog}=require('electron'),f=paths(process.env.AGENTDECK_PARALLEL15_TRIAL),bundle=fs.realpathSync(process.env.PAR15_BUNDLE);
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'),f.profile);assert.equal(process.env.AGENTDECK_DATA_DIR,f.profile);
  const cfg=read(f.config),report={version:'1.5.0',bundle,hashes:release(bundle),execution:{
    interactive:{binary:process.execPath,electronVersion:process.versions.electron,main:path.join(bundle,'desktop/main.cjs'),visible:false},
    roles:'两份本机 Node CLI 进程，使用 agentdeck-cli-v1 协议和隔离的项目配置',
    projectCheck:'三个临时 Git 项目实际执行 npm test，验证脚本输出并记录退出码。',
    fixtureSHA256:{cli:digest(path.join(f.tools,'writer.cjs')),npm:digest(path.join(f.projects.combine,'verify.cjs'))}
  },projects:f.projects,initial:cfg.seeds,refs:{},runs:{},overlap:{},checks:[],shots:[]};
  let next='';dialog.showOpenDialog=async(_win,opt)=>{assert.ok(next&&opt.properties.includes('openDirectory'));const project=next;next='';return {canceled:false,filePaths:[project]};};
  app.on('browser-window-created',(_event,w)=>{w.show=()=>{};});nativeTheme.themeSource='light';
  require(path.join(bundle,'desktop/main.cjs'));
  let dom;
  try{
    await app.whenReady();const w=await wait('窗口',()=>BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().endsWith('/compiled/index.html')));assert.equal(w.isVisible(),false);
    w.webContents.setBackgroundThrottling(false);w.webContents.debugger.attach('1.3');await w.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    dom=(fn,...args)=>w.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
    const {state,input,option,enabled,visible,click,panel}=ui(dom);
    const check=s=>{report.checks.push(s);console.log('PASS '+s);};
    const shot=async(name,id)=>{
      await dom(id=>document.querySelector('[data-testid="'+id+'"]')?.scrollIntoView({block:'center'}),id);
      await dom(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
      const img=await w.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});const bytes=img.toPNG();assert.ok(bytes.length>6500);
      fs.writeFileSync(path.join(f.stage,name),bytes);report.shots.push({name,sha256:sha(bytes),...img.getSize()});
    };
    const get=async(ref)=>findRun(await state(),ref);
    const present=async(ref,states)=>wait('并行状态 '+states.join('/'),async()=>{const run=await get(ref);return run&&states.includes(run.parallel?.state)&&run;});
    const checkAt=async(ref,phase,result,n)=>wait(phase+' 第 '+n+' 次验证 '+result,async()=>{
      const run=await get(ref),checks=run.parallel.checks?.filter(c=>c.phase===phase)||[];return checks.length===n&&checks.at(-1).state===result&&checks.at(-1);
    },45000);
    const still=key=>assert.deepEqual(tree(f.projects[key]),cfg.seeds[key].tree);
    async function start(key){
      const project=f.projects[key],tag='SHELF15-'+key.toUpperCase();
      await click('new-thread');
      if((await state()).project!==project){next=project;await click('select-project');await wait('选择原项目',async()=>(await state()).project===project);}
      await click('composer-parallel');await wait('并行派活框',()=>visible('parallel-dialog'));await input('parallel-title',jobs[key]+'的两份盘点');
      for(const [i,side] of ['left','right'].entries()){
        await option('parallel-role-'+i,cfg.roles[side]);await option('parallel-provider-'+i,provider(side));await option('parallel-model-'+i,model(side));
        const shelf=i?'南架':'北架',goal=key==='conflict'?'用'+shelf+'的方案分别修改《上架标签》和《归架位置》两份文本。':
          '更新库存.json 中的'+shelf+'盘点结果，新增'+shelf+'记录，保留现有值班说明。';
        await option('parallel-effort-'+i,i?'high':'low');await input('parallel-goal-'+i,goal+'任务标识 '+tag+'。');
      }
      if(key==='combine')await shot('01-从聊天给两个职位分派并行目标.png','parallel-start');
      await click('parallel-start');
      const ref=await wait('聊天生成并行任务',async()=>{
        const snapshot=await state();for(const t of snapshot.threads){if(t.project!==project)continue;const r=t.runs.find(r=>r.parallel);if(r)return {threadId:t.id,runId:r.id};}
      });report.refs[key]=ref;
      const pair=await wait('两名写者必须在彼此完成前同时到达',async()=>{
        const events=list(f.trial,'writers').filter(e=>e.scenario===key&&e.event==='enter');
        if(events.length===2)return events;
        const run=await get(ref),failed=run.steps.find(step=>['failed','cancelled','interrupted'].includes(step.state));
        if(failed)throw Error('原生 CLI 未能在独立副本启动：'+(failed.error || failed.state));
        return false;
      },23000);
      const startIds=pair.map(e=>e.pid);assert.equal(new Set(startIds).size,2);assert.equal(new Set(pair.map(e=>e.native)).size,2);
      for(const entry of pair){
        assert.equal(entry.role,cfg.roles[entry.side]);assert.equal(entry.model,model(entry.side));
        assert.equal(entry.effort,entry.side==='left'?'low':'high');assert.equal(entry.access,'write');
      }
      assert.equal(new Set(pair.map(e=>e.cwd.toLowerCase())).size,2);assert.ok(pair.every(e=>e.original===project&&e.cwd.toLowerCase()!==project.toLowerCase()));
      assert.ok(pair.every(e=>e.sourceSHA256===cfg.seeds[key].tree['库存.json'].sha256&&e.noteSHA256===cfg.seeds[key].tree['值班便笺.txt'].sha256));
      if(key==='combine'){
        await panel(ref);await wait('原生进程等待期间两个分支都在执行',async()=>(await get(ref)).steps.every(s=>s.state==='running'));
        await shot('01b-两个职位正在独立副本中执行.png','parallel-state');
      }
      still(key);await delay(170);fs.writeFileSync(path.join(f.trial,'rendezvous',key+'.release'),'go\n',{flag:'wx'});
      const done=await wait('两名写者退出',()=>{const rows=list(f.trial,'writers').filter(e=>e.scenario===key&&e.event==='leave');return rows.length===2&&rows;});
      const overlapMs=Math.min(...done.map(e=>e.at))-Math.max(...pair.map(e=>e.start));assert.ok(overlapMs>=170);
      report.overlap[key]={ms:overlapMs,started:pair,completed:done};still(key);
      const run=await present(ref,key==='conflict'?['conflicts']:['ready']);
      assert.equal(run.steps.length,2);assert.ok(run.steps.every(s=>s.state==='completed' && s.access==='write'));
      await panel(ref);return {ref,run};
    }
    async function verifyCandidate(ref,expected,count=1){
      await option('parallel-test-script','npm:test');await click('parallel-verify');
      const result=await checkAt(ref,'combined',expected,count);assert.equal(result.exitCode,expected==='passed'?0:9);
      assert.ok(result.log.includes(expected==='passed'?'SHELF15-PASS':'SHELF15-FAIL-9'));return result;
    }
    async function applyCandidate(ref){
      await click('parallel-accept');await click('parallel-confirm-accept');await present(ref,['applied']);
      const actual=await checkAt(ref,'project','passed',1);assert.equal(actual.exitCode,0);assert.ok(actual.log.includes('SHELF15-PASS'));return actual;
    }
    async function selectFiles(ref,choices,predicate){
      for(const [file,side] of Object.entries(choices))await option('parallel-conflict-'+file,side);
      await click('parallel-preview');return wait('已按所选文件更新预览',async()=>{const r=await get(ref);return r.parallel.review&&predicate(r.parallel.review)&&r.parallel.review;});
    }
    await wait('两个可写的本机 CLI',async()=>(await state()).tools.filter(t=>[provider('left'),provider('right')].includes(t.id)&&t.available).length===2);
    assert.equal((await state()).threads.length,0);
    const simple=await start('combine'),preview=simple.run.parallel.review;
    assert.ok(preview.reviewKey);assert.deepEqual(preview.conflicts,[]);assert.deepEqual([...preview.files].sort(),['库存.json','北架新增.txt','南架新增.txt'].sort());
    assert.equal(preview.branches.length,2);
    for(const [side,unique] of [['left','北架新增.txt'],['right','南架新增.txt']]){
      const step=simple.run.steps.find(s=>s.roleId===cfg.roles[side]),branch=preview.branches.find(b=>b.id===step.id);
      assert.deepEqual([...branch.files].sort(),['库存.json',unique].sort());
    }
    assert.ok(preview.diff.includes('北架已点 15')&&preview.diff.includes('南架已点 15'));still('combine');
    await shot('02-并行副本与自动合并的差异.png','parallel-diff');
    await verifyCandidate(simple.ref,'passed');still('combine');await shot('03-组合副本通过实际项目测试.png','parallel-verify');
    await applyCandidate(simple.ref);const successful=await get(simple.ref);report.runs.combine=keep(successful);
    const actual=read(path.join(f.projects.combine,'库存.json'));assert.deepEqual([actual.north,actual.note,actual.south],['北架已点 15','工作树中的手改说明 15','南架已点 15']);
    assert.equal(digest(path.join(f.projects.combine,'值班便笺.txt')),cfg.seeds.combine.tree['值班便笺.txt'].sha256);
    const tests=list(f.trial,'tests').filter(c=>c.scenario==='combine');assert.deepEqual(tests.map(c=>[c.stage,c.exitCode]),[['combined',0],['project',0]]);
    assert.ok(tests[0].cwd!==tests[1].cwd && tests[1].cwd===f.projects.combine);
    assert.equal(tests[0].scriptSHA256,tests[1].scriptSHA256);assert.equal(tests[0].inventorySHA256,tests[1].inventorySHA256);
    check('双写者在不同原生进程和不同副本中同时工作，读取同一份 Git 未提交差异和未跟踪便笺；非重叠行及两个新文件自动合并，确认前原项目逐文件未变');

    const conflict=await start('conflict'),originalReview=conflict.run.parallel.review;
    const left=conflict.run.steps.find(s=>s.roleId===cfg.roles.left).id,right=conflict.run.steps.find(s=>s.roleId===cfg.roles.right).id;
    assert.deepEqual(originalReview.conflicts.map(c=>c.file).sort(),[...conflictFiles].sort());assert.ok(!await enabled('parallel-accept'));
    const reject=async(ref,key)=>dom(async(ref,key)=>{try{await window.agentDeck.parallelAccept({...ref,reviewKey:key});return '';}catch(e){return e.message;}},ref,key);
    assert.match(await reject(conflict.ref,originalReview.reviewKey),/冲突/);still('conflict');
    await shot('04-两个同一行冲突逐文件选择.png','parallel-conflict-'+conflictFiles[0]);
    const half=await selectFiles(conflict.ref,{[conflictFiles[0]]:left},r=>r.conflicts.length===1&&r.conflicts[0].file===conflictFiles[1]);
    assert.ok(!await enabled('parallel-accept'));assert.match(await reject(conflict.ref,half.reviewKey),/冲突/);still('conflict');
    const bad=await selectFiles(conflict.ref,{[conflictFiles[1]]:left},r=>r.conflicts.length===0&&r.choices[conflictFiles[1]]===left);
    await verifyCandidate(conflict.ref,'failed');still('conflict');assert.ok(!await enabled('parallel-accept'));
    const good=await selectFiles(conflict.ref,{[conflictFiles[1]]:right},r=>r.conflicts.length===0&&r.choices[conflictFiles[1]]===right);
    assert.notEqual(good.reviewKey,bad.reviewKey);await verifyCandidate(conflict.ref,'passed',2);still('conflict');
    report.staleRejection=await reject(conflict.ref,bad.reviewKey);assert.match(report.staleRejection,/预览.*更新|重新.*预览/);still('conflict');
    await applyCandidate(conflict.ref);const resolved=await get(conflict.ref);report.runs.conflict=keep(resolved);
    assert.deepEqual(conflictFiles.map(file=>fs.readFileSync(path.join(f.projects.conflict,file),'utf8').trim()),['标签归北架','位置在南架']);
    assert.deepEqual(list(f.trial,'tests').filter(c=>c.scenario==='conflict').map(c=>[c.stage,c.exitCode]),[['combined',9],['combined',0],['project',0]]);
    await shot('05-采纳后的原项目复验与历史.png','parallel-state');
    check('两处冲突必须分别处理；选错时组合测试返回 9，改选后通过。过期预览不能采纳，确认后原项目自动实跑同一测试并保留旧记录');

    const external=await start('external');await verifyCandidate(external.ref,'passed');still('external');
    const inv=path.join(f.projects.external,'库存.json'),latest=read(inv);latest.north='店员刚刚手改，保留 15';save(inv,latest);
    const manualTree=tree(f.projects.external);await click('parallel-accept');await click('parallel-confirm-accept');
    const error=await wait('采用已变化的原项目时给出错误',async()=>{
      const r=await get(external.ref);if(r.parallel.state==='applied')throw Error('外部手改遭覆盖');
      const msg=await dom(()=>document.querySelector('[data-testid="parallel-error"]')?.innerText||'');
      return msg||r.parallel.error;
    });
    report.externalRejection=String(error);assert.match(report.externalRejection,/冲突/);assert.match(report.externalRejection,/库存\.json/);
    assert.deepEqual(tree(f.projects.external),manualTree);
    await shot('06-外部新修改阻止采纳.png','parallel-error');
    if(await visible('parallel-accept-dialog')){
      await dom(()=>{const box=document.querySelector('[data-testid="parallel-accept-dialog"]');
        const cancel=Array.from(box.querySelectorAll('button')).find(n=>n.textContent.trim()==='取消');if(!cancel)throw Error('找不到关闭采纳弹窗的入口');cancel.click();});
      await wait('关闭已被拒绝的采纳确认',async()=>!await visible('parallel-accept-dialog'));
    }
    await click('parallel-discard');await click('parallel-confirm-discard');
    const discarded=await present(external.ref,['discarded']);report.runs.external=keep(discarded);assert.deepEqual(tree(f.projects.external),manualTree);
    assert.deepEqual(list(f.trial,'tests').filter(c=>c.scenario==='external').map(c=>[c.stage,c.exitCode]),[['combined',0]]);
    check('项目里后来改动的同一行挡住采纳，放弃后保留外部手改，原项目不会执行与其无关的草稿测试');
    report.final=Object.fromEntries(Object.entries(f.projects).map(([key,dir])=>[key,tree(dir)]));report.tests=list(f.trial,'tests');report.writers=list(f.trial,'writers');
    save(f.report,report);app.quit();
  }catch(e){
    console.error(e);console.error('Writer audit',JSON.stringify(list(f.trial,'writers')));console.error('Npm audit',JSON.stringify(list(f.trial,'tests')));
    if(dom)try{console.error(await dom(async()=>{const s=await window.agentDeck.snapshot();return JSON.stringify({page:document.querySelector('main')?.innerText.slice(-1100),
      panel:document.querySelector('.project-panel')?.innerText.slice(-1500),runs:s.threads.map(t=>[t.title,t.runs.map(r=>[r.state,r.error,r.parallel?.state,r.parallel?.error,r.parallel?.review?.conflicts,r.parallel?.checks?.map(c=>[c.phase,c.state,c.exitCode]),r.steps.map(b=>[b.state,b.error])])])});}));}catch{}
    app.exit(1);
  }
}

async function launch(){
  if(!process.argv[2]||!process.argv[3])throw Error('Provide Windows resources/app and evidence folder');
  const bundle=fs.realpathSync(process.argv[2]),output=process.argv[3]==='--ui-only'?'':path.resolve(process.argv[3]);assert.equal(read(path.join(bundle,'package.json')).version,'1.5.0');
  const tmp=fs.realpathSync(os.tmpdir()),trial=path.join(tmp,'agentdeck-par-15-'+randomUUID().replaceAll('-',''));fs.mkdirSync(trial);
  const f=paths(trial),env={...process.env,AGENTDECK_PARALLEL15_TRIAL:trial,AGENTDECK_DATA_DIR:f.profile,AGENTDECK_SAMPLE_ROOT:path.join(trial,'samples'),
    PAR15_BUNDLE:bundle,ELECTRON_DISABLE_SECURITY_WARNINGS:'true'};
  try{
    seed(f,bundle);
    const child=spawnSync(require('electron'),[__filename,'--user-data-dir='+f.profile],{windowsHide:true,stdio:'inherit',env,timeout:190000});
    assert.equal(child.status,0,'隔离 Electron 界面 '+(child.error||child.signal||child.status));
    const report=read(f.report);assert.deepEqual(release(bundle),report.hashes);
    assert.equal(report.writers.filter(e=>e.event==='leave').length,6);assert.equal(report.tests.length,6);
    if(!output)return;
    report.restart=await nativeRestart({bundle,profile:f.profile,project:f.projects.combine,env,wait,check:async(dom,exe,page)=>{
      const {state,panel,visible}=ui(dom),snapshot=await state();assert.equal(snapshot.threads.length,3);
      const opened={};
      for(const [key,ref] of Object.entries(report.refs)){
        const loaded=findRun(snapshot,ref);assert.ok(loaded);const saved=report.runs[key],now=keep(loaded);
        assert.equal(now.parallel.state,saved.parallel.state);assert.deepEqual(now.steps,saved.steps);assert.deepEqual(now.parallel.checks,saved.parallel.checks);
        assert.equal(now.parallel.review?.reviewKey,saved.parallel.review?.reviewKey);
        assert.deepEqual(tree(f.projects[key]),report.final[key]);await panel(ref);
        const shown=await wait('正式 EXE 打开 '+key+' 的操作状态',()=>dom(state=>{const n=document.querySelector('[data-testid="parallel-state"]');
          return n?.getAttribute('data-state')===state && n.textContent.trim();},saved.parallel.state));
        for(const record of saved.parallel.checks || [])await wait('冷启动验证记录 '+record.id,()=>visible('parallel-check-'+record.id));
        opened[key]=shown;
      }
      assert.deepEqual(list(trial,'tests'),report.tests);assert.deepEqual(list(trial,'writers'),report.writers);
      return {exe,exeSHA256:digest(exe),page,at:new Date().toISOString(),opened,newWriterRequests:0,newProjectTests:0};
    }});
    report.checks.push('正式 AgentDeck.exe 冷启可打开三轮结果及测试记录，三个原项目和外部编辑保持一致，两类执行日志均未新增');
    console.log('PASS '+report.checks.at(-1));save(f.report,report);fs.mkdirSync(output,{recursive:true});
    for(const name of [fileName,...report.shots.map(s=>s.name)]){
      assert.equal(path.basename(name),name);fs.copyFileSync(path.join(f.stage,name),path.join(output,name));
    }
    console.log('Evidence: '+path.join(output,fileName));
  }finally{
    const meeting=path.join(trial,'rendezvous');
    if(fs.existsSync(meeting)){
      fs.writeFileSync(path.join(meeting,'stop'),'done\n');
      const started=list(trial,'writers').filter(e=>e.event==='enter'),ended=new Set(list(trial,'writers').filter(e=>e.event==='leave').map(e=>e.pid));
      const waiting=started.filter(e=>!ended.has(e.pid));
      if(waiting.length)await wait('释放测试屏障中的 CLI',()=>waiting.every(e=>{try{process.kill(e.pid,0);return false;}catch(err){if(err.code!=='ESRCH')throw err;return true;}}),6000);
    }
    const original=fs.realpathSync(trial);if(path.dirname(original)===tmp&&trialPattern.test(path.basename(original)))fs.rmSync(original,{recursive:true,force:true,maxRetries:6,retryDelay:220});
  }
}
if(process.versions.electron)renderer().catch(e=>{console.error(e);require('electron').app.exit(1);});
else launch().catch(e=>{console.error(e);process.exitCode=1;});
