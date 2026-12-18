'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {createHash,generateKeyPairSync,randomBytes,sign}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {DeviceBridge}=require('../core/device-bridge.cjs');
const {DeviceHub}=require('../core/device-hub.cjs');
const {taskDetails,safeDetails}=require('../core/device-mobile.cjs');

const privateText='private-note-783001';
const manual={version:1,items:[{kind:'manual',required:true,id:'proof',text:privateText}]};
const reply={version:1,items:[{kind:'reply',required:true,id:'answer',text:privateText,replyContains:'需要补齐的答复'}]};
const namedPhone={peerId:'phone-ios'};
const safari='Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

async function until(test) {
  const deadline=Date.now()+8000;
  while(!test()) {
    assert.ok(Date.now()<deadline,'本机模拟派发未完成');
    await delay(5);
  }
}

async function fixture(context,{trial=true,iphoneSharing=false}={}) {
  const folder=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-mobile-control-')));
  const project=path.join(folder,'shop'),other=path.join(folder,'other','shop');
  await fs.mkdir(project);
  await fs.mkdir(other,{recursive:true});
  const state={time:Date.now(),calls:[],project,other,online:true};
  const store=new Store(path.join(folder,'workspace.sqlite'));
  const engine=state.engine=new Engine(store,{runStep:async input=>{
    state.calls.push(input);
    input.beforePrompt?.(input.role);
    return state.respond?state.respond(input):{text:privateText};
  }},()=>{},new ProposalWorkspaces(folder));
  engine.tools=[{id:'codex',available:true,access:['read','write'],path:privateText}];
  await engine.setProject(other);
  await engine.setProject(project);
  const hub=state.hub=new DeviceHub(engine,{mobileTrial:trial,iphoneSharing,now:()=>state.time,
    createBridge:options=>{
      // Real signed HTTP on loopback only. Simulate the named network peer
      // binding here; the Tailscale lookup has its own isolated test suite.
      const bridge=new DeviceBridge({...options,network:undefined});
      if(options.network) {
        const open=bridge.open.bind(bridge);
        bridge.open=async()=>({...await open(),network:options.network});
        bridge.verifyNetwork=async()=>state.online;
      }
      return bridge;
    }});
  context.after(async()=>{
    await hub.close();
    await engine.stop();
    store.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4});
  });
  state.enable=(permissions,network)=>hub.control({project,operation:'enable',permissions,network});
  state.control=(scope,operation,fields={})=>hub.control({project,sessionId:scope.sessionId,operation,...fields});
  state.status=scope=>hub.status({project,sessionId:scope?.sessionId});
  state.settle=async ids=>{
    const {run}=engine.resolve(ids);
    await until(()=>!engine.active.has(run.id) && !['queued','running'].includes(run.state));
    return run;
  };
  state.send=async acceptance=>state.settle(await engine.send({text:'@开发工程师 请只读核对，禁止二次委派。'+privateText,acceptance}));
  return state;
}

function client(url,agent='iPhone '+privateText) {
  const address=new URL(url);
  assert.equal(address.hostname,'127.0.0.1');
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const point=publicKey.export({format:'der',type:'spki'}).subarray(-65);
  const token=randomBytes(32);
  const tokenHash=createHash('sha256').update(token).digest('base64url');
  const self={};
  self.frame=(endpoint,object,browser=agent)=>{
    const body=JSON.stringify(object);
    const nonce=randomBytes(16).toString('base64url'),id=self.device?.id || '';
    const signed=JSON.stringify(['agentdeck-device-v1',address.origin,'POST',endpoint,id,nonce,body]);
    const signature=sign('sha256',Buffer.from(signed),{key:privateKey,dsaEncoding:'ieee-p1363'});
    const headers={Origin:address.origin,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),
      'User-Agent':browser,'X-Device-Nonce':nonce,'X-Device-Signature':signature.toString('base64url'),
      ...(id?{'X-Device-Id':id,Authorization:'Bearer '+token.toString('base64url')}:{})};
    return signal=>new Promise((resolve,reject)=>{
      const request=http.request({host:address.hostname,port:address.port,method:'POST',path:endpoint,headers,agent:false,signal},response=>{
        const chunks=[];
        response.on('data',chunk=>chunks.push(chunk));
        response.on('error',reject);
        response.on('end',()=>resolve({status:response.statusCode,recovery:response.headers['x-agentdeck-mobile-recovery'],
          body:JSON.parse(Buffer.concat(chunks).toString())}));
      });
      request.setTimeout(5000,()=>request.destroy(new Error('回环请求超时')));
      request.on('error',reject);
      request.end(body);
    });
  };
  self.pair=async code=>{
    const result=await self.frame('/api/pair',{code,publicKey:point.toString('base64url'),tokenHash})();
    if(result.status===200) self.device=result.body;
    return result;
  };
  self.read=signal=>self.frame('/api/state',{})(signal);
  self.act=body=>self.frame('/api/act',body)();
  return self;
}

