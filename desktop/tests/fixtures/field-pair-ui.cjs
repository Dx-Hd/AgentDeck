'use strict';

const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {channel}=require('node:diagnostics_channel');
const {computeDisplayBounds,parseDisplayConfig,resolveTargetDisplay}=require('./windows-ui-display.cjs');
const {receiverIO,openReceiver,showVerified}=require('../../scripts/verify-relay-field-target.cjs');
const {consoleIO,openSource}=require('../../scripts/field-pair-panel.cjs');

// Browser form posts carry a different Origin under a no-referrer policy.
// Test both real HTML documents, independently of Node fetch tests.
module.exports=async function fieldPairUI({win,wait}) {
  const {BrowserWindow,screen}=require('electron');
  const config=parseDisplayConfig(),target=resolveTargetDisplay(screen,config.displayId??screen.getDisplayMatching(win.getBounds()).id);
  const client=new BrowserWindow({...computeDisplayBounds({width:820,height:600},target.workArea),
    show:false,focusable:false,skipTaskbar:true,autoHideMenuBar:true,
    webPreferences:{partition:'ad-pair-'+randomUUID(),sandbox:true,contextIsolation:true,nodeIntegration:false,
      webSecurity:true,disableDialogs:true,backgroundThrottling:false,spellcheck:false}});
  const web=client.webContents;
  const seen=[],read=channel('http.server.request.start'),origins=new Set(),stop=new AbortController();
  const observe=({request:req,response:res})=>{
    const host='http://'+req.headers.host;
    if(req.method!=='POST' || !origins.has(host)) return;
    const event={sameOrigin:req.headers.origin===host,status:0};
    res.once('finish',()=>{event.status=res.statusCode;});
    seen.push(event);
  };
  read.subscribe(observe);
  const state={name:'回环测试',sha:'a'.repeat(64),logs:[],received:new Set(),count:0,round:0};
  const display={logs:[]},io=receiverIO(display,stop.signal);
  const source=consoleIO(state,stop.signal);
  let targetUI,sourceUI;
  try {
    targetUI=await openReceiver({port:0,base:'/'+randomBytes(20).toString('hex')},display,()=>assert.fail('不能错误停止'));
    sourceUI=await openSource(state,()=>assert.fail('不能错误停止'),true);
    for(const site of [targetUI,sourceUI]) origins.add(new URL(site.url).origin);
    web.session.webRequest.onBeforeRequest((details,respond)=>respond({cancel:!origins.has(new URL(details.url).origin)}));
    client.showInactive();
    async function post(url,name,value,caption) {
      await web.loadURL(url);
      assert.ok(client.isVisible() && !client.isFocused());
      assert.equal(screen.getDisplayMatching(client.getBounds()).id,target.id);
      const previous=seen.length;
      const form=await web.executeJavaScript('('+((name,value)=>{
        const field=document.querySelector('input[name="'+name+'"]');
        field.value=value;
        const submit=field.form.querySelector('button');
        if(!submit.getClientRects().length) throw Error('表单不可见');
        setTimeout(()=>submit.click(),20);
        return submit.textContent;
      }).toString()+')('+JSON.stringify(name)+','+JSON.stringify(value)+')');
      assert.equal(form,caption);
      const result=await wait('确认表单接收状态',()=>seen[previous]?.status && seen[previous]);
      assert.deepEqual(result,{sameOrigin:true,status:303});
      await wait('确认表单跳转',()=>!web.isLoading() && web.getURL()===url);
    }
    for(const round of [1,2]) {
      const pin='12345-ABCD-EFGH-JKLM-NPQR-STUV';
      io.showPin(round,pin);
      io.progress('已配对');
      const gate=io.readProof(round);
      gate.catch(()=>{});
      const proof=randomBytes(8).toString('hex').toUpperCase();
      await post(targetUI.url,'proof',proof,round===1?'确认接管':'确认拒收');
      assert.equal(await gate,proof);
      const entered=source.readPin(round);
      entered.catch(()=>{});
      await post(sourceUI.url,'pin',pin,'确认连接');
      assert.equal(await entered,pin);
    }
    assert.equal(seen.length,4);
    console.log('PASS 电脑两端的实际 Chromium 表单两轮均携带正确来源，接管和拒收各一次。');
    // Simulate the verified UI state only. The browser must navigate via
    // its existing refresh, without a test-driven reload or another POST.
    const closed=[];
    for(const [panel,view,label] of [[sourceUI,state,'来源电脑'],[targetUI,display,'接收电脑']]) {
      await web.loadURL(panel.url);
      assert.equal(await web.executeJavaScript('document.querySelector("meta[http-equiv=refresh]")?.content'),'2');
      closed.push(showVerified(view).then(()=>panel.close()));
      await wait(label+'自动显示核对结果',()=>!web.isLoading() && web.getTitle()==='AgentDeck · 验收完成');
      assert.equal(web.getURL(),panel.url);
      const final=await web.executeJavaScript('({text:document.body.innerText,controls:document.querySelectorAll("meta[http-equiv=refresh],form,input,button").length})');
      assert.ok(final.text.includes(label+'验收完成') && final.text.includes('已保存'));
      assert.doesNotMatch(final.text,/短码|指纹/);
      assert.equal(final.controls,0);
    }
    await Promise.all(closed);
    sourceUI=targetUI=null;
    assert.equal(await web.executeJavaScript('document.title'),'AgentDeck · 验收完成');
    assert.equal(seen.length,4);
    console.log('PASS 模拟双端核验完成后，两张控制页自动转为静态结果，停服后仍可读，无额外提交。');
  } finally {
    stop.abort();
    read.unsubscribe(observe);
    if(!client.isDestroyed()) client.destroy();
    await Promise.all([targetUI?.close(),sourceUI?.close()]);
  }
};
