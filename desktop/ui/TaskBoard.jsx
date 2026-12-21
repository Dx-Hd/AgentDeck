import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName,useProviderName} from './components.jsx';
import {Badge,Button,EmptyState,ToggleGroup} from './affectui/index.jsx';
import {historyTime} from './sidebar-history.mjs';
import {boardProjectOptions,projectGroups as buildProjectGroups} from './project-groups.mjs';
import {projectTeamKey} from '../core/project-team.cjs';
import {formatDuration} from './run-status-view.mjs';
import {withOutcome} from '../core/run-outcome.cjs';
import RunOutcome from './RunOutcome.jsx';
import BoardInsights from './BoardInsights.jsx';
import {formatFailureReceiptSummary,formatInterruptedReceiptSummary,formatInterruptedWindowsProgress,formatPassedReceiptSummary,formatReviewStageTiming,formatReviewWindowsCounts} from './verification-view.mjs';
import {formatIpcError} from './errors.mjs';
import './task-board.css';

const statuses={attention:'待决策',review:'待补证',adopt:'待采纳',running:'执行中',queued:'排队中'};
const boardViews=Object.entries({tasks:'任务看板',activity:'团队现场',inbox:'事件收件箱',efficiency:'效能'})
  .map(([value,label])=>({value,label,testId:'board-view-'+value}));
const projectViews=[...boardViews,{value:'projects',label:'项目总览',testId:'board-view-projects'}];
const actionable=new Set(['attention','review','adopt']);
const taskActions={adopt:'查看差异',review:'打开验收',attention:'处理任务',completed:'查看交付'};
const statusTones={attention:'danger',review:'warning',adopt:'warning',running:'info',completed:'success'};
const receiptStates={running:'执行中',passed:'通过',failed:'失败',interrupted:'已中断',cancelled:'已停止',skipped:'未执行',stale:'回执已过期'};
const receiptTones={running:'info',passed:'success',failed:'danger',interrupted:'warning',cancelled:'warning'};
const receiptCopyActions={
  interrupted:{testId:'task-board-copy-interrupted',label:'复制中断摘要',title:'复制这条回执的中断摘要',format:formatInterruptedReceiptSummary},
  failure:{testId:'task-board-copy-failure',label:'复制失败摘要',title:'复制这条失败回执的结构化摘要',format:formatFailureReceiptSummary},
  passed:{testId:'task-board-copy-receipt',label:'复制验收摘要',title:'复制这条通过回执的验收摘要',format:formatPassedReceiptSummary},
};
const cleanError=error=>formatIpcError(error,'无法读取任务看板。');

function validDuration(duration) {
  return Number.isFinite(duration) && duration>=0?duration:null;
}

function verificationDuration(receipt) {
  return validDuration(receipt?.durationMs);
}

const recentDurationSorts=new Map([
  ['duration',{label:'验证耗时',read:row=>verificationDuration(row.verificationReceipt)}],
  ['execution',{label:'执行用时',read:row=>validDuration(row.executionDurationMs)}],
]);

