import React,{useState} from 'react';
import {isActive} from './components.jsx';
import {Origin,receiptId} from './HistoryOrigin.jsx';
import {localVerificationUrl,verificationSteps} from './verification-view.mjs';
import {browserStepActionLabel} from '../core/browser-steps.cjs';
import {checklistView} from '../core/final-delivery-view.cjs';

const kinds={file:'文件',reply:'最终答复',test:'项目测试',browser:'浏览器',manual:'人工确认'};
const labels={passed:'通过',failed:'失败',unverified:'待核验'};
const tones={passed:'pass',failed:'fail',unverified:'delivery-pending'};
const time=value=>value==null?'未记录时间':new Date(value).toLocaleString('zh-CN',{hour12:false});
const workspaceVersion=evidence=>evidence.workspaceVersion || (/^[a-f0-9]{64}$/i.test(evidence.workspace)?evidence.workspace:null);

function viewAt(run,index) {
  return index===(run.deliveryChecks?.length || 0)-1?checklistView(run):
    checklistView({acceptance:run.acceptance ?? run.source?.acceptance,deliveryChecks:[run.deliveryChecks[index]]});
}

function sameConfiguration(item,record) {
  if(record.kind!==item.kind || record.namedDraft || record.draftVersion) return false;
  if(item.kind==='test') return Boolean(item.scriptId && item.scriptId===record.scriptId);
  const steps=verificationSteps(item.steps);
  return Boolean(item.url && item.url===record.url && steps &&
    JSON.stringify(steps)===JSON.stringify(verificationSteps(record.steps)));
}

function TimingCard({run,item,result,onVerification}) {
  if(!['test','browser'].includes(item.kind) || !result?.verificationId) return null;
  const previous=run.deliveryChecks.findLast((check,index)=>index<run.deliveryChecks.length-1 &&
    Array.isArray(check.items) && check.items.some(entry=>
      entry?.id===item.id && entry.verificationId && entry.verificationId!==result.verificationId));
  if(!previous) return null;
  const prior=previous.items.filter(entry=>entry?.id===item.id);
  const samples=[prior.length===1?prior[0]:null,result].map(evidence=>{
    const records=run.verifications?.filter(record=>record?.id===evidence?.verificationId);
    if(!evidence || records?.length!==1) return null;
    const [record]=records;
    const {startedAt,finishedAt,state}=record;
    if(!['passed','failed'].includes(state) || state!==evidence.state ||
      !Number.isFinite(startedAt) || !Number.isFinite(finishedAt) || finishedAt<startedAt) return null;
    return {record,evidence,elapsed:finishedAt-startedAt};
  });
  const [before,after]=samples;
  const reason=!before || !after?'缺少完整验证回执或有效时间':
    !samples.every(sample=>sameConfiguration(item,sample.record))?'验证配置不同':
    before.record.finishedAt>after.record.startedAt?'验证时间重叠或顺序异常':'';
  const delta=reason?null:after.elapsed-before.elapsed;
  return <section className="checklist-timing" data-testid={'checklist-timing-'+item.id} data-comparable={!reason}>
    <strong>验证耗时对比</strong>
    {reason?<p>{reason}，不可比。</p>:<>
      <span>同配置 · 样本数 2（前后各 1 次）</span>
      {samples.map(({record,evidence,elapsed},index)=><div key={record.id}>
        <span>{index?'本次':'上次'} · {labels[record.state]} · <b>{elapsed} 毫秒</b></span>
        {onVerification && <button type="button" onClick={()=>onVerification(run.id,record.id)}
          data-testid={'checklist-timing-'+(index?'after-':'before-')+item.id}>查看回执</button>}
        <small>工作区版本 <code>{workspaceVersion(evidence) || '未记录'}</code></small>
      </div>)}
      <p>耗时差（本次 − 上次）：{delta>0?'+':''}{delta} 毫秒。仅比较验证耗时，不代表性能提升。</p>
    </>}
  </section>;
}

export function ChecklistSources({run,recordId}) {
  const checks=run?.deliveryChecks || [];
  const spec=run?.acceptance ?? run?.source?.acceptance;
  if(spec?.version!==1 || !Array.isArray(spec.items) || !recordId) return null;
  const sources=[];
  checks.forEach((check,index)=>{
    if(!Array.isArray(check.items) || !check.items.some(item=>item?.verificationId===recordId)) return;
    for(const {condition,evidence,state} of viewAt(run,index).items) {
      if(evidence?.verificationId!==recordId) continue;
      sources.push(<p key={index+'-'+condition.id} className="verify-note" data-item-id={condition.id}>
        {index===checks.length-1?'当前清单':'历史清单'} · {condition.text} · {labels[state]} · {time(check.checkedAt)}
        {evidence.attempt!=null && <> · 第 {evidence.attempt} 次尝试</>}
        {typeof evidence.workspace==='string' && evidence.workspace!==workspaceVersion(evidence) && <> · <code className="checklist-workspace">{evidence.workspace}</code></>}
        {workspaceVersion(evidence) && <> · 工作区版本 <code className="checklist-workspace">{workspaceVersion(evidence)}</code></>}
      </p>);
    }
  });
  return sources.length?<div data-testid={'verification-checklist-'+recordId}>{sources.reverse()}</div>:null;
}

