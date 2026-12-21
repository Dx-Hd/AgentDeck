import React, {useEffect, useRef, useState} from 'react';
import {Avatar, Icon, providerOptions, useProviderName} from './components.jsx';
import {ProviderImport, RemoveProvider} from './ProviderImport.jsx';
import {EffortField, ModelField, effortName, modelName, useVisibleCatalogs} from './ModelChoices.jsx';
import './roles-v3.css';
import ConnectionCheck from './ConnectionCheck.jsx';
import AccountQuota from './AccountQuota.jsx';
import CodexRateLimits from './CodexRateLimits.jsx';
import AntigravityQuotaStatus from './AntigravityQuotaStatus.jsx';
import CompatibilityCheck from './CompatibilityCheck.jsx';
import ProjectTeam from './ProjectTeam.jsx';
import {CLI_INSTALL_GUIDES, CopyCommandButton} from './CliOnboardingCard.jsx';
import ModelIcon from './studio/ModelIcon.jsx';
import {formatIpcError} from './errors.mjs';

const newRole={name:'',prompt:'',provider:'codex',model:'',effort:'',access:'read'};

function errorText(err) {
  return formatIpcError(err,'操作失败。');
}

function copyName(source,roles) {
  const names=new Set(roles.map(role=>role.name));
  for(let i=1;;i++) {
    const suffix=i===1?'-副本':'-副本'+i;
    const candidate=Array.from(source).slice(0,20-suffix.length).join('')+suffix;
    if(!names.has(candidate)) return candidate;
  }
}

function RoleEditor({editing,roles,pending,onSave,onClose,catalogs}) {
  const {mode,initial}=editing;
  const creating=mode!=='edit';
  const dialog=useRef(null);
  const [draft,setDraft]=useState({...newRole,...initial});
  const [error,setError]=useState('');
  const [waiting,setWaiting]=useState(false);
  const busy=pending || waiting;
  const entry=catalogs.entries[draft.provider];
  const available=providerOptions(catalogs.providers);
  const adapter=available.find(tool=>tool.id===draft.provider);
  const canWrite=!adapter?.access || adapter.access.includes('write');
  useVisibleCatalogs(catalogs,[draft.provider]);
  useEffect(()=>{
    const el=dialog.current;
    el?.showModal();
    return ()=>{if(el?.open) el.close();};
  },[]);
  const set=(key,value)=>setDraft(old=>({...old,[key]:value}));
  async function submit(e) {
    e.preventDefault();
    if(busy) return;
    const name=draft.name.trim(), prompt=draft.prompt.trim();
    if(!name || !prompt) {setError('请填写职位名称和职责。');return;}
    if(!/^[\p{L}\p{N}_-]{1,20}$/u.test(name)){setError('职位名可用 1 至 20 个汉字、字母、数字、下划线或短横线。');return;}
    const duplicate=roles.find(r=>r.name===name && (creating || r.id!==initial.id));
    if(duplicate) {
      setError(duplicate.enabled===false?'「'+name+'」已被停用职位使用。可以重新启用它，或换一个名称。':'职位名「'+name+'」已被使用。');
      return;
    }
    const value={name,prompt,provider:draft.provider,access:draft.access,model:draft.model.trim(),effort:draft.effort || ''};
    if(!creating) value.id=initial.id;
    setError('');
    setWaiting(true);
    try {
      if(await onSave(value)===false) setError('职位未保存，请重试。');
      else onClose();
    } catch(err) {setError(errorText(err));}
    finally {setWaiting(false);}
  }
  const title=mode==='copy'?'复制职位':creating?'新增职位':'编辑职位';
  return <dialog ref={dialog} className="editor-dialog" aria-labelledby="role-editor-title" data-testid="role-editor"
    onCancel={e=>{e.preventDefault();if(!busy) onClose();}}
    onClick={e=>{if(e.target===dialog.current && !busy) {const r=dialog.current.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)onClose();}}}>
    <form onSubmit={submit} aria-busy={Boolean(busy)}>
      <div className="dialog-head"><h2 id="role-editor-title">{title}</h2><button className="icon-btn" type="button" title="关闭" aria-label="关闭职位编辑" onClick={onClose} disabled={busy}><Icon name="close"/></button></div>
      <div className="dialog-body">
        {editing.sourceName && <p className="role-source">沿用「{editing.sourceName}」的职责和执行配置。</p>}
        <label className="field">职位名称<input autoFocus required maxLength={40} value={draft.name} onChange={e=>set('name',e.target.value)} data-testid="role-name"/></label>
        <label className="field">职责与工作要求<textarea required rows={4} maxLength={6000} placeholder="说明这个职位要完成什么、交付什么。" value={draft.prompt} onChange={e=>set('prompt',e.target.value)} data-testid="role-prompt"/></label>
        <div className="field-pair"><label className="field">执行工具<select value={draft.provider} onChange={e=>{
          const id=e.target.value, tool=available.find(item=>item.id===id);
          setDraft({...draft,provider:id,access:tool?.access && !tool.access.includes(draft.access)?'read':draft.access,model:'',effort:''});
        }} data-testid="role-provider">{available.map(tool=><option key={tool.id} value={tool.id}>{tool.name || tool.id}</option>)}</select></label>
        <label className="field">项目文件权限<select value={draft.access} onChange={e=>set('access',e.target.value)} data-testid="role-access"><option value="read">只读</option><option value="write" disabled={!canWrite}>可修改</option></select></label></div>
        {adapter?.external && <p className="catalog-note">文件权限由此适配器调用的 CLI 实施。</p>}
        <ModelField entry={entry} current={draft.model} configured={initial.provider===draft.provider?[initial.model]:[]} onChange={model=>setDraft({...draft,model,effort:''})} onRetry={()=>catalogs.load(draft.provider,true)} testId="role-model" label="职位默认模型"/>
        <EffortField entry={entry} model={draft.model} value={draft.effort} onChange={v=>set('effort',v)} testId="role-effort"/>
        {error && <p role="alert" className="inline-error" data-testid="role-error">{error}</p>}
      </div>
      <div className="dialog-actions"><button type="button" className="subtle" onClick={onClose} disabled={busy} data-testid="cancel-role">取消</button><button className="primary" disabled={busy} data-testid="save-role">{creating?'创建职位':'保存职位'}</button></div>
    </form>
  </dialog>;
}

