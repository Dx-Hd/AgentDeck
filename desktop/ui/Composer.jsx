import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Avatar, Icon, projectName, useProviderName} from './components.jsx';
import {RoundModels, draftContext, modelName, roleProfile, useVisibleCatalogs} from './ModelChoices.jsx';
import {ChatConditions} from './DeliveryConditions.jsx';
import ParallelStart,{newParallelDraft} from './ParallelStart.jsx';

const developThenReview={id:'develop-then-review',label:'开发后审查'};
export const developThenReviewLine='分工顺序：开发完成后再审查。';
export const hasDevelopThenReviewLine=text=>text.split('\n').some(line=>line.trim()===developThenReviewLine);

const reviewRoleNames=new Set(['审查员','审查角色','审查同事','验收员','验收角色','验收同事','质检员','质检角色','质检同事','reviewer']);
export function isReviewRole(role) {
  if(!role || typeof role!=='object') return false;
  if(role.id==='reviewer') return true;
  return reviewRoleNames.has(String(role.name || '').trim().toLowerCase());
}

function mentionAt(text,caret) {
  const slice=text.slice(0, caret);
  const at=Math.max(slice.lastIndexOf('@'),slice.lastIndexOf('＠'));
  if (at < 0 || /[a-z0-9_.+-]/i.test(slice.charAt(at-1)) || /[\s@＠，。；：!?！？、,\/\\]/.test(slice.slice(at+1))) return null;
  const query=slice.slice(at+1);
  if (query.length>32) return null;
  return {start:at, query};
}

