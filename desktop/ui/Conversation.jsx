import React, {useContext,useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Avatar, EmptyNote, Icon, Mark, RichText, StateLabel, canRetry, isActive, projectName, useProviderName, stateName, timeText} from './components.jsx';
import {effortName} from './ModelChoices.jsx';
import DeliveryReceipt, {deliveryScope} from './DeliveryReceipt.jsx';
import {RecoveryLog} from './AutomationRecovery.jsx';
import {attemptDisplayError,summaryRecoveryState,summaryRecoveryVisibleErrors} from '../core/summary-recovery-view.cjs';
import {ParallelSummary} from './ParallelPane.jsx';
import {BranchChatReceipt} from './BranchDelivery.jsx';
import {HistoryHitContext,Origin,receiptId,sourcePath,useHistoryHit} from './HistoryOrigin.jsx';
import {hasSubmission,queuedRun} from '../core/run-supplements.cjs';
import {finalDeliveryView,finalChanges,verificationKind,verificationStatus} from '../core/final-delivery-view.cjs';
import {completedVerificationFailure,originalReviewTarget,verificationLabel} from '../core/verification-results.cjs';

export function StarterActions({onSample,onProject,onPreview,disabled}) {
  return <div className="starter-options" aria-label="开始任务">
    <button type="button" className="starter" data-testid="welcome-project" disabled={disabled} onClick={onProject} title="选择本机项目文件夹"><Icon name="folder" size={15}/>选择项目</button>
    <button type="button" className="starter" data-testid="welcome-preview" disabled={disabled} onClick={onPreview} title="在网页预览中选中一处，交给前端修改"><Icon name="screen" size={15}/>预览网页</button>
    <button type="button" className="starter" data-testid="use-sample" disabled={disabled} onClick={onSample} title="载入示例项目和任务草稿"><Icon name="route" size={15}/>试用协作示例</button>
  </div>;
}

function VisibleReply({step,hit}) {
  const [expanded,setExpanded]=useState(false);
  const output=String(step.output || '');
  const long=output.length>2200;
  if(hit) return <div className="rich-text history-raw-output"><Origin hit={hit} record={step} anchor="step"/></div>;
  if (!output) return <span className="step-brief">{step.detail || (step.state==='queued'?'等待调度':step.state==='running'?'正在处理…':'')}</span>;
  return <><RichText text={long && !expanded?output.slice(0,1900)+'…':output}/>
    {long && <button className="link-btn" type="button" onClick={()=>setExpanded(!expanded)}>{expanded?'收起长回复':'展开完整回复'}<Icon name={expanded?'down':'chevron'} size={13}/></button>}
  </>;
}

export function retryable(thread,run,step) {
  if(run.parallel && ['discarded','applied','applying'].includes(run.parallel.state)) return false;
  if(run.needsVisualRevision || thread?.runs?.at(-1)?.id!==run.id || isActive(run.state) || !canRetry(step.state)) return false;
  if(!run.proposalId) return true;
  return thread.visualEdits?.some(edit=>edit.id===run.proposalId && edit.runId===run.id && edit.state==='failed');
}

export function RetryStep({run,step,onRetry,pending,details=false,scope=''}) {
  const [note,setNote]=useState(step.previewNote || '');
  const reviewing=run.proposalId && step.kind==='review' && step.verdict==='unverified';
  const prefix=scope || (details?'detail-':'');
  return <div className="step-retry">
    {reviewing && <label className="field">你的预览试用结果（选填）
      <textarea rows={2} maxLength={1500} placeholder="例如，点了哪个按钮，页面出现了什么结果" value={note} onChange={e=>setNote(e.target.value)} data-testid={prefix+'retry-note-'+step.id}/>
    </label>}
    <div className="step-retry-actions"><button className={details?'subtle small-button':'retry-link'} disabled={pending} type="button" onClick={()=>onRetry(run,step,reviewing?note:undefined)} data-testid={prefix+'retry-'+step.id}>
      <Icon name="retry" size={14}/>{reviewing?'重新验收这一处':'重试这一步'}
    </button>
    <button className="retry-switch" type="button" disabled={pending} onClick={()=>onRetry(run,step,reviewing?note:undefined,{chooseModel:true})} data-testid={prefix+'switch-model-'+step.id}>换模型重试</button></div>
  </div>;
}

function ReviewSessionRecovery({record,state,error,testId}) {
  if(!record) return null;
  const outcomes={running:'正在重开',completed:'重开后已完成审查',failed:'重开后仍未完成审查',cancelled:'已停止自动重开'};
  return <div className="detail-section" data-testid={testId}>
    <label>审查会话恢复</label>
    {record.error!==error && <p>{record.error}</p>}
    <p>{outcomes[record.state==='running'?state:record.state] || '会话恢复已中断'}</p>
  </div>;
}

function SummarySessionRecovery({record,state,error,testId,hit=null,hostRecord=null,anchor='step'}) {
  if(!record || typeof record!=='object' || Array.isArray(record)) return null;
  const outcomes={
    running:'正在尝试重开汇总会话',
    completed:'已通过新会话完成汇总',
    failed:'汇总会话自动恢复未完成',
    cancelled:'已停止汇总会话自动恢复',
    interrupted:'汇总会话自动恢复已中断',
  };
  const resolvedState=summaryRecoveryState(record,state);
  const statusText=outcomes[resolvedState] || '汇总会话恢复状态待确认';
  const visible=summaryRecoveryVisibleErrors(record,state,error);
  const originalError=visible.error?.trim(),recoveryError=visible.recoveryError?.trim();
  const hitField=hit && hostRecord?sourcePath(hit,anchor)?.[1]:null;
  return <div className="detail-section" data-testid={testId}>
    <label>汇总会话恢复</label>
    <p>{statusText}</p>
    {originalError && <p>触发原因：{hitField==='error'?<Origin hit={hit} record={hostRecord} anchor={anchor}/>:originalError}</p>}
    {recoveryError && <p>恢复错误：{hitField==='recoveryError'?<Origin hit={hit} record={hostRecord} anchor={anchor}/>:recoveryError}</p>}
  </div>;
}