export function Roles({roles,onSave,onCreate,onSetEnabled,pending,catalogs,project,team,teamSources,fetchTeamDraft,onProjectTeam,fetchVerification,onExperience}) {
  const providerName=useProviderName();
  const [editing,setEditing]=useState(null);
  const [teamOpen,setTeamOpen]=useState(false);
  const [actionError,setActionError]=useState('');
  useVisibleCatalogs(catalogs,roles.map(r=>r.provider));
  function copy(role) {
    setEditing({mode:'copy',sourceName:role.name,initial:{...role,name:copyName(role.name,roles)}});
  }
  async function toggle(role) {
    setActionError('');
    try {await onSetEnabled(role.id,role.enabled===false);}
    catch(err) {setActionError(errorText(err));}
  }
  return <div className="settings-scroll"><div className="settings-content role-page">
    <div className="page-intro role-intro"><p className="page-desc">启用的职位可以在任务中用 @ 点名。</p><div className="role-page-actions">
      {onProjectTeam && <button type="button" className="subtle" disabled={pending || !project} data-testid="edit-project-team" onClick={()=>setTeamOpen(true)}><Icon name="roles" size={15}/>项目团队</button>}
      <button type="button" className="primary" disabled={pending} data-testid="new-role" onClick={()=>setEditing({mode:'create',initial:newRole})}><Icon name="plus" size={15}/>新增职位</button>
    </div></div>
    {actionError && <p className="inline-error" role="alert">{actionError}</p>}
    <div className="role-grid">{roles.map(role=>{
      const enabled=role.enabled!==false, manager=role.id==='manager';
      const catalog=catalogs.entries[role.provider];
      return <article className={'role-card'+(enabled?'':' role-inactive')} key={role.id} data-testid={'role-card-'+role.id}>
        <div className="role-card-head"><Avatar role={role}/><h2>{role.name}</h2>{!enabled && <span className="inactive-label">已停用</span>}<button className="icon-btn" type="button" aria-label={'编辑'+role.name} title="编辑职位" disabled={pending} data-testid={'edit-role-'+role.id} onClick={()=>setEditing({mode:'edit',initial:role})}><Icon name="edit" size={16}/></button></div>
        <p>{role.prompt}</p>
        <div className="role-card-foot"><span><Icon name="terminal" size={14}/>{providerName(role.provider)}</span><span>{role.access==='write'?'可修改文件':'只读'}</span></div>
        <div className="role-model">{role.model?modelName(catalog,role.model):'CLI 默认'+(catalog?.defaultModel?' · '+modelName(catalog,''):'')}{role.effort?' · '+effortName(role.effort):''}</div>
        <div className="role-card-actions">
          {onExperience && project && <button type="button" data-testid={'experience-role-'+role.id}
            disabled={pending} onClick={()=>onExperience(project,undefined,role.id)}>职位经验</button>}
          <button type="button" disabled={pending} aria-label={'复制'+role.name} data-testid={'duplicate-role-'+role.id} onClick={()=>copy(role)}>复制职位</button>
          <button type="button" disabled={pending || manager} title={manager?'该职位负责调度，始终启用':undefined} data-testid={'toggle-role-'+role.id} onClick={()=>toggle(role)}>{manager?'调度入口 · 始终启用':enabled?'停用':'重新启用'}</button>
        </div>
      </article>;
    })}</div>
    {editing && <RoleEditor editing={editing} roles={roles} onSave={editing.mode==='edit'?onSave:onCreate} onClose={()=>setEditing(null)} pending={pending} catalogs={catalogs}/>}
    {teamOpen && project && <ProjectTeam key={project} project={project} roles={roles} team={team} catalogs={catalogs}
      onExperience={onExperience}
      teamSources={teamSources} fetchTeamDraft={fetchTeamDraft} onSave={onProjectTeam}
      fetchVerification={fetchVerification} onClose={()=>setTeamOpen(false)}/>}
  </div></div>;
}

