'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Script}=require('node:vm');
const {webcrypto,randomBytes,createHash}=require('node:crypto');
const {DeviceBridge}=require('../core/device-bridge.cjs');
const {DeviceHub}=require('../core/device-hub.cjs');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');

const permissions={pause:true,reply:true,approve:true,route:true};
const action={action:'reply',id:'reply-id',ref:'task-01',version:'version-01',text:'仅供本机用户查看'};
const encode=bytes=>Buffer.from(bytes).toString('base64url');
const digest=bytes=>createHash('sha256').update(bytes).digest('base64url');

function projection(device) {
  return {deviceId:device.id,expiresAt:device.expiresAt,projectRef:'project-01',permissions,
    tasks:[{ref:'task-01',version:'version-01',state:'running',kind:'持续目标',round:3,
      checked:{passed:2,failed:1,unverified:4},actions:[{action:'pause',id:'pause-id'},{action:'reply',id:'reply-id'}]},
    {ref:'task-02',version:'version-02',state:'completed',kind:'项目任务',round:1,
      checked:{passed:1,failed:0,unverified:1},actions:[{action:'approve',item:2,id:'approval-id'}]}],
    target:{id:'computer-01',version:'target-version',baseline:'baseline-01',available:true,actionId:'route-id'}};
}

function request(url,path,{method='GET',headers={},body=''}={}) {
  const address=new URL(url);
  assert.equal(address.hostname,'127.0.0.1');
  return new Promise((resolve,reject)=>{
    const outgoing=http.request({host:'127.0.0.1',port:address.port,method,path,agent:false,headers:{
      ...(method==='POST'?{Origin:address.origin,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}:{}),
      ...headers,
    }},response=>{
      const chunks=[];
      response.on('data',chunk=>chunks.push(chunk));
      response.on('end',()=>{
        const text=Buffer.concat(chunks).toString('utf8');
        resolve({status:response.statusCode,headers:response.headers,text,json:()=>JSON.parse(text)});
      });
      response.on('error',reject);
    });
    outgoing.setTimeout(3000,()=>outgoing.destroy(new Error('本机请求未及时完成。')));
    outgoing.on('error',reject);
    outgoing.end(body);
  });
}

async function fixture(context,options={}) {
  const reads=[],actions=[];
  const bridge=new DeviceBridge({
    async onState(device) {
      reads.push(device);
      return projection(device);
    },
    async onAction(device,body) {
      actions.push({device,body});
      return {state:body.action==='route'?'pending':'applied',duplicate:false};
    },
    ...options,
  });
  context.after(()=>bridge.close());
  const opened=await bridge.open();
  const send=(path,config)=>request(opened.url,path,config);
  return {bridge,reads,actions,send,...opened};
}

async function identity(url) {
  const keys=await webcrypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
  const publicKey=encode(await webcrypto.subtle.exportKey('raw',keys.publicKey));
  const token=randomBytes(32);
  const origin=new URL(url).origin;
  const frame=async(path,value,deviceId='',nonce=encode(randomBytes(16)))=>{
    const body=JSON.stringify(value);
    const bytes=Buffer.from(JSON.stringify(['agentdeck-device-v1',origin,'POST',path,deviceId,nonce,body]));
    const signature=await webcrypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},keys.privateKey,bytes);
    return {method:'POST',body,headers:{'X-Device-Nonce':nonce,'X-Device-Signature':encode(signature),
      ...(deviceId?{'X-Device-Id':deviceId,Authorization:'Bearer '+encode(token)}:{})}};
  };
  const pairFrame=code=>frame('/api/pair',{code,publicKey,tokenHash:digest(token)});
  const pair=async code=>request(url,'/api/pair',await pairFrame(code));
  return {frame,pairFrame,pair,token};
}

async function authorize(setup,code=setup.code) {
  const client=await identity(setup.url);
  const result=await client.pair(code);
  assert.equal(result.status,200);
  const device=result.json();
  assert.deepEqual(Object.keys(device).sort(),['expiresAt','id']);
  assert.match(device.id,/^[a-z0-9]{12,32}$/);
  assert.equal(device.expiresAt,setup.expiresAt);
  const post=async(path,body={})=>setup.send(path,await client.frame(path,body,device.id));
  return {...client,device,post};
}

