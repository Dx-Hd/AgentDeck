'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const {randomBytes}=require('node:crypto');
const {openReceiver,receiverIO}=require('../scripts/verify-relay-field-target.cjs');

const local='127.0.0.1';
const base=()=>'/'+randomBytes(20).toString('hex');
const denied=code=>Object.assign(Error(code),{code,syscall:'listen'});

function failBinds(t,...errors) {
  const calls=[],listen=http.Server.prototype.listen;
  t.mock.method(http.Server.prototype,'listen',function(port,host,...args) {
    calls.push([port,host]);
    const error=errors.shift();
    if(!error) return listen.call(this,port,host,...args);
    process.nextTick(()=>this.emit('error',error));
    return this;
  });
  return calls;
}

test('接收页预选端口被真实回环服务占用时仅更换本机端口，原来源不能代为确认或停止',async t=>{
  let unrelated=0;
  const busy=http.createServer((req,res)=>{unrelated++;res.end();});
  busy.listen(0,local);
  await once(busy,'listening');
  t.after(()=>new Promise(resolve=>busy.close(resolve)));
  const port=busy.address().port,route=base(),old='http://'+local+':'+port;
  const cancel=new AbortController(),view={logs:[]},io=receiverIO(view,cancel.signal);
  const panel=await openReceiver({port,base:route},view,()=>cancel.abort());
  t.after(()=>panel.close());
  const url=new URL(panel.url);
  assert.equal(url.hostname,local);
  assert.notEqual(url.origin,old);
  assert.equal(url.pathname,route);
  assert.equal((await fetch(panel.url)).status,200);
  io.showPin(1,'本机演练');
  const gate=io.readProof(1);
  const post=(path,origin,value='ABCDEF0123456789')=>fetch(panel.url+path,{method:'POST',redirect:'manual',
    headers:{Origin:origin,'Content-Type':'application/x-www-form-urlencoded'},body:'proof='+value});
  assert.equal((await post('/stop',old)).status,403);
  assert.equal(cancel.signal.aborted,false);
  assert.equal((await post('/proof/1',old)).status,403);
  assert.equal((await post('/proof/1',url.origin,'bad')).status,400);
  assert.equal((await post('/proof/1',url.origin)).status,303);
  assert.equal(await gate,'ABCDEF0123456789');
  assert.equal((await post('/proof/1',url.origin)).status,409);
  assert.equal((await post('/stop',url.origin)).status,200);
  assert.equal(cancel.signal.aborted,true);
  assert.equal(unrelated,0);
});

test('Windows 预选端口 EACCES 后只请求系统分配一次，实际 URL 可访问',async t=>{
  const calls=failBinds(t,denied('EACCES')),route=base();
  const panel=await openReceiver({port:64435,base:route},{logs:[]},()=>{});
  t.after(()=>panel.close());
  assert.deepEqual(calls,[[64435,local],[0,local]]);
  const url=new URL(panel.url);
  assert.equal(url.hostname,local);
  assert.ok(Number(url.port)>0);
  assert.equal(url.pathname,route);
  assert.equal((await fetch(panel.url)).status,200);
});

test('非端口冲突的错误、系统已分配失败及回退失败保留原始错误，不循环尝试',async t=>{
  const first=denied('EADDRNOTAVAIL'),zero=denied('EACCES'),last=denied('EADDRINUSE');
  const calls=failBinds(t,first,zero,denied('EACCES'),last);
  for(const [port,expected] of [[64435,first],[0,zero],[64435,last]]) {
    await assert.rejects(openReceiver({port,base:base()},{logs:[]},()=>{}),error=>error===expected);
  }
  assert.deepEqual(calls,[[64435,local],[0,local],[64435,local],[0,local]]);
});
