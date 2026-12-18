'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFile,execFileSync}=require('node:child_process');
const {promisify}=require('node:util');
const {setTimeout:delay}=require('node:timers/promises');

// Only the two short manual inputs (PIN and out-of-band fingerprint) use the
// fixture folder. All packets and receipts travel over the production TCP link.
async function runPair(root) {
  const folder=path.join(root,'relay-ui');
  fs.mkdirSync(folder);
  const results=await Promise.allSettled(['target','origin'].map(async side=>{
    const profile=path.join(folder,side+'-profile');
    // Electron may create Chromium metadata before the entry module is loaded.
    assert.equal(fs.existsSync(profile),false);
    const env={...process.env,AGENTDECK_DATA_DIR:profile,AGENTDECK_RELAY_TRIAL:'1',AGENTDECK_SAMPLE_ROOT:path.join(folder,side+'-samples')};
    if(env.AGENTDECK_TEST_PROJECT_HANDOFF==='1') delete env.AGENTDECK_RELAY_TRIAL;
    const child=await promisify(execFile)(process.execPath,[__filename,'--user-data-dir='+profile,'--handoff-side='+side],{
      env,
      timeout:52000,windowsHide:true,
    });
    console.log(child.stdout.trim());
    assert.ok(child.stdout.includes('PASS relay '+side));
  }));
  for(const result of results) if(result.status==='rejected') {
    console.error(result.reason.stdout,result.reason.stderr);
    throw result.reason;
  }
  assert.deepEqual(fs.readdirSync(folder).filter(file=>fs.statSync(path.join(folder,file)).isFile()).sort(),
    ['fingerprint','pin','restored']);
  console.log('PASS 两个隔离 Electron 窗口通过回环 TCP 自动收发，暂停、接管、续做、交还，未使用交接文件。');
}

function createProject(project) {
  fs.mkdirSync(project);
  emptyBaseline(project);
}

function emptyBaseline(project) {
  assert.equal(fs.existsSync(path.join(project,'.git')),false);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:''});
  const git=(args,input)=>execFileSync('git',['-C',project,...args],{env,input,windowsHide:true,encoding:'utf8'}).trim();
  git(['init','-q','--template=']);
  const tree=git(['hash-object','-t','tree','-w','--stdin'],'');
  const who='Window <fixture@example.invalid> 1700000000 +0000\n';
  const head=git(['hash-object','-t','commit','-w','--stdin'],'tree '+tree+'\nauthor '+who+'committer '+who+'\nUI\n');
  fs.writeFileSync(path.join(project,'.git','HEAD'),head+'\n');
  return head;
}