export default function TaskBoard({api=window.agentDeck,revision=0,threads=[],projectGroups,project,onProjectChange,status,onStatusChange,features={},onInboxChange,
  previews,onPreviewsChange,onOpen,onOpenReceipt,onOpenConflictDiff,onSupplementReview,onContinueFallback,onRetryStep,onReReview,pending=false,reReviewPending=false,
  recent,recentProject,onRecentProjectChange,recentSort='completed',onRecentSortChange,onBack,visible:pageVisible=true}) {
  const board=useRef(null);
  const projectKey=projectTeamKey(project);
  const back=useRef(!recent && previews.insightReturn?.navigation.projectKey===projectKey?previews.insightReturn:null);
  const [navigation,setNavigation]=useState(()=>back.current?.navigation || {view:'tasks',groupBy:'project',offset:0,projectKey});
  const {view,groupBy,offset}=navigation;
  const insights=!recent && view!=='tasks';
  const visible=pageVisible && !insights;
  if(navigation.projectKey!==projectKey) setNavigation({...navigation,projectKey,offset:0});
  useEffect(()=>{
    if(!previews.insightReturn) return;
    onPreviewsChange(current=>{
      if(current.insightReturn!==previews.insightReturn) return current;
      const next={...current};
      delete next.insightReturn;
      return next;
    });
  },[previews.insightReturn,onPreviewsChange]);
  function navigate(change) {
    back.current=null;
    board.current.scrollTop=0;
    setNavigation({...navigation,offset:0,...change});
  }
  function openInsight({threadId,runId,stepId},button) {
    const insightReturn={navigation,focus:button.dataset.testid,scrollTop:board.current.scrollTop};
    onPreviewsChange(current=>({...current,insightReturn}));
    onOpen({threadId,runId,stepId});
  }
  function visitProject(path,view) {
    if(!projectOptions.some(item=>item.key===projectTeamKey(path))) return;
    navigate({projectKey:projectTeamKey(path),view,groupBy:'project',filters:view==='inbox'?{state:'pending'}:undefined});
    onProjectChange(path);
    if(view==='tasks') onStatusChange('action');
  }
  const query=recent?recentProject || '':null;
  const [list,setList]=useState(()=>({query,visible,rows:null,error:''}));
  // Reset before showing a different query or reopening a hidden board.
  if(list.query!==query || list.visible!==visible) setList({query,visible,rows:null,error:''});
  const {rows,error}=list;
  const request=useRef(null);

  useEffect(()=>{
    setList(current=>current.query===query && current.visible===visible && current.error?{...current,error:''}:current);
    if(!visible) return;
    let live=true,timer=null,reading=false,outdated=false,lastRead=0;
    // The workspace also publishes activity frames while tools stream replies.
    // Coalesce them into one read and keep any transition during that read queued.
    function schedule() {
      outdated=true;
      if(!live || timer!==null || reading) return;
      timer=setTimeout(async()=>{
        timer=null;
        outdated=false;
        reading=true;
        lastRead=Date.now();
        try {
          const result=query===null?await api.taskBoard():await api.taskBoard({view:'completed',project:query});
          if(live) setList(current=>current.query===query && current.visible===visible?{...current,rows:result,error:''}:current);
        } catch(cause) {
          if(live) setList(current=>current.query===query && current.visible===visible?{...current,error:cleanError(cause)}:current);
        } finally {
          reading=false;
          if(outdated) schedule();
        }
      },Math.max(0,lastRead+800-Date.now()));
    }
    request.current=schedule;
    return ()=>{live=false;clearTimeout(timer);request.current=null;};
  },[api,query,visible]);
  useEffect(()=>{request.current?.();},[api,query,revision,visible]);

  const selectedProject=recent?recentProject:project;
  const selectedProjectKey=projectTeamKey(selectedProject);
  const projectOptions=useMemo(()=>{
    const resolvedGroups=Array.isArray(projectGroups)?projectGroups:buildProjectGroups(threads);
    return boardProjectOptions(resolvedGroups);
  },[projectGroups,threads]);
  const projectOption=projectOptions.find(item=>item.key===selectedProjectKey);
  const insightProject=projectOption?.path || '';
  const groups=useMemo(()=>{
    const byStatus=Object.fromEntries(Object.keys(statuses).map(value=>[value,[]]));
    const targetKey=projectTeamKey(project);
    for(const row of rows || []) {
      if(!targetKey || projectTeamKey(row.project)===targetKey) byStatus[row.status]?.push(row);
    }
    return byStatus;
  },[rows,project]);
  const total=Object.values(groups).reduce((count,group)=>count+group.length,0);
  const actionCount=groups.attention.length+groups.review.length+groups.adopt.length;
  const counts={...Object.fromEntries(Object.entries(groups).map(([id,items])=>[id,items.length])),all:total,action:actionCount};
  const filters=[['all','全部'],['action','待我处理'],...Object.entries(statuses)];
  const chosen=status || 'all';
  const durationSort=recent?recentDurationSorts.get(recentSort):undefined;
  const recentRows=useMemo(()=>{
    if(!durationSort || !rows) return rows;
    const {read}=durationSort;
    // Keep the existing completion order for equal or missing durations.
    return rows.toSorted((a,b)=>(read(b) ?? -1)-(read(a) ?? -1));
  },[rows,durationSort]);
  const shown=recent?rows?.length:counts[chosen];
  const visibleGroups=recent?(shown?[['completed','最近完成',recentRows]]:[]):
    Object.entries(statuses).filter(([id])=>groups[id].length &&
      (chosen==='all' || chosen===id || chosen==='action' && actionable.has(id)))
      .map(([id,label])=>[id,label,groups[id]]);
  const visibleRows=visibleGroups.flatMap(([, ,items])=>items);
  const scope=JSON.stringify([Boolean(recent),selectedProjectKey]);
  const previewId=previews[scope];
  const rememberedRow=visibleRows.find(row=>row.id===previewId);
  const selected=rememberedRow || visibleRows[0];
  const selectedId=selected?.id;
  const prevVisibleRef=useRef(false);
  const pendingRestoreRef=useRef(null);
  const selectedRowRef=useRef(null);
  useEffect(()=>{
    if(!visible) {
      prevVisibleRef.current=false;
      pendingRestoreRef.current=null;
      return;
    }
    if(!prevVisibleRef.current) {
      prevVisibleRef.current=true;
      pendingRestoreRef.current=previewId===undefined?null:{scope,status:chosen,previewId};
    }
    return ()=>{prevVisibleRef.current=false;};
  },[visible]);
  useEffect(()=>{
    const pendingRestore=pendingRestoreRef.current;
    if(pendingRestore && (pendingRestore.scope!==scope || pendingRestore.status!==chosen || pendingRestore.previewId!==previewId)) {
      pendingRestoreRef.current=null;
    }
  },[scope,chosen,previewId]);
  useEffect(()=>{
    if(!visible || rows===null) return;
    const pendingRestore=pendingRestoreRef.current;
    if(!pendingRestore) return;
    pendingRestoreRef.current=null;
    if(pendingRestore.scope!==scope || pendingRestore.status!==chosen || pendingRestore.previewId!==previewId) return;
    if(!rememberedRow) return;
    selectedRowRef.current?.scrollIntoView?.({block:'nearest',behavior:'smooth'});
  },[visible,rows,scope,chosen,previewId,rememberedRow]);
  useEffect(()=>{
    if(rows===null || previewId===undefined || rememberedRow) return;
    onPreviewsChange(current=>{
      if(current[scope]!==previewId) return current;
      const next={...current};
      delete next[scope];
      return next;
    });
  },[rows,onPreviewsChange,previewId,rememberedRow,scope]);

  return <section ref={board} className={'task-board'+(recent?' task-board-recent':'')} aria-label={recent?'最近完成':'跨项目任务看板'} data-testid="task-board" aria-busy={!insights && rows===null && !error}>
    {!recent && <ToggleGroup className="task-board-views" aria-label="看板视图" type="single" value={view}
      items={features.projectOverview?projectViews:boardViews} onChange={value=>{if(value) navigate({view:value,filters:undefined});}}/>}
    <div className="task-board-controls">
      {recent?<Button variant="secondary" size="sm" data-testid="task-board-back" onClick={onBack} icon={<Icon name="back" size={14}/>}>返回看板</Button>:
        insights?<span className="task-board-context">{{activity:'在办与待处理的职位步骤',inbox:'来自 GitHub 的项目事件',efficiency:'已结束的任务轮次',projects:'跨项目待办与效能比较'}[view]}</span>:
        <ToggleGroup className="task-board-filters" aria-label="按状态筛选" type="single" value={chosen}
          onChange={id=>{if(id)onStatusChange(id==='all'?'':id);}}
          items={filters.map(([id,label])=>({
            value:id,testId:'task-board-status-'+id,label:<>{label}<Badge className="task-board-count">{counts[id]}</Badge></>
          }))}/>}
      <label className="task-board-project">项目<select data-testid="task-board-project" value={projectOption?.key || ''} onChange={event=>{
        const path=projectOptions.find(item=>item.key===event.target.value)?.path || '';
        if(recent) onRecentProjectChange(path);
        else {
          if(insights) navigate({projectKey:projectTeamKey(path),filters:undefined});
          onProjectChange(path);
        }
      }}><option value="">全部项目</option>{projectOptions.map(item=><option key={item.key} value={item.key} title={item.path} data-pinned={item.pinned?'true':undefined}>{item.label}</option>)}</select></label>
      {recent && <label className="task-board-sort">排序<select data-testid="task-board-recent-sort" value={recentSort} onChange={event=>onRecentSortChange(event.target.value)}>
        <option value="completed">完成时间从近到远</option>
        <option value="duration">验证耗时从长到短</option>
        <option value="execution">执行用时从长到短</option>
      </select></label>}
    </div>
    {insights?pageVisible && <BoardInsights key={JSON.stringify([view,insightProject,groupBy,offset,navigation.filters])} api={api}
      project={insightProject} navigation={navigation} revision={revision} trial={features.eventSync===true}
      publicOnly={features.publicEventSync===true && !features.eventSync} onVisit={visitProject}
      board={board} back={back} navigate={navigate} onOpen={openInsight} onInboxChange={onInboxChange}/>:<>
    {error && <div className="task-board-error" role="alert"><span>{error}</span><Button size="sm" variant="secondary" onClick={()=>request.current?.()}>重新读取</Button></div>}
    {rows===null && !error?<p className="task-board-empty" role="status">正在读取任务…</p>:rows!==null && !shown&&
      <EmptyState className="task-board-empty" role="status" data-testid="task-board-empty" icon={<Icon name={recent?'clock':'stack'} size={22}/>}
        title={recent?'当前没有已完成的任务。':status || project?'当前筛选下没有任务。':'当前没有执行中、排队中或待处理的任务。'}/>}
    {selected && <div className="task-board-workspace" data-testid="task-board-workspace">
      <div className="task-board-queue" role="region" aria-label="任务队列">
        {visibleGroups.map(([id,label,items])=><TaskGroup key={id} id={id} label={label} rows={items}
          heading={!recent && chosen!==id} durationSort={durationSort} onOpen={onOpen} selectedId={selectedId} selectedRowRef={selectedRowRef}
          onPreview={row=>onPreviewsChange(current=>({...current,[scope]:row.id}))}/>)}
      </div>
      <TaskPreview api={api} row={selected} onOpen={onOpen} onOpenReceipt={onOpenReceipt} onOpenConflictDiff={onOpenConflictDiff} onSupplementReview={onSupplementReview}
        onContinueFallback={onContinueFallback} onRetryStep={onRetryStep} onReReview={onReReview} pending={pending} reReviewPending={reReviewPending} visible={visible}/>
    </div>}
    </>}
  </section>;
}

