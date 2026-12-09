'use strict';

// node desktop/tests/smoke-delivery-composer.cjs — hidden Electron, isolated profile, renderer fixture only.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {randomUUID}=require('node:crypto');
const prefix='agentdeck-composer-ui-';

function installFixture(project) {
  const checkedAt=1800000000000;
  const roles=[
    {id:'developer',name:'开发',provider:'codex',access:'write'},
    {id:'reviewer',name:'审查',provider:'antigravity',access:'read'},
  ];
  const steps=roles.map(role=>({id:'s-'+role.id,roleId:role.id,roleName:role.name,provider:role.provider,state:'completed',access:role.access,output:'已处理。'}));
  const prior={id:'cli',state:'failed',createdAt:checkedAt-10000,prompt:'历史任务',source:{acceptance:{replyContains:'上一轮'}},
    steps:[{...steps[0],state:'failed',error:'样本 CLI 执行失败'}],deliveryActions:{canRecheck:false,canRemediate:false,targets:[]}};
  const state={project,roles,threads:[{id:'earlier',title:'历史任务',project,createdAt:checkedAt,updatedAt:checkedAt,runs:[prior]}],
    tools:[],automations:{rules:[]},plugins:[],connectionChecks:{}};
  const calls=window.fixtureCalls={send:[],file:[],repair:[]};
  const catalog=async()=>({defaultModel:'local-test',models:[{id:'local-test'}]});
  window.agentDeck={snapshot:async()=>state,subscribe:()=>()=>{},listModels:catalog,connectionModels:catalog,environment:async()=>({}),readContext:async()=>({}),
    openArtifact:async input=>{calls.file.push(input);},remediateDelivery:async input=>{calls.repair.push(input);return {stepIds:[]};},
    send:async input=>{
      calls.send.push(input);
      if(calls.send.length===1) throw new Error('样本派发暂时失败');
      const sha='4'.repeat(64);
      const run={id:'regular',createdAt:checkedAt,state:'failed',prompt:input.text,acceptance:input.acceptance,steps,
        deliveryBaseline:{path:input.acceptance.path,state:'present',sha256:sha,bytes:10},
        deliveryChecks:[{checkedAt,state:'failed',sha256:sha,bytes:10,freshness:'unchanged',failureKinds:['file','reply'],detail:'内容相同，答复缺少验收文字。'}],
        deliveryActions:{canRecheck:true,canRemediate:true,targets:steps.map(s=>({...s,stepId:s.id,scopes:s.access==='write'?['file']:['reply']}))}};
      state.threads.push({id:'new',title:'验收',project,createdAt:checkedAt+10,updatedAt:checkedAt+10,runs:[run]});
      return {threadId:'new',runId:run.id};
    }};
}

async function launch() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),prefix));
  const marker=randomUUID();
  const owner=path.join(dir,'owner');
  fs.writeFileSync(owner,marker,{flag:'wx'});
  try {
    const {buildUI}=await import('../scripts/build-ui.mjs');
    await buildUI(dir);
    const project=path.join(dir,'project');
    fs.mkdirSync(project);
    fs.mkdirSync(path.join(dir,'profile'));
    fs.writeFileSync(path.join(dir,'fixture.js'),'('+installFixture.toString()+')('+JSON.stringify(project)+');');
    const html=path.join(dir,'index.html');
    fs.writeFileSync(html,fs.readFileSync(html,'utf8').replace('<script src="./ui.js"','<script src="./fixture.js"></script><script src="./ui.js"'));
    const env={...process.env,AGENTDECK_COMPOSER_UI_OWNER:marker};
    delete env.ELECTRON_RUN_AS_NODE;
    const result=spawnSync(require('electron'),[__filename,'--user-data-dir='+path.join(dir,'profile')],{env,stdio:'inherit',windowsHide:true,timeout:55000});
    const trace=path.join(dir,'progress.txt');
    if(result.error || result.status!==0) console.error(fs.existsSync(trace)?fs.readFileSync(trace,'utf8'):'隐藏应用尚未进入测试入口');
    if(result.error) throw result.error;
    assert.equal(result.status,0,'隐藏窗口的 UI 回归失败。');
  } finally {
    const real=fs.realpathSync(dir);
    if(path.dirname(real)===fs.realpathSync(os.tmpdir()) && path.basename(real).startsWith(prefix) && fs.readFileSync(owner,'utf8')===marker) {
      fs.rmSync(real,{recursive:true,force:true,maxRetries:6,retryDelay:100});
    }
  }
}

