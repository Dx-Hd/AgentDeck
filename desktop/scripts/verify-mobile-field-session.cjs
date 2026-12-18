'use strict';

const {channel}=require('node:diagnostics_channel');
const {createHash,randomInt,randomUUID}=require('node:crypto');
const {readFileSync,readdirSync,lstatSync}=require('node:fs');
const path=require('node:path');
const {DeviceHub}=require('../core/device-hub.cjs');
const {DeviceBridge,observeDeviceRequest}=require('../core/device-bridge.cjs');
const {listDevicePeers}=require('../core/device-network.cjs');
const {browserFamily}=require('../core/device-mobile.cjs');
const {workbenchFeatures}=require('../core/workbench-features.cjs');
const {createFixture,requireFact}=require('./verify-mobile-field-fixture.cjs');
const {ReadWitness}=require('./verify-mobile-field-witness.cjs');

const requests=channel('http.server.request.start');
const grants={details:true,approve:true,decision:true};
const platforms={iPhone:{os:'ios',browser:'Safari'},Android:{os:'android',browser:'Chrome'}};
const digest=value=>createHash('sha256').update(value).digest('hex');
const interval=900000;
const holdLimit=17000;
const sequence=['enabled','paired','summary','renewed','renewalRead','armed','readHeld','timeout','recovered','revoked','denied'];
const clientName=agent=>/Android/i.test(agent) && /Chrome\//i.test(agent) && !/EdgA|OPR|SamsungBrowser|; wv/i.test(agent)?'Chrome':
  /iPhone/i.test(agent) && /Version\//i.test(agent) && /Safari\//i.test(agent) && !/CriOS|FxiOS|EdgiOS/i.test(agent)?'Safari':'other';

function choosePeers(requested,online) {
  requireFact(Array.isArray(requested) && requested.length>=1 && requested.length<=2,'请选择 iPhone、Android 或各一台。');
  const families=new Set(),ids=new Set();
  return requested.map(({family,name})=>{
    requireFact(Object.hasOwn(platforms,family) && !families.has(family) && typeof name==='string' &&
      name.trim() && name.length<=128 && !/[\x00-\x1f\x7f]/.test(name),'请指定唯一设备名称或节点 ID。');
    const matches=online.filter(row=>row.id===name || row.name===name);
    requireFact(matches.length===1 && matches[0].os?.toLowerCase()===platforms[family].os &&
      !ids.has(matches[0].id),'指定的 '+family+' 不在线、名称不唯一或系统不匹配。');
    ids.add(matches[0].id);
    families.add(family);
    return {family,peerId:matches[0].id};
  });
}

function sourceHash() {
  // Follow field-source-copy's flat product module layout. This includes
  // lazy report, clock, evidence and permission readers without loading
  // those modules, scanning cache directories or depending on require.cache.
  const desktop=path.resolve(__dirname,'..');
  for(const dir of ['core','scripts','ui']) requireFact(lstatSync(path.join(desktop,dir)).isDirectory());
  const core=readdirSync(path.join(desktop,'core'));
  const files=core.filter(name=>/^[a-z][a-z0-9-]*\.cjs$/.test(name)).map(name=>'core/'+name);
  requireFact(files.length>0);
  if(core.includes('device-network-client.js')) files.push('core/device-network-client.js');
  files.push('../package.json','../package-lock.json','scripts/build-device-network.mjs','main.cts','preload.cjs',
    'ui/src.jsx','ui/ProjectModelsDialog.jsx','ui/DeviceControl.jsx','ui/device-control.css','ui/device-pairing.mjs',
    ...['','-session','-fixture','-panel','-witness'].map(name=>'scripts/verify-mobile-field'+name+'.cjs'));
  return digest(JSON.stringify(files.sort().map(name=>{
    const file=path.resolve(desktop,name),info=lstatSync(file);
    requireFact(info.isFile() && info.nlink===1);
    return [name,digest(readFileSync(file))];
  })));
}

