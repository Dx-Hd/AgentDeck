import React, {useLayoutEffect, useRef, useState} from 'react';

const messages={
  'login-required':'请在「工具连接」中用「打开登录」登录 ChatGPT 账户，再刷新额度。',
  unsupported:'当前 Codex CLI 不支持读取额度。更新或选择新版 CLI 后可重试。',
  invalid:'Codex 未返回有效的额度窗口，请刷新重试。',
  unavailable:'当前 Codex CLI 路径不可用。请重新检测或选择 CLI 文件。',
  timeout:'读取 Codex 额度超时，请刷新重试。',
  failed:'暂时无法读取 Codex 额度，请刷新重试。',
};
const resetFormat=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false});
const percentFormat=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:10});

function windowLabel(minutes, index, total) {
  if(!minutes) return total===1?'账户额度':`额度窗口 ${index+1}`;
  if(minutes%1440===0) return `${minutes/1440} 天额度`;
  if(minutes%60===0) return `${minutes/60} 小时额度`;
  return `${minutes} 分钟额度`;
}

export default function CodexRateLimits({path,pending,api,onReading,initialReading}) {
  const request=useRef(null);
  const [result,setResult]=useState(()=>initialReading?{status:'ready',windows:initialReading.windows}:{status:'idle'});
  const {status,windows}=result;
  useLayoutEffect(()=>()=>{
    const id=request.current;
    request.current=null;
    if(id) api.cancelCodexRateLimits(id).catch(()=>{});
  },[api]);

  async function read() {
    if(request.current || !path || pending) return;
    const id=crypto.randomUUID();
    request.current=id;
    onReading?.(null);
    setResult({status:'loading'});
    let response;
    try {response=await api.readCodexRateLimits({id,path});}
    catch {response={status:'failed'};}
    if(request.current!==id) return;
    request.current=null;
    if(response.status==='ready') onReading?.({path,windows:response.windows,at:Date.now()});
    setResult(response.status==='cancelled'?{status:'idle'}:response);
  }

  return <section className="connection-check" aria-label="Codex 账户额度" data-testid="codex-rate-limits" data-state={status}>
    <div className="connection-heading"><h3>账户额度</h3>
      <button type="button" className="subtle small-button" disabled={!path || pending || status==='loading'}
        onClick={read} data-testid="read-codex-rate-limits">{status==='loading'?'正在读取…':status==='idle'?'读取额度':'刷新额度'}</button>
    </div>
    <div role="status" aria-live="polite">
      {messages[status] && <p className="connection-result failed">{messages[status]}</p>}
      {status==='ready' && <ul className="connection-result codex-rate-windows">
        {windows.map(({kind,remainingPercent,windowDurationMins,resetsAt},index)=><li key={kind}>
          <strong>{windowLabel(windowDurationMins,index,windows.length)}</strong>
          <span>剩余 {percentFormat.format(remainingPercent)}%</span>
          {resetsAt!=null && <time dateTime={new Date(resetsAt*1000).toISOString()}>重置于 {resetFormat.format(resetsAt*1000)}</time>}
        </li>)}
      </ul>}
    </div>
  </section>;
}
