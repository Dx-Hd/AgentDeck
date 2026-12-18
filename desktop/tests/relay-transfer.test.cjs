'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {TaskRelay}=require('../core/task-relay.cjs');
const {RelayTransfer}=require('../core/relay-transfer.cjs');
const {seal,hash}=require('../core/relay-envelope.cjs');
const {entry,maxFile,maxTotal}=require('../core/relay-files-git.cjs');
const {validate}=require('../core/relay-files.cjs');
const {checkTask}=require('../core/relay-context.cjs');

const loop='127.0.0.1';
const originText='来源未提交的工作区内容';
const privateNote='不应出现在传输状态或收发件记录的明文';
const updated='接收端独立续做的内容';

async function until(check) {
  const expires=Date.now()+6000;
  while(!check()) {
    assert.ok(Date.now()<expires,'未在限时内取得连接状态');
    await delay(5);
  }
}

function emptyRepository(folder) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:''});
  const git=(args,input)=>execFileSync('git',['-C',folder,...args],{env,input,encoding:'utf8',windowsHide:true}).trim();
  git(['init','--quiet','--template=']);
  const tree=git(['hash-object','-w','-t','tree','--stdin'],'');
  const author='Fixture <unit@example.invalid> 1700000000 +0000\n';
  return git(['hash-object','-w','-t','commit','--stdin'],'tree '+tree+'\nauthor '+author+'committer '+author+'\nfixture\n');
}

async function setup(context) {
  const folder=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-transfer-')));
  const clock={time:Date.now()};
  const apps=[];
  context.after(async()=>{
    for(const app of apps) await app.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4});
  });
  async function create(name) {
    const project=path.join(folder,name,'shop');
    await fs.mkdir(project,{recursive:true});
    const app={name,project,valid:true,selected:[],calls:0,file:path.join(project,'work.txt')};
    const network=async input=>{
      assert.deepEqual(Object.keys(input),['peerId']);
      app.selected.push(input.peerId);
      return {peerId:input.peerId,localAddress:loop,remoteAddress:loop,verify:async()=>app.valid};
    };
    app.open=async()=>{
      app.store=new Store(path.join(folder,name,'profile.sqlite'));
      app.engine=new Engine(app.store,{runStep:async call=>{
        app.calls++;
        call.beforePrompt?.(call.role);
        assert.equal(call.role.access,'write');
        await fs.writeFile(app.file,name==='source'?originText:updated);
        return {text:'已完成修改。'};
      }});
      app.engine.tools=[{id:'codex',available:true,access:['read','write'],path:'fixture'}];
      await app.engine.setProject(project);
      app.relay=new TaskRelay(app.engine);
      app.transfer=new RelayTransfer(app.relay,{now:()=>clock.time,network});
    };
    app.close=async()=>{await app.transfer.close();await app.engine.stop();app.store.close();};
    app.restart=async()=>{await app.close();await app.open();};
    app.get=()=>app.transfer.status({project});
    app.act=(operation,fields={})=>app.transfer.control({project,operation,...fields});
    app.task=(operation,fields={},packet)=>app.relay.control({project,operation,...fields},packet);
    app.local=()=>app.relay.local(project);
    app.assertFrozen=()=>assert.throws(()=>app.store.assertProjectAvailable(project),/只读/);
    app.packet=id=>app.transfer.getPacket({project,id});
    app.take=id=>app.transfer.consume({project,id});
    app.send=id=>app.transfer.send({project,id});
    app.inspect=id=>app.task('inspect',{},app.packet(id)).then(result=>result.preview);
    app.confirm=(preview,operation='confirm')=>app.task(operation,{token:preview.token,proof:preview.fingerprint});
    app.settle=async ids=>{
      const {run}=app.engine.resolve(ids);
      await until(()=>!app.engine.active.has(run.id) && !['running','queued'].includes(run.state));
      assert.equal(run.state,'completed',run.error);
      return run;
    };
    await app.open();
    apps.push(app);
    return app;
  }
  const source=await create('source'),target=await create('target');
  async function connect(peerId='target') {
    const {session}=await target.act('listen',{peerId:'source'});
    const result=await source.act('connect',{peerId,pin:session.pin});
    assert.equal(result.session.state,'connected');
    assert.equal(target.get().session.state,'connected');
    return result.session.code;
  }
  // Most transport tests only need a valid sealed, frozen packet. The full
  // integration case below goes through TaskRelay's Git and review controls.
  function frozen({id=randomUUID(),body=privateNote,bundle,task={runId:id,note:body}}={}) {
    const to=target.local().code;
    const packet=seal(source.local(),to,{kind:'offer',id,task,bundle});
    source.relay.save({id,root:source.project,phase:'outbound',task,packet,offer:hash(packet),peer:to,bundle});
    return id;
  }
  return {source,target,clock,folder,connect,frozen};
}

