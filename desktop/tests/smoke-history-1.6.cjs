'use strict';

// node desktop/tests/smoke-history-1.6.cjs <release resources/app> <evidence directory>
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {DatabaseSync}=require('node:sqlite');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');
const {seed,sha}=require('./fixtures/history-1.6-data.cjs');
const {captureFor}=require('./fixtures/history-1.6-capture.cjs');

const reportName='Windows 历史界面与 IPC 验收.json';
async function wait(label,fn,ms=22000) {
  const end=Date.now()+ms;
  do {const result=await fn();if(result)return result;await delay(65);} while(Date.now()<end);
  throw Error('等待超时：'+label);
}
function requests(folder) {
  const file=path.join(folder,'requests.jsonl');
  return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
}
function releaseHashes(bundle) {
  const directory=path.join(bundle,'desktop/core');
  const core=fs.readdirSync(directory).filter(name=>/workspace|history/.test(name)&&name.endsWith('.cjs'));
  const files=['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css','desktop/core/engine.cjs','desktop/core/store.cjs',...core.map(name=>'desktop/core/'+name)];
  return Object.fromEntries(files.map(file=>[file,sha(fs.readFileSync(path.join(bundle,file)))]));
}

function controls(dom) {
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  async function click(id) {
    await wait(id,()=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return el?.getClientRects().length && !el.disabled;},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  }
  async function field(id,value) {
    await wait(id,()=>visible(id));
    await dom((id,value)=>{
      const el=document.querySelector('[data-testid="'+id+'"]');el.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
    },id,value);
  }
  const has=(id,value)=>dom((id,value)=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.innerText.includes(value)),id,value);
  async function select(archive) {
    if(!await visible('thread-'+archive.id))await search(archive.title);
    await click('thread-'+archive.id);
    await wait(archive.title,()=>has('reply-'+archive.stepId,archive.body));
  }
  async function search(text) {
    if(!await visible('project-search'))await click('project-search-toggle');
    await field('project-search',text);
  }
  async function archiveEvidence(archive,capture,stage,report) {
    await select(archive);
    const reply='reply-'+archive.stepId;
    if(!await has(reply,archive.tail)){
      const clicked=await dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');
        const button=Array.from(el.querySelectorAll('button')).find(b=>b.textContent.includes('展开完整回复'));if(button)button.click();return Boolean(button);},reply);
      assert.ok(clicked,'旧长回复缺少展开入口');await wait('长回复的最后一行',()=>has(reply,archive.tail));
    }
    assert.ok(await has('delivery-receipt',archive.receipt));
    if(!await visible('panel-tab-diff'))await click('toggle-inspector');
    await click('panel-tab-diff');
    if(await visible('diff-run'))await field('diff-run',archive.runId);
    await wait('原文件差异',()=>has('diff-content',archive.diff));
    if(capture)report.uiEvidence.push(await capture.png(path.join(stage,'02-旧任务的文件差异.png')));
    await click('open-verification-'+archive.runId);
    await wait('原脚本验证记录',()=>visible('verification-record-'+archive.recordId));
    if(!await visible('verification-log-'+archive.recordId))await click('verification-details-'+archive.recordId);
    await wait('原测试日志',()=>has('verification-log-'+archive.recordId,archive.verification));
    assert.ok(await has('verification-status-'+archive.recordId,'通过'));
    if(capture)report.uiEvidence.push(await capture.png(path.join(stage,'03-旧任务的交付复核和验证日志.png')));
  }
  return {click,field,visible,select,search,has,archiveEvidence};
}