function OriginalReviewContinuation({step,run,onInspect,onVerification,details=false,reveal=false}) {
  const record=step.originalReviewContinuation;
  const section=useRef(null);
  useLayoutEffect(()=>{
    if(!reveal || !section.current) return;
    section.current.scrollIntoView({block:'start'});
    section.current.focus({preventScroll:true});
  },[reveal]);
  if(!record) return null;
  const hasReceipt=record.verificationId && run.verifications?.some(item=>item?.id===record.verificationId && item.kind==='test');
  const outcomes={connecting:'正在连接原会话',running:'正在继续',completed:'继续后已完成审查',
    failed:'继续后未完成审查',cancelled:'继续已停止',interrupted:'继续已中断'};
  const outcome=record.verdict && record.verdict!=='pass'?'继续后审查'+(record.verdict==='fail'?'未通过':'仍待验证'):outcomes[record.state];
  return <div ref={section} tabIndex={reveal?-1:undefined} className="detail-section" data-testid={(details?'detail-':'')+'original-review-continuation-'+step.id}>
    <label>自动继续原审查</label>
    <p>{outcome} · 第 {record.originalAttempt} 次观察到权限拒绝并以空正文结束</p>
    <p>第 {record.attempt} 次 · {record.model} · 只读 · {record.submittedAt?'已发送 '+timeText(record.submittedAt):
      record.dispatchAt?'请求送达未确认':'未发送继续请求'}</p>
    {record.error && record.error!==step.error && <p>{record.error}</p>}
    {hasReceipt?<button className="link-btn" type="button" title={'回执 '+record.verificationId}
      onClick={()=>onVerification(run.id,record.verificationId)}>查看本次审查前测试回执</button>:<p>本次审查前测试回执已不可用。</p>}
    {!details && <button className="link-btn" type="button" onClick={()=>onInspect(run.id,step.id)}>查看尝试记录</button>}
    {details && <details className="text-fold session"><summary>继续使用的会话编号</summary><code>{record.sessionId}</code></details>}
  </div>;
}

function AttemptHistory({step,scope='',runId='',reveal=false}) {
  const providerName=useProviderName();
  const selected=useHistoryHit('attempt',runId,step.id);
  const hit=scope==='detail-'?selected:null;
  if(!step.attemptHistory?.length) return null;
  return <details className="text-fold attempt-history" data-testid={scope+'attempt-history-'+step.id} open={hit || reveal?true:undefined}>
    <summary>尝试记录 · 第 {step.attempt} 次{step.state==='completed'?'已完成':''}</summary>
    <ol>{step.attemptHistory.map((item,index)=>{const number=item.attempt || index+1,target=hit?.attempt===number?hit:null,key=sourcePath(target,'attempt')?.[0];
    const error=attemptDisplayError(item);
    return <li key={number} data-attempt={number}>
      <strong>第 {number} 次 · {providerName(item.provider)} · {item.model || 'CLI 默认'}</strong>
      <span>{stateName(item.state)}{item.finishedAt?' · '+timeText(item.finishedAt):''}</span>
      {error && <p>{key==='error'?<Origin hit={target} record={item} anchor="attempt"/>:error}</p>}
      <ReviewSessionRecovery record={item.reviewSessionRecovery} state={item.state} error={error}/>
      <SummarySessionRecovery record={item.summarySessionRecovery} state={item.state} error={error} testId={scope+'attempt-summary-session-recovery-'+step.id+'-'+number} hit={key==='summarySessionRecovery'?target:null} hostRecord={item} anchor="attempt"/>
      {item.files?.length>0 && <p>当时已记录的文件：{key==='files'?<Origin hit={target} record={item} anchor="attempt"/>:item.files.join('、')}</p>}
      {item.output && <details open={key==='output'?true:undefined}><summary>当时的回复节选</summary><pre>{key==='output'?<Origin hit={target} record={item} anchor="attempt"/>:item.output}</pre></details>}
      {item.diff && <details open={key==='diff'?true:undefined}><summary>当时的改动节选</summary><pre>{key==='diff'?<Origin hit={target} record={item} anchor="attempt"/>:item.diff}</pre></details>}
      {target && !['error','files','output','diff','summarySessionRecovery'].includes(key) && <Origin hit={target} record={item} anchor="attempt" as="pre"/>}
    </li>;})}<li className="current-attempt"><strong>第 {step.attempt} 次 · {providerName(step.provider)} · {step.model || 'CLI 默认'}</strong><span>{stateName(step.state)}</span></li></ol>
  </details>;
}

function relationLabel(step,steps) {
  if(step.relation==='return') {
    const colleague=steps.find(item=>item.id===step.returnFromStepId);
    return colleague ? '收到'+colleague.roleName+'的交付' : '继续处理原任务';
  }
  const parent=step.parentStepId && steps.find(item=>item.id===step.parentStepId);
  if(parent) return (step.relation==='review'?'验收请求来自':'委托来自')+parent.roleName;
  return '';
}

const verdictName={pass:'验收通过',fail:'需要修正',unverified:'尚未验证'};

