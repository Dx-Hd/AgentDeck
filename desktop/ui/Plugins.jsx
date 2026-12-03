import React, {useEffect, useRef, useState} from 'react';
import {Icon,projectName} from './components.jsx';
import PluginDialog from './PluginDialog.jsx';
import Packs, {PackIssues, PackOrigin} from './Packs.jsx';
import './plugins.css';

function errorMessage(error) {
  return String(error?.message || error || '操作失败。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
}

function CommandForm({plugin,command,roles,project,busy,run,api,onCompose,onAutomate}) {
  const [values,setValues]=useState(()=>Object.fromEntries(command.inputs.map(input=>[input.key,input.default])));
  const [roleId,setRoleId]=useState(command.roleId);
  const available=roles.filter(role=>role.enabled!==false);
  const roleValid=available.some(role=>role.id===roleId);
  const taskText=command.template.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g,(_token,key)=>values[key]?.trim() || (command.inputs.find(input=>input.key===key)?.required?'〈待填写〉':''));
  const usable=plugin.enabled && !plugin.packIssues?.length;
  const complete=usable && roleValid && command.inputs.every(input=>!input.required || Boolean(values[input.key]?.trim()));
  function useCommand(onUse) {
    return run('resolve', async()=>{
      const resolved=await api.resolvePluginCommand({pluginId:plugin.id,commandId:command.id,roleId,values});
      await onUse(resolved);
    });
  }
  return <div className="plugin-command-body">
    {command.description && <p className="plugin-command-desc">{command.description}</p>}
    <fieldset disabled={!usable || Boolean(busy)} className="plugin-fields">
      <legend className="plugin-sr-only">命令参数</legend>
      {command.inputs.map(input=><label className="plugin-field" key={input.key}>
        <span>{input.label}{input.required && <small>必填</small>}</span>
        <textarea data-testid={'plugin-input-'+input.key} value={values[input.key] || ''} maxLength={6000}
          rows={input.required && !input.default?2:1} required={input.required} placeholder={input.placeholder}
          onChange={event=>setValues({...values,[input.key]:event.target.value})}/>
      </label>)}
      <div className="plugin-run-context">
        <label className="plugin-field"><span>执行职位</span>
          <select data-testid="plugin-command-role" value={roleId} onChange={event=>setRoleId(event.target.value)}>
            {!roleValid && <option value={roleId} disabled>请选择可用职位</option>}
            {available.map(role=><option key={role.id} value={role.id}>{role.name}</option>)}
          </select>
        </label>
        <div className="plugin-field"><span>当前项目</span><span className="plugin-project" title={project || undefined}><Icon name="folder" size={15}/>{project?projectName(project):'尚未选择'}</span></div>
      </div>
    </fieldset>
    <details className="plugin-prompt"><summary><Icon name="file" size={14}/>查看任务内容</summary><pre data-testid="plugin-command-preview">{taskText}</pre></details>
    <div className="plugin-command-actions">
      <button type="button" className="primary" data-testid="plugin-compose" disabled={!plugin.enabled || !complete || Boolean(busy)} onClick={()=>useCommand(onCompose)}><Icon name="compose" size={15}/>加入对话草稿</button>
      <button type="button" className="subtle" data-testid="plugin-automate" disabled={!plugin.enabled || !complete || Boolean(busy)} onClick={()=>useCommand(onAutomate)}><Icon name="clock" size={15}/>创建自动化</button>
    </div>
  </div>;
}

