'use strict';

// node desktop/tests/bench-stream-history.cjs <packaged resources/app> [report.json]
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{performance}=require('node:perf_hooks');
const {createHash}=require('node:crypto');
const {fixtureThread}=require('./bench-history.cjs');

function workload() {
  const runs=[];
  for(let index=0;runs.length<96;index++) {
    for(const run of fixtureThread(index).runs) if(runs.length<96) runs.push(run);
  }
  const run=runs.at(-1),step=run.steps[0];
  run.state='running';step.state='running';step.output='正在读取';step.diff='';
  return {thread:{...fixtureThread(8),title:'同一对话的长期开发记录',runs},run,step};
}

function main() {
  const bundle=fs.realpathSync(process.argv[2]),{thread,run,step}=workload();
  const version=JSON.parse(fs.readFileSync(path.join(bundle,'package.json'),'utf8')).version;
  const load=name=>require(path.join(bundle,'desktop/core',name+'.cjs'));
  const {WorkspaceFeed}=load('workspace-feed'),{Engine}=load('engine');
  const store={threads:new Map([[thread.id,thread]]),roles:[],settings:new Map()};
  const engine=new Engine(store,{}),feed=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({rules:[]})});
  const samples=[],measure=fn=>{
    const start=performance.now(),result=fn(),json=JSON.stringify(result);
    return {result,bytes:Buffer.byteLength(json),ms:performance.now()-start};
  };
  const incremental=typeof feed.selectedDetail==='function';
  const get=cursor=>incremental?feed.selectedDetail({threadId:thread.id,cursor}):feed.detail({threadId:thread.id});
  feed.change(thread.id,thread.project);
  const first=measure(()=>get());
  let cursor=first.result.cursor;
  const seedHash=createHash('sha256').update(JSON.stringify(thread)).digest('hex');
  const baselineFull=Buffer.byteLength(JSON.stringify(feed.detail({threadId:thread.id})));
  const chunks=['正','在','核','对','第','九','十','六','轮','。'];
  for(const text of chunks) {
    step.output+=text;thread.updatedAt++;
    const event=measure(()=>feed.change(thread.id,undefined,[{runId:run.id,stepId:step.id}]));
    const detail=measure(()=>get(cursor));
    if(incremental) {
      assert.ok(detail.result.patch && !detail.result.thread,'流式时不应重发整个对话。');
      assert.ok(!JSON.stringify(detail.result).includes(thread.runs[0].steps[0].diff),'更新不应携带首轮差异。');
    } else assert.equal(detail.result.thread.runs.at(-1).steps[0].output,step.output);
    cursor=detail.result.cursor;
    samples.push({bytes:event.bytes+detail.bytes,ms:event.ms+detail.ms});
  }
  const times=samples.map(s=>s.ms).sort((a,b)=>a-b);
  const report={version,seedHash,rounds:thread.runs.length,steps:thread.runs.reduce((n,r)=>n+r.steps.length,0),firstFullBytes:baselineFull,
    streamUpdates:samples.length,appendedUtf8Bytes:Buffer.byteLength(chunks.join('')),totalWireBytes:samples.reduce((n,s)=>n+s.bytes,0),
    minFrameBytes:Math.min(...samples.map(s=>s.bytes)),maxFrameBytes:Math.max(...samples.map(s=>s.bytes)),
    medianProjectionAndSerializationMs:Math.round((times[4]+times[5])*500)/1000,
    method:'同一份 96 轮对话，每次向正在执行的职位追加一个中文字符，计算工作区通知和选中对话响应的 UTF-8 JSON 字节数。计时含构造与序列化两项，不含网络、SQLite、Electron 窗口和绘制。'};
  const body=JSON.stringify(report,null,2)+'\n';
  if(process.argv[3]) fs.writeFileSync(path.resolve(process.argv[3]),body);
  process.stdout.write(body);
}

if(require.main===module) main();
module.exports={workload};