function Target({item,onFile,pending}) {
  if(item.kind==='file') return <div>
    {onFile && item.path?<button type="button" className="delivery-file" disabled={pending}
      data-testid={'checklist-file-'+item.id} onClick={()=>onFile(item.path)} title="在资源管理器中定位当前文件">
      定位文件 <code>{item.path}</code></button>:<code>{item.path}</code>}
    {item.freshness==='changed'?' · 本轮新建或改动':' · 文件存在'}
    {item.contains && <div>包含 <code>{item.contains}</code></div>}
  </div>;
  if(item.kind==='reply') return <div>答复包含 <code>{item.replyContains}</code></div>;
  if(item.kind==='test') return <div>脚本 <code>{item.scriptId}</code></div>;
  if(item.kind==='browser') return <details>
    <summary><code>{item.url}</code> · {item.steps?.length || 0} 个步骤</summary>
    <ol>{item.steps?.map((step,index)=><li key={index}>{browserStepActionLabel(step.action)} <code>{step.selector}</code>
      {step.action!=='click' && <> · <code>{JSON.stringify(step.value)}</code></>}</li>)}</ol>
  </details>;
  return null;
}

function Evidence({item,result,run,onVerification,onInspect,fileChanges,historical}) {
  if(!result) return <p>尚无本项核验记录</p>;
  const {verificationId,replyStepId,workspace,attempt}=result;
  const version=workspaceVersion(result);
  const record=verificationId && ['test','browser'].includes(item.kind) &&
    run.verifications?.find(entry=>entry.id===verificationId && entry.kind===item.kind);
  const step=replyStepId && item.kind==='reply' && run.steps?.find(entry=>entry.id===replyStepId);
  return <>
    {result.detail && <p>{result.detail}</p>}
    {result.manualNote && <p>人工备注：{result.manualNote}</p>}
    {result.freshness && <p>{fileChanges[result.freshness] || result.freshness}</p>}
    {(attempt!=null || workspace) && <p>{attempt!=null && <>第 {attempt} 次尝试 · </>}
      {typeof workspace==='string' && workspace!==version?workspace:workspace?.path || '未记录工作区路径'}</p>}
    {(version || result.sha256 || result.replySHA256) && <details>
      <summary>查看版本依据</summary>
      {version && <p>工作区版本：<code>{version}</code></p>}
      {result.sha256 && <p>文件 SHA-256 <code>{result.sha256}</code></p>}
      {result.replySHA256 && <p>答复 SHA-256 <code>{result.replySHA256}</code></p>}
    </details>}
    {verificationId && (record && onVerification?<button type="button" data-testid={historical?undefined:'checklist-verification-'+result.id}
      onClick={()=>onVerification(run.id,verificationId)}>查看原回执 · {verificationId}</button>:<p>回执 {verificationId}（不可用）</p>)}
    {replyStepId && (step && onInspect?<button type="button" data-testid={historical?undefined:'checklist-reply-'+result.id}
      onClick={()=>onInspect(run.id,replyStepId)}>查看答复步骤 · {step.roleName || replyStepId}</button>:<p>答复步骤 {replyStepId}（不可用）</p>)}
  </>;
}

function ManualDecision({item,pending,submit}) {
  const [note,setNote]=useState('');
  return <div className="checklist-manual">
    <label>人工核验备注（必填）<textarea rows={2} required maxLength={1000} value={note} disabled={pending}
      data-testid={'checklist-note-'+item.id} onChange={event=>setNote(event.target.value)}/></label>
    {['passed','failed'].map(state=><button type="button" key={state} disabled={pending || !note.trim()}
      data-testid={'checklist-manual-'+state+'-'+item.id}
      onClick={()=>submit({itemId:item.id,state,note:note.trim()})}>确认{labels[state]}</button>)}
  </div>;
}