function PluginDetail({plugin,roles,project,busy,run,api,onCompose,onAutomate,onToggle,onRemove,onOpenPack}) {
  const [choice,setChoice]=useState(plugin.commands[0].id);
  const command=plugin.commands.find(item=>item.id===choice) || plugin.commands[0];
  return <section className="plugin-detail" aria-label={plugin.name}>
    <div className="plugin-detail-head"><div><h2>{plugin.name}</h2><div className="plugin-meta"><span>{plugin.builtin?'内置插件':plugin.packId?'扩展包插件':'本地插件'}</span><span>v{plugin.version}</span><code>{plugin.id}</code></div></div>
      <button type="button" role="switch" aria-checked={plugin.enabled} aria-label={'启用'+plugin.name} className="plugin-switch"
        disabled={Boolean(busy || plugin.packIssues?.length)} data-testid={'plugin-toggle-'+plugin.id} onClick={onToggle}><span aria-hidden="true"/><span>{plugin.packIssues?.length?'依赖未就绪':plugin.enabled?'已启用':'已停用'}</span></button>
    </div>
    <p className="plugin-description">{plugin.description}</p>
    {plugin.packId && <PackOrigin item={plugin} onOpen={onOpenPack} testId="plugin-pack-origin"/>}
    <PackIssues issues={plugin.packIssues} testId="plugin-pack-issues"/>
    <div className="plugin-command-group"><h3>插件命令</h3>
      <div className="plugin-commands" role="group" aria-label="选择插件命令">
        {plugin.commands.map(item=><button type="button" key={item.id} aria-pressed={item.id===command.id} data-testid={'plugin-command-'+item.id} onClick={()=>setChoice(item.id)}>{item.name}</button>)}
      </div>
      <CommandForm key={command.id} plugin={plugin} command={command} roles={roles} project={project} busy={busy} run={run} api={api} onCompose={onCompose} onAutomate={onAutomate}/>
    </div>
    {!plugin.builtin && !plugin.packId && <button className="plugin-remove" type="button" disabled={Boolean(busy)} data-testid={'plugin-remove-'+plugin.id} onClick={onRemove}>卸载插件</button>}
  </section>;
}

function ImportDialog({data,busy,error,roles,onConfirm,onClose}) {
  const {plugin,action,previousVersion,changes}=data.preview;
  const installed=action==='installed';
  return <PluginDialog title={installed?'已安装此版本':action==='update'?'更新插件':'安装插件'} busy={busy} onClose={onClose} testId="plugin-import-preview" actions={<>
    <button type="button" className="subtle" disabled={busy} data-testid="plugin-install-cancel" onClick={onClose}>{installed?'关闭':'取消'}</button>
    {!installed && <button type="button" className="primary" disabled={busy} data-testid="plugin-install-confirm" onClick={onConfirm}>{action==='update'?'确认更新':'确认安装'}</button>}
  </>}>
    <h3>{plugin.name}</h3><p>{plugin.description}</p>
    <div className="plugin-import-id"><code>{plugin.id}</code><span>{action==='update'?`v${previousVersion} → v${plugin.version}`:`v${plugin.version}`}</span></div>
    {action==='update' && changes && <dl className="plugin-changes">{[['added','新增命令'],['changed','变更命令'],['removed','移除命令']].filter(([key])=>changes[key].length).map(([key,label])=><div key={key}><dt>{label}</dt><dd>{changes[key].join('、')}</dd></div>)}</dl>}
    <div className="plugin-import-list"><h4>命令（{plugin.commands.length}）</h4>{plugin.commands.map((command,index)=><details key={command.id} open={index===0}>
      <summary>{command.name}<span>{roles.find(item=>item.id===command.roleId)?.name || command.roleId}</span></summary>
      {command.description && <p>{command.description}</p>}<pre>{command.template}</pre>
      {command.inputs.length>0 && <p className="plugin-import-inputs">参数　{command.inputs.map(input=>input.label+(input.required?'（必填）':'')).join('、')}</p>}
    </details>)}</div>
    {error && <p className="plugin-error" role="alert" data-testid="plugin-error">{error}</p>}
  </PluginDialog>;
}

