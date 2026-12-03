import React, {useRef, useState} from 'react';
import {Icon, useProviderName} from './components.jsx';
import PluginDialog from './PluginDialog.jsx';
import PackExport from './PackExport.jsx';
import './packs.css';

export function PackOrigin({item,onOpen,testId}) {
  return <button type="button" className="pack-origin" data-testid={testId} onClick={()=>onOpen(item.packId)}
    title={'查看扩展包 '+item.packId}><Icon name="stack" size={14}/>扩展包 · {item.packName || item.packId}{item.packVersion && ' v'+item.packVersion}<Icon name="chevron" size={12}/></button>;
}

export function PackIssues({issues,testId}) {
  if(!issues?.length) return null;
  return <div className="pack-warnings" data-testid={testId}><strong>需要处理</strong><ul>{issues.map((issue,index)=><li key={index}>{issue}</li>)}</ul></div>;
}

function Contents({pack,onOpenPlugin,onOpenWorkflow}) {
  return <section className="pack-section"><h3>包内内容</h3><ul className="pack-members">
    {[...(pack.plugins || []).map(item=>({item,type:'插件',info:'v'+item.version,icon:'plug',open:onOpenPlugin,testId:'pack-open-plugin-'})),
      ...(pack.workflows || []).map(item=>({item,type:'流程',info:item.steps+' 个步骤',icon:'route',open:onOpenWorkflow,testId:'pack-open-workflow-'}))]
      .map(({item,type,info,icon,open,testId})=>{
        const body=<><Icon name={icon} size={15}/><span><strong>{item.name}</strong><small>{type} · {info}</small></span>{open && <Icon name="chevron" size={13}/>}</>;
        return <li key={type+item.id}>{open?<button type="button" data-testid={testId+item.id} onClick={()=>open(item.id)}>{body}</button>:<div>{body}</div>}</li>;
      })}
  </ul></section>;
}

function Requirements({requires}) {
  const providerName=useProviderName();
  const rows=[...(requires?.providers || []).map(id=>['CLI',id,providerName(id)]),
    ...(requires?.plugins || []).map(ref=>['插件',ref.id,ref.id+' v'+ref.version]),
    ...(requires?.packs || []).map(ref=>['扩展包',ref.id,ref.id+' v'+ref.version])];
  return <section className="pack-section"><h3>安装依赖</h3>{rows.length?<dl className="pack-dependencies">{rows.map(([kind,id,title])=><div key={kind+id}><dt>{kind}</dt><dd>{title}</dd></div>)}</dl>:<p>无需额外的 CLI、插件或扩展包。</p>}</section>;
}

function Review({review,busy,error,onClose,onInstall}) {
  const {pack,previousVersion,action,canInstall,issues,affected}=review;
  const installed=action==='installed';
  return <PluginDialog title={installed?'已安装此版本':action==='update'?'更新扩展包':'安装扩展包'} onClose={onClose} busy={busy} testId="pack-preview" actions={<>
    <button type="button" className="subtle" disabled={busy} onClick={onClose}>{installed || !canInstall?'关闭':'取消'}</button>
    <button type="button" className="primary" data-testid="pack-install" disabled={busy || !canInstall || installed} onClick={onInstall}>{installed?'已安装':action==='update'?'确认更新':'确认安装'}</button></>}>
    <h3>{pack.name}</h3><div className="plugin-import-id"><code>{pack.id}</code><span>{action==='update' && previousVersion?'v'+previousVersion+' → ':''}v{pack.version}</span></div>
    {pack.description && <p>{pack.description}</p>}
    <div data-testid="pack-preview-issues"><PackIssues issues={issues}/></div>
    {affected?.length>0 && <div className="pack-warnings" data-testid="pack-preview-affected"><strong>以下扩展包的依赖将受影响</strong><ul>{affected.map(name=><li key={name}>{name}</li>)}</ul></div>}
    <Contents pack={pack}/><Requirements requires={pack.requires}/>
    {error && <p className="plugin-error" data-testid="pack-error" role="alert">{error}</p>}
  </PluginDialog>;
}

function PackDetails({pack,busy,act,api,onConfirm,onOpenPlugin,onOpenWorkflow}) {
  const [choice,setChoice]=useState('');
  const versions=pack.versions || [];
  const version=versions.includes(choice)?choice:versions[0] || '';
  return <article className="plugin-detail pack-detail">
    <div className="plugin-detail-head"><div><h2>{pack.name}</h2><div className="plugin-meta"><span>v{pack.version}</span><code>{pack.id}</code></div></div>
      <button type="button" className="subtle small-button" data-testid="pack-pin" aria-pressed={pack.pinned} disabled={busy}
        onClick={()=>act(async()=>{await api.pinPack({id:pack.id,pinned:!pack.pinned});return pack.pinned?'已解锁版本':'已锁定 v'+pack.version;})}>{pack.pinned?'解锁版本':'锁定版本'}</button>
    </div>
    {pack.description && <p className="plugin-description">{pack.description}</p>}
    <PackIssues issues={pack.issues} testId="pack-issues"/>
    <Contents pack={pack} onOpenPlugin={onOpenPlugin} onOpenWorkflow={onOpenWorkflow}/><Requirements requires={pack.requires}/>
    <section className="pack-section"><h3>版本管理</h3>
      {pack.pinned && <p>当前版本已锁定。解锁后可以更新或回退。</p>}
      {versions.length>0?<div className="pack-version-row"><label className="field">历史版本<select data-testid="pack-rollback-version" value={version} disabled={busy || pack.pinned} onChange={event=>setChoice(event.target.value)}>
        {versions.map(value=><option key={value} value={value}>v{value}</option>)}</select></label>
        <button type="button" className="subtle small-button" data-testid="pack-rollback" disabled={busy || pack.pinned} onClick={()=>onConfirm({kind:'rollback',pack,version})}>回退版本</button></div>:<p>尚无可回退的历史版本。</p>}
    </section>
    <div className="pack-detail-actions"><button type="button" className="subtle small-button" data-testid="pack-export-installed" disabled={busy} onClick={()=>act(async()=>{
      const file=await api.exportInstalledPack(pack.id);return file && '已导出到 '+file;
    })}><Icon name="file" size={14}/>导出当前版本</button>
      <button className="plugin-remove" type="button" data-testid="pack-remove" disabled={busy} onClick={()=>onConfirm({kind:'remove',pack})}>卸载扩展包</button></div>
  </article>;
}