function ItemActions({item,state,run,pending,onCheck,onRemediate,onVerifyCriteria,checkedAt}) {
  const actions=run.deliveryActions;
  const targets=state==='failed' && actions.canRemediate===true && onRemediate?
    actions.targets?.filter(target=>target.itemId===item.id && target.stepId):[];
  const configured=item.kind==='test' && item.scriptId || item.kind==='browser' && localVerificationUrl(item.url) &&
    ['assertCount','assertText'].includes(verificationSteps(item.steps)?.at(-1)?.action);
  const verify=state!=='passed' && configured && actions.canRecheck===true && onVerifyCriteria;
  const manual=item.kind==='manual' && actions.canRecheck===true && onCheck;
  if(!manual && !verify && !targets?.length) return null;
  return <div className="delivery-actions">
    {manual && <ManualDecision item={item} pending={pending} submit={decision=>onCheck(run.id,checkedAt,decision)}/>}
    {verify && <button type="button" disabled={pending} data-testid={'checklist-verify-'+item.id}
      onClick={()=>onVerifyCriteria(run.id,checkedAt,item.id)}>按配置补测</button>}
    {targets?.map(target=><button type="button" key={target.stepId} className="delivery-remediate" disabled={pending}
      data-testid={'checklist-remediate-'+item.id+'-'+target.stepId}
      onClick={()=>onRemediate(run.id,target.stepId,checkedAt,item.id)}>退回{target.roleName || target.stepId}返工</button>)}
  </div>;
}

export default function ChecklistReceipt({run,hit,isLatest,pending,onCheck,onRemediate,onVerifyCriteria,...links}) {
  const checks=run.deliveryChecks || [];
  const last=checks.at(-1);
  const editable=!isActive(run.state) && Number.isFinite(last?.checkedAt) && run.deliveryActions;
  const [showHistory,setShowHistory]=useState(false);
  function renderCheck(check,index,historical) {
    const {items:rows,state:overall,detail}=viewAt(run,index);
    return <div data-state={overall} data-testid={historical?'checklist-history-'+index:'checklist-current'}>
      <div className="file-receipt-head">
        <strong className={tones[overall]}>{historical?'历史核验':'验收清单'} · {labels[overall]}</strong>
        {check && <span>{time(check.checkedAt)}</span>}
        {!historical && editable?.canRecheck===true && onCheck && <button type="button" disabled={pending}
          data-testid="recheck-delivery" onClick={()=>onCheck(run.id,last.checkedAt)}>重新核验清单</button>}
      </div>
      {check && hit?.recordId===receiptId(check,index)?<Origin hit={hit} record={check} anchor="delivery"/>:
        check && <p>{overall===check.state && check.detail || detail}</p>}
      {rows.map(({condition:item,evidence:result,state})=><article key={item.id} className="checklist-item" data-state={state}
        data-testid={historical?undefined:'checklist-item-'+item.id} data-item-id={item.id}>
        <div className="checklist-meta"><strong className={tones[state]}>{labels[state]}</strong>
          <span>{item.required===false?'可选':'必需'} · {Object.hasOwn(kinds,item.kind)?kinds[item.kind]:'未知类型'}</span>
          {result && <span>{time(result.checkedAt ?? check.checkedAt)}</span>}
        </div>
        <strong className="checklist-text">{item.text}</strong>
        {!historical && <Target item={item} onFile={run.goal && !run.goal.adoptedAt?null:links.onFile} pending={pending}/>}
        <Evidence item={item} run={run} result={result} historical={historical} {...links}/>
        {!historical && <TimingCard run={run} item={item} result={result} onVerification={links.onVerification}/>}
        {!historical && editable && !run.deliveryCheckPending && Object.hasOwn(kinds,item.kind) && <ItemActions
          key={JSON.stringify([run.id,last.checkedAt,last.versionKey,result?.workspaceVersion])} item={item} state={state} run={run} checkedAt={last.checkedAt}
          onCheck={onCheck} onRemediate={isLatest?onRemediate:undefined} onVerifyCriteria={onVerifyCriteria} pending={pending}/>}
      </article>)}
    </div>;
  }
  return <section className="file-receipt checklist-receipt" data-testid="delivery-receipt" aria-label="交付验收">
    {hit && !hit.recordId && <Origin hit={hit} record={run} anchor="run"/>}
    {renderCheck(last,checks.length-1,false)}
    {checks.length>1 && <details data-testid="checklist-history" onToggle={event=>setShowHistory(event.currentTarget.open)}>
      <summary>查看历史核验（{checks.length-1}）</summary>
      {(showHistory || hit?.recordId) && checks.slice(0,-1).map((check,index)=><div key={index}>{renderCheck(check,index,true)}</div>).reverse()}
    </details>}
  </section>;
}
