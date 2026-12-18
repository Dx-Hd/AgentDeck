'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const childProcess=require('node:child_process');
const filesystem=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {runInNewContext}=require('node:vm');
const {createHash,generateKeyPairSync,randomBytes,sign,webcrypto}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {listDevicePeers,deviceNetwork}=require('../core/device-network.cjs');
const {DeviceBridge}=require('../core/device-bridge.cjs');

const installed='C:\\Program Files\\Tailscale\\tailscale.exe';
const network={peerId:'phone-id'};
const local='100.80.1.12',remote='100.110.1.23';
const safari='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

function device(id,letter,address) {
  return {ID:id,PublicKey:'nodekey:'+letter.repeat(64),HostName:'phone',OS:'Android',Online:true,
    InNetworkMap:true,TailscaleIPs:[address,'fd7a:115c:a1e0::1'],DNSName:'private.example',UserID:999};
}

function tailnet(context) {
  const phone=device(network.peerId,'a',remote);
  const self=device('self-id','b',local);
  const state={BackendState:'Running',Self:self,Peer:{[phone.PublicKey]:phone}};
  const fixture={state,self,phone,calls:[],client:installed};
  const realpath=filesystem.realpath;
  context.mock.method(filesystem,'realpath',async filename=>filename===installed?fixture.client:realpath(filename));
  context.mock.method(childProcess,'execFile',(file,args,options,callback)=>{
    fixture.calls.push({file,args,options});
    callback(fixture.error,JSON.stringify(state));
  });
  return fixture;
}

test('只读可信安装路径，过滤本机、离线、过期、非专网和非映射节点，列表不泄漏地址或密钥',async context=>{
  const fixture=tailnet(context);
  const {state}=fixture;
  for(const peer of [
    {...device('offline','c','100.100.9.2'),Online:false},
    {...device('expired','d','100.100.9.3'),KeyExpiry:'2020-01-01T00:00:00Z'},
    {...device('unmapped','e','100.100.9.4'),InNetworkMap:false},
    device('outside','f','100.128.0.1'),device('lan','1','192.168.1.1'),device('missing','2','::1'),
    device('low','3','100.63.255.254'),device('any','4','0.0.0.0'),
  ]) state.Peer[peer.PublicKey]=peer;
  assert.deepEqual(await listDevicePeers(),[{id:network.peerId,name:'phone',os:'Android'}]);
  const [{file,args,options}]=fixture.calls;
  assert.equal(file,installed);
  assert.deepEqual(args,['status','--json']);
  assert.ok(options.windowsHide && options.timeout>0 && !options.shell && !options.env.PATH);
  fixture.client='D:\\untrusted\\tailscale.exe';
  await assert.rejects(listDevicePeers(),/Tailscale/);
  assert.equal(fixture.calls.length,1);
  fixture.client=installed;
  fixture.error=new Error('private.output');
  await assert.rejects(listDevicePeers(),error=>!error.message.includes('private.output'));
});

test('不接受外部地址、歧义设备或停机状态，网络配置无效时不退回回环',async context=>{
  const {state}=tailnet(context);
  const listen=context.mock.method(http.Server.prototype,'listen',()=>assert.fail('不应监听'));
  for(const invalid of [null,false,'phone-id',{},[],{peerId:'self-id'},{peerId:'other'},
    {peerId:'phone-id',host:'0.0.0.0'},{peerId:'phone-id',port:8080},{peerId:'100.64.1.1'}]) {
    await assert.rejects(new DeviceBridge({network:invalid}).open(),/Tailscale/);
  }
  const conflict=device('conflict','c',remote);
  state.Peer[conflict.PublicKey]=conflict;
  await assert.rejects(listDevicePeers(),/Tailscale/);
  conflict.TailscaleIPs=['100.90.1.4'];
  conflict.ID=network.peerId;
  await assert.rejects(deviceNetwork(network),/Tailscale/);
  delete state.Peer[conflict.PublicKey];
  state.BackendState='Stopped';
  await assert.rejects(new DeviceBridge({network}).open(),/Tailscale/);
  assert.equal(listen.mock.callCount(),0);
});

