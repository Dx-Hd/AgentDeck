'use strict';

const {randomBytes,randomUUID}=require('node:crypto');
const {realpathSync,statSync}=require('node:fs');
const {isAbsolute}=require('node:path');
const {projectTeamKey}=require('./project-team.cjs');
const {projectThreads}=require('./project-threads.cjs');
const {sign,stale,permissionsFor,actionBody,reference,revision,latestTasks,captureApprovals,
  localTasks,taskEntry,targetEntry,DeviceLedger}=require('./device-actions.cjs');
const {prepareTarget,verifyTarget,acceptTask}=require('./device-routing.cjs');
const {decisionActions}=require('./device-decisions.cjs');

const sessionError='设备会话已关闭、项目已更换或授权已失效。';
const localOnly='请先选择已登记的本机项目文件夹。';
const maxPending=120000;

function networkFor(value) {
  if(value===undefined) return;
  if(!value || typeof value!=='object' || Array.isArray(value) || Object.keys(value).length!==1 ||
      !Object.hasOwn(value,'peerId') || typeof value.peerId!=='string' ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(value.peerId)) throw new Error('请选择有效的对端设备。');
  return {peerId:value.peerId};
}

function localProject(store,input,{statusOnly=false}={}) {
  if(typeof input!=='string' || !isAbsolute(input) || input.includes('\0') || /^[/\\]{2}/.test(input)) throw new Error(localOnly);
  const key=projectTeamKey(input);
  if(!statusOnly) store.assertProjectAvailable(input);
  else if(store.isProjectRemoved(input)) throw new Error(localOnly);
  if(!key || !store.selectedProjects.some(item=>projectTeamKey(item)===key) &&
      projectTeamKey(store.settings.get('project'))!==key &&
      projectThreads(store,input).next().done) throw new Error(localOnly);
  try {
    const project=realpathSync(input);
    const info=statSync(project,{bigint:true});
    if(!info.isDirectory() || projectTeamKey(project)!==key) throw new Error(localOnly);
    return {project,projectKey:key,identity:[info.dev,info.ino,info.birthtimeNs].join('-')};
  } catch {throw new Error(localOnly);}
}

