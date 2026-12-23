import React, {Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Avatar, Icon, projectName, useProviderName} from './components.jsx';
import {Button} from './affectui/index.jsx';
import {RoundModels, draftContext, modelName, roleProfile, useVisibleCatalogs} from './ModelChoices.jsx';
import {ChatConditions} from './DeliveryConditions.jsx';
import {newParallelDraft} from './parallel-draft.mjs';
import SkillPicker,{SkillChips} from './SkillPicker.jsx';
const ParallelStart=lazy(()=>import('./ParallelStart.jsx'));
import {isReviewRole} from '../core/role-mentions.cjs';
import {dispatchPreview,buildPreset,presetBody,reviewSelection,developThenReviewLine,hasDevelopThenReviewLine} from './dispatch-preview.mjs';
import {supplementRecipients,resolveRecipient} from './supplement-recipient.mjs';
import {buildReuseQuickDraftText,resolveReuseQuickDispatch} from '../core/reuse-quick-dispatch.cjs';
import './composer-actions.css';

const developThenReview={id:'develop-then-review',label:'开发后审查'};
const quickDevelopReviewChoice={id:'quick-develop-review',label:'快速开发后审查'};
export {isReviewRole,developThenReviewLine,hasDevelopThenReviewLine};

function PermissionPreview({preview}) {
  return <div className="compose-permissions" id="task-permissions" data-testid="dispatch-permission-preview"
    data-scope={preview.kind} role="status">
    {preview.kind==='round-read-only' && <><strong>{preview.explicit?'已锁定整轮只读':'整轮只读'}</strong><span>所有职位仅可查看和分析。</span></>}
    {preview.kind==='explicit-write' && <><strong>已锁定允许写入</strong><span>仅具备写权的职位可改文件，只读职位仍保持只读。</span></>}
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
  tools,mentionRoles,parallelDraft,onParallelDraft,onParallelStart,onQueue,onSteer,onAskAside,quickDevelopReview=false,onClearQuickDevelopReview,localSummary=false,onLocalSummary,hasPluginCommands=false,preReviewConfigured=false,projectTeam,thread=null,continuesNamedDraft=false,sendShortcut='enter',noToolsBlocked=false,
  api=null,skillIds=[],onSkillIds,onManageSkills,developThenReview:ordered=false,dispatchPreset,explicitAccess='auto',onExplicitAccess,
  supplementTarget,onSupplementTarget}) {
  const providerName=useProviderName();
  const preview=useMemo(()=>project && !activeRun?
    dispatchPreview({text,roles,allRoles:mentionRoles || roles,team:projectTeam,overrides,acceptance,
      hasPluginCommands,continuesNamedDraft,developThenReview:ordered,quickDevelopReview,explicitAccess}):null,
  [project,activeRun,text,roles,mentionRoles,projectTeam,overrides,acceptance,hasPluginCommands,continuesNamedDraft,ordered,quickDevelopReview,explicitAccess]);
  const permissionPreview=preview?.permission;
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
  const [sendingTo,setSendingTo]=useState(null);
  const [loadedSkills,setLoadedSkills]=useState([]);
  const supplementing=Boolean(activeRun && onSupplement);
  const recipients=supplementRecipients(activeRun,{canSteer:Boolean(onSteer),canQueue:Boolean(onQueue)});
  const target=resolveRecipient(activeRun,recipients,supplementTarget);
  const expired=Boolean(!activeRun && supplementTarget && text.trim());
  const awaitingSteer=Boolean(activeRun && sendingTo?.stepId && sendingTo.runId===activeRun.id);
  const shortcut=sendShortcut==='ctrl+enter'?'Ctrl+Enter':'Enter';
  const body=presetBody(text,dispatchPreset);
  const baseIds=useMemo(()=>draftContext(body,mentionRoles || roles).ids,[body,mentionRoles,roles]);
  const selection=useMemo(()=>reviewSelection({roles,allRoles:mentionRoles || roles,named:baseIds,tools,overrides}),
    [roles,mentionRoles,baseIds,tools,overrides]);
  const mention=supplementing?null:mentionAt(text,caret);
  const anchor=mention ? mention.start+'|'+mention.query : '';
  const query=mention?.query.toLocaleLowerCase();
  const {choices,members}=useMemo(()=>{
    if(!mention) return {choices:[],members:[]};
    const nextChoices=roles.filter(role=>role.name.toLocaleLowerCase().includes(query))
      .map(role=>({id:role.id,label:role.name,role}));
    const draftMentionIds=draftContext(text.slice(0,mention.start)+text.slice(caret),mentionRoles || roles).ids;
    const choice=reviewSelection({roles,allRoles:mentionRoles || roles,named:draftMentionIds,tools,overrides});
    const nextMembers=choice?.members || [];
    const [developerRole,...selectedReviewers]=nextMembers;
    const allowedQuickIds=new Set(nextMembers.map(role=>role.id));
    const extraQuickMentions=[...draftMentionIds].filter(id=>!allowedQuickIds.has(id));
    const quickMatchesQuery=!query || quickDevelopReviewChoice.label.toLocaleLowerCase().startsWith(query);
    if(project && quickMatchesQuery && choice) {
      if(hasPluginCommands) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'草稿含插件命令，请用普通入口'});
      else if(choice.hint) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:choice.hint});
      else if(developerRole.access!=='write') nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'需要开发职位具备写入权限'});
      else if(selectedReviewers.length!==1) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'请仅选择一个审查职位'});
      else if(extraQuickMentions.length) nextChoices.push({...quickDevelopReviewChoice,disabled:true,hint:'仅支持开发与单个审查职位'});
      else nextChoices.push({...quickDevelopReviewChoice,members:nextMembers,quick:true});
    }
    if(project && developThenReview.label.includes(query) && choice) {
      if(choice.hint) nextChoices.push({...developThenReview,disabled:true,hint:choice.hint});
      else nextChoices.push({...developThenReview,members:nextMembers});
    }
    return {choices:nextChoices,members:nextMembers};
  },[Boolean(mention),mention?.start,query,roles,tools,overrides,text,caret,mentionRoles,project,hasPluginCommands]);
  const showMenu=Boolean(focused && mention && dismissed!==anchor && choices.length);
  useVisibleCatalogs(catalogs,showMenu?choices.filter(choice=>choice.role).map(choice=>roleProfile(choice.role,overrides).provider):[]);
  const index=Math.min(selected,Math.max(0,choices.length-1));
  const disabled=!text.trim() || !project || pending ||
    (supplementing?!target:noToolsBlocked || expired || Boolean(dispatchPreset && !body.trim()));
  const showDispatch=Boolean(preview && !expired && !noToolsBlocked && !quickDevelopReview);
  const presetKind=dispatchPreset?.kind || (ordered?'ordered':'auto');
  const automatic=![...baseIds].some(id=>id!=='manager');
  const description=preview && (preview.error || [preview.assignment,preview.access,preview.tests].filter(Boolean).join(' · '));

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

  function edit(value,next,mode=false,preset) {
    caretAfterEdit.current=value===text?null:next;
    if(value===text) input.current?.setSelectionRange(next,next);
    setText(value,mode,preset);
    setCaret(next);
    setSelected(0);
    setDismissed('');
    input.current?.focus();
  }
  function replace(from,to,value) {
    edit(text.slice(0,from)+value+text.slice(to),from+value.length);
  }
  function changePreset(kind) {
    if(kind==='ordered' && !selection?.members) return;
    const next=buildPreset(body,kind,selection?.members,baseIds);
    edit(next.text,next.caret,kind,next.preset);
  }
  function chooseRecipient(key) {
    if(!recipients.some(item=>item.key===key)) return;
    onSupplementTarget({runId:activeRun.id,key});
    input.current?.focus();
  }
  async function submitSupplement() {
    if(disabled || !target || !activeRun) return;
    if(target.key==='steps') return onSupplement();
    if(target.key==='next') return onQueue();
    setSendingTo({runId:activeRun.id,stepId:target.stepId});
    try {await onSteer(target.stepId,target.attempt);}
    finally {setSendingTo(null);}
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
      if(supplementing) void submitSupplement();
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
      <textarea ref={input} id="task-prompt" data-testid="prompt" data-draft={resetKey} rows={2} aria-label={supplementing?'补充要求':'任务输入'} placeholder={activeRun?'写下要补充的要求…':'描述任务，输入 @ 选择协作职位…'} value={text} aria-autocomplete={supplementing?undefined:'list'} aria-controls={showMenu?'role-picker':undefined} aria-activedescendant={showMenu?'mention-item-'+index:undefined} aria-describedby={[permissionPreview && 'task-permissions',showDispatch && 'dispatch-summary',supplementing && 'supplement-recipient'].filter(Boolean).join(' ') || undefined}
        onChange={e=>{setText(e.target.value);setCaret(e.target.selectionStart);setDismissed('');}}
        onSelect={e=>setCaret(e.currentTarget.selectionStart)} onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
        onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;compositionEnded.current=performance.now();}} onKeyDown={keyDown}/>
      {expired && <div className="composer-expired" data-testid="supplement-expired" role="status">
        <span>原任务已结束，补充内容已保留。</span>
        <button type="button" className="link-btn" onClick={()=>{onSupplementTarget(null);input.current?.focus();}}>改为下一轮草稿</button>
      </div>}
      {showDispatch && <div className="composer-plan">
        <select className="composer-route" aria-label="选择本轮分工" data-testid="dispatch-preset" value={presetKind} disabled={pending}
          onChange={e=>changePreset(e.target.value)}>
          <option value="auto">{automatic?'自动分工':'按点名分工'}</option>
          <option value="read">只读分析</option>
          <option value="ordered" disabled={!selection?.members}>开发后审查{!selection?.members?' · '+(selection?.hint || '需要可用的开发和审查职位'):''}</option>
        </select>
        {onExplicitAccess && <div className="explicit-access-pills" role="group" aria-label="本轮权限模式" data-testid="explicit-access-pills">
          {[['auto','自动','按任务语义判断权限'],['read','只读','强制整轮只读，跳过正则判定'],['write','可写','允许具备写权的职位修改文件，只读职位保持只读']].map(([value,label,title])=>
            <button key={value} type="button" disabled={pending} title={title}
              aria-pressed={explicitAccess===value}
              className={'explicit-access-pill'+(explicitAccess===value?' is-active':'')}
              data-testid={'explicit-access-'+value}
              onClick={()=>onExplicitAccess(value)}>{label}</button>)}
        </div>}
        <span className={'composer-plan-summary'+(preview.error?' has-error':'')} id="dispatch-summary" data-testid="dispatch-summary" role="status">
          {description || (selection?.members?'可切换为只读分析或开发后审查':'可切换为只读分析')}
        </span>
      </div>}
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
        <span className="quick-develop-review-label" title={description}><Icon name="route" size={14}/>{preReviewConfigured?'已选快速开发后审查 · 跳过规划（开发 → 工作台测试 → 只读审查 → 汇总）':'已选快速开发后审查 · 跳过规划（开发 → 只读审查 → 汇总 · 未配置审查前测试）'}</span>
        {preReviewConfigured && projectTeam?.autoReviewTest==='npm:test:review' && onLocalSummary &&
          <label className="quick-local-summary" title="仅本轮生效。组合测试与独立审查通过后，由工作台整理回执和原文。自定义指令、返工或证据不足时仍由经理汇总。">
            <input type="checkbox" data-testid="quick-local-summary" checked={localSummary}
              onChange={e=>onLocalSummary(e.target.checked)}/>优先本地汇总
          </label>}
        <button type="button" className="quick-develop-review-reset" data-testid="quick-develop-review-reset" onMouseDown={e=>e.preventDefault()} onClick={()=>{onClearQuickDevelopReview?.();input.current?.focus();}}>恢复普通入口</button>
      </div>}
      <div className={'composer-tools'+(supplementing?' composer-tools-supplement':'')}>
        {supplementing ? <>
          {activeRun.goal?<span id="supplement-recipient" className="supplement-goal">持续目标需先暂停再调整</span>:
            <label className="composer-recipient">发给
              <select className="composer-route" aria-label="选择补充接收对象" id="supplement-recipient" data-testid="supplement-recipient"
                title={target?.hint} value={target?.key || ''} disabled={pending} onChange={e=>chooseRecipient(e.target.value)}>
                {!target && <option value="" disabled>原目标已失效，请重选</option>}
                {recipients.map(item=><option key={item.key} value={item.key}>{item.label}</option>)}
              </select>
            </label>}
          {onAskAside && <Button className="compose-supplement" size="sm" variant="secondary" data-testid="ask-aside" title="让项目经理在新对话中只读回答，不补充给主任务。同项目忙时排队。" disabled={!text.trim() || !project || pending} onClick={onAskAside}>单独提问</Button>}
          {!activeRun.goal && <Button className="compose-supplement send-recipient" size="sm" data-testid="send-supplement" title={target?.hint}
            aria-label={target?'发给'+target.label+' ('+shortcut+')':'请重选接收对象'} disabled={disabled} onClick={submitSupplement}>
            {awaitingSteer?'等待工具确认':<>发送 <kbd>{shortcut}</kbd></>}
          </Button>}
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
      <div className="composer-hint">{!supplementing && <><span>{activeRun?'任务正在执行':shortcut+' 发送'}</span><i/></>}{sendShortcut==='ctrl+enter'?'Enter 换行':'Shift + Enter 换行'}</div>
    </div>
    {project && <div className="studio-directory" title={project}>工作目录　{project}</div>}
    {parallelOpen && parallelDraft && <Suspense fallback={null}><ParallelStart key={resetKey} value={parallelDraft} onChange={onParallelDraft} roles={roles} tools={tools} project={project} catalogs={catalogs} onProject={onProject} onStart={onParallelStart} onClose={()=>setParallelOpen(false)}/></Suspense>}
  </div>;
}