function TaskGroup({id,label,rows,heading,durationSort,onOpen,selectedId,selectedRowRef,onPreview}) {
  return <section className="task-board-group" aria-label={label} data-testid={'task-board-group-'+id} data-state={id}>
        {heading && <h2>{label}</h2>}
        <ul>{rows.map(row=>{
          const stamp=row.updatedAt?historyTime(row.updatedAt):null;
          const selected=row.id===selectedId;
          const progress=row.runningProgress;
          const suites=progress?.windowsSuiteProgress;
          const duration=durationSort?.read(row) ?? null;
          const title=row.round?`第 ${row.round} 轮 · ${row.title}`:row.title;
          const detail=progress?.verificationId
            ?progress.stageLabel+(suites?` · Windows 套件已完成 ${suites.completed}/${suites.total} 套`:'')
            :row.detail;
          return <li key={row.id} ref={selected?selectedRowRef:null} data-selected={selected}><button className="task-board-row" type="button" onClick={()=>onOpen(row)}
            data-testid={'task-board-row-'+row.runId} data-thread-id={row.threadId} data-run-id={row.runId}
            data-proposal-id={row.proposalId} data-step-id={row.stepId} data-record-id={row.recordId} data-state={id}>
            <span className="task-board-row-icon" data-kind={row.kind}><Icon name={row.kind==='parallel'?'branch':row.kind==='visual'?'screen':'messages'} size={17}/></span>
            <span className="task-board-row-body"><strong title={title}>{title}</strong>
              <span title={detail?[row.project,detail].filter(Boolean).join(' · '):row.project}><Icon name="folder" size={13}/>{projectName(row.project)}{detail && <> · <span className="task-board-row-detail" data-testid={'task-board-detail-'+row.runId}>{detail}</span></>}</span>
            </span>
            <span className="task-board-row-action" title={stamp?.full}>
              {row.panel==='named-draft'?'查看草稿':row.reviewContinuation?'补做验证':taskActions[id] || '查看进度'}
              {duration!==null && <> · {durationSort.label} {formatDuration(duration)}</>}
            </span>
          </button><Button className="task-board-preview-button" variant="ghost" size="sm" onClick={()=>onPreview(row)}
            aria-label={'预览 '+title} aria-pressed={selected} aria-controls="task-board-preview"
            data-testid={'task-board-preview-'+row.runId}>预览</Button></li>;
        })}</ul>
      </section>;
}

