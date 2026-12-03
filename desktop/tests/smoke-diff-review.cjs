'use strict';

// Exercises rework submission, saved navigation and the pending board in a Windows renderer.
const assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {getTaskBoard}=require('../core/task-board.cjs');
const {diffRows,stepChanges}=require('../core/diff-lines.cjs');
const {resolveDiffReview}=require('../core/diff-review.cjs');

const prefix='agentdeck-review-ui-';
const file='src/search.js';
const patch=['--- a/'+file,'+++ b/'+file,'@@ -4,2 +4,3 @@',' previous context','-old search','+new search','+retain state'].join('\n');
const tasks=[{id:'shop',project:'C:/shop',runs:[
  {id:'queued',prompt:'等待任务',state:'queued'},
  {id:'validating',prompt:'校验任务',state:'completed',verifications:[{id:'failed-test',kind:'test',scriptId:'test',state:'failed'}]},
]},{id:'portal',project:'C:/portal',runs:[{id:'failed',prompt:'失败任务',state:'interrupted',steps:[{id:'role-step',state:'interrupted'}]}]}];

function historyFixture() {
  const project='C:/shop';
  const role={id:'developer',name:'开发',provider:'codex',access:'write'};
  const step=(id,diff,files=[file])=>({id,diff,files,roleName:role.name,roleId:role.id,provider:role.provider,access:'write',state:'completed',output:'完成'});
  const longBlock=label=>['--- a/'+file,'+++ b/'+file,'@@ -1,250 +1,250 @@',
    ...Array.from({length:250},(_,i)=>' context '+i),'@@ -280,2 +280,2 @@','-'+label,'+replacement',' shared context'].join('\n');
  const main=step('original-writer',[longBlock('first block'),longBlock('second block')].join('\n'),['other.js',file]);
  const alternate=step('alternate-writer',longBlock('alternate run'));
  const absent=step('absent-writer','',[]);
  const other={...step('other-writer',longBlock('same run different writer')),roleId:'maintainer',roleName:'维护'};
  const run=(id,steps,source)=>({id,steps,source,createdAt:1800000000000,state:'completed',prompt:id});
  const source=(runId,step,block)=>{
    const patch=stepChanges(step,project).get(file)[block];
    const hunk=diffRows(patch).find(row=>row.before===280).hunk;
    const selection={file,block,hunk,side:'before',startLine:280,endLine:281,note:'核对原记录。',
      lines:diffRows(patch).filter(row=>row.hunk===hunk && row.before!==undefined).map(row=>row.text),
      patchKey:createHash('sha256').update(patch).digest('hex')};
    const {instruction,lines,...anchor}=resolveDiffReview({step,project,selection});
    return {kind:'diff-review',runId,stepId:step.id,...anchor};
  };
  const exact=source('original',main,1);
  const {block,hunk,patchKey,...legacy}=exact;
  const runs=[run('original',[main,other]),run('alternate',[alternate]),run('absent',[absent,other]),
    run('exact-review',[],exact),run('alternate-review',[],source('alternate',alternate,0)),
    run('legacy-review',[],legacy),run('stale-review',[],{...exact,patchKey:'0'.repeat(64)}),
    run('absent-review',[],{...exact,runId:'absent',stepId:absent.id})];
  return {project,roles:[role],tools:[],automations:{rules:[]},threads:[
    {id:'history',project,title:'返工历史',createdAt:1800000000000,updatedAt:1800000000000,runs}
  ]};
}