test('身份绑定本机和选定对端的稳定 ID、节点公钥及 IPv4，不以同名替代',async context=>{
  const {state,self,phone}=tailnet(context);
  const binding=await deviceNetwork(network);
  assert.equal(binding.localAddress,local);
  assert.equal(binding.remoteAddress,remote);
  phone.HostName='renamed';
  assert.equal(await binding.verify(),true);
  for(const node of [self,phone]) {
    for(const change of [{ID:'replacement'},{Online:false},{Expired:true},{TailscaleIPs:['100.99.1.2']},
      {PublicKey:'nodekey:'+'f'.repeat(64)}]) {
      const saved={...node};
      Object.assign(node,change);
      if(node===phone) state.Peer={[phone.PublicKey]:phone};
      assert.equal(await binding.verify(),false);
      Object.assign(node,saved);
      state.Peer={[phone.PublicKey]:phone};
    }
  }
});

test('电脑交接对端限在线 Windows，浏览器仍可选手机，配对后继续复核系统类型',async context=>{
  const {state,phone}=tailnet(context);
  const desktop={...device('desktop-id','c','100.77.2.11'),OS:'Windows'};
  state.Peer[desktop.PublicKey]=desktop;
  assert.deepEqual(await listDevicePeers(),[
    {id:network.peerId,name:'phone',os:'Android'},
    {id:desktop.ID,name:'phone',os:'Windows'},
  ]);
  const browser=await deviceNetwork(network);
  const selected={peerId:desktop.ID};
  const binding=await deviceNetwork(selected,{windowsOnly:true});
  desktop.OS='WINDOWS';
  assert.equal(await binding.verify(),true);
  for(const os of ['iOS','Android','macOS','linux','Windows Phone',undefined,null,'']) {
    desktop.OS=phone.OS=os;
    await assert.rejects(deviceNetwork(selected,{windowsOnly:true}),/Windows/);
    assert.equal(await binding.verify(),false);
    assert.equal(await browser.verify(),true);
  }
  desktop.OS='windows';
  desktop.Online=false;
  await assert.rejects(deviceNetwork(selected,{windowsOnly:true}),/Tailscale/);
  assert.equal(await binding.verify(),false);
});

test('iPhone 限定共享仅接受在线 iOS 节点，系统变化不会影响原有浏览器通道的适用范围',async context=>{
  const {phone}=tailnet(context);
  phone.OS='iOS';
  const normal=await deviceNetwork(network);
  const restricted=await deviceNetwork(network,{iosOnly:true});
  assert.equal(restricted.remoteAddress,remote);
  phone.OS='IOS';
  assert.equal(await restricted.verify(),true);
  for(const value of ['Android','Windows','macOS','iPhone','iPadOS','linux','',null,undefined]) {
    phone.OS=value;
    await assert.rejects(deviceNetwork(network,{iosOnly:true}),/iOS|iPhone/);
    assert.equal(await restricted.verify(),false);
    assert.equal(await normal.verify(),true);
  }
  phone.OS='iOS';
  await assert.rejects(deviceNetwork({...network,iosOnly:true}),/Tailscale/);
  phone.Online=false;
  await assert.rejects(deviceNetwork(network,{iosOnly:true}),/Tailscale/);
  assert.equal(await restricted.verify(),false);
});

test('iPhone 限定共享在实际监听前复核所选系统，不向非 iOS 设备签发配对码',async context=>{
  const {phone}=tailnet(context);
  const listen=context.mock.method(http.Server.prototype,'listen',()=>assert.fail('不应启动监听'));
  for(const value of ['Windows','Android',undefined]) {
    phone.OS=value;
    const bridge=new DeviceBridge({network,mobileTrial:true,iphoneOnly:true});
    try {
      await assert.rejects(bridge.open(),/iOS|iPhone/);
      assert.equal(bridge.online(),false);
      assert.deepEqual(bridge.devices(),[]);
    } finally {await bridge.close();}
  }
  assert.equal(listen.mock.callCount(),0);
});

