import React, {useMemo, useState} from 'react';
import {Icon, projectName, timeText} from './components.jsx';

export default function FreeSidebar({
  items=[],
  projects=[],
  selectedId='',
  selectedProject='',
  onSelect,
  onSelectProject,
  onNew,
  onAddProject,
  onRename,
  onDelete,
}) {
  const [filter,setFilter]=useState('all');
  const [query,setQuery]=useState('');
  const [renamingId,setRenamingId]=useState('');
  const [renameDraft,setRenameDraft]=useState('');
  const [busyId,setBusyId]=useState('');
  const [folded,setFolded]=useState(()=>new Set());
  const q=query.trim().toLowerCase();

  const groups=useMemo(()=>{
    const map=new Map();
    const ensure=(key,label,path)=>{
      if(!map.has(key)) map.set(key,{key,label,path,items:[]});
      return map.get(key);
    };
    ensure('__none__','无项目','');
    for(const g of projects){
      if(g.path) ensure(g.path,g.name,g.path);
    }
    if(selectedProject && !map.has(selectedProject)) ensure(selectedProject,projectName(selectedProject),selectedProject);
    for(const item of items){
      const p=item.project||'';
      const key=p||'__none__';
      ensure(key,p?projectName(p):'无项目',p).items.push(item);
    }
    return [...map.values()].filter(group=>{
      if(filter==='none' && group.key!=='__none__') return false;
      if(filter==='project' && group.key==='__none__') return false;
      if(q){
        const groupMatch=group.label.toLowerCase().includes(q) || group.path.toLowerCase().includes(q);
        if(!groupMatch && !group.items.some(item=>(item.title||'').toLowerCase().includes(q))) return false;
      }
      if(!q && filter==='all' && group.key!=='__none__' && !group.items.length && !projects.some(p=>p.path===group.path) && group.path!==selectedProject) return false;
      return true;
    }).map(group=>({
      ...group,
      items:q?group.items.filter(item=>(item.title||'').toLowerCase().includes(q) || group.label.toLowerCase().includes(q)):group.items,
    }));
  },[items,projects,selectedProject,filter,q]);

  function toggleFold(key){
    setFolded(prev=>{
      const next=new Set(prev);
      if(next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function submitRename(e,item){
    e.preventDefault();
    const title=renameDraft.trim();
    if(!title || busyId) return;
    setBusyId(item.id);
    try {
      await onRename?.(item.id,title);
      setRenamingId('');
      setRenameDraft('');
    } finally {
      setBusyId('');
    }
  }

  async function handleDelete(item){
    if(busyId) return;
    setBusyId(item.id);
    try {
      await onDelete?.(item.id);
    } finally {
      setBusyId('');
    }
  }

  return <>
    <div className="history-head">
      <span>自由对话 <small>{items.length}</small></span>
      <button type="button" onClick={onAddProject} data-testid="free-sidebar-add-project">
        <Icon name="plus" size={14}/>添加文件夹
      </button>
    </div>
    <div className="studio-filters" role="group" aria-label="筛选自由对话">
      {[['all','全部'],['none','无项目'],['project','已关联项目']].map(([id,label])=>
        <button type="button" key={id} aria-pressed={filter===id} data-testid={'free-filter-'+id}
          onClick={()=>setFilter(id)}>{label}</button>)}
    </div>
    <div className="history-search">
      <Icon name="search" size={14}/>
      <input type="search" value={query} onChange={e=>setQuery(e.target.value)}
        placeholder="搜索自由对话或项目" aria-label="搜索自由对话或项目" data-testid="free-sidebar-search"/>
      {query && <button type="button" aria-label="清空搜索" onClick={()=>setQuery('')}><Icon name="close" size={13}/></button>}
    </div>
    <div className="history-scroll">
      {groups.map(group=>{
        const isFolded=!q && folded.has(group.key);
        const isCurrentProject=group.path===selectedProject;
        return <section className="project-group" key={group.key} data-testid="free-group">
          <div className="project-group-heading">
            <button type="button" className={'project-group-name'+(isCurrentProject?' is-current':'')}
              aria-expanded={!isFolded} title={group.path||'不关联项目文件夹的对话'}
              onClick={()=>{
                if(group.items.length) toggleFold(group.key);
                onSelectProject?.(group.path);
              }}>
              <Icon name={group.path?'folder':'messages'} size={15}/>
              <span className="project-group-label"><strong>{group.label}</strong></span>
              <small style={{color:'var(--text-muted)',fontSize:'11px'}}>{group.items.length||''}</small>
              {group.items.length>0 && <Icon name={isFolded?'chevron':'down'} size={12}/>}
            </button>
            <button type="button" className="icon-btn project-group-actions"
              data-testid={'free-group-new-'+(group.path?'project':'none')}
              title={'在「'+group.label+'」新建自由对话'}
              onClick={()=>onNew?.(group.path)}>
              <Icon name="plus" size={15}/>
            </button>
          </div>
          {!isFolded && group.items.map(item=>{
            const active=selectedId===item.id;
            if(renamingId===item.id){
              return <form className="free-side-rename" key={item.id} onSubmit={e=>submitRename(e,item)}>
                <input autoFocus maxLength={80} value={renameDraft} disabled={busyId===item.id}
                  aria-label="重命名自由对话" onChange={e=>setRenameDraft(e.target.value)}
                  onKeyDown={e=>{if(e.key==='Escape'){setRenamingId('');setRenameDraft('');}}}/>
                <button type="submit" className="icon-btn" title="保存标题" disabled={busyId===item.id||!renameDraft.trim()}><Icon name="check" size={14}/></button>
                <button type="button" className="icon-btn" title="取消" onClick={()=>{setRenamingId('');setRenameDraft('');}}><Icon name="close" size={13}/></button>
              </form>;
            }
            return <div className={'free-side-item'+(active?' active':'')} key={item.id}>
              <button type="button" className={'history-item'+(active?' active':'')}
                data-testid={'free-thread-'+item.id} aria-current={active?'page':undefined}
                title={item.title} onClick={()=>onSelect?.(item.id,item.project||'')}>
                <span>{item.title||'未命名对话'}</span>
                {item.updated && <time style={{marginLeft:'auto',color:'var(--text-muted)',fontSize:'11px',flex:'none'}}>{timeText(item.updated)}</time>}
              </button>
              <div className="free-side-actions">
                <button type="button" className="icon-btn" title="重命名" aria-label={'重命名 '+item.title}
                  disabled={busyId===item.id}
                  onClick={e=>{e.stopPropagation();setRenamingId(item.id);setRenameDraft(item.title||'');}}>
                  <Icon name="edit" size={13}/>
                </button>
                <button type="button" className="icon-btn" title="删除" aria-label={'删除 '+item.title}
                  disabled={busyId===item.id}
                  onClick={e=>{e.stopPropagation();handleDelete(item);}}>
                  <Icon name="close" size={13}/>
                </button>
              </div>
            </div>;
          })}
          {!isFolded && !group.items.length && group.key==='__none__' && !projects.length &&
            <p className="history-empty">发出第一条消息后，对话会保存在这里。</p>}
        </section>;
      })}
      {!groups.length && <p className="history-empty" role="status">没有匹配的自由对话</p>}
    </div>
  </>;
}
