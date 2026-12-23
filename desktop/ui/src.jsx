import React, {Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {Icon, Mark, ProviderDirectoryContext, isActive, projectName, stateName} from './components.jsx';
import {Button} from './affectui/index.jsx';
import {filterProjectGroups, historyTime, pageHistory, visibleHistory} from './sidebar-history.mjs';
import {boardProjectOptions,projectGroups} from './project-groups.mjs';
import {WorkspaceHistory} from './workspace-history.mjs';
import {formatIpcError} from './errors.mjs';
import TeamStrip from './studio/TeamStrip.jsx';
import './trial-entry.css';
import {useAccountQuotas} from './AccountQuota.jsx';
import ToolMeters from './studio/ToolMeters.jsx';
import Wave from './studio/Wave.jsx';
import {matchesStatus,statusGroups,threadStatus} from './studio/studio-view.mjs';
import EventReminder from './EventReminder.jsx';
import {
  BOARD_PROJECT_STORAGE_KEY,
  BOARD_RECENT_PROJECT_STORAGE_KEY,
  BOARD_RECENT_SORT_STORAGE_KEY,
  BOARD_STATUS_STORAGE_KEY,
  FREE_DRAFTS_STORAGE_KEY,
  FREE_LAST_CHAT_STORAGE_KEY,
  FREE_LAST_PROJECT_STORAGE_KEY,
  NAV_EXPANDED_STORAGE_KEY,
  TEAM_DRAFTS_STORAGE_KEY,
  WORKBENCH_MODE_STORAGE_KEY,
  normalizeBoardRecentSort,
  normalizeBoardStatus,
  normalizeStoredBoardProject,
  readDraftMap,
  resolveBoardProject,
  storageRead,
  storageWrite,
  writeDraftMap,
} from './preferences.mjs';
import {projectTeamKey,projectRolesFor} from '../core/project-team.cjs';
import Composer, {hasDevelopThenReviewLine, isReviewRole} from './Composer.jsx';
import {Inspector, StarterActions, Transcript} from './Conversation.jsx';
import RunStatusBar from './RunStatusBar.jsx';
import {draftContext, roleProfile, useModelCatalogs} from './ModelChoices.jsx';
import {newParallelDraft} from './parallel-draft.mjs';
import {emptySearch} from './history-search-defaults.mjs';
import PluginDialog from './PluginDialog.jsx';
import {HistoryHitContext,Origin,hasHistoryOrigin} from './HistoryOrigin.jsx';
import ErrorBoundary from './ErrorBoundary.jsx';
import CliOnboardingCard from './CliOnboardingCard.jsx';
import {createDraftStore,createRecordDraftStore} from './draft-store.mjs';
import {resolveReviewRepairTarget} from '../core/review-repair-draft.cjs';
import {resolveAntigravityWriteConflictFallback} from '../core/provider-errors.cjs';
import {quickDraftRestriction} from '../core/reuse-quick-dispatch.cjs';
import './affectui/affectui.css';
import './workspace.css';
import './checklist-receipt.css';

function lazyWithPreload(loader) {
  let resolved=null, promise=null;
  const load=()=>{
    if(!promise) promise=loader().then(mod=>{resolved=mod.default;return mod;});
    return promise;
  };
  const Lazy=lazy(load);
  function Preloaded(props) {
    return resolved?React.createElement(resolved,props):React.createElement(Lazy,props);
  }
  Preloaded.preload=load;
  return Preloaded;
}

const RunExperience=lazy(()=>import('./RunExperience.jsx'));
const FreeChat=lazy(()=>import('./FreeChat.jsx'));
const FreeSidebar=lazy(()=>import('./FreeSidebar.jsx'));
const SettingsCenter=lazyWithPreload(()=>import('./SettingsCenter.jsx'));
const ProjectPanel=lazyWithPreload(()=>import('./ProjectPanel.jsx').then(m=>({default:m.ProjectPanel})));
const EnvironmentPanel=lazy(()=>import('./EnvironmentPanel.jsx'));
const ProjectModelsDialog=lazy(()=>import('./ProjectModelsDialog.jsx'));
const DeviceControl=lazy(()=>import('./DeviceControl.jsx'));
const ProjectTeam=lazy(()=>import('./ProjectTeam.jsx'));
const ProjectExperience=lazy(()=>import('./ProjectExperience.jsx'));
const Roles=lazyWithPreload(()=>import('./Settings.jsx').then(m=>({default:m.Roles})));
const Tools=lazyWithPreload(()=>import('./Settings.jsx').then(m=>({default:m.Tools})));
const RetryModelDialog=lazy(()=>import('./RetryModelDialog.jsx'));
const RoundQuestionDialog=lazy(()=>import('./RunContext.jsx').then(m=>({default:m.RoundQuestionDialog})));
const ParallelStart=lazy(()=>import('./ParallelStart.jsx'));
const Automations=lazyWithPreload(()=>import('./Automations.jsx'));
const OverviewBack=lazyWithPreload(()=>import('./AutomationRecovery.jsx').then(m=>({default:m.OverviewBack})));
const Plugins=lazyWithPreload(()=>import('./Plugins.jsx'));
const Workflows=lazyWithPreload(()=>import('./Workflows.jsx'));
const WorkflowCapture=lazy(()=>import('./Workflows.jsx').then(m=>({default:m.WorkflowCapture})));
const HistorySearch=lazyWithPreload(()=>import('./HistorySearch.jsx'));
const TaskBoard=lazyWithPreload(()=>import('./TaskBoard.jsx'));

const empty={project:'',selectedProjects:[],removedProjects:[],pinnedProjects:[],roles:[],tools:[],threads:[],connectionChecks:{},compatibility:{},plugins:[],packs:[],workflows:[],automations:{rules:[]},launchNotice:null};
const emptyDraft={text:'',overrides:{},focus:'',acceptance:null,developThenReview:false,quickDevelopReview:false,skillIds:[],explicitAccess:'auto'};
const freeDraftStore=createDraftStore(FREE_DRAFTS_STORAGE_KEY);
const teamDraftStore=createRecordDraftStore(TEAM_DRAFTS_STORAGE_KEY,emptyDraft);
const pagePreloaders={
  roles:()=>Roles.preload(),
  tools:()=>Tools.preload(),
  automations:()=>Promise.all([Automations.preload(),OverviewBack.preload()]),
  workflows:()=>Workflows.preload(),
  plugins:()=>Plugins.preload(),
  board:()=>TaskBoard.preload(),
  search:()=>HistorySearch.preload(),
  settings:()=>SettingsCenter.preload(),
  project:()=>ProjectPanel.preload(),
};
function preloadPage(id) {
  const loader=pagePreloaders[id];
  if(loader) void loader().catch(()=>{});
}

function canKeepQuickDevelopReview(text,context,roles,tools,overrides,hasPluginCommands,continuesNamedDraft) {
  if(hasPluginCommands) return false;
  if(!context.ids.has('developer') || context.ids.size!==2) return false;
  const devRole=roles.find(role=>role.id==='developer' && role.access==='write');
  const revRoles=roles.filter(role=>isReviewRole(role) && context.ids.has(role.id));
  if(!devRole || revRoles.length!==1) return false;
  const available=role=>Boolean(role && tools.some(tool=>tool.id===roleProfile(role,overrides).provider && tool.available));
  if(!available(devRole) || !available(revRoles[0])) return false;
  return !quickDraftRestriction(text,roles,continuesNamedDraft);
}
const newDraftKey=project=>'new:'+String(project || '').toLowerCase();
const ownership={
  active:['本机已接管','交还前请在本机完成工作并核对变更。'],
  related:['关联目录已接管','交还前不能移除关联项目或更换基线。'],
  outbound:['来源已冻结','本机只读。核对交还包或拒收回执后才能恢复执行。'],
  returned:['已交还','本机只读。需要再次接管时，请由来源电脑发起新交接。'],
  installing:['接管待完成','本机只读。请使用原交接包核对文件并完成接管。'],
  restoring:['交还待恢复','本机只读。请核对原交还包和文件，确认恢复执行权。'],
  stopping:['等待停止','本机只读。请在交接面板核对工具进程和工作区。'],
  review:['交接待核对','本机只读。请保留两端文件，核对项目目录和交接记录。'],
};
const api=window.agentDeck;
const connectionApi={listModels:provider=>api.connectionModels(provider)};
const nav=[['chat','messages','任务对话'],['board','board','任务看板'],['search','search','搜索历史'],['roles','roles','职位管理'],['workflows','route','流程'],['automations','clock','自动化'],['plugins','stack','插件'],['tools','plug','工具连接']];

function briefError(err) {
  return formatIpcError(err,'操作未完成');
}

function HistoryThread({thread,run,at,groupKey,chosen,rowRef,onOpen,onArchive,onDelete,archived=false}) {
  const title=thread.title || run?.source.name || '任务对话';
  const time=run && historyTime(at);
  const warning=run && ['failed','interrupted','cancelled'].includes(run.state);
  const status=threadStatus(thread);
  const busy=isActive(status);
  const label=status==='rejected'?'验收失败':status==='unverified'?'验收待核实':thread.latestProblem || stateName(status);
  const updated=!run && historyTime(thread.updatedAt);
  const detail=run
    ? [title,'自动化',time?.full || '时间未知',stateName(run.state),(thread.runCount ?? thread.runs?.length)>1?'含后续对话':'',status && status!==run.state?'最新：'+label:''].filter(Boolean).join(' · ')
    : [title,label,updated?.full].filter(Boolean).join(' · ');
  return <div className={'team-side-item'+(chosen?' active':'')+(archived?' is-archived':'')}>
    <button type="button" ref={rowRef} title={detail}
      aria-label={detail} aria-current={chosen?'page':undefined} className={'history-item'+(chosen?' active':'')}
      data-testid={'thread-'+thread.id} onClick={()=>onOpen(thread.id,groupKey)}>
      <span className={'history-dot'+(busy?' active':'')} aria-hidden="true"/>
      <span className="history-item-copy"><span className="history-item-title">{title}</span>
        {!run && <span className={'history-run-meta state-'+status}>
          <span>{archived && thread.project?projectName(thread.project):label}</span>
          {updated && <time dateTime={updated.iso}>{updated.short}</time>}
        </span>}
        {run && <span className="history-run-meta">
          <Icon name="clock" size={11}/>
          {time?<time dateTime={time.iso} data-testid={'history-time-'+thread.id}>{time.short}</time>:<span>时间未知</span>}
          {warning && <span className={'history-run-state state-'+run.state} data-testid={'history-state-'+thread.id}>{stateName(run.state)}</span>}
          {status && status!==run.state && <span>最新 · {label}</span>}
        </span>}
      </span>
    </button>
    {(onArchive || onDelete) && <div className="team-side-actions">
      {onArchive && <button type="button" className="icon-btn"
        title={archived?'取消归档':busy?'进行中的对话不能归档':'归档对话'}
        aria-label={(archived?'取消归档 ':'归档 ')+title}
        data-testid={(archived?'thread-restore-':'thread-archive-')+thread.id}
        disabled={!archived && busy}
        onClick={e=>{e.stopPropagation();onArchive(thread,!archived);}}>
        <Icon name={archived?'restore':'archive'} size={13}/>
      </button>}
      {onDelete && <button type="button" className="icon-btn"
        title={busy?'进行中的对话不能删除':'彻底删除'}
        aria-label={'彻底删除 '+title}
        data-testid={'thread-delete-'+thread.id}
        disabled={busy}
        onClick={e=>{e.stopPropagation();onDelete(thread);}}>
        <Icon name="trash" size={13}/>
      </button>}
    </div>}
  </div>;
}

// Automatic runs format start time against today's local calendar. Keep
// those rows live across midnight and timezone changes.
const PlainHistoryThread=React.memo(HistoryThread);

const Sidebar=React.memo(function Sidebar({page,relayStates,threads,archivedThreads=[],selected,project,activeProject,selectedProjects,removedProjects,pinnedProjects,groups:providedGroups,online,onPage,onPreloadPage,onNewProject,onAddProject,onThread,onArchiveThread,onDeleteThread,onTools,onSettings,onSwitchProject,onPinProject,onViewProjectTasks,onViewProjectModels,onRemoveProject,focusArchivedRequest=0,actionButtonsRef,open,onClose,freeView,children}) {
  const [query,setQuery]=useState('');
  const [searchDraft,setSearchDraft]=useState(null);
  const searchComposing=useRef(false);
  const [searching,setSearching]=useState(false);
  const [status,setStatus]=useState('');
  useEffect(()=>{
    if(focusArchivedRequest>0) setStatus('archived');
  },[focusArchivedRequest]);
  const [expandedNav,setExpandedNav]=useState(()=>storageRead(NAV_EXPANDED_STORAGE_KEY)!=='off');
  const [folded,setFolded]=useState(new Set());
  const [expandedHistory,setExpandedHistory]=useState(new Set());
  const [paging,setPaging]=useState({filter:'',counts:{}});
  const [projectMenu,setProjectMenu]=useState(null);
  const localActionButtons=useRef(new Map());
  const actionButtons=actionButtonsRef || localActionButtons;
  const projectMenuRef=useRef(null);
  const menuFocusTarget=useRef(null);
  const pendingPinFocus=useRef(null);
  const groups=useMemo(()=>providedGroups || projectGroups(threads,activeProject,selectedProjects,removedProjects,pinnedProjects),[providedGroups,threads,activeProject,selectedProjects,removedProjects,pinnedProjects]);
  const selectedGroup=groups.find(group=>group.threads.some(t=>t.id===selected))?.key;
  const selectedRow=useRef(null);
  const searchToggle=useRef(null);
  const searchInput=useRef(null);
  useEffect(()=>{
    function focusSearch(e) {
      if(e.key!=='/' || e.ctrlKey || e.metaKey || e.altKey || e.isComposing || e.defaultPrevented ||
        e.target.isContentEditable || e.target.closest?.('input,textarea,select,dialog') ||
        !searchToggle.current?.checkVisibility({visibilityProperty:true})) return;
      e.preventDefault();
      if(searchInput.current) searchInput.current.focus();
      else setSearching(true);
    }
    window.addEventListener('keydown',focusSearch);
    return ()=>window.removeEventListener('keydown',focusSearch);
  },[]);
  const filter=query.trim().toLowerCase();
  const attentionCount=useMemo(()=>groups.reduce((total,group)=>
    total+group.threads.filter(item=>matchesStatus(item,'attention')).length,0),[groups]);
  const matches=useMemo(()=>status==='archived'?[]:statusGroups(filterProjectGroups(groups,filter,stateName),status),[groups,filter,status]);
  const visibleArchived=useMemo(()=>{
    if(status!=='archived') return [];
    const sorted=[...archivedThreads].sort((a,b)=>(b.archivedAt||b.updatedAt||0)-(a.archivedAt||a.updatedAt||0));
    if(!filter) return sorted;
    return sorted.filter(t=>(t.title||'').toLowerCase().includes(filter) || (t.project||'').toLowerCase().includes(filter) || (t.project?projectName(t.project):'').toLowerCase().includes(filter));
  },[archivedThreads,status,filter]);
  const pagingKey=status+'|'+filter;
  useEffect(()=>{
    setFolded(old=>{
      if(!old.has(selectedGroup)) return old;
      const next=new Set(old);
      next.delete(selectedGroup);
      return next;
    });
    const id=requestAnimationFrame(()=>selectedRow.current?.scrollIntoView({block:'nearest'}));
    return ()=>cancelAnimationFrame(id);
  },[selected,selectedGroup]);
  useEffect(()=>{
    if(!projectMenu) return;
    const menu=projectMenuRef.current;
    if(!menu) return;
    const items=Array.from(menu.querySelectorAll('[role="menuitem"]:not(:disabled)'));
    const target=menuFocusTarget.current==='last'?items.at(-1):items[0];
    menuFocusTarget.current=null;
    target?.focus({preventScroll:true});
  },[projectMenu]);
  useLayoutEffect(()=>{
    const pending=pendingPinFocus.current;
    if(!pending) return;
    const target=groups.find(item=>item.key===pending.key);
    if(!target || target.pinned===pending.fromPinned) return;
    pendingPinFocus.current=null;
    const button=actionButtons.current.get(pending.key);
    const active=document.activeElement;
    if(button && (!active || active===document.body || active===document.documentElement || active===button)) {
      button.focus({preventScroll:true});
    }
  },[groups]);
  function toggle(setter,key) {
    setter(old=>{
      const next=new Set(old);
      if(next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  const closeSearch=useCallback(()=>{
    searchComposing.current=false;
    setSearchDraft(null);
    setQuery('');
    setSearching(false);
    searchToggle.current?.focus();
  },[]);
  const openThread=useCallback((id,key)=>{
    if(searching) closeSearch();
    setFolded(old=>{
      if(!old.has(key)) return old;
      const next=new Set(old);
      next.delete(key);
      return next;
    });
    onThread(id);
  },[onThread,searching,closeSearch]);
  function changeSearchQuery(e) {
    const value=e.currentTarget.value;
    if(searchComposing.current)setSearchDraft(value);
    else setQuery(value);
  }
  function finishSearchComposition(e) {
    if(!searchComposing.current)return;
    searchComposing.current=false;
    if(e.data)setQuery(e.currentTarget.value);
    setSearchDraft(null);
  }
  function searchKeyDown(e) {
    if(e.key!=='Escape' || searchComposing.current || e.nativeEvent.isComposing || e.keyCode===229)return;
    e.preventDefault();
    closeSearch();
  }
  return <>
    {open && <button type="button" className="sidebar-shade" aria-label="关闭导航" onClick={onClose}/>}
    <aside className={'sidebar'+(open?' sidebar-open':'')} aria-label="工作空间导航" id="workspace-nav">
      <button type="button" className="icon-btn side-close" title="关闭导航" aria-label="关闭导航" onClick={onClose}><Icon name="close" size={17}/></button>
      {children}
      {freeView ? freeView : <>
      <div className="history-head"><span>项目 <small>{groups.length}</small></span>
        <button type="button" onClick={onAddProject} data-testid="sidebar-add-project"><Icon name="plus" size={14}/>添加项目</button>
      </div>
      <div className="studio-filters" role="group" aria-label="按任务状态筛选">
        {[['','全部'],['running','进行中'],['attention','需介入'],['archived',archivedThreads.length?'已归档 '+archivedThreads.length:'已归档']].map(([id,label])=>
          <button type="button" key={id} aria-pressed={status===id} data-testid={'filter-'+(id || 'all')}
            title={id==='attention'?attentionCount+' 个需介入的对话 · 执行失败、已中断、等待上游或交付验收未通过':id==='archived'?'已归档的团队对话，可恢复或彻底删除':label}
            onClick={()=>setStatus(id)}>{label}{id==='attention' && attentionCount>0 &&
              <i className="attention-dot" aria-label={attentionCount+' 个待处理'}/>}</button>)}
      </div>
      <div className="history-search">
        {searching && <><Icon name="search" size={14}/><input ref={searchInput} autoFocus value={searchDraft ?? query}
        onChange={changeSearchQuery} onKeyDown={searchKeyDown} onCompositionStart={()=>{searchComposing.current=true;}}
        onCompositionEnd={finishSearchComposition} placeholder="搜索项目或任务" aria-label="搜索项目或任务" data-testid="project-search"/></>}
        <button ref={searchToggle} type="button" aria-label={searching?'关闭搜索':'搜索项目和任务'} aria-expanded={searching}
          data-testid="project-search-toggle" onClick={()=>searching?closeSearch():setSearching(true)}>
          {searching?<Icon name="close" size={14}/>:<><Icon name="search" size={14}/>搜索项目或任务<kbd>/</kbd></>}
        </button>
      </div>
      <div className="history-scroll">{status==='archived'?(
        visibleArchived.length?visibleArchived.map(thread=><PlainHistoryThread key={thread.id} thread={thread} groupKey={projectTeamKey(thread.project)}
          chosen={page==='chat' && selected===thread.id} rowRef={selected===thread.id?selectedRow:null} onOpen={openThread}
          onArchive={onArchiveThread} onDelete={onDeleteThread} archived={true}/>)
          :<p className="history-empty archived-empty" role="status">{filter?'没有匹配的已归档对话':'暂无已归档团队对话。'}</p>
      ):<>{matches.map(group=>{
        const relay=ownership[relayStates?.[group.key]];
        const isFolded=!filter && !status && folded.has(group.key);
        const running=group.threads.some(t=>t.active ?? t.runs?.some(r=>isActive(r.state)));
        const counts=paging.filter===pagingKey?paging.counts:{};
        const limit=counts[group.key] || 40;
        const visible=pageHistory(group.history,limit,selected);
        const threadRow=({thread,run,at})=>{
          const Row=run?HistoryThread:PlainHistoryThread;
          return <Row key={thread.id} thread={thread} run={run} at={at} groupKey={group.key}
            chosen={page==='chat' && selected===thread.id} rowRef={selected===thread.id?selectedRow:null} onOpen={openThread}
            onArchive={onArchiveThread} onDelete={onDeleteThread}/>;
        };
        const currentProject=group.key===projectTeamKey(project);
        return <section className={'project-group'+(group.pinned?' is-pinned':'')} key={group.key} data-testid="project-group" data-project={group.path} data-pinned={group.pinned?'true':undefined} data-current={currentProject || undefined}>
          <div onBlur={event=>{
            if(projectMenu===group.key && !event.currentTarget.contains(event.relatedTarget)) setProjectMenu(null);
          }} onKeyDown={event=>{
            if(event.nativeEvent.isComposing) return;
            if(projectMenu!==group.key) {
              if((event.key==='ArrowDown' || event.key==='ArrowUp') && event.target===actionButtons.current.get(group.key)) {
                event.preventDefault();
                event.stopPropagation();
                menuFocusTarget.current=event.key==='ArrowUp'?'last':'first';
                setProjectMenu(group.key);
              }
              return;
            }
            if(event.key==='Escape') {
              event.preventDefault();
              event.stopPropagation();
              actionButtons.current.get(group.key)?.focus({preventScroll:true});
              setProjectMenu(null);
              return;
            }
            if(['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
              const items=Array.from(projectMenuRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || []);
              if(!items.length) return;
              event.preventDefault();
              event.stopPropagation();
              const index=items.indexOf(document.activeElement);
              let nextIndex=0;
              if(event.key==='ArrowDown') nextIndex=index<0?0:(index+1)%items.length;
              else if(event.key==='ArrowUp') nextIndex=index<0?items.length-1:(index-1+items.length)%items.length;
              else if(event.key==='End') nextIndex=items.length-1;
              items[nextIndex]?.focus({preventScroll:true});
            }
          }}>
            <div className="project-group-heading">
              <button type="button" className="project-group-name" data-testid="project-group-name" aria-expanded={group.threads.length?!isFolded:undefined} title={group.path || group.name}
                disabled={Boolean(filter || status) && group.threads.length>0} onClick={()=>{
                  if(group.threads.length) toggle(setFolded,group.key);
                  else {
                    if(searching) closeSearch();
                    onSwitchProject(group.path);
                  }
                }}>
                <Icon name="folder" size={15}/><span className="project-group-label"><strong>{group.name}</strong>{group.parent && <small>{group.parent}</small>}</span>
                {relay && <span className="project-relay-state" data-testid="project-relay-state" title={relay[1]}>{relay[0]}</span>}
                {group.pinned && <span className="project-group-pin" title="已固定在顶部" aria-label="已固定在顶部"><Icon name="pin" size={12}/></span>}
                {isFolded && running && <i className="history-dot active" aria-label="有任务执行中"/>}{group.threads.length>0 && <Icon name={isFolded?'chevron':'down'} size={12}/>}
              </button>
              {currentProject && <span className="project-context-flag" title={group.path}>当前</span>}
              {group.path && <button type="button" className="icon-btn project-group-actions" data-testid="project-new-chat"
                title={'在「'+group.name+'」新建对话'} onClick={()=>{
                  if(searching) closeSearch();
                  setStatus('');
                  onNewProject(group.path);
                }}><Icon name="plus" size={15}/></button>}
              {group.path && <button ref={el=>{if(el) actionButtons.current.set(group.key,el); else actionButtons.current.delete(group.key);}}
                type="button" className="icon-btn project-group-actions" data-testid="project-actions" aria-label={'「'+group.name+'」项目操作'} title="项目操作"
                aria-haspopup="menu" aria-expanded={projectMenu===group.key} onClick={()=>{
                  if(projectMenu===group.key) {
                    setProjectMenu(null);
                    return;
                  }
                  menuFocusTarget.current='first';
                  setProjectMenu(group.key);
                }}><Icon name="more" size={15}/></button>}
            </div>
            {projectMenu===group.key && <div ref={projectMenuRef} className="project-group-menu" role="menu" aria-label={'「'+group.name+'」项目操作菜单'}>
              <button type="button" className="project-group-menu-item" role="menuitem" data-testid="project-pin" onClick={()=>{
                const request={key:group.key,fromPinned:group.pinned};
                pendingPinFocus.current=request;
                setProjectMenu(null);
                actionButtons.current.get(group.key)?.focus({preventScroll:true});
                Promise.resolve(onPinProject(group,!group.pinned)).then(result=>{
                  if(result?.ok===false && pendingPinFocus.current===request) {
                    pendingPinFocus.current=null;
                  }
                },()=>{
                  if(pendingPinFocus.current===request) {
                    pendingPinFocus.current=null;
                  }
                });
              }}>{group.pinned?'取消固定':'固定到顶部'}</button>
              <button type="button" className="project-group-menu-item" role="menuitem" data-testid="project-tasks" onClick={()=>{
                setProjectMenu(null);
                onViewProjectTasks(group);
              }}>查看项目任务</button>
              <button type="button" className="project-group-menu-item" role="menuitem" aria-haspopup="dialog" data-testid="project-models" onClick={()=>{
                setProjectMenu(null);
                onViewProjectModels(group);
              }}>项目模型</button>
              <button type="button" className="project-group-remove" role="menuitem" data-testid="project-remove"
                disabled={Boolean(relay)} title={relay?'交接期间不能移除项目。'+relay[1]:undefined} onClick={()=>{
                setProjectMenu(null);
                onRemoveProject(group);
              }}>删除项目</button>
            </div>}
          </div>
          {!isFolded && visible.map(block=>{
            if(!block.ruleId || block.items.length===1) return threadRow(block.items[0]);
            const key=JSON.stringify([group.key,block.ruleId]);
            const expanded=expandedHistory.has(key);
            const [latest,...older]=visibleHistory(block.items,selected,group.historyFiltered || expanded);
            const count=block.items.length-1;
            const problems=block.olderProblems;
            const label=(expanded?'收起':'展开')+'「'+(latest.run.source.name || latest.thread.title)+'」较早的 '+count+' 次运行'+(problems?'，其中 '+problems+' 次失败或中断':'');
            return <div key={'rule:'+block.ruleId} className="history-rule" data-rule={block.ruleId}>
              {threadRow(latest)}
              {!group.historyFiltered && <button className="history-rule-toggle" type="button" aria-expanded={expanded} aria-label={label} title={label}
                data-testid={'automation-history-expand-'+block.ruleId} onClick={()=>toggle(setExpandedHistory,key)}>
                <Icon name={expanded?'down':'chevron'} size={11}/><span>{expanded?'收起历史':'较早运行'} · {count}</span>
                {problems>0 && <span className="history-rule-problems">{problems} 次异常</span>}
              </button>}
              {older.map(threadRow)}
            </div>;
          })}
          {!isFolded && visible.length<group.history.length && <button type="button" className="history-older" data-testid="history-load-more" data-project={group.path}
            onClick={()=>setPaging({filter:pagingKey,counts:{...counts,[group.key]:limit+40}})}>加载较早任务<span>{group.history.length-visible.length}</span><Icon name="down" size={12}/></button>}
        </section>;
      })}{!matches.length && <p className="history-empty" role="status">{filter || status?'没有匹配的项目或任务':'创建任务后，可在这里按项目查看。'}</p>}</>}</div>
      </>}
      <nav className={'side-nav'+(expandedNav?' expanded':'')} id="studio-nav" aria-label="主导航">
        {nav.map(([id,icon,label])=><button key={id} type="button" className={page===id?'active':''}
          onPointerEnter={()=>onPreloadPage?.(id)} onFocus={()=>onPreloadPage?.(id)}
          onClick={()=>onPage(id)} title={label} aria-label={label} aria-current={page===id?'page':undefined}
          data-testid={'nav-'+id}><Icon name={icon} size={16}/><span>{label}</span></button>)}
      </nav>
      <div className="sidebar-bottom">
      <button className="studio-expand" type="button" aria-expanded={expandedNav} aria-controls="studio-nav"
        onClick={()=>setExpandedNav(value=>{const next=!value;storageWrite(NAV_EXPANDED_STORAGE_KEY,next?'on':'off');return next;})}>工作台工具<Icon name={expandedNav?'down':'chevron'} size={12}/></button>
      <button type="button" className="sidebar-footer" onPointerEnter={()=>onPreloadPage?.('tools')} onFocus={()=>onPreloadPage?.('tools')} onClick={onTools} title="查看本机 CLI" aria-label="查看本机 CLI">
        <span className="machine"><Icon name="screen" size={16}/></span><span className="footer-text"><strong>本机工作区</strong><small title={project}>{project?projectName(project):'选择项目'}</small></span><span className={'footer-status'+(online?' found':'')}/>
      </button>
      <button type="button" className={'sidebar-settings'+(page==='settings'?' active':'')} aria-current={page==='settings'?'page':undefined} title="设置 (Ctrl+,)" onPointerEnter={()=>onPreloadPage?.('settings')} onFocus={()=>onPreloadPage?.('settings')} onMouseDown={e=>{if(e.button===0)e.preventDefault();}} onClick={onSettings} data-testid="nav-settings"><Icon name="settings" size={17}/><span>设置</span></button>
      </div>
    </aside>
  </>;
});

function samplePrompt(roles,tools=[]) {
  const hasReadyTool=Array.isArray(tools) && tools.some(tool=>tool?.available);
  const isReady=role=>!hasReadyTool || tools.some(tool=>tool?.id===role.provider && tool.available);
  const available=roles.filter(role=>role.enabled!==false && role.id!=='manager' && isReady(role));
  const writers=available.filter(role=>role.access==='write');
  const writer=writers.find(role=>role.name==='前端工程师') || writers.find(role=>role.id==='developer') || writers[0];
  if(writer && available.some(role=>role.id!==writer.id)) {
    return '@'+writer.name+' 把商品搜索的空结果提示改得更有帮助。请同事先出一句文案，把它原样用到页面里，保留网络错误提示。改完找同事验收。';
  }
  if(writer) {
    return '@'+writer.name+' 把商品搜索的空结果提示改得更有帮助，保留网络错误提示，完成后运行项目测试核对结果。';
  }
  if(available[0]) return '@'+available[0].name+' 请阅读这个示例项目，说明搜索页面怎样区分空结果和网络错误。';
  return '请阅读这个示例项目，说明搜索页面怎样区分空结果和网络错误。';
}

function App() {
  const [history]=useState(()=>new WorkspaceHistory(api,empty));
  const historyView=useSyncExternalStore(history.subscribe,history.read);
  const {workspace:snapshot,loaded}=historyView;
  useEffect(()=>{
    if(!loaded) return;
    const warm=()=>{preloadPage('settings');preloadPage('project');};
    if(typeof window.requestIdleCallback==='function') {
      const id=window.requestIdleCallback(warm,{timeout:2000});
      return ()=>window.cancelIdleCallback?.(id);
    }
    const id=setTimeout(warm,1500);
    return ()=>clearTimeout(id);
  },[loaded]);
  const [page,setPage]=useState('chat');
  const [free,setFree]=useState(()=>storageRead(WORKBENCH_MODE_STORAGE_KEY)==='free');
  const [freeId,setFreeId]=useState(()=>storageRead(FREE_LAST_CHAT_STORAGE_KEY) || '');
  const [freeProject,setFreeProject]=useState(()=>storageRead(FREE_LAST_PROJECT_STORAGE_KEY) || '');
  const [freeHistory,setFreeHistory]=useState([]);
  const [freeHistoryLoaded,setFreeHistoryLoaded]=useState(false);
  const [deletingDialog,setDeletingDialog]=useState(null);
  const [archiveJump,setArchiveJump]=useState({team:0,free:0});
  const refreshFreeHistory=useCallback(()=>{
    if(!api?.chatHistory) return;
    api.chatHistory({includeArchived:true}).then(rows=>{
      if(Array.isArray(rows)) {
        setFreeHistory(rows);
        setFreeHistoryLoaded(true);
      }
    }).catch(()=>{});
  },[]);
  useEffect(()=>{storageWrite(WORKBENCH_MODE_STORAGE_KEY,free?'free':'team');},[free]);
  useEffect(()=>{storageWrite(FREE_LAST_CHAT_STORAGE_KEY,freeId || '');},[freeId]);
  useEffect(()=>{storageWrite(FREE_LAST_PROJECT_STORAGE_KEY,freeProject || '');},[freeProject]);
  useEffect(()=>{
    if(freeHistoryLoaded && freeId && !freeHistory.some(item=>item.id===freeId)) setFreeId('');
  },[freeHistoryLoaded,freeHistory,freeId]);
  const [overviewNavigation,setOverviewNavigation]=useState(null);
  const [automationVisit,setAutomationVisit]=useState(0);
  const [showAutomationOverview,setShowAutomationOverview]=useState(false);
  const [boardRecent,setBoardRecent]=useState(false);
  const [boardRecentProject,setBoardRecentProject]=useState(()=>normalizeStoredBoardProject(storageRead(BOARD_RECENT_PROJECT_STORAGE_KEY)));
  const [boardRecentSort,setBoardRecentSort]=useState(()=>normalizeBoardRecentSort(storageRead(BOARD_RECENT_SORT_STORAGE_KEY)));
  const [boardProject,setBoardProject]=useState(()=>normalizeStoredBoardProject(storageRead(BOARD_PROJECT_STORAGE_KEY)));
  const [boardStatus,setBoardStatus]=useState(()=>normalizeBoardStatus(storageRead(BOARD_STATUS_STORAGE_KEY)));
  const [boardPreviews,setBoardPreviews]=useState({});
  const [searchFilters,setSearchFilters]=useState(emptySearch),[searchFocus,setSearchFocus]=useState(null),[searchRequest,setSearchRequest]=useState(0);
  const [lastSearchHit,setLastSearchHit]=useState(null);
  const [pageTarget,setPageTarget]=useState('');
  const [packTarget,setPackTarget]=useState('');
  const [initialCommand,setInitialCommand]=useState(null);
  const [initialWorkflow,setInitialWorkflow]=useState(null);
  const [workflowPreview,setWorkflowPreview]=useState(null);
  const [settingsOpen,setSettingsOpen]=useState(false);
  const [settingsSectionRequest,setSettingsSectionRequest]=useState(null);
  const settingsReturnFocus=useRef(null);
  const settingsBack=useRef(null);
  const [selected,setSelected]=useState(()=>storageRead('agentdeck:last-thread'));
  const [inspected,setInspected]=useState({run:null,step:null});
  // Opening Settings releases the chat detail. Remember only the selected tab
  // for this inspection, never a copy of the project data or preview.
  const [panelChoice,setPanelChoice]=useState(null);
  const [visualFocus,setVisualFocus]=useState(null);
  const [retryRequest,setRetryRequest]=useState(null);
  const [discussion,setDiscussion]=useState(null);
  const [removingProject,setRemovingProject]=useState(null);
  const [projectModelsModal,setProjectModelsModal]=useState(null);
  const [experienceDialog,setExperienceDialog]=useState(null);
  const [trialView,setTrialView]=useState(null);
  const [experienceRevision,setExperienceRevision]=useState(0);
  const projectModelsReturnFocus=useRef(null);
  const projectModelsButtonRef=useRef(null);
  const deviceButtonRef=useRef(null);
  const sidebarActionButtons=useRef(new Map());
  const [sideOpen,setSideOpen]=useState(false);
  const [narrow,setNarrow]=useState(()=>window.matchMedia('(max-width: 1000px)').matches);
  const [railOpen,setRailOpen]=useState(false);
  useEffect(()=>{setPanelChoice(null);},[railOpen,inspected,visualFocus,page]);
  const [collapsed,setCollapsed]=useState(false);
  const [waves,setWaves]=useState(()=>storageRead('agentdeck:waves')!=='off');
  const quotas=useAccountQuotas(api,snapshot.tools,loaded && snapshot.windowVisible!==false && (settingsOpen || page==='chat'||page==='tools'));
  const [reading,setReading]=useState(null);
  const codexPath=snapshot.tools.find(tool=>tool.id==='codex')?.path;
  useEffect(()=>{setReading(null);},[codexPath]);
  const [notice,setNotice]=useState(null);
  const [pending,setPending]=useState(new Set());
  const locks=useRef(new Set());
  const jumpToRun=useRef(null);
  const selectedRef=useRef(selected);
  selectedRef.current=selected;

  const putNotice=useCallback((message,kind='error')=>setNotice({message,kind,at:Date.now()}),[]);
  const handledLaunchNotice=useRef('');
  useEffect(()=>{
    const incoming=snapshot.launchNotice;
    if(!incoming?.id || incoming.id===handledLaunchNotice.current) return;
    handledLaunchNotice.current=incoming.id;
    if(!incoming.runningVersion || !incoming.launchedVersion || incoming.runningVersion===incoming.launchedVersion) return;
    putNotice(`已打开的 AgentDeck ${incoming.runningVersion}，刚才启动 ${incoming.launchedVersion}。`,'info');
  },[snapshot.launchNotice,putNotice]);
  const refresh=useCallback(()=>history.refresh(),[history]);
  useEffect(()=>{
    if(!api){putNotice('桌面连接未就绪，请从 AgentDeck Windows 客户端打开。');return;}
    return history.start(error=>putNotice(briefError(error)));
  },[history,putNotice]);
  useEffect(()=>{
    history.select(loaded && page==='chat' && !settingsOpen?selected:'');
  },[history,loaded,page,settingsOpen,selected]);
  useEffect(()=>{
    storageWrite(BOARD_STATUS_STORAGE_KEY,normalizeBoardStatus(boardStatus));
  },[boardStatus]);
  useEffect(()=>{
    if(!loaded) return;
    if(selected===null) setSelected([...snapshot.threads].sort((a,b)=>b.updatedAt-a.updatedAt)
      .find(item=>!item.archivedAt && !snapshot.removedProjects?.includes(projectTeamKey(item.project)))?.id || '');
    else if(selected && historyView.id===selected && historyView.missing && !snapshot.threads.some(t=>t.id===selected)) {
      if(searchFocus?.threadId===selected){putNotice('此搜索结果的对话已移除，请重新搜索。','info');setSearchFocus(null);}
      if(jumpToRun.current?.threadId===selected){putNotice('找不到这轮任务，记录可能已被删除。');jumpToRun.current=null;}
      if(overviewNavigation?.threadId!==selected && !locks.current.has('send') && !locks.current.has('visual') && !locks.current.has('parallel')) setSelected('');
    } else storageWrite('agentdeck:last-thread',selected || '');
  },[loaded,selected,snapshot.threads,snapshot.removedProjects,historyView.id,historyView.missing,searchFocus,overviewNavigation,putNotice]);
  useEffect(()=>{
    const query=window.matchMedia('(max-width: 1000px)');
    const changed=e=>{setNarrow(e.matches);if(e.matches)setRailOpen(false);};
    query.addEventListener('change',changed);
    return ()=>query.removeEventListener('change',changed);
  },[]);
  useEffect(()=>{
    if(notice?.kind!=='success') return;
    const timer=setTimeout(()=>setNotice(null),notice.action?6000:3800);
    return ()=>clearTimeout(timer);
  },[notice]);
  useEffect(()=>{
    const origin=projectModelsReturnFocus.current;
    if(projectModelsModal || !origin) return;
    projectModelsReturnFocus.current=null;
    const button=origin.source==='sidebar'?sidebarActionButtons.current.get(origin.key):
      origin.view==='devices'?deviceButtonRef.current:projectModelsButtonRef.current;
    button?.focus({preventScroll:true});
  },[projectModelsModal]);
  const navigate=useCallback(dest=>{
    setFree(false);
    const openOverview=dest==='automation-overview';
    if(openOverview) dest='automations';
    setOverviewNavigation(null);
    setShowAutomationOverview(openOverview);
    setSearchFocus(null);
    if(dest==='search')setSearchRequest(n=>n+1);
    if(dest==='automations')setAutomationVisit(n=>n+1);
    setSettingsOpen(false);
    setProjectModelsModal(null);
    setExperienceDialog(null);
    setPageTarget('');
    setPackTarget('');
    setInitialCommand(null);
    setInitialWorkflow(null);
    setPage(dest);
    setSideOpen(false);
  },[]);
  useEffect(()=>api?.subscribeNavigation?.(navigate),[navigate]);
  const consumeCommand=useCallback(()=>setInitialCommand(null),[]);
  const consumeWorkflow=useCallback(()=>setInitialWorkflow(null),[]);
  function openSource(dest,id) {
    navigate(dest==='packs'?'plugins':dest);
    if(dest==='packs') setPackTarget(id);
    else setPageTarget(id);
    const records={plugins:snapshot.plugins,automations:snapshot.automations?.rules,workflows:snapshot.workflows,packs:snapshot.packs};
    const gone={plugins:'原插件已卸载',automations:'原自动化已删除',workflows:'原流程已删除',packs:'原扩展包已卸载'};
    if(!records[dest]?.some(x=>x.id===id)) putNotice(gone[dest]+'，任务记录仍可查看。','info');
  }
  function openSettings(targetSection) {
    if(!settingsOpen) settingsReturnFocus.current=document.activeElement;
    setSideOpen(false);
    setProjectModelsModal(null);
    if(typeof targetSection==='string' && targetSection) {
      setSettingsSectionRequest(prev=>({section:targetSection,seq:(prev?.seq || 0)+1}));
    }
    setSettingsOpen(true);
    requestAnimationFrame(()=>settingsBack.current?.focus({preventScroll:true}));
  }
  function closeSettings() {
    setSettingsOpen(false);
    requestAnimationFrame(()=>{
      const previous=settingsReturnFocus.current;
      const menu=document.querySelector('.topbar .side-menu');
      const fallback=menu?.getClientRects().length?menu:document.querySelector('[data-testid="nav-settings"]');
      const target=previous!==document.body && previous?.isConnected && previous.checkVisibility({visibilityProperty:true})?previous:fallback;
      target?.focus({preventScroll:true});
    });
  }
  async function changeAppearance(patch) {
    setNotice(null);
    try {await api.setAppearance(patch);}
    catch(err) {putNotice(briefError(err));}
  }
  const selectThread=useCallback(id=>{
    jumpToRun.current=null;
    setDiscussion(null);
    setSelected(id||'');
    setVisualFocus(null);
    setInspected({run:null,step:null});
    navigate('chat');
    if(window.matchMedia('(max-width: 1000px)').matches) setRailOpen(false);
  },[navigate]);
  function newTask() {
    selectThread('');
    requestAnimationFrame(()=>document.getElementById('task-prompt')?.focus());
  }
  function composeNew(){
    if(free&&!settingsOpen){
      setFreeId('');
      requestAnimationFrame(()=>document.querySelector('[data-testid=free-input]')?.focus());
    }else newTask();
  }
  useEffect(()=>{
    const key=e=>{
      if(e.defaultPrevented || e.isComposing || e.keyCode===229 || document.querySelector('dialog[open]')) return;
      const shortcut=(e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
      if(shortcut && (e.key===',' || e.code==='Comma')) {
        e.preventDefault();
        openSettings();
      }else if(shortcut && e.key.toLowerCase()==='k'){
        e.preventDefault();navigate('search');
      }else if(shortcut && e.key.toLowerCase()==='n'){
        e.preventDefault();
        composeNew();
      }else if(e.key==='Escape'){
        if(sideOpen) setSideOpen(false);
        else if(settingsOpen) closeSettings();
        else if(window.matchMedia('(max-width: 1000px)').matches) setRailOpen(false);
      }
    };
    window.addEventListener('keydown',key);
    return ()=>window.removeEventListener('keydown',key);
  },[settingsOpen,sideOpen,free]);

  async function act(key,job,{report=true}={}) {
    if(locks.current.has(key)) return {ok:false};
    locks.current.add(key);
    setPending(new Set(locks.current));
    setNotice(null);
    try { return {ok:true,value:await job()}; }
    catch (err) { if(report) putNotice(briefError(err)); else throw err; return {ok:false}; }
    finally {locks.current.delete(key);setPending(new Set(locks.current));}
  }
  const summary=snapshot.threads.find(t=>t.id===selected);
  const activeTeamThreads=useMemo(()=>snapshot.threads.filter(t=>!t.archivedAt),[snapshot.threads]);
  const archivedTeamThreads=useMemo(()=>snapshot.threads.filter(t=>Boolean(t.archivedAt)),[snapshot.threads]);
  const archivedFreeItems=useMemo(()=>freeHistory.filter(item=>Boolean(item.archivedAt)),[freeHistory]);
  const registeredProjectGroups=useMemo(()=>projectGroups(activeTeamThreads,snapshot.project,snapshot.selectedProjects,snapshot.removedProjects,snapshot.pinnedProjects),[activeTeamThreads,snapshot.project,snapshot.selectedProjects,snapshot.removedProjects,snapshot.pinnedProjects]);
  const validBoardProjects=useMemo(()=>boardProjectOptions(registeredProjectGroups),[registeredProjectGroups]);
  // Only a loaded workspace can tell whether a saved project is still available.
  const resolvedBoardProject=useMemo(()=>loaded?resolveBoardProject(boardProject,validBoardProjects):'',[loaded,boardProject,validBoardProjects]);
  const resolvedBoardRecentProject=useMemo(()=>loaded?resolveBoardProject(boardRecentProject,validBoardProjects):'',[loaded,boardRecentProject,validBoardProjects]);
  useEffect(()=>{
    if(!loaded) return;
    storageWrite(BOARD_PROJECT_STORAGE_KEY,resolvedBoardProject);
    if(resolvedBoardProject!==boardProject) setBoardProject(resolvedBoardProject);
  },[loaded,boardProject,resolvedBoardProject]);
  useEffect(()=>{
    if(!loaded) return;
    storageWrite(BOARD_RECENT_PROJECT_STORAGE_KEY,resolvedBoardRecentProject);
    if(resolvedBoardRecentProject!==boardRecentProject) setBoardRecentProject(resolvedBoardRecentProject);
  },[loaded,boardRecentProject,resolvedBoardRecentProject]);
  const thread=selected && historyView.id===selected?historyView.thread:null;
  const project=thread?.project || summary?.project || snapshot.project || '';
  const [visibleInbox,setVisibleInbox]=useState(null);
  const reminderProject=page==='board'?(boardRecent?resolvedBoardRecentProject:resolvedBoardProject):project;
  const lastBoardNotice=useRef(null);
  useEffect(()=>{
    const event=historyView.boardNotice;
    if(!event || lastBoardNotice.current===event) return;
    lastBoardNotice.current=event;
    if(event.threadId===selected || projectTeamKey(event.project)!==projectTeamKey(project) || page==='board') return;
    setNotice(current=>current || {kind:'info',message:event.title+' · '+event.reason,at:Date.now()});
  },[historyView.boardNotice,selected,project,page]);
  const projectRemoved=snapshot.removedProjects?.includes(projectTeamKey(project))===true;
  const relayState=snapshot.relayStates?.[projectTeamKey(project)];
  const relayOwner=snapshot.relayOwners?.[projectTeamKey(project)];
  const relayInfo=!projectRemoved && ownership[relayState];
  const relayReadOnly=Boolean(relayInfo && relayState!=='active' && relayState!=='related');
  const modelCatalogs=useModelCatalogs(api,project,selected || '',snapshot.tools);
  const catalogs=useMemo(()=>({...modelCatalogs,windowVisible:snapshot.windowVisible}),[modelCatalogs,snapshot.windowVisible]);
  const connectionCatalogs=useModelCatalogs(connectionApi,'',undefined,snapshot.tools);
  const toolbarModelsOpen=projectModelsModal?.source==='toolbar' && projectModelsModal.view==='models';
  const sidebarModelProject=projectModelsModal?.source==='sidebar'?projectModelsModal.project:'';
  const sidebarModelCatalogs=useModelCatalogs(api,sidebarModelProject,'',snapshot.tools,true);
  const draftKey=selected?'thread:'+selected:newDraftKey(project);
  const subscribeDraft=useCallback(listener=>teamDraftStore.subscribe(draftKey,listener),[draftKey]);
  const getDraft=useCallback(()=>teamDraftStore.get(draftKey),[draftKey]);
  const draft=useSyncExternalStore(subscribeDraft,getDraft);
  const {text,overrides}=draft;
  const projectTeam=snapshot.projectTeams?.[projectTeamKey(project)];
  const enabledRoles=useMemo(()=>projectRolesFor(snapshot.roles,projectTeam).filter(role=>role.enabled!==false),[snapshot.roles,projectTeam]);
  const context=draftContext(text,enabledRoles);
  const plannedRole=enabledRoles.find(role=>role.id===context.roleId);
  const modelRole=enabledRoles.find(role=>role.id===draft.focus) || plannedRole;
  const plannedChoice=plannedRole && roleProfile(plannedRole,overrides);
  const plannedProfile=plannedChoice && {...plannedChoice,model:plannedChoice.model || catalogs.entries[plannedChoice.provider]?.defaultModel};
  const active=(thread?.runs || []).findLast(r=>isActive(r.state));
  const discussionRun=discussion && discussion.threadId===thread?.id?thread.runs.find(run=>run.id===discussion.runId):null;
  const continuesNamedDraft=Boolean(thread?.runs.at(-1)?.namedDraft);
  const waitingForHistory=Boolean(selected && !thread || selected===null && !loaded);
  const historyError=historyView.id===selected?historyView.detailError:'';
  const contextBusy=Boolean(thread?.contextAction || waitingForHistory || historyError || relayReadOnly);
  function updateDraft(update) {
    teamDraftStore.update(draftKey,update);
  }
  function changeText(value,mode=false,preset) {
    updateDraft(old=>{
      const context=draftContext(value,enabledRoles);
      const hasPlugins=Boolean(value.trim() && old.pluginCommands?.length);
      const canUpgradeOrdered=mode==='ordered' && !old.acceptance && !(old.skillIds?.length);
      const quickDevelopReview=(mode==='quick' || canUpgradeOrdered || (mode===false && old.quickDevelopReview)) &&
        canKeepQuickDevelopReview(value,context,enabledRoles,snapshot.tools,old.overrides,hasPlugins,continuesNamedDraft);
      const developThenReview=!quickDevelopReview && (mode==='ordered' || mode===true || (mode===false && old.developThenReview)) && hasDevelopThenReviewLine(value) &&
        context.ids.has('developer') && enabledRoles.some(role=>isReviewRole(role) && context.ids.has(role.id));
      const keepFocus=Boolean(mode) || old.focus && draftContext(old.text,enabledRoles).key===context.key;
      const previous=old.dispatchPreset;
      const dispatchPreset=mode!==false?preset:previous && value.startsWith(previous.prefix) && value.endsWith(previous.suffix)?previous:null;
      const bound=old.supplementTarget;
      // A transient empty IME edit must not reset the selected recipient.
      const supplementTarget=bound && (bound.runId===active?.id || (old.text.trim() && value.trim()))?bound:
        active && value.trim()?{runId:active.id,key:'steps'}:null;
      const hasPreReviewTest=projectTeam?.autoReviewTiming==='before-review' && Boolean(projectTeam?.autoReviewTest);
      const enteringQuick=Boolean(quickDevelopReview && !old.quickDevelopReview);
      const nextLocalSummary=Boolean(quickDevelopReview && (mode===false?old.localSummary:(enteringQuick?hasPreReviewTest:old.localSummary)));
      return {...old,text:value,pluginCommands:value.trim()?old.pluginCommands:[],focus:keepFocus?old.focus:'',
        dispatchPreset,supplementTarget,developThenReview:Boolean(developThenReview),quickDevelopReview:Boolean(quickDevelopReview),
        localSummary:nextLocalSummary};
    });
  }
  function composePlugin(command) {
    const role=enabledRoles.find(item=>item.id===command.roleId);
    if(!role) {putNotice('这条命令的职位已停用，请选择其他职位。');return;}
    const same=ref=>ref.pluginId===command.pluginId && ref.commandId===command.commandId;
    const previous=draft.pluginCommands || [];
    if(command.packId && previous.some(ref=>same(ref) && ref.packVersion!==command.packVersion)) {
      putNotice('草稿中已有此命令的其他扩展包版本。请核对原文并移除旧来源后，再加入新版命令。');return;
    }
    if(previous.length>=8 && !previous.some(same)) {putNotice('每轮最多引用八条插件命令。');return;}
    const addition='@'+role.name+' '+command.text;
    if(text.length+addition.length+(text.trim()?2:0)>24000) {putNotice('加入后将超过 24000 字，请先精简草稿。');return;}
    const ref={pluginId:command.pluginId,pluginVersion:command.pluginVersion,commandId:command.commandId,values:command.values || {},roleId:role.id,name:command.name};
    if(command.packId) Object.assign(ref,{packId:command.packId,packVersion:command.packVersion});
    updateDraft(old=>({...old,text:old.text.trim()?old.text.trimEnd()+'\n\n'+addition:addition,
      pluginCommands:[...(old.pluginCommands || []).filter(item=>!same(item)),ref],focus:role.id,quickDevelopReview:false,dispatchPreset:null}));
    navigate('chat');
    requestAnimationFrame(()=>document.getElementById('task-prompt')?.focus());
  }
  function automatePlugin(command) {navigate('automations');setInitialCommand(command);}
  function automateWorkflow(rule) {navigate('automations');setInitialWorkflow(rule);}
  function captureWorkflow(threadId,runId) {
    return act('workflow-preview',async()=>{
      const preview=await api.previewWorkflow({threadId,runId});
      if(selectedRef.current===threadId) setWorkflowPreview(preview);
    });
  }
  async function saveWorkflow(input) {
    const saved=await api.saveWorkflow(input);
    await refresh();
    setWorkflowPreview(null);
    navigate('workflows');
    setPageTarget(saved.id);
  }
  function openExecution(threadId,runId,verificationId) {
    if(!threadId) return;
    selectThread(threadId);
    if(runId) {
      jumpToRun.current={threadId,runId};
      if(verificationId) showVerification(runId,verificationId);
      else {
        setInspected({run:runId,step:null,panel:'run'});
        if(!window.matchMedia('(max-width: 1000px)').matches) setRailOpen(true);
      }
    }
  }
  function closeExperience() {
    setExperienceDialog(null);
    setExperienceRevision(previous=>previous+1);
  }
  const openExperience=api?.experienceInfo && api.changeExperience
    ? (project,source,roleId)=>setExperienceDialog({project,source,roleId})
    : undefined;
  function openOriginalReview(threadId,runId,target) {
    openExecution(threadId,runId);
    setInspected({run:runId,step:null,panel:'run',originalReview:target});
    setRailOpen(true);
  }
  function openOverviewExecution(threadId,runId,verificationId,view,originalReview) {
    if(!threadId || !runId) return;
    if(originalReview) openOriginalReview(threadId,runId,originalReview);
    else openExecution(threadId,runId,verificationId);
    setOverviewNavigation({threadId,view});
  }
  function returnToOverview() {
    jumpToRun.current=null;
    navigate('automations');
    setOverviewNavigation(overviewNavigation);
  }
  const updateSearchFilters=useCallback(filters=>{
    setSearchFilters(filters);
    setLastSearchHit(null);
  },[]);
  function openSearchHit(hit) {
    if(hit?.scope==='free-chat' && hit.freeChatId) {
      setFree(true);
      setFreeId(hit.freeChatId);
      setFreeProject(hit.project || '');
      navigate('chat');
      setLastSearchHit(hit);
      setSearchFocus(null);
      setRailOpen(false);
      return;
    }
    if(!hit?.threadId)return;
    selectThread(hit.threadId);
    setLastSearchHit(hit);
    setSearchFocus(hit);
    const name=hit.valuePath?.at(-1);
    const panel=hit.scope==='verification'?'verification':hit.scope?.startsWith('parallel-') || hit.scope==='branch-delivery'?'parallel':
      hit.scope==='attempt' || hit.scope==='step' && !(hit.field==='reply' && name==='output')?'run':'';
    setInspected({run:hit.runId || null,step:hit.stepId || null,panel:panel || 'environment',searchHit:hit});
    setRailOpen(Boolean(panel));
  }
  function openBoardRow(row) {
    if(row.status==='completed' || row.panel==='named-draft') {
      selectThread(row.threadId);
      jumpToRun.current={threadId:row.threadId,runId:row.runId,final:row.status==='completed',namedDraft:row.panel==='named-draft'};
      setRailOpen(false);
      return;
    }
    openExecution(row.threadId,row.runId);
    if(row.kind==='parallel') showParallel(row.runId,row.stepId,row.recordId);
    else if(row.kind==='visual' && row.proposalId) {
      setVisualFocus({id:row.proposalId,diff:row.panel!=='preview'});
      setRailOpen(true);
    } else if(row.panel==='verification') showVerification(row.runId,row.recordId,row.reviewContinuation);
    else if(row.stepId || row.status==='attention') inspect(row.runId,row.stepId);
    else if(row.panel==='delivery') {
      jumpToRun.current={threadId:row.threadId,runId:row.runId,delivery:true};
      setRailOpen(false);
    }
  }
  function openSupplementReview(row) {
    if(!row?.threadId || !row?.runId || !row?.stepId) return;
    selectThread(row.threadId);
    setSearchFocus(null);
    setVisualFocus(null);
    setInspected({run:row.runId,step:row.stepId,panel:'run',openSupplementReview:true});
    setRailOpen(true);
  }
  function reReviewBoardTask(row) {
    const {stepId,expectedAttempt,previewKey}=row.reReview;
    return act('re-review',()=>api.verificationReReview({threadId:row.threadId,runId:row.runId,stepId,expectedAttempt,previewKey}));
  }
  function retryBoardStep(row) {
    const step=row.recovery;
    if(!step?.canRetry || !row.stepId || row.stepId!==step.stepId) return;
    return act('retry',async()=>{
      try {
        await api.retry({threadId:row.threadId,runId:row.runId,stepId:row.stepId,expectedAttempt:step.attempt});
      } catch(error) {
        await refresh().catch(()=>{});
        throw error;
      }
      openExecution(row.threadId,row.runId);
      inspect(row.runId,row.stepId);
      await refresh();
    });
  }
  function openConflictDiff(row,file) {
    if(!row?.threadId || !row?.runId || !row?.stepId || !file) return;
    selectThread(row.threadId);
    jumpToRun.current={threadId:row.threadId,runId:row.runId};
    showFileDiff(row.runId,row.stepId,file);
  }
  function continueBoardFallback(row) {
    const fallback=row?.conflictFallback;
    if(!row?.threadId || !row?.runId || !row?.stepId || !fallback?.eligible || !fallback.available) return;
    return act('retry',async()=>{
      try {
        await api.retry({
          threadId:row.threadId,
          runId:row.runId,
          stepId:row.stepId,
          expectedAttempt:fallback.expectedAttempt || 1,
          modelOverride:fallback.modelOverride,
          useProjectConflictFallback:true,
        });
      } catch(error) {
        await refresh().catch(()=>{});
        throw error;
      }
      openExecution(row.threadId,row.runId);
      inspect(row.runId,row.stepId);
      await refresh();
    });
  }
  useEffect(()=>{
    const target=jumpToRun.current;
    if(!target || thread?.id!==target.threadId || page!=='chat' || settingsOpen)return;
    if(!thread.runs.some(item=>item.id===target.runId)) {
      jumpToRun.current=null;
      putNotice('找不到这轮任务，记录可能已被删除。');
      return;
    }
    const frame=requestAnimationFrame(()=>{
      if(jumpToRun.current!==target)return;
      jumpToRun.current=null;
      const entry=document.querySelector('[data-testid="run-'+CSS.escape(target.runId)+'"]');
      if(target.final) {
        (entry?.querySelector('[data-final-delivery]') || entry)?.scrollIntoView({block:'start'});
        return;
      }
      if(target.namedDraft) {
        const draft=entry?.querySelector('[data-testid="named-draft-'+CSS.escape(target.runId)+'"]');
        if(draft) {
          draft.open=true;
          draft.scrollIntoView({block:'start'});
          draft.querySelector('summary')?.focus({preventScroll:true});
          return;
        }
      }
      (target.delivery && entry?.querySelector('[data-testid="delivery-receipt"]') || entry)?.scrollIntoView({block:'nearest'});
    });
    return ()=>cancelAnimationFrame(frame);
  },[thread,inspected,page,settingsOpen,putNotice]);
  function selectProfile(role,choice) {
    updateDraft(old=>{
      const next={...old.overrides};
      if(!choice || (choice.provider===role.provider && choice.model===(role.model || '') && (choice.effort || '')===(role.effort || ''))) delete next[role.id];
      else next[role.id]=choice;
      const quickDevelopReview=Boolean(old.quickDevelopReview) &&
        canKeepQuickDevelopReview(old.text,draftContext(old.text,enabledRoles),enabledRoles,snapshot.tools,next);
      return {...old,overrides:next,quickDevelopReview};
    });
  }
  function changeProject(pick,startNew=false) {
    return act('project',async()=>{
      const before=snapshot.project;
      const picked=await pick();
      const next=await refresh();
      if(picked && (typeof picked==='string' || picked.path || picked.project) || (next.project && next.project!==before)) {
        if(!thread && !before && next.project) {
          const key=newDraftKey(next.project);
          teamDraftStore.move(draftKey,key);
        }
        if(startNew) newTask();
        else if(!thread || thread.project!==next.project) selectThread('');
      }
    });
  }
  function pickProject() {
    return changeProject(()=>api.selectProject());
  }
  function newProjectChat(path) {
    if(path===snapshot.project) newTask();
    else return changeProject(()=>api.switchProject(path),true);
  }
  function pinProject(group,pinned) {
    return act('pin-project',async()=>{
      await api.pinProject({project:group.path,pinned});
      await refresh();
    });
  }
  function viewProjectTasks(group) {
    setBoardRecent(false);
    setBoardProject(group.path);
    navigate('board');
  }
  function changeBoardRecentSort(value) {
    const sort=normalizeBoardRecentSort(value);
    storageWrite(BOARD_RECENT_SORT_STORAGE_KEY,sort);
    setBoardRecentSort(sort);
  }
  function viewProjectModels(group) {
    if(!group?.path) return;
    setProjectModelsModal({source:'sidebar',view:'models',project:group.path,key:group.key});
  }
  function closeProjectModelsModal() {
    projectModelsReturnFocus.current=projectModelsModal;
    setProjectModelsModal(null);
  }
  async function removeProject() {
    const target=removingProject;
    try {
      const result=await act('remove-project',()=>api.removeProject(target.path),{report:false});
      if(!result.ok) return;
      setRemovingProject(null);
      if(selected && selectedRef.current===selected && projectTeamKey(project)===target.key) newTask();
      putNotice('已从工作台删除「'+target.name+'」','info');
    } catch(error) {
      setRemovingProject({...target,error:briefError(error)});
    }
  }
  function useSample() {
    return act('project',async()=>{
      await api.useSample();
      const next=await refresh();
      selectThread('');
      const key=newDraftKey(next.project);
      teamDraftStore.update(key,old=>({...old,text:samplePrompt(next.roles,next.tools),pluginCommands:[],focus:'',developThenReview:false,quickDevelopReview:false,dispatchPreset:null,supplementTarget:null}));
      requestAnimationFrame(()=>document.getElementById('task-prompt')?.focus());
    });
  }
  async function send() {
    const prompt=text.trim();
    if(!prompt || active || draft.supplementTarget || contextBusy || !project || !api) return;
    const origin=selected;
    await act('send',async()=>{
      const activeOverrides=Object.fromEntries(enabledRoles.filter(role=>Object.hasOwn(overrides,role.id)).map(role=>[role.id,overrides[role.id]]));
      const result=await api.send({threadId:thread?.id || '',text:prompt,modelOverrides:activeOverrides,pluginCommands:draft.pluginCommands,
        acceptance:draft.acceptance || null,...(draft.developThenReview?{developThenReview:true}:{}),...(draft.quickDevelopReview && !draft.pluginCommands?.length?{quickDevelopReview:true,...(draft.localSummary?{localSummary:true}:{})}:{}),
        ...(draft.skillIds?.length?{skillIds:draft.skillIds}:{}),
        ...(draft.explicitAccess==='read' || draft.explicitAccess==='write'?{explicitAccess:draft.explicitAccess}:{})});
      teamDraftStore.update(draftKey,current=>{
        const unchanged=current.text===text;
        return {...current,text:unchanged?'':current.text,pluginCommands:unchanged?[]:current.pluginCommands,
          skillIds:unchanged?[]:(current.skillIds || []),
          explicitAccess:unchanged?'auto':(current.explicitAccess || 'auto'),
          dispatchPreset:unchanged?null:current.dispatchPreset,
          acceptance:unchanged && current.acceptance===draft.acceptance?null:current.acceptance,
          developThenReview:!unchanged && current.developThenReview,quickDevelopReview:!unchanged && current.quickDevelopReview,
          localSummary:!unchanged && current.localSummary,
          overrides:current.overrides===overrides?{}:current.overrides,focus:current===draft?'':current.focus};
      });
      if(selectedRef.current===origin) {
        setSelected(result.threadId);
        setInspected({run:result.runId,step:null});
      }
      await refresh();
    });
  }
  function sendSupplement(mode='steps',stepId,expectedAttempt) {
    const requirement=text.trim();
    if(!requirement || !active || !thread || contextBusy) return;
    return act('supplement',async()=>{
      const ref={threadId:thread.id,runId:active.id,text:requirement};
      if(mode==='steer') await api.steerRunSupplement({...ref,stepId,expectedAttempt});
      else await api.addRunSupplement({...ref,mode});
      updateDraft(current=>current.text===text ? {...current,text:'',pluginCommands:[],supplementTarget:null,dispatchPreset:null} : current);
      await refresh();
    });
  }
  async function askAside(runId,question,{fromComposer=false,afterStop=false}={}) {
    if(!thread || !question.trim() || contextBusy) {
      if(!fromComposer) throw new Error('当前对话还没有准备好，请稍后再试。');
      return;
    }
    const result=await act('supplement',async()=>{
      const next=await api.askAside({threadId:thread.id,runId,text:question.trim(),afterStop});
      if(fromComposer) updateDraft(current=>current.text===question?{...current,text:'',pluginCommands:[],supplementTarget:null,dispatchPreset:null}:current);
      if(selectedRef.current===thread.id) selectThread(next.threadId);
      await refresh();
    },{report:fromComposer});
    if(!result.ok && !fromComposer) throw new Error('正在发送其他要求，请稍后再试。');
  }
  function openAsideOrigin(threadId,runId) {
    if(!snapshot.threads.some(item=>item.id===threadId)) {
      putNotice('原对话已不可用，可展开查看提问时的进度快照。','info');
      return;
    }
    openExecution(threadId,runId);
  }
  function openDiscussion(run,{trial=false}={}) {
    setDiscussion({threadId:thread.id,runId:run.id,replan:isActive(run.state),trial:trial?newParallelDraft(enabledRoles,{trial:true}):null});
  }
  async function reviseSupplement(runId,item,text) {
    const result=await act('supplement',async()=>{
      await api.reviseRunSupplement({threadId:thread.id,runId,supplementId:item.id,expectedAt:item.updatedAt || item.createdAt,text});
      await refresh();
    });
    return result.ok;
  }
  function sendQueuedSupplement(runId,item) {
    return act('supplement',async()=>{
      const next=await api.sendQueuedSupplement({threadId:thread.id,runId,supplementId:item.id});
      if(selectedRef.current===next.threadId) setInspected({run:next.runId,step:null});
      await refresh();
    });
  }
  function reuseSupplement(requirement) {
    const previous=text.trimEnd();
    if(previous!==requirement && !previous.endsWith('\n\n'+requirement)) {
      const next=previous?previous+'\n\n'+requirement:requirement;
      if(next.length>24000) {putNotice('放入后将超过 24000 字，请先精简输入框内容。');return;}
      changeText(next);
    }
    document.getElementById('task-prompt')?.focus();
  }
  function repairDraftFor(run,step) {
    return resolveReviewRepairTarget({thread,run,step,enabledRoles,allRoles:snapshot.roles,projectRemoved});
  }
  function conflictFallbackFor(run,step) {
    return resolveAntigravityWriteConflictFallback({
      run,step,projectTeam,enabledRoles,allRoles:snapshot.roles,tools:snapshot.tools,projectRemoved,
    });
  }
  function draftRepair(run,step) {
    const target=repairDraftFor(run,step);
    if(!target?.eligible) return;
    if(!target.roleEnabled || !target.devRole) {
      putNotice(`原开发职位「${target.disabledRoleName}」已停用，请先启用该职位或手动指派其他职位。`);
      return;
    }
    if(text.trim()) {
      putNotice('输入框已有草稿，已保留原内容；可点击「复制修复要求」复制本次修复说明。','info');
      return;
    }
    updateDraft(old=>({...old,text:target.draftText,pluginCommands:[],focus:target.devRole.id,developThenReview:false,quickDevelopReview:false,dispatchPreset:null,supplementTarget:null}));
    requestAnimationFrame(()=>document.getElementById('task-prompt')?.focus());
  }
  async function copyRepairText(repairText) {
    if(typeof repairText!=='string' || !repairText.trim()) throw new Error('没有可复制的修复要求。');
    if(api?.copyDelivery) return api.copyDelivery(repairText);
    if(navigator.clipboard?.writeText) return navigator.clipboard.writeText(repairText);
    throw new Error('当前环境不支持剪贴板复制。');
  }
  function inspect(run,step) {setSearchFocus(null);setVisualFocus(null);setInspected({run,step,panel:'run'});setRailOpen(true);}
  function showFileDiff(run,step,file,location) {
    setSearchFocus(null);
    setVisualFocus(null);
    setInspected(previous=>({run,step,file,location,panel:'diff',diffRevision:(previous.diffRevision || 0)+1}));
    setRailOpen(true);
  }
  function showVerification(run,recordId,reviewContinuation,selectFailedTest) {setSearchFocus(null);setVisualFocus(null);setInspected({run,step:null,panel:'verification',recordId,reviewContinuation,selectFailedTest});setRailOpen(true);}
  function showGitDelivery(run) {setVisualFocus(null);setInspected({run,step:null,panel:'git'});setRailOpen(true);}
  async function saveDelivery(ref) {
    const result=await act('save-delivery',()=>api.saveDeliveryRecord(ref));
    if(result.ok && result.value) putNotice('交付记录已保存。','success');
  }
  function showParallel(run,step=null,recordId) {setVisualFocus(null);setInspected({run,step,panel:'parallel',recordId});setRailOpen(true);}
  function openGitEvidence(run,record) {
    if(record?.panel==='parallel') showParallel(run,null,record.id);
    else if(record?.panel==='delivery') {
      jumpToRun.current={threadId:thread.id,runId:run,delivery:true};
      setInspected({run,step:null,panel:'environment'});setRailOpen(false);
    } else showVerification(run,record?.id);
  }
  async function startParallel(input) {
    const origin=selected;
    const response=await act('parallel',async()=>{
      const next=await api.startParallel({...input,project,threadId:thread?.id || ''});
      if(!input.trialRunId) teamDraftStore.update(draftKey,old=>old===emptyDraft?old:{...old,parallel:null});
      if(selectedRef.current===origin) {setSelected(next.threadId);showParallel(next.runId);}
      await refresh();return next;
    },{report:false});
    if(!response.ok) throw new Error('正在准备上一项并行试改。');
    return response.value;
  }
  function selectEnvironment(run,step) {setVisualFocus(null);setInspected({run,step,panel:'environment'});}
  function openVisual(id) {setVisualFocus(id?{id}:{id:'',open:true});setRailOpen(true);}
  async function submitVisual(input) {
    const origin=selected;
    const response=await act('visual',async()=>{
      const modelOverrides=Object.fromEntries(enabledRoles.filter(role=>Object.hasOwn(overrides,role.id)).map(role=>[role.id,overrides[role.id]]));
      const result=await api.visualSubmit({...input,threadId:thread?.id || '',project,modelOverrides});
      await refresh();
      teamDraftStore.update(draftKey,current=>
        current && current.overrides===overrides ? {...current,overrides:{}} : current
      );
      if(selectedRef.current===origin) {
        setSelected(result.threadId);
        setInspected({run:result.runId,step:null});
        openVisual(result.proposalId);
      }
      return result;
    },{report:false});
    if(!response.ok) throw new Error('上一个操作仍在处理中。');
    return response.value;
  }
  async function submitDiffReview(runId,stepId,selection,proposalId) {
    const threadId=thread?.id;
    const result=await act('review',async()=>{
      const next=await api.reviewDiff({threadId,runId,stepId,selection,proposalId});
      if(selectedRef.current===next.threadId) {
        if(next.proposalId) openVisual(next.proposalId);
        else if(next.stepId) showParallel(next.runId,next.stepId);
        else inspect(next.runId,null);
      }
      await refresh();return next;
    },{report:false});
    if(!result.ok) throw new Error('上一条返工要求正在发送。');
    return result.value;
  }
  async function decideVisual(method,id) {
    const result=await act('visual',async()=>{
      const value=await api[method]({threadId:thread.id,proposalId:id});
      await refresh();
      return value;
    },{report:false});
    if(!result.ok) throw new Error('上一个操作仍在处理中。');
    return result.value;
  }
  function acceptNamedDraft(runId,version) {
    return act('named-draft',async()=>{await api.acceptNamedDraft({threadId:thread.id,runId,version});await refresh();});
  }
  function cancelRun(replanId='') {
    if (!active || !thread) return;
    return act('cancel',async()=>{
      if(replanId && active.id!==replanId) throw new Error('当前任务已更新，请重新选择。');
      await api.cancel({threadId:thread.id,runId:active.id});
      await refresh();
    },{report:!replanId});
  }
  function retry(run,step,previewNote,options={}) {
    if (!thread) return;
    const ids={threadId:thread.id,runId:run.id,stepId:step.id,expectedAttempt:step.attempt || 1,previewNote};
    if(options.chooseModel || options.transfer) {setRetryRequest({ids,run,step,transfer:options.transfer===true});return;}
    if(options.verificationId!==undefined || options.reviewEvidence!==undefined) {
      ids.verificationId=options.verificationId;
      ids.reviewEvidence=options.reviewEvidence;
    }
    if(options.modelOverride!==undefined) {
      ids.modelOverride=options.modelOverride;
    }
    if(options.useProjectConflictFallback===true) ids.useProjectConflictFallback=true;
    return act('retry',async()=>{await api.retry(ids);await refresh();});
  }
  function recheckDelivery(runId,expectedCheckAt,manual) {
    const request={threadId:thread.id,runId};
    if(expectedCheckAt!=null) request.expectedCheckAt=expectedCheckAt;
    if(manual) request.manual=manual;
    return act('delivery',async()=>{await api.recheckDelivery(request);await refresh();});
  }
  function remediateDelivery(runId,stepId,expectedCheckAt,itemId) {
    const request={threadId:thread.id,runId,stepId,expectedCheckAt};
    if(itemId) request.itemId=itemId;
    return act('delivery',async()=>{await api.remediateDelivery(request);await refresh();});
  }
  function verifyCriteria(runId,expectedCheckAt,itemId) {
    return act('delivery',async()=>{await api.verifyCriteria({threadId:thread.id,runId,expectedCheckAt,itemId});await refresh();});
  }
  function openArtifact(threadId,path,proposalId,runId,stepId) {
    return act('open',()=>api.openArtifact({threadId,path,proposalId,runId,stepId}));
  }
  async function submitRetryModel(modelOverride) {
    const method=retryRequest.transfer?'transferRunStep':'retry';
    const result=await act('retry',async()=>{await api[method]({...retryRequest.ids,modelOverride});await refresh();},{report:false});
    if(!result.ok) throw new Error('正在提交这一步，请稍候。');
  }
  function toolsAction(name,id) {
    return act('tool',async()=>{
      if(name==='refreshTools') await api.refreshTools();
      if(name==='setBinary') await api.setBinary(id);
      if(name==='login') await api.login(id);
      catalogs.invalidate(id);
      connectionCatalogs.invalidate(id);
      await refresh();
    });
  }
  async function changeRole(operation,message,report=false) {
    const result=await act('role',async()=>{
      const saved=await operation();
      await refresh();
      putNotice(message,'success');
      return saved;
    },{report});
    return result.ok && (result.value || true);
  }
  const onChat=page==='chat';
  const canRun=Boolean(api?.runExperience && project && !projectRemoved && !relayReadOnly && !waitingForHistory && !historyError && onChat && !free && !settingsOpen);
  const launchTrial=useCallback((runId='')=>{
    setTrialView({project,threadId:thread?.id,runId});
  },[project,thread?.id]);
  const trialActive=Boolean(trialView && canRun && trialView.project===project && trialView.threadId===thread?.id);
  useEffect(()=>{
    if(!trialView)return;
    if(!trialActive)setTrialView(null);
    return ()=>{void api.runExperience({project:trialView.project,action:'release'}).catch(()=>{});};
  },[trialView,trialActive,api]);
  function sendTrialFeedback({text:note,url,runId}) {
    if(!trialActive || !note.trim())return false;
    const source=runId && thread?.runs?.find(r=>r.id===runId);
    const task=source?' · '+String(source.prompt || '').slice(0,80).replace(/[@＠]/g,'').replace(/\s+/g,' '):'';
    const address=url?new URL(url):null;
    const feedback='【运行体验反馈'+task+'】\n请项目经理根据以下实际体验安排改进和复测。\n'+(address?'页面 '+address.origin+address.pathname:'项目 '+projectName(project))+'\n'+note.trim();
    const next=[draft.text,feedback].filter(Boolean).join('\n\n');
    if(next.length>24000)throw new Error('合并后的草稿超过字数上限，请缩短反馈。');
    changeText(next);
    requestAnimationFrame(()=>document.getElementById('task-prompt')?.focus());
    return true;
  }
  const title=settingsOpen?'设置':onChat?(thread?.title || summary?.title || (selected?'任务对话':'新任务')):
    page==='board' && boardRecent?'最近完成':nav.find(item=>item[0]===page)?.[2];
  const emptyChat=!thread?.runs?.length;
  const showPanel=onChat && !free && railOpen && !waitingForHistory;
  const canReturnToOverview=onChat && !settingsOpen && overviewNavigation?.threadId===selected;
  const overviewBack=canReturnToOverview?<Suspense fallback={null}><OverviewBack onClick={returnToOverview}/></Suspense>:null;
  const overviewBackInPanel=narrow && showPanel;
  const validHit=useMemo(()=>hasHistoryOrigin(searchFocus,thread),[searchFocus,thread]);
  const hit=onChat && !settingsOpen && validHit?searchFocus:null;
  useEffect(()=>{
    if(onChat && searchFocus && thread?.id===searchFocus.threadId && !validHit) {
      putNotice('这项搜索结果的轮次、职位或验收记录已更新，请重新搜索。','info');setSearchFocus(null);
    }
  },[onChat,searchFocus,thread,validHit,putNotice]);
  useEffect(()=>{
    if(loaded) refreshFreeHistory();
  },[loaded,free,refreshFreeHistory]);
  async function archiveTeamThread(item,archived=true) {
    if(!api?.threadArchive) return;
    const result=await act('archive-thread:'+item.id,()=>api.threadArchive({threadId:item.id,archived}));
    if(!result.ok) return;
    const name=item.title || '任务对话';
    if(archived) {
      if(selected===item.id) setSelected('');
      setNotice({kind:'success',message:'已归档「'+name+'」',at:Date.now(),
        action:{label:'撤销',testId:'undo-archive',onClick:()=>archiveTeamThread(item,false)}});
    } else {
      putNotice('已恢复「'+name+'」','success');
    }
  }
  async function archiveFreeChat(item,archived=true) {
    if(!api?.chatArchive) return;
    await api.chatArchive({id:item.id,archived});
    refreshFreeHistory();
    const name=item.title || '自由对话';
    if(archived) {
      if(freeId===item.id) setFreeId('');
      setNotice({kind:'success',message:'已归档「'+name+'」',at:Date.now(),
        action:{label:'撤销',testId:'undo-archive',onClick:()=>{archiveFreeChat(item,false).catch(err=>putNotice(briefError(err)));}}});
    } else {
      putNotice('已恢复「'+name+'」','success');
    }
  }
  async function confirmDeleteConversation() {
    if(!deletingDialog) return;
    const dialog=deletingDialog;
    setDeletingDialog(current=>current && {...current,error:''});
    const res=await act('delete-conversation',async()=>{
      if(dialog.kind==='free') {
        await api.chatDelete(dialog.item.id);
        if(freeId===dialog.item.id) setFreeId('');
        refreshFreeHistory();
      } else if(dialog.kind==='team') {
        await api.threadDelete({threadId:dialog.item.id});
        if(selected===dialog.item.id) setSelected('');
      } else if(dialog.kind==='clear-archived') {
        const errors=[];
        let count=0;
        for(const t of archivedTeamThreads) {
          try {
            await api.threadDelete({threadId:t.id});
            if(selected===t.id) setSelected('');
            count++;
          } catch(err) { errors.push((t.title || '任务对话')+'：'+briefError(err)); }
        }
        for(const c of archivedFreeItems) {
          try {
            await api.chatDelete(c.id);
            if(freeId===c.id) setFreeId('');
            count++;
          } catch(err) { errors.push((c.title || '自由对话')+'：'+briefError(err)); }
        }
        refreshFreeHistory();
        if(errors.length) throw new Error('已删除 '+count+' 条，以下 '+errors.length+' 条未能删除：\n'+errors.slice(0,5).join('\n'));
      }
    },{report:false}).catch(err=>({ok:false,error:briefError(err)}));
    if(res?.ok) {
      setDeletingDialog(null);
      putNotice(dialog.kind==='clear-archived'?'已清空归档对话':'已彻底删除对话','success');
    } else if(res?.error) {
      setDeletingDialog(current=>current && {...current,error:res.error});
    }
  }
  const emptyFree=!freeId;
  const home=onChat && !settingsOpen && !waitingForHistory && (free?emptyFree:emptyChat);
  const background=!free && home && registeredProjectGroups.find(group=>group.key===projectTeamKey(project))?.threads.find(item=>item.active);
  const openModels=()=>setProjectModelsModal({source:'toolbar',view:'models'});
  const sendShortcut=snapshot.sendShortcut==='ctrl+enter'?'ctrl+enter':'enter';
  const toggleWaves=next=>{
    const value=typeof next==='boolean'?next:!waves;
    storageWrite('agentdeck:waves',value?'on':'off');
    setWaves(value);
  };
  const rolesView=(settingsOpen || page==='roles')?<Roles roles={snapshot.roles} pending={pending.has('role')} catalogs={catalogs} project={project} team={projectTeam}
    onExperience={projectRemoved?undefined:openExperience}
    teamSources={Object.keys(snapshot.projectTeams || {}).filter(key=>key!==projectTeamKey(project) && !snapshot.removedProjects?.includes(key)).sort()}
    fetchTeamDraft={api?.projectTeamDraft}
    onProjectTeam={api?.saveProjectTeam? (team,modelReview)=>changeRole(()=>api.saveProjectTeam({project,team,modelReview}),'项目团队已保存'):undefined}
    fetchVerification={api?.projectTeamVerification}
    onSave={role=>changeRole(()=>api.saveRole(role),'职位已保存')}
    onCreate={role=>changeRole(()=>api.createRole(role),'职位已创建')}
    onSetEnabled={(id,enabled)=>changeRole(()=>api.setRoleEnabled(id,enabled),enabled?'职位已启用':'职位已停用',true)}/>:null;
  const toolsView=settingsOpen?<Tools quotas={quotas} api={api} version={snapshot.version} userDataDir={snapshot.userDataDir} executablePath={snapshot.executablePath} tools={snapshot.tools} roles={snapshot.roles} checks={snapshot.connectionChecks} compatibility={snapshot.compatibility} catalogs={connectionCatalogs} pending={pending.has('tool')} active={true}
    onCheck={choice=>act('connection:'+choice.provider,()=>api.checkConnection(choice))}
    onCancelCheck={id=>act('cancel-connection:'+id,()=>api.cancelConnection(id))}
    onReading={setReading} onRefresh={()=>toolsAction('refreshTools')} onBinary={id=>toolsAction('setBinary',id)} onLogin={id=>{
      if(id==='codex') setReading(null);
      return toolsAction('login',id);
    }}/>:null;
  const txRef=useRef(null);
  txRef.current={inspect,openVisual,openSource,openAsideOrigin,openDiscussion,captureWorkflow,openArtifact,recheckDelivery,remediateDelivery,verifyCriteria,showVerification,showFileDiff,showParallel,retry,repairDraftFor,conflictFallbackFor,draftRepair,copyRepairText,reuseSupplement,reviseSupplement,sendQueuedSupplement,showGitDelivery,saveDelivery,acceptNamedDraft,openExperience,useSample,pickProject,openProject:id=>act('open',()=>api.openProject(id))};
  const txHandlers=useMemo(()=>({
    onInspect:(...args)=>txRef.current.inspect(...args),
    onVisual:(...args)=>txRef.current.openVisual(...args),
    onSource:(...args)=>txRef.current.openSource(...args),
    onOrigin:(...args)=>txRef.current.openAsideOrigin(...args),
    onDiscuss:(...args)=>txRef.current.openDiscussion(...args),
    onCapture:(...args)=>txRef.current.captureWorkflow(...args),
    onArtifact:(...args)=>txRef.current.openArtifact(...args),
    onRecheck:(...args)=>txRef.current.recheckDelivery(...args),
    onRemediate:(...args)=>txRef.current.remediateDelivery(...args),
    onVerifyCriteria:(...args)=>txRef.current.verifyCriteria(...args),
    onVerification:(...args)=>txRef.current.showVerification(...args),
    onFileDiff:(...args)=>txRef.current.showFileDiff(...args),
    onParallel:(...args)=>txRef.current.showParallel(...args),
    onRetry:(...args)=>txRef.current.retry(...args),
    repairDraftFor:(...args)=>txRef.current.repairDraftFor(...args),
    conflictFallbackFor:(...args)=>txRef.current.conflictFallbackFor(...args),
    onDraftRepair:(...args)=>txRef.current.draftRepair(...args),
    onCopyRepair:(...args)=>txRef.current.copyRepairText(...args),
    onReuseSupplement:(...args)=>txRef.current.reuseSupplement(...args),
    onReviseSupplement:(...args)=>txRef.current.reviseSupplement(...args),
    onSendQueuedSupplement:(...args)=>txRef.current.sendQueuedSupplement(...args),
    onGitDelivery:(...args)=>txRef.current.showGitDelivery(...args),
    onSaveDelivery:(...args)=>txRef.current.saveDelivery(...args),
    onAcceptNamed:(...args)=>txRef.current.acceptNamedDraft(...args),
    onExperience:(...args)=>txRef.current.openExperience(...args),
    onSample:(...args)=>txRef.current.useSample(...args),
    onProject:(...args)=>txRef.current.pickProject(...args),
    onPreview:()=>txRef.current.openVisual(''),
    onOpenProject:(...args)=>txRef.current.openProject(...args),
  }),[]);
  const txDisabled=pending.size>0 || contextBusy;
  const noToolsReady=Boolean(loaded && (snapshot.tools.length || api?.refreshTools) && snapshot.tools.every(t=>!t.available));
  const setupSettings=useRef(false);
  useEffect(()=>{
    if(!setupSettings.current || (settingsOpen && noToolsReady)) return;
    setupSettings.current=false;
    // A login may finish after the user has left this section. Never close
    // another pane, an open dialog or an unrelated settings visit.
    if(!settingsOpen || !document.querySelector('.sc-embedded .tools-content') || document.querySelector('dialog[open]')) return;
    settingsReturnFocus.current=document.querySelector(free?'[data-testid="free-input"]':'#task-prompt');
    closeSettings();
  },[settingsOpen,noToolsReady,free]);
  const sampleActive=Boolean(project && /^(?:sample|示例商城)$/i.test(projectName(project)));
  const firstTask=sampleActive && !snapshot.threads.length && !freeHistory.length;
  const welcomeActions=useMemo(()=>emptyChat && !projectRemoved && !(firstTask && noToolsReady)
    ?<StarterActions onSample={txHandlers.onSample} onProject={txHandlers.onProject} onPreview={txHandlers.onPreview}
      onFree={api?.chatStart?()=>setFree(true):undefined} sampleActive={sampleActive} firstTask={firstTask} disabled={txDisabled}/>
    :null,[emptyChat,projectRemoved,txHandlers,txDisabled,sampleActive,firstTask,noToolsReady]);
  const welcomeOnboarding=noToolsReady && (free?emptyFree:emptyChat && !projectRemoved)
    ?<CliOnboardingCard tools={snapshot.tools} pending={pending.has('tool')} onOpenTools={()=>{setupSettings.current=true;openSettings('tools');}}
      onRefreshTools={api?.refreshTools?()=>toolsAction('refreshTools'):undefined}
      onLoginTool={api?.login?async id=>{
        if(id==='codex') setReading(null);
        const result=await toolsAction('login',id);
        if(result.ok) putNotice('已打开官方登录，完成后请重新检测。','success');
      }:undefined}/>
    :null;
  const freeSidebarView=onChat && free && !settingsOpen ? <Suspense fallback={null}><FreeSidebar
    items={freeHistory} projects={registeredProjectGroups}
    selectedId={freeId} selectedProject={freeProject}
    focusArchivedRequest={archiveJump.free}
    onSelect={(id,proj)=>{setFreeId(id);setFreeProject(proj||'');setSideOpen(false);}}
    onSelectProject={proj=>setFreeProject(proj||'')}
    onNew={proj=>{setFreeProject(proj||'');setFreeId('');setSideOpen(false);requestAnimationFrame(()=>document.querySelector('[data-testid=free-input]')?.focus());}}
    onAddProject={async()=>{
      if(!api?.selectProject) return;
      const dir=await api.selectProject();
      if(dir){setFreeProject(dir);await refresh();}
    }}
    onRename={async(id,title)=>{
      await api.chatRename({id,title});
      refreshFreeHistory();
    }}
    onArchive={archiveFreeChat}
    onDelete={item=>setDeletingDialog({kind:'free',item,error:''})}
  /></Suspense> : null;
  const labs=snapshot.labs || {deviceCollaboration:true,longGoals:true};
  const showDeviceShortcut=Boolean(labs.deviceCollaboration || relayInfo);
  const showLongGoals=Boolean(snapshot.features?.longGoals===true && labs.longGoals);
  return <HistoryHitContext.Provider value={hit}><ProviderDirectoryContext.Provider value={snapshot.tools}><div className={'app-layout studio'+(showPanel&&!settingsOpen?' with-inspector':'')+(settingsOpen?' show-settings':'')+(collapsed?' nav-collapsed':'')+(home?' studio-home':'')}>
    <Wave visible={waves && onChat && !settingsOpen && loaded && snapshot.windowVisible!==false} still={!home}/>
    <div className="brand"><Mark/><span>AgentDeck</span>
      <button type="button" className="icon-btn" data-testid="collapse-sidebar" aria-controls="workspace-nav"
        aria-expanded={!collapsed} title={collapsed?'展开侧栏':'收起侧栏'} onClick={()=>setCollapsed(value=>!value)}><Icon name="sidebar" size={17}/></button>
    </div>
    <Sidebar relayStates={snapshot.relayStates} page={settingsOpen?'settings':page} selected={selected} project={projectRemoved?snapshot.project:project} activeProject={snapshot.project}
      selectedProjects={snapshot.selectedProjects} removedProjects={snapshot.removedProjects} pinnedProjects={snapshot.pinnedProjects} groups={registeredProjectGroups} archivedThreads={archivedTeamThreads} focusArchivedRequest={archiveJump.team} onSwitchProject={path=>changeProject(()=>api.switchProject(path))}
      threads={activeTeamThreads} online={snapshot.tools.some(t=>t.available)} onPage={navigate} onPreloadPage={preloadPage} onNewProject={newProjectChat} onAddProject={pickProject} onThread={selectThread} onArchiveThread={api?.threadArchive?archiveTeamThread:undefined} onDeleteThread={api?.threadDelete?item=>setDeletingDialog({kind:'team',item,error:''}):undefined} onTools={()=>navigate('tools')}
      onSettings={openSettings} onPinProject={pinProject} onViewProjectTasks={viewProjectTasks} onViewProjectModels={viewProjectModels} onRemoveProject={setRemovingProject} actionButtonsRef={sidebarActionButtons} open={sideOpen} onClose={()=>setSideOpen(false)} freeView={freeSidebarView}>
      {loaded && !free && !projectRemoved && <TeamStrip roles={enabledRoles} overrides={overrides} thread={onChat && !settingsOpen?thread:null}
        project={project} active={onChat && !settingsOpen?active:null} background={background} onThread={selectThread}
        catalogs={catalogs} onModels={onChat && !settingsOpen?openModels:null}
        onInspect={(run,step)=>{setSideOpen(false);inspect(run,step);}} onRoles={()=>navigate('roles')}/>}
    </Sidebar>
    <main className="main-pane">
      <header className="topbar">
        <button type="button" className="icon-btn side-menu" title="打开导航" aria-label="打开导航" onClick={()=>setSideOpen(true)}><Icon name="menu"/></button>
        {settingsOpen && <button ref={settingsBack} type="button" className="icon-btn" title="返回 (Esc)" aria-label="返回上一页" data-testid="settings-back" onClick={closeSettings}><Icon name="back" size={17}/></button>}
        {!overviewBackInPanel && overviewBack}
        {onChat&&!settingsOpen&&api?.chatStart&&<div className="chat-modes" role="group" aria-label="对话模式">
          <button type="button" data-testid="mode-free" aria-pressed={free} onClick={()=>setFree(true)}><Icon name="messages" size={14}/>自由对话</button>
          <button type="button" data-testid="mode-team" aria-pressed={!free} onClick={()=>setFree(false)}><Icon name="roles" size={14}/>团队协作</button>
        </div>}
        <div className="top-title">{(!free||settingsOpen)&&<>{onChat && !settingsOpen && project && <span className="breadcrumb" title={project}><span>{projectName(project)}</span><Icon name="chevron" size={12}/></span>}<h1 title={title}>{hit?.scope==='thread'?<Origin hit={hit} record={thread}/>:title}</h1></>}</div>
        <button type="button" className="icon-btn studio-new" data-testid="new-thread" onClick={composeNew}
          title="新对话 (Ctrl+N)" aria-label="新对话" aria-keyshortcuts="Control+N"><Icon name="compose" size={17}/></button>
        {onChat && !settingsOpen && <>
          <ToolMeters roles={snapshot.roles} quotas={quotas} api={api} tools={snapshot.tools} reading={reading} onReading={setReading}
            pending={pending.has('tool')} checks={snapshot.connectionChecks} catalogs={catalogs} onTools={()=>navigate('tools')}/>
          <button type="button" className="icon-btn studio-wave-toggle" data-testid="toggle-wave" aria-pressed={waves}
            title={waves?'关闭点阵波浪':'开启点阵波浪'} onClick={()=>toggleWaves()}><Icon name="wave" size={17}/></button>
        </>}
        {onChat && !free && !settingsOpen && <span className="topbar-sep" aria-hidden="true"/>}
        {onChat && !free && !settingsOpen && project && !projectRemoved && api?.deviceControl && showDeviceShortcut && <Button ref={deviceButtonRef}
          className="inspector-btn device-shortcut" variant="secondary" size="sm" data-testid="devices-button"
          aria-label="设备协作与任务交接" title="设备协作与任务交接" aria-haspopup="dialog" aria-expanded={projectModelsModal?.view==='devices'}
          onClick={()=>setProjectModelsModal({source:'toolbar',view:'devices'})} icon={<Icon name="screen" size={16}/>}>
          <span className="device-shortcut-label">设备协作</span></Button>}
        {onChat && !free && !settingsOpen && <Button ref={projectModelsButtonRef} className={'inspector-btn project-models-btn'+(toolbarModelsOpen?' is-on':'')} variant="secondary" size="sm"
          aria-label="查看当前项目模型配置" title="查看当前项目模型配置"
          aria-haspopup="dialog" aria-expanded={toolbarModelsOpen} data-testid="project-models-button"
          onClick={openModels} icon={<Icon name="tune" size={17}/>}>项目模型</Button>}
        {canRun && <button type="button" className="trial-entry" data-testid="run-experience" aria-label="运行体验" aria-haspopup="dialog"
          title={'运行体验 · '+projectName(project)} onClick={()=>launchTrial()}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M4 2.7a.8.8 0 0 1 1.21-.69l8.1 5.3a.82.82 0 0 1 0 1.38L5.21 14A.8.8 0 0 1 4 13.3Z"/></svg>
          <span>运行体验</span></button>}
        {onChat && !free && !settingsOpen && <Button className={'inspector-btn'+(railOpen?' is-on':'')} variant="secondary" size="sm"
          aria-label={railOpen?'收起项目面板':'展开环境、执行、预览和差异'} title={railOpen?'收起项目面板':'展开环境、执行、预览和差异'}
          aria-pressed={railOpen} data-testid="toggle-inspector" onClick={()=>setRailOpen(v=>!v)} icon={<Icon name="sidebar" size={16}/>}>项目面板</Button>}
        {page==='board' && !boardRecent && !settingsOpen && <Button className="inspector-btn" variant="secondary" size="sm"
          aria-label="最近完成" data-testid="task-board-completed" onClick={()=>setBoardRecent(true)} icon={<Icon name="clock" size={16}/>}>最近完成</Button>}
      </header>
      <EventReminder api={api} history={history} project={reminderProject} signal={snapshot.eventNotice}
        visible={loaded && !!(snapshot.features?.eventSync || snapshot.features?.publicEventSync) && snapshot.windowVisible!==false && !settingsOpen && !notice &&
          !sideOpen && !retryRequest && !discussion && !removingProject && !projectModelsModal && !experienceDialog &&
          !snapshot.removedProjects?.includes(projectTeamKey(reminderProject))}
        inbox={page==='board' && !boardRecent?visibleInbox:null}/>
      {notice && <div className={'notice '+notice.kind} role={notice.kind==='error'?'alert':'status'} data-testid="workbench-notice"><span>{notice.message}</span>{notice.action && <button type="button" className="subtle small-button" data-testid={notice.action.testId} onClick={()=>{const fn=notice.action.onClick;setNotice(null);fn();}}>{notice.action.label}</button>}<button type="button" className="icon-btn" title="关闭提示" aria-label="关闭提示" data-testid="dismiss-notice" onClick={()=>setNotice(null)}><Icon name="close" size={14}/></button></div>}
      {settingsOpen && <div className="appearance-page-slot" data-testid="settings-page"><ErrorBoundary title="设置页面出现异常" resetKey={settingsOpen}><Suspense fallback={<div className="loading" role="status">正在打开设置…</div>}><SettingsCenter
        api={api}
        appearance={snapshot.appearance || api?.initialAppearance} onAppearanceChange={changeAppearance}
        closeBehavior={snapshot.closeBehavior} onCloseBehavior={api?.setCloseBehavior?value=>act('closeBehavior',()=>api.setCloseBehavior(value)):null}
        savingClose={pending.has('closeBehavior')}
        sendShortcut={sendShortcut} onSendShortcut={api?.setSendShortcut?value=>act('sendShortcut',()=>api.setSendShortcut(value)):null}
        savingShortcut={pending.has('sendShortcut')}
        waves={waves} onWavesChange={toggleWaves}
        startupPreference={snapshot.startupPreference}
        onStartupChange={api?.setStartupPreference?enabled=>act('startupPreference',()=>api.setStartupPreference(enabled)):null}
        nightPower={snapshot.nightPower}
        labs={labs}
        onLabsChange={api?.setLabsPreferences?patch=>act('labs:'+Object.keys(patch || {}).sort().join(','),()=>api.setLabsPreferences(patch)):null}
        savingLabs={{deviceCollaboration:pending.has('labs:deviceCollaboration'),longGoals:pending.has('labs:longGoals')}}
        version={snapshot.version} buildId={snapshot.buildId} userDataDir={snapshot.userDataDir} databasePath={snapshot.databasePath} executablePath={snapshot.executablePath}
        projects={registeredProjectGroups}
        onOpenProject={group=>viewProjectModels(group)}
        onAddProject={pickProject}
        rolesView={rolesView}
        toolsView={toolsView}
        roles={snapshot.roles}
        project={project}
        sectionRequest={settingsSectionRequest}
        onOpenDataDir={api?.openDataDir?()=>act('openDataDir',()=>api.openDataDir()):null}
        archivedTeamCount={archivedTeamThreads.length}
        archivedFreeCount={archivedFreeItems.length}
        onOpenArchivedTeam={()=>{setSettingsOpen(false);setFree(false);setPage('chat');setArchiveJump(v=>({...v,team:v.team+1}));}}
        onOpenArchivedFree={()=>{setSettingsOpen(false);setFree(true);setPage('chat');setArchiveJump(v=>({...v,free:v.free+1}));}}
        onClearArchived={(api?.threadDelete || api?.chatDelete)?()=>setDeletingDialog({kind:'clear-archived',error:''}):undefined}
      /></Suspense></ErrorBoundary></div>}
      <div className="workbench-body" hidden={settingsOpen}>
      <ErrorBoundary title="当前页面出现异常" resetKey={`${page}:${free?'free':'team'}:${freeId}:${selected}`}
        onHome={()=>{setFree(false);selectThread('');}}>
      <Suspense key={page} fallback={<div className="loading" role="status">正在载入页面…</div>}>
      {!loaded && api ? <div className="loading" role="status">{notice?.kind==='error'?<button type="button" className="subtle small-button" onClick={()=>refresh().catch(error=>putNotice(briefError(error)))}>重新载入工作区</button>:'正在载入工作区…'}</div>
        :onChat&&free?<FreeChat api={api} tools={snapshot.tools} id={freeId} onSelect={setFreeId}
          draftStore={freeDraftStore} project={snapshot.project}
          selectedProject={freeProject} onSelectProject={setFreeProject}
          projects={registeredProjectGroups} sendShortcut={sendShortcut}
          quotas={quotas} codexReading={reading}
          onboarding={welcomeOnboarding}
          onManageSkills={()=>openSettings('skills')}
          onHistoryChange={refreshFreeHistory}
          onArchive={api?.chatArchive?archiveFreeChat:undefined}
          onProject={async path=>{
            const dir=await (path==='$pick'?api.selectProject():api.switchProject(path));
            if(!dir)return '';
            await refresh();
            return dir;
          }}
          threads={snapshot.threads}
          onOpenTask={threadId=>{setFree(false);selectThread(threadId);}}
          onConvert={async input=>{
            const next=await api.chatConvert(input);
            await refresh();
            setFree(false);
            selectThread(next.threadId);
          }}/>
        :onChat && waitingForHistory?<div className="history-read-status" role={historyError?'alert':'status'} data-testid="chat-history-loading">
          <span>{historyError || (historyView.id===selected && historyView.missing?'找不到这条对话。':'正在读取对话…')}</span>
          {(historyError || historyView.missing) && <button type="button" className="subtle small-button" data-testid="chat-history-retry" onClick={()=>history.fetchDetail()}>重新读取</button>}
        </div>:onChat?<div className={'chat-workspace'+(emptyChat?' is-empty':'')}>
        {historyError && <div className="notice error" role="alert"><span>{historyError}</span><button type="button" data-testid="chat-history-retry" onClick={()=>history.fetchDetail()}>重新读取</button></div>}
        {relayInfo && <div className="notice info project-relay-notice" role="status" data-testid="chat-relay-state">
          <span><strong>{relayInfo[0]}</strong> · {relayInfo[1]}
            {relayOwner && <span data-testid="chat-relay-owner"> 请在原交接项目「{relayOwner}」核对。</span>}
          </span>
          {api?.deviceControl && <button type="button" className="subtle small-button" data-testid="chat-relay-open"
            onClick={()=>setProjectModelsModal({source:'toolbar',view:'devices',relayOwner})}>{relayOwner?'查看原项目':'设备协作'}</button>}
        </div>}
        {thread?.archivedAt>0 && <div className="archived-banner" role="status" data-testid="team-archived-banner">
          <span><Icon name="archive" size={14}/>此对话已归档。发送新任务或点击右侧按钮可恢复到项目列表。</span>
          {api?.threadArchive && <button type="button" className="subtle small-button" data-testid="team-unarchive-banner"
            disabled={pending.has('archive-thread:'+thread.id)} onClick={()=>archiveTeamThread(thread,false)}>取消归档</button>}
        </div>}
        <RunStatusBar thread={thread} project={project} onInspect={txHandlers.onInspect} onVerification={txHandlers.onVerification}/>
        <Transcript onRunExperience={canRun?launchTrial:undefined} relayReadOnly={relayReadOnly} thread={thread} visible={!settingsOpen} onInspect={txHandlers.onInspect} onVisual={txHandlers.onVisual} onSource={txHandlers.onSource} onCapture={txHandlers.onCapture} onArtifact={txHandlers.onArtifact} onRecheck={txHandlers.onRecheck} onRemediate={txHandlers.onRemediate} onVerification={txHandlers.onVerification} onFileDiff={txHandlers.onFileDiff} onParallel={txHandlers.onParallel} onRetry={txHandlers.onRetry} repairDraftFor={txHandlers.repairDraftFor} conflictFallbackFor={txHandlers.conflictFallbackFor} onDraftRepair={txHandlers.onDraftRepair} onCopyRepair={txHandlers.onCopyRepair} onReuseSupplement={txHandlers.onReuseSupplement}
          welcomeActions={welcomeActions}
          onboarding={welcomeOnboarding}
          onOrigin={txHandlers.onOrigin} onDiscuss={api?.askAside?txHandlers.onDiscuss:undefined} canTrial={Boolean(api?.startParallel && !active)}
          onExperience={projectRemoved?undefined:txHandlers.onExperience} experienceRevision={experienceRevision}
          onReviseSupplement={api?.reviseRunSupplement?txHandlers.onReviseSupplement:undefined} onSendQueuedSupplement={api?.sendQueuedSupplement?txHandlers.onSendQueuedSupplement:undefined}
          onVerifyCriteria={api?.verifyCriteria?txHandlers.onVerifyCriteria:undefined}
          canTransfer={Boolean(api?.transferRunStep)} onGitDelivery={api?.gitDeliveryPreview?txHandlers.onGitDelivery:undefined}
          onCopyDelivery={api?.copyDelivery} onSaveDelivery={api?.saveDeliveryRecord?txHandlers.onSaveDelivery:undefined}
          onAcceptNamed={api?.acceptNamedDraft?txHandlers.onAcceptNamed:undefined} pending={pending.size>0 || contextBusy || projectRemoved}/>
        {projectRemoved?<div className="notice info" role="status" data-testid="removed-project-history">
          <span>此项目已从工作台删除。重新选择项目文件夹后可继续派活。</span><button type="button" className="subtle small-button" onClick={pickProject}>选择项目</button>
        </div>:<>
        {draft.pluginCommands?.length>0 && <div className="draft-command-refs" aria-label="草稿引用的插件">{draft.pluginCommands.map(ref=><button key={ref.pluginId+'/'+ref.commandId} type="button" title={'移除来源标记，保留草稿文字 · '+ref.name} onClick={()=>updateDraft(old=>({...old,pluginCommands:old.pluginCommands.filter(item=>item!==ref)}))}><Icon name="stack" size={13}/>{ref.name}<Icon name="close" size={12}/></button>)}</div>}
        <Composer text={text} setText={changeText} roles={enabledRoles} project={project} activeRun={active} pending={pending.size>0 || contextBusy} onSend={send} onSupplement={api.addRunSupplement?sendSupplement:undefined} onCancel={()=>cancelRun()} onProject={pickProject} resetKey={draftKey} catalogs={catalogs} modelRole={modelRole} overrides={overrides} onModelRole={id=>updateDraft(old=>({...old,focus:id}))} onProfile={selectProfile}
          onQueue={api?.sendQueuedSupplement?()=>sendSupplement('next'):undefined} onSteer={api?.steerRunSupplement?(id,attempt)=>sendSupplement('steer',id,attempt):undefined}
          developThenReview={draft.developThenReview} dispatchPreset={draft.dispatchPreset}
          explicitAccess={draft.explicitAccess || 'auto'} onExplicitAccess={explicitAccess=>updateDraft(old=>({...old,explicitAccess}))}
          supplementTarget={draft.supplementTarget} onSupplementTarget={supplementTarget=>updateDraft(old=>({...old,supplementTarget}))}
          onAskAside={api?.askAside && active?()=>askAside(active.id,text,{fromComposer:true}):undefined}
          acceptance={draft.acceptance} onAcceptance={acceptance=>updateDraft(old=>({...old,acceptance}))}
          quickDevelopReview={Boolean(draft.quickDevelopReview && !draft.pluginCommands?.length)} onClearQuickDevelopReview={()=>updateDraft(old=>({...old,quickDevelopReview:false,developThenReview:false,localSummary:false}))}
          localSummary={Boolean(draft.localSummary)} onLocalSummary={value=>updateDraft(old=>({...old,localSummary:value}))}
          hasPluginCommands={Boolean(draft.pluginCommands?.length)} preReviewConfigured={Boolean(projectTeam?.autoReviewTest && projectTeam?.autoReviewTiming==='before-review')}
          tools={snapshot.tools} mentionRoles={snapshot.roles} projectTeam={projectTeam} thread={thread} continuesNamedDraft={continuesNamedDraft}
          onFiles={api?.selectProjectFiles?()=>act('pick-files',()=>api.selectProjectFiles({threadId:thread?.id,project})):null}
          sendShortcut={sendShortcut}
          noToolsBlocked={noToolsReady && snapshot.threads.length===0 && !draft.pluginCommands?.length}
          api={api}
          skillIds={draft.skillIds || []}
          onSkillIds={skillIds=>updateDraft(old=>({...old,skillIds}))}
          onManageSkills={()=>openSettings('skills')}
          parallelDraft={draft.parallel} onParallelDraft={parallel=>updateDraft(old=>({...old,parallel}))} onParallelStart={startParallel}/>
        </>}
      </div>:page==='search'?<HistorySearch api={api} threads={snapshot.threads} filters={searchFilters} onFilters={updateSearchFilters} onOpen={openSearchHit} lastOpened={lastSearchHit}
        visible={!settingsOpen && page==='search'} focusRequest={searchRequest} revision={historyView.searchRevision}/>:page==='automations'?<Automations key={automationVisit} goalRevision={snapshot.threads} automations={snapshot.automations} roles={snapshot.roles} project={project} workflowTemplates={snapshot.workflows || []} plugins={snapshot.plugins || []} onOpenPack={id=>openSource('packs',id)} initialCommand={initialCommand} onConsumeCommand={consumeCommand} initialWorkflow={initialWorkflow} onOpenThread={openExecution} onOpenWorkflow={id=>openSource('workflows',id)} focusRuleId={pageTarget} api={api} startupPreference={snapshot.startupPreference} onStartupChange={enabled=>api.setStartupPreference(enabled)}
        nightPower={(labs.longGoals || snapshot.nightPower?.active)?snapshot.nightPower:null} onOpenOverviewTask={openOverviewExecution} onOpenOriginalReview={openOriginalReview} initialOverview={overviewNavigation?.view} showOverview={showAutomationOverview}
        tools={snapshot.tools} checks={snapshot.connectionChecks} catalogs={connectionCatalogs}/>
        :page==='workflows'?<Workflows trial={showLongGoals} workflows={snapshot.workflows || []} project={project} automations={snapshot.automations} focusId={pageTarget} onOpenThread={openExecution} onOpenPack={id=>openSource('packs',id)} onAutomate={automateWorkflow} api={api}/>
        :page==='plugins'?<Plugins plugins={snapshot.plugins} packs={snapshot.packs || []} workflows={snapshot.workflows || []} tools={snapshot.tools} roles={snapshot.roles} project={project} api={api} focusPluginId={pageTarget} focusPackId={packTarget} onOpenWorkflow={id=>openSource('workflows',id)} onCompose={composePlugin} onAutomate={automatePlugin}/>
        :page==='board'?<TaskBoard api={api} features={snapshot.features} revision={snapshot.revision} threads={snapshot.threads} projectGroups={registeredProjectGroups} onOpen={openBoardRow}
          previews={boardPreviews} onPreviewsChange={setBoardPreviews} onInboxChange={setVisibleInbox}
          onOpenReceipt={(row,recordId,selectFailedTest)=>{
            selectThread(row.threadId);
            showVerification(row.runId,recordId,undefined,selectFailedTest);
          }}
          onRetryStep={api?.retry?retryBoardStep:undefined}
          onOpenConflictDiff={openConflictDiff}
          onSupplementReview={openSupplementReview}
          onContinueFallback={continueBoardFallback}
          onReReview={reReviewBoardTask} reReviewPending={pending.has('re-review')}
          pending={pending.has('retry')}
          project={resolvedBoardProject} onProjectChange={setBoardProject} status={boardStatus} onStatusChange={next=>setBoardStatus(normalizeBoardStatus(next))}
          recent={boardRecent} recentProject={resolvedBoardRecentProject} onRecentProjectChange={setBoardRecentProject}
          recentSort={boardRecentSort} onRecentSortChange={changeBoardRecentSort}
          onBack={()=>setBoardRecent(false)} visible={!settingsOpen}/>
        :page==='roles'?rolesView
        :<Tools quotas={quotas} api={api} version={snapshot.version} userDataDir={snapshot.userDataDir} executablePath={snapshot.executablePath} tools={snapshot.tools} roles={snapshot.roles} checks={snapshot.connectionChecks} compatibility={snapshot.compatibility} catalogs={connectionCatalogs} pending={pending.has('tool')} active={!settingsOpen}
          onCheck={choice=>act('connection:'+choice.provider,()=>api.checkConnection(choice))}
          onCancelCheck={id=>act('cancel-connection:'+id,()=>api.cancelConnection(id))}
          onReading={setReading} onRefresh={()=>toolsAction('refreshTools')} onBinary={id=>toolsAction('setBinary',id)} onLogin={id=>{
            if(id==='codex') setReading(null);
            return toolsAction('login',id);
          }}/>}
      </Suspense>
      </ErrorBoundary>
      </div>
    </main>
    {showPanel && <><button type="button" className="inspector-shade" aria-label="收起详情面板" onClick={()=>setRailOpen(false)}/>
      <ErrorBoundary title="详情面板出现异常" resetKey={thread?.id || project}>
      <Suspense fallback={null}>
      <ProjectPanel key={thread?.id || project} project={project} thread={thread} runId={inspected.run} stepId={inspected.step} inspectRequest={inspected} roles={enabledRoles} visualFocus={visualFocus} onVisualSubmit={submitVisual} onVisualAccept={id=>decideVisual('visualAccept',id)} onVisualDiscard={id=>decideVisual('visualDiscard',id)} onRetry={retry} onClose={()=>setRailOpen(false)}
        initialChoice={panelChoice && panelChoice.project===project && panelChoice.thread===thread?.id ? panelChoice : null}
        onTabSelect={(tab,proposalId)=>setPanelChoice({project,thread:thread?.id,tab,proposalId})}
        onReview={api?.reviewDiff?submitDiffReview:undefined} onOpenVerification={openGitEvidence} overviewBack={overviewBackInPanel && overviewBack}
        environment={<EnvironmentPanel project={project} thread={thread} runId={inspected.run} stepId={inspected.step} plannedRole={plannedRole} plannedProfile={plannedProfile}
          tools={snapshot.tools} busy={Boolean(active || contextBusy)} onSelect={selectEnvironment} refresh={refresh}/>}>
        <Inspector project={project} thread={thread} runId={inspected.run} stepId={inspected.step} originalReview={inspected.originalReview} openSupplementReview={Boolean(inspected.openSupplementReview)}
          onInspect={txHandlers.onInspect} onOpenProject={txHandlers.onOpenProject} onArtifact={txHandlers.onArtifact} onRetry={txHandlers.onRetry} repairDraftFor={txHandlers.repairDraftFor} conflictFallbackFor={txHandlers.conflictFallbackFor} onDraftRepair={txHandlers.onDraftRepair} onCopyRepair={txHandlers.onCopyRepair} onVerification={txHandlers.onVerification} pending={pending.size>0 || contextBusy} onClose={()=>setRailOpen(false)}/>
      </ProjectPanel></Suspense></ErrorBoundary></>}
    <Suspense fallback={null}>
    {retryRequest && <RetryModelDialog request={retryRequest} tools={snapshot.tools} checks={snapshot.connectionChecks}
      catalogs={catalogs} onSubmit={submitRetryModel} onClose={()=>setRetryRequest(null)}/>}
    {discussionRun && discussion.trial && <ParallelStart value={discussion.trial} discussion={discussionRun}
      onChange={trial=>setDiscussion(current=>current && {...current,trial})} roles={enabledRoles} tools={snapshot.tools}
      catalogs={catalogs} project={project} onStart={startParallel} onClose={()=>setDiscussion(null)}/>}
    {discussionRun && !discussion.trial && <RoundQuestionDialog run={discussionRun} replan={discussion.replan}
      onStop={()=>cancelRun(discussionRun.id)} onAsk={(question,afterStop)=>askAside(discussionRun.id,question,{afterStop})}
      onClose={()=>setDiscussion(null)}/>}
    {removingProject && <PluginDialog title={'删除项目「'+removingProject.name+'」？'} testId="remove-project-dialog" busy={pending.has('remove-project')}
      onClose={()=>setRemovingProject(null)} actions={<>
        <button type="button" className="subtle" disabled={pending.has('remove-project')} onClick={()=>setRemovingProject(null)} data-testid="cancel-project-remove">取消</button>
        <button type="button" className="plugin-danger-button" disabled={pending.has('remove-project')} onClick={removeProject} data-testid="confirm-project-remove">删除项目</button>
      </>}>
      <p>{removingProject.path}</p>
      <p>项目会从左侧列表移除，关联自动化会暂停。本机项目文件和历史对话会保留。重新选择该文件夹可恢复项目。</p>
      {removingProject.error && <p className="plugin-error" data-testid="project-remove-error" role="alert">{removingProject.error}</p>}
    </PluginDialog>}
    {deletingDialog && <PluginDialog
      title={deletingDialog.kind==='clear-archived'?'清空所有已归档对话？':'彻底删除「'+(deletingDialog.item?.title || '未命名对话')+'」？'}
      testId="delete-conversation-dialog" busy={pending.has('delete-conversation')}
      onClose={()=>setDeletingDialog(null)} actions={<>
        <button type="button" className="subtle" disabled={pending.has('delete-conversation')} onClick={()=>setDeletingDialog(null)} data-testid="cancel-conversation-delete">取消</button>
        <button type="button" className="plugin-danger-button" disabled={pending.has('delete-conversation')} onClick={confirmDeleteConversation} data-testid="confirm-conversation-delete">彻底删除</button>
      </>}>
      <p>{deletingDialog.kind==='clear-archived'
        ?`将永久删除 ${archivedTeamThreads.length} 条团队对话和 ${archivedFreeItems.length} 条自由对话。此操作无法撤销；仍在进行中或存在未决草稿/交接锁定的对话会被跳过。`
        :'对话记录会从本机数据库中永久删除且无法恢复。如果只是想整理列表，建议改用「归档」。'}</p>
      {deletingDialog.error && <p className="plugin-error" data-testid="conversation-delete-error" role="alert" style={{whiteSpace:'pre-line'}}>{deletingDialog.error}</p>}
    </PluginDialog>}
    {(()=>{
      if(!projectModelsModal) return null;
      const fromSidebar=projectModelsModal.source==='sidebar';
      if(!fromSidebar && (!onChat || settingsOpen)) return null;
      const modalProject=fromSidebar?projectModelsModal.project:projectModelsModal.relayOwner || project;
      const modalKey=fromSidebar?projectModelsModal.key:projectTeamKey(modalProject);
      const modalRemoved=snapshot.removedProjects?.includes(modalKey)===true;
      const modalTeam=snapshot.projectTeams?.[modalKey];
      const modalOverrides=fromSidebar?(onChat && !settingsOpen && modalKey===projectTeamKey(project)?overrides:{}):overrides;
      const modalCatalogs=fromSidebar?sidebarModelCatalogs:catalogs;
      if(projectModelsModal.view==='devices' && modalProject && !modalRemoved)
        return <DeviceControl key={modalKey} api={api} project={modalProject}
          runId={modalKey===projectTeamKey(project)?thread?.runs?.at(-1)?.id:undefined}
          projectHandoff={snapshot.features?.projectHandoff===true && !snapshot.features?.handoff}
          onClose={closeProjectModelsModal}/>;
      if(projectModelsModal.view==='models') {
        return <ProjectModelsDialog key={modalRemoved?'removed':modalKey}
          projectHandoff={snapshot.features?.projectHandoff===true && !snapshot.features?.handoff}
          project={modalProject} projectRemoved={modalRemoved} roles={snapshot.roles} team={modalTeam} catalogs={modalCatalogs} overrides={modalOverrides}
          onOpenTeam={api?.saveProjectTeam && modalProject && !modalRemoved?()=>setProjectModelsModal(old=>old?{...old,view:'team'}:null):undefined}
          onPickProject={!fromSidebar && (!modalProject || modalRemoved)?()=>{setProjectModelsModal(null);pickProject();}:undefined}
          onClose={closeProjectModelsModal}/>;
      }
      if(projectModelsModal.view==='team' && modalProject && !modalRemoved) {
        return <ProjectTeam key={modalProject} project={modalProject}
          onExperience={openExperience}
          roles={snapshot.roles} team={modalTeam} catalogs={modalCatalogs}
          teamSources={Object.keys(snapshot.projectTeams || {}).filter(key=>key!==modalKey && !snapshot.removedProjects?.includes(key)).sort()}
          fetchTeamDraft={api?.projectTeamDraft}
          onSave={(team,modelReview)=>changeRole(()=>api.saveProjectTeam({project:modalProject,team,modelReview}),'项目团队已保存')}
          fetchVerification={api?.projectTeamVerification}
          onClose={closeProjectModelsModal}/>;
      }
      return null;
    })()}
    {experienceDialog && <ProjectExperience {...experienceDialog} api={api} onClose={closeExperience}
      onSource={({threadId,runId})=>{closeExperience();openExecution(threadId,runId);}}/>}
    {trialActive && <RunExperience api={api} {...trialView} onClose={()=>setTrialView(null)} onFeedback={sendTrialFeedback}/>}
    {workflowPreview && <WorkflowCapture preview={workflowPreview} onPreview={api.previewWorkflow} onClose={()=>setWorkflowPreview(null)} onSave={saveWorkflow}/>}
    </Suspense>
  </div></ProviderDirectoryContext.Provider></HistoryHitContext.Provider>;
}

createRoot(document.getElementById('root')).render(<ErrorBoundary title="工作台界面异常"><App/></ErrorBoundary>);
