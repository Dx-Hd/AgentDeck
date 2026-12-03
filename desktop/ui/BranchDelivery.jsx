import React from 'react';
import {Icon,timeText} from './components.jsx';
import {baselineStates,fileChanges} from './DeliveryReceipt.jsx';
import {Origin,receiptId,useHistoryHit} from './HistoryOrigin.jsx';

const states={pending:'文件待验收',passed:'文件验收通过',failed:'文件验收未通过'};
const reasons={reply:'职位回复后',preview:'更新合并预览',recheck:'手动复查'};
const stamp=value=>new Date(value).toLocaleString('zh-CN',{hour12:false});

export function currentBranchReceipt(step) {
  const attempt=step.attempt || 1;
  return step.branchChecks?.findLast(check=>check.attempt===attempt || check.attempt==null && attempt===1);
}

function Evidence({entry}) {
  const facts=[fileChanges[entry.freshness],entry.bytes!=null && entry.bytes+' B'].filter(Boolean);
  return <div className="branch-evidence">
    {entry.detail && <span>{entry.detail}</span>}
    {facts.length>0 && <small>{facts.join(' · ')}</small>}
    {entry.sha256 && <code>SHA-256 {entry.sha256}</code>}
  </div>;
}

export function BranchChatReceipt({step,runId,onOpen}) {
  if(!step.branchAcceptance) return null;
  const state=currentBranchReceipt(step)?.state || 'pending';
  return <button type="button" className="branch-chat-receipt" data-testid={'parallel-step-receipt-'+step.id} data-state={state}
    onClick={()=>onOpen(runId,step.id)} title="查看本次文件验收与历史记录">
    <Icon name={state==='passed'?'check':state==='failed'?'file':'clock'} size={14}/><strong>{states[state]}</strong>
    <span>{step.branchAcceptance.path}</span><Icon name="chevron" size={12}/>
  </button>;
}

export function BranchReceipt({step,runId,runState,parallel,waiting,busy,onRecheck}) {
  const hit=useHistoryHit('branch-delivery',runId,step.id);
  const spec=step.branchAcceptance;
  if(!spec) return null;
  const checks=step.branchChecks || [],last=currentBranchReceipt(step),state=last?.state || 'pending';
  const baseline=step.branchBaseline;
  const canRecheck=state==='failed' && step.state==='failed' && step.failure?.kind==='delivery' && Number.isInteger(step.attempt) &&
    step.branchProviderAttempt===step.attempt && parallel.prepared && ['completed','failed'].includes(runState) &&
    !['applying','applied','discarded'].includes(parallel.state);
  return <section className="branch-receipt" data-testid={'parallel-branch-receipt-'+step.id} data-state={state} aria-label="职位文件验收">
    <div className="branch-receipt-heading"><strong>{states[state]}</strong>
      {last?.checkedAt && <time title={stamp(last.checkedAt)}>{timeText(last.checkedAt)}</time>}</div>
    <code className="branch-file">{hit && !hit.recordId && hit.valuePath.at(-1)==='path'?<Origin hit={hit} record={step} anchor="step"/>:spec.path}</code>
    <span>{spec.freshness==='changed'?'本轮新建或内容有变':'只需文件存在'}</span>
    {spec.contains && <span>须包含<span className="branch-required-text">「{hit && !hit.recordId && hit.valuePath.at(-1)==='contains'?<Origin hit={hit} record={step} anchor="step"/>:spec.contains}」</span></span>}
    {hit && !hit.recordId && !['path','contains'].includes(hit.valuePath.at(-1)) && <Origin hit={hit} record={step} anchor="step"/>}
    {last?<Evidence entry={last}/>:step.state==='failed' && <span>本次执行尚无文件验收记录。</span>}
    {(checks.length>0 || baseline) && <details className="branch-history" open={hit?.recordId?true:undefined} data-testid={'parallel-branch-history-'+step.id}>
      <summary>验收记录 · {checks.length} 次</summary>
      {baseline && <div className="branch-baseline"><strong>派活前</strong><span>{baselineStates[baseline.state] || '未记录'}</span>
        {baseline.sha256 && <code>SHA-256 {baseline.sha256}</code>}</div>}
      {checks.length>0 && <ol>{checks.map((entry,index)=><li key={index} data-state={entry.state}>
        <strong>第 {entry.attempt || 1} 次执行 · {states[entry.state]}</strong>
        <small>{[reasons[entry.reason],entry.checkedAt && stamp(entry.checkedAt)].filter(Boolean).join(' · ')}</small>
        {hit?.recordId===receiptId(entry,index)?<Origin hit={hit} record={entry} anchor="branchReceipt" as="pre"/>:<Evidence entry={entry}/>}
      </li>)}</ol>}
    </details>}
    {canRecheck && <button type="button" className="subtle small-button" data-testid={'parallel-recheck-branch-'+step.id}
      disabled={waiting} title="读取职位副本中的文件并更新验收记录" onClick={()=>onRecheck(step)}>
      <Icon name="verify" size={13}/>{busy?'正在复查…':'复查交付文件'}</button>}
  </section>;
}

export function CombinedDeliveries({check,branches,steps,hit}) {
  if(!check.deliveries?.length) return null;
  return <section className="combined-deliveries" data-testid={'parallel-deliveries-'+check.id}><h4>各目标的交付文件</h4>
    <ul>{check.deliveries.map(entry=>{
      const index=branches.findIndex(branch=>branch.id===entry.stepId);
      const prefix=index<0?'':'目标 '+(index+1)+' · ';
      const required=steps.find(step=>step.id===entry.stepId)?.branchAcceptance?.contains;
      return <li key={entry.stepId} data-testid={'parallel-delivery-'+check.id+'-'+entry.stepId} data-state={entry.state}>
        <strong>{prefix}{entry.roleName} · {states[entry.state]}</strong><code className="branch-file">{entry.path}</code>
        {entry.state==='failed' && required && <span className="branch-required-text">须包含「{required}」</span>}
        {hit && hit.stepId===entry.stepId?<Origin hit={hit} record={entry} anchor="combinedDelivery" as="pre"/>:<Evidence entry={entry}/>}
      </li>;
    })}</ul>
  </section>;
}