function Delivery({step,run,onInspect,details=false}) {
  const label=relationLabel(step,run.steps);
  const request=step.handoff;
  const correction=step.deliveryRemediation;
  if(!label && !request && !step.verdict && !correction) return null;
  return <div className="delivery" data-testid={(details?'detail-delivery-':'delivery-')+step.id}>
    {label && <span className="delivery-context">{label}</span>}
    {correction && <button type="button" className="delivery-origin" data-testid={(details?'detail-':'')+'remediation-origin-'+step.id} onClick={()=>onInspect(run.id,correction.stepId)} title="查看这次补交对应的原步骤">
      <Icon name="retry" size={13}/>补交{deliveryScope(correction.scopes)} · 查看原步骤<Icon name="chevron" size={12}/>
    </button>}
    {request && <button type="button" className="handoff-card" data-testid={(details?'detail-handoff-':'handoff-')+step.id} onClick={()=>onInspect(run.id,request.childStepId)}>
      <Icon name="route" size={16}/><span><strong>{step.roleName} → {request.targetRoleName}</strong><small>{request.goal}</small></span><Icon name="chevron" size={13}/>
    </button>}
    {step.verdict && <span className={'review-verdict verdict-'+step.verdict}>{verdictName[step.verdict] || step.verdict}</span>}
  </div>;
}

const editState={running:'正在试改',ready:'待你采纳',accepted:'已采纳',failed:'需处理',unchanged:'无文件改动',discarded:'已放弃'};

function canCapture(run,steps) {
  const conditions=run.acceptance || run.source?.acceptance;
  return run.state==='completed' && !run.parallel && !run.proposalId && !run.workflow && !run.source?.workflowId && run.source?.kind!=='workflow' &&
    steps.length>0 && steps.every(step=>step.state==='completed') && (!conditions || run.deliveryChecks?.at(-1)?.state==='passed');
}

function RunSource({source,onOpen,workflowInfo}) {
  if(!source) return null;
  const workflowId=workflowInfo?.id || source.workflowId || (source.kind==='workflow'?source.id:'');
  const workflow=workflowId && <button type="button" data-testid="source-workflow" title="查看这轮任务使用的流程" onClick={()=>onOpen('workflows',workflowId)}><Icon name="route" size={13}/>流程 · {workflowInfo?.name || source.workflowName || source.name}<Icon name="chevron" size={12}/></button>;
  const usedPacks=new Map();
  for(const entry of [source,workflowInfo,...(source.commands || [])]) if(entry?.packId) usedPacks.set(entry.packId+'@'+(entry.packVersion || ''),entry);
  const packs=[...usedPacks].map(([key,item])=><button type="button" key={key} data-testid="source-pack" title="查看这轮任务使用的扩展包"
    onClick={()=>onOpen('packs',item.packId)}><Icon name="stack" size={13}/>扩展包 · {item.packName || item.packId}{item.packVersion && ' v'+item.packVersion}<Icon name="chevron" size={12}/></button>);
  if(source.kind==='automation') return <div className="run-source" aria-label="任务来源">
    <button type="button" data-testid="source-automation" title="查看派发这项任务的自动化" onClick={()=>onOpen('automations',source.id)}><Icon name="clock" size={13}/>自动化 · {source.name}<Icon name="chevron" size={12}/></button>
    {workflow}
    {source.pluginId && <button type="button" data-testid="source-plugin" title={'查看命令所属插件 · '+source.pluginId+(source.pluginVersion?' v'+source.pluginVersion:'')} onClick={()=>onOpen('plugins',source.pluginId)}><Icon name="stack" size={13}/>{source.commandName || '来源插件'}{source.pluginVersion?' · v'+source.pluginVersion:''}<Icon name="chevron" size={12}/></button>}
    {packs}
  </div>;
  if(workflow) return <div className="run-source" aria-label="任务来源">{workflow}{packs}</div>;
  if(source.kind==='plugin' && source.commands?.length) return <div className="run-source" aria-label="任务来源">{source.commands.map(command=><button type="button" key={command.pluginId+'/'+command.commandId} data-testid="source-plugin" onClick={()=>onOpen('plugins',command.pluginId)}><Icon name="stack" size={13}/>{command.name}{command.pluginVersion?' · v'+command.pluginVersion:''}<Icon name="chevron" size={12}/></button>)}{packs}</div>;
  return null;
}