test('仅提供三个同源静态资源，严格限制 Host、来源、路径、方法及请求大小',async context=>{
  const {url,code,send,reads,actions}=await fixture(context);
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+\/$/);
  const document=await send('/');
  assert.equal(document.status,200);
  assert.match(document.text,/<script defer src="\/client\.js"><\/script>/);
  assert.match(document.text,/<link rel="stylesheet" href="\/style\.css">/);
  assert.doesNotMatch(document.text,/<style|on(?:load|click)=/i);
  const client=await send('/client.js'),style=await send('/style.css');
  assert.match(client.headers['content-type'],/^text\/javascript/);
  assert.match(style.headers['content-type'],/^text\/css/);
  assert.doesNotMatch(client.text,/innerHTML|\beval\b|localStorage|sessionStorage|document\.cookie|indexedDB|ipcRenderer|window\.agentDeck/);
  for(const resource of [document,client,style]) {
    assert.equal(resource.status,200);
    assert.equal(resource.text.includes(code),false);
    assert.match(resource.headers['cache-control'],/no-store/);
    const policy=resource.headers['content-security-policy'];
    assert.match(policy,/default-src 'none'/);
    assert.match(policy,/frame-ancestors 'none'/);
    assert.match(policy,/connect-src 'self'/);
    assert.doesNotMatch(policy,/unsafe-|https?:/);
    assert.equal(resource.headers['set-cookie'],undefined);
    assert.equal(resource.headers['access-control-allow-origin'],undefined);
  }
  for(const path of ['/?input=ignored','/client.js?extra','/api/state','/project/file','/../main.cjs'])
    assert.equal((await send(path)).status,404);
  assert.equal((await send('/',{headers:{Host:'localhost:'+new URL(url).port}})).status,403);
  assert.equal((await send('/',{headers:{'Sec-Fetch-Site':'cross-site'}})).status,403);
  const post={method:'POST',body:'{}'};
  for(const headers of [{Origin:'null'},{Origin:'http://127.0.0.1:1'},{Origin:''},{'Sec-Fetch-Site':'same-site'}])
    assert.equal((await send('/api/state',{...post,headers})).status,403);
  assert.equal((await send('/api/state',{...post,headers:{'Content-Type':'text/plain'}})).status,415);
  assert.equal((await send('/api/state',{...post,body:' '.repeat(8193)})).status,413);
  assert.equal((await send('/api/other',post)).status,404);
  assert.equal((await send('/api/state',post)).status,401);
  assert.deepEqual([reads,actions],[[],[]]);
});

test('仅增强模式成功配对声明可恢复首读，配对正文与旧模式保持一致',async context=>{
  const header='x-agentdeck-mobile-recovery';
  for(const mobileTrial of [true,false]) {
    const setup=await fixture(context,{mobileTrial});
    const client=await identity(setup.url);
    const issued=await client.pair(setup.code);
    assert.equal(issued.status,200);
    assert.equal(issued.headers[header],mobileTrial?'read-v1':undefined);
    assert.deepEqual(Object.keys(issued.json()).sort(),['expiresAt','id']);
    const replay=await client.pair(setup.code);
    assert.equal(replay.status,401);
    assert.equal(replay.headers[header],undefined);
    assert.equal(setup.bridge.devices().length,1);
    assert.deepEqual([setup.reads,setup.actions],[[],[]]);
  }
});