async function paired(session,agent) {
  const peer=client(session.url,agent);
  const receipt=await peer.pair(session.code);
  assert.equal(receipt.status,200);
  assert.deepEqual(Object.keys(peer.device).sort(),['expiresAt','id']);
  return peer;
}

function action(task,type,text) {
  const offered=task.actions.find(item=>item.action===type);
  assert.ok(offered,JSON.stringify(task));
  return {id:offered.id,ref:task.ref,version:task.version,action:type,...(text?{text}:{})};
}

test('非试验工作台保持旧授权，拒绝详情、同项目新增通道与逐设备续期',async context=>{
  const app=await fixture(context,{trial:false});
  await assert.rejects(app.enable({details:true}),/权限/);
  await assert.rejects(app.enable({details:true},namedPhone),/权限/);
  assert.equal(app.status().iphoneSharing,undefined);
  await app.send(manual);
  const session=await app.enable({reply:true});
  const peer=await paired(session);
  const before=app.status();
  assert.equal(before.mobileTrial,undefined);
  assert.equal(before.channels,undefined);
  assert.deepEqual(before.devices,[peer.device]);
  const result=await peer.read();
  assert.equal(result.status,200);
  assert.equal(result.body.mobileTrial,undefined);
  assert.equal(result.body.tasks[0].details,undefined);
  await assert.rejects(app.control(session,'addPeer',{network:{peerId:'mobile'}}));
  await assert.rejects(app.control(session,'renew',{confirmed:true,deviceId:peer.device.id,expiresAt:peer.device.expiresAt}));
  assert.deepEqual(app.status().devices,[peer.device]);
});

test('iPhone 限定共享只在明确选择专网对端和详情时开启，同一目标普通与增强互不继承',async context=>{
  const app=await fixture(context,{trial:false,iphoneSharing:true});
  assert.equal(app.status().iphoneSharing,true);
  assert.equal(app.status().enabled,false);
  assert.equal(app.status().iphoneOnly,undefined);
  await assert.rejects(app.enable({details:true}),/权限|设备|选择/);
  await assert.rejects(app.enable({details:true},{...namedPhone,iosOnly:true}),/对端/);
  await assert.rejects(app.enable({details:'true'},namedPhone),/权限/);
  for(const phoneOS of ['android','ios']) {
    await assert.rejects(app.control({},'enable',{network:namedPhone,permissions:{details:true},phoneOS}),/双手机/);
  }
  assert.equal(app.hub.sessions.size,0);
  await app.send(manual);
  const sessions=new Set(),devices=new Set();
  for(const enhanced of [false,true,false]) {
    const scope=await app.enable(enhanced?{details:true}:{reply:true},namedPhone);
    assert.equal(scope.iphoneSharing,true);
    assert.equal(scope.iphoneOnly,enhanced?true:undefined);
    assert.equal(scope.mobileTrial,undefined);
    assert.equal(scope.channels,undefined);
    assert.deepEqual(scope.network,namedPhone);
    const peer=client(scope.url,safari);
    const receipt=await peer.pair(scope.code);
    assert.equal(receipt.status,200);
    assert.equal(receipt.recovery,enhanced?'read-v1':undefined);
    assert.deepEqual(Object.keys(receipt.body).sort(),['expiresAt','id']);
    const phone=await peer.read();
    assert.equal(phone.status,200);
    assert.equal(phone.body.mobileTrial,enhanced?true:undefined);
    assert.equal(phone.body.permissions.details,enhanced?true:undefined);
    assert.equal(phone.body.permissions.reply,!enhanced);
    assert.equal(Boolean(phone.body.tasks[0].details),enhanced);
    assert.equal(app.status().devices[0].family,enhanced?'iPhone':undefined);
    assert.equal(app.status().devices[0].renewUntil,enhanced?peer.device.expiresAt+900000:undefined);
    if(!enhanced) {
      await assert.rejects(app.control(scope,'renew',{confirmed:true,deviceId:peer.device.id,expiresAt:peer.device.expiresAt}));
      const extra=await paired(await app.control(scope,'pair'),'Android');
      assert.equal((await extra.read()).body.tasks[0].details,undefined);
    }
    sessions.add(scope.sessionId);
    devices.add(peer.device.id);
    await app.control(scope,'stop');
    assert.equal(app.status().iphoneOnly,undefined);
    await assert.rejects(peer.read());
  }
  assert.equal(sessions.size,3);
  assert.equal(devices.size,3);
  assert.equal(app.calls.length,1);
});

