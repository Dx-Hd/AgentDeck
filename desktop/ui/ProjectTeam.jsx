import React,{useEffect,useRef,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import {Icon,projectName,providerOptions,useProviderName} from './components.jsx';
import {EffortField,ModelField,modelName,useVisibleCatalogs} from './ModelChoices.jsx';
import {effortDefaults} from './model-defaults.mjs';
import './project-team.css';

const readableError=error=>String(error?.message || error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');

export default function ProjectTeam({project,roles,team,teamSources=[],catalogs,onSave,onClose,fetchVerification,fetchTeamDraft}) {
  const providerName=useProviderName();
  const [selected,setSelected]=useState(()=>team?.roleIds || roles.filter(role=>role.enabled!==false).map(role=>role.id));
  const [profiles,setProfiles]=useState(()=>team?.profiles || {});
  const [requiredTest,setRequiredTest]=useState(()=>team?.requiredTest || '');
  const [autoReviewTest,setAutoReviewTest]=useState(()=>team?.autoReviewTest || '');
  const [autoReviewTiming,setAutoReviewTiming]=useState(()=>team?.autoReviewTiming || 'after-unverified');
  const [reviewFallback,setReviewFallback]=useState(()=>team?.reviewFallback || null);
  const [continueOriginalReview,setContinueOriginalReview]=useState(()=>team?.continueOriginalReview===true);
  const [verification,setVerification]=useState(null);
  const [catalogRevision,setCatalogRevision]=useState(0);
  const [activity,setActivity]=useState('');
  const [inherited,setInherited]=useState(null);
  const [error,setError]=useState('');
  const mounted=useRef(false);
  const busy=Boolean(activity),saving=activity==='save';
  const fallbackTools=catalogs.providers.filter(tool=>tool.available && (!tool.access || tool.access.includes('read')));
  const fallbackProvider=reviewFallback?.provider || '';
  const fallbackTool=fallbackTools.find(tool=>tool.id===fallbackProvider);
  const fallbackCatalog=catalogs.entries[fallbackProvider];
  useVisibleCatalogs(catalogs,[...selected.map(id=>profiles[id]?.provider),fallbackTool?.id].filter(Boolean));

  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);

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

  function changeProfile(id,profile) {
    setProfiles(current=>{
      const next={...current};
      if(profile) next[id]=profile;
      else delete next[id];
      return next;
    });
  }
  async function inherit(source) {
    if(busy || !source) return;
    setActivity('inherit');
    setError('');
    try {
      const draft=await fetchTeamDraft(project,source);
      if(!mounted.current) return;
      const profiles=Object.entries(draft.profiles);
      const choices=[...profiles.map(([,choice])=>choice),draft.reviewFallback].filter(Boolean);
      const available=new Set(catalogs.providers.filter(tool=>tool.available).map(tool=>tool.id));
      const providers=[...new Set(choices.filter(choice=>(choice.model || choice.effort) &&
        available.has(choice.provider)).map(choice=>choice.provider))];
      const results=await Promise.all(providers.map(async provider=>[provider,await catalogs.load(provider,true)]));
      if(!mounted.current) return;
      const entries=new Map(results);
      const skipped=[...draft.skipped];
      function usable(choice,label) {
        const entry=entries.get(choice.provider);
        let reason='';
        if(!available.has(choice.provider)) reason='执行工具不可用';
        else if(!choice.model && !choice.effort) return true;
        else if(entry?.status!=='ready') reason='无法核对模型目录';
        else if(choice.model && !entry.models.some(model=>model.id===choice.model)) reason='模型已不在目录中';
        else if(choice.effort && !effortDefaults(entry,choice.model).efforts.includes(choice.effort)) reason='思考强度已不可用';
        if(reason) skipped.push(label+'（'+reason+'）');
        return !reason;
      }
      const nextProfiles=profiles.filter(([id,choice])=>usable(choice,'「'+(roles.find(role=>role.id===id)?.name || id)+'」的项目模型'));
      const fallback=draft.reviewFallback && usable(draft.reviewFallback,'备用审查模型')?draft.reviewFallback:null;
      setSelected(draft.roleIds);
      setProfiles(Object.fromEntries(nextProfiles));
      setReviewFallback(fallback);
      setInherited({source,skipped});
    } catch(err) {if(mounted.current) setError(readableError(err));}
    finally {if(mounted.current) setActivity('');}
  }
  async function save(reset=false) {
    if(busy) return;
    setActivity('save');
    setError('');
    try {
      if(!reset && reviewFallback && reviewFallback!==team?.reviewFallback) {
        const model=fallbackCatalog?.models.find(item=>item.id===reviewFallback.model);
        if(!fallbackTool || fallbackCatalog?.status!=='ready' || !model || (reviewFallback.effort && !model.efforts?.includes(reviewFallback.effort))) {
          throw new Error('请从已连接的工具中选择可用的备用审查模型。');
        }
      }
      const roleIds=roles.filter(role=>role.enabled!==false && (role.id==='manager' || selected.includes(role.id))).map(role=>role.id);
      const projectProfiles=Object.fromEntries(roleIds.filter(id=>profiles[id]).map(id=>[id,profiles[id]]));
      const input={roleIds,profiles:projectProfiles,...(requiredTest?{requiredTest}:{}),
        ...(autoReviewTest?{autoReviewTest}:{}),
        ...(autoReviewTest && autoReviewTiming==='before-review'?{autoReviewTiming}:{}),...(reviewFallback?{reviewFallback}:{}),
        ...(continueOriginalReview?{continueOriginalReview:true}:{})};
      if(await onSave(reset?null:input)===false) throw new Error('职位设置正在保存，请稍后重试。');
      onClose();
    } catch(err) {setError(readableError(err));}
    finally {setActivity('');}
  }

  return <PluginDialog title={'项目团队 · '+projectName(project)} testId="project-team-editor" busy={saving} onClose={onClose} actions={<>
    {team && <button className="subtle team-reset" type="button" disabled={busy} onClick={()=>save(true)} data-testid="project-team-reset">{team.requiredTest || team.autoReviewTest || team.reviewFallback || team.continueOriginalReview?'恢复项目默认':'沿用全局职位'}</button>}
    <button className="subtle" type="button" disabled={saving} onClick={onClose} data-testid="project-team-cancel">取消</button>
    <button className="primary" type="button" disabled={busy} onClick={()=>save()} data-testid="project-team-save">保存团队</button>
  </>}>
    <p className="team-path" title={project}>{project}</p>
    {fetchTeamDraft && teamSources.length>0 && <section className="team-source">
      {teamSources.length===1?<button className="subtle" type="button" disabled={busy} title={teamSources[0]}
        data-testid="project-team-source" onClick={()=>inherit(teamSources[0])}>从其他项目沿用团队 · {projectName(teamSources[0])}</button>
        :<label className="field">从其他项目沿用团队
          <select value="" disabled={busy} data-testid="project-team-source" onChange={event=>inherit(event.target.value)}>
            <option value="">选择来源项目</option>
            {teamSources.map(source=><option key={source} value={source}>{source}</option>)}
          </select>
        </label>}
      {activity==='inherit' && <p role="status">正在核对来源团队…</p>}
      {inherited && <div role="status" data-testid="project-team-source-result">
        <p>来源项目 · {inherited.source}</p>
        {inherited.skipped.length>0 && <>
          <p>已跳过</p>
          <ul>{inherited.skipped.map(reason=><li key={reason}>{reason}</li>)}</ul>
        </>}
      </div>}
    </section>}
    <div className="team-roles" inert={busy}>{roles.map(role=>{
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
    <section className="team-test" inert={busy}>
      <label><input type="checkbox" checked={continueOriginalReview} disabled={busy}
        data-testid="project-team-continue-original-review" onChange={event=>setContinueOriginalReview(event.target.checked)}/> 自动继续原审查</label>
      <p>普通项目的 Antigravity 只读审查在收到本轮有效的审查前测试回执后，若工作台观察到权限拒绝且请求正常结束但无正文，可在原会话继续。触发后会增加一次模型调用，每轮最多一次，结果以实际回执为准。</p>
    </section>
    <section className="team-test" inert={busy}>
      <label className="field">备用审查工具
        <select value={fallbackProvider} disabled={busy} data-testid="project-team-review-fallback-provider" onChange={event=>{
          const provider=event.target.value;
          setReviewFallback(provider?{provider,model:'',effort:''}:null);
        }}>
          <option value="">关闭</option>
          {fallbackProvider && !fallbackTool && <option value={fallbackProvider} disabled>{providerName(fallbackProvider)} · 当前不可用</option>}
          {fallbackTools.map(tool=><option key={tool.id} value={tool.id}>{providerName(tool.id)}</option>)}
        </select>
      </label>
      {fallbackTool && <div className="team-role-model">
        <ModelField entry={fallbackCatalog} current={reviewFallback.model} requireExplicit label="备用模型"
          onChange={model=>setReviewFallback({...reviewFallback,model,effort:''})} onRetry={()=>catalogs.load(fallbackProvider,true)}
          testId="project-team-review-fallback-model"/>
        <EffortField entry={fallbackCatalog} model={reviewFallback.model} value={reviewFallback.effort}
          onChange={effort=>setReviewFallback({...reviewFallback,effort})} testId="project-team-review-fallback-effort"/>
      </div>}
      <p>只读审查始终没有正文，且工具已结束或本机确认等待答复超时时，备用模型在原步骤接手，每轮最多一次。</p>
    </section>
    {fetchVerification && <section className="team-test" inert={busy}>
      {[
        {id:'required-test',label:'结项前必跑测试',empty:'按需运行',value:requiredTest,setValue:setRequiredTest},
        {id:'auto-review-test',label:'自动审查测试脚本',empty:'关闭',value:autoReviewTest,setValue:setAutoReviewTest},
      ].map(({id,label,empty,value,setValue})=>{
        const script=tests.find(item=>item.id===value);
        return <React.Fragment key={id}>
          <label className="field">{label}
            <select value={value} disabled={busy || !verification} data-testid={'project-team-'+id} onChange={event=>setValue(event.target.value)}>
              <option value="">{empty}</option>
              {value && !script && <option value={value} disabled>{value}{verification && ' · 清单中未找到'}</option>}
              {tests.map(test=><option value={test.id} key={test.id}>{test.label}</option>)}
            </select>
          </label>
          {script && <code>{script.command}</code>}
        </React.Fragment>;
      })}
      {autoReviewTest && <label className="field">测试时机
        <select value={autoReviewTiming} disabled={busy} data-testid="project-team-auto-review-timing"
          onChange={event=>setAutoReviewTiming(event.target.value)}>
          <option value="after-unverified">审查待验证时自动补测</option>
          <option value="before-review">审查前先跑</option>
        </select>
      </label>}
      {!verification && <p role="status">正在读取项目测试清单…</p>}
      {verification?.error && <p className="inline-error" role="alert">{verification.error}</p>}
      {verification && !verification.error && !tests.length && <p>这个项目的测试清单为空。</p>}
      {verification && <button className="project-text-action" type="button" disabled={busy} onClick={()=>setCatalogRevision(n=>n+1)}><Icon name="retry" size={12}/>刷新测试清单</button>}
    </section>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </PluginDialog>;
}
