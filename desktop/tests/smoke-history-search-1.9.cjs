'use strict';

// node desktop/tests/smoke-history-search-1.9.cjs <release resources/app> <evidence folder> [1.8 resources/app]
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');
const {captureFor}=require('./fixtures/history-1.6-capture.cjs');
const {corpus}=require('./fixtures/history-search-1.9-data.cjs');

const sha=data=>createHash('sha256').update(data).digest('hex');
const hash=file=>sha(fs.readFileSync(file));
const fileNames={report:'Windows 全文检索验收记录.json',summary:'全文检索验收摘要.md'};
const version=dir=>JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8')).version;
const round=n=>Math.round(n*100)/100;
const identity=['threadId','runId','stepId','scope','field','attempt','recordId'];
const key=row=>JSON.stringify(identity.map(n=>row[n]==null?'':String(row[n])));
function prior(dir,arg){
  const base=path.resolve(dir,'../../..');
  const actual=[arg,path.join(base,'Windows-1.8.0','resources','app'),path.join(base,'Windows','resources','app')].filter(Boolean)
    .find(p=>fs.existsSync(path.join(p,'package.json'))&&version(p)==='1.8.0');
  if(!actual)throw Error('请提供 1.8 正式程序的 resources/app。');
  return fs.realpathSync(actual);
}
function hashes(bundle){
  const core=fs.readdirSync(path.join(bundle,'desktop/core')).filter(n=>n.endsWith('.cjs')&&/history|search/.test(n));
  return Object.fromEntries(['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/compiled/ui.js','desktop/compiled/ui.css','desktop/core/store.cjs',
    ...core.map(n=>'desktop/core/'+n)].map(file=>[file,hash(path.join(bundle,file))]));
}
function ledger(folder){
  const file=path.join(folder,'requests.jsonl');
  return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
}
async function wait(label,fn,max=22000){
  const end=Date.now()+max;do{const result=await fn();if(result)return result;await delay(40);}while(Date.now()<end);
  throw Error('等待超时：'+label);
}
function uiFor(dom){
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  async function click(id){
    await wait(id,()=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return el?.getClientRects().length&&!el.disabled;},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  }
  async function input(id,value){
    await wait(id,()=>visible(id));await dom((id,value)=>{const el=document.querySelector('[data-testid="'+id+'"]');
      if(el.tagName==='SELECT' && ![...el.options].some(option=>option.value===value))throw Error('没有选择项 '+id+' '+value);
      el.focus();Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
      el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,value);
  }
  async function open(hotkey=false){
    if(hotkey)await dom(()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',code:'KeyK',ctrlKey:true,bubbles:true,cancelable:true}));});
    else if(!await visible('history-search-page'))await click('nav-search');
    await wait('进入历史搜索',()=>visible('history-search-input'));
  }
  const state=()=>dom(()=>{
    const get=id=>document.querySelector('[data-testid="'+id+'"]'),shown=el=>Boolean(el?.getClientRects().length);
    const rows=Array.from(document.querySelectorAll('[data-result-index]')).filter(shown).map(el=>({...el.dataset,mark:el.querySelector('mark')?.textContent || '',
      snippet:el.querySelector('.history-result-snippet')?.innerText,origin:el.querySelector('.history-result-origin')?.title}));
    return {query:get('history-search-input')?.value,kind:get('history-search-kind')?.value,project:get('history-search-project')?.value,
      loading:shown(get('history-search-loading')),empty:shown(get('history-search-empty')),problem:shown(get('history-search-retry'))?get('history-search-retry').parentElement.innerText:'',
      rows,count:get('history-search-count')?.innerText || ''};
  });
  async function search(query,kind='all',project=''){
    await open();
    const previous=await state();
    if(previous.project!==project)await input('history-search-project',project);
    if(previous.kind!==kind)await input('history-search-kind',kind);
    const started=performance.now();await input('history-search-input',query);
    const page=await wait('搜索 '+query,async()=>{
      const snapshot=await state();
      if(snapshot.problem)throw Error(snapshot.problem);
      if(snapshot.query!==query || snapshot.kind!==kind || snapshot.project!==project || snapshot.loading || !snapshot.empty&&!snapshot.rows.length)return false;
      return snapshot;
    },60000);
    return {page,ms:round(performance.now()-started)};
  }
  return {dom,visible,click,input,open,search,state};
}
async function raw(dom,input){
  return dom(async options=>{
    const begin=performance.now(),page=await window.agentDeck.searchHistory(options),received=performance.now();
    return {page,ms:Math.round((received-begin)*100)/100,bytes:new TextEncoder().encode(JSON.stringify(page)).length};
  },input);
}
function original(db,c,hit){
  const row=db.prepare('SELECT body FROM threads WHERE id=?').get(c.threadId);assert.ok(row);
  const thread=JSON.parse(row.body),run=thread.runs.find(r=>r.id===c.runId),step=run?.steps.find(s=>s.id===c.stepId);
  let data;
  if(c.scope==='thread')data=thread.title;
  else if(c.scope==='run')data=run.prompt;
  else if(c.scope==='verification')data=run.verifications.find(rec=>rec.id===c.recordId).log;
  else{
    const item=c.scope==='attempt'?step.attemptHistory.find(item=>item.attempt===c.attempt):step;
    data=c.field==='reply'?item.output:c.field==='file'?item.files.find(file=>file.includes(c.query)):item[c.field];
  }
  assert.equal(typeof data,'string');
  assert.equal(data.slice(hit.matchOffset,hit.matchOffset+c.query.length),c.query,'原始 SQLite 内容或 UTF-16 偏移错误：'+c.id);
  assert.equal(hit.snippet.slice(hit.matchStart,hit.matchEnd),c.query);
  return {sha256:sha(data),originalCharacters:data.length,matchOffset:hit.matchOffset,linesBeforeMatch:data.slice(0,hit.matchOffset).split('\n').length-1};
}
function matches(row,c){return identity.every(name=>c[name]==null || String(row[name])===String(c[name]));}
async function locate(ui,c){
  let info;
  try{return await wait('点击后定位到源记录 '+c.id,async()=>{
    info=await ui.dom(()=>{
      const shown=selector=>[...document.querySelectorAll(selector)].find(el=>el.getClientRects().length);
      const mark=shown('mark[data-testid="history-search-match"]'),box=mark?.closest('[data-testid="history-search-target"]') || shown('[data-testid="history-search-target"]');
      const safe=el=>{if(!el || !el.getClientRects().length)return null;
        const rect=el.getBoundingClientRect();return {text:el.textContent,dataset:{...el.dataset},bounds:{top:Math.round(rect.top),bottom:Math.round(rect.bottom),left:Math.round(rect.left),right:Math.round(rect.right)}};};
      const m=safe(mark),t=safe(box),active=document.querySelector('.history-item[aria-current=page]')?.dataset.testid?.slice(7);
      return {mark:m?{...m,text:m.text.slice(0,520)}:null,target:t?{...t,text:t.text.slice(0,200)}:null,active,
        sourceRun:mark?.closest('[data-testid^="run-"]')?.dataset.testid || null,
        sourceFile:mark?.closest('.project-diff-content,.text-fold')?.className,viewport:{width:innerWidth,height:innerHeight}};
    });
    const tag={...(info.target?.dataset || {}),...(info.mark?.dataset || {})};
    if(!info.mark || info.mark.text!==c.query || info.active!==c.threadId || !matches(tag,c))return false;
    const rect=info.mark.bounds;
    if(rect.bottom<=0 || rect.top>=info.viewport.height)return false;
    const rendered=await ui.dom(()=>{
      const value=[...document.querySelectorAll('[data-testid="history-search-target"]')].find(node=>node.getClientRects().length && node.querySelector('mark[data-testid="history-search-match"]'));
      return value?.textContent;
    });
    return {...info,tag,sourceCharacters:rendered.length,sourceSHA256:sha(rendered)};
  },13000);}catch(error){throw Error(error.message+' '+JSON.stringify({expected:c,last:info}));}
}

async function exercise(ui,db,c,report,kind=c.field,project=''){
  const actual=await ui.search(c.query,kind,project),found=actual.page.rows.find(row=>matches(row,c));
  assert.ok(found,'搜索界面未返回预期记录 '+JSON.stringify({c,page:actual.page}));
  assert.equal(found.mark,c.query);assert.equal(found.origin,project || (c.threadId===report.ids.a?report.projects[0]:report.projects[1]));
  const api=await raw(ui.dom,{query:c.query,kind,project,offset:0,limit:30});
  const hit=api.page.results.find(row=>matches(row,c));assert.ok(hit,'新 IPC 未返回正确标识 '+c.id);
  const source=original(db,c,hit),began=performance.now();await ui.click(found.testid);
  const selected=await locate(ui,c);
  assert.equal(selected.sourceSHA256,source.sha256,'定位到的正文应与原始 SQLite 字段逐字一致：'+c.id);
  const evidence={id:c.id,query:c.query,kind,project,total:api.page.total,uiMs:actual.ms,ipcMs:api.ms,ipcBytes:api.bytes,
    navigationMs:round(performance.now()-began),row:{...found},hit,source,selected};
  if(c.id==='longReply')assert.ok(source.matchOffset>2200);
  if(c.id==='deepDiff')assert.ok(source.linesBeforeMatch>240);
  if(c.id==='olderTestLog')assert.ok(await ui.visible('verification-log-'+c.recordId),'点了旧日志但未展开该次原项目验证');
  if(c.scope==='attempt')assert.equal(selected.tag.attempt,'1');
  return evidence;
}

async function baseline18(dom,fixture){
  const ui=uiFor(dom),[a]=fixture.selected;
  assert.equal(await ui.visible('nav-search'),false);
  const api=await dom(()=>typeof window.agentDeck.searchHistory);assert.equal(api,'undefined');
  await ui.click('project-search-toggle');await ui.input('project-search',a.title);
  await wait('旧版标题命中',()=>ui.visible('thread-'+a.id));
  const title=await dom(()=>Array.from(document.querySelectorAll('.history-item')).map(el=>el.textContent.trim()));
  assert.deepEqual(title,[a.title]);await ui.input('project-search',a.tail);
  await wait('旧版的项目/标题筛选无法搜索正文',()=>dom(()=>document.querySelectorAll('.history-item').length===0));
  const actual=await dom(async ids=>{const r=(await window.agentDeck.threadDetail({threadId:ids.id})).thread.runs.find(r=>r.id===ids.runId);return r.steps[0].output.endsWith(ids.tail+' 正文末行。');},a);
  assert.equal(actual,true);
  return {legacyTitleHit:title,oldReplyMarker:a.tail,legacyBodyHits:0,oldBodyConfirmedInStorage:true,legacyGlobalSearchAPI:api};
}

async function filtersAndPages(ui,f,report){
  const {a,b}=f.special;
  const wrongProject=await ui.search(a.tail,'reply',b.project);
  assert.ok(wrongProject.page.empty);assert.equal((await raw(ui.dom,{query:a.tail,kind:'reply',project:b.project})).page.total,0);
  const right=await ui.search(a.tail,'reply',a.project);assert.equal(right.page.rows.length,1);assert.equal(right.page.rows[0].threadId,a.id);
  const wrongKind=await ui.search(a.tail,'error',a.project);
  assert.ok(wrongKind.page.empty);assert.equal((await raw(ui.dom,{query:a.tail,kind:'error',project:a.project})).page.total,0);
  const literals=[];
  for(const query of [f.special.one,f.special.two,f.special.punctuation]){
    const {page,ms}=await ui.search(query,'error',a.project);
    assert.equal(page.rows.length,1,query);assert.equal(page.rows[0].threadId,a.id);
    assert.equal(page.rows[0].scope,'attempt');assert.equal(page.rows[0].attempt,'1');assert.equal(page.rows[0].mark,query);
    literals.push({query,renderMs:ms,row:page.rows[0]});
  }
  const wildcard=await ui.search('H16BODY-','reply','');assert.equal(wildcard.page.rows.length,30);
  const options={query:'H16BODY-',kind:'reply',project:'',limit:30};
  const api0=await raw(ui.dom,{...options,offset:0});
  assert.equal(api0.page.total,f.stats.runs);assert.ok(api0.page.hasMore);
  const page1=wildcard.page.rows.map(key);assert.equal(new Set(page1).size,30);assert.deepEqual(page1,api0.page.results.map(key));
  await ui.click('history-search-next');
  const second=await wait('第二页的 30 个不同结果',async()=>{
    const state=await ui.state();
    return !state.loading && state.rows.length===30 && key(state.rows[0])!==page1[0] && state;
  });
  const api1=await raw(ui.dom,{...options,offset:30}),page2=second.rows.map(key);
  assert.deepEqual(page2,api1.page.results.map(key));assert.equal(new Set([...page1,...page2]).size,60);
  await ui.click('history-search-prev');
  await wait('上一页仍是相同的 30 项',async()=>{const now=(await ui.state()).rows;return now.length===30 && JSON.stringify(now.map(key))===JSON.stringify(page1);});
  report.filters={wrongProjectHits:0,wrongSourceHits:0,rightProject:projectResult(right.page.rows[0]),literals};
  report.pagination={query:options.query,total:api0.page.total,first:page1,second:page2,uniqueAcrossTwoPages:60,returnedFirstPage:true};
}
const projectResult=row=>({threadId:row.threadId,runId:row.runId,stepId:row.stepId,attempt:row.attempt,project:row.origin});

async function rapid(ui,f){
  const tokens=['馆',f.special.a.tail,f.special.b.verification];
  await ui.search(tokens[0],'all','');
  await ui.dom(tokens=>{
    const bucket={paints:0,loadingFrames:0,settled:[],bad:[]};
    const sample=()=>{
      const query=document.querySelector('[data-testid="history-search-input"]')?.value;
      if(!tokens.includes(query))return;
      const page=document.querySelector('[data-testid="history-search-page"]');
      const marks=[...(page?.querySelectorAll('[data-result-index] mark')||[])].filter(n=>n.getClientRects().length).map(n=>n.textContent);
      bucket.paints++;if(page?.querySelector('[data-testid="history-search-loading"]'))bucket.loadingFrames++;
      if(marks.length && !bucket.settled.includes(query))bucket.settled.push(query);
      if(marks.some(mark=>mark!==query))bucket.bad.push({query,marks:marks.slice(0,4)});
    };
    const observer=new MutationObserver(sample);observer.observe(document.querySelector('[data-testid="history-search-page"]'),{subtree:true,childList:true,attributes:true,characterData:true});
    sample();window.search19Stop=()=>{sample();observer.disconnect();return bucket;};
  },tokens);
  await ui.input('history-search-input',tokens[1]);await delay(48);
  await ui.input('history-search-input',tokens[0]);await delay(158);
  await ui.input('history-search-input',tokens[1]);await delay(35);
  await ui.input('history-search-input',tokens[2]);
  await wait('快速切词最后只呈现最新原文',async()=>{const snapshot=await ui.state();return snapshot.rows.length===1 && snapshot.rows[0].mark===tokens[2] && snapshot.rows[0].recordId===f.special.b.recordId;});
  const audit=await ui.dom(()=>window.search19Stop());assert.deepEqual(audit.bad,[]);assert.ok(audit.loadingFrames>=1 && audit.paints>=3);return {...audit,tokens};
}

async function live(ui,db,f,folder,report){
  const {a}=f.special;
  const existing=await ui.search(a.title,'title',a.project);assert.equal(existing.page.rows.length,1);await ui.click(existing.page.rows[0].testid);
  await wait('回到旧的青鸟书店任务',()=>ui.visible('reply-'+a.stepId));
  await ui.input('prompt','@审查员 请只读打开本项目的馆藏码并回复。H16-COMPLETE');await ui.click('send');
  await wait('离线原生 CLI 正在运行',()=>ledger(folder).some(e=>e.event==='start'));
  await ui.open(true);const empty=await ui.search(a.proof,'reply',a.project);
  assert.ok(empty.page.empty);assert.equal((await raw(ui.dom,{query:a.proof,kind:'reply',project:a.project})).page.total,0);
  fs.writeFileSync(path.join(folder,'complete.allow'),'ok\n',{flag:'wx'});
  const completed=await wait('同一个原生进程完成回复',()=>ui.dom(async(id,proof)=>{
    const {thread}=await window.agentDeck.threadDetail({threadId:id}),r=thread.runs.at(-1);
    if(r?.state==='failed')throw Error(r.error);
    const step=r?.steps.find(s=>s.output?.includes(proof));return r?.state==='completed'&&step&&{threadId:id,runId:r.id,stepId:step.id,attempt:step.attempt,answer:step.output};
  },a.id,a.proof));
  const observedAt=performance.now();
  const updated=await wait('不重新输入、不重启，打开的搜索页自动出现新回复',async()=>{
    const s=await ui.state();return s.rows.find(row=>row.stepId===completed.stepId && row.mark===a.proof);
  },20000);
  const elapsed=round(performance.now()-observedAt),mark={id:'liveReply',query:a.proof,scope:'step',field:'reply',...completed};
  const api=await raw(ui.dom,{query:a.proof,kind:'reply',project:a.project});assert.equal(api.page.total,1);
  const source=original(db,mark,api.page.results[0]);await ui.click(updated.testid);const actual=await locate(ui,mark);
  assert.equal(actual.sourceSHA256,source.sha256);
  const requests=ledger(folder);assert.deepEqual(requests.map(e=>e.event),['start','result']);
  assert.equal(requests[0].pid,requests[1].pid);
  return {case:mark,beforeCompletionHits:0,afterCompletionHits:1,autoRefreshed:true,observedCompletionToResultMs:elapsed,source,api:api.page.results[0],actual,requests};
}
async function cold(ui,f,report,folder){
  const before=ledger(folder);assert.deepEqual(before,report.live.requests);
  await ui.open(true);
  const c=report.live.case,shown=await ui.search(c.query,'reply',f.special.a.project);
  assert.equal(shown.page.rows.length,1);assert.ok(matches(shown.page.rows[0],c));await ui.click(shown.page.rows[0].testid);
  const target=await locate(ui,c);assert.equal(target.mark.text,f.special.a.proof);assert.equal(target.sourceSHA256,report.live.source.sha256);
  const old=f.cases.find(c=>c.id==='olderTestLog');
  const originalPage=await ui.search(old.query,old.field,f.special.b.project);assert.equal(originalPage.page.rows.length,1);
  assert.ok(matches(originalPage.page.rows[0],old));await ui.click(originalPage.page.rows[0].testid);
  const oldTarget=await locate(ui,old);assert.equal(oldTarget.sourceSHA256,report.checks.find(row=>row.id===old.id).source.sha256);
  assert.deepEqual(ledger(folder),before);
  return {liveThread:c.threadId,liveStep:c.stepId,oldTest:old.recordId,newCLIRequests:0,firstUiSearchMs:shown.ms};
}
function summary(r){
  const labels={title:'对话标题',prompt:'提问',longReply:'长回复末行',deepDiff:'差异末行',file:'文件路径',olderTestLog:'较早的项目测试日志',oldAttemptReply:'上次尝试的答复',oldAttemptError:'上次尝试的错误'};
  const entries=r.checks.map(row=>'| '+labels[row.id]+' | '+row.query.replaceAll('|','\\|')+' | '+row.total+' | '+row.uiMs+' | '+row.navigationMs+' |');
  return ['# Windows '+r.version+' 全文检索实测','','同一份隔离配置包含 '+r.corpus.threads+' 条旧任务、'+r.corpus.projects+' 个项目、'+r.corpus.runs+' 轮及 '+r.corpus.steps+
    ' 个职位步骤。正式 1.8 的侧栏能按标题找到旧任务，输入其回复末行返回零条。原会话中仍能打开这行文字。','',
    '| 验收项 | 源记录的唯一文本 | 命中数 | 搜索至结果可见（毫秒） | 点击至原文可见（毫秒） |','| --- | --- | ---: | ---: | ---: |',...entries,
    '','点击八条结果后，界面均高亮了正确原文。每个字段的完整显示文本与原数据库的 SHA-256 相同。项目和来源过滤、单个汉字、两个汉字和标点分别得到预期结果。',
    '','匹配 '+r.pagination.total+' 个回复的搜索，前两页共 60 条且没有重项。快速换词时最后只显示当前关键词对应的记录。',
    '','已打开的搜索页在本机 CLI 写入回复后自动显示唯一馆藏码。再次打开正式程序能跳回同一条原文，额外派活次数为 0。',
    '','以上界面时间包含输入、客户端防抖、正式 IPC、渲染和测试轮询。第一次搜索包含建立索引所需的时间。数据为本次合成测试配置的单次观测。',
    '','[查看数据规模、标识、计时和真实 DOM 证据](Windows%20全文检索验收记录.json)',''].join('\n');
}
async function main(){
  if(!process.argv[2]||!process.argv[3])throw Error('请提供发行包 resources/app 和验收目录。');
  const bundle=fs.realpathSync(process.argv[2]),out=path.resolve(process.argv[3]),candidateVersion=version(bundle);
  assert.ok(['1.9.0','2.0.0'].includes(candidateVersion));
  const legacy=prior(bundle,process.argv[4]),tmp=fs.realpathSync(os.tmpdir()),folder=fs.mkdtempSync(path.join(tmp,'agentdeck-history16-'));
  try{
    const f=corpus(legacy,folder);
    const r={version:candidateVersion,bundle,release:hashes(bundle),corpus:f.stats,projects:f.projects,ids:{a:f.special.a.id,b:f.special.b.id},checks:[],
      method:'500 条合成历史在同一隔离 SQLite 配置内由正式 1.8 和 '+candidateVersion+' Windows EXE 读取。本机 CLI 从测试项目文件读码，在新版中实际生成新答复。',
      timing:'uiMs 从发送输入事件前到可见结果，含防抖、IPC、React 渲染和 40ms 轮询。navigationMs 从点击到真实源记录标记进入视口。ipcMs 在 renderer 内对重复查询计时，从主动调用到 preload 返回。所有时间仅描述这次观测。'};
    const env={...process.env,AGENTDECK_SAMPLE_ROOT:path.join(folder,'samples')},args={profile:f.profile,project:f.projects[0],env,wait};
    const runtime=(exe,page)=>({exe,sha256:hash(exe),page,at:new Date().toISOString()});
    r.prior=await nativeRestart({...args,bundle:legacy,check:async(dom,exe,page)=>({...runtime(exe,page),data:await baseline18(dom,f)})});
    r.current=await nativeRestart({...args,bundle,check:async(dom,exe,page)=>{
      const focus=await captureFor(exe,f.profile,page),db=new DatabaseSync(f.database,{readOnly:true}),ui=uiFor(dom);
      try{
        assert.equal(ledger(folder).length,0);await ui.open(true);
        for(const c of f.cases){const tested=await exercise(ui,db,c,r);r.checks.push(tested);console.log('PASS '+c.id+' · '+c.query);}
        await filtersAndPages(ui,f,r);r.rapid=await rapid(ui,f);r.live=await live(ui,db,f,folder,r);
        return runtime(exe,page);
      }finally{db.close();focus.close();}
    }});
    r.restarted=await nativeRestart({...args,bundle,check:async(dom,exe,page)=>{
      const focus=await captureFor(exe,f.profile,page);
      try{return {...runtime(exe,page),data:await cold(uiFor(dom),f,r,folder)};}finally{focus.close();}
    }});
    assert.deepEqual(hashes(bundle),r.release);assert.equal(r.current.sha256,r.restarted.sha256);
    fs.mkdirSync(out,{recursive:true});const file=path.join(out,fileNames.report);fs.writeFileSync(file,JSON.stringify(r,null,2)+'\n');fs.writeFileSync(path.join(out,fileNames.summary),summary(r));
    console.log(JSON.stringify({file,sha256:hash(file),sourceCases:r.checks.length,uniquePages:r.pagination.uniqueAcrossTwoPages,liveHits:r.live.afterCompletionHits,
      newCLIOnRestart:r.restarted.data.newCLIRequests}));
  }finally{
    fs.writeFileSync(path.join(folder,'abort'),'stop\n');
    const actual=fs.realpathSync(folder);assert.equal(path.dirname(actual),tmp);assert.match(path.basename(actual),/^agentdeck-history16-[A-Za-z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true,maxRetries:8,retryDelay:200});
  }
}
if(require.main===module)main().catch(error=>{console.error(error);process.exitCode=1;});
module.exports={summary};
