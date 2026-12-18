import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Icon} from './components.jsx';
import './delivery.css';
import {ChecklistEditor,readChecklist} from './ChecklistEditor.jsx';

export function editConditions(spec) {
  return {path:spec?.path || '',contains:spec?.contains || '',replyContains:spec?.replyContains || '',freshness:spec?.freshness==='changed'?'changed':'any'};
}

export function readConditions(draft) {
  const file=draft.path.trim().replaceAll('\\','/');
  if (!file && draft.contains) throw new Error('检查文件中的文字时，请填写项目内的文件路径。');
  if (!file && draft.freshness==='changed') throw new Error('检查文件是否有变化时，请填写项目内的文件路径。');
  if (!file && !draft.replyContains.trim()) throw new Error('请填写交付文件路径或最终答复必须包含的文字。');
  if (file && file.split('/').some(part=>!part || part==='.' || part==='..' || /[<>:"|?*\x00-\x1f]|[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error('请使用项目内的相对文件路径。');
  }
  const spec=file?{path:file,contains:draft.contains}:{};
  if (draft.freshness==='changed') spec.freshness='changed';
  if (draft.replyContains.trim()) spec.replyContains=draft.replyContains;
  return spec;
}

export function conditionLines(spec) {
  if (!spec) return [];
  if (spec.version===1) return spec.items.map(item=>(item.required?'必需':'选填')+' · '+item.text);
  const lines=[];
  if (spec.path) {
    const requirements=[spec.freshness==='changed'?'本轮新建或内容有变':'文件存在'];
    if (spec.contains) requirements.push('文件包含「'+spec.contains+'」');
    lines.push(spec.path+' · '+requirements.join(' · '));
  }
  if (spec.replyContains) lines.push('最终答复包含「'+spec.replyContains+'」');
  return lines;
}

export function ConditionFields({draft,onChange,prefix}) {
  function change(key,value) {onChange({...draft,[key]:value});}
  return <div className="delivery-condition-fields">
    <label className="field">项目内的交付文件（可选）
      <input value={draft.path} maxLength={512} placeholder="例如，reports/weekly.md" onChange={e=>change('path',e.target.value)} data-testid={prefix+'-file'}/>
    </label>
    <label className="field">文件变化要求<select value={draft.freshness} onChange={e=>change('freshness',e.target.value)} data-testid={prefix+'-freshness'}>
      <option value="any">允许沿用已有文件</option><option value="changed">必须在本轮新建或更改内容</option>
    </select></label>
    <label className="field">文件必须包含的文字（可选）
      <textarea rows={2} value={draft.contains} maxLength={2000} placeholder="例如，报告里的一句话或一段原文" onChange={e=>change('contains',e.target.value)} data-testid={prefix+'-text'}/>
    </label>
    <label className="field">最终答复必须包含（可选）
      <textarea rows={2} value={draft.replyContains} maxLength={2000} placeholder="例如，验收编号或约定的结论原文" onChange={e=>change('replyContains',e.target.value)} data-testid={prefix+'-reply'}/>
    </label>
  </div>;
}

function ConditionDialog({acceptance,text,project,onApply,onClose}) {
  const el=useRef(null);
  const [checklist,setChecklist]=useState(acceptance?.version===1);
  const [items,setItems]=useState(()=>checklist?acceptance.items:[]);
  const [draft,setDraft]=useState(()=>editConditions(acceptance));
  const [error,setError]=useState('');
  useEffect(()=>{
    const dialog=el.current;
    dialog.showModal();
    return ()=>{if(dialog.open) dialog.close();};
  },[]);
  function submit(event) {
    event.preventDefault();
    try {onApply(checklist?readChecklist(items,readConditions):readConditions(draft));}
    catch (err) {setError(err.message);}
  }
  return <dialog className={'editor-dialog chat-conditions-dialog'+(checklist?' checklist-dialog':'')} ref={el} aria-labelledby="chat-conditions-title" data-testid="composer-verification-dialog"
    onCancel={event=>{event.preventDefault();onClose();}}>
    <form onSubmit={submit}>
      <div className="dialog-head"><h2 id="chat-conditions-title">本轮交付验收</h2><button type="button" className="icon-btn" title="关闭" aria-label="关闭验收设置" onClick={onClose}><Icon name="close"/></button></div>
      <div className="dialog-body" onChange={()=>setError('')}>
        <label className="field">验收方式（仅应用当前方式）
          <select data-testid="composer-verification-mode" value={checklist?'checklist':'single'} onChange={event=>setChecklist(event.target.value==='checklist')}>
            <option value="single">单组条件</option><option value="checklist">逐项验收清单</option>
          </select>
        </label>
        {checklist?<ChecklistEditor key={JSON.stringify([project,text])} text={text} project={project} items={items} onChange={next=>{setItems(next);setError('');}}/>
          :<ConditionFields draft={draft} onChange={setDraft} prefix="composer-verification"/>}
      </div>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <div className="dialog-actions">{acceptance && <button type="button" className="clear-chat-conditions" onClick={()=>onApply(null)} data-testid="composer-verification-clear">清除条件</button>}
        <button type="button" className="subtle" onClick={onClose}>取消</button>
        <button className="primary" type="submit" data-testid="composer-verification-save">应用到本轮</button>
      </div>
    </form>
  </dialog>;
}

export function ChatConditions({acceptance,onChange,pending,text='',project}) {
  const [open,setOpen]=useState(false);
  const trigger=useRef(null);
  function close() {
    setOpen(false);
    requestAnimationFrame(()=>trigger.current?.focus({preventScroll:true}));
  }
  const label=acceptance?'编辑本轮交付验收':'设置本轮交付验收';
  return <>
    <button type="button" ref={trigger} className={'compose-conditions'+(acceptance?' set':'')} aria-label={label} aria-haspopup="dialog" aria-expanded={open}
      disabled={pending} title={acceptance?conditionLines(acceptance).join('\n'):label} data-testid="composer-verification" onClick={()=>setOpen(true)}>
      <Icon name="verify" size={15}/><span>{acceptance?'已设验收':'验收'}</span>
    </button>
    {open && createPortal(<ConditionDialog acceptance={acceptance} text={text} project={project} onClose={close} onApply={value=>{onChange(value);close();}}/>,document.body)}
  </>;
}