function sourceStatus(body) {
  if(body.sameSource!==true) return 'historical';
  try {return body.source===sourceHash()?'current':'historical';}
  catch {return 'unavailable';} // Keep archived evidence readable without granting a match.
}

// Read only the standard build switches. A trial profile or environment
// override on the computer running the checker must never count as standard.
function standardFlags() {
  const {mobile,iphoneSharing}=workbenchFeatures('','',{});
  return {mobile,iphoneSharing};
}

function complete(peer,body) {
  const events=new Map(peer.events.map((row,index)=>[row.event,{...row,index}]));
  const before=(a,b)=>events.get(a)?.index<events.get(b)?.index;
  if(peer.problem || peer.browser!==platforms[peer.family]?.browser || events.size!==peer.events.length ||
     !sequence.every((event,i)=>peer.observed[event]===true && (!i || before(sequence[i-1],event))) ||
     !['approval','decision'].every(event=>before('summary',event) && before(event,'renewed')) ||
     !['paired','summary','approval','decision','renewalRead','recovered'].every(event=>events.get(event)?.status===200))
    return false;
  const summary=events.get('summary');
  return summary.added===1 && summary.changed===1 && summary.reportRounds===1 &&
    events.get('approval').item===peer.item && events.get('denied').status===401 && events.get('denied').signed===true &&
    events.get('renewed').expiresAt===events.get('paired').expiresAt+interval &&
    events.get('timeout').elapsedMs>=(body.transport==='tailscale'?10000:0) &&
    peer.applied.approve===1 && peer.applied.decision===1 && peer.applied.renew===1;
}

function resultFor(body) {
  const verified=body.devices.every(peer=>complete(peer,body));
  const independent=body.devices.some(peer=>peer.events.some(row=>row.event==='otherRevokedStillReadable' &&
    row.status===200 && body.devices.some(other=>other!==peer &&
      other.events.some(event=>event.event==='revoked' && event.at<=row.at))));
  return verified && body.integrity && body.noAdditionalDispatch && body.sameSource &&
    (body.devices.length===1 || body.independent && independent)?'passed':'incomplete';
}

function checkIphone(body,status) {
  const [peer]=body.devices,rows=peer.events;
  const events=Object.fromEntries(rows.map(row=>[row.event,row]));
  const {enabled,paired,renewed,renewalRead,readHeld,timeout,recovered,denied}=events;
  const tasks=rows[3]?.event==='decision'?['decision','approval']:['approval','decision'];
  const expected=[...sequence.slice(0,3),...tasks,...sequence.slice(3)];
  const times=[body.openedAt,...rows.map(row=>row.at),body.closedAt];
  const fresh=(response,after)=>Number.isSafeInteger(response?.requestedAt) &&
    after?.at<=response.requestedAt && response.requestedAt<=response.at;
  const standard=flags=>flags?.mobile===false && flags.iphoneSharing===true;
  const expiry=paired?.expiresAt;
  // A saved trial result can still be read, but only a complete exercise
  // from this standard build can satisfy the separate iPhone protocol gate.
  const checks={
    protocol:body.protocol==='passed' && body.noAdditionalDispatch===true && body.integrity===true && peer.problem===null,
    sameSource:status==='current',
    standard:standard(body.standard) && standard(standardFlags()),
    singleSafari:body.iphoneOnly===true && body.devices.length===1 && body.independent===false &&
      peer.family==='iPhone' && peer.browser==='Safari',
    tailscale:body.transport==='tailscale',
    sequence:rows.length===expected.length && Object.keys(peer.observed).length===expected.length &&
      expected.every((name,i)=>rows[i].event===name && peer.observed[name]===true) &&
      fresh(renewalRead,renewed) && fresh(readHeld,events.armed) && fresh(recovered,timeout) && fresh(denied,events.revoked) &&
      times.every((at,i)=>Number.isSafeInteger(at) && at>0 && (!i || at>=times[i-1])),
    expires:Number.isSafeInteger(expiry) && enabled?.expiresAt===expiry && expiry<=enabled.at+interval &&
      renewed?.at<expiry && renewed.expiresAt===expiry+interval &&
      [renewalRead,readHeld,recovered].every(row=>row?.expiresAt===renewed.expiresAt) && denied?.at<renewed.expiresAt,
    http:['paired','summary','approval','decision','renewalRead','recovered'].every(name=>events[name]?.status===200) &&
      denied?.status===401 && denied.signed===true,
    timeout:Number.isSafeInteger(timeout?.elapsedMs) && timeout.elapsedMs>=10000 && timeout.elapsedMs<holdLimit &&
      timeout.elapsedMs===timeout.at-readHeld?.at,
    actions:peer.duplicates===0 && peer.actionRequests===2 && peer.applied.approve===1 &&
      peer.applied.decision===1 && peer.applied.renew===1,
  };
  return {checks,iphoneProtocol:Object.values(checks).every(Boolean)?'passed':'incomplete'};
}