async function launch() {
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
    const {buildUI}=await import('../scripts/build-ui.mjs');
    const historyDir=path.join(dir,'history');
    await buildUI(historyDir);
    const html=path.join(historyDir,'index.html');
    fs.writeFileSync(html,fs.readFileSync(html,'utf8').replace('<script src="./ui.js"','<script src="./history.js"></script><script src="./ui.js"'));
    fs.writeFileSync(path.join(historyDir,'history.js'),`
      window.reviewCalls=0;
      window.historyFixture=${JSON.stringify(historyFixture())};
      window.agentDeck={
        snapshot:async()=>structuredClone(window.historyFixture),
        subscribe:()=>()=>{},
        reviewDiff:async()=>{window.reviewCalls++;throw new Error('查看历史不应触发返工');},
      };
    `);
    const env={...process.env,AGENTDECK_REVIEW_UI_OWNER:marker};
    delete env.ELECTRON_RUN_AS_NODE;
    const child=spawnSync(require('electron'),[__filename,'--user-data-dir='+path.join(dir,'profile')],{env,stdio:'inherit',windowsHide:true,timeout:55000});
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

    await win.loadFile(path.join(dir,'history','index.html'));
    const testId=id=>'[data-testid="'+id+'"]';
    const marked='[data-review-located="true"]';
    async function openHistory(runId,origin,step) {
      const button=testId('diff-review-origin-'+runId);
      await wait('已保存的返工入口 '+runId,()=>read(button));
      await click(button);
      await wait('原任务、步骤、文件 '+runId,async()=>(
        await read(testId('diff-run'),'value')===origin &&
        await read(testId('diff-step'),'value')===step &&
        await read(testId('diff-file'),'value')===file));
    }
    const highlighted=()=>dom(selector=>Array.from(document.querySelectorAll(selector),gutter=>({
      side:gutter.dataset.side,line:Number(gutter.dataset.line),text:gutter.parentElement.querySelector('.diff-review-line-text').textContent.trim(),
      block:Array.from(document.querySelectorAll('.project-patch')).indexOf(gutter.closest('.project-patch')),
    })),marked);
    await openHistory('exact-review','original','original-writer');
    await wait('展开 240 行后的选区并滚动到可见区域',()=>dom(selector=>{
      const gutter=document.querySelector(selector),pane=document.querySelector('.project-diff-content');
      if(!gutter || !pane?.scrollTop) return false;
      const target=gutter.getBoundingClientRect(),viewport=pane.getBoundingClientRect();
      return target.top>=viewport.top && target.bottom<=viewport.bottom;
    },marked));
    assert.deepEqual(await highlighted(),[
      {side:'before',line:280,text:'-second block',block:1},
      {side:'before',line:281,text:'shared context',block:1},
    ]);
    assert.equal(await read('dialog[open]'),undefined);

    await openHistory('alternate-review','alternate','alternate-writer');
    await wait('同名文件的另一轮差异定位',async()=> (await highlighted())[0]?.text==='-alternate run');
    assert.equal((await highlighted()).length,2);
    for(const id of ['legacy-review','stale-review']) {
      await openHistory(id,'original','original-writer');
      assert.equal(await dom(()=>document.querySelectorAll('.project-patch').length),2);
      await dom(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      assert.deepEqual(await highlighted(),[]);
    }

    await openHistory('absent-review','absent','absent-writer');
    assert.match(await read(testId('diff-content')),/原步骤未记录此文件的差异/);
    assert.equal(await read('.project-patch'),undefined);
    assert.deepEqual(await highlighted(),[]);
    await dom(selector=>{
      const select=document.querySelector(selector);
      select.value='other-writer';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    },testId('diff-step'));
    await wait('手动选择其他步骤后可继续查看',()=>read('.project-patch'));
    assert.equal(await read(testId('diff-step'),'value'),'other-writer');
    assert.deepEqual(await highlighted(),[]);
    assert.equal(await dom(()=>window.reviewCalls),0);
    console.log('差异返工提交、历史定位与待办看板 Windows 窗口验证通过');
  } finally {win.destroy();}
}

if(process.versions.electron) exercise().then(()=>require('electron').app.exit(0),error=>{console.error(error);require('electron').app.exit(1);});
else launch().catch(error=>{console.error(error);process.exitCode=1;});
