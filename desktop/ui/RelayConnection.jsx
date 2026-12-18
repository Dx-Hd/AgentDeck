import React,{useState} from 'react';
import {Badge,Button} from './affectui/index.jsx';

const kinds={offer:'任务移交',return:'交还包',decline:'拒收回执'};
const status={sending:'正在发送',delivered:'对端已收件',failed:'尚未确认送达'};
const labelAt=time=>new Date(time).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',second:'2-digit'});

export default function RelayConnection({api,link,submit}) {
  const [peers,setPeers]=useState(null),[peerId,setPeer]=useState(''),[pin,setPin]=useState('');
  const [search,setSearch]=useState(false),[error,setError]=useState('');
  const {session,inbox}=link;
  const connected=session?.state==='connected';
  async function discover() {
    setSearch(true);
    setPeers(null);setPeer('');setPin('');setError('');
    try {
      const values=(await api.devicePeers()).filter(peer=>peer.os?.toLowerCase()==='windows');
      setPeers(values);
      if(!values.length) setError('未找到在线的 Windows 电脑。请检查两端的 Tailscale 连接。手机请返回设备协作，选择浏览器访问。');
    } catch(cause) {setPeers(null);setError(cause.message);}
    finally {setSearch(false);}
  }
  return <>
    <section className="device-session" data-testid="relay-link">
      <div className="device-buttons">
        <strong>电脑直传</strong>
        <Badge tone={connected?'success':'info'}>{connected?'已连接':session?'等待对端连接':'未连接'}</Badge>
        {session?<Button variant="secondary" size="sm" data-testid="relay-disconnect"
          onClick={()=>{setPin('');submit('disconnect');}}>断开连接</Button>:
          <Button variant="secondary" size="sm" data-testid="relay-discover" disabled={search}
            onClick={discover}>{search?'正在查找…':'查找 Tailscale 设备'}</Button>}
      </div>
      {!session && <p>在两台 Windows 电脑上选择彼此。接收端生成配对码，来源端输入配对码即可传送加密包。</p>}
      {error && !session && <small role="alert">{error}</small>}
      {!session && peers?.length>0 && <>
        <label>目标电脑
          <select data-testid="relay-peer" value={peerId} onChange={event=>{setPeer(event.target.value);setPin('');}}>
            <option value="">请选择在线的 Windows 电脑</option>
            {peers.map(peer=><option key={peer.id} value={peer.id}>{peer.name} · {peer.os} · {peer.id}</option>)}
          </select>
        </label>
        {peerId && <>
          <Button variant="secondary" size="sm" data-testid="relay-listen" onClick={()=>submit('listen',{peerId})}>本机接收 · 生成配对码</Button>
          <label>对端配对码<input autoComplete="off" spellCheck={false} maxLength={64} value={pin} data-testid="relay-pin-input"
            placeholder="从接收电脑获取" onChange={event=>setPin(event.target.value)}/></label>
          <Button variant="primary" size="sm" disabled={!pin.trim()} data-testid="relay-connect"
            onClick={()=>{submit('connect',{peerId,pin:pin.trim()});setPin('');}}>连接电脑</Button>
        </>}
      </>}
      {session && <>
        <p>设备 {peers?.find(item=>item.id===session.peerId)?.name || ''} · {session.peerId}</p>
        {session.pin && <label>配对码<input readOnly value={session.pin} data-testid="relay-pin"
          onFocus={event=>event.target.select()}/></label>}
        <small>{connected?'连接':'一次性配对码'}有效至 {labelAt(session.expiresAt)}。{connected?
          '关闭面板后仍可收件。断开连接不会解除冻结。':'仅在你选择的另一台电脑上输入。'}</small>
      </>}
    </section>
    <RelayInbox inbox={inbox} submit={submit}/>
  </>;
}

export function RelayInbox({inbox,submit,recoveryOnly=false}) {
  const [dismiss,setDismiss]=useState('');
  if(!inbox?.length) return null;
  return <section className="device-section">
      <h3>待查收 · {inbox.length}</h3>
      {inbox.map(item=><div key={item.id} className="device-row">
        <div>{kinds[item.kind]} · {labelAt(item.at)}<small>来源设备 {item.peerId}</small>
          {dismiss===item.id && <small>只移除本地密文副本，来源仍冻结。请保留原包或联系对端重发。</small>}
        </div>
        <div className="device-buttons">
          {!recoveryOnly && <Button size="sm" variant="secondary" onClick={()=>dismiss===item.id?
            submit('dismiss',{id:item.id,confirmed:true}):setDismiss(item.id)}>{dismiss===item.id?'确认移除':'移除'}</Button>}
          <Button size="sm" variant="primary" data-testid={'relay-receive-'+item.id} onClick={()=>{setDismiss('');submit('inspectInbox',{id:item.id});}}>查收并核对</Button>
        </div>
      </div>)}
    </section>;
}

export function SendReceipt({entry,link,submit}) {
  if(!entry.canExport || !link || !['outbound','returned','declined'].includes(entry.phase)) return null;
  const row=link.outbox.find(item=>item.id===entry.id);
  return <div className="device-buttons">
    {row && <small data-testid={'relay-sent-'+entry.id}>{status[row.state]} · {labelAt(row.at)}</small>}
    {link.session?.state==='connected' && (!row || row.peerId===link.session.peerId) &&
      <Button variant="secondary" size="sm" data-testid={'relay-resend-'+entry.id} disabled={row?.state==='sending'}
        onClick={()=>submit('resend',{id:entry.id})}>{row?'重发原包':'发送到已连接电脑'}</Button>}
  </div>;
}