test('配对码替换、到期、单次消费及四台设备上限，关闭同步失效并可再次开启',async context=>{
  let clock=Date.now();
  const setup=await fixture(context,{now:()=>clock});
  const {url,bridge,code,expiresAt,codeExpiresAt}=setup;
  assert.equal(expiresAt-clock,900000);
  assert.equal(codeExpiresAt-clock,120000);
  const client=await identity(url);
  const next=bridge.issue();
  assert.notEqual(next.code,code);
  assert.equal((await client.pair(code)).status,401);
  clock=next.codeExpiresAt;
  assert.equal((await client.pair(next.code)).status,401);
  const current=bridge.issue();
  const pairings=await Promise.all([client.pair(current.code),client.pair(current.code)]);
  assert.deepEqual(pairings.map(result=>result.status).sort(),[200,401]);
  const first=pairings.find(result=>result.status===200).json();
  assert.equal(bridge.valid(first.id),true);
  for(let index=0;index<3;index++) await authorize(setup,bridge.issue().code);
  assert.equal(new Set(bridge.devices().map(device=>device.id)).size,4);
  assert.throws(()=>bridge.issue(),/4/);
  assert.equal(bridge.revoke(first.id),true);
  assert.equal(bridge.valid(first.id),false);
  const final=await authorize(setup,bridge.issue().code);
  const stopping=bridge.close();
  assert.equal(bridge.valid(final.device.id),false);
  assert.deepEqual(bridge.devices(),[]);
  assert.throws(()=>bridge.issue());
  await stopping;
  await assert.rejects(setup.send('/'));
  const again=await bridge.open();
  assert.notEqual(again.code,code);
  assert.equal(bridge.valid(final.device.id),false);
});

test('授权到期后不再调用主模块，临近停止时配对码到期时间不越界',async context=>{
  let clock=Date.now();
  const setup=await fixture(context,{now:()=>clock});
  const {bridge,expiresAt,reads}=setup;
  const client=await authorize(setup);
  clock=expiresAt-1500;
  assert.equal(bridge.issue().codeExpiresAt,expiresAt);
  assert.equal((await client.post('/api/state')).status,200);
  clock=expiresAt;
  assert.equal(bridge.valid(client.device.id),false);
  assert.deepEqual(bridge.devices(),[]);
  assert.equal((await client.post('/api/state')).status,401);
  assert.equal(reads.length,1);
});

test('签名绑定来源、令牌、设备、路径和正文，随机数不能跨接口重复使用',async context=>{
  const setup=await fixture(context);
  const {send,bridge,reads,actions}=setup;
  const first=await authorize(setup),other=await authorize(setup,bridge.issue().code);
  const id=first.device.id;
  const frame=await first.frame('/api/state',{},id);
  assert.equal((await send('/api/state',frame)).status,200);
  assert.equal((await send('/api/state',frame)).status,401);
  const recycled=await first.frame('/api/act',action,id,frame.headers['X-Device-Nonce']);
  assert.equal((await send('/api/act',recycled)).status,401);
  const replacement=await other.frame('/api/act',action,id);
  replacement.headers.Authorization=frame.headers.Authorization;
  assert.equal((await send('/api/act',replacement)).status,401);
  const signed=await first.frame('/api/act',action,id);
  const change=headers=>({...signed,headers:{...signed.headers,...headers}});
  for(const headers of [{'X-Device-Id':other.device.id},{'X-Device-Signature':encode(randomBytes(64))},
    {Authorization:'Bearer '+encode(other.token)},{'X-Device-Nonce':encode(randomBytes(16))}])
    assert.equal((await send('/api/act',change(headers))).status,401);
  assert.equal((await send('/api/state',signed)).status,401);
  assert.equal((await send('/api/act',{...signed,body:JSON.stringify({...action,text:'改过的内容'})})).status,401);
  assert.equal((await send('/api/act',signed)).status,200);
  assert.equal((await send('/api/act',signed)).status,401);
  assert.deepEqual(actions,[{device:first.device,body:action}]);
  assert.deepEqual(reads,[first.device]);
});