function validateReceipt({body,sha256}={},{iphone=false}={}) {
  requireFact(body?.schema==='agentdeck-mobile-field-v1' && digest(JSON.stringify(body))===sha256 &&
    typeof body.id==='string' && /^[a-f0-9-]{36}$/.test(body.id) && /^[a-f0-9]{64}$/.test(body.source) &&
    JSON.stringify(body.grants)===JSON.stringify(grants) &&
    ['loopback','tailscale'].includes(body.transport) && body.physical==='unverified' &&
    Array.isArray(body.devices) && [1,2].includes(body.devices.length) &&
    (body.iphoneOnly===undefined || body.iphoneOnly===true && body.devices.length===1 && body.devices[0].family==='iPhone') &&
    new Set(body.devices.map(row=>row.family)).size===body.devices.length &&
    body.devices.every((peer,i)=>Object.hasOwn(platforms,peer.family) && peer.item===i+1 &&
      Array.isArray(peer.events) && peer.events.every(row=>Number.isSafeInteger(row.at) && row.at>=body.openedAt &&
        row.at<=body.closedAt && peer.observed[row.event]===true)) &&
    body.protocol===resultFor(body),'回执格式、摘要或结论不一致。');
  const status=sourceStatus(body);
  return {id:body.id,transport:body.transport,protocol:body.protocol,physical:body.physical,sha256,
    source:body.source,sourceStatus:status,profile:body.iphoneOnly?'iphone-only':'mobile-trial',
    devices:body.devices.map(({family,browser})=>({family,browser:browser===platforms[family].browser?browser:'unverified'})),
    ...(iphone?checkIphone(body,status):{})};
}

function started(peer,event,details={}) {
  if(peer.observed[event]) return;
  peer.observed[event]=true;
  peer.events.push({event,at:Date.now(),...details});
  peer.revision++;
}

function invited(peer,ref,item) {
  return item.action==='approve' && ref===peer.workRef && item.item===peer.item ||
    item.action==='decision' && ref===peer.decisionRef;
}

function restrict(peer,state,entry) {
  requireFact(!peer.projectRef || peer.projectRef===state.projectRef);
  entry.projectRef=state.projectRef;
  entry.offers=new Map();
  const tasks=state.tasks.map(task=>{
    const actions=task.actions.filter(item=>invited(peer,task.ref,item));
    for(const item of actions) entry.offers.set(item.id,{...item,ref:task.ref,version:task.version,
      projectRef:state.projectRef,deviceId:state.deviceId});
    return {...task,actions};
  });
  return {...state,tasks};
}

