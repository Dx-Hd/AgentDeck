import React,{useCallback,useEffect,useRef,useState} from 'react';
import {projectTeamKey} from '../core/project-team.cjs';
import {Icon,projectName} from './components.jsx';
import {GoalSummary} from './GoalEditor.jsx';
import {displayAmount} from './goal-money.mjs';
import './goal-reports.css';

const states={queued:'排队中',running:'执行中',paused:'已暂停',passed:'通过',completed:'已完成',interrupted:'已中断',failed:'失败',unverified:'未验证',cancelled:'已取消'};
const actions={plan:'规划',baseline:'性能基线',measure:'性能复测',work:'执行',verify:'验证',test:'项目测试',review:'只读复核',proof:'补证',rework:'返工',retry:'重试',
  pause:'暂停',resume:'恢复',adopt:'采纳',retain:'保留草稿并结束',cancel:'取消',confirm:'确认'};
const errorText=problem=>String(problem?.message || problem).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');
const timestamp=value=>Number.isFinite(value)?new Date(value).toLocaleString('zh-CN',{hour12:false}):'未记录';
const pausedUntil=row=>row.state==='paused' && (row.canResume || row.canConfirm) && Number.isSafeInteger(row.endsAt)?row.endsAt:Infinity;
function duration(elapsed) {
  if(!Number.isFinite(elapsed)) return '尚未记录';
  if(elapsed<1000) return elapsed+' 毫秒';
  const seconds=Math.floor(elapsed/1000);
  return (seconds>=60?Math.floor(seconds/60)+' 分 ':'')+seconds%60+' 秒';
}

function ManualCheck({report,item,busy,onChange}) {
  const [state,setState]=useState('');
  const [note,setNote]=useState('');
  const suffix=report.runId+'-'+item.id;
  return <div className="goal-manual">
    <label className="field">人工验收结论
      <select value={state} data-testid={'goal-manual-state-'+suffix} disabled={busy} onChange={event=>setState(event.target.value)}>
        <option value="">请选择结论</option><option value="passed">通过</option><option value="failed">失败</option>
      </select>
    </label>
    <label className="field">核对依据
      <textarea rows={2} maxLength={1000} value={note} data-testid={'goal-manual-note-'+suffix} disabled={busy}
        onChange={event=>setNote(event.target.value)} placeholder="说明你对照原始要求核对了什么"/>
    </label>
    <button className="subtle small-button" type="button" disabled={busy || !state || !note.trim()} data-testid={'goal-confirm-'+suffix}
      onClick={()=>onChange(report,'confirm',{itemId:item.id,state,note:note.trim()})}>提交验收</button>
  </div>;
}

function ReportActions({report,busy,onChange,onOpenThread,saveReport}) {
  const [confirm,setConfirm]=useState('');
  const [exportStatus,setExportStatus]=useState('');
  const {threadId,runId,state,canResume,canAdopt,adoptedAt,project,files}=report;
  const active=(state==='queued' || state==='running') && report.phase!=='停止中';
  const adopting=confirm==='adopt',retaining=confirm==='retain';
  const testId=action=>'goal-'+action+'-'+runId;
  async function download() {
    setExportStatus('保存中…');
    try {
      const saved=await saveReport({threadId,runId,version:report.version});
      setExportStatus(saved?'报告已保存':'');
    } catch(problem) {setExportStatus(errorText(problem));}
  }
  return <>
    <div className="goal-actions">
      <button type="button" className="automation-link" data-testid={testId('open')}
        onClick={()=>onOpenThread(threadId,runId)}><Icon name="messages" size={14}/>打开原任务</button>
      {saveReport && <button type="button" className="automation-link" data-testid={testId('save')}
        disabled={busy || exportStatus==='保存中…'} onClick={download}>保存 Markdown 报告</button>}
      {active && <button type="button" className="subtle small-button" disabled={busy}
        data-testid={testId('pause')} onClick={()=>onChange(report,'pause')}>暂停</button>}
      {state==='paused' && (report.canResumeNow ?? canResume) && <button type="button" className="primary small-button" disabled={busy}
        data-testid={testId('resume')} onClick={()=>onChange(report,'resume')}>恢复目标</button>}
      {(active || state==='paused') && <button type="button" className="subtle small-button" disabled={busy}
        data-testid={testId('cancel')} onClick={()=>setConfirm('cancel')}>取消目标</button>}
      {report.canRetain && <button type="button" className="subtle small-button" disabled={busy}
        data-testid={testId('retain')} onClick={()=>setConfirm('retain')}>保留草稿并结束</button>}
      {state==='passed' && canAdopt && !adoptedAt && <button type="button" className="primary small-button" disabled={busy}
        data-testid={testId('adopt')} onClick={()=>setConfirm('adopt')}>采纳草稿</button>}
    </div>
    {exportStatus && <p role="status" className="goal-muted">{exportStatus}</p>}
    {confirm && <div className="automation-confirm" role="group" aria-label={adopting?'采纳确认':retaining?'保留草稿确认':'取消确认'}>
      <p>{adopting?'确认把隔离草稿中的以下文件写回本机项目「'+project+'」？':retaining?
        '保留隔离草稿和验收记录，原项目不变。结束后仍可查看差异，不能再从本轮采纳。确认结束目标？':
        '取消后无法再恢复这个目标。确认停止后续执行？'}</p>
      {adopting && <ul>{files.map(file=><li key={file}>{file}</li>)}</ul>}
      <div>
        <button type="button" className="subtle" disabled={busy} onClick={()=>setConfirm('')}>返回</button>
        <button type="button" className="subtle" disabled={busy} data-testid={testId(confirm+'-confirm')}
          onClick={event=>{if(event.detail<2) {setConfirm('');onChange(report,confirm);}}}>{adopting?'确认采纳':retaining?'确认保留并结束':'确认取消'}</button>
      </div>
    </div>}
  </>;
}

