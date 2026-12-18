'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const {randomBytes,createHash}=require('node:crypto');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);
const {sources,instructions}=require('../scripts/field-source-copy.cjs');
const {service,consoleIO,sourcePage,targetPage,openSource,saveVerified}=require('../scripts/field-pair-panel.cjs');
const {parse,receiverIO,receiverPage,openReceiver,showVerified,confirmResponse}=require('../scripts/verify-relay-field-target.cjs');

const local='127.0.0.1',folder=()=>'ad-check-'+randomBytes(6).toString('hex');

test('两端控制页只有核对成功后才显示静态终态，终态不保留短码、包指纹或任何操作',()=>{
  const privateValue='DEADBEEFDEADBEEF';
  const state={name:privateValue,sha:privateValue,received:new Set(),count:1,status:'等待回执',
    pin:privateValue,proof:{n:2,value:privateValue},feedback:privateValue,remoteURL:privateValue,logs:[privateValue]};
  for(const [render,label] of [[sourcePage,'来源电脑'],[receiverPage,'接收电脑']]) {
    const waiting=render(state,'/local');
    assert.match(waiting,/http-equiv="refresh" content="2"/);
    assert.ok(waiting.includes(privateValue));
    assert.doesNotMatch(waiting,/验收完成/);
    const finished=render({...state,verified:true},'/local');
    assert.ok(finished.includes(label));
    assert.match(finished,/验收完成.*签名回执.*已保存.*关闭本页/);
    assert.doesNotMatch(finished,/DEADBEEFDEADBEEF|短码|指纹|\/local|http-equiv|<form|<input|<button|<script/i);
  }
});

test('验收控制页拒绝源码变化、保存异常、中断、非 200 或不完整的核对回复',async()=>{
  const abort=new AbortController(),response=new EventEmitter(),saved=[],completed=[];
  const save=key=>saved.push(key),complete=value=>completed.push(value);
  const check=(summary,write=save)=>saveVerified(summary,{},write,response,abort.signal,complete);
  assert.throws(()=>check({sourceMatches:false}));
  assert.deepEqual(saved,[]);
  const matched={sourceMatches:true};
  for(const failure of ['target','result']) assert.throws(()=>check(matched,key=>{
    if(key===failure) throw new Error('保存失败');
  }),/保存失败/);
  assert.equal(response.listenerCount('finish'),0);
  response.destroyed=true;
  assert.throws(()=>check(matched));
  response.destroyed=false;
  check(matched);
  assert.deepEqual(saved,['target','result']);
  assert.deepEqual(completed,[]);
  for(const [status,body] of [[409,'verified'],[201,'verified'],[200,'verifie'],[200,'verified\n']])
    await assert.rejects(confirmResponse(new Response(body,{status}),abort.signal));
  await assert.rejects(confirmResponse({status:200,text:async()=>{throw new Error('断开');}},abort.signal),/断开/);
  abort.abort();
  response.writableFinished=true;
  response.emit('finish');
  assert.deepEqual(completed,[]);
  await assert.rejects(confirmResponse(new Response('verified'),abort.signal),{name:'AbortError'});
  assert.throws(()=>check(matched),{name:'AbortError'});
});

test('终态只等待本机控制页刷新，4 秒仍可读且最多等待 5 秒',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const view={};
  let closed=false;
  const waiting=showVerified(view).then(()=>{closed=true;});
  assert.equal(view.verified,true);
  t.mock.timers.tick(4000);
  await Promise.resolve();
  assert.equal(closed,false);
  t.mock.timers.tick(1000);
  await waiting;
  assert.equal(closed,true);
});

