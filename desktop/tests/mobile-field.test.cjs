'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const {spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {createHash,generateKeyPairSync,randomBytes,sign}=require('node:crypto');
const {parse,readReceipt}=require('../scripts/verify-mobile-field.cjs');
const {openLoopback,choosePeers,validateReceipt}=require('../scripts/verify-mobile-field-session.cjs');
const {createFixture}=require('../scripts/verify-mobile-field-fixture.cjs');
const {openPanel,panelPage}=require('../scripts/verify-mobile-field-panel.cjs');
const {workbenchFeatures}=require('../core/workbench-features.cjs');

const agents={iPhone:'Mozilla/5.0 (iPhone) Version/18 Mobile/fixture Safari/604.1',
  Android:'Mozilla/5.0 (Linux; Android 15) Chrome/133.0 Mobile Safari/537.36'};
const asText=value=>value.toString('base64url');
const localAddress=url=>{
  const address=new URL(url);
  assert.equal(address.protocol,'http:');
  assert.equal(address.hostname,'127.0.0.1');
  return address;
};

function client(peer,agent=agents[peer.family]) {
  const address=localAddress(peer.url);
  const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const token=randomBytes(32),point=publicKey.export({type:'spki',format:'der'}).subarray(-65);
  let id='';
  function packet(endpoint,data,alter) {
    const body=JSON.stringify(data),nonce=asText(randomBytes(16));
    const statement=JSON.stringify(['agentdeck-device-v1',address.origin,'POST',endpoint,id,nonce,body]);
    const signature=asText(sign('sha256',Buffer.from(statement),{key:privateKey,dsaEncoding:'ieee-p1363'}));
    const headers={Origin:address.origin,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),
      'X-Device-Nonce':nonce,'X-Device-Signature':signature,'User-Agent':agent,
      ...(id?{'X-Device-Id':id,Authorization:'Bearer '+asText(token)}:{})};
    alter?.(headers);
    return (signal,sendBody)=>new Promise((resolve,reject)=>{
      const request=http.request({host:address.hostname,port:address.port,method:'POST',path:endpoint,agent:false,headers,signal},
        response=>{
          const parts=[];
          response.on('data',chunk=>parts.push(chunk));
          response.on('error',reject);
          response.on('end',()=>resolve({status:response.statusCode,body:JSON.parse(Buffer.concat(parts).toString('utf8'))}));
        });
      request.on('error',reject);
      request.setTimeout(5000,()=>request.destroy(new Error('回环读取超时。')));
      if(sendBody) {
        request.flushHeaders();
        sendBody.then(()=>request.end(body),error=>request.destroy(error));
      } else request.end(body);
    });
  }
  return {packet,token:asText(token),
    async pair(code) {
      const answer=await packet('/api/pair',{code,publicKey:asText(point),tokenHash:asText(createHash('sha256').update(token).digest())})();
      if(answer.status===200) id=answer.body.id;
      return answer.status;
    },
    read:signal=>packet('/api/state',{})(signal),act:body=>packet('/api/act',body)()};
}

function action(peer,state,kind) {
  const approve=kind==='approve';
  const task=state.tasks.find(row=>row.ref===(approve?peer.workRef:peer.decisionRef));
  const item=task?.actions.find(row=>row.action===kind && (!approve || row.item===peer.item));
  assert.ok(item,'未见预期的已授权动作 '+kind);
  return {id:item.id,action:kind,version:task.version,ref:task.ref,text:approve?peer.approvalText:peer.decisionText};
}

async function until(check) {
  const deadline=Date.now()+2500;
  while(!check()) {
    assert.ok(Date.now()<deadline,'等待本机观测超时');
    await delay(5);
  }
}

async function setup(t,families,options) {
  const field=await openLoopback(families,options);
  t.after(()=>field.close());
  const stopped=Promise.withResolvers();
  const panel=await openPanel(field,()=>stopped.resolve());
  t.after(()=>panel.close());
  const page=localAddress(panel.url);
  const request=(url,method='GET',origin=page.origin)=>fetch(localAddress(url),{
    method,redirect:'manual',headers:method==='POST'?{Origin:origin}:{},signal:AbortSignal.timeout(4000)});
  const post=async(peer,operation,revision=peer.revision,origin)=>{
    const response=await request(panel.url+'/'+peer.family+'/'+operation+'/'+revision,'POST',origin);
    await response.text();
    return response.status;
  };
  return {field,panel,stopped,request,post};
}

