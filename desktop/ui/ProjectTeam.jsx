import React,{useEffect,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import {Icon,projectName,providerOptions,useProviderName} from './components.jsx';
import {EffortField,ModelField,modelName,useVisibleCatalogs} from './ModelChoices.jsx';
import './project-team.css';

const readableError=error=>String(error?.message || error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');

export default function ProjectTeam({project,roles,team,catalogs,onSave,onClose,fetchVerification}) {
  const providerName=useProviderName();
  const [selected,setSelected]=useState(()=>team?.roleIds || roles.filter(role=>role.enabled!==false).map(role=>role.id));
  const [profiles,setProfiles]=useState(()=>team?.profiles || {});
  const [requiredTest,setRequiredTest]=useState(()=>team?.requiredTest || '');
  const [verification,setVerification]=useState(null);
  const [catalogRevision,setCatalogRevision]=useState(0);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  useVisibleCatalogs(catalogs,selected.map(id=>profiles[id]?.provider).filter(Boolean));

  useEffect(()=>{
    if(!fetchVerification) return;
    let active=true;
    setVerification(null);
    async function read() {
      try {
        const info=await fetchVerification(project);
        if(active) setVerification(info);
      } catch(error) {
        if(active) setVerification({tests:[],error:readableError(error)});
      }
    }
    read();
    return ()=>{active=false;};
  },[project,fetchVerification,catalogRevision]);

  const tests=verification?.tests || [];
  const script=tests.find(item=>item.id===requiredTest);

  function changeProfile(id,profile) {
    setProfiles(current=>{
      const next={...current};
      if(profile) next[id]=profile;
      else delete next[id];
      return next;
    });
  }
  async function save(reset=false) {
    if(busy) return;
    setBusy(true);
    setError('');
    try {
      const roleIds=roles.filter(role=>role.enabled!==false && (role.id==='manager' || selected.includes(role.id))).map(role=>role.id);
      const projectProfiles=Object.fromEntries(roleIds.filter(id=>profiles[id]).map(id=>[id,profiles[id]]));
      const input={roleIds,profiles:projectProfiles,...(requiredTest?{requiredTest}:{})};
      if(await onSave(reset?null:input)===false) throw new Error('职位设置正在保存，请稍后重试。');
      onClose();
    } catch(err) {setError(readableError(err));}
    finally {setBusy(false);}
  }

  return <PluginDialog title={'项目团队 · '+projectName(project)} testId="project-team-editor" busy={busy} onClose={onClose} actions={<>
    {team && <button className="subtle team-reset" type="button" disabled={busy} onClick={()=>save(true)} data-testid="project-team-reset">{team.requiredTest?'恢复项目默认':'沿用全局职位'}</button>}
    <button className="subtle" type="button" disabled={busy} onClick={onClose}>取消</button>
    <button className="primary" type="button" disabled={busy} onClick={()=>save()} data-testid="project-team-save">保存团队</button>
  </>}>
    <p className="team-path" title={project}>{project}</p>
    <div className="team-roles">{roles.map(role=>{
      const manager=role.id==='manager', enabled=role.enabled!==false;
      const checked=enabled && (manager || selected.includes(role.id));
      const profile=profiles[role.id];
      const provider=profile?.provider || role.provider;
      const model=profile?.model ?? role.model;
      const options=providerOptions(catalogs.providers).filter(tool=>!tool.access || tool.access.includes(role.access));
      return <section key={role.id} className="team-role">
        <div className="team-role-head"><label><input type="checkbox" checked={checked} disabled={busy || manager || !enabled}
          data-testid={'project-team-role-'+role.id} onChange={e=>setSelected(e.target.checked?[...selected,role.id]:selected.filter(id=>id!==role.id))}/>{role.name}</label>
          <span>{enabled?providerName(provider)+' · '+modelName(catalogs.entries[provider],model):'全局已停用'}</span>
          {checked && <button type="button" className="project-action" disabled={busy} data-testid={'project-team-profile-'+role.id}
            onClick={()=>changeProfile(role.id,profile?null:{provider:role.provider,model:role.model || '',effort:role.effort || ''})}>{profile?'恢复全局模型':'设定项目模型'}<Icon name={profile?'close':'edit'} size={12}/></button>}
        </div>
        {checked && profile && <div className="team-role-model">
          <label className="field">执行工具<select value={provider} disabled={busy} onChange={e=>changeProfile(role.id,{provider:e.target.value,model:'',effort:''})} data-testid={'project-team-provider-'+role.id}>
            {options.map(tool=><option key={tool.id} value={tool.id}>{providerName(tool.id)}</option>)}
          </select></label>
          <ModelField entry={catalogs.entries[provider]} current={model} onChange={model=>changeProfile(role.id,{...profile,model,effort:''})}
            onRetry={()=>catalogs.load(provider,true)} testId={'project-team-model-'+role.id}/>
          <EffortField entry={catalogs.entries[provider]} model={model} value={profile.effort} onChange={effort=>changeProfile(role.id,{...profile,effort})}
            testId={'project-team-effort-'+role.id}/>
        </div>}
      </section>;
    })}</div>
    {fetchVerification && <section className="team-test">
      <label className="field">结项前必跑测试
        <select value={requiredTest} disabled={busy || !verification} data-testid="project-team-required-test" onChange={event=>setRequiredTest(event.target.value)}>
          <option value="">按需运行</option>
          {requiredTest && !script && <option value={requiredTest} disabled>{requiredTest}{verification && ' · 清单中未找到'}</option>}
          {tests.map(test=><option value={test.id} key={test.id}>{test.label}</option>)}
        </select>
      </label>
      {script && <code>{script.command}</code>}
      {!verification && <p role="status">正在读取项目测试清单…</p>}
      {verification?.error && <p className="inline-error" role="alert">{verification.error}</p>}
      {verification && !verification.error && !tests.length && <p>这个项目的测试清单为空。</p>}
      {verification && <button className="project-text-action" type="button" disabled={busy} onClick={()=>setCatalogRevision(n=>n+1)}><Icon name="retry" size={12}/>刷新测试清单</button>}
    </section>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </PluginDialog>;
}