test('本机回环核对完成后立即关闭传输入口，来源与接收页面只读，跨来源和旧表单均不能操作',async t=>{
  const stop=new AbortController(),done=Promise.withResolvers();
  const source={name:'来源',sha:'a'.repeat(64),received:new Set(),count:1,logs:[]};
  const target={logs:[]},finish=()=>assert.fail('已完成的控制页不能再次停止');
  const a=await openSource(source,finish,true);
  t.after(()=>a.close());
  const b=await openReceiver({port:0,base:'/'+randomBytes(20).toString('hex')},target,finish);
  t.after(()=>b.close());
  // Only exercise the local HTTP exchange after a matching result. Signature
  // and mode validation are covered separately by relay-field.test.cjs.
  const stored=[];
  const transfer=await service(local,local,randomBytes(6).toString('hex'),async()=>true,(req,route,send,base,res)=>{
    assert.equal(route,'/receipt');
    saveVerified({sourceMatches:true},{},key=>stored.push(key),res,stop.signal,done.resolve);
    send(200,'verified');
  });
  t.after(()=>transfer.close());
  const panels=[[a,'/finish','来源电脑'],[b,'/stop','接收电脑']];
  const original=[];
  for(const [panel] of panels) {
    const page=await fetch(panel.url);
    original.push(page.headers.get('content-security-policy'));
    assert.match(await page.text(),/http-equiv="refresh" content="2"/);
  }
  const delivered=fetch(transfer.url+'/receipt',{method:'POST',headers:{Origin:new URL(transfer.url).origin}});
  assert.deepEqual(await done.promise,{sourceMatches:true});
  await transfer.close();
  const shown=[showVerified(source)];
  await confirmResponse(await delivered,stop.signal);
  shown.push(showVerified(target));
  assert.deepEqual(stored,['target','result']);
  await assert.rejects(fetch(transfer.url+'/files'));
  for(const [i,[panel,route,label]] of panels.entries()) {
    const page=await fetch(panel.url);
    assert.equal(page.status,200);
    assert.equal(page.headers.get('content-security-policy'),original[i]);
    assert.match(original[i],/form-action 'self'; frame-ancestors 'none'/);
    assert.equal(page.headers.get('cache-control'),'no-store');
    const body=await page.text();
    assert.ok(body.includes(label+'验收完成'));
    assert.doesNotMatch(body,/http-equiv|<form|<input|短码|指纹/);
    const send=origin=>fetch(panel.url+route,{method:'POST',headers:{Origin:origin},body:''});
    assert.equal((await send('https://elsewhere.invalid')).status,403);
    assert.equal((await send(new URL(panel.url).origin)).status,409);
  }
  await Promise.all(shown);
});

test('临时接收只读取指定源码，逐个核对新文件，拒绝同名目录、错误摘要和非同源操作',async t=>{
  const files=sources(),name=folder();
  const parent=fs.realpathSync.native(os.tmpdir()),root=path.join(parent,name);
  assert.ok(!fs.existsSync(root));
  assert.ok(files.files.every(r=>/^(?:package\.json|desktop\/(?:core\/[a-z0-9-]+|scripts\/verify-relay-field(?:-lab|-proof|-target)?)\.cjs)$/.test(r.name)));
  let valid=true,called=0;
  const server=await service(local,local,'aabcee',async()=>valid,(req,route,send)=>{
    called++;
    assert.equal(req.method,'GET');
    if(route==='/files') return send(200,files.manifest,'application/json');
    return send(200,files.files[Number(route.slice(1))].bytes,'application/octet-stream');
  });
  t.after(async()=>{
    await server.close();
    if(!fs.existsSync(root)) return;
    assert.equal(fs.realpathSync.native(root),root);
    for(const row of files.files) {
      const file=path.join(root,row.name);
      if(!fs.existsSync(file)) continue;
      assert.equal(fs.realpathSync.native(file),file);
      assert.deepEqual(fs.readFileSync(file),row.bytes);
      fs.unlinkSync(file);
    }
    for(const name of ['desktop/core','desktop/scripts','desktop','']) {
      const dir=path.join(root,name);
      if(fs.existsSync(dir)) fs.rmdirSync(dir);
    }
  });
  const {url}=server;
  const run=sha=>{
    const {copy}=instructions(url,sha,name);
    assert.match(copy,/^node -e "[^"]+"$/);
    return exec(process.execPath,['-e',copy.slice(9,-1)],{windowsHide:true,timeout:30000});
  };
  assert.equal((await fetch(url+'/files',{method:'POST',headers:{Origin:'https://elsewhere.invalid'}})).status,403);
  assert.equal((await fetch(url+'-extra')).status,403);
  valid=false;
  assert.equal((await fetch(url+'/files')).status,403);
  assert.equal(called,0);
  valid=true;
  assert.match(targetPage(url,files,name),/取回/);
  assert.throws(()=>instructions('https://elsewhere.invalid',files.sha,name));
  assert.throws(()=>instructions(url,files.sha,'../outside'));
  assert.equal(createHash('sha256').update(files.manifest).digest('hex'),files.sha);
  await assert.rejects(run('0'.repeat(64)));
  assert.ok(!fs.existsSync(root));
  if(process.platform!=='win32') {
    await assert.rejects(run(files.sha));
    assert.ok(!fs.existsSync(root));
    return;
  }
  const {stdout}=await run(files.sha);
  assert.ok(stdout.includes('OK '+files.files.length));
  assert.equal(called,files.files.length+2);
  await assert.rejects(run(files.sha));
  assert.equal(called,files.files.length+3);
  assert.equal(fs.readdirSync(root,{recursive:true}).length,files.files.length+3);
  for(const file of files.files) assert.deepEqual(fs.readFileSync(path.join(root,file.name)),file.bytes);
});

