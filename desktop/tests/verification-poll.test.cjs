'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {serialize}=require('node:v8');
const {ProjectVerification}=require('../core/project-verification.cjs');
const {collectTestLog,maxLog}=require('../core/project-test-log.cjs');
const {readVerificationPoll}=require('../ui/verification-poll.mjs');

test('verification polling preserves clipped Unicode logs, old receipts, actions and final snapshots',async()=>{
  const record={id:'current',state:'running',kind:'test'};
  const run={verifications:[{id:'old',kind:'test',state:'passed',log:'previous'},record]};
  const progress={logPosition:0},collector=collectTestLog();
  let command='test',serverLog='';
  const service={
    commands:{catalog:async()=>({tests:[command],servers:[]}),serverState:()=>({state:'running',log:serverLog})},
    engine:{store:{},resolve:()=>({run})},active:new Map([[record.id,progress]]),
  };
  const read=async cursor=>structuredClone(await ProjectVerification.prototype.info.call(service,'project',
    {runId:'run',logCursor:cursor}));
  let previous,patchCount=0;
  async function poll(chunk) {
    progress.logPosition+=chunk.length;
    collector.append(chunk);
    record.log=collector.read();
    const full=await read(undefined);
    const response=await read(previous?.cursor ?? null);
    const next=readVerificationPoll(previous,response);
    assert.deepEqual(next.info,full);
    if(response.logPatch) {
      patchCount++;
      assert.ok(serialize(response).length<serialize(full).length);
      assert.equal(readVerificationPoll(undefined,response),null);
      assert.equal(readVerificationPoll(previous,{logPatch:{...response.logPatch,keep:-1}}),null);
      assert.equal(readVerificationPoll(previous,{logPatch:{...response.logPatch,id:'stale'}}),null);
      if(chunk) assert.equal(readVerificationPoll(next,response),null);
    }
    previous=next;
    return response;
  }
  await poll('甲'.repeat(2999)+'🎨');
  await poll('a'.repeat(46000));
  command='changed';
  await poll('新增');
  await poll('🚀'.repeat(13000));
  await poll('🙂');
  await poll('a');
  await poll('b');
  await poll('');
  assert.equal(patchCount,7);
  run.verifications.shift();
  serverLog='x'.repeat(maxLog);
  assert.equal((await poll('a')).logPatch.stamp,'*');
  serverLog='';
  await poll('b');
  assert.equal((await poll('c')).logPatch.metadata,undefined);
  assert.ok((await read({...previous.cursor,position:'bad'})).logCursor);
  assert.ok((await read({...previous.cursor,stamp:'bad'})).logCursor);
  assert.ok((await poll('文'.repeat(maxLog))).logCursor);
  record.id='replacement';
  service.active.set(record.id,progress);
  assert.ok((await poll('next')).logCursor);
  record.state='failed';
  assert.equal((await poll('end')).logCursor,undefined);
});
