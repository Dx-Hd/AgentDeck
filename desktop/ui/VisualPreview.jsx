import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Icon} from './components.jsx';
import {RetryStep, retryable} from './Conversation.jsx';
import {focusTarget, readPickerMessage, setPicking} from './preview-target.mjs';
import AdoptionUndo from './AdoptionUndo.jsx';

const captions={running:'试改中',ready:'待采纳',accepted:'已采纳',failed:'试改失败',unchanged:'没有改动',discarded:'已放弃'};
const revisable=state=>['ready','failed','unchanged'].includes(state);
const humanError=error=>String(error?.message || error || '操作未完成。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
const short=value=>String(value || '').replace(/\s+/g,' ').trim();
const targetLabel=target=>short(target?.text) || target?.selector || target?.tag || '网页元素';
const canTry=proposal=>proposal && proposal.state!=='discarded';
const startVersion=p=>p && !['accepted','discarded'].includes(p.state)?'draft':'original';
const handledFocus=new WeakSet();

function preferredWriter(roles) {
  return roles.find(r=>r.name==='前端工程师') || roles.find(r=>/前端|front.?end/i.test(r.name)) ||
    roles.find(r=>r.id==='developer') || roles[0];
}

function storedChoice(key) {
  try {return localStorage.getItem(key);} catch {return '';}
}

function saveChoice(key,id) {
  try {if(id) localStorage.setItem(key,id);else localStorage.removeItem(key);} catch {}
}

function TargetCaption({target}) {
  return <div className="visual-target-caption">
    <div><code>{target.tag}</code><strong title={targetLabel(target)}>{targetLabel(target)}</strong></div>
    <small title={target.file+' · '+target.selector}>{target.file} · {target.selector}</small>
  </div>;
}

export default function VisualPreview({project,thread,roles=[],visible,visualFocus,onVisualSubmit,onVisualAccept,onVisualDiscard,onDiff,onRetry}) {
  const threadId=thread?.id || '';
  const remember='agentdeck:visual:'+threadId+'|'+project;
  const proposals=useMemo(()=>[...(thread?.visualEdits || [])].sort((a,b)=>(b.updatedAt || b.createdAt)-(a.updatedAt || a.createdAt)),[thread?.visualEdits]);
  const [initial]=useState(()=>{
    const external=visualFocus && !handledFocus.has(visualFocus)?visualFocus:null;
    if(external?.open && !external.id) return null;
    const id=external?.id || storedChoice(remember);
    return proposals.find(p=>p.id===id) || proposals.find(p=>p.state==='ready') || proposals[0];
  });
  const [choice,setChoice]=useState(()=>initial?.id || '');
  const [source,setSource]=useState(()=>startVersion(initial));
  const [request,setRequest]=useState(()=>({file:initial?.target.file || '',focus:initial?.target || null,serial:0,rescan:true}));
  const [view,setView]=useState({key:'',files:[],url:'',error:'',file:'',truncated:false});
  const [pageFile,setPageFile]=useState({key:'',file:''});
  const [picking,setIsPicking]=useState(false);
  const [newDraft,setNewDraft]=useState(null);
  const [reworks,setReworks]=useState({});
  const [busy,setBusy]=useState('');
  const [error,setError]=useState('');
  const [locationNote,setLocationNote]=useState('');
  const frame=useRef(null);
  const actualPage=useRef(null);
  const lastFocus=useRef(null);
  const selectionArmed=useRef(false);
  const lock=useRef('');
  const mounted=useRef(true);
  const cachedList=useRef(null);
  const onMessage=useRef(null);
  const lastExternal=useRef(visualFocus && ((visualFocus.open && !visualFocus.id) || (initial && visualFocus.id===initial.id))?visualFocus:null);
  const newText=useRef(null);
  const reasonText=useRef(null);
  const proposal=proposals.find(p=>p.id===choice);
  const latestRun=thread?.runs?.at(-1);
  const recoveryStep=proposal?.state==='failed' && latestRun?.id===proposal.runId
    && latestRun.steps.find(step=>retryable(thread,latestRun,step));
  const draftId=source==='draft' && canTry(proposal)?proposal.id:'';
  const version=draftId?'draft':'original';
  const preparing=Boolean(source==='draft' && ((choice && !proposal) || (proposal?.state==='running' && proposal.prepared===false)));
  const scope=JSON.stringify([project,threadId,draftId,draftId?proposal.revision:0,draftId?proposal.state:'',preparing]);
  const loadKey=JSON.stringify([scope,request.file,request.serial]);
  const loaded=view.key===loadKey;
  const file=loaded?(pageFile.key===loadKey?pageFile.file:view.file):request.file;
  const files=loaded?view.files:[];
  const writers=roles.filter(r=>r.id!=='manager' && r.enabled!==false && r.access==='write');
  const writer=writers.find(r=>r.id===newDraft?.roleId) || preferredWriter(writers);
  const target=proposal?.target || newDraft?.target;
  const reason=proposal && reworks[proposal.id];

  function stopPicking() {
    selectionArmed.current=false;
    setIsPicking(false);
    if(frame.current) setPicking(frame.current,false);
  }
  function navigate(file='',focus=null,rescan=false) {
    actualPage.current=null;
    lastFocus.current=null;
    setLocationNote('');
    setRequest(old=>({file,focus,rescan,serial:old.serial+1}));
  }
  function chooseProposal(p,requestedVersion=startVersion(p)) {
    stopPicking();
    setChoice(p?.id || '');
    saveChoice(remember,p?.id);
    setError('');
    setSource(requestedVersion);
    const mark=p?.target || newDraft?.target;
    navigate(mark?.file || '',mark || null);
  }
  useEffect(()=>{
    if(!visualFocus || handledFocus.has(visualFocus)) return;
    if(lastExternal.current===visualFocus) {handledFocus.add(visualFocus);return;}
    if(visualFocus.open && !visualFocus.id) {
      lastExternal.current=visualFocus;handledFocus.add(visualFocus);chooseProposal(null);return;
    }
    if(!visualFocus.id) return;
    const desired=proposals.find(p=>p.id===visualFocus.id);
    if(desired) {
      lastExternal.current=visualFocus;handledFocus.add(visualFocus);
      chooseProposal(desired);
    }
  },[visualFocus,proposals]);
  useEffect(()=>{
    if(!visible) stopPicking();
  },[visible]);
  useEffect(()=>{
    mounted.current=true;
    const listener=event=>onMessage.current?.(event);
    window.addEventListener('message',listener);
    return ()=>{mounted.current=false;selectionArmed.current=false;window.removeEventListener('message',listener);};
  },[]);

  useEffect(()=>{
    let current=true;
    async function open() {
      let files=[],truncated=false,file=request.file;
      try {
        if(preparing) return;
        if(project) {
          const api=window.agentDeck;
          let listing=cachedList.current?.key===scope?cachedList.current.list:null;
          if(!listing || request.rescan) {
            listing=draftId?await api.previewInfo(threadId,draftId):await api.previewInfo(threadId);
            if(!current) return;
            cachedList.current={key:scope,list:listing};
          }
          files=listing.files || [];truncated=Boolean(listing.truncated);
          file=file || listing.defaultFile || files[0] || '';
          const opened=file?(draftId?await api.previewOpen(threadId,file,draftId):await api.previewOpen(threadId,file)):null;
          if(current) setView({key:loadKey,files,file,url:opened?.url || '',error:'',truncated});
        } else if(current) setView({key:loadKey,files,file:'',url:'',error:'',truncated});
      } catch(err) {
        if(current) setView({key:loadKey,files,file,url:'',error:humanError(err),truncated});
      }
    }
    open();
    return ()=>{current=false;};
  },[loadKey]);

  function highlight(mark) {
    if(!frame.current || !mark) return;
    lastFocus.current={frame:frame.current,mark};
    setLocationNote('');
    focusTarget(frame.current,mark);
  }
  onMessage.current=event=>{
    const element=frame.current;
    if(!element || !loaded) return;
    const data=readPickerMessage(event,element);
    if(!data) return;
    if(data.type==='ready') {
      actualPage.current={frame:element,key:loadKey,file:data.file};
      setPageFile(old=>old.key===loadKey && old.file===data.file?old:{key:loadKey,file:data.file});
      lastFocus.current=null;
      if(visible && selectionArmed.current && !draftId) setPicking(element,true);
      else if(visible && target && request.focus?.selector===target.selector && request.focus.file===data.file && target.file===data.file) highlight(target);
      return;
    }
    if(!visible) return;
    if(data.type==='missing') {
      if(lastFocus.current?.frame===element) setLocationNote('这个版本里找不到原选区。可以切换版本或查看差异。');
      return;
    }
    if(!selectionArmed.current || source!=='original' || draftId || actualPage.current?.frame!==element || actualPage.current?.key!==loadKey) return;
    if(data.type==='cancel') {stopPicking();return;}
    if(data.type!=='selected' || !data.target || data.target.file!==actualPage.current.file) return;
    stopPicking();
    const mark=data.target;
    const same=newDraft?.target.file===mark.file && newDraft?.target.selector===mark.selector;
    setNewDraft({target:mark,roleId:same?newDraft.roleId:preferredWriter(writers)?.id || '',instruction:same?newDraft.instruction:''});
    setChoice('');
    saveChoice(remember,'');
    setError('');
    setLocationNote('');
    requestAnimationFrame(()=>newText.current?.focus());
  };
  function beginPicking() {
    if(picking) {stopPicking();return;}
    selectionArmed.current=true;
    setIsPicking(true);
    setSource('original');
    setError('');
    setLocationNote('');
    if(draftId) {
      navigate(proposal?.target.file || file || '',null);
    } else if(loaded && frame.current) {
      setPicking(frame.current,true);
    }
  }
  function switchVersion(next) {
    if(next===version) return;
    stopPicking();
    setSource(next);
    navigate(target?.file || file || '',target || null);
  }
  function locate() {
    if(!target) return;
    stopPicking();
    if(loaded && actualPage.current?.frame===frame.current && actualPage.current.file===target.file) highlight(target);
    else navigate(target.file,target);
  }
  async function perform(kind,operation,success) {
    if(lock.current) return;
    lock.current=kind;setBusy(kind);setError('');
    try {
      const result=await operation();
      if(mounted.current) success?.(result);
    } catch(err) {if(mounted.current) setError(humanError(err));}
    finally {lock.current='';if(mounted.current) setBusy('');}
  }
  function sendNew() {
    const instruction=newDraft?.instruction.trim();
    if(!newDraft || !writer || !instruction || proposal) return;
    perform('submit',()=>onVisualSubmit({target:newDraft.target,roleId:writer.id,instruction}),result=>{
      if(!result?.proposalId) throw new Error('未收到试改任务编号。');
      setChoice(result.proposalId);saveChoice(remember,result.proposalId);
      setSource('draft');navigate(newDraft.target.file,newDraft.target);setNewDraft(null);
    });
  }
  function editReason(p,open,text=reworks[p.id]?.text || '') {
    setReworks(all=>({...all,[p.id]:{open,text}}));
  }
  function returnToWriter() {
    const instruction=reason?.text.trim();
    if(!proposal || !revisable(proposal.state) || !instruction || !writers.some(r=>r.id===proposal.roleId)) return;
    perform('return',()=>onVisualSubmit({target:proposal.target,roleId:proposal.roleId,instruction,proposalId:proposal.id}),()=>{
      editReason(proposal,false,'');setSource('draft');navigate(proposal.target.file,proposal.target);
    });
  }
  function finish(kind) {
    const action=kind==='accept'?onVisualAccept:onVisualDiscard;
    perform(kind,()=>action(proposal.id),()=>{
      editReason(proposal,false,'');setSource('original');navigate(proposal.target.file,proposal.target,true);
    });
  }

  return <div className="project-preview-view visual-preview">
    <div className="project-preview-toolbar">
      <label className="project-select"><span>网页文件</span><select aria-label="网页文件" data-testid="preview-file" value={file || ''} onChange={e=>{stopPicking();navigate(e.target.value);}} disabled={!files.length || Boolean(busy)}>
        {!file && !files.length && <option value="">选择 HTML 文件</option>}
        {file && !files.includes(file) && <option value={file}>{file}</option>}
        {files.map(name=><option key={name} value={name}>{name}</option>)}
      </select></label>
      <button type="button" className="project-action" aria-label="刷新预览" title="刷新预览和网页列表" onClick={()=>{stopPicking();navigate(file || '',target?.file===file?target:null,true);}} data-testid="preview-refresh"><Icon name="retry" size={15}/>刷新</button>
    </div>
    {proposals.length>0 && <label className="project-select visual-history"><span>试改记录</span><select data-testid="visual-proposal" value={choice} disabled={Boolean(busy)} onChange={e=>chooseProposal(proposals.find(p=>p.id===e.target.value))}>
      <option value="">{newDraft?'新选区 · '+targetLabel(newDraft.target):'浏览原项目'}</option>
      {proposals.map(p=>{
        const similar=proposals.some(q=>q.id!==p.id && q.target.file===p.target.file && targetLabel(q.target)===targetLabel(p.target));
        return <option key={p.id} value={p.id}>{captions[p.state] || p.state} · {p.target.file} · {targetLabel(p.target)}{similar?' · '+p.target.selector+' · '+short(p.instruction).slice(0,28):''}</option>;
      })}
    </select></label>}
    <div className="visual-preview-actions">
      <button type="button" className={'project-action visual-pick'+(picking?' active':'')} aria-pressed={picking} disabled={Boolean(busy) || !project || !onVisualSubmit || (!draftId && (!loaded || !view.url))} title={draftId?'返回原项目，选择新的修改位置':'在原网页中选择要修改的元素'} data-testid="visual-pick" onClick={beginPicking}><Icon name={picking?'close':'edit'} size={14}/>{picking?'取消选择':draftId?'在原项目选元素':'选择元素'}</button>
      {proposal && <div className="visual-versions" role="group" aria-label="预览版本">
        <button type="button" data-testid="visual-original" aria-pressed={version==='original'} disabled={Boolean(busy)} onClick={()=>switchVersion('original')}>原项目</button>
        <button type="button" data-testid="visual-draft" aria-pressed={version==='draft'} disabled={!canTry(proposal) || Boolean(busy)} onClick={()=>switchVersion('draft')}>试改版</button>
      </div>}
    </div>
    {picking && <p className="visual-hint" role="status" data-testid="visual-pick-hint">点击预览里的元素，按 Esc 可取消。</p>}
    {loaded && view.truncated && <small className="project-limit">仅列出先找到的网页。</small>}
    <div className="visual-stage">
      {loaded && view.url?<iframe ref={frame} className="project-frame" data-testid="preview-frame" title={'网页预览 · '+view.file} key={loadKey} src={view.url} sandbox="allow-scripts allow-forms" referrerPolicy="no-referrer" onLoad={e=>{if(visible && selectionArmed.current && !draftId) setPicking(e.currentTarget,true);}}/>:
        <div className="project-empty" role={loaded && view.error?'alert':'status'} data-testid="preview-status">
          <Icon name="screen" size={23}/><strong>{preparing?'正在准备试改项目…':!loaded?'正在打开网页…':view.error?'网页加载失败':project?'没有 HTML 网页':'请先选择项目'}</strong>
          {loaded && view.error?<p>{view.error}</p>:loaded && project?<p>在项目中添加 HTML 文件后，点「刷新」即可预览。</p>:null}
        </div>}
    </div>
    {(!picking && (target || error || locationNote)) && <div className="visual-edit-card" data-testid="visual-edit-card">
      {target && <><div className="visual-card-heading"><span>{proposal?(captions[proposal.state] || proposal.state):'已选元素'}</span><div>
        <button type="button" className="project-text-action" data-testid="visual-focus" onClick={locate}>回到选区</button>
        {proposal && <button type="button" className="project-text-action" data-testid="visual-diff" onClick={()=>onDiff(proposal.id,proposal.target.file)}>查看差异</button>}
        {!proposal && newDraft && <button type="button" className="project-text-action" data-testid="visual-clear" disabled={Boolean(busy)} onClick={()=>{setNewDraft(null);setError('');setLocationNote('');if(frame.current) focusTarget(frame.current,null);}}>移除选区</button>}
      </div></div><TargetCaption target={target}/></>}
      {locationNote && <p className="visual-note" role="status" data-testid="visual-focus-note">{locationNote}</p>}
      {!proposal && newDraft && <div className="visual-form">
        <label className="field">修改要求<textarea ref={newText} rows={2} placeholder="希望这个元素怎样改？" value={newDraft.instruction} onChange={e=>setNewDraft({...newDraft,instruction:e.target.value})} data-testid="visual-instruction"/></label>
        <div className="visual-submit-row"><label className="visual-writer"><span>交给</span><select aria-label="执行职位" data-testid="visual-role" value={writer?.id || ''} onChange={e=>setNewDraft({...newDraft,roleId:e.target.value})}>
          {!writers.length && <option value="">暂无可写职位</option>}{writers.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
        </select></label>
        <button type="button" className="primary" data-testid="visual-submit" disabled={Boolean(busy) || !writer || !newDraft.instruction.trim()} onClick={sendNew}>{busy==='submit'?'正在派活…':'派发试改'}</button></div>
        {!writers.length && <p className="visual-note">在职位管理启用一个可修改文件的职位后，即可派活。</p>}
      </div>}
      {proposal && <>
        <p className="visual-instruction-history">{proposal.instruction}</p>
        {recoveryStep && onRetry && <RetryStep key={recoveryStep.id} run={latestRun} step={recoveryStep} onRetry={onRetry} pending={Boolean(busy)} details scope="preview-"/>}
        <div className="visual-meta"><span>{proposal.roleName || roles.find(r=>r.id===proposal.roleId)?.name || '执行职位'}</span>{proposal.revision>0 && <span>第 {proposal.revision} 版</span>}{Array.isArray(proposal.files) && proposal.files.length>0 && <span>{proposal.files.length} 个文件</span>}</div>
        {proposal.error && <p className="inline-error" role="alert">{proposal.error}</p>}
        {(proposal.state==='unchanged' || (proposal.state==='ready' && !proposal.files?.length)) && <p className="visual-note">这一版没有文件改动，可以补充要求再试。</p>}
        {revisable(proposal.state) && !reason?.open && <div className="visual-decision">
          {proposal.state==='ready' && <button type="button" className="primary" data-testid="visual-accept" disabled={Boolean(busy) || !proposal.files?.length || !onVisualAccept} onClick={()=>finish('accept')}>{busy==='accept'?'正在采纳…':'采纳到原项目'}</button>}
          <button type="button" className="project-action" data-testid="visual-rework" disabled={Boolean(busy) || !onVisualSubmit} onClick={()=>{editReason(proposal,true);setError('');requestAnimationFrame(()=>reasonText.current?.focus());}}>退回重做</button>
          <button type="button" className="project-text-action visual-discard" data-testid="visual-discard" disabled={Boolean(busy) || !onVisualDiscard} onClick={()=>finish('discard')}>放弃试改</button>
        </div>}
        {proposal.state==='accepted' && <div className="visual-decision"><AdoptionUndo target={{threadId:thread.id,runId:proposal.runId,proposalId:proposal.id}} receipt={proposal.undo}
          onApplied={()=>navigate(proposal.target.file,proposal.target,true)} disabled={Boolean(busy)}/></div>}
        {revisable(proposal.state) && reason?.open && <div className="visual-form">
          <label className="field">退回理由<textarea ref={reasonText} rows={2} data-testid="visual-reason" placeholder="写下需要原职位继续调整的地方" value={reason.text} onChange={e=>editReason(proposal,true,e.target.value)}/></label>
          {!writers.some(r=>r.id===proposal.roleId) && <p className="visual-note">请先在职位管理恢复原职位的启用状态和文件修改权限。</p>}
          <div className="visual-decision"><button className="primary" type="button" data-testid="visual-resubmit" disabled={Boolean(busy) || !reason.text.trim() || !writers.some(r=>r.id===proposal.roleId)} onClick={returnToWriter}>{busy==='return'?'正在派活…':'交回原职位'}</button><button type="button" className="project-text-action" onClick={()=>editReason(proposal,false)}>暂不退回</button></div>
        </div>}
      </>}
      {error && <p className="inline-error" role="alert" data-testid="visual-error">{error}</p>}
    </div>}
  </div>;
}