test('来源面板等待短码时不刷新，指纹分轮显示，停止时释放待处理输入',async()=>{
  const state={name:'<测试>',received:new Set(),count:0,sha:'abc',logs:[]};
  const stop=new AbortController(),io=consoleIO(state,stop.signal);
  const first=io.readPin(1);
  const page=()=>sourcePage(state,'/p');
  assert.match(page(),/\/pin\/1/);
  assert.doesNotMatch(page(),/http-equiv="refresh"|<测试>/);
  state.wait('synthetic');state.wait=null;
  assert.equal(await first,'synthetic');
  io.showProof(1,'00112233445566FF');
  assert.match(page(),/00112233445566FF/);
  const second=io.readPin(2);
  assert.doesNotMatch(page(),/00112233445566FF/);
  assert.match(page(),/\/pin\/2/);
  stop.abort();
  await assert.rejects(second,{name:'AbortError'});
});

test('协助接收只接受本机操作，错误指纹格式、旧轮次、跨来源均不能确认',async t=>{
  const key=randomBytes(20).toString('hex'),site='http://100.70.1.2:50342/aabbccddeeff';
  const options=parse(['--receive',site,'50342',key]);
  assert.throws(()=>parse(['--receive','https://example.org','50342',key]));
  assert.throws(()=>parse(['--receive',site,'80',key]));
  const page=targetPage(site,sources(),folder(),{...options,key});
  assert.match(page,/系统已重新分配端口，只用启动窗口打印的实际链接/);
  assert.match(page,/仅当启动窗口显示的端口为 <b>50342<\/b> 时/);
  assert.ok(page.includes('verify-relay-field-target.cjs') && page.includes('if ($LASTEXITCODE -eq 0)') &&
    page.includes('http://127.0.0.1:50342/'+key));
  const view={logs:[]},stop=new AbortController(),io=receiverIO(view,stop.signal);
  const panel=await openReceiver({...options,port:0},view,()=>stop.abort());
  t.after(()=>panel.close());
  const origin=new URL(panel.url).origin;
  const send=(round,proof,from=origin)=>fetch(panel.url+'/proof/'+round,{method:'POST',redirect:'manual',
    headers:{Origin:from,'Content-Type':'application/x-www-form-urlencoded'},body:'proof='+proof});
  io.showPin(1,'ONLY_LOCAL');
  assert.ok((await (await fetch(panel.url)).text()).includes('ONLY_LOCAL'));
  io.progress('已配对');
  const waiting=io.readProof(1);
  assert.ok(!(await (await fetch(panel.url)).text()).includes('ONLY_LOCAL'));
  assert.equal((await send(1,'A'.repeat(16),site)).status,403);
  assert.equal((await send(2,'A'.repeat(16))).status,409);
  assert.equal((await send(1,'123')).status,400);
  assert.equal((await send(1,'abcdef0123456789')).status,303);
  assert.equal(await waiting,'ABCDEF0123456789');
  assert.equal((await send(1,'A'.repeat(16))).status,409);
  io.showPin(2,'another');
  const second=io.readProof(2);
  stop.abort();
  await assert.rejects(second,{name:'AbortError'});
});
