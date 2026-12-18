import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName,stateName,useProviderName} from './components.jsx';
import {EffortField,ModelField,effortName,matchingCheck,useVisibleCatalogs} from './ModelChoices.jsx';
import {automationStateLabel,filterOverview,overviewProjects,readOverviewFilters,recoveryCategories,recoveryReasons,recoveryStatuses,writeOverviewFilters} from './recovery-view.mjs';
import {automaticReviewLabels,preReviewTestLabels,originalReviewLabels} from '../core/verification-results.cjs';
import './recovery.css';

const clock=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const stamp=value=>Number.isFinite(value)?clock.format(value):'时间未知';
const testedName=(profile,name)=>{
  if(!profile) return '';
  return [name(profile.provider),profile.model || 'CLI 默认',profile.effort?effortName(profile.effort):''].filter(Boolean).join(' · ');
};

export function RecoveryFields({policy,onChange,tools,checks,catalogs,neededAccess}) {
  const providerName=useProviderName();
  const maxRetries=policy?.maxRetries || 0;
  const fallback=policy?.fallback;
  const selected=fallback?.provider || '';
  const available=tools.filter(tool=>tool.available && (!neededAccess.length || !tool.access || neededAccess.some(access=>tool.access.includes(access))));
  const tool=available.find(item=>item.id===selected);
  const entry=catalogs.entries[selected];
  const check=checks?.[selected];
  useVisibleCatalogs(catalogs,maxRetries && tool?[selected]:[]);
  function changeProvider(provider) {
    if(!provider) {onChange({maxRetries});return;}
    const check=checks?.[provider],tool=available.find(item=>item.id===provider);
    const tested=matchingCheck(tool,check);
    onChange({maxRetries,fallback:{provider,model:tested?check.model || '':'',effort:tested?check.effort || '':''}});
  }
  function patchFallback(patch) {onChange({...policy,fallback:{...fallback,...patch}});}
  return <fieldset className="recovery-fields"><legend><Icon name="retry" size={14}/>自动恢复</legend>
    <label className="field">每次运行最多额外重试<select data-testid="automation-recovery-max" value={maxRetries}
      onChange={event=>onChange({...policy,maxRetries:Number(event.target.value)})}>
      <option value="0">关闭</option>{[1,2,3].map(value=><option key={value} value={value}>{value} 次</option>)}
    </select></label>
    {maxRetries>0 && <><label className="field">备用 CLI<select data-testid="automation-recovery-provider" value={selected} onChange={event=>changeProvider(event.target.value)}>
      <option value="">不指定备用 CLI</option>
      {selected && !tool && <option value={selected} disabled>{providerName(selected)} · 当前不可用</option>}
      {available.map(item=><option key={item.id} value={item.id}>{providerName(item.id)}{item.access && neededAccess.some(access=>!item.access.includes(access))?' · 仅适用部分步骤':''}</option>)}
    </select></label>
      {selected && tool && <div className="recovery-models"><ModelField entry={entry} current={fallback.model} onChange={model=>patchFallback({model,effort:''})}
        onRetry={()=>catalogs.load(selected,true)} testId="automation-recovery-model" label="备用模型"/>
        <EffortField entry={entry} model={fallback.model} value={fallback.effort} onChange={effort=>patchFallback({effort})} testId="automation-recovery-effort"/></div>}
      {selected && !tool && <p className="inline-error">已保存的备用 CLI 当前不可用或不支持这个职位的权限。</p>}
      {tool && matchingCheck(tool,check) && check.model===(fallback.model || entry?.defaultModel) && (!fallback.effort || check.effort===fallback.effort) &&
        <small className="recovery-note">该模型上次通过连接实测 · {stamp(check.finishedAt)}</small>}
      <small className="recovery-note">网络错误优先重试原模型。地区、登录、额度或模型错误需要可用的备用模型。</small>
    </>}
  </fieldset>;
}

export function RecoveryPolicyText({policy}) {
  const providerName=useProviderName();
  if(!policy?.maxRetries) return '关闭';
  return '每轮最多 '+policy.maxRetries+' 次 · '+(policy.fallback?testedName(policy.fallback,providerName):'网络错误使用原模型');
}