test('iPhone 限定共享只接受一台 Safari，跨浏览器请求、追加通道及其他项目均无权读取',async context=>{
  const app=await fixture(context,{trial:false,iphoneSharing:true});
  await app.send(manual);
  const session=await app.enable({details:true},namedPhone);
  const wrong=[safari.replace('iPhone; CPU iPhone OS','iPad; CPU OS'),
    safari.replace('iPhone; CPU iPhone OS 18_0 like Mac OS X','Linux; Android 15'),
    safari.replace('iPhone; CPU iPhone OS 18_0 like Mac OS X','Macintosh; Intel Mac OS X 10_15_7'),
    'iPhone',...['CriOS','FxiOS','EdgiOS','OPiOS'].map(browser=>safari+' '+browser+'/18.0')];
  for(const agent of wrong) {
    const denied=await client(session.url,agent).pair(session.code);
    assert.equal(denied.status,401,agent);
    assert.equal(denied.recovery,undefined);
    assert.deepEqual(denied.body,{error:'pair'});
  }
  assert.equal(app.status().devices.length,0);
  const fresh=await app.control(session,'pair');
  assert.equal(fresh.sessionId,session.sessionId);
  assert.equal((await client(session.url,safari).pair(session.code)).status,401);
  const peer=await paired(fresh,safari);
  await assert.rejects(app.control(session,'pair'),/iPhone/);
  assert.equal((await client(session.url,safari).pair(fresh.code)).status,401);
  await assert.rejects(app.control(session,'addPeer',{network:{peerId:'another'},permissions:{details:true}}));
  await assert.rejects(app.control(session,'stopPeer'));
  await assert.rejects(app.enable({details:true},{peerId:'another'}));
  assert.equal(app.hub.sessions.size,1);
  assert.equal(app.status().devices.length,1);
  const foreign=app.hub.status({project:app.other,sessionId:session.sessionId});
  assert.ok(foreign.occupied && !foreign.enabled && !foreign.iphoneOnly && !foreign.url);
  assert.deepEqual(foreign.devices,[]);
  assert.deepEqual(foreign.tasks,[]);
  const denied=await peer.frame('/api/state',{},wrong.at(-1))();
  assert.equal(denied.status,401);
  assert.deepEqual(denied.body,{error:'pair'});
  const read=await peer.read();
  assert.equal(read.status,200);
  assert.deepEqual(read.body.tasks[0].actions,[]);
  assert.deepEqual(read.body.tasks[0].details.checks,[{kind:'manual',state:'unverified',required:true}]);
  assert.equal(app.calls.length,1);
});