test('电脑交接在主进程复核目标，手机不能开始监听或连接，拒绝后不留会话',async context=>{
  const {phone}=tailnet(context);
  const {Store}=require('../core/store.cjs');
  const {RelayTransfer}=require('../core/relay-transfer.cjs');
  const net=require('node:net');
  const listen=context.mock.method(net,'createServer',()=>assert.fail('不能创建监听服务'));
  const connect=context.mock.method(net,'createConnection',()=>assert.fail('不能连接手机'));
  const store=new Store(':memory:');
  const local={code:'local',directory:'isolated'};
  const relay={db:store.db,engine:{closing:false},root:project=>project,local:()=>local};
  const transfer=new RelayTransfer(relay);
  context.after(async()=>{await transfer.close();store.close();});
  const request={project:'isolated',peerId:phone.ID};
  for(const os of ['iOS','Android',undefined]) {
    phone.OS=os;
    await assert.rejects(transfer.control({...request,operation:'listen'}),/Windows/);
    await assert.rejects(transfer.control({...request,operation:'connect',pin:'18566-ABCD-EFGH-JKLM-NPQR-STUV'}),/Windows/);
    assert.deepEqual(transfer.status(request),{session:null,inbox:[],outbox:[]});
    assert.equal(transfer.jobs.size,0);
  }
  assert.equal(listen.mock.callCount(),0);
  assert.equal(connect.mock.callCount(),0);
});

async function transport(context,options={},platform='Android') {
  const fixture=tailnet(context);
  fixture.phone.OS=platform;
  const listen=http.Server.prototype.listen;
  fixture.source=remote;
  fixture.destination=local;
  context.mock.method(http.Server.prototype,'listen',function(port,address,ready) {
    fixture.bound={port,address};
    this.prependListener('connection',socket=>{
      Object.defineProperties(socket,{
        remoteAddress:{value:fixture.source},localAddress:{value:fixture.destination},
      });
    });
    return listen.call(this,0,'127.0.0.1',ready);
  });
  const bridge=new DeviceBridge({network,...options});
  context.after(()=>bridge.close());
  const opened=await bridge.open();
  const address=new URL(opened.url);
  function request(endpoint,{method='GET',headers={},body=''}={}) {
    return new Promise((resolve,reject)=>{
      const outgoing=http.request({host:'127.0.0.1',port:address.port,method,path:endpoint,agent:false,
        headers:{Host:address.host,...(method==='POST'?{Origin:address.origin,'Content-Type':'application/json',
          'Content-Length':Buffer.byteLength(body)}:{}),...headers}},response=>{
        const chunks=[];
        response.on('data',chunk=>chunks.push(chunk));
        response.on('error',reject);
        response.on('end',()=>{
          const text=Buffer.concat(chunks).toString();
          resolve({status:response.statusCode,ok:response.statusCode===200,headers:response.headers,text,
            json:()=>JSON.parse(text)});
        });
      });
      outgoing.on('error',reject);
      outgoing.setTimeout(4000,()=>outgoing.destroy(new Error('超时')));
      outgoing.end(body);
    });
  }
  return {fixture,bridge,opened,request,origin:address.origin};
}

async function authorize({request,opened,origin},agent) {
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const point=publicKey.export({format:'der',type:'spki'}).subarray(-65);
  const secret=randomBytes(32);
  const tokenHash=createHash('sha256').update(secret).digest('base64url');
  let deviceId='';
  function frame(endpoint,value) {
    const nonce=randomBytes(16).toString('base64url');
    const body=JSON.stringify(value);
    const raw=JSON.stringify(['agentdeck-device-v1',origin,'POST',endpoint,deviceId,nonce,body]);
    const signature=sign('sha256',Buffer.from(raw),{key:privateKey,dsaEncoding:'ieee-p1363'});
    return {body,method:'POST',headers:{'X-Device-Nonce':nonce,'X-Device-Signature':signature.toString('base64url'),
      ...(agent?{'User-Agent':agent}:{}),
      ...(deviceId?{'X-Device-Id':deviceId,Authorization:'Bearer '+secret.toString('base64url')}:{})}};
  }
  const post=(endpoint,value={})=>request(endpoint,frame(endpoint,value));
  const response=await post('/api/pair',{code:opened.code,publicKey:point.toString('base64url'),tokenHash});
  assert.equal(response.status,200);
  deviceId=response.json().id;
  return {post,frame,deviceId,receipt:response};
}