// Inspect payloads in the actual isolated renderer. Only small statistics and
// fingerprints travel over the test debugger, outside the measured production IPC.
async function inventory(dom,archives) {
  const result=await dom(async markers=>{
    const api=window.agentDeck;
    const encode=value=>new TextEncoder().encode(value).byteLength;
    const tags=value=>[...new Set(Array.from(value.matchAll(/\bH16(?:PROMPT|BODY|TAIL|DIFF|REVIEW|CHECK|LOG)-(\d{3})-\d+/g),m=>m[1]))];
    const sum=async(apiCall,kind)=>{
      const start=performance.now(),value=await apiCall(),received=performance.now(),json=JSON.stringify(value);
      return {bytes:encode(json),ipcMs:Math.round((received-start)*100)/100,markers:tags(json),count:value.threads?.length,
        keys:kind==='workspace'?Object.keys(value.threads[0]||{}):undefined,revision:value.revision};
    };
    const legacy=await sum(()=>api.snapshot(),'legacy');
    const workspace=await sum(()=>api.workspaceState(),'workspace');
    const digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),n=>n.toString(16).padStart(2,'0')).join('');
    const details=[];
    for(const m of markers){
      const start=performance.now(),payload=await api.threadDetail({threadId:m.id}),received=performance.now();
      const run=payload.thread.runs.find(r=>r.id===m.runId),step=run?.steps.find(s=>s.id===m.stepId),json=JSON.stringify(payload);
      details.push({id:payload.thread.id,revision:payload.revision,bytes:encode(json),ipcMs:Math.round((received-start)*100)/100,markers:tags(json),
        outputSHA256:await digest(step.output),diffSHA256:await digest(step.diff),receipt:run.deliveryChecks.at(-1).detail,test:run.verifications.at(-1).log});
    }
    return {legacy,workspace,details};
  },archives);
  assert.equal(result.legacy.count,500);assert.equal(result.legacy.markers.length,500);
  assert.equal(result.workspace.count,500);assert.deepEqual(result.workspace.markers,[]);
  assert.ok(!result.workspace.keys.includes('runs'),'历史列表未剥离完整运行');
  assert.ok(result.workspace.bytes<result.legacy.bytes/10);
  for(const [i,detail] of result.details.entries()){
    const archive=archives[i];assert.equal(detail.id,archive.id);assert.deepEqual(detail.markers,[String(archive.index).padStart(3,'0')]);
    assert.equal(detail.outputSHA256,archive.outputSHA256);assert.equal(detail.diffSHA256,archive.diffSHA256);
    assert.ok(detail.receipt.includes(archive.receipt) && detail.test.includes(archive.verification));
  }
  return result;
}

// Observe each committed DOM change while the two old chats are switched. A
// loading state is fine; a prompt, step or reply from the other project is not.
function observe(dom,archives) {
  return dom(archives=>{
    const audit={events:[],mismatches:[],observations:0,loading:0};
    const projectId=new Map(archives.map(m=>[m.id,String(m.index).padStart(3,'0')]));
    const check=()=>{
      const selected=document.querySelector('.history-item[aria-current="page"]')?.dataset.testid?.slice(7);
      const current=projectId.get(selected);
      const transcript=document.querySelector('[data-testid="transcript"]');
      if(!current)return;
      audit.observations++;
      if(document.querySelector('[data-testid="chat-history-loading"]')?.getClientRects().length)audit.loading++;
      const panel=document.querySelector('.project-panel');
      const visibleText=(transcript?.getClientRects().length?transcript.innerText:'')+'\n'+(panel?.getClientRects().length?panel.innerText:'');
      const matches=visibleText.matchAll(/\bH16(?:PROMPT|BODY|TAIL|DIFF|REVIEW|CHECK|LOG)-(\d{3})-\d+/g);
      for(const match of matches)if(match[1]!==current && audit.mismatches.length<10)audit.mismatches.push({current,foreign:match[1]});
      const other=archives.find(m=>m.id!==selected);
      if(other && visibleText.includes(other.proof) && audit.mismatches.length<10)audit.mismatches.push({current,foreignProof:other.proof});
    };
    const observer=new MutationObserver(check);observer.observe(document.querySelector('#root') || document.body,{subtree:true,childList:true,attributes:true,characterData:true});
    const unsubscribe=window.agentDeck.subscribeWorkspace(event=>{
      const json=JSON.stringify(event);
      const markers=Array.from(json.matchAll(/\bH16(?:PROMPT|BODY|TAIL|DIFF|REVIEW|CHECK|LOG)-(\d{3})-\d+/g),m=>m[0]);
      const replyLeak=archives.some(m=>json.includes(m.proof));
      audit.events.push({revision:event.revision,thread:event.thread?.id,keys:Object.keys(event),bytes:new TextEncoder().encode(json).byteLength,
        forbidden:markers.slice(0,4),replyLeak,fullThread:Boolean(event.thread?.runs)||Object.hasOwn(event,'threads')});
    });
    window.history16Report=()=>{check();return audit;};
    window.history16Stop=()=>{observer.disconnect();unsubscribe();};
  },archives);
}