test('iPhone 限定共享首读中断后同一签名设备能恢复，只允许本机续期一次，撤权时在途读取清空',async context=>{
  const app=await fixture(context,{trial:false,iphoneSharing:true});
  await app.send(manual);
  const session=await app.enable({details:true},namedPhone);
  const peer=client(session.url,safari);
  const pair=await peer.pair(session.code);
  assert.equal(pair.status,200);
  assert.equal(pair.recovery,'read-v1');
  const read=app.hub.read.bind(app.hub);
  let hold=Promise.withResolvers(),reads=0;
  app.hub.read=async(...args)=>{
    const result=await read(...args);
    reads++;
    if(hold) await hold.promise;
    return result;
  };
  const abort=new AbortController();
  const interrupted=assert.rejects(peer.read(abort.signal),{name:'AbortError'});
  try {
    await until(()=>reads===1);
    abort.abort();
    await interrupted;
  } finally {hold.resolve();hold=null;}
  const recovered=await peer.read();
  assert.equal(recovered.status,200);
  assert.equal(recovered.body.deviceId,peer.device.id);
  assert.equal(recovered.body.mobileTrial,true);
  assert.equal(reads,2);
  assert.equal(app.status().devices.length,1);
  const input={deviceId:peer.device.id,expiresAt:peer.device.expiresAt,confirmed:true};
  await assert.rejects(app.control(session,'renew',{...input,confirmed:false}),/确认/);
  await assert.rejects(app.control(session,'renew',{...input,permissions:{approve:true}}),/确认/);
  await assert.rejects(app.control(session,'renew',{...input,project:app.other}),/失效/);
  app.online=false;
  await assert.rejects(app.control(session,'renew',input),/失效/);
  assert.equal(app.status().devices[0].expiresAt,input.expiresAt);
  app.online=true;
  const renewed=await app.control(session,'renew',input);
  assert.equal(renewed.expiresAt,input.expiresAt+900000);
  assert.equal(renewed.devices[0].renewUntil,null);
  assert.equal(renewed.devices[0].id,peer.device.id);
  await assert.rejects(app.control(session,'renew',{...input,expiresAt:renewed.expiresAt}),/变化/);
  assert.equal((await peer.frame('/api/renew',input)()).status,404);
  app.time=input.expiresAt;
  const after=await peer.read();
  assert.equal(after.status,200);
  assert.equal(after.body.expiresAt,renewed.expiresAt);
  assert.deepEqual(after.body.permissions,recovered.body.permissions);
  assert.deepEqual(after.body.tasks,recovered.body.tasks);
  hold=Promise.withResolvers();
  const pending=peer.read();
  try {
    await until(()=>reads===4);
    await app.control(session,'revoke',{deviceId:peer.device.id});
  } finally {hold.resolve();hold=null;}
  for(const denied of [await pending,await peer.read()]) {
    assert.equal(denied.status,401);
    assert.deepEqual(denied.body,{error:'pair'});
  }
  assert.deepEqual(app.status().devices,[]);
  assert.deepEqual(app.status().activity.map(item=>item.action),['renew']);
  assert.equal(app.calls.length,1);
});

test('iPhone 限定共享只下发授权的审批和决策，拒绝未选动作并阻止重复提交',async context=>{
  const app=await fixture(context,{trial:false,iphoneSharing:true});
  const approval=await app.send(manual);
  app.respond=async()=>{throw new Error('模拟只读任务失败');};
  const failed=await app.send();
  assert.equal(failed.state,'failed');
  const session=await app.enable({details:true,approve:true,decision:true},namedPhone);
  const phone=await paired(session,safari);
  const ref=run=>app.status().tasks.find(row=>row.runId===run.id).ref;
  const before=(await phone.read()).body;
  assert.deepEqual(Object.keys(before.permissions).filter(key=>before.permissions[key]).sort(),['approve','decision','details']);
  const approve=action(before.tasks.find(item=>item.ref===ref(approval)),'approve','人工项确已核对');
  assert.equal((await phone.act({...approve,action:'reply'})).status,409);
  assert.deepEqual((await phone.act(approve)).body,{state:'applied',duplicate:false});
  assert.deepEqual((await phone.act(approve)).body,{state:'applied',duplicate:true});
  const updated=(await phone.read()).body;
  const decision=action(updated.tasks.find(item=>item.ref===ref(failed)),'decision','不要重试，只保留记录');
  assert.deepEqual((await phone.act(decision)).body,{state:'applied',duplicate:false});
  assert.deepEqual((await phone.act(decision)).body,{state:'applied',duplicate:true});
  const after=(await phone.read()).body;
  assert.equal(after.tasks.find(task=>task.ref===ref(approval)).details.checks[0].state,'passed');
  assert.deepEqual(after.tasks.find(task=>task.ref===ref(failed)).actions,[]);
  assert.deepEqual(app.status().activity.map(row=>row.action).sort(),['approve','decision']);
  for(const item of [before,updated,after]) {
    const serialized=JSON.stringify(item);
    for(const value of [privateText,app.project,approval.id,failed.id,approve.text,decision.text,session.code,session.sessionId])
      assert.ok(!serialized.includes(JSON.stringify(value).slice(1,-1)));
  }
  assert.equal(app.calls.length,2);
});

