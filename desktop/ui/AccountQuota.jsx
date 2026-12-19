import React,{useEffect,useState,useCallback,useRef} from 'react';

import AgyAccounts from './AgyAccounts.jsx';
const refreshMs=5*60*1000;
const messages={
  quotaUnavailable:'登录状态正常，但官方 CLI 暂时没有返回额度。已自动重试一次，请稍后点「刷新额度」。',
  changed:'读取期间账号发生变化，已隐藏旧额度，请刷新。',
  missing:'未提供 Claude 独立额度。订阅后，请确认 Magpie 已识别并启用对应 Claude 账号。',
  ambiguous:'检测到多个活跃账号，无法确定当前额度。',
  failed:'账户额度暂时读取失败，请检查登录及网络后刷新。',
  invalid:'未收到有效的额度窗口，请稍后刷新。',
  timeout:'额度读取超时，请稍后刷新。',
  unsupported:'请更新 Antigravity CLI 至 1.5.22 或更高版本。',
  unavailable:'额度来源不可用，请检查工具连接。'
};
const percent=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
const time=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
function countdown(seconds) {
  const minutes=Math.ceil(seconds/60),hours=Math.floor(minutes/60);
  return (hours>=24?Math.floor(hours/24)+' 天 ':'')+(hours%24?hours%24+' 小时 ':'')+minutes%60+' 分钟';
}

function useReading(api,tool,visible) {
  const [state,setState]=useState(null);
  const job=useRef(null);
  const id=tool?.id,path=tool?.path,revision=tool?.revision;
  const enabled=!!(api?.readAccountQuota&&tool?.available&&path);
  const refresh=useCallback(async(force=false)=>{
    if(!enabled||(job.current&&force!==true)) return;
    const ticket={};
    job.current=ticket;
    setState(s=>({...s,loading:true}));
    let result;
    try {result=await api.readAccountQuota(id);}
    catch {result={status:'failed'};}
    if(job.current!==ticket) return;
    job.current=null;
    if(result?.status==='cancelled'||(result?.path&&result.path!==path)) setState({status:'failed',at:Date.now(),path,revision});
    else setState({at:Date.now(),...result,path,revision,loading:false});
  },[api,enabled,id,path,revision]);
  useEffect(()=>{
    setState(null);
    return ()=>{job.current=null;};
  },[refresh]);
  const current=enabled&&state?.path===path&&state?.revision===revision?state:null;
  useEffect(()=>{
    if(!enabled||!visible||state?.loading) return;
    const now=Date.now();
    const next=Math.min((current?.at||0)+refreshMs,...(current?.windows||[]).filter(w=>w.resetsAt).map(w=>w.resetsAt*1000));
    const timer=setTimeout(()=>{if(!document.hidden) refresh();},Math.max(0,next-now));
    function resume(){if(!document.hidden&&Date.now()>=next) refresh();}
    document.addEventListener('visibilitychange',resume);
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',resume);};
  },[enabled,visible,current,refresh,state?.loading]);
  return {result:current,loading:!!state?.loading,refresh,enabled,api};
}

export function useAccountQuotas(api,tools,visible) {
  const agy=useReading(api,tools.find(t=>t.id==='antigravity'),visible);
  const claude=useReading(api,tools.find(t=>t.id==='claude-code'),visible);
  return {antigravity:agy,'claude-code':claude};
}

export default function AccountQuota({tool,quota,pending,roles}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>setNow(Date.now()),15000);
    return ()=>clearInterval(timer);
  },[]);
  if(!quota) return null;
  const {result,loading,enabled,refresh}=quota;
  const status=result?.status||(enabled?'idle':'unavailable');
  const windows=result?.windows||[];
  const groups=[...new Set(windows.map(w=>w.group))];
  return <section className="connection-check account-quota" data-testid={tool.id+'-quota'} data-state={status} aria-label={tool.name+' 额度'}>
    <div className="connection-heading"><h3>{tool.name} 额度</h3>
      <button type="button" className="subtle small-button" disabled={!enabled||pending||loading}
        onClick={refresh}>{loading?'正在读取…':'刷新额度'}</button></div>
    {result?.accounts&&<AgyAccounts api={quota.api} result={result} reload={()=>refresh(true)} roles={roles} now={now}/>}
    {result?.note&&<p>{result.note}</p>}
    <div role="status">
      {status==='unavailable'&&tool.id==='claude-code'&&tool.available?
        <p>未找到 Magpie 额度服务。请检查本机 Magpie 安装。</p>:messages[status]&&<p>{messages[status]}</p>}
      {groups.map(group=><div key={group}><h4>{group}</h4>
        <ul className="connection-result codex-rate-windows">
          {windows.filter(w=>w.group===group).sort((a,b)=>Number(b.label==='5 小时')-Number(a.label==='5 小时')).map(({label,remainingPercent:value,resetsAt},index)=>{
            const seconds=resetsAt==null?null:resetsAt-now/1000;
            const expired=seconds!==null&&seconds<=0;
            return <li key={index} className={!expired&&value<=15?'quota-low':''}>
              <strong>{label}{!expired&&value<=15?' · 额度不足':''}</strong>
              {expired?<span>等待更新</span>:<>
                <span>剩余 {value>0&&value<.01?'<0.01':percent.format(value)}%</span>
                <progress max="100" value={value} aria-label={group+' '+label+'剩余'}/>
                {seconds==null?<small>未提供重置时间</small>:<time dateTime={new Date(resetsAt*1000).toISOString()}>
                  {time.format(resetsAt*1000)} 重置 · 还剩 {countdown(seconds)}</time>}
              </>}
            </li>;
          })}
        </ul></div>)}
    </div>
    {result?.at&&<small>{result.source||'上次查询'} · {new Date(result.at).toLocaleTimeString('zh-CN')} · 每 5 分钟刷新</small>}
  </section>;
}