test('双向回环连接交换项目接收码，持久化密文，重启后本机确认、续做、交还和拒收各自独立',async context=>{
  const {source,target,connect}=await setup(context);
  const head=emptyRepository(source.project);
  await fs.writeFile(path.join(source.project,'.git','HEAD'),head+'\n');
  await fs.cp(path.join(source.project,'.git'),path.join(target.project,'.git'),{recursive:true});
  const ids=await source.engine.send({text:'@开发工程师 请修改工作区文件，禁止二次委派。'});
  await source.settle(ids);
  const code=await connect();
  assert.equal(code,target.relay.status(target).code);
  assert.equal(target.get().session.code,source.relay.status(source).code);
  assert.equal(target.get().session.pin,undefined);
  const {preview}=await source.task('prepare',{...ids,code,note:privateNote});
  const {id}=preview;
  await assert.rejects(source.send(id));
  await source.confirm(preview);
  source.assertFrozen();
  const first=await source.send(id);
  assert.equal(first.outbox[0].state,'delivered');
  assert.equal(first.outbox[0].fingerprint,preview.fingerprint);
  assert.deepEqual(target.get().inbox.map(item=>[item.id,item.kind,item.peerId,item.fingerprint]),
    [[id,'offer','source',preview.fingerprint]]);
  const inbound=target.packet(id);
  assert.equal(inbound,source.relay.export({project:source.project,id}));
  for(const content of [JSON.stringify(first),inbound,JSON.stringify(target.get()),
    JSON.stringify(target.store.db.prepare('SELECT * FROM relay_transfer_in_v1').all())]) {
    for(const value of [privateNote,originText,source.local().secret,target.local().secret,ids.runId]) assert.ok(!content.includes(value));
  }
  assert.equal(target.relay.entry(id),undefined);
  assert.equal(target.calls,0);
  await assert.rejects(fs.stat(target.file),{code:'ENOENT'});
  assert.throws(()=>target.take(id));
  await target.restart();
  await until(()=>!source.get().session);
  assert.equal(target.get().session,null);
  assert.equal(target.packet(id),inbound);
  await source.restart();
  source.assertFrozen();
  const receive=await target.inspect(id);
  assert.equal(receive.task.note,privateNote);
  assert.equal(receive.fingerprint,preview.fingerprint);
  await target.confirm(receive);
  target.take(id);
  assert.equal(target.calls,0);
  assert.equal(await fs.readFile(target.file,'utf8'),originText);
  assert.equal(target.get().inbox.length,0);
  assert.throws(()=>target.packet(id));
  await connect();
  await source.act('resend',{id});
  assert.deepEqual(target.get().inbox,[]);
  const {role}=target.relay.status(target).transfer;
  const {transfer}=await target.task('continue',{id,version:role.version,text:'请继续修改工作区文件。'});
  await target.settle(transfer.continuation);
  assert.equal(target.calls,1);
  const returning=(await target.task('prepareReturn',{id})).preview;
  await target.confirm(returning);
  target.assertFrozen();
  await target.send(id);
  assert.equal(source.get().inbox[0].kind,'return');
  source.assertFrozen();
  assert.equal(await fs.readFile(source.file,'utf8'),originText);
  await source.confirm(await source.inspect(id));
  source.take(id);
  assert.equal(await fs.readFile(source.file,'utf8'),updated);
  assert.equal(source.relay.entry(id).phase,'restored');
  await assert.rejects(source.act('resend',{id}));
  const next=(await source.task('prepare',{...ids,code})).preview;
  await source.confirm(next);
  await source.send(next.id);
  await target.confirm(await target.inspect(next.id),'decline');
  target.take(next.id);
  await target.send(next.id);
  assert.equal(source.get().inbox[0].kind,'decline');
  source.assertFrozen();
  const receipt=await source.inspect(next.id);
  assert.ok(receipt.declined);
  await source.confirm(receipt);
  source.take(next.id);
  source.store.assertProjectAvailable(source.project);
  target.assertFrozen();
  assert.equal(source.calls,1);
  assert.equal(target.calls,1);
});