function RunSupplements({thread,run,hit,onInspect,onReuse,onRevise,onSendNext,pending}) {
  const [editing,setEditing]=useState(null);
  const waiting=isActive(run.state);
  return run.supplements?.map((item,index)=>{
    const recipients=[];
    for(const [stepIndex,step] of run.steps.entries()) {
      const submission=hasSubmission(step,item,index);
      if(submission) recipients.push({step,stepNumber:stepIndex+1,submission});
    }
    const nextRun=item.mode==='next'?queuedRun(thread,item.id):null;
    const editable=onRevise && !item.withdrawnAt && !nextRun && !recipients.length && !run.supplementLocks?.includes(item.id);
    const editingHere=editable && editing?.id===item.id;
    const hitHere=hit?.recordId===item.id && hit?.valuePath?.at(-1)==='text';
    return <div className="user-message supplement-message" key={item.id} data-testid={'supplement-'+item.id}>
      <div className="user-meta">{item.mode==='next'?'排队要求':'补充要求'}<span>{timeText(item.createdAt)}</span></div>
      <div className="user-bubble">{hitHere?<Origin hit={hit} record={run} anchor="run"/>:item.text}</div>
      <div className="supplement-status" aria-live="polite" data-testid={'supplement-status-'+item.id}>
        {item.withdrawnAt?<span>已撤回</span>:nextRun?<button type="button" className="link-btn" onClick={()=>onInspect(nextRun.id,null)}>已转到下一轮<Icon name="chevron" size={12}/></button>:
          item.mode==='next'?<><span>{waiting?'已排到下一轮':run.followupError || '等待开始下一轮'}</span>
            {!waiting && onSendNext && <button type="button" className="link-btn" disabled={pending || thread.runs.some(item=>isActive(item.state))} onClick={()=>onSendNext(run.id,item)}>开始下一轮</button>}</>:
          recipients.length>0?<><span>已发给</span>{recipients.map(({step,stepNumber,submission})=>
          <button type="button" className="link-btn" key={step.id} onClick={()=>onInspect(run.id,step.id)}>
            {step.roleName} · 第 {stepNumber} 步 <span>{timeText(submission.submittedAt)}</span>
          </button>)}</>:waiting?<span>等待下一步接收</span>:<>
          <span>本轮未转达</span><button type="button" className="link-btn" disabled={pending} onClick={()=>onReuse(item.text)}>放入输入框</button>
        </>}
      </div>
      {editable && <div className="supplement-status supplement-actions">
        <button type="button" className="link-btn" disabled={pending} onClick={()=>setEditing({id:item.id,text:item.text})}>编辑</button>
        <button type="button" className="link-btn" disabled={pending} onClick={()=>onRevise(run.id,item,null)}>撤回</button>
      </div>}
      {editingHere && <form className="supplement-edit" onSubmit={async event=>{
        event.preventDefault();
        if(await onRevise(run.id,item,editing.text)) setEditing(null);
      }}>
        <textarea aria-label="编辑排队的要求" data-testid={'edit-supplement-'+item.id} rows={3} value={editing.text} onChange={e=>setEditing({...editing,text:e.target.value})}/>
        <div className="supplement-status"><button type="button" className="subtle small-button" onClick={()=>setEditing(null)}>取消</button>
          <button type="submit" className="primary small-button" disabled={pending || !editing.text.trim()}>保存要求</button></div>
      </form>}
    </div>;
  });
}

function gitDeliveryLabel({pr,pushedAt,prCheckedAt,commit}) {
  if(!pr) return pushedAt?(prCheckedAt?'已推送 · 未见 PR':'已推送'):commit?'已本地提交':'查看 Git 提交';

  const number=pr.number || pr.url?.match(/\/pull\/(\d+)$/)?.[1];
  const status=pr.state==='MERGED'?'已合并 ':pr.state==='CLOSED'?'已关闭 ':pr.isDraft?'草稿 ':'';
  const states=Array.isArray(pr.checks)?Array.from(pr.checks,check=>
    typeof check?.state==='string'?check.state.trim().toUpperCase():''):[];
  let checks='检查状态未知';
  if(states.some(state=>['FAILURE','ERROR','TIMED_OUT','ACTION_REQUIRED','STARTUP_FAILURE'].includes(state))) checks='检查失败';
  else if(states.some(state=>['PENDING','QUEUED','IN_PROGRESS','REQUESTED','WAITING','EXPECTED'].includes(state))) checks='检查运行中';
  else if(states.includes('CANCELLED')) checks='检查已取消';
  else if(states.includes('SUCCESS') && states.every(state=>['SUCCESS','SKIPPED','NEUTRAL'].includes(state))) checks='检查通过';
  return status+'PR'+(number?' #'+number:'')+' · '+checks;
}

function FinalChanges({run,project,onOpen}) {
  const files=useMemo(()=>finalChanges(run,project),[run.steps,project]);
  if(!files.length) return null;
  const limit=3;
  const button=([file,step])=><button key={file} type="button" className="workflow-capture"
    title={file} aria-label={'查看 '+file+' 的差异'} data-testid={'open-file-diff-'+run.id+'-'+file}
    onClick={()=>onOpen(run.id,step.id,file)}><Icon name="file" size={13}/><span>{file.split('/').at(-1)}</span></button>;
  return <div className="run-result-changes" role="group" aria-label="本轮文件改动">
    <div className="run-result-files">{files.slice(0,limit).map(button)}</div>
    {files.length>limit && <details className="text-fold">
      <summary>查看全部改动（{files.length}）</summary>
      <div className="run-result-files">{files.slice(limit).map(button)}</div>
    </details>}
  </div>;
}

function CopyDelivery({runId,text,onCopy}) {
  const [copying,setCopying]=useState(false);
  const [feedback,setFeedback]=useState('');
  async function copy() {
    setCopying(true);
    setFeedback('');
    try {
      await onCopy(text);
      setFeedback('已复制');
    } catch {
      setFeedback('复制失败');
    } finally {
      setCopying(false);
    }
  }
  return <>
    <button type="button" className="workflow-capture" disabled={copying} onClick={copy}
      data-testid={'copy-delivery-'+runId}>复制交付</button>
    <span className="copy-delivery-feedback" role="status" data-testid={'copy-delivery-status-'+runId}>{feedback}</span>
  </>;
}