test('iPhone 限定共享使用真实签名读取，响应前 iOS 身份发生漂移时丢弃摘要并清除旧授权',async context=>{
  let reads=0;
  const setup=await transport(context,{mobileTrial:true,iphoneOnly:true,onState:device=>{
    if(++reads===2) setup.fixture.phone.OS='Android';
    return {projectRef:'protected-ref',deviceId:device.id,expiresAt:device.expiresAt,permissions:{details:true},tasks:[]};
  }},'iOS');
  const {post,deviceId,receipt}=await authorize(setup,safari);
  assert.deepEqual(Object.keys(receipt.json()).sort(),['expiresAt','id']);
  assert.equal(receipt.headers['x-agentdeck-mobile-recovery'],'read-v1');
  const initial=await post('/api/state');
  assert.equal(initial.status,200);
  assert.equal(initial.json().mobileTrial,true);
  assert.equal(initial.json().permissions.details,true);
  const denied=await post('/api/state');
  assert.equal(denied.status,401);
  assert.doesNotMatch(denied.text,/protected-ref|permissions|tasks/);
  assert.equal(reads,2);
  assert.equal(setup.bridge.online(),false);
  assert.equal(setup.bridge.valid(deviceId),false);
  assert.deepEqual(setup.bridge.devices(),[]);
  setup.fixture.phone.OS='iOS';
  assert.equal(await setup.bridge.verifyNetwork(),false);
  await assert.rejects(post('/api/state'));
});

test('只绑定本机精确 IPv4，错误对端、来源、Host 或转发伪装在配对前即被拦截',async context=>{
  const {fixture,request,opened}=await transport(context);
  assert.deepEqual(fixture.bound,{port:0,address:local});
  assert.equal(new URL(opened.url).hostname,local);
  assert.deepEqual(opened.network,network);
  assert.equal((await request('/')).status,200);
  fixture.source='100.110.1.24';
  await assert.rejects(request('/',{headers:{'X-Forwarded-For':remote}}),{code:'ECONNRESET'});
  fixture.source=remote;
  fixture.destination='127.0.0.1';
  await assert.rejects(request('/'),{code:'ECONNRESET'});
  fixture.destination=local;
  for(const headers of [{Host:'localhost'},{Origin:'null'},{'Sec-Fetch-Site':'cross-site'}])
    assert.equal((await request('/',{headers})).status,403);
  assert.equal((await request('/api/pair',{method:'POST',headers:{Origin:'http://127.0.0.1'},body:'{}'})).status,403);
});

test('新动作严格限制正文，摘要只投影计数、风险标签和数字条目，签名重放仍被拒绝',async context=>{
  const actions=[];
  const permissions={resume:true,rework:true,cancel:true,decision:true};
  const transportSession=await transport(context,{
    onState:device=>({projectRef:'project',deviceId:device.id,expiresAt:device.expiresAt,permissions:{...permissions,push:true},
      tasks:[{ref:'task',version:'version',state:'failed',kind:'项目任务',round:1,
        checked:{passed:1,unverified:2,failed:3},progress:{completed:1,total:3,prompt:'private'},
        changes:{files:2,added:4,removed:5,path:'private'},risks:['待决策','private','验收失败'],
        actions:[{id:'one',action:'rework',item:3,stepId:'private'},{id:'two',action:'decision',item:'private'}]}]}),
    onAction:(device,body)=>{actions.push(body);return {state:'applied',duplicate:false};},
  });
  const {post,frame}=await authorize(transportSession);
  const response=await post('/api/state');
  assert.equal(response.status,200);
  assert.doesNotMatch(response.text,/private|push/);
  const summary=response.json();
  assert.deepEqual(summary.permissions,permissions);
  const [task]=summary.tasks;
  assert.deepEqual(task.progress,{completed:1,total:3});
  assert.deepEqual(task.changes,{files:2,added:4,removed:5});
  assert.deepEqual(task.risks,['待决策','验收失败']);
  assert.deepEqual(task.actions,[{id:'one',action:'rework',item:3},{id:'two',action:'decision'}]);
  const base={id:'one',ref:'task',version:'version'};
  for(const action of ['resume','rework','cancel']) {
    assert.equal((await post('/api/act',{...base,action,text:'extra'})).status,400);
    assert.equal((await post('/api/act',{...base,action,item:1})).status,400);
    assert.equal((await post('/api/act',{...base,action})).status,200);
  }
  for(const text of [undefined,' ','过'.repeat(501)]) {
    assert.equal((await post('/api/act',{...base,action:'decision',text})).status,400);
  }
  const packet=frame('/api/act',{...base,action:'decision',text:'答'.repeat(500)});
  assert.equal((await transportSession.request('/api/act',packet)).status,200);
  assert.equal((await transportSession.request('/api/act',packet)).status,401);
  assert.deepEqual(actions.map(body=>body.action),Object.keys(permissions));
});