test('实际工作区快照只给显式授权的同项目设备，不泄漏路径、原文、账户、审批依据或页面日志',async context=>{
  const app=await fixture(context);
  const write=(file,value)=>fs.writeFile(path.join(app.project,file),value);
  await write('edited.txt','before');
  await write('removed.txt','remove');
  app.respond=async input=>{
    assert.equal(input.role.access,'write');
    await write('edited.txt',privateText);
    await write('new.txt',privateText);
    await fs.unlink(path.join(app.project,'removed.txt'));
    return {text:privateText,confirmedModel:privateText};
  };
  const run=await app.settle(await app.engine.send({text:'@开发工程师 请修改项目文件，禁止二次委派。',acceptance:manual}));
  assert.equal(run.taskChanges.length,3);
  const main=await app.enable({details:true,approve:true});
  const phone=await paired(main);
  const second=await app.control(main,'addPeer',{permissions:{},network:{peerId:'other-device'}});
  const guest=await paired(second,'Android '+privateText);
  const {body:first}=await phone.read(),{body:secondView}=await guest.read();
  const task=first.tasks[0],other=secondView.tasks[0];
  assert.equal(first.mobileTrial,true);
  assert.equal(first.permissions.details,true);
  assert.equal(secondView.permissions.details,undefined);
  assert.equal(other.details,undefined);
  assert.deepEqual(task.details.changes,{scope:'workspace',files:3,created:1,changed:1,deleted:1,uncertain:0,partial:false});
  assert.deepEqual(task.details.checks,[{kind:'manual',state:'unverified',required:true}]);
  assert.equal(task.details.steps[0].access,'write');
  assert.notEqual(task.ref,other.ref);
  assert.deepEqual(other.actions,[]);
  const approve=action(task,'approve','private-approval-note');
  assert.equal((await guest.act(approve)).status,409);
  assert.equal((await phone.act(approve)).status,200);
  const final=(await phone.read()).body;
  assert.deepEqual(final.tasks[0].details.checks,[{kind:'manual',state:'passed',required:true}]);
  assert.deepEqual(final.tasks[0].actions,[]);
  for(const info of [first,secondView,final]) {
    const value=JSON.stringify(info);
    for(const secret of [app.project,privateText,run.id,main.sessionId,main.code,'edited.txt','new.txt','removed.txt',
      'private-approval-note',run.taskChanges[0].before,run.taskChanges[0].after].filter(Boolean))
      assert.ok(!value.includes(JSON.stringify(secret).slice(1,-1)));
  }
  assert.equal(app.calls.length,1);
});

test('多通道独立编号与访问范围，至多四个浏览器，不得跨项目、跨设备续期或撤销',async context=>{
  const app=await fixture(context);
  await app.send();
  const local=await app.enable({reply:true});
  const named=await app.control(local,'addPeer',{permissions:{details:true},network:{peerId:'phone-A'}});
  const third=await app.control(named,'addPeer',{permissions:{},network:{peerId:'phone-B'}});
  const fourth=await app.control(named,'addPeer',{permissions:{},network:{peerId:'phone-C'}});
  assert.equal(app.status().channels.length,4);
  await assert.rejects(app.control(local,'addPeer',{network:{peerId:'fifth'}}),/4/);
  await assert.rejects(app.control(local,'addPeer',{project:app.other,network:{peerId:'other'}}),/失效/);
  const other=app.hub.status({project:app.other,sessionId:named.sessionId});
  assert.ok(!other.enabled && other.occupied && !other.channels && !other.url);
  const a=await paired(local),b=await paired(named,'Android '+privateText),c=await paired(third);
  const additional=await paired(await app.control(local,'pair'));
  assert.equal((await client(fourth.url).pair(fourth.code)).status,401);
  await assert.rejects(app.control(named,'pair'),/4/);
  const channels=app.status().channels;
  assert.deepEqual(channels.map(row=>row.paired),[2,1,1,0]);
  assert.equal(app.status(local).devices[0].family,'iPhone');
  assert.equal(app.status(named).devices[0].family,'Android');
  assert.ok(!JSON.stringify(app.status(named).devices).includes(privateText));
  await assert.rejects(app.control(local,'revoke',{deviceId:b.device.id}),/失效/);
  await assert.rejects(app.control(local,'renew',{confirmed:true,deviceId:b.device.id,expiresAt:b.device.expiresAt}),/失效/);
  const post=action((await a.read()).body.tasks[0],'reply','不会跨设备复用的操作');
  assert.equal((await b.act(post)).status,409);
  assert.equal((await additional.act(post)).status,409);
  assert.equal((await a.act(post)).status,200);
  await app.control(local,'revoke',{deviceId:additional.device.id});
  const d=await paired(fourth);
  await app.control(named,'stopPeer');
  await assert.rejects(b.read());
  for(const device of [a,c,d]) assert.equal((await device.read()).status,200);
  await assert.rejects(app.control(third,'addPeer',{network:{peerId:'phone-C'}}),/已开启/);
  await assert.rejects(app.control(third,'addPeer',{network:{peerId:'phone-X',address:'127.0.0.1'}}),/对端/);
  await app.control(local,'stop');
  assert.equal(app.hub.session,null);
  for(const device of [a,c,d]) await assert.rejects(device.read());
  assert.equal(app.calls.length,1);
});

