import React,{useEffect,useState,useRef} from 'react';
import {createPortal} from 'react-dom';
import PluginDialog from '../PluginDialog.jsx';
import AccountQuota from '../AccountQuota.jsx';
import CodexRateLimits from '../CodexRateLimits.jsx';
import AntigravityQuotaStatus from '../AntigravityQuotaStatus.jsx';
import ModelIcon from './ModelIcon.jsx';
import {accountRemaining,toolMeterRemaining} from './studio-view.mjs';

const percent=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
const format=value=>value>0 && value<.01?'<0.01%':percent.format(value)+'%';
const formatCompact=value=>value>0 && value<1?'<1%':Math.round(value)+'%';

const resetDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
function Preview({tool,reading,loading,anchor,enter,leave}) {
  const now=Date.now();
  const accounts=reading?.accounts||[reading];
  const top=anchor.bottom+8;
  return createPortal(<div className="quota-peek" role="tooltip" onMouseEnter={enter} onMouseLeave={leave}
    style={{top,left:Math.max(8,Math.min(anchor.left-14,window.innerWidth-328)),maxHeight:window.innerHeight-top-10}}>
    <header><ModelIcon provider={tool.id} size={17}/>{tool.name}
      <small>{loading?'读取中…':reading?.at?new Date(reading.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})+' 读取':''}</small>
    </header>
    {accounts.filter(a=>a?.status!=='duplicate').map(a=><section key={a?.id||tool.id}>
      {a?.name&&<strong>{a.name} <small>{a.label}</small>{a.id===reading.selected&&<em>默认</em>}</strong>}
      {!a?.windows?.length&&<div className="peek-empty">{loading?'正在读取额度…':!tool.available?'工具未就绪':
        a?.status==='verificationRequired'?'额度查询需要 Google 验证':tool.id==='claude-code'?'暂未获取 Claude 独立额度':'暂无额度数据，点击图标查看详情'}</div>}
      {[...new Set(a?.windows?.map(w=>w.group))].map(group=><div key={group||'limits'}>
        {group&&<b>{group}</b>}
        {a.windows.filter(w=>w.group===group).map((w,i)=>{
          const mins=w.windowDurationMins,reset=w.resetsAt==null?null:w.resetsAt*1000;
          const label=w.label||(mins===10080?'每周':mins%1440===0&&mins?mins/1440+' 天':mins%60===0&&mins?mins/60+' 小时':mins?mins+' 分钟':'窗口 '+(i+1));
          const expired=reset!=null&&reset<=now;
          return <div className="peek-line" key={i}><span>{label}</span>
            <strong className={!expired&&w.remainingPercent<=15?'low':''}>{expired?'待更新':'剩余 '+format(w.remainingPercent)}</strong>
            <small>{expired?'已到重置时间':reset==null?'未提供重置时间':resetDate.format(reset)+' 重置'}</small>
          </div>;
        })}
      </div>)}
    </section>)}
  </div>,document.body);
}

function Meter({tool,roles,reading,enter,leave}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    if(!reading) return;
    setNow(Date.now());
    const id=setInterval(()=>setNow(Date.now()),30000);
    return ()=>clearInterval(id);
  },[reading]);
  const value=toolMeterRemaining(tool,reading,roles,now);
  const label=value==null?(tool.available?'已检测':'未就绪'):format(value);
  const compactPct=value==null?null:formatCompact(value);
  return <span className={'studio-meter'+(value!=null&&value<=15?' quota-low':'')}
    title={tool.name+' · '+(value!=null?'剩余 '+label:label)} onMouseEnter={enter} onMouseLeave={leave}>
    <span className="studio-ring">
      <ModelIcon provider={tool.id} size={13}/>
      <svg viewBox="0 0 30 30" aria-hidden="true">
        <circle cx="15" cy="15" r="13" fill="none" stroke="currentColor" strokeWidth="2.2" opacity=".18"/>
        {value!=null && <circle cx="15" cy="15" r="13" pathLength="100" strokeDasharray={value+' 100'}
          fill="none" stroke="currentColor" strokeWidth="2.2" transform="rotate(-90 15 15)"/>}
      </svg>
      {value==null && <i aria-label={label} className={tool.available?'detected':''}/>}
    </span>
    <span className="studio-meter-name">{tool.name}</span>
    {compactPct!=null && <strong className="studio-meter-pct">{compactPct}</strong>}
  </span>;
}

