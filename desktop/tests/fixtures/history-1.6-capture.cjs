'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');

// The shared native restart harness owns the random port. Find only its direct
// child with the exact binary, profile and packaged renderer before taking PNGs.
async function captureFor(exe,profile,page) {
  const shell=path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe');
  const query='Get-CimInstance Win32_Process -Filter "ParentProcessId = '+process.pid+' AND Name = \'AgentDeck.exe\'" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress';
  const result=spawnSync(shell,['-NoProfile','-NonInteractive','-Command',query],{windowsHide:true,encoding:'utf8',timeout:12000});
  assert.equal(result.status,0,result.stderr);
  const rows=[JSON.parse(result.stdout)].flat();
  const own=rows.find(item=>item.ExecutablePath?.toLowerCase()===exe.toLowerCase() && item.CommandLine?.includes(profile));
  assert.ok(own,'Unable to identify the isolated release process');
  const port=Number(/--remote-debugging-port=(\d+)/.exec(own.CommandLine)?.[1]);assert.ok(port>0 && port<65536);
  const targets=await fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json());
  const target=targets.find(t=>t.type==='page' && t.url===page);assert.ok(target);
  const ws=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});});
  const pending=new Map();let next=0;
  ws.addEventListener('message',event=>{
    const packet=JSON.parse(event.data),entry=pending.get(packet.id);if(!entry)return;
    clearTimeout(entry.timer);pending.delete(packet.id);
    if(packet.error)entry.reject(Error(packet.error.message));else entry.resolve(packet.result);
  });
  function send(method,params,timeout=8500) {
    return new Promise((resolve,reject)=>{
      const id=++next;
      const timer=setTimeout(()=>{pending.delete(id);reject(Error(method+' timeout'));},timeout);
      pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));
    });
  }
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await send('Page.setWebLifecycleState',{state:'active'});
  await send('Emulation.setDeviceMetricsOverride',{width:1324,height:831,deviceScaleFactor:1,mobile:false});
  let method='';
  return {pid:own.ProcessId,close:()=>ws.close(),async png(file){
    let bytes;
    if(method!=='renderer-dom'){
      for(const options of [{fromSurface:true,captureBeyondViewport:true},{fromSurface:false}]){
        try {
          const result=await send('Page.captureScreenshot',{format:'png',...options},2000);
          const image=Buffer.from(result.data,'base64');
          if(image.length>7000 && image.readUInt32BE(16)>=1000){method='native-screenshot';bytes=image;break;}
        }catch{/* A never-shown Electron window may lack a raster surface. */}
      }
    }
    if(!bytes){
      method='renderer-dom';file=file.replace(/\.png$/,'.json');
      const state=await send('Runtime.evaluate',{expression:'JSON.stringify({selected:document.querySelector(".history-item[aria-current=page]")?.textContent,sidebarSearch:document.querySelector(".history-search input")?.value,projects:Array.from(document.querySelectorAll("[data-testid=project-group]"),group=>({project:group.dataset.project,shown:group.querySelectorAll(".history-item").length,matchingTitles:document.querySelector(".history-search input")?.value?Array.from(group.querySelectorAll(".history-item"),item=>item.textContent):undefined})),body:document.querySelector("main")?.innerText,panel:document.querySelector(".project-panel")?.innerText,viewport:[innerWidth,innerHeight]})',returnByValue:true});
      const data=JSON.parse(state.result.value);assert.ok(data.body && data.viewport.length===2);
      bytes=Buffer.from(JSON.stringify(data,null,2)+'\n');fs.writeFileSync(file,bytes);
      return {file:path.basename(file),method,sha256:createHash('sha256').update(bytes).digest('hex')};
    }
    assert.ok(bytes.length>7000,'Empty Chromium render');
    assert.equal(bytes.toString('ascii',1,4),'PNG');
    fs.writeFileSync(file,bytes);
    return {file:path.basename(file),method,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),sha256:createHash('sha256').update(bytes).digest('hex')};
  }};
}

module.exports={captureFor};