test('仅本机明确确认一次续期，其他设备、旧码和重放记录保留原界限，远程无续期入口',async context=>{
  const app=await fixture(context);
  await app.send(manual);
  const session=await app.enable({approve:true,details:true});
  const chosen=await paired(session);
  const second=await paired(await app.control(session,'pair'));
  const spare=await app.control(session,'pair');
  const readFrame=chosen.frame('/api/state',{});
  const initial=(await readFrame()).body;
  const selected={deviceId:chosen.device.id,expiresAt:chosen.device.expiresAt,confirmed:true};
  assert.equal((await chosen.frame('/api/renew',selected)()).status,404);
  await assert.rejects(app.control(session,'renew',{...selected,confirmed:false}),/确认/);
  await assert.rejects(app.control(session,'renew',{...selected,expiresAt:selected.expiresAt+1}),/变化/);
  await assert.rejects(app.control(session,'renew',{...selected,permissions:{cancel:true}}),/确认/);
  const renewed=await app.control(session,'renew',selected);
  assert.equal(renewed.expiresAt,session.expiresAt+900000);
  const after=(await chosen.read()).body;
  assert.equal(after.expiresAt,renewed.expiresAt);
  assert.deepEqual(after.tasks,initial.tasks);
  assert.deepEqual(after.permissions,initial.permissions);
  assert.equal((await readFrame()).status,401);
  await assert.rejects(app.control(session,'renew',selected),/变化/);
  await assert.rejects(app.control(session,'renew',{...selected,expiresAt:renewed.expiresAt}),/变化/);
  const spareDevice=await paired(spare);
  assert.equal(spareDevice.device.expiresAt,session.expiresAt);
  assert.equal((await second.read()).body.expiresAt,session.expiresAt);
  assert.deepEqual(app.status().activity.map(entry=>[entry.action,entry.deviceId,entry.state]),
    [['renew',chosen.device.id,'applied']]);
  const late=await app.send(manual);
  app.time=session.expiresAt;
  assert.equal((await second.read()).status,401);
  assert.equal((await spareDevice.read()).status,401);
  const current=await chosen.read();
  assert.equal(current.status,200);
  const newRef=app.status().tasks.find(entry=>entry.runId===late.id).ref;
  assert.deepEqual(current.body.tasks.find(task=>task.ref===newRef).actions,[]);
  assert.equal(app.status().devices.length,1);
  await assert.rejects(app.control(session,'renew',{...selected,deviceId:second.device.id}),/失效/);
  app.time=renewed.expiresAt;
  assert.equal(app.status().enabled,false);
  await assert.rejects(chosen.read());
});

