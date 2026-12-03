import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName} from './components.jsx';
import './history-search.css';

export const searchKinds={all:'全部字段',title:'对话标题',prompt:'任务要求',reply:'职位答复',file:'文件路径',diff:'文件差异',verification:'验证记录',error:'错误原因'};
export const emptySearch={query:'',kind:'all',project:'',offset:0};
const limit=30;
const cleanError=error=>String(error?.message || error || '未能读取历史记录。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
const pathKey=value=>String(value || '').replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();

function Highlight({hit}) {
  const text=hit.snippet || '',start=hit.matchStart,end=hit.matchEnd;
  if(!Number.isInteger(start) || start<0 || end<=start || end>text.length)return text;
  return <>{text.slice(0,start)}<mark>{text.slice(start,end)}</mark>{text.slice(end)}</>;
}

export default function HistorySearch({api,threads,filters,onFilters,onOpen,visible=true,focusRequest=0,revision=0}) {
  const [outcome,setOutcome]=useState(null),[retry,setRetry]=useState(0),[selected,setSelected]=useState(0);
  const input=useRef(null),list=useRef(null);
  const {query,kind,project,offset}=filters,hasQuery=Boolean(query.trim());
  const key=JSON.stringify([query,kind,project,offset,retry]);
  const projects=useMemo(()=>{
    const paths=new Map();
    for(const row of threads) if(row.project && !paths.has(pathKey(row.project)))paths.set(pathKey(row.project),row.project);
    if(project && !paths.has(pathKey(project)))paths.set(pathKey(project),project);
    return [...paths.values()].sort((a,b)=>a.localeCompare(b,'zh-CN'));
  },[threads,project]);
  useEffect(()=>{if(visible){input.current?.focus({preventScroll:true});input.current?.select();}},[visible,focusRequest]);
  useEffect(()=>{
    if(!visible || !hasQuery)return;
    let current=true;
    const timer=setTimeout(async()=>{
      try {
        const page=await api.searchHistory({query,kind,project,offset,limit});
        if(current && !page?.superseded)setOutcome({key,page});
      } catch(err){if(current)setOutcome({key,error:cleanError(err)});}
    },150);
    return ()=>{current=false;clearTimeout(timer);};
  },[api,visible,key,query,kind,project,offset,revision,hasQuery]);
  useEffect(()=>{setSelected(0);list.current?.scrollTo({top:0});},[key]);
  const current=outcome?.key===key && visible?outcome:null;
  const page=current?.page,rows=page?.results || [];
  const index=Math.min(selected,rows.length-1);
  function update(patch) {onFilters({...filters,offset:0,...patch});}
  function move(next) {
    setSelected(next);
    list.current?.querySelector('[data-result-index="'+next+'"]')?.scrollIntoView({block:'nearest'});
  }
  function keyboard(e) {
    if(e.nativeEvent.isComposing || e.keyCode===229 || e.altKey || e.metaKey || e.ctrlKey || e.target.tagName==='SELECT') return;
    const isRow=e.target.closest('[data-result-index]');
    if(e.target!==input.current && !isRow)return;
    if(e.key==='PageDown' && page?.hasMore){e.preventDefault();update({offset:offset+limit});input.current?.focus();}
    else if(e.key==='PageUp' && offset>0) {e.preventDefault();update({offset:Math.max(0,offset-limit)});input.current?.focus();}
    else if(rows.length && ['ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
      if(e.target===input.current && ['Home','End'].includes(e.key)) return;
      e.preventDefault();
      const at=isRow?Number(isRow.dataset.resultIndex):index;
      const next=e.key==='Home'?0:e.key==='End'?rows.length-1:Math.max(0,Math.min(rows.length-1,at+(e.key==='ArrowDown'?1:-1)));
      move(next);if(isRow)list.current?.querySelector('[data-result-index="'+next+'"]')?.focus({preventScroll:true});
    } else if(e.key==='Enter' && e.target===input.current && rows[index]) {e.preventDefault();onOpen(rows[index]);}
  }
  return <section className="history-search-page" data-testid="history-search-page" onKeyDown={keyboard} aria-label="搜索历史">
    <div className="history-search-controls"><label className="history-search-box"><Icon name="search" size={17}/>
      <input type="search" ref={input} data-testid="history-search-input" aria-label="搜索历史记录" placeholder="搜索对话、职位答复、文件或验证记录"
        value={filters.query} maxLength={256} onChange={e=>update({query:e.target.value})}/></label>
      <div className="history-search-filters"><label>项目<select data-testid="history-search-project" value={project} onChange={e=>update({project:e.target.value})}>
        <option value="">全部项目</option>{projects.map(path=><option key={path} value={path}>{path}</option>)}</select></label>
        <label>范围<select data-testid="history-search-kind" value={kind} onChange={e=>update({kind:e.target.value})}>
          {Object.entries(searchKinds).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label></div>
    </div>
    {!hasQuery?<p className="history-search-note">输入要查找的文字。</p>:current?.error?<div role="alert" className="history-search-error">
      <span>{current.error}</span><button type="button" className="subtle small-button" data-testid="history-search-retry" onClick={()=>setRetry(n=>n+1)}>重新搜索</button></div>:
      !page?<p className="history-search-note" role="status" data-testid="history-search-loading">正在搜索…</p>:
      !rows.length?<div className="history-search-note" role="status" data-testid="history-search-empty">没有匹配的历史记录。{offset>0 && <button type="button" className="project-text-action" onClick={()=>update({offset:0})}>回到第一页</button>}</div>:<>
      <div className="history-search-count" role="status" data-testid="history-search-count">共 {page.total} 个匹配 · 第 {offset+1}–{offset+rows.length} 个</div>
      <div className="history-search-results" ref={list} aria-label="匹配结果">{rows.map((hit,i)=><button type="button" key={[hit.threadId,hit.runId,hit.stepId,hit.field,hit.recordId,i].join('|')}
        className={'history-search-row'+(i===index?' current':'')} data-result-index={i} data-testid={'history-search-result-'+i}
        data-thread-id={hit.threadId} data-run-id={hit.runId} data-step-id={hit.stepId} data-record-id={hit.recordId} data-field={hit.field} data-scope={hit.scope} data-attempt={hit.attempt}
        onFocus={()=>setSelected(i)} onClick={()=>onOpen(hit)}>
        <span className="history-result-top"><strong>{hit.threadTitle || '任务对话'}</strong><small>{searchKinds[hit.field] || '历史记录'}</small></span>
        <span className="history-result-snippet"><Highlight hit={hit}/></span>
        <span className="history-result-origin" title={hit.project}>{projectName(hit.project)}{hit.roleName && ' · '+hit.roleName}{hit.attempt && ' · 第 '+hit.attempt+' 次执行'}</span>
      </button>)}</div>
      <nav className="history-search-pagination" aria-label="搜索结果翻页">
        <button type="button" className="subtle small-button" data-testid="history-search-prev" disabled={offset===0} onClick={()=>update({offset:Math.max(0,offset-limit)})}>上一页</button>
        <button type="button" className="subtle small-button" data-testid="history-search-next" disabled={!page.hasMore} onClick={()=>update({offset:offset+limit})}>下一页</button></nav></>}
  </section>;
}
