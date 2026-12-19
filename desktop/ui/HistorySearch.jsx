import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName} from './components.jsx';
import {formatIpcError} from './errors.mjs';
import './history-search.css';

export const searchKinds={all:'全部字段',title:'对话标题',prompt:'任务要求',reply:'职位答复',file:'文件路径',diff:'文件差异',verification:'验证记录',error:'错误原因'};
export const emptySearch={query:'',kind:'all',project:'',searchProjectKey:'',offset:0,includeArchived:true};
const limit=30;
const cleanError=error=>formatIpcError(error,'未能读取历史记录。');
const resultKey=hit=>JSON.stringify([hit.threadId,hit.runId,hit.stepId,hit.field,hit.scope,hit.recordId,hit.attempt,hit.valuePath]);

function disambiguatedProjectLabels(paths) {
  // Use the normalized keys for comparison and include every project, regardless of the requested page.
  const counts=new Map(),suffixesByKey=new Map();
  for(const [key] of paths) {
    const path=key.replace(/[\\/]+$/,'') || key;
    const suffixes=new Set([key]);
    suffixes.add(path);
    for(const separator of path.matchAll(/[\\/]+(?=[^\\/])/g)) {
      suffixes.add(path.slice(separator.index+separator[0].length));
    }
    suffixesByKey.set(key,[...suffixes].reverse());
    for(const suffix of suffixes)counts.set(suffix,(counts.get(suffix) ?? 0)+1);
  }
  const labels=new Map();
  for(const [key,path] of paths) {
    const basename=projectName(key);
    if((counts.get(basename) ?? 0)<2)continue;
    const suffix=suffixesByKey.get(key).find(part=>counts.get(part)===1) ?? key;
    const name=projectName(path);
    labels.set(key,suffix.endsWith(basename) && (name===basename || name.toLowerCase()===basename)
      ?suffix.slice(0,-basename.length)+name:suffix);
  }
  return labels;
}

function Highlight({hit}) {
  const text=hit.snippet || '',start=hit.matchStart,end=hit.matchEnd;
  if(!Number.isInteger(start) || start<0 || end<=start || end>text.length)return text;
  return <>{text.slice(0,start)}<mark>{text.slice(start,end)}</mark>{text.slice(end)}</>;
}