test('配对必须双方选择同一连接，两分钟后短码失效，错误输入不泄漏密钥或占用正确配对',async context=>{
  const {source,target,clock}=await setup(context);
  assert.deepEqual(source.get(),{session:null,inbox:[],outbox:[]});
  for(const fields of [{peerId:'a',port:12345},{peerId:'a',host:'127.0.0.1'},{peerId:'127.0.0.1'},{peerId:''},
    {address:loop},{peerId:'a',pin:'fixed'}]) await assert.rejects(target.act('listen',fields));
  for(const pin of ['','1-AAAA-BBBB-CCCC-DDDD-EEEE','99999-AAAA-BBBB-CCCC-DDDD-EEEE','65535-short',null,undefined])
    await assert.rejects(source.act('connect',{peerId:'target',pin}));
  assert.deepEqual(source.selected,[]);
  assert.deepEqual(target.selected,[]);
  const {session}=await target.act('listen',{peerId:'source'});
  assert.equal(session.state,'listening');
  assert.equal(session.code,undefined);
  assert.equal(session.expiresAt-clock.time,120000);
  assert.match(session.pin,/^\d{4,5}(?:-[A-Z2-9]{4}){5}$/);
  await assert.rejects(target.act('listen',{peerId:'source'}),/断开/);
  const wrong=session.pin.slice(0,-1)+(session.pin.endsWith('A')?'B':'A');
  await assert.rejects(source.act('connect',{peerId:'target',pin:wrong}),error=>
    error.message.includes('配对') && !error.message.includes(session.pin) && !error.message.includes(wrong));
  await until(()=>!target.transfer.session.wire.socket);
  assert.equal(target.get().session.pin,session.pin);
  clock.time=session.expiresAt;
  assert.equal(target.get().session,null);
  await assert.rejects(source.act('connect',{peerId:'target',pin:session.pin}));
  const next=(await target.act('listen',{peerId:'source'})).session;
  assert.notEqual(next.pin,session.pin);
  const matched=await source.act('connect',{peerId:'target',pin:next.pin.replaceAll('-','').toLowerCase()});
  assert.equal(matched.session.expiresAt-clock.time,900000);
  assert.equal(matched.session.pin,undefined);
  assert.equal(target.get().session.pin,undefined);
  await assert.rejects(target.act('connect',{peerId:'other',pin:next.pin}),/断开/);
  clock.time=matched.session.expiresAt;
  assert.equal(target.get().session,null);
  assert.equal(source.get().session,null);
  await assert.rejects(source.send(randomUUID()),/连接/);
});

