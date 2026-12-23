import React, {useContext,useEffect,useId,useLayoutEffect, useMemo, useRef, useState} from 'react';
import {EmptyNote, Icon, RichText, SnowflakeSpinner, StateLabel, canRetry, isActive, projectName, useProviderName, stateName, timeText} from './components.jsx';
import ModelIcon from './studio/ModelIcon.jsx';
import {runTimingView} from './run-status-view.mjs';
import {useStreamDelta} from './stream-store.mjs';
import {Badge,Button} from './affectui/index.jsx';
import {effortName} from './ModelChoices.jsx';
import {stepModelDisplay} from './step-model-display.mjs';
import ModelDecision from './StepModelDecision.jsx';
import DeliveryReceipt, {deliveryScope} from './DeliveryReceipt.jsx';
import {RecoveryLog} from './AutomationRecovery.jsx';
import {attemptDisplayError,summaryRecoveryState,summaryRecoveryVisibleErrors} from '../core/summary-recovery-view.cjs';
import {ParallelSummary} from './ParallelPane.jsx';
import {BranchChatReceipt} from './BranchDelivery.jsx';
import {HistoryHitContext,Origin,receiptId,sourcePath,useHistoryHit} from './HistoryOrigin.jsx';
import {submissionsFor,queuedRun} from '../core/run-supplements.cjs';
import {AsideSource,TransferRecords} from './RunContext.jsx';
import {finalDeliveryView,finalChanges,namedDraftOutcome,verificationKind,verificationStatus} from '../core/final-delivery-view.cjs';
import {runOutcome,withOutcome,recoverySummary,receiptState} from '../core/run-outcome.cjs';
import RunOutcome from './RunOutcome.jsx';
import {completedVerificationFailure,originalReviewTarget,reusablePreReviewReceipt,verificationLabel} from '../core/verification-results.cjs';
import {pendingNamedReview} from '../core/named-browser-receipts.cjs';
import {antigravityDenialReasonLabels,antigravityWriteConflictReceiptStage,antigravityWriteConflictStageLabel,
  antigravityWriteConflictReceiptReason,antigravityWriteConflictReasonLabel,
  isConfirmedAntigravityWriteConflictRecord,normalizeConflictRelativePath,resolveStepFailureDisplay,projectConflictFallbackFor} from '../core/provider-errors.cjs';
import {resolveMatchedRecoveryStop} from '../core/recovery-stop-view.cjs';
import './device-control.css';

export function StarterActions({onSample,onProject,onPreview,onFree,sampleActive=false,firstTask=false,disabled}) {
  const [expanded,setExpanded]=useState(false);
  const preview=<Button className="starter" size="sm" variant="secondary" data-testid="welcome-preview" disabled={disabled}
    onClick={onPreview} title="在网页预览中选中一处，交给前端修改" icon={<Icon name="screen" size={15}/>}>预览网页</Button>;
  return <div className={'starter-options'+(firstTask?' first-task':'')} aria-label="开始任务">
    {firstTask && <span className="starter-ready" role="status"><Icon name="check" size={14}/>工具已就绪</span>}
    <Button className={firstTask?'starter starter-project':'starter'} size="sm" variant="secondary" data-testid="welcome-project" disabled={disabled}
      onClick={onProject} title="选择本机项目文件夹" icon={<Icon name="folder" size={15}/>}>{firstTask?'打开自己的项目':'选择项目'}</Button>
    {!firstTask && preview}
    <Button className={firstTask?'starter starter-sample':'starter'} size="sm" variant={firstTask?'primary':'secondary'} data-testid="use-sample" disabled={disabled}
      onClick={onSample} title={sampleActive?'在当前示例商城中填入多职位协作任务草稿':'载入示例项目和任务草稿'} icon={<Icon name="route" size={15}/>}>{firstTask?'试用示例':sampleActive?'填入协作示例':'试用协作示例'}</Button>
    {firstTask && <Button className="starter" size="sm" variant="secondary" data-testid="welcome-more" aria-expanded={expanded}
      onClick={()=>setExpanded(v=>!v)}>{expanded?'收起':'更多'}</Button>}
    {firstTask && expanded && preview}
    {(!firstTask || expanded) && onFree && <Button className="starter" size="sm" variant="secondary" data-testid="welcome-free" disabled={disabled}
      onClick={onFree} title="切换到单模型自由对话" icon={<Icon name="messages" size={15}/>}>自由对话</Button>}
  </div>;
}

function VisibleReply({threadId,runId,step,hit}) {
  const [expanded,setExpanded]=useState(false);
  const delta=useStreamDelta(step.state==='running'?threadId:'',runId,step.id);
  const activeDelta=delta && step.state==='running' && (delta.attempt || 1)===(step.attempt || 1)?delta:null;
  const output=String(activeDelta && activeDelta.output!==undefined?activeDelta.output:(step.output || ''));
  const detail=activeDelta && activeDelta.detail?activeDelta.detail:step.detail;
  const long=output.length>2200;
  if(hit) return <div className="rich-text history-raw-output"><Origin hit={hit} record={step} anchor="step"/></div>;
  if (!output && step.state==='running') return <span className="step-brief is-running" data-testid={'step-thinking-'+step.id}><SnowflakeSpinner size={14}/><span>{detail || '正在处理…'}</span></span>;
  if (!output) return <span className="step-brief">{detail || (step.state==='queued'?'等待调度':'')}</span>;
  return <><RichText text={long && !expanded?output.slice(0,1900)+'…':output}/>
    {long && <button className="link-btn" type="button" onClick={()=>setExpanded(!expanded)}>{expanded?'收起长回复':'展开完整回复'}<Icon name={expanded?'down':'chevron'} size={13}/></button>}
  </>;
}

export function retryable(thread,run,step) {
  return canRetryStep(run,step,thread?.runs?.at(-1)?.id===run.id,thread?.visualEdits);
}

function canRetryStep(run,step,isLatest,visualEdits) {
  if(run.goal) return false;
  if(run.parallel && ['discarded','applied','applying'].includes(run.parallel.state)) return false;
  const staleNamedReview=pendingNamedReview(run,step);
  if(run.needsVisualRevision || isActive(run.state) || (!staleNamedReview && !isLatest) ||
      (!canRetry(step.state) && !(staleNamedReview && step.state==='completed'))) return false;
  if(!run.proposalId) return true;
  return visualEdits?.some(edit=>edit.id===run.proposalId && edit.runId===run.id && edit.state==='failed');
}

export {reusablePreReviewReceipt};

