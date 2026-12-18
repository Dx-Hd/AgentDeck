import React, {useState} from 'react';
import {Icon, isActive} from './components.jsx';
import {conditionLines} from './DeliveryConditions.jsx';
import {Origin,receiptId,useHistoryHit} from './HistoryOrigin.jsx';
import ChecklistReceipt from './ChecklistReceipt.jsx';

export const baselineStates={present:'已有文件',missing:'文件尚不存在',unreadable:'无法读取文件'};
export const fileChanges={created:'本轮新建',changed:'内容已变更',unchanged:'内容未变化',missing:'文件缺失',unknown:'无法判断变化'};
const scopeNames={file:'文件',reply:'最终答复'};
export const deliveryScope=scopes=>(scopes || []).map(scope=>scopeNames[scope]).filter(Boolean).join('和');

function FileChange({baseline,last,active}) {
  return <dl className="delivery-freshness">
    <div data-testid="delivery-baseline"><dt>派活前的文件</dt><dd title={baseline?.detail || undefined}>{baselineStates[baseline?.state] || (active?'等待读取':'未记录')}
      {baseline?.bytes!=null && <span> · {baseline.bytes} B</span>}
      {baseline?.sha256 && <code title={'SHA-256 '+baseline.sha256}>SHA-256 {baseline.sha256.slice(0,12)}…</code>}</dd></div>
    <div data-testid="delivery-change"><dt>本轮文件变化</dt><dd>{fileChanges[last?.freshness] || (last?'未记录':'等待验收')}
      {last?.bytes!=null && <span> · {last.bytes} B</span>}
      {last?.sha256 && <code title={'SHA-256 '+last.sha256}>SHA-256 {last.sha256.slice(0,12)}…</code>}</dd></div>
  </dl>;
}

function Remediation({runId,last,targets,pending,onRemediate}) {
  const [choice,setChoice]=useState('');
  const selected=targets.some(item=>item.stepId===choice)?choice:'';
  return <>
    <label className="delivery-target">补交职位
      <select aria-label="补交职位" value={selected} disabled={pending} onChange={e=>setChoice(e.target.value)} data-testid="delivery-remediate-role">
        <option value="">按失败项分派</option>
        {targets.map(item=><option key={item.stepId} value={item.stepId}>{item.roleName} · {deliveryScope(item.scopes) || (item.access==='write'?'文件与答复':'答复')}</option>)}
      </select>
    </label>
    <button type="button" className="delivery-remediate" disabled={pending} data-testid="delivery-remediate"
      onClick={()=>onRemediate(runId,selected || undefined,last.checkedAt)}><Icon name="retry" size={13}/>本轮补交</button>
  </>;
}

export default function DeliveryReceipt({run,onCheck,onRemediate,onFile,onVerification,onInspect,onVerifyCriteria,pending,isLatest}) {
  const hit=useHistoryHit('delivery',run.id);
  const spec=run.acceptance || run.source?.acceptance;
  if(!spec && !hit) return null;
  if(!spec) return <section className="file-receipt"><Origin hit={hit} record={run} anchor="run" as="pre"/></section>;
  if(spec.version===1 && Array.isArray(spec.items)) return <ChecklistReceipt run={run} hit={hit}
    onCheck={onCheck} onRemediate={onRemediate} onVerifyCriteria={onVerifyCriteria} onVerification={onVerification}
    onInspect={onInspect} onFile={onFile} pending={pending} isLatest={isLatest} fileChanges={fileChanges}/>;
  const checks=run.deliveryChecks || [];
  const last=checks.at(-1);
  const actions=run.deliveryActions;
  const active=isActive(run.state);
  const cliFailed=(run.steps || []).some(step=>['failed','interrupted','cancelled'].includes(step.state));
  const targets=actions?.targets || [];
  const mayRemediate=Boolean(last && actions?.canRemediate && targets.length && onRemediate);
  const mayRecheck=Boolean(last && spec.path && onCheck && (actions?actions.canRecheck:!active && !cliFailed));
  const subject=spec.replyContains?(spec.path?'交付':'答复'):'文件';
  const remedial=active && run.steps?.some(step=>step.deliveryRemediation && isActive(step.state));
  const title=remedial?'正在补交':last?subject+'验收'+(last.state==='passed'?'通过':'未通过'):active?'等待交付验收':'尚未执行交付验收';
  const tone=remedial || !last?'delivery-pending':last.state==='passed'?'pass':'fail';
  const details=conditionLines(spec);
  const fileObserved=last?.fileState==='passed' || Boolean(last?.sha256);
  return <section className="file-receipt" data-testid="delivery-receipt" aria-label="交付验收">
    <div className="file-receipt-head"><strong className={tone}><Icon name={tone==='pass'?'check':tone==='fail'?'file':'clock'} size={15}/>{title}</strong>
      {mayRecheck && <button type="button" disabled={pending} data-testid="recheck-delivery" onClick={()=>onCheck(run.id)}>重新核验文件</button>}</div>
    {spec.path && (fileObserved && onFile?<button type="button" className="delivery-file" data-testid="delivery-open-file" disabled={pending} onClick={()=>onFile(spec.path)} title="在资源管理器中定位此文件">
      <Icon name="folder" size={13}/><code>{spec.path}</code>
    </button>:<code>{spec.path}</code>)}
    {last?.detail && <p>{last.detail}</p>}
    {(spec.freshness==='changed' || run.deliveryBaseline) && <FileChange baseline={run.deliveryBaseline} last={last} active={active}/>}
    {mayRemediate && <div className="delivery-actions"><Remediation key={last.checkedAt} runId={run.id} last={last} targets={targets} pending={pending} onRemediate={onRemediate}/></div>}
    {isLatest && !active && cliFailed && <p>可在出错的步骤上重试，完成后继续验收。</p>}
    {isLatest && !active && !cliFailed && last?.state==='failed' && actions && !targets.length && <p>本轮没有可处理该失败项的职位。</p>}
    <details open={hit?true:undefined}><summary>{last?'查看验收记录':'查看验收条件'}</summary>
      <div className="delivery-requirements">{hit && !hit.recordId?<Origin hit={hit} record={run} anchor="run"/>:details.map((line,i)=><span key={i}>{line}</span>)}</div>
      {run.deliveryBaseline?.sha256 && <p><code>派活前 SHA-256 {run.deliveryBaseline.sha256}</code></p>}
      {checks.length>0 && <ol>{checks.map((entry,i)=><li key={i}>
        <span>{new Date(entry.checkedAt).toLocaleString('zh-CN',{hour12:false})} · {entry.state==='passed'?'通过':'未通过'}</span>
        <span>{hit?.recordId===receiptId(entry,i)?<Origin hit={hit} record={entry} anchor="delivery"/>:entry.detail}{entry.bytes!=null?' '+entry.bytes+' B':''}</span>
        {entry.freshness && <span>{fileChanges[entry.freshness] || entry.freshness}</span>}
        {entry.sha256 && <code>文件 SHA-256 {entry.sha256}</code>}
        {entry.replySHA256 && <code>答复 SHA-256 {entry.replySHA256}</code>}
      </li>)}</ol>}
    </details>
  </section>;
}
