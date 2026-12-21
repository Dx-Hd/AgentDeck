import React,{useEffect,useId,useMemo,useRef,useState} from 'react';
import {Icon} from './components.jsx';
import {Badge,Button} from './affectui/index.jsx';
import {runStatusView} from './run-status-view.mjs';

export default React.memo(function RunStatusBar({thread,project,onInspect,onVerification}) {
  const [timingOpen,setTimingOpen]=useState(false);
  const [now,setNow]=useState(()=>Date.now());
  const timingToggleRef=useRef(null);
  const timingPanelId=useId();
  const baseView=useMemo(()=>runStatusView(thread,{expectedProject:project,now}),[thread,project,now]);
  const live=Boolean(baseView?.isLive || baseView?.timing?.hasLive);

  useEffect(()=>{
    if(!live) return;
    setNow(Date.now());
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[live,baseView?.runId]);

  if(!baseView) return null;
  const view=baseView;
  const timing=view.timing;

  return <section className="run-status-bar" aria-label="本轮执行状态" data-testid="run-status-bar" data-run-id={view.runId}
    onKeyDown={event=>{
      if(timingOpen && event.key==='Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        setTimingOpen(false);
        timingToggleRef.current?.focus();
      }
    }}>
    <div className="run-status-summary">
      <Badge tone={view.stageTone} size="md" dot live={view.isLive} data-testid="run-status-stage">{view.stageLabel}</Badge>
      {view.totalSteps>0 && <span className="run-status-progress" data-testid="run-status-progress">
        {view.completedSteps}/{view.totalSteps} 步{view.latestRoleName?' · '+view.latestRoleName:''}
      </span>}
      {view.actualModel && <span className="run-status-model" data-testid="run-status-model" title={'工具回报模型：'+view.actualModel}>
        {view.actualModel}
      </span>}
      {timing && <button type="button" ref={timingToggleRef} className="run-status-timing-toggle"
        data-testid="run-status-timing-toggle" aria-expanded={timingOpen} aria-controls={timingPanelId}
        title={timing.total.durationMs!=null?(timing.total.isElapsedFromCreated?'整轮经过时间（含排队） ':'整轮耗时 ')+timing.total.durationMs+' ms · 点击展开各阶段耗时':'展开本轮各阶段耗时'}
        onClick={()=>setTimingOpen(open=>!open)}>
        <Icon name="clock" size={12}/>
        <span data-testid="run-status-total-duration">{timing.total.label}</span>
        <Icon name={timingOpen?'down':'chevron'} size={11}/>
      </button>}
    </div>
    <div className="run-status-actions" role="group" aria-label="本轮快捷入口">
      <Button variant="secondary" size="sm" className="run-status-action" data-testid="run-status-inspect"
        onClick={()=>onInspect(view.inspectTarget.runId,view.inspectTarget.stepId)}
        icon={<Icon name="sidebar" size={14}/>}>进度详情</Button>
      <Button variant="secondary" size="sm" className="run-status-action" data-testid="run-status-verification"
        onClick={()=>onVerification(view.verificationTarget.runId,view.verificationTarget.recordId)}
        icon={<Icon name="verify" size={14}/>}>
        <span>{view.receiptScope}</span>
        <Badge tone={view.receiptTone} size="sm" data-testid="run-status-receipt-badge">{view.receiptLabel}</Badge>
      </Button>
    </div>
    {timingOpen && timing && <div id={timingPanelId} className="run-status-timing-panel" data-testid="run-status-timing-panel">
      <div className="run-timing-head">
        <span>{timing.total.isElapsedFromCreated?'整轮经过时间（含排队）':'本轮实际耗时'}</span>
        <strong data-testid="run-status-timing-total">{timing.total.label}</strong>
      </div>
      {timing.entries.length>0 ? <ol className="run-timing-list" data-testid="run-status-timing-list">
        {timing.entries.map(entry=><li key={entry.id} className={'run-timing-item is-'+entry.status} data-testid={'run-timing-entry-'+entry.id}>
          <span className="run-timing-phase">{entry.phaseLabel}</span>
          <span className="run-timing-source">{entry.sourceLabel}</span>
          {entry.parallel && <span className="run-timing-tag">并行</span>}
          {entry.reused && <span className="run-timing-tag">复用 {entry.reuseCount-1} 次</span>}
          <span className="run-timing-duration" title={entry.durationMs!=null?entry.durationMs+' ms':undefined}>{entry.label}</span>
        </li>)}
      </ol> : <p className="run-timing-empty">暂无阶段计时记录</p>}
    </div>}
  </section>;
});
