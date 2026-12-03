'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const net=require('node:net');
const path=require('node:path');
const {spawn,spawnSync}=require('node:child_process');

async function nativeRestart({bundle,profile,project,env,wait,check}) {
  const exe=fs.realpathSync(path.join(bundle,'../..','AgentDeck.exe'));
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs')),{Automations}=require(path.join(bundle,'desktop/core/automations.cjs'));
  const store=new Store(path.join(profile,'workspace.sqlite'));let rule;
  try {
    rule=await new Automations({store}).save({name:'测试配置的远期占位',enabled:true,roleId:'reviewer',text:'隔离配置的后台启动验证',project,schedule:{type:'interval',minutes:43200}});
    assert.ok(rule.nextAt>Date.now()+25*86400000);
  }finally{store.close();}
  const port=await new Promise((resolve,reject)=>{
    const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});
  });
  const endpoint='http://127.0.0.1:'+port;
  const child=spawn(exe,['--background','--user-data-dir='+profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port],
    {env:{...env,AGENTDECK_DATA_DIR:profile},windowsHide:true,stdio:['ignore','pipe','pipe']});
  let trace='';for(const s of [child.stdout,child.stderr])s.on('data',x=>{trace=(trace+x).slice(-1400);});
  const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  let ws;
  try {
    const page=await wait('正式 EXE 的隐藏主窗口',async()=>{
      if(child.exitCode!==null||child.signalCode)throw Error('发行程序提前退出 '+trace);
      try{return (await fetch(endpoint+'/json/list',{signal:AbortSignal.timeout(900)}).then(r=>r.json())).find(t=>t.type==='page' && t.url.endsWith('/compiled/index.html'));}
      catch{return false;}
    },25000);
    assert.equal(fs.realpathSync(require('node:url').fileURLToPath(page.url)).toLowerCase(),fs.realpathSync(path.join(bundle,'desktop/compiled/index.html')).toLowerCase());
    ws=new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
    let n=0;const pending=new Map();
    ws.addEventListener('message',event=>{
      const reply=JSON.parse(event.data),entry=pending.get(reply.id);if(!entry)return;pending.delete(reply.id);clearTimeout(entry.timer);
      const err=reply.error?.message || reply.result?.exceptionDetails?.exception?.description || reply.result?.exceptionDetails?.text;
      if(err)entry.reject(Error(err));else entry.resolve(reply.result?.result?.value);
    });
    const dom=(fn,...args)=>new Promise((resolve,reject)=>{
      const id=++n,timer=setTimeout(()=>{pending.delete(id);reject(Error('发行窗口调试超时'));},8000);pending.set(id,{resolve,reject,timer});
      ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',awaitPromise:true,returnByValue:true,userGesture:true}}));
    });
    await wait('发行程序的限定 API 与界面',async()=>{try{return await dom(()=>Boolean(window.agentDeck?.snapshot&&document.querySelector('[data-testid="new-thread"]')));}
      catch(e){if(/context|navigat/i.test(e.message))return false;throw e;}});
    const shell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
    const checkWindow=spawnSync(shell,['-NoProfile','-NonInteractive','-Command','(Get-Process -ErrorAction Stop -Id '+child.pid+').MainWindowHandle.ToInt64()'],{windowsHide:true,encoding:'utf8',timeout:6500});
    assert.equal(checkWindow.status,0,checkWindow.stderr);assert.equal(checkWindow.stdout.trim(),'0','后台模式不可弹出主窗口');
    const result=await check(dom,exe,page.url);
    await dom(id=>window.agentDeck.toggleAutomation({id,enabled:false}),rule.id);
    assert.ok((await fetch(endpoint+'/json/close/'+encodeURIComponent(page.id))).ok);
    await wait('正式发行程序正常退出',()=>child.exitCode!==null,12000);assert.equal(await exit,0);return result;
  }catch(e){console.error('原生发行进程诊断',trace);throw e;}
  finally{ws?.close();if(child.exitCode===null&&!child.signalCode)child.kill();await exit.catch(()=>{});}
}
module.exports={nativeRestart};
