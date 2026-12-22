import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName,timeText} from './components.jsx';
import {Badge} from './affectui/index.jsx';
import {failedTestSelection,formatFailureReceiptSummary,formatInterruptedReceiptSummary,formatInterruptedWindowsProgress,formatPassedReceiptSummary,formatReviewStageTiming,formatReviewWindowsCounts,localVerificationUrl,mergeVerifications,parseExpectedCount,reviewFailureItems,reviewReceiptSummary,verificationDuration,verificationSteps} from './verification-view.mjs';
import {Origin,receiptId,sourcePath,useHistoryHit} from './HistoryOrigin.jsx';
import {savedVerificationId} from '../core/history-search-content.cjs';
import VerificationLog from './VerificationLog.jsx';
import {interruptedReviewProgress,reviewInterruptionReason,reviewStageTimings} from '../core/verification-results.cjs';
import './verification.css';
import {ChecklistSources} from './ChecklistReceipt.jsx';
import {formatIpcError} from './errors.mjs';
import {readVerificationPoll} from './verification-poll.mjs';

const actionNames={fill:'填写',click:'点击',assertText:'断言文字',assertCount:'断言数量'};
const statusNames={running:'执行中',passed:'通过',failed:'失败',interrupted:'已中断',cancelled:'已停止',skipped:'未执行'};
const continuationNames={pending:'验证通过后继续审查',resumed:'已接回原审查',skipped:'未接回原审查'};
const serverNames={running:'运行中',starting:'启动中',stopping:'停止中',stopped:'已停止',failed:'启动失败',idle:'未启动'};
const noRecords=[];
const human=error=>formatIpcError(error,'操作未完成。');
let stepNumber=0;
const newStep=(action='assertText')=>({key:++stepNumber,action,selector:'',value:''});

function useInfo({api,visible,threadId,runId,project,revision,working,token,testRequest}) {
  const scope=JSON.stringify([project,threadId,runId]);
  const [result,setResult]=useState(null);
  useEffect(()=>{
    if(!visible || !project) return;
    let current=true,timer,previous;
    const ref={...(threadId?{threadId}:{}),...(runId?{runId}:{})};
    async function read() {
      try {
        const response=await api.verificationInfo({...ref,logCursor:previous?.cursor ?? null});
        if(!current) return;
        let next=readVerificationPoll(previous,response);
        if(!next) {
          const info=await api.verificationInfo(ref);
          if(!current) return;
          next={info};
        }
        const {info}=next;
        if(next!==previous) setResult({scope,info,testRequest});
        previous=next;
        const active=working || ['running','starting','stopping'].includes(info.server?.state) || info.records?.some(record=>record?.state==='running');
        if(active) timer=setTimeout(read,info.server?.url&&!working?1800:650);
      } catch(error) {
        previous=undefined;
        if(current) {setResult(old=>({scope,info:old?.scope===scope?old.info:null,error:human(error),testRequest}));if(working)timer=setTimeout(read,1000);}
      }
    }
    read();
    return ()=>{current=false;clearTimeout(timer);};
  },[api,visible,threadId,runId,project,scope,revision,working,token,testRequest]);
  return result?.scope===scope?result:null;
}

function ImageViewer({src,onClose}) {
  const dialog=useRef(null);
  useEffect(()=>{const target=dialog.current;target.showModal();return ()=>{if(target.open)target.close();};},[]);
  return <dialog className="verify-image-dialog" ref={dialog} aria-label="验证截图" onCancel={event=>{event.preventDefault();onClose();}}>
    <div><strong>验证截图</strong><button type="button" className="icon-btn" onClick={onClose} aria-label="关闭截图"><Icon name="close" size={16}/></button></div>
    <img src={src} alt="验证结束时的浏览器画面"/>
  </dialog>;
}

function EvidenceImage({record,threadId,runId,api}) {
  const [image,setImage]=useState(''),[open,setOpen]=useState(false),[zoom,setZoom]=useState(false);
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  async function toggle() {
    if(image){setOpen(!open);return;}
    if(loading)return;
    setLoading(true);setError('');
    try {
      const url=await api.verificationImage({threadId,runId,id:record.id});
      if(typeof url!=='string' || !url.startsWith('data:image/jpeg;base64,')) throw new Error('未能读取这条记录的 JPEG 截图。');
      if(mounted.current){setImage(url);setOpen(true);}
    } catch(problem){if(mounted.current)setError(human(problem));}
    finally {if(mounted.current)setLoading(false);}
  }
  return <div className="verify-evidence"><button type="button" className="project-text-action" data-testid={'verification-image-'+record.id} onClick={toggle} disabled={loading} aria-expanded={open}>
    <Icon name="screen" size={13}/>{loading?'正在读取…':open?'收起截图':'查看截图'}</button>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {open && <><button type="button" className="verify-thumbnail" aria-label="放大截图" onClick={()=>setZoom(true)}>
      <img data-testid={'verification-screenshot-'+record.id} src={image} alt="本次验证的页面截图"/></button>
      {record.imageSHA256 && <code className="verify-hash">SHA-256 {record.imageSHA256}</code>}</>}
    {zoom && <ImageViewer src={image} onClose={()=>setZoom(false)}/>}
  </div>;
}

function ReceiptCopyButton({api,recordId,kind,text,label,title}) {
  const [copying,setCopying]=useState(false);
  const [feedback,setFeedback]=useState('');
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  useEffect(()=>{setFeedback('');},[recordId,text]);
  async function copy() {
    if(!text || copying) return;
    setCopying(true);
    setFeedback('');
    try {
      if(typeof api?.copyDelivery!=='function') throw new Error('剪贴板入口不可用');
      await api.copyDelivery(text);
      if(mounted.current) setFeedback('已复制');
    } catch {
      if(mounted.current) setFeedback('复制失败');
    } finally {
      if(mounted.current) setCopying(false);
    }
  }
  return <span className="verify-copy-summary">
    <button type="button" className="project-text-action" disabled={copying}
      data-testid={'verification-copy-'+kind+'-'+recordId} title={title} onClick={copy}>{label}</button>
    <span className="verify-copy-feedback" role="status"
      data-testid={'verification-copy-'+kind+'-status-'+recordId}>{feedback}</span>
  </span>;
}

