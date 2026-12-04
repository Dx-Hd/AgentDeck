import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName} from './components.jsx';
import {historyTime} from './sidebar-history.mjs';
import './task-board.css';

const statuses={attention:'失败待处理',review:'待验收',adopt:'待采纳',running:'执行中',queued:'排队中'};
const actionable=new Set(['attention','review','adopt']);
const projectKey=path=>path.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();
const cleanError=error=>String(error?.message || error || '无法读取任务看板。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');

export default function TaskBoard({api=window.agentDeck,revision=0,threads=[],onOpen,recent,recentProject,onRecentProjectChange,onBack,visible=true}) {
  const [rows,setRows]=useState(null);
  const [error,setError]=useState('');
  const [project,setProject]=useState('');
  const [status,setStatus]=useState('');
  const [completed,setCompleted]=useState(null);
  const request=useRef(null);

  useEffect(()=>{
    setError('');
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
          const result=recent?await api.taskBoard({view:'completed',project:recentProject}):await api.taskBoard();
          if(live) {
            if(recent) setCompleted({project:recentProject,rows:result});
            else setRows(result);
            setError('');
          }
        } catch(cause) {
          if(live) setError(cleanError(cause));
        } finally {
          reading=false;
          if(outdated) schedule();
        }
      },Math.max(0,lastRead+800-Date.now()));
    }
    request.current=schedule;
    return ()=>{live=false;clearTimeout(timer);request.current=null;};
  },[api,recent,recentProject,visible]);
  useEffect(()=>{request.current?.();},[api,recent,recentProject,revision,visible]);

  const selectedProject=recent?recentProject:project;
  const projects=useMemo(()=>{
    const available=new Map();
    for(const row of (recent?threads:rows) || []) if(row.project) available.set(projectKey(row.project),row.project);
    if(selectedProject && !available.has(projectKey(selectedProject))) available.set(projectKey(selectedProject),selectedProject);
    return [...available.entries()].sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
  },[recent,rows,selectedProject,threads]);
  const groups=useMemo(()=>{
    const byStatus=Object.fromEntries(Object.keys(statuses).map(value=>[value,[]]));
    for(const row of rows || []) {
      if(!project || projectKey(row.project)===projectKey(project)) byStatus[row.status]?.push(row);
    }
    return byStatus;
  },[rows,project]);
  const total=Object.values(groups).reduce((count,group)=>count+group.length,0);
  const actionCount=groups.attention.length+groups.review.length+groups.adopt.length;
  const counts={...Object.fromEntries(Object.entries(groups).map(([id,items])=>[id,items.length])),all:total,action:actionCount};
  const filters=[['all','全部'],['action','待我处理'],...Object.entries(statuses)];
  const chosen=status || 'all';
  const currentRows=recent?(completed?.project===recentProject?completed.rows:null):rows;
  const shown=recent?currentRows?.length:counts[chosen];

  return <section className={'task-board'+(recent?' task-board-recent':'')} aria-label={recent?'最近完成':'跨项目任务看板'} data-testid="task-board" aria-busy={currentRows===null && !error}>
    <div className="task-board-controls">
      <div className="task-board-filters" aria-label={recent?'看板视图':'按状态筛选'} role="group">
        {recent?<button type="button" data-testid="task-board-back" onClick={onBack}><Icon name="back" size={14}/>返回看板</button>:filters.map(([id,label])=><button type="button" key={id}
          aria-pressed={chosen===id} data-testid={'task-board-status-'+id} onClick={()=>setStatus(id==='all'?'':id)}>
          {label}<span>{counts[id]}</span>
        </button>)}
      </div>
      <label className="task-board-project">项目<select data-testid="task-board-project" value={projectKey(selectedProject)} onChange={event=>{
        const path=projects.find(([key])=>key===event.target.value)?.[1] || '';
        if(recent) onRecentProjectChange(path);
        else setProject(path);
      }}><option value="">全部项目</option>{projects.map(([key,path])=><option key={key} value={key}>{path}</option>)}</select></label>
    </div>
    {error && <div className="task-board-error" role="alert"><span>{error}</span><button type="button" className="subtle small-button" onClick={()=>request.current?.()}>重新读取</button></div>}
    {currentRows===null && !error?<p className="task-board-empty" role="status">正在读取任务…</p>:currentRows!==null && !shown&&
      <p className="task-board-empty" role="status" data-testid="task-board-empty">{recent?'当前没有已完成的任务。':status || project?'当前筛选下没有任务。':'当前没有执行中、排队中或待处理的任务。'}</p>}
    {recent?(shown>0 && <TaskGroup id="completed" label="最近完成" rows={currentRows} onOpen={onOpen}/>):
      Object.entries(statuses).map(([id,label])=>groups[id].length>0 && (!status || status===id || status==='action' && actionable.has(id)) &&
      <TaskGroup key={id} id={id} label={label} rows={groups[id]} heading={status!==id} onOpen={onOpen}/>)}
  </section>;
}

function TaskGroup({id,label,rows,heading,onOpen}) {
  const action={adopt:'查看差异',review:'打开验收',attention:'处理任务',completed:'查看交付'}[id] || '查看进度';
  return <section className="task-board-group" aria-label={label} data-testid={'task-board-group-'+id}>
        {heading && <h2>{label}</h2>}
        <ul>{rows.map(row=>{
          const stamp=row.updatedAt?historyTime(row.updatedAt):null;
          return <li key={row.id}><button className="task-board-row" type="button" onClick={()=>onOpen(row)}
            data-testid={'task-board-row-'+row.runId} data-thread-id={row.threadId} data-run-id={row.runId}
            data-proposal-id={row.proposalId} data-step-id={row.stepId} data-record-id={row.recordId} data-state={id}>
            <span className="task-board-row-icon" data-kind={row.kind}><Icon name={row.kind==='parallel'?'branch':row.kind==='visual'?'screen':'messages'} size={17}/></span>
            <span className="task-board-row-body"><strong title={row.title}>{row.title}</strong>
              <span title={row.detail?[row.project,row.detail].filter(Boolean).join(' · '):row.project}><Icon name="folder" size={13}/>{projectName(row.project)}{row.detail && <> · <span className="task-board-row-detail" data-testid={'task-board-detail-'+row.runId}>{row.detail}</span></>}</span>
            </span>
            {stamp && <time dateTime={stamp.iso} title={stamp.full}>{stamp.short}</time>}
            <span className="task-board-row-action">{row.reviewContinuation?'补做验证':action}<Icon name="chevron" size={13}/></span>
          </button></li>;
        })}</ul>
      </section>;
}