test('只转发限定动作，认证字段不进入回调，状态和回执不返回附加字段或内部错误',async context=>{
  const setup=await fixture(context);
  const {bridge,actions,reads}=setup;
  const client=await authorize(setup);
  for(const invalid of [{...action,token:'ignored'},{...action,deviceId:client.device.id},{...action,action:'write'},
    {...action,action:'pause'},{...action,text:' '},{...action,action:'approve',text:'超'.repeat(501)},
    {...action,action:'route',text:'长'.repeat(1001)},{...action,version:''},{...action,text:undefined},null])
    assert.equal((await client.post('/api/act',invalid)).status,400);
  assert.equal((await client.post('/api/state',{project:'other'})).status,400);
  assert.deepEqual([actions,reads],[[],[]]);
  bridge.onState=async device=>{
    const data=projection(device);
    data.path='private-project';
    data.tasks[0].prompt='private-prompt';
    data.tasks[0].actions[0].token='private-token';
    data.target.private='private-target';
    return data;
  };
  const summary=await client.post('/api/state');
  assert.deepEqual(summary.json(),projection(client.device));
  bridge.onAction=async()=>({state:'pending',duplicate:true,secret:'private-receipt'});
  const receipt=await client.post('/api/act',{...action,action:'route',text:'字'.repeat(1000)});
  assert.deepEqual(receipt.json(),{state:'pending',duplicate:true});
  bridge.onAction=bridge.onState=async()=>{throw new Error('private-error '+setup.code);};
  const rejected=await client.post('/api/act',action);
  assert.equal(rejected.status,409);
  assert.deepEqual(rejected.json(),{error:'review'});
  const inaccessible=await client.post('/api/state');
  assert.equal(inaccessible.status,401);
  assert.deepEqual(inaccessible.json(),{error:'pair'});
});

test('撤销与正在读取的摘要竞争时不回传旧数据，错误尝试限流不消耗有效配对码',async context=>{
  let clock=Date.now();
  const entered=Promise.withResolvers(),finish=Promise.withResolvers();
  const setup=await fixture(context,{now:()=>clock,onState:async device=>{
    entered.resolve();
    await finish.promise;
    return projection(device);
  }});
  const client=await authorize(setup);
  const response=client.post('/api/state');
  await entered.promise;
  setup.bridge.revoke(client.device.id);
  finish.resolve();
  assert.equal((await response).status,401);
  assert.equal((await client.post('/api/act',action)).status,401);
  const replacement=setup.bridge.issue();
  const invalid=await client.pairFrame('invalid');
  for(let index=0;index<11;index++) assert.equal((await setup.send('/api/pair',invalid)).status,401);
  assert.equal((await client.pair(replacement.code)).status,429);
  clock+=60001;
  assert.equal((await client.pair(replacement.code)).status,200);
});

for(const [scenario,title] of [
  ['pending','确认前断开，重连后只恢复待确认申请'],
  ['applied','确认后回执返回前断开，重放不重复执行'],
  ['drift','断开期间目标文件变化，拒绝旧版本且保留变更'],
  ['revoke','断开期间撤销设备，拒绝旧申请及重连'],
]) {
  test('真实回环连接：'+title,context=>checkInterruptedRequest(context,scenario));
}

