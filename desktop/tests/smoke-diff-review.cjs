'use strict';

// Exercises the reviewer and pending board in an invisible Windows renderer.
const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {getTaskBoard}=require('../core/task-board.cjs');

const prefix='agentdeck-review-ui-';
const file='src/search.js';
const patch=['--- a/'+file,'+++ b/'+file,'@@ -4,2 +4,3 @@',' previous context','-old search','+new search','+retain state'].join('\n');
const tasks=[{id:'shop',project:'C:/shop',runs:[
  {id:'queued',prompt:'等待任务',state:'queued'},
  {id:'validating',prompt:'校验任务',state:'completed',verifications:[{id:'failed-test',kind:'test',scriptId:'test',state:'failed'}]},
]},{id:'portal',project:'C:/portal',runs:[{id:'failed',prompt:'失败任务',state:'interrupted',steps:[{id:'role-step',state:'interrupted'}]}]}];

function launch() {
  const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),prefix));
  const owner=path.join(dir,'owner'),marker=randomUUID();
  fs.writeFileSync(owner,marker,{flag:'wx'});
  try {
    const contents=`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import DiffPatch from './desktop/ui/DiffPatch.jsx';
      import TaskBoard from './desktop/ui/TaskBoard.jsx';
      import './desktop/ui/plugins.css';
      import './desktop/ui/preview.css';
      window.calls=[];
      const review={file:${JSON.stringify(file)},block:1,roleName:'开发',onSubmit:async input=>{
        window.calls.push(input);
        if(window.calls.length===1) throw new Error('差异已更新');
      }};
      const board={taskBoard:async()=>${JSON.stringify(getTaskBoard(tasks))}};
      createRoot(document.querySelector('#root')).render(<><DiffPatch text={${JSON.stringify(patch)}} review={review}/>
        <TaskBoard api={board} onOpen={row=>window.opened=row}/></>);
    `;
    require('esbuild').buildSync({stdin:{contents,loader:'jsx',resolveDir:path.join(__dirname,'../..')},bundle:true,outfile:path.join(dir,'fixture.js')});
    fs.writeFileSync(path.join(dir,'index.html'),'<meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><div id="root"></div><script src="fixture.js"></script>');
    const env={...process.env,AGENTDECK_REVIEW_UI_OWNER:marker};
    delete env.ELECTRON_RUN_AS_NODE;
    const child=spawnSync(require('electron'),[__filename,'--user-data-dir='+path.join(dir,'profile')],{env,stdio:'inherit',windowsHide:true,timeout:30000});
    if(child.error) throw child.error;
    assert.equal(child.status,0,'差异返工窗口回归失败');
  } finally {
    const real=fs.realpathSync(dir);
    if(path.dirname(real)===fs.realpathSync(os.tmpdir()) && path.basename(real).startsWith(prefix) && fs.readFileSync(owner,'utf8')===marker) {
      fs.rmSync(real,{recursive:true,force:true,maxRetries:6,retryDelay:100});
    }
  }
}

async function exercise() {
  const {app,BrowserWindow}=require('electron');
  const profile=app.commandLine.getSwitchValue('user-data-dir'),dir=path.dirname(profile);
  assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));
  assert.ok(path.basename(dir).startsWith(prefix));
  assert.equal(fs.readFileSync(path.join(dir,'owner'),'utf8'),process.env.AGENTDECK_REVIEW_UI_OWNER);
  app.setPath('userData',profile);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win=new BrowserWindow({show:false,width:850,height:620,webPreferences:{sandbox:true,backgroundThrottling:false}});
  try {
    await win.loadFile(path.join(dir,'index.html'));
    const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
    async function wait(name,read) {
      const end=Date.now()+5000;
      while(Date.now()<end) {const value=await read();if(value) return value;await delay(30);}
      throw new Error('等待超时：'+name);
    }
    const read=(selector,key='textContent')=>dom((selector,key)=>document.querySelector(selector)?.[key],selector,key);
    const click=selector=>dom(selector=>document.querySelector(selector).click(),selector);
    const type=(selector,value)=>dom((selector,value)=>{
      const field=document.querySelector(selector);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
      field.dispatchEvent(new Event('input',{bubbles:true}));
    },selector,value);

    await wait('选行按钮',()=>read('[data-testid="diff-review-open"]'));
    await click('[data-side="after"][data-line="5"]');
    await wait('返工留言窗口',()=>read('[data-testid="diff-review-dialog"]','open'));
    await type('[data-testid="diff-review-last"]','6');
    await type('[data-testid="diff-review-note"]','核对搜索结果。');
    await click('[data-testid="diff-review-send"]');
    await wait('过期提示仍保留内容',async()=> (await read('dialog [role="alert"]'))==='差异已更新');
    assert.equal(await read('[data-testid="diff-review-note"]','value'),'核对搜索结果。');
    await click('[data-testid="diff-review-send"]');
    await wait('提交后关闭窗口',async()=>!await read('[data-testid="diff-review-dialog"]','open'));
    const sent=await dom(()=>window.calls);
    assert.equal(sent.length,2);
    assert.deepEqual(sent[1],{hunk:2,side:'after',startLine:5,endLine:6,file,block:1,lines:['new search','retain state'],
      note:'核对搜索结果。',patchKey:createHash('sha256').update(patch).digest('hex')});

    await wait('看板已载入',()=>read('[data-testid="task-board-row-failed"]'));
    await click('[data-testid="task-board-status-action"]');
    assert.equal(await read('[data-testid="task-board-row-queued"]'),undefined);
    await click('[data-testid="task-board-row-failed"]');
    assert.equal(await dom(()=>window.opened.stepId),'role-step');
    await click('[data-testid="task-board-row-validating"]');
    assert.equal(await dom(()=>window.opened.recordId),'failed-test');
    console.log('差异返工与待办看板实机组件验证通过');
  } finally {win.destroy();}
}

if(process.versions.electron) exercise().then(()=>require('electron').app.exit(0),error=>{console.error(error);require('electron').app.exit(1);});
else launch();
