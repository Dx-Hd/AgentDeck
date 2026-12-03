import React, {useState} from 'react';
import {Icon} from './components.jsx';
import {EffortField, ModelField, effortName, modelName} from './ModelChoices.jsx';

const samePath=(a,b)=>String(a || '').replaceAll('/','\\').toLowerCase()===String(b || '').replaceAll('/','\\').toLowerCase();
const statusNames={checking:'实测中',passed:'上次实测成功',failed:'上次实测失败',cancelled:'上次实测已停止',interrupted:'上次实测中断'};

export default function ConnectionCheck({provider,tool,roles,check,catalogs,onCheck,onCancel,pending}) {
  const preferred=roles.find(role=>role.enabled!==false&&role.provider===provider);
  const [choice,setChoice]=useState(()=>({model:check?.requestedModel ?? preferred?.model ?? '',effort:check?.requestedEffort ?? preferred?.effort ?? ''}));
  const entry=catalogs.entries[provider];
  const checking=check?.status==='checking';
  const matches=check && samePath(check.binary,tool?.path) && (!tool?.revision || check.adapterRevision===tool.revision) && check.requestedModel===choice.model && check.requestedEffort===choice.effort
    && (choice.model || !entry?.defaultModel || check.model===entry.defaultModel);
  const state=checking?'checking':matches?check.status:'untested';
  const time=check?.finishedAt?new Date(check.finishedAt).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}):'';
  if(!tool?.available) return <section className="connection-check"><h3>模型连接实测</h3><p className="failure-hint">请先完成上方 CLI 配置，再实测模型回复。</p></section>;
  return <section className="connection-check" data-testid={'connection-'+provider} aria-label="模型连接实测">
    <div className="connection-heading"><h3>模型连接实测</h3><span className={'connection-state '+state} role="status">{matches||checking?statusNames[check.status]:'当前选择未实测'}</span></div>
    <fieldset className="connection-fields" disabled={checking||pending}>
      <ModelField entry={entry} current={choice.model} configured={roles.filter(r=>r.provider===provider).map(r=>r.model)}
        onChange={model=>setChoice({model,effort:''})} onRetry={()=>catalogs.load(provider,true)} testId={'check-model-'+provider} label="实测模型"/>
      <EffortField entry={entry} model={choice.model} value={choice.effort} onChange={effort=>setChoice({...choice,effort})} testId={'check-effort-'+provider}/>
    </fieldset>
    <div className="connection-action"><p>在临时目录发送一条极短请求。在线模型会使用账号额度。</p>
      {checking?<button className="subtle small-button" type="button" onClick={()=>onCancel(provider)} data-testid={'cancel-check-'+provider}><Icon name="stop" size={13}/>停止实测</button>
        :<button className="primary small-button" type="button" disabled={pending||!tool?.available} onClick={()=>onCheck({provider,...choice})} data-testid={'check-'+provider}><Icon name="plug" size={13}/>{matches?'重新实测':'开始实测'}</button>}
    </div>
    {check && <div className={'connection-result '+(matches?check.status:'previous')} data-testid={'check-result-'+provider} aria-live="polite">
      <div className="connection-result-heading"><strong>{matches||checking?check.title:'上次记录 · '+modelName(entry,check.model)}</strong>{time&&<time dateTime={new Date(check.finishedAt).toISOString()}>{time}</time>}</div>
      {!checking&&<p className="connection-result-meta">{modelName(entry,check.model)}{check.effort?' · '+effortName(check.effort):''}{check.durationMs!==undefined?' · '+(check.durationMs/1000).toFixed(1)+' 秒':''}</p>}
      <p>{!matches&&!checking?'CLI 或模型选择已变化，请实测当前选择。':check.hint}</p>
      {check.error&&<details className="connection-error"><summary>服务返回信息</summary><pre>{check.error}</pre></details>}
    </div>}
  </section>;
}
