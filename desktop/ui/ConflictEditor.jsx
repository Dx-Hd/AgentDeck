import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Icon} from './components.jsx';
import PluginDialog from './PluginDialog.jsx';
import './conflict-editor.css';

const cleanError=error=>String(error?.message || error).replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
const staleError=message=>/分支内容或冲突选择已变化|预览已更新|预览已经变化/.test(message);
const sameText=(left,right)=>left && right && left.text===right.text && left.eol===right.eol && left.bom===right.bom;
const textOf=source=>({text:source.text ?? '',eol:source.eol==='crlf'?'crlf':'lf',bom:Boolean(source.bom)});
function sourcesOf(data,branches) {
  const sources=[{...data.base,id:'base',label:'任务基线'}];
  for(const variant of data.variants || []) {
    const index=branches.findIndex(branch=>branch.id===variant.id),branch=branches[index];
    sources.push({...variant,label:[index>=0?'目标 '+(index+1):'',variant.roleName || branch?.roleName || variant.id,branch?.goal].filter(Boolean).join(' · ')});
  }
  if(data.manual) sources.push({...data.manual,id:'manual',exists:true,label:'已保存的自定义结果'});
  return sources;
}

export default function ConflictEditor({request,stale,blocked,api,onClose,onSave}) {
  const {threadId,runId,file,reviewKey,choice,branches}=request;
  const [record,setRecord]=useState(null),[sourceId,setSourceId]=useState('base'),[draft,setDraft]=useState(null),[origin,setOrigin]=useState(null);
  const [attempt,reload]=useState(0),[loadError,setLoadError]=useState(''),[error,setError]=useState(''),[saving,setSaving]=useState(false);
  const [confirm,setConfirm]=useState(null),[selectedText,setSelectedText]=useState(false);
  const [expired,setExpired]=useState(false);
  const outdated=stale || expired;
  const reference=useRef(null),output=useRef(null),alive=useRef(false),lock=useRef(false);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  useEffect(()=>{if(stale)setExpired(true);},[stale]);
  useEffect(()=>{if(record?.sources)output.current?.focus({preventScroll:true});},[record]);
  useEffect(()=>{
    if(outdated) return;
    let current=true;
    setLoadError('');
    (async()=>{
      try {
        const data=await api.parallelConflictText({threadId,runId,reviewKey,file});
        if(!current) return;
        if(data?.file!==file || data.reviewKey!==reviewKey) throw new Error('文件预览已更新，请重新打开编辑器。');
        if(!data.editable) {setRecord({reason:data.reason || '此文件仅支持选择整个版本。'});return;}
        const sources=sourcesOf(data,branches);
        const selected=choice?.startsWith('manual:')?'manual':choice;
        const first=sources.find(item=>item.id===selected) || sources.find(item=>item.exists) || sources[0];
        const initial=textOf(first);
        setRecord({sources,initial,limit:data.limitBytes});setSourceId(first.id);setOrigin(initial);setDraft(initial);
      } catch(problem){if(current){const message=cleanError(problem);setLoadError(message);if(staleError(message))setExpired(true);}}
    })();
    return ()=>{current=false;};
  },[api,request,outdated,attempt]);

  const source=record?.sources?.find(item=>item.id===sourceId);
  const bytes=useMemo(()=>{
    if(!draft) return 0;
    const lf=draft.eol==='crlf'?draft.text.split('\n').length-1:0;
    return new TextEncoder().encode(draft.text).length+lf+(draft.bom?3:0);
  },[draft]);
  const overLimit=Boolean(record?.limit && bytes>record.limit);
  const dirty=Boolean(draft && !sameText(draft,record.initial));
  const canWrite=Boolean(draft && !outdated && !blocked && !saving);
  function close() {
    if(lock.current) return;
    if(confirm) {setConfirm(null);return;}
    if(dirty) {setConfirm('close');return;}
    onClose(record?.reason);
  }
  function useSource() {
    const next=textOf(source);setDraft(next);setOrigin(next);setError('');setConfirm(null);
  }
  function editText(value) {
    const text=value.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
    setDraft(current=>({...current,text}));
    setError('');
  }
  function insertSelection() {
    const ref=reference.current,target=output.current;
    const selected=ref.value.slice(ref.selectionStart,ref.selectionEnd);
    if(!selected || !canWrite) return;
    const start=target.selectionStart,end=target.selectionEnd;
    editText(draft.text.slice(0,start)+selected+draft.text.slice(end));
    requestAnimationFrame(()=>{if(target.isConnected){target.focus();target.setSelectionRange(start+selected.length,start+selected.length);}});
  }
  function selectionChanged(event) {
    const ref=event.currentTarget;
    setSelectedText(ref.selectionEnd>ref.selectionStart);
  }
  async function save() {
    if(!canWrite || overLimit || lock.current || confirm) return;
    lock.current=true;setSaving(true);setError('');
    try {await onSave(request,draft);}
    catch(problem){if(alive.current){const message=cleanError(problem);setError(message);if(staleError(message))setExpired(true);}}
    finally{lock.current=false;if(alive.current)setSaving(false);}
  }
  return <PluginDialog title="编辑合并结果" testId="parallel-conflict-editor" busy={saving} onClose={close} actions={confirm?<div className="conflict-decision">
    <span>{confirm==='close'?'放弃未保存的修改？':'用参考版本覆盖当前草稿？'}</span>
    <button type="button" data-testid="parallel-conflict-keep-draft" className="subtle" onClick={()=>setConfirm(null)}>继续编辑</button>
    {confirm==='close'?<button type="button" data-testid="parallel-conflict-discard-draft" className="plugin-danger-button" onClick={()=>onClose()}>放弃草稿</button>:
      <button type="button" data-testid="parallel-conflict-confirm-replace" className="subtle" disabled={!canWrite} onClick={useSource}>替换底稿</button>}
  </div>:<>
    <button type="button" className="subtle" data-testid="parallel-conflict-close" disabled={saving} onClick={close}>关闭</button>
    {draft && <button type="button" className="primary" data-testid="parallel-conflict-save" disabled={!canWrite || overLimit} onClick={save}>{saving?'正在保存…':'保存到合并预览'}</button>}
  </>}>
    <div className="conflict-file"><Icon name="file" size={15}/><code>{file}</code></div>
    {outdated && <p role="alert" className="plugin-error" data-testid="parallel-conflict-stale">预览已更新。你可以复制当前草稿，关闭后重新打开文件。</p>}
    {loadError && <p role="alert" className="plugin-error" data-testid="parallel-conflict-load-error">{loadError}{!outdated &&
      <button type="button" className="project-text-action" onClick={()=>reload(value=>value+1)}>重新读取</button>}</p>}
    {!record && !outdated && !loadError && <p role="status">正在读取冲突文件…</p>}
    {record?.reason && <p role="status" data-testid="parallel-conflict-unavailable">{record.reason}</p>}
    {source && draft && <div className="conflict-workbench">
      <section className="conflict-source"><label className="field">参考版本
        <select data-testid="parallel-conflict-reference" value={sourceId} disabled={saving || Boolean(confirm)} onChange={e=>{setSourceId(e.target.value);setSelectedText(false);}}>
          {record.sources.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <textarea ref={reference} readOnly aria-label="参考版本原文" data-testid="parallel-conflict-reference-text" spellCheck={false} value={source.text ?? ''}
          placeholder={source.exists?'此文件为空':'这个版本中没有此文件'} onSelect={selectionChanged} onMouseUp={selectionChanged} onKeyUp={selectionChanged}/>
        <div className="conflict-copy"><button type="button" className="subtle small-button" data-testid="parallel-conflict-use-reference" disabled={!canWrite || Boolean(confirm)}
          onClick={()=>!sameText(origin,draft) && !sameText(textOf(source),draft)?setConfirm('replace'):useSource()}>用作底稿</button>
          <button type="button" className="project-text-action" data-testid="parallel-conflict-insert-selection" disabled={!canWrite || Boolean(confirm) || !selectedText} onClick={insertSelection}>插入选中内容</button></div>
      </section>
      <section className="conflict-result"><label className="conflict-result-label" htmlFor="parallel-custom-result">自定义结果</label>
        <textarea id="parallel-custom-result" ref={output} spellCheck={false} readOnly={!canWrite || Boolean(confirm)} data-testid="parallel-conflict-text"
          value={draft.text} onChange={e=>editText(e.target.value)}/>
        <div className="conflict-format"><label>换行<select data-testid="parallel-conflict-eol" value={draft.eol} disabled={!canWrite || Boolean(confirm)}
          onChange={e=>setDraft({...draft,eol:e.target.value})}><option value="lf">LF</option><option value="crlf">CRLF</option></select></label>
          <label><input type="checkbox" data-testid="parallel-conflict-bom" checked={draft.bom} disabled={!canWrite || Boolean(confirm)}
            onChange={e=>setDraft({...draft,bom:e.target.checked})}/>UTF-8 BOM</label></div>
      </section>
    </div>}
    {overLimit && <p role="alert" className="plugin-error" data-testid="parallel-conflict-size-error">编码后的文件为 {bytes.toLocaleString()} 字节，当前上限为 {record.limit.toLocaleString()} 字节。</p>}
    {error && <p role="alert" className="plugin-error" data-testid="parallel-conflict-save-error">{error}</p>}
  </PluginDialog>;
}