export default function PluginsPage({plugins=[],packs=[],workflows=[],tools=[],roles=[],project='',focusPluginId='',focusPackId='',api,onCompose,onAutomate,onOpenWorkflow}) {
  const [selected,setSelected]=useState(focusPluginId);
  const [showPacks,setShowPacks]=useState(Boolean(focusPackId));
  const [packId,setPackId]=useState(focusPackId);
  const [review,setReview]=useState(null);
  const [removing,setRemoving]=useState(null);
  const [busy,setBusy]=useState('');
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  const lock=useRef(false);
  const focusPresent=plugins.some(plugin=>plugin.id===focusPluginId);
  useEffect(()=>{if(focusPluginId && focusPresent) {setSelected(focusPluginId);setShowPacks(false);}},[focusPluginId,focusPresent]);
  useEffect(()=>{if(focusPackId) {setPackId(focusPackId);setShowPacks(true);}},[focusPackId]);
  function openPack(id) {setPackId(id);setShowPacks(true);}
  const current=plugins.find(plugin=>plugin.id===selected) || plugins[0];
  async function run(key,task) {
    if (lock.current) return;
    lock.current=true;
    setBusy(key); setNotice(''); setError('');
    try { await task(); }
    catch (problem) { setError(errorMessage(problem)); }
    finally { lock.current=false;setBusy(''); }
  }
  function closeDialogs() {setReview(null);setRemoving(null);setError('');}
  return <section className="plugins-page" data-testid="plugins-page" aria-label="插件管理">
    <div className="plugins-content">
      <div className="extension-tabs" role="group" aria-label="插件管理视图">
        <button type="button" data-testid="plugins-tab" aria-pressed={!showPacks} onClick={()=>setShowPacks(false)}>插件</button>
        <button type="button" data-testid="packs-tab" aria-pressed={showPacks} onClick={()=>setShowPacks(true)}>扩展包</button>
      </div>
      {showPacks?<Packs packs={packs} plugins={plugins} workflows={workflows} tools={tools} api={api} selected={packId} onSelect={setPackId}
        onOpenPlugin={id=>{setSelected(id);setShowPacks(false);}} onOpenWorkflow={onOpenWorkflow}/>:<>
      <div className="plugins-toolbar"><div className="plugins-list-heading"><h2>已安装</h2><span>{plugins.length}</span></div>
        <div className="plugins-toolbar-actions"><button type="button" className="subtle" disabled={Boolean(busy)} data-testid="plugin-export" onClick={()=>run('export',async()=>{if(await api.exportPluginExample()) setNotice('示例清单已保存');})}><Icon name="file" size={14}/>导出示例</button>
          <button type="button" className="primary" disabled={Boolean(busy)} data-testid="plugin-import" onClick={()=>run('import',async()=>{const choice=await api.previewPlugin();if(choice) setReview(choice);})}><Icon name="plus" size={15}/>导入插件</button></div>
      </div>
      {!review && !removing && error && <p className="plugin-error" role="alert" data-testid="plugin-error">{error}</p>}
      {notice && <p className="plugin-notice" role="status">{notice}</p>}
      {current?<div className="plugin-workspace"><nav className="plugin-list" aria-label="已安装的插件">{plugins.map(plugin=><button type="button" key={plugin.id}
        className="plugin-list-item" aria-current={plugin.id===current.id?'true':undefined} data-testid={'plugin-select-'+plugin.id} onClick={()=>{setSelected(plugin.id);setNotice('');setError('');}}>
        <span className="plugin-icon"><Icon name={plugin.id==='workspace-review'?'check':plugin.id==='release-handoff'?'route':'plug'} size={16}/></span>
        <span><strong>{plugin.name}</strong><small>{plugin.builtin?'内置':plugin.packId?'扩展包':'本地'} · {plugin.packIssues?.length?'缺少依赖':plugin.enabled?`${plugin.commands.length} 个命令`:'已停用'}</small></span>
      </button>)}</nav>
        <PluginDetail key={current.id+'@'+current.version} plugin={current} roles={roles} project={project} busy={busy} run={run} api={api}
          onCompose={onCompose} onAutomate={onAutomate} onOpenPack={openPack} onToggle={()=>run('toggle',()=>api.togglePlugin({id:current.id,enabled:!current.enabled}))}
          onRemove={()=>{setError('');setRemoving(current);}}/>
      </div>:<p className="plugins-empty">还没有插件。可以导出示例清单，或从本机导入。</p>}</>}
    </div>
    {review && <ImportDialog data={review} busy={Boolean(busy)} error={error} roles={roles} onClose={closeDialogs} onConfirm={()=>run('install',async()=>{
      await api.installPlugin(review.token);setSelected(review.preview.plugin.id);setNotice(review.preview.action==='update'?'插件已更新':'插件已安装');setReview(null);
    })}/>}
    {removing && <PluginDialog title={'卸载「'+removing.name+'」'} busy={Boolean(busy)} onClose={closeDialogs} testId="plugin-remove-dialog" actions={<>
      <button type="button" className="subtle" disabled={Boolean(busy)} onClick={closeDialogs}>取消</button>
      <button type="button" className="plugin-danger-button" disabled={Boolean(busy)} data-testid="plugin-remove-confirm" onClick={()=>run('remove',async()=>{await api.removePlugin(removing.id);setRemoving(null);setNotice('插件已卸载');})}>确认卸载</button></>}>
      <p>引用该插件的自动化需要重新选择命令才能继续派活。</p>{error && <p className="plugin-error" role="alert" data-testid="plugin-error">{error}</p>}
    </PluginDialog>}
  </section>;
}