async function verify() {
  const {app,BrowserWindow}=require('electron');
  const side=app.commandLine.getSwitchValue('handoff-side');
  const profile=app.commandLine.getSwitchValue('user-data-dir');
  const folder=path.dirname(profile),root=path.dirname(folder);
  assert.ok(['origin','target'].includes(side));
  assert.equal(path.basename(folder),'relay-ui');
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert.match(path.basename(root),/^agentdeck-dispatch-access-[a-f\d]{32}$/);
  assert.equal(profile,path.join(folder,side+'-profile'));
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  if(fs.existsSync(profile)) {
    assert.ok(fs.lstatSync(profile).isDirectory() && !fs.lstatSync(profile).isSymbolicLink());
    assert.equal(fs.realpathSync.native(profile),path.join(fs.realpathSync.native(folder),side+'-profile'));
  }
  for(const file of ['workspace.sqlite','workspace.sqlite-wal','workspace.sqlite-shm'])
    assert.equal(fs.existsSync(path.join(profile,file)),false);
  for(const dir of [folder,root]) assert.ok(!fs.lstatSync(dir).isSymbolicLink());
  const desktop=path.join(process.env.AGENTDECK_SMOKE_APP,'desktop');
  const project=path.join(fs.realpathSync.native(folder),side+'-project');
  const file=path.join(project,'work.txt');
  const core=name=>require(path.join(desktop,'core',name+'.cjs'));
  const target=side==='target';
  createProject(project);
  const seed=new (core('store').Store)(path.join(profile,'workspace.sqlite'));
  seed.set('project',project);
  const child=path.join(project,'History');
  if(target) {
    fs.mkdirSync(child);
    seed.save({id:'archive-child',title:'旧版项目子目录',project:child,createdAt:1,updatedAt:2,runs:[
      {id:'archive-run',state:'completed',prompt:'子目录历史任务',createdAt:1,finishedAt:2,
        steps:[{id:'archive-step',kind:'work',roleId:'developer',access:'read',state:'completed',text:'已完成'}]},
    ]});
    assert.equal(seed.settings.has('selectedProjectsV1'),false);
  }
  seed.close();
  const peer=target?'SOURCE':'TARGET';
  const network=core('device-network');
  let phonesOnly=true;
  const phones=[{id:'mobile1',name:'隔离对端',os:'iOS'},{id:'mobile2',name:'隔离对端',os:'android'}];
  network.listDevicePeers=async()=>phonesOnly?phones:[...phones,{id:peer,name:'隔离对端',os:'windows'}];
  network.deviceNetwork=async({peerId},scope)=>{
    assert.equal(peerId,peer);
    assert.equal(scope?.windowsOnly,true);
    return {peerId,localAddress:'127.0.0.1',remoteAddress:'127.0.0.1',verify:async()=>true};
  };
  let calls=0,finished=false;
  const providers=core('providers'),original=providers.createProviders;
  providers.createProviders=(...args)=>({...original(...args),
    findBinary:()=>path.join(folder,'mock.exe'),
    readCodexRateLimits:async()=>({status:'unknown'}),
    probeTools:async()=>[{id:'codex',available:true,access:['read','write'],path:path.join(folder,'mock.exe')}],
    listModels:async()=>({defaultModel:'demo',models:[{id:'demo'}]}),
    runStep:async({project:cwd,role,sessionId,signal,beforePrompt,onUpdate,prompt})=>{
      assert.equal(cwd,project);
      assert.equal(++calls,1);
      assert.equal(role.access,'write');
      assert.equal(role.id,'developer');
      assert.ok(!sessionId);
      beforePrompt?.(role);
      if(target) {
        assert.match(prompt,/本机指令/);
        assert.equal(fs.readFileSync(file,'utf8'),'draft');
        fs.writeFileSync(file,'result');
        finished=true;
        return {text:'完成续做'};
      }
      fs.writeFileSync(file,'draft');
      onUpdate({text:'首轮部分输出'});
      if(!signal.aborted) await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      await delay(80);
      finished=true;
      return {text:'不得展示的迟到回复'};
    },
  });
  require(path.join(desktop,'main.cjs'));
  await app.whenReady();
  const wait=async(label,read)=>{
    const end=Date.now()+16000;
    while(Date.now()<end) {
      const value=await read();
      if(value) return value;
      await delay(50);
    }
    throw new Error('直传窗口超时 '+side+' '+label);
  };
  const win=await wait('工作台',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  web.debugger.attach('1.3');
  const send=(method,payload)=>web.debugger.sendCommand(method,payload);
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const value=(test,key='innerText')=>dom((test,key)=>document.querySelector('[data-testid="'+test+'"]')?.[key],test,key);
  const until=(label,read)=>wait(label,async()=>{
    const error=await value('relay-error');
    assert.ok(!error,error);
    return read();
  });
  const press=async name=>{
    const point=await until(name,()=>dom(key=>{
      const button=document.querySelector('[data-testid="'+key+'"]');
      if(!button?.matches(':enabled')) return;
      button.scrollIntoView({block:'nearest',behavior:'instant'});
      const rect=button.getBoundingClientRect();
      const x=Math.floor(rect.x+rect.width/2),y=Math.floor(rect.y+rect.height/2);
      return button.contains(document.elementFromPoint(x,y))?{x,y}:null;
    },name));
    for(const type of ['mousePressed','mouseReleased']) await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  };
  async function input(name,text) {
    await until(name,()=>value(name,'tagName'));
    await dom((name,text)=>{
      const el=document.querySelector('[data-testid="'+name+'"]');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,text);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    },name,text);
    await until(name+' value',async()=>await value(name,'value')===text);
  }
  const state=()=>dom(project=>window.agentDeck.relayStatus({project}),project);
  async function expectOwner(label) {
    await until('对话和侧栏显示 '+label,()=>dom((project,label)=>{
      const group=Array.from(document.querySelectorAll('[data-testid="project-group"]')).find(row=>row.dataset.project===project);
      const tag=group?.querySelector('[data-testid="project-relay-state"]');
      const notice=document.querySelector('[data-testid="chat-relay-state"]');
      return !!group && (label?tag?.textContent===label && notice?.textContent.includes(label):!notice && !tag);
    },project,label));
  }
  const mark=(name,value)=>fs.writeFileSync(path.join(folder,name),value,{flag:'wx'});
  const message=name=>until(name,()=>fs.existsSync(path.join(folder,name)) && fs.readFileSync(path.join(folder,name),'utf8'));
  const deny=async()=>assert.rejects(dom(async()=>{try {await window.agentDeck.send({text:'请修改工作区。'});return '';}
    catch(e) {return String(e.message);}}).then(result=>{if(result) throw new Error(result);}),/交接期间本项目只读/);
  if(!target) {
    await input('prompt','@开发工程师 请修改 work.txt，将第一版写入文件。禁止二次委派。');
    await press('send');
    await until('本机写入',()=>fs.existsSync(file));
  } else {
    // Startup first restores the archived child. Its toolbar can move while
    // the history loads. Verify the starting project before sending the click.
    await until('已打开历史子目录',async()=>await value('select-project','title')===child);
    await press('new-thread');
    await until('回到接管项目',async()=>await value('select-project','title')===project);
  }
  await press('devices-button');
  await press('relay-open');
  if(process.env.AGENTDECK_TEST_PROJECT_HANDOFF==='1') {
    assert.equal(process.env.AGENTDECK_RELAY_TRIAL,undefined);
    const flags=await dom(async()=> (await window.agentDeck.snapshot()).features);
    assert.equal(flags.handoff,false);
    assert.equal(flags.projectHandoff,true);
    assert.deepEqual(await state(),{disabled:true});
    await press('relay-open-project');
    await until('本次用户主动进入',()=>value('relay-discover','tagName'));
    assert.equal((await state()).link.session,null);
    console.log('PASS 标准模式真实工作台 '+side+' 主动进入当前项目交接，未启用试验变量。');
  }
  await press('relay-discover');
  await until('仅手机在线提示',async()=>(await value('relay-link'))?.includes('未找到在线的 Windows 电脑'));
  for(const key of ['relay-peer','relay-listen','relay-connect']) assert.equal(await value(key,'tagName'),undefined);
  assert.ok(!(await state()).link.session);
  phonesOnly=false;
  await press('relay-discover');
  await input('relay-peer',peer);
  assert.deepEqual(await dom(()=>Array.from(document.querySelector('[data-testid="relay-peer"]').options,o=>o.value)),['',peer]);
  console.log('PASS 同名 Windows、iOS 和 Android 设备只有 Windows 可选，只有手机时没有电脑配对入口。');
  if(target) {
    await press('relay-listen');
    await until('正在等待来源电脑',()=>value('relay-pin','value'));
    const previous=await state();
    await assert.rejects(dom(dir=>window.agentDeck.switchProject(dir),folder),/不在工作台列表/);
    const unchanged=await state();
    assert.ok(previous.link.session && unchanged.link.session);
    assert.equal(unchanged.link.session.state,previous.link.session.state);
    assert.equal((await dom(()=>window.agentDeck.snapshot())).project,project);
    console.log('PASS 未登记目录切换失败，原项目和等待接收的连接保持不变。');
    mark('pin',await until('等待配对码',()=>value('relay-pin','value')));
    const id=await until('接收密文',async()=>(await state()).link.inbox[0]?.id);
    assert.equal(calls,0);
    assert.equal(fs.existsSync(file),false);
    const conflict='本机未提交内容';
    fs.writeFileSync(file,conflict,{flag:'wx'});
    await press('relay-receive-'+id);
    await until('冲突预览',()=>value('relay-proof','tagName'));
    const blocked=await value('device-dialog');
    assert.match(blocked,/工作区与冻结基线冲突/);
    assert.match(blocked,/交接包中的文件 · 1 项[\s\S]*本次预览未写入文件[\s\S]*重新预览原包/);
    assert.doesNotMatch(blocked,/即将写入本机/);
    const list=await value('relay-review-files');
    assert.match(list,/新增 · work\.txt · 5 B/);
    assert.ok(list.includes(require('node:crypto').createHash('sha256').update('draft').digest('hex')));
    assert.ok(!list.includes(conflict));
    await input('relay-proof',await message('fingerprint'));
    assert.equal(await value('relay-confirm','disabled'),true);
    assert.equal(await value('relay-decline','disabled'),false);
    await press('relay-cancel');
    await until('冲突后保留原包',()=>value('relay-receive-'+id,'tagName'));
    assert.equal((await state()).transfer,undefined);
    assert.equal(calls,0);
    assert.equal(fs.readFileSync(file,'utf8'),conflict);
    const preserved=path.join(profile,'preserved-local.txt');
    assert.equal(fs.existsSync(preserved),false);
    fs.renameSync(file,preserved);
    assert.equal(fs.readFileSync(preserved,'utf8'),conflict);
    console.log('PASS 接收冲突显示原包文件和摘要，正确指纹仍不能接管，可拒收或取消，保留本机改动和原收件。');
    await press('relay-receive-'+id);
    await until('待核对',()=>value('relay-proof','tagName'));
    const body=await value('device-dialog');
    assert.match(body,/首轮部分输出/);
    assert.match(body,/即将写入本机 · 1 项/);
    assert.doesNotMatch(body,/不得展示的迟到回复/);
    assert.equal(await value('relay-confirm','disabled'),true);
    await input('relay-proof',await message('fingerprint'));
    await press('relay-confirm');
    await until('已接管',async()=>await value('relay-phase')==='本机已接管');
    await expectOwner('本机已接管');
    assert.equal(calls,0);
    assert.equal(fs.readFileSync(file,'utf8'),'draft');
    await input('relay-instruction','请继续修改 work.txt，完成后仅回复结果。');
    await press('relay-continue');
    await until('已续做',async()=>finished && (await state()).transfer?.continuation?.state==='completed');
    await press('relay-return');
    await until('交还前核对首轮与后续轮次',async()=>(await value('device-dialog')).includes('同一对话后续 0 轮'));
    assert.match(await value('device-dialog'),/本机续做 · 首轮已完成[\s\S]*完成续做[\s\S]*来源端重新核验/);
    await press('relay-confirm');
    await until('已交还',async()=>await value('relay-phase')==='已交还，本机只读');
    await expectOwner('已交还');
    await deny();
    await message('restored');
    await deny();
    await press('relay-close');
    await until('退出交接面板',async()=>!await value('device-dialog','tagName'));
    await press('thread-archive-child');
    await until('子目录旧任务标为已交还',async()=>await value('run-archive-run','tagName') &&
      (await value('chat-relay-state','textContent'))?.includes('已交还') &&
      (await value('chat-relay-owner','textContent'))?.includes('「'+project+'」'));
    await input('prompt','只保留在子目录的草稿');
    assert.equal(await value('send','disabled'),true);
    await press('chat-relay-open');
    await until('旧对话指向原项目的设备页',async()=>await value('relay-open','tagName'));
    assert.ok((await value('device-dialog')).includes(project));
    assert.ok(!(await value('device-dialog')).includes(child));
    await press('relay-open');
    await until('在原项目查到原交还记录',async()=>await value('relay-phase')==='已交还，本机只读');
    assert.equal((await state()).transfer.phase,'returned');
    assert.deepEqual(fs.readdirSync(child),[]);
    console.log('PASS 旧子目录对话未重新登记，交还后显示只读，提示并打开原项目的交接记录。');
  } else {
    await input('relay-pin-input',await message('pin'));
    await press('relay-connect');
    await until('已连接',async()=>(await state()).link.session?.state==='connected');
    const ref=(await state()).tasks[0];
    assert.ok(ref.canPause);
    await input('relay-run',ref.runId);
    await press('relay-pause');
    await press('relay-preview');
    assert.equal(finished,true);
    await until('核对清单',()=>value('relay-confirm','tagName'));
    assert.match(await value('device-dialog'),/确认后自动发送到设备 TARGET/);
    await press('relay-confirm');
    await until('已冻结',async()=>await value('relay-phase')==='来源已冻结');
    await expectOwner('来源已冻结');
    await input('prompt','未发送的本机草稿');
    assert.equal(await value('send','disabled'),true);
    const step=await dom(async threadId=>(await window.agentDeck.threadDetail({threadId})).thread.runs.at(-1).steps[0].id,ref.threadId);
    await until('冻结时禁止重试',async()=>await value('retry-'+step,'disabled')===true);
    assert.doesNotMatch(await value('run-'+ref.runId,'textContent'),/可预览交接或在本机继续/);
    await deny();
    mark('fingerprint',await value('relay-fingerprint'));
    const id=(await state()).transfer.id;
    await press('relay-receive-'+id);
    await until('交还预览',async()=>(await value('device-dialog')).includes('完成续做'));
    assert.match(await value('device-dialog'),/对端续做 · 首轮已完成[\s\S]*同一对话后续 0 轮[\s\S]*来源端重新核验/);
    assert.equal(fs.readFileSync(file,'utf8'),'draft');
    await press('relay-confirm');
    await until('已恢复',async()=>(await value('device-dialog')).includes('已恢复本机执行权'));
    await expectOwner('');
    await until('恢复后仍有草稿和明确重试入口',async()=>await value('send','disabled')===false &&
      await value('retry-'+step,'disabled')===false && await value('prompt','value')==='未发送的本机草稿');
    console.log('PASS 交接暂停后来源侧栏与对话均显示冻结，发送、重试均禁用，确认交还后恢复入口，草稿未派发。');
    assert.equal((await state()).link.inbox.length,0);
    mark('restored','ok');
  }
  assert.equal(fs.readFileSync(file,'utf8'),'result');
  assert.equal(calls,1);
  console.log('PASS relay '+side+' · 真实窗口 / 独立 SQLite / 本机 TCP / 模拟 Tailscale 与模型');
  app.quit();
}

if(process.versions.electron && require('electron').app.commandLine.hasSwitch('handoff-side')) {
  verify().catch(error=>{console.error(error);require('electron').app.exit(1);});
}
module.exports={runPair,emptyBaseline};
