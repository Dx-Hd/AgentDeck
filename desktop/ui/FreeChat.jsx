import React,{useState,useEffect,useLayoutEffect,useCallback,useRef,useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {Icon,RichText,SnowflakeSpinner,projectName} from './components.jsx';
import {Button} from './affectui/index.jsx';
import ModelIcon from './studio/ModelIcon.jsx';
import FreeModelPicker from './FreeModelPicker.jsx';
import PluginDialog from './PluginDialog.jsx';
import DiffPatch from './DiffPatch.jsx';
import CliOnboardingCard from './CliOnboardingCard.jsx';
import SkillPicker,{SkillChips} from './SkillPicker.jsx';
import './free-chat.css';

const errorText=e=>String(e.message||e).replace(/^.*?Error: /,'');
const names=['codex','antigravity','claude-code'];

function FreeReply({text}) {
  const [expanded,setExpanded]=useState(false);
  const value=String(text || '');
  const long=value.length>2200;
  return <>
    <RichText text={long && !expanded?value.slice(0,1900)+'…':value}/>
    {long && <button className="link-btn" type="button" onClick={()=>setExpanded(v=>!v)}>
      {expanded?'收起长回复':'展开完整回复'}<Icon name={expanded?'down':'chevron'} size={13}/>
    </button>}
  </>;
}

function CopyReplyButton({text,api}) {
  const [copied,setCopied]=useState(false);
  const timer=useRef(null);
  useEffect(()=>()=>{if(timer.current) clearTimeout(timer.current);},[]);
  async function handleCopy() {
    try {
      if(api?.copyDelivery) await api.copyDelivery(text);
      else if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else return;
      setCopied(true);
      if(timer.current) clearTimeout(timer.current);
      timer.current=setTimeout(()=>setCopied(false),1600);
    } catch {}
  }
  return <button type="button" className="link-btn" onClick={handleCopy}>
    <Icon name={copied?'check':'file'} size={12}/><span>{copied?'已复制':'复制回复'}</span>
  </button>;
}

export default function FreeChat({
  api,
  tools,
  id,
  onSelect,
  draftStore,
  drafts,
  setDrafts,
  project,
  selectedProject,
  onSelectProject,
  projects,
  onProject,
  onConvert,
  onArchive,
  onHistoryChange,
  sendShortcut='enter',
  quotas,
  codexReading,
  noToolsReady=false,
  onOpenTools,
  onRefreshTools,
  toolsPending=false,
  onManageSkills,
}){
  const choices=names.map(key=>tools.find(t=>t.id===key&&t.available&&(!t.access||t.access.includes('read')))).filter(Boolean);
  const [chat,setChat]=useState(null);
  const [choice,setChoice]=useState({});
  const [accounts,setAccounts]=useState([]);
  const [catalog,setCatalog]=useState(null);
  const [revision,refresh]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [failure,setFailure]=useState('');
  const [access,setAccess]=useState('read');
  const [projectMenuOpen,setProjectMenuOpen]=useState(false);
  const [projectMenuPos,setProjectMenuPos]=useState(null);
  const [convertTarget,setConvertTarget]=useState('');
  const [diffView,setDiffView]=useState(null);
  const [skillIds,setSkillIds]=useState([]);
  const [loadedSkills,setLoadedSkills]=useState([]);
  const scroll=useRef(null),follow=useRef(true);
  const locked=useRef(false);
  const previewReq=useRef(0);
  const projectMenuRef=useRef(null);
  const projectBtnRef=useRef(null);
  const projectMenuPortalRef=useRef(null);
  const subscribeDraft=useCallback(listener=>draftStore?draftStore.subscribe(id,listener):()=>{},[draftStore,id]);
  const readDraft=useCallback(()=>draftStore?draftStore.get(id):'',[draftStore,id]);
  const storeText=useSyncExternalStore(subscribeDraft,readDraft);
  const text=draftStore?storeText:(drafts?.[id]||'');
  const setText=useCallback(value=>{
    if(draftStore) draftStore.set(id,value);
    else setDrafts?.(prev=>({...prev,[id]:value}));
  },[draftStore,id,setDrafts]);
  const current=chat?.id===id?chat:null;
  const last=current?.messages.at(-1);
  const running=last?.status==='running';
  const loading=!!id&&!current;
  const provider=choice.provider||choices[0]?.id;
  const tool=choices.find(t=>t.id===provider);
  const agy=provider==='antigravity';
  const account=agy?accounts.find(a=>a.id===choice.accountId&&!a.unavailable):null;
  const entry=catalog?.models.find(m=>m.id===choice.model);
  const blocked=busy||loading||running;
  const activeProject=current?(current.project??''):(selectedProject||'');
  const canWrite=Boolean(activeProject) && (!tool?.access || tool.access.includes('write'));
  const effectiveAccess=activeProject&&canWrite?access:'read';
  const empty=!current && !loading;

  const updateProjectMenuPos=useCallback(()=>{
    if(!projectBtnRef.current) return;
    const rect=projectBtnRef.current.getBoundingClientRect();
    const vw=window.innerWidth,vh=window.innerHeight;
    const topSafe=74,edge=12,gap=7;
    const width=Math.min(280,Math.max(210,vw-edge*2));
    const left=Math.max(edge,Math.min(rect.left,vw-width-edge));
    const spaceAbove=Math.max(0,rect.top-topSafe-gap);
    const spaceBelow=Math.max(0,vh-rect.bottom-edge-gap);
    if(spaceAbove>=180 || spaceAbove>=spaceBelow) {
      setProjectMenuPos({minWidth:210,maxWidth:width,left,bottom:vh-rect.top+gap,maxHeight:Math.max(120,Math.min(280,spaceAbove))});
    } else {
      setProjectMenuPos({minWidth:210,maxWidth:width,left,top:Math.max(topSafe,rect.bottom+gap),maxHeight:Math.max(120,Math.min(280,spaceBelow))});
    }
  },[]);

  useLayoutEffect(()=>{
    if(!projectMenuOpen){setProjectMenuPos(null);return;}
    updateProjectMenuPos();
  },[projectMenuOpen,updateProjectMenuPos]);

  useEffect(()=>{
    if(!projectMenuOpen) return;
    let raf=0;
    const schedulePos=()=>{
      if(raf) return;
      raf=requestAnimationFrame(()=>{raf=0;updateProjectMenuPos();});
    };
    function down(e){
      if(projectMenuRef.current?.contains(e.target) || projectMenuPortalRef.current?.contains(e.target)) return;
      setProjectMenuOpen(false);
    }
    function key(e){
      if(e.key==='Escape'){
        e.stopPropagation();
        setProjectMenuOpen(false);
        projectBtnRef.current?.focus({preventScroll:true});
        return;
      }
      if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return;
      const menu=projectMenuPortalRef.current;
      if(!menu) return;
      const items=[...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')];
      if(!items.length) return;
      e.preventDefault();
      const idx=items.indexOf(document.activeElement);
      const next=e.key==='Home'?0:e.key==='End'?items.length-1:
        e.key==='ArrowDown'?(idx+1)%items.length:(idx<=0?items.length-1:idx-1);
      items[next]?.focus({preventScroll:true});
    }
    document.addEventListener('pointerdown',down);
    document.addEventListener('keydown',key);
    window.addEventListener('resize',schedulePos);
    window.addEventListener('scroll',schedulePos,true);
    return ()=>{
      if(raf) cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown',down);
      document.removeEventListener('keydown',key);
      window.removeEventListener('resize',schedulePos);
      window.removeEventListener('scroll',schedulePos,true);
    };
  },[projectMenuOpen,updateProjectMenuPos]);

  useEffect(()=>{
    if(!projectMenuOpen || !projectMenuPos) return;
    const menu=projectMenuPortalRef.current;
    if(!menu) return;
    const target=menu.querySelector('[role="menuitem"].active:not(:disabled)') || menu.querySelector('[role="menuitem"]:not(:disabled)');
    target?.focus({preventScroll:true});
  },[projectMenuOpen,projectMenuPos]);

  useEffect(()=>{
    if(!activeProject && access!=='read') setAccess('read');
    if(activeProject && !canWrite && access==='write') setAccess('read');
  },[activeProject,canWrite,access]);

  useEffect(()=>{
    let live=true;
    follow.current=true;
    previewReq.current++;
    setError('');setChat(null);setDiffView(null);setSkillIds([]);
    if(id)api.chatRead(id).then(data=>{
      if(!live)return;
      setChat(data);
      if(typeof data.project==='string') onSelectProject?.(data.project);
      setConvertTarget(data.project || project || '');
      const m=data.messages.at(-1);
      if(m){
        setChoice({provider:m.provider,accountId:m.accountId,model:m.model,effort:m.effort});
        if(m.access==='write' && data.project) setAccess('write');
        else setAccess('read');
      }
    }).catch(e=>{if(live)setError(errorText(e));});
    else {
      setAccess('read');
      setConvertTarget(selectedProject || project || '');
    }
    return ()=>{live=false;};
  },[id,api]);

  useEffect(()=>{
    if(!id || !api) return;
    if(api.subscribeFreeChat) {
      let live=true,loadingRead=false,dirty=false;
      async function pull(){
        if(loadingRead){dirty=true;return;}
        loadingRead=true;
        try {
          do {
            dirty=false;
            const next=await api.chatRead(id);
            if(!live) return;
            setChat(next);
            if(next.messages.at(-1)?.status!=='running') onHistoryChange?.();
          } while(live && dirty);
        } catch(e){if(live)setError(errorText(e));}
        finally{loadingRead=false;}
      }
      const unsub=api.subscribeFreeChat(payload=>{
        if(payload?.id===id) void pull();
      });
      if(running) void pull();
      return ()=>{live=false;unsub();};
    }
    if(!running)return;
    let live=true,timer;
    async function poll(){
      try{
        const next=await api.chatRead(id);
        if(!live)return;
        setChat(next);
        if(next.messages.at(-1)?.status==='running')timer=setTimeout(poll,450);
        else onHistoryChange?.();
      }catch(e){if(live)setError(errorText(e));}
    }
    timer=setTimeout(poll,350);
    return ()=>{live=false;clearTimeout(timer);};
  },[running,id,api,onHistoryChange]);

  useEffect(()=>{
    if(follow.current&&scroll.current)scroll.current.scrollTop=scroll.current.scrollHeight;
  },[chat]);

  useEffect(()=>{
    let live=true;
    setAccounts([]);setFailure('');setCatalog(null);
    if(!agy||loading||!tool)return;
    api.chatOptions({provider}).then(rows=>{
      if(!live)return;
      if(!rows.length)throw new Error('没有可用账号，请在顶部「工具与额度」中登录。');
      setAccounts(rows);
      setChoice(c=>{
        const keep=c.accountId && rows.some(r=>r.id===c.accountId && !r.unavailable);
        const nextId=keep?c.accountId:((rows.find(r=>r.selected && !r.unavailable)||rows.find(r=>!r.unavailable))?.id||'');
        return {...c,accountId:nextId};
      });
    }).catch(e=>{if(live)setFailure(errorText(e));});
    return ()=>{live=false;};
  },[api,provider,tool?.path,tool?.revision,revision,loading]);

  useEffect(()=>{
    setCatalog(null);
    if(!tool||loading||agy&&!account)return;
    let live=true;
    setFailure('');
    api.chatOptions({provider,accountId:account?.id,token:account?.token}).then(data=>{
      if(!live)return;
      if(!data.models.length)throw new Error('未获取到可用模型。');
      setCatalog(data);
      setChoice(c=>{
        const preferred=data.models.find(m=>m.id===(c.model||data.defaultModel));
        const model=preferred||(!c.model&&data.models[0]);
        return {...c,model:model?.id||'',effort:model?.efforts?.includes(c.effort)?c.effort:''};
      });
    }).catch(e=>{if(live)setFailure(errorText(e));});
    return ()=>{live=false;};
  },[api,provider,account,revision,loading,tool?.path,tool?.revision]);

  async function run(fn){
    if(locked.current)return;
    locked.current=true;setBusy(true);setError('');
    try{await fn();}catch(e){setError(errorText(e));}
    finally{locked.current=false;setBusy(false);}
  }

  const canSendModel=Boolean(tool&&entry&&(!agy||account)&&!blocked);
  const ready=canSendModel&&Boolean(text.trim());
  function sendText(questionText,{clearInput=false}={}){
    const value=String(questionText||'').trim();
    if(!canSendModel||!value)return;
    run(async()=>{
      let ticket=catalog.ticket;
      if(Date.now()>=catalog.expires-1000){
        const nextCatalog=await api.chatOptions({provider,accountId:account?.id,token:account?.token});
        setCatalog(nextCatalog);
        if(!nextCatalog.models.some(m=>m.id===entry.id))throw new Error('当前模型已不可用，请重新选择。');
        ticket=nextCatalog.ticket;
      }
      const next=await api.chatStart({
        id,text:value,ticket,model:entry.id,effort:choice.effort||'',
        project:activeProject||'',access:effectiveAccess,
        ...(skillIds.length?{skillIds}:{}),
      });
      if(clearInput) { setText(''); setSkillIds([]); }
      follow.current=true;setChat(next);
      onHistoryChange?.();
      if(!id)onSelect(next.id);
    });
  }
  function send(){
    if(!ready)return;
    sendText(text,{clearInput:true});
  }

  function changeProject(nextPath){
    setProjectMenuOpen(false);
    run(async()=>{
      let target=nextPath;
      if(nextPath==='$pick'){
        target=await onProject('$pick');
        if(!target) return;
      }
      onSelectProject?.(target);
      if(id && api.chatSetProject){
        const updated=await api.chatSetProject({id,project:target||''});
        setChat(updated);
        onHistoryChange?.();
      }
      setConvertTarget(target || project || '');
    });
  }

  function openFilePreview(file){
    if(!current?.id || !api?.chatFileDiff) return;
    const req=++previewReq.current;
    setDiffView({file,loading:true,kind:'',content:'',error:''});
    api.chatFileDiff({id:current.id,file}).then(res=>{
      if(req!==previewReq.current) return;
      setDiffView({file:res.file||file,loading:false,kind:res.kind,content:res.content||'',error:''});
    }).catch(e=>{
      if(req!==previewReq.current) return;
      setDiffView({file,loading:false,kind:'',content:'',error:errorText(e)});
    });
  }

  function openProjectPath(file=''){
    if(!current?.id || !api?.chatOpenFile) return;
    api.chatOpenFile({id:current.id,file}).catch(e=>setError(errorText(e)));
  }

  const targetProjectForConvert=convertTarget || activeProject || project || '';
  const canTransfer=current?.messages.some(m=>m.status==='done');
  const transferred=current?.task?.turn===current?.messages.length&&current?.task?.project===targetProjectForConvert&&!text.trim();
  const ctrlSend=sendShortcut==='ctrl+enter';

  return <div className={'chat-workspace free-chat'+(empty?' is-empty':'')} data-testid="free-chat">
    {current?.archivedAt>0 && <div className="archived-banner" role="status" data-testid="free-archived-banner">
      <span><Icon name="archive" size={14}/>此自由对话已归档。发送新消息或点击右侧按钮可恢复到列表。</span>
      {onArchive && <button type="button" className="subtle small-button" data-testid="free-unarchive-banner"
        disabled={blocked} onClick={()=>run(async()=>{
          await onArchive({id:current.id,title:current.title},false);
          const refreshed=await api.chatRead(current.id);
          setChat(refreshed);
        })}>取消归档</button>}
    </div>}
    <div className={'transcript free-log'+(empty?' empty':'')} ref={scroll}
      onScroll={e=>{const s=e.currentTarget;follow.current=s.scrollHeight-s.clientHeight-s.scrollTop<70;}}>
      {!current?<div className="welcome free-welcome">
        <h2>{loading?'正在打开对话…':'想聊点什么？'}</h2>
        {!loading&&<span className="free-welcome-sub">{activeProject?('关联项目：'+projectName(activeProject)):'直接与模型对话，也可在下方选择项目文件夹。'}</span>}
        {!loading && !activeProject && project && <button type="button" className="subtle small-button free-link-project"
          data-testid="free-link-active-project" disabled={blocked} onClick={()=>changeProject(project)}>
          <Icon name="folder" size={13}/><span>关联当前项目：{projectName(project)}</span>
        </button>}
        {!loading && noToolsReady && <CliOnboardingCard onOpenTools={onOpenTools} onRefreshTools={onRefreshTools} pending={toolsPending}/>}
      </div>:<div className="transcript-inner">
        {current.messages.map((m,i)=><article className="free-turn" key={m.id || m.at || i}>
          <div className="free-question">{m.question}</div>
          <div className="free-author">
            <ModelIcon provider={m.provider} model={m.model} size={17}/>
            <strong>{m.model}</strong>
            <small>{m.accountName}</small>
            {m.access==='write'&&<span className="free-access-pill write">可修改</span>}
          </div>
          <FreeReply text={m.answer}/>
          {!!m.files?.length&&<div className="free-files">
            <span>改动文件：</span>
            {m.files.map(f=>api?.chatFileDiff && current?.project
              ?<button key={f} type="button" className="free-file-chip" data-testid={'free-file-'+f}
                title="点击查看差异或文件内容" onClick={()=>openFilePreview(f)}>
                <Icon name="file" size={12}/><code>{f}</code>
              </button>
              :<code key={f}>{f}</code>)}
            {api?.chatOpenFile && current?.project && <button type="button" className="free-file-open"
              onClick={()=>openProjectPath('')}><Icon name="folder" size={12}/>打开目录</button>}
          </div>}
          {m.status==='running'&&<small className="free-status is-running" role="status" data-testid="free-thinking"><SnowflakeSpinner size={15}/><span>正在回复…</span></small>}
          {m.status==='failed'&&<div className="free-error" role="alert">{m.error}</div>}
          {['stopped','interrupted'].includes(m.status)&&<small className="free-status">回复已停止</small>}
          <div className="free-turn-actions">
            {m.status==='done' && m.answer && <CopyReplyButton text={m.answer} api={api}/>}
            {i===current.messages.length-1 && m.status!=='running' && canSendModel && <button type="button" className="link-btn" data-testid="free-regenerate"
              onClick={()=>sendText(m.question,{clearInput:false})}><Icon name="retry" size={12}/><span>重新生成</span></button>}
            {['stopped','interrupted','failed'].includes(m.status)&&<button type="button" className="link-btn" disabled={!!text||blocked} onClick={()=>setText(m.question)}>重新编辑</button>}
          </div>
        </article>)}
      </div>}
    </div>
    <div className="composer-wrap">
      {(failure||error)&&<div className="free-error" role="alert">{error||failure}</div>}
      {canTransfer&&<div className="free-transfer-bar">
        <span className="free-transfer-label"><Icon name="route" size={14}/>需要多人协作？</span>
        <select aria-label="开发目标项目" title={targetProjectForConvert||'选择项目'} value={targetProjectForConvert} disabled={blocked}
          onChange={e=>{
            const val=e.target.value;
            if(val==='$pick'){
              run(async()=>{
                const picked=await onProject('$pick');
                if(picked) setConvertTarget(picked);
              });
            } else {
              setConvertTarget(val);
            }
          }}>
          {!targetProjectForConvert&&<option value="" disabled>选择目标项目</option>}
          {projects.filter(g=>g.path).map(g=><option value={g.path} key={g.key}>{g.name}</option>)}
          <option value="$pick">＋ 选择文件夹</option>
        </select>
        <button type="button" className="subtle small-button" data-testid="chat-convert" disabled={blocked}
          title={text.trim()?'以输入框内容为开发目标，附带最近对话并启动团队任务':'将最近对话交给目标项目的团队执行'}
          onClick={()=>run(async()=>{
            const target=targetProjectForConvert?await onProject(targetProjectForConvert):await onProject('$pick');
            if(!target)return;
            await onConvert({id,updated:current.updated,project:target,goal:text.trim()});
            setText('');
          })}>
          {transferred?'打开开发任务':'转为开发任务'}
        </button>
      </div>}
      <div className="composer">
        {skillIds.length>0 && <SkillChips skills={loadedSkills} selectedIds={skillIds} testId="free-skills-chips"
          onRemove={rem=>setSkillIds(prev=>prev.filter(item=>item!==rem))}/>}
        <textarea data-testid="free-input" aria-label="自由对话消息" placeholder={activeProject?'提问或讨论此项目…':'输入消息…'} value={text} maxLength={24000} disabled={busy||loading}
          onChange={e=>setText(e.target.value)} onKeyDown={e=>{
            if(e.nativeEvent.isComposing||e.keyCode===229) return;
            const isSend=ctrlSend?(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.shiftKey):(e.key==='Enter'&&!e.shiftKey);
            if(isSend){e.preventDefault();send();}
          }}/>
        <div className="composer-tools">
          <div className="composer-left">
            <FreeModelPicker
              choices={choices} provider={provider} tool={tool} agy={agy}
              accounts={accounts} account={account} catalog={catalog} entry={entry}
              effort={choice.effort||''} blocked={blocked} failure={failure}
              quotas={quotas} codexReading={codexReading}
              onSelectProvider={next=>{setCatalog(null);setChoice({provider:next});}}
              onSelectAccount={nextId=>{setCatalog(null);setChoice({provider,accountId:nextId});}}
              onSelectModel={(modelId,nextEffort)=>setChoice(prev=>({...prev,model:modelId,effort:nextEffort}))}
            />
            <button type="button" className="icon-btn" disabled={blocked} aria-label="刷新账号和模型" title="刷新账号和模型"
              onClick={()=>{refresh(n=>n+1);setError('');}}><Icon name="refresh" size={15}/></button>
          </div>
          {running?<Button className="send cancel" size="sm" variant="destructive" aria-label="停止回复" onClick={()=>run(()=>api.chatStop(id))} icon={<Icon name="stop" size={17}/>}/>:
            <Button className="send" size="sm" disabled={!ready} data-testid="free-send" aria-label="发送消息" onClick={send} icon={<Icon name="arrow" size={19}/>}/>}
        </div>
      </div>
      <div className="composer-footer free-footer">
        <div className="free-project-wrap" ref={projectMenuRef}>
          <button ref={projectBtnRef} type="button" className="compose-folder free-project-btn" data-testid="free-project-picker"
            aria-haspopup="menu" aria-expanded={projectMenuOpen} disabled={blocked}
            title={activeProject||'不关联项目，纯文本对话'} onClick={()=>setProjectMenuOpen(v=>!v)}>
            <Icon name="folder" size={14}/>
            <span>{activeProject?projectName(activeProject):'不关联项目'}</span>
            <Icon name="down" size={11}/>
          </button>
          {projectMenuOpen && projectMenuPos && createPortal(<div className="free-project-menu" ref={projectMenuPortalRef}
            style={projectMenuPos} role="menu" aria-label="选择关联项目">
            <button type="button" role="menuitem" className={!activeProject?'active':''} onClick={()=>changeProject('')}>
              <Icon name="messages" size={14}/><span>不关联项目</span>{!activeProject&&<Icon name="check" size={13}/>}
            </button>
            {projects.filter(g=>g.path).map(g=><button key={g.key} type="button" role="menuitem"
              className={activeProject===g.path?'active':''} title={g.path} onClick={()=>changeProject(g.path)}>
              <Icon name="folder" size={14}/><span>{g.name}</span>{activeProject===g.path&&<Icon name="check" size={13}/>}
            </button>)}
            <button type="button" role="menuitem" className="free-project-add" onClick={()=>changeProject('$pick')}>
              <Icon name="plus" size={14}/><span>添加文件夹…</span>
            </button>
          </div>,document.body)}
        </div>
        {activeProject && <button type="button" className={'free-access-toggle'+(effectiveAccess==='write'?' is-write':'')}
          data-testid="free-access-toggle" disabled={blocked||!canWrite}
          title={!canWrite?'当前工具不支持修改文件':effectiveAccess==='write'?'当前允许直接修改所选项目文件，点击切回只读':'当前为只读模式，点击允许直接修改项目文件'}
          onClick={()=>setAccess(a=>a==='write'?'read':'write')}>
          <Icon name={effectiveAccess==='write'?'edit':'file'} size={13}/>
          <span>{effectiveAccess==='write'?'可修改文件':'只读'}</span>
        </button>}
        {api?.skillsList && <SkillPicker api={api} project={activeProject||''} selectedIds={skillIds}
          onChange={setSkillIds} onSkillsLoaded={setLoadedSkills} disabled={blocked}
          testId="free-skills" onManageSkills={onManageSkills}/>}
        <div className="composer-hint">
          <span>{ctrlSend?'Ctrl+Enter 发送':'Enter 发送'}</span><i/>{ctrlSend?'Enter 换行':'Shift + Enter 换行'}
        </div>
      </div>
      {activeProject && <div className="studio-directory" title={activeProject}>关联目录　{activeProject}</div>}
    </div>
    {diffView && <PluginDialog title={diffView.file} testId="free-diff-dialog"
      onClose={()=>{previewReq.current++;setDiffView(null);}}
      actions={<>
        {api?.chatOpenFile && current?.project && <button type="button" className="subtle small-button"
          onClick={()=>openProjectPath(diffView.file)}><Icon name="open" size={13}/>打开文件</button>}
        {api?.chatOpenFile && current?.project && <button type="button" className="subtle small-button"
          onClick={()=>openProjectPath('')}><Icon name="folder" size={13}/>打开目录</button>}
      </>}>
      {diffView.loading?<div className="free-diff-status">正在读取差异…</div>:
        diffView.error?<div className="free-error" role="alert">{diffView.error}</div>:
        diffView.kind==='empty'?<div className="free-diff-status">暂无可预览的文本内容。</div>:
        <>
          <div className="free-diff-caption">{diffView.kind==='diff'?'Git 工作区差异':'当前文件预览（前 16 KB，无 Git 差异）'}</div>
          {diffView.kind==='diff'?<DiffPatch text={diffView.content}/>:<pre className="free-diff-pre">{diffView.content}</pre>}
        </>}
    </PluginDialog>}
  </div>;
}
