import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Badge,Button,EmptyState} from './affectui/index.jsx';
import {Icon,projectName,stateName,useProviderName} from './components.jsx';
import {historyTime} from './sidebar-history.mjs';
import {formatDuration} from './run-status-view.mjs';
import {displayAmount} from './goal-money.mjs';
import {projectTeamKey} from '../core/project-team.cjs';
import './board-insights.css';

const limit=20;
const groupNames={project:'项目',type:'任务类型',role:'职位',model:'实际模型'};
const emptyViews={activity:'当前没有在办或待处理的步骤。',inbox:'当前没有符合条件的项目事件。',efficiency:'当前没有已结束的任务轮次。',projects:'当前没有可查看的项目。'};
const eventNames={check:'检查失败',comment:'PR 评论',issue:'Issue'};
const eventStates={pending:'待确认',confirmed:'已确认',dismissed:'已忽略'};
const eventRules={'failed-check':'检查失败','pr-comment':'PR 讨论','review-comment':'代码行评论',issue:'Issue'};
const fields={include:'包含任一关键词',exclude:'排除任一关键词',urgent:'优先提醒关键词'};
const splitWords=text=>text.split(/[,，]/u).map(part=>part.trim()).filter(Boolean);
const percent=new Intl.NumberFormat('zh-CN',{style:'percent',maximumFractionDigits:1});
const errorText=cause=>String(cause?.message || cause || '读取失败，请重试。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');

function useInsightPage(api,view,project,groupBy,offset,revision,filters) {
  const [result,setResult]=useState({data:null,error:'',loading:true});
  const request=useRef(null);
  const signal=view==='efficiency'?0:revision;
  const latest=useRef(signal);
  latest.current=signal;
  useEffect(()=>{
    let live=true,timer=null,reading=false,queued=false,lastRead=0;
    const query={project,offset,limit};
    function schedule(immediate=false) {
      if(!live) return;
      if(reading) {
        queued=true;
        return;
      }
      if(timer!==null && !immediate) return;
      clearTimeout(timer);
      if(immediate) setResult(current=>({...current,loading:true,error:''}));
      timer=setTimeout(async()=>{
        timer=null;
        reading=true;
        lastRead=Date.now();
        const requestRevision=latest.current;
        if(!immediate) setResult(current=>current.data?current:{...current,loading:true,error:''});
        try {
          const data=view==='activity'?await api.teamActivity(query):view==='projects'?await api.teamActivity({...query,view}):
            view==='inbox'?await api.eventInbox({...query,...filters}):
            await api.efficiency({...query,groupBy});
          if(live) setResult(current=>{
            // A list requested before pause/reset can arrive after its
            // acknowledgement. Keep the newer policy until the queued read.
            if(view==='inbox' && data.policy?.version<current.data?.policy?.version) return current;
            return {data,error:'',loading:false,requestRevision};
          });
        } catch(cause) {
          if(live) setResult(current=>({...current,loading:false,error:errorText(cause)}));
        } finally {
          reading=false;
          if(queued) {
            queued=false;
            schedule();
          }
        }
      },immediate?0:Math.max(0,lastRead+800-Date.now()));
    }
    request.current=schedule;
    return ()=>{live=false;clearTimeout(timer);request.current=null;};
  },[api,view,project,groupBy,offset,filters]);
  useEffect(()=>{request.current?.();},[api,view,project,groupBy,offset,signal,filters]);
  function refresh(savedPolicy) {
    if(view==='inbox' && Number.isSafeInteger(savedPolicy?.version)) {
      // Let the next button use the exact version committed by the main
      // process without waiting for a potentially slow page refresh.
      setResult(current=>savedPolicy.version>current.data?.policy?.version?
        {...current,loading:true,data:{...current.data,policy:savedPolicy}}:current);
    }
    request.current?.(true);
  }
  return {...result,refresh};
}

