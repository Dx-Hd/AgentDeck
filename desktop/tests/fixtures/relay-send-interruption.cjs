'use strict';

// Only used from relay-workbench.test.cjs with its own disposable repositories.
// Leave SQLite and the live loopback socket open at well-defined durable points.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {Store}=require('../../core/store.cjs');
const {TaskRelay}=require('../../core/task-relay.cjs');
const {Engine}=require('../../core/engine.cjs');
const {RelayTransfer}=require('../../core/relay-transfer.cjs');
const {RelayWorkbench}=require('../../core/relay-workbench.cjs');
const {hash}=require('../../core/relay-envelope.cjs');

async function interrupt() {
  const root=await fs.realpath(process.argv[2]);
  assert.equal(path.dirname(root),await fs.realpath(os.tmpdir()));
  assert.match(path.basename(root),/^ad-handoff-[\w-]{6}$/);
  const input=[];
  for await(const chunk of process.stdin) input.push(chunk);
  const {host,moment,ref,pin,id,fingerprint}=JSON.parse(Buffer.concat(input).toString('utf8'));
  const source=host==='source';
  assert.ok(source?['sent','restored'].includes(moment):host==='target' && ['accepted','returning'].includes(moment));
  const project=path.join(root,host),file=path.join(root,host+'.sqlite');
  assert.equal(await fs.realpath(project),project);
  assert.equal(await fs.realpath(file),file);
  const stat=await fs.lstat(file);
  assert.ok(stat.isFile() && stat.nlink===1);
  const store=new Store(file);
  const engine=new Engine(store,{runStep:async()=>assert.fail('重开时不得派发')});
  assert.equal(engine.project,project);
  const relay=new TaskRelay(engine);
  const network=async({peerId})=>({peerId,localAddress:'127.0.0.1',remoteAddress:'127.0.0.1',verify:async()=>true});
  const transport=new RelayTransfer(relay,{network});
  const board=new RelayWorkbench(relay,transport,{trial:true});
  const act=(operation,fields={})=>board.control({project,operation,...fields});
  const confirmed=preview=>act('confirm',{token:preview.token,proof:preview.fingerprint});
  if(moment==='sent' || moment==='returning') {
    const peerId=source?'T':'S';
    const {link}=await act('connect',{peerId,pin});
    const {preview}=source?await act('prepare',{...ref,direct:true,peerId,code:link.session.code}):
      await act('prepareReturn',{id});
    assert.equal(preview.sendTo,peerId);
    const wire=transport.current().wire;
    const send=wire.send.bind(wire);
    wire.send=async(packet,check)=>{
      const row=relay.entry(preview.id);
      assert.equal(row.packet,packet);
      assert.equal(row.phase,source?'outbound':'returned');
      assert.throws(()=>store.assertProjectAvailable(project),/只读/);
      if(source) await send(packet,check); // peer persisted and acknowledged, local status still "sending"
      const out=transport.sent(project,preview.id);
      assert.equal(out.state,'sending');
      assert.equal(out.digest,hash(packet));
      process.exit(source?74:76); // returning side exits before the first network write
    };
    await confirmed(preview);
  } else {
    const {preview}=await act('inspectInbox',{id});
    assert.equal(preview.fingerprint,fingerprint);
    assert.equal(preview.kind,source?'restore':'receive');
    transport.consume=entry=>{
      assert.deepEqual(entry,{project,id});
      assert.equal(relay.entry(id).phase,source?'restored':'active');
      assert.equal(transport.known(project,id).state,'pending');
      process.exit(source?77:75); // ownership committed, inbox not yet consumed
    };
    await confirmed(preview);
  }
  assert.fail('未到达指定的进程中断点');
}
interrupt().catch(error=>{console.error(error);process.exit(1);});