export function Transcript({thread,onInspect,onVisual,onSource,onCapture,onArtifact,onRecheck,onRemediate,onVerification,onFileDiff,onParallel,onRetry,onReuseSupplement,onReviseSupplement,onSendQueuedSupplement,canTransfer,onGitDelivery,onCopyDelivery,onSaveDelivery,pending,visible=true}) {
  const providerName=useProviderName();
  const scroll=useRef(null);
  const hit=useContext(HistoryHitContext);
  const atBottom=useRef(true);
  const lastThread=useRef(null);
  const lastPriority=useRef(null);
  useLayoutEffect(()=>{
    const el=scroll.current;
    if (!el || !visible) return;
    if(hit) {atBottom.current=false;lastThread.current=thread?.id;return;}
    const changedThread=lastThread.current!==thread?.id;
    if(changedThread) {atBottom.current=true;lastThread.current=thread?.id;}
    const priority=el.querySelector('.transcript-inner > .run-block:last-child > [data-run-priority]');
    const changedPriority=lastPriority.current!==priority;
    lastPriority.current=priority;
    if(atBottom.current) {
      if(priority && (changedThread || changedPriority)) el.scrollTop+=priority.getBoundingClientRect().top-el.getBoundingClientRect().top;
      else el.scrollTop=el.scrollHeight;
    }
  },[thread,visible,hit]);
  return <div ref={scroll} className={'transcript'+(!thread?.runs?.length?' empty':'')} data-testid="transcript" onScroll={e=>{const n=e.currentTarget;if(n.clientHeight)atBottom.current=n.scrollHeight-n.scrollTop-n.clientHeight<66;}}>
    {!thread?.runs?.length?<div className="welcome"><Mark large/><h2>想从哪里开始？</h2></div>:<div className="transcript-inner">{thread.runs.map(run=>{
      const steps=run.steps || [];
      const edit=run.proposalId && thread.visualEdits?.find(item=>item.id===run.proposalId);
      const {collaboration,finalReply,saveableReply,browser,test,verification,readOnlyNote}=finalDeliveryView(run);
      const selected=hit?.runId===run.id?hit:null;
      const runHit=selected?.scope==='run'?selected:null;
      const ciRepair=run.source?.kind==='ci-repair';
      const promptHit=runHit?.valuePath?.at(-1)==='prompt';
      const prompt=promptHit?<Origin hit={runHit} record={run} anchor="run"/>:run.prompt;
      const {running,result,issues,failedDelivery,attentionChecks}=collaboration || {};
      const singleVerificationFailure=!run.parallel && !run.proposalId && !collaboration
        ?completedVerificationFailure(run):undefined;
      const singleAutomationFailure=run.source?.kind==='automation'?singleVerificationFailure:undefined;
      const verificationReview=run===thread.runs.at(-1) && run.state!=='cancelled' &&
        issues?.findLast(step=>step.kind==='review' && step.verdict==='unverified' &&
          ['failed','completed'].includes(step.state));
      const reviewVerification=Number.isFinite(verificationReview?.finishedAt) && run.verifications?.reduce((latest,record)=>{
        if(!record || record.preReview || !['test','browser'].includes(record.kind) || !Number.isFinite(record.finishedAt)) return latest;
        const sameAutoReview=record.automaticReview && record.reviewContinuation?.stepId===verificationReview.id;
        if(!sameAutoReview && (!['passed','failed'].includes(record.state) || record.finishedAt<=verificationReview.finishedAt)) return latest;
        return !latest || record.finishedAt>=latest.finishedAt?record:latest;
      },null);
      const replies=steps.filter(step=>step.state!=='queued' && step.state!=='skipped' || selected?.stepId===step.id);
      const process=collaboration?replies.filter(step=>step!==result && !issues?.includes(step) && !running?.includes(step)):[];
      const runError=(runHit?.field==='error' || run.error && !failedDelivery &&
        run.deliveryChecks?.at(-1)?.state!=='failed' && !steps.some(step=>step.error===run.error)) &&
        <div className="run-error">{runHit?.field==='error'?<Origin hit={runHit} record={run} anchor="run"/>:run.error}</div>;
      const receipt=<DeliveryReceipt run={run} onCheck={onRecheck} onRemediate={onRemediate} onFile={path=>onArtifact(thread.id,path,run.proposalId)} pending={pending} isLatest={run.id===thread.runs.at(-1)?.id}/>;
      const finalChecks=result?[browser,test].filter(record=>verificationStatus[record?.state]):[];
      const gitInHeading=Boolean(result && !ciRepair && run.gitDelivery);
      const gitReadTime=gitInHeading && timeText(run.gitDelivery.pr?.checkedAt || run.gitDelivery.prCheckedAt);
      const gitEntry=onGitDelivery && (run.gitDelivery || run.taskChanges?.length || run.parallel?.applied || edit?.state==='accepted') &&
        <button type="button" className="workflow-capture" data-testid={'open-git-'+run.id}
          title={gitReadTime?'上次读取 PR 状态 · '+gitReadTime:undefined} onClick={()=>onGitDelivery(run.id)}><Icon name="branch" size={13}/>
          {gitInHeading?gitDeliveryLabel(run.gitDelivery):run.gitDelivery?'查看 Git 提交':'Git 交付'}</button>;
      const reviewContinuation=verificationReview?.state==='failed' && verificationReview.access==='read' && !run.parallel && !run.proposalId
        ?{stepId:verificationReview.id,expectedAttempt:verificationReview.attempt || 1}:undefined;
      const verificationLink=(record,recordId,label='项目验证',suffix='',continuation,selectFailedTest)=><button type="button" className="workflow-capture" key={recordId ?? suffix}
        data-testid={'open-verification-'+run.id+suffix} onClick={()=>onVerification(run.id,recordId,continuation,selectFailedTest)}><Icon name="verify" size={13}/>
        {label}{verificationStatus[record?.state] || ''}</button>;
      const archiveId=record=>receiptId(record,run.verifications.lastIndexOf(record));
      const archivedVerification=record=>verificationLink(record,archiveId(record),verificationKind(record),record.kind?'-'+record.kind:'');
      const failedVerification=record=>{
        const id=archiveId(record);
        return verificationLink(record,id,verificationLabel(record),'-'+id,undefined,record.kind==='test' && record.state==='failed');
      };
      const passedChecks=attentionChecks && [browser,test].filter(record=>record?.state==='passed' &&
        !attentionChecks.some(failure=>failure.kind===record.kind) && record!==reviewVerification);
      const copyDelivery=onCopyDelivery && saveableReply && !issues && !singleVerificationFailure &&
        <CopyDelivery key={saveableReply.id+'-'+(saveableReply.attempt || 1)} runId={run.id} text={saveableReply.output} onCopy={onCopyDelivery}/>;
      const saveDelivery=onSaveDelivery && saveableReply?.id && <button type="button" className="workflow-capture" disabled={pending}
        data-testid={'save-delivery-'+run.id}
        onClick={()=>onSaveDelivery({threadId:thread.id,runId:run.id,stepId:saveableReply.id,attempt:saveableReply.attempt || 1})}>
        <Icon name="file" size={13}/>保存交付记录</button>;
      const reply=step=><article key={step.id} className="step-response" data-testid={'reply-'+step.id} data-final-delivery={step===finalReply?'':undefined}>
          <Avatar role={step} small/>
          <div className="response-content">
            <div className="response-meta"><strong>{step.roleName}</strong><span>{providerName(step.provider)}</span><button className="inspect-link" title="查看执行详情" aria-label={'查看'+step.roleName+'执行详情'} onClick={()=>onInspect(run.id,step.id)}><Icon name="sidebar" size={14}/></button>
              {!result && step===saveableReply && copyDelivery}
              {!result && !issues && step===saveableReply && saveDelivery}
            </div>
            <Delivery step={step} run={run} onInspect={onInspect}/>
            <VisibleReply step={step} hit={selected?.scope==='step' && selected.stepId===step.id && selected.field==='reply' && selected.valuePath?.at(-1)==='output'?selected:null}/>
            {run.parallel && <BranchChatReceipt step={step} runId={run.id} onOpen={onParallel}/>}
            {step.error && <div className="inline-error">{step.error}</div>}
            {step.error && step.failure?.kind!=='other' && step.failure?.hint && <p className="failure-hint">{step.failure.hint}</p>}
            <ReviewSessionRecovery record={step.reviewSessionRecovery} state={step.state} error={step.error} testId={'review-session-recovery-'+step.id}/>
            <SummarySessionRecovery record={step.summarySessionRecovery} state={step.state} error={step.error} testId={'summary-session-recovery-'+step.id}/>
            <AttemptHistory step={step}/>
            {canTransfer && step.state==='running' && <button type="button" className="link-btn" data-testid={'transfer-'+step.id} disabled={pending} onClick={()=>onRetry(run,step,undefined,{transfer:true})}>换工具接力<Icon name="chevron" size={12}/></button>}
            {step.toolTransfers?.length>0 && <p className="step-brief">已将步骤交接给 {providerName(step.toolTransfers.at(-1).to.provider)}</p>}
            {step.reviewNotes?.length>0 && <p className="step-brief">{step.reviewNotes.at(-1).file} · 第 {step.reviewNotes.at(-1).startLine} 行返工</p>}
            {step===verificationReview && (reviewVerification?
              verificationLink(reviewVerification,archiveId(reviewVerification),verificationKind(reviewVerification),'',reviewContinuation):
              verificationLink(null,undefined,'补做项目验证','',reviewContinuation))}
            {retryable(thread,run,step) && <RetryStep run={run} step={step} onRetry={onRetry} pending={pending}/>}
          </div>
        </article>;
      return <section key={run.id} className="run-block" data-testid={'run-'+run.id} aria-label="任务对话">
        <RunSource source={run.source} workflowInfo={run.workflow} onOpen={onSource}/>
        {run.source?.kind==='diff-review' && <div className="run-source"><button type="button" data-testid={'diff-review-origin-'+run.id} onClick={()=>{
          const source=run.source;
          const origin=thread.runs.find(item=>item.id===source.runId);
          if(!onFileDiff || run.proposalId || origin?.proposalId || origin?.parallel) onInspect(source.runId,source.stepId);
          else onFileDiff(source.runId,source.stepId,source.file,source);
        }}><Icon name="edit" size={13}/>{run.source.file} · 第 {run.source.startLine}{run.source.endLine>run.source.startLine?'–'+run.source.endLine:''} 行返工</button></div>}
        <div className="user-message">
          <div className="user-meta">{ciRepair?'GitHub 检查返工':run.source?.kind==='automation'?'规则派发':'你'}<span>{timeText(run.createdAt)}</span></div>
          <div className="user-bubble">{ciRepair?<details className="text-fold" open={promptHit?true:undefined}>
            <summary>修复 PR #{run.source.prNumber} 的检查「{run.source.check}」</summary>
            <pre>{prompt}</pre>
          </details>:prompt}</div>
        </div>
        {edit && <div className="selection-context"><button type="button" onClick={()=>onVisual(edit.id)} data-testid={'view-proposal-'+run.id} title="到预览中查看这一处"><Icon name="screen" size={15}/><span>{edit.target.file} · {edit.target.selector}</span><strong>{edit.runId===run.id?(edit.undo?'已撤销采纳':editState[edit.state] || '查看试改'):'第 '+run.visualRevision+' 版'}</strong></button></div>}
        {singleAutomationFailure && <div className="run-priority" data-run-priority="" data-testid={'run-attention-'+run.id}>
          <h3>需要处理</h3>
          {failedVerification(singleAutomationFailure)}
        </div>}
        {!collaboration && <div className="responses">{replies.map(reply)}</div>}
        {result && <div className="run-priority" data-run-priority="" data-final-delivery="" data-testid={'final-result-'+run.id} data-step-id={result.id}>
          <div className="run-result-heading">
            <h3>最终交付</h3>
            {gitInHeading && gitEntry}
            {finalChecks.map(archivedVerification)}
            {copyDelivery}
            {saveDelivery}
          </div>
          {readOnlyNote && <p className="run-access-note" data-testid={'run-access-note-'+run.id}>{readOnlyNote}</p>}
          <FinalChanges run={run} project={thread.project} onOpen={onFileDiff}/>
          {reply(result)}
        </div>}
        {issues && <div className="run-priority" data-run-priority="" data-testid={'run-attention-'+run.id}>
          <h3>{run.state==='cancelled'?'任务已取消':'需要处理'}</h3>
          {attentionChecks?.map(failedVerification)}
          {passedChecks?.map(archivedVerification)}
          {runError}
          {issues.map(reply)}
          {failedDelivery && receipt}
          {saveDelivery}
        </div>}
        {running && <div className="responses">{running.map(reply)}</div>}
        {steps.filter(step=>step.originalReviewContinuation).map(step=><OriginalReviewContinuation key={step.id}
          step={step} run={run} onInspect={onInspect} onVerification={onVerification}/>)}
        {run.supplements?.length>0 && <RunSupplements thread={thread} run={run} hit={runHit} onInspect={onInspect} onReuse={onReuseSupplement}
          onRevise={onReviseSupplement} onSendNext={onSendQueuedSupplement} pending={pending}/>}
        {!issues && runError}
        <RecoveryLog recovery={run.recovery} policy={run.source?.recoveryPolicy} steps={steps} testId={'recovery-log-'+run.id}/>
        {!failedDelivery && receipt}
        {run.parallel && <ParallelSummary run={run} onOpen={onParallel}/>}
        {!result && readOnlyNote && <p className="run-access-note" data-testid={'run-access-note-'+run.id}>{readOnlyNote}</p>}
        <div className="run-foot"><StateLabel state={run.state}/><span>{steps.length} 个步骤</span>
          {!gitInHeading && gitEntry}
          {verification && verification!==singleAutomationFailure && !verificationReview && !attentionChecks && !finalChecks.length &&
            verificationLink(verification,verification.id?undefined:archiveId(verification),verification.preReview?'审查前测试':verification.automaticReview?'自动补测':'项目验证')}
          {onCapture && canCapture(run,steps) && <button type="button" className="workflow-capture" data-testid={'workflow-capture-'+run.id} disabled={pending} onClick={()=>onCapture(thread.id,run.id)}><Icon name="route" size={13}/>保存为流程</button>}
          <button className="run-inspect" onClick={()=>onInspect(run.id,null)}>执行详情<Icon name="chevron" size={12}/></button></div>
        {process.length>0 && <details className="text-fold collaboration-process" data-testid={'collaboration-process-'+run.id}
          open={process.some(step=>step.id===selected?.stepId)?true:undefined}>
          <summary>查看协作过程</summary>
          <div className="responses">{process.map(reply)}</div>
        </details>}
      </section>;
    })}</div>}
  </div>;
}