export function RetryStep({run,step,onRetry,repairTarget=null,conflictFallback=null,onDraftRepair,onCopyRepair,pending,details=false,scope='',initialSupplementOpen=false}) {
  const [note,setNote]=useState(step.previewNote || '');
  const [supplementOpen,setSupplementOpen]=useState(Boolean(initialSupplementOpen));
  const [evidence,setEvidence]=useState('');
  const [copyingRepair,setCopyingRepair]=useState(false);
  const [repairCopyFeedback,setRepairCopyFeedback]=useState('');
  const reviewing=run.proposalId && step.kind==='review' && step.verdict==='unverified';
  const deviceTask=['relay','device'].includes(run.source?.kind);
  const reusableReceipt=reusablePreReviewReceipt(run,step);
  const prefix=scope || (details?'detail-':'');
  useEffect(()=>{
    if(initialSupplementOpen && reusableReceipt) setSupplementOpen(true);
  },[initialSupplementOpen,reusableReceipt]);
  async function submitEvidence(event) {
    event.preventDefault();
    const trimmed=evidence.trim();
    if(pending || !trimmed || !reusableReceipt) return;
    const result=await onRetry(run,step,undefined,{reviewEvidence:trimmed,verificationId:reusableReceipt.id});
    if(result?.ok!==false) {
      setEvidence('');
      setSupplementOpen(false);
    }
  }
  async function copyRepair() {
    if(!repairTarget?.draftText || !onCopyRepair || copyingRepair) return;
    setCopyingRepair(true);
    setRepairCopyFeedback('');
    try {
      await onCopyRepair(repairTarget.draftText);
      setRepairCopyFeedback('已复制');
    } catch {
      setRepairCopyFeedback('复制失败');
    } finally {
      setCopyingRepair(false);
    }
  }
  return <div className="step-retry">
    {reviewing && <label className="field">你的预览试用结果（选填）
      <textarea rows={2} maxLength={1500} placeholder="例如，点了哪个按钮，页面出现了什么结果" value={note} onChange={e=>setNote(e.target.value)} data-testid={prefix+'retry-note-'+step.id}/>
    </label>}
    <div className="step-retry-actions"><button className={details?'subtle small-button':'retry-link'} disabled={pending} type="button" onClick={()=>onRetry(run,step,reviewing?note:undefined)} data-testid={prefix+'retry-'+step.id}>
      <Icon name="retry" size={14}/>{reviewing?'重新验收这一处':step.kind==='review' && !step.verdict?'重试审查':
        !run.source && !run.goal && !run.parallel && !run.workflow && !run.proposalId && !run.namedDraft && !step.parentStepId &&
        step.access==='write' && step.state==='failed' && step.error==='职位的委派回执不完整，请重试该步骤。' &&
        run.steps.some(s=>s.kind==='review' && s.state==='queued')?'恢复回执并继续':'重试这一步'}
    </button>
    {deviceTask?<small>仅可按本机确认的原职位和模型重试。</small>:
      <button className="retry-switch" type="button" disabled={pending} onClick={()=>onRetry(run,step,reviewing?note:undefined,{chooseModel:true})} data-testid={prefix+'switch-model-'+step.id}>换模型重试</button>}
    {!deviceTask && conflictFallback?.eligible && <button className={details?'subtle small-button':'retry-switch'} type="button"
      disabled={pending || !conflictFallback.available}
      title={conflictFallback.available?`使用项目备用模型 Codex${conflictFallback.modelOverride.model?' · '+conflictFallback.modelOverride.model:''} 接续`:conflictFallback.disabledReason}
      onClick={()=>onRetry(run,step,undefined,{modelOverride:conflictFallback.modelOverride,useProjectConflictFallback:true})}
      data-testid={prefix+'continue-project-fallback-'+step.id}>用项目备用模型接续</button>}
    {reusableReceipt && <button className={details?'subtle small-button':'retry-switch'} type="button" disabled={pending}
      aria-expanded={supplementOpen} onClick={()=>setSupplementOpen(open=>!open)} data-testid={prefix+'supplement-review-'+step.id}>补证并继续审查</button>}
    {repairTarget?.eligible && <>
      <button className={details?'subtle small-button':'retry-switch'} type="button"
        disabled={pending || !repairTarget.roleEnabled}
        title={repairTarget.roleEnabled?`为 ${repairTarget.devRole.name} 拟写修复要求草稿`:`原开发职位「${repairTarget.disabledRoleName}」已停用，请先启用该职位`}
        onClick={()=>onDraftRepair?.(run,step)}
        data-testid={prefix+'draft-repair-'+step.id}>拟写修复要求</button>
      {repairTarget.roleEnabled && onCopyRepair && <>
        <button className={details?'subtle small-button':'retry-switch'} type="button"
          disabled={pending || copyingRepair} onClick={copyRepair}
          data-testid={prefix+'copy-repair-'+step.id}>复制修复要求</button>
        <span className="copy-delivery-feedback" role="status" data-testid={prefix+'copy-repair-status-'+step.id}>{repairCopyFeedback}</span>
      </>}
    </>}</div>
    {repairTarget?.eligible && !repairTarget.roleEnabled && <p className="step-brief" data-testid={prefix+'draft-repair-disabled-'+step.id}>原开发职位「{repairTarget.disabledRoleName}」已停用，无法自动生成修复草稿。</p>}
    {!deviceTask && conflictFallback?.eligible && !conflictFallback.available && <p className="step-brief" data-testid={prefix+'continue-project-fallback-disabled-'+step.id}>{conflictFallback.disabledReason}</p>}
    {reusableReceipt && supplementOpen && <form className="step-retry-evidence" onSubmit={submitEvidence}>
      <label className="field">补充核对证据（必填，工作区未变时将复用测试回执）
        <textarea rows={3} maxLength={24000} placeholder="例如，说明已核对的历史证据、基线回执或复核结论" value={evidence}
          disabled={pending} onChange={e=>setEvidence(e.target.value)} data-testid={prefix+'review-evidence-'+step.id}/>
      </label>
      <div className="step-retry-actions">
        <button type="submit" className="primary small-button" disabled={pending || !evidence.trim()} data-testid={prefix+'confirm-supplement-review-'+step.id}>提交补证并继续审查</button>
        <button type="button" className="subtle small-button" disabled={pending} onClick={()=>setSupplementOpen(false)} data-testid={prefix+'cancel-supplement-review-'+step.id}>取消</button>
      </div>
    </form>}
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

const antigravityFileKind={edit:'编辑',move:'移动',delete:'删除'};
const antigravityWriteStatus={conflict:'写入冲突，未提交',cancelled:'写入已取消',unknown:'写入结果未知'};

function UnverifiedFileChanges({records,hit,hostRecord,anchor}) {
  if(!records?.length) return null;
  const [,selectedRecord,,selectedPath]=sourcePath(hit,anchor) || [];
  return <details className="text-fold unverified-file-changes" open={hit?true:undefined}>
    <summary>Antigravity 文件变更待验证</summary>
    <pre>{records.map((record,recordIndex)=>{
      const {committed,status,toolCallId,kinds,paths,recoveryPath,recoveryPending}=record || {};
      const conflict=isConfirmedAntigravityWriteConflictRecord(record);
      const pathList=(Array.isArray(paths)?paths:[]).map((file,pathIndex)=>({
        file:status==='conflict'?normalizeConflictRelativePath(file):String(file ?? ''),pathIndex,
      })).filter(({file})=>status!=='conflict' || file);
      const description=committed===true ? '写入已提交，替换时原内容待核实' :
        (status!=='conflict' || conflict ? antigravityWriteStatus[status] : '') ||
        (Array.isArray(kinds) && kinds.map(kind=>antigravityFileKind[kind]).filter(Boolean).join('、')) || '工具类型待核实';
      const suffix=[
        conflict && antigravityWriteConflictStageLabel(antigravityWriteConflictReceiptStage(record)),
        conflict && antigravityWriteConflictReasonLabel(antigravityWriteConflictReceiptReason(record)),
        (status!=='conflict' || conflict) && recoveryPath && (recoveryPending===true?'恢复位置待核实：':'恢复目录：')+recoveryPath,
      ].filter(Boolean).map(value=>' · '+value).join('');
      return <React.Fragment key={recordIndex}>{recordIndex>0 && '\n'}{[description,toolCallId].filter(Boolean).join(' · ')}{' · '}
        {pathList.length?pathList.map(({file,pathIndex},index)=><React.Fragment key={pathIndex}>
          {index>0 && '、'}{hit && selectedRecord===recordIndex && pathIndex===selectedPath?
            <Origin hit={hit} record={hostRecord} anchor={anchor}/>:file}
        </React.Fragment>):'未提供文件路径'}{suffix}</React.Fragment>;
    })}</pre>
  </details>;
}

function FailureHint({failure, testId}) {
  if(!failure || failure.kind==='other' || !failure.hint) return null;
  const badge=failure.kind==='model'?failure.modelFailure
    :failure.kind==='review'?{badgeLabel:failure.title,tone:failure.verdict==='fail'?'danger':'warning'}
    :null;
  return <div className="failure-hint-block" data-testid={testId}>
    {badge?.badgeLabel && <Badge className="failure-reason-badge" tone={badge.tone || 'warning'} size="sm"
      data-testid={testId?testId+'-badge':undefined}>{badge.badgeLabel}</Badge>}
    <p className="failure-hint">{failure.hint}</p>
  </div>;
}

function PermissionDenialReasons({failure,records}) {
  if(failure?.kind!=='empty' || !failure.observedPermissionDenial) return null;
  const labels=antigravityDenialReasonLabels(failure.denialReasons);
  if(!labels.length) return null;
  if(failure.denialReasons.includes('write-conflict') && !records?.some(isConfirmedAntigravityWriteConflictRecord)) {
    labels.push(antigravityWriteConflictStageLabel(),antigravityWriteConflictReasonLabel());
  }
  return <p className="failure-hint">本轮观察到的权限拒绝原因：{labels.join('；')}。</p>;
}

function RecoveryStopNote({run,step,testId,details=false}) {
  const stop=resolveMatchedRecoveryStop(run,step);
  if(!stop) return null;
  if(details) {
    return <div className="detail-section" data-testid={testId}>
      <label>Codex 自动接续已停止</label>
      <p data-testid={testId+'-reason'}>{stop.detail}</p>
      {stop.captureIncomplete && <p className="step-brief" data-testid={testId+'-evidence'}>工作台回执：工作区改动采集不完整，请先核对已有改动记录。</p>}
    </div>;
  }
  return <div className="failure-hint-block" data-testid={testId}>
    <Badge className="failure-reason-badge" tone="warning" size="sm">Codex 自动接续已停止</Badge>
    <p className="failure-hint" data-testid={testId+'-reason'}>{stop.detail}</p>
  </div>;
}

function preReviewReceipt(run,verificationId) {
  if(typeof verificationId!=='string' || !verificationId) return null;
  return run?.verifications?.find(item=>item?.id===verificationId && item.kind==='test' && item.preReview) || null;
}

function PreReviewReceipt({run,verificationId,reusedFrom=0,onVerification,testId,section=false,showLink=true}) {
  if(typeof verificationId!=='string' || !verificationId) return null;
  const record=preReviewReceipt(run,verificationId);
  if(!showLink && !reusedFrom) return null;
  const content=<div className="pre-review-receipt">
    {showLink && (record?<button type="button" className="link-btn" data-testid={testId} title={'回执 '+verificationId}
      disabled={!onVerification || !run?.id} onClick={()=>onVerification?.(run.id,verificationId)}>
      查看测试回执{verificationStatus[record.state]?' · '+verificationStatus[record.state]:''}
    </button>:<span className="step-brief" data-testid={testId+'-unavailable'}>测试回执已不可用</span>)}
    {record && reusedFrom>0 && <span className="step-brief" data-testid={testId+'-reused'}>复用第 {reusedFrom} 次回执</span>}
  </div>;
  return section?<div className="detail-section"><label>审查前测试</label>{content}</div>:content;
}

function ProjectConflictFallbackBadge({attempt}) {
  return projectConflictFallbackFor(attempt) && <Badge tone="info" size="sm">项目备用模型接续</Badge>;
}

function AttemptHistory({step,run=null,onVerification=null,scope='',runId='',reveal=false,showCurrentReceipt=true}) {
  const providerName=useProviderName();
  const selected=useHistoryHit('attempt',runId,step.id);
  const hit=scope==='detail-'?selected:null;
  if(!step.attemptHistory?.length) return null;
  const firstByVerification=new Map();
  const historyRows=step.attemptHistory.map((item,index)=>{
    const number=item.attempt || index+1;
    const verificationId=typeof item.preReviewVerificationId==='string'?item.preReviewVerificationId:'';
    const reusedFrom=verificationId?firstByVerification.get(verificationId) || 0:0;
    if(verificationId && !reusedFrom) firstByVerification.set(verificationId,number);
    return {item,number,reusedFrom};
  });
  const currentVerificationId=typeof step.preReviewVerificationId==='string'?step.preReviewVerificationId:'';
  const currentReusedFrom=currentVerificationId?firstByVerification.get(currentVerificationId) || 0:0;
  const currentModelInfo=stepModelDisplay(step,{isCurrent:true,providerName,effortName});
  return <details className="text-fold attempt-history" data-testid={scope+'attempt-history-'+step.id} open={hit || reveal?true:undefined}>
    <summary>尝试记录 · 第 {step.attempt} 次{step.state==='completed'?'已完成':''}</summary>
    <ol>{historyRows.map(({item,number,reusedFrom})=>{const target=hit?.attempt===number?hit:null,key=sourcePath(target,'attempt')?.[0];
    const failure=resolveStepFailureDisplay(item);
    const error=failure?.kind==='review'?item.error:attemptDisplayError(item);
    const modelInfo=stepModelDisplay(item,{providerName,effortName});
    return <li key={number} data-attempt={number}>
      <strong>第 {number} 次 · {modelInfo.providerLabel}</strong>
      <ProjectConflictFallbackBadge attempt={item}/>
      <span data-testid={scope+'attempt-requested-'+step.id+'-'+number}>请求模型 {modelInfo.requestedModelText} · 思考程度 {modelInfo.requestedEffortText}</span>
      <span data-testid={scope+'attempt-actual-'+step.id+'-'+number}>工具回报模型 {modelInfo.actualModelText} · 思考程度 {modelInfo.actualEffortText}</span>
      <span>{stateName(item.state)}{item.finishedAt?' · '+timeText(item.finishedAt):''}</span>
      <PreReviewReceipt run={run} verificationId={item.preReviewVerificationId} reusedFrom={reusedFrom} onVerification={onVerification} testId={scope+'pre-review-verification-'+step.id+'-'+number}/>
      {error && <p>{key==='error'?<Origin hit={target} record={item} anchor="attempt"/>:error}</p>}
      <FailureHint failure={failure} testId={scope+'attempt-failure-hint-'+step.id+'-'+number}/>
      <PermissionDenialReasons failure={failure} records={item.unverifiedFileChanges}/>
      <ReviewSessionRecovery record={item.reviewSessionRecovery} state={item.state} error={error}/>
      <SummarySessionRecovery record={item.summarySessionRecovery} state={item.state} error={error} testId={scope+'attempt-summary-session-recovery-'+step.id+'-'+number} hit={key==='summarySessionRecovery'?target:null} hostRecord={item} anchor="attempt"/>
      {item.files?.length>0 && <p>当时已记录的文件：{key==='files'?<Origin hit={target} record={item} anchor="attempt"/>:item.files.join('、')}</p>}
      <UnverifiedFileChanges records={item.unverifiedFileChanges} hit={key==='unverifiedFileChanges'?target:null} hostRecord={item} anchor="attempt"/>
      {item.output && <details open={key==='output'?true:undefined}><summary>当时的回复节选</summary><pre>{key==='output'?<Origin hit={target} record={item} anchor="attempt"/>:item.output}</pre></details>}
      {item.diff && <details open={key==='diff'?true:undefined}><summary>当时的改动节选</summary><pre>{key==='diff'?<Origin hit={target} record={item} anchor="attempt"/>:item.diff}</pre></details>}
      {target && !['error','files','output','diff','summarySessionRecovery','unverifiedFileChanges'].includes(key) && <Origin hit={target} record={item} anchor="attempt" as="pre"/>}
    </li>;})}<li className="current-attempt"><strong>第 {step.attempt} 次 · {currentModelInfo.providerLabel}</strong><ProjectConflictFallbackBadge attempt={step}/><span data-testid={scope+'attempt-requested-'+step.id+'-current'}>请求模型 {currentModelInfo.requestedModelText} · 思考程度 {currentModelInfo.requestedEffortText}</span><span data-testid={scope+'attempt-actual-'+step.id+'-current'}>工具回报模型 {currentModelInfo.actualModelText} · 思考程度 {currentModelInfo.actualEffortText}</span><span>{stateName(step.state)}</span><PreReviewReceipt run={run} verificationId={step.preReviewVerificationId} reusedFrom={currentReusedFrom} onVerification={onVerification} testId={scope+'pre-review-verification-'+step.id} showLink={showCurrentReceipt}/></li></ol>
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

const verdictName={pass:'审查通过',fail:'需要修正',unverified:'尚未验证'};

function Delivery({step,run,onInspect,details=false,showVerdict=true}) {
  const label=relationLabel(step,run.steps);
  const request=step.handoff;
  const correction=step.deliveryRemediation;
  const criterion=correction?.itemId && (run.acceptance ?? run.source?.acceptance)?.items?.find(item=>item.id===correction.itemId);
  if(!label && !request && !(showVerdict && step.verdict) && !correction) return null;
  return <div className="delivery" data-testid={(details?'detail-delivery-':'delivery-')+step.id}>
    {label && <span className="delivery-context">{label}</span>}
    {correction && <button type="button" className="delivery-origin" data-testid={(details?'detail-':'')+'remediation-origin-'+step.id} onClick={()=>onInspect(run.id,correction.stepId)} title="查看这次补交对应的原步骤">
      <Icon name="retry" size={13}/>{criterion?'返工：'+criterion.text:'补交'+deliveryScope(correction.scopes)} · 查看原步骤<Icon name="chevron" size={12}/>
    </button>}
    {request && <button type="button" className="handoff-card" data-testid={(details?'detail-handoff-':'handoff-')+step.id} onClick={()=>onInspect(run.id,request.childStepId)}>
      <Icon name="route" size={16}/><span><strong>{step.roleName} → {request.targetRoleName}</strong><small>{request.goal}</small></span><Icon name="chevron" size={13}/>
    </button>}
    {showVerdict && step.verdict && <span className={'review-verdict verdict-'+step.verdict}>{verdictName[step.verdict] || step.verdict}</span>}
  </div>;
}

const editState={running:'正在试改',ready:'待你采纳',accepted:'已采纳',failed:'需处理',unchanged:'无文件改动',discarded:'已放弃'};

function canCapture(run,steps,checklist) {
  const conditions=run.acceptance || run.source?.acceptance;
  return run.state==='completed' && !run.parallel && !run.proposalId && !run.namedDraft && !run.workflow && !run.source?.workflowId && !['workflow','aside'].includes(run.source?.kind) &&
    steps.length>0 && steps.every(step=>step.state==='completed') && (!conditions || (checklist || run.deliveryChecks?.at(-1))?.state==='passed');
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
      for(const submission of submissionsFor(step,item,index)) recipients.push({step,stepNumber:stepIndex+1,submission});
    }
    const nextRun=item.mode==='next'?queuedRun(thread,item.id):null;
    const editable=onRevise && !item.withdrawnAt && !nextRun && !recipients.length && !run.supplementLocks?.includes(item.id);
    const editingHere=editable && editing?.id===item.id;
    const hitHere=hit?.recordId===item.id && hit?.valuePath?.at(-1)==='text';
    return <div className="user-message supplement-message" key={item.id} data-testid={'supplement-'+item.id}>
      <div className="user-meta">{item.mode==='next'?'排队要求 · 下一轮':item.mode==='steer'?'即时补充 · 当前步骤':'补充要求 · 后续步骤'}<span>{timeText(item.createdAt)}</span></div>
      <div className="user-bubble">{hitHere?<Origin hit={hit} record={run} anchor="run"/>:item.text}</div>
      <div className="supplement-status" aria-live="polite" data-testid={'supplement-status-'+item.id}>
        {item.withdrawnAt?<span>已撤回</span>:nextRun?<button type="button" className="link-btn" onClick={()=>onInspect(nextRun.id,null)}>已转到下一轮<Icon name="chevron" size={12}/></button>:
          item.mode==='next'?<><span>{waiting?'已排到下一轮':run.followupError || '等待开始下一轮'}</span>
            {!waiting && onSendNext && <button type="button" className="link-btn" disabled={pending || thread.runs.some(item=>isActive(item.state))} onClick={()=>onSendNext(run.id,item)}>开始下一轮</button>}</>:
          recipients.length>0?<><span>已发给</span>{recipients.map(({step,stepNumber,submission})=>
          <button type="button" className="link-btn" key={step.id+'-'+submission.attempt+'-'+submission.submittedAt} onClick={()=>onInspect(run.id,step.id)}>
            {step.roleName} · 第 {stepNumber} 步{submission.attempt?` · 第 ${submission.attempt} 次`:''} <span>{timeText(submission.submittedAt)}</span>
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

function CopyDelivery({runId,text,onCopy,outcome}) {
  const [copying,setCopying]=useState(false);
  const [feedback,setFeedback]=useState('');
  async function copy(includeChecks=false) {
    setCopying(true);
    setFeedback('');
    try {
      await onCopy(includeChecks?withOutcome(text,outcome):text);
      setFeedback(includeChecks?'已连同验证复制':'已复制');
    } catch {
      setFeedback('复制失败');
    } finally {
      setCopying(false);
    }
  }
  return <>
    <button type="button" className="workflow-capture" disabled={copying} onClick={()=>copy()} title="原样复制交付正文"
      data-testid={'copy-delivery-'+runId}>复制交付</button>
    {outcome && <button type="button" className="workflow-capture" disabled={copying} onClick={()=>copy(true)}
      data-testid={'copy-outcome-'+runId}>连同验证复制</button>}
    <span className="copy-delivery-feedback" role="status" data-testid={'copy-delivery-status-'+runId}>{feedback}</span>
  </>;
}

function DeviceReplies({run}) {
  return <section className="device-replies" data-testid={'device-replies-'+run.id} aria-label="本轮设备留言">
    <strong>设备留言</strong>
    <span>仅供你查看，不发送给模型，也不启动新轮次。</span>
    <ul>{run.deviceReplies.map((reply,index)=><li key={index}>
      <div>{reply.kind==='decision'?'待决策回复 · ':''}设备 {reply.deviceId} · {timeText(reply.at)}</div>
      <p>{reply.text}</p>
    </li>)}</ul>
  </section>;
}

function GoalStatus({report}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [diff,setDiff]=useState('');
  const lock=useRef(false);
  const {threadId,runId,version,state,files,adoptedAt}=report;
  if(report.incomplete) return <section className="goal-conversation" data-testid={'goal-incomplete-'+runId}>
    <strong>持续目标 · 记录待核对</strong>
    <p>{report.reason}</p>
  </section>;
  const active=['queued','running'].includes(state);
  async function request(action) {
    if(lock.current) return;
    lock.current=true;setBusy(true);setError('');
    try {
      const result=await window.agentDeck.changeGoal({threadId,runId,version,action});
      if(action==='diff') setDiff(result.diff || '当前版本没有可预览的文本差异。');
    } catch(problem) {setError(problem.message);}
    finally {lock.current=false;setBusy(false);}
  }
  return <section className="goal-conversation" data-testid={'goal-status-'+runId}>
    <strong>持续目标 · {report.phase} · 第 {report.round} / {report.config.maxRounds} 轮</strong>
    <p>{adoptedAt?'已在本机采纳':'隔离草稿'} · 剩余 {report.remaining} 次动作 · 已改 {files.length} 个文件</p>
    {report.reason && <p>{report.reason}</p>}
    <p>{report.next}{!active && !adoptedAt && ' 在「自动化 → 持续目标」查看验收报告和可用操作。'}</p>
    {active && <button type="button" className="subtle small-button" disabled={busy}
      data-testid={'goal-task-pause-'+runId} onClick={()=>request('pause')}>暂停目标</button>}
    {!active && !adoptedAt && files.length>0 && <button type="button" className="subtle small-button" disabled={busy}
      data-testid={'goal-task-diff-'+runId} onClick={()=>diff?setDiff(''):request('diff')}>{diff?'收起草稿差异':'查看草稿差异'}</button>}
    {error && <p className="inline-error" role="alert">{error}</p>}
    {diff && <pre>{diff}</pre>}
  </section>;
}

function ExperienceReferences({run,project,onOrigin,revision}) {
  const scopes={task:'任务',role:'职位',project:'项目',global:'全局通用'};
  const [expanded,setExpanded]=useState(false);
  const [current,setCurrent]=useState(null);
  useEffect(()=>{
    if(!expanded) return;
    let active=true;
    setCurrent(null);
    window.agentDeck?.experienceInfo?.({project}).then(info=>{
      if(active) setCurrent(new Map(info.items.map(item=>[item.id,item])));
    }).catch(()=>{if(active) setCurrent(new Map());});
    return ()=>{active=false;};
  },[project,expanded,revision]);
  const entries=run.steps.flatMap(step=>[...(step.attemptHistory || []),step].flatMap(attempt=>
    (attempt.experienceRefs || []).map(ref=>({step,attempt:attempt.attempt || 1,ref}))));
  if(!entries.length) return null;
  return <details className="text-fold experience-references" onToggle={event=>setExpanded(event.currentTarget.open)}
    data-testid={'experience-refs-'+run.id}>
    <summary>本轮引用的经验 · {entries.length} 次</summary>
    {expanded && entries.map(({step,attempt,ref})=>{
      const item=current?.get(ref.id);
      const matches=item?.version===ref.version;
      return <div key={step.id+'-'+attempt+'-'+ref.id}>
        <span>{step.roleName} · 第 {attempt} 次 · {scopes[ref.scope] || '历史'}经验</span>
        {matches && <strong>{item.topic}</strong>}
        <code>{ref.id} · v{ref.version}</code>
        {matches && item.scope!=='global' && item.sourceAvailable && item.threadId && item.runId && onOrigin && <button type="button" className="link-btn"
          onClick={()=>onOrigin(item.threadId,item.runId)}>查看来源</button>}
        {current && !matches && <span>仅保留历史标识</span>}
      </div>;
    })}
  </details>;
}

const RunBlock=React.memo(function RunBlock({onRunExperience,run,threadId,project,projectBusy,visualEdits,relatedThread,hit,relayReadOnly,isLatest,onInspect,onVisual,onSource,onOrigin,onDiscuss,canTrial,onCapture,onArtifact,onRecheck,onRemediate,onVerifyCriteria,onVerification,onFileDiff,onParallel,onRetry,repairDraftFor,conflictFallbackFor,onDraftRepair,onCopyRepair,onReuseSupplement,onReviseSupplement,onSendQueuedSupplement,canTransfer,onGitDelivery,onCopyDelivery,onSaveDelivery,onAcceptNamed,onExperience,experienceRevision,pending}) {
      const providerName=useProviderName();
      const steps=run.steps || [];
      const namedReview=steps.find(step=>pendingNamedReview(run,step) && canRetryStep(run,step,isLatest,visualEdits));
      const edit=run.proposalId && visualEdits?.find(item=>item.id===run.proposalId);
      const {collaboration,finalReply,saveableReply,browser,test,verification,readOnlyNote,checklist}=finalDeliveryView(run);
      const outcome=runOutcome(run);
      const recovery=recoverySummary(run);
      const draftOutcome=namedDraftOutcome(run);
      const selected=hit?.runId===run.id?hit:null;
      const runHit=selected?.scope==='run'?selected:null;
      const ciRepair=run.source?.kind==='ci-repair';
      const promptHit=runHit?.valuePath?.at(-1)==='prompt';
      const prompt=promptHit?<Origin hit={runHit} record={run} anchor="run"/>:run.prompt;
      const {running,result,issues,failedDelivery,attentionChecks}=collaboration || {};
      const singleVerificationFailure=!run.parallel && !run.proposalId && !collaboration
        ?completedVerificationFailure(run):undefined;
      const singleAutomationFailure=run.source?.kind==='automation'?singleVerificationFailure:undefined;
      const verificationReview=isLatest && run.state!=='cancelled' &&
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
        <div className="run-error">{runHit?.field==='error'?<>{relayReadOnly && run.relayPause && '暂停时的记录 · '}
          <Origin hit={runHit} record={run} anchor="run"/></>:relayReadOnly && run.relayPause?.state==='paused'?
          '交接前已暂停，原步骤和文件记录保留。请按当前交接状态处理。':run.error}</div>;
      const receipt=<DeliveryReceipt run={run} onCheck={onRecheck} onRemediate={onRemediate} onVerifyCriteria={onVerifyCriteria}
        onVerification={onVerification} onInspect={onInspect} onFile={onArtifact && (path=>onArtifact(threadId,path,run.proposalId))}
        pending={pending} isLatest={isLatest}/>;
      const finalChecks=result?[browser,test].filter(record=>verificationStatus[record?.state]):[];
      const gitInHeading=Boolean(result && !ciRepair && run.gitDelivery);
      const gitReadTime=gitInHeading && timeText(run.gitDelivery.pr?.checkedAt || run.gitDelivery.prCheckedAt);
      const gitEntry=onGitDelivery && (run.gitDelivery || run.taskChanges?.length || run.parallel?.applied || edit?.state==='accepted') &&
        <button type="button" className="workflow-capture" data-testid={'open-git-'+run.id}
          title={gitReadTime?'上次读取 PR 状态 · '+gitReadTime:undefined} onClick={()=>onGitDelivery(run.id)}><Icon name="branch" size={13}/>
          {gitInHeading?gitDeliveryLabel(run.gitDelivery):run.gitDelivery?'查看 Git 提交':'Git 交付'}</button>;
      const reviewContinuation=verificationReview?.state==='failed' && verificationReview.access==='read' && !run.parallel && !run.proposalId && !run.namedDraft
        ?{stepId:verificationReview.id,expectedAttempt:verificationReview.attempt || 1}:undefined;
      const verificationLink=(record,recordId,label='项目验证',suffix='',continuation,selectFailedTest)=><button type="button" className="workflow-capture" key={recordId ?? suffix}
        data-testid={'open-verification-'+run.id+suffix} onClick={()=>onVerification(run.id,recordId,continuation,selectFailedTest)}><Icon name="verify" size={13}/>
        {label}{record?.state==='passed' && receiptState(record,run)==='stale'?'回执已过期':
          record?.state==='passed' && receiptState(record,run)==='unknown'?'待核实':verificationStatus[record?.state] || ''}</button>;
      const archiveId=record=>receiptId(record,run.verifications.lastIndexOf(record));
      const archivedVerification=record=>verificationLink(record,archiveId(record),verificationKind(record),record.kind?'-'+record.kind:'');
      const failedVerification=record=>{
        const id=archiveId(record);
        return verificationLink(record,id,verificationLabel(record),'-'+id,undefined,record.kind==='test' && record.state==='failed');
      };
      const passedChecks=attentionChecks && [browser,test].filter(record=>record?.state==='passed' &&
        !attentionChecks.some(failure=>failure.kind===record.kind) && record!==reviewVerification);
      const outcomeItems=<RunOutcome outcome={outcome} runId={run.id} shown={finalChecks.map(archiveId)}
        onOpen={item=>onVerification(run.id,item.recordId,undefined,item.kind==='test' && item.state==='failed')}/>;
      const copyDelivery=onCopyDelivery && saveableReply && !issues && !singleVerificationFailure &&
        <CopyDelivery key={saveableReply.id+'-'+(saveableReply.attempt || 1)} runId={run.id} text={saveableReply.output} onCopy={onCopyDelivery} outcome={outcome}/>;
      const saveDelivery=onSaveDelivery && saveableReply?.id && <button type="button" className="workflow-capture" disabled={pending}
        data-testid={'save-delivery-'+run.id}
        onClick={()=>onSaveDelivery({threadId,runId:run.id,stepId:saveableReply.id,attempt:saveableReply.attempt || 1})}>
        <Icon name="file" size={13}/>保存交付记录</button>;
      const reply=step=>{
        const stepFailure=resolveStepFailureDisplay(step);
        return <article key={step.id} className="step-response" data-testid={'reply-'+step.id} data-final-delivery={step===finalReply?'':undefined}>
          {step.localSummary?<Icon name="route" size={22}/>:<ModelIcon provider={step.provider} model={step.confirmedModel || step.model} size={22}/>}
          <div className="response-content">
            <div className="response-meta"><strong>{step.roleName}</strong><span>{step.localSummary?'工作台本地汇总':providerName(step.provider)}</span><button type="button" className="inspect-link" title="查看执行详情" aria-label={'查看'+step.roleName+'执行详情'} onClick={()=>onInspect(run.id,step.id)}><Icon name="sidebar" size={14}/></button>
              {!result && step===saveableReply && copyDelivery}
              {!result && !issues && step===saveableReply && saveDelivery}
            </div>
            {!result && !issues && step===finalReply && outcome && <div className="run-outcome-line">{outcomeItems}</div>}
            <Delivery step={step} run={run} onInspect={onInspect}
              showVerdict={!(step===(result || finalReply) && step.verdict==='pass' && outcome?.items.some(item=>item.kind==='review' && item.state==='passed'))}/>
            {step.receiptRecovery?.attempt===(step.attempt || 1) && <div className="run-outcome-line" role="status">已恢复完成回执 · 未重复执行本步骤 · 验收结果请看后续步骤</div>}
            <VisibleReply threadId={threadId} runId={run.id} step={step} hit={selected?.scope==='step' && selected.stepId===step.id && selected.field==='reply' && selected.valuePath?.at(-1)==='output'?selected:null}/>
            <UnverifiedFileChanges records={step.unverifiedFileChanges}/>
            {run.parallel && <BranchChatReceipt step={step} runId={run.id} onOpen={onParallel}/>}
            {step.error && <div className="inline-error">{step.error}</div>}
            {step.error && <FailureHint failure={stepFailure} testId={'step-failure-hint-'+step.id}/>}
            <RecoveryStopNote run={run} step={step} testId={'recovery-stop-'+step.id}/>
            <PermissionDenialReasons failure={stepFailure} records={step.unverifiedFileChanges}/>
            <ReviewSessionRecovery record={step.reviewSessionRecovery} state={step.state} error={step.error} testId={'review-session-recovery-'+step.id}/>
            <SummarySessionRecovery record={step.summarySessionRecovery} state={step.state} error={step.error} testId={'summary-session-recovery-'+step.id}/>
            <AttemptHistory step={step} run={run} onVerification={onVerification}/>
            {canTransfer && !['relay','device'].includes(run.source?.kind) && step.state==='running' && <button type="button" className="link-btn" data-testid={'transfer-'+step.id} disabled={pending} onClick={()=>onRetry(run,step,undefined,{transfer:true})}>换工具接力<Icon name="chevron" size={12}/></button>}
            <TransferRecords run={run} step={step} onVerification={onVerification}/>
            {step.reviewNotes?.length>0 && <p className="step-brief">{step.reviewNotes.at(-1).file} · 第 {step.reviewNotes.at(-1).startLine} 行返工</p>}
            {step===verificationReview && (reviewVerification?
              verificationLink(reviewVerification,archiveId(reviewVerification),verificationKind(reviewVerification),'',reviewContinuation):
              verificationLink(null,undefined,'补做项目验证','',reviewContinuation))}
            {step!==namedReview && canRetryStep(run,step,isLatest,visualEdits) && <RetryStep run={run} step={step} onRetry={onRetry} repairTarget={repairDraftFor?.(run,step)} conflictFallback={conflictFallbackFor?.(run,step)} onDraftRepair={onDraftRepair} onCopyRepair={onCopyRepair} pending={pending}/>}
          </div>
        </article>;
      };
      return <section className="run-block" data-testid={'run-'+run.id} aria-label="任务对话">
        <RunSource source={run.source} workflowInfo={run.workflow} onOpen={onSource}/>
        <AsideSource run={run} onOrigin={onOrigin}/>
        {run.parallel && run.source?.trialRunId && <div className="run-source">
          <button type="button" data-testid={'trial-origin-'+run.id} onClick={()=>onOrigin(threadId,run.source.trialRunId)}>
            查看来源方案<Icon name="chevron" size={12}/>
          </button>
        </div>}
        {run.source?.kind==='diff-review' && <div className="run-source"><button type="button" data-testid={'diff-review-origin-'+run.id} onClick={()=>{
          const source=run.source;
          const origin=relatedThread.runs.find(item=>item.id===source.runId);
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
        {run.namedDraft && <details className="text-fold" data-testid={'named-draft-'+run.id}>
          <summary>{{preparing:'正在准备具名草稿','read-only':'具名请求 · 只读',draft:'具名草稿已保留',ready:'具名草稿 · 待采纳',
            adopted:'具名草稿 · 已采纳',conflict:'采纳冲突 · 草稿已保留'}[run.namedDraft.state]}</summary>
          {run.namedDraft.directory && <p>{run.namedDraft.directory}</p>}
          {run.namedDraft.error && <p>{run.namedDraft.error}</p>}
          {run.namedDraft.diff && <pre>{run.namedDraft.diff}</pre>}
          {run.namedDraft.state==='ready' && onAcceptNamed && <button type="button" className="subtle small-button"
            disabled={pending || projectBusy} onClick={()=>onAcceptNamed(run.id,run.namedDraft.version)}>仅采纳授权文件</button>}
        </details>}
        {namedReview && <button type="button" className="subtle small-button" data-testid={'retry-named-review-'+namedReview.id}
          disabled={pending} onClick={()=>onRetry(run,namedReview)}>重新进行只读审查</button>}
        {recovery && <div className="run-outcome-line" data-testid={'run-recovery-'+run.id}>
          {recovery.previous && <span className="recovery-previous">{recovery.previous}</span>}
          <strong className="recovery-cause">{recovery.label}</strong>
        </div>}
        {singleAutomationFailure && <div className="run-priority" data-run-priority="" data-testid={'run-attention-'+run.id}>
          <h3>需要处理</h3>
          {failedVerification(singleAutomationFailure)}
        </div>}
        {!collaboration && <div className="responses">{replies.map(reply)}</div>}
        {result && <div className="run-priority" data-run-priority="" data-final-delivery="" data-testid={'final-result-'+run.id} data-step-id={result.id}>
          <div className="run-result-heading">
            <h3>{draftOutcome?.label || '最终交付'}</h3>
            {outcome?.needsTest && <strong className="outcome-gap">待补项目测试</strong>}
            {outcomeItems}
            {gitInHeading && gitEntry}
            {finalChecks.map(archivedVerification)}
            <div className="result-utilities">{copyDelivery}{saveDelivery}</div>
          </div>
          {readOnlyNote && <p className="run-access-note" data-testid={'run-access-note-'+run.id}>{readOnlyNote}</p>}
          <FinalChanges run={run} project={project} onOpen={onFileDiff}/>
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
        {run.supplements?.length>0 && <RunSupplements thread={relatedThread} run={run} hit={runHit} onInspect={onInspect} onReuse={onReuseSupplement}
          onRevise={onReviseSupplement} onSendNext={onSendQueuedSupplement} pending={pending}/>}
        {run.deviceReplies?.length>0 && <DeviceReplies run={run}/>}
        {!issues && runError}
        {run.goal && <GoalStatus key={run.goal.version} report={run.goal}/>}
        {steps.filter(step=>step.modelDecision || step.attemptHistory?.some(item=>item.modelDecision)).map(step=><ModelDecision key={step.id} step={step}/>)}
        <RecoveryLog recovery={run.recovery} policy={run.source?.recoveryPolicy} steps={steps} testId={'recovery-log-'+run.id}/>
        {!failedDelivery && receipt}
        {run.parallel && <ParallelSummary run={run} onOpen={onParallel}/>}
        <ExperienceReferences run={run} project={project} onOrigin={onOrigin} revision={experienceRevision}/>
        {!result && readOnlyNote && <p className="run-access-note" data-testid={'run-access-note-'+run.id}>{readOnlyNote}</p>}
        <div className="run-foot"><StateLabel state={run.state}/><span>{steps.length} 个步骤</span>
          {onRunExperience && run.state==='completed' && !run.proposalId && !run.namedDraft && !run.parallel && steps.some(s=>s.access==='write') &&
            <button type="button" className="trial-entry" data-testid={'run-experience-'+run.id} onClick={()=>onRunExperience(run.id)}
              title="运行当前项目文件，包含后续保存的改动"><Icon name="screen" size={14}/>立即体验</button>}
          {!gitInHeading && gitEntry}
          {verification && verification!==singleAutomationFailure && !verificationReview && !attentionChecks && !finalChecks.length &&
            verificationLink(verification,verification.id?undefined:archiveId(verification),verification.preReview?'审查前测试':verification.automaticReview?'自动补测':'项目验证')}
          {onCapture && canCapture(run,steps,checklist) && <button type="button" className="workflow-capture" data-testid={'workflow-capture-'+run.id} disabled={pending} onClick={()=>onCapture(threadId,run.id)}><Icon name="route" size={13}/>保存为流程</button>}
          {onExperience && ['completed','failed'].includes(run.state) && <button type="button" className="link-btn"
            data-testid={'experience-save-'+run.id} disabled={pending} onClick={()=>onExperience(project,{threadId,runId:run.id})}>
            保存经验</button>}
          {onDiscuss && <button type="button" className="link-btn" data-testid={'discuss-run-'+run.id} disabled={pending}
            onClick={()=>onDiscuss(run)}>{isActive(run.state)?'停止并重排':'分叉讨论'}</button>}
          {canTrial && onDiscuss && run.source?.kind==='aside' && run.state==='completed' && <button type="button" className="link-btn"
            data-testid={'trial-run-'+run.id} disabled={pending} onClick={()=>onDiscuss(run,{trial:true})}>试改此方案</button>}
          <button type="button" className="run-inspect" onClick={()=>onInspect(run.id,null)}>执行详情<Icon name="chevron" size={12}/></button></div>
        {process.length>0 && <details className="text-fold collaboration-process" data-testid={'collaboration-process-'+run.id}
          open={process.some(step=>step.id===selected?.stepId)?true:undefined}>
          <summary>查看协作过程</summary>
          <div className="responses">{process.map(reply)}</div>
        </details>}
      </section>;
});

const DEFAULT_VISIBLE_RUNS = 15;
const VISIBLE_RUN_STEP = 15;

export const Transcript=React.memo(function Transcript({onRunExperience,thread,welcomeActions,onboarding=null,relayReadOnly=false,onInspect,onVisual,onSource,onOrigin,onDiscuss,canTrial,onCapture,onArtifact,onRecheck,onRemediate,onVerifyCriteria,onVerification,onFileDiff,onParallel,onRetry,repairDraftFor,conflictFallbackFor,onDraftRepair,onCopyRepair,onReuseSupplement,onReviseSupplement,onSendQueuedSupplement,canTransfer,onGitDelivery,onCopyDelivery,onSaveDelivery,onAcceptNamed,onExperience,experienceRevision,pending,visible=true}) {
  const scroll=useRef(null);
  const hit=useContext(HistoryHitContext);
  const atBottom=useRef(true);
  const lastThread=useRef(null);
  const lastPriority=useRef(null);
  const [windowState,setWindowState]=useState(()=>({threadId:thread?.id || '',count:DEFAULT_VISIBLE_RUNS}));
  // Streaming replaces the thread object. Only supplements and diff reviews read other rounds.
  const runs=thread?.runs || [];
  const threadId=thread?.id || '';
  const baseVisibleCount=windowState.threadId===threadId?windowState.count:DEFAULT_VISIBLE_RUNS;
  const hitIndex=hit?.runId?runs.findIndex(run=>run.id===hit.runId):-1;
  const requiredForHit=hitIndex>=0?runs.length-hitIndex:0;
  const visibleCount=Math.min(runs.length,Math.max(baseVisibleCount,requiredForHit));
  const startIndex=Math.max(0,runs.length-visibleCount);
  const visibleRuns=startIndex>0?runs.slice(startIndex):runs;
  const hiddenCount=startIndex;
  useLayoutEffect(()=>{
    const el=scroll.current;
    if (!el || !visible) return;
    if(!runs.length) {el.scrollTop=0;atBottom.current=true;lastThread.current=null;return;}
    if(hit) {atBottom.current=false;lastThread.current=threadId;return;}
    const changedThread=lastThread.current!==threadId;
    if(changedThread) {atBottom.current=true;lastThread.current=threadId;}
    const priority=el.querySelector('.transcript-inner > .run-block:last-child > [data-run-priority]');
    const changedPriority=lastPriority.current!==priority;
    lastPriority.current=priority;
    if(atBottom.current) {
      if(priority && (changedThread || changedPriority)) el.scrollTop+=priority.getBoundingClientRect().top-el.getBoundingClientRect().top;
      else el.scrollTop=el.scrollHeight;
    }
  },[thread,threadId,runs.length,visible,hit]);
  const loadOlder=()=>{
    const el=scroll.current;
    const prevHeight=el?.scrollHeight || 0;
    const prevTop=el?.scrollTop || 0;
    atBottom.current=false;
    setWindowState({threadId,count:Math.min(runs.length,visibleCount+VISIBLE_RUN_STEP)});
    requestAnimationFrame(()=>{
      if(el) el.scrollTop=prevTop+(el.scrollHeight-prevHeight);
    });
  };
  return <div ref={scroll} className={'transcript'+(!runs.length?' empty':'')} data-testid="transcript" onScroll={e=>{const n=e.currentTarget;if(n.clientHeight)atBottom.current=n.scrollHeight-n.scrollTop-n.clientHeight<66;}}>
    {thread?.storageError && <p className="inline-error" role="alert">{thread.storageError}</p>}
    {!runs.length?<div className="welcome"><h2>新对话</h2>{welcomeActions}
      {onboarding || <p className="welcome-lead">描述任务或用 @ 指定职位，可按项目要求安排独立审查与验证。</p>}
    </div>:<div className={'transcript-inner'+(runs.length>12?' is-long-thread':'')}>
      {hiddenCount>0 && <div className="transcript-load-older" style={{display:'flex',justifyContent:'center',padding:'8px 0 12px'}}>
        <button type="button" className="subtle small-button" data-testid="transcript-load-older" onClick={loadOlder}>
          加载更早的 {Math.min(VISIBLE_RUN_STEP,hiddenCount)} 轮（剩余 {hiddenCount} 轮）
        </button>
      </div>}
      {visibleRuns.map((run,offset)=>{
      const index=startIndex+offset;
      return <RunBlock onRunExperience={onRunExperience} key={run.id} run={run} threadId={thread.id} project={thread.project} projectBusy={thread.projectBusy}
        visualEdits={run.proposalId?thread.visualEdits:undefined}
        relatedThread={run.supplements?.length || run.source?.kind==='diff-review'?thread:undefined}
        hit={hit?.runId===run.id?hit:null} relayReadOnly={relayReadOnly} isLatest={index===runs.length-1}
        onInspect={onInspect} onVisual={onVisual} onSource={onSource} onOrigin={onOrigin} onDiscuss={onDiscuss} canTrial={canTrial}
        onCapture={onCapture} onArtifact={onArtifact} onRecheck={onRecheck} onRemediate={onRemediate} onVerifyCriteria={onVerifyCriteria}
        onVerification={onVerification} onFileDiff={onFileDiff} onParallel={onParallel} onRetry={onRetry}
        repairDraftFor={repairDraftFor} conflictFallbackFor={conflictFallbackFor} onDraftRepair={onDraftRepair} onCopyRepair={onCopyRepair}
        onReuseSupplement={onReuseSupplement} onReviseSupplement={onReviseSupplement} onSendQueuedSupplement={onSendQueuedSupplement}
        canTransfer={canTransfer} onGitDelivery={onGitDelivery} onCopyDelivery={onCopyDelivery} onSaveDelivery={onSaveDelivery}
        onAcceptNamed={onAcceptNamed} onExperience={onExperience} experienceRevision={experienceRevision} pending={pending}/>;
    })}</div>}
  </div>;
});

function StepDetail({step,run,thread,onInspect,onArtifact,onRetry,repairDraftFor,conflictFallbackFor,onDraftRepair,onCopyRepair,onVerification,pending,revealOriginalReview,openSupplementReview=false}) {
  const providerName=useProviderName();
  const hit=useHistoryHit('step',run.id,step.id);
  const [key,position]=sourcePath(hit,'step') || [];
  const origin=hit?<Origin hit={hit} record={step} anchor="step"/>:null;
  const parents = (step.dependsOn || []).map(id=>(run.steps||[]).find(s=>s.id===id)).filter(Boolean);
  const files=Array.isArray(step.files)?step.files:[];
  const received=(run.supplements || []).flatMap((item,index)=>{
    const submissions=submissionsFor(step,item,index);
    if(!submissions.length) return [];
    const attempts=submissions.map(submission=>submission.attempt).filter(Boolean);
    return [(attempts.length?`第 ${attempts.join('、')} 次 · `:'')+item.text];
  });
  const evidence=step.changeEvidence;
  const continuation=step.originalReviewContinuation;
  const receiptInContinuation=continuation?.attempt===(step.attempt || 1) &&
    continuation.verificationId===step.preReviewVerificationId && Boolean(preReviewReceipt(run,step.preReviewVerificationId));
  const diffSource=evidence?.source==='workspace'?'工作台写前写后采集':evidence?.source==='cli'?'CLI 自报差异':
    !run.parallel && !run.proposalId && !run.workflow && step.state!=='running'?'来源未标记':'';
  const modelInfo=stepModelDisplay(step,{isCurrent:true,providerName,effortName});
  const stepFailure=resolveStepFailureDisplay(step);
  return <div className="timeline-detail">
    <div className="step-connection" data-testid={'step-model-'+step.id}>
      <Icon name="terminal" size={13}/>
      <div className="step-model-lines">
        {step.localSummary?<span>工作台本地汇总 · 未调用经理模型</span>:<>
        <span>{modelInfo.providerLabel}</span>
        <ProjectConflictFallbackBadge attempt={step}/>
        <span className="step-model-meta" data-testid={'step-requested-model-'+step.id}>请求模型 {modelInfo.requestedModelText} · 思考程度 {modelInfo.requestedEffortText}</span>
        <span className="step-model-meta" data-testid={'step-actual-model-'+step.id}>工具回报模型 {modelInfo.actualModelText} · 思考程度 {modelInfo.actualEffortText}</span></>}
      </div>
    </div>
    <Delivery step={step} run={run} onInspect={onInspect} details/>
    {step.goal && <div className="detail-section"><label>收到的任务</label><p>{key==='goal'?origin:step.goal}</p></div>}
    {received.length>0 && <details className="text-fold" data-testid={'step-supplements-'+step.id}>
      <summary>补充要求 · 已接收 {received.length} 条</summary>
      <pre>{received.join('\n\n')}</pre>
    </details>}
    {parents.length>0 && <div className="detail-section"><label>上游交付</label><div className="parent-steps">{parents.map(p=><button key={p.id} type="button" onClick={()=>onInspect(run.id,p.id)}>{p.roleName}<Icon name="chevron" size={11}/></button>)}</div></div>}
    {step.detail && <div className="detail-section"><label>最近进度</label><p>{key==='detail'?origin:step.detail}</p></div>}
    {(step.rawOutput || step.output) && <details className="text-fold" open={key==='rawOutput'?true:undefined}><summary>原始答复</summary><pre>{key==='rawOutput'?origin:step.rawOutput || step.output}</pre></details>}
    {step.visualEvidence && <details className="text-fold" data-testid={'preview-evidence-'+step.id}><summary>预览实测</summary><pre>{JSON.stringify(step.visualEvidence,null,2)}</pre></details>}
    {step.previewNote && <div className="detail-section"><label>用户的试用记录</label><p>{step.previewNote}</p></div>}
    {files.length>0 && <div className="detail-section"><label>{run.parallel?'此隔离副本的文件':'涉及文件'}</label>{files.map((f,i)=>
      <button key={f+'-'+i} className="artifact" title={f} type="button" onClick={()=>onArtifact(thread.id,f,run.proposalId,run.id,step.id)}><Icon name="file" size={14}/><span>{key==='files' && position===i?origin:f}</span><Icon name="open" size={12}/></button>)}</div>}
    <UnverifiedFileChanges records={step.unverifiedFileChanges} hit={key==='unverifiedFileChanges'?hit:null} hostRecord={step} anchor="step"/>
    {step.diff && <details className="text-fold" data-testid={'diff-'+step.id} open={key==='diff'?true:undefined}><summary>查看差异{diffSource?' · '+diffSource:''}{evidence?.excerpt?' · 节选':''}</summary><pre>{key==='diff'?origin:step.diff}</pre></details>}
    {evidence?.source==='files' && <p>仅有文件名</p>}
    {evidence?.captureComplete===false && <p>工作区采集不完整</p>}
    {step.sessionId && <details className="text-fold session"><summary>会话编号</summary><code>{step.sessionId}</code></details>}
    {step.error && <p className="inline-error">{key==='error'?origin:step.error}</p>}
    {step.error && <FailureHint failure={stepFailure} testId={'detail-step-failure-hint-'+step.id}/>}
    <RecoveryStopNote run={run} step={step} testId={'detail-recovery-stop-'+step.id} details/>
    <PermissionDenialReasons failure={stepFailure} records={step.unverifiedFileChanges}/>
    <ReviewSessionRecovery record={step.reviewSessionRecovery} state={step.state} error={step.error} testId={'detail-review-session-recovery-'+step.id}/>
    <SummarySessionRecovery record={step.summarySessionRecovery} state={step.state} error={step.error} testId={'detail-summary-session-recovery-'+step.id} hit={key==='summarySessionRecovery'?hit:null} hostRecord={step} anchor="step"/>
    <OriginalReviewContinuation step={step} run={run} onVerification={onVerification} details reveal={revealOriginalReview}/>
    {!step.attemptHistory?.length && !receiptInContinuation && <PreReviewReceipt run={run} verificationId={step.preReviewVerificationId} onVerification={onVerification} testId={'detail-pre-review-verification-'+step.id} section/>}
    {hit && !['output','goal','detail','rawOutput','files','diff','error','summarySessionRecovery','unverifiedFileChanges'].includes(key) && origin}
    <AttemptHistory step={step} run={run} onVerification={onVerification} scope="detail-" runId={run.id} reveal={revealOriginalReview} showCurrentReceipt={!receiptInContinuation}/>
    {retryable(thread,run,step) && <RetryStep run={run} step={step} onRetry={onRetry} repairTarget={repairDraftFor?.(run,step)} conflictFallback={conflictFallbackFor?.(run,step)} onDraftRepair={onDraftRepair} onCopyRepair={onCopyRepair} pending={pending} details initialSupplementOpen={openSupplementReview}/>}
  </div>;
}

function InspectorTiming({run}) {
  const [timingOpen,setTimingOpen]=useState(false);
  const [now,setNow]=useState(()=>Date.now());
  const timingToggleRef=useRef(null);
  const timingPanelId=useId();
  const timing=useMemo(()=>runTimingView(run,{now}),[run,now]);
  const live=Boolean(timing?.hasLive);
  useEffect(()=>{
    if(!live) return;
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[live,run?.id]);
  if(!timing) return null;
  return <div className="inspector-timing" data-testid="inspector-timing"
    onKeyDown={event=>{
      if(timingOpen && event.key==='Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        setTimingOpen(false);
        timingToggleRef.current?.focus();
      }
    }}>
    <button type="button" ref={timingToggleRef} className="inspector-timing-toggle"
      data-testid="inspector-timing-toggle" aria-expanded={timingOpen} aria-controls={timingPanelId}
      title={timing.total.durationMs!=null?(timing.total.isElapsedFromCreated?'整轮经过时间（含排队） ':'整轮耗时 ')+timing.total.durationMs+' ms · 点击展开各阶段耗时':'展开本轮各阶段耗时'}
      onClick={()=>setTimingOpen(open=>!open)}>
      <Icon name="clock" size={12}/>
      <span>{timing.total.isElapsedFromCreated?'整轮经过':'本轮耗时'}</span>
      <strong data-testid="inspector-timing-total">{timing.total.label}</strong>
      <Icon name={timingOpen?'down':'chevron'} size={11}/>
    </button>
    {timingOpen && <div id={timingPanelId} className="inspector-timing-panel" data-testid="inspector-timing-panel">
      {timing.entries.length>0 ? <ol className="run-timing-list inspector-timing-list" data-testid="inspector-timing-list">
        {timing.entries.map(entry=><li key={entry.id} className={'run-timing-item is-'+entry.status} data-testid={'inspector-timing-entry-'+entry.id}>
          <span className="run-timing-phase">{entry.phaseLabel}</span>
          <span className="run-timing-source">{entry.sourceLabel}</span>
          {entry.parallel && <span className="run-timing-tag">并行</span>}
          {entry.reused && <span className="run-timing-tag">复用 {entry.reuseCount-1} 次</span>}
          <span className="run-timing-duration" title={entry.durationMs!=null?entry.durationMs+' ms':undefined}>{entry.label}</span>
        </li>)}
      </ol> : <p className="run-timing-empty">暂无阶段计时记录</p>}
    </div>}
  </div>;
}

function StepDuration({run,stepId}) {
  const [now,setNow]=useState(()=>Date.now());
  const timing=useMemo(()=>runTimingView(run,{now}),[run,now]);
  const stepTiming=timing?.stepTimings?.[stepId];
  const live=stepTiming?.status==='running';
  useEffect(()=>{
    if(!live) return;
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[live,run?.id,stepId]);
  if(!stepTiming) return null;
  return <span className={'timeline-duration is-'+stepTiming.status} data-testid={'step-duration-'+stepId}
    title={stepTiming.durationMs!=null?stepTiming.durationMs+' ms':undefined}>{stepTiming.label}</span>;
}

export const Inspector=React.memo(function Inspector({project,thread,runId,stepId,originalReview,openSupplementReview=false,onInspect,onOpenProject,onArtifact,onRetry,repairDraftFor,conflictFallbackFor,onDraftRepair,onCopyRepair,onVerification,onClose,pending}) {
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
      <div className="project-info"><div className="section-kicker">当前项目</div><div className="project-heading"><Icon name="folder" size={17}/><strong>{projectName(project)}</strong>{project && <button type="button" className="icon-btn" title="打开项目文件夹" aria-label="打开项目文件夹" onClick={()=>onOpenProject(thread?.id || '')} data-testid="open-project"><Icon name="open" size={13}/></button>}</div>{project && <p className="project-path" title={project}>{project}</p>}</div>
      <div className="rail-rule"/>
      <div className="progress-heading"><h3>执行进度</h3>{steps.length>0 && <span>{done} / {steps.length}</span>}</div>
      <InspectorTiming run={run}/>
      {originalReview && !originalStep && <p role="status" data-testid="original-review-unavailable">原审查记录已不可用。</p>}
      {!steps.length?(originalReview && !run?null:<EmptyNote icon="clock" title={run?'正在准备任务':'等待任务'}>{run?'任务产生的步骤会显示在这里。':'发送任务后，可以在这里查看职位分工和交付文件。'}</EmptyNote>):
        <ol className="timeline">{steps.map(step=>{
          const open=Boolean(expanded) && expanded===step.id;
          return <li key={step.id} className={'timeline-item '+(open?'expanded ':'')+'timeline-'+step.state}>
            <button type="button" className="timeline-toggle" data-testid={'step-'+step.id} aria-expanded={open} onClick={()=>toggle(step)}>
              <span className="timeline-node"/><span className="timeline-content"><strong>{step.roleName}</strong>
                {(step.handoff || step.relation) && <small>{step.handoff ? (step.handoff.kind==='review'?'请人验收':'委托给')+' · '+step.handoff.targetRoleName : relationLabel(step,steps)}</small>}
                <span className="timeline-state-row"><StateLabel state={step.state}/>
                  <StepDuration run={run} stepId={step.id}/>
                </span></span><Icon name={open?'down':'chevron'} size={13}/>
            </button>
            {open && <StepDetail step={step} run={run} thread={thread} onInspect={onInspect} onArtifact={onArtifact} onRetry={onRetry} repairDraftFor={repairDraftFor} conflictFallbackFor={conflictFallbackFor} onDraftRepair={onDraftRepair} onCopyRepair={onCopyRepair} onVerification={onVerification} pending={pending} revealOriginalReview={step===originalStep} openSupplementReview={Boolean(openSupplementReview)}/>}
          </li>;
        })}</ol>}
    </div>
  </aside>;
});
