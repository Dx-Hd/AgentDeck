import React, {useEffect, useRef, useState} from 'react';
import {Icon, useProviderName, providerOptions, timeText} from './components.jsx';
import {EffortField, ModelField, effortName, matchingCheck, useVisibleCatalogs} from './ModelChoices.jsx';
import {stepModelDisplay} from './step-model-display.mjs';
import {TransferPreview} from './RunContext.jsx';

export default function RetryModelDialog({request,tools,checks,catalogs,onSubmit,onClose}) {
  const providerName=useProviderName();
  const dialog=useRef(null);
  const {step,run}=request;
  const model=stepModelDisplay(step,{isCurrent:true,providerName,effortName});
  const original=step.requestedProfile || {provider:step.provider,model:step.model || '',effort:step.effort || ''};
  function choiceFor(provider) {
    if(provider===original.provider) return original;
    const checked=checks?.[provider];
    if(matchingCheck(tools.find(t=>t.id===provider),checked)) {
      return {provider,model:checked.model || '',effort:checked.effort || ''};
    }
    return {provider,model:'',effort:''};
  }
  const [choice,setChoice]=useState(()=>{
    const other=tools.find(tool=>tool.id!==original.provider && tool.available && (!tool.access || tool.access.includes(step.access)));
    return choiceFor(other?.id || original.provider);
  });
  const [sending,setSending]=useState(false);
  const [error,setError]=useState('');
  const entry=catalogs.entries[choice.provider];
  const tool=tools.find(item=>item.id===choice.provider);
  const permitted=tool?.available && (!tool.access || tool.access.includes(step.access));
  const check=checks?.[choice.provider];
  const matchesCheck=matchingCheck(tool,check) && check.model===(choice.model || entry?.defaultModel)
    && (choice.effort ? check.effort===choice.effort : !check.requestedEffort);
  const changed=choice.provider!==original.provider || choice.model!==original.model || choice.effort!==original.effort;
  useVisibleCatalogs(catalogs,[choice.provider]);
  useEffect(()=>{
    const element=dialog.current;
    element.showModal();
    return ()=>{if(element.open) element.close();};
  },[]);

  async function submit(event) {
    event.preventDefault();
    if(sending || !changed || !permitted) return;
    setSending(true);
    setError('');
    try {await onSubmit(choice);onClose();}
    catch(err) {setError(String(err?.message || err).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,''));}
    finally {setSending(false);}
  }

  return <dialog ref={dialog} className="editor-dialog retry-dialog" aria-labelledby="retry-model-title" data-testid="retry-model-dialog"
    onCancel={event=>{event.preventDefault();if(!sending)onClose();}}>
    <form onSubmit={submit}>
      <div className="dialog-head"><h2 id="retry-model-title">{request.transfer?'换工具接力':'换模型重试'}</h2><button className="icon-btn" type="button" aria-label="关闭" onClick={onClose} disabled={sending}><Icon name="close"/></button></div>
      <div className="dialog-body">
        {request.transfer?<TransferPreview run={run} step={step} choice={choice}/>:<div className="retry-context"><strong>{step.roleName}</strong><span>{step.access==='write'?'可修改授权文件':'只读'}</span>
          <p>{model.providerLabel} · 请求模型 {model.requestedModelText} · 思考程度 {model.requestedEffortText}</p>
          <p>工具回报模型 {model.actualModelText} · 思考程度 {model.actualEffortText}</p>
          {step.error && <p className="retry-error-text">{step.error}</p>}
        </div>}
        <label className="field">执行工具<select autoFocus value={choice.provider} disabled={sending} data-testid="retry-provider" onChange={e=>setChoice(choiceFor(e.target.value))}>
          {providerOptions(tools).map(p=><option key={p.id} value={p.id} disabled={p.access && !p.access.includes(step.access)}>{providerName(p.id)}</option>)}
        </select></label>
        <fieldset className="retry-fields" disabled={sending}>
          <ModelField entry={entry} current={choice.model} onChange={model=>setChoice({...choice,model,effort:''})} onRetry={()=>catalogs.load(choice.provider,true)} testId="retry-model"/>
          <EffortField entry={entry} model={choice.model} value={choice.effort} onChange={effort=>setChoice({...choice,effort})} testId="retry-effort"/>
        </fieldset>
        {tool && !tool.available && <p className="inline-error">{tool.detail || '请先在「工具连接」配置这个 CLI。'}</p>}
        {matchesCheck && <p className="retry-last-check"><Icon name="clock" size={13}/>这个模型上次实测成功于 {timeText(check.finishedAt)}</p>}
        <p className="retry-scope">{request.transfer?'先结束当前调用，再按原权限从中断处接手。交接时会重新记录已知改动，原验证结果仅供参考。':'这次重试和该步骤委派后的续办会使用所选模型。已完成的交付会带入新会话。'}</p>
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      <div className="dialog-actions"><button type="button" className="subtle" onClick={onClose} disabled={sending}>取消</button>
        <button className="primary" disabled={!permitted || !changed || sending} data-testid="confirm-retry-model">{sending?'正在提交…':request.transfer?'交接给此工具':'用此模型重试'}</button>
      </div>
    </form>
  </dialog>;
}
