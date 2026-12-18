'use strict';

const {hash,receiveCode}=require('./relay-envelope.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {directoryId}=require('./relay-lock.cjs');

const disabled='原任务交接仍在隔离验收，日常工作台暂未开放。';
const unavailable='直传授权或目标电脑已变化，请重新连接并预览。';
const transportOps=new Set(['listen','connect','disconnect','resend','dismiss']);
const finalOps=new Set(['confirm','decline']);
const recoveryOps=new Set(['inspect','inspectInbox','export','confirm','confirmStop','prepareReturn','decline','recover','cancelPreview']);
const declineDelivered='来源电脑已保存拒收回执，仍须在来源电脑核对并确认恢复。';

function refusalNotice(review) {
  const detail=review==='changed'?'冻结后工作区、暂存区或 Git 基线已变化。':
    review==='matched'?'本次核对与冻结快照一致。':'未能完整核实冻结时的工作区和暂存区。';
  return '对端已拒收，本机已解除冻结，未写入文件。'+detail+'请核对本机改动后再继续。';
}

class RelayWorkbench {
  constructor(relay,transport,{trial=false,projectMode=false}={}) {
    this.relay=relay;
    this.transport=transport;
    this.enabled=trial===true;
    this.projectMode=!this.enabled && projectMode===true;
    this.opened=null;
    this.review=null;
    this.viewer=0;
    this.expiry=null;
    this.job=null;
    this.generation=0;
  }
  // The standard workspace starts with only inspection and recovery.
  // Opening one project neither starts a listener nor approves a packet.
  allowed(project) {
    if(this.enabled) return true;
    if(!this.projectMode || !this.opened || this.relay.engine.closing ||
        this.opened.key!==projectTeamKey(project)) return false;
    try {
      const root=this.relay.root(project);
      return root===this.opened.root && directoryId(root)===this.opened.directory;
    } catch {return false;}
  }
  assertAccess(project) {
    if(!this.allowed(project))
      throw new Error(this.projectMode?'请在设备协作中重新开启原项目交接，核对当前项目和本机目录。':disabled);
    return this.opened;
  }
  releasePreview(token) {
    if(!this.review || this.review.token!==token) return;
    clearTimeout(this.expiry);
    this.expiry=null;
    this.review=null;
    if(this.relay.draft?.token===token) this.relay.draft=null;
  }
  resetPreview() {
    // A document reload can also occur while Git is still being read.
    this.viewer++;
    this.releasePreview(this.review?.token);
  }
  expirePreview() {
    const review=this.review;
    if(review && (review.expires<=Date.now() || this.relay.draft?.token!==review.token))
      this.releasePreview(review.token);
  }
  rememberPreview(review) {
    this.releasePreview(this.review?.token);
    this.review=review;
    const check=()=>{
      if(this.review!==review) return;
      const remaining=review.expires-Date.now();
      if(remaining<=0) return this.releasePreview(review.token);
      this.expiry=setTimeout(check,remaining);
      this.expiry.unref?.();
    };
    check();
  }
  // Never strand an existing transfer when the entry has been switched off.
  recovery(project,includeReceipts=true) {
    if(typeof project!=='string' || !project) return false;
    const row=this.relay.live(project);
    const pending=this.relay.db.prepare("SELECT 1 FROM relay_transfer_in_v1 WHERE root=? AND state='pending' LIMIT 1").get(project);
    if(pending && !this.relay.db.prepare('SELECT 1 FROM relay_identity WHERE root=?').get(projectTeamKey(project)))
      throw new Error('收件身份缺失，请保留本机资料并核对原始备份。');
    return Boolean(row || pending || [...this.relay.store.relayLock.unsettled.values()].some(root=>projectTeamKey(root)===projectTeamKey(project)) ||
      includeReceipts && this.relay.db.prepare("SELECT 1 FROM task_relay WHERE root=? AND phase='declined' LIMIT 1").get(project));
  }
  check({project,operation}) {
    if(this.projectMode && (operation==='openProject' || operation==='closeProject')) return;
    if(!this.allowed(project) && operation!=='checkProject' && !(recoveryOps.has(operation) && this.recovery(project)))
      this.assertAccess(project);
  }
  // TaskRelay pins the transfer that still controls this workspace. A later
  // refusal has its own receipt, even for an identical task and run ID.
  latestDecline(state,link) {
    const pinned=state.transfer?.id;
    const row=state.history.find(item=>item.id!==pinned);
    if(row?.phase!=='declined' || !row.canExport) return;
    if(pinned && this.relay.db.prepare('SELECT id FROM task_relay WHERE id IN (?,?) ORDER BY rowid DESC LIMIT 1')
      .get(pinned,row.id)?.id!==row.id) return;
    const sent=link.outbox.some(item=>item.id===row.id && item.kind==='decline' && item.state==='delivered');
    return {id:row.id,delivery:sent?'delivered':'unconfirmed'};
  }
  status({project,linkOnly=false,historyLimit}) {
    this.expirePreview();
    const allowed=this.allowed(project);
    if(!allowed && !this.recovery(project)) return {disabled:true};
    if(allowed && linkOnly) return {link:this.transport.status({project})};
    const state=this.relay.status({project,historyLimit});
    const link=this.transport.status({project});
    const receipt=this.latestDecline(state,link);
    if(receipt) state.declineReceipt=receipt;
    if(!allowed) {
      const {code,...saved}=state;
      return {...saved,recoveryOnly:true,tasks:[],savedInbox:link.inbox};
    }
    return {...state,link};
  }
  control(input,packet) {
    this.check(input);
    if(this.job) throw new Error('交接操作进行中，请勿重复点击。');
    this.expirePreview();
    const issued=this.generation;
    const job=this.execute(input,packet,issued);
    this.job=job;
    return job.finally(()=>{
      if(this.job!==job) return;
      this.job=null;
      // A failed peer or inbox check can stop confirmation before TaskRelay
      // consumes its packet. Never drop a newer preview on a stale response.
      if(finalOps.has(input.operation) && this.review &&
          projectTeamKey(input.project)===projectTeamKey(this.review.root)) this.releasePreview(input.token);
      this.expirePreview();
      if(!this.review) this.relay.draft=null;
    });
  }
  async execute(input,packet,issued) {
    const {project,operation}=input;
    const viewer=this.viewer;
    const relay=this.relay;
    const root=relay.root(project);
    if(operation==='openProject' || operation==='closeProject') {
      if(!this.projectMode || relay.engine.closing || packet!==undefined ||
          Object.keys(input).some(key=>!['project','operation','confirmed'].includes(key))) throw new Error(unavailable);
      if(operation==='closeProject') {
        if(!this.opened || this.opened.key!==projectTeamKey(root)) throw new Error(unavailable);
        await this.close();
        return this.status({project});
      }
      if(input.confirmed!==true || this.review || this.transport.current() || relay.busy || relay.occupied(root))
        throw new Error('请确认当前项目，并先结束浏览器共享、已有连接或交接预览。');
      if(this.opened && this.opened.key!==projectTeamKey(root)) throw new Error(unavailable);
      if(this.allowed(project)) return this.status({project});
      this.opened=Object.freeze({key:projectTeamKey(root),root,directory:directoryId(root)});
      try {
        this.assertAccess(project);
        return this.status({project});
      } catch(error) {this.opened=null;throw error;}
    }
    const opened=this.allowed(project);
    const current=()=>issued===this.generation && !relay.engine.closing &&
      projectTeamKey(relay.engine.project)===projectTeamKey(root) && (!opened || this.allowed(project));
    if(!current()) throw new Error(unavailable);
    if(operation==='checkProject') {
      if(packet!==undefined || Object.keys(input).some(key=>!['operation','project'].includes(key)) ||
          this.review || this.transport.current() || this.recovery(project,false)) throw new Error('请先核对已有交接或关闭连接。');
      const projectCheck=await relay.checkProject(root);
      if(!current() || this.transport.current() || this.recovery(project,false)) throw new Error(unavailable);
      return {projectCheck};
    }
    if(transportOps.has(operation)) {
      if(relay.occupied(root) && operation!=='disconnect') throw new Error('请先结束浏览器共享或进行中的项目操作。');
      if(operation==='dismiss' && input.confirmed!==true) throw new Error('请确认移除收件箱中的加密副本。');
      await this.transport.control(operation==='dismiss'?{project,operation,id:input.id}:input);
      if(!current()) {await this.transport.close();throw new Error(unavailable);}
      const result=this.status(input);
      if(operation==='resend' && result.declineReceipt?.delivery==='delivered' && result.declineReceipt.id===input.id)
        result.notice=declineDelivered;
      return result;
    }
    if(operation==='cancelPreview') {
      if(this.review?.root===root) this.releasePreview(input.token);
      return this.status(input);
    }
    const link=()=>opened?this.transport.status({project}).session:null;
    const matches=(binding,session)=>session?.state==='connected' && session.peerId===binding.peerId &&
      session.code===binding.code && session.expiresAt===binding.expiresAt && session.expiresAt>Date.now();
    const session=link();
    let request=input,inbox;
    if(operation==='inspectInbox') {
      packet=this.transport.getPacket({project,id:input.id});
      inbox={id:input.id,hash:hash(packet)};
      request={project,operation:'inspect'};
    }
    if(!opened && request.operation==='inspect') request={project,operation:'inspect',declineOnly:true};
    if(operation==='prepare' && input.direct===true) {
      if(session?.state!=='connected' || session.peerId!==input.peerId || session.code!==input.code) throw new Error(unavailable);
      request={...input,code:session.code};
    }
    const previous=this.review;
    const final=finalOps.has(operation);
    if(final) {
      if(!previous || previous.token!==input.token || previous.root!==root || previous.expires<=Date.now())
        throw new Error('交接状态已变化，请重新预览。');
      if(previous.declineOnly && operation!=='decline') throw new Error(disabled);
      if(previous.send && previous.kind!=='receive' && !matches(previous.send,session)) throw new Error(unavailable);
      if(previous.inbox && hash(this.transport.getPacket({project,id:previous.inbox.id}))!==previous.inbox.hash)
        throw new Error('收件内容已更新，请重新查收。');
    }
    const assertActive=()=>{
      if(!current()) throw new Error(unavailable);
      if(final && previous.expires<=Date.now()) throw new Error('确认已过期，请重新预览。');
      if(final && previous.send && previous.kind!=='receive' && !matches(previous.send,link())) throw new Error(unavailable);
    };
    const result=await relay.control(request,packet,assertActive);
    if(result.preview) {
      if(!current() || this.viewer!==viewer) {relay.draft=null;throw new Error(unavailable);}
      const draft=relay.draft;
      if(!draft || draft.token!==result.preview.token || draft.expires<=Date.now()) throw new Error('预览已过期，请重新核对。');
      if(!opened && draft.kind==='receive' &&
          (relay.live(root)?.phase!=='installing' || relay.live(root)?.id!==draft.data.id)) {
        // No new transfer when gated. A pending ciphertext can only be
        // rejected, even if selected a second time through the file dialog.
        try {
          const id=draft.data.id;
          if(!draft.declineOnly || this.transport.getPacket({project,id})!==draft.packet) throw new Error(disabled);
          inbox={id,hash:hash(draft.packet)};
        } catch {
          relay.draft=null;
          throw new Error('仅能拒收本机已保存的原交接包。'+disabled);
        }
      }
      const {header}=JSON.parse(draft.packet);
      const destination=draft.kind==='receive'?header.from:header.to;
      const canSend=draft.kind==='offer'?input.direct===true:draft.kind==='return' || draft.kind==='receive' && !!inbox;
      const send=canSend && session?.state==='connected' && session.code===receiveCode(destination)?
        {peerId:session.peerId,code:session.code,expiresAt:session.expiresAt}:null;
      if(draft.kind==='offer' && input.direct===true && (!send || !matches(send,link()))) throw new Error(unavailable);
      this.rememberPreview({root,token:draft.token,expires:draft.expires,id:draft.data.id,kind:draft.kind,inbox,send,
        declineOnly:draft.declineOnly,declined:result.preview.declined});
      return {preview:{...result.preview,expiresAt:draft.expires,...(send?{sendTo:send.peerId}:{})}};
    }
    let notice=operation==='confirmStop'?result.notice:'';
    if(final) {
      // Ownership was committed before any network activity. A failed ACK must never undo it.
      if(['receive','restore'].includes(previous.kind)) {
        try {this.transport.consume({project,id:previous.id});}
        catch {notice='本机操作已生效，收件状态待核对。';}
      }
      if(previous.declined) notice=refusalNotice(relay.entry(previous.id)?.refusalReview)+notice;
      else if(previous.kind==='restore')
        notice='交接编号 '+previous.id.slice(0,8)+' 已完成交还，已恢复本机执行权。请在本机重新核验交还文件。'+notice;
      const declining=operation==='decline';
      if(declining && !previous.send) notice='本机已拒收，未接管或写入文件。请保存加密回执并交给来源电脑。'+notice;
      if(previous.send && (previous.kind!=='receive' || declining)) {
        try {
          if(!current() || !matches(previous.send,link())) throw new Error(unavailable);
          await this.transport.send({project,id:previous.id});
          notice=(declining?declineDelivered:'对端已保存密文，仍须在对端核对并确认。')+notice;
        } catch {
          notice=(declining?'本机已拒收，回执尚未确认送达。请重新连接来源电脑后重发，或手动交付本次拒收回执。':
            '本机交接状态已保存，尚未确认送达。请重新连接后重发，或保存同一份加密包。')+notice;
        }
      }
    }
    return {...this.status(input),...(notice?{notice}:{})};
  }
  close() {
    this.generation++;
    this.opened=null;
    this.resetPreview();
    this.relay.draft=null;
    return this.transport.close();
  }
}
module.exports={RelayWorkbench};
