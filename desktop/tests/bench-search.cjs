'use strict';

// node desktop/tests/bench-search.cjs <Windows resources/app> [report.json]
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const {pathToFileURL}=require('node:url');
const {writeFixture,markers}=require('./bench-history.cjs');

async function main() {
  const bundle=fs.realpathSync(process.argv[2]),temp=fs.realpathSync(os.tmpdir());
  const version=JSON.parse(fs.readFileSync(path.join(bundle,'package.json'),'utf8')).version;
  const root=fs.mkdtempSync(path.join(temp,'agentdeck-find-')),database=path.join(root,'workspace.sqlite');
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const {HistorySearch}=require(path.join(bundle,'desktop/core/history-search.cjs'));
  let store,search;
  try {
    const corpus=writeFixture(database);
    assert.equal(corpus.sha256,'77524987a85cd1a8381c3f0b9a4027683a948763a41ec46b37f9b4e0984b6926');
    store=new Store(database);
    const {filterHistory,historyBlocks}=await import(pathToFileURL(path.join(__dirname,'../ui/sidebar-history.mjs')));
    const all=[...store.threads.values()],blocks=historyBlocks(all),expected=corpus.searchExamples.threadId;
    const historical={};
    for(const [kind,marker] of Object.entries(markers)) {
      historical[kind]=filterHistory(blocks,'',marker,state=>state).reduce((sum,b)=>sum+b.items.length,0);
    }
    assert.deepEqual(historical,{title:1,prompt:0,output:0,diff:0});
    search=new HistorySearch({database});
    const samples=[];
    async function measure(kind,query) {
      const start=performance.now(),result=await search.query({query});
      const elapsedMs=Math.round((performance.now()-start)*10)/10;
      assert.equal(result.total,1,kind);assert.equal(result.results.length,1,kind);
      const hit=result.results[0];
      assert.equal(hit.threadId,expected);assert.equal(hit.field,kind);assert.ok(hit.snippet.includes(query));
      const bytes=Buffer.byteLength(JSON.stringify(result));assert.ok(bytes<4*1024);
      return {kind,elapsedMs,bytes};
    }
    let last=performance.now(),largestGapMs=0,heartbeats=0;
    const heartbeat=setInterval(()=>{const now=performance.now();largestGapMs=Math.max(largestGapMs,now-last);last=now;heartbeats++;},10);
    let cold;
    try {
      cold=await measure('reply',markers.output);
      for(let cycle=0;cycle<5;cycle++) {
        for(const [kind,marker] of Object.entries(markers)) samples.push(await measure(kind==='output'?'reply':kind,marker));
      }
    } finally {clearInterval(heartbeat);}
    assert.ok(heartbeats>0,'The initial query should yield to its caller.');
    const times=samples.map(r=>r.elapsedMs).sort((a,b)=>a-b);
    const shortTerms=[];
    for(const query of ['已','核对']) {
      const clock=performance.now();
      const page=await search.query({query,kind:'reply'}),elapsedMs=Math.round((performance.now()-clock)*10)/10;
      assert.equal(page.results.length,30);assert.ok(page.hasMore);
      for(const hit of page.results) assert.equal(hit.snippet.slice(hit.matchStart,hit.matchEnd),query);
      const next=await search.query({query,kind:'reply',offset:30});
      assert.equal(next.total,page.total);
      const keys=new Set([...page.results,...next.results].map(hit=>JSON.stringify([hit.threadId,hit.valuePath])));
      assert.equal(keys.size,60);
      shortTerms.push({query,matchingFields:page.total,firstPage:page.results.length,elapsedMs,bytes:Buffer.byteLength(JSON.stringify(page))});
    }
    await search.close();
    search=new HistorySearch({database});
    const sameProfile=await measure('reply',markers.output);
    const result={version,fixture:{sha256:corpus.sha256,threads:corpus.threads,runs:corpus.runs,steps:corpus.steps,sourceBytes:corpus.threadJsonUtf8Bytes},
      projectAndTitleFilter:historical,cold,warm:{samples:samples.length,medianMs:(times[9]+times[10])/2,p95Ms:times[18],maxBytes:Math.max(...samples.map(s=>s.bytes))},
      shortTerms,firstSearchAfterReopen:sameProfile,
      caller:{timerIntervalMs:10,heartbeats,largestObservedIntervalMs:Math.round(largestGapMs*10)/10},
      method:'同一台机器上的正式版搜索服务。新临时配置首次查询包含索引准备时间，后续复用该服务。计时包含往返工作线程，不包含 Electron 窗口绘制。每次检索断言唯一结果、来源及片段。'};
    const body=JSON.stringify(result,null,2)+'\n';
    if(process.argv[3]) fs.writeFileSync(path.resolve(process.argv[3]),body);
    process.stdout.write(body);
  } finally {
    await search?.close();store?.close();
    const actual=fs.realpathSync(root);
    if(actual===root && path.dirname(actual)===temp && /^agentdeck-find-[A-Za-z0-9]{6}$/.test(path.basename(actual))) {
      fs.rmSync(actual,{recursive:true,force:true,maxRetries:5,retryDelay:100});
    }
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