export function DeliveryRecordStatus({record,canRetry,directory,threadId,runId,api,testId}) {
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  if(!record) return null;
  async function act(action) {
    setPending(true);
    setError('');
    try {await action({threadId,runId});}
    catch(problem) {
      setError(String(problem?.message || problem).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,''));
    } finally {setPending(false);}
  }
  return <p className="delivery-record-status"><span data-testid={testId}>{record.state==='saved'?'交付记录已保存':'交付记录保存失败'} · {record.filename}
    {record.error && <> · {record.error}</>}</span>
    {record.retryError && record.retryError!==record.error &&
      <span className="delivery-record-open-error" role="alert" data-testid={testId+'-retry-error'}> · 重新保存失败 · {record.retryError}</span>}
    {record.state==='saved' && threadId && runId && <> · <button type="button" className="automation-link"
      data-testid={testId+'-open'} onClick={()=>act(api.openAutomationDeliveryRecord)} disabled={pending}>打开交付记录</button></>}
    {canRetry && directory && <span data-testid={testId+'-directory'}> · 请核对重存位置 <bdi>{directory}</bdi></span>}
    {canRetry && threadId && runId && <> · <button type="button" className="automation-link"
      data-testid={testId+'-retry'} onClick={()=>act(api.retryAutomationDeliveryRecord)} disabled={pending}>
      {pending?'正在重新保存…':'重新保存交付'}</button></>}
    {error && <span className="delivery-record-open-error" role="alert" data-testid={testId+'-error'}> · {error}</span>}
  </p>;
}

export function AutomaticReviewStatus({review,onOpenLog,testId}) {
  if(!review) return null;
  return <p data-testid={testId}>{automaticReviewLabels[review.state]}
    {review.recordId && review.state!=='testing' && <> · <button type="button" className="automation-link"
      data-testid={testId+'-log'} onClick={()=>onOpenLog(review.recordId)}>查看测试日志</button></>}
  </p>;
}

export function PreReviewTestStatus({test,onOpenLog,testId,logOnly=false}) {
  if(!test || (logOnly && !test.hasLog)) return null;
  const log=test.hasLog && <button type="button" className="automation-link"
    data-testid={testId+'-log'} onClick={()=>onOpenLog(test.recordId)}>查看测试日志</button>;
  if(logOnly) return <p data-testid={testId}>{log}</p>;
  return <p data-testid={testId} className={test.scriptId?'overview-error':undefined}>{preReviewTestLabels[test.state]}
    {test.scriptId && <>（{test.scriptId}）</>}{test.reason && <> · {test.reason}</>}
    {log && <> · {log}</>}
  </p>;
}

export function OriginalReviewStatus({review,testId,onOpen}) {
  const label=review?.stepId?undefined:originalReviewLabels[review?.state];
  const canOpen=review?.target && onOpen;
  if(!label && !canOpen) return null;
  return <p data-testid={testId} className="original-review-status">
    {label && <span>{label}</span>}
    {canOpen && <button type="button" className="automation-link" data-testid={testId+'-open'}
      onClick={()=>onOpen(review.target)}>查看原审查记录</button>}
  </p>;
}

export function RecoveryLog({recovery,policy,steps=[],testId}) {
  const providerName=useProviderName();
  const events=recovery?.events || [];
  const used=recovery?.used ?? events.length;
  const max=recovery?.maxRetries || policy?.maxRetries;
  if(!used && !events.length && !max && !recovery?.lastStop) return null;
  const hasQuota=recovery?.scope==='project-quota' || events.some(event=>event.kind==='project-quota');
  const hasReview=recovery?.scope==='project-review' || events.some(event=>event.kind==='project-review');
  const title=hasQuota && hasReview?'项目自动接续与备用审查':hasReview?'备用审查':hasQuota?'Antigravity 额度不足 · Codex 自动接续':'自动恢复';
  return <details className="automation-recovery-log" data-testid={testId}><summary><Icon name="retry" size={12}/>
    {title} {used}{max?' / '+max:''} 次</summary>
    {recovery?.lastStop?.detail && !events.some(event=>event.stepId===recovery.lastStop.stepId && event.detail===recovery.lastStop.detail) && <p>{recovery.lastStop.detail}</p>}
    {recovery?.manualContinuationAt && <p>随后已手动继续 · {stamp(recovery.manualContinuationAt)}</p>}
    {!events.length?(!recovery?.lastStop?.detail && <p>本轮没有自动重试记录。</p>):<ol>{events.map((event,index)=>{
      const before=steps.find(step=>step.id===event.stepId)?.attemptHistory?.find(attempt=>attempt.attempt===event.attempt-1);
      const original=testedName(event.from,providerName),target=testedName(event.to,providerName),actual=testedName(event.effective,providerName);
      return <li key={[event.at,event.stepId,index].join('-')}><div><strong>{event.roleName || '原职位'} · {recoveryStatuses[event.status] || event.status}</strong>
        <time title={new Date(event.at).toLocaleString('zh-CN',{hour12:false})}>{stamp(event.at)}</time></div>
        <p>{recoveryReasons[event.reason] || event.reason || '步骤执行失败'}{before?.error && event.reason!=='reply-timeout'?' · '+before.error:''}</p>
        {event.detail && <p>{event.detail}</p>}
        {(original || target) && <p className="recovery-transition">{original && <span>原尝试 <b>{original}</b></span>}{target && <span>重试 <b>{target}</b></span>}</p>}
        {actual && actual!==target && <p>CLI 实际使用 {actual}</p>}
      </li>;
    })}</ol>}
  </details>;
}