test('持续目标与自动化报告不含原文，对旧记录不编造耗时、实际差异或通过结论',()=>{
  const record={startedAt:1710000000000,finishedAt:1710000060000,prompt:privateText,source:{kind:'automation',trigger:'schedule'},
    steps:[{kind:'work',state:'completed',roleId:privateText,roleName:privateText,access:'read',attempt:2,output:privateText}],
    goal:{state:'passed',stage:'done',actions:[{text:privateText},{}],remaining:3,round:2,adoptedAt:1710000060500,
      config:{maxActions:5,maxRounds:2,deadline:1710000120000,allowedPaths:[privateText]},files:[privateText],
      draftVersion:'a'.repeat(64),rounds:[{number:1,state:'failed',durationMs:3000,failed:[privateText],detail:privateText},
        {number:2,state:'passed',durationMs:4000,failed:[],signature:privateText}],reason:privateText}};
  const details=taskDetails(record);
  assert.deepEqual(details.changes,{scope:'adopted',files:1});
  assert.deepEqual(details.report.rounds,[{number:1,state:'failed',durationMs:3000,failed:1},
    {number:2,state:'passed',durationMs:4000,failed:0}]);
  assert.equal(details.report.scheduled,true);
  assert.equal(details.report.actions,2);
  assert.equal(details.steps[0].role,'custom');
  assert.ok(!JSON.stringify(details).includes(privateText));
  const older=taskDetails({source:{kind:'automation'},steps:[{files:['old.txt'],diff:'unused'}]});
  assert.deepEqual(older.report,{type:'automation',scheduled:false});
  assert.equal(older.startedAt,null);
  assert.equal(older.finishedAt,null);
  assert.equal(older.changes,null);
  const forged=safeDetails({steps:[{state:privateText,role:privateText,kind:privateText}],checks:[{kind:privateText,state:'ok'}],
    report:{type:'goal',state:privateText,stage:privateText,rounds:[{state:'ok',durationMs:-1}]},changes:{files:privateText}});
  assert.ok(!JSON.stringify(forged).includes(privateText));
  assert.equal(forged.checks[0].state,'unverified');
  assert.equal(forged.report.rounds[0].state,'unverified');
  assert.equal(forged.report.rounds[0].durationMs,null);
});

test('手机报告按实际记录数截断，二次过滤只保留最近八轮和布尔提示',()=>{
  const rounds=Array.from({length:10},(_,i)=>({number:i+1,state:'failed',failed:[privateText],detail:privateText}));
  const goal={round:10,config:{maxRounds:20},rounds,reason:privateText};
  const details=taskDetails({goal});
  assert.equal(details.report.roundsTruncated,true);
  assert.deepEqual(details.report.rounds.map(row=>row.number),[3,4,5,6,7,8,9,10]);
  assert.deepEqual(safeDetails(details),details);
  assert.ok(!JSON.stringify(details).includes(privateText));
  const direct=safeDetails({report:{type:'goal',rounds,roundsTruncated:false}});
  assert.equal(direct.report.roundsTruncated,true);
  assert.deepEqual(direct.report.rounds.map(row=>row.number),[3,4,5,6,7,8,9,10]);
  for(const rows of [undefined,[],rounds.slice(0,8)]) {
    const short=taskDetails({goal:{...goal,rounds:rows,roundsTruncated:true}});
    assert.equal(short.report.roundsTruncated,undefined);
    const forged=safeDetails({report:{...short.report,roundsTruncated:privateText}});
    assert.deepEqual(forged,short);
  }
});

test('手机报告缺少轮次、动作和性能回执时保留未知与未验证，零耗时仍是有效记录',()=>{
  const {report}=taskDetails({goal:{config:{performance:{samples:3}},rounds:[{}, {number:2,durationMs:0,failed:[]}]}});
  assert.equal(report.round,null);
  assert.equal(report.totalRounds,null);
  assert.equal(report.actions,null);
  assert.deepEqual(report.performance,{state:'unverified'});
  assert.deepEqual(report.rounds,[{number:null,state:'unverified',durationMs:null,failed:null},
    {number:2,state:'unverified',durationMs:0,failed:0}]);
});

test('答复返工等候证据核验时撤权，原交付状态不变且不发起模型调用',async context=>{
  const app=await fixture(context);
  const run=await app.send(reply);
  assert.equal(run.state,'failed');
  const session=await app.enable({rework:true});
  const peer=await paired(session);
  const body=action((await peer.read()).body.tasks[0],'rework');
  const pending=app.hub.act(app.hub.session,peer.device,body);
  assert.ok(app.engine.busyProjects.size);
  const rejected=assert.rejects(pending,/授权|失效/);
  await app.control(session,'revoke',{deviceId:peer.device.id});
  await rejected;
  assert.equal(run.state,'failed');
  assert.equal(run.steps.length,1);
  assert.equal(app.engine.pending.length,0);
  assert.equal(app.status().activity[0].state,'rejected');
  assert.equal(app.calls.length,1);
});