function CopyBoardDelivery({api,threadId,runId,stepId,attempt,outcome}) {
  const active=useRef(false);
  const [copying,setCopying]=useState(false);
  const [feedback,setFeedback]=useState('');
  useLayoutEffect(()=>{
    active.current=true;
    return ()=>{active.current=false;};
  },[]);

  async function copy(includeChecks=false) {
    setCopying(true);
    setFeedback('');
    try {
      const delivery=await api.taskBoardDelivery(threadId,runId,includeChecks);
      if(!active.current) return;
      if(delivery?.threadId!==threadId || delivery.runId!==runId || delivery.stepId!==stepId ||
        delivery.attempt!==attempt || typeof delivery.output!=='string' || !delivery.output.trim()) {
        throw new Error('交付正文已变化或不可复制');
      }
      if(includeChecks && JSON.stringify(outcome)!==JSON.stringify(delivery.outcome)) throw new Error('回执已更新');
      await api.copyDelivery(includeChecks?withOutcome(delivery.output,delivery.outcome):delivery.output);
      if(active.current) setFeedback(includeChecks?'已连同验证复制':'已复制');
    } catch {
      if(active.current) setFeedback('复制失败');
    } finally {
      if(active.current) setCopying(false);
    }
  }

  return <div className="task-board-preview-actions">
    <Button variant="secondary" size="sm" disabled={copying} onClick={()=>copy()} title="原样复制交付正文"
      data-testid="task-board-copy-delivery">复制最终交付</Button>
    {outcome && <Button variant="secondary" size="sm" disabled={copying} onClick={()=>copy(true)}
      data-testid="task-board-copy-outcome">连同验证复制</Button>}
    <span className="task-board-copy-feedback" role="status" data-testid="task-board-copy-delivery-status">{feedback}</span>
  </div>;
}

