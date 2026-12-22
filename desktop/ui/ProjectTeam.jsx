import React,{useEffect,useId,useRef,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import {Icon,projectName,providerOptions,useProviderName} from './components.jsx';
import {EffortField,ModelField,effortName,modelName,useVisibleCatalogs} from './ModelChoices.jsx';
import {effortDefaults} from './model-defaults.mjs';
import ModelGroupEditor,{modelGroupError} from './ModelGroups.jsx';
import {formatIpcError} from './errors.mjs';
import {roleCapability,reviewRecommendation} from './project-qa.mjs';
import './project-team.css';
import './project-qa.css';

const readableError=error=>formatIpcError(error);

export default function ProjectTeam(props) {
  return <ProjectTeamEditor key={props.project} {...props}/>;
}

function ProjectTeamEditor({project,roles,team,teamSources=[],catalogs,onSave,onClose,fetchVerification,fetchTeamDraft,onExperience}) {
  const providerName=useProviderName();
  const [selected,setSelected]=useState(()=>team?.roleIds || roles.filter(role=>role.enabled!==false).map(role=>role.id));
  const [profiles,setProfiles]=useState(()=>team?.profiles || {});
  const [modelGroups,setModelGroups]=useState(()=>team?.modelGroups || {});
  const [requiredTest,setRequiredTest]=useState(()=>team?.requiredTest || '');
  const [autoReviewTest,setAutoReviewTest]=useState(()=>team?.autoReviewTest || '');
  const [autoReviewTiming,setAutoReviewTiming]=useState(()=>team?.autoReviewTiming || 'after-unverified');
  const [smartQA,setSmartQA]=useState(()=>team?.smartQA===true);
  const qaGuide=useId();
  const [reviewFallback,setReviewFallback]=useState(()=>team?.reviewFallback || null);
  const [antigravityQuotaFallback,setAntigravityQuotaFallback]=useState(()=>team?.antigravityQuotaFallback || null);
  const [quotaReserveEnabled,setQuotaReserveEnabled]=useState(()=>team?.antigravityQuotaFallback?.codexReservePercent!=null);
  const [quotaReservePercent,setQuotaReservePercent]=useState(()=>team?.antigravityQuotaFallback?.codexReservePercent!=null?String(team.antigravityQuotaFallback.codexReservePercent):'30');
  const [continueOriginalReview,setContinueOriginalReview]=useState(()=>team?.continueOriginalReview===true);
  const [verification,setVerification]=useState(null);
  const [reviewed,setReviewed]=useState('');
  const [catalogRevision,setCatalogRevision]=useState(0);
  const [activity,setActivity]=useState('');
  const [inherited,setInherited]=useState(null);
  const [error,setError]=useState('');
  const mounted=useRef(false);
  const busy=Boolean(activity),saving=activity==='save';
  const roleIds=roles.filter(role=>role.enabled!==false && (role.id==='manager' || selected.includes(role.id))).map(role=>role.id);
  const groupIds=roleIds.filter(id=>Object.hasOwn(modelGroups,id));
  const invalidGroup=groupIds.find(id=>modelGroupError(modelGroups[id]));
  const scope=verification?.modelScope;
  const needsReview=Boolean(groupIds.length && scope?.needsReview);
  const proposed=needsReview?JSON.stringify([scope.version,roleIds,profiles,modelGroups]):'';
  const reviewPending=Boolean(groupIds.length && fetchVerification && !scope) || needsReview && reviewed!==proposed;
  const fallbackTools=catalogs.providers.filter(tool=>tool.available && (!tool.access || tool.access.includes('read')));
  const fallbackProvider=reviewFallback?.provider || '';
  const fallbackTool=fallbackTools.find(tool=>tool.id===fallbackProvider);
  const fallbackCatalog=catalogs.entries[fallbackProvider];
  const quotaCodexTool=catalogs.providers.find(tool=>tool.id==='codex' && tool.available && (!tool.access || tool.access.includes('read')));
  const quotaCodexCatalog=catalogs.entries.codex;
  const quotaWriteMismatch=Boolean(quotaCodexTool?.access && !quotaCodexTool.access.includes('write') &&
    roles.some(role=>role.enabled!==false && selected.includes(role.id) && role.access==='write'));
  useVisibleCatalogs(catalogs,[...selected.map(id=>profiles[id]?.provider),fallbackTool?.id,antigravityQuotaFallback && quotaCodexTool?'codex':''].filter(Boolean));

  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;};
  },[]);

  useEffect(()=>{
    if(!fetchVerification) return;
    let active=true;
    setVerification(null);
    setReviewed('');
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
  const recommendation=reviewRecommendation(verification);
  const recommended=recommendation?.script;
  const selectedBefore=smartQA?(autoReviewTest || requiredTest):autoReviewTiming==='before-review'?autoReviewTest:'';
  const matchesRecommendation=recommended && recommended.id===selectedBefore;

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
      const choices=[...profiles.map(([,choice])=>choice),draft.reviewFallback,draft.antigravityQuotaFallback].filter(Boolean);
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
      const quotaFallback=draft.antigravityQuotaFallback && usable(draft.antigravityQuotaFallback,'Antigravity 额度不足 Codex 接续模型')?draft.antigravityQuotaFallback:null;
      setSelected(draft.roleIds);
      setProfiles(Object.fromEntries(nextProfiles));
      setModelGroups(current=>Object.fromEntries(Object.entries(current).map(([id,group])=>
        [id,{...group,enabled:false,allowCrossProvider:false,allowPaid:false}])));
      setReviewFallback(fallback);
      setAntigravityQuotaFallback(quotaFallback);
      setQuotaReserveEnabled(quotaFallback?.codexReservePercent!=null);
      if(quotaFallback?.codexReservePercent!=null) setQuotaReservePercent(String(quotaFallback.codexReservePercent));
      setInherited({source,skipped});
    } catch(err) {if(mounted.current) setError(readableError(err));}
    finally {if(mounted.current) setActivity('');}
  }
  async function save(reset=false) {
    if(busy || !reset && (invalidGroup || reviewPending)) return;
    setActivity('save');
    setError('');
    try {
      if(!reset && reviewFallback && reviewFallback!==team?.reviewFallback) {
        const model=fallbackCatalog?.models.find(item=>item.id===reviewFallback.model);
        if(!fallbackTool || fallbackCatalog?.status!=='ready' || !model || (reviewFallback.effort && !model.efforts?.includes(reviewFallback.effort))) {
          throw new Error('请从已连接的工具中选择可用的备用审查模型。');
        }
      }
      let nextQuotaFallback=null;
      if(!reset && antigravityQuotaFallback) {
        nextQuotaFallback={provider:'codex',model:antigravityQuotaFallback.model || '',effort:antigravityQuotaFallback.effort || ''};
        const prevQuota=team?.antigravityQuotaFallback;
        const modelChanged=!prevQuota || prevQuota.provider!==nextQuotaFallback.provider || (prevQuota.model || '')!==nextQuotaFallback.model || (prevQuota.effort || '')!==nextQuotaFallback.effort;
        if(modelChanged) {
          const model=quotaCodexCatalog?.models.find(item=>item.id===(nextQuotaFallback.model || quotaCodexCatalog.defaultModel));
          const efforts=effortDefaults(quotaCodexCatalog,nextQuotaFallback.model).efforts;
          if(!quotaCodexTool || quotaCodexCatalog?.status!=='ready' || !model || (nextQuotaFallback.effort && !efforts.includes(nextQuotaFallback.effort))) {
            throw new Error('请先连接 Codex CLI 并选择可用的 Codex 接续模型和思考强度。');
          }
        }
        if(quotaReserveEnabled) {
          const raw=String(quotaReservePercent ?? '').trim();
          const percent=raw===''?NaN:Number(raw);
          if(!Number.isFinite(percent) || percent<0 || percent>100) {
            throw new Error('请输入 0 至 100 之间的 Codex 最低剩余额度保留百分比。');
          }
          nextQuotaFallback.codexReservePercent=percent;
        }
      }
      const projectProfiles=Object.fromEntries(roleIds.filter(id=>profiles[id]).map(id=>[id,profiles[id]]));
      const input={roleIds,profiles:projectProfiles,...(requiredTest?{requiredTest}:{}),
        ...(smartQA?{smartQA:true}:{}),
        ...(groupIds.length?{modelGroups:Object.fromEntries(groupIds.map(id=>[id,modelGroups[id]]))}:{}),
        ...(autoReviewTest?{autoReviewTest}:{}),
        ...(autoReviewTest && (smartQA || autoReviewTiming==='before-review')?{autoReviewTiming}:{}),...(reviewFallback?{reviewFallback}:{}),
        ...(nextQuotaFallback?{antigravityQuotaFallback:nextQuotaFallback}:{}),
        ...(continueOriginalReview?{continueOriginalReview:true}:{})};
      const review=!reset && input.modelGroups && scope?
        {version:scope.version,confirmed:needsReview && reviewed===proposed}:undefined;
      if(await onSave(reset?null:input,review)===false) throw new Error('职位设置正在保存，请稍后重试。');
      onClose();
    } catch(err) {setError(readableError(err));}
    finally {setActivity('');}
  }

  return <PluginDialog title={'项目团队 · '+projectName(project)} testId="project-team-editor" busy={saving} onClose={onClose} actions={<>
    {team && <button className="subtle team-reset" type="button" disabled={busy} onClick={()=>save(true)} data-testid="project-team-reset">{team.modelGroups || team.requiredTest || team.autoReviewTest || team.smartQA || team.reviewFallback || team.antigravityQuotaFallback || team.continueOriginalReview?'恢复项目默认':'沿用全局职位'}</button>}
    <button className="subtle" type="button" disabled={saving} onClick={onClose} data-testid="project-team-cancel">取消</button>
    <button className="primary" type="button" disabled={busy || Boolean(invalidGroup) || reviewPending} onClick={()=>save()} data-testid="project-team-save">保存团队</button>
  </>}>
    <p className="team-path" title={project}>{project}</p>
    {needsReview && <section className="team-source" data-testid="project-model-directory-review">
      <strong>模型组需要重新授权</strong>
      <p>目录已更换或旧设置缺少目录记录。核对后保存，模型组才能在当前目录生效。</p>
      <p>允许付费或费用不明的外部工具 · {roles.filter(role=>groupIds.includes(role.id) && modelGroups[role.id].enabled &&
        modelGroups[role.id].allowPaid).map(role=>role.name).join('、') || '无'}</p>
      <label><input type="checkbox" disabled={busy} data-testid="project-model-directory-confirm"
        checked={reviewed===proposed} onChange={event=>setReviewed(event.target.checked?proposed:'')}/>
        我已核对当前目录、候选模型、跨工具和付费权限</label>
    </section>}
    {onExperience && <button type="button" className="subtle small-button" disabled={busy} data-testid="experience-manage"
      onClick={()=>onExperience(project)}>管理项目与职位经验</button>}
    <section className="team-qa" aria-label="本项目验收设置" inert={busy}>
      <div className="team-qa-heading">
        <label><input type="checkbox" disabled={busy} checked={smartQA} aria-describedby={qaGuide}
          data-testid="project-team-smart-qa" onChange={event=>setSmartQA(event.target.checked)}/>智能验收</label>
        {recommendation?.stack?.length>0 && <span>{recommendation.stack.join(' · ')}</span>}
      </div>
      <p className="team-qa-hint" id={qaGuide}>启用后，开发成果先由独立测试工程师（Codex，只读）核验，再交审查员。网页交互需用无头浏览器实测。已选脚本在审查前运行，未选择时优先用必跑测试。返修两次仍失败后交项目经理诊断。此流程会增加模型调用。</p>
      {smartQA && !roleIds.includes('reviewer') && <p className="team-qa-warning" role="alert">请为本项目启用审查员。</p>}
      {smartQA && !quotaCodexTool && <p className="team-qa-warning" role="status">尚未确认 Codex 可用，请在「工具连接」中检查。</p>}
      {recommendation && <div className="team-qa-recommendation" data-testid="project-team-recommendation">
        {recommended && <div className="team-qa-script">
          <code>{recommended.command}</code>
          {matchesRecommendation?<span role="status">已选为审查前测试</span>:
            <button type="button" className="project-action" disabled={busy} data-testid="project-team-apply-recommendation"
              onClick={()=>{setAutoReviewTest(recommended.id);setAutoReviewTiming('before-review');}}>
              {selectedBefore?'替换审查前测试':'设为审查前测试'}
            </button>}
        </div>}
        {recommendation.reason && <p className="team-qa-hint">{recommendation.reason}</p>}
        {recommendation.projectHint && <code>{recommendation.projectHint}</code>}
        {recommended && (team?.autoReviewTiming!=='before-review' || team?.autoReviewTest!==recommended.id) &&
          <p className="team-qa-hint">请先核对项目命令。保存团队后生效。</p>}
      </div>}
      {smartQA && verification && !selectedBefore && <p className="team-qa-warning">尚未选择审查前测试脚本。缺少实测证据时将保留「待验证」。</p>}
      {smartQA && verification && selectedBefore && !tests.some(test=>test.id===selectedBefore) &&
        <p className="team-qa-warning" role="alert">测试清单中找不到已选脚本 {selectedBefore}，请核对后重新选择。</p>}
    </section>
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
        <p>未沿用来源项目的模型组。本项目已有候选和次数保留，模型组与跨来源、付费授权需重新开启。</p>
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
        {enabled && <div className="team-role-capability" data-testid={'project-team-capability-'+role.id}>
          {modelGroups[role.id]?.enabled?'主工具 · ':''}{roleCapability(role.access,catalogs.providers.find(tool=>tool.id===provider))}
        </div>}
        {checked && profile && <div className="team-role-model">
          <label className="field">执行工具<select value={provider} disabled={busy} onChange={e=>changeProfile(role.id,{provider:e.target.value,model:'',effort:''})} data-testid={'project-team-provider-'+role.id}>
            {options.map(tool=><option key={tool.id} value={tool.id}>{providerName(tool.id)}</option>)}
          </select></label>
          <ModelField entry={catalogs.entries[provider]} current={model} onChange={model=>changeProfile(role.id,{...profile,model,effort:''})}
            onRetry={()=>catalogs.load(provider,true)} testId={'project-team-model-'+role.id}/>
          <EffortField entry={catalogs.entries[provider]} model={model} value={profile.effort} onChange={effort=>changeProfile(role.id,{...profile,effort})}
            testId={'project-team-effort-'+role.id}/>
        </div>}
        {checked && <ModelGroupEditor role={role} provider={provider} group={modelGroups[role.id]}
          tools={providerOptions(catalogs.providers)} catalogs={catalogs} busy={busy}
          onChange={group=>setModelGroups(current=>({...current,[role.id]:group}))}/>}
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
    <section className="team-test" inert={busy}>
      <label><input type="checkbox" checked={Boolean(antigravityQuotaFallback)} disabled={busy}
        data-testid="project-team-antigravity-quota-fallback"
        onChange={event=>{
          if(event.target.checked) setAntigravityQuotaFallback({provider:'codex',model:'',effort:''});
          else {setAntigravityQuotaFallback(null);setQuotaReserveEnabled(false);}
        }}/> Antigravity 额度不足时用 Codex 接续</label>
      {antigravityQuotaFallback && <>
        {quotaCodexTool?<div className="team-role-model">
          <ModelField entry={quotaCodexCatalog} current={antigravityQuotaFallback.model} label="Codex 接续模型"
            onChange={model=>setAntigravityQuotaFallback({...antigravityQuotaFallback,model,effort:''})}
            onRetry={()=>catalogs.load('codex',true)} testId="project-team-antigravity-quota-fallback-model"/>
          <EffortField entry={quotaCodexCatalog} model={antigravityQuotaFallback.model} value={antigravityQuotaFallback.effort}
            onChange={effort=>setAntigravityQuotaFallback({...antigravityQuotaFallback,effort})}
            testId="project-team-antigravity-quota-fallback-effort"/>
        </div>:<p className="inline-error">Codex CLI 当前不可用，请先在「工具连接」中确认已连接后再启用。</p>}
        {quotaWriteMismatch && <p className="inline-error">当前 Codex 仅声明只读权限，可写步骤遇到额度不足时将不会自动切换。</p>}
        <label><input type="checkbox" checked={quotaReserveEnabled} disabled={busy}
          data-testid="project-team-antigravity-quota-reserve-toggle"
          onChange={event=>setQuotaReserveEnabled(event.target.checked)}/> 保留 Codex 最低剩余额度</label>
        {quotaReserveEnabled && <label className="field">最低剩余额度保留百分比（%）
          <input type="number" min="0" max="100" step="any" disabled={busy}
            value={quotaReservePercent} onChange={event=>setQuotaReservePercent(event.target.value)}
            data-testid="project-team-antigravity-quota-reserve-percent"/>
        </label>}
        <p data-testid="project-team-antigravity-quota-fallback-summary">已选模型：Codex · {antigravityQuotaFallback.model?modelName(quotaCodexCatalog,antigravityQuotaFallback.model):'CLI 默认'+(quotaCodexCatalog?.defaultModel?'（'+modelName(quotaCodexCatalog,'')+'）':'')}{antigravityQuotaFallback.effort?' · '+effortName(antigravityQuotaFallback.effort):''}{quotaReserveEnabled && String(quotaReservePercent).trim()!==''?' · 最低保留 '+String(quotaReservePercent).trim()+'% 剩余额度':''}</p>
      </>}
      <p>仅在 Antigravity 真实调用因额度受限（quota）失败时，按原步骤的 read/write 文件权限用所选 Codex 模型新建会话接续，每个失败步骤最多自动切换一次；原职位主模型、项目角色及备用审查设置不变。若设置了最低剩余额度保留百分比，每次自动切换派发前和重启恢复预留前会读取真实 Codex 配额，达到阈值或无法确认时保守停止、不发送请求；与自动化保留设置同时存在时取更严格阈值。正文提及额度、登录/网络/模型不支持/权限拒绝或用户取消不会触发。</p>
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
        <select value={smartQA?'before-review':autoReviewTiming} disabled={busy || smartQA} data-testid="project-team-auto-review-timing"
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
