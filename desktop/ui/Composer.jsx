import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Avatar, Icon, projectName, useProviderName} from './components.jsx';
import {Button} from './affectui/index.jsx';
import {RoundModels, draftContext, modelName, roleProfile, useVisibleCatalogs} from './ModelChoices.jsx';
import {ChatConditions} from './DeliveryConditions.jsx';
import ParallelStart,{newParallelDraft} from './ParallelStart.jsx';
import SkillPicker,{SkillChips} from './SkillPicker.jsx';
import {mentions,isReviewRole} from '../core/permission-policy.cjs';
import {resolveDispatchPermissions,canPrepareNamedDraft} from '../core/dispatch-permissions.cjs';
import {buildReuseQuickDraftText,resolveReuseQuickDispatch} from '../core/reuse-quick-dispatch.cjs';

const developThenReview={id:'develop-then-review',label:'开发后审查'};
const quickDevelopReviewChoice={id:'quick-develop-review',label:'快速开发后审查'};
export const developThenReviewLine='分工顺序：开发完成后再审查。';
export const hasDevelopThenReviewLine=text=>text.split('\n').some(line=>line.trim()===developThenReviewLine);

export {isReviewRole};

function draftPermissions(text,roles,allRoles,team,overrides,acceptance,hasPluginCommands,continuesNamedDraft) {
  const prompt=text.trim();
  if(!prompt || prompt.length>24000) return null;
  const permission=resolveDispatchPermissions(prompt,roles,{source:hasPluginCommands?{kind:'plugin'}:null,continuesNamedDraft});
  const request=permission.namedRequest;
  if(request) {
    let canPrepare=false;
    if(request.eligible) {
      try {
        const named=mentions(prompt,allRoles || roles);
        if(named.every(id=>roles.some(role=>role.id===id))) {
          const executionRoles=roles.map(role=>({...role,provider:roleProfile(role,overrides).provider}));
          canPrepare=canPrepareNamedDraft(request,named.filter(id=>id!=='manager'),executionRoles,team,acceptance);
        }
      } catch {
        // The existing send flow reports invalid mentions.
      }
    }
    return {kind:'named-files',canPrepare,request};
  }
  if(permission.reviewOnly) return {kind:'round-read-only'};
  if(permission.restrictedRoleIds.length) {
    return {kind:'reviewer-only',roles:roles.filter(role=>permission.restrictedRoleIds.includes(role.id))};
  }
  return null;
}

function PermissionPreview({preview}) {
  return <div className="compose-permissions" id="task-permissions" data-testid="dispatch-permission-preview"
    data-scope={preview.kind} role="status">
    {preview.kind==='round-read-only' && <><strong>整轮只读</strong><span>所有职位仅可查看和分析。</span></>}
    {preview.kind==='reviewer-only' && <><strong>{preview.roles.map(role=>role.name).join('、')}只读</strong><span>其余职位沿用项目权限。</span></>}
    {preview.kind==='named-files' && <>
      <strong>具名文件保护</strong>
      <span>{preview.canPrepare?'仅可在隔离草稿中修改授权文件。':'当前条件下整轮只读。'}</span>
      {preview.request.protected.length>0 && <div><b>保护文件</b> {preview.request.protected.map(file=>file.path).join('、')}</div>}
      {preview.canPrepare && <div><b>草稿授权文件</b> {preview.request.allowed.map(file=>file.path).join('、')}</div>}
    </>}
  </div>;
}

function mentionAt(text,caret) {
  const slice=text.slice(0, caret);
  const at=Math.max(slice.lastIndexOf('@'),slice.lastIndexOf('＠'));
  if (at < 0 || /[a-z0-9_.+-]/i.test(slice.charAt(at-1)) || /[\s@＠，。；：!?！？、,\/\\]/.test(slice.slice(at+1))) return null;
  const query=slice.slice(at+1);
  if (query.length>32) return null;
  return {start:at, query};
}

