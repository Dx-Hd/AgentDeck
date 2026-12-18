import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {Icon, providerOptions, useProviderName} from './components.jsx';
import ModelIcon from './studio/ModelIcon.jsx';
import {effortDefaults as strength} from './model-defaults.mjs';
import {extractRoleMentions} from '../core/mention-text.cjs';

const idle={status:'idle',models:[],defaultModel:'',defaultEffort:''};
const effortNames={none:'无',minimal:'极低',low:'低',medium:'中等',high:'高',xhigh:'超高',max:'最高',ultra:'极高'};
export const effortName=id=>effortNames[id] || id || '默认';

export function matchingCheck(tool,check) {
  if(!tool?.path || check?.status!=='passed' || (tool.revision && check.adapterRevision!==tool.revision)) return false;
  const normalize=value=>String(value || '').replaceAll('/','\\').toLowerCase();
  return normalize(check.binary)===normalize(tool.path);
}

export function useModelCatalogs(api,project,threadId,tools,scopeToProject=false) {
  const cache=useRef(new Map());
  const [,redraw]=useState(0);
  const providers=providerOptions(tools);
  const signature=JSON.stringify(providers.map(tool=>[tool.id,tool.path || '',tool.configKey || '']));
  const keys=useMemo(()=>Object.fromEntries(JSON.parse(signature).map(([id,binary,config])=>[id,JSON.stringify([
    (project || '').toLowerCase().replaceAll('/','\\'),id,binary,config
  ])])),[project,signature]);

  const load=useCallback(async (provider,retry=false,refresh=false)=>{
    const key=keys[provider];
    const previous=cache.current.get(key);
    if(!key || previous?.loading || (!retry && !refresh && previous)) return;
    const request={...(refresh && previous?.status==='ready' ? previous : {...idle,provider,status:'loading'}),loading:true};
    cache.current.set(key,request);
    redraw(n=>n+1);
    let result;
    try {
      if(!api?.listModels) throw new Error('模型目录连接未就绪。');
      const data=scopeToProject
        ? await api.listModels(provider,'',project)
        : await api.listModels(provider,threadId || '');
      if(!Array.isArray(data?.models)) throw new Error('CLI 返回的模型目录无效。');
      result={...idle,provider,status:'ready',models:data.models.filter(m=>m && typeof m.id==='string' && m.id),
        defaultModel:data.defaultModel || '',defaultEffort:data.defaultEffort || ''};
    } catch(err) {
      const error=String(err?.message || err || '模型目录读取失败').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
      result={...idle,provider,status:'error',error};
    }
    if(cache.current.get(key)===request) {
      cache.current.set(key,result);
      redraw(n=>n+1);
    }
    return result;
  },[api,keys,threadId,project,scopeToProject]);
  const invalidate=useCallback(provider=>{
    for(const [key,entry] of cache.current) if(!provider || entry.provider===provider) cache.current.delete(key);
    redraw(n=>n+1);
  },[]);
  return {providers,entries:Object.fromEntries(providers.map(({id})=>[id,cache.current.get(keys[id]) || idle])),load,invalidate};
}

export function useVisibleCatalogs(catalogs,visible) {
  const missing=[...new Set(visible)].filter(p=>catalogs.entries[p]?.status==='idle').join('|');
  useEffect(()=>{
    if(missing) for(const provider of missing.split('|')) catalogs.load(provider);
  },[missing,catalogs.load]);
}

export function draftContext(text,roles) {
  const ids=new Set(extractRoleMentions(text,roles));
  return {ids,key:Array.from(ids).sort().join('|'),roleId:ids.size===1?[...ids][0]:roles.find(r=>r.id==='manager')?.id || roles[0]?.id};
}

export function roleProfile(role,overrides) {
  const choice=overrides?.[role.id];
  return choice || {provider:role.provider,model:role.model || '',effort:role.effort || ''};
}

function modelRecord(entry,id) {
  return entry.models.find(m=>m.id===(id || entry.defaultModel));
}

export function modelName(entry=idle,id) {
  const active=modelRecord(entry,id);
  return active?.label || active?.id || id || entry.defaultModel || 'CLI 默认';
}

export function ModelField({entry=idle,current,configured=[],onChange,onRetry,testId,label='模型',requireExplicit=false}) {
  const missing=[...new Set([...configured,current])].filter(id=>id && !entry.models.some(m=>m.id===id));
  return <div className="model-field">
    <label className="field">{label}
      <select value={current || ''} onChange={e=>onChange(e.target.value)} data-testid={testId}>
        <option value="" disabled={requireExplicit}>{requireExplicit?'请选择模型':entry.defaultModel?'CLI 默认（'+modelName(entry,'')+'）':'CLI 默认'}</option>
        {entry.models.map(m=><option key={m.id} value={m.id} title={m.id}>{m.label && m.label.toLowerCase()!==m.id.toLowerCase()?m.label+' · '+m.id:m.label || m.id}</option>)}
        {missing.map(id=><option key={id} value={id}>{id}（已配置）</option>)}
      </select>
    </label>
    {entry.status==='error'?<div className="catalog-failure" role="alert"><span>{entry.error}</span><button type="button" onClick={onRetry} data-testid={testId+'-retry'}>重试</button></div>
      :entry.status==='ready'&&!entry.models.length?<small className="catalog-note">CLI 暂未返回可选模型。</small>
      :entry.status!=='ready'?<small className="catalog-note" role="status">正在读取本机模型…</small>:null}
  </div>;
}