function Measurements({value}) {
  const ms=time=>Number.isFinite(time)?time.toFixed(2)+' ms':'未验证';
  return <section className="goal-measurements" aria-label="测试性能" data-testid="goal-measurements">
    <strong>{value.scriptId} · {value.metric}</strong>
    <div className="goal-pair">{[['基线',value.before],['复测',value.after]].map(([label,series])=>
      <div key={label}><span className="goal-muted">{label} · 中位数</span>
        <strong>{ms(series?.medianMs)}</strong>
        {series && <span className="goal-muted">P95 {ms(series.p95Ms)} · {series.times.length} 次</span>}
      </div>)}</div>
    <p className="goal-muted">{value.detail}</p>
    {value.before && <details><summary>原始样本与预热</summary>
      {[value.before,value.after].map((series,i)=>series && <div key={i}>{i?'复测':'基线'} · 预热 {ms(series.warmupMs)} · {series.times.map(ms).join(' / ')}</div>)}
    </details>}
  </section>;
}

function GoalReport({report,busy,onChange,onOpenThread,saveReport,expanded,toggle}) {
  const {runId,version,config,state,phase,files,items,rounds,adoptedAt,origin}=report;
  if(report.incomplete) return <article className="goal-report" data-testid={'goal-incomplete-'+runId}>
    <div className="goal-report-head"><h4>{report.name}</h4><strong className="goal-state goal-unverified">记录待核对</strong></div>
    <span className="goal-muted">开始 {timestamp(report.startedAt)} · 运行号 {runId.slice(0,8)}</span>
    <p>{report.reason}</p>
    <button type="button" className="automation-link" onClick={()=>onOpenThread(report.threadId,runId)}>打开原任务</button>
  </article>;
  const canConfirm=state==='paused' && (report.canConfirm ?? report.canResume);
  const source=origin?.kind==='schedule'?'定时运行':origin?.kind==='manual'?'手动触发':'工作流';
  const active=state==='queued' || state==='running';
  return <article className="goal-report" data-testid={'goal-report-'+runId} data-version={version} data-state={state}>
    <div className="goal-report-head">
      <h4>{report.name}</h4>
      <strong className={'goal-state goal-'+state}>{adoptedAt?'已采纳':report.canAdopt?'通过 · 待本机采纳':states[state]}
        {!adoptedAt && !report.canAdopt && phase && phase!==states[state] && ' · '+phase}</strong>
    </div>
    <div className="goal-report-origin goal-muted" data-testid={'goal-origin-'+runId}>
      <span>{source}{origin?.ruleName && ' · '+origin.ruleName}</span>
      <span>{origin?.kind==='schedule' && origin.at?'计划 '+timestamp(origin.at):'开始 '+timestamp(report.startedAt)}</span>
      <span title={runId}>运行号 {runId.slice(0,8)}</span>
      <button type="button" className="automation-link" data-testid={'goal-toggle-'+runId} aria-expanded={expanded}
        disabled={busy} onClick={toggle}>{expanded?'收起':'查看报告'}</button>
    </div>
    {!expanded?<div className="goal-collapsed">
      <span>第 {report.round} / {config.maxRounds} 轮 · {files.length} 个变更文件
        {report.todo?.length>0 && ' · 待处理 '+report.todo.length}</span>
      {active && phase!=='停止中' && <button type="button" className="subtle small-button" disabled={busy}
        data-testid={'goal-pause-'+runId} onClick={()=>onChange(report,'pause')}>暂停</button>}
      {report.todo?.length>0 && <p>{report.todo[0]}</p>}
    </div>:<>
      <p className="goal-prompt">{report.prompt}</p>
      <div className="goal-facts">
        <span>第 {report.round} / {config.maxRounds} 轮</span><span>剩余 {report.remaining} / {config.maxActions} 次动作</span>
        <span>耗时 {duration(report.elapsedMs)}</span><span>{report.costReview?'预扣记录待核对':report.spent==null?'未设费用预算':
          '已预扣 '+displayAmount(report.spent)+' / '+displayAmount(config.maxCost)+(config.costCurrency?' '+config.costCurrency:'')}</span>
        {config.maxRequestCost!=null && <span>单次费用上限 {displayAmount(config.maxRequestCost)} {config.costCurrency}</span>}
        {report.reportedCosts?.map(cost=><span key={cost.currency}>已报告费用 {displayAmount(cost.amount)} {cost.currency}</span>)}
      </div>
      {report.reason && <p className="goal-reason">{report.reason}</p>}
      <p>{adoptedAt?'已于 '+timestamp(adoptedAt)+' 采纳':report.retainedAt?'已于 '+timestamp(report.retainedAt)+' 保留隔离草稿':'隔离草稿'} · {files.length?'变更文件 '+files.join('、'):'无文件变更'}</p>
      {report.performance && <Measurements value={report.performance}/>}
      {config.version===2 && <details className="goal-history" data-testid={'goal-plan-'+runId}>
        <summary>分工和依赖 · {report.tasks.filter(step=>step.state==='completed').length} / {report.tasks.length} 已完成</summary>
        <ol>{report.tasks.map(step=><li key={step.id}>{step.roleName} · {actions[step.kind]} · {states[step.state] || step.state}
          {step.dependsOn.length>0 && ' · 依赖第 '+step.dependsOn.map(id=>report.tasks.findIndex(row=>row.id===id)+1).join('、')+' 步'}
          {step.targets.length>0 && <div className="goal-muted">{step.targets.map(id=>items.find(item=>item.id===id)?.text).filter(Boolean).join('、')}</div>}
        </li>)}</ol>
        {report.changes.map(file=><div key={file.path}>{file.action==='added'?'新增':'修改'} {file.path} · SHA-256 {file.before?.slice(0,12) || '无'} → {file.after?.slice(0,12)}</div>)}
      </details>}
      <ul className="goal-results">
        {items.map(item=><li key={item.id} data-testid={'goal-result-'+runId+'-'+item.id}>
          <div className="goal-result-head">
            <strong className={'goal-state goal-'+item.state}>{states[item.state]}</strong>
            <span>{item.required?'必需':'选填'} · {item.text}</span>
          </div>
          <div className="goal-muted">{item.detail}</div>
          {canConfirm && item.kind==='manual' && item.state==='unverified' &&
            config.acceptance.items.some(original=>original.kind==='manual' && original.id===item.id) &&
            <ManualCheck key={version} report={report} item={item} busy={busy} onChange={onChange}/>}
        </li>)}
      </ul>
      <details className="goal-history">
        <summary>目标范围与执行记录 · {rounds.length} 轮核验 · {report.actions.length} 次动作</summary>
        <div>开始 {timestamp(report.startedAt)}{report.finishedAt && ' · 结束 '+timestamp(report.finishedAt)}</div>
        {report.endsAt && <div>本次最迟结束 {timestamp(report.endsAt)}</div>}
        <GoalSummary goal={config}/>
        {rounds.map(round=><div key={round.number} className="goal-round" data-testid={'goal-round-'+runId+'-'+round.number}>
          <p>第 {round.number} 轮 · {states[round.state] || round.state} · {duration(round.durationMs)} · {round.detail}</p>
          {!!round.failedItems?.length && <p>失败项 · {round.failedItems.join('、')}</p>}
          {!!round.missingItems?.length && <p>缺证项 · {round.missingItems.join('、')}</p>}
          {report.checks?.filter(item=>item.round===round.number).map((item,index)=>
            <p key={index} className="goal-muted">{item.scriptId} · {item.trusted?'进程退出码 '+item.exitCode:'未获得进程回执'}
              {' · '+(states[item.state] || '未验证')+' · 回执 '+item.id}</p>)}
        </div>)}
        <ol>{report.actions.map((action,index)=><li key={index+'-'+action.id}>
          第 {action.round} 轮 · {actions[action.kind] || action.kind} · {states[action.state] || action.state} · {timestamp(action.startedAt)}
          {action.finishedAt && ' · 耗时 '+duration(action.finishedAt-action.startedAt)}{(action.reason || action.failure) && ' · '+(action.reason || action.failure)}
          {action.verificationId && <div className="goal-muted">{action.scriptId} · 回执 {action.verificationId}</div>}
        </li>)}</ol>
        {report.interventions?.map(item=><p key={item.id} data-testid={'goal-operation-'+runId+'-'+item.id}>
          {timestamp(item.at)} · 人工操作 · {actions[item.action] || item.action}
          {item.action==='confirm' && ' · '+(items.find(row=>row.id===item.itemId)?.text || '无法定位原验收项')+
            ' · '+(states[item.state] || '未验证')}</p>)}
      </details>
      {report.todo?.length>0 && <details className="goal-history"><summary>待处理 · {report.todo.length}</summary>
        <ul>{report.todo.map((item,index)=><li key={index}>{item}</li>)}</ul></details>}
      {report.next && <p className="goal-next">下一步 · {report.next}</p>}
      <ReportActions key={version} report={report} onChange={onChange} onOpenThread={onOpenThread} busy={busy} saveReport={saveReport}/>
    </>}
  </article>;
}