function panelPeer(family='iPhone') {
  return {family,deviceId:'local',revision:7,expiresAt:Date.now()+60000,observed:{summary:true},
    workRef:'work-ref',decisionRef:'decision-ref',approvalText:'1234',decisionText:'5678',item:1};
}
const renderPanel=(...peers)=>panelPage({peers,status:peer=>!peer.disconnected},'/local');
const panelActions=page=>[...page.matchAll(/<form method="post" action="([^"]+)"/g)].map(match=>match[1]);

test('验收控制页 · 单机和双机只显示对应的任务步骤，已完成的操作不再提示输入',()=>{
  const phone=panelPeer(),android=panelPeer('Android');
  for(const peer of [phone,android]) {
    const page=renderPanel(peer);
    assert.doesNotMatch(page,/两台|另一台/);
    assert.match(page,/夜间报告.*横屏.*后台/);
    assert.match(page,/新增 1、修改 1/);
    assert.ok(page.includes(peer.approvalText) && page.includes(peer.decisionText));
  }
  assert.match(renderPanel(phone,android),/两台手机依次操作/);
  phone.observed.approval=true;
  assert.doesNotMatch(renderPanel(phone),/1234|切到后台 5 秒/);
  assert.match(renderPanel(phone),/5678/);
  phone.observed.decision=true;
  const ready=renderPanel(phone);
  assert.match(ready,/\/iPhone\/renew\/7/);
  assert.doesNotMatch(ready,/1234|5678|两台|另一台/);
});

test('验收控制页 · 续期后等待自动读取，准备、挂起及超时后分别提示保持前台，不手动刷新',()=>{
  for(const [family,browser] of [['iPhone','Safari'],['Android','Chrome']]) {
    const peer=panelPeer(family);
    Object.assign(peer.observed,{approval:true,decision:true,renewed:true});
    assert.match(renderPanel(peer),/自动读取.*到期时间/);
    peer.observed.renewalRead=true;
    const check=()=>{
      const page=renderPanel(peer);
      assert.ok(page.includes(browser+' 保持在前台'));
      assert.match(page,/不要手动刷新.*切换.*锁屏/);
      assert.doesNotMatch(page,/点(?:一次)?「刷新摘要」|请在手机刷新|切到后台 5 秒|两台|另一台/);
      assert.ok(page.includes('/'+family+'/revoke/7'));
      assert.ok(page.includes('/local/finish'));
      return page;
    };
    assert.ok(check().includes('/'+family+'/timeout/7'));
    peer.arm=true;peer.observed.armed=true;
    assert.match(check(),/等待手机自动读取/);
    assert.doesNotMatch(check(),/\/timeout\/|重试读取/);
    peer.arm=false;peer.observed.readHeld=true;
    assert.match(check(),/约 12 秒.*清空/);
    assert.doesNotMatch(check(),/重试读取/);
    peer.observed.timeout=true;
    assert.match(check(),/等待自动恢复.*请手动重试读取.*「重试读取」/);
    peer.observed.recovered=true;
    assert.match(renderPanel(peer),/已恢复读取.*撤权/);
    assert.doesNotMatch(renderPanel(peer),/重试读取|两台|另一台/);
  }
});