export default function BoardInsights({api,project,navigation,revision,board,back,navigate,onOpen,trial,publicOnly,onVisit,onInboxChange}) {
  const subscriptions=trial || publicOnly;
  const {view,groupBy,offset,filters}=navigation;
  const {data,loading,error,refresh,requestRevision}=useInsightPage(api,view,project,groupBy,offset,revision,filters);
  useLayoutEffect(()=>{
    if(!subscriptions || view!=='inbox' || !project || !onInboxChange) return;
    onInboxChange({key:projectTeamKey(project),revision:data && !loading && !error?requestRevision:-1});
    return ()=>onInboxChange(null);
  },[onInboxChange,subscriptions,view,project,data,loading,error,requestRevision]);
  const [notice,setNotice]=useState(null);
  const [busy,setBusy]=useState('');
  const [policyBusy,setPolicyBusy]=useState('');
  const lock=useRef(false);
  const pages=Math.max(1,Math.ceil((data?.total || 0)/limit));
  const page=offset/limit+1;
  useLayoutEffect(()=>{
    if(!data) return;
    if(page>pages) {
      navigate({offset:(pages-1)*limit});
      return;
    }
    const saved=back.current;
    if(!saved) return;
    back.current=null;
    if(saved.navigation!==navigation) return;
    const panel=board.current;
    const target=Array.from(panel.querySelectorAll('button[data-testid]')).find(button=>button.dataset.testid===saved.focus);
    panel.scrollTop=saved.scrollTop;
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:'nearest'});
  },[back,board,data,navigate,navigation,page,pages]);

  const policy=data?.policy;
  const scoped=subscriptions || Boolean(policy);
  const paused=policy?.publicPull && !policy.enabled;
  const syncBlocked=!project || !data || Boolean(error || policyBusy) || scoped &&
    (!Number.isSafeInteger(policy?.version) || policy.version<0 || policy.scopeChanged || paused);
  const syncLabel=!project || !data || error || scoped && !policy?'同步 GitHub':
    policy?.publicPull?'同步公开 PR':'用本机账号同步';
  async function handleEvent(action,row) {
    if(lock.current || loading) return;
    if(action==='refresh'?syncBlocked:!row?.project || row.state!=='pending') return;
    lock.current=true;
    setBusy(action);
    setNotice(null);
    try {
      if(action==='refresh') {
        const {added,partial}=await api.refreshInbox(scoped?{project,version:policy.version}:{project});
        setNotice({text:'已同步 GitHub，新增 '+added+' 条事件。'+(partial?'本次只读取了部分来源或分页，已保留未核对的待办。':'')});
      } else {
        const task=await api.decideInbox({project:row.project,id:row.id,version:row.version,action,
          ...(action==='confirm' && row.policyVersion!=null?{policyVersion:row.policyVersion}:{})});
        setNotice({text:task?'已创建只读分析任务。':action==='dismiss'?'已忽略此事件。':'已确认此事件。'});
      }
    } catch(cause) {
      setNotice({error:errorText(cause)});
    } finally {
      refresh();
      setBusy('');
      lock.current=false;
    }
  }

  const disabled=loading || Boolean(busy);
  return <section className="board-insights" data-testid={'board-'+view} aria-busy={disabled}>
    <div className="board-insights-toolbar">
      {view==='efficiency' && <label className="task-board-sort">分组
        <select data-testid="board-efficiency-group" value={groupBy} onChange={event=>navigate({groupBy:event.target.value})}>
          {Object.entries(groupNames).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </select>
      </label>}
      {view==='inbox' && <Button size="sm" variant="secondary" data-testid="board-inbox-refresh" disabled={disabled || syncBlocked}
        onClick={()=>handleEvent('refresh')}>{busy==='refresh'?'正在同步…':syncLabel}</Button>}
      {subscriptions && view==='inbox' && <InboxFilters filters={filters} disabled={disabled}
        onChange={filters=>navigate({filters})}/>}
      <Button size="sm" variant="secondary" data-testid="board-insights-refresh" disabled={disabled}
        onClick={()=>{setNotice(null);refresh();}}>刷新列表</Button>
      <div className="board-insights-paging">
        <span data-testid="board-insights-page">{data?'共 '+data.total+(view==='efficiency'?' 组':view==='projects'?' 个项目':' 条')+' · 第 '+page+' / '+pages+' 页':''}</span>
        <Button size="sm" variant="ghost" data-testid="board-insights-prev" disabled={!offset || Boolean(busy)}
          onClick={()=>navigate({offset:offset-limit})}>上一页</Button>
        <Button size="sm" variant="ghost" data-testid="board-insights-next" disabled={page>=pages || Boolean(busy)}
          onClick={()=>navigate({offset:offset+limit})}>下一页</Button>
      </div>
    </div>
    {view==='inbox' && <p className="board-insights-note" data-testid="board-sync-description">
      {!project?'选择一个项目后可同步 GitHub。':!syncBlocked && (policy?.publicPull?
        '按勾选的事件类型匿名读取公开 PR 和同仓库 Issue。':'使用本机 gh 当前账号读取工作台推送记录关联的事件。')}
      同步只更新收件箱。点「确认只读分析」后，项目经理才会新建只读任务。
    </p>}
    {view==='inbox' && project && policy && (policy.scopeChanged || paused) &&
      <p className="board-insights-note" data-testid="board-inbox-sync-scope">
        {policy.scopeChanged?'项目目录已变化，手动同步已暂停。请核对项目和同步来源。':'公开 PR 同步已暂停，请重新预览并确认后再同步。'}
      </p>}
    {subscriptions && view==='inbox' && project && data?.policy && api.eventPolicy &&
      <EventPolicy key={project+'#'+data.policy.version} api={api} project={project} policy={data.policy} publicOnly={publicOnly} refresh={refresh}
        busy={policyBusy} setBusy={setPolicyBusy} clearNotice={()=>setNotice(null)}/>}
    {notice?.text && <p className="board-insights-note" role="status">{notice.text}</p>}
    {(error || notice?.error) && <div className="task-board-error" role="alert" data-testid="board-insights-error">{notice?.error || error}</div>}
    {!data && loading && <p className="task-board-empty" role="status">正在读取…</p>}
    {data && view==='efficiency' && <Efficiency data={data} groupBy={groupBy}/>}
    {data && view==='projects' && <ProjectSummary rows={data.rows} onOpen={onOpen} onVisit={onVisit}/>}
    {data && !data.rows.length && <EmptyState className="task-board-empty" role="status" icon={<Icon name="stack" size={22}/>} title={emptyViews[view]}/>}
    {view==='activity' && data?.rows.map(row=><ActivityStep key={JSON.stringify([row.threadId,row.runId,row.stepId,row.startedAt])} row={row} api={api} onOpen={onOpen}/>)}
    {view==='inbox' && data?.rows.map(row=><InboxEvent key={row.id} row={row} onOpen={onOpen} onDecide={handleEvent} disabled={disabled || Boolean(error)}/>)}
  </section>;
}

