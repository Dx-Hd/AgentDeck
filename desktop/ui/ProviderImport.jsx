import React, {useEffect, useRef, useState} from 'react';
import {Icon} from './components.jsx';
import './provider-import.css';

const errorText=e=>String(e?.message || e || '操作失败').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');

export function ProviderImport({api}) {
  const [candidate,setCandidate]=useState(null);
  const [busy,setBusy]=useState('');
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const dialog=useRef(null);
  useEffect(()=>{
    const element=dialog.current;
    if (!element || !candidate) return;
    element.showModal();
    return ()=>{if(element.open) element.close();};
  },[candidate]);
  async function action(kind, provider) {
    if(busy) return;
    setBusy(kind);setError('');setMessage('');
    try {
      if(kind==='preview') {
        const result=provider ? await api.previewBundledProvider(provider) : await api.previewProvider();
        if(result) setCandidate(result);
      } else if(kind==='example') {
        const file=await api.exportProviderExample();
        if(file) setMessage('示例清单已导出到 '+file);
      } else {
        await api.installProvider(candidate.token);
        setMessage(candidate.preview.name+(candidate.preview.id==='muse-web'?' 已接入，可在「职位管理」分配给只读职位。':' 已接入，可在下方实测或分配给职位。'));
        setCandidate(null);
      }
    } catch(err) {
      if(kind==='install') setCandidate(null);
      setError(errorText(err));
    }
    finally {setBusy('');}
  }
  const def=candidate?.preview;
  function cancel() {if(!busy){setError('');setCandidate(null);}}
  return <section className="provider-import">
    <div className="provider-import-head"><div><h2>CLI 适配器</h2><p>通过本地适配器接入其他 CLI，供职位、模型选择和重试使用。</p></div>
      <div className="provider-import-actions"><button type="button" className="subtle small-button" onClick={()=>action('example')} disabled={Boolean(busy)} data-testid="export-provider-example">导出示例</button>
        <button type="button" className="primary small-button" onClick={()=>action('preview')} disabled={Boolean(busy)} data-testid="import-provider"><Icon name="plus" size={13}/>导入适配器</button></div>
    </div>
    {api.previewBundledProvider && <div className="provider-import-actions bundled-provider-actions">
      <button type="button" className="subtle small-button" onClick={()=>action('preview','claude-code')} disabled={Boolean(busy)} data-testid="connect-claude-code">接入 Claude Code</button>
      <button type="button" className="subtle small-button" onClick={()=>action('preview','muse-web')} disabled={Boolean(busy)} data-testid="connect-muse-web">接入 Muse 网页交接</button>
    </div>}
    {message && <p className="provider-import-result" role="status" data-testid="provider-result">{message}</p>}
    {!candidate && error && <p className="inline-error" role="alert">{error}</p>}
    {candidate && <dialog ref={dialog} className="editor-dialog provider-confirm" data-testid="provider-preview" aria-labelledby="provider-import-title" onCancel={event=>{event.preventDefault();cancel();}}>
      <div className="dialog-head"><h2 id="provider-import-title">{def.replacing?'更新 CLI 适配器':'接入 CLI 适配器'}</h2><button type="button" className="icon-btn" aria-label="关闭" onClick={cancel} disabled={Boolean(busy)}><Icon name="close"/></button></div>
      <div className="dialog-body"><div><strong>{def.name}</strong><small> {def.id}</small></div>{def.description && <p>{def.description}</p>}
        <dl className="provider-import-details">
          {def.bundled ? <><dt>{def.id==='muse-web'?'网页应用快捷方式':'Claude Code 程序'}</dt><dd><code>{def.args[1]}</code></dd></> : <>
            <dt>可执行文件</dt><dd><code>{def.executable}</code></dd>
            <dt>启动参数</dt><dd><code>{JSON.stringify(def.args)}</code></dd>
            <dt>协议</dt><dd>{def.protocol}</dd>
          </>}
          <dt>项目权限</dt><dd>{def.access.includes('write')?'支持只读和修改':'支持只读'}，由适配器实施</dd>
        </dl>
        <p>{def.bundled && def.id==='muse-web'?'确认后将核对快捷方式。派活时可以在 Muse 手动发送任务并粘回回复。':'确认后将在临时目录核验它提供的模型与权限。'}</p>
        {error && <p className="inline-error" role="alert">{error}</p>}
      </div><div className="dialog-actions"><button type="button" className="subtle" onClick={cancel} disabled={Boolean(busy)}>取消</button>
        <button type="button" className="primary" data-testid="install-provider" onClick={()=>action('install')} disabled={Boolean(busy)}>{busy==='install'?'正在校验…':def.replacing?'校验并更新':'校验并接入'}</button></div>
    </dialog>}
  </section>;
}

export function RemoveProvider({id,api}) {
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  async function remove() {
    if(busy) return;
    setBusy(true);setError('');
    try {await api.removeProvider(id);} catch(err){setError(errorText(err));}
    finally {setBusy(false);}
  }
  return <div><button type="button" className="subtle small-button" disabled={busy} onClick={remove} data-testid={'remove-provider-'+id}>移除接口</button>
    {error && <p className="inline-error" role="alert">{error}</p>}</div>;
}