function RecordCard({record,run,expanded,onExpand,onRepeat,onStop,onContinue,onCorrect,editor,continueError,canRun,cancelling,threadId,runId,api,now,hit,visible,hidden}) {
  const running=record.state==='running';
  const liveLog=running && record.kind==='test' && !record.legacy;
  const elapsed=verificationDuration((record.finishedAt ?? (running?now:NaN))-record.startedAt);
  const browser=record.kind==='browser';
  const plan=record.steps || [],results=record.results || [];
  const rows=Array.from({length:Math.max(plan.length,results.length)},(_,i)=>({step:plan[i] || {},result:results[i]}));
  const namedBrowser=browser && record.namedDraft;
  const repeatable=browser?Boolean((namedBrowser || record.url) && plan.length):Boolean(record.scriptId);
  const [key,number,part]=sourcePath(hit,'verification') || [];
  const showContinuationOrigin=key==='reviewContinuation' && number==='error' && Boolean(record.reviewContinuation?.error);
  const origin=hit?<Origin hit={hit} record={record} anchor="verification"/>:null;
  const savedId=savedVerificationId(record);
  const reviewSummary=useMemo(()=>reviewReceiptSummary(record),[record]);
  const reviewFailures=useMemo(()=>reviewFailureItems(record,reviewSummary),[record,reviewSummary]);
  const isReviewCommand=record.kind==='test' && (record.scriptId==='npm:test:review' ||
    (!record.scriptId && typeof record.command==='string' && record.command.trim()==='npm run test:review'));
  const incompleteReviewReceipt=isReviewCommand && ['failed','interrupted'].includes(record.state) && !reviewSummary;
  const nodeStats=reviewSummary?.node.completeStats || null;
  const winCounts=formatReviewWindowsCounts(reviewSummary?.windowsUi);
  const interruptedProgress=interruptedReviewProgress(record);
  const interruptionReason=reviewInterruptionReason(record);
  const stageTimings=reviewStageTimings(record);
  const hasReviewSummary=Boolean(nodeStats || winCounts || interruptedProgress || interruptionReason || stageTimings.length);
  const failureSummary=useMemo(()=>formatFailureReceiptSummary(record),[record]);
  const passedSummary=useMemo(()=>formatPassedReceiptSummary(record),[record]);
  const interruptedSummary=useMemo(()=>formatInterruptedReceiptSummary(record),[record]);
  const copySummary=interruptedSummary || failureSummary || passedSummary;
  const copyKind=interruptedSummary?'interrupted':failureSummary?'failure':'passed';
  const copyLabel=interruptedSummary?'复制中断摘要':failureSummary?'复制失败摘要':'复制验收摘要';
  const copyTitle=interruptedSummary?'复制这条回执的中断摘要':failureSummary?'复制这条失败回执的结构化摘要':'复制这条通过回执的验收摘要';
  function jumpToOriginalLog() {
    const escaped=CSS.escape(record.id);
    const target=document.querySelector('[data-testid="verification-stderr-'+escaped+'"], [data-testid="verification-log-'+escaped+'"]');
    target?.scrollIntoView({block:'nearest'});
    target?.focus({preventScroll:true});
  }
  return <article className="verify-record" data-testid={'verification-record-'+record.id} hidden={hidden}>
    <div className="verify-record-head"><button type="button" className="verify-disclosure" data-testid={'verification-details-'+record.id} onClick={onExpand} aria-expanded={expanded}>
      <Icon name={expanded?'down':'chevron'} size={12}/><strong>{browser?'浏览器验证':record.preReview?'审查前测试':record.automaticReview?'自动补测':record.required?'项目必跑测试':'项目测试'}</strong></button>
      <span className={'verify-state '+record.state} data-testid={'verification-status-'+record.id}>{statusNames[record.state] || record.state}</span>
    </div>
    <div className="verify-record-meta"><time title={new Date(record.startedAt).toLocaleString('zh-CN',{hour12:false})}>{timeText(record.startedAt)}</time>
      {elapsed && <span data-testid={'verification-duration-'+record.id}>{elapsed}</span>}
      {namedBrowser && <span title={record.id}>{record.page || '默认网页'} · <code>{record.id}</code></span>}
      {record.draftVersion && record.correctsBrowserId && <span data-testid={'verification-correction-source-'+record.id}>修正自 <code>{record.correctsBrowserId}</code></span>}
      {record.draftVersion && record.rerunsBrowserId && <span>原样重跑自 <code>{record.rerunsBrowserId}</code></span>}
      {Number.isInteger(record.exitCode) && <span>退出码 {record.exitCode}</span>}
      {record.reviewContinuation && <span data-testid={'verification-review-status-'+record.id}>
        {continuationNames[record.reviewContinuation.state]}</span>}
      {onContinue && <button type="button" className="project-text-action" disabled={!canRun}
        data-testid={'verification-continue-saved-'+record.id} onClick={onContinue}>用这次结果继续审查</button>}
      {onCorrect && !editor && <button type="button" className="project-text-action" disabled={!canRun}
        data-testid={'verification-correct-'+record.id} onClick={onCorrect}><Icon name="edit" size={12}/>修正原计划</button>}
      {copySummary && <ReceiptCopyButton api={api} recordId={record.id} kind={copyKind} text={copySummary} label={copyLabel} title={copyTitle}/>}
      {running?(!record.legacy && <button type="button" className="project-text-action" disabled={cancelling} data-testid={'verification-cancel-'+record.id} onClick={()=>onStop(record.id)}>{cancelling?'正在停止…':'停止验证'}</button>):
        repeatable && onRepeat && <button type="button" className="project-text-action" disabled={!canRun} data-testid={'verification-rerun-'+record.id}
          title={record.required?'复测本轮必跑脚本并更新任务结果':'使用这条记录的原脚本或浏览器步骤再次验证'} onClick={()=>onRepeat(record)}><Icon name="retry" size={12}/>{record.required?'复测必跑测试':'重新运行'}</button>}
    </div>
    {hasReviewSummary && <div className="verify-review-summary" data-testid={'verification-review-summary-'+record.id}>
      {stageTimings.map(timing=><span key={timing.id} data-testid={'verification-review-duration-'+record.id+'-'+timing.id}>
        {formatReviewStageTiming(timing)}
      </span>)}
      {nodeStats && <span data-testid={'verification-review-node-'+record.id}>
        Node 总数 {nodeStats.tests} · 通过 {nodeStats.pass} · 失败 {nodeStats.fail} · 跳过 {nodeStats.skipped}
      </span>}
      {winCounts && <span data-testid={'verification-review-windows-'+record.id}>
        Windows UI {winCounts}
      </span>}
      {interruptedProgress && <span data-testid={'verification-review-windows-interrupted-'+record.id}>
        {formatInterruptedWindowsProgress(interruptedProgress)}
      </span>}
      {interruptionReason && <span data-testid={'verification-review-interruption-reason-'+record.id}>
        中断原因：{key==='error'?origin:interruptionReason}
      </span>}
    </div>}
    {continueError && <p className="inline-error" role="alert">{continueError}</p>}
    {editor}
    {expanded && <div className="verify-record-body">
      <ChecklistSources run={run} recordId={record.id}/>
      {savedId && <p className="verify-note">回执 ID：<code data-testid={'verification-receipt-id-'+record.id}>{key==='id'?origin:savedId}</code>{' '}
        <ReceiptCopyButton api={api} recordId={record.id} kind="id" text={savedId} label="复制 ID" title="复制这条回执的完整 ID"/>
      </p>}
      {record.kind==='test' && record.scriptId && <p className="verify-note">脚本：<code data-testid={'verification-script-id-'+record.id}>
        {key==='scriptId'?origin:record.scriptId}
      </code></p>}
      {reviewFailures && <section className="verify-failure-summary" aria-label="失败项" data-testid={'verification-review-failures-'+record.id}>
        <div className="verify-failure-summary-head">
          <strong>失败项</strong>
          {reviewFailures.hasOriginalOutput && <button type="button" className="project-text-action"
            data-testid={'verification-jump-log-'+record.id} onClick={jumpToOriginalLog}>查看原始输出</button>}
        </div>
        <ul className="verify-failure-list">
          {reviewFailures.items.map((item,index)=><li key={item.id} className={'verify-failure-item is-'+item.state}
            data-testid={'verification-review-failure-item-'+record.id+'-'+index} data-state={item.state}>
            <div className="verify-failure-item-head">
              <span className="verify-failure-item-name">{item.stageId==='windows-ui' && item.id!=='windows-ui'?<code>{item.label}</code>:<strong>{item.label}</strong>}</span>
              <Badge tone={item.state==='failed'?'danger':item.state==='unverified'?'warning':'neutral'} size="sm">{item.statusLabel}</Badge>
            </div>
            {item.reason && <p className={item.state==='failed'?'inline-error':'verify-note'}>{item.reason}</p>}
            {item.statsText && <p className="verify-note">{item.statsText}</p>}
          </li>)}
        </ul>
        {reviewFailures.skippedSuites>0 && <p className="verify-note" data-testid={'verification-review-skipped-note-'+record.id}>
          另有 {reviewFailures.skippedSuites} 套 Windows UI 未执行（已跳过）。
        </p>}
        {reviewFailures.incompleteBreakdown && <p className="verify-note">
          未取得完整 Windows 套件明细，请查看下方原始日志。
        </p>}
      </section>}
      {incompleteReviewReceipt && <section className="verify-failure-summary is-incomplete" aria-label="有限证据" data-testid={'verification-review-incomplete-'+record.id}>
        <div className="verify-failure-summary-head">
          <strong>有限证据</strong>
          {(record.log || (record.workbenchTest && record.state==='failed' && record.stderrExcerpt)) && <button type="button" className="project-text-action"
            data-testid={'verification-jump-log-'+record.id} onClick={jumpToOriginalLog}>查看原始日志</button>}
        </div>
        <p className="verify-note">回执摘要不完整或为旧格式，以下仅展示已保存的真实记录，未做推断。</p>
      </section>}
      {record.command && <code>{key==='command'?origin:record.command}</code>}{record.url && <code>{key==='url'?origin:record.url}</code>}{record.finalUrl && (record.finalUrl!==record.url || key==='finalUrl') && <p>结束地址 <code>{key==='finalUrl'?origin:record.finalUrl}</code></p>}
      {record.error && !interruptionReason && <p className="inline-error">{key==='error'?origin:record.error}</p>}
      {record.reviewContinuation?.error && <p className="verify-note">{showContinuationOrigin?origin:record.reviewContinuation.error}</p>}
      {record.savedReviewProof?.fileScope && <p className="verify-note">
        {record.savedReviewProof.workspace?'已记录补测文件指纹。':'文件指纹无法确认，Codex 自动接续将停止。'}
        {record.savedReviewProof.fileScope}
      </p>}
      {rows.length>0 && <ol className="verify-result-list">{rows.map(({step,result},index)=>{
        const action=result?.action || step.action;
        const duration=verificationDuration(result?.durationMs ?? result?.elapsedMs ?? (result?.finishedAt-result?.startedAt));
        const state=result?.state || (running?'waiting':'skipped');
        const expectedCount=action==='assertCount'?(parseExpectedCount(step.value) ?? parseExpectedCount(result?.expectedCount)):null;
        const actualCount=action==='assertCount'?parseExpectedCount(result?.actualCount):null;
        return <li key={index} data-testid={'verification-result-'+record.id+'-'+index} data-state={state}>
          <div><strong>{index+1}. {actionNames[action] || '操作'}</strong><span className={'verify-state '+state}>{state==='waiting'?'等待':statusNames[state] || state}</span>{duration && <small>{duration}</small>}</div>
          <code>{number===index && part==='selector'?origin:result?.selector || step.selector}</code>
          {(step.action==='assertText' || number===index && part==='value' && action!=='assertCount') && <p>预期文字 <span>{number===index && part==='value'?origin:step.value}</span></p>}
          {action==='assertCount' && (expectedCount!==null || actualCount!==null) && <p>
            {expectedCount!==null && <>期望数量 <span>{number===index && (part==='value' || part==='expectedCount')?origin:String(expectedCount)}</span></>}
            {actualCount!==null && <>{expectedCount!==null?' · ':''}实际数量 <span>{number===index && part==='actualCount'?origin:String(actualCount)}</span></>}
          </p>}
          {result?.detail && <p>{number===index && part==='detail'?origin:result.detail}</p>}
          {number===index && !['selector','value','expectedCount','actualCount','detail'].includes(part) && origin}
        </li>;
      })}</ol>}
      {reviewSummary && <>
        {reviewSummary.diagnostics?.schedule?.length>0 && <p className="verify-note" data-testid={'verification-review-schedule-'+record.id}>
          调度记录：{reviewSummary.diagnostics.schedule.join('；')}
        </p>}
        <ol className="verify-result-list" data-testid={'verification-review-stages-'+record.id}>
        {reviewSummary.stages.map((stage,index)=>{
          const stageDiag=stage.id==='node'?reviewSummary.diagnostics?.node:reviewSummary.diagnostics?.windowsUi;
          return <li key={stage.id} data-testid={'verification-review-stage-'+record.id+'-'+stage.id}>
          <div><strong>{index+1}. {stage.label}</strong>
            <span className={'verify-state '+stage.state}>{statusNames[stage.state] || stage.state}</span>
            {Number.isInteger(stage.exitCode) && <small>退出码 {stage.exitCode}</small>}
          </div>
          {stage.id==='node' && stage.completeStats && <p>总数 {stage.completeStats.tests} · 通过 {stage.completeStats.pass} · 失败 {stage.completeStats.fail} · 跳过 {stage.completeStats.skipped}</p>}
          {stage.id==='node' && !stage.completeStats && stage.state!=='skipped' && <p className="verify-note">统计未完整取得</p>}
          {stage.id==='windows-ui' && winCounts && <p>{winCounts}</p>}
          {stage.id==='windows-ui' && stage.breakdown?.slowest?.length>0 && <section className="verify-slowest-suites" aria-label="Windows 界面测试用时最长检查" data-testid={'verification-review-windows-slowest-'+record.id}>
            <p className="verify-note">实际用时最长（前 {stage.breakdown.slowest.length} 套）</p>
            <ol>{stage.breakdown.slowest.map(({name,status,state,durationMs})=><li key={name}>
              <code>{name}</code> · {verificationDuration(durationMs)}{state!=='passed'?' · '+(state==='unverified'?'待核实（'+status+'）':status):''}
            </li>)}</ol>
          </section>}
          {stage.id==='windows-ui' && reviewSummary.diagnostics?.windowsEvidence?.length>0 && <ul className="verify-note" data-testid={'verification-review-windows-evidence-'+record.id}>
            {reviewSummary.diagnostics.windowsEvidence.map((ev,i)=><li key={i}>{ev}</li>)}
          </ul>}
          {stage.breakdown && <details data-testid={'verification-review-windows-suites-'+record.id}>
            <summary>查看 Windows 套件</summary>
            <ul>{stage.breakdown.results.map(({name,status,state,durationMs})=>{
              const duration=verificationDuration(durationMs);
              return <li key={name}>
                <code>{name}</code> · {state==='unverified'?'待核实（'+status+'）':status}{duration && ' · '+duration}
              </li>;
            })}</ul>
          </details>}
          {stage.id==='windows-ui' && stage.suites===null && stage.state!=='skipped' && <p className="verify-note">套数未取得</p>}
          {stageDiag && stage.state!=='skipped' && <p className="verify-note">诊断来源 {stageDiag.sourceLabel}</p>}
          {(()=>{
            if(!stageDiag) return null;
            const failedWinNames=stage.id==='windows-ui'
              ? new Set((stage.breakdown?.results || []).filter(item=>item.state==='failed' || item.state==='unverified').map(item=>item.name))
              : null;
            const confirmedWin=Boolean(failedWinNames?.size);
            const visibleFailures=confirmedWin
              ? stageDiag.failures.filter(item=>{
                  const m=/^\[(?:stdout|stderr)\]\s+([^\s(|]+\.cjs)/.exec(item);
                  return !m || failedWinNames.has(m[1]);
                })
              : stageDiag.failures;
            const visibleErrors=confirmedWin?[]:stageDiag.errors;
            return (visibleFailures.length>0 || visibleErrors.length>0) && <div
              data-testid={'verification-review-failure-'+record.id+'-'+stage.id}>
              {visibleFailures.length>0 && <><p>失败项</p><ul>{visibleFailures.map((item,i)=><li key={i}><code>{item}</code></li>)}</ul></>}
              {visibleErrors.length>0 && <><p>阶段报错</p><ul>{visibleErrors.map((error,i)=><li key={i}><code>{error}</code></li>)}</ul></>}
            </div>;
          })()}
          {!stageDiag && stage.state==='failed' && stage.failureReason && <p className="inline-error" data-testid={'verification-review-failure-'+record.id+'-'+stage.id}>{stage.failureReason}</p>}
          {stageDiag?.missingEvidence && <p className="verify-note" data-testid={'verification-review-missing-'+record.id+'-'+stage.id}>{stageDiag.missingEvidence}</p>}
        </li>;})}
      </ol>
      {reviewSummary.diagnostics?.truncated && <p className="verify-note">部分诊断明细因长度上限已省略。</p>}</>}
      {record.log && <VerificationLog id={record.id} log={record.log} active={visible && liveLog} visible={visible}
        origin={!liveLog && key==='log'?origin:null}/>}
      {record.kind==='test' && record.workbenchTest && record.state==='failed' && record.stderrExcerpt && <>
        <p className="verify-note" id={'verification-stderr-label-'+record.id}>标准错误（stderr）原文节选</p>
        <pre className="verify-log" tabIndex={0} aria-labelledby={'verification-stderr-label-'+record.id}
          data-testid={'verification-stderr-'+record.id}>{key==='stderrExcerpt'?origin:record.stderrExcerpt}</pre>
      </>}
      {record.hasImage && <EvidenceImage record={record} threadId={threadId} runId={runId} api={api}/>}
      {record.evidenceError && <p className="verify-note">截图记录 · {key==='evidenceError'?origin:record.evidenceError}</p>}
      {hit && !showContinuationOrigin && !['id','scriptId','command','url','finalUrl','error','steps','results','log','stderrExcerpt','evidenceError'].includes(key) && origin}
    </div>}
  </article>;
}

function ScriptChoice({scripts,selected,onChange,id,label}) {
  const missing=selected && !scripts.some(script=>script.id===selected);
  return <label className="project-select"><span>{label}</span><select data-testid={id} value={selected || scripts[0]?.id || ''} disabled={!scripts.length && !missing} onChange={event=>onChange(event.target.value)}>
    {!scripts.length&&!missing && <option value="">未发现可用脚本</option>}
    {missing && <option value={selected} disabled>原脚本已不存在</option>}
    {scripts.map(script=><option value={script.id} key={script.id} title={script.command}>{script.label || script.id}</option>)}
  </select></label>;
}

function BrowserSteps({fields,onChange}) {
  const group=useRef(null);
  const edit=(key,patch)=>onChange(current=>current.map(item=>item.key===key?{...item,...patch}:item));
  function move(index,direction) {
    const target=index+direction;
    onChange(current=>{
      const next=[...current];
      [next[index],next[target]]=[next[target],next[index]];
      return next;
    });
    requestAnimationFrame(()=>group.current?.querySelector('[data-testid="verification-step-action-'+target+'"]')?.focus({preventScroll:true}));
  }
  function add() {
    onChange(current=>[...current,newStep()]);
    requestAnimationFrame(()=>group.current?.querySelector('[data-testid="verification-step-action-'+fields.length+'"]')?.focus());
  }
  return <div ref={group}><ol className="verify-step-list">{fields.map((step,i)=><li key={step.key}>
    <div className="verify-step-head"><span>步骤 {i+1}</span><div>
      <button type="button" disabled={!i} onClick={()=>move(i,-1)} data-testid={'verification-step-up-'+i} aria-label={'上移步骤 '+(i+1)} title="上移">↑</button>
      <button type="button" disabled={i===fields.length-1} onClick={()=>move(i,1)} data-testid={'verification-step-down-'+i} aria-label={'下移步骤 '+(i+1)} title="下移">↓</button>
      <button type="button" disabled={fields.length===1} onClick={()=>onChange(current=>current.filter(item=>item.key!==step.key))} data-testid={'verification-step-remove-'+i} aria-label={'移除步骤 '+(i+1)} title="移除"><Icon name="close" size={12}/></button>
    </div></div>
    <div className="verify-step-target"><label className="field">操作<select data-testid={'verification-step-action-'+i} value={step.action} onChange={e=>edit(step.key,{action:e.target.value})}>
      {Object.entries(actionNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <label className="field">CSS 选择器<input data-testid={'verification-step-selector-'+i} maxLength={512} value={step.selector} placeholder={step.action==='fill'?'例如，#search':step.action==='click'?'例如，button[type="submit"]':step.action==='assertCount'?'例如，.result-item':'例如，#result'} onChange={e=>edit(step.key,{selector:e.target.value})}/></label>
    </div>
    {step.action==='assertCount' ? <label className="field">期望数量<input type="text" inputMode="numeric" data-testid={'verification-step-value-'+i} maxLength={24} value={step.value ?? ''}
      placeholder="例如，0" onChange={e=>edit(step.key,{value:e.target.value})}/>
      <small className="verify-note" data-testid={'verification-step-count-hint-'+i}>统计所有匹配元素，包括隐藏元素。</small>
      {String(step.value ?? '').trim()!=='' && parseExpectedCount(step.value)===null && <span className="inline-error">请输入非负安全整数（如 0、1、3）。</span>}
    </label> : step.action!=='click' && <label className="field">{step.action==='fill'?'填写内容':'必须包含的文字'}<textarea data-testid={'verification-step-value-'+i} rows={2} maxLength={2000} value={step.value ?? ''}
      placeholder={step.action==='fill'?'可留空以清除输入':'输入页面元素应包含的原文'} onChange={e=>edit(step.key,{value:e.target.value})}/></label>}
  </li>)}</ol><button type="button" className="project-text-action" data-testid="verification-add-step" disabled={fields.length>=24} onClick={add}><Icon name="plus" size={13}/>添加步骤</button></div>;
}

function BrowserCorrection({record,canSubmit,onSubmit,onCancel}) {
  const [page,setPage]=useState(record.page || '');
  const [steps,setSteps]=useState(()=>record.steps.map(step=>({...step,key:++stepNumber})));
  const plan=verificationSteps(steps);
  return <form className="verify-record-body" aria-label="修正原计划" data-testid={'verification-correction-'+record.id}
    onSubmit={event=>{event.preventDefault();if(canSubmit && plan) void onSubmit(page,plan);}}>
    <label className="field">草稿网页<input type="text" spellCheck={false} placeholder="留空时验证草稿首页"
      value={page} data-testid="verification-correction-page" onChange={event=>setPage(event.target.value)}/></label>
    <BrowserSteps fields={steps} onChange={setSteps}/>
    <div className="verify-browser-submit">
      <button type="submit" className="primary" data-testid="verification-correction-submit" disabled={!canSubmit || !plan}>提交修正并复测</button>
      <button type="button" className="project-text-action" data-testid="verification-correction-cancel" onClick={onCancel}>取消编辑</button>
    </div>
  </form>;
}

function VerificationWorkspace({project,projectBusy,threadId,run,request,reviewContinuation,visible,api,draft,onDraft}) {
  const runId=run?.id || '',snapshot=run?.verifications || noRecords;
  const [token,setToken]=useState(0),[serverAction,setServerAction]=useState(''),[pending,setPending]=useState(false),[cancelling,setCancelling]=useState('');
  const [notice,setNotice]=useState(''),[completed,setCompleted]=useState([]),[expanded,setExpanded]=useState(null),[continuing,setContinuing]=useState(false);
  const [continueError,setContinueError]=useState(null);
  const [correcting,setCorrecting]=useState(null);
  const [statusFilter,setStatusFilter]=useState('');
  const [selectedRequest,setSelectedRequest]=useState(null);
  const [handledTestRequest,setHandledTestRequest]=useState(null);
  const hit=useHistoryHit('verification',runId);
  const [now,setNow]=useState(Date.now);
  const handledFocus=useRef(null);
  const mounted=useRef(false),sendLock=useRef(false),controlLock=useRef(false),history=useRef(null);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  useEffect(()=>{if(!visible)setSelectedRequest(null);},[visible]);
  const revision=JSON.stringify([run?.state,run?.namedDraft?.state,run?.namedDraft?.version,snapshot.map((record,index)=>record &&
    [receiptId(record,index),record.state,record.draftVersion,record.reviewContinuation?.state])]);
  const testRequest=request?.selectFailedTest && request.run===runId?request:null;
  const state=useInfo({api,visible,threadId,runId,project,revision,working:Boolean(pending || serverAction || cancelling),token,testRequest});
  const info=state?.info,server=info?.server;
  const focused=hit?.recordId || (request?.panel==='verification' && request.run===runId && request.recordId);
  const records=useMemo(()=>{
    const archived=snapshot.flatMap((item,index)=>item && !item.id && (item.state || receiptId(item,index)===focused)?
      [{...item,id:receiptId(item,index),legacy:true,hasImage:false}]:[]);
    const live=info?.records?.filter(record=>record?.state==='running');
    return mergeVerifications(archived,info?.records,completed,snapshot,live);
  },[info?.records,completed,snapshot,focused]);
  const focusedRecord=focused && records.find(record=>record.id===focused);
  const hasFocused=Boolean(focusedRecord),focusedState=focusedRecord?.state;
  useEffect(()=>{
    if(!visible || !hasFocused)return;
    const navigation=hit || request;
    if(handledFocus.current!==navigation) {
      handledFocus.current=navigation;
      setStatusFilter(current=>current && current!==focusedState?'':current);
    }
    setExpanded(focused);
    if(hit) return;
    const frame=requestAnimationFrame(()=>{
      const escaped=CSS.escape(focused);
      const card=history.current?.querySelector('[data-testid="verification-record-'+escaped+'"]');
      if(!card) return;
      const target=[
        '[data-testid="verification-review-failure-item-'+escaped+'-0"]',
        '[data-testid^="verification-result-'+escaped+'-"][data-state="failed"]',
        '[data-testid="verification-review-incomplete-'+escaped+'"]',
        '[data-testid="verification-stderr-'+escaped+'"]',
        '.verify-record-body .inline-error',
      ].map(selector=>card.querySelector(selector)).find(Boolean) || card;
      target.scrollIntoView({block:'nearest'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[request,visible,focused,hasFocused,focusedState,hit]);
  const shown=statusFilter?records.filter(record=>record.state===statusFilter):records;
  const last=shown.at(-1),running=records.find(record=>record.state==='running' && !record.legacy);
  const namedDraft=run?.namedDraft;
  const draftReady=namedDraft?.directory && namedDraft.state!=='adopted' && !['queued','running'].includes(run.state);
  const canRun=Boolean(project && threadId && runId && !running && !pending && !continuing && (!namedDraft || draftReady && !projectBusy));
  const canRecheck=Boolean(canRun && api.recheckRequiredTest && run.requiredTest && !['running','queued'].includes(run.state) &&
    run.steps?.length && run.steps.every(step=>step.state==='completed'));
  const serverLive=['starting','running','stopping'].includes(server?.state);
  const urlText=draft.url ?? server?.url ?? '',url=localVerificationUrl(urlText);
  const page=draft.page ?? namedDraft?.allowed?.find(file=>/\.html?$/i.test(file)) ?? '';
  const plan=useMemo(()=>verificationSteps(draft.steps),[draft.steps]);
  const expected=(items,choice,defaultId)=>items?.find(item=>item.id===choice) || items?.find(item=>item.id===defaultId) || items?.[0];
  const dev=expected(info?.servers,draft.serverScript);
  const tests=namedDraft?info?.tests?.filter(item=>item.id===namedDraft.scriptId):info?.tests;
  const test=expected(tests,draft.testScript,info?.defaultTest);
  const update=(key,value)=>onDraft(current=>({...current,[key]:typeof value==='function'?value(current[key]):value}));
  const selectingTest=Boolean(testRequest && handledTestRequest!==testRequest);
  useEffect(()=>{
    if(!visible || !selectingTest || (canRun && state?.testRequest!==testRequest)) return;
    setHandledTestRequest(testRequest);
    if(!canRun || state.error) return;
    const id=failedTestSelection(snapshot,testRequest.recordId,project,info);
    if(id && draft.testScript!==id) onDraft({...draft,testScript:id});
  },[visible,selectingTest,canRun,state,testRequest,info,project,snapshot,draft,onDraft]);
  useEffect(()=>{
    if(!visible || !running) return;
    setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[visible,running?.id]);
  const refresh=()=>setToken(n=>n+1);
  async function control(name,operation) {
    if(controlLock.current) return;
    controlLock.current=true;setServerAction(name);setNotice('');
    try {await operation();}
    catch(problem){if(mounted.current)setNotice(human(problem));}
    finally {controlLock.current=false;if(mounted.current){setServerAction('');refresh();}}
  }
  async function submit(input,required=false,allowContinuation=false) {
    if(!(required?canRecheck:canRun) || sendLock.current) return;
    const continuation=allowContinuation && visible && selectedRequest===request && reviewContinuation;
    setSelectedRequest(null);
    sendLock.current=true;setPending(true);setNotice('');setExpanded(null);
    try {
      const result=await (required?api.recheckRequiredTest:api.verifyProject)({threadId,runId,...input,
        ...(continuation?{reviewContinuation:continuation}:{})});
      if(mounted.current && result?.id) {
        setCompleted(old=>mergeVerifications(old,[result]));
        if(continuation || input.correctBrowserId) setExpanded(result.id);
      }
      return result;
    } catch(problem){if(mounted.current)setNotice(human(problem));}
    finally {sendLock.current=false;if(mounted.current){setPending(false);refresh();}}
  }
  async function stop(id) {
    if(cancelling) return;
    setCancelling(id);setNotice('');
    try {await api.verificationCancel({threadId,runId,id});}
    catch(problem){if(mounted.current)setNotice(human(problem));}
    finally {if(mounted.current){setCancelling('');refresh();}}
  }
  async function continueReview(record) {
    if(!canRun || sendLock.current) return;
    sendLock.current=true;setContinuing(true);setExpanded(record.id);setContinueError(null);
    try {
      const result=await api.verificationContinueReview({threadId,runId,id:record.id});
      if(mounted.current) setCompleted(old=>mergeVerifications(old,[result]));
    } catch(problem){if(mounted.current)setContinueError({id:record.id,message:human(problem)});}
    finally {sendLock.current=false;if(mounted.current){setContinuing(false);refresh();}}
  }
  function repeat(record) {
    if(record.required) return submit(record.legacy?{}:{id:record.id},true);
    if(record.kind==='test') return submit({kind:'test',scriptId:record.scriptId});
    if(record.namedDraft) {
      if(info?.project!==project || !info.browserReruns?.includes(record.id)) return;
      return submit({kind:'browser',browserRerunId:record.id});
    }
    return submit({kind:'browser',url:record.url,steps:record.steps.map(({action,selector,value})=>({action,selector,...(action==='click'?{}:{value:value ?? ''})}))});
  }
  const context=threadId?{threadId}:{};
  function openHistory() {history.current?.scrollIntoView({block:'start'});history.current?.focus({preventScroll:true});}
  return <>
    <div className="verify-tools"><button type="button" className="project-text-action" data-testid="verification-refresh" onClick={refresh}><Icon name="retry" size={12}/>{namedDraft?'刷新验证记录':'刷新脚本和服务'}</button>
      <button type="button" className="project-text-action" data-testid="verification-jump-history" onClick={openHistory}>验证记录 · {records.length}</button></div>
    {(notice || state?.error) && <p className="inline-error" role="alert">{notice || state.error}</p>}
    {info?.error && <p className="inline-error" role="alert" data-testid="verification-catalog-error">{info.error}</p>}
    {(running || pending) && <div className="verify-progress" role="status" data-testid="verification-progress"><Icon name="clock" size={13}/>
      <span>{running?(running.kind==='test'?(running.preReview?'审查前测试执行中':running.automaticReview?'自动补测进行中':running.required?'必跑测试执行中':'项目测试执行中'):'浏览器验证执行中'):'正在提交验证…'}</span>
      {running && <button type="button" className="project-text-action" disabled={Boolean(cancelling)} data-testid="verification-active-stop" onClick={()=>stop(running.id)}>停止</button>}</div>}
    {!namedDraft && <section className="verify-section"><h3><Icon name="screen" size={15}/>开发服务</h3>
      <div className="verify-script-row"><ScriptChoice scripts={info?.servers || []} selected={draft.serverScript} onChange={value=>update('serverScript',value)} id="verification-server-script" label="项目启动脚本"/>
        {serverLive?<button type="button" className="project-action" data-testid="verification-server-stop" disabled={Boolean(serverAction)} onClick={()=>control('stop',()=>api.verificationStopServer(context))}>停止服务</button>:
          <button type="button" className="project-action" data-testid="verification-server-start" disabled={!dev || Boolean(serverAction)} onClick={()=>control('start',()=>api.verificationStartServer({...context,scriptId:dev.id}))}>{serverAction==='start'?'启动中…':'启动服务'}</button>}</div>
      {server?.state && <p className="verify-server-state" data-testid="verification-server-state">{serverNames[server.state] || server.state}{server.command && <> · <code>{server.command}</code></>}{Number.isInteger(server.exitCode)?' · 退出码 '+server.exitCode:''}</p>}
      {server?.error && <p className="inline-error" data-testid="verification-server-error">{server.error}</p>}
      {server?.log && <details className="verify-server-log"><summary>服务日志</summary><pre className="verify-log" data-testid="verification-server-log" tabIndex={0}>{server.log}</pre></details>}
      <div className="verify-script-row"><label className="field">本机服务地址<input type="text" spellCheck={false} placeholder="http://localhost:3000" value={urlText} data-testid="verification-url" onChange={e=>update('url',e.target.value)}/></label>
        <button type="button" className="project-action" data-testid="verification-preview" disabled={!url || Boolean(serverAction)} onClick={()=>control('preview',()=>api.verificationPreview({...context,url}))}><Icon name="open" size={13}/>打开预览</button></div>
      {urlText.trim() && !url && <p className="inline-error">请输入 localhost、127.x.x.x 或 [::1] 的 HTTP 或 HTTPS 地址。</p>}
      {server?.url && localVerificationUrl(server.url)!==url && <button type="button" className="project-text-action" data-testid="verification-use-server-url" onClick={()=>update('url',server.url)}>使用脚本启动的地址</button>}
    </section>}
    {!runId && <p className="verify-note" data-testid="verification-needs-run">运行一轮任务后，可把测试与浏览器验证记录保存到该轮。</p>}
    {reviewContinuation && <label className="verify-review-choice">
      <input type="checkbox" data-testid="verification-continue-review" disabled={!canRun}
        checked={selectedRequest===request} onChange={event=>setSelectedRequest(event.target.checked?request:null)}/>
      通过后继续审查
    </label>}
    <section className="verify-section"><h3><Icon name="terminal" size={15}/>项目测试</h3>
      <div className="verify-script-row"><ScriptChoice scripts={tests || []} selected={test?.id} onChange={value=>{setHandledTestRequest(testRequest);update('testScript',value);}} id="verification-test-script" label="测试脚本"/>
        <button type="button" className="project-action" data-testid="verification-test-run" disabled={!canRun || !test || selectingTest} onClick={()=>submit({kind:'test',scriptId:test.id},false,true)}>运行测试</button></div>
      {test && <code className="verify-command">{test.command}</code>}
      {canRecheck && !records.some(record=>record.required) && <button type="button" className="project-text-action" data-testid="verification-required-start"
        onClick={()=>submit({},true)}><Icon name="retry" size={12}/>运行本轮必跑测试</button>}
    </section>
    <section className="verify-section"><h3><Icon name="verify" size={15}/>浏览器验证</h3>
      {namedDraft && <label className="field">草稿网页<input type="text" spellCheck={false} placeholder="留空时验证草稿首页"
        value={page} data-testid="verification-draft-page" onChange={event=>update('page',event.target.value)}/></label>}
      <BrowserSteps fields={draft.steps} onChange={value=>update('steps',value)}/>
      <div className="verify-browser-submit"><button type="button" className="primary" data-testid="verification-browser-run" disabled={!canRun || !plan || (!namedDraft && !url)}
        onClick={()=>submit({kind:'browser',...(namedDraft?{page}:{url}),steps:plan},false,!namedDraft)}>验证网页</button>
        {!namedDraft && runId && !url && <small>先填写上方的本机服务地址。</small>}</div>
    </section>
    <section className="verify-history" ref={history} tabIndex={-1} aria-label="本轮验证记录" data-testid="verification-history">
      <div className="verify-history-head">
        <h3>本轮验证记录 <span role="status" data-testid="verification-history-count">{statusFilter?`${shown.length} / ${records.length}`:records.length}</span></h3>
        <label className="project-select">状态<select value={statusFilter} data-testid="verification-status-filter" onChange={event=>setStatusFilter(event.target.value)}>
          <option value="">全部状态</option>
          {Object.entries(statusNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select></label>
      </div>
      {!records.length?<p className="verify-note">执行后，这里会保留结果和日志。</p>:
        !shown.length && <p className="verify-note" data-testid="verification-history-empty">本轮没有此状态的验证记录。</p>}
      {records.slice().reverse().map(record=>{
        const hidden=Boolean(statusFilter && record.state!==statusFilter);
        if(hidden && correcting!==record.id) return null;
        const open=(expanded ?? last?.id)===record.id;
        const onContinue=api.verificationContinueReview && info?.reviewReceipts?.includes(record.id) &&
          record.reviewContinuation?.state!=='resumed'?()=>continueReview(record):undefined;
        const canCorrect=draftReady && info?.project===project && info?.browserCorrections?.includes(record.id);
        const canRepeat=record.kind!=='browser' || !record.namedDraft ||
          (info?.project===project && info.browserReruns?.includes(record.id));
        const editor=correcting===record.id && <BrowserCorrection record={record} canSubmit={canRun && canCorrect}
          onCancel={()=>setCorrecting(null)} onSubmit={async(page,steps)=>{
            const result=await submit({kind:'browser',correctBrowserId:record.id,page,steps});
            if(mounted.current && result) setCorrecting(current=>current===record.id?null:current);
          }}/>;
        return <RecordCard key={record.id} run={run} record={record} expanded={open} hit={hit?.recordId===record.id?hit:null} onExpand={()=>setExpanded(open?'':record.id)} onRepeat={canRepeat?repeat:undefined} onStop={stop} onContinue={onContinue}
          editor={editor} onCorrect={canCorrect?()=>{setCorrecting(record.id);setExpanded(record.id);}:undefined}
          continueError={continueError?.id===record.id?continueError.message:''} canRun={record.required?canRecheck:canRun} cancelling={cancelling===record.id} threadId={threadId} runId={runId} api={api} now={now} visible={visible && !hidden} hidden={hidden}/>;
      })}
    </section>
  </>;
}

export default function VerificationPane({project,thread,runId,request,visible,api=window.agentDeck}) {
  const runs=thread?.runs || [];
  const [choice,setChoice]=useState(runId || ''),[drafts,setDrafts]=useState({});
  const run=runs.find(item=>item.id===choice) || runs.at(-1);
  const target=request?.run===run?.id && run===runs.at(-1) && !run?.parallel && !run?.proposalId && request?.reviewContinuation;
  const reviewContinuation=target && run.steps.some(step=>step.id===target.stepId && step.state==='failed' &&
    step.verdict==='unverified' && (step.attempt || 1)===target.expectedAttempt)?target:undefined;
  useEffect(()=>{if(runId)setChoice(runId);},[runId,request]);
  const key=run?.id || 'new';
  const emptyDraft=useMemo(()=>({url:null,serverScript:'',testScript:'',steps:[newStep()]}),[key]);
  return <div className="verification-pane" data-testid="verification-pane">
    {!project?<div className="project-empty"><Icon name="folder" size={23}/><strong>先选择项目文件夹</strong></div>:<>
      <div className="verify-heading"><h2>项目验证</h2><span title={project}><Icon name="folder" size={12}/>{projectName(project)}</span></div>
      {run && <label className="project-select">记录到任务轮次<select data-testid="verification-run" value={run.id} onChange={event=>setChoice(event.target.value)}>
        {runs.map((item,i)=><option value={item.id} key={item.id}>{i+1} · {item.prompt || '任务'}</option>)}</select></label>}
      <VerificationWorkspace key={key} project={project} projectBusy={thread?.projectBusy} threadId={thread?.id || ''} run={run} request={request} reviewContinuation={reviewContinuation} visible={visible} api={api} draft={drafts[key] || emptyDraft}
        onDraft={next=>setDrafts(old=>{
          const current=old[key] || emptyDraft;
          return {...old,[key]:typeof next==='function'?next(current):next};
        })}/>
    </>}
  </div>;
}