test('掉线后拒绝已签名的操作，撤销已发授权和配对码，恢复在线也不复用旧会话',async context=>{
  let calls=0;
  const setup=await transport(context,{onAction:()=>{calls++;}});
  const {post,deviceId}=await authorize(setup);
  setup.bridge.issue();
  setup.fixture.phone.Online=false;
  assert.equal((await post('/api/act',{id:'one',ref:'task',version:'v1',action:'resume'})).status,401);
  setup.fixture.phone.Online=true;
  assert.equal(calls,0);
  assert.equal(setup.bridge.online(),false);
  assert.equal(setup.bridge.valid(deviceId),false);
  assert.equal(await setup.bridge.verifyNetwork(),false);
  assert.throws(()=>setup.bridge.issue());
  await assert.rejects(setup.request('/'));
});

test('摘要读取中对端被替换，旧设备即使地址不变也收不到数据',async context=>{
  const setup=await transport(context,{onState:device=>{
    setup.fixture.phone.ID='other';
    return {projectRef:'private',deviceId:device.id,expiresAt:device.expiresAt,permissions:{},tasks:[]};
  }});
  const {post}=await authorize(setup);
  const response=await post('/api/state');
  assert.equal(response.status,401);
  assert.doesNotMatch(response.text,/private/);
  assert.deepEqual(setup.bridge.devices(),[]);
});

test('无浏览器流量时也定期核验，客户端故障会终止监听和授权',async context=>{
  const intervals=[];
  const schedule=globalThis.setInterval;
  context.mock.method(globalThis,'setInterval',(callback,milliseconds,...args)=>{
    if(milliseconds===5000) intervals.push(callback);
    return schedule(callback,milliseconds,...args);
  });
  const setup=await transport(context);
  const {deviceId}=await authorize(setup);
  assert.ok(setup.bridge.valid(deviceId));
  setup.fixture.error=new Error('status failed');
  assert.equal(intervals.length,1);
  intervals[0]();
  await delay(0);
  assert.equal(setup.bridge.online(),false);
  assert.equal(setup.bridge.valid(deviceId),false);
  await assert.rejects(setup.request('/'));
});

test('启动期间关闭服务，未完成的身份查询不能重新打开监听',async context=>{
  tailnet(context);
  const listen=context.mock.method(http.Server.prototype,'listen',()=>assert.fail('不应监听'));
  const bridge=new DeviceBridge({network});
  const opening=bridge.open();
  const closing=bridge.close();
  await assert.rejects(opening,/停止/);
  await closing;
  assert.equal(bridge.online(),false);
  assert.equal(listen.mock.callCount(),0);
});

function networkPage(setup,client,agent) {
  const nodes=new Map(),requests=[],timers=new Set();
  function element(tag) {
    return {tag,dataset:{},value:'',children:[],append(...items){this.children.push(...items);},
      replaceChildren(...items){this.children=items;},setAttribute(name,value){this[name]=value;},
      querySelectorAll(tag){return this.children.filter(item=>item.tag===tag);},
      addEventListener(name,handler){this[name]=handler;}};
  }
  function byId(id) {
    if(!nodes.has(id)) nodes.set(id,element());
    return nodes.get(id);
  }
  const document={getElementById:byId,createElement:element,querySelectorAll:()=>[],addEventListener(){}};
  const crypto={getRandomValues:bytes=>webcrypto.getRandomValues(bytes)};
  const fetch=async(endpoint,options)=>{
    const response=await setup.request(endpoint,agent?{...options,headers:{...options.headers,'User-Agent':agent}}:options);
    requests.push([endpoint,response.status]);
    return new Response(response.text,{status:response.status,headers:response.headers});
  };
  const window=element('window');
  runInNewContext(client,{crypto,document,fetch,window,location:{origin:setup.origin},
    TextEncoder,Uint8Array,btoa,AbortController,setTimeout(){const id=Symbol();timers.add(id);return id;},
    clearTimeout(id){timers.delete(id);}},{timeout:3000});
  byId('code').value=setup.opened.code;
  byId('connect').click();
  return {byId,window,crypto,requests,timers};
}

