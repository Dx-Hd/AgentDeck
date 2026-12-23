'use strict';
const {diagnoseSession}=require('./session-diagnostic.cjs');

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {computeDisplayBounds,parseDisplayConfig,resolveTargetDisplay}=require('./windows-ui-display.cjs');

const readOnly={pause:false,reply:false,approve:false,route:false,decision:false,resume:false,rework:false,cancel:false};
const limited={...readOnly,reply:true,approve:true,route:true};

async function bounded(operation,label) {
  let timer;
  try {
    return await Promise.race([operation,new Promise((resolve,reject)=>{
      timer=setTimeout(()=>reject(new Error('设备窗口等待超时 '+label)),8000);
    })]);
  } finally {clearTimeout(timer);}
}

// Runs in the isolated page. Record only geometry, focus and event targets.
// Never put the pairing code, form text or task identifiers in diagnostics.
function sampleInput(id,phase,point) {
  const key=Symbol.for('agentdeck.device-input-observer');
  const node=document.querySelector('[data-testid="'+id+'"]');
  if(phase==='stop') {
    window[key]?.controller.abort();
    delete window[key];
    return;
  }
  if(phase==='aim' && node?.getClientRects().length)
    node.scrollIntoView({block:'center',behavior:'instant'});
  if(phase==='arm') {
    const events=[],controller=new AbortController();
    window[key]={events,controller,node};
    for(const type of ['mousedown','focusin','mouseup','click','focusout','beforeinput','input']) {
      document.addEventListener(type,event=>{
        if(events.length<16) events.push({type,target:event.target===node,trusted:event.isTrusted});
      },{capture:true,passive:true,signal:controller.signal});
    }
  }
  const trace=window[key],box=node?.getBoundingClientRect();
  const x=point?.x ?? (box?Math.round(box.left+box.width/2):0);
  const y=point?.y ?? (box?Math.round(box.top+box.height/2):0);
  const view=window.visualViewport;
  return {
    layout:{x,y,box:box && [box.left,box.top,box.width,box.height],
      viewport:[innerWidth,innerHeight,devicePixelRatio,scrollX,scrollY],
      visual:view && [view.width,view.height,view.offsetLeft,view.offsetTop,view.scale]},
    editable:Boolean(node?.getClientRects().length && !node.disabled && !node.readOnly),
    hit:Boolean(node && document.elementFromPoint(x,y)===node),
    focused:document.hasFocus(),active:!!node && document.activeElement===node,
    ...(trace?{same:trace.node===node,events:trace.events}:{}),
  };
}