async function quickSwitch(dom,first,second) {
  for(const archive of [first,second]){
    const exposed=await dom(id=>Boolean(document.querySelector('[data-testid="thread-'+id+'"]')),archive.id);
    if(!exposed)await revealOlder(dom,archive);
  }
  const chosen=await dom(async(a,b)=>{
    const ids=[a,b];
    for(let i=0;i<8;i++){
      const row=document.querySelector('[data-testid="thread-'+ids[i%2]+'"]');
      if(!row)return false;row.click();await new Promise(resolve=>setTimeout(resolve,4));
    }
    return true;
  },first.id,second.id);assert.ok(chosen);
}

async function revealOlder(dom,old) {
  const counts=await dom(()=>({total:document.querySelectorAll('.history-item').length,groups:document.querySelectorAll('[data-testid="project-group"]').length}));
  assert.equal(counts.groups,6);assert.ok(counts.total>0 && counts.total<500);
  const visible=()=>dom(id=>Boolean(document.querySelector('[data-testid="thread-'+id+'"]')?.getClientRects().length),old.id);
  assert.equal(await visible(),false,'最早历史应起初在分页之外');
  let clicks=0;
  while(!await visible() && clicks<5){
    const next=await dom(project=>{
      const group=[...document.querySelectorAll('[data-testid="project-group"]')].find(g=>g.dataset.project===project);
      const button=group?.querySelector('[data-testid="history-load-more"]');
      if(!button)return false;button.click();return true;
    },old.project);
    assert.ok(next,'没有较早历史入口');clicks++;
    await delay(130);
  }
  assert.ok(await visible());assert.ok(clicks>=1);
  return {...counts,clicks};
}