export function EffortField({entry=idle,model,value,onChange,testId}) {
  const {efforts,defaultEffort}=strength(entry,model);
  if(!efforts.length) return null;
  return <label className="field">思考强度<select value={value || ''} onChange={e=>onChange(e.target.value)} data-testid={testId}>
    <option value="">{defaultEffort?'默认（'+effortName(defaultEffort)+'）':'CLI 默认'}</option>
    {efforts.map(e=><option key={e} value={e}>{effortName(e)}</option>)}
    {value && !efforts.includes(value) && <option value={value}>{effortName(value)}（已配置）</option>}
  </select></label>;
}

export function RoundModels({roles,role,overrides,onRole,onProfile,catalogs}) {
  const providerName=useProviderName();
  const [open,setOpen]=useState('');
  const group=useRef(null);
  const modelButton=useRef(null);
  const effortButton=useRef(null);
  const profile=role?roleProfile(role,overrides):null;
  const provider=profile?.provider;
  const entry=catalogs.entries[provider] || idle;
  // Startup fallback labels don't establish that a CLI is available. Keep
  // the tray idle, and retain explicit menu lookup even after a failed probe.
  const ready=catalogs.providers?.some(tool=>tool.id===provider && tool.available===true);
  useVisibleCatalogs(catalogs,open || catalogs.windowVisible!==false && ready?[provider]:[]);
  const {load}=catalogs;
  useEffect(()=>{
    // Model lookup can recover a Codex path after the last tool probe failed.
    if(open && provider==='codex') load(provider,false,true);
  },[open,provider,load]);
  const {efforts,defaultEffort}=strength(entry,profile?.model);
  const label=modelName(entry,profile?.model);
  const chosenEffort=effortName(profile?.effort || defaultEffort);
  const override=role && overrides[role.id];
  function close(returnFocus=false) {
    const target=open==='effort'?effortButton.current:modelButton.current;
    setOpen('');
    if(returnFocus) (target || modelButton.current)?.focus();
  }
  useEffect(()=>{
    if(!open) return;
    const outside=e=>{if(!group.current?.contains(e.target)) setOpen('');};
    const escape=e=>{
      if(e.key==='Escape' && !e.isComposing) {e.stopPropagation();close(true);}
    };
    document.addEventListener('pointerdown',outside,true);
    document.addEventListener('keydown',escape);
    const id=requestAnimationFrame(()=>group.current?.querySelector(open==='effort'?'[data-testid="round-effort"]':'[data-testid="round-model"]')?.focus());
    return ()=>{cancelAnimationFrame(id);document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape);};
  },[open]);
  if(!role) return null;
  function setProfile(next) {onProfile(role,next);}
  const caption=role.name+' · '+providerName(provider)+' · '+label;
  return <div className="round-controls" ref={group}>
    <button type="button" ref={modelButton} className={'round-trigger'+(open==='model'?' active':'')} title={caption+'，选择本轮模型'} aria-label={caption+'，选择本轮模型'} aria-expanded={Boolean(open)} aria-haspopup="dialog" data-testid="composer-model" onClick={()=>setOpen(open==='model'?'':'model')}>
      <ModelIcon provider={provider} model={profile.model || entry.defaultModel} size={16}/><span className="target-name">{role.name}</span><span className="model-sep">·</span><span className="target-provider">{providerName(provider)}</span><span className="model-sep">·</span><strong>{label}</strong><Icon name="down" size={12}/>
    </button>
    {efforts.length>0 && <button type="button" ref={effortButton} className={'round-trigger effort-trigger'+(open==='effort'?' active':'')} title={'思考强度 · '+chosenEffort} aria-label={'思考强度 · '+chosenEffort} aria-expanded={open==='effort'} aria-haspopup="dialog" data-testid="composer-effort" onClick={()=>setOpen(open==='effort'?'':'effort')}>{chosenEffort}<Icon name="down" size={12}/></button>}
    {open && <div className="round-panel" role="dialog" aria-label="本轮模型设置" data-testid="round-model-panel" onBlur={e=>{if(e.relatedTarget && !group.current?.contains(e.relatedTarget)) setOpen('');}}>
      <div className="round-panel-head"><h3>本轮模型</h3><button type="button" className="icon-btn" aria-label="关闭模型选择" onClick={()=>close(true)}><Icon name="close" size={15}/></button></div>
      <div className="field-pair"><label className="field">应用职位<select value={role.id} onChange={e=>onRole(e.target.value)} data-testid="round-role">
        {roles.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
      </select></label>
      <label className="field">执行工具<select value={provider} onChange={e=>setProfile({provider:e.target.value,model:'',effort:''})} data-testid="round-provider">
        {providerOptions(catalogs.providers).map(p=><option key={p.id} value={p.id}>{providerName(p.id)}</option>)}
      </select></label></div>
      <ModelField entry={entry} current={profile.model} configured={provider===role.provider?[role.model]:[]} onChange={model=>setProfile({...profile,model,effort:''})} onRetry={()=>catalogs.load(provider,true)} testId="round-model"/>
      <EffortField entry={entry} model={profile.model} value={profile.effort} onChange={effort=>setProfile({...profile,effort})} testId="round-effort"/>
      <div className="round-panel-foot"><span>{override?'已为本轮调整':'沿用职位设置'}</span>{override && <button type="button" onClick={()=>onProfile(role,null)} data-testid="round-reset">恢复职位设置</button>}</div>
    </div>}
  </div>;
}

