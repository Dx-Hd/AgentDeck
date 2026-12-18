import React,{useEffect,useRef,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import {Icon,projectName} from './components.jsx';
import {scopes,scopeNames,sameScope,sameTopic,overlaps,shortText} from '../core/experience-policy.cjs';
import './project-experience.css';

const sourceIds=({threadId,runId})=>({threadId,runId});
const versionOf=({id,version})=>({id,expectedVersion:version});
const readableError=error=>String(error?.message || error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');
const dateText=value=>value?new Date(value).toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'short',hour12:false}):'永不过期';

function localTime(value) {
  if(!value) return '';
  const date=new Date(value);
  return new Date(value-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
}

function roleName(roles,roleId) {
  if(!roleId) return '整个项目';
  const role=roles.find(entry=>entry.id===roleId);
  if(!role) return roleId+'（职位不可用）';
  return role.name+(role.enabled===false?'（已停用）':'');
}

function itemStatus(item,roles) {
  if(item.sourceAvailable===false) return '来源已失效';
  if(item.retiredAt!=null) return '已停用';
  if(item.expired || item.expiresAt!=null && item.expiresAt<=Date.now()) return '已过期';
  if(item.roleId && !roles.some(role=>role.id===item.roleId && role.enabled!==false)) return '职位不可用';
  if(item.needsConfirmation) return '待核对来源';
  return '已启用';
}

function scopeLabel(item,roles) {
  return item.scope==='role'?roleName(roles,item.roleId):scopeNames[item.scope] || '范围未知';
}

function needsReactivation(item) {
  return item.retiredAt!=null || item.expired || item.expiresAt!=null && item.expiresAt<=Date.now();
}

function priorGlobal(original,info) {
  const {promoted}=original;
  const latest=info.items.find(item=>item.id===original.id)?.promoted;
  if(!promoted && !latest) return;
  const prior=info.items.find(item=>item.scope==='global' && item.id===latest?.id);
  if(!prior?.owned || !promoted || promoted.id!==latest.id || promoted.version!==prior.version ||
      promoted.originVersion!==latest.originVersion || promoted.originVersion>=original.version)
    throw new Error('通用版或来源已变化，请返回列表核对后再试。');
  return prior;
}

function editorFor(original,roleId='',promotion='',previous) {
  const scope=promotion || original?.scope || (roleId?'role':'project');
  const blank=promotion==='global' && !previous;
  const template=previous || original;
  const expires=original?.expiresAt && previous?.expiresAt?Math.min(original.expiresAt,previous.expiresAt):
    original?.expiresAt ?? previous?.expiresAt;
  return {original,promotion,previous,scope,roleId:scope==='role'?original?.roleId ?? roleId:'',
    topic:blank?'':template?.topic || '',body:blank?'':template?.body || '',globalConsent:false,reactivate:false,
    relatedOnly:blank || Boolean(template?.relatedOnly),expires:localTime(expires)};
}

function reviewInput(draft,info) {
  const {original,roleId,scope,expires,promotion}=draft;
  const topic=draft.topic.trim(),body=draft.body.trim();
  if(!topic || !body) throw new Error('请填写主题和经验内容。');
  if(/[\x00-\x1f\x7f]/.test(topic+body)) throw new Error('请把主题和经验分别写成单行短文本。');
  shortText(topic,60,scope==='global');
  shortText(body,400,scope==='global');
  const expiresAt=!expires?null:expires===localTime(original?.expiresAt)?original.expiresAt:new Date(expires).getTime();
  if(expiresAt!==null && (!Number.isSafeInteger(expiresAt) || expiresAt<=Date.now())) throw new Error('请选择未来的过期时间，或清空时间以设为永不过期。');
  if(roleId && (!info.source.roleIds.includes(roleId) || !info.roles.some(role=>role.id===roleId && role.enabled!==false)))
    throw new Error('请选择参与来源轮次且当前已启用的职位。');
  const value={scope,roleId,topic,body,expiresAt,...(info.scopeEnabled?{relatedOnly:draft.relatedOnly}:{}),
    ...(original?versionOf(original):{})};
  if(promotion==='global') {
    const prior=priorGlobal(original,info);
    if(prior) return {action:'reconfirmGlobal',targetScope:scope,...value,globalId:prior.id,
      expectedGlobalVersion:prior.version,expectedOriginVersion:original.promoted.originVersion,
      reactivate:needsReactivation(prior)};
  }
  if(promotion) return {action:'promote',targetScope:scope,...value};
  if(scope==='global') return {action:'editGlobal',...value,reactivate:needsReactivation(info.items.find(item=>item.id===original.id) || original)};
  return {action:'confirm',...sourceIds(info.source),sourceRevision:info.source.revision,...value,
    ...(draft.candidateId?{candidateId:draft.candidateId}:{})};
}

function ExperienceList({info,roleId,busy,onToggle,onScope,onEdit,onRetire,onDelete,onView,onUsage}) {
  const {items,roles,enabled}=info;
  const [filter,setFilter]=useState('');
  const visible=items.filter(item=>(!roleId || item.roleId===roleId) && (!filter || item.scope===filter));
  const common=items.filter(item=>enabled && info.scopeEnabled?.project!==false &&
    item.scope==='project' && itemStatus(item,roles)==='已启用');
  const preferred=new Set(visible.filter(item=>info.scopeEnabled?.role!==false && item.scope==='role' && common.some(other=>sameTopic(item,other)) &&
    itemStatus(item,roles)==='已启用'));
  return <>
    <div className="experience-settings">
      <label><input type="checkbox" data-testid="experience-enabled" checked={enabled} disabled={busy}
        onChange={event=>onToggle(event.target.checked)}/>允许本项目在新轮次中引用经验</label>
      <span>{enabled?'经验仅供参考，不改变执行权限。':'引用已关闭，已保存的经验仍可管理。'}</span>
      {info.scopeEnabled && <details className="experience-options">
        <summary data-testid="experience-scope-options">按范围管理引用</summary>
        <div className="experience-scope-switches">
          {scopes.map(scope=><label key={scope}><input type="checkbox" data-testid={'experience-scope-'+scope}
            checked={info.scopeEnabled[scope]} disabled={busy} onChange={event=>onScope(scope,event.target.checked)}/>
            {scopeNames[scope]}</label>)}
        </div>
        <p>同主题优先采用本任务的经验，其次是职位、项目和全局通用经验。此处只控制本项目的引用。</p>
      </details>}
    </div>
    <div className="experience-meta">在已结束轮次的交付记录中选择「保存经验」即可新增。</div>
    <div className="experience-heading">
      <strong>{roleId?roleName(roles,roleId)+'的职位经验':info.scopeEnabled?'团队经验':'项目与职位经验'}</strong>
      {info.scopeEnabled && !roleId && <select className="experience-filter" aria-label="筛选经验范围" data-testid="experience-filter"
        disabled={busy} value={filter} onChange={event=>setFilter(event.target.value)}>
        <option value="">全部范围</option>
        {scopes.map(scope=><option key={scope} value={scope}>{scopeNames[scope]}</option>)}
      </select>}
      <span>{visible.length} 条</span>
    </div>
    {preferred.size>0 && <div className="experience-note" data-testid="experience-conflict">
      同主题的职位经验优先于项目经验，其他职位仍可引用项目经验。
    </div>}
    {!visible.length && <div className="experience-empty">暂无{roleId?'该职位的':''}经验</div>}
    <ul className="experience-list">
      {visible.map(item=>{
        const status=itemStatus(item,roles);
        const editLabel=item.retiredAt!=null?'重新启用':status==='已过期'?'修改有效期':'修改';
        const unavailable=!item.sourceAvailable || (item.roleId && !roles.some(role=>role.id===item.roleId && role.enabled!==false));
        const global=item.scope==='global';
        const editable=item.owned!==false;
        const shared=item.promoted;
        const changed=shared && shared.originVersion!==item.version;
        return <li key={item.id} data-testid={'experience-item-'+item.id}>
          <div className="experience-heading">
            <strong>{item.topic}</strong>
            <span className={status==='已启用'?'experience-active':''}>{status}</span>
          </div>
          <div className="experience-meta">
            {scopeLabel(item,roles)}{preferred.has(item) && ' · 同主题优先'} · v{item.version} · {dateText(item.confirmedAt)} 确认
            {item.candidate && ' · 来自'+item.candidate}
          </div>
          <div className="experience-body">{item.body}</div>
          {item.expiresAt!=null && <div className="experience-meta">过期时间 {dateText(item.expiresAt)}</div>}
          {item.usage && <div className="experience-meta" data-testid={'experience-usage-'+item.id}>
            本项目引用 {item.usage.count} 次 · 当前版本 {item.usage.current} 次
            {item.relatedOnly && ' · 仅在任务相关时引用'}
            {info.scopeEnabled?.[item.scope]===false && ' · 本项目已关闭该范围'}
            {!!item.conflicts?.length && ' · 存在同主题经验'}
          </div>}
          {item.needsConfirmation && !unavailable && <div className="experience-meta" data-testid={'experience-unbound-'+item.id}>
            旧记录仅供查看。请点「{editLabel}」核对来源并确认，之后才可用于新任务。
          </div>}
          {shared && <div className="experience-meta">
            通用版 v{shared.version} 依据本条 v{shared.originVersion} 确认{changed?'，来源更新后已停止跨项目引用。':'。'}
          </div>}
          {!!shared?.history.length && <details className="experience-options" data-testid={'experience-global-history-'+item.id}>
            <summary>以往通用版来源</summary>
            {shared.history.map(row=><p key={row.version}>通用版 v{row.version} 依据本条 v{row.originVersion} 确认</p>)}
          </details>}
          {!editable && <div className="experience-meta">其他项目已确认的通用经验。可在上方关闭本项目的全局引用。</div>}
          <div className="experience-actions">
            {!global && <button type="button" disabled={busy || !item.sourceAvailable} onClick={()=>onView(item)} data-testid={'experience-source-'+item.id}>
              <Icon name="open" size={13}/> 查看来源</button>}
            {item.usage?.last && <button type="button" disabled={busy} onClick={()=>onUsage(item)} data-testid={'experience-last-'+item.id}>最近引用</button>}
            {editable && <button type="button" disabled={busy || unavailable} onClick={()=>onEdit(item)} data-testid={'experience-edit-'+item.id}>
              {editLabel}</button>}
            {info.scopeEnabled && !global && !item.needsConfirmation && status==='已启用' && <>
              {item.scope!=='project' && <button type="button" disabled={busy} onClick={()=>onEdit(item,'project')}
                data-testid={'experience-promote-project-'+item.id}>提升到项目</button>}
              {(!shared || changed) && <button type="button" disabled={busy} onClick={()=>onEdit(item,'global')}
                data-testid={'experience-promote-global-'+item.id}>{shared?'重新核对通用版':'提升为通用经验'}</button>}
            </>}
            {editable && item.retiredAt==null && <button type="button" disabled={busy} onClick={()=>onRetire(item)}
              data-testid={'experience-retire-'+item.id}>停用</button>}
            {editable && <button type="button" className="experience-danger" disabled={busy} onClick={()=>onDelete(item)}
              data-testid={'experience-delete-'+item.id}>删除</button>}
          </div>
        </li>;
      })}
    </ul>
  </>;
}

function ExperienceEditor({info,draft,preview,busy,onChange,onView}) {
  const {roles,source,items}=info;
  const {original,roleId,scope,promotion,previous}=draft;
  const participants=roles.filter(role=>role.enabled!==false && source?.roleIds.includes(role.id));
  const global=scope==='global';
  const current={...draft,threadId:source?.threadId};
  const matches=items.filter(item=>item.id!==original?.id && item.id!==previous?.id && overlaps(item,current));
  const duplicate=matches.find(item=>sameScope(item,current));
  const overlap=matches.filter(item=>info.enabled && info.scopeEnabled?.[scope]!==false &&
    itemStatus(item,roles)==='已启用' && info.scopeEnabled?.[item.scope]!==false);
  const candidate=info.candidates?.find(item=>item.id===draft.candidateId);
  return <>
    {source && <div className="experience-source">
      <div className="experience-heading">
        <strong>{source.title || '来源轮次'}</strong>
        <button type="button" disabled={busy} onClick={()=>onView(source)}><Icon name="open" size={13}/> 查看来源</button>
      </div>
      <div className="experience-meta">参与职位 · {source.roleIds.map(id=>roleName(roles,id)).join('、') || '无'}</div>
    </div>}
    {!info.enabled && <div className="experience-note">本项目已关闭经验引用。保存后可在管理页开启。</div>}
    {promotion?<div className="experience-note">
      <strong>{scopeLabel(original,roles)} → {scopeLabel(draft,roles)}</strong>
      <div>原经验 · {original.body}</div>
      {previous && <div data-testid="experience-global-previous">
        上次通用版 v{previous.version} 依据本条 v{original.promoted.originVersion} 确认，现需按 v{original.version} 重新核对。
        <div>{previous.body}</div>
      </div>}
      <p>{global?'请仅保留通用建议。其他项目只能看到确认后的通用版本，不能查看原任务。原经验变更后需重新核对。':
        '确认后，本项目的其他对话和职位也可引用新版本。原经验仍会保留。'}</p>
    </div>:original && <div className="experience-meta">当前版本 v{original.version} · {itemStatus(original,roles)} · 主题、范围和来源保持不变</div>}
    {preview?<div className="experience-review">
      <strong>{preview.topic}</strong>
      <div className="experience-body">{preview.body}</div>
      <div className="experience-meta">适用范围 · {scopeLabel(preview,roles)}{preview.relatedOnly && ' · 仅在任务相关时引用'}</div>
      <div className="experience-meta">有效期 · {preview.expiresAt?'至 '+dateText(preview.expiresAt):'永不过期'}</div>
      {global && <label className="experience-check experience-consent"><input type="checkbox" disabled={busy}
        data-testid="experience-global-consent" checked={draft.globalConsent}
        onChange={event=>onChange({globalConsent:event.target.checked})}/>我已去除项目名称、路径、账号和私密内容，确认可供其他项目引用</label>}
      {preview.reactivate && <label className="experience-check experience-consent"><input type="checkbox" disabled={busy}
        data-testid="experience-global-reactivate" checked={draft.reactivate}
        onChange={event=>onChange({reactivate:event.target.checked})}/>旧通用版已停用或过期，我确认按本次预览重新启用</label>}
    </div>:<>
      {!original && !!info.candidates?.length && <details className="experience-options experience-candidates">
        <summary data-testid="experience-candidates">从本轮提取的建议 · {info.candidates.length} 条</summary>
        <p>仅供编辑。预览并确认后才会保存。</p>
        {info.candidates.map(item=><div key={item.id} className="experience-candidate">
          <div className="experience-heading">
            <strong>{item.label}</strong>
            {item.roleId && <span>{roleName(roles,item.roleId)} · 第 {item.attempt} 次</span>}
            <button type="button" className="link-btn" disabled={busy} data-testid={'experience-candidate-'+item.id}
              onClick={()=>onChange({topic:item.topic,body:item.body,candidateId:item.id,relatedOnly:true})}>填入建议</button>
          </div>
          <div>{item.body}</div>
        </div>)}
      </details>}
      {candidate && <div className="experience-meta">候选来源 · {candidate.label}，可在下方修改</div>}
      <label className="field">主题
        <input data-testid="experience-topic" value={draft.topic} maxLength={60} disabled={busy || !!previous || !!original && !promotion}
          placeholder="用简短的名称概括这条经验" onChange={event=>onChange({topic:event.target.value})}/>
      </label>
      <label className="field">
        <span className="experience-heading">经验内容<span>{draft.body.length} / 400</span></span>
        <textarea data-testid="experience-body" rows={3} maxLength={400} value={draft.body} disabled={busy}
          placeholder={global?'提炼可跨项目使用的做法，不要包含项目名称、路径、账号或文件名':'写成一条单行建议，勿粘贴凭据、原始日志或完整对话'}
          onChange={event=>onChange({body:event.target.value})}/>
      </label>
      <div className="experience-fields">
        <label className="field">适用范围
          {global || scope==='task'?<span className="experience-fixed-scope">{scopeLabel(draft,roles)}</span>:
          <select data-testid="experience-role" value={roleId} disabled={busy || !!original}
            onChange={event=>onChange({roleId:event.target.value,scope:event.target.value?'role':'project'})}>
            <option value="">整个项目</option>
            {participants.map(role=><option key={role.id} value={role.id}>{role.name}</option>)}
            {roleId && !participants.some(role=>role.id===roleId) && <option value={roleId} disabled>{roleName(roles,roleId)} · 不可选</option>}
          </select>}
        </label>
        <label className="field">过期时间（本地时间，留空永久）
          <input type="datetime-local" data-testid="experience-expires" value={draft.expires} disabled={busy}
            onChange={event=>onChange({expires:event.target.value})}/>
        </label>
      </div>
      {info.scopeEnabled && <div className="experience-choices">
        {!original && <label className="experience-check"><input type="checkbox" disabled={busy} data-testid="experience-task-only"
          checked={scope==='task'} onChange={event=>onChange({scope:event.target.checked?'task':'project',roleId:''})}/>
          仅限本任务后续轮次</label>}
        <label className="experience-check"><input type="checkbox" disabled={busy} data-testid="experience-related-only"
          checked={draft.relatedOnly} onChange={event=>onChange({relatedOnly:event.target.checked})}/>
          仅在任务相关时引用</label>
      </div>}
    </>}
    {duplicate?<div className="experience-note" data-testid="experience-conflict" role="alert">
      该范围已有同主题经验（v{duplicate.version}，{itemStatus(duplicate,roles)}）。请修改主题、切换范围或在管理页修改已有经验。
      <div>{duplicate.body}</div>
    </div>:overlap.length>0 && <div className="experience-note" data-testid="experience-conflict">
      同主题的任务经验优先于职位经验，职位经验优先于项目经验，最后采用全局通用经验。
    </div>}
  </>;
}

function ExperienceDialog({project,api,source,roleId,onClose,onSource}) {
  const [info,setInfo]=useState(null);
  const [draft,setDraft]=useState(null);
  const [preview,setPreview]=useState(null);
  const [removing,setRemoving]=useState(null);
  const [activity,setActivity]=useState('');
  const [error,setError]=useState('');
  const pending=useRef(false);
  const busy=Boolean(activity);

  async function perform(action,operation) {
    if(pending.current) return;
    pending.current=true;
    setActivity(action);
    setError('');
    try {await operation();}
    catch(failure) {setPreview(null);setError(readableError(failure));}
    finally {pending.current=false;setActivity('');}
  }

  async function readSource(reference) {
    const result=await api.experienceInfo({project,details:true,...sourceIds(reference)});
    if(!result.source || result.source.threadId!==reference.threadId || result.source.runId!==reference.runId ||
      result.source.revision==null || result.source.revision==='') throw new Error('经验来源已失效，请重新选择交付记录。');
    return result;
  }

  function load() {
    perform('load',async()=>{
      if(source && !info) {
        setInfo(await readSource(source));
        setDraft(editorFor(null,roleId));
      } else setInfo(await api.experienceInfo({project,details:true}));
    });
  }

  useEffect(()=>{load();},[]);

  function reset() {
    setDraft(null);
    setPreview(null);
    setRemoving(null);
    setError('');
  }

  function cancel() {
    if(draft && !draft.original) onClose();
    else reset();
  }

  function viewSource(reference) {
    perform('source',async()=>{
      if(reference.id) await readCurrent(reference,reference);
      else await readSource(reference);
      onSource(sourceIds(reference));
    });
  }

  async function readCurrent(reference,original) {
    const latest=reference.scope==='global'?await api.experienceInfo({project,details:true}):await readSource(reference);
    setInfo(latest);
    if(original) {
      const item=latest.items.find(entry=>entry.id===original.id);
      if(!item?.sourceAvailable || item.owned===false || item.version!==original.version || !sameScope(item,original) ||
        item.topic!==original.topic || item.threadId!==original.threadId || item.runId!==original.runId)
        throw new Error('经验或来源已变更，请返回列表核对最新版本。');
    }
    return latest;
  }

  function edit(item,promotion='') {
    perform('edit',async()=>{
      const latest=await readCurrent(item,item);
      setDraft(editorFor(item,'',promotion,promotion==='global'?priorGlobal(item,latest):undefined));
    });
  }

  function viewUsage(item) {
    perform('usage',async()=>{
      const latest=await api.experienceInfo({project,details:true});
      const entry=latest.items.find(row=>row.id===item.id);
      if(!entry || entry.version!==item.version || !entry.usage?.last)
        throw new Error('引用记录已变化，请刷新列表。');
      onSource(sourceIds(entry.usage.last));
    });
  }

  async function change(input) {
    const updated=await api.changeExperience({project,details:true,...input});
    setInfo(updated);
    reset();
  }

  function review(confirm) {
    perform(confirm?'confirm':'preview',async()=>{
      const latest=await readCurrent(draft.original || info.source,draft.original);
      if(latest.source?.revision!==info.source?.revision) throw new Error('来源轮次已变更，请核对来源后重新预览。');
      const input=reviewInput(draft,latest);
      if(latest.items.some(item=>item.id!==input.id && item.id!==input.globalId && sameScope(item,input) && sameTopic(item,input)))
        throw new Error('该范围已有同主题经验，无法重复保存。');
      if(confirm) {
        if(input.scope==='global' && !draft.globalConsent) throw new Error('请确认可供其他项目引用。');
        if(input.reactivate && !preview.reactivate) throw new Error('通用版已过期，请重新预览并单独确认重新启用。');
        if(input.reactivate && !draft.reactivate) throw new Error('请确认重新启用通用版。');
        if(JSON.stringify(input)!==JSON.stringify(preview)) throw new Error('内容已变化，请重新预览。');
        await change({...preview,confirmed:true,...(input.scope==='global'?{globalConfirmed:true}:{})});
      } else {
        setDraft(current=>({...current,globalConsent:false,reactivate:false}));
        setPreview(input);
      }
    });
  }

  function withdraw(action,item) {
    perform(action,()=>change({action,scope:item.scope,...versionOf(item)}));
  }

  const restarting=draft?.original?.retiredAt!=null || preview?.reactivate;
  const title=removing?'删除经验':preview?'预览经验':draft?.previous?'重新核对通用版':draft?.promotion?'提升经验范围':restarting?'重新启用经验':draft?.original?'修改经验':draft?'保存经验':'管理经验';
  return <PluginDialog testId="experience-dialog" title={title+' · '+projectName(project)} busy={busy} onClose={onClose} actions={<>
    {error && <div className="experience-error" data-testid="experience-error" role="alert">{error}</div>}
    {draft || removing?<button type="button" className="subtle" data-testid="experience-cancel" disabled={busy} onClick={cancel}>取消</button>:<>
      <button type="button" className="subtle" disabled={busy} onClick={load}>{info?'刷新':'重试'}</button>
      <button type="button" className="primary" data-testid="experience-close" disabled={busy} onClick={onClose}>关闭</button>
    </>}
    {removing && <button type="button" className="subtle experience-danger" data-testid="experience-delete-confirm" disabled={busy}
      onClick={event=>{if(event.detail<2) withdraw('delete',removing);}}>确认删除</button>}
    {draft && (preview?<><button type="button" className="subtle" disabled={busy} onClick={()=>{setPreview(null);setError('');}}>返回修改</button>
      <button type="button" className="primary" data-testid="experience-confirm"
        disabled={busy || preview.scope==='global' && !draft.globalConsent || preview.reactivate && !draft.reactivate}
        onClick={event=>{if(event.detail<2) review(true);}}>{activity==='confirm'?'保存中…':draft.previous?'确认更新通用版':restarting?'确认重新启用':draft.promotion?'确认提升':'确认保存'}</button></>:
      <button type="button" className="primary" data-testid="experience-preview" disabled={busy} onClick={()=>review(false)}>预览</button>)}
  </>}>
    <div className="experience-panel" aria-busy={busy}>
      <div className="experience-meta">{project}</div>
      {!info?busy && <span role="status">正在读取经验…</span>:removing?<div className="experience-review">
        <strong>{removing.topic}</strong>
        <div className="experience-meta">{scopeLabel(removing,info.roles)} · v{removing.version}</div>
        <div className="experience-body">{removing.body}</div>
        <div className="experience-danger">删除后无法恢复正文，历史轮次仅保留引用标识。</div>
        {info.scopeEnabled && removing.scope!=='global' && <div className="experience-danger">由此条提升的全局通用经验会一起删除。</div>}
      </div>:draft?<ExperienceEditor info={info} draft={draft} preview={preview} busy={busy} onView={viewSource}
        onChange={patch=>{setDraft({...draft,...patch});setError('');}}/>:
        <ExperienceList info={info} roleId={roleId} busy={busy} onEdit={edit} onRetire={item=>withdraw('retire',item)}
          onView={viewSource} onUsage={viewUsage} onDelete={item=>{setError('');setRemoving(item);}}
          onScope={(scope,enabled)=>perform('toggleScope',()=>change({action:'toggleScope',scope,enabled,
            expectedEnabled:info.scopeEnabled[scope]}))}
          onToggle={enabled=>perform('toggle',()=>change({action:'toggle',enabled,expectedEnabled:info.enabled}))}/>}
    </div>
  </PluginDialog>;
}

export default function ProjectExperience({project,api,source,roleId='',onClose,onSource}) {
  return <ExperienceDialog key={JSON.stringify([project,source?.threadId,source?.runId,roleId])}
    project={project} api={api} source={source} roleId={roleId} onClose={onClose} onSource={onSource}/>;
}
