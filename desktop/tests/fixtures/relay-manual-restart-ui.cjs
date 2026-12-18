'use strict';

require('./windows-ui-display.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {emptyBaseline}=require('./relay-transfer-ui.cjs');

const draft='手动移交的第一版',finished='接收端已写入第二版';
const request='@开发工程师 请修改 work.txt，写入第一版，禁止二次委派。';
const instruction='请继续修改 work.txt，写入第二版。完成后仅回复结果。';
const resume='@开发工程师 请新建 resumed.txt，写入已恢复，禁止二次委派。';
const stages=[
  // name, profile, expected process exit, writes in this process, durable task count, persisted phase
  ['address','b',0,0,0,null],
  ['freeze','a',73,1,1,'outbound'],
  ['reopen-a','a',0,0,1,'outbound'],
  ['return','b',74,1,1,'returned'],
  ['reopen-b','b',0,0,1,'returned'],
  ['restore','a',0,1,2,'restored'],
];
const packetHash=data=>createHash('sha256').update(data).digest('hex');
const noAlias=file=>{
  const stat=fs.lstatSync(file);
  assert.ok(!stat.isSymbolicLink() && !path.relative(file,fs.realpathSync.native(file)));
  if(!stat.isDirectory()) assert.ok(stat.isFile() && stat.nlink===1);
  return stat;
};
function layout(root,side) {
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert.match(path.basename(root),/^agentdeck-dispatch-access-[a-f\d]{32}$/);
  noAlias(root);
  const folder=path.join(root,'manual-restart');
  const profile=path.join(folder,side+'-profile'),project=path.join(folder,side+'-project');
  return {folder,profile,project,home:path.join(folder,side+'-home'),db:path.join(profile,'workspace.sqlite'),
    desktop:path.join(process.env.AGENTDECK_SMOKE_APP,'desktop')};
}
function readText(file) {
  assert.ok(noAlias(file).size<1024*1024);
  return fs.readFileSync(file,'utf8');
}
function checkPacket(file) {
  const bytes=readText(file);
  assert.equal(JSON.parse(bytes).header.format,'AgentDeck/1');
  assert.ok(!['work.txt',request,instruction,draft,finished].some(value=>bytes.includes(value)));
  return packetHash(bytes);
}

async function runManualRestart(root) {
  assert.ok(process.platform==='win32' && process.versions.electron && process.type==='browser');
  assert.equal(process.env.AGENTDECK_DATA_DIR,path.join(root,'profile'));
  assert.equal(require('electron').app.getPath('userData'),fs.realpathSync.native(path.join(root,'profile')));
  const began=performance.now();
  const {folder,desktop}=layout(root,'a');
  fs.mkdirSync(folder);
  const {Store}=require(path.join(desktop,'core/store.cjs'));
  const bases=new Set();
  for(const side of ['a','b']) {
    const {profile,project,home,db}=layout(root,side);
    for(const dir of [profile,project,home]) fs.mkdirSync(dir);
    bases.add(emptyBaseline(project));
    const store=new Store(db);
    try {store.set('project',project);assert.equal(store.threads.size,0);}
    finally {store.close();}
  }
  assert.equal(bases.size,1);
  const reports=[];
  // Electron may dispose SQLite connections even on app.exit(). Start a
  // read-only snapshot before the write so that no final checkpoint can
  // discard the transaction before the next real workbench reads its WAL.
  let reader;
  try {
  for(const [stage,side,exit,calls,count,phase] of stages) {
    const {profile,project,home,db}=layout(root,side);
    for(const file of [profile,project,home,db]) noAlias(file);
    const env={...process.env,AGENTDECK_DATA_DIR:profile,AGENTDECK_RELAY_TRIAL:'1',
      AGENTDECK_SAMPLE_ROOT:path.join(home,'samples'),CODEX_HOME:path.join(home,'unused-codex')};
    if(env.AGENTDECK_TEST_PROJECT_HANDOFF==='1') delete env.AGENTDECK_RELAY_TRIAL;
    if(exit) {
      assert.ok(!reader);
      reader=new DatabaseSync(db,{readOnly:true});
      reader.exec('BEGIN');
      assert.equal(reader.prepare('SELECT count(*) AS n FROM task_relay').get().n,0);
      assert.equal(reader.prepare('SELECT count(*) AS n FROM threads').get().n,0);
    }
    // Do not open the database from the parent after an abrupt exit. The
    // next Electron main process must see the original SQLite recovery files.
    const result=await new Promise(resolve=>execFile(process.execPath,[__filename,'--user-data-dir='+profile,
      '--manual-relay-stage='+stage],{env,windowsHide:true},(error,_stdout,stderr)=>resolve({error,stderr})));
    if((result.error?.code ?? 0)!==exit || result.error?.signal) {
      console.error('手动交接未通过',stage,result.stderr.trim());
      throw result.error || new Error('未观察到约定的异常退出码。');
    }
    const report=JSON.parse(readText(path.join(folder,stage+'.json')));
    assert.equal(report.stage,stage);
    assert.equal(report.calls,calls);
    assert.equal(report.count,count);
    assert.equal(report.phase,phase);
    assert.ok(report.pid>0 && report.pid!==process.pid && report.renderer>0);
    assert.equal(report.base,[...bases][0]);
    if(exit) {
      assert.equal(fs.existsSync(path.join(folder,stage+'-graceful')),false);
      assert.ok(noAlias(db+'-wal').size>0);
    } else if(stage.startsWith('reopen-')) {
      assert.equal(reader.prepare('SELECT count(*) AS n FROM task_relay').get().n,0);
      reader.exec('ROLLBACK');
      assert.equal(reader.prepare('SELECT phase FROM task_relay').get().phase,phase);
      reader.close();
      reader=null;
    }
    reports.push(report);
    console.log('手动交接',stage,'退出码',exit,'调用',calls,'任务',count,'SQLite 完整');
  }
  } finally {reader?.close();}
  const [,freeze,reopenA,returned,reopenB,restore]=reports;
  assert.notEqual(freeze.pid,reopenA.pid);
  assert.notEqual(returned.pid,reopenB.pid);
  assert.ok(freeze.id && reports.slice(1).every(row=>row.id===freeze.id && row.origin===freeze.origin));
  assert.ok(returned.continuation && returned.continuation===reopenB.continuation && returned.continuation===restore.continuation);
  for(const [name,before,after] of [['offer',freeze,reopenA],['return',returned,reopenB]]) {
    const file=path.join(folder,name+'.adrelay'),original=path.join(folder,name+'-first.adrelay');
    assert.equal(checkPacket(original),before.digest);
    assert.equal(checkPacket(file),after.digest);
    assert.ok(fs.readFileSync(original).equals(fs.readFileSync(file)),'重开后必须导出相同的密文。');
  }
  assert.notEqual(freeze.digest,returned.digest);
  for(const side of ['a','b']) assert.equal(readText(path.join(layout(root,side).project,'work.txt')),finished);
  assert.equal(readText(path.join(layout(root,'a').project,'resumed.txt')),'已恢复');
  console.log('PASS 手动加密包 · 两端异常退出后仍只读 · 两次重导出逐字节一致 · 只续做一次 · 来源核对后可写',
    Math.round(performance.now()-began)+' ms');
}

async function runChild(electron) {
  const {app,screen,BrowserWindow,session,dialog}=electron;
  const stage=app.commandLine.getSwitchValue('manual-relay-stage');
  const [,side,exit,expectedCalls,count,phase]=stages.find(row=>row[0]===stage);
  const profile=app.commandLine.getSwitchValue('user-data-dir');
  const root=path.dirname(path.dirname(profile));
  const lab=layout(root,side);
  const {folder,desktop,project,home,db}=lab;
  assert.equal(profile,lab.profile);
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  assert.equal(process.env.AGENTDECK_SAMPLE_ROOT,path.join(home,'samples'));
  const projectMode=process.env.AGENTDECK_TEST_PROJECT_HANDOFF==='1';
  if(projectMode) assert.equal(process.env.AGENTDECK_RELAY_TRIAL,undefined);
  else assert.equal(process.env.AGENTDECK_RELAY_TRIAL,'1');
  for(const file of [folder,home,project,profile,db]) noAlias(file);
  for(const suffix of ['-wal','-shm','-journal']) if(fs.existsSync(db+suffix)) noAlias(db+suffix);
  const file=path.join(project,'work.txt');
  const local=name=>path.join(folder,name);
  const write=(name,data)=>fs.writeFileSync(local(name),data,{flag:'wx',mode:0o600});
  const read=name=>readText(local(name));
  const core=name=>require(path.join(desktop,'core',name+'.cjs'));
  app.setPath('appData',home);
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  app.commandLine.appendSwitch('disable-background-networking');
  if(exit) app.on('before-quit',()=>write(stage+'-graceful','unexpected'));
  const watch=setTimeout(()=>{console.error('手动交接阶段超时',stage);app.exit(1);},18000);
  watch.unref();
  let store,calls=0,network=0;
  const forbidden=async()=>{network++;throw Error('手动验收不允许开启设备网络。');};
  Object.assign(core('device-network'),{deviceNetwork:forbidden,listDevicePeers:forbidden});
  core('providers').createProviders=storage=>{
    assert.equal(store,undefined);
    store=storage;
    return {
      findBinary:id=>id==='codex'?local('simulated.exe'):null,
      probeTools:async()=>[{id:'codex',available:true,access:['read','write'],path:'simulated'}],
      listModels:async()=>({defaultModel:'demo',models:[{id:'demo'}]}),
      async runStep(call) {
        assert.equal(++calls,expectedCalls);
        assert.equal(call.project,project);
        assert.equal(call.role.id,'developer');
        assert.equal(call.role.access,'write');
        assert.ok(!call.sessionId);
        call.beforePrompt(call.role);
        if(stage==='freeze') {
          assert.ok(call.prompt.includes(request));
          fs.writeFileSync(file,draft,{flag:'wx'});
          return {text:'来源写入完成'};
        }
        if(stage==='return') {
          assert.ok(call.prompt.includes(instruction) && call.prompt.includes('来源写入完成'));
          assert.equal(readText(file),draft);
          fs.writeFileSync(file,finished);
          return {text:'接收端续做完成'};
        }
        assert.equal(stage,'restore');
        assert.ok(call.prompt.includes(resume));
        assert.equal(readText(file),finished);
        fs.writeFileSync(path.join(project,'resumed.txt'),'已恢复',{flag:'wx'});
        return {text:'恢复写入完成'};
      },
    };
  };
  await app.whenReady();
  session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']},
    (_request,done)=>{network++;done({cancel:true});});
  require(path.join(desktop,'main.cjs'));
  const wait=async(label,read)=>{
    const until=performance.now()+8500;
    do {
      const value=await read();
      if(value) return value;
      await delay(40);
    } while(performance.now()<until);
    throw Error('手动交接未到达 '+stage+' '+label);
  };
  const win=await wait('真实窗口',()=>BrowserWindow.getAllWindows().find(view=>
    view.isVisible() && view.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  const display=screen.getDisplayMatching(win.getBounds()).id;
  if(process.env.AGENTDECK_UI_TEST_DISPLAY_ID) assert.equal(display,Number(process.env.AGENTDECK_UI_TEST_DISPLAY_ID));
  if(process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS==='1' && process.env.AGENTDECK_UI_TEST_NATIVE_FOCUS!=='1')
    assert.equal(win.isFocused(),false);
  web.setBackgroundThrottling(false);
  // No PIN or private key is used. Also mask the synthetic public receive
  // code and short fingerprint on screen, without changing form behaviour.
  await web.insertCSS(['relay-code','relay-target','relay-proof','relay-fingerprint'].map(name=>
    '[data-testid="'+name+'"]').join(',')+'{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important}');
  web.debugger.attach('1.3');
  const send=(method,options)=>web.debugger.sendCommand(method,options);
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const value=(key,property='innerText')=>dom((key,property)=>
    document.querySelector('[data-testid="'+key+'"]')?.[property],key,property);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const state=()=>dom(project=>window.agentDeck.relayStatus({project}),project);
  const body=()=>value('device-dialog');
  const until=(label,read)=>wait(label,async()=>{
    const error=await value('relay-error');
    assert.ok(!error,error);
    return read();
  });
  const press=async key=>{
    const point=await until(key,()=>dom(key=>{
      const button=document.querySelector('[data-testid="'+key+'"]');
      if(!button?.matches(':enabled')) return;
      button.scrollIntoView({block:'nearest',behavior:'instant'});
      const rect=button.getBoundingClientRect();
      const x=Math.floor(rect.x+rect.width/2),y=Math.floor(rect.y+rect.height/2);
      return button.contains(document.elementFromPoint(x,y))?{x,y}:null;
    },key));
    for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  };
  async function input(key,text) {
    await until(key,()=>value(key,'tagName'));
    await dom((key,text)=>{
      const el=document.querySelector('[data-testid="'+key+'"]');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,text);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    },key,text);
    await until(key+' 值',async()=>await value(key,'value')===text);
  }
  async function choose(name,save=false) {
    assert.ok(['offer-first.adrelay','offer.adrelay','return-first.adrelay','return.adrelay'].includes(name));
    const file=local(name);
    if(save) assert.equal(fs.existsSync(file),false);
    else checkPacket(file);
    const method=save?'showSaveDialog':'showOpenDialog',original=dialog[method];
    const id=save?(await state()).transfer.id:undefined;
    let selected=false;
    try {
      dialog[method]=async(owner,options)=>{
        assert.ok(owner===win && !selected);
        assert.deepEqual(options.filters[0].extensions,['adrelay']);
        if(save) {
          const purpose=name.startsWith('offer')?'移交包':'交还包';
          assert.equal(options.defaultPath,'AgentDeck-'+purpose+'-'+id+'.adrelay');
          assert.ok(options.title.includes(purpose));
        }
        if(!save) assert.deepEqual(options.properties,['openFile']);
        selected=true;
        return save?{canceled:false,filePath:file}:{canceled:false,filePaths:[file]};
      };
      await press(save?'relay-export-'+id:'relay-import');
      await until('手动选择文件',()=>selected);
      if(save) await until('保存完成',async()=>fs.existsSync(file) && (await body()).includes('已保存加密包'));
      else await until('导入预览',()=>value('relay-confirm','tagName'));
    } finally {dialog[method]=original;}
  }
  const denied=async()=>{
    const rejected=await dom(async text=>{
      try {await window.agentDeck.send({text});return false;}
      catch(error) {return /交接期间本项目只读/.test(error.message);}
    },resume);
    assert.ok(rejected,'未确认恢复前必须拒绝新写入。');
    assert.equal(fs.existsSync(path.join(project,'resumed.txt')),false);
  };
  async function settled(expectedPrompt) {
    return until('写入已落库',async()=>{
      const thread=(await snapshot()).threads.find(item=>item.runs.some(run=>run.prompt.includes(expectedPrompt)));
      if(!thread || thread.projectBusy) return;
      const run=thread.runs.at(-1);
      if(!run.finishedAt) return;
      assert.equal(run.state,'completed',run.error);
      return run.id;
    });
  }
  async function frozen(label,name) {
    await until(label,async()=>await value('relay-phase')===label);
    await denied();
    const proof=await value('relay-fingerprint');
    assert.ok(/^[0-9A-F]{16}$/.test(proof));
    const prior=stage.startsWith('reopen-');
    const packet=name+(prior?'':'-first')+'.adrelay';
    await choose(packet,true);
    const digest=checkPacket(local(packet));
    assert.ok(digest.slice(0,16).toUpperCase()===proof);
    if(name==='offer' && !prior) write('offer-proof',proof);
    if(prior) assert.equal(digest,checkPacket(local(name+'-first.adrelay')));
    return digest;
  }

  const initial=await wait('加载',async()=>await value('devices-button','tagName') && snapshot());
  assert.equal(initial.userDataDir,profile);
  assert.equal(initial.project,project);
  if(projectMode) {
    assert.equal(initial.features.handoff,false);
    assert.equal(initial.features.projectHandoff,true);
  } else assert.equal(initial.features.handoff,true);
  assert.equal(initial.automations.rules.length,0);
  assert.equal(initial.threads.length,count-expectedCalls);
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  let runId,digest;
  if(stage==='freeze') {
    await input('prompt',request);
    await press('send');
    runId=await settled(request);
    assert.equal(readText(file),draft);
  }
  if(stage==='restore' || stage.startsWith('reopen-')) await denied();
  await press('devices-button');
  await press('relay-open');
  await until('手动交接面板',async()=>await value('relay-refresh','disabled')===false);
  if(projectMode) {
    const locked=await state();
    if(stage==='restore' || stage.startsWith('reopen-')) {
      assert.equal(locked.recoveryOnly,true);
      assert.equal(locked.code,undefined);
      assert.deepEqual(locked.tasks,[]);
      assert.equal(locked.link,undefined);
    } else assert.deepEqual(locked,{disabled:true});
    await press('relay-open-project');
    await until('主动打开本机交接',async()=>await value('relay-close-project','disabled')===false);
  }
  const starting=await state();
  assert.equal(starting.link.session,null);
  assert.deepEqual(starting.link.inbox,[]);
  assert.deepEqual(starting.link.outbox,[]);
  if(stage==='address') {
    const publicCode=await value('relay-code','value');
    assert.ok(publicCode && publicCode===starting.code && publicCode.startsWith('AD1.'));
    write('receiver-public',publicCode);
  } else if(stage==='freeze' || stage==='reopen-a') {
    if(stage==='freeze') {
      assert.equal(starting.transfer,undefined);
      await input('relay-run',runId);
      await input('relay-target',read('receiver-public'));
      await press('relay-preview');
      await until('交接预览',()=>value('relay-confirm','tagName'));
      const preview=await body();
      assert.ok(preview.includes('来源写入完成') && preview.includes('新增 · work.txt') && preview.includes('请保存加密包'));
      assert.equal((await state()).transfer,undefined);
      await press('relay-confirm');
    } else assert.equal(starting.transfer.phase,'outbound');
    assert.equal(readText(file),draft);
    digest=await frozen('来源已冻结','offer');
  } else if(stage==='return' || stage==='reopen-b') {
    if(stage==='return') {
      assert.ok(starting.code===read('receiver-public'));
      await choose('offer.adrelay');
      assert.equal(await value('relay-confirm','disabled'),true);
      assert.equal(fs.existsSync(file),false);
      assert.ok((await body()).includes('来源写入完成'));
      await input('relay-proof',read('offer-proof'));
      await press('relay-confirm');
      await until('确认接管',async()=>await value('relay-phase')==='本机已接管');
      assert.equal(calls,0);
      assert.equal(readText(file),draft);
      await input('relay-instruction',instruction);
      await press('relay-continue');
      const id=await settled(instruction);
      assert.equal((await state()).transfer.continuation.runId,id);
      await press('relay-return');
      await until('交还预览',()=>value('relay-confirm','tagName'));
      const preview=await body();
      assert.ok(preview.includes('本机续做 · 首轮已完成') && preview.includes('接收端续做完成') && preview.includes('同一对话后续 0 轮'));
      await press('relay-confirm');
    } else assert.equal(starting.transfer.phase,'returned');
    assert.equal(readText(file),finished);
    digest=await frozen('已交还，本机只读','return');
  } else {
    assert.equal(stage,'restore');
    assert.equal(starting.transfer.phase,'outbound');
    if(projectMode) {
      await press('relay-close-project');
      await until('关闭入口，仍能导入交还包',async()=>await value('relay-open-project','disabled')===false &&
        await value('relay-import','disabled')===false);
      assert.equal((await state()).recoveryOnly,true);
      assert.match(await value('chat-relay-state','textContent'),/来源已冻结.*只读/);
    }
    await choose('return.adrelay');
    const preview=await body();
    assert.ok(preview.includes('对端续做 · 首轮已完成') && preview.includes('接收端续做完成') &&
      preview.includes('同一对话后续 0 轮') && preview.includes('来源端重新核验'));
    assert.equal(readText(file),draft);
    await denied();
    await press('relay-confirm');
    await until('恢复执行权',async()=>(await body()).includes('已恢复本机执行权'));
    assert.equal((await state()).transfer,undefined);
    if(projectMode) {
      assert.deepEqual(await state(),{disabled:true});
      const notice=await value('relay-notice');
      assert.ok(notice.includes(starting.transfer.id.slice(0,8)));
      assert.match(notice,/已完成交还.*已恢复本机执行权.*重新核验/);
      await press('relay-refresh');
      await until('一次性回执清除且入口仍保持关闭',async()=>!await value('relay-notice','tagName') &&
        !await value('chat-relay-state','tagName') && await value('relay-open-project','disabled')===false);
      assert.deepEqual(await state(),{disabled:true});
      console.log('PASS 重启后关闭入口也可核验交还包，一次性恢复回执含本轮编号，刷新和恢复写入均不重新开启交接。');
    }
    assert.equal(readText(file),finished);
    assert.equal(calls,0);
    await press('relay-close');
    await until('关闭交接面板',async()=>!await value('device-dialog','tagName'));
    await press('new-thread');
    await input('prompt',resume);
    await press('send');
    await settled(resume);
    assert.equal(readText(path.join(project,'resumed.txt')),'已恢复');
  }

  assert.equal(network,0);
  assert.equal(calls,expectedCalls);
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  const threads=store.db.prepare('SELECT body FROM threads').all().map(row=>JSON.parse(row.body));
  assert.equal(threads.length,count);
  for(const thread of threads) {
    assert.equal(thread.project,project);
    assert.equal(thread.runs.length,1);
    assert.equal(thread.runs[0].state,'completed');
    assert.equal(thread.runs[0].steps.length,1);
    assert.equal(thread.runs[0].steps[0].state,'completed');
  }
  const rows=store.db.prepare('SELECT id,phase,root,body FROM task_relay').all();
  assert.equal(rows.length,phase?1:0);
  const row=rows[0],record=row && JSON.parse(row.body);
  if(row) {
    assert.equal(row.root,project);
    assert.equal(row.phase,phase);
    assert.equal(record.phase,phase);
    assert.equal(record.id,row.id);
    if(digest) assert.equal(packetHash(record.packet),digest);
    if(side==='a') assert.equal(threads.find(thread=>thread.id===record.task.threadId).runs[0].id,record.task.runId);
    else {
      const [run]=threads[0].runs;
      assert.equal(run.source.kind,'relay');
      assert.equal(run.source.transferId,row.id);
      assert.equal(run.source.originRun,record.task.runId);
      assert.equal(run.id,record.result.runId);
    }
    if(phase==='returned' || phase==='restored') {
      assert.equal(record.result.state,'completed');
      assert.equal(record.result.reply,'接收端续做完成');
      assert.equal(record.laterRunCount,0);
    }
  }
  const base=readText(path.join(project,'.git','HEAD')).trim();
  if(record) assert.equal(record.base,base);
  write(stage+'.json',JSON.stringify({stage,phase,base,count:threads.length,calls,pid:process.pid,renderer:web.getOSProcessId(),
    id:record?.id,origin:record?.task.runId,continuation:record?.result?.runId,digest}));
  // Deliberately skip before-quit and Store.close in two dedicated children.
  // Never terminate a process belonging to the user or another test.
  if(exit) app.exit(exit);
  else app.quit();
}

if(process.versions.electron && process.type==='browser') {
  const electron=require('electron');
  if(electron.app.commandLine.hasSwitch('manual-relay-stage')) runChild(electron).catch(error=>{
    console.error('手动交接子进程',error);
    electron.app.exit(1);
  });
}
module.exports={runManualRestart};