export default function HistorySearch({api,threads,filters,onFilters,onOpen,lastOpened,visible=true,focusRequest=0,revision=0}) {
  const [outcome,setOutcome]=useState(null),[retry,setRetry]=useState(0),[selected,setSelected]=useState(null);
  const [draft,setDraft]=useState(null);
  const input=useRef(null),list=useRef(null),composing=useRef(false);
  const previousButton=useRef(null),nextButton=useRef(null),pendingPageFocus=useRef(null);
  const {query,kind,project,searchProjectKey=project,offset,includeArchived=true}=filters,hasQuery=Boolean(query.trim());
  const withArchived=includeArchived!==false;
  const key=JSON.stringify([query,kind,project,offset,withArchived,retry]);
  const {projects,selectedProject,projectLabels}=useMemo(()=>{
    const paths=new Map();
    for(const row of threads) {
      const projectKey=row.searchProjectKey ?? row.project;
      if(row.project && !paths.has(projectKey))paths.set(projectKey,row.project);
    }
    if(project && !paths.has(searchProjectKey))paths.set(searchProjectKey,project);
    return {
      projects:[...paths].sort(([,a],[,b])=>a.localeCompare(b,'zh-CN')),
      selectedProject:project?paths.get(searchProjectKey):'',
      projectLabels:disambiguatedProjectLabels(paths),
    };
  },[threads,project,searchProjectKey]);
  useEffect(()=>{if(visible){input.current?.focus({preventScroll:true});input.current?.select();}},[visible,focusRequest]);
  useEffect(()=>{if(!visible){composing.current=false;setDraft(null);}},[visible]);
  useEffect(()=>{
    if(!visible || !hasQuery)return;
    let current=true;
    const timer=setTimeout(async()=>{
      try {
        const page=await api.searchHistory({query,kind,project,offset,limit,includeArchived:withArchived});
        if(!current || page?.superseded)return;
        if(page?.total>0 && offset>=page.total) {
          const lastOffset=Math.floor((page.total-1)/limit)*limit;
          onFilters({query,kind,project,searchProjectKey,offset:lastOffset,includeArchived:withArchived});
          return;
        }
        setOutcome({key,page});
      } catch(err){if(current)setOutcome({key,error:cleanError(err)});}
    },150);
    return ()=>{current=false;clearTimeout(timer);};
  },[api,visible,key,query,kind,project,searchProjectKey,offset,withArchived,revision,hasQuery,onFilters]);
  useEffect(()=>{setSelected(null);list.current?.scrollTo({top:0});},[key]);
  const current=outcome?.key===key && visible?outcome:null;
  const page=current?.page,rows=page?.results || [];
  const openedKey=lastOpened?resultKey(lastOpened):null;
  const restoredIndex=openedKey===null?-1:rows.findIndex(hit=>resultKey(hit)===openedKey);
  const index=Math.min(selected ?? Math.max(0,restoredIndex),rows.length-1);
  useLayoutEffect(()=>{
    if(!visible){pendingPageFocus.current=null;return;}
    const pending=pendingPageFocus.current;
    if(!pending || !current || current===pending.outcome)return;
    pendingPageFocus.current=null;
    const doc=input.current.ownerDocument;
    if(doc.activeElement!==doc.body)return;
    const preferred=pending.forward?nextButton.current:previousButton.current;
    const fallback=pending.forward?previousButton.current:nextButton.current;
    if(preferred && !preferred.disabled)preferred.focus({preventScroll:true});
    else if(fallback && !fallback.disabled)fallback.focus({preventScroll:true});
  },[current,visible]);
  useLayoutEffect(()=>{
    if(lastOpened && selected===null && index>=0)list.current?.querySelector('.current')?.scrollIntoView({block:'nearest'});
  },[lastOpened,selected,index]);
  function update(patch) {
    pendingPageFocus.current=null;
    onFilters({...filters,offset:0,...patch});
  }
  function turnPage(e,nextOffset) {
    const button=e.currentTarget;
    // The loading state unmounts the focused button until the new page arrives.
    pendingPageFocus.current=button===button.ownerDocument.activeElement?{outcome,forward:nextOffset>offset}:null;
    onFilters({...filters,offset:nextOffset});
  }
  function changeQuery(e) {
    const value=e.currentTarget.value;
    if(composing.current)setDraft(value);
    else if(value!==query)update({query:value});
  }
  function finishComposition(e) {
    if(!composing.current)return;
    composing.current=false;
    setDraft(null);
    const value=e.currentTarget.value;
    if(visible && value!==query)update({query:value});
  }
  function move(next) {
    setSelected(next);
    list.current?.querySelector('[data-result-index="'+next+'"]')?.scrollIntoView({block:'nearest'});
  }
  function keyboard(e) {
    if((e.target===input.current && composing.current) || e.nativeEvent.isComposing || e.keyCode===229 || e.altKey || e.metaKey || e.ctrlKey || e.target.tagName==='SELECT') return;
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
  return <section className="history-search-page" data-testid="history-search-page" onKeyDown={keyboard}
    onFocusCapture={()=>{pendingPageFocus.current=null;}} aria-label="搜索历史">
    <div className="history-search-controls"><label className="history-search-box"><Icon name="search" size={17}/>
      <input type="search" ref={input} data-testid="history-search-input" aria-label="搜索历史记录" placeholder="搜索对话、职位答复、文件或验证记录"
        value={draft ?? query} maxLength={256} onChange={changeQuery}
        onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={finishComposition}/></label>
      <div className="history-search-filters"><label>项目<select data-testid="history-search-project" value={selectedProject}
        onChange={e=>update({project:e.currentTarget.value,searchProjectKey:e.currentTarget.selectedOptions[0]?.dataset.projectKey ?? ''})}>
        <option value="">全部项目</option>{projects.map(([key,path])=><option key={key} value={path} data-project-key={key} title={path}>{projectLabels.get(key) ?? projectName(path)}</option>)}</select></label>
        <label>范围<select data-testid="history-search-kind" value={kind} onChange={e=>update({kind:e.target.value})}>
          {Object.entries(searchKinds).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
        <label className="history-archived-toggle"><input type="checkbox" data-testid="history-search-archived"
          checked={withArchived} onChange={e=>update({includeArchived:e.currentTarget.checked})}/>包含已归档</label></div>
    </div>
    {!hasQuery?<p className="history-search-note">输入要查找的文字。</p>:current?.error?<div role="alert" className="history-search-error">
      <span>{current.error}</span><button type="button" className="subtle small-button" data-testid="history-search-retry" onClick={()=>setRetry(n=>n+1)}>重新搜索</button></div>:
      !page?<p className="history-search-note" role="status" data-testid="history-search-loading">正在搜索…</p>:
      !rows.length?<div className="history-search-note" role="status" data-testid="history-search-empty">没有匹配的历史记录。{offset>0 && <button type="button" className="project-text-action" onClick={()=>update({offset:0})}>回到第一页</button>}</div>:<>
      <div className="history-search-count" role="status" data-testid="history-search-count">共 {page.total} 个匹配 · 第 {offset+1}–{offset+rows.length} 个</div>
      <div className="history-search-results" ref={list} aria-label="匹配结果">{rows.map((hit,i)=>{
        const label=projectLabels.get(hit.searchProjectKey ?? hit.project);
        const [source,runIndex]=hit.valuePath ?? [];
        const isFree=hit.scope==='free-chat';
        const round=isFree?(Number.isInteger(hit.turnIndex)?`自由对话 · 第 ${hit.turnIndex+1} 轮 · `:'自由对话 · '):
          (source==='runs' && Number.isInteger(runIndex) && runIndex>=0?`第 ${runIndex+1} 轮 · `:'');
        const projectDisplay=isFree && !hit.project?'无项目':(label ?? projectName(hit.project));
        return <button type="button" key={[hit.threadId,hit.runId,hit.stepId,hit.field,hit.recordId,i].join('|')}
          className={'history-search-row'+(i===index?' current':'')} data-result-index={i} data-testid={'history-search-result-'+i}
          data-thread-id={hit.threadId} data-run-id={hit.runId} data-step-id={hit.stepId} data-record-id={hit.recordId} data-field={hit.field} data-scope={hit.scope} data-attempt={hit.attempt}
          onFocus={()=>setSelected(i)} onClick={()=>onOpen(hit)}>
          <span className="history-result-top"><strong>{hit.threadTitle || (isFree?'自由对话':'任务对话')}</strong><small>{hit.archived && <span className="history-archived-badge" data-testid="history-hit-archived">已归档</span>}{hit.field==='file' && hit.valuePath?.at(-4)==='unverifiedFileChanges'?'写入冲突':searchKinds[hit.field] || '历史记录'}</small></span>
          <span className="history-result-snippet"><Highlight hit={hit}/></span>
          <span className={'history-result-origin'+(label?' disambiguated':'')} title={hit.project||undefined}>{round}{projectDisplay}{!isFree && hit.roleName && ' · '+hit.roleName}{hit.attempt && ' · 第 '+hit.attempt+' 次执行'}</span>
        </button>;
      })}</div>
      <nav className="history-search-pagination" aria-label="搜索结果翻页">
        <button type="button" ref={previousButton} className="subtle small-button" data-testid="history-search-prev" disabled={offset===0} onClick={e=>turnPage(e,Math.max(0,offset-limit))}>上一页</button>
        <button type="button" ref={nextButton} className="subtle small-button" data-testid="history-search-next" disabled={!page.hasMore} onClick={e=>turnPage(e,offset+limit)}>下一页</button></nav></>}
  </section>;
}