function InboxFilters({filters={},disabled,onChange}) {
  const items=[['state','状态',{...eventStates,dismissed:'已忽略或失效'}],['rule','类型',eventRules],['priority','优先级',{high:'优先',normal:'普通'}]];
  return items.map(([name,label,values])=><label key={name} className="task-board-sort">{label}
    <select value={filters[name] || ''} disabled={disabled} data-testid={'board-inbox-filter-'+name}
      onChange={event=>onChange({...filters,[name]:event.target.value})}>
      <option value="">全部</option>
      {Object.entries(values).map(([key,text])=><option key={key} value={key}>{text}</option>)}
    </select>
  </label>);
}

function EventPolicy({api,project,policy,publicOnly,refresh,busy,setBusy,clearNotice}) {
  const [editing,setEditing]=useState(false);
  const [publicMode,setPublicMode]=useState(publicOnly || Boolean(policy.publicPull));
  const [publicURL,setPublicURL]=useState(policy.publicPull?.url || '');
  const [draft,setDraft]=useState(()=>({...policy.filters,interval:publicMode?Math.max(15,policy.filters.interval):policy.filters.interval,...Object.fromEntries(
    Object.keys(fields).map(name=>[name,policy.filters[name].join('，')]))}));
  const [preview,setPreview]=useState(null);
  const [error,setError]=useState('');
  const lock=useRef(false);
  function change(name,value) {
    setDraft({...draft,[name]:value});
    setPreview(null);
    setError('');
  }
  async function apply(operation) {
    if(lock.current) return;
    lock.current=true;
    if(operation!=='preview') clearNotice();
    setBusy(operation);
    setError('');
    try {
      const request={project,operation,version:policy.version};
      if(operation==='preview' && publicMode) request.publicURL=publicURL.trim();
      if(operation==='preview') request.filters={...draft,...Object.fromEntries(
        Object.keys(fields).map(name=>[name,splitWords(draft[name])]))};
      if(operation==='save') Object.assign(request,{confirmed:true,token:preview?.token});
      const result=await api.eventPolicy(request);
      if(operation==='preview') setPreview(result);
      else {
        setEditing(false);
        setPreview(null);
        refresh(result);
      }
    } catch(cause) {
      setPreview(null);
      setError(errorText(cause));
    } finally {
      setBusy('');
      lock.current=false;
    }
  }
  const format=time=>new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  return <section className="board-insight-card board-event-policy" aria-label="GitHub 只读同步" data-testid="board-inbox-policy">
    <div className="board-insight-heading">
      <Badge dot tone={policy.enabled?'success':'neutral'} data-testid="board-policy-state">
        {policy.enabled?'自动同步中':policy.scopeChanged || policy.repositories.length?'自动同步已暂停':'自动同步未启用'}
      </Badge>
      {policy.enabled && <span>每 {policy.filters.interval} 分钟 · {policy.repositories.length} 个仓库</span>}
      {policy.publicPull && <span>公开 PR #{policy.publicPull.url.split('/').at(-1)} · {policy.publicPull.commit.slice(0,10)}</span>}
      {policy.lastAt && <span>上次成功 {format(policy.lastAt)}</span>}
      {policy.nextAt && <span>下次 {format(policy.nextAt)}</span>}
      <div className="board-insight-actions">
        {policy.enabled && <Button size="sm" variant="secondary" data-testid="board-policy-pause"
          disabled={!!busy} onClick={()=>apply('pause')}>暂停</Button>}
        <Button size="sm" variant="secondary" aria-expanded={editing} data-testid={publicOnly?'board-public-subscribe':'board-policy-edit'}
          disabled={!!busy} onClick={()=>{setEditing(!editing);setPreview(null);setError('');}}>
          {editing?'收起设置':publicOnly?(policy.publicPull?'管理公开 PR':'关注公开 PR'):'设置自动同步'}
        </Button>
        {(policy.scopeChanged || !!policy.repositories.length) && <Button size="sm" variant="ghost" data-testid="board-policy-disable"
          disabled={!!busy} onClick={()=>apply('disable')}>关闭并重置</Button>}
      </div>
    </div>
    {policy.message && <p className="board-insight-blocker" role="status">{policy.message}</p>}
    {policy.publicRetryAt>Date.now() && (policy.publicPull || editing && publicMode) &&
      <p className="board-insight-blocker" role="status" data-testid="public-retry-at">
        公开读取额度暂不可用，最早在 {format(policy.publicRetryAt)} 后重新读取。已有待办仍然保留。
      </p>}
    {policy.partial && <p className="board-insights-note">上次仅核对部分来源或分页，未核对的待办已保留。待办上限为 300 条。</p>}
    {editing && <fieldset disabled={!!busy} className="board-policy-fields">
      <legend>只读同步 · {projectName(project)}</legend>
      {!publicOnly && <div className="board-policy-options">
        <label className="task-board-sort">同步来源
          <select value={publicMode?'public':'delivery'} data-testid="board-policy-source" onChange={event=>{
            const active=event.target.value==='public';
            setPublicMode(active);
            change('interval',active?Math.max(15,draft.interval):draft.interval);
          }}>
            <option value="delivery">工作台推送记录</option>
            <option value="public">本项目的公开 PR</option>
          </select>
        </label>
      </div>}
      {publicMode?<><div className="board-policy-words">
        <label>公开 PR 链接
          <input type="text" maxLength={400} data-testid="board-policy-public-url" value={publicURL}
            placeholder="https://github.com/owner/repository/pull/1" onChange={event=>{
              setPublicURL(event.target.value);setPreview(null);setError('');
            }}/>
        </label>
      </div><p className="board-insights-note">仅核对本项目同仓库 PR 和公开 Issue，使用 GitHub 的匿名读取额度。须有相同版本的本机分支。仓库、分支或提交变化后暂停，不自动派活或回复。</p></>:
        <p className="board-insights-note">只读取已有推送记录关联的仓库。使用本机 gh 的当前账号，账号变化时暂停。不会自动回复或创建任务。</p>}
      <div className="board-policy-options">
        {Object.entries(eventRules).map(([rule,label])=><label key={rule}>
          <input type="checkbox" checked={draft.rules.includes(rule)} data-testid={'board-policy-rule-'+rule}
            onChange={event=>change('rules',event.target.checked?[...draft.rules,rule]:draft.rules.filter(value=>value!==rule))}/>
          {label}
        </label>)}
      </div>
      <div className="board-policy-options">
        <label className="task-board-sort">间隔
          <select value={draft.interval} data-testid="board-policy-interval" onChange={event=>change('interval',Number(event.target.value))}>
            {(publicMode?[15,30,60]:[5,15,30,60]).map(value=><option key={value} value={value}>{value} 分钟</option>)}
          </select>
        </label>
        <label className="task-board-sort">提醒
          <select value={draft.notify} data-testid="board-policy-notify" onChange={event=>change('notify',event.target.value)}>
            <option value="all">合并提醒</option><option value="high">仅优先事件</option><option value="off">不提醒</option>
          </select>
        </label>
      </div>
      <div className="board-policy-words">
        {Object.entries(fields).map(([name,label])=><label key={name}>{label}
          <input type="text" data-testid={'board-policy-'+name} value={draft[name]} placeholder="选填，用逗号分隔"
            onChange={event=>change(name,event.target.value)} maxLength={490}/>
        </label>)}
      </div>
      <p className="board-insights-note">按标题和摘要匹配，排除词优先。检查失败默认优先。关键词只过滤自动同步的新事件。
        {publicMode?'公开来源手动同步也只读取勾选的事件类型。关闭后，手动同步将使用本机 gh 账号和工作台推送记录。':'手动同步不受关键词影响。'}</p>
      {preview && <div className="board-policy-result" data-testid="board-policy-result" role="status">
        <strong>{preview.repositories.join('、')}</strong>
        <span>{preview.sources} 个来源 · 本地待确认 {preview.total} 条，符合规则 {preview.matched} 条，其中优先 {preview.high} 条。</span>
        <span>预览未联网。{preview.publicURL?'确认后将仅读取 '+preview.publicURL+' 及所选公开事件。':'确认后将核对账号并开始读取。'}请在两分钟内确认。</span>
      </div>}
      <div className="board-insight-actions">
        <Button size="sm" variant="secondary" data-testid="board-policy-preview" disabled={!!busy || !draft.rules.length || publicOnly && !publicURL.trim()}
          onClick={()=>apply('preview')}>预览范围与过滤</Button>
        {preview && <Button size="sm" variant="primary" data-testid="board-policy-save" disabled={!!busy}
          onClick={()=>apply('save')}>{busy==='save'?'正在核对来源…':'确认并启用只读同步'}</Button>}
      </div>
    </fieldset>}
    {error && <p className="task-board-error" role="alert" data-testid="board-policy-error">{error}</p>}
  </section>;
}

function ProjectSummary({rows,onOpen,onVisit}) {
  if(!rows.length) return null;
  return <>
    <p className="board-insights-note">优先显示待处理项目。待办包括待决策、补证、采纳和待确认事件。首验只统计有明确结论的轮次。</p>
    <div className="board-project-grid">
      {rows.map(row=>{
        const {metrics,blocker}=row;
        return <article className="board-insight-card board-project-card" key={row.id} data-testid={'board-project-'+row.id}>
          <div className="board-insight-heading">
            <h3>{projectName(row.project)}</h3>
            {!!row.high && <Badge tone="danger">优先 {row.high}</Badge>}
            <Badge tone={row.todo?'warning':'neutral'}>待办 {row.todo}</Badge>
          </div>
          <p className="board-insights-note" title={row.project}>{row.project}</p>
          <dl className="board-activity-facts">
            <dt>团队现场</dt><dd>{row.running} 执行中 · {row.roles} 个职位 · {row.queued} 排队 · {row.waiting} 等待</dd>
            <dt>待我处理</dt><dd>{row.attention} 决策 · {row.review} 补证 · {row.adopt} 采纳 · {row.pending} 事件</dd>
            {metrics?<><dt>首验通过</dt><dd>{metrics.passRate==null?'未知':percent.format(metrics.passRate)}
              {' · '+metrics.passed+' 通过 · '+(metrics.known-metrics.passed)+' 失败 · '+metrics.unverified+' 未验证'}</dd>
              <dt>耗时中位数</dt><dd>{metrics.medianMs==null?'未知':formatDuration(metrics.medianMs)}
                {' · 有记录 '+metrics.durationSamples+' / '+metrics.samples+' 轮'}</dd>
              <dt>可确认费用</dt><dd>{metrics.cost==null?'无可确认金额':displayAmount(metrics.cost)+' '+metrics.currency}
                {' · '+metrics.costSamples+' / '+metrics.samples+' 轮 · '+metrics.repairs+' 次返工'}
                {!!metrics.disputed && <span className="board-insight-blocker"> · {metrics.disputed} 轮目标记录待核对，费用未计入</span>}</dd></>:
              <><dt>项目效能</dt><dd>暂无已结束轮次</dd></>}
          </dl>
          {blocker && <p className="board-insight-blocker">{blocker.title}{blocker.reason && ' · '+blocker.reason}</p>}
          <div className="board-insight-actions">
            {blocker && <Button size="sm" variant="primary" data-testid={'board-project-blocker-'+row.id}
              onClick={event=>onOpen(blocker,event.currentTarget)}>定位待办</Button>}
            {!!(row.attention+row.review+row.adopt) && <Button size="sm" variant="secondary" data-testid={'board-project-tasks-'+row.id}
              onClick={()=>onVisit(row.project,'tasks')}>全部待办</Button>}
            <Button size="sm" variant="secondary" data-testid={'board-project-activity-'+row.id}
              onClick={()=>onVisit(row.project,'activity')}>团队现场</Button>
            <Button size="sm" variant="ghost" data-testid={'board-project-inbox-'+row.id}
              onClick={()=>onVisit(row.project,'inbox')}>待确认事件</Button>
            <Button size="sm" variant="ghost" data-testid={'board-project-efficiency-'+row.id}
              onClick={()=>onVisit(row.project,'efficiency')}>效能明细</Button>
          </div>
        </article>;
      })}
    </div>
  </>;
}

function ActivityStep({row,api,onOpen}) {
  const providerName=useProviderName();
  const [expanded,setExpanded]=useState(false);
  const [log,setLog]=useState(null);
  const {project,threadId,runId,stepId}=row;
  const key=runId+'-'+(stepId || 'run');
  useEffect(()=>{
    if(!expanded) return;
    let live=true;
    async function read() {
      try {
        const detail=await api.activityLog({project,threadId,runId,stepId});
        if(live) setLog(detail);
      } catch(cause) {
        if(live) setLog({error:errorText(cause)});
      }
    }
    read();
    return ()=>{live=false;};
  },[api,expanded,project,threadId,runId,stepId]);
  const stamp=historyTime(row.startedAt);
  return <article className="board-insight-card" data-testid={'board-activity-row-'+key}>
    <div className="board-insight-heading">
      <Badge tone={row.blocker?'warning':row.state==='running'?'info':'neutral'} dot>{row.state==='blocked'?'待处理':stateName(row.state)}</Badge>
      <strong>{row.roleName || row.roleId}</strong>
      <span>{row.phase}</span>
      <span className="board-insight-time" title={stamp?.full}>{formatDuration(row.elapsedMs)}</span>
    </div>
    <h3>{row.title}</h3>
    <div className="board-insight-meta">
      <span title={project}>{projectName(project)}</span>
      {row.provider && <span>{providerName(row.provider)}</span>}
      <span>{row.model || '实际模型未知'}</span>
    </div>
    <dl className="board-activity-facts">
      <dt>最近操作</dt><dd>{row.operation || '暂无记录'}</dd>
      <dt>工作区</dt><dd>{row.workspace || '未知'}</dd>
      <dt>已记录文件</dt><dd>{row.fileCount==null?'未知':row.fileCount+' 个'}</dd>
    </dl>
    {row.blocker && <p className="board-insight-blocker">阻塞点 · {row.blocker}</p>}
    <div className="board-insight-actions">
      <Button variant="secondary" size="sm" data-testid={'board-activity-open-'+key} onClick={event=>onOpen(row,event.currentTarget)}>打开原任务</Button>
      <Button variant="ghost" size="sm" aria-expanded={expanded} data-testid={'board-activity-log-'+key}
        onClick={()=>{setLog(null);setExpanded(!expanded);}}>{expanded?'收起日志':'展开日志'}</Button>
    </div>
    {expanded && <div className="board-activity-log" data-testid={'board-activity-detail-'+key}>
      {!log?<span role="status">正在读取日志…</span>:log.error?<span role="alert">{log.error}</span>:<>
        {log.truncated && <span>日志已截断，仅显示末尾内容。</span>}
        <pre>{log.text || '暂无日志。'}</pre>
      </>}
    </div>}
  </article>;
}

function InboxEvent({row,onOpen,onDecide,disabled}) {
  const stamp=historyTime(row.createdAt);
  return <article className="board-insight-card" data-testid={'board-inbox-row-'+row.id}>
    <div className="board-insight-heading">
      <Badge tone={row.state==='pending'?'warning':row.state==='confirmed'?'success':'neutral'} dot>{row.archived?'远端已失效':eventStates[row.state]}</Badge>
      {row.priority==='high' && row.state==='pending' && <Badge tone="danger">优先</Badge>}
      <strong>{eventRules[row.rule] || eventNames[row.kind]}</strong>
      <span>{row.repository}</span>
      {stamp && <time className="board-insight-time" dateTime={stamp.iso} title={stamp.full}>{stamp.short}</time>}
    </div>
    <h3>{row.title}</h3>
    <div className="board-insight-meta">
      <span title={row.project}>{projectName(row.project)}</span>
      <span data-testid={'board-inbox-source-'+row.id}>{row.publicPull?'公开 PR · 匿名读取':'推送记录 · 本机账号'}</span>
      {row.commit && <code title={row.commit}>{row.commit.slice(0,12)}</code>}
    </div>
    {row.excerpt && <p className="board-inbox-excerpt">{row.excerpt}</p>}
    {row.analysisBlocked && <p className="board-insight-blocker" data-testid={'board-inbox-scope-'+row.id}>
      {row.publicPull?'请先在对应项目中重新确认该公开 PR 和事件类型，才能发起分析。':
        '这条事件来自工作台的推送记录。请到对应项目核对同步来源，重新确认使用本机账号后再分析。'}
    </p>}
    <div className="board-insight-actions">
      {row.state==='pending' && <>
        <Button size="sm" variant="primary" data-testid={'board-inbox-confirm-'+row.id} disabled={disabled || !row.project || row.analysisBlocked}
          onClick={()=>onDecide('confirm',row)}>确认只读分析</Button>
        <Button size="sm" variant="ghost" data-testid={'board-inbox-dismiss-'+row.id} disabled={disabled || !row.project}
          onClick={()=>onDecide('dismiss',row)}>忽略</Button>
      </>}
      {row.task?.threadId && row.task.runId && <Button size="sm" variant="secondary" data-testid={'board-inbox-task-'+row.id}
        onClick={event=>onOpen(row.task,event.currentTarget)}>查看分析任务</Button>}
      {row.threadId && row.runId && <Button size="sm" variant="secondary" data-testid={'board-inbox-open-'+row.id}
        onClick={event=>onOpen(row,event.currentTarget)}>打开原任务</Button>}
    </div>
  </article>;
}

function Rate({rate,count,total}) {
  return <>{rate==null?'未知':percent.format(rate)}{count!=null && total!=null && <small>{count} / {total}</small>}</>;
}

function Efficiency({data,groupBy}) {
  return <>
    <p className="board-insights-note"><strong data-testid="board-efficiency-samples">{data.samples} 个已结束的任务轮次</strong>
      {' · 首验通过率仅计入有明确结论的轮次，未验证率按全部轮次计算。'}
      {groupBy==='model' && '按参与模型分组，首验和交付耗时取整轮结果。'}
      {(groupBy==='role' || groupBy==='model') && '同轮在同组只计一次，不同组的样本可能交叉。'}</p>
    {data.rows.length>0 && <div className="board-efficiency-scroll" role="region" aria-label="效能统计" tabIndex={0}>
      <table className="board-efficiency-table">
        <thead><tr>
          <th scope="col">{groupNames[groupBy]}</th><th scope="col">样本数</th><th scope="col">首验通过率</th><th scope="col">未验证率</th>
          <th scope="col">返工次数</th><th scope="col">交付耗时中位数</th><th scope="col">人工介入次数</th><th scope="col">可确认费用</th>
        </tr></thead>
        <tbody>{data.rows.map(row=><tr key={row.id} data-testid={'board-efficiency-row-'+row.id}>
          <th scope="row">{row.label}</th><td>{row.samples}</td>
          <td><Rate rate={row.passRate} count={row.passed} total={row.known}/></td>
          <td><Rate rate={row.unverifiedRate} count={row.unverified} total={row.samples}/></td>
          <td>{row.repairs ?? '未知'}</td><td>{row.medianMs==null?'未知':formatDuration(row.medianMs)}</td>
          <td>{row.interventions ?? '未知'}</td>
          <td>{row.cost==null || !row.currency?'无可确认金额':displayAmount(row.cost)+' '+row.currency}
            <small>可确认样本 {row.costSamples ?? '未知'}</small>
            {!!row.disputed && <small className="board-insight-blocker">{row.disputed} 轮目标记录待核对，费用未计入</small>}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </>;
}
