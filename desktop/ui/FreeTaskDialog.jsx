import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Icon} from './components.jsx';
import PluginDialog from './PluginDialog.jsx';
import {ChatConditions,conditionLines} from './DeliveryConditions.jsx';
import {dispatchPreview} from './dispatch-preview.mjs';
import {formatIpcError} from './errors.mjs';

export default function FreeTaskDialog({api,chat,projects,draft,onConvert,onClose}) {
  const source=useRef({id:chat.id,updated:chat.updated,project:chat.project||''}).current;
  const [target,setTarget]=useState(null);
  const [goal,setGoal]=useState(null);
  const [acceptance,setAcceptance]=useState(null);
  const [pending,setPending]=useState('preview');
  const [error,setError]=useState('');
  const locked=useRef(false);
  const load=useCallback(async (project,pick=false)=>{
    if(locked.current)return;
    locked.current=true;
    setPending('preview');
    setError('');
    try {
      const next=await api.chatConvertPreview({id:source.id,updated:source.updated,project,pick});
      if(!next)return; // Native picker cancelled. Keep the previous preview.
      setTarget(next);
      setGoal(previous=>previous??next.defaultGoal);
    } catch (err) {
      setTarget(null);
      setError(formatIpcError(err,'无法核对目标项目'));
    } finally {
      locked.current=false;
      setPending('');
    }
  },[api,source]);
  useEffect(()=>{void load(source.project);},[source,load]);
  useEffect(()=>{
    if(target?.ticket)return ()=>{api.chatConvertCancel(target.ticket).catch(()=>{});};
  },[api,target]);

  const busy=Boolean(pending);
  const project=target?.project||'';
  const listed=projects.some(group=>group.path===project);
  const preview=project&&goal?.trim()?dispatchPreview({
    text:goal,roles:target.roles.filter(role=>role.enabled!==false),allRoles:target.roles,team:target.team,acceptance,
  }):null;
  const incompatible=acceptance&&preview?.permission?.kind==='named-files';
  const issue=source.updated!==chat.updated?'对话已更新，请返回查看最新回复。'
    :incompatible?'具名文件保护沿用独立验收，请清除附加验收条件。':preview?.error||'';
  const canConfirm=Boolean(!busy&&!issue&&target?.ticket&&project&&goal?.trim());
  async function confirm(){
    if(!canConfirm||locked.current)return;
    locked.current=true;
    setPending('send');
    setError('');
    try {
      await onConvert({id:source.id,updated:source.updated,project,ticket:target.ticket,goal:goal.trim(),acceptance});
    } catch (err) {
      setError(formatIpcError(err,'派发未完成'));
      locked.current=false;
      setPending('');
    }
  }
  return <PluginDialog title="核对开发任务" testId="chat-convert-dialog" busy={busy} onClose={onClose}
    actions={<>
      {(issue||error)&&pending!=='send'&&<div className="free-convert-issue" role="alert">{issue||error}</div>}
      <button type="button" className="subtle small-button" disabled={busy} data-testid="chat-convert-cancel"
        onClick={onClose}>返回讨论</button>
      <button type="button" className="primary small-button" disabled={!canConfirm} data-testid="chat-convert-confirm"
        onClick={confirm}>{pending==='send'?'正在派发…':'确认并派发'}</button>
    </>}>
    <div className="free-convert-body">
      <div>
        <div className="free-convert-row">
          <label htmlFor="chat-convert-project">目标项目</label>
          <button type="button" className="subtle small-button" disabled={busy} data-testid="chat-convert-pick"
            onClick={()=>load('',true)}><Icon name="folder" size={14}/>选择文件夹…</button>
        </div>
        <div className="field">
          <select id="chat-convert-project" data-testid="chat-convert-project" aria-label="开发目标项目"
            value={project} disabled={busy} onChange={e=>load(e.target.value)}>
            <option value="" disabled>请选择目标项目</option>
            {project&&!listed&&<option value={project}>{project}</option>}
            {projects.filter(g=>g.path).map(g=><option value={g.path} key={g.key}>{g.path}</option>)}
          </select>
        </div>
        <p data-testid="chat-convert-path" className="free-convert-path">
          {pending==='preview'?'正在核对目录…':project||'请指定要执行任务的目录。确认前不会切换项目。'}
        </p>
        {source.project&&project&&source.project!==project&&
          <p className="free-convert-origin">将跨项目派发。原对话仍关联 {source.project}</p>}
      </div>
      <div>
        <div className="free-convert-row">
          <label htmlFor="chat-convert-goal">任务目标</label>
          {target&&goal!==null&&goal!==target.defaultGoal&&<button type="button" className="link-btn"
            disabled={busy} onClick={()=>setGoal(target.defaultGoal)}>恢复默认目标</button>}
        </div>
        <div className="field">
          <textarea id="chat-convert-goal" data-testid="chat-convert-goal" rows={3} maxLength={24000}
            value={goal??''} disabled={busy||!target} onChange={e=>setGoal(e.target.value)}/>
        </div>
        {draft.trim()&&<div className="free-convert-copy">
          <span>{goal===draft.trim()?'已复制输入框文字，原草稿保留。':'未发送的追问保留在原对话。'}</span>
          <button className="link-btn" type="button" data-testid="chat-convert-use-draft"
            disabled={busy||!target||goal===draft.trim()} onClick={()=>setGoal(draft.trim())}>用作任务目标</button>
        </div>}
      </div>
      {target&&<details data-testid="chat-convert-context">
        <summary>随任务附带的最近对话 · {target.context.length} 轮</summary>
        {target.context.map(({用户,助手},index)=><div className="free-convert-turn" key={index}>
          <p><b>你　</b>{用户}</p><p><b>助手　</b>{助手}</p>
        </div>)}
      </details>}
      <div className="free-convert-plan">
        <div className="free-convert-row">
          <strong>团队权限与验收</strong>
          <ChatConditions acceptance={acceptance} onChange={setAcceptance} text={goal||''}
            pending={busy||!project} project={listed?project:''}/>
        </div>
        <p data-testid="chat-convert-preview">{preview&&!preview.error
          ?[preview.assignment,preview.access,preview.tests].filter(Boolean).join(' · ')
          :!project?'选择目标项目后显示本轮权限和测试。':'填写有效任务目标后显示本轮权限和测试。'}</p>
        {acceptance&&<ul data-testid="chat-convert-acceptance">
          {conditionLines(acceptance).map((line,i)=><li key={i}>{line}</li>)}
        </ul>}
      </div>
    </div>
  </PluginDialog>;
}
