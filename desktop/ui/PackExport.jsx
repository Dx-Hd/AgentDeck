import React, {useId, useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import {useProviderName} from './components.jsx';

function CheckGroup({title,choices,selected,onToggle,prefix,empty}) {
  return <fieldset className="pack-choices"><legend>{title}</legend>{choices.length?choices.map(item=>{
    const active=selected.some(value=>(value.id || value)===item.id);
    return <label key={item.id}><input type="checkbox" data-testid={prefix+item.id} checked={active}
      disabled={Boolean(item.block) && !active} onChange={event=>onToggle(item,event.target.checked)}/>
      <span>{item.name}<small>{[item.version && 'v'+item.version,item.block || item.detail].filter(Boolean).join(' · ')}</small></span></label>;
  }):<p>{empty}</p>}</fieldset>;
}

function toggle(items,entry,checked) {
  const id=entry.id || entry;
  const rest=items.filter(value=>(value.id || value)!==id);
  return checked?[...rest,entry]:rest;
}

export default function PackExport({plugins,workflows,packs,tools,busy,error,onClose,onExport}) {
  const formId=useId();
  const providerName=useProviderName();
  const [name,setName]=useState(''),[id,setId]=useState(''),[version,setVersion]=useState('1.0.0'),[description,setDescription]=useState('');
  const [pluginIds,setPluginIds]=useState([]),[workflowIds,setWorkflowIds]=useState([]);
  const [requires,setRequires]=useState({providers:[],plugins:[],packs:[]});
  const localPlugins=plugins.filter(item=>!item.packId),localFlows=workflows.filter(item=>!item.packId);
  const externalPlugins=plugins.map(item=>({...item,block:item.packIssues?.length?'所属包缺少依赖':item.enabled===false?'已停用':''}));
  const externalPacks=packs.map(item=>({...item,block:item.id===id.trim()?'不能依赖自身':item.issues?.length?'缺少依赖':''}));
  const providers=tools.map(item=>({...item,name:providerName(item.id),detail:item.available?'本机 CLI 已就绪':'本机 CLI 尚未就绪'}));
  function chooseDependency(kind,item,checked) {
    const ref=kind==='providers'?item.id:{id:item.id,version:item.version};
    setRequires(old=>({...old,[kind]:toggle(old[kind],ref,checked)}));
  }
  const problems=[];
  for(const [kind,items] of [['plugins',externalPlugins],['packs',externalPacks]]) {
    for(const ref of requires[kind]) {
      const actual=items.find(item=>item.id===ref.id);
      if(!actual) problems.push(ref.id+' 已卸载');
      else if(actual.version!==ref.version) problems.push(actual.name+' 已更新至 v'+actual.version+'，请重新选择依赖版本');
      else if(actual.block) problems.push(actual.name+' · '+actual.block);
    }
  }
  for(const selected of requires.providers) if(!tools.some(tool=>tool.id===selected)) problems.push('CLI '+selected+' 已移除');
  for(const selected of pluginIds) if(!localPlugins.some(item=>item.id===selected)) problems.push('插件 '+selected+' 已移除');
  for(const selected of workflowIds) if(!localFlows.some(item=>item.id===selected)) problems.push('流程 '+selected+' 已移除');
  const hasContents=pluginIds.length+workflowIds.length>0;
  const ready=Boolean(id.trim() && name.trim() && version.trim() && hasContents && !problems.length);
  function clearMissing() {
    setPluginIds(old=>old.filter(selected=>localPlugins.some(item=>item.id===selected)));
    setWorkflowIds(old=>old.filter(selected=>localFlows.some(item=>item.id===selected)));
    setRequires(old=>({
      providers:old.providers.filter(selected=>tools.some(item=>item.id===selected)),
      plugins:old.plugins.filter(ref=>externalPlugins.some(item=>item.id===ref.id && item.version===ref.version && !item.block)),
      packs:old.packs.filter(ref=>externalPacks.some(item=>item.id===ref.id && item.version===ref.version && !item.block))
    }));
  }
  function submit(event) {
    event.preventDefault();
    if(ready && !busy) onExport({id:id.trim(),name:name.trim(),version:version.trim(),description:description.trim(),pluginIds,workflowIds,requires});
  }
  return <PluginDialog title="导出扩展包" testId="pack-export-dialog" busy={busy} onClose={onClose} actions={<>
    <button type="button" className="subtle" disabled={busy} onClick={onClose}>取消</button>
    <button type="submit" form={formId} className="primary" data-testid="pack-export-save" disabled={busy || !ready}>{busy?'正在导出…':'保存扩展包文件'}</button></>}>
    <form id={formId} onSubmit={submit} className="pack-export-form"><fieldset className="pack-form-fields" disabled={busy}>
      <label className="field">包名称<input required value={name} maxLength={100} data-testid="pack-name" onChange={event=>setName(event.target.value)}/></label>
      <div className="pack-field-pair"><label className="field">包标识<input required value={id} maxLength={40} data-testid="pack-id" placeholder="team-tools" onChange={event=>setId(event.target.value)}/></label>
        <label className="field">版本<input required value={version} data-testid="pack-version" maxLength={96} onChange={event=>setVersion(event.target.value)}/></label></div>
      <label className="field">说明（选填）<input value={description} maxLength={600} data-testid="pack-description" onChange={event=>setDescription(event.target.value)}/></label>
      <div className="pack-form-section"><h3>包内内容</h3><p>至少选择一个插件或流程。</p></div>
      <CheckGroup title="插件" prefix="pack-plugin-" choices={localPlugins.map(item=>({...item,detail:item.enabled===false?'本机已停用':''}))} selected={pluginIds}
        onToggle={(item,checked)=>setPluginIds(old=>toggle(old,item.id,checked))} empty="没有可导出的本地插件。"/>
      <CheckGroup title="已保存的流程" prefix="pack-workflow-" choices={localFlows.map(item=>({...item,detail:item.steps.length+' 个步骤'}))} selected={workflowIds}
        onToggle={(item,checked)=>setWorkflowIds(old=>toggle(old,item.id,checked))} empty="还没有从对话保存的流程。"/>
      <div className="pack-form-section"><h3>安装依赖（选填）</h3><p>接收方需要配置所选 CLI，并安装所列版本的插件或扩展包。</p></div>
      <CheckGroup title="所需 CLI" prefix="pack-require-provider-" choices={providers} selected={requires.providers}
        onToggle={(item,checked)=>chooseDependency('providers',item,checked)} empty="没有已注册的 CLI。"/>
      <CheckGroup title="所需插件" prefix="pack-require-plugin-" choices={externalPlugins} selected={requires.plugins}
        onToggle={(item,checked)=>chooseDependency('plugins',item,checked)} empty="没有已安装的插件。"/>
      <CheckGroup title="所需扩展包" prefix="pack-require-pack-" choices={externalPacks} selected={requires.packs}
        onToggle={(item,checked)=>chooseDependency('packs',item,checked)} empty="没有已安装的扩展包。"/>
      {problems.length>0 && <div className="pack-warnings" role="alert"><ul>{problems.map((problem,index)=><li key={index}>{problem}</li>)}</ul>
        <button type="button" className="pack-link" onClick={clearMissing}>清除失效的选择</button></div>}
      {error && <p className="plugin-error" role="alert" data-testid="pack-error">{error}</p>}
    </fieldset></form>
  </PluginDialog>;
}