test('送达回执丢失保持来源冻结；重连同包幂等，移除后可重收，消费后不再入列',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  await connect();
  const id=frozen({body:privateNote.repeat(8000)});
  const save=target.transfer.receive.bind(target.transfer);
  let lost=true;
  target.transfer.receive=(...args)=>{
    save(...args);
    if(lost) {lost=false;void target.transfer.close();}
  };
  await assert.rejects(source.send(id),/保存凭据/);
  assert.equal(source.get().outbox[0].state,'failed');
  assert.equal(target.get().inbox.length,1);
  const packet=target.packet(id);
  source.assertFrozen();
  await connect();
  const sending=source.act('resend',{id});
  await assert.rejects(source.send(id),/重复/);
  await sending;
  assert.equal(source.get().outbox[0].state,'delivered');
  assert.equal(target.get().inbox.length,1);
  assert.equal(target.packet(id),packet);
  await target.act('dismiss',{id});
  assert.deepEqual(target.get().inbox,[]);
  assert.throws(()=>target.packet(id));
  await source.send(id);
  assert.equal(target.packet(id),packet);
  const record=source.relay.entry(id);
  target.relay.save({id,root:target.project,phase:'installing',peer:source.local().code,offer:record.offer});
  await assert.rejects(target.act('dismiss',{id}),/恢复/);
  target.relay.save({...target.relay.entry(id),phase:'active'},'installing');
  // Simulate the process terminating between the ownership transition and
  // the renderer's confirmation that the inbox item can be removed.
  await target.restart();
  assert.deepEqual(target.get().inbox,[]);
  assert.throws(()=>target.packet(id));
  source.assertFrozen();
  assert.equal(target.calls,0);
});

test('重新配对不能替换绑定设备或项目公钥，重发不能把已有 ID 换成新内容',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  await connect();
  const id=frozen();
  await source.send(id);
  const packet=target.packet(id);
  await source.act('disconnect');
  await until(()=>!target.get().session);
  await connect('someone-else');
  await assert.rejects(source.send(id),/设备/);
  assert.equal(target.packet(id),packet);
  await target.act('disconnect');
  await until(()=>!source.get().session);
  await connect();
  const changed=seal(source.local(),target.local().code,{kind:'offer',id,task:{note:'不能替换'}});
  const row=source.relay.entry(id);
  source.relay.save({...row,packet:changed,offer:hash(changed)},'outbound');
  await assert.rejects(source.send(id),/记录/);
  assert.equal(target.packet(id),packet);
  source.relay.save(row,'outbound');
  await source.send(id);
  assert.equal(target.packet(id),packet);
  const other=path.join(source.project,'..','shop-two');
  await fs.mkdir(other);
  await source.engine.setProject(other);
  assert.deepEqual(source.transfer.status({project:other}),{session:null,inbox:[],outbox:[]});
  await assert.rejects(source.send(id));
  await until(()=>!target.get().session);
  await target.engine.setProject(other);
  assert.throws(()=>target.packet(id));
  const listener=await target.transfer.control({project:other,operation:'listen',peerId:'source'});
  await source.engine.setProject(source.project);
  await source.act('connect',{peerId:'target',pin:listener.session.pin});
  await assert.rejects(source.send(id),/记录/);
  assert.deepEqual(target.transfer.status({project:other}).inbox,[]);
  source.assertFrozen();
});

test('接收时设备失效或本机目录替换，拒绝落库；关闭、重启或过期均不解锁',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  await connect();
  const id=frozen();
  target.valid=false;
  await assert.rejects(source.send(id));
  assert.equal(target.get().session,null);
  assert.equal(target.get().inbox.length,0);
  source.assertFrozen();
  target.valid=true;
  await connect();
  await fs.rename(target.project,target.project+'-original');
  await fs.mkdir(target.project);
  await assert.rejects(source.act('resend',{id}));
  assert.throws(()=>target.get(),/目录/);
  assert.equal(target.store.db.prepare('SELECT count(*) AS n FROM relay_transfer_in_v1').get().n,0);
  source.assertFrozen();
  source.store.db.prepare("UPDATE relay_transfer_out_v1 SET state='sending' WHERE id=?").run(id);
  await source.restart();
  assert.equal(source.get().session,null);
  assert.equal(source.get().outbox[0].state,'failed');
  source.assertFrozen();
});