async function withBrowser({address,win,wait,androidLoopback=false,iphoneLoopback=false,interruptFirstRead=false},exercise) {
  const {BrowserWindow,screen}=require('electron');
  assert.ok(/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(address),'设备页必须使用本机回环动态地址');
  assert.ok(!interruptFirstRead || androidLoopback,'首读断线仅用于模拟手机的本机回环');
  assert.ok(!iphoneLoopback || !androidLoopback,'只能选择一个模拟浏览器');
  const {origin}=new URL(address);
  const {displayId:configured,preserveFocus}=parseDisplayConfig();
  const displayId=configured ?? screen.getDisplayMatching(win.getBounds()).id;
  const target=resolveTargetDisplay(screen,displayId);
  if(preserveFocus && configured!==null) {
    const primary=screen.getPrimaryDisplay();
    require('./windows-ui-display.cjs').assertTestDisplay(target,primary,{fullRight:true});
  }
  const client=new BrowserWindow({
    ...computeDisplayBounds({width:540,height:780},target.workArea),
    show:false,focusable:false,skipTaskbar:true,autoHideMenuBar:true,
    webPreferences:{partition:'device-window-'+randomUUID(),sandbox:true,contextIsolation:true,nodeIntegration:false,
      webSecurity:true,disableDialogs:true,backgroundThrottling:false,spellcheck:false},
  });
  const web=client.webContents,session=web.session;
  if(androidLoopback) web.setUserAgent('Mozilla/5.0 (Linux; Android 15) Chrome/140.0 Mobile Safari/537.36 AgentDeckLoopback');
  if(iphoneLoopback) web.setUserAgent('Mozilla/5.0 (iPhone) Version/18.0 Mobile/fixture Safari/604.1 AgentDeckLoopback');
  const send=(method,params={})=>bounded(web.debugger.sendCommand(method,params),method);
  const inspect=(fn,...args)=>bounded(web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')'),'读取设备页');
  const visible=name=>inspect(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),name);
  const content=()=>inspect(()=>document.body.innerText);
  const resources=new Set();
  const firstRequests=[];
  let focused=false,unexpected=false,readFailed=false;
  client.on('focus',()=>{focused=true;});
  function verifyWindow() {
    assert.ok(client.isVisible() && !client.isFocused() && !focused,'设备窗口必须可见且不激活');
    assert.equal(screen.getDisplayMatching(client.getBounds()).id,displayId);
    assert.ok(web.getURL()===origin+'/' && !unexpected,'设备页不得访问未授权地址或携带 URL 参数');
  }
  async function press(name) {
    const point=await wait('设备页可点击 '+name,()=>inspect(id=>{
      const node=document.querySelector('[data-testid="'+id+'"]');
      if(!node || node.disabled || !node.getClientRects().length) return null;
      node.scrollIntoView({block:'center',behavior:'instant'});
      const box=node.getBoundingClientRect();
      const left=Math.round(box.left+box.width/2),top=Math.round(box.top+box.height/2);
      return node.contains(document.elementFromPoint(left,top)) && {x:left,y:top};
    },name));
    await clickPoint(point);
  }
  async function clickPoint(point) {
    for(const type of ['mousePressed','mouseReleased']) {
      await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
    }
  }
  async function input(name,value) {
    const pairing=name==='device-input';
    const trace={pairing,samples:0};
    const measure=async(phase,point)=>({...await inspect(sampleInput,name,phase,point),native:client.getContentSize()});
    try {
      // The native window can still be settling on the secondary display
      // after loadURL. Observe two stable layouts before the one real click.
      const point=await wait('设备页可点击输入框',async()=>{
        const previous=trace.aim;
        const current=trace.aim=await measure('aim');
        trace.samples++;
        if(!previous?.editable || !previous.hit || !previous.focused || !current.editable || !current.hit ||
            !current.focused || !isDeepStrictEqual(previous.layout,current.layout) ||
            !isDeepStrictEqual(previous.native,current.native)) return null;
        return {x:current.layout.x,y:current.layout.y};
      });
      const before=trace.before=await measure('arm',point);
      assert.ok(before.hit && before.editable && before.focused && isDeepStrictEqual(before.layout,trace.aim.layout),
        '设备页输入框在点击前移动或失去命中');
      await clickPoint(point);
      const clicked=trace.clicked=await measure('clicked',point);
      assert.ok(clicked.hit && clicked.editable && clicked.same && clicked.active && clicked.focused &&
        clicked.events.filter(event=>event.type==='click' && event.target && event.trusted).length===1,
        '设备页单击未命中输入框或未获得页内输入焦点');
      await send('Input.insertText',{text:value});
      const entered=trace.entered=await measure('entered',point);
      const actual=await inspect(id=>document.querySelector('[data-testid="'+id+'"]')?.value,name);
      assert.ok(entered.same && entered.active && entered.focused && actual && actual===value,'设备页输入未生效或内容不完整');
      verifyWindow();
      if(pairing) console.log('[设备页首次输入] '+JSON.stringify({samples:trace.samples,
        viewport:entered.native,hit:clicked.hit,focused:entered.focused,
        trusted:entered.events.filter(event=>event.target && event.trusted).map(event=>event.type)}));
    } catch(error) {
      console.error('[设备页输入诊断] '+JSON.stringify(trace));
      throw error;
    } finally {await inspect(sampleInput,name,'stop');}
  }
  async function submitTwice(name) {
    await wait('设备页允许提交 '+name,()=>inspect(id=>document.querySelector('[data-testid="'+id+'"]')?.disabled===false,name));
    await inspect(id=>{
      const button=document.querySelector('[data-testid="'+id+'"]');
      button.click();
      button.click();
    },name);
  }
  async function summary() {
    let requestId,finished=false;
    const observe=(event,method,params)=>{
      if(method==='Network.responseReceived' && params.response.url===origin+'/api/state' && params.response.status===200) {
        requestId=params.requestId;
      }
      if(method==='Network.loadingFinished' && params.requestId===requestId) finished=true;
    };
    web.debugger.on('message',observe);
    try {
      await send('Network.enable');
      await press('device-refresh');
      await wait('回环摘要读取成功',()=>finished);
      const result=await send('Network.getResponseBody',{requestId});
      const payload=JSON.parse(result.base64Encoded?Buffer.from(result.body,'base64').toString('utf8'):result.body);
      return payload.data || payload;
    } finally {
      web.debugger.off('message',observe);
      await send('Network.disable');
    }
  }
  async function cleared(ref) {
    if(!readFailed && await visible('device-refresh')) await press('device-refresh');
    await wait('原浏览器授权失效并清屏',async()=>readFailed && !await visible('device-tasks') &&
      !await visible('device-row-'+ref) && !(await content()).includes(ref));
    verifyWindow();
  }
  async function viewport(width,height) {
    // CDP acknowledges a metrics change before Chromium applies the resize.
    // A click at the old coordinates can otherwise straddle two viewports.
    const original=await inspect(()=>[innerWidth,innerHeight]);
    const resized=(w,h)=>wait('设备页视口 '+w+' × '+h,()=>inspect(
      (expectedWidth,expectedHeight)=>innerWidth===expectedWidth && innerHeight===expectedHeight,w,h));
    try {
      await send('Emulation.setDeviceMetricsOverride',{width,height,mobile:true,deviceScaleFactor:1});
      await resized(width,height);
      const result=await inspect(()=>({
        width:innerWidth,document:document.documentElement.scrollWidth,
        tiny:[...document.querySelectorAll('button,summary')].filter(node=>node.getClientRects().length &&
          node.getBoundingClientRect().height<44).map(node=>node.dataset.testid || node.tagName),
      }));
      assert.ok(result.document<=result.width,JSON.stringify(result));
      assert.deepEqual(result.tiny,[]);
    } finally {
      await send('Emulation.clearDeviceMetricsOverride');
      await resized(...original);
    }
  }
  async function interruption(ref) {
    const conditions={latency:0,downloadThroughput:-1,uploadThroughput:-1};
    await send('Network.enable');
    try {
      await send('Network.emulateNetworkConditions',{...conditions,offline:true});
      await wait('网络中断后清除摘要和页面输入',async()=>await visible('device-reconnect') &&
        !await visible('device-tasks') && !(await content()).includes(ref));
    } finally {
      await send('Network.emulateNetworkConditions',{...conditions,offline:false});
      await send('Network.disable');
    }
    await wait('恢复在线后以原授权重读',()=>visible('device-row-'+ref));
    assert.ok(!resources.has('/api/act'));
    readFailed=false;
  }
  try {
    const preferences=web.getLastWebPreferences();
    assert.ok(preferences.sandbox && preferences.contextIsolation && !preferences.nodeIntegration && !preferences.preload);
    assert.ok(session!==win.webContents.session && !session.isPersistent());
    await bounded(session.setProxy({mode:'direct'}),'设置隔离网络');
    web.setWindowOpenHandler(()=>({action:'deny'}));
    web.on('will-navigate',event=>event.preventDefault());
    web.on('will-attach-webview',event=>event.preventDefault());
    session.setPermissionCheckHandler(()=>false);
    session.setPermissionRequestHandler((contents,permission,callback)=>callback(false));
    session.on('will-download',event=>event.preventDefault());
    const allowed=new Map([['/','GET'],['/client.js','GET'],['/style.css','GET'],
      ['/api/pair','POST'],['/api/state','POST'],['/api/act','POST']]);
    session.webRequest.onBeforeRequest((request,respond)=>{
      const route=request.url.startsWith(origin+'/')?request.url.slice(origin.length):'';
      const valid=allowed.get(route)===request.method;
      const interrupt=interruptFirstRead && valid && route==='/api/state' && !resources.has(route);
      if(interruptFirstRead && valid && route.startsWith('/api/') && firstRequests.length<4) firstRequests.push(route);
      if(valid) resources.add(route);
      else if(route!=='/favicon.ico' && request.url!=='about:blank') unexpected=true;
      respond({cancel:!valid || interrupt});
    });
    session.webRequest.onCompleted(request=>{
      if(request.url===origin+'/api/state' && request.statusCode>=400) readFailed=true;
    });
    session.webRequest.onErrorOccurred(request=>{
      if(request.url===origin+'/api/state') readFailed=true;
    });
    client.showInactive();
    await bounded(client.loadURL(address),'载入本机配对页');
    web.debugger.attach('1.3');
    await send('Emulation.setFocusEmulationEnabled',{enabled:true});
    await wait('设备配对页可见',()=>visible('device-input'));
    verifyWindow();
    assert.ok(await inspect(()=>!window.agentDeck && !window.require && !window.process && !window.ipcRenderer));
    assert.ok(!await visible('device-tasks'));
    await exercise({inspect,visible,content,input,press,submitTwice,summary,cleared,resources,viewport,interruption,firstRequests});
    for(const route of ['/','/client.js','/style.css','/api/pair','/api/state']) assert.ok(resources.has(route),route);
    assert.ok(await inspect(()=>!localStorage.length && !sessionStorage.length && !document.cookie));
    assert.equal((await session.cookies.get({})).length,0);
    verifyWindow();
  } finally {
    if(!client.isDestroyed()) client.destroy();
  }
}