function StepDetail({step,run,thread,onInspect,onArtifact,onRetry,onVerification,pending,revealOriginalReview}) {
  const providerName=useProviderName();
  const hit=useHistoryHit('step',run.id,step.id);
  const [key,position]=sourcePath(hit,'step') || [];
  const origin=hit?<Origin hit={hit} record={step} anchor="step"/>:null;
  const parents = (step.dependsOn || []).map(id=>(run.steps||[]).find(s=>s.id===id)).filter(Boolean);
  const files=Array.isArray(step.files)?step.files:[];
  const supplementSubmission=step.supplementSubmissions?.at(-1);
  const evidence=step.changeEvidence;
  const diffSource=evidence?.source==='workspace'?'工作台写前写后采集':evidence?.source==='cli'?'CLI 自报差异':
    !run.parallel && !run.proposalId && !run.workflow && step.state!=='running'?'来源未标记':'';
  return <div className="timeline-detail">
    <div className="step-connection" data-testid={'step-model-'+step.id}><Icon name="terminal" size={13}/>{providerName(step.provider)} · {step.model || 'CLI 默认'}{step.effort?' · '+effortName(step.effort):''}</div>
    <Delivery step={step} run={run} onInspect={onInspect} details/>
    {step.goal && <div className="detail-section"><label>收到的任务</label><p>{key==='goal'?origin:step.goal}</p></div>}
    {supplementSubmission && <details className="text-fold" data-testid={'step-supplements-'+step.id}>
      <summary>补充要求 · 第 {supplementSubmission.attempt} 次执行</summary>
      <pre>{run.supplements?.filter((item,index)=>hasSubmission(step,item,index)).map(item=>item.text).join('\n\n')}</pre>
    </details>}
    {parents.length>0 && <div className="detail-section"><label>上游交付</label><div className="parent-steps">{parents.map(p=><button key={p.id} type="button" onClick={()=>onInspect(run.id,p.id)}>{p.roleName}<Icon name="chevron" size={11}/></button>)}</div></div>}
    {step.detail && <div className="detail-section"><label>最近进度</label><p>{key==='detail'?origin:step.detail}</p></div>}
    {(step.rawOutput || step.output) && <details className="text-fold" open={key==='rawOutput'?true:undefined}><summary>原始答复</summary><pre>{key==='rawOutput'?origin:step.rawOutput || step.output}</pre></details>}
    {step.visualEvidence && <details className="text-fold" data-testid={'preview-evidence-'+step.id}><summary>预览实测</summary><pre>{JSON.stringify(step.visualEvidence,null,2)}</pre></details>}
    {step.previewNote && <div className="detail-section"><label>用户的试用记录</label><p>{step.previewNote}</p></div>}
    {files.length>0 && <div className="detail-section"><label>{run.parallel?'此隔离副本的文件':'涉及文件'}</label>{files.map((f,i)=>
      <button key={f+'-'+i} className="artifact" title={f} type="button" onClick={()=>onArtifact(thread.id,f,run.proposalId,run.id,step.id)}><Icon name="file" size={14}/><span>{key==='files' && position===i?origin:f}</span><Icon name="open" size={12}/></button>)}</div>}
    {step.diff && <details className="text-fold" data-testid={'diff-'+step.id} open={key==='diff'?true:undefined}><summary>查看差异{diffSource?' · '+diffSource:''}{evidence?.excerpt?' · 节选':''}</summary><pre>{key==='diff'?origin:step.diff}</pre></details>}
    {evidence?.source==='files' && <p>仅有文件名</p>}
    {evidence?.captureComplete===false && <p>工作区采集不完整</p>}
    {step.sessionId && <details className="text-fold session"><summary>会话编号</summary><code>{step.sessionId}</code></details>}
    {step.error && <p className="inline-error">{key==='error'?origin:step.error}</p>}
    {step.error && step.failure?.kind!=='other' && step.failure?.hint && <p className="failure-hint">{step.failure.hint}</p>}
    <ReviewSessionRecovery record={step.reviewSessionRecovery} state={step.state} error={step.error} testId={'detail-review-session-recovery-'+step.id}/>
    <SummarySessionRecovery record={step.summarySessionRecovery} state={step.state} error={step.error} testId={'detail-summary-session-recovery-'+step.id} hit={key==='summarySessionRecovery'?hit:null} hostRecord={step} anchor="step"/>
    <OriginalReviewContinuation step={step} run={run} onVerification={onVerification} details reveal={revealOriginalReview}/>
    {hit && !['output','goal','detail','rawOutput','files','diff','error','summarySessionRecovery'].includes(key) && origin}
    <AttemptHistory step={step} scope="detail-" runId={run.id} reveal={revealOriginalReview}/>
    {retryable(thread,run,step) && <RetryStep run={run} step={step} onRetry={onRetry} pending={pending} details/>}
  </div>;
}