export function Tools({quotas,version,userDataDir,executablePath,tools,roles,checks,compatibility={},catalogs,onCheck,onCancelCheck,onRefresh,onBinary,onLogin,onReading,pending,active,api=window.agentDeck}) {
  const providerName=useProviderName();
  const [connectingClaude,setConnectingClaude]=useState(false);
  const [claudeConnectError,setClaudeConnectError]=useState('');
  const hasClaude=tools.some(tool=>tool.id==='claude-code');
  async function autoConnectClaude() {
    if(!api?.autoConnectClaudeCode || connectingClaude) return;
    setConnectingClaude(true);
    setClaudeConnectError('');
    try {await api.autoConnectClaudeCode();}
    catch(err) {setClaudeConnectError(formatIpcError(err,'自动接入 Claude Code 失败。'));}
    finally {setConnectingClaude(false);}
  }
  useVisibleCatalogs(catalogs,tools.filter(tool=>tool.available).map(tool=>tool.id));
  return <div className="settings-scroll"><div className="settings-content tools-content">
    <div className="page-intro"><p className="page-desc">连接本机已登录的官方 CLI 后，即可在自由对话和团队职位中直接使用对应模型。</p><button className="subtle small-button" type="button" disabled={pending} onClick={onRefresh} data-testid="refresh-tools"><Icon name="retry" size={14}/>重新检测 CLI</button></div>
    <div className="tool-list">{providerOptions(tools).map(tool=>{
      const id=tool.id;
      const guide=CLI_INSTALL_GUIDES[id];
      const subtitle=guide?`${guide.summary}（${tool.protocol || (id==='codex'?'codex app-server':'agy acp')}）`:(tool.protocol || (id==='codex'?'codex app-server':'agy acp'));
      return <article key={id} className="tool-card" data-testid={'tool-'+id}>
        <div className="tool-card-head"><span className={'tool-icon '+id}>{id==='claude-code'?<ModelIcon provider="claude-code" size={21}/>:<Icon name={id==='antigravity'?'route':'terminal'} size={21}/>}</span><div><h2>{providerName(id)}</h2><small>{subtitle}</small></div><div className={'tool-flag '+(tool.available?'available':'missing')}><i/>{tool.available?'CLI 已就绪':tool.path?'需要登录或配置':tools.length?'未找到 CLI':'待检测'}</div></div>
        {tool.external && tool.description && <p className="tool-detail">{tool.description}</p>}
        {tool?.detail && <p className="tool-detail">{tool.detail}</p>}
        {!tool.available && guide && <div className="tool-install-guide" data-testid={'tool-guide-'+id}>
          <div className="tool-install-copy"><code>{guide.command}</code><span>{guide.hint}</span></div>
          <CopyCommandButton command={guide.command} label={guide.commandLabel} testId={'tool-copy-cmd-'+id}/>
        </div>}
        {tool?.path && <div className="tool-path" title={tool.path}>{tool.path}</div>}
        <div className="tool-actions">{tool.external?<>{tool.canLogin && <button className="subtle small-button" type="button" disabled={pending || !tool?.path} onClick={()=>onLogin(id)} data-testid={'login-'+id}><Icon name="open" size={13}/>打开登录</button>}<RemoveProvider id={id} api={api}/></>:<><button className="subtle small-button" type="button" disabled={pending} onClick={()=>onBinary(id)} data-testid={'binary-'+id}><Icon name="folder" size={14}/>选择 CLI 文件</button><button className="subtle small-button" type="button" disabled={pending || !tool?.path} onClick={()=>onLogin(id)} data-testid={'login-'+id}><Icon name="open" size={13}/>打开登录</button></>}</div>
        {id==='codex' && active && <CodexRateLimits key={tool.path || ''} path={tool.path} pending={pending} api={api} onReading={onReading}/>}
        {active && quotas?.[id] && <AccountQuota roles={roles} tool={tool} quota={quotas[id]} pending={pending}/>}
        {id==='antigravity' && active && <AntigravityQuotaStatus api={api} catalogs={catalogs} check={checks?.antigravity} active={active}/>}
        <ConnectionCheck provider={id} tool={tool} roles={roles} check={checks?.[id]} catalogs={catalogs} onCheck={onCheck} onCancel={onCancelCheck} pending={pending}/>
        <details className="tool-compat-fold" data-testid={'compatibility-fold-'+id}>
          <summary>高级：CLI 协议兼容性自测</summary>
          <CompatibilityCheck provider={id} tool={tool} roles={roles} result={compatibility[id]} catalogs={catalogs} api={api}/>
        </details>
      </article>;
    })}{!hasClaude && <article className="tool-card tool-card-placeholder" data-testid="tool-claude-code-placeholder">
      <div className="tool-card-head"><span className="tool-icon claude-code"><ModelIcon provider="claude-code" size={21}/></span><div><h2>Claude Code</h2><small>{CLI_INSTALL_GUIDES['claude-code'].summary}</small></div><div className="tool-flag missing"><i/>未接入</div></div>
      <div className="tool-install-guide" data-testid="tool-guide-claude-code">
        <div className="tool-install-copy"><code>{CLI_INSTALL_GUIDES['claude-code'].command}</code><span>{CLI_INSTALL_GUIDES['claude-code'].hint}</span></div>
        <CopyCommandButton command={CLI_INSTALL_GUIDES['claude-code'].command} label={CLI_INSTALL_GUIDES['claude-code'].commandLabel} testId="tool-copy-cmd-claude-code"/>
      </div>
      <div className="tool-actions">
        {api?.autoConnectClaudeCode && <button className="subtle small-button" type="button" disabled={pending || connectingClaude} onClick={autoConnectClaude} data-testid="auto-connect-claude-code"><Icon name="retry" size={13}/>{connectingClaude?'正在检测…':'自动检测并接入'}</button>}
      </div>
      {claudeConnectError && <p className="inline-error" role="alert" data-testid="auto-connect-claude-error">{claudeConnectError}</p>}
    </article>}</div>
    <ProviderImport api={api}/>
    <div className="connection-meta">
      <p className="connection-version">AgentDeck {version || ''} · Windows</p>
      {executablePath && <details className="connection-data-dir" data-testid="workbench-exe-path-details">
        <summary title={executablePath} aria-label={'客户端程序位置 · ' + executablePath}>
          <span className="connection-data-label">客户端程序位置</span>
          <code className="connection-data-path" data-testid="workbench-exe-path" dir="auto">{executablePath}</code>
        </summary>
        <code className="connection-data-full" data-testid="workbench-exe-path-full" dir="auto">{executablePath}</code>
      </details>}
      {userDataDir && <details className="connection-data-dir" data-testid="workbench-data-dir-details">
        <summary title={userDataDir} aria-label={'工作台数据目录 · ' + userDataDir}>
          <span className="connection-data-label">工作台数据目录</span>
          <code className="connection-data-path" data-testid="workbench-data-dir" dir="auto">{userDataDir}</code>
        </summary>
        <code className="connection-data-full" data-testid="workbench-data-dir-full" dir="auto">{userDataDir}</code>
      </details>}
    </div>
  </div></div>;
}