test('接收端可核实的原包才能回传，断开后不补发，收件箱达到上限时不替换其他包',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  await connect();
  const id=frozen();
  const fake=seal(target.local(),source.local().code,{kind:'decline',id,offer:'0'.repeat(64)});
  target.relay.save({id,root:target.project,phase:'declined',packet:fake});
  await assert.rejects(target.send(id),/对端未保存/);
  source.assertFrozen();
  assert.deepEqual(source.get().inbox,[]);
  const items=[];
  for(let index=0;index<4;index++) {
    const another=frozen();
    items.push(another);
    await source.send(another);
  }
  const full=target.get().inbox;
  assert.equal(full.length,4);
  const extra=frozen();
  await assert.rejects(source.send(extra),/对端未保存/);
  assert.deepEqual(target.get().inbox,full);
  await source.send(items[0]);
  assert.deepEqual(target.get().inbox,full);
  await target.act('dismiss',{id:items[1]});
  await target.transfer.close();
  await until(()=>!source.get().session);
  await connect();
  assert.equal(target.get().inbox.length,3);
  assert.equal(source.get().outbox.find(row=>row.id===extra).state,'failed');
  await source.act('resend',{id:extra});
  assert.equal(target.get().inbox.length,4);
});

test('撤权与网络核对并发，已撤销发送与未完成的监听不能在核对返回后复活',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  const gate=Promise.withResolvers(),entered=Promise.withResolvers();
  const network=target.transfer.network;
  target.transfer.network=async input=>{entered.resolve();await gate.promise;return network(input);};
  const listening=target.act('listen',{peerId:'source'});
  await entered.promise;
  const closing=target.transfer.close();
  gate.resolve();
  await assert.rejects(listening);
  await closing;
  assert.equal(target.get().session,null);
  target.transfer.network=network;
  await connect();
  const id=frozen();
  const sending=Promise.withResolvers(),release=Promise.withResolvers();
  source.transfer.session.wire.binding.verify=async()=>{sending.resolve();return release.promise;};
  const pending=source.send(id);
  await sending.promise;
  const stopping=source.transfer.close();
  release.resolve(true);
  await assert.rejects(pending);
  await stopping;
  await until(()=>!target.get().session);
  assert.equal(source.get().outbox[0].state,'failed');
  assert.equal(target.get().inbox.length,0);
  source.assertFrozen();
});

test('未配对连接不能声明大包或从另一地址接入，超过配对失败上限后停止监听',async context=>{
  const {target}=await setup(context);
  const network=target.transfer.network;
  target.transfer.network=async options=>({...await network(options),remoteAddress:'127.0.0.2'});
  async function probe(port) {
    return new Promise((resolve,reject)=>{
      const chunks=[];
      const socket=net.createConnection({host:loop,localAddress:loop,port});
      socket.setTimeout(3000,()=>{socket.destroy();reject(new Error('未拒绝超限配对帧'));});
      socket.on('connect',()=>{
        const header=Buffer.alloc(37);
        header.writeUInt32BE(0xffffffff);
        header.writeUInt8('P'.charCodeAt(0),4);
        socket.write(header);
      });
      socket.on('data',chunk=>chunks.push(chunk));
      socket.on('error',error=>{if(!['ECONNRESET','EPIPE'].includes(error.code)) reject(error);});
      socket.on('close',()=>resolve(Buffer.concat(chunks)));
    });
  }
  const first=await target.act('listen',{peerId:'source'});
  const wrong=await probe(Number(first.session.pin.split('-')[0]));
  assert.equal(wrong.length,0);
  await target.act('disconnect');
  target.transfer.network=network;
  const {session}=await target.act('listen',{peerId:'source'});
  const port=Number(session.pin.split('-')[0]);
  for(let attempt=0;attempt<6;attempt++) {
    const greeting=await probe(port);
    assert.ok(!greeting.includes(target.local().code) && !greeting.includes(session.pin));
    await until(()=>!target.transfer.session?.wire.socket);
  }
  assert.equal(target.get().session,null);
  assert.equal(target.get().inbox.length,0);
  assert.equal(target.calls,0);
});