function assigned(peer,state,fixture) {
  const task=ref=>state.tasks.find(item=>item.ref===ref);
  const work=task(peer.workRef),hold=task(peer.decisionRef),goal=task(peer.reportRef);
  const report=goal?.details?.report,changes=work?.details?.changes;
  const allowed=Object.keys(state.permissions).filter(key=>state.permissions[key]).sort().join(',');
  return state.deviceId===peer.deviceId && allowed==='approve,decision,details' && !state.target &&
    work?.progress?.completed===1 && work.progress.total===1 && changes?.scope==='workspace' &&
    changes.files===2 && changes.created===1 && changes.changed===1 && changes.deleted===0 && !changes.partial &&
    work.details.checks[peer.item-1]?.kind==='manual' && hold?.risks?.includes('待决策') &&
    report?.type==='goal' && report.state==='passed' && report.round===1 &&
    report.actions===fixture.report.run.goal.actions.length && report.rounds?.[0]?.state==='passed' &&
    state.tasks.every(row=>row.actions.every(item=>invited(peer,row.ref,item)));
}

function activity(fixture,peer) {
  const {approval,decisions,engine}=fixture;
  const decision=decisions.get(peer.family);
  const read=ids=>engine.store.readArchivedThread(ids.threadId)?.runs.find(run=>run.id===ids.runId);
  const proof=read(approval)?.deliveryChecks?.at(-1)?.items?.[peer.item-1];
  const reply=read(decision)?.deviceReplies || [];
  const rows=engine.store.db.prepare('SELECT action,threadId,runId,itemId FROM device_action_v1 WHERE deviceId=? AND state=?')
    .all(peer.deviceId || '', 'applied');
  const applied={};
  for(const action of ['approve','decision','renew']) applied[action]=rows.filter(row=>row.action===action).length;
  const matches=(action,ids,item=null)=>rows.some(row=>row.action===action && row.threadId===ids.threadId &&
    row.runId===ids.runId && row.itemId===item);
  const approvalOk=applied.approve===1 && matches('approve',approval,'observe-'+peer.item) &&
    proof?.state==='passed' && proof.manualNote==='设备 '+peer.deviceId+' 确认 · '+peer.approvalText;
  const decisionOk=applied.decision===1 && matches('decision',decision) && reply.length===1 &&
    reply[0].deviceId===peer.deviceId && reply[0].kind==='decision' && reply[0].text===peer.decisionText;
  return {applied,approvalOk,decisionOk};
}

