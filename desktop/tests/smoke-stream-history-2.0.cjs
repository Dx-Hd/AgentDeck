'use strict';

// node desktop/tests/smoke-stream-history-2.0.cjs <1.9 resources/app> <evidence folder> [2.0 resources/app]
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');
const {captureFor}=require('./fixtures/history-1.6-capture.cjs');
const {installStreamObserver}=require('./fixtures/stream-history-observer.cjs');
const {plan,seed,sha}=require('./fixtures/stream-history-data.cjs');

const version=bundle=>JSON.parse(fs.readFileSync(path.join(bundle,'package.json'),'utf8')).version;
const hash=file=>sha(fs.readFileSync(file));
const ledger=dir=>fs.existsSync(path.join(dir,'requests.jsonl'))?fs.readFileSync(path.join(dir,'requests.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
const eventCount=(items,name)=>items.filter(item=>item.event===name).length;
async function wait(label,fn,max=30000){
  const end=Date.now()+max;do{const result=await fn();if(result)return result;await delay(45);}while(Date.now()<end);
  throw Error('等待超时 '+label);
}
async function click(dom,id){
  await wait(id,()=>dom(id=>{const item=document.querySelector('[data-testid="'+id+'"]');if(!item?.getClientRects().length||item.disabled)return false;item.click();return true;},id));
}
async function compose(dom,text){
  await dom(text=>{
    const input=document.querySelector('[data-testid="prompt"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,text);
    input.dispatchEvent(new Event('input',{bubbles:true}));
  },text);
  await click(dom,'send');
}
function releaseHashes(bundle){
  const files=['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/compiled/ui.js','desktop/core/workspace-feed.cjs','desktop/core/engine.cjs','desktop/core/codex-provider.cjs'];
  for(const file of fs.readdirSync(path.join(bundle,'desktop/core')))if(/selected-detail|stream-detail/.test(file))files.push('desktop/core/'+file);
  return Object.fromEntries(files.map(file=>[file,hash(path.join(bundle,file))]));
}
const observation=dom=>dom(()=>window.stream20Observer.view());
const phase=(dom,text)=>dom(text=>window.stream20Observer.phase(text),text);
const allRows=dom=>dom(()=>window.stream20Observer.rows());
async function reach(dom,label,check){
  let last;
  try{return await wait(label,async()=>{last=await observation(dom);if(last.error)throw Error(label+' '+last.error);return check(last) && last;});}
  catch(error){throw Error(error.message+' '+JSON.stringify({...last,output:last?.output?.slice(-250),diff:last?.diff?.slice(-240)}));}
}
function expectedFrames(){
  let output='';
  return plan.batches.map((batch,index)=>{
    output=batch.mode==='replace'?batch.value:output+batch.value;
    return {index:index+1,output,diff:batch.diff,used:batch.used,mode:batch.mode};
  });
}
async function uiBundle(dom,exe,page,f,stage,bundle){
  const profile=f[stage].profile,dir=f[stage].directory;
  const expected=expectedFrames(),initial=ledger(dir);assert.equal(eventCount(initial,'turn'),0);
  const focus=await captureFor(exe,profile,page),checked=[];
  try{
    const capabilities=await dom(installStreamObserver,{longId:f.longId,shared:f.shared,archiveMarker:plan.archiveMarker,shortMarker:plan.shortMarker});
    assert.equal(capabilities.selectedDetailAvailable,stage==='candidate');
    await phase(dom,'open-short');await click(dom,'thread-'+f.shortId);
    await reach(dom,'打开短会话',v=>v.id===f.shortId&&v.shortDOM&&!v.longDOM);
    await phase(dom,'open-long');await click(dom,'thread-'+f.longId);
    await reach(dom,'完整打开 96 轮并看到共享会话初始用量',v=>v.id===f.longId && v.rounds===96 && v.longDOM && !v.shortDOM && v.shared.every(row=>row.used===71));
    await phase(dom,'dispatch');
    await compose(dom,'@审查员 请独立完成，禁止委派，只读复核本机书目。'+plan.tag);
    await wait('原生 app-server 正常收到一个 turn/start',()=>eventCount(ledger(dir),'turn')===1);
    const running=await reach(dom,'第 97 轮连接原有 Codex 会话',v=>v.state==='running' && v.rounds===97 && v.sessionId===plan.sessionId);
    assert.deepEqual(running.shared.map(s=>s.id),f.shared);
    for(const frame of expected){
      if(frame.index===4){
        await phase(dom,'switch-short');await click(dom,'thread-'+f.shortId);
        await reach(dom,'流式途中打开短会话',v=>v.id===f.shortId&&v.shortDOM&&!v.longDOM);
      }
      await phase(dom,'batch-'+frame.index);
      fs.writeFileSync(path.join(dir,'allow-'+frame.index),'observe\n',{flag:'wx'});
      await wait('fixture batch '+frame.index,()=>ledger(dir).some(row=>row.event==='batch'&&row.index===frame.index));
      if(frame.index===4){
        await wait('后台长对话发出真实摘要',async()=>(await allRows(dom)).some(e=>e.method==='workspace'&&e.threadId===f.longId&&e.phase==='batch-4'));
        const other=await observation(dom);
        assert.equal(other.id,f.shortId);assert.ok(other.shortDOM&&!other.longDOM);assert.equal(other.actualAnswer,plan.shortMarker);
        const hidden=(await allRows(dom)).filter(e=>e.phase==='batch-4'&&e.method!=='workspace');assert.equal(hidden.length,0);
        await phase(dom,'return-long');await click(dom,'thread-'+f.longId);
      }
      const matched=await reach(dom,'第 '+frame.index+' 批文字、差异及原有会话用量',v=>v.id===f.longId && v.rounds===97 &&
        v.output===frame.output && v.actualAnswer===frame.output && v.diff===frame.diff && v.used===frame.used &&
        v.shared.length===2 && v.shared.every(row=>row.used===frame.used && row.capacity===4096));
      checked.push({index:frame.index,mode:frame.mode,stepId:matched.stepId,text:matched.actualAnswer,diffSHA256:sha(matched.diff),shared:matched.shared,
        state:matched.state,afterReturningToLong:frame.index===4});
    }
    await phase(dom,'finish');
    fs.writeFileSync(path.join(dir,'finish'),'finish\n',{flag:'wx'});
    const finished=await reach(dom,'原生回执显示完成',v=>v.state==='completed'&&v.output===expected.at(-1).output&&v.used===expected.at(-1).used);
    await dom(id=>document.querySelector('[data-testid="reply-'+id+'"] .inspect-link').click(),finished.stepId);
    const diff=await wait('在执行详情展开差异',()=>dom(id=>{
      const control=document.querySelector('[data-testid="diff-'+id+'"]');if(!control)return false;
      if(!control.open)control.querySelector('summary').click();
      const pre=control.querySelector('pre');if(!pre?.getClientRects().length)return false;
      return pre.textContent;
    },finished.stepId));
    assert.equal(diff,expected.at(-1).diff);
    await phase(dom,'review-shared-context');await click(dom,'panel-tab-environment');
    const environment=[];
    for(const id of [...f.shared,finished.stepId]){
      await dom(id=>{
        const choice=document.querySelector('[data-testid="environment-session"]');choice.value=id;choice.dispatchEvent(new Event('change',{bubbles:true}));
      },id);
      const rendered=await wait('环境面板展示所选历史步骤的当前用量',()=>dom(id=>{
        const choice=document.querySelector('[data-testid="environment-session"]'),usage=document.querySelector('[data-testid="context-usage"]');
        if(choice?.value!==id || !usage?.getClientRects().length)return false;
        return {stepId:choice.value,round:choice.selectedOptions[0].parentElement.label,text:usage.innerText,title:usage.title};
      },id));
      assert.equal(rendered.title,'217 / 4,096 tokens');assert.ok(rendered.text.includes('5%'));environment.push(rendered);
    }
    const rows=await allRows(dom),events=ledger(dir);
    assert.equal(eventCount(events,'turn'),1);assert.equal(eventCount(events,'resume'),1);assert.equal(eventCount(events,'finished'),1);
    assert.equal(eventCount(events,'batch'),5);assert.equal(new Set(events.map(e=>e.pid)).size,1);
    assert.ok(rows.every(row=>!row.error));
    const streamRows=rows.filter(row=>['batch-1','batch-2','batch-3','batch-5'].includes(row.phase));
    const details=streamRows.filter(row=>row.method!=='workspace');
    assert.equal(details.length,4);
    if(stage==='legacy')assert.ok(details.every(row=>row.method==='threadDetail'&&row.kind==='full'&&row.hasArchive&&row.originalRounds===97));
    else{
      assert.ok(details.every(row=>row.method==='selectedDetail'&&row.kind==='patch'&&row.hadCursor&&!row.hasArchive&&!row.hasShort));
      for(const row of details){
        const frame=expected[Number(row.phase.at(-1))-1];
        assert.ok(row.steps.every(s=>s.stepId===finished.stepId));
        assert.ok(row.contexts.some(c=>c.sessionId===plan.sessionId&&c.provider==='codex'&&c.set?.contextUsage?.used===frame.used));
        const patch=row.steps[0];
        if(frame.mode==='replace')assert.equal(patch.set?.output,frame.output);
        if(frame.index===2||frame.index===5){
          const before=expected[frame.index-2];assert.equal(patch.append?.output?.text,plan.batches[frame.index-1].value);
          assert.equal(patch.append?.output?.from,before.output.length);assert.equal(patch.append?.diff?.from,before.diff.length);
        }
      }
    }
    return {version:version(bundle),exe,exeSHA256:hash(exe),page,at:new Date().toISOString(),pid:focus.pid,source:releaseHashes(bundle),checked,environment,rows,
      turnCount:1,events,runId:finished.runId,stepId:finished.stepId,fullAtOpen:rows.find(r=>r.phase==='open-long'&&r.kind==='full')?.bytes,
      detailBytes:details.reduce((sum,r)=>sum+r.bytes,0),wireBytes:streamRows.reduce((sum,r)=>sum+r.bytes,0),visibleStreamFrames:details.length,
      hiddenDetailRequests:rows.filter(r=>r.phase==='batch-4'&&r.method!=='workspace').length};
  }finally{await dom(()=>window.stream20Observer?.detach());focus.close();}
}
async function cold(dom,exe,page,f,stage,history,bundle){
  const dir=f[stage].directory,expected=expectedFrames().at(-1),before=ledger(dir);
  const focus=await captureFor(exe,f[stage].profile,page);
  try{
    await dom(installStreamObserver,{longId:f.longId,shared:f.shared,archiveMarker:plan.archiveMarker,shortMarker:plan.shortMarker});
    await phase(dom,'cold-short');await click(dom,'thread-'+f.shortId);
    await reach(dom,'冷启后的短会话',v=>v.id===f.shortId&&v.shortDOM&&!v.longDOM);
    await phase(dom,'cold-long');
    await click(dom,'thread-'+f.longId);
    const record=await reach(dom,'冷启后打开真实已完成的第 97 轮',v=>v.id===f.longId&&v.state==='completed'&&v.runId===history.runId&&v.stepId===history.stepId&&
      v.actualAnswer===expected.output && v.diff===expected.diff && v.used===expected.used && v.shared.length===2&&v.shared.every(s=>s.used===expected.used));
    const search=await dom(async ({query,project})=>{
      const r=await window.agentDeck.searchHistory({query,kind:'reply',project,limit:3});
      return {total:r.total,ids:r.results.map(s=>[s.threadId,s.runId,s.stepId])};
    },{query:plan.batches.at(-1).value,project:f.project});
    assert.equal(search.total,1);assert.deepEqual(search.ids,[[f.longId,history.runId,history.stepId]]);
    await click(dom,'thread-'+f.shortId);await reach(dom,'冷启后短聊天保留原文',v=>v.id===f.shortId&&v.shortDOM&&!v.longDOM);
    const normal=await allRows(dom),largest=normal.find(row=>row.phase==='cold-long'&&row.threadId===f.longId&&row.kind==='full');
    assert.ok(largest?.cursor,'冷启切回长会话应读取完整详情及游标。'+JSON.stringify(normal));
    // The real UI's cursor/traffic has already been recorded. Only now make a
    // separate deliberately stale read, without interrupting any running turn.
    const wrong=await dom(async (id,cursor)=>{
      const packet=await window.agentDeck.selectedDetail({threadId:id,cursor});
      return {id:packet.thread?.id,full:!!packet.thread,patch:!!packet.patch,count:packet.thread?.runs.length};
    },f.shortId,largest.cursor);
    assert.deepEqual(wrong,{id:f.shortId,full:true,patch:false,count:1});assert.deepEqual(ledger(dir),before);
    return {version:version(bundle),exeSHA256:hash(exe),page,pid:focus.pid,at:new Date().toISOString(),runId:record.runId,stepId:record.stepId,
      finalText:record.actualAnswer,finalDiffSHA256:sha(record.diff),shared:record.shared,newRunRequests:0,search,wrongCursor:wrong};
  }finally{await dom(()=>window.stream20Observer?.detach());focus.close();}
}
function formatted(report){
  const legacy=report.legacy,current=report.current;
  return ['# Windows 长对话流式验收','',
    '两个正式版本读取同一份 96 轮、192 个历史职位步骤的 SQLite 测试数据。通过正常聊天输入框点名审查员后，内置 Codex 适配器调用本机离线 app-server，新增第 97 轮。','',
    '| 界面已选中长会话时的四批更新 | 1.9 | 2.0 |','| --- | ---: | ---: |',
    '| 详情响应（字节） | '+legacy.detailBytes+' | '+current.detailBytes+' |',
    '| 详情响应和工作区通知合计（字节） | '+legacy.wireBytes+' | '+current.wireBytes+' |',
    '| 界面切到短聊天后，为后台长聊天读取的详情次数 | '+legacy.hiddenDetailRequests+' | '+current.hiddenDetailRequests+' |','',
    '五批实际通知覆盖文字追加、整段替换、差异追加及覆盖。最终差异在任务详情里展开核对，环境面板中第 1、第 96 和第 97 轮的同一会话均显示 217 / 4,096 tokens。','',
    '2.0 用原 1.9 配置冷启后，仍可打开同一轮回复并从全文搜索找回。2.0 自身再次启动也保留了完整回复、差异和两处旧步骤的最新用量。两次冷启均无新增任务请求。','',
    '字节为正式窗口正常调用 preload 后返回的 JSON 数据按 UTF-8 编码的长度。计数排除开始与完成任务、主动切换选中会话时所需的整条读取。测量范围包含四批在前台阅读的更新，第四批后台更新单独记录。','',
    '[完整记录及发布文件哈希](Windows%20长对话流式验收记录.json)',''].join('\n');
}
async function main(){
  if(!process.argv[2]||!process.argv[3])throw Error('请提供 1.9 resources/app、证据目录及可选的 2.0 resources/app。');
  const legacy=fs.realpathSync(process.argv[2]),out=path.resolve(process.argv[3]),candidate=process.argv[4]&&fs.realpathSync(process.argv[4]);
  assert.equal(version(legacy),'1.9.0');if(candidate)assert.equal(version(candidate),'2.0.0');
  const tmp=fs.realpathSync(os.tmpdir()),trial=fs.mkdtempSync(path.join(tmp,'agentdeck-stream20-')),cwd=process.cwd();
  try{
    const f=seed(legacy,trial);process.chdir(f.project);
    const harness=(stage,bundle,check)=>nativeRestart({bundle,project:f.project,profile:f[stage].profile,wait,check,
      env:{...process.env,AGENTDECK_DATA_DIR:f[stage].profile,AGENTDECK_SAMPLE_ROOT:path.join(trial,'samples'),AGENTDECK_STREAM_TRIAL:trial,AGENTDECK_STREAM_STAGE:stage}});
    const report={corpus:{rounds:96,archiveSteps:f.archiveSteps,archiveSHA256:f.archiveSHA256,databaseBytes:f.seedBytes,databaseSHA256:f.databaseSHA256},
      method:'正式 EXE 内的 React 历史读取器正常调用原有 preload。测试记录相同 Promise 的真实响应，统计序列化 JSON 的 UTF-8 字节。观测器不发起选中详情请求。正式界面状态与界面文字分别核验。'};
    for(const stage of ['legacy','candidate'])assert.equal(hash(path.join(f[stage].profile,'workspace.sqlite')),f.databaseSHA256);
    report.legacy=await harness('legacy',legacy,(dom,exe,page)=>uiBundle(dom,exe,page,f,'legacy',legacy));
    console.log('PASS 1.9 真内置 Codex 流式基线，四批详情 '+report.legacy.detailBytes+' 字节');
    fs.mkdirSync(out,{recursive:true});
    if(!candidate){
      const file=path.join(out,'1.9 正式流式基线.json');fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');console.log(file+' '+hash(file));return;
    }
    report.upgrade=await harness('legacy',candidate,(dom,exe,page)=>cold(dom,exe,page,f,'legacy',report.legacy,candidate));
    console.log('PASS 正式 1.9 已完成的长对话在 2.0 升级冷启后未重发');
    report.current=await harness('candidate',candidate,(dom,exe,page)=>uiBundle(dom,exe,page,f,'candidate',candidate));
    assert.ok(report.current.detailBytes<report.legacy.detailBytes/6);assert.ok(report.current.wireBytes<report.legacy.wireBytes/6);
    assert.deepEqual(report.current.source,releaseHashes(candidate));
    report.cold=await harness('candidate',candidate,(dom,exe,page)=>cold(dom,exe,page,f,'candidate',report.current,candidate));
    assert.equal(report.current.exeSHA256,report.upgrade.exeSHA256);assert.equal(report.current.exeSHA256,report.cold.exeSHA256);
    const file=path.join(out,'Windows 长对话流式验收记录.json');
    fs.writeFileSync(file,JSON.stringify(report,null,2)+'\n');fs.writeFileSync(path.join(out,'长对话流式验收摘要.md'),formatted(report));
    console.log(JSON.stringify({file,sha256:hash(file),legacyBytes:report.legacy.wireBytes,candidateBytes:report.current.wireBytes,
      upgradeRunRequests:report.upgrade.newRunRequests,restartRunRequests:report.cold.newRunRequests}));
  }finally{
    process.chdir(cwd);fs.writeFileSync(path.join(trial,'abort'),'stop\n');
    const actual=fs.realpathSync(trial);assert.equal(path.dirname(actual),tmp);assert.match(path.basename(actual),/^agentdeck-stream20-[a-zA-Z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true,maxRetries:7,retryDelay:220});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