test('持续目标恢复等候草稿核验时撤销设备，保留已暂停状态与动作预算',async context=>{
  const app=await fixture(context);
  const {project}=app;
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  app.respond=()=>{entered.resolve();return release.promise;};
  const workflow={id:'audit',name:'只读核对',project,text:'只读核对',steps:[
    {id:'check',roleId:'developer',kind:'work',access:'read',goal:'核对结果',dependsOn:[]}]};
  const goal={allowedPaths:[],deadline:Date.now()+120000,maxActions:8,maxRounds:2,maxReworks:1,acceptance:reply};
  const ids=await app.engine.dispatchWorkflow({project,workflow,goal});
  const {run}=app.engine.resolve(ids);
  await until(()=>app.calls.length>0 || run.state==='interrupted');
  assert.equal(app.calls.length,1,run.error);
  await entered.promise;
  await app.engine.changeGoal({...ids,action:'pause',version:run.goal.version});
  release.resolve({text:privateText});
  await app.settle(ids);
  assert.ok(run.goal.directory);
  assert.equal(run.goal.state,'paused');
  const remaining=run.goal.remaining;
  const session=await app.enable({resume:true,details:true});
  const peer=await paired(session);
  const [task]=(await peer.read()).body.tasks;
  assert.equal(task.details.report.state,'paused');
  const pending=app.hub.act(app.hub.session,peer.device,action(task,'resume'));
  assert.ok(app.engine.busyProjects.size);
  const rejected=assert.rejects(pending,/授权|失效/);
  await app.control(session,'revoke',{deviceId:peer.device.id});
  await rejected;
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.remaining,remaining);
  assert.deepEqual(run.goal.interventions.map(entry=>entry.action),['pause']);
  assert.equal(app.engine.pending.length,0);
  assert.equal(app.status().activity[0].state,'rejected');
  assert.equal(app.calls.length,1);
});

test('关闭授权与替换到期会话并发，结束前发起的监听不能在结束后复活',async context=>{
  const app=await fixture(context);
  const original=await app.enable({reply:true});
  const peer=await paired(original);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {bridge}=app.hub.session;
  const close=bridge.close.bind(bridge);
  bridge.close=async()=>{entered.resolve();await release.promise;await close();};
  app.time=original.expiresAt;
  const opening=app.enable({details:true});
  await entered.promise;
  await app.hub.end();
  release.resolve();
  await assert.rejects(opening,/失效/);
  assert.equal(app.status().enabled,false);
  await assert.rejects(peer.read());
});

test('专网设备身份复核不通过或复核时撤权，禁止为旧设备续期',async context=>{
  const app=await fixture(context);
  const local=await app.enable({});
  const named=await app.control(local,'addPeer',{network:{peerId:'android'},permissions:{reply:true}});
  const first=await paired(local),peer=await paired(named);
  const input={confirmed:true,deviceId:peer.device.id,expiresAt:peer.device.expiresAt};
  app.online=false;
  await assert.rejects(app.control(named,'renew',input),/失效/);
  assert.equal(app.status(named).devices[0].expiresAt,peer.device.expiresAt);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const {bridge}=app.hub.sessions.get(named.sessionId);
  bridge.verifyNetwork=async()=>{entered.resolve();return release.promise;};
  const pending=app.control(named,'renew',input);
  await entered.promise;
  await app.control(named,'revoke',{deviceId:peer.device.id});
  release.resolve(true);
  await assert.rejects(pending,/失效/);
  assert.equal((await peer.read()).status,401);
  assert.equal((await first.read()).status,200);
  assert.equal(app.status(named).activity.some(row=>row.action==='renew'),false);
});

test('用户为交接暂停的任务即使是单个只读步骤也不能从手机端继续',async context=>{
  const app=await fixture(context);
  const ids=await app.engine.send({text:'@开发工程师 请只读核对，禁止二次委派。'});
  app.engine.pauseForRelay(ids);
  const run=await app.settle(ids);
  assert.equal(run.state,'interrupted');
  assert.equal(run.relayPause.state,'paused');
  assert.equal(run.steps[0].state,'interrupted');
  const session=await app.enable({resume:true});
  const peer=await paired(session);
  assert.deepEqual((await peer.read()).body.tasks[0].actions,[]);
  assert.equal(app.calls.length,0);
});
