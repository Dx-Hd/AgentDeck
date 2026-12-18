import React, {useRef,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import {Icon,useProviderName} from './components.jsx';
import {ModelField,EffortField,useVisibleCatalogs} from './ModelChoices.jsx';
import {readConditions} from './DeliveryConditions.jsx';
import {excerpt} from '../core/run-context.cjs';

const writable=roles=>roles.filter(role=>role.enabled!==false && role.access==='write');
const assignment=roleId=>({key:crypto.randomUUID(),roleId:roleId || '',goal:'',provider:'',model:'',effort:''});
const emptyContract=()=>({path:'',contains:'',freshness:'changed'});
function prepareAssignment(item,index) {
  const result={roleId:item.roleId,goal:item.goal.trim()};
  if(item.provider) result.modelOverride={provider:item.provider,model:item.model,effort:item.effort};
  if(item.acceptance) {
    const draft={...emptyContract(),...item.acceptance,replyContains:''};
    try {
      if(!draft.path.trim()) throw new Error('请填写项目内的交付文件路径。');
      const spec=readConditions(draft);
      result.acceptance={path:spec.path,contains:spec.contains,freshness:draft.freshness};
    } catch(error) {throw new Error('目标 '+(index+1)+' · '+error.message);}
  }
  return result;
}
export function newParallelDraft(roles,{trial=false}={}) {
  const writers=writable(roles);
  const assignments=[assignment(writers[0]?.id)];
  if(!trial) assignments.push(assignment((writers[1] || writers[0])?.id));
  return {title:'',assignments};
}

export default function ParallelStart({value,onChange,roles,tools,catalogs,project,onProject,onStart,onClose,discussion}) {
  const providerName=useProviderName();
  const writers=writable(roles);
  const [pending,setPending]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  const entries=value.assignments;
  useVisibleCatalogs(catalogs,entries.filter(item=>tools.some(tool=>tool.id===item.provider && tool.available)).map(item=>item.provider));
  function update(key,changes) {
    onChange({...value,assignments:entries.map(item=>item.key===key?{...item,...changes}:item)});
  }
  const ready=Boolean(project) && entries.every(item=>writers.some(writer=>writer.id===item.roleId) && item.goal.trim() &&
    (!item.provider || tools.some(tool=>tool.id===item.provider && tool.available && (!tool.access || tool.access.includes('write')))));
  async function submit(event) {
    event.preventDefault();
    if(lock.current || !ready) return;
    lock.current=true;setPending(true);setError('');
    try {
      await onStart({title:value.title.trim(),assignments:entries.map(prepareAssignment),...(discussion?{trialRunId:discussion.id}:{})});
      onClose();
    } catch(problem) {setError(String(problem?.message || problem).replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,''));}
    finally {lock.current=false;setPending(false);}
  }
  return <PluginDialog title={discussion?'试改此方案':'并行试改'} testId="parallel-dialog" busy={pending} onClose={onClose} actions={<>
    <button type="button" className="subtle" disabled={pending} onClick={onClose}>关闭</button>
    <button type="submit" form="parallel-start-form" className="primary" disabled={pending || !ready} data-testid="parallel-start">{pending?'正在准备…':discussion?'在独立副本试改':'开始并行试改'}</button></>}>
    <form id="parallel-start-form" onSubmit={submit} className="parallel-start-form"><fieldset disabled={pending}>
      {discussion?<><p className="parallel-start-note">只试改这一个方案，不合并其他方案。请重新填写允许修改的目标。副本以开始试改时的原项目为准；验证并确认采纳前不会写回。受管文件变化后需要重新试改。</p>
        <details className="text-fold" data-testid="trial-reference">
          <summary>只读讨论 · {excerpt(discussion.prompt,80)}</summary>
          <pre>{excerpt(discussion.steps[0]?.output,4000)}</pre>
        </details></>:<p className="parallel-start-note">在同一份项目基线上分别试改。可以给同一职位安排不同目标，结果确认采纳后才写入原项目。</p>}
      {project?<p className="parallel-project"><Icon name="folder" size={14}/>{project}</p>:<button type="button" className="subtle small-button" onClick={onProject}><Icon name="folder" size={14}/>选择项目文件夹</button>}
      <label className="field">任务名称（选填）<input maxLength={400} data-testid="parallel-title" value={value.title} onChange={e=>onChange({...value,title:e.target.value})} placeholder="例如，优化搜索体验"/></label>
      {!writers.length && <p className="inline-error">请先在职位管理中启用有文件修改权限的职位。</p>}
      {entries.map((item,index)=>{
        const role=writers.find(r=>r.id===item.roleId);
        return <section key={item.key} className="parallel-assignment"><header><h3>目标 {index+1}</h3>
          {entries.length>2 && <button type="button" data-testid={'parallel-remove-'+index} className="project-text-action" onClick={()=>onChange({...value,assignments:entries.filter(entry=>entry.key!==item.key)})}>移除目标</button>}</header>
          <div className="parallel-form-pair"><label className="field">可写职位<select required value={item.roleId} data-testid={'parallel-role-'+index} onChange={e=>update(item.key,{roleId:e.target.value})}>
            {!role && <option value={item.roleId} disabled>{item.roleId?'原职位不可用':'请选择职位'}</option>}
            {writers.map(writer=><option key={writer.id} value={writer.id}>{writer.name}</option>)}</select></label>
            <label className="field">执行工具<select value={item.provider} data-testid={'parallel-provider-'+index} onChange={e=>update(item.key,{provider:e.target.value,model:'',effort:''})}>
              <option value="">{role?'沿用职位 · '+providerName(role.provider)+(role.model?' · '+role.model:''):'沿用职位设置'}</option>
              {item.provider && !tools.some(tool=>tool.id===item.provider) && <option value={item.provider} disabled>{item.provider} · 已移除</option>}
              {tools.map(tool=>{const allowed=!tool.access || tool.access.includes('write');return <option key={tool.id} value={tool.id} disabled={!tool.available || !allowed}>{providerName(tool.id)}{!allowed?' · 只读':!tool.available?' · 未就绪':''}</option>;})}</select></label></div>
          {item.provider && <div className="parallel-form-pair"><ModelField entry={catalogs.entries[item.provider]} current={item.model} onRetry={()=>catalogs.load(item.provider,true)}
            onChange={model=>update(item.key,{model,effort:''})} testId={'parallel-model-'+index}/><EffortField entry={catalogs.entries[item.provider]} model={item.model} value={item.effort} onChange={effort=>update(item.key,{effort})} testId={'parallel-effort-'+index}/></div>}
          <label className="field">修改目标<textarea data-testid={'parallel-goal-'+index} rows={2} required maxLength={12000} value={item.goal} onChange={e=>update(item.key,{goal:e.target.value})}
            placeholder={index===0?'例如，给搜索无结果状态增加引导':'例如，为筛选条件补充测试'}/></label>
          <label className="parallel-contract-toggle"><input type="checkbox" data-testid={'parallel-delivery-toggle-'+index} checked={Boolean(item.acceptance)}
            onChange={e=>update(item.key,e.target.checked?{acceptance:item.savedAcceptance || emptyContract()}:{savedAcceptance:item.acceptance,acceptance:null})}/>约定交付文件</label>
          {item.acceptance && <div className="parallel-contract-fields">
            <label className="field">项目内的文件路径<input type="text" required maxLength={512} data-testid={'parallel-delivery-file-'+index}
              value={item.acceptance.path || ''} placeholder="例如，reports/summary.md" onChange={e=>update(item.key,{acceptance:{...item.acceptance,path:e.target.value}})}/></label>
            <label className="field">文件变化要求<select data-testid={'parallel-delivery-freshness-'+index} value={item.acceptance.freshness || 'changed'}
              onChange={e=>update(item.key,{acceptance:{...item.acceptance,freshness:e.target.value}})}>
              <option value="changed">本轮新建或内容有变</option><option value="any">只需文件存在</option></select></label>
            <label className="field">文件必须包含的文字（选填）<textarea maxLength={2000} rows={2} data-testid={'parallel-delivery-text-'+index}
              value={item.acceptance.contains || ''} onChange={e=>update(item.key,{acceptance:{...item.acceptance,contains:e.target.value}})}/></label>
          </div>}
        </section>;
      })}
      {!discussion && entries.length<4 && <button type="button" className="subtle small-button" data-testid="parallel-add" onClick={()=>onChange({...value,
        assignments:[...entries,assignment((writers.find(writer=>!entries.some(item=>item.roleId===writer.id)) || writers[0])?.id)]})}><Icon name="plus" size={14}/>添加目标</button>}
      {error && <p className="inline-error" role="alert" data-testid="parallel-start-error">{error}</p>}
    </fieldset></form>
  </PluginDialog>;
}
