import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import TaskRelay from './TaskRelay.jsx';
import {pairingAddress} from './device-pairing.mjs';
import {Badge,Button} from './affectui/index.jsx';
import {projectName} from './components.jsx';
import './device-control.css';

const permissionsList=[
  ['pause','暂停持续目标','仅可暂停排队中或执行中的持续目标，普通对话不受影响。'],
  ['reply','本轮留言','仅发给本机用户，不进入模型提示，也不启动新轮次。'],
  ['approve','确认人工验收','仅限开启协作时已有的普通轮次中尚未验证的人工项。须本人核实后填写依据。'],
  ['route','申请新只读任务','申请须在 2 分钟内由你在本机确认。新任务由本机项目经理强制只读执行。'],
  ['decision','回复待决事项','每个待处理版本仅能回复一次，由本机用户查看。'],
  ['resume','继续执行','仅限符合条件的持续目标或中断的单步只读任务。可能调用本机模型。'],
  ['rework','答复返工','仅重做验收未通过的只读答复，可能调用本机模型。'],
  ['cancel','取消执行','允许停止进行中的任务或结束已暂停的持续目标。'],
];
const detailsPermission=['details','查看任务详情和夜间报告','仅显示步骤类型、逐项结论、时间、动作预算和变更数量。不会传输正文、路径或日志。'];
const actionNames={...Object.fromEntries(permissionsList),accept:'本机确认',decline:'本机拒绝',renew:'本机确认续期'};
const stateNames={pending:'待处理',applied:'已生效',rejected:'已拒绝',uncertain:'结果未确定'};
const dateFormat=new Intl.DateTimeFormat('zh-CN',{dateStyle:'short',timeStyle:'medium',hour12:false});
const dateText=value=>Number.isFinite(value)?dateFormat.format(value):'时间未知';
const expired=(expiresAt,now)=>expiresAt!=null && expiresAt<=now;

function pairingAfter(previous,status,operation,code,codeExpiresAt,now) {
  if(!status.enabled || !status.sessionId || expired(status.expiresAt,now)) return null;
  if(operation==='enable' || operation==='addPeer' || operation==='pair') {
    if(!code || !(codeExpiresAt>now)) return null;
    return {sessionId:status.sessionId,code,expiresAt:codeExpiresAt,deviceIds:status.devices.map(device=>device.id)};
  }
  if(previous?.sessionId!==status.sessionId || previous.expiresAt<=now ||
    status.devices.some(device=>!previous.deviceIds.includes(device.id))) return null;
  return previous;
}