const pageSize=5;
function localDate() {
  const now=new Date();
  return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
}

function ReportFilters({query,result,busy,loading,select}) {
  const {offset,period,state}=query;
  const {total=0,rows=[],span}=result || {};
  return <>
    <div className="goal-report-filter">
      <label>时间<select aria-label="目标时间" data-testid="goal-period" value={period} disabled={busy}
        onChange={event=>select({period:event.target.value,date:event.target.value==='date'?localDate():undefined})}>
        <option value="all">全部时间</option><option value="recent">最近 24 小时</option>
        <option value="night">最近一夜</option><option value="date">指定日期</option>
      </select></label>
      {period==='date' && <input type="date" aria-label="目标日期" data-testid="goal-date" value={query.date}
        disabled={busy} onChange={event=>{if(event.target.value) select({date:event.target.value});}}/>}
      <label>状态<select aria-label="目标状态" data-testid="goal-state" value={state} disabled={busy}
        onChange={event=>select({state:event.target.value})}>
        <option value="all">全部状态</option><option value="pending">待我处理</option>
        <option value="active">排队和执行中</option><option value="finished">已结束</option>
      </select></label>
      <span className="goal-muted" data-testid="goal-page" aria-live="polite">
        {result?.changingPage?'读取中…':total?(offset+1)+'–'+(offset+rows.length)+' / '+total:'0 条'}
      </span>
      {total>pageSize && <>
        <button className="automation-link" type="button" data-testid="goal-prev" disabled={loading || busy || offset===0}
          onClick={()=>select({offset:offset-pageSize})}>上一页</button>
        <button className="automation-link" type="button" data-testid="goal-next-page" disabled={loading || busy || offset+pageSize>=total}
          onClick={()=>select({offset:offset+pageSize})}>下一页</button>
      </>}
    </div>
    {span && !result.changingPage && <p className="goal-muted" data-testid="goal-range">
      本机时间 {timestamp(span.start)} 至 {timestamp(span.end)}，包含跨时段执行的目标。</p>}
  </>;
}

