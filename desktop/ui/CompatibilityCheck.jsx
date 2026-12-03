import React, {useRef, useState} from 'react';
import {Icon} from './components.jsx';
import {EffortField, ModelField, modelName, effortName} from './ModelChoices.jsx';

const summary={checking:'自测中',passed:'全部通过',partial:'部分项目未验证',failed:'自测失败',cancelled:'已停止',interrupted:'自测中断'};
const checkLabels={waiting:'等待',checking:'进行中',passed:'通过',failed:'失败',skipped:'未验证'};

export default function CompatibilityCheck({provider,tool,roles,catalogs,result,api}) {
  const initial=roles.find(role=>role.provider===provider && role.enabled!==false);
  const [choice,setChoice]=useState(()=>({model:result?.requestedModel ?? initial?.model ?? '',effort:result?.requestedEffort ?? initial?.effort ?? ''}));
  const [busy,setBusy]=useState(false),[stopping,setStopping]=useState(false),[error,setError]=useState('');
  const starting=useRef(false),cancelling=useRef(false);
  const entry=catalogs.entries[provider];
  const checking=result?.state==='checking';
  const normalizePath=value=>String(value || '').replaceAll('/','\\').toLowerCase();
  const selectedResult=result && (result.requestedModel || '')===choice.model && (result.requestedEffort || '')===choice.effort &&
    (!result.binary || normalizePath(result.binary)===normalizePath(tool.path)) && (!tool.revision || result.adapterRevision===tool.revision);
  async function submit(cancel=false) {
    const lock=cancel?cancelling:starting;
    if(lock.current) return;
    lock.current=true;
    const pending=cancel?setStopping:setBusy;
    pending(true);setError('');
    try {
      if(cancel) await api.compatibilityCancel(provider);
      else await api.compatibilityCheck({provider,...choice});
    } catch(problem) {
      setError(String(problem?.message || problem).replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,''));
    } finally {lock.current=false;pending(false);}
  }
  const state=result?.state;
  return <section className="connection-check compatibility" aria-label="CLI 兼容性自测" data-testid={'compatibility-'+provider}>
    <div className="connection-heading"><h3>CLI 兼容性自测</h3><span role="status" className={'connection-state '+(state || '')}
      data-state={state || 'untested'} data-testid={'compatibility-state-'+provider}>{state && !checking && !selectedResult?'上次自测 · ':''}{state?summary[state] || state:'尚未自测'}</span></div>
    <p className="compatibility-note">在独立临时目录使用只读权限，检查模型目录、权限、文件读取和停止请求。在线模型会使用账号额度。</p>
    {tool.available && <fieldset className="connection-fields" disabled={busy || checking}>
      <ModelField entry={entry} current={choice.model} configured={roles.filter(role=>role.provider===provider).map(role=>role.model)}
        onChange={model=>setChoice({model,effort:''})} onRetry={()=>catalogs.load(provider,true)} testId={'compatibility-model-'+provider} label="自测模型"/>
      <EffortField entry={entry} model={choice.model} value={choice.effort} onChange={effort=>setChoice({...choice,effort})} testId={'compatibility-effort-'+provider}/>
    </fieldset>}
    <div className="connection-action compatibility-action">
      {checking?<button type="button" className="subtle small-button" data-testid={'compatibility-cancel-'+provider} disabled={stopping} onClick={()=>submit(true)}><Icon name="stop" size={13}/>{stopping?'正在停止…':'停止自测'}</button>
        :<button type="button" className="subtle small-button" data-testid={'compatibility-start-'+provider} disabled={busy || !tool.path && !tool.available} onClick={()=>submit()}><Icon name="check" size={14}/>{busy?'正在启动…':result?'重新自测':'开始自测'}</button>}
      {!tool.path && !tool.available && <span>选择 CLI 文件后即可开始。</span>}
    </div>
    {error && <p role="alert" className="inline-error">{error}</p>}
    {result && <div className="compatibility-record">
      <p>{selectedResult?'本次记录':'上次自测'} · {modelName(entry,result.model || result.requestedModel)}{result.effort?' · '+effortName(result.effort):''}
        {result.finishedAt && <> · <time>{new Date(result.finishedAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false})}</time></>}</p>
      <ol className="compatibility-checks">{(result.checks || []).map(check=><li key={check.id} data-state={check.state} data-testid={'compatibility-check-'+provider+'-'+check.id}>
        <div><span>{check.label}</span><strong>{checkLabels[check.state] || check.state}</strong></div>{check.detail && <small>{check.detail}</small>}
      </li>)}</ol>
    </div>}
  </section>;
}
