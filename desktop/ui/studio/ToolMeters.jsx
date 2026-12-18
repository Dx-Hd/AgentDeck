import React,{useEffect,useState} from 'react';
import PluginDialog from '../PluginDialog.jsx';
import CodexRateLimits from '../CodexRateLimits.jsx';
import AntigravityQuotaStatus from '../AntigravityQuotaStatus.jsx';
import ModelIcon from './ModelIcon.jsx';
import {accountRemaining} from './studio-view.mjs';

const percent=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
const format=value=>value>0 && value<.01?'<0.01%':percent.format(value)+'%';

function Meter({tool,reading}) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    if(!reading) return;
    setNow(Date.now());
    const id=setInterval(()=>setNow(Date.now()),30000);
    return ()=>clearInterval(id);
  },[reading]);
  const value=accountRemaining(reading,tool.path,now);
  const label=value==null?(tool.available?'已检测':'未就绪'):format(value);
  const hint=value==null?label+' · 未获取剩余额度':
    '各窗口最低剩余 '+label+' · 读取于 '+new Date(reading.at).toLocaleString('zh-CN');
  return <span className="studio-meter" title={tool.name+' · '+hint}>
    <span className="studio-ring">
      <ModelIcon provider={tool.id} size={14}/>
      <svg viewBox="0 0 30 30" aria-hidden="true">
        <circle cx="15" cy="15" r="13" fill="none" stroke="currentColor" strokeWidth="2" opacity=".18"/>
        {value!=null && <circle cx="15" cy="15" r="13" pathLength="100" strokeDasharray={value+' 100'}
          fill="none" stroke="currentColor" strokeWidth="2" transform="rotate(-90 15 15)"/>}
      </svg>
    </span>
    <span>{value==null?tool.name:label}</span>
    {value==null && <i aria-label={label} className={tool.available?'detected':''}/>}
  </span>;
}

export default function ToolMeters({api,tools,reading,onReading,checks,catalogs,onTools,pending}) {
  const [open,setOpen]=useState(false);
  const codex=tools.find(tool=>tool.id==='codex');
  const other=tools.filter(tool=>tool!==codex);
  if(!tools.length) return null;
  const visible=(codex?[codex,...other]:other).slice(0,3);
  return <>
    <button type="button" data-testid="studio-meters" className="studio-meters" aria-haspopup="dialog"
      aria-label="工具状态与剩余额度" onClick={()=>setOpen(true)}>
      {visible.map(tool=><Meter key={tool.id} tool={tool} reading={tool===codex?reading:null}/>)}
      {tools.length>visible.length && <small>+{tools.length-visible.length}</small>}
    </button>
    {open && <PluginDialog testId="studio-usage" title="工具与额度" onClose={()=>setOpen(false)}
      actions={<button className="subtle small-button" type="button" onClick={()=>{setOpen(false);onTools();}}>工具连接</button>}>
      <div className="studio-tool-list">{tools.map(tool=><div key={tool.id}>
        <ModelIcon provider={tool.id}/><strong>{tool.name}</strong>
        <span>{tool.available?'已检测到 CLI':'CLI 未就绪'}</span>
      </div>)}</div>
      {codex && api?.readCodexRateLimits && <>
        <p>Codex 显示上次手动读取时各窗口的最低剩余比例。</p>
        <CodexRateLimits key={codex.path} path={codex.path} pending={pending} api={api} onReading={onReading}
          initialReading={accountRemaining(reading,codex.path,Date.now())==null?null:reading}/>
      </>}
      {other.some(tool=>tool.id==='antigravity') && <AntigravityQuotaStatus api={api} catalogs={catalogs} active check={checks?.antigravity}/>}
    </PluginDialog>}
  </>;
}
