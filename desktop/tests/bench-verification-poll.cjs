'use strict';

// Offline only. Interpolate character positions between real stage timestamps.
// Compare the legacy and cursor-enabled responses to the same live record.
const {readFileSync}=require('node:fs');
const {serialize,deserialize}=require('node:v8');
const {stripVTControlCharacters}=require('node:util');
const assert=require('node:assert/strict');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {ProjectVerification}=require('../core/project-verification.cjs');
const {collectTestLog}=require('../core/project-test-log.cjs');
const {readVerificationPoll}=require('../ui/verification-poll.mjs');

async function replay(path,interval=650,resetEvery=0) {
  assert.ok(path && Number.isSafeInteger(interval) && interval>0 && Number.isSafeInteger(resetEvery) && resetEvery>=0,
    'Usage: node desktop/tests/bench-verification-poll.cjs <review.log> [intervalMs] [resetEvery]');
  const text=stripVTControlCharacters(readFileSync(path,'utf8')).replace(/\r\n?/g,'\n');
  const events=[...text.matchAll(/^\[AgentDeck review stage [^\]]+\] (node|windows-ui) (start|end) (\d+)/gm)]
    .map(m=>({index:m.index,name:m[1],type:m[2],at:Number(m[3])}));
  assert.deepEqual(events.map(e=>[e.name,e.type]),[['node','start'],['node','end'],['windows-ui','start'],['windows-ui','end']]);
  const suites=[...text.matchAll(/^\[AgentDeck review stage [^\]]+\] windows-ui suites (\d+)\/(\d+) passed (\d+) failed (\d+)/gm)]
    .map(m=>({index:m.index,counts:{completed:+m[1],total:+m[2],passed:+m[3],failed:+m[4]}}));
  const start=events[0].at,end=events[3].at;
  assert.ok(events.every((e,i)=>!i || e.at>=events[i-1].at) && end>start);
  events[0].index=0;
  events[3].index=text.length;
  const record={id:'e2a02a90-400a-416c-9528-30d67dc60f62',kind:'test',scriptId:'npm:test:review',
    startedAt:start,state:'running',log:''};
  const run={verifications:[record]},progress={logPosition:0},collector=collectTestLog();
  const service={commands:new ProjectCommands(),engine:{store:{},resolve:()=>({run})},active:new Map([[record.id,progress]])};
  const read=logCursor=>ProjectVerification.prototype.info.call(service,process.cwd(),{runId:'run',logCursor});
  let previous,fullBytes=0,candidateBytes=0,polls=0,patches=0;
  for(let time=start;;time=Math.min(time+interval,end)) {
    const tick=time===end?end:start+Math.floor((time-start)/500)*500;
    const j=Math.max(1,events.findIndex(e=>e.at>=tick));
    const a=events[j-1],b=events[j];
    let pos=Math.round(a.index+(b.index-a.index)*(tick-a.at)/(b.at-a.at || 1));
    if(time===end) pos=text.length;
    if(/[\uDC00-\uDFFF]/.test(text.charAt(pos))) pos--;
    collector.append(text.slice(progress.logPosition,pos));
    progress.logPosition=pos;
    record.log=collector.read();
    const stages={};
    for(const event of events) if(event.at<=time) {
      (stages[event.name]??={})[event.type==='start'?'startedAt':'finishedAt']=event.at;
    }
    const last=suites.findLast(s=>s.index<=pos);
    if(last && stages['windows-ui']) stages['windows-ui'].suites=last.counts;
    record.reviewStages={receiptId:record.id,stages};
    if(time===end) Object.assign(record,{state:text.includes('[Review] 审查前组合测试全部通过')?'passed':'failed',finishedAt:end});
    polls++;
    if(resetEvery && polls%resetEvery===0) previous=null;
    const legacy=serialize(await read(undefined));
    const wire=serialize(await read(previous?.cursor ?? null));
    const response=deserialize(wire);
    previous=readVerificationPoll(previous,response);
    assert.deepEqual(previous.info,deserialize(legacy));
    fullBytes+=legacy.length;
    candidateBytes+=wire.length;
    if(response.logPatch) patches++;
    if(time===end) break;
  }
  console.log(JSON.stringify({durationMs:end-start,interval,resetEvery,polls,patches,fullBytes,candidateBytes,ratio:fullBytes/candidateBytes}));
}

if(require.main===module) replay(process.argv[2],...process.argv.slice(3).map(Number)).catch(error=>{
  console.error(error);
  process.exitCode=1;
});