function useDeviceControl(api,project) {
  const [snapshot,setSnapshot]=useState({status:null,pairing:null,busy:'status',error:''});
  const [now,setNow]=useState(Date.now);
  const pending=useRef(null),selected=useRef(null);
  const request=useCallback(async (command,sessionId)=>{
    if(pending.current && (!command && !sessionId || pending.current.operation!=='status')) return;
    const operation=command?.operation || 'status';
    const token={operation};
    pending.current=token;
    setSnapshot(current=>({...current,busy:operation}));
    try {
      const result=command?await api.deviceControl({project,...command}):await api.deviceStatus({project,sessionId:sessionId || selected.current});
      if(pending.current!==token) return;
      const {code,codeExpiresAt,...status}=result;
      selected.current=status.sessionId;
      const received=Date.now();
      setNow(received);
      setSnapshot(current=>({status,busy:'',error:'',
        pairing:pairingAfter(current.pairing,status,operation,code,codeExpiresAt,received)}));
    } catch(cause) {
      if(pending.current!==token) return;
      const error=String(cause?.message || cause || '设备状态暂时不可用。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
      setSnapshot(current=>({...current,busy:'',error,pairing:null}));
    } finally {
      if(pending.current===token) pending.current=null;
    }
  },[api,project]);
  useEffect(()=>{
    request();
    const timer=setInterval(()=>request(),5000);
    return ()=>{clearInterval(timer);pending.current=null;selected.current=null;};
  },[request]);
  useEffect(()=>{
    if(!snapshot.status?.enabled) return;
    const timer=setInterval(()=>{
      const time=Date.now();
      setNow(time);
      setSnapshot(current=>current.pairing && (current.pairing.expiresAt<=time || expired(current.status.expiresAt,time))?
        {...current,pairing:null}:current);
    },1000);
    return ()=>clearInterval(timer);
  },[snapshot.status?.enabled]);
  return {...snapshot,now,request};
}

function DeviceAddress({url,network,pairing}) {
  const qr=useMemo(()=>network && pairing?pairingAddress(url):null,[url,network?.peerId,pairing?.sessionId]);
  return <div className="device-address">
    {qr && <svg data-testid="device-qr" role="img" aria-label="用选定设备扫码打开访问地址"
      width="148" height="148" viewBox={'0 0 '+qr.size+' '+qr.size} shapeRendering="crispEdges">
      <rect width={qr.size} height={qr.size} fill="#fff"/>
      <path d={qr.path} fill="#101820" stroke="none"/>
    </svg>}
    <div>
      {qr && <><strong>用已选设备扫码打开</strong>
        <p>再输入下方配对码。二维码只包含访问地址。</p></>}
      {network?'对端访问地址':'本机地址'} <code data-testid="device-url">{url}</code>
    </div>
  </div>;
}

const readOnlyChoices=()=>Object.fromEntries(permissionsList.map(([key])=>[key,false]));

function DevicePermissions({api,disabled,onEnable,mobileTrial,iphoneSharing,channels=[]}) {
  const [choices,setChoices]=useState(readOnlyChoices);
  const [peers,setPeers]=useState(null);
  const [peerId,setPeerId]=useState('');
  const [message,setMessage]=useState('');
  const [searching,setSearching]=useState(false);
  const finding=useRef(false);
  const available=!channels.some(channel=>!channel.peerId);
  const iphone=iphoneSharing && peers?.some(peer=>peer.id===peerId && peer.os?.toLowerCase()==='ios');
  const permissions=mobileTrial || iphone?[detailsPermission,...permissionsList]:permissionsList;
  function enable() {
    const {details,...basic}=choices;
    onEnable(details && (mobileTrial || iphone)?{...basic,details:true}:basic,peerId?{peerId}:undefined);
  }
  function selectPeer(id) {
    if(id===peerId) return;
    setPeerId(id);
    setMessage(Object.values(choices).some(Boolean)?'已切换访问设备，额外授权已清空。':'');
    setChoices(readOnlyChoices());
  }
  async function findPeers() {
    if(finding.current) return;
    finding.current=true;
    setSearching(true);
    selectPeer('');
    setPeers(null);
    setMessage('正在读取本机 Tailscale 在线设备…');
    try {
      const found=(await api.devicePeers()).filter(peer=>!channels.some(channel=>channel.peerId===peer.id));
      setPeers(found);
      setMessage(found.length?'':'没有可用的在线设备。');
    } catch(error) {setPeers([]);setMessage(error.message);}
    finally {finding.current=false;setSearching(false);}
  }
  return <>
    <div className="device-buttons">
      <label>访问范围 <select data-testid="device-peer" disabled={disabled || searching} value={peerId} onChange={event=>selectPeer(event.target.value)}>
        <option value="">{available?'仅本机浏览器':'请选择另一台在线设备'}</option>
        {peers?.map(peer=><option key={peer.id} value={peer.id}>{peer.name} · {peer.os} · {peer.id}</option>)}
      </select></label>
      <Button variant="secondary" size="sm" disabled={disabled || searching} data-testid="device-find" onClick={findPeers}>查找 Tailscale 设备</Button>
    </div>
    {message && <small role="status">{message}</small>}
    {peerId && <p>仅允许所选设备访问。请通过可信渠道单独传递配对码。</p>}
    {iphone && <small data-testid="device-iphone-scope">勾选「查看任务详情和夜间报告」后，请用这一台 iPhone 的 Safari 配对。断线后会自动重读，可在本机续期一次。</small>}
    <fieldset className="device-permissions" disabled={disabled || searching}>
      <legend>额外授权</legend>
      {permissions.map(([key,label,detail])=><label key={key}>
        <input type="checkbox" data-testid={'device-permission-'+key} checked={!!choices[key]}
          onChange={event=>setChoices({...choices,[key]:event.target.checked})}/>
        <span><strong>{label}</strong><small>{detail}</small></span>
      </label>)}
    </fieldset>
    <Button variant="primary" size="sm" data-testid="device-enable" disabled={disabled || searching || !available && !peerId}
      onClick={enable}>{channels.length?'开启独立通道':'开启设备协作'}</Button>
  </>;
}

function DeviceChannels({api,status,disabled,request,change}) {
  const [adding,setAdding]=useState(false);
  const {channels,sessionId}=status;
  const inUse=channels.reduce((count,entry)=>count+entry.paired,0);
  return <section className="device-section device-channels">
    <h3>访问通道 · {channels.length} 个 · 已配对 {inUse} / 4</h3>
    {channels.length>1 && <label>当前通道
      <select value={sessionId} disabled={disabled} data-testid="device-channel"
        onChange={event=>request(null,event.target.value)}>
        {channels.map(entry=><option value={entry.id} key={entry.id}>
          {entry.peerId || '本机浏览器'} · 已配对 {entry.paired} · 待审批 {entry.pending}
        </option>)}
      </select>
    </label>}
    <small>同一项目的各台设备独立配对。额外权限仅适用于当前通道。</small>
    <div className="device-buttons">
      <Button variant="secondary" size="sm" data-testid="device-add-peer"
        disabled={disabled || !adding && (inUse>=4 || channels.length>=4)}
        onClick={()=>setAdding(value=>!value)}>{adding?'取消添加':'授权另一台设备'}</Button>
      {channels.length>1 && <Button size="sm" variant="secondary" disabled={disabled}
        data-testid="device-stop-peer" onClick={()=>change('stopPeer')}>关闭当前通道</Button>}
    </div>
    {adding && <DevicePermissions api={api} disabled={disabled || inUse>=4} mobileTrial channels={channels}
      onEnable={(permissions,network)=>change('addPeer',{permissions,network})}/>}
  </section>;
}

function PairedDevices({devices,now,disabled,onRevoke,onRenew,granted}) {
  const [confirm,setConfirm]=useState(null);
  return <section className="device-section">
    <h3>配对设备 · {devices.length}</h3>
    {!devices.length && <p>还没有已配对的设备。</p>}
    {devices.map(device=><div key={device.id} className="device-row device-grant">
      <div>{device.family && <strong>{device.family} · </strong>}<strong>{device.id}</strong>
        <small>{expired(device.expiresAt,now)?'已过期':'有效至'} {dateText(device.expiresAt)}</small>
        {device.family && <small>配对 {dateText(device.pairedAt)} · 最近访问 {dateText(device.lastSeen)}</small>}
      </div>
      <div className="device-buttons">
        {!!device.renewUntil && <Button variant="secondary" size="sm" disabled={disabled || expired(device.expiresAt,now)}
          data-testid={'device-renew-'+device.id} onClick={()=>setConfirm(confirm===device.id?null:device.id)}>
          {confirm===device.id?'取消续期':'续期'}</Button>}
        <Button variant="secondary" size="sm" disabled={disabled || expired(device.expiresAt,now)}
          data-testid={'device-revoke-'+device.id} onClick={()=>onRevoke(device.id)}>撤销授权</Button>
      </div>
      {device.renewUntil && confirm===device.id && <div className="device-grant-confirm">
        <p>仅续期此设备至 {dateText(device.renewUntil)}，保留原授权 · {granted.join('、') || '只读摘要'}。到期后需重新配对。</p>
        <Button variant="primary" size="sm" disabled={disabled || expired(device.expiresAt,now)}
          data-testid={'device-renew-confirm-'+device.id}
          onClick={()=>{setConfirm(null);onRenew(device);}}>确认续期</Button>
      </div>}
    </div>)}
  </section>;
}

function DeviceRequests({target,requests,now,disabled,onDecide}) {
  return <section className="device-section">
    <h3>新只读任务请求 · {requests.length}</h3>
    <p>本机项目经理 · {target?.available?'可接收':'暂不可用'}{target?.id && ' · '+target.id}</p>
    <p>申请在 2 分钟后过期。本机确认后仅创建全新的只读任务。</p>
    <p>当前工作区基线 · <code>{target?.baseline || '无法确认'}</code></p>
    {!requests.length && <p>暂无等待本机确认的请求。</p>}
    {requests.map(item=>{
      const matches=Boolean(target?.baseline && target.baseline===item.baseline);
      const expiresAt=item.createdAt+120000;
      const elapsed=expired(expiresAt,now);
      return <article className="device-request" data-testid={'device-request-'+item.id} key={item.id}>
        <small>设备 {item.deviceId} · {dateText(item.createdAt)} · {elapsed?'已过期':'剩余 '+Math.ceil((expiresAt-now)/1000)+' 秒'}</small>
        <p className="device-request-text">{item.text}</p>
        <small>请求基线 · <code>{item.baseline || '无法确认'}</code></small>
        {!matches && <p className="plugin-error">基线无法核对或已变化，请拒绝并重新申请。</p>}
        <div className="device-buttons">
          <Button variant="primary" size="sm" data-testid={'device-accept-'+item.id}
            disabled={disabled || elapsed || !target?.available || !matches}
            onClick={()=>{if(!expired(expiresAt,Date.now())) onDecide('accept',item);}}>本机确认只读执行</Button>
          <Button variant="secondary" size="sm" data-testid={'device-decline-'+item.id}
            disabled={disabled || elapsed} onClick={()=>{if(!expired(expiresAt,Date.now())) onDecide('decline',item);}}>拒绝</Button>
        </div>
      </article>;
    })}
  </section>;
}

function DeviceTasks({tasks,approve}) {
  return <section className="device-section">
    <h3>任务编号{approve && '与人工验收'}</h3>
    <p>仅显示最近 30 个对话的最新轮次。</p>
    {approve && <p>仅限开启协作时已有的普通轮次中尚未验证的人工项。请按任务编号和从 1 开始的条目序号核对，本人核实后填写依据。无法判断时请勿确认。</p>}
    {!tasks.length && <p>暂无可查看的任务。</p>}
    {tasks.map(task=><div className="device-row" key={task.ref}>
      <div><strong>{task.ref}</strong> · {task.title}
        {approve && <small>{task.manual.length?'未验证人工项 · '+task.manual.map(number=>'第 '+number+' 条').join('、'):'暂无可确认的人工项'}</small>}
      </div>
    </div>)}
  </section>;
}

function DeviceHistory({activity}) {
  return <section className="device-section">
    <h3>操作记录</h3>
    {!activity.length && <p>暂无操作记录。</p>}
    {activity.map((entry,index)=><div className="device-row" key={index}>
      <div><strong>{actionNames[entry.action]}</strong>{entry.ref && ' · '+entry.ref}
        <small>{dateText(entry.at)} · 设备 {entry.deviceId}</small>
        {entry.runId && <small title={entry.runId}>轮次 {entry.runId.slice(0,8)}{entry.itemId && ' · 验收项 '+entry.itemId}</small>}
      </div>
      <span>{stateNames[entry.state]}</span>
    </div>)}
  </section>;
}

export default function DeviceControl({api,project,onClose,runId,projectHandoff=false}) {
  const [showRelay,setShowRelay]=useState(false);
  const {status,pairing,now,request,busy,error}=useDeviceControl(api,project);
  const changing=Boolean(busy && busy!=='status');
  const disabled=changing || Boolean(error);
  const enabled=status?.enabled && status.sessionId && !expired(status.expiresAt,now);
  const stopLabel=status?.channels?.length>1?'关闭全部设备授权':'结束会话并关闭授权';
  const granted=permissionsList.filter(([key])=>status?.permissions?.[key]).map(([,label])=>label);
  if(status?.permissions?.details) granted.unshift(detailsPermission[1]);
  function change(operation,fields={}) {
    if(!status?.sessionId || !status.enabled || changing) return;
    if(operation!=='stop' && (error || expired(status.expiresAt,Date.now()))) return;
    request({operation,sessionId:status.sessionId,...fields});
  }
  if(showRelay) return <TaskRelay api={api} project={project} initialRun={runId} projectMode={projectHandoff}
    onBack={()=>{setShowRelay(false);request();}} onClose={onClose}/>;
  return <PluginDialog title={'设备协作 · '+projectName(project)} testId="device-dialog" busy={changing} onClose={onClose}
    actions={<>
      {status?.enabled && status.sessionId && <Button variant="destructive" size="sm" data-testid="device-stop"
        disabled={changing} onClick={()=>change('stop')}>{stopLabel}</Button>}
      <Button variant="secondary" size="sm" data-testid="device-status-refresh" disabled={Boolean(busy)}
        onClick={()=>request()}>刷新状态</Button>
      <Button variant="secondary" size="sm" data-testid="device-close" disabled={changing} onClick={onClose}>关闭窗口</Button>
    </>}>
    <div className="device-control">
      <div className="device-buttons">
        <Badge tone="info">{status?.network?'Tailscale · '+status.network.peerId:'浏览器协作'}</Badge>
        <strong>{!status?'正在核对状态':status.occupied?'其他项目已开启':enabled?'授权中':status.enabled?'授权已到期':'未开启'}</strong>
        {api.relayStatus && <Button variant="secondary" size="sm" data-testid="relay-open"
          disabled={changing || !status && busy==='status' || !!status?.enabled}
          onClick={()=>setShowRelay(true)}>跨电脑交接</Button>}
      </div>
      <small>{project}</small>
      {api.relayStatus && status?.enabled && status.sessionId &&
        <small>浏览器授权尚未关闭。要跨电脑交接，请先点「{stopLabel}」。</small>}
      <p>默认只读本项目的任务进度和脱敏验收摘要。采纳、推送、发布和任务交接需要在电脑上确认。</p>
      {!status?.enabled && <p>仅显示最近 30 个对话的最新轮次。</p>}
      {error && <p role="alert" data-testid="device-error" className="plugin-error">{error} 请刷新状态后再操作。</p>}
      {status?.occupied && <p>请先在已开启协作的项目中结束会话。</p>}
      {status && !status.enabled && !status.occupied && <DevicePermissions api={api} disabled={disabled} mobileTrial={status.mobileTrial}
        iphoneSharing={status.iphoneSharing}
        onEnable={(permissions,network)=>request({operation:'enable',permissions,network})}/>}
      {enabled && <>
        {status.mobileTrial && <DeviceChannels key={status.sessionId} api={api} status={status} disabled={disabled}
          request={request} change={change}/>}
        <section className="device-session">
          <strong>会话有效至 {dateText(status.expiresAt)}</strong>
          {status.iphoneOnly && <p data-testid="device-iphone-active">仅限所选 iPhone 的 Safari。更换设备前请结束本次授权。</p>}
          <p>{granted.length?'额外授权 · '+granted.join('、'):'只读访问'}</p>
          <p>关闭窗口后授权仍然有效。要更改权限，请结束会话后重新开启。</p>
          {status.url && !error && <DeviceAddress url={status.url} network={status.network} pairing={pairing}/>}
          <div className="device-buttons">
            {pairing && <><span>配对码</span><code data-testid="device-code">{pairing.code}</code>
              <span>剩余 {Math.ceil((pairing.expiresAt-now)/1000)} 秒</span></>}
            <Button variant="secondary" size="sm" data-testid="device-pair" disabled={disabled || status.iphoneOnly && status.devices.length>0}
              onClick={()=>change('pair')}>生成新配对码</Button>
          </div>
        </section>
        <PairedDevices key={'grants-'+status.sessionId} devices={status.devices} now={now} disabled={disabled} granted={granted}
          onRevoke={deviceId=>change('revoke',{deviceId})}
          onRenew={device=>change('renew',{deviceId:device.id,expiresAt:device.expiresAt,confirmed:true})}/>
        {status.permissions?.route && <DeviceRequests target={status.target} requests={status.requests} now={now} disabled={disabled}
          onDecide={(operation,item)=>change(operation,{id:item.id,version:item.version})}/>}
        <DeviceTasks tasks={status.tasks} approve={status.permissions?.approve}/>
      </>}
      {status && <DeviceHistory activity={status.activity}/>}
    </div>
  </PluginDialog>;
}