export default function Composer({text, setText, roles, project, activeRun, pending, onSend, onSupplement, onCancel, onProject, resetKey, catalogs, modelRole, overrides, onModelRole, onProfile,acceptance,onAcceptance,
  tools,mentionRoles,parallelDraft,onParallelDraft,onParallelStart,onQueue,onSteer}) {
  const providerName=useProviderName();
  const input=useRef(null);
  const composer=useRef(null);
  const caretAfterEdit=useRef(null);
  const composing=useRef(false);
  const compositionEnded=useRef(-1000);
  const [caret,setCaret]=useState(0);
  const [focused,setFocused]=useState(false);
  const [dismissed,setDismissed]=useState('');
  const [selected,setSelected]=useState(0);
  const [parallelOpen,setParallelOpen]=useState(false);
  const [steerTarget,setSteerTarget]=useState('');
  const supplementing=Boolean(activeRun && onSupplement);
  const steerSteps=onSteer?activeRun?.steerSteps || []:[];
  const target=steerSteps.find(item=>item.id===steerTarget) || steerSteps[0];
  const mention=supplementing?null:mentionAt(text,caret);
  const anchor=mention ? mention.start+'|'+mention.query : '';
  const query=mention?.query.toLocaleLowerCase();
  const choices=mention ? roles.filter(role=>role.name.toLocaleLowerCase().includes(query))
    .map(role=>({id:role.id,label:role.name,role})) : [];
  const isToolAvailable=role=>Boolean(role && tools.some(tool=>tool.id===roleProfile(role,overrides).provider && tool.available));
  const developerRole=roles.find(role=>role.id==='developer');
  const availableReviewers=roles.filter(role=>isReviewRole(role) && isToolAvailable(role));
  const draftMentionIds=mention?draftContext(text.slice(0,mention.start)+text.slice(caret),mentionRoles).ids:new Set();
  const mentionedAllReviewers=(mentionRoles || roles).filter(role=>isReviewRole(role) && draftMentionIds.has(role.id));
  const unavailableMentionedReviewers=mentionedAllReviewers.filter(role=>{
    const teamRole=roles.find(item=>item.id===role.id);
    return !teamRole || !isToolAvailable(teamRole);
  });
  const mentionedReviewers=availableReviewers.filter(role=>draftMentionIds.has(role.id));
  const builtInReviewer=availableReviewers.find(role=>role.id==='reviewer');
  const selectedReviewers=unavailableMentionedReviewers.length?[]
    :mentionedReviewers.length?mentionedReviewers
    :availableReviewers.length===1?availableReviewers
    :builtInReviewer?[builtInReviewer]
    :[];
  const ambiguousReviewers=!unavailableMentionedReviewers.length && !mentionedReviewers.length && availableReviewers.length>1 && !builtInReviewer;
  const members=selectedReviewers.length && developerRole?[developerRole,...selectedReviewers]:[];
  if(project && mention && developThenReview.label.includes(query) && isToolAvailable(developerRole) &&
      (availableReviewers.length || unavailableMentionedReviewers.length)) {
    if(unavailableMentionedReviewers.length) choices.push({...developThenReview,disabled:true,hint:'所选审查职位不可用'});
    else if(ambiguousReviewers) choices.push({...developThenReview,disabled:true,hint:'请先 @ 点名审查职位'});
    else choices.push({...developThenReview,members});
  }
  const showMenu=Boolean(focused && mention && dismissed!==anchor && choices.length);
  useVisibleCatalogs(catalogs,showMenu?choices.filter(choice=>choice.role).map(choice=>roleProfile(choice.role,overrides).provider):[]);
  const index=Math.min(selected,Math.max(0,choices.length-1));
  const disabled=!text.trim() || !project || pending;

  function positionPickers() {
    const element=composer.current;
    if(!element) return;
    const box=element.getBoundingClientRect();
    if(!box.width) return;
    const above=box.top-10;
    const below=document.documentElement.clientHeight-box.bottom-10;
    const openAbove=above>=Math.min(400,below);
    element.dataset.pickerSide=openAbove?'above':'below';
    element.style.setProperty('--picker-space',Math.floor(Math.max(0,openAbove?above:below))+'px');
  }
  useLayoutEffect(()=>{
    const observer=new ResizeObserver(positionPickers);
    observer.observe(composer.current);
    const workspace=composer.current.closest('.chat-workspace');
    if(workspace) observer.observe(workspace);
    positionPickers();
    return ()=>observer.disconnect();
  },[resetKey]);
  useEffect(()=>{
    setSelected(0);
  },[anchor]);
  useEffect(()=>{
    setDismissed('');
    setCaret(input.current?.selectionStart || 0);
    composing.current=false;
  },[resetKey]);
  useLayoutEffect(()=>{
    const field=input.current;
    if (!field) return;
    if (caretAfterEdit.current != null) {
      const next=caretAfterEdit.current;
      caretAfterEdit.current=null;
      field.setSelectionRange(next,next);
      setCaret(next);
    }
  },[text,resetKey]);
  useEffect(()=>{
    if(showMenu) document.getElementById('mention-item-'+index)?.scrollIntoView({block:'nearest'});
  },[index,showMenu]);

  function edit(value,next,ordered=false) {
    caretAfterEdit.current=next;
    setText(value,ordered);
    setCaret(next);
    setSelected(0);
    setDismissed('');
    input.current?.focus();
  }
  function replace(from,to,value) {
    edit(text.slice(0,from)+value+text.slice(to),from+value.length);
  }
  function pick(choice) {
    if(!mention || choice.disabled) return;
    if(choice.role) {
      replace(mention.start,caret,'@'+choice.role.name+' ');
      return;
    }
    const targetMembers=choice.members || members;
    const before=text.slice(0,mention.start), after=text.slice(caret);
    const {ids}=draftContext(before+after,mentionRoles);
    const missing=targetMembers.filter(role=>!ids.has(role.id));
    const names=missing.map(role=>'@'+role.name).join(' ');
    const prefix=names && before && !/\s$/.test(before)?' ':'';
    const insertion=names?prefix+names+(/^\s/.test(after)?'':' '):'';
    let value=before+insertion+after;
    let next=before.length+insertion.length;
    // A trigger in a code span cannot introduce named roles there.
    if(names) {
      const inserted=draftContext(value,mentionRoles).ids;
      if(missing.some(role=>!inserted.has(role.id))) {
        value=names+' '+before+after;
        next=names.length+1+before.length;
      }
    }
    if(!hasDevelopThenReviewLine(value)) value+=(value.endsWith('\n')?'':'\n')+developThenReviewLine;
    edit(value,next,true);
  }
  function insertMention() {
    const field=input.current;
    if (!field) return;
    if (mention) {setDismissed(''); field.focus();return;}
    const from=field.selectionStart;
    const space=from>0 && /[a-z0-9_.+-]/i.test(text.charAt(from-1))?' ':'';
    replace(from,field.selectionEnd,space+'@');
  }
  function keyDown(e) {
    if (e.nativeEvent.isComposing || composing.current || e.nativeEvent.keyCode===229) return;
    if(e.key==='Enter' && performance.now()-compositionEnded.current<60) { e.preventDefault(); return; }
    if (showMenu) {
      if (e.key==='ArrowDown' || e.key==='ArrowUp') {
        e.preventDefault();
        setSelected((index+choices.length+(e.key==='ArrowDown'?1:-1)) % choices.length);
        return;
      }
      if ((e.key==='Tab' || e.key==='Enter') && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if(!choices[index]?.disabled) pick(choices[index]);
        return;
      }
      if (e.key==='Escape') { e.preventDefault(); setDismissed(anchor); return; }
    }
    if (e.key==='Enter' && !e.shiftKey) {
      e.preventDefault();
      if(disabled) return;
      if(supplementing) onSupplement();
      else if(!activeRun) onSend();
    }
  }
  return <div className="composer-wrap">
    <div className="composer" ref={composer} onFocusCapture={positionPickers} onPointerDownCapture={positionPickers}>
      {showMenu && <div className="mention-picker" id="role-picker" role="listbox" aria-label="选择职位" data-testid="mention-picker">
        {choices.map((choice,i)=>{
          const profile=choice.role && roleProfile(choice.role,overrides);
          const model=profile && modelName(catalogs.entries[profile.provider],profile.model);
          return <button key={choice.id} id={'mention-item-'+i} role="option" type="button" tabIndex={-1} aria-selected={i===index} aria-disabled={choice.disabled || undefined} disabled={Boolean(choice.disabled)} className={i===index?'picked':''} data-testid={'mention-'+choice.id} onMouseDown={e=>e.preventDefault()} onMouseEnter={()=>setSelected(i)} onClick={()=>pick(choice)}>
            {choice.role?<Avatar role={choice.role} small/>:<Icon name="route" size={16}/>}<strong>{choice.label}</strong>
            {profile?<><span className="mention-model" title={model}>{model}</span><span className="mention-tool">· {providerName(profile.provider)}</span></>
              :<span className="mention-model">{choice.hint || (choice.members || members).map(role=>role.name).join(' → ')}</span>}
          </button>;
        })}
      </div>}
      <textarea ref={input} id="task-prompt" data-testid="prompt" rows={2} aria-label={supplementing?'补充要求':'任务输入'} placeholder={activeRun?'写下要补充的要求…':'描述任务，输入 @ 选择协作职位…'} value={text} aria-autocomplete={supplementing?undefined:'list'} aria-controls={showMenu?'role-picker':undefined} aria-activedescendant={showMenu?'mention-item-'+index:undefined}
        onChange={e=>{setText(e.target.value);setCaret(e.target.selectionStart);setDismissed('');}}
        onSelect={e=>setCaret(e.currentTarget.selectionStart)} onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
        onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;compositionEnded.current=performance.now();}} onKeyDown={keyDown}/>
      <div className={'composer-tools'+(supplementing?' composer-tools-supplement':'')}>
        {supplementing ? <>
          <span className="compose-supplement-hint">接下来的步骤会收到</span>
          {target && steerSteps.length>1 && <select className="supplement-target" aria-label="选择当前执行步骤" value={target.id} onChange={e=>setSteerTarget(e.target.value)}>{steerSteps.map(item=><option value={item.id} key={item.id}>{item.roleName}</option>)}</select>}
          {target && <button className="subtle small-button compose-supplement" type="button" data-testid="steer-supplement" disabled={disabled} onClick={()=>onSteer(target.id)}>发给当前步骤</button>}
          {onQueue && <button className="subtle small-button compose-supplement" type="button" data-testid="queue-supplement" disabled={disabled} onClick={onQueue}>排到下一轮</button>}
          <button className="primary small-button compose-supplement" type="button" data-testid="send-supplement" disabled={disabled} onClick={()=>onSupplement()}>补充要求</button>
        </> : <><div className="composer-left">
          <button className="compose-mention" type="button" aria-label="插入职位" title="插入职位" data-testid="insert-mention" onMouseDown={e=>e.preventDefault()} onClick={insertMention}>@</button>
          {modelRole && <span className="divider-v"/>}
          <RoundModels key={resetKey} roles={roles} role={modelRole} overrides={overrides} onRole={onModelRole} onProfile={onProfile} catalogs={catalogs}/>
        </div>
        <ChatConditions key={resetKey} acceptance={acceptance} onChange={onAcceptance} pending={pending}/></>}
        {activeRun ? <button type="button" className="send cancel" disabled={pending} aria-label="停止任务" title="停止任务" data-testid="stop" onClick={onCancel}><Icon name="stop" size={17}/></button>
          : <button type="button" className="send" disabled={disabled} aria-label="发送任务" title={!project?'先选择项目文件夹':'发送任务'} data-testid="send" onClick={onSend}><Icon name="arrow" size={19}/></button>}
      </div>
    </div>
    <div className="composer-footer">
      <button className="compose-folder" type="button" title={project || '选择项目文件夹'} onClick={onProject} data-testid="select-project"><Icon name="folder" size={14}/><span>{projectName(project)}</span><Icon name="down" size={11}/></button>
      <button className="composer-parallel" type="button" data-testid="composer-parallel" disabled={Boolean(activeRun) || pending} onClick={()=>{
        if(!parallelDraft) onParallelDraft(newParallelDraft(roles));setParallelOpen(true);
      }}><Icon name="branch" size={13}/>并行试改</button>
      <div className="composer-hint"><span>{supplementing?'Enter 补充':activeRun?'任务正在执行':'Enter 发送'}</span><i/>Shift + Enter 换行</div>
    </div>
    {parallelOpen && parallelDraft && <ParallelStart key={resetKey} value={parallelDraft} onChange={onParallelDraft} roles={roles} tools={tools} project={project} catalogs={catalogs} onProject={onProject} onStart={onParallelStart} onClose={()=>setParallelOpen(false)}/>}
  </div>;
}