async function interactive({dom,exe,page,fixture,folder,stage,report}) {
  const [first,second]=fixture.selected,ui=controls(dom);
  const capture=await captureFor(exe,fixture.profile,page);
  try {
    report.opening={exe,page,pid:capture.pid,sha256:sha(fs.readFileSync(exe)),at:new Date().toISOString()};
    await wait('新工作区 API 和离线 CLI',()=>dom(async()=>{
      if(typeof window.agentDeck.workspaceState!=='function' || typeof window.agentDeck.threadDetail!=='function' || typeof window.agentDeck.subscribeWorkspace!=='function')return false;
      const state=await window.agentDeck.workspaceState();return state.tools?.some(t=>t.id==='history-offline'&&t.available);
    }));
    report.ipc=await inventory(dom,fixture.selected);
    report.pagination={first:await revealOlder(dom,first),second:await revealOlder(dom,second)};
    await observe(dom,fixture.selected);
    await quickSwitch(dom,first,second);
    await wait('首次从侧栏交替打开两个旧任务',()=>ui.has('reply-'+second.stepId,second.body));
    await ui.select(first);
    await ui.search('深藏索引');
    await wait('搜索命中两个旧项目',()=>dom(()=>document.querySelectorAll('.history-item').length===2));
    report.uiEvidence.push(await capture.png(path.join(stage,'01-跨项目查找最早的两条历史.png')));
    await ui.select(second);
    await ui.archiveEvidence(second,null,stage,report);
    await ui.archiveEvidence(first,capture,stage,report);
    await quickSwitch(dom,first,second);
    await wait('快速切换最终显示第二个项目',()=>ui.has('reply-'+second.stepId,second.body));
    await ui.select(first);
    await ui.field('prompt','@审查员 请直接读取本项目馆藏码并回复。H16-COMPLETE');
    await ui.click('send');
    await wait('原生离线审查员实际进入',()=>requests(folder).some(e=>e.action==='complete'&&e.event==='start'));
    const current=await dom(async id=>{
      const {thread}=await window.agentDeck.threadDetail({threadId:id}),run=thread.runs.at(-1);return {id:run.id,state:run.state,steps:run.steps.length};
    },first.id);
    assert.equal(current.state,'running');assert.equal(current.steps,1);
    await quickSwitch(dom,first,second);
    await wait('在审查员工作时仍可读取另一任务',()=>ui.has('reply-'+second.stepId,second.body));
    assert.equal(requests(folder).filter(e=>e.event==='start').length,1);
    fs.writeFileSync(path.join(folder,'complete.allow'),'ok\n',{flag:'wx'});
    const completed=await wait('在后台看到同一次原生回复',()=>dom(async(id,runId,token)=>{
      const {thread}=await window.agentDeck.threadDetail({threadId:id}),run=thread.runs.find(r=>r.id===runId);
      if(run?.state==='failed')throw Error(run.error);
      return run?.state==='completed' && run.steps[0].output.includes(token) && {id:run.id,stepId:run.steps[0].id,answer:run.steps[0].output};
    },first.id,current.id,first.proof));
    assert.equal(await ui.has('transcript',first.proof),false);
    await ui.select(first);await wait('回到原会话看到同一答复',()=>ui.has('reply-'+completed.stepId,completed.answer));
    report.completed=completed;
    report.uiEvidence.push(await capture.png(path.join(stage,'04-切回原会话后的本机回复.png')));
    await ui.select(second);
    await ui.field('prompt','@审查员 请等待本地验收确认再回复。H16-PENDING');
    await ui.click('send');
    await wait('第二个原生任务仍在进行',()=>requests(folder).some(e=>e.action==='pending'&&e.event==='start'));
    await quickSwitch(dom,second,first);
    await wait('进行中任务切换后保留第一条答复',()=>ui.has('reply-'+completed.stepId,completed.answer));
    const pending=await dom(async id=>{
      const {thread}=await window.agentDeck.threadDetail({threadId:id}),run=thread.runs.at(-1);
      return {id:run.id,state:run.state,stepId:run.steps[0].id};
    },second.id);assert.equal(pending.state,'running');report.pending=pending;
    const audit=await dom(()=>{const audit=window.history16Report();window.history16Stop();return audit;});
    assert.deepEqual(audit.mismatches,[]);
    assert.ok(audit.observations>=8,'未实际观察到多次界面提交');
    assert.ok(audit.events.some(e=>e.thread===first.id) && audit.events.some(e=>e.thread===second.id),'实际订阅必须收到两个本机任务的变更');
    for(const [i,event] of audit.events.entries()){
      assert.deepEqual(event.forbidden,[]);assert.equal(event.replyLeak,false);assert.equal(event.fullThread,false);
      assert.ok(Number.isInteger(event.revision));if(i)assert.ok(event.revision>=audit.events[i-1].revision);
    }
    assert.equal(requests(folder).filter(e=>e.event==='start').length,2);
    assert.equal(requests(folder).filter(e=>e.event==='result').length,1);
    const threadOnly=audit.events.filter(e=>e.thread && !e.keys.includes('globals'));
    assert.ok(threadOnly.length>0);
    report.audit=audit;
    report.deltas={count:audit.events.length,maxBytes:Math.max(...audit.events.map(e=>e.bytes)),
      threadOnlyCount:threadOnly.length,threadOnlyMaxBytes:Math.max(...threadOnly.map(e=>e.bytes))};
    assert.ok(report.deltas.threadOnlyMaxBytes<report.ipc.workspace.bytes/5);
    return {first:selectedRecord(first),second:selectedRecord(second)};
  } finally {capture.close();}
}
const selectedRecord=archive=>({id:archive.id,title:archive.title,archivedRun:archive.runId});