function TaskPreview({api=window.agentDeck,row,onOpen,onOpenReceipt,onOpenConflictDiff,onSupplementReview,onContinueFallback,onRetryStep,onReReview,pending=false,reReviewPending=false,visible=true}) {
  const providerName=useProviderName();
  const [now,setNow]=useState(()=>Date.now());
  const runningProgress=row.runningProgress;
  const windowsSuiteProgress=runningProgress?.windowsSuiteProgress;
  const stageStartedAt=runningProgress?.stageStartedAt;
  const hasStageStart=typeof stageStartedAt==='number' && Number.isFinite(stageStartedAt) && stageStartedAt>0;
  const timerActive=Boolean(visible && hasStageStart);
  useEffect(()=>{
    if(!timerActive) return;
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[timerActive,row.id,stageStartedAt]);

  const stamp=row.updatedAt?historyTime(row.updatedAt):null;
  const receipt=row.verificationReceipt;
  const interruption=receipt?.interruption;
  const canReadReceipt=typeof api?.verificationRecord==='function';
  const hasCopyableReceiptId=Boolean(
    receipt &&
    !receipt.legacy &&
    typeof receipt.recordId==='string' &&
    receipt.recordId.trim() &&
    !receipt.recordId.startsWith('index:')
  );
  const canCopyPassedReceipt=hasCopyableReceiptId && receipt.state==='passed' && receipt.exitCode===0;
  const canCopyFailureReceipt=hasCopyableReceiptId && row.status==='review' && receipt.state==='failed';
  const copyKind=canReadReceipt && interruption?'interrupted':
    canReadReceipt && canCopyFailureReceipt?'failure':canReadReceipt && canCopyPassedReceipt?'passed':'';
  const copyAction=receiptCopyActions[copyKind];
  const receiptKey=copyAction?JSON.stringify([row.id,row.threadId,row.runId,receipt.recordId,copyKind]):'';
  const [copyState,setCopyState]=useState({key:'',copying:false,feedback:''});
  const copyToken=useRef(0);
  useLayoutEffect(()=>{
    setCopyState({key:'',copying:false,feedback:''});
    return ()=>{copyToken.current++;};
  },[api,receiptKey,visible]);
  const copying=copyState.key===receiptKey && copyState.copying;
  const copyFeedback=copyState.key===receiptKey?copyState.feedback:'';
  async function copyReceiptSummary() {
    if(!copyAction || !visible || copying) return;
    const targetKey=receiptKey;
    const token=++copyToken.current;
    const target={threadId:row.threadId,runId:row.runId,id:receipt.recordId,
      ...(copyKind==='interrupted'?{boardInterruption:true}:copyKind==='failure'?{boardFailure:true}:{})};
    setCopyState({key:targetKey,copying:true,feedback:''});
    try {
      if(typeof api?.verificationRecord!=='function' || typeof api?.copyDelivery!=='function') {
        throw new Error('剪贴板或回执读取入口不可用');
      }
      const record=await api.verificationRecord(target);
      if(copyToken.current!==token) return;
      const summary=record?.id===target.id?copyAction.format(record):'';
      if(!summary) throw new Error('测试回执已变化或不可复制');
      await api.copyDelivery(summary);
      if(copyToken.current!==token) return;
      setCopyState({key:targetKey,copying:false,feedback:'已复制'});
    } catch {
      if(copyToken.current!==token) return;
      setCopyState({key:targetKey,copying:false,feedback:'复制失败'});
    }
  }
  const nodeStats=receipt?.reviewSummary?.node.completeStats;
  const windows=receipt?.reviewSummary?.windowsUi;
  const windowsCounts=formatReviewWindowsCounts(windows);
  const isCompleted=row.status==='completed';
  const deliveryExcerpt=isCompleted && typeof row.deliveryExcerpt==='string'?row.deliveryExcerpt:'';
  const deliveryIdentity=row.deliveryIdentity;
  const executionDurationMs=isCompleted?validDuration(row.executionDurationMs):null;
  const receiptDurationMs=verificationDuration(receipt);
  const action=row.panel==='named-draft'?'查看草稿':row.reviewContinuation?'补做验证':row.status==='attention'?'打开任务':taskActions[row.status] || '查看进度';
  const conflictFallback=row.conflictFallback;
  const showFallback=Boolean(conflictFallback?.eligible && onContinueFallback);
  const showReReview=Boolean(row.reReview && onReReview);
  const canRetry=row.recovery?.canRetry && onRetryStep && !showFallback && !showReReview;
  const hasPrimaryAction=showReReview || Boolean(row.canSupplementReview && onSupplementReview) || showFallback || canRetry;
  const stepsLabel=runningProgress
    ?(runningProgress.totalSteps>0?`${runningProgress.completedSteps}/${runningProgress.totalSteps} 步`:`${runningProgress.completedSteps} 步`)
    :'';
  const runningModel=runningProgress?.currentModel || null;
  const runningProviderLabel=runningModel?.provider?providerName(runningModel.provider):'';
  const runningModelName=runningModel?(runningModel.model || 'CLI 默认'):'';
  const runningModelText=runningModel?[runningProviderLabel,runningModelName].filter(Boolean).join(' · '):'';
  const runningModelSource=runningModel?.projectConflictFallback?'项目备用模型接续':runningModel?.fallback?'备用接续':'';
  const runningModelTitle=runningModel
    ?(runningModel.requested?'请求模型：':'实际模型：')+runningModelText+(runningModelSource?'（'+runningModelSource+'）':'')
    :'';
  const stageElapsedLabel=hasStageStart && now>=stageStartedAt?formatDuration(now-stageStartedAt):'暂无耗时';

  return <section className="task-board-preview" id="task-board-preview" aria-labelledby="task-board-preview-title"
    data-testid="task-board-preview" data-run-id={row.runId}>
    <header className="task-board-preview-header">
      <div className="task-board-preview-meta">
        <Badge tone={statusTones[row.status]} lead="dot">{statuses[row.status] || '已完成'}</Badge>
        {stamp && <time dateTime={stamp.iso} title={stamp.full}>{stamp.short}</time>}
      </div>
      <h2 id="task-board-preview-title" aria-live="polite">{row.title}</h2>
      {row.project && <div className="task-board-preview-project" title={row.project}><Icon name="folder" size={14}/>{projectName(row.project)}</div>}
    </header>
    <div className="task-board-preview-section">
      {row.detail && (row.status!=='running' || !runningProgress?.verificationId) && <p className="task-board-preview-detail">{row.detail}</p>}
      {executionDurationMs!==null && <p className="task-board-execution-duration" data-testid={'task-board-execution-duration-'+row.runId}>
        执行用时 {formatDuration(executionDurationMs)}
      </p>}
      {deliveryExcerpt && <div className="task-board-delivery-excerpt" data-testid={'task-board-delivery-excerpt-'+row.runId}>
        <span className="task-board-delivery-excerpt-label">最终交付摘录</span>
        <p data-testid={'task-board-delivery-excerpt-text-'+row.runId}>{deliveryExcerpt}</p>
        {visible && deliveryIdentity && typeof api?.taskBoardDelivery==='function' && typeof api?.copyDelivery==='function' &&
          <CopyBoardDelivery key={JSON.stringify([row.threadId,row.runId,deliveryIdentity.stepId,deliveryIdentity.attempt,deliveryExcerpt,row.outcome])}
            api={api} threadId={row.threadId} runId={row.runId} stepId={deliveryIdentity.stepId} attempt={deliveryIdentity.attempt} outcome={row.outcome}/>}
      </div>}
      {runningProgress && <div className="task-board-running-progress" data-testid={'task-board-running-progress-'+row.runId}>
        <div className="task-board-running-item">
          <span className="task-board-running-label">当前阶段</span>
          <Badge tone="info" size="sm" dot live data-testid={'task-board-running-stage-'+row.runId}>{runningProgress.stageLabel}</Badge>
        </div>
        {windowsSuiteProgress && <div className="task-board-running-item">
          <span className="task-board-running-label">Windows 套件已完成</span>
          <strong className="task-board-running-value" data-testid={'task-board-running-windows-suites-'+row.runId}>
            {windowsSuiteProgress.completed}/{windowsSuiteProgress.total} 套
          </strong>
        </div>}
        {runningModel && <div className="task-board-running-item" data-testid={'task-board-running-model-item-'+row.runId}>
          <span className="task-board-running-label">当前模型</span>
          <span className="run-status-model" data-testid={'task-board-running-model-'+row.runId} title={runningModelTitle}>
            {runningModelText}
          </span>
          {runningModel.requested && <Badge tone="warning" size="sm" data-testid={'task-board-running-model-requested-'+row.runId}>请求</Badge>}
          {runningModelSource && <Badge tone="info" size="sm" data-testid={'task-board-running-model-fallback-'+row.runId}>{runningModelSource}</Badge>}
        </div>}
        <div className="task-board-running-item">
          <span className="task-board-running-label">完成步骤</span>
          <strong className="task-board-running-value" data-testid={'task-board-running-steps-'+row.runId}>{stepsLabel}</strong>
        </div>
        <div className="task-board-running-item">
          <span className="task-board-running-label">本阶段耗时</span>
          <strong className="task-board-running-value" data-testid={'task-board-running-elapsed-'+row.runId}>{stageElapsedLabel}</strong>
        </div>
      </div>}
      {row.recovery && <div className="run-outcome-line" data-testid="task-board-recovery">
        {row.recovery.previous && <span className="recovery-previous">{row.recovery.previous}</span>}
        <strong className="recovery-cause">{row.recovery.label}</strong>
      </div>}
      {row.reason && <p className="task-board-reason" title={row.reason} data-testid={'task-board-reason-'+row.runId}>{row.reason}</p>}
      {row.recoveryEvidence && (row.recoveryEvidence.captureIncomplete || row.recoveryEvidence.files?.length>0 || row.recoveryEvidence.unverifiedCount>0) &&
        <div className="task-board-recovery-evidence" data-testid={'task-board-recovery-evidence-'+row.runId}>
          {row.recoveryEvidence.captureIncomplete && <p>工作台回执：工作区改动采集不完整</p>}
          {row.recoveryEvidence.files?.length>0 && <p title={row.recoveryEvidence.files.join('、')}>已记录改动文件：{row.recoveryEvidence.files.join('、')}{row.recoveryEvidence.fileCount>row.recoveryEvidence.files.length?` 等 ${row.recoveryEvidence.fileCount} 项`:''}</p>}
          {row.recoveryEvidence.unverifiedCount>0 && <p>待验证文件变更记录：{row.recoveryEvidence.unverifiedCount} 条</p>}
        </div>}
      {row.conflictFiles?.length>0 && <ul className="task-board-conflicts" data-testid={'task-board-conflicts-'+row.runId}>
        {row.conflictFiles.map(({file,stageLabel,reasonLabel,diffFile},index)=><li key={file} className="task-board-conflict-file"
          data-testid={`task-board-conflict-file-${row.runId}-${index}`}>
          <span title={file}>写入冲突文件：{file}</span><span>{[stageLabel,reasonLabel].filter(Boolean).join(' · ')}</span>
          {diffFile && row.threadId && row.runId && row.stepId && onOpenConflictDiff && <div className="task-board-conflict-actions">
            <Button variant="secondary" size="sm" onClick={()=>onOpenConflictDiff(row,diffFile)}
              icon={<Icon name="file" size={13}/>} title={diffFile}
              aria-label={'查看 '+diffFile+' 的差异'}
              data-testid={`task-board-conflict-diff-${row.runId}-${index}`}>查看差异</Button>
          </div>}
        </li>)}
      </ul>}
      <div className="task-board-preview-actions">
        {canRetry && <Button variant="primary" size="sm" disabled={pending} onClick={()=>onRetryStep(row)}
          data-testid="task-board-retry-step" icon={<Icon name="retry" size={14}/>}>{row.recovery.retryLabel}</Button>}
        {showReReview && <Button variant="primary" size="sm" disabled={reReviewPending}
          onClick={()=>onReReview(row)} title={row.reReview.scriptId}
          data-testid="task-board-re-review">重新验证并复审</Button>}
        {row.canSupplementReview && onSupplementReview && <Button variant={showReReview?'secondary':'primary'} size="sm"
          onClick={()=>onSupplementReview(row)} iconRight={<Icon name="chevron" size={13}/>}
          data-testid="task-board-supplement-review">补证并继续审查</Button>}
        {showFallback && <Button variant="primary" size="sm"
          disabled={pending || !conflictFallback.available}
          title={conflictFallback.available?`使用项目备用模型 Codex${conflictFallback.modelOverride?.model?' · '+conflictFallback.modelOverride.model:''} 接续`:conflictFallback.disabledReason}
          onClick={()=>onContinueFallback(row)} iconRight={<Icon name="chevron" size={13}/>}
          data-testid="task-board-continue-project-fallback">用项目备用模型接续</Button>}
        <Button variant={hasPrimaryAction?'secondary':'primary'} size="sm"
          onClick={()=>onOpen(row)} iconRight={<Icon name="chevron" size={13}/>}
          data-testid="task-board-open-task">{action}</Button>
      </div>
      {showFallback && !conflictFallback.available && conflictFallback.disabledReason && <p className="task-board-fallback-disabled" data-testid="task-board-continue-project-fallback-disabled">{conflictFallback.disabledReason}</p>}
    </div>
    <section className="task-board-preview-section" aria-labelledby="task-board-receipt-title" data-testid="task-board-receipt"
      data-record-id={receipt?.recordId}>
      <h3 id="task-board-receipt-title">验证回执</h3>
      {row.outcome && <div className="run-outcome-line">
        <RunOutcome board outcome={row.outcome} runId={row.runId} shown={receipt?[receipt.recordId]:[]}
          onOpen={item=>onOpenReceipt(row,item.recordId,item.kind==='test' && item.state==='failed')}/>
      </div>}
      {receipt?<>
        <div className="task-board-preview-meta">
          <Badge tone={receiptTones[receipt.state]}>{receiptStates[receipt.state] || '状态未确认'}</Badge>
          <span>{receipt.label}</span>
          {Number.isInteger(receipt.exitCode) && <span>退出码 {receipt.exitCode}</span>}
          {receiptDurationMs!==null && <span data-testid={'task-board-receipt-duration-'+row.runId}>测试用时 {formatDuration(receiptDurationMs)}</span>}
        </div>
        {receipt.stageTimings?.map(timing=><p key={timing.id} data-testid={'task-board-receipt-duration-'+row.runId+'-'+timing.id}>
          {formatReviewStageTiming(timing)}
        </p>)}
        {nodeStats && <p>Node 总数 {nodeStats.tests} · 通过 {nodeStats.pass} · 失败 {nodeStats.fail} · 跳过 {nodeStats.skipped}</p>}
        {windows && <p>Windows UI {receiptStates[windows.state] || '状态未确认'}{windowsCounts && <> · {windowsCounts}</>}</p>}
        {interruption?.reason && <p>中断原因：{interruption.reason}</p>}
        {interruption?.progress && <p>{formatInterruptedWindowsProgress(interruption.progress)}</p>}
        <div className="task-board-preview-actions">
          <Button variant="secondary" size="sm" onClick={()=>onOpenReceipt(row,receipt.recordId)} icon={<Icon name="file" size={14}/>}
            data-testid="task-board-open-receipt">查看测试记录</Button>
          {copyAction && <>
            <Button variant="secondary" size="sm" disabled={copying} onClick={copyReceiptSummary}
              title={copyAction.title} data-testid={copyAction.testId}>{copyAction.label}</Button>
            <span className="task-board-copy-feedback" role="status"
              data-testid={copyAction.testId+'-status'}>{copyFeedback}</span>
          </>}
        </div>
      </>:!row.outcome?.items.some(item=>item.kind==='test' || item.kind==='browser') && <p>暂无验证回执</p>}
    </section>
  </section>;
}