// Paused runs and a moving date filter can both expire without a task event.
export function observeGoalDeadline(deadline,refresh) {
  if(!Number.isSafeInteger(deadline)) return;
  let handle,done=false,previous=Date.now();
  const zone=new Date(previous).getTimezoneOffset();
  function stop() {
    done=true;
    clearTimeout(handle);
    window.removeEventListener('focus',check);
    window.removeEventListener('pageshow',check);
    document.removeEventListener('visibilitychange',check);
  }
  function check() {
    if(done) return;
    clearTimeout(handle);
    const now=Date.now(),left=deadline-now;
    const changed=now<previous || new Date(now).getTimezoneOffset()!==zone;
    previous=now;
    if(left>0 && !changed) handle=setTimeout(check,Math.min(left,60000));
    else {stop();refresh();}
  }
  window.addEventListener('focus',check);
  window.addEventListener('pageshow',check);
  document.addEventListener('visibilitychange',check);
  check();
  return stop;
}

export default function GoalReports({project,api,goalRevision,onOpenThread}) {
  const [query,setQuery]=useState({state:'all',period:'all',offset:0});
  const [result,setResult]=useState(null);
  const [opened,setOpened]=useState(null);
  const [loading,setLoading]=useState(false);
  const [changing,setChanging]=useState(false);
  const [loadError,setLoadError]=useState('');
  const [actionError,setActionError]=useState('');
  const sequence=useRef(0);
  const pending=useRef(false);
  const mounted=useRef(false);
  const timer=useRef(null);
  const revision=useRef(goalRevision);
  const refresh=useCallback(async()=>{
    if(!project || !api?.goalOverview) return;
    const request=++sequence.current;
    setLoading(true);
    try {
      const data=await api.goalOverview({project,...query,limit:pageSize});
      if(request!==sequence.current) return;
      if(data.offset && data.offset>=data.total) {
        setQuery({...query,offset:Math.floor(Math.max(0,data.total-1)/pageSize)*pageSize});
        return;
      }
      setResult({...data,rows:data.rows.filter(report=>projectTeamKey(report.project)===projectTeamKey(project))});
      setLoadError('');
    } catch(problem) {
      if(request===sequence.current) {
        setLoadError(errorText(problem));
        setResult(current=>current && {...current,changingPage:false});
      }
    } finally {
      if(request===sequence.current) setLoading(false);
    }
  },[project,api,query]);
  useEffect(()=>{
    mounted.current=true;
    refresh();
    return ()=>{mounted.current=false;sequence.current++;clearTimeout(timer.current);timer.current=null;};
  },[refresh]);
  useEffect(()=>{
    if(revision.current===goalRevision) return;
    revision.current=goalRevision;
    if(!timer.current) timer.current=setTimeout(()=>{timer.current=null;refresh();},350);
  },[refresh,goalRevision]);

  const deadline=Math.min(result?.refreshAt ?? Infinity,...(result?.rows || []).map(pausedUntil));
  useEffect(()=>{
    if(!loading && !changing && !loadError) return observeGoalDeadline(deadline,refresh);
  },[deadline,loading,changing,loadError,refresh]);

  function select(change) {
    sequence.current++;
    setOpened(null);
    setResult(value=>value && {...value,changingPage:true,rows:[]});
    setLoading(true);
    setActionError('');
    setQuery(current=>({...current,offset:0,...change}));
  }

  async function change({threadId,runId,version},action,manual) {
    if(pending.current) return;
    pending.current=true;
    setChanging(true);
    setActionError('');
    try {await api.changeGoal({threadId,runId,version,action,...(manual?{manual}:{}),...(action==='retain'?{confirmed:true}:{})});}
    catch(problem) {setActionError(errorText(problem));}
    finally {
      if(mounted.current) await refresh();
      pending.current=false;
      setChanging(false);
    }
  }

  const {total=0,rows=[]}=result || {};
  const filtered=query.period!=='all' || query.state!=='all';
  if(!total && !filtered && !loadError && !actionError) return null;
  return <section className="goal-reports" data-testid="goal-reports" aria-label="持续目标报告" aria-busy={loading || changing}>
    <div className="goal-report-head">
      <h3 title={project}>持续目标 · {projectName(project)}</h3>
      <button className="automation-link" type="button" disabled={loading || changing} data-testid="goal-refresh"
        onClick={()=>{setActionError('');refresh();}}><Icon name="retry" size={14}/>{loading?'刷新中…':'刷新报告'}</button>
    </div>
    <ReportFilters query={query} result={result} busy={changing} loading={loading} select={select}/>
    {(loadError || actionError) && <div className="automation-error" role="alert" data-testid="goal-error">{actionError || loadError}</div>}
    {!loading && !loadError && !rows.length && <p className="goal-muted">所选范围内没有持续目标。</p>}
    {rows.map(report=>{
      const expanded=opened===null?total===1:opened===report.runId;
      return <GoalReport key={report.threadId+'-'+report.runId} report={report} expanded={expanded}
        toggle={()=>setOpened(expanded?'':report.runId)} busy={changing || Boolean(loadError) || !api.changeGoal || pausedUntil(report)<=Date.now()}
        onOpenThread={onOpenThread} onChange={change} saveReport={api.saveGoalReport}/>;
    })}
  </section>;
}