export default function Composer({text, setText, roles, project, activeRun, pending, onSend, onSupplement, onCancel, onProject, onFiles, resetKey, catalogs, modelRole, overrides, onModelRole, onProfile,acceptance,onAcceptance,
  tools,mentionRoles,parallelDraft,onParallelDraft,onParallelStart,onQueue,onSteer,onAskAside,quickDevelopReview=false,onClearQuickDevelopReview,hasPluginCommands=false,preReviewConfigured=false,projectTeam,thread=null,continuesNamedDraft=false,sendShortcut='enter',noToolsBlocked=false,
  api=null,skillIds=[],onSkillIds,onManageSkills}) {
  const providerName=useProviderName();
  const permissionPreview=useMemo(()=>project && !activeRun?
    draftPermissions(text,roles,mentionRoles,projectTeam,overrides,acceptance,hasPluginCommands,continuesNamedDraft):null,
  [project,activeRun,text,roles,mentionRoles,projectTeam,overrides,acceptance,hasPluginCommands,continuesNamedDraft]);
  const reuseQuick=useMemo(()=>project?
    resolveReuseQuickDispatch({thread,text,roles,allRoles:mentionRoles || roles,mentionRoles:mentionRoles || roles,tools,overrides,activeRun,pending,hasPluginCommands,continuesNamedDraft}):null,
  [project,thread,text,roles,mentionRoles,tools,overrides,activeRun,pending,hasPluginCommands,continuesNamedDraft]);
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
  const [loadedSkills,setLoadedSkills]=useState([]);
  const supplementing=Boolean(activeRun && onSupplement);
  const steerSteps=onSteer?activeRun?.steerSteps || []:[];
  const target=steerSteps.find(item=>item.id===steerTarget) || steerSteps[0];
  const mention=supplementing?null:mentionAt(text,caret);
  const anchor=mention ? mention.start+'|'+mention.query : '';
  const query=mention?.query.toLocaleLowerCase();
  const {choices,members}=useMemo(()=>{
    if(!mention) return {choices:[],members:[]};
    const nextChoices=roles.filter(role=>role.name.toLocaleLowerCase().includes(query))
      .map(role=>({id:role.id,label:role.name,role}));
    const isToolAvailable=role=>Boolean(role && tools.some(tool=>tool.id===roleProfile(role,overrides).provider && tool.available));
    const developerRole=roles.find(role=>role.id==='developer');
    const availableReviewers=roles.filter(role=>isReviewRole(role) && isToolAvailable(role));
    const draftMentionIds=draftContext(text.slice(0,mention.start)+text.slice(caret),mentionRoles).ids;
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
    const nextMembers=selectedReviewers.length && developerRole?[developerRole,...selectedReviewers]:[];
    const allowedQuickIds=new Set([developerRole?.id,...selectedReviewers.map(role=>role.id)].filter(Boolean));
    const extraQuickMentions=[...draftMentionIds].filter(id=>!allowedQuickIds.has(id));
    const quickMatchesQuery=!query || quickDevelopReviewChoice.label.toLocaleLowerCase().startsWith(query);
    if(project && quickMatchesQuery && isToolAvailable(developerRole) &&
        (availableReviewers.length || unavailableMentionedReviewers.length)) {
      if(hasPluginCommands) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'草稿含插件命令，请用普通入口'});
      else if(unavailableMentionedReviewers.length) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'所选审查职位不可用'});
      else if(ambiguousReviewers) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'请先 @ 点名审查职位'});
      else if(developerRole.access!=='write') nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'需要开发职位具备写入权限'});
      else if(selectedReviewers.length!==1) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'请仅选择一个审查职位'});
      else if(extraQuickMentions.length) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'仅支持开发与单个审查职位'});
      else nextChoices.push({...quickDevelopReviewChoice,members:nextMembers,quick:true});
    }
    if(project && developThenReview.label.includes(query) && isToolAvailable(developerRole) &&
        (availableReviewers.length || unavailableMentionedReviewers.length)) {
      if(unavailableMentionedReviewers.length) nextChoices.push({...developThenReview,disabled:true,hint:'所选审查职位不可用'});
      else if(ambiguousReviewers) nextChoices.push({...developThenReview,disabled:true,hint:'请先 @ 点名审查职位'});
      else nextChoices.push({...developThenReview,members:nextMembers});
    }
    return {choices:nextChoices,members:nextMembers};
  },[Boolean(mention),mention?.start,query,roles,tools,overrides,text,caret,mentionRoles,project,hasPluginCommands]);
  const showMenu=Boolean(focused && mention && dismissed!==anchor && choices.length);
  useVisibleCatalogs(catalogs,showMenu?choices.filter(choice=>choice.role).map(choice=>roleProfile(choice.role,overrides).provider):[]);
  const index=Math.min(selected,Math.max(0,choices.length-1));
  const disabled=!text.trim() || !project || pending || (!supplementing && noToolsBlocked);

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
    if(showMenu) {
      positionPickers();
      document.getElementById('mention-item-'+index)?.scrollIntoView({block:'nearest'});
    }
  },[index,showMenu]);
  useEffect(()=>{
    if(parallelOpen) positionPickers();
  },[parallelOpen]);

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
    if(!choice.quick && !hasDevelopThenReviewLine(value)) value+=(value.endsWith('\n')?'':'\n')+developThenReviewLine;
    edit(value,next,choice.quick?'quick':'ordered');
  }
  function insertMention() {
    const field=input.current;
    if (!field) return;
    if (mention) {setDismissed(''); field.focus();return;}
    const from=field.selectionStart;
    const space=from>0 && /[a-z0-9_.+-]/i.test(text.charAt(from-1))?' ':'';
    replace(from,field.selectionEnd,space+'@');
  }
  async function insertFiles() {
    const field=input.current;
    const position=field.selectionEnd;
    const result=await onFiles();
    if(!result?.ok || !result.value.length || input.current!==field ||
        field.dataset.draft!==resetKey || field.value!==text) return;
    const prefix=position && !/\s/.test(text[position-1])?' ':'';
    const paths=result.value.map(file=>'`'+file+'`').join(' ');
    replace(position,position,prefix+paths+' ');
  }
  function applyReuseQuick() {
    if(!reuseQuick?.available || pending) return;
    const {text:nextText,caret:nextCaret}=buildReuseQuickDraftText(text,reuseQuick.devRole,reuseQuick.revRole,mentionRoles || roles);
    if(nextText.length>24000) return;
    edit(nextText,nextCaret,'quick');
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
    const ctrlSend=sendShortcut==='ctrl+enter';
    const isSendKey=ctrlSend?(e.key==='Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey):(e.key==='Enter' && !e.shiftKey);
    if (isSendKey) {
      e.preventDefault();
      if(disabled) return;
      if(supplementing) onSupplement();
      else if(!activeRun) onSend();
    }
  }
  return <div className="composer-wrap">
    <div className="composer" ref={composer}>
      {showMenu && <div className="mention-picker" id="role-picker" role="listbox" aria-label="选择职位" data-testid="mention-picker">
        {choices.map((choice,i)=>{
          const profile=choice.role && roleProfile(choice.role,overrides);
          const model=profile && modelName(catalogs.entries[profile.provider],profile.model);
          return <button key={choice.id} id={'mention-item-'+i} role="option" type="button" tabIndex={-1} aria-selected={i===index} aria-disabled={choice.disabled || undefined} disabled={Boolean(choice.disabled)} className={i===index?'picked':''} data-testid={'mention-'+choice.id} onMouseDown={e=>e.preventDefault()} onMouseEnter={()=>setSelected(i)} onClick={()=>pick(choice)}>
            {choice.role?<Avatar role={choice.role} small/>:<Icon name="route" size={16}/>}<strong>{choice.label}</strong>
            {profile?<><span className="mention-model" title={model}>{model}</span><span className="mention-tool">· {providerName(profile.provider)}</span></>
              :<span className="mention-model">{choice.hint || (choice.members || members).map(role=>role.name).join(' → ')+(choice.quick?' · 跳过规划':'')}</span>}
          </button>;
        })}
      </div>}
      {!supplementing && skillIds?.length>0 && <SkillChips skills={loadedSkills} selectedIds={skillIds} testId="composer-skills-chips"
        onRemove={id=>onSkillIds?.(skillIds.filter(item=>item!==id))}/>}
      <textarea ref={input} id="task-prompt" data-testid="prompt" data-draft={resetKey} rows={2} aria-label={supplementing?'补充要求':'任务输入'} placeholder={activeRun?'写下要补充的要求…':'描述任务，输入 @ 选择协作职位…'} value={text} aria-autocomplete={supplementing?undefined:'list'} aria-controls={showMenu?'role-picker':undefined} aria-activedescendant={showMenu?'mention-item-'+index:undefined} aria-describedby={permissionPreview?'task-permissions':undefined}
        onChange={e=>{setText(e.target.value);setCaret(e.target.selectionStart);setDismissed('');}}
        onSelect={e=>setCaret(e.currentTarget.selectionStart)} onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
        onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;compositionEnded.current=performance.now();}} onKeyDown={keyDown}/>
      {permissionPreview && <PermissionPreview preview={permissionPreview}/>}
      {project && reuseQuick && !quickDevelopReview && <div className={'quick-develop-review-bar reuse-quick-bar'+(reuseQuick.available?'':' is-unavailable')} data-testid="reuse-quick-develop-review-bar" role="status">
        <span className="quick-develop-review-label" title={reuseQuick.available?`上轮快速分工：${reuseQuick.devRole.name} → ${reuseQuick.revRole.name}`:reuseQuick.reason}>
          <Icon name="route" size={14}/>
          {reuseQuick.available
            ?`上轮快速分工：${reuseQuick.devRole.name} → ${reuseQuick.revRole.name}`
            :`上轮快速分工：${reuseQuick.devName} → ${reuseQuick.revName} · ${reuseQuick.reason}`}
        </span>
        <button type="button" className="quick-develop-review-reset reuse-quick-button" data-testid="reuse-quick-develop-review"
          disabled={!reuseQuick.available || pending}
          title={reuseQuick.available?`点击沿用 ${reuseQuick.devRole.name} → ${reuseQuick.revRole.name} 快速开发后审查`:reuseQuick.reason}
          onMouseDown={e=>e.preventDefault()} onClick={applyReuseQuick}>沿用上轮分工</button>
      </div>}
      {!supplementing && quickDevelopReview && <div className="quick-develop-review-bar" data-testid="quick-develop-review-active" role="status">
        <span className="quick-develop-review-label"><Icon name="route" size={14}/>{preReviewConfigured?'已选快速开发后审查 · 跳过规划（开发 → 工作台测试 → 只读审查 → 汇总）':'已选快速开发后审查 · 跳过规划（开发 → 只读审查 → 汇总 · 未配置审查前测试）'}</span>
        <button type="button" className="quick-develop-review-reset" data-testid="quick-develop-review-reset" onMouseDown={e=>e.preventDefault()} onClick={()=>{onClearQuickDevelopReview?.();input.current?.focus();}}>恢复普通入口</button>
      </div>}
      <div className={'composer-tools'+(supplementing?' composer-tools-supplement':'')}>
        {supplementing ? <>
          <span className="compose-supplement-hint">{sendShortcut==='ctrl+enter'?'Ctrl+Enter 发给本轮后续步骤':'Enter 发给本轮后续步骤'}</span>
          {target && steerSteps.length>1 && <select className="supplement-target" aria-label="选择当前执行步骤" value={target.id} onChange={e=>setSteerTarget(e.target.value)}>{steerSteps.map(item=><option value={item.id} key={item.id}>{item.roleName}</option>)}</select>}
          {target && <Button className="compose-supplement" size="sm" variant="secondary" data-testid="steer-supplement" title={`即时发给${target.roleName}的第 ${target.attempt || 1} 次执行，等待工具确认`} disabled={disabled} onClick={()=>onSteer(target.id,target.attempt)}>发给当前步骤</Button>}
          {onAskAside && <Button className="compose-supplement" size="sm" variant="secondary" data-testid="ask-aside" title="让项目经理在新对话中只读回答，不补充给主任务。同项目忙时排队。" disabled={disabled} onClick={onAskAside}>单独提问</Button>}
          {onQueue && <Button className="compose-supplement" size="sm" variant="secondary" data-testid="queue-supplement" title="本轮成功完成后合并发送，重新判断权限" disabled={disabled} onClick={onQueue}>排到下一轮</Button>}
          <Button className="compose-supplement" size="sm" data-testid="send-supplement" title="本轮随后启动的步骤会收到，不打断当前步骤" disabled={disabled} onClick={()=>onSupplement()}>补充给后续步骤</Button>
        </> : <><div className="composer-left">
          <button className="compose-mention" type="button" aria-label="插入职位" title="插入职位" data-testid="insert-mention" onMouseDown={e=>e.preventDefault()} onClick={insertMention}>@</button>
          {modelRole && <span className="divider-v"/>}
          <RoundModels key={resetKey} roles={roles} role={modelRole} overrides={overrides} onRole={onModelRole} onProfile={onProfile} catalogs={catalogs}/>
        </div>
        <ChatConditions key={resetKey} text={text} project={project} acceptance={acceptance} onChange={onAcceptance} pending={pending}/></>}
        {activeRun ? <Button className="send cancel" size="sm" variant="destructive" disabled={pending} aria-label="停止任务" title="停止任务"
          data-testid="stop" onClick={onCancel} icon={<Icon name="stop" size={17}/>}/>
          : <Button className="send" size="sm" disabled={disabled} aria-label="发送任务" title={noToolsBlocked?'请先在「工具连接」安装或登录至少一个 CLI':!project?'先选择项目文件夹':'发送任务'}
            data-testid="send" onClick={onSend} icon={<Icon name="arrow" size={19}/>}/>}
      </div>
    </div>
    <div className="composer-footer">
      <button className="compose-folder" type="button" title={project || '选择项目文件夹'} onClick={onProject} data-testid="select-project"><Icon name="folder" size={14}/><span>{projectName(project)}</span><Icon name="down" size={11}/></button>
      <button className="composer-parallel" type="button" data-testid="composer-parallel" disabled={Boolean(activeRun) || pending} onClick={()=>{
        if(!parallelDraft) onParallelDraft(newParallelDraft(roles));setParallelOpen(true);
      }}><Icon name="branch" size={13}/>并行试改</button>
      {onFiles && <button className="studio-files" type="button" data-testid="composer-files" disabled={!project || pending}
        title={project?'在输入框插入项目文件相对路径，不上传文件':'请先选择项目'}
        onMouseDown={e=>e.preventDefault()} onClick={insertFiles}><Icon name="attach" size={15}/>引用文件</button>}
      {!supplementing && api?.skillsList && <SkillPicker api={api} project={project} selectedIds={skillIds}
        onChange={onSkillIds} onSkillsLoaded={setLoadedSkills} disabled={pending}
        testId="composer-skills" onManageSkills={onManageSkills}/>}
      <div className="composer-hint"><span>{supplementing?(sendShortcut==='ctrl+enter'?'Ctrl+Enter 补充':'Enter 补充'):activeRun?'任务正在执行':(sendShortcut==='ctrl+enter'?'Ctrl+Enter 发送':'Enter 发送')}</span><i/>{sendShortcut==='ctrl+enter'?'Enter 换行':'Shift + Enter 换行'}</div>
    </div>
    {project && <div className="studio-directory" title={project}>工作目录　{project}</div>}
    {parallelOpen && parallelDraft && <ParallelStart key={resetKey} value={parallelDraft} onChange={onParallelDraft} roles={roles} tools={tools} project={project} catalogs={catalogs} onProject={onProject} onStart={onParallelStart} onClose={()=>setParallelOpen(false)}/>}
  </div>;
}
