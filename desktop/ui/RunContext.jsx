import React, {useEffect,useRef,useState} from 'react';
import {Icon,stateName,timeText,useProviderName} from './components.jsx';
import {effortName} from './ModelChoices.jsx';
import {stepModelDisplay} from './step-model-display.mjs';
import {excerpt,executionScope,transferCheck,verificationRef} from '../core/run-context.cjs';
import {verificationStatus} from '../core/final-delivery-view.cjs';

function verificationText(reference) {
  if(!reference) return '未记录';
  const state=reference.state==='running'?'进行中':verificationStatus[reference.state] || '状态未知';
  return `${reference.label} · ${state}${reference.id?' · '+reference.id:''}`;
}

function profileText(choice,providerName) {
  if(!choice?.provider) return '未记录';
  return [providerName(choice.provider),choice.model || 'CLI 默认',choice.effort && effortName(choice.effort)].filter(Boolean).join(' · ');
}

function TransferFacts({run,step,entry,reference,onVerification}) {
  const files=entry?.files || [];
  const unverified=entry?.unverifiedFileChanges || [];
  const pending=unverified.flatMap(record=>record.paths || []);
  const allowed=run.namedDraft?.request?.allowed?.map(item=>item.path);
  const canOpen=reference?.id && onVerification && run.verifications?.some(item=>item.id===reference.id);
  return <div className="run-context-facts">
    <p>范围：{executionScope(run)} · {step.access==='write'?'可修改授权文件':'只读'}{step.access==='write' && allowed?.length?' · '+excerpt(allowed.join('、'),180):''}</p>
    <p>已记录文件：{files.length?`${files.length} 个 · ${excerpt(files.slice(0,5).join('、'),220)}${files.length>5?' 等':''}`:'暂无文件记录'}</p>
    {unverified.length>0 && <p className="retry-error-text">待核实变更：{unverified.length} 条{pending.length?' · '+excerpt(pending.join('、'),180):''}</p>}
    <p>验证参考：{canOpen?<button type="button" className="link-btn" onClick={()=>onVerification(run.id,reference.id)}>{verificationText(reference)}</button>:verificationText(reference)}</p>
    {entry?.output && <p>进度节选（未验收）：{excerpt(entry.output,180)}</p>}
  </div>;
}

export function TransferPreview({run,step,choice}) {
  const providerName=useProviderName();
  const model=stepModelDisplay(step,{isCurrent:true,providerName,effortName});
  return <div className="retry-context" data-testid="transfer-preview">
    <strong>{step.roleName}</strong><span>第 {step.attempt || 1} 次 · 打开时的记录</span>
    <p>{model.providerLabel} · 请求模型 {model.requestedModelText} · 工具回报模型 {model.actualModelText}</p>
    <p>接力目标：{profileText(choice,providerName)}</p>
    <p>原任务：{excerpt(run.prompt,220)}</p>
    {step.goal && step.goal!==run.prompt && <p>本步分工：{excerpt(step.goal,180)}</p>}
    <TransferFacts run={run} step={step} entry={step} reference={verificationRef(transferCheck(run))}/>
  </div>;
}

export function TransferRecords({run,step,onVerification}) {
  const providerName=useProviderName();
  if(!step.toolTransfers?.length) return null;
  return step.toolTransfers.map(transfer=>{
    const number=transfer.attempt;
    const previous=step.attemptHistory?.find(item=>item.attempt===number-1);
    const target=step.attempt===number?step:step.attemptHistory?.find(item=>item.attempt===number);
    const actual=stepModelDisplay(target,{isCurrent:target===step}).actualModelText;
    return <details key={number} className="text-fold" data-testid={'transfer-record-'+step.id+'-'+number}>
      <summary>第 {number-1} → {number} 次接力 · {transfer.to?.provider?providerName(transfer.to.provider):'未知工具'} · {target?stateName(target.state):'无执行记录'}</summary>
      <div className="run-context-facts">
        <p>{transfer.at?timeText(transfer.at)+' · ':''}{profileText(transfer.from,providerName)} → {profileText(transfer.to,providerName)}</p>
        <p>工具回报模型：{stepModelDisplay(previous).actualModelText} → {actual}</p>
        {previous?<TransferFacts run={run} step={step} entry={previous} reference={transfer.verification} onVerification={onVerification}/>:<p>缺少原尝试记录。</p>}
        <p>交接时的记录不代表新尝试已通过验收。</p>
      </div>
    </details>;
  });
}

