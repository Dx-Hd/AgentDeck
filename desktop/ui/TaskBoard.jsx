import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName} from './components.jsx';
import {historyTime} from './sidebar-history.mjs';
import './task-board.css';

const statuses={attention:'失败待处理',review:'待验收',adopt:'待采纳',running:'执行中',queued:'排队中'};
const actionable=new Set(['attention','review','adopt']);
const projectKey=path=>path.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();
const cleanError=error=>String(error?.message || error || '无法读取任务看板。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');

export default function TaskBoard({api=window.agentDeck,revision=0,onOpen,visible=true}) {
  const [rows,setRows]=useState(null);
  const [error,setError]=useState('');
  const [project,setProject]=useState('');
  const [status,setStatus]=useState('');
  const request=useRef(null);

  useEffect(()=>{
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
          const result=await api.taskBoard();
          if(live) {setRows(result);setError('');}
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
  },[api,visible]);
  useEffect(()=>{request.current?.();},[api,revision,visible]);

  const projects=useMemo(()=>{
    const available=new Map();
    for(const row of rows || []) if(row.project) available.set(projectKey(row.project),row.project);
    if(project && !available.has(projectKey(project))) available.set(projectKey(project),project);
    return [...available.entries()].sort((a,b)=>a[1].localeCompare(b[1],'zh-CN'));
  },[rows,project]);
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
  const shown=counts[chosen];

  return <section className="task-board" aria-label="跨项目任务看板" data-testid="task-board" aria-busy={rows===null && !error}>
    <div className="task-board-controls">
      <div className="task-board-filters" aria-label="按状态筛选" role="group">
        {filters.map(([id,label])=><button type="button" key={id}
          aria-pressed={chosen===id} data-testid={'task-board-status-'+id} onClick={()=>setStatus(id==='all'?'':id)}>
          {label}<span>{counts[id]}</span>
        </button>)}
      </div>
      <label className="task-board-project">项目<select data-testid="task-board-project" value={projectKey(project)} onChange={event=>{
        setProject(projects.find(([key])=>key===event.target.value)?.[1] || '');
      }}><option value="">全部项目</option>{projects.map(([key,path])=><option key={key} value={key}>{path}</option>)}</select></label>
    </div>
    {error && <div className="task-board-error" role="alert"><span>{error}</span><button type="button" className="subtle small-button" onClick={()=>request.current?.()}>重新读取</button></div>}
    {rows===null && !error?<p className="task-board-empty" role="status">正在读取任务…</p>:rows!==null && !shown&&
      <p className="task-board-empty" role="status" data-testid="task-board-empty">{status || project?'当前筛选下没有任务。':'当前没有执行中、排队中或待处理的任务。'}</p>}
    {Object.entries(statuses).map(([id,label])=>groups[id].length>0 && (!status || status===id || status==='action' && actionable.has(id)) &&
      <section className="task-board-group" key={id} aria-label={label} data-testid={'task-board-group-'+id}>
        {status!==id && <h2>{label}</h2>}
        <ul>{groups[id].map(row=>{
          const stamp=row.updatedAt?historyTime(row.updatedAt):null;
          const action={adopt:'查看差异',review:'打开验收',attention:'处理任务'}[id] || '查看进度';
          return <li key={row.id}><button className="task-board-row" type="button" onClick={()=>onOpen(row)}
            data-testid={'task-board-row-'+row.runId} data-thread-id={row.threadId} data-run-id={row.runId}
            data-proposal-id={row.proposalId} data-step-id={row.stepId} data-record-id={row.recordId} data-state={id}>
            <span className="task-board-row-icon" data-kind={row.kind}><Icon name={row.kind==='parallel'?'branch':row.kind==='visual'?'screen':'messages'} size={17}/></span>
            <span className="task-board-row-body"><strong title={row.title}>{row.title}</strong>
              <span title={row.project}><Icon name="folder" size={13}/>{projectName(row.project)}{row.detail && ' · '+row.detail}</span>
            </span>
            {stamp && <time dateTime={stamp.iso} title={stamp.full}>{stamp.short}</time>}
            <span className="task-board-row-action">{action}<Icon name="chevron" size={13}/></span>
          </button></li>;
        })}</ul>
      </section>)}
  </section>;
}