function useOverviewClock(range) {
  const [now,setNow]=useState(Date.now);
  useEffect(()=>{
    const refresh=()=>setNow(Date.now());
    const today=new Date(now);
    const midnight=new Date(today.getFullYear(),today.getMonth(),today.getDate()+1).getTime();
    const untilMidnight=Math.max(20,midnight-Date.now()+20);
    const timer=setTimeout(refresh,range==='day'?Math.min(60_000,untilMidnight):untilMidnight);
    window.addEventListener('focus',refresh);
    return ()=>{clearTimeout(timer);window.removeEventListener('focus',refresh);};
  },[now,range]);
  return now;
}

const pageSize=60;
const noEntries=[];

export function OverviewBack({onClick,reveal=false}) {
  const button=useRef(null);
  useEffect(()=>{
    if(document.activeElement===document.body) button.current?.focus({preventScroll:!reveal});
  },[reveal]);
  return <button ref={button} type="button" className="subtle overview-back" data-testid="return-automation-overview" onClick={onClick}>
    <Icon name="back" size={14}/>返回运行总览
  </button>;
}

export function AutomationOverview({report,rules=noEntries,api,onOpenTask,onOpenRule,attentionOnly=false,restore}) {
  const paged=Boolean(report?.truncated);
  const [query,setQuery]=useState(()=>{
    if(!restore) return {...readOverviewFilters(attentionOnly),offset:0,limit:pageSize};
    const offset=paged && restore.localIndex!==null?Math.floor(restore.localIndex/pageSize)*pageSize:restore.query.offset;
    return {...restore.query,offset};
  });
  const [limit,setLimit]=useState(()=>{
    if(!restore) return 40;
    return !paged && restore.localIndex===null?restore.query.offset+pageSize:restore.limit;
  });
  const [reply,setReply]=useState(null),[retry,setRetry]=useState(0);
  const [savingSummary,setSavingSummary]=useState(false),[summaryStatus,setSummaryStatus]=useState(null);
  const section=useRef(null);
  const returnFocus=useRef(restore?.focus);
  const {range,project,category,offset}=query;
  const now=useOverviewClock(range);
  const key=JSON.stringify(query),revision=report?.revision;
  const entries=report?.entries || noEntries;
  const allRecent=range==='week' && !project && category==='all';
  function applyFilters(filters,remember) {
    const next={...query,...filters,offset:0};
    if(remember) writeOverviewFilters(next);
    setQuery(next);
    setLimit(40);
  }
  function filter(field,value) {applyFilters({[field]:value},query[field]!==value);}
  function page(value) {setQuery(old=>({...old,offset:value}));}
  function overviewPosition(index,focusId,taskId) {
    return {query,limit,attentionOnly,localIndex:paged?null:index,focus:{focusId,taskId}};
  }
  async function saveSummary() {
    setSavingSummary(true);
    setSummaryStatus(null);
    try {
      const saved=await api.saveAutomationOverviewSummary({range,project,category});
      setSummaryStatus({text:saved?'运行摘要已保存。':'已取消保存运行摘要。'});
    } catch(problem) {
      setSummaryStatus({error:true,text:String(problem?.message || problem).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'')});
    } finally {setSavingSummary(false);}
  }
  useEffect(()=>{
    if(!paged) return;
    let current=true;
    const timer=setTimeout(async()=>{
      try {
        const data=await api.automationOverview(query);
        if(!current) return;
        if(query.offset && data.total<=query.offset) {
          const last=Math.max(0,Math.floor((data.total-1)/pageSize)*pageSize);
          setQuery(old=>old===query?{...old,offset:last}:old);
        } else setReply({key,range,data});
      } catch(problem) {
        if(current) setReply({key,error:String(problem?.message || problem).replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'')});
      }
    },35);
    return ()=>{current=false;clearTimeout(timer);};
  },[api,paged,revision,key,query,range,now,retry]);
  const local=useMemo(()=>paged?null:filterOverview(entries,{range,project,category:category==='all'?'':category}),[entries,paged,range,project,category,now]);
  const result=paged && reply?.key===key?reply:null;
  const data=result?.data;
  const loading=paged && !result;
  const counts=paged?(data?{...data.counts,all:Object.values(data.counts).reduce((sum,n)=>sum+n,0)}:{}):local.counts;
  const visible=paged?(data?.entries || noEntries):local.visible;
  const recordProjects=paged?(reply?.range===range?reply.data.projects:noEntries):local.projects;
  const projects=useMemo(()=>overviewProjects([...rules,...recordProjects.map(project=>({project}))],project),[rules,recordProjects,project]);
  useEffect(()=>{
    if(!returnFocus.current) return;
    const tab=document.getElementById('automation-overview-tab');
    const active=document.activeElement;
    if(active!==document.body && active!==tab) {
      returnFocus.current=null;
      return;
    }
    if(loading) {
      tab?.focus({preventScroll:true});
      return;
    }
    const {focusId,taskId}=returnFocus.current;
    const button=id=>section.current?.querySelector('[data-testid="'+CSS.escape(id)+'"]:enabled');
    const target=button(focusId) || button(taskId);
    returnFocus.current=null;
    if(target) {
      target.focus({preventScroll:true});
      target.scrollIntoView({block:'nearest'});
    } else tab?.focus({preventScroll:true});
  },[loading]);
  return <section ref={section} className="automation-overview" aria-label="自动化运行总览" data-testid="automation-overview">
    <div className="overview-filters">
      <label className="field">时间范围<select value={range} data-testid="automation-overview-range" onChange={e=>filter('range',e.target.value)}><option value="today">今天</option><option value="day">最近 24 小时</option><option value="week">最近 7 天</option></select></label>
      <label className="field">项目<select value={project} data-testid="automation-overview-project" onChange={e=>filter('project',e.target.value)}><option value="">全部项目</option>{projects.map(path=><option key={path} value={path}>{path}</option>)}</select></label>
    </div>
    <div className="overview-categories" role="group" aria-label="按处理状态筛选">{['all','attention','running','recovered','delivered','skipped'].map(key=>
      <button type="button" key={key} data-testid={'automation-overview-'+key} aria-pressed={category===key} onClick={()=>filter('category',key)}>
        {key!=='all' && <i className={'overview-dot '+key} aria-hidden="true"/>}{key==='all'?'全部':recoveryCategories[key]}<span>{counts[key] ?? '…'}</span></button>
    )}</div>
    <div className="overview-actions">
      <button type="button" className="subtle" data-testid="automation-overview-save-summary" onClick={saveSummary} disabled={savingSummary}>
        {savingSummary?'正在保存…':'保存运行摘要'}
      </button>
      {summaryStatus && <span className={summaryStatus.error?'inline-error':undefined} role={summaryStatus.error?'alert':'status'}
        data-testid="automation-overview-summary-status">{summaryStatus.text}</span>}
    </div>
    {result?.error?<div className="overview-empty" role="alert"><p>{result.error}</p><button type="button" className="subtle" onClick={()=>{setReply(null);setRetry(n=>n+1);}}>重新读取</button></div>:
      loading?<p className="overview-empty" role="status">正在读取运行记录…</p>:
      !visible.length?<div className="overview-empty">
        <p role="status">{category!=='all'?'当前范围内没有「'+recoveryCategories[category]+'」的运行。':'当前范围内没有运行记录。'}</p>
        {entries.length>0 && !allRecent && <button type="button" className="subtle" data-testid="automation-overview-all-recent"
          onClick={()=>applyFilters({range:'week',project:'',category:'all'},true)}>查看最近 7 天的全部运行</button>}
      </div>:
      <ul className="overview-list">{(paged?visible:visible.slice(0,limit)).map((item,index)=>{
        const id=item.runId || item.key;
        const active=item.category==='running';
        const label=active?item.progress || automationStateLabel(item):
          item.category==='skipped'?stateName(item.state):recoveryCategories[item.category] || stateName(item.state);
        const canOpenRule=item.ruleAvailable!==false && Boolean(item.ruleId);
        const taskId='automation-entry-task-'+id, reviewId='overview-auto-review-'+item.runId;
        const ruleId='automation-entry-rule-'+id;
        const testId='overview-pre-review-test-'+item.runId;
        const originalReviewId='overview-original-review-'+id;
        const testAttention=item.preReviewTest && item.preReviewTest.recordId===item.deliveryAttentionRecordId;
        const openTask=(verificationId,focusId)=>onOpenTask(item.threadId,item.runId,verificationId,overviewPosition(index,focusId,taskId));
        return <li key={item.key || id} data-testid={'automation-entry-'+id}>
          <div className="overview-main"><div className="overview-entry-head"><strong>{item.ruleName || '原自动化'}</strong><span className={'overview-state '+item.category} data-testid={'overview-state-'+id}><i className={'overview-dot '+item.category}/>{label}</span></div>
            <div className="overview-meta"><span title={item.project}><Icon name="folder" size={12}/>{item.project?projectName(item.project):'项目未记录'}</span>
              <time title={new Date(item.at).toLocaleString('zh-CN',{hour12:false})}>{stamp(item.at)}</time><span>{item.trigger==='schedule'?'定时':'手动'}</span>
              {!active && item.roleName && <span>{item.roleName}</span>}</div>
            {item.canRetryDelivery && <p>任务已完成</p>}
            {item.error && <p className="overview-error">{item.error}</p>}
            {item.deliveryAttention && item.deliveryAttention!==item.error && !testAttention && <p className="overview-error">{item.deliveryAttention}</p>}
            {item.deliveryPreview && <p className="automation-delivery-preview" data-testid={'overview-delivery-preview-'+id}>{item.deliveryPreview}</p>}
            <AutomaticReviewStatus review={item.autoReview} testId={reviewId}
              onOpenLog={recordId=>openTask(recordId,reviewId+'-log')}/>
            <OriginalReviewStatus review={item.originalReview} testId={originalReviewId}
              onOpen={item.threadId && item.runId?target=>onOpenTask(item.threadId,item.runId,undefined,
                overviewPosition(index,originalReviewId+'-open',taskId),target):undefined}/>
            <PreReviewTestStatus test={item.preReviewTest} testId={testId}
              logOnly={Boolean(active && item.progress && item.preReviewTest?.state==='running')}
              onOpenLog={recordId=>openTask(recordId,testId+'-log')}/>
            <DeliveryRecordStatus record={item.deliveryRecord} canRetry={item.canRetryDelivery} directory={item.retryDirectory} threadId={item.threadId} runId={item.runId}
              api={api} testId={'overview-delivery-record-'+item.runId}/>
            {(item.recovery?.used>0 || item.recovery?.events?.length>0 || item.recovery?.lastStop) && <RecoveryLog recovery={item.recovery} testId={'overview-recovery-'+id}/>}
          </div>
          <div className="overview-links">
            {item.threadId && item.runId && <button type="button" className="automation-link" data-testid={taskId} onClick={()=>openTask(undefined,taskId)}>打开任务<Icon name="open" size={12}/></button>}
            <button type="button" className="automation-link" data-testid={ruleId} disabled={!canOpenRule} onClick={()=>onOpenRule(item.ruleId,overviewPosition(index,ruleId,taskId))}>{canOpenRule?'查看规则':'规则已删除'}</button>
          </div>
        </li>;
      })}</ul>}
    {!paged && visible.length>limit && <button type="button" className="subtle overview-more" data-testid="automation-overview-more" onClick={()=>setLimit(old=>old+40)}>再显示 {Math.min(40,visible.length-limit)} 条 · 共 {visible.length} 条</button>}
    {paged && data && (offset>0 || data.total>pageSize) && <nav className="overview-pages" aria-label="运行记录分页">
      <button type="button" className="subtle" data-testid="automation-overview-prev" disabled={!offset} onClick={()=>page(Math.max(0,offset-pageSize))}>上一页</button>
      <span data-testid="automation-overview-page">{offset+1}–{offset+visible.length} / {data.total}</span>
      <button type="button" className="subtle" data-testid="automation-overview-more" disabled={offset+visible.length>=data.total} onClick={()=>page(offset+pageSize)}>下一页</button>
    </nav>}
  </section>;
}