export default function ToolMeters({roles,quotas,api,tools,reading,onReading,checks,catalogs,onTools,pending}) {
  const [open,setOpen]=useState(false);
  const [peek,setPeek]=useState(null);
  const timer=useRef(null);
  const keep=()=>clearTimeout(timer.current);
  const close=()=>{keep();setPeek(null);};
  const leave=()=>{keep();timer.current=setTimeout(close,160);};
  function enter(event,id){
    keep();
    const anchor=event.currentTarget.getBoundingClientRect();
    timer.current=setTimeout(()=>setPeek({id,anchor}),peek?0:220);
  }
  useEffect(()=>{
    const escape=e=>{if(e.key==='Escape')close();};
    window.addEventListener('keydown',escape);
    window.addEventListener('blur',close);
    window.addEventListener('resize',close);
    return ()=>{keep();window.removeEventListener('keydown',escape);window.removeEventListener('blur',close);window.removeEventListener('resize',close);};
  },[]);
  const codex=tools.find(tool=>tool.id==='codex');
  const hovered=tools.find(t=>t.id===peek?.id);
  const current=hovered===codex?reading:quotas?.[hovered?.id]?.result;
  const [fetching,setFetching]=useState(false);
  useEffect(()=>{
    if(peek?.id!=='codex'||!codex?.available||!codex.path||pending||!api?.readCodexRateLimits||
       accountRemaining(reading,codex.path,Date.now())!=null)return;
    const id=crypto.randomUUID();
    let active=true;
    setFetching(true);
    api.readCodexRateLimits({id,path:codex.path}).then(result=>{
      if(active&&result.status==='ready')onReading?.({path:codex.path,windows:result.windows,at:Date.now()});
    }).catch(()=>{}).finally(()=>{if(active){active=false;setFetching(false);}});
    return ()=>{if(active){active=false;setFetching(false);api.cancelCodexRateLimits(id).catch(()=>{});}};
  },[peek?.id,codex?.path,codex?.available,pending,api,reading,onReading]);
  const other=tools.filter(tool=>tool!==codex);
  if(!tools.length) return null;
  const priority=['codex','antigravity','claude-code'];
  const visible=[...priority.map(id=>tools.find(t=>t.id===id)).filter(Boolean),...other.filter(t=>!priority.includes(t.id))].slice(0,3);
  return <>
    <button type="button" data-testid="studio-meters" className="studio-meters" aria-haspopup="dialog"
      aria-label="工具状态与剩余额度" onClick={()=>{close();setOpen(true);}}>
      {visible.map(tool=><Meter key={tool.id} tool={tool} roles={roles} reading={tool===codex?reading:quotas?.[tool.id]?.result}
        enter={e=>enter(e,tool.id)} leave={leave}/>)}
      {tools.length>visible.length && <small className="studio-meters-more">+{tools.length-visible.length}</small>}
    </button>
    {hovered&&!open&&<Preview tool={hovered} anchor={peek.anchor} enter={keep} leave={leave}
      reading={current?.path===hovered.path?current:null} loading={hovered===codex?fetching:quotas?.[hovered.id]?.loading}/>}
    {open && <PluginDialog testId="studio-usage" title="工具与额度" onClose={()=>setOpen(false)}
      actions={<button className="subtle small-button" type="button" onClick={()=>{setOpen(false);onTools();}}>工具连接</button>}>
      <div className="studio-tool-list">{tools.map(tool=><div key={tool.id}>
        <ModelIcon provider={tool.id}/><strong>{tool.name}</strong>
        <span>{tool.available?'已检测到 CLI':'CLI 未就绪'}</span>
      </div>)}</div>
      {codex && api?.readCodexRateLimits && <>
        <p>Codex 显示上次读取时各窗口的最低剩余比例。</p>
        <CodexRateLimits key={codex.path} path={codex.path} pending={pending} api={api} onReading={onReading}
          initialReading={accountRemaining(reading,codex.path,Date.now())==null?null:reading}/>
      </>}
      {other.map(tool=>quotas?.[tool.id] && <AccountQuota roles={roles} key={tool.id} tool={tool} quota={quotas[tool.id]} pending={pending}/>)}
      {other.some(tool=>tool.id==='antigravity') && <AntigravityQuotaStatus api={api} catalogs={catalogs} active check={checks?.antigravity}/>}
    </PluginDialog>}
  </>;
}