test('iPhone 限定共享的专网脚本离线时清屏，恢复只重读一次，撤权后不再保留详情或轮询',async context=>{
  const setup=await transport(context,{iphoneOnly:true,mobileTrial:true,onState:device=>({
    projectRef:'selected',deviceId:device.id,expiresAt:device.expiresAt,permissions:{details:true},
    tasks:[{ref:'sample',version:'v1',kind:'项目任务',round:1,state:'completed',actions:[],
      checked:{passed:0,failed:0,unverified:1},details:{checks:[{kind:'manual',required:true,state:'unverified'}]}}]})},'iOS');
  const resource=await setup.request('/client.js');
  assert.equal(resource.status,200);
  const {byId,window,requests,timers}=networkPage(setup,resource.text,safari);
  const visible=async()=>{
    const deadline=Date.now()+4000;
    while(byId('summary').hidden!==false && Date.now()<deadline) await delay(10);
    assert.equal(byId('summary').hidden,false,byId('feedback').textContent);
    assert.match(byId('access').textContent,/脱敏详情/);
    assert.match(byId('project').textContent,/selected/);
    assert.ok(byId('tasks').children[0].children.some(item=>item.dataset.testid==='device-detail-sample'));
  };
  const cleared=()=>{
    assert.equal(byId('summary').hidden,true);
    assert.equal(byId('tasks').children.length,0);
    for(const name of ['access','project','count','overview']) assert.equal(byId(name).textContent,'');
  };
  await visible();
  const [device]=setup.bridge.devices();
  window.offline();
  cleared();
  assert.equal(byId('recovery').hidden,false);
  window.online();
  await visible();
  assert.equal(setup.bridge.devices()[0].id,device.id);
  assert.equal(setup.bridge.revoke(device.id),true);
  await byId('refresh').click();
  cleared();
  assert.equal(byId('pair').hidden,false);
  assert.equal(byId('recovery').hidden,true);
  assert.equal(timers.size,0);
  assert.deepEqual(requests,[['/api/pair',200],['/api/state',200],['/api/state',200],['/api/state',401]]);
});

test('正式构建的独立脚本在无 subtle 的浏览器中使用真实 P-256 私钥完成配对和摘要签名',async context=>{
  const root=await filesystem.mkdtemp(path.join(os.tmpdir(),'agentdeck-network-'));
  context.after(()=>filesystem.rm(root,{recursive:true,force:true,maxRetries:3}));
  const {buildMain}=await import('../scripts/build-main.mjs');
  await buildMain(path.join(root,'main.cjs'));
  const core=path.join(root,'core');
  await filesystem.copyFile(require.resolve('../core/device-network.cjs'),path.join(core,'device-network.cjs'));
  const client=await require(path.join(core,'device-network.cjs')).networkClient();
  assert.doesNotMatch(client,/require\(|\beval\b|ipcRenderer|localStorage|sessionStorage|document\.cookie/);
  assert.match(await filesystem.readFile(path.join(core,'device-network-licenses.txt'),'utf8'),/@noble\/hashes/);
  const setup=await transport(context,{onState:device=>({projectRef:'project',deviceId:device.id,
    expiresAt:device.expiresAt,permissions:{},tasks:[]})});
  const resource=await setup.request('/client.js');
  assert.equal(resource.status,200);
  assert.match(resource.headers['content-security-policy'],/script-src 'self'/);
  assert.equal(resource.text.includes(setup.opened.code),false);
  assert.ok(resource.text===client);
  const {byId,requests,crypto}=networkPage(setup,client);
  const deadline=Date.now()+4000;
  while(!byId('pair').hidden && !byId('feedback').className && Date.now()<deadline) await delay(10);
  assert.deepEqual(requests,[['/api/pair',200],['/api/state',200]],byId('feedback').textContent);
  assert.equal(byId('pair').hidden,true);
  assert.match(byId('project').textContent,/project/);
  assert.equal(crypto.subtle,undefined);
});
