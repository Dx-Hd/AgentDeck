'use strict';

const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),http=require('node:http'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-verification-log-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || fs.existsSync(database) ||
    [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())) {
  console.error('日志回归需要新的隔离测试目录。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP,'desktop');
const {Store}=require(path.join(desktop,'core/store.cjs'));
const project=path.join(root,'project');
const oldLog=Array.from({length:40},(_,i)=>`OLD-FAILED-${i}\n`).join('');
const now=Date.now();
fs.mkdirSync(profile,{recursive:true});
fs.mkdirSync(project);
fs.writeFileSync(path.join(project,'package.json'),JSON.stringify({private:true,scripts:{test:'node emit.cjs'}}));
fs.writeFileSync(path.join(project,'emit.cjs'),`
  const fs=require('node:fs');
  fs.appendFileSync('test-count.txt','test\\n');
  const emit=(stage,lines)=>{
    for(let i=0;i<lines;i++) console.log('BATCH-'+stage+'-'+i+' '+'.'.repeat(80));
    console.log('END-BATCH-'+stage);
  };
  console.log('FIRST-OUTPUT');
  emit(1,32);
  let stage=2;
  const timer=setInterval(()=>{
    if(!fs.existsSync('stage-'+stage)) return;
    emit(stage,stage===5?950:32);
    if(stage++===8) clearInterval(timer);
  },30);
`);
const seed=new Store(database);
try {
  seed.set('project',project);
  seed.set('tools',{codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')});
  seed.save({id:'logs',project,title:'日志回归',createdAt:now-5000,updatedAt:now,runs:[{
    id:'log-run',state:'completed',createdAt:now-5000,finishedAt:now-4000,prompt:'项目测试日志',
    steps:[{id:'review',roleId:'reviewer',roleName:'审查员',provider:'codex',access:'read',kind:'review',state:'completed',goal:'核对',output:'完成。'}],
    verifications:[
      {id:'failed',kind:'test',state:'failed',startedAt:now-3000,finishedAt:now-2900,exitCode:1,log:oldLog},
      {id:'interrupted',kind:'test',state:'interrupted',startedAt:now-2000,finishedAt:now-1900,log:'OLD-INTERRUPTED'},
    ],
  }]});
} finally {seed.close();}
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+10000;
  while(Date.now()<end) {
    const value=await read();
    if(value) return value;
    await delay(35);
  }
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(790,600);
  assert.ok(win.getContentSize()[0]<1001);
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  web.debugger.attach('1.3');
  const cdp=(method,params)=>web.debugger.sendCommand(method,params);
  await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=async(fn,...args)=>{
    const result=await web.executeJavaScript(`(async()=>{
      try { return {value:await (${fn})(...${JSON.stringify(args)})}; }
      catch(error) { return {error:String(error.stack || error)}; }
    })()`,true);
    if(result.error) throw new Error('渲染端检查失败 '+JSON.stringify(args)+': '+result.error);
    return result.value;
  };
  const selector=id=>'[data-testid="'+id+'"]';
  const read=(id,prop='textContent')=>dom((query,key)=>document.querySelector(query)?.[key],selector(id),prop);
  const click=id=>wait('点击 '+id,()=>dom(query=>{
    const node=document.querySelector(query);
    if(!node) return false;
    node.click();
    return true;
  },selector(id)));
  async function point(id) {
    const {x,y,hit}=await dom(query=>{
      const node=document.querySelector(query);
      node.scrollIntoView({block:'nearest'});
      const box=node.getBoundingClientRect();
      const x=Math.round(box.left+box.width/2),y=Math.round(box.top+box.height/2);
      return {x,y,hit:node.contains(document.elementFromPoint(x,y))};
    },selector(id));
    assert.ok(hit,id+' 应能接收窗口输入');
    return {x,y};
  }
  async function mouse(id) {
    const at=await point(id);
    for(const type of ['mousePressed','mouseReleased']) {
      await cdp('Input.dispatchMouseEvent',{type,...at,button:'left',clickCount:1});
    }
  }
  async function key(key,windowsVirtualKeyCode,text) {
    const params={key,windowsVirtualKeyCode};
    await cdp('Input.dispatchKeyEvent',{...params,type:'rawKeyDown'});
    if(text) await cdp('Input.dispatchKeyEvent',{...params,type:'char',text,unmodifiedText:text});
    await cdp('Input.dispatchKeyEvent',{...params,type:'keyUp'});
  }
  const records=async()=>(await dom(()=>window.agentDeck.threadDetail({threadId:'logs'}))).thread?.runs
    .find(run=>run.id==='log-run')?.verifications || [];
  const panelState=()=>dom(()=>{
    const find=id=>document.querySelector('[data-testid="'+id+'"]');
    const panel=find('project-panel'),pane=find('verification-pane');
    return {open:find('toggle-inspector')?.getAttribute('aria-pressed'),mounted:Boolean(panel),
      panelVisible:Boolean(panel?.checkVisibility({visibilityProperty:true})),paneMounted:Boolean(pane),
      paneVisible:Boolean(pane?.checkVisibility({visibilityProperty:true})),
      selected:find('panel-tab-verification')?.getAttribute('aria-selected')};
  });
  const panel=async()=>{
    const state=await panelState();
    if(state.open==='false') await click('toggle-inspector');
    await wait('项目面板可见',async()=>{
      const current=await panelState();
      return current.open==='true' && current.panelVisible;
    });
    if((await panelState()).selected!=='true') await click('panel-tab-verification');
    await wait('验证页签已选中且可见',async()=>{
      const current=await panelState();
      return current.selected==='true' && current.paneVisible;
    });
  };

  await wait('任务已加载',()=>read('run-log-run','tagName'));
  await panel();
  await wait('项目测试可运行',async()=>(await read('verification-test-run','disabled'))===false);
  assert.equal(await read('verification-log-interrupted'),'OLD-INTERRUPTED');
  assert.equal(await read('verification-latest-interrupted','tagName'),undefined);
  await mouse('verification-test-run');
  const active=await wait('真实项目测试已启动',async()=>(await records()).find(record=>record.state==='running'));
  const log='verification-log-'+active.id,button='verification-latest-'+active.id,follow='verification-follow-state-'+active.id;
  const focus=id=>dom(query=>document.querySelector(query).focus({preventScroll:true}),selector(id));
  const metrics=()=>dom(query=>{
    const view=document.querySelector(query);
    if(!view?.clientHeight) return null;
    const pane=view.closest('.verification-pane');
    return {top:view.scrollTop,bottom:view.scrollHeight-view.clientHeight-view.scrollTop,
      outer:pane.scrollTop,overflow:pane.scrollWidth-pane.clientWidth,focus:document.activeElement?.dataset.testid};
  },selector(log));
  const atBottom=async()=>{
    const visibleLog=await metrics();
    return visibleLog && visibleLog.bottom<=1 && (await read(follow))==='正在跟随';
  };
  const activationState=()=>dom((logQuery,buttonQuery,followQuery)=>{
    const view=document.querySelector(logQuery),control=document.querySelector(buttonQuery);
    return {focus:document.activeElement?.dataset.testid || document.activeElement?.tagName,
      documentFocused:document.hasFocus(),buttonFocused:control===document.activeElement,
      disabled:control?.disabled,following:document.querySelector(followQuery)?.textContent,
      top:view?.scrollTop,bottom:view ? view.scrollHeight-view.clientHeight-view.scrollTop : null};
  },selector(log),selector(button),selector(follow));
  async function traceActivation(label,input) {
    const before=await activationState();
    await dom(()=>{
      const records=[],types=['focusin','focusout','keydown','keypress','keyup','click'];
      const name=node=>node?.dataset?.testid || node?.tagName;
      const listen=event=>records.push({event,target:name(event.target),focus:name(document.activeElement),
        related:name(event.relatedTarget)});
      for(const type of types) document.addEventListener(type,listen,true);
      window.readLogActivation=()=>{
        for(const type of types) document.removeEventListener(type,listen,true);
        delete window.readLogActivation;
        return records.map(({event,...record})=>({...record,type:event.type,key:event.key,
          trusted:event.isTrusted,prevented:event.defaultPrevented,detail:event.detail}));
      };
    });
    let events,after;
    try {
      await input();
    } finally {
      events=await dom(()=>window.readLogActivation());
      after=await activationState();
      console.log('[Windows UI log activation]',label,JSON.stringify({before,events,after}));
    }
    return {events,after};
  }
  async function scroll(input) {
    await dom(query=>{
      const view=document.querySelector(query),top=view.scrollTop;
      window.logScrollEnded=false;
      view.addEventListener('scrollend',function ended() {
        if(view.scrollTop===top) return;
        view.removeEventListener('scrollend',ended);
        window.logScrollEnded=true;
      });
    },selector(log));
    await input();
    await wait('窗口滚动结束',()=>dom(()=>window.logScrollEnded));
  }
  const linePositions=()=>dom(query=>{
    const view=document.querySelector(query),text=view.firstChild,box=view.getBoundingClientRect();
    const range=document.createRange(),positions={};
    for(const line of text.data.matchAll(/BATCH-5-\d+(?= )/g)) {
      range.setStart(text,line.index);
      range.setEnd(text,line.index+1);
      const y=range.getBoundingClientRect().top-box.top;
      if(y>=20 && y<=view.clientHeight-20) positions[line[0]]=y;
    }
    return positions;
  },selector(log));
  const batch=async stage=>{
    if(stage>1) fs.writeFileSync(path.join(project,'stage-'+stage),'');
    await wait('日志收到批次 '+stage,async()=>(await read(log))?.includes('END-BATCH-'+stage));
  };
  await batch(1);
  await wait('初次查看落在日志底部',atBottom);
  const at=await point(log);
  await focus(log);
  const initial=await metrics();
  await batch(2);
  const followed=await metrics();
  assert.ok(followed.top>initial.top && followed.bottom<=1);
  assert.deepEqual([followed.outer,followed.focus],[initial.outer,log]);

  await scroll(()=>cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...at,deltaX:0,deltaY:-350}));
  await wait('真实滚轮上滚后暂停',async()=>(await read(follow))==='已暂停跟随');
  const paused=await metrics();
  assert.ok(paused.top<followed.top);
  await batch(3);
  await batch(4);
  const stillPaused=await metrics();
  assert.deepEqual([stillPaused.top,stillPaused.outer,stillPaused.focus],[paused.top,paused.outer,log]);
  assert.equal(await read(follow),'已暂停跟随');

  const pointer=await traceActivation('鼠标',async()=>{
    await mouse(button);
    await wait('点击回到最新',atBottom);
  });
  assert.ok(pointer.events.some(event=>event.type==='click' && event.target===button && event.trusted && event.detail===1));
  const resumed=await metrics();
  assert.equal(resumed.focus,button);
  await batch(5);
  await wait('首尾截断时继续跟随',atBottom);
  const trimmed=await read(log);
  assert.match(trimmed,/FIRST-OUTPUT/);
  assert.match(trimmed,/中间输出已省略/);
  assert.ok(trimmed.length<=65536 && trimmed.includes('END-BATCH-5'));
  const afterTrim=await metrics();
  assert.deepEqual([afterTrim.outer,afterTrim.focus],[resumed.outer,button]);

  await key('Tab',9);
  assert.equal((await metrics()).focus,log);
  await scroll(()=>key('PageUp',33));
  await wait('键盘上滚后暂停',async()=>(await read(follow))==='已暂停跟随');
  await click('verification-details-failed');
  await wait('切到旧记录',()=>read('verification-log-failed','tagName'));
  assert.equal(await read(log,'tagName'),undefined);
  assert.equal(await read('verification-log-failed'),oldLog);
  assert.equal(await read('verification-log-failed','scrollTop'),0);
  assert.equal(await read('verification-latest-failed','tagName'),undefined);
  await click('verification-details-'+active.id);
  await wait('回到运行记录时独立恢复跟随',atBottom);

  await point(log);
  await focus(log);
  await scroll(()=>key('PageUp',33));
  await wait('切换页签前暂停跟随',async()=>(await read(follow))==='已暂停跟随');
  await click('panel-tab-environment');
  await wait('切换页签隐藏验证面板',async()=>{
    const state=await panelState();
    return state.open==='true' && state.panelVisible && state.selected==='false' && state.paneMounted && !state.paneVisible;
  });
  await panel();
  await wait('切回验证页签从最新输出开始',atBottom);

  await point(log);
  await focus(log);
  await scroll(()=>key('PageUp',33));
  await wait('关闭前暂停跟随',async()=>(await read(follow))==='已暂停跟随');
  await click('panel-close');
  await wait('收起项目面板后卸载',async()=>{
    const state=await panelState();
    return state.open==='false' && !state.mounted && !state.paneMounted;
  });
  await panel();
  await wait('重新打开从最新输出开始',atBottom);

  await point(log);
  await focus(log);
  await scroll(()=>key('PageUp',33));
  await wait('键盘再次暂停',async()=>(await read(follow))==='已暂停跟随');
  const beforeTrim=await metrics();
  const positions=await linePositions();
  await batch(6);
  const pausedTrim=await metrics();
  assert.equal(await read(follow),'已暂停跟随');
  assert.ok(pausedTrim.top<beforeTrim.top);
  const newPositions=await linePositions();
  assert.ok(Object.keys(positions).length>0);
  for(const [line,y] of Object.entries(positions)) assert.ok(Math.abs(newPositions[line]-y)<=2,line+' 应留在原阅读位置');
  assert.deepEqual([pausedTrim.outer,pausedTrim.focus],[beforeTrim.outer,log]);
  // Capture the original CDP sequence at the failure point before testing Enter with its character event.
  const rawEnter=await traceActivation('Enter rawKeyDown/keyUp',async()=>{
    await focus(button);
    await key('Enter',13);
  });
  assert.ok(rawEnter.events.some(event=>event.type==='focusin' && event.target===button));
  const trustedButtonEvents=trace=>trace.events.filter(event=>event.target===button && event.trusted &&
    (event.key==='Enter' || event.type==='click'));
  assert.deepEqual(trustedButtonEvents(rawEnter).map(event=>event.type),['keydown','keyup']);
  assert.equal(rawEnter.after.buttonFocused,true);
  assert.equal(rawEnter.after.following,'已暂停跟随');
  assert.equal(rawEnter.after.bottom,pausedTrim.bottom);
  const completeEnter=await traceActivation('Enter rawKeyDown/char/keyUp',async()=>{
    await key('Enter',13,'\r');
    await wait('键盘回到最新',atBottom);
  });
  assert.deepEqual(trustedButtonEvents(completeEnter).map(event=>event.type),['keydown','keypress','click','keyup']);
  assert.equal(completeEnter.events.find(event=>event.type==='click' && event.target===button).detail,0);
  await batch(7);
  const keyboardResumed=await metrics();
  assert.equal(keyboardResumed.focus,button);
  assert.ok(keyboardResumed.bottom<=1 && keyboardResumed.overflow<=1);

  await batch(8);
  const done=await wait('原测试进程完成',async()=>(await records()).find(record=>record.id===active.id && record.state==='passed'));
  await wait('窗口收到完成记录',async()=>(await read('verification-status-'+active.id))==='通过');
  assert.equal(done.exitCode,0);
  assert.equal(await read(log),done.log);
  assert.equal(await read(follow,'tagName'),undefined);
  assert.equal((await metrics()).focus,button);
  await key('Tab',9);
  assert.equal((await metrics()).focus,log);
  await wait('完成后退出跟随控件',async()=>(await read(button,'tagName'))===undefined);
  assert.equal(fs.readFileSync(path.join(project,'test-count.txt'),'utf8'),'test\n');
  assert.equal((await records()).length,3);
  console.log('PASS · 真实项目测试日志：连续跟随、滚轮暂停、鼠标和键盘恢复、记录隔离、关闭重开、截断、窄窗、焦点与测试次数。');

  // Verify assertCount in the real Electron UI and Chromium LocalBrowser:
  // selection, validation (rejecting empty/invalid without defaulting to 0), 0/1(hidden)/3(mixed), display, rerun, invalid selector, mismatch.
  const setField=(id,val)=>dom((query,next)=>{
    const node=document.querySelector(query);
    if(!node) throw new Error('missing field '+query);
    const proto=node.tagName==='SELECT'?HTMLSelectElement.prototype:node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(node,next);
    node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },selector(id),val);
  const server=http.createServer((_req,res)=>{
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    res.end(`<!doctype html><html><body>
      <div class="hidden-only" style="display:none">hidden</div>
      <ul class="list">
        <li class="card">one</li>
        <li class="card" style="display:none">two</li>
        <li class="card" hidden>three</li>
      </ul>
    </body></html>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address();
  const pageUrl=`http://127.0.0.1:${port}/`;
  try {
    await setField('verification-url',pageUrl);
    await wait('本机地址已写入',async()=>(await read('verification-url','value'))===pageUrl);
    await setField('verification-step-action-0','assertCount');
    await wait('界面切换为断言数量输入',async()=>(await read('verification-step-action-0','value'))==='assertCount' && (await read('verification-step-value-0','tagName'))==='INPUT');
    const countHint=await dom(query=>{
      const node=document.querySelector(query);
      return node?{text:node.textContent,visible:Boolean(node.checkVisibility({visibilityProperty:true}))}:null;
    },selector('verification-step-count-hint-0'));
    assert.ok(countHint?.visible && countHint.text.includes('统计所有匹配元素') && countHint.text.includes('隐藏元素'),JSON.stringify(countHint));
    await setField('verification-step-selector-0','.empty-item');
    await wait('步骤 1 选择器已写入',async()=>(await read('verification-step-selector-0','value'))==='.empty-item');
    for(const invalid of ['','-1','1.5','abc']) {
      await setField('verification-step-value-0',invalid);
      await wait('非法数量禁用提交 '+invalid,async()=>(await read('verification-step-value-0','value'))===invalid && (await read('verification-browser-run','disabled'))===true);
    }
    await setField('verification-step-value-0','0');
    await wait('期望数量 0 允许提交',async()=>(await read('verification-browser-run','disabled'))===false);

    await click('verification-add-step');
    await wait('步骤 2 已添加',()=>read('verification-step-action-1','tagName'));
    await setField('verification-step-action-1','assertCount');
    await wait('步骤 2 切换为断言数量',async()=>(await read('verification-step-value-1','tagName'))==='INPUT');
    await setField('verification-step-selector-1','.hidden-only');
    await setField('verification-step-value-1','1');
    await wait('步骤 2 参数已写入',async()=>(await read('verification-step-selector-1','value'))==='.hidden-only' && (await read('verification-step-value-1','value'))==='1');

    await click('verification-add-step');
    await wait('步骤 3 已添加',()=>read('verification-step-action-2','tagName'));
    await setField('verification-step-action-2','assertCount');
    await wait('步骤 3 切换为断言数量',async()=>(await read('verification-step-value-2','tagName'))==='INPUT');
    await setField('verification-step-selector-2','.card');
    await setField('verification-step-value-2','3');
    await wait('三步配置就绪允许提交',async()=>(await read('verification-step-selector-2','value'))==='.card' && (await read('verification-step-value-2','value'))==='3' && (await read('verification-browser-run','disabled'))===false);

    await click('verification-browser-run');
    const firstBrowser=await wait('浏览器数量断言通过',async()=>(await records()).find(record=>record.kind==='browser' && record.state==='passed'));
    assert.deepEqual(firstBrowser.steps,[
      {action:'assertCount',selector:'.empty-item',value:0},
      {action:'assertCount',selector:'.hidden-only',value:1},
      {action:'assertCount',selector:'.card',value:3},
    ]);
    assert.deepEqual(firstBrowser.results.map(item=>[item.selector,item.expectedCount,item.actualCount,item.state]),[
      ['.empty-item',0,0,'passed'],
      ['.hidden-only',1,1,'passed'],
      ['.card',3,3,'passed'],
    ]);
    await wait('界面展示数量断言结果',async()=>(await read('verification-result-'+firstBrowser.id+'-0'))?.includes('期望数量 0'));
    for(const [idx,sel,exp,act] of [[0,'.empty-item',0,0],[1,'.hidden-only',1,1],[2,'.card',3,3]]) {
      const text=await read('verification-result-'+firstBrowser.id+'-'+idx);
      assert.ok(text.includes('断言数量') && text.includes(sel) && text.includes('期望数量 '+exp) && text.includes('实际数量 '+act),text);
    }

    await wait('重跑按钮可用',async()=>(await read('verification-rerun-'+firstBrowser.id,'disabled'))===false);
    await click('verification-rerun-'+firstBrowser.id);
    const rerunBrowser=await wait('重跑保留数量断言配置并再次通过',async()=>(await records()).find(record=>record.kind==='browser' && record.id!==firstBrowser.id && record.state==='passed'));
    assert.deepEqual(rerunBrowser.steps,firstBrowser.steps);
    assert.deepEqual(rerunBrowser.results.map(item=>[item.expectedCount,item.actualCount]),[[0,0],[1,1],[3,3]]);
    await wait('重跑收尾完成',async()=>(await read('verification-rerun-'+rerunBrowser.id,'disabled'))===false);

    // Real Chromium invalid selector and mismatch failure
    const invalidSel=await dom(url=>window.agentDeck.verifyProject({
      threadId:'logs',runId:'log-run',kind:'browser',url,steps:[{action:'assertCount',selector:'???',value:0}],
    }),pageUrl);
    assert.equal(invalidSel.state,'failed');
    assert.match(invalidSel.error,/CSS 选择器格式无效/);
    assert.deepEqual(invalidSel.steps,[{action:'assertCount',selector:'???',value:0}]);

    const mismatch=await dom(url=>window.agentDeck.verifyProject({
      threadId:'logs',runId:'log-run',kind:'browser',url,steps:[{action:'assertCount',selector:'.card',value:0}],
    }),pageUrl);
    assert.equal(mismatch.state,'failed');
    assert.match(mismatch.error,/期望 0.*实际 3/);
    assert.equal(mismatch.results[0].expectedCount,0);
    assert.equal(mismatch.results[0].actualCount,3);
    await wait('界面展示数量不符的期望与实际数量',async()=>{
      const text=await read('verification-result-'+mismatch.id+'-0');
      return text?.includes('期望数量 0') && text?.includes('实际数量 3');
    });
    console.log('PASS · 浏览器数量断言：0/1(隐藏)/多元素匹配、非法数量拒绝、结果展示、重跑保留、非法选择器与数量不符。');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve=>server.close(resolve));
  }
}

verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
