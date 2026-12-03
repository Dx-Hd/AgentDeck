'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const helpers=import('../ui/verification-view.mjs');

test('preview accepts normalized IPv4 loopback, localhost, IPv6, and local path/port',async()=>{
  const {localVerificationUrl}=await helpers;
  assert.equal(localVerificationUrl('127.82.13.22:4111/book?q=a#search'),'http://127.82.13.22:4111/book?q=a#search');
  assert.equal(localVerificationUrl('https://localhost:5173/'),'https://localhost:5173/');
  assert.equal(localVerificationUrl('[::1]:3001'),'http://[::1]:3001/');
  for(const value of ['127.999.1.1:30','http://127.0.0.1.example.org/','https://user@localhost/','https://example.org/','file:///C:/hello.html']) assert.equal(localVerificationUrl(value),'');
});

test('stored UI steps preserve exact text and order, allow clearing a field and require an assertion value',async()=>{
  const {verificationSteps}=await helpers;
  const fields=[{key:3,action:'fill',selector:' #q ',value:''},{key:7,action:'click',selector:'#send',value:'old'},
    {key:1,action:'assertText',selector:'#result',value:' 第一行\n第二行 '}];
  assert.deepEqual(verificationSteps(fields),[{action:'fill',selector:'#q',value:''},{action:'click',selector:'#send'},{action:'assertText',selector:'#result',value:' 第一行\n第二行 '}]);
  assert.equal(verificationSteps([{...fields[2],value:'  '}]),null);
  assert.equal(verificationSteps(Array(25).fill(fields[0])),null);
});

test('late snapshots cannot turn completed verification evidence back into a running record',async()=>{
  const {mergeVerifications,verificationDuration}=await helpers;
  const started={id:'current',kind:'test',state:'running',startedAt:125};
  const end={...started,state:'passed',finishedAt:225,exitCode:0,log:'ok'};
  const prior={id:'old',state:'failed',startedAt:100,error:'fixture failed'};
  assert.deepEqual(mergeVerifications([started],[end],[prior,started]),[prior,end]);
  assert.equal(verificationDuration(100),'100 毫秒');
});
