import React, {useRef,useState} from 'react';
import {checkedBrowserSteps,browserStepActionLabel} from '../core/browser-steps.cjs';
import {isProjectTestScriptId} from '../core/project-test-script.cjs';
import {localVerificationUrl} from './verification-view.mjs';
import './checklist-editor.css';

const kinds={manual:'人工核对',file:'文件',reply:'最终答复',test:'项目测试',browser:'浏览器步骤'};
const newStep=()=>({action:'assertText',selector:'',value:''});

function configuration(item,readConditions) {
  switch(item.kind) {
    case 'manual': return {};
    case 'file': {
      const {path='',contains='',freshness='any'}=item;
      if(!path.trim()) throw new Error('请填写项目内的文件路径。');
      return {...readConditions({path,contains,freshness,replyContains:''}),freshness};
    }
    case 'reply':
      if(!item.replyContains?.trim()) throw new Error('请填写最终答复必须包含的文字。');
      return {replyContains:item.replyContains};
    case 'test': {
      const scriptId=item.scriptId?.trim();
      if(!isProjectTestScriptId(scriptId)) throw new Error('请填写项目测试脚本 ID，例如 npm:test。');
      return {scriptId};
    }
    case 'browser': {
      const url=localVerificationUrl(item.url);
      if(!url || url.length>2048) throw new Error('请填写本机开发服务地址。');
      const steps=checkedBrowserSteps(item.steps);
      if(!['assertText','assertCount'].includes(steps.at(-1).action)) throw new Error('最后一步必须断言文字或数量。');
      return {url,steps};
    }
    default: throw new Error('请选择检查类型。');
  }
}

export function readChecklist(items,readConditions) {
  if(!items.length || items.length>20) throw new Error('请添加 1 至 20 条验收要求。');
  if(!items.some(item=>item.required)) throw new Error('至少将一条要求设为必需。');
  const ids=new Set();
  return {version:1,items:items.map((item,index)=>{
    const {id,text,required,kind}=item;
    try {
      if(!id || ids.has(id)) throw new Error('条目标识缺失或重复，请删除后重新添加。');
      ids.add(id);
      if(!text.trim() || text.length>1000) throw new Error('要求原文须为 1 至 1000 字。');
      return {id,text,required,kind,...configuration(item,readConditions)};
    } catch(error) {
      throw new Error(`第 ${index+1} 条：${error.message}`);
    }
  })};
}

function OrderButtons({list,index,onChange,prefix,label}) {
  function move(offset) {
    const next=list.slice();
    const [entry]=next.splice(index,1);
    if(offset) next.splice(index+offset,0,entry);
    onChange(next);
  }
  return <>
    <button type="button" data-testid={prefix+'-up'} disabled={!index} aria-label={'上移'+label} onClick={()=>move(-1)}>上移</button>
    <button type="button" data-testid={prefix+'-down'} disabled={index===list.length-1} aria-label={'下移'+label} onClick={()=>move(1)}>下移</button>
    <button type="button" data-testid={prefix+'-remove'} aria-label={'删除'+label} onClick={()=>move(0)}>删除</button>
  </>;
}

function BrowserFields({item,change,prefix}) {
  const {steps}=item;
  const update=next=>change({steps:next});
  return <>
    <label className="field">本机开发服务地址
      <input data-testid={prefix+'-url'} maxLength={2048} placeholder="http://localhost:5173/" value={item.url ?? ''} onChange={event=>change({url:event.target.value})}/>
    </label>
    {steps.map((step,index)=>{
      const base=prefix+'-step-'+index;
      const edit=patch=>update(steps.map((entry,position)=>position===index?{...entry,...patch}:entry));
      return <fieldset key={index}>
        <legend>步骤 {index+1}</legend>
        <div className="checklist-row">
          <label className="field">动作
            <select data-testid={base+'-action'} value={step.action} onChange={event=>edit({action:event.target.value,value:''})}>
              {['fill','click','assertText','assertCount'].map(action=><option key={action} value={action}>{browserStepActionLabel(action)}</option>)}
            </select>
          </label>
          <label className="field">CSS 选择器
            <input data-testid={base+'-selector'} maxLength={512} value={step.selector} onChange={event=>edit({selector:event.target.value})}/>
          </label>
        </div>
        {step.action!=='click' && <label className="field">
          {step.action==='assertCount'?'期望数量':step.action==='fill'?'填写内容':'期望文字'}
          <textarea rows={2} data-testid={base+'-value'} maxLength={2000} value={step.value ?? ''} onChange={event=>edit({value:event.target.value})}/>
        </label>}
        <div className="checklist-row">
          <OrderButtons list={steps} index={index} onChange={update} prefix={base} label={`第 ${index+1} 步`}/>
        </div>
      </fieldset>;
    })}
    <div className="checklist-row">
      <button type="button" data-testid={prefix+'-step-add'} disabled={steps.length>=24} onClick={()=>update([...steps,newStep()])}>添加步骤</button>
      最后一步必须断言文字或数量（最多 24 步）
    </div>
  </>;
}