export function Inspector({project,thread,runId,stepId,originalReview,onInspect,onOpenProject,onArtifact,onRetry,onVerification,onClose,pending}) {
  const runs=thread?.runs || [];
  const run=runs.find(r=>r.id===runId) || (originalReview?undefined:runs.at(-1));
  const steps=run?.steps || [];
  const done=steps.filter(s=>s.state==='completed').length;
  const originalStep=originalReview?.stepId && Number.isSafeInteger(originalReview.attempt) && steps.find(step=>step.id===originalReview.stepId &&
    originalReviewTarget(step)?.attempt===originalReview.attempt);
  const expanded=originalReview?originalStep?.id:stepId;
  function toggle(step) {
    onInspect(run.id,expanded===step.id?null:step.id);
  }
  return <aside className="inspector" aria-label="执行详情" data-testid="inspector">
    <div className="inspector-top"><h2>任务详情</h2><button type="button" className="icon-btn" title="收起任务详情" aria-label="收起任务详情" onClick={onClose}><Icon name="close" size={15}/></button></div>
    <div className="inspector-body">
      <div className="project-info"><div className="section-kicker">当前项目</div><div className="project-heading"><Icon name="folder" size={17}/><strong>{projectName(project)}</strong>{project && <button className="icon-btn" title="打开项目文件夹" aria-label="打开项目文件夹" onClick={()=>onOpenProject(thread?.id || '')} data-testid="open-project"><Icon name="open" size={13}/></button>}</div>{project && <p className="project-path" title={project}>{project}</p>}</div>
      <div className="rail-rule"/>
      <div className="progress-heading"><h3>执行进度</h3>{steps.length>0 && <span>{done} / {steps.length}</span>}</div>
      {originalReview && !originalStep && <p role="status" data-testid="original-review-unavailable">原审查记录已不可用。</p>}
      {!steps.length?(originalReview && !run?null:<EmptyNote icon="clock" title={run?'正在准备任务':'等待任务'}>{run?'任务产生的步骤会显示在这里。':'发送任务后，可以在这里查看职位分工和交付文件。'}</EmptyNote>):
        <ol className="timeline">{steps.map(step=>{
          const open=Boolean(expanded) && expanded===step.id;
          return <li key={step.id} className={'timeline-item '+(open?'expanded ':'')+'timeline-'+step.state}>
            <button type="button" className="timeline-toggle" data-testid={'step-'+step.id} aria-expanded={open} onClick={()=>toggle(step)}>
              <span className="timeline-node"/><span className="timeline-content"><strong>{step.roleName}</strong>
                {(step.handoff || step.relation) && <small>{step.handoff ? (step.handoff.kind==='review'?'请人验收':'委托给')+' · '+step.handoff.targetRoleName : relationLabel(step,steps)}</small>}
                <StateLabel state={step.state}/></span><Icon name={open?'down':'chevron'} size={13}/>
            </button>
            {open && <StepDetail step={step} run={run} thread={thread} onInspect={onInspect} onArtifact={onArtifact} onRetry={onRetry} onVerification={onVerification} pending={pending} revealOriginalReview={step===originalStep}/>}
          </li>;
        })}</ol>}
    </div>
  </aside>;
}