export function AsideSource({run,onOrigin}) {
  const {source}=run;
  if(source?.kind!=='aside') return null;
  const {snapshot,threadId,runId}=source;
  return <div className="aside-source" data-testid={'aside-source-'+run.id}>
    <div className="run-source">
      <span>{source.afterStop?'停止后重排':'独立提问'} · 本轮只读</span>
      <button type="button" data-testid={'aside-origin-'+run.id} onClick={()=>onOrigin(threadId,runId)}>返回原任务<Icon name="chevron" size={12}/></button>
    </div>
    {run.state==='queued' && run.waitingForProject && <p role="status">正在等待同项目的任务结束，不会打断原任务。</p>}
    {snapshot && <details className="text-fold">
      <summary>{timeText(source.at)} 的进度快照 · {snapshot.scope} · {stateName(snapshot.state)}</summary>
      <div className="run-context-facts">
        <p>原任务：{snapshot.request}</p>
        {snapshot.steps.length<snapshot.stepCount && <p>仅列出最后 {snapshot.steps.length} 步</p>}
        {snapshot.steps.map((item,index)=><p key={index}>{item.role} · 第 {item.attempt} 次 · {stateName(item.state)} · {item.progress || item.goal}
          {item.fileCount>0 && ` · ${item.fileCount} 个文件：${item.files.join('、')}${item.fileCount>item.files.length?' 等':''}`}
          {item.unverifiedChanges>0 && ` · ${item.unverifiedChanges} 条待核实变更`}</p>)}
        {snapshot.lastReply && <p>最近完成的回复：{snapshot.lastReply}</p>}
        <p>当时最近的验证：{verificationText(snapshot.verification)}</p>
        <p>这里只保存进度节选。若需读取文件，将查看执行时的原项目。</p>
      </div>
    </details>}
  </div>;
}

export function RoundQuestionDialog({run,replan,onStop,onAsk,onClose}) {
  const ref=useRef(null);
  const [text,setText]=useState(replan?'请根据已有进度重新安排剩余工作，说明要保留的改动、待验证项和下一步。':'');
  const [stopping,setStopping]=useState(false);
  const [sending,setSending]=useState(false);
  const [error,setError]=useState('');
  const active=run.state==='running' || run.state==='queued';
  const needsStop=replan && !stopping;
  const ready=!replan || (stopping && run.state==='cancelled');
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  async function submit(event) {
    event.preventDefault();
    if(sending) return;
    setSending(true);
    setError('');
    try {
      if(needsStop && active) {
        const result=await onStop();
        if(!result?.ok) throw new Error('还没有收到停止确认，请核对当前任务状态。');
        setStopping(true);
      } else if(ready && text.trim()) {
        await onAsk(text.trim(),replan);
        onClose();
      }
    } catch(err) {
      setError(String(err?.message || err).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,''));
    } finally {setSending(false);}
  }
  return <dialog className="editor-dialog" ref={ref} aria-labelledby="round-question-title" data-testid="round-question-dialog"
    onCancel={event=>{event.preventDefault();if(!sending) onClose();}}>
    <form onSubmit={submit}>
      <div className="dialog-head"><h2 id="round-question-title">{replan?'停止并重排':'从这轮讨论新方案'}</h2></div>
      <div className="dialog-body">
        <div className="retry-context"><strong>{stateName(run.state)} · {timeText(run.createdAt)}</strong><p>{excerpt(run.prompt,240)}</p></div>
        <p className="retry-scope">仅引用这轮的进度节选，在新对话中只读讨论，不改动项目或合并方案。项目忙时排队。</p>
        {replan && <p role="status" className="retry-scope">{ready?'原任务已停止。确认发送后才生成新计划。':
          active?stopping?'正在等待原任务停止…':'先停止原任务，不撤销已有改动。停止后可修改问题或取消发送。':'原任务状态已变化，未重排。请重新选择来源。'}</p>}
        <label className="field">要讨论的问题<textarea autoFocus={!replan} rows={4} maxLength={24000} value={text}
          data-testid="round-question-text" onChange={event=>setText(event.target.value)} disabled={sending} placeholder="例如：方案 B 能否只调整界面，保持接口不变？"/></label>
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div>
      <div className="dialog-actions"><button type="button" className="subtle" disabled={sending} onClick={onClose}>取消</button>
        <button className="primary" data-testid="round-question-submit" disabled={sending || (needsStop?!active:!ready || !text.trim())}>
          {needsStop?'确认停止原任务':ready?'发送只读提问':'等待停止'}</button></div>
    </form>
  </dialog>;
}