test('同一 TCP 帧重放即关闭授权，用户主动重新发原包只收到同一条记录',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  await connect();
  const id=frozen();
  const socket=source.transfer.session.wire.socket,original=socket.write.bind(socket);
  const chunks=[];
  socket.write=(bytes,...options)=>{
    chunks.push(Buffer.from(bytes));
    return original(bytes,...options);
  };
  await source.send(id);
  const frame=Buffer.concat(chunks),packet=target.packet(id);
  assert.ok(frame.includes(packet));
  assert.ok(!frame.includes(privateNote) && !frame.includes(source.local().secret));
  original(frame);
  await until(()=>!target.get().session && !source.get().session);
  assert.equal(target.get().inbox.length,1);
  assert.equal(target.packet(id),packet);
  await connect();
  await source.act('resend',{id});
  assert.equal(target.get().inbox.length,1);
  source.assertFrozen();
});

test('包完整性和本机记录独立复核，任何一方内容被篡改都不能误报送达或交接',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  await connect();
  const id=frozen();
  const original=source.relay.entry(id),data=JSON.parse(original.packet);
  data.body=(data.body[0]==='A'?'B':'A')+data.body.slice(1);
  const packet=JSON.stringify(data);
  source.relay.save({...original,packet},'outbound');
  await assert.rejects(source.send(id),/记录/);
  source.relay.save({...original,packet,offer:hash(packet)},'outbound');
  await assert.rejects(source.send(id),/对端未保存/);
  assert.equal(target.get().inbox.length,0);
  source.assertFrozen();
  const other=frozen();
  await source.send(other);
  target.store.db.prepare('UPDATE relay_transfer_in_v1 SET packet=? WHERE id=?').run(packet,other);
  assert.throws(()=>target.packet(other),/记录/);
  await assert.rejects(source.send(other),/对端未保存/);
  assert.equal(source.get().outbox.find(item=>item.id===other).state,'failed');
  assert.equal(target.relay.entry(other),undefined);
  assert.equal(target.calls,0);
  assert.equal(target.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('4 MiB 工作区上限的标准密文能分段送达，重复配对和断开后关闭两端套接字',async context=>{
  const {source,target,connect,frozen}=await setup(context);
  const base='a'.repeat(40);
  const files=Array.from({length:maxTotal/maxFile},(_,i)=>entry('part'+i+'.bin','add',Buffer.alloc(maxFile,0x60+i)));
  const bundle={base,files,digest:hash(JSON.stringify({base,files}))};
  const task={threadId:randomUUID(),runId:randomUUID(),roleId:'developer',state:'completed',
    access:'write',prompt:'task',reply:'done',note:'',checks:[]};
  validate(bundle);
  checkTask(task);
  const id=frozen({task,bundle});
  const packet=source.relay.entry(id).packet;
  assert.ok(packet.length>7*1024*1024);
  for(let i=0;i<3;i++) {
    await connect();
    const server=target.transfer.session.wire.server;
    const sockets=[target.transfer.session.wire.socket,source.transfer.session.wire.socket];
    if(i===0) {
      const result=await source.send(id);
      assert.equal(result.outbox[0].state,'delivered');
      assert.equal(target.packet(id),packet);
    }
    await Promise.all([target.transfer.close(),source.transfer.close()]);
    assert.equal(server.listening,false);
    assert.ok(sockets.every(socket=>socket.destroyed));
  }
  assert.equal(target.get().inbox.length,1);
  assert.equal(target.calls,0);
  source.assertFrozen();
});