// Inspect what the first EXE actually committed before the shared cold-start
// harness opens its Store. It must already have finished orderly interruption.
function onDisk(database,threadId,runId) {
  const reader=new DatabaseSync(database,{readOnly:true});
  try{
    const row=reader.prepare('SELECT body FROM threads WHERE id=?').get(threadId);
    const thread=JSON.parse(row.body),run=thread.runs.find(run=>run.id===runId);
    return {id:run.id,state:run.state,stepState:run.steps[0].state,output:run.steps[0].output||'',error:run.error||''};
  }finally{reader.close();}
}
async function reopened({dom,exe,page,fixture,folder,stage,report}) {
  const [first,second]=fixture.selected,ui=controls(dom);
  const capture=await captureFor(exe,fixture.profile,page);
  try{
    assert.notEqual(capture.pid,report.opening.pid);
    const initial=await dom(()=>window.agentDeck.workspaceState().then(s=>({threads:s.threads.length,revision:s.revision})));
    assert.equal(initial.threads,500);
    await ui.search('深藏索引');await ui.select(first);
    await wait('正式 EXE 冷启保留离线回复',()=>ui.has('reply-'+report.completed.stepId,report.completed.answer));
    await ui.select(second);
    const pending=await dom(async(id,runId)=>{
      const {thread}=await window.agentDeck.threadDetail({threadId:id});
      const run=thread.runs.find(run=>run.id===runId);return {id:run.id,state:run.state,stepState:run.steps[0].state};
    },second.id,report.pending.id);
    assert.equal(pending.state,report.onDisk.state);assert.equal(pending.stepState,report.onDisk.stepState);
    await wait('冷启的原中断记录',()=>ui.visible('reply-'+report.pending.stepId));
    await ui.archiveEvidence(second,null,stage,report);
    report.uiEvidence.push(await capture.png(path.join(stage,'05-正式程序重启恢复旧记录.png')));
    await delay(550);
    const after=requests(folder);
    assert.deepEqual(after,report.requestsBeforeRestart);
    return {exe,page,pid:capture.pid,sha256:sha(fs.readFileSync(exe)),at:new Date().toISOString(),initial,pending,newRunRequests:0};
  }finally{capture.close();}
}

async function main() {
  assert.ok(process.argv[2] && process.argv[3],'请输入发行包 resources/app 和验收目录');
  const bundle=fs.realpathSync(process.argv[2]),output=path.resolve(process.argv[3]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bundle,'package.json'),'utf8')).version,'1.6.0');
  const root=fs.realpathSync(os.tmpdir()),folder=fs.mkdtempSync(path.join(root,'agentdeck-history16-'));
  const stage=path.join(folder,'evidence');fs.mkdirSync(stage);
  try{
    const fixture=seed(bundle,folder);
    const report={version:'1.6.0',bundle,method:'使用两个独立的正式 Windows AgentDeck.exe 进程，隔离本机 node.exe、六个临时项目和合成 SQLite 历史。归档的日志和差异来自测试数据，本次回复由本机 CLI 实际生成。',
      ipcMeasure:'实际 preload API 返回或订阅后在 renderer 中 JSON 序列化，计算 UTF-8 字节。没有计算 Chromium 内部结构化克隆的帧头。',
      captureMethod:'后台运行保持前台窗口不受影响。当原生 Chromium 未生成有效窗口像素时，附件保存该时点在界面上显示的真实 DOM 正文、搜索栏、项目及面板信息。',corpus:fixture.stats,release:releaseHashes(bundle),uiEvidence:[]};
    const env={...process.env,AGENTDECK_SAMPLE_ROOT:path.join(folder,'sample')};
    const args={bundle,profile:fixture.profile,project:fixture.projects[0],env,wait};
    report.archives=await nativeRestart({...args,check:(dom,exe,page)=>interactive({dom,exe,page,folder,stage,report,fixture})});
    report.requestsBeforeRestart=requests(folder);
    report.onDisk=onDisk(fixture.database,fixture.selected[1].id,report.pending.id);
    assert.ok(['interrupted','cancelled'].includes(report.onDisk.state),'首次退出应已落库中断记录，冷启前不得用脚本干预状态：'+JSON.stringify(report.onDisk));
    assert.equal(report.onDisk.output,'');
    report.restart=await nativeRestart({...args,check:(dom,exe,page)=>reopened({dom,exe,page,folder,stage,report,fixture})});
    assert.deepEqual(report.release,releaseHashes(bundle));assert.equal(report.opening.sha256,report.restart.sha256);
    fs.mkdirSync(output,{recursive:true});
    for(const record of report.uiEvidence)fs.copyFileSync(path.join(stage,record.file),path.join(output,record.file));
    const file=path.join(output,reportName);fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({file,sha256:sha(fs.readFileSync(file)),beforeBytes:report.ipc.legacy.bytes,workspaceBytes:report.ipc.workspace.bytes,
      deltas:report.deltas,threads:report.corpus.threads,uiEvidence:report.uiEvidence.length,coldNewRequests:report.restart.newRunRequests}));
  }finally{
    fs.writeFileSync(path.join(folder,'abort'),'done\n');
    const actual=fs.realpathSync(folder);assert.equal(path.dirname(actual),root);assert.match(path.basename(actual),/^agentdeck-history16-[a-zA-Z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
