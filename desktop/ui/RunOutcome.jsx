import React from 'react';
import {Icon} from './components.jsx';
import './run-outcome.css';

// A receipt may cover the browser without covering project tests. Keep the
// scope in every visible label, even when only one chip fits on a line.
export default function RunOutcome({outcome,onOpen,shown=[],runId,board=false}) {
  if(!outcome) return null;
  return <>
    {outcome.items.map((item,index)=>{
      if(item.recordId && shown.includes(item.recordId) || board && item.kind==='review' && item.state!=='passed') return null;
      const key=item.kind+index;
      const clickable=onOpen && ['browser','test'].includes(item.kind);
      const attrs={className:'outcome-item','data-state':item.state,'data-testid':'outcome-'+runId+'-'+key};
      if(!clickable) return <span key={key} {...attrs}>{item.label}</span>;
      const action=item.state==='missing'?'查看验证项':item.state==='failed'?'查看失败日志':'查看验证记录';
      return <button type="button" key={key} {...attrs} title={[item.scriptId,action].filter(Boolean).join(' · ')}
        onClick={()=>onOpen(item)}>{board && item.state==='missing'?item.name+' · 暂无验证回执':item.label}
        {item.required && item.state!=='passed' && <span> · {item.state==='missing'?'去补测':action}</span>}
        <Icon name="chevron" size={12}/>
      </button>;
    })}
  </>;
}
