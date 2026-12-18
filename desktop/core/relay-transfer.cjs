'use strict';

const {deviceNetwork}=require('./device-network.cjs');
const {hash,open,limit,receiveCode}=require('./relay-envelope.cjs');
const {RelayWire,pairingError}=require('./relay-transfer-wire.cjs');

const invalid='交接包与当前项目、设备或交接记录不符。';
const offline='请先与指定电脑建立交接连接。';
const sendable=new Map([['outbound','offer'],['returned','return'],['declined','decline']]);
const validId=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const peerIdValid=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const fingerprint=digest=>digest.slice(0,16).toUpperCase();
const windowsNetwork=request=>deviceNetwork(request,{windowsOnly:true});

function ensure(condition) {
  if(!condition) throw new Error(invalid);
}

function envelope(local,packet,peer) {
  const {from,payload}=open(local,packet);
  ensure(from===peer && validId(payload?.id) && ['offer','return','decline'].includes(payload.kind));
  return payload;
}

// The inbox stores ciphertext only. A consumed row is a replay tombstone.
// Outbound packets belong to TaskRelay and are never reconstructed on retry.
class RelayTransfer {
  constructor(relay,{network=windowsNetwork,now=Date.now}={}) {
    this.relay=relay;
    this.network=network;
    this.now=now;
    this.db=relay.db;
    this.jobs=new Set();
    this.session=null;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS relay_transfer_in_v1 (
        root TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, local TEXT NOT NULL,
        peerId TEXT NOT NULL, peer TEXT NOT NULL, digest TEXT NOT NULL, at INTEGER NOT NULL,
        state TEXT NOT NULL, packet TEXT, PRIMARY KEY(root,id), UNIQUE(root,digest)
      );
      CREATE TABLE IF NOT EXISTS relay_transfer_out_v1 (
        root TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, local TEXT NOT NULL,
        peerId TEXT NOT NULL, peer TEXT NOT NULL, digest TEXT NOT NULL, at INTEGER NOT NULL,
        state TEXT NOT NULL, PRIMARY KEY(root,id)
      );
      UPDATE relay_transfer_out_v1 SET state='failed' WHERE state='sending';
      -- A crash can occur after TaskRelay commits ownership but before
      -- consume(). Reconcile only terminal decisions for this packet type.
      UPDATE relay_transfer_in_v1 AS inbox SET packet=NULL,state='consumed'
      WHERE inbox.state<>'consumed' AND EXISTS (
        SELECT 1 FROM task_relay t WHERE t.root=inbox.root AND t.id=inbox.id AND
          CASE WHEN json_valid(t.body) THEN json_extract(t.body,'$.phase')=t.phase AND
            json_extract(t.body,'$.id')=t.id AND json_extract(t.body,'$.root')=t.root ELSE 0 END AND (
          (inbox.kind='offer' AND t.phase IN ('active','declined','returned','archived')) OR
          (inbox.kind='return' AND t.phase='restored') OR
          (inbox.kind='decline' AND t.phase='rejected')
        )
      );
    `);
  }
  scope(project) {
    const root=this.relay.root(project);
    return {root,local:this.relay.local(root)};
  }
  current() {
    const session=this.session;
    if(!session) return null;
    if(session.wire.active()) return session;
    this.session=null;
    return null;
  }
  status({project}) {
    const active=this.current();
    const {root,local}=this.scope(project);
    let session=null;
    if(active?.root===root && active.wire.state) {
      const {state,peerId,expiresAt,pin,peer}=active.wire;
      session={state,peerId,expiresAt,...(pin?{pin}:{}),...(peer?{code:receiveCode(peer)}:{})};
    }
    const inbox=this.db.prepare(`SELECT id,kind,peerId,digest,at FROM relay_transfer_in_v1
      WHERE root=? AND local=? AND state='pending' ORDER BY at DESC,rowid DESC`).all(root,local.code)
      .map(({digest,...item})=>({...item,fingerprint:fingerprint(digest)}));
    const outbox=this.db.prepare(`SELECT id,kind,peerId,digest,at,state FROM relay_transfer_out_v1
      WHERE root=? AND local=? ORDER BY at DESC,rowid DESC LIMIT 12`).all(root,local.code)
      .map(({digest,...item})=>({...item,fingerprint:fingerprint(digest)}));
    return {session,inbox,outbox};
  }
  known(root,id,withPacket=false) {
    const fields=withPacket?'*':'id,kind,local,peerId,peer,digest,state';
    return this.db.prepare('SELECT '+fields+' FROM relay_transfer_in_v1 WHERE root=? AND id=?').get(root,id);
  }
  sent(root,id) {
    return this.db.prepare('SELECT * FROM relay_transfer_out_v1 WHERE root=? AND id=?').get(root,id);
  }
  receive({root,local,peerId},packet,peer) {
    const digest=hash(packet);
    // A byte-identical retry already authenticated and durably saved on this
    // machine does not need to allocate another decrypted copy of the project.
    const previous=this.db.prepare('SELECT * FROM relay_transfer_in_v1 WHERE root=? AND digest=?').get(root,digest);
    if(previous) {
      ensure(previous.local===local.code && previous.peer===peer && previous.peerId===peerId);
      if(previous.state==='consumed') return;
      if(previous.state==='pending') {
        ensure(previous.packet===packet);
        return;
      }
      ensure(previous.state==='dismissed');
    }
    const {id,kind,offer}=envelope(local,packet,peer);
    ensure(previous?previous.id===id && previous.kind===kind:!this.known(root,id));
    const transfer=this.relay.entry(id);
    if(kind==='offer') {
      ensure(!transfer || transfer.root===root && transfer.phase==='installing' && transfer.offer===digest && transfer.peer===peer);
    } else {
      const sent=this.sent(root,id);
      ensure(transfer?.root===root && transfer.peer===peer && transfer.offer===offer &&
        (transfer.phase==='outbound' || kind==='return' && transfer.phase==='restoring' && transfer.receipt===digest));
      if(sent) ensure(sent.peerId===peerId && sent.peer===peer && sent.local===local.code && sent.digest===offer);
    }
    const size=this.db.prepare(`SELECT count(*) AS n,coalesce(sum(length(cast(packet AS BLOB))),0) AS bytes
      FROM relay_transfer_in_v1 WHERE root=? AND state='pending'`).get(root);
    ensure(size.n<4 && size.bytes+Buffer.byteLength(packet)<=limit);
    const inserted=this.db.prepare(`INSERT INTO relay_transfer_in_v1(root,id,kind,local,peerId,peer,digest,at,state,packet)
      VALUES (?,?,?,?,?,?,?,?,'pending',?) ON CONFLICT(root,id) DO UPDATE SET
      state='pending',packet=excluded.packet,at=excluded.at WHERE state='dismissed' AND digest=excluded.digest
      AND local=excluded.local AND peer=excluded.peer AND peerId=excluded.peerId`)
      .run(root,id,kind,local.code,peerId,peer,digest,this.now(),packet);
    ensure(inserted.changes===1);
  }
  getPacket({project,id}) {
    const {root,local}=this.scope(project);
    ensure(validId(id));
    const row=this.known(root,id,true);
    ensure(row?.local===local.code && row.state==='pending' && row.packet && hash(row.packet)===row.digest);
    const payload=envelope(local,row.packet,row.peer);
    ensure(payload.id===id && payload.kind===row.kind);
    return row.packet;
  }
  consume({project,id}) {
    const {root,local}=this.scope(project);
    ensure(validId(id));
    const row=this.known(root,id);
    if(!row || row.state==='consumed') return;
    const transfer=this.relay.entry(id);
    ensure(row.local===local.code && transfer?.root===root);
    ensure(row.kind==='offer'?['active','declined','returned','archived'].includes(transfer.phase):
      transfer.phase===(row.kind==='return'?'restored':'rejected'));
    this.db.prepare("UPDATE relay_transfer_in_v1 SET packet=NULL,state='consumed' WHERE root=? AND id=?").run(root,id);
  }
  dismiss({project,id}) {
    const {root,local}=this.scope(project);
    ensure(validId(id));
    const row=this.known(root,id),transfer=this.relay.entry(id);
    ensure(row?.local===local.code && row.state==='pending');
    if(this.relay.busy || ['installing','restoring'].includes(transfer?.phase))
      throw new Error('正在交接或需要原包恢复，暂不能从收件箱移除。');
    if(this.relay.draft?.data?.id===id) this.relay.draft=null;
    this.db.prepare("UPDATE relay_transfer_in_v1 SET packet=NULL,state='dismissed' WHERE root=? AND id=?").run(root,id);
  }
  async start({project,peerId,pin,operation}) {
    if(this.current()) throw new Error('请先断开当前交接连接。');
    if(!peerIdValid(peerId) || (operation==='connect'?typeof pin!=='string':pin!==undefined)) throw new Error(pairingError);
    const {root,local}=this.scope(project);
    const session={root,local,peerId};
    const current=()=>{
      if(this.session!==session || this.relay.engine.closing) return false;
      try {
        const scope=this.scope(root);
        return scope.root===root && scope.local.code===local.code && scope.local.directory===local.directory;
      } catch {return false;}
    };
    const wire=session.wire=new RelayWire({peerId,network:this.network,local,now:this.now,current,
      onPacket:(packet,peer)=>{ensure(wire.active());this.receive(session,packet,peer);}});
    this.session=session;
    try {
      await wire.start(pin);
      if(!wire.active()) throw new Error(pairingError);
      return this.status({project});
    } catch(error) {
      wire.close();
      if(this.session===session) this.session=null;
      if(error?.code==='WINDOWS_PEER_REQUIRED') throw error;
      throw new Error(pairingError);
    }
  }
  track(job) {
    this.jobs.add(job);
    return job.finally(()=>this.jobs.delete(job));
  }
  async control(input={}) {
    const {project,operation}=input;
    const allowed={listen:['peerId'],connect:['peerId','pin'],disconnect:[],resend:['id'],dismiss:['id']};
    if(!Object.hasOwn(allowed,operation) || Object.keys(input).some(key=>!['project','operation',...allowed[operation]].includes(key)))
      throw new Error('请选择允许的交接操作。');
    if(operation==='listen' || operation==='connect') return this.track(this.start(input));
    if(operation==='resend') return this.send(input);
    if(operation==='disconnect') {
      const session=this.current();
      ensure(!session || session.root===this.relay.root(project));
      await this.close();
    } else this.dismiss(input);
    return this.status({project});
  }
  async send({project,id}) {
    const session=this.current();
    if(!session || session.wire.state!=='connected') throw new Error(offline);
    if(session.sending) throw new Error('已有交接包正在发送，请勿重复点击。');
    session.sending=true;
    try {return await this.track(this.deliver(session,project,id));}
    finally {session.sending=false;}
  }
  async deliver(session,project,id) {
    const {root,local,peerId,wire}=session;
    const peer=wire.peer;
    ensure(validId(id) && root===this.relay.root(project));
    const transfer=this.relay.entry(id);
    const kind=sendable.get(transfer?.phase);
    ensure(kind && transfer.root===root && transfer.id===id && typeof transfer.packet==='string');
    const packet=transfer.packet;
    ensure(packet.length<=limit);
    const {header,body}=JSON.parse(packet);
    const digest=hash(packet);
    ensure(header?.format==='AgentDeck/1' && header.from===local.code && header.to===peer &&
      (kind==='decline' || transfer.peer===peer) && (kind!=='offer' || digest===transfer.offer));
    const {format,from,to,iv}=header;
    // Keep the multi-MiB body check linear with no quantified backtracking.
    ensure(typeof iv==='string' && /^[a-zA-Z0-9_-]{16}$/.test(iv) &&
      typeof body==='string' && body.length>=23 && !/[^a-zA-Z0-9_-]/.test(body) &&
      JSON.stringify({header:{format,from,to,iv},body})===packet);
    const prior=this.sent(root,id);
    if(prior) ensure(prior.peer===peer && prior.local===local.code && prior.peerId===peerId && prior.digest===digest);
    const received=kind!=='offer' && this.known(root,id);
    if(received) ensure(received.peer===peer && received.local===local.code && received.peerId===peerId);
    this.db.prepare(`INSERT INTO relay_transfer_out_v1(root,id,kind,local,peerId,peer,digest,at,state)
      VALUES(?,?,?,?,?,?,?,?,'sending') ON CONFLICT(root,id) DO UPDATE SET at=excluded.at,state='sending'`)
      .run(root,id,kind,local.code,peerId,peer,digest,this.now());
    let state='failed';
    try {
      await wire.send(packet,()=>{
        const row=this.relay.entry(id);
        ensure(this.session===session && row?.root===root && row.phase===transfer.phase && row.packet===packet);
      });
      state='delivered';
    } finally {
      this.db.prepare('UPDATE relay_transfer_out_v1 SET state=?,at=? WHERE root=? AND id=? AND digest=?')
        .run(state,this.now(),root,id,digest);
    }
    return this.status({project});
  }
  async close() {
    const session=this.session;
    this.session=null;
    session?.wire.close();
    await Promise.allSettled([...this.jobs]);
  }
}

module.exports={RelayTransfer};