class FieldSession {
  constructor(fixture,targets,simulation,iphoneOnly) {
    this.fixture=fixture;
    this.simulation=simulation;
    this.id=randomUUID();
    this.source=sourceHash();
    this.standard=standardFlags();
    this.openedAt=Date.now();
    this.peers=targets.map((target,index)=>({...target,item:index+1,revision:1,observed:{},events:[],requests:new Set(),
      witness:new ReadWitness(),offers:new Map(),applied:new Map(),actionRequests:0,
      approvalText:String(1000*(1+index)+randomInt(1000)),decisionText:String(1000*(3+index)+randomInt(1000))}));
    this.iphoneOnly=iphoneOnly;
    this.hub=new DeviceHub(fixture.engine,{mobileTrial:!iphoneOnly,iphoneSharing:iphoneOnly,createBridge:options=>this.bridge(options)});
    this.watch=message=>this.observeHttp(message);
  }
  bridge(options) {
    const peer=this.peers.find(item=>item.peerId===options.network?.peerId);
    requireFact(peer);
    const bridge=new DeviceBridge({...options,network:this.simulation?undefined:options.network,
      canPair:()=>!peer.deviceId && options.canPair(),
      onState:async (device,key)=>{
        const entry=this.requestFor(peer,device,'/api/state',key);
        const original=await options.onState(device);
        requireFact(peer.requests.has(entry));
        const state=restrict(peer,original,entry);
        entry.valid=assigned(peer,state,this.fixture);
        entry.expiresAt=state.expiresAt;
        if(entry.armed && peer.arm && !peer.delay && !peer.observed.timeout) {
          peer.arm=false;
          const gate=Promise.withResolvers();
          peer.delay={entry,release:gate.resolve,at:Date.now()};
          started(peer,'readHeld',{at:peer.delay.at,requestedAt:entry.requestedAt,expiresAt:entry.expiresAt});
          // Let the real browser's 12 s fetch timeout abort a signed *read*.
          // No network setting, authentication state or POST action is changed.
          const timer=setTimeout(gate.resolve,holdLimit);
          try {await gate.promise;}
          finally {
            clearTimeout(timer);
            peer.delay=null;
            if(!peer.observed.timeout) peer.problem='read-not-interrupted';
          }
        }
        return state;
      },
      onAction:async (device,body,key)=>{
        const entry=this.requestFor(peer,device,'/api/act',key);
        const offer=peer.offers.get(body.id) || peer.applied.get(body.id);
        requireFact(offer && offer.deviceId===device.id && offer.projectRef===peer.projectRef &&
          body.action===offer.action && body.ref===offer.ref && body.version===offer.version && invited(peer,body.ref,offer));
        if(peer.observed.readHeld) peer.problem='action-after-timeout';
        const result=await options.onAction(device,body);
        entry.applied=result.state==='applied' && !result.duplicate?body.action:null;
        if(entry.applied) peer.applied.set(body.id,offer);
        if(result.duplicate) peer.duplicates=(peer.duplicates || 0)+1;
        return result;
      }});
    if(this.simulation) {
      // The production branch always uses DeviceBridge's own Tailscale
      // listener and identity checks. A simulated channel can only be local.
      const open=bridge.open.bind(bridge);
      bridge.open=async()=>({...await open(),network:options.network});
      bridge.verifyNetwork=async()=>true;
    }
    return bridge;
  }
  requestFor(peer,device,route,key) {
    const rows=[...peer.requests].filter(row=>row.key===key && row.route===route && row.id===device.id && !row.bound);
    requireFact(rows.length===1 && peer.problem!=='browser' && device.id===peer.deviceId && rows[0].family===peer.family &&
      rows[0].browser===platforms[peer.family].browser,'无法确认本次浏览器请求。');
    rows[0].bound=true;
    return rows[0];
  }
  observeHttp({request,response}) {
    if(request.method!=='POST' || !['/api/pair','/api/state','/api/act'].includes(request.url)) return;
    const peer=this.peers.find(item=>item.host && item.host===request.headers.host && item.port===request.socket.localPort);
    if(!peer) return;
    const agent=request.headers['user-agent'] || '';
    // Mark phases on receipt of the HTTP headers. A slow request may finish
    // after the operator renews or arms the *next* read.
    const entry={key:observeDeviceRequest(request),route:request.url,id:request.headers['x-device-id'],family:browserFamily(agent),browser:clientName(agent),
      requestedAt:Date.now(),afterRenewal:!!peer.observed.renewed,armed:!!peer.arm,
      afterRevocation:!!peer.observed.revoked,afterTimeout:!!peer.observed.timeout,
      otherRevoked:this.peers.some(other=>other!==peer && other.observed.revoked)};
    if(entry.route==='/api/act' && peer.deviceId && entry.id===peer.deviceId) peer.actionRequests++;
    peer.witness.observe(request,entry);
    peer.requests.add(entry);
    response.once('finish',()=>{
      try {this.received(peer,entry,response.statusCode);}
      catch {peer.problem='receipt';}
    });
    response.once('close',()=>{
      peer.requests.delete(entry);
      if(peer.delay?.entry===entry && !response.writableFinished) {
        const at=Date.now(),elapsedMs=at-peer.delay.at;
        if(elapsedMs>=(this.simulation?0:10000)) started(peer,'timeout',{at,elapsedMs});
        peer.delay.release();
      }
    });
  }
  status(peer) {
    const status=this.hub.status({project:this.fixture.project,sessionId:peer.sessionId});
    return status.enabled && status.sessionId===peer.sessionId && status.network?.peerId===peer.peerId?status:null;
  }
  received(peer,entry,status) {
    const {route}=entry;
    if(route==='/api/pair' && status===200) {
      const devices=this.status(peer)?.devices;
      requireFact(devices?.length===1 && !peer.deviceId);
      const [device]=devices;
      peer.witness.paired(entry);
      peer.deviceId=device.id;
      peer.expiresAt=device.expiresAt;
      peer.code='';
      peer.browser=entry.browser;
      if(entry.family!==peer.family || device.family!==peer.family || peer.browser!==platforms[peer.family].browser) {
        peer.problem='browser';
        return;
      }
      started(peer,'paired',{status,expiresAt:peer.expiresAt});
      return;
    }
    if(!peer.deviceId || entry.id!==peer.deviceId || entry.family!==peer.family || entry.browser!==peer.browser) return;
    if(route==='/api/state' && status===401 && entry.afterRevocation && entry.signed && Date.now()<peer.expiresAt &&
       this.status(peer)?.devices.length===0) started(peer,'denied',{status,signed:true,requestedAt:entry.requestedAt});
    if(status!==200 || !entry.bound) return;
    if(route==='/api/act') {
      if(!entry.applied) return;
      const {approvalOk,decisionOk}=activity(this.fixture,peer);
      if(entry.applied==='approve' && approvalOk) started(peer,'approval',{status,item:peer.item});
      else if(entry.applied==='decision' && decisionOk) started(peer,'decision',{status});
      else peer.problem='wrong-action';
    } else if(route==='/api/state') {
      if(!entry.valid) {peer.problem='summary';return;}
      peer.projectRef=entry.projectRef;
      peer.offers=entry.offers;
      started(peer,'summary',{status,added:1,changed:1,reportRounds:1});
      const read={status,requestedAt:entry.requestedAt,expiresAt:entry.expiresAt};
      if(entry.afterRenewal && entry.expiresAt===peer.expiresAt) started(peer,'renewalRead',read);
      if(entry.afterTimeout) started(peer,'recovered',read);
      if(entry.otherRevoked && !peer.observed.revoked)
        started(peer,'otherRevokedStillReadable',{status});
    }
  }
  async start() {
    requests.subscribe(this.watch);
    const {project,approval,decisions,report}=this.fixture;
    for(const peer of this.peers) {
      const current=this.hub.session;
      const result=await this.hub.control({project,operation:current?'addPeer':'enable',sessionId:current?.id,
        permissions:grants,network:{peerId:peer.peerId}});
      const address=new URL(result.url);
      if(this.iphoneOnly) requireFact(result.iphoneOnly===true && result.iphoneSharing===true &&
        !result.mobileTrial && !result.channels);
      else requireFact(result.mobileTrial===true);
      requireFact(result.network?.peerId===peer.peerId && address.protocol==='http:' &&
        (this.simulation?address.hostname==='127.0.0.1':address.hostname!=='127.0.0.1'));
      const ref=record=>result.tasks.find(task=>task.threadId===record.threadId && task.runId===record.runId)?.ref;
      Object.assign(peer,{sessionId:result.sessionId,host:address.host,port:Number(address.port),url:result.url,
        code:result.code,codeExpiresAt:result.codeExpiresAt,expiresAt:result.expiresAt,
        workRef:ref(approval),decisionRef:ref(decisions.get(peer.family)),reportRef:ref(report)});
      requireFact(peer.workRef && peer.decisionRef && peer.reportRef);
      started(peer,'enabled',{expiresAt:result.expiresAt});
    }
    return this;
  }
  async control(family,operation,revision) {
    const peer=this.peers.find(row=>row.family===family);
    requireFact(peer && !peer.busy && !this.closing && revision===peer.revision,'页面已更新，请重新核对。');
    const status=this.status(peer);
    requireFact(status,'本次通道已结束。');
    const device=status.devices.find(item=>item.id===peer.deviceId);
    const request={project:this.fixture.project,sessionId:peer.sessionId,operation};
    peer.busy=true;
    try {
      if(operation==='pair') {
        requireFact(!peer.deviceId && !status.devices.length && (peer.codes || 1)<4);
        const issued=await this.hub.control(request);
        peer.code=issued.code;
        peer.codeExpiresAt=issued.codeExpiresAt;
        peer.codes=(peer.codes || 1)+1;
        peer.revision++;
        return;
      }
      requireFact(device && device.expiresAt===peer.expiresAt,'请先完成配对。');
      if(operation==='renew') {
        requireFact(!peer.observed.renewed && peer.observed.summary && peer.observed.approval && peer.observed.decision);
        const result=await this.hub.control({...request,deviceId:device.id,expiresAt:device.expiresAt,confirmed:true});
        const expiry=result.devices.find(row=>row.id===device.id)?.expiresAt;
        requireFact(expiry===device.renewUntil && expiry>device.expiresAt && expiry<=device.expiresAt+interval);
        peer.expiresAt=expiry;
        started(peer,'renewed',{expiresAt:expiry});
      } else if(operation==='timeout') {
        requireFact(peer.observed.renewalRead && !peer.observed.readHeld && !peer.arm);
        peer.arm=true;
        started(peer,'armed');
      } else if(operation==='revoke') {
        const result=await this.hub.control({...request,deviceId:device.id});
        requireFact(!result.devices.length);
        peer.delay?.release();
        started(peer,'revoked');
      } else throw new Error('不能执行此操作。');
    } finally {peer.busy=false;}
  }
  close() {
    return this.closing ||= this.finish();
  }
  async finish() {
    for(const peer of this.peers) {peer.code='';peer.delay?.release();}
    const {engine}=this.fixture;
    try {
      await this.hub.close();
      const devices=this.peers.map(peer=>{
        const {applied,approvalOk,decisionOk}=activity(this.fixture,peer);
        const verified=approvalOk && decisionOk && !peer.problem;
        return {family:peer.family,browser:peer.browser || 'unverified',item:peer.item,observed:peer.observed,
          events:peer.events,applied,actionRequests:peer.actionRequests,duplicates:peer.duplicates || 0,
          problem:verified?null:peer.problem || 'incomplete'};
      });
      const body={schema:'agentdeck-mobile-field-v1',id:this.id,openedAt:this.openedAt,closedAt:Date.now(),
        transport:this.simulation?'loopback':'tailscale',physical:'unverified',source:this.source,
        sameSource:this.source===sourceHash(),standard:this.standard,grants,devices,...(this.iphoneOnly?{iphoneOnly:true}:{}),
        independent:devices.some(peer=>peer.observed.otherRevokedStillReadable===true),
        noAdditionalDispatch:this.fixture.quiet(),integrity:engine.store.db.prepare('PRAGMA integrity_check').get().integrity_check==='ok'};
      body.protocol=resultFor(body);
      return {body,sha256:digest(JSON.stringify(body))};
    } finally {
      requests.unsubscribe(this.watch);
      for(const peer of this.peers) {
        peer.witness.clear();
        peer.offers.clear();
        peer.applied.clear();
        peer.requests.clear();
      }
      await this.fixture.close();
    }
  }
}

async function open(targets,simulation,iphoneOnly=false) {
  if(iphoneOnly) requireFact(targets.length===1 && targets[0].family==='iPhone');
  const fixture=await createFixture(targets.map(row=>row.family));
  let field;
  try {
    field=new FieldSession(fixture,targets,simulation,iphoneOnly);
    return await field.start();
  } catch(error) {
    if(field) await field.close();
    else await fixture.close();
    throw error;
  }
}

async function openField(requested) {
  const targets=choosePeers(requested,await listDevicePeers());
  return open(targets,false,targets.length===1 && targets[0].family==='iPhone');
}

async function openLoopback(families=['iPhone','Android'],{iphoneOnly=false}={}) {
  const targets=families.map(family=>({family,name:family}));
  return open(choosePeers(targets,targets.map(({family})=>({id:'local-'+family,name:family,os:platforms[family]?.os}))),true,iphoneOnly);
}

module.exports={openField,openLoopback,choosePeers,validateReceipt,sourceHash};