async function verify() {
  const {app,BrowserWindow}=require('electron');
  const profile=app.commandLine.getSwitchValue('user-data-dir');
  const dir=path.dirname(profile);
  assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith(prefix) && path.basename(profile)==='profile');
  assert.equal(fs.readFileSync(path.join(dir,'owner'),'utf8'),process.env.AGENTDECK_COMPOSER_UI_OWNER);
  const progress=message=>fs.appendFileSync(path.join(dir,'progress.txt'),message+'\n');
  progress('打开隔离的 Electron 实例');
  app.setPath('userData',profile);
  app.disableHardwareAcceleration();
  await app.whenReady();
  progress('Electron 已就绪');
  const win=new BrowserWindow({show:false,width:880,height:660,webPreferences:{sandbox:true,backgroundThrottling:false}});
  const web=win.webContents;
  try {
    await win.loadFile(path.join(dir,'index.html'));
    progress('界面已载入');
    web.debugger.attach('1.3');
    await web.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
    const read=(id,prop='textContent')=>dom((id,prop)=>document.querySelector('[data-testid="'+id+'"]')?.[prop],id,prop);
    const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
    const type=(id,value)=>dom((id,value)=>{
      const field=document.querySelector('[data-testid="'+id+'"]');
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
      field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));
    },id,value);
    async function wait(name,check) {
      progress(name);
      const end=Date.now()+5500;
      while(Date.now()<end){if(await check()) return;await delay(35);}
      throw new Error('等待超时：'+name);
    }
    const dialog='composer-verification-dialog', trigger='composer-verification', save='composer-verification-save';
    const open=async()=>{await click(trigger);await wait('打开验收',()=>read(dialog,'open'));};
    const applied=()=>read(trigger).then(label=>label==='已设验收');
    await wait('原 CLI 重试入口',()=>read('retry-s-developer'));
    assert.equal(await read('collaboration-process-cli','tagName'),undefined);
    assert.equal(await read('delivery-remediate'),undefined);
    await click('new-thread');
    const prompt='@开发 写入报告', contains='原文第一行\n原文第二行', reply='审查\n就绪';
    await type('prompt',prompt);
    await open();
    await click(save);
    await wait('提示缺少条件',()=>dom(()=>document.querySelector('dialog [role="alert"]')?.textContent.includes('最终答复')));
    await type('composer-verification-file','../outside.md');
    await click(save);
    await wait('拒绝越界路径',()=>dom(()=>document.querySelector('dialog [role="alert"]')?.textContent.includes('相对')));
    await type('composer-verification-file','report.md');
    await type('composer-verification-freshness','changed');
    await type('composer-verification-text',contains);
    await type('composer-verification-reply',reply);
    await click(save);
    await wait('已应用',applied);
    await click('thread-earlier');
    assert.equal(await read(trigger),'验收');
    await click('new-thread');
    assert.equal(await read('prompt','value'),prompt);
    await open();
    assert.equal(await read('composer-verification-text','value'),contains);
    await type('composer-verification-reply','放弃这个改动');
    await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await web.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
    await wait('Escape 返回验收按钮',()=>dom(()=>document.activeElement.dataset.testid==='composer-verification' && !document.querySelector('dialog[open]')));
    win.setContentSize(790,570);
    await wait('窄窗可直接点验收、发送',()=>dom(()=>['composer-verification','send'].every(id=>{
      const el=document.querySelector('[data-testid="'+id+'"]'),r=el.getBoundingClientRect();
      return r.width>=22 && r.height>=22 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })));
    await click('send');
    await wait('保留派发失败草稿',()=>dom(()=>document.querySelector('.notice')?.textContent.includes('样本派发暂时失败')));
    assert.equal(await read('prompt','value'),prompt);
    assert.equal(await applied(),true);
    await click('send');
    await wait('普通任务的回执',()=>read('delivery-remediate'));
    assert.equal(await read('final-result-regular','tagName'),undefined);
    assert.equal(await read('collaboration-process-regular','open'),false);
    assert.equal(await dom(()=>document.querySelector('[data-testid="delivery-remediate"]').closest('[data-testid="run-attention-regular"]')?.tagName),'DIV');
    const calls=await dom(()=>window.fixtureCalls.send);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1].acceptance,{path:'report.md',contains,freshness:'changed',replyContains:reply});
    assert.ok((await read('delivery-baseline')).includes('已有文件'));
    assert.ok((await read('delivery-change')).includes('内容未变化'));
    assert.equal(await read(trigger),'验收');
    await click('delivery-open-file');
    await wait('文件定位',()=>dom(()=>window.fixtureCalls.file.length));
    assert.deepEqual(await dom(()=>window.fixtureCalls.file[0]),{
      threadId:'new',path:'report.md',proposalId:undefined,runId:undefined,stepId:undefined,
    });
    const options=await dom(()=>Array.from(document.querySelector('[data-testid="delivery-remediate-role"]').options,o=>[o.value,o.label]));
    assert.deepEqual(options,[['','按失败项分派'],['s-developer','开发 · 文件'],['s-reviewer','审查 · 最终答复']]);
    await type('delivery-remediate-role','s-reviewer');
    await click('delivery-remediate');
    await wait('原职位补交',()=>dom(()=>window.fixtureCalls.repair.length));
    assert.deepEqual(await dom(()=>window.fixtureCalls.repair[0]),{threadId:'new',runId:'regular',stepId:'s-reviewer',expectedCheckAt:1800000000000});
    console.log('PASS · 独立草稿、多行原文、真实 Escape 和焦点、窄窗命中、失败留稿、成功清空、文件定位、原审查职位补交。');
  } catch(error) {progress(String(error.stack || error));throw error;}
  finally {win.destroy();}
}

if(process.versions.electron) verify().then(()=>require('electron').app.exit(0),error=>{console.error(error);require('electron').app.exit(1);});
else launch().catch(error=>{console.error(error);process.exitCode=1;});