export default function Packs({packs,plugins,workflows,tools,api,selected,onSelect,onOpenPlugin,onOpenWorkflow}) {
  const [review,setReview]=useState(null),[exporting,setExporting]=useState(false),[confirm,setConfirm]=useState(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const lock=useRef(false);
  const current=packs.find(pack=>pack.id===selected) || packs[0];
  async function act(task) {
    if(lock.current) return;
    lock.current=true;setBusy(true);setError('');setNotice('');
    try {const message=await task();if(typeof message==='string') setNotice(message);}
    catch(problem) {setError(String(problem?.message || problem).replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,''));}
    finally {lock.current=false;setBusy(false);}
  }
  function close() {setReview(null);setExporting(false);setConfirm(null);setError('');}
  function performConfirm() {
    if(confirm.kind==='rollback') return act(async()=>{
      await api.rollbackPack({id:confirm.pack.id,version:confirm.version});
      setConfirm(null);return '已回退至 v'+confirm.version;
    });
    return act(async()=>{await api.removePack(confirm.pack.id);setConfirm(null);return '已卸载「'+confirm.pack.name+'」';});
  }
  return <div data-testid="packs-page">
    <header className="plugins-toolbar"><div className="plugins-list-heading"><h2>已安装扩展包</h2><span>{packs.length}</span></div>
      <div className="plugins-toolbar-actions"><button type="button" className="subtle" data-testid="pack-export" disabled={busy} onClick={()=>{setError('');setExporting(true);}}><Icon name="file" size={14}/>导出扩展包</button>
        <button type="button" className="primary" data-testid="pack-import" disabled={busy} onClick={()=>act(async()=>{const data=await api.previewPack();if(data)setReview(data);})}><Icon name="plus" size={15}/>导入扩展包</button></div>
    </header>
    {error && !review && !exporting && !confirm && <p className="plugin-error" role="alert" data-testid="pack-error">{error}</p>}
    {notice && <p className="plugin-notice" role="status" data-testid="pack-notice">{notice}</p>}
    {current?<div className="plugin-workspace"><nav className="plugin-list" aria-label="已安装扩展包">{packs.map(pack=><button type="button" key={pack.id}
      className="plugin-list-item" data-testid={'pack-item-'+pack.id} aria-current={pack.id===current.id?'true':undefined} onClick={()=>{onSelect(pack.id);setError('');setNotice('');}}>
      <span className="plugin-icon"><Icon name="stack" size={16}/></span><span><strong>{pack.name}</strong><small>v{pack.version}{pack.issues?.length?' · 需要处理':pack.pinned?' · 已锁定':''}</small></span>
    </button>)}</nav><PackDetails key={current.id} pack={current} busy={busy} act={act} api={api} onConfirm={next=>{setError('');setConfirm(next);}}
      onOpenPlugin={onOpenPlugin} onOpenWorkflow={onOpenWorkflow}/></div>
      :<p className="plugins-empty">还没有扩展包。可以从文件导入，也可以将已有插件和流程导出成一个包。</p>}
    {review && <Review review={review.preview} busy={busy} error={error} onClose={close} onInstall={()=>act(async()=>{
      const {id,name,version}=review.preview.pack;await api.installPack(review.token);onSelect(id);setReview(null);return '已安装「'+name+'」v'+version;
    })}/>}
    {exporting && <PackExport plugins={plugins} workflows={workflows} packs={packs} tools={tools} busy={busy} error={error} onClose={close}
      onExport={input=>act(async()=>{const file=await api.exportPack(input);if(file){setExporting(false);return '已导出到 '+file;}})}/>}
    {confirm && <PluginDialog title={confirm.kind==='rollback'?'确认回退版本':'卸载「'+confirm.pack.name+'」'} busy={busy} onClose={close}
      testId={'pack-'+confirm.kind+'-dialog'} actions={<>
        <button type="button" className="subtle" disabled={busy} onClick={close}>取消</button>
        <button type="button" className={confirm.kind==='remove'?'plugin-danger-button':'primary'} disabled={busy} data-testid={'pack-confirm-'+confirm.kind} onClick={performConfirm}>
          {confirm.kind==='rollback'?'确认回退':'确认卸载'}</button></>}>
      {confirm.kind==='rollback'?<p>将「{confirm.pack.name}」从 v{confirm.pack.version} 切换到 v{confirm.version}。下次派活使用所选版本。</p>
        :<p>包内的 {confirm.pack.plugins.length} 个插件和 {confirm.pack.workflows.length} 个流程将一同移除。引用它们的自动化将无法派活。</p>}
      {error && <p className="plugin-error" role="alert" data-testid="pack-error">{error}</p>}
    </PluginDialog>}
  </div>;
}
