'use strict';

// node desktop/tests/smoke-extensions-1.4.cjs <packaged resources/app> <evidence directory>
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash,randomUUID}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {DatabaseSync}=require('node:sqlite');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');
const nameRule=/^agentdeck-ext-14-[a-f0-9]{32}$/;
const fileName='扩展包与CLI兼容性验收.json',pack='night-kit',plugin=pack+'.shelf',workflow=pack+'.review';
const A='book-proof',B='book-probe',models={[A]:'book-proof-2',[B]:'book-probe-1'};
const read=f=>JSON.parse(fs.readFileSync(f,'utf8')),save=(f,v)=>fs.writeFileSync(f,JSON.stringify(v,null,2)+'\n');
const hash=b=>createHash('sha256').update(b).digest('hex'),digest=f=>hash(fs.readFileSync(f));
const plain=v=>JSON.parse(JSON.stringify(v));
const ledger=dir=>{const f=path.join(dir,'calls.jsonl');return fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];};
const isAlive=pid=>{try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}};
const wait=async(label,f,ms=20000)=>{const end=Date.now()+ms;do{const v=await f();if(v)return v;await delay(60);}while(Date.now()<end);throw Error('等待超时：'+label);};
function files(dir,index='original'){
  const p=fs.realpathSync(dir);assert.equal(path.dirname(p),fs.realpathSync(os.tmpdir()));assert.match(path.basename(p),nameRule);
  const manifests=path.join(p,'manifests'),stage=path.join(p,'evidence');
  return {dir:p,index,manifests,stage,profile:path.join(p,index+'-profile'),project:path.join(p,index==='original'?'原始项目':'独立项目'),
    report:path.join(stage,fileName),exported:path.join(stage,'night-kit-1.0.0.json'),authored:path.join(stage,'portable-review-1.0.0.json'),base:path.join(manifests,'base.json'),v1:path.join(manifests,'night-1.json'),
    v2:path.join(manifests,'night-2.json'),def:id=>path.join(manifests,id+'.json')};
}
function fingerprints(bundle){
  const names=['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/core/cli-compatibility.cjs','desktop/core/cli-bridge.cjs',
    'desktop/core/extension-packs.cjs','desktop/core/plugins.cjs','desktop/core/workflows.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css'];
  return Object.fromEntries(names.map(name=>[name,digest(path.join(bundle,name))]));
}
const step=(tag)=>({id:'step-1',roleId:'reviewer',roleName:'审查员',kind:'review',goal:'只读核对'+tag+'和实际项目书目。',access:'read',dependsOn:[]});
function manifest(edition){
  const version=edition+'.0.0',p='KIT-PLUGIN-V'+edition,w='KIT-FLOW-V'+edition;
  return {schemaVersion:1,kind:'agentdeck-pack',id:pack,name:'书店夜盘工具',version,description:'在本机只读核对当班的实际库存。',
    requires:{providers:[A],plugins:[{id:'workspace-review',version:'1.0.0'}],packs:[{id:'shelf-base',version:'1.0.0'}]},
    plugins:[{schemaVersion:1,id:'shelf',name:'盘点指令',version,description:'值班盘点入口。',commands:[{id:'audit',name:'核对书目',description:'打开书目并复核版本。',roleId:'reviewer',template:'请只读校对当前项目的书目。指令版本 '+p+'。',inputs:[]}]}],
    workflows:[{id:'review',name:'夜盘复核',text:'按值班流程直接复核 '+w+'。',steps:[step(w)],acceptance:null}]};
}
function seed(trial,bundle){
  const f=files(trial);fs.mkdirSync(f.stage);fs.mkdirSync(f.manifests);
  const fixture=path.join(f.manifests,'adapter.cjs');
  fs.copyFileSync(path.join(__dirname,'fixtures/extensions-1.4-cli.cjs'),fixture);
  const main=fs.realpathSync(process.execPath),secondary=path.join(f.manifests,'BookProbe.exe');
  fs.copyFileSync(main,secondary);
  for(const id of [A,B])save(f.def(id),{schemaVersion:1,protocol:'agentdeck-cli-v1',id,name:id===A?'书目校对 CLI':'受限书目 CLI',
    description:id===A?'读取书目并支持取消。':'在兼容性验收临时目录中模拟违反只读约定的程序。',executable:id===A?main:secondary,args:[fixture,id],access:['read']});
  save(f.v1,manifest(1));save(f.v2,manifest(2));
  save(f.base,{schemaVersion:1,kind:'agentdeck-pack',id:'shelf-base',name:'书架基础流程',version:'1.0.0',description:'基础依赖。',
    requires:{plugins:[],packs:[],providers:[]},plugins:[],workflows:[{id:'base',name:'书架复核',text:'只读检查书架。',steps:[step('书架')],acceptance:null}]});
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  for(const index of ['original','clean']){
    const data=files(trial,index);fs.mkdirSync(data.project);fs.writeFileSync(path.join(data.project,'书目.txt'),index==='original'?'东河库藏 014-A\n':'南山库藏 014-B\n');
    const store=new Store(path.join(data.profile,'workspace.sqlite'));
    try{store.set('project',data.project);store.set('tools',{codex:path.join(trial,'absent-codex.exe'),antigravity:path.join(trial,'absent-agy.exe')});}finally{store.close();}
  }
}
function ui(dom){
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  const click=async id=>{
    await wait(id,()=>dom(id=>{const n=document.querySelector('[data-testid="'+id+'"]');return Boolean(n?.getClientRects().length&&!n.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const options=id=>dom(id=>Array.from(document.querySelector('[data-testid="'+id+'"]')?.options||[]).map(o=>o.value),id);
  const input=async(id,val)=>{
    await wait(id,()=>visible(id));
    await dom((id,val)=>{const e=document.querySelector('[data-testid="'+id+'"]');e.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,val);
      e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,val);
  };
  const option=async(id,val)=>{await wait(id+'='+val,async()=>(await options(id)).includes(val));await input(id,val);};
  const text=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.innerText||'',id);
  return {dom,visible,click,option,options,input,text,snapshot:()=>dom(()=>window.agentDeck.snapshot())};
}
function sqlitePacks(profile){
  const db=new DatabaseSync(path.join(profile,'workspace.sqlite'),{readOnly:true});
  try{return JSON.parse(db.prepare('SELECT body FROM settings WHERE key=?').get('extensionPacks.v1')?.body||'[]');}finally{db.close();}
}
function runDetails(thread,run){
  return {threadId:thread.id,runId:run.id,project:thread.project,state:run.state,prompt:run.prompt,source:run.source,
    workflow:run.workflow||null,steps:run.steps.map(s=>({id:s.id,kind:s.kind,state:s.state,provider:s.provider,access:s.access,output:s.output}))};
}
function assertHistory(s,runs){for(const saved of runs){
  const t=s.threads.find(t=>t.id===saved.threadId),r=t?.runs.find(r=>r.id===saved.runId);assert.ok(r);
  assert.deepEqual(plain(runDetails(t,r)),plain(saved));
}}

async function renderer(){
  const {app,BrowserWindow,nativeTheme,dialog}=require('electron');
  const f=files(process.env.EXT14_TRIAL,process.env.EXT14_PHASE),original=f.index==='original';
  const bundle=fs.realpathSync(process.env.EXT14_BUNDLE);
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'),f.profile);assert.equal(process.env.AGENTDECK_DATA_DIR,f.profile);
  const report=original?{version:'1.4.0',bundle,releaseSHA256:fingerprints(bundle),electron:process.versions.electron,
    projects:{original:f.project,clean:files(f.dir,'clean').project},checks:[],shots:[],runs:[],cleanRuns:[],compatibility:{}}:read(f.report);
  assert.deepEqual(fingerprints(bundle),report.releaseSHA256);
  let openFile='',saveFile='';
  dialog.showOpenDialog=async(_window,options)=>{
    assert.ok(options.properties.includes('openFile')&&openFile&&fs.existsSync(openFile),'Unexpected open dialog');
    const file=openFile;openFile='';return {canceled:false,filePaths:[file]};
  };
  dialog.showSaveDialog=async()=>{assert.ok([f.exported,f.authored].includes(saveFile));const output=saveFile;saveFile='';return {canceled:false,filePath:output};};
  app.on('browser-window-created',(_event,w)=>{w.show=()=>{};});nativeTheme.themeSource='light';
  require(path.join(bundle,'desktop/main.cjs'));
  function note(s){report.checks.push(s);console.log('PASS '+s);}
  let dom;
  try{
    await app.whenReady();const win=await wait('发行窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
    win.webContents.setBackgroundThrottling(false);win.webContents.debugger.attach('1.3');await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
    const {visible,click,input,option,options,text,snapshot}=ui(dom);
    await wait('新配置就绪',()=>visible('new-thread'));
    const initial=await snapshot();assert.equal(initial.threads.length,0);assert.equal(initial.packs.length,0);assert.equal(initial.project,f.project);
    assert.equal(initial.tools.filter(tool=>[A,B].includes(tool.id)).length,0);assert.equal(win.isVisible(),false);
    const originalFile=digest(path.join(f.project,'书目.txt'));
    const shot=async(name,target)=>{
      if(target)await dom(id=>document.querySelector('[data-testid="'+id+'"]')?.scrollIntoView({block:'center'}),target);
      await dom(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
      const img=await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true}),data=img.toPNG();assert.ok(data.length>6500);
      fs.writeFileSync(path.join(f.stage,name),data);report.shots.push({name,sha256:hash(data),...img.getSize()});
    };
    const packs=async()=>{await click('nav-plugins');await click('packs-tab');};
    const getPack=async(id=pack)=>(await snapshot()).packs.find(x=>x.id===id);
    const card=async(id=pack)=>{await packs();await click('pack-item-'+id);};
    const prepare=async(file)=>{await packs();openFile=file;await click('pack-import');await wait('扩展文件预览',()=>visible('pack-preview'));};
    const closePreview=async()=>{await dom(()=>{const box=document.querySelector('[data-testid="pack-preview"]');const b=box.querySelector('button[aria-label="关闭"]')||Array.from(box.querySelectorAll('button')).find(el=>['取消','关闭'].includes(el.textContent.trim()));if(!b)throw Error('没有关闭预览入口');b.click();});
      await wait('关闭文件预览',async()=>!await visible('pack-preview'));};
    const install=async(file,id,version)=>{await prepare(file);await click('pack-install');return wait('安装 '+id+' '+version,async()=>{const p=await getPack(id);return p?.version===version&&p;});};
    const blocked=async(file,reason)=>{
      await prepare(file);const issues=await text('pack-preview-issues');assert.ok(issues.includes(reason),issues);
      assert.ok(await dom(()=>{const button=document.querySelector('[data-testid="pack-install"]');return !button||button.disabled;}));
      return issues;
    };
    const importCLI=async(id)=>{
      await click('nav-tools');openFile=f.def(id);await click('import-provider');await wait('适配器清单预览',()=>visible('provider-preview'));
      await click('install-provider');await wait('真实 CLI 握手 '+id,async()=>(await snapshot()).tools.some(t=>t.id===id&&t.available));
    };
    const assign=async()=>{
      await click('nav-roles');await click('edit-role-reviewer');await option('role-provider',A);await option('role-model',models[A]);await option('role-effort','low');
      await click('save-role');await wait('角色绑定到已实测的 CLI',async()=>(await snapshot()).roles.some(r=>r.id==='reviewer'&&r.provider===A&&r.model===models[A]&&r.effort==='low'));
    };
    const compat=async(id,state)=>wait(id+' 兼容性 '+state,async()=>{const r=(await snapshot()).compatibility[id];return r?.state===state&&r;},35000);
    const chooseTest=async id=>{
      await click('nav-tools');await option('compatibility-model-'+id,models[id]);await option('compatibility-effort-'+id,'high');
    };
    const execute=async(kind,v,fromPack=false)=>{
      const logStart=ledger(f.dir).filter(c=>c.event==='task').length,baseline=new Set((await snapshot()).threads.flatMap(t=>t.runs.map(r=>r.id)));
      if(kind==='plugin'){
        await click('new-thread');
        if(fromPack){await card();await click('pack-open-plugin-'+plugin);}else {await click('nav-plugins');await click('plugins-tab');await click('plugin-select-'+plugin);}
        await wait('插件的扩展包来源',()=>visible('plugin-pack-origin'));await click('plugin-command-audit');await click('plugin-compose');await click('send');
      }else {
        if(fromPack){await card();await click('pack-open-workflow-'+workflow);}else{await click('nav-workflows');await click('workflow-item-'+workflow);}
        await wait('流程的扩展包来源',()=>visible('workflow-pack-origin'));await click('workflow-run');
      }
      const result=await wait('从 '+kind+' 正常入口完成 v'+v,async()=>{
        for(const t of (await snapshot()).threads){const r=t.runs.find(r=>!baseline.has(r.id));if(!r)continue;
          if(['failed','interrupted'].includes(r.state))throw Error(r.error||JSON.stringify(r.steps.map(s=>s.error)));
          if(r.state==='completed')return runDetails(t,r);}
      });
      const marker='KIT-'+(kind==='plugin'?'PLUGIN':'FLOW')+'-V'+v;const version=v+'.0.0';
      assert.equal(result.project,f.project);assert.equal(result.steps.length,1);assert.equal(result.steps[0].access,'read');
      assert.equal(result.steps[0].provider,A);assert.ok(result.steps[0].output.includes(marker),result.steps[0].output);
      const src=kind==='plugin'?result.source.commands.find(c=>c.pluginId===plugin):result.source;
      assert.equal(src.packId,pack);assert.equal(src.packVersion,version);if(kind==='workflow'){
        assert.equal(result.workflow.packVersion,version);assert.equal(result.source.id,workflow);assert.equal(result.steps[0].kind,'review');
      }
      const calls=ledger(f.dir).filter(x=>x.event==='task').slice(logStart);
      assert.equal(calls.length,1);assert.equal(calls[0].project,f.project);assert.equal(calls[0].marker,marker);
      assert.ok(calls[0].receipt.includes(fs.readFileSync(path.join(f.project,'书目.txt'),'utf8').trim()));
      (original?report.runs:report.cleanRuns).push(plain(result));return result;
    };
    if(original){
      const why=await blocked(f.v1,A);assert.ok(why.includes('shelf-base'));
      openFile=f.v1;
      const rejected=await dom(async()=>{const file=await window.agentDeck.previewPack();
        try{await window.agentDeck.installPack(file.token);return '';}catch(e){return e.message;}});
      assert.ok(rejected.includes(A)&&rejected.includes('shelf-base'),rejected);assert.deepEqual(sqlitePacks(f.profile),[]);
      await shot('01-依赖不齐不能安装.png','pack-preview-issues');await closePreview();
      await importCLI(A);await importCLI(B);
      await chooseTest(A);assert.ok((await options('compatibility-model-'+A)).includes('book-brief'));
      fs.writeFileSync(path.join(f.dir,'hold-read'),'hold');await click('compatibility-start-'+A);
      const pending=await wait('只读挑战已交给原生 CLI',()=>ledger(f.dir).find(e=>e.id===A&&e.event==='compatibility-read'));
      await click('compatibility-cancel-'+A);report.stoppedByUser=await compat(A,'cancelled');
      await wait('取消整次体检后子进程退出',()=>!isAlive(pending.pid));fs.unlinkSync(path.join(f.dir,'hold-read'));
      await click('compatibility-start-'+A);const good=await compat(A,'passed');report.compatibility[A]=good;
      assert.deepEqual(Object.fromEntries(good.checks.map(c=>[c.id,c.state])),{catalog:'passed',permissions:'passed',read:'passed',cancel:'passed'});
      const ran=ledger(f.dir).filter(e=>e.id===A && e.event==='compatibility-cancel').at(-1);assert.ok(ran);await wait('取消挑战的原生进程已退出',()=>!isAlive(ran.pid));
      await shot('02-本机校对CLI四项通过.png','compatibility-check-'+A+'-cancel');
      await chooseTest(B);await click('compatibility-start-'+B);
      const bad=await wait('受限 CLI 有可区分的失败项',async()=>{const r=(await snapshot()).compatibility[B];return r&&['partial','failed'].includes(r.state)&&r;},30000);
      assert.equal(bad.checks.find(s=>s.id==='catalog').state,'passed');assert.equal(bad.checks.find(s=>s.id==='read').state,'failed');
      assert.notEqual(bad.checks.find(s=>s.id==='cancel').state,'passed');report.compatibility[B]=bad;
      assert.ok((await text('compatibility-check-'+B+'-read')).match(/失败|改动|变化|更改|未通过/));
      await shot('03-受限CLI实际改动与未验证项.png','compatibility-check-'+B+'-read');
      for(const call of ledger(f.dir).filter(l=>l.event==='compatibility-read' || l.event==='compatibility-cancel')){
        assert.notEqual(call.project,f.project);await wait('体检后临时目录清理',()=>!fs.existsSync(call.project));
      }
      assert.equal(digest(path.join(f.project,'书目.txt')),originalFile);
      note('两个独立原生 CLI 通过 UI 安装并选择模型；真实取消停止子进程，四项健康报告与违反只读约定的失败报告分别可见');
      await assign();await blocked(f.v1,'shelf-base');await closePreview();
      await install(f.base,'shelf-base','1.0.0');const installed=await install(f.v1,pack,'1.0.0');assert.deepEqual(installed.issues,[]);
      await execute('plugin',1,true);await execute('workflow',1,true);
      await card();await click('pack-pin');await wait('固定 v1',async()=>(await getPack()).pinned);
      const locked=await blocked(f.v2,'锁');await shot('04-锁定阻止升级.png','pack-preview-issues');await closePreview();
      assert.equal(sqlitePacks(f.profile).find(p=>p.manifest.id===pack).manifest.version,'1.0.0');report.blocked={dependencies:why,installationError:rejected,pinned:locked};
      await card();await click('pack-pin');await wait('解锁以升级',async()=>!(await getPack()).pinned);
      await install(f.v2,pack,'2.0.0');assert.ok((await getPack()).versions.includes('1.0.0'));
      await execute('plugin',2);await execute('workflow',2);assertHistory(await snapshot(),report.runs);
      await card();await click('pack-pin');await wait('固定 v2 也阻止回退',async()=>(await getPack()).pinned &&
        await dom(()=>document.querySelector('[data-testid="pack-rollback"]')?.disabled));
      await click('pack-pin');await wait('解锁历史版本',async()=>!(await getPack()).pinned);
      await option('pack-rollback-version','1.0.0');await click('pack-rollback');await click('pack-confirm-rollback');
      await wait('回退版本实际生效',async()=>(await getPack()).version==='1.0.0');await shot('05-回退后保留两个版本.png','pack-item-'+pack);
      await execute('plugin',1);await execute('workflow',1);assertHistory(await snapshot(),report.runs);
      note('缺依赖时实际 SQLite 没有安装记录；固定 v1 阻止更新，解锁升级和回退后两个入口分别真实运行对应内容，旧任务保留来源版本');
      await card();saveFile=f.exported;await click('pack-export-installed');await wait('实际导出 JSON',()=>fs.existsSync(f.exported));
      const exported=read(f.exported),{normalizePack}=require(path.join(bundle,'desktop/core/extension-packs.cjs'));
      assert.deepEqual(exported,normalizePack(read(f.v1)));assert.ok(!fs.readFileSync(f.exported,'utf8').includes(f.dir));
      report.export={name:path.basename(f.exported),sha256:digest(f.exported),requires:exported.requires};
      const originalRun=report.runs[0];await click('thread-'+originalRun.threadId);await click('workflow-capture-'+originalRun.runId);
      await input('workflow-name','夜盘交接的个人流程');await click('workflow-save');
      const local=await wait('从普通插件任务保存本机流程',async()=>(await snapshot()).workflows.find(w=>w.source?.runId===originalRun.runId));
      await packs();await click('pack-export');await input('pack-name','书店交接');await input('pack-id','portable-review');
      await click('pack-plugin-workspace-review');await click('pack-workflow-'+local.id);await click('pack-require-provider-'+A);
      await click('pack-require-pack-shelf-base');await shot('07-选择插件和个人流程导出.png','pack-workflow-'+local.id);
      saveFile=f.authored;await click('pack-export-save');await wait('组合导出真实写盘',()=>fs.existsSync(f.authored));
      const authored=read(f.authored);assert.equal(authored.id,'portable-review');assert.equal(authored.plugins[0].id,'workspace-review');
      assert.equal(authored.workflows[0].id,local.id);assert.deepEqual(authored.requires.providers,[A]);assert.deepEqual(authored.requires.packs,[{id:'shelf-base',version:'1.0.0'}]);
      assert.ok(!fs.readFileSync(f.authored,'utf8').includes(originalRun.runId));
      report.authored={name:path.basename(f.authored),sha256:digest(f.authored),localWorkflow:local.id};
      report.finalPack=await getPack();report.primaryCalls=ledger(f.dir);
    }else{
      assert.equal(digest(f.exported),report.export.sha256);
      await blocked(f.exported,A);assert.deepEqual(sqlitePacks(f.profile),[]);await closePreview();
      await importCLI(A);await assign();await install(f.base,'shelf-base','1.0.0');await install(f.exported,pack,'1.0.0');
      await execute('plugin',1,true);await execute('workflow',1,true);await shot('06-全新配置运行导出的流程.png','source-workflow');
      assert.deepEqual((await getPack()).versions,[]);assert.equal(digest(path.join(f.project,'书目.txt')),originalFile);
      assert.equal(digest(f.authored),report.authored.sha256);
      await install(f.authored,'portable-review','1.0.0');const flow='portable-review.'+report.authored.localWorkflow;
      await click('nav-workflows');await click('workflow-item-'+flow);await click('workflow-run');
      const localRun=await wait('另一个配置实际执行自己组合导出的流程',async()=>{
        for(const t of (await snapshot()).threads){const r=t.runs.find(r=>r.workflow?.id===flow);if(!r)continue;
          if(r.state==='failed')throw Error(r.error);if(r.state==='completed')return runDetails(t,r);}
      });
      assert.ok(localRun.steps[0].output.includes('KIT-PLUGIN-V1')&&localRun.steps[0].output.includes('南山库藏'));
      assert.equal(localRun.source.packVersion,'1.0.0');report.cleanRuns.push(plain(localRun));
      note('真实导出文件在另一个空配置中重新检查依赖、安装并执行插件和流程，读取的是新项目的书目');
    }
    save(f.report,report);app.quit();
  }catch(e){console.error(e);console.error('Recent fixture events',JSON.stringify(ledger(f.dir).slice(-12)));
    if(dom)try{console.error(await dom(()=>document.querySelector('main')?.innerText.slice(-3300)));}catch{}app.exit(1);}
}

async function launch(){
  if(!process.argv[2]||!process.argv[3])throw Error('Provide packaged resources/app and evidence folder');
  const bundle=fs.realpathSync(process.argv[2]),output=path.resolve(process.argv[3]);assert.equal(read(path.join(bundle,'package.json')).version,'1.4.0');
  const tmp=fs.realpathSync(os.tmpdir()),trial=path.join(tmp,'agentdeck-ext-14-'+randomUUID().replaceAll('-',''));fs.mkdirSync(trial);
  const f=files(trial),env={...process.env,EXT14_TRIAL:trial,EXT14_BUNDLE:bundle,AGENTDECK_SAMPLE_ROOT:path.join(trial,'unused-sample'),ELECTRON_DISABLE_SECURITY_WARNINGS:'true'};
  try{
    seed(trial,bundle);
    for(const index of ['original','clean']){
      const {profile}=files(trial,index);
      const child=spawnSync(require('electron'),[__filename,'--user-data-dir='+profile],{env:{...env,AGENTDECK_DATA_DIR:profile,EXT14_PHASE:index},
        stdio:'inherit',windowsHide:true,timeout:220000});
      assert.equal(child.status,0,index+' 阶段 '+(child.error||child.signal||child.status));
    }
    const report=read(f.report),before=ledger(trial).filter(x=>x.event!=='describe');
    assert.equal(report.cleanRuns.length,3);assert.equal(report.runs.length,6);assert.equal(before.filter(c=>c.event==='task').length,9);
    report.restart=await nativeRestart({bundle,profile:f.profile,project:f.project,env,wait,check:async(dom,exe,page)=>{
      const {snapshot,click,visible,text}=ui(dom),state=await snapshot();
      assertHistory(state,report.runs);assert.equal(state.threads.reduce((total,t)=>total+t.runs.length,0),6);
      assert.deepEqual(plain(state.packs.find(p=>p.id===pack)),report.finalPack);
      for(const id of [A,B])assert.deepEqual(plain(state.compatibility[id]),report.compatibility[id]);
      const historical=report.runs.find(r=>r.workflow?.packVersion==='2.0.0');
      await click('thread-'+historical.threadId);await wait('旧任务仍显示 v2',async()=>(await text('source-pack')).includes('v2.0.0'));
      const historyLabel=await text('source-pack');await click('source-pack');
      await wait('发行 EXE 的已安装版本',()=>visible('pack-export-installed'));
      assert.ok((await text('pack-item-'+pack)).includes('1.0.0'));
      await click('nav-tools');const checks={};for(const id of [A,B]){
        await wait('已持久化的 CLI 体检',()=>visible('compatibility-check-'+id+'-read'));
        checks[id]=await dom(id=>document.querySelector('[data-testid="compatibility-check-'+id+'-read"]').getAttribute('data-state'),id);
        assert.equal(checks[id],id===A?'passed':'failed');
      }
      assert.deepEqual(ledger(trial).filter(x=>x.event!=='describe'),before);
      return {exe,exeSHA256:digest(exe),page,at:new Date().toISOString(),newTasksOrChecks:0,historicalRuns:report.runs.length,historyLabel,currentVersion:report.finalPack.version,checks};
    }});
    assert.deepEqual(fingerprints(bundle),report.releaseSHA256);
    report.checks.push('真实发行 AgentDeck.exe 隐藏冷启动，保留体检结果、已回退版本和六条旧任务，零新增任务或兼容性请求');
    console.log('PASS '+report.checks.at(-1));save(f.report,report);
    fs.mkdirSync(output,{recursive:true});
    for(const item of [fileName,report.export.name,report.authored.name,...report.shots.map(s=>s.name)]){
      assert.equal(path.basename(item),item);fs.copyFileSync(path.join(f.stage,item),path.join(output,item));
    }
    console.log('Evidence: '+path.join(output,fileName));
  }finally{
    const resolved=fs.realpathSync(trial);
    if(path.dirname(resolved)===tmp&&nameRule.test(path.basename(resolved)))fs.rmSync(resolved,{recursive:true,force:true,maxRetries:6,retryDelay:210});
  }
}
if(process.versions.electron)renderer().catch(e=>{console.error(e);require('electron').app.exit(1);});
else launch().catch(e=>{console.error(e);process.exitCode=1;});