async function exerciseDevice({project,useProvider,wait,read,click,mouse,draft,setField,snapshot,dom,win}) {
  const {dialog}=require('electron');
  const previous=(await snapshot()).project;
  const marker=randomUUID();
  const manualText='人工核对答复明确说明只读且未修改文件';
  const prompt='@开发工程师 请只读核对目标，禁止二次委派。'+manualText+'。本机任务标记 '+marker;
  const answer='已只读核对目标，未修改文件。本机答复标记 '+randomUUID();
  const approval='已在本机核对回复，确认明确说明只读且未修改文件。';
  const message='给本机用户的留言，请留意本轮验收结论。';
  const requestText='请新建只读分析，概述商城搜索空结果的核验方法。';
  const calls=[];
  let accepting=false;
  const status=(folder=project)=>bounded(dom(project=>window.agentDeck.deviceStatus({project}),folder),'读取本机状态');
  const present=control=>wait(control,()=>read(control,'tagName'));
  const expectCode=stage=>diagnoseSession('设备共享 '+stage+' device-error',
    ()=>present('device-code'),()=>read('device-error','textContent'));
  const ready=control=>wait(control+' 可用',async()=>await read(control,'disabled')===false);
  async function press(control) {
    await ready(control);
    await mouse(control);
  }
  async function field(control,value) {
    await ready(control);
    await setField(control,value);
    await wait(control+' 已填写',async()=>await read(control,'value')===value);
  }
  const countRuns=state=>state.threads.filter(thread=>thread.project===project)
    .reduce((total,thread)=>total+thread.runs.length,0);
  useProvider(async call=>{
    call.beforePrompt?.(call.role);
    calls.push([call.role.id,call.role.access]);
    assert.equal(call.project,project);
    assert.equal(call.role.access,'read');
    if(calls.length===1) {
      assert.equal(call.role.id,'developer');
      assert.ok(call.prompt.includes(marker));
      return {text:answer};
    }
    assert.ok(accepting && calls.length===2,'只有本机明确确认后能派发一次新任务');
    assert.equal(call.role.id,'manager');
    assert.ok(!call.sessionId && call.prompt.includes(requestText));
    for(const value of [message,approval,marker,answer]) assert.ok(!call.prompt.includes(value),'新任务不得带入原任务或设备留言');
    return {text:'已在全新只读任务中给出商城搜索核验建议。'};
  });

  await click('new-thread');
  await present('select-project');
  // The preceding goal fixture leaves a two-round, locally adopted report.
  await wait('已采纳的商城项目',async()=>await read('select-project','title')===previous);
  const [report]=await dom(project=>window.agentDeck.goalOverview({project}),previous);
  assert.ok(report?.adoptedAt && report.round===2);
  assert.equal((await status(previous)).mobileTrial,true);
  await press('project-models-button');
  await press('device-open');
  await ready('device-enable');
  assert.equal(await read('device-permission-details','checked'),false);
  await press('device-permission-details');
  await press('device-enable');
  await expectCode('移动端试用');
  try {
    const session=await status(previous);
    assert.deepEqual(session.permissions,{...readOnly,details:true});
    const address=await read('device-url','textContent'),code=await read('device-code','textContent');
    const ref=session.tasks.find(row=>row.runId===report.runId)?.ref;
    assert.ok(ref && code);
    await withBrowser({address,win,wait},async browser=>{
      await browser.input('device-input',code);
      await browser.press('device-connect');
      await wait('浏览器显示目标报告入口',()=>browser.visible('device-report-tab'));
      await browser.press('device-report-tab');
      await wait('展示两轮目标验收结论',async()=>(await browser.content()).includes('第 2 轮 · 通过'));
      const body=await browser.content();
      for(const value of ['第 1 轮 · 失败','第 2 轮 · 通过','本机已采纳','已用动作'])
        assert.ok(body.includes(value),body);
      for(const value of [previous,report.runId,report.name,report.prompt,'search.js',code]) assert.ok(!body.includes(value));
      const state=await browser.summary();
      assert.deepEqual(state.permissions,{...readOnly,details:true});
      const goal=state.tasks.find(row=>row.ref===ref);
      assert.equal(goal.details.report.adoptedAt,report.adoptedAt);
      assert.deepEqual(goal.details.changes,{scope:'adopted',files:1});
      assert.equal(goal.details.report.remaining,report.remaining);
      assert.deepEqual(goal.details.report.rounds.map(row=>row.state),['failed','passed']);
      assert.ok(!state.tasks.some(row=>row.actions.length));
      for(const value of [previous,report.runId,report.name,report.prompt,'search.js',code])
        assert.ok(!JSON.stringify(state).includes(JSON.stringify(value).slice(1,-1)));
      assert.ok(await browser.visible('device-report-period'));
      assert.ok(body.includes('对话第 1 轮') && body.includes('目标第 2 / '),body);
      await browser.press('device-report-night');
      await wait('手机本地夜间时间标注',async()=>{
        const text=await browser.content();
        return text.includes('手机本地时间') && text.includes('20:00') && text.includes('08:00');
      });
      assert.equal(await browser.inspect(()=>document.getElementById('report-night').getAttribute('aria-pressed')),'true');
      for(const size of [[320,640],[390,844],[780,360]]) await browser.viewport(...size);
      await browser.press('device-report-all');
      assert.equal(await browser.inspect(()=>document.getElementById('report-all').getAttribute('aria-pressed')),'true');
      await wait('切回授权内全部报告',()=>browser.visible('device-row-'+ref));
      assert.match(await browser.content(),/本机已采纳/);
      assert.ok(!browser.resources.has('/api/act'));
      for(const size of [[320,640],[390,844],[780,360]]) await browser.viewport(...size);
      await press('device-status-refresh');
      const [device]=(await status(previous)).devices;
      assert.ok(device.renewUntil>device.expiresAt);
      await press('device-renew-'+device.id);
      assert.equal((await status(previous)).devices[0].expiresAt,device.expiresAt);
      await press('device-renew-confirm-'+device.id);
      await wait('本机仅为指定设备续期',async()=>(await status(previous)).devices[0]?.expiresAt===device.renewUntil);
      assert.equal((await browser.summary()).expiresAt,device.renewUntil);
      await browser.interruption(ref);
      assert.equal((await browser.summary()).deviceId,device.id);
      assert.ok(!browser.resources.has('/api/act'));
      await press('device-stop');
      await browser.cleared(ref);
    });
    console.log('PASS 隔离设备页查看两轮目标报告与采纳数量，320/390/780 像素视口、本机续期、离线清屏、原授权重读且零远程动作。');
  } finally {
    const current=await status(previous);
    if(current.enabled) await dom(input=>window.agentDeck.deviceControl(input),{project:previous,operation:'stop',sessionId:current.sessionId});
    await press('device-close');
  }
  const openDialog=dialog.showOpenDialog;
  try {
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]});
    await press('select-project');
    await wait('切回原隔离项目',async()=>await read('select-project','title')===project);
  } finally {dialog.showOpenDialog=openDialog;}
  const team=Object.entries((await snapshot()).projectTeams).find(([folder])=>folder.toLowerCase()===project.toLowerCase())?.[1];
  assert.ok(!team?.requiredTest,'设备回归使用没有必跑测试的项目');
  await draft(prompt);
  await wait('人工验收任务就绪',async()=>await read('prompt','value')===prompt);
  await press('composer-verification');
  await field('composer-verification-mode','checklist');
  await press('checklist-add');
  await field('checklist-0-text',manualText);
  await field('checklist-0-kind','manual');
  await press('composer-verification-save');
  await wait('应用人工验收',async()=>!await read('composer-verification-dialog','tagName'));
  await press('send');
  const source=await wait('开启协作前人工项未验证',async()=>{
    const thread=(await snapshot()).threads.find(item=>item.project===project && item.runs.at(-1)?.prompt===prompt);
    const run=thread?.runs.at(-1);
    return run?.deliveryActions?.canRecheck && run.deliveryChecks?.at(-1)?.state==='unverified' && {threadId:thread.id,run};
  });
  const [item]=source.run.acceptance.items;
  assert.deepEqual(source.run.acceptance.items.map(entry=>[entry.kind,entry.required]),[['manual',true]]);
  assert.ok(!source.run.requiredTest && source.run.reviewOnly && source.run.steps[0].output.includes(answer));
  const receipt='checklist-item-'+item.id;
  const receiptState=expected=>wait('本机人工项 '+expected,()=>dom((id,state)=>
    document.querySelector('[data-testid="'+id+'"]')?.dataset.state===state,receipt,expected));
  await receiptState('unverified');
  console.log('PASS 设备协作原轮次保持未验证，人工审批前无设备动作。');
  const before=countRuns(await snapshot());
  const currentRun=()=>dom(async threadId=>(await window.agentDeck.threadDetail({threadId})).thread.runs.at(-1),source.threadId);
  const sensitive=[project,previous,marker,answer,manualText,source.threadId,source.run.id,item.id,message,approval];
  async function enable(permissions) {
    await ready('device-enable');
    assert.equal(await read('device-peer','value'),'');
    for(const [action,grant] of Object.entries(permissions)) {
      const control='device-permission-'+action;
      assert.equal(await read(control,'checked'),false,'额外授权默认关闭');
      if(grant) await press(control);
    }
    await press('device-enable');
    await expectCode(permissions===readOnly?'只读授权':'有限授权');
    assert.equal(await read('relay-open','disabled'),true);
    const session=await status();
    assert.ok(session.enabled && !session.occupied && session.expiresAt>Date.now() && !session.code);
    assert.deepEqual(session.permissions,permissions);
    const other=await status(previous);
    assert.ok(other.occupied && !other.enabled && !other.url && !other.tasks.length && !other.devices.length);
    const task=session.tasks.find(entry=>entry.threadId===source.threadId && entry.runId===source.run.id);
    assert.ok(task,'协作项目应包含新建的人工验收轮次');
    assert.deepEqual(task.manual,permissions.approve?[1]:[]);
    const address=(await read('device-url','textContent')).trim();
    assert.ok(address===session.url);
    const initial=await read('device-code','textContent');
    if(permissions.approve) {
      await press('device-pair');
      await wait('重新生成一次性配对码',async()=>{
        const updated=await read('device-code','textContent');
        return updated && updated!==initial;
      });
    }
    const code=await read('device-code','textContent');
    await press('device-status-refresh');
    await ready('device-status-refresh');
    assert.ok(code && await read('device-code','textContent')===code,'状态刷新应保留未使用的配对码');
    return {address,code,ref:task.ref};
  }
  async function pair(browser,{code,ref},permissions) {
    await browser.input('device-input',code);
    await browser.press('device-connect');
    await wait('配对后显示本轮脱敏任务',()=>browser.visible('device-row-'+ref));
    await press('device-status-refresh');
    await wait('配对码已清除',async()=>!await read('device-code','tagName'));
    const paired=await status();
    assert.equal(paired.devices.length,1);
    const [device]=paired.devices;
    assert.ok(device.expiresAt>Date.now() && device.expiresAt<=paired.expiresAt);
    await present('device-revoke-'+device.id);
    const summary=await browser.summary();
    const task=summary.tasks.find(entry=>entry.ref===ref);
    assert.ok(summary.deviceId===device.id && summary.projectRef && task);
    assert.deepEqual(summary.permissions,permissions);
    assert.deepEqual(task.checked,{passed:0,failed:0,unverified:1});
    assert.ok(task.risks.includes('待补证') && !task.risks.includes('执行失败'));
    assert.equal(task.state,source.run.state);
    assert.equal(task.round,1);
    assert.ok(!await browser.visible('device-pause-'+ref));
    const page=await browser.content();
    assert.ok(page.includes(summary.projectRef) && page.includes(ref) && page.includes('未验证 1'));
    const raw=JSON.stringify(summary);
    for(const value of [...sensitive,code,paired.sessionId]) {
      assert.ok(!page.includes(value) && !raw.includes(JSON.stringify(value).slice(1,-1)),'浏览器摘要不得暴露本机内容、路径或凭据');
    }
    assert.ok(await browser.inspect(()=>!localStorage.length && !sessionStorage.length && !document.cookie));
    return {device,task,summary};
  }
  async function stop() {
    await press('device-stop');
    await ready('device-enable');
    assert.equal((await status()).enabled,false);
  }

  await press('project-models-button');
  await press('device-open');
  await ready('device-enable');
  assert.equal((await status()).enabled,false);
  try {
    const first=await enable(readOnly);
    await withBrowser({address:first.address,win,wait},async browser=>{
      const {device,summary}=await pair(browser,first,readOnly);
      assert.ok(!summary.target && summary.tasks.every(task=>!task.actions.length));
      assert.ok(await browser.inspect(()=>!document.querySelector('[data-testid="device-route"],[data-testid="device-tasks"] button')));
      assert.ok(!browser.resources.has('/api/act'));
      await press('device-revoke-'+device.id);
      await wait('撤销首台设备',async()=>!(await status()).devices.length);
      await browser.cleared(first.ref);
    });
    await stop();
    console.log('PASS 原项目人工项未验证，独立回环设备窗口只读配对、摘要脱敏、撤销后读取失败并清屏。');

    const second=await enable(limited);
    await withBrowser({address:second.address,win,wait},async browser=>{
      const {device,task,summary}=await pair(browser,second,limited);
      const {ref}=second;
      assert.deepEqual(task.actions.map(action=>action.action).sort(),['approve','reply']);
      assert.deepEqual(task.actions.filter(action=>action.action==='approve').map(action=>action.item),[1]);
      assert.ok(summary.target?.available && summary.target.baseline && summary.target.actionId);
      const approve='device-approve-'+ref+'-1';
      await browser.press(approve);
      assert.ok(!browser.resources.has('/api/act'),'未填写依据不应提交审批');
      await browser.input('device-approve-note-'+ref+'-1',approval);
      await browser.submitTwice(approve);
      const approved=await wait('浏览器核对后本机验收通过',async()=>{
        const run=await currentRun();
        return run.id===source.run.id && run.deliveryChecks.at(-1).state==='passed' && run;
      });
      assert.equal(approved.state,'completed');
      assert.deepEqual(approved.deliveryChecks.map(check=>check.state),['unverified','passed']);
      const proof=approved.deliveryChecks.at(-1).items[0];
      assert.equal(proof.id,item.id);
      assert.equal(proof.state,'passed');
      assert.ok(proof.manualNote.includes(device.id) && proof.manualNote.includes(approval));
      await receiptState('passed');
      assert.ok((await read(receipt,'textContent')).includes(approval));
      await wait('已确认项不再提供审批',async()=>!await browser.visible(approve));
      await browser.input('device-reply-text-'+ref,message);
      await browser.submitTwice('device-reply-'+ref);
      await wait('本机原轮次显示设备留言',async()=>(await read('device-replies-'+source.run.id,'textContent'))?.includes(message));
      const replied=await currentRun();
      assert.equal(replied.id,source.run.id);
      assert.deepEqual(replied.deviceReplies.map(reply=>[reply.deviceId,reply.text]),[[device.id,message]]);
      const refreshed=await browser.summary();
      const updated=refreshed.tasks.find(entry=>entry.ref===ref);
      assert.deepEqual(updated.checked,{passed:1,failed:0,unverified:0});
      assert.deepEqual(updated.actions.map(action=>action.action),['reply']);
      assert.ok(!JSON.stringify(refreshed).includes(approval) && !JSON.stringify(refreshed).includes(message));
      assert.equal(countRuns(await snapshot()),before);

      await browser.input('device-route-text',requestText);
      await browser.submitTwice('device-route');
      const request=await wait('设备请求等待本机确认',async()=>(await status()).requests[0]);
      assert.ok(request.text===requestText && request.deviceId===device.id && request.baseline===summary.target.baseline);
      await press('device-status-refresh');
      await present('device-request-'+request.id);
      assert.ok((await read('device-request-'+request.id,'textContent')).includes(requestText));
      const pending=await status();
      assert.equal(pending.requests.length,1);
      assert.equal(pending.activity.filter(entry=>entry.action==='route' && entry.state==='pending').length,1);
      assert.equal(countRuns(await snapshot()),before);
      assert.deepEqual(calls,[['developer','read']]);
      const accept='device-accept-'+request.id;
      await ready(accept);
      accepting=true;
      await dom(id=>{
        const button=document.querySelector('[data-testid="'+id+'"]');
        button.click();
        button.click();
      },accept);
      const routed=await wait('本机只读经理完成独立分析',async()=>{
        const thread=(await snapshot()).threads.find(entry=>entry.runs.some(run=>run.source?.requestId===request.id));
        return thread?.runs[0]?.finishedAt && !thread.projectBusy && thread;
      });
      assert.ok(routed.id!==source.threadId && routed.project===project && routed.runs.length===1);
      const [run]=routed.runs;
      assert.equal(run.state,'completed',run.error);
      assert.ok(run.reviewOnly && run.noDelegation && run.source.kind==='device' && run.source.deviceId===device.id);
      assert.deepEqual(run.steps.map(step=>[step.roleId,step.access]),[['manager','read']]);
      assert.equal(countRuns(await snapshot()),before+1);
      assert.deepEqual(calls,[['developer','read'],['manager','read']]);
      const final=await status();
      assert.equal(final.requests.length,0);
      assert.deepEqual(final.activity.filter(entry=>entry.deviceId===device.id && entry.state==='applied')
        .map(entry=>entry.action).sort(),['accept','approve','reply','route']);
      await stop();
      await browser.cleared(ref);
    });
    await press('device-close');
    console.log('PASS 本机回环设备按授权确认既有人工项、留言、申请新任务，本机明确确认后仅派发一次只读经理，关闭会话清屏。');
  } finally {
    const active=await status();
    if(active.enabled) await dom(input=>window.agentDeck.deviceControl(input),{project,operation:'stop',sessionId:active.sessionId});
  }
}

module.exports={exerciseDevice,withBrowser};