class DeviceHub {
  constructor(engine,{now=Date.now,mobileTrial=false,iphoneSharing=false,dualPhoneSharing=false,createBridge=options=>new (require('./device-bridge.cjs').DeviceBridge)(options)}={}) {
    this.engine=engine;
    this.now=now;
    this.createBridge=createBridge;
    this.ledger=new DeviceLedger(engine.store.db,now);
    this.jobs=new Set();
    this.mobileTrial=mobileTrial===true;
    this.iphoneSharing=!this.mobileTrial && iphoneSharing===true;
    this.dualPhoneSharing=!this.mobileTrial && dualPhoneSharing===true;
    this.sessions=new Map();
    this.generation=0;
  }
  // All channels belong to one project. Each peer has its own listener,
  // credentials, approval snapshot and grants. The relay lock sees that project.
  get session() {
    return this.sessions.values().next().value || null;
  }
  countDevices() {
    let count=0;
    for(const session of this.sessions.values()) count+=session.bridge.devices().length;
    return count;
  }
  arm(session,expiresAt) {
    clearTimeout(session.timer);
    session.expiresAt=expiresAt;
    session.timer=setTimeout(()=>{void this.end(session);},Math.max(0,expiresAt-this.now()));
    session.timer.unref();
  }
  track(job) {
    this.jobs.add(job);
    return job.finally(()=>this.jobs.delete(job));
  }
  current(session) {
    if(!session || this.sessions.get(session.id)!==session || this.engine.closing || session.controller.signal.aborted ||
        session.expiresAt<=this.now() || !session.opening && session.bridge.online?.()===false) return false;
    try {return localProject(this.engine.store,session.project).identity===session.identity;}
    catch {return false;}
  }
  check(session,deviceId) {
    if(!this.current(session) || session.opening || !session.bridge.valid(deviceId)) throw new Error(sessionError);
  }
  finishRequest(session,item,state,task) {
    if(!session.requests.delete(item.id)) return;
    session.sequence.set(item.deviceId,(session.sequence.get(item.deviceId) || 0)+1);
    this.ledger.finish(item.id,state,task);
  }
  prune(session) {
    for(const item of session.requests.values()) {
      if(!session.bridge.valid(item.deviceId) || this.now()-item.createdAt>=maxPending)
        this.finishRequest(session,item,'rejected');
    }
  }
  status({project,sessionId}={}) {
    for(const existing of this.sessions.values()) if(!this.current(existing)) void this.end(existing);
    const session=this.sessions.get(sessionId) || this.session;
    const {projectKey}=localProject(this.engine.store,project,{statusOnly:true});
    const features=this.mobileTrial?{mobileTrial:true}:this.iphoneSharing?{iphoneSharing:true}:{};
    if(this.dualPhoneSharing) features.dualPhoneSharing=true;
    if(!this.session || session.projectKey!==projectKey || session.opening) return {
      ...features,enabled:false,occupied:Boolean(this.session),devices:[],activity:this.ledger.activity(projectKey),requests:[],tasks:[],
    };
    for(const existing of this.sessions.values()) this.prune(existing);
    if(session.iphoneOnly) features.iphoneOnly=true;
    if(session.phoneOS) features.phoneOS=session.phoneOS;
    if(this.mobileTrial || session.phoneOS) features.channels=[...this.sessions.values()].filter(item=>!item.opening && item.projectKey===projectKey)
      .map(item=>({id:item.id,peerId:item.network?.peerId,expiresAt:item.expiresAt,paired:item.bridge.devices().length,
        pending:item.requests.size,...(item.phoneOS?{phoneOS:item.phoneOS}:{})}));
    return {...features,enabled:true,occupied:false,url:session.url,sessionId:session.id,expiresAt:session.expiresAt,network:session.network,
      permissions:{...session.permissions},devices:session.bridge.devices().map(({id,expiresAt,family,pairedAt,lastSeen,renewUntil})=>
        ({id,expiresAt:Math.min(expiresAt,session.expiresAt),...(this.mobileTrial || session.iphoneOnly || session.phoneOS?{family,pairedAt,lastSeen,renewUntil}:{})})),
      activity:this.ledger.activity(projectKey),requests:[...session.requests.values()].map(row=>({...row})),
      tasks:localTasks(this.engine,session),target:targetEntry(this.engine,session)};
  }
  async enable(scope,input,additional=false) {
    const phoneOS=input.phoneOS;
    if(phoneOS!==undefined && (!this.dualPhoneSharing || !['ios','android'].includes(phoneOS)))
      throw new Error('请选择支持的双手机通道。');
    if(this.session && !((this.mobileTrial || this.session.phoneOS && phoneOS) && additional && scope.projectKey===this.session.projectKey &&
       scope.identity===this.session.identity) || this.engine.closing) throw new Error('已有设备会话或工作台正在关闭。');
    const network=networkFor(input.network);
    const iphoneOnly=phoneOS?phoneOS==='ios':this.iphoneSharing && !additional && Boolean(network) && input.permissions?.details===true;
    const permissions=permissionsFor(input.permissions,this.mobileTrial || iphoneOnly || !!phoneOS);
    if(phoneOS) {
      if(!network || this.sessions.size>=2 || [...this.sessions.values()].some(item=>item.phoneOS===phoneOS))
        throw new Error('双手机共享仅限一台 iPhone 和一台 Android，请选择不同系统的 Tailscale 设备。');
      if(Object.entries(permissions).some(([key,enabled])=>enabled && !['details','approve','decision'].includes(key)))
        throw new Error('双手机仅能额外授权任务详情、人工验收和待决事项。');
    }
    if(this.sessions.size>=4 || this.countDevices()>=4) throw new Error('已达到 4 台设备上限，请先撤销授权。');
    if([...this.sessions.values()].some(item=>item.network?.peerId===network?.peerId)) throw new Error('此设备通道已开启。');
    const session={...scope,permissions,network,iphoneOnly,phoneOS,now:this.now,id:randomUUID(),key:randomBytes(32),controller:new AbortController(),
      sequence:new Map(),requests:new Map(),opening:true,expiresAt:this.now()+900000};
    session.approvals=captureApprovals(this.engine,session);
    session.bridge=this.createBridge({network,now:this.now,mobileTrial:this.mobileTrial || iphoneOnly || !!phoneOS,iphoneOnly,androidOnly:phoneOS==='android',
      canPair:()=>this.current(session) && (phoneOS?session.bridge.devices().length===0:this.countDevices()<(iphoneOnly?1:4)),
      onState:device=>this.read(session,device),
      onAction:(device,body)=>this.track(this.act(session,device,body))});
    this.sessions.set(session.id,session);
    try {
      if(permissions.route) {
        session.target=await prepareTarget(this.engine,session.project,session.controller.signal).catch(()=>null);
      }
      if(!this.current(session)) throw new Error(sessionError);
      const {url,expiresAt,code,codeExpiresAt,network:opened}=await session.bridge.open();
      session.network=networkFor(opened);
      if(session.network?.peerId!==network?.peerId) throw new Error(sessionError);
      if(!this.current(session) || !Number.isFinite(expiresAt) || expiresAt<=this.now()) throw new Error(sessionError);
      session.opening=false;
      session.url=url;
      this.arm(session,Math.min(expiresAt,this.now()+900000));
      return {...this.status({...scope,sessionId:session.id}),code,codeExpiresAt};
    } catch(error) {
      await this.end(session);
      throw error;
    }
  }
  control(input={}) {
    return this.track(this.change(input));
  }
  async change(input) {
    const issued=this.generation;
    const scope=localProject(this.engine.store,input.project);
    for(const existing of this.sessions.values()) if(!this.current(existing)) await this.end(existing);
    if(issued!==this.generation) throw new Error(sessionError);
    if(input.operation==='enable') return this.enable(scope,input);
    const session=this.sessions.get(input.sessionId);
    if(!this.current(session) || session.opening || scope.projectKey!==session.projectKey ||
        scope.identity!==session.identity) throw new Error(sessionError);
    const selected={...scope,sessionId:session.id};
    if(input.operation==='pair') return {...this.status(selected),...session.bridge.issue()};
    if((this.mobileTrial || session.phoneOS) && input.operation==='addPeer') return this.enable(scope,input,true);
    if(input.operation==='stop') await this.end();
    else if((this.mobileTrial || session.phoneOS) && input.operation==='stopPeer') await this.end(session);
    else if((this.mobileTrial || session.iphoneOnly || session.phoneOS) && input.operation==='renew') await this.renew(session,input);
    else if(input.operation==='revoke') {
      this.check(session,input.deviceId);
      session.bridge.revoke(input.deviceId);
      this.prune(session);
    } else if(['accept','decline'].includes(input.operation)) await this.decide(session,input);
    else throw new Error('请选择允许的设备操作。');
    return this.status(selected);
  }
  async renew(session,input) {
    const {deviceId,expiresAt}=input;
    if(input.confirmed!==true || !Number.isSafeInteger(expiresAt) || Object.keys(input).some(key=>
        !['project','sessionId','operation','deviceId','expiresAt','confirmed'].includes(key)))
      throw new Error('请在本机核对授权范围并确认续期。');
    this.check(session,deviceId);
    if(session.network && await session.bridge.verifyNetwork?.()!==true) throw new Error(sessionError);
    this.check(session,deviceId);
    const device=session.bridge.devices().find(row=>row.id===deviceId);
    if(!device?.renewUntil || device.expiresAt!==expiresAt) throw new Error('设备授权已变化，请重新核对。');
    const id=sign(session,['renew',deviceId,expiresAt]);
    const ref=sign(session,['project',session.projectKey]).slice(0,16);
    this.ledger.claim(session,deviceId,{action:'renew',id,ref,version:String(expiresAt)});
    try {
      const renewed=session.bridge.renew(deviceId,expiresAt);
      this.arm(session,renewed.sessionExpiresAt);
      this.ledger.finish(id,'applied');
    } catch(error) {
      session.bridge.revoke(deviceId);
      this.prune(session);
      this.ledger.finish(id,'rejected');
      throw error;
    }
  }
  async read(session,device) {
    this.check(session,device.id);
    this.prune(session);
    return {projectRef:sign(session,['project',session.projectKey]).slice(0,16),deviceId:device.id,
      permissions:{...session.permissions},expiresAt:Math.min(device.expiresAt,session.expiresAt),
      tasks:latestTasks(this.engine,session).map(({thread,run})=>taskEntry(this.engine,session,device.id,thread,run)),
      target:targetEntry(this.engine,session,device.id)};
  }
  async act(session,device,input) {
    const deviceId=device.id;
    this.check(session,deviceId);
    this.prune(session);
    const body=actionBody(input);
    if(!Object.hasOwn(session.permissions,body.action) || session.permissions[body.action]!==true) throw new Error(stale);
    const prior=this.ledger.lookup(session,deviceId,body);
    if(prior) return prior;
    if(body.action==='route') return this.route(session,deviceId,body);
    const match=latestTasks(this.engine,session).find(({thread,run})=>reference(session,thread,run)===body.ref);
    if(!match) throw new Error(stale);
    const {thread,run}=match;
    const entry=taskEntry(this.engine,session,deviceId,thread,run);
    const offered=entry.actions.find(item=>item.id===body.id && item.action===body.action);
    if(!offered || body.version!==entry.version) throw new Error(stale);
    const guard=()=>{
      this.check(session,deviceId);
      if(this.engine.store.threads.get(thread.id)!==thread || thread.runs.at(-1)!==run ||
          projectTeamKey(thread.project)!==session.projectKey || revision(session,thread,run)!==body.version) throw new Error(stale);
    };
    const ids={threadId:thread.id,runId:run.id};
    const item=offered.item?run.acceptance.items[offered.item-1]:null;
    this.ledger.claim(session,deviceId,body,{...ids,itemId:item?.id});
    try {
      guard();
      if(body.action==='pause' || run.goal && ['resume','cancel'].includes(body.action)) {
        await this.engine.changeGoal({...ids,action:body.action,version:run.goal.version},guard);
      } else if(body.action==='cancel') {
        await this.engine.cancel(ids);
      } else if(body.action==='resume') {
        const step=run.steps[0];
        await this.engine.retry({...ids,stepId:step.id,expectedAttempt:step.attempt});
      } else if(body.action==='rework') {
        const target=decisionActions(this.engine,session,thread,run).find(choice=>choice.item?.id===item.id);
        if(!target || item.kind!=='reply') throw new Error(stale);
        await this.engine.remediateDelivery({...ids,stepId:target.stepId,itemId:item.id,
          expectedCheckAt:run.deliveryChecks.at(-1).checkedAt},guard);
      } else if(body.action==='reply' || body.action==='decision') {
        const previous=run.deviceReplies;
        const reply={deviceId,at:this.now(),text:body.text};
        if(body.action==='decision') Object.assign(reply,{kind:'decision',finishedAt:run.finishedAt});
        run.deviceReplies=[...(previous || []),reply];
        try {this.engine.save(thread);} catch(error) {run.deviceReplies=previous;throw error;}
      } else if(body.action==='approve') {
        if(item.kind!=='manual') throw new Error(stale);
        await this.engine.recheckDelivery({...ids,expectedCheckAt:run.deliveryChecks.at(-1).checkedAt,
          manual:{itemId:item.id,state:'passed',note:'设备 '+deviceId+' 确认 · '+body.text}},guard);
      } else throw new Error(stale);
      this.ledger.finish(body.id,'applied');
      return {state:'applied',duplicate:false};
    } catch(error) {
      this.ledger.finish(body.id,'rejected');
      throw error;
    }
  }
  async route(session,deviceId,body) {
    const verify=()=>{
      this.check(session,deviceId);
      const target=targetEntry(this.engine,session,deviceId);
      if(!target || target.id!==body.ref || target.version!==body.version || target.actionId!==body.id) throw new Error(stale);
    };
    verify();
    this.ledger.claim(session,deviceId,body);
    try {
      await verifyTarget(this.engine,session.project,session.target,session.controller.signal);
      verify();
      session.requests.set(body.id,{id:body.id,deviceId,version:body.version,baseline:session.target.baseline.slice(0,16),
        text:body.text,createdAt:this.now()});
      return {state:'pending',duplicate:false};
    } catch(error) {
      this.ledger.finish(body.id,'rejected');
      session.sequence.set(deviceId,(session.sequence.get(deviceId) || 0)+1);
      throw error;
    }
  }
  async decide(session,input) {
    this.prune(session);
    const item=session.requests.get(input.id);
    if(!item || item.version!==input.version) throw new Error(stale);
    if(input.operation==='accept' && session.network && await session.bridge.verifyNetwork?.()!==true)
      throw new Error(sessionError);
    const guard=()=>{
      this.check(session,item.deviceId);
      if(!session.permissions.route || session.requests.get(item.id)!==item || this.now()-item.createdAt>=maxPending ||
          targetEntry(this.engine,session,item.deviceId).version!==item.version) throw new Error(stale);
    };
    guard();
    const id=sign(session,['decision',item.id]);
    const action=input.operation;
    this.ledger.claim(session,item.deviceId,{id,action,ref:targetEntry(this.engine,session).id,version:item.version});
    try {
      const task=action==='accept'?await acceptTask(this.engine,session.project,session.target,item,guard,session.controller.signal):undefined;
      this.finishRequest(session,item,action==='accept'?'applied':'rejected',task);
      this.ledger.finish(id,'applied',task);
    } catch(error) {
      this.finishRequest(session,item,'rejected');
      this.ledger.finish(id,'rejected');
      throw error;
    }
  }
  async end(session) {
    if(!session) {
      this.generation++;
      return Promise.all([...this.sessions.values()].map(item=>this.end(item)));
    }
    if(this.sessions.get(session.id)!==session) return;
    this.sessions.delete(session.id);
    clearTimeout(session.timer);
    session.controller.abort();
    try {
      for(const item of session.requests.values()) this.finishRequest(session,item,'rejected');
    } finally {
      session.key.fill(0);
      await session.bridge.close();
    }
  }
  removeProject(project) {
    if(this.session?.projectKey===projectTeamKey(project)) return this.end();
  }
  async close() {
    await this.end();
    await Promise.allSettled([...this.jobs]);
  }
}

module.exports={DeviceHub};