async function checkInterruptedRequest(context,scenario) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-device-wire-'));
  const project=path.join(root,'shop');
  await fs.mkdir(project);
  const store=new Store(path.join(root,'workspace.sqlite'));
  const calls=[];
  const engine=new Engine(store,{runStep:async input=>{
    input.beforePrompt?.(input.role);
    calls.push([input.project,input.role.id,input.role.access]);
    return {text:'本机分析已完成'};
  }});
  engine.tools=[{id:'codex',available:true,access:['read']}];
  const saved=Promise.withResolvers(),release=Promise.withResolvers();
  const hub=new DeviceHub(engine,{createBridge:callbacks=>new DeviceBridge({...callbacks,
    onAction:async(device,body)=>{
      const receipt=await callbacks.onAction(device,body);
      if(!receipt.duplicate) {
        saved.resolve();
        await release.promise;
      }
      return receipt;
    },
  })});
  context.after(async()=>{
    release.resolve();
    await hub.close();
    await engine.stop();
    store.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  await engine.setProject(project);
  const setup=await hub.control({operation:'enable',permissions:{route:true},project});
  const client=await authorize({...setup,send:(endpoint,config)=>request(setup.url,endpoint,config)});
  const {target}=(await client.post('/api/state')).json();
  const body={id:target.actionId,action:'route',version:target.version,ref:target.id,text:'仅分析本机商城。'};
  const packet=await client.frame('/api/act',body,client.device.id);
  const address=new URL(setup.url);
  assert.equal(address.hostname,'127.0.0.1');
  const socket=http.request(new URL('/api/act',setup.url),{method:'POST',agent:false,headers:{
    Origin:address.origin,'Content-Type':'application/json','Content-Length':Buffer.byteLength(packet.body),...packet.headers,
  }});
  const aborted=Promise.withResolvers();
  socket.once('response',response=>{response.resume();aborted.reject(new Error('请求不应取得回执'));});
  socket.once('error',error=>aborted.resolve(error.code));
  socket.end(packet.body);
  const timeout=AbortSignal.timeout(5000);
  await Promise.race([saved.promise,new Promise((resolve,reject)=>timeout.addEventListener('abort',()=>reject(timeout.reason),{once:true}))]);
  const decision={project,operation:'accept',sessionId:setup.sessionId,id:body.id,version:body.version};
  assert.equal(calls.length,0);
  assert.deepEqual(hub.status({project}).requests.map(item=>[item.id,item.version,item.deviceId,item.baseline]),
    [[body.id,body.version,client.device.id,target.baseline]]);
  if(scenario==='applied') {
    await hub.control(decision);
    assert.equal(hub.status({project}).requests.length,0);
    assert.equal(store.threads.size,1);
    assert.equal(hub.status({project}).activity.find(item=>item.action==='route').state,'applied');
  }
  socket.destroy();
  assert.equal(await aborted.promise,'ECONNRESET');
  release.resolve();
  const revoke=()=>hub.control({project,operation:'revoke',sessionId:setup.sessionId,deviceId:client.device.id});
  if(scenario==='drift' || scenario==='revoke') {
    if(scenario==='drift') {
      const filename=path.join(project,'document.txt');
      await fs.writeFile(filename,'本机保留的更新');
      await assert.rejects(hub.control(decision),/基线/);
      assert.equal((await client.post('/api/act',body)).status,409);
      assert.equal((await client.post('/api/state')).json().target.available,false);
      assert.equal(await fs.readFile(filename,'utf8'),'本机保留的更新');
    } else {
      await revoke();
      await assert.rejects(hub.control(decision),/版本/);
      assert.equal((await client.post('/api/state')).status,401);
      assert.equal((await client.post('/api/act',body)).status,401);
    }
    const status=hub.status({project});
    assert.equal(status.requests.length,0);
    assert.equal(status.activity.find(item=>item.action==='route').state,'rejected');
    assert.equal(store.threads.size,0);
    assert.equal(calls.length,0);
    return;
  }
  assert.deepEqual((await client.post('/api/act',body)).json(),{state:scenario,duplicate:true});
  if(scenario==='pending') {
    assert.equal(calls.length,0);
    assert.equal(hub.status({project}).requests.length,1);
    await hub.control(decision);
  }
  await assert.rejects(hub.control(decision),/版本/);
  const deadline=Date.now()+5000;
  while(engine.pending.length || engine.active.size) {
    if(Date.now()>=deadline) throw new Error('只读任务未结束');
    await delay(5);
  }
  assert.deepEqual((await client.post('/api/act',body)).json(),{state:'applied',duplicate:true});
  assert.equal((await client.post('/api/act',{...body,text:'替换内容'})).status,409);
  const status=await revoke();
  assert.equal(status.devices.length,0);
  assert.equal((await client.post('/api/state')).status,401);
  assert.equal((await client.post('/api/act',body)).status,401);
  assert.deepEqual(calls,[[project,'manager','read']]);
  assert.equal(store.threads.size,1);
  const [thread]=store.threads.values();
  assert.deepEqual(thread.runs.map(run=>[run.state,run.source.requestId]),[['completed',body.id]]);
  assert.equal(status.activity.length,2);
  assert.ok(status.activity.every(item=>item.runId===thread.runs[0].id && item.state==='applied'));
  assert.equal(hub.status({project}).requests.length,0);
  assert.deepEqual(await fs.readdir(project),[]);
}