test('验收控制页 · 双机先撤一台，另一台出现独立读取证据后才提示撤销第二台',()=>{
  const first=panelPeer(),second=panelPeer('Android');
  for(const peer of [first,second]) Object.assign(peer.observed,{
    approval:true,decision:true,renewed:true,renewalRead:true,armed:true,readHeld:true,timeout:true,recovered:true,
  });
  assert.match(renderPanel(first,second),/先只撤销其中一台/);
  first.observed.revoked=true;
  const pending=renderPanel(first,second);
  assert.doesNotMatch(pending,/\/iPhone\/revoke\//);
  assert.match(pending,/另一台手机已被撤权.*自动读取/);
  assert.ok(pending.includes('/Android/revoke/7'));
  second.observed.otherRevokedStillReadable=true;
  assert.match(renderPanel(first,second),/另一台撤权后.*仍可读取.*撤权/);
  for(const peer of [first,second]) Object.assign(peer.observed,{revoked:true,denied:true});
  const finished=renderPanel(first,second);
  assert.equal(finished.match(/原设备读取被拒绝/g)?.length,2);
  assert.doesNotMatch(finished,/先只撤销/);
  assert.deepEqual(panelActions(finished),['/local/finish']);
});

test('验收控制页 · 读取提前结束不能显示为恢复，撤权后保留原因，断开时不指示重发',()=>{
  const peer=panelPeer();
  Object.assign(peer.observed,{approval:true,decision:true,renewed:true,renewalRead:true,armed:true,readHeld:true});
  peer.problem='read-not-interrupted';
  const failure=renderPanel(peer);
  assert.match(failure,/未取得有效的读取超时记录.*撤权/);
  assert.doesNotMatch(failure,/已恢复读取|\/timeout\/|\/renew\//);
  assert.ok(failure.includes('/iPhone/revoke/7'));
  Object.assign(peer.observed,{revoked:true,denied:true});
  assert.match(renderPanel(peer),/未取得有效的读取超时记录.*原设备读取被拒绝/);
  peer.disconnected=true;
  const closed=renderPanel(peer);
  assert.match(closed,/原授权不能恢复/);
  assert.doesNotMatch(closed,/重试读取|刷新摘要/);
  assert.deepEqual(panelActions(closed),['/local/finish']);
});

test('mobile field only runs for explicit, unique online platform choices and has no default network action',()=>{
  const online=[{name:'phone',os:'iOS',id:'ios-node'},{name:'android',os:'Android',id:'android-node'}];
  assert.deepEqual(parse([]),{mode:'help'});
  assert.deepEqual(parse(['--self-test']),{mode:'test'});
  assert.deepEqual(parse(['--check','old.json']),{mode:'check',file:'old.json'});
  assert.deepEqual(parse(['--check-iphone','field.json']),{mode:'check-iphone',file:'field.json'});
  for(const args of [['--check-iphone'],['--check-iphone',''],['--check-iphone','field.json','--field']])
    assert.throws(()=>parse(args));
  const input=parse(['--field','--iphone','phone','--android','android-node']);
  assert.deepEqual(choosePeers(input.targets,online),[{family:'iPhone',peerId:'ios-node'},{family:'Android',peerId:'android-node'}]);
  for(const args of [['--field'],['--iphone','phone'],['--field','--android','x','--android','y'],
    ['--field','--iphone',''],['--field','--host','0.0.0.0'],['--self-test','--field','phone']])
    assert.throws(()=>parse(args));
  assert.throws(()=>choosePeers(input.targets,[...online,{name:'phone',os:'iOS',id:'duplicate'}]));
  assert.throws(()=>choosePeers(input.targets,[online[0]]));
  assert.throws(()=>choosePeers([{name:'phone',family:'Android'}],online));
});

test('a replacement mobile demo directory is retained on shutdown',async()=>{
  const fixture=await createFixture(['iPhone']);
  const original=fixture.project+'.saved',file=path.join(fixture.project,'outside.txt');
  await fs.rename(fixture.project,original);
  try {
    await fs.mkdir(fixture.project);
    await fs.writeFile(file,'outside fixture',{flag:'wx'});
    await assert.rejects(fixture.close(),/身份变化/);
    assert.equal(await fs.readFile(file,'utf8'),'outside fixture');
  } finally {
    await fs.unlink(file);
    await fs.rmdir(fixture.project);
    await fs.rename(original,fixture.project);
    await fixture.close();
  }
});

test('two signed loopback browsers complete scoped actions, independent renewal, a cancelled read and revocation',async t=>{
  const {field,panel,stopped,request,post}=await setup(t,['iPhone','Android']);
  const [first,second]=field.peers;
  const clients=field.peers.map(peer=>client(peer));
  const codes=field.peers.map(peer=>peer.code);
  const initial=await request(panel.url);
  assert.equal(initial.status,200);
  assert.match(initial.headers.get('cache-control'),/no-store/);
  const html=await initial.text();
  assert.ok(codes.every(code=>html.includes(code)));
  assert.equal((await request(new URL('/',panel.url))).status,403);
  assert.equal(await post(first,'pair',first.revision,'http://127.0.0.1:1'),403);
  assert.equal(await post(first,'renew'),409);
  const state=[];
  for(const [i,peer] of field.peers.entries()) {
    const browser=clients[i];
    assert.equal(await browser.pair(codes[i]),200);
    assert.equal(await client(peer).pair(codes[i]),401);
    const read=browser.packet('/api/state',{});
    const response=await read();
    assert.equal(response.status,200);
    assert.equal((await read()).status,401);
    state.push(response.body);
    assert.equal(response.body.tasks.length,4);
    assert.equal(peer.observed.summary,true);
    assert.deepEqual(Object.keys(response.body.permissions).filter(key=>response.body.permissions[key]).sort(),
      ['approve','decision','details']);
    const task=response.body.tasks.find(row=>row.ref===peer.workRef);
    assert.deepEqual(task.progress,{completed:1,total:1});
    assert.deepEqual(task.details.changes,{scope:'workspace',files:2,created:1,changed:1,deleted:0,uncertain:0,partial:false});
    assert.equal(task.checked.unverified,2);
    assert.equal(response.body.tasks.find(row=>row.ref===peer.reportRef).details.report.state,'passed');
    assert.doesNotMatch(JSON.stringify(response.body),/added\.txt|sample\.txt|演练故障|目标样例|ad-mobile-field-/);
    assert.equal(await post(peer,'renew'),409);
  }
  assert.notEqual(first.workRef,second.workRef);
  const originalAction=action(first,state[0],'approve');
  assert.equal((await clients[1].act(originalAction)).status,409);
  assert.equal((await clients[0].act({...originalAction,action:'reply'})).status,409);
  const stale=action(second,state[1],'approve');
  const secondExpiry=second.expiresAt;
  for(const [i,peer] of field.peers.entries()) {
    const browser=clients[i];
    if(i) assert.equal((await browser.act(stale)).status,409);
    const before=await browser.read();
    const approval=action(peer,before.body,'approve');
    assert.equal((await browser.act(approval)).status,200);
    assert.deepEqual((await browser.act(approval)).body,{state:'applied',duplicate:true});
    assert.equal((await browser.act(action(peer,before.body,'decision'))).status,200);
    assert.equal(peer.observed.approval,true);
    assert.equal(peer.observed.decision,true);
    const original=peer.expiresAt;
    assert.equal(await post(peer,'renew'),303);
    assert.equal(await post(peer,'renew'),409);
    if(!i) assert.equal(second.expiresAt,secondExpiry);
    assert.equal((await browser.read()).body.expiresAt,original+900000);
    assert.equal(await post(peer,'timeout'),303);
    const abort=new AbortController();
    const interrupted=assert.rejects(browser.read(abort.signal),{name:'AbortError'});
    await until(()=>peer.observed.readHeld);
    abort.abort();
    await interrupted;
    await until(()=>peer.observed.timeout);
    assert.equal((await browser.read()).status,200);
    assert.equal(peer.observed.recovered,true);
  }
  assert.equal(field.fixture.approval.run.deliveryChecks.at(-1).state,'passed');
  assert.equal(await post(first,'revoke'),303);
  assert.equal((await clients[0].read()).status,401);
  assert.equal((await clients[1].read()).status,200);
  assert.equal(second.observed.otherRevokedStillReadable,true);
  assert.equal(await post(second,'revoke'),303);
  assert.equal((await clients[1].read()).status,401);
  assert.equal((await request(panel.url+'/finish','POST')).status,200);
  await stopped.promise;
  const receipt=await field.close();
  assert.equal(receipt.body.protocol,'passed');
  assert.equal(receipt.body.independent,true);
  assert.equal(receipt.body.transport,'loopback');
  assert.equal(receipt.body.physical,'unverified');
  assert.equal(receipt.body.noAdditionalDispatch,true);
  for(const row of receipt.body.devices) {
    assert.equal(row.events.find(entry=>entry.event==='denied').signed,true);
    assert.deepEqual(row.applied,{approve:1,decision:1,renew:1});
    assert.equal(row.duplicates,1);
  }
  const serialized=JSON.stringify(receipt);
  for(const hidden of [...codes,...clients.map(browser=>browser.token),...field.peers.flatMap(peer=>
    [peer.deviceId,peer.sessionId,peer.workRef,peer.url,peer.peerId,peer.decisionRef]),panel.url,field.fixture.project])
    assert.ok(!serialized.includes(JSON.stringify(hidden).slice(1,-1)));
  assert.doesNotMatch(serialized,/127\.0\.0\.1|ad-mobile-field-|Mozilla|sample\.txt/);
  assert.equal(validateReceipt(receipt).protocol,'passed');
  const trial=validateReceipt(receipt,{iphone:true});
  assert.equal(trial.profile,'mobile-trial');
  assert.equal(trial.iphoneProtocol,'incomplete');
  assert.equal(trial.checks.singleSafari,false);
  assert.equal(trial.checks.tailscale,false);
  const modified=structuredClone(receipt);
  modified.body.transport='tailscale';
  assert.throws(()=>validateReceipt(modified));
  modified.sha256=createHash('sha256').update(JSON.stringify(modified.body)).digest('hex');
  assert.throws(()=>validateReceipt(modified),'模拟的短间隔不能当作手机的读取超时');
  const missing=structuredClone(receipt);
  missing.body.devices[0].events=missing.body.devices[0].events.filter(item=>item.event!=='denied');
  missing.sha256=createHash('sha256').update(JSON.stringify(missing.body)).digest('hex');
  assert.throws(()=>validateReceipt(missing),'缺少撤销后的实际拒绝事件');
  const unsigned=structuredClone(receipt);
  delete unsigned.body.devices[0].events.find(row=>row.event==='denied').signed;
  unsigned.sha256=createHash('sha256').update(JSON.stringify(unsigned.body)).digest('hex');
  assert.throws(()=>validateReceipt(unsigned),'只有 401、没有原签名身份的请求不能证明撤权');
  await assert.rejects(fs.stat(field.fixture.project),{code:'ENOENT'});
  await assert.rejects(clients[0].read());
});

test('even a valid hub offer for the other phone is hidden and cannot create an action claim',async t=>{
  const {field}=await setup(t,['iPhone','Android']);
  for(const peer of field.peers) {
    const phone=client(peer);
    assert.equal(await phone.pair(peer.code),200);
    const state=(await phone.read()).body;
    const visible=state.tasks.flatMap(task=>task.actions.map(item=>[task.ref,item.action,item.item]));
    assert.equal(visible.length,2);
    assert.ok(visible.some(([ref,action,item])=>ref===peer.workRef && action==='approve' && item===peer.item));
    assert.ok(visible.some(([ref,action])=>ref===peer.decisionRef && action==='decision'));
    const session=field.hub.sessions.get(peer.sessionId);
    const raw=await field.hub.read(session,session.bridge.devices()[0]);
    const hidden=raw.tasks.flatMap(task=>task.actions.filter(item=>
      item.action==='approve'?item.item!==peer.item:task.ref!==peer.decisionRef)
      .map(({id,action})=>({id,action,ref:task.ref,version:task.version,text:'other-phone'})));
    assert.ok(hidden.some(row=>row.action==='approve') && hidden.some(row=>row.action==='decision'));
    for(const offer of hidden) assert.equal((await phone.act(offer)).status,409);
    const own=action(peer,state,'approve');
    for(const modified of [{...own,ref:peer.decisionRef},{...own,version:'0'.repeat(64)},{...own,id:hidden[0].id}])
      assert.equal((await phone.act(modified)).status,409);
    assert.equal(field.fixture.engine.store.db.prepare('SELECT count(*) AS n FROM device_action_v1').get().n,0);
    assert.deepEqual(field.fixture.approval.run.deliveryChecks.at(-1).items.map(item=>item.state),['unverified','unverified']);
    for(const record of field.fixture.decisions.values()) assert.equal(record.run.deviceReplies?.length || 0,0);
  }
});

test('revocation only counts a new signed read with the original key and token before expiry',async t=>{
  const {field,post}=await setup(t,['iPhone','Android']);
  const clients=field.peers.map(peer=>client(peer));
  for(const [index,peer] of field.peers.entries()) {
    const phone=clients[index];
    assert.equal(await phone.pair(peer.code),200);
    const replay=phone.packet('/api/state',{});
    assert.equal((await replay()).status,200);
    assert.equal(await post(peer,'revoke'),303);
    const wrongToken=clients[1-index].token;
    for(const send of [replay,
      phone.packet('/api/state',{},headers=>{
        delete headers.Authorization;
        delete headers['X-Device-Signature'];
        delete headers['X-Device-Nonce'];
      }),
      phone.packet('/api/state',{},headers=>{headers.Authorization='Bearer '+wrongToken;}),
      phone.packet('/api/state',{},headers=>{headers['X-Device-Signature']=asText(randomBytes(64));}),
      phone.packet('/api/state',{extra:true}),
      phone.packet('/api/state',{},headers=>{headers['X-Device-Id']='0'.repeat(24);}),
    ]) {
      assert.equal((await send()).status,401);
      assert.equal(peer.observed.denied,undefined);
    }
    if(index) peer.expiresAt=Date.now()-1;
    assert.equal((await phone.read()).status,401);
    assert.equal(peer.observed.denied,index?undefined:true);
  }
  assert.equal((await field.close()).body.protocol,'incomplete');
});

test('new codes revoke old ones, stale panel commands fail and an unfinished session cannot be called verified',async t=>{
  const {field,post}=await setup(t,['Android']);
  const [peer]=field.peers;
  const oldCode=peer.code,oldRevision=peer.revision;
  assert.equal(await post(peer,'pair'),303);
  assert.equal(await post(peer,'pair',oldRevision),409);
  const browser=client(peer);
  assert.equal(await browser.pair(oldCode),401);
  assert.equal(await browser.pair(peer.code),200);
  assert.equal(await post(peer,'pair'),409);
  const state=(await browser.read()).body;
  const wrong={...action(peer,state,'approve'),text:'错误核对结果'};
  assert.equal((await browser.act(wrong)).status,200);
  assert.equal(peer.problem,'wrong-action');
  assert.equal(await post(peer,'revoke'),303);
  const receipt=await field.close();
  assert.equal(receipt.body.protocol,'incomplete');
  assert.equal(receipt.body.physical,'unverified');
  assert.doesNotMatch(JSON.stringify(receipt),/错误核对结果/);
  const root=await fs.realpath(os.tmpdir());
  const file=path.join(root,'ad-mobile-loopback-'+receipt.body.id+'.json');
  await fs.writeFile(file,JSON.stringify(receipt),{flag:'wx'});
  try {assert.deepEqual(await readReceipt(file),validateReceipt(receipt));}
  finally {await fs.unlink(file);}
});

test('单台 iPhone 入口用同一组签名读写检查，其他浏览器不可配对，续期一次并撤权',async t=>{
  const {field,post}=await setup(t,['iPhone'],{iphoneOnly:true});
  const [peer]=field.peers,browser=client(peer);
  assert.equal(field.hub.mobileTrial,false);
  assert.equal(field.status(peer).iphoneOnly,true);
  assert.equal((await client(peer,agents.Android).pair(peer.code)),401);
  assert.equal(await browser.pair(peer.code),200);
  const {body}=await browser.read();
  assert.equal(body.tasks.find(row=>row.ref===peer.reportRef).details.report.state,'passed');
  assert.equal((await browser.act(action(peer,body,'approve'))).status,200);
  assert.equal((await browser.act(action(peer,body,'decision'))).status,200);
  assert.equal(await post(peer,'renew'),303);
  assert.equal(await post(peer,'renew'),409);
  assert.equal((await browser.read()).status,200);
  assert.equal(await post(peer,'timeout'),303);
  const stop=new AbortController();
  const interrupted=assert.rejects(browser.read(stop.signal),{name:'AbortError'});
  await until(()=>peer.observed.readHeld);
  stop.abort();
  await interrupted;
  await until(()=>peer.observed.timeout);
  assert.equal((await browser.read()).status,200);
  assert.equal(await post(peer,'revoke'),303);
  assert.equal((await browser.read()).status,401);
  await until(()=>peer.observed.denied);
  const result=await field.close();
  assert.equal(result.body.iphoneOnly,true);
  assert.equal(result.body.transport,'loopback');
  assert.equal(result.body.physical,'unverified');
  assert.equal(validateReceipt(result).protocol,'passed');
  const {mobile,iphoneSharing}=workbenchFeatures('','',{});
  assert.deepEqual(result.body.standard,{mobile,iphoneSharing});
  const checked=validateReceipt(result,{iphone:true});
  assert.equal(checked.profile,'iphone-only');
  assert.equal(checked.source,result.body.source);
  assert.deepEqual(checked.devices,[{family:'iPhone',browser:'Safari'}]);
  assert.equal(checked.iphoneProtocol,'incomplete');
  assert.deepEqual(checked.checks,{
    protocol:true,sameSource:true,standard:!mobile && iphoneSharing,singleSafari:true,tailscale:false,
    sequence:true,expires:true,http:true,timeout:false,actions:true,
  });
  // Keep all counterexamples as loopback. A valid digest alone cannot
  // substitute for timing, renewal, the right version or an original denial.
  function changed(change) {
    const body=structuredClone(result.body),peer=body.devices[0];
    change(body,peer,Object.fromEntries(peer.events.map(entry=>[entry.event,entry])));
    return validateReceipt({body,sha256:createHash('sha256').update(JSON.stringify(body)).digest('hex')},{iphone:true});
  }
  assert.equal(changed(body=>{body.source='0'.repeat(64);}).checks.sameSource,false);
  assert.equal(changed(body=>{delete body.iphoneOnly;}).checks.singleSafari,false);
  assert.equal(changed(body=>{delete body.standard;}).checks.standard,false);
  assert.equal(changed((body,peer,events)=>{events.recovered.at=body.openedAt;}).checks.sequence,false);
  for(const [response,phase] of [['renewalRead','renewed'],['readHeld','armed'],['recovered','timeout'],['denied','revoked']])
    assert.equal(changed((body,peer,events)=>{events[response].requestedAt=events[phase].at-1;}).checks.sequence,false);
  assert.equal(changed((body,peer,events)=>{events.timeout.elapsedMs=11925;}).checks.timeout,false);
  assert.equal(changed((body,peer,events)=>{events.renewalRead.expiresAt=events.paired.expiresAt;}).checks.expires,false);
  assert.equal(changed((body,peer,events)=>{body.closedAt=events.denied.at=events.renewed.expiresAt;}).checks.expires,false);
  assert.equal(changed((body,peer)=>{peer.duplicates=1;}).checks.actions,false);
  assert.equal(changed((body,peer)=>{peer.actionRequests++;}).checks.actions,false);
  assert.throws(()=>changed((body,peer,events)=>{events.recovered.status=503;}));
  assert.throws(()=>changed((body,peer,events)=>{delete events.denied.signed;}));
  const file=path.join(await fs.realpath(os.tmpdir()),'ad-mobile-loopback-'+result.body.id+'.json');
  await fs.writeFile(file,JSON.stringify(result),{flag:'wx'});
  try {
    for(const [flag,status] of [['--check',0],['--check-iphone',1]]) {
      const run=spawnSync(process.execPath,[require.resolve('../scripts/verify-mobile-field.cjs'),flag,file],
        {encoding:'utf8',windowsHide:true,timeout:15000});
      assert.equal(run.status,status,run.stderr);
      assert.deepEqual(JSON.parse(run.stdout),status?checked:validateReceipt(result));
    }
  } finally {await fs.unlink(file);}
});

test('wrong browser family cannot stand in for an iPhone Safari exercise',async t=>{
  const {field}=await setup(t,['iPhone']);
  const [peer]=field.peers;
  const wrong=client(peer,agents.Android);
  assert.equal(await wrong.pair(peer.code),200);
  assert.equal((await wrong.read()).status,401);
  const receipt=await field.close();
  assert.equal(receipt.body.protocol,'incomplete');
  assert.equal(receipt.body.devices[0].problem,'browser');
});

test('续期或准备超时前已发出的请求不能充当操作后的新读取',async t=>{
  const {field,post}=await setup(t,['iPhone'],{iphoneOnly:true});
  const [peer]=field.peers,browser=client(peer);
  assert.equal(await browser.pair(peer.code),200);
  const {body}=await browser.read();
  assert.equal((await browser.act(action(peer,body,'approve'))).status,200);
  assert.equal((await browser.act(action(peer,body,'decision'))).status,200);
  async function startedEarlier(operation) {
    await until(()=>!peer.requests.size);
    const send=Promise.withResolvers();
    const reading=browser.packet('/api/state',{})(undefined,send.promise);
    try {
      await until(()=>[...peer.requests].some(entry=>entry.route==='/api/state'));
      assert.equal(await post(peer,operation),303);
    } finally {send.resolve();}
    const response=await reading;
    assert.equal(response.status,200);
    assert.equal(response.body.expiresAt,peer.expiresAt);
  }
  await startedEarlier('renew');
  assert.equal(peer.observed.renewalRead,undefined);
  assert.equal(await post(peer,'timeout'),409);
  assert.equal((await browser.read()).status,200);
  assert.equal(peer.observed.renewalRead,true);
  await startedEarlier('timeout');
  assert.equal(peer.observed.readHeld,undefined);
  assert.equal(peer.arm,true);
  assert.equal((await field.close()).body.protocol,'incomplete');
});

test('overlapping signed reads stay attached to their own responses after a browser cancels a poll',async t=>{
  const {field}=await setup(t,['iPhone']);
  const [peer]=field.peers,browser=client(peer);
  assert.equal(await browser.pair(peer.code),200);
  const read=field.hub.read.bind(field.hub);
  const pending=[];
  field.hub.read=async(...args)=>{
    const gate=Promise.withResolvers();
    pending.push(gate);
    await gate.promise;
    return read(...args);
  };
  const a=browser.read(),b=browser.read();
  await until(()=>pending.length===2);
  pending[1].resolve();pending[0].resolve();
  const results=await Promise.all([a,b]);
  assert.deepEqual(results.map(item=>item.status),[200,200]);
  assert.ok(results.every(item=>item.body.deviceId===peer.deviceId));
  const stop=new AbortController();
  const disposed=assert.rejects(browser.read(stop.signal),{name:'AbortError'});
  await until(()=>pending.length===3);
  stop.abort();
  await disposed;
  await until(()=>peer.requests.size===0);
  const newer=browser.read();
  await until(()=>pending.length===4);
  pending[2].resolve();
  await new Promise(resolve=>setImmediate(resolve));
  pending[3].resolve();
  assert.equal((await newer).status,200);
  assert.equal(peer.problem,undefined);
  assert.equal(peer.observed.summary,true);
  assert.equal(peer.observed.timeout,undefined);
  assert.equal(peer.observed.denied,undefined);
  assert.equal((await field.close()).body.protocol,'incomplete');
});

test('a duplicate action after a read failure disqualifies even an otherwise complete single-device exercise',async t=>{
  const {field,post}=await setup(t,['iPhone']);
  const [peer]=field.peers,browser=client(peer);
  assert.equal(await browser.pair(peer.code),200);
  const {body}=await browser.read();
  const decision=action(peer,body,'decision');
  assert.equal((await browser.act(action(peer,body,'approve'))).status,200);
  assert.equal((await browser.act(decision)).status,200);
  assert.equal(await post(peer,'renew'),303);
  assert.equal((await browser.read()).status,200);
  assert.equal(await post(peer,'timeout'),303);
  const abort=new AbortController();
  const request=assert.rejects(browser.read(abort.signal),{name:'AbortError'});
  await until(()=>peer.observed.readHeld);
  abort.abort();
  await request;
  await until(()=>peer.observed.timeout);
  assert.equal((await browser.read()).status,200);
  assert.equal((await browser.act(decision)).body.duplicate,true);
  assert.equal(await post(peer,'revoke'),303);
  assert.equal((await browser.read()).status,401);
  const receipt=await field.close();
  assert.equal(validateReceipt(receipt).protocol,'incomplete');
  assert.equal(receipt.body.devices[0].problem,'action-after-timeout');
  assert.equal(receipt.body.devices[0].applied.decision,1);
});