function ItemFields({item,change,prefix}) {
  return <>
    <label className="field">要求原文
      <textarea rows={2} data-testid={prefix+'-text'} maxLength={1000} value={item.text} onChange={event=>change({text:event.target.value})}/>
    </label>
    <div className="checklist-row">
      <label className="field">检查类型
        <select data-testid={prefix+'-kind'} value={item.kind} onChange={event=>{
          const kind=event.target.value;
          change(kind==='browser' && !item.steps?{kind,steps:[newStep()]}:{kind});
        }}>
          {Object.entries(kinds).map(([kind,name])=><option key={kind} value={kind}>{name}</option>)}
        </select>
      </label>
      <label><input type="checkbox" data-testid={prefix+'-required'} checked={item.required} onChange={event=>change({required:event.target.checked})}/> 必需（取消为选填）</label>
    </div>
    {item.kind==='manual' && <span>待人工核对，不自动判定通过。</span>}
    {item.kind==='file' && <>
      <label className="field">项目内的相对文件路径
        <input data-testid={prefix+'-path'} maxLength={512} value={item.path ?? ''} onChange={event=>change({path:event.target.value})}/>
      </label>
      <label className="field">文件必须包含（可选）
        <textarea rows={2} data-testid={prefix+'-contains'} maxLength={2000} value={item.contains ?? ''} onChange={event=>change({contains:event.target.value})}/>
      </label>
      <label className="field">文件变化要求
        <select data-testid={prefix+'-freshness'} value={item.freshness ?? 'any'} onChange={event=>change({freshness:event.target.value})}>
          <option value="any">允许沿用已有文件</option><option value="changed">必须在本轮新建或更改内容</option>
        </select>
      </label>
    </>}
    {item.kind==='reply' && <label className="field">最终答复必须包含
      <textarea rows={2} data-testid={prefix+'-replyContains'} maxLength={2000} value={item.replyContains ?? ''} onChange={event=>change({replyContains:event.target.value})}/>
    </label>}
    {item.kind==='test' && <label className="field">测试脚本 ID
      <input data-testid={prefix+'-scriptId'} placeholder="npm:test" maxLength={124} value={item.scriptId ?? ''} onChange={event=>change({scriptId:event.target.value})}/>
    </label>}
    {item.kind==='browser' && <BrowserFields item={item} change={change} prefix={prefix}/>}
  </>;
}

export function ChecklistEditor({text,project,items,onChange}) {
  const editor=useRef(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [candidates,setCandidates]=useState([]);
  const full=items.length>=20;
  async function suggest() {
    setBusy(true);
    setMessage('');
    setCandidates([]);
    try {
      if(!window.agentDeck?.suggestCriteria) throw new Error('当前版本暂不支持经理提取，请手动添加。');
      const result=await window.agentDeck.suggestCriteria({text,project});
      const quotes=[...new Set(result.filter(value=>typeof value==='string' && value.trim() && value.length<=1000 && text.includes(value)))];
      setCandidates(quotes);
      setMessage(quotes.length?'确认后作为人工核对项加入草稿，不授予文件权限。':'没有找到可用的原文候选。');
    } catch(error) {
      setMessage(error.message || '提取失败，请手动添加。');
    } finally {setBusy(false);}
  }
  function add(value) {
    if(full) return;
    onChange([...items,{id:crypto.randomUUID(),text:value,required:true,kind:'manual'}]);
    if(value) setCandidates(candidates.filter(quote=>quote!==value));
    requestAnimationFrame(()=>editor.current?.querySelector(':scope > fieldset:last-of-type textarea')?.focus());
  }
  return <div ref={editor} className="checklist-editor" data-testid="checklist-editor">
    <details open><summary>任务原文</summary><p data-testid="checklist-source">{text || '尚未输入任务'}</p></details>
    <div className="checklist-row">
      <button type="button" data-testid="checklist-suggest" disabled={busy || full || !project || !text.trim()} onClick={suggest}>{busy?'正在提取…':'经理提取候选'}</button>
      <span role="status">{message}</span>
    </div>
    {candidates.map((quote,index)=><div key={quote} className="checklist-row">
      <p data-testid={'checklist-candidate-'+index}>{quote}</p>
      <button type="button" disabled={full} data-testid={'checklist-confirm-'+index} onClick={()=>add(quote)}>确认加入</button>
    </div>)}
    {items.map((item,index)=>{
      const prefix='checklist-'+index;
      return <fieldset key={item.id} data-testid={prefix} data-item-id={item.id}>
        <legend>第 {index+1} 条 · {item.required?'必需':'选填'}</legend>
        <ItemFields item={item} prefix={prefix} change={patch=>onChange(items.map(entry=>entry===item?{...entry,...patch}:entry))}/>
        <div className="checklist-row">
          <OrderButtons list={items} index={index} onChange={onChange} prefix={prefix} label={`第 ${index+1} 条`}/>
        </div>
      </fieldset>;
    })}
    <div className="checklist-row">
      <button type="button" data-testid="checklist-add" disabled={full} onClick={()=>add('')}>手动添加要求</button>
      <span role="status">{items.length} / 20 条，至少一条必需</span>
    </div>
  </div>;
}
