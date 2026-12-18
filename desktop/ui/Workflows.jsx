import React,{useEffect,useRef,useState} from 'react';
import {Icon} from './components.jsx';
import {PackIssues,PackOrigin} from './Packs.jsx';
import {conditionLines,editConditions,readConditions} from './DeliveryConditions.jsx';
import {GoalEditor,GoalSummary,readGoal} from './GoalEditor.jsx';
import './workflows.css';

const errorText=error=>String(error?.message || error || '操作未完成。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
const parameterLabels={project:'项目目录',date:'本地日期',filename:'文件名'};
const token=id=>'{{'+id+'}}';
const localDate=()=>{
  const now=new Date();
  return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
};
function stepDependency(step,steps) {
  const positions=(step.dependsOn || []).map(id=>steps.findIndex(other=>other.id===id)+1).filter(Boolean);
  return positions.length?'等待第 '+positions.join('、')+' 步':'';
}

export function WorkflowValues({parameters=[],values={},onChange,prefix='workflow-value',disabled=false}) {
  const fields=parameters.filter(parameter=>parameter.id!=='project');
  if(!fields.length) return null;
  return <div className="workflow-values">{fields.map(parameter=>{
    const id=parameter.id;
    const automatic=id==='date';
    return <label className="field" key={id}><span>{parameterLabels[id] || parameter.label || id}{automatic?' · 运行时填入':''}</span>
      {automatic?<output data-testid={prefix+'-'+id}>{localDate()}</output>
        :<input data-testid={prefix+'-'+id} value={values[id] || ''} maxLength={255} required={parameter.required!==false} disabled={disabled}
          placeholder={id==='filename'?'例如，weekly.md':''} onChange={event=>onChange({...values,[id]:event.target.value})}/>}
    </label>;
  })}</div>;
}

export function WorkflowPlan({workflow,prefix='workflow-plan',goal=false}) {
  return <div className="workflow-plan" data-testid={prefix}>
    <p className="workflow-prompt">{workflow.text}</p>
    <ol>{workflow.steps.map((step,index)=><li key={step.id}>
      <span className="workflow-position">{index+1}</span><div><strong>{step.roleName}</strong><small>{[step.access==='write'?(goal?'只读提出草稿改动':'可写入文件'):'只读',stepDependency(step,workflow.steps)].filter(Boolean).join(' · ')}</small>
        {step.goal && <p>{step.goal}</p>}</div>
    </li>)}</ol>
    {workflow.acceptance && <div className="workflow-conditions"><strong><Icon name="verify" size={14}/>交付验收</strong>
      {conditionLines(workflow.acceptance).map((line,index)=><span key={index}>{line}</span>)}</div>}
  </div>;
}

export function WorkflowCapture({preview,onPreview,onClose,onSave}) {
  const modal=useRef(null),prompt=useRef(null),lastField=useRef(null),lock=useRef(false);
  const [name,setName]=useState(preview.name || '');
  const [text,setText]=useState(preview.text || '');
  const [steps,setSteps]=useState(preview.steps);
  const [verify,setVerify]=useState(Boolean(preview.acceptance));
  const [conditions,setConditions]=useState(()=>editConditions(preview.acceptance));
  const [suggestion,setSuggestion]=useState(preview);
  const [parameterize,setParameterize]=useState({date:true,filename:true});
  const suggestions=(preview.parameters || []).filter(item=>item.id==='date' || item.id==='filename');
  const [error,setError]=useState(''),[busy,setBusy]=useState('');
  useEffect(()=>{const node=modal.current;node.showModal();return ()=>{if(node.open)node.close();};},[]);
  function fieldValue(field,value) {
    if(field==='prompt') setText(value);
    else if(field.startsWith('step:')) setSteps(items=>items.map(item=>item.id===field.slice(5)?{...item,goal:value}:item));
    else setConditions(old=>({...old,[field]:value}));
  }
  function bind(field) {
    return {'data-template-field':field,onFocus:event=>{lastField.current=event.target;},onChange:event=>fieldValue(field,event.target.value)};
  }
  function insert(id) {
    let field=lastField.current;
    if(!field?.isConnected) field=prompt.current;
    if(id==='project' && field.dataset.templateField==='path') {setError('验收文件使用项目内的相对路径，可插入文件名或日期。');field.focus();return;}
    const from=field.selectionStart,to=field.selectionEnd,value=token(id);
    fieldValue(field.dataset.templateField,field.value.slice(0,from)+value+field.value.slice(to));
    setError('');
    requestAnimationFrame(()=>{if(field.isConnected){field.focus();field.setSelectionRange(from+value.length,from+value.length);}});
  }
  async function toggleSuggestion(id,enabled) {
    if(lock.current) return;
    lock.current=true;setBusy('suggest');setError('');
    try {
      const options={...parameterize,[id]:enabled};
      const next=await onPreview({...preview.source,parameterize:options});
      setText(old=>old===suggestion.text?next.text:old);
      setName(old=>old===suggestion.name?next.name:old);
      setSteps(old=>old.map((step,index)=>step.goal===suggestion.steps[index]?.goal?{...step,goal:next.steps[index].goal}:step));
      const before=editConditions(suggestion.acceptance),after=editConditions(next.acceptance);
      setConditions(old=>Object.fromEntries(Object.keys(old).map(key=>[key,old[key]===before[key]?after[key]:old[key]])));
      setSuggestion(next);setParameterize(options);
    } catch(problem){setError(errorText(problem));}
    finally {lock.current=false;setBusy('');}
  }
  async function save(event) {
    event.preventDefault();
    if(lock.current) return;
    lock.current=true;setBusy('save');setError('');
    try {await onSave({source:preview.source,name:name.trim(),text,steps,parameterize,acceptance:verify?readConditions(conditions):null});}
    catch(problem) {setError(errorText(problem));}
    finally {lock.current=false;setBusy('');}
  }
  return <dialog ref={modal} className="editor-dialog workflow-editor" aria-labelledby="workflow-save-title" data-testid="workflow-save-dialog"
    onCancel={event=>{event.preventDefault();if(!lock.current) onClose();}}>
    <form onSubmit={save}><div className="dialog-head"><h2 id="workflow-save-title">保存为流程</h2>
      <button className="icon-btn" type="button" disabled={busy} aria-label="关闭" onClick={onClose}><Icon name="close"/></button></div>
      <div className="dialog-body"><label className="field">流程名称<input autoFocus required maxLength={80} value={name} onChange={e=>setName(e.target.value)} data-testid="workflow-name"/></label>
        {suggestions.length>0 && <fieldset className="workflow-suggestions"><legend>将原任务中的内容转为参数</legend>
          {suggestions.map(item=><label key={item.id}><input type="checkbox" checked={parameterize[item.id]} disabled={Boolean(busy)} data-testid={'workflow-parameterize-'+item.id}
            onChange={event=>toggleSuggestion(item.id,event.target.checked)}/>{parameterLabels[item.id]}</label>)}
          <small>勾选项会更新尚未手动编辑的字段。</small>
        </fieldset>}
        <div className="workflow-insert"><span>在光标处插入参数</span><div>{Object.entries(parameterLabels).map(([id,label])=>
          <button type="button" key={id} className="subtle" data-testid={'workflow-insert-'+id} title={token(id)} onClick={()=>insert(id)}>{label}</button>)}</div></div>
        <label className="field">任务模板<textarea rows={3} ref={prompt} required value={text} {...bind('prompt')} data-testid="workflow-template"/></label>
        <fieldset className="workflow-step-fields"><legend>执行顺序</legend>{steps.map((step,index)=><label className="field" key={step.id}>
          <span>{index+1}. {step.roleName}<small>{[step.access==='write'?'可写入文件':'只读',stepDependency(step,steps)].filter(Boolean).join(' · ')}</small></span>
          <textarea rows={2} required maxLength={24000} value={step.goal || ''} {...bind('step:'+step.id)} aria-label={step.roleName+'的步骤要求'} data-testid={'workflow-step-'+step.id}/>
        </label>)}</fieldset>
        <div className="workflow-condition-fields"><label className="automation-command-choice"><input type="checkbox" checked={verify} onChange={e=>setVerify(e.target.checked)} data-testid="workflow-use-conditions"/>交付验收</label>
          {verify && <><label className="field">项目内的文件路径<input value={conditions.path} {...bind('path')} maxLength={512} data-testid="workflow-file-template"/></label>
            <label className="field">文件变化要求<select value={conditions.freshness} onChange={e=>fieldValue('freshness',e.target.value)} data-testid="workflow-freshness-template"><option value="any">允许沿用已有文件</option><option value="changed">必须在本轮新建或更改内容</option></select></label>
            <label className="field">文件必须包含的原文<textarea rows={2} value={conditions.contains} maxLength={2000} {...bind('contains')} data-testid="workflow-text-template"/></label>
            <label className="field">最终答复必须包含<textarea rows={2} value={conditions.replyContains} maxLength={2000} {...bind('replyContains')} data-testid="workflow-reply-template"/></label></>}
        </div>
        {error && <p className="inline-error" role="alert" data-testid="workflow-save-error">{error}</p>}
      </div><div className="dialog-actions"><button type="button" className="subtle" onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" className="primary" data-testid="workflow-save" disabled={Boolean(busy)}>{busy==='save'?'正在保存…':'保存流程'}</button></div>
    </form>
  </dialog>;
}

function WorkflowDetail({workflow,startProject,api,automations,onAutomate,onOpenThread,onOpenPack,trial}) {
  const [project,setProject]=useState(startProject || ''),[values,setValues]=useState({});
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[remove,setRemove]=useState(false);
  const [resolved,setResolved]=useState(null);
  const [goalDraft,setGoalDraft]=useState(null);
  function changeContext(save,value) {
    setResolved(null);
    setError('');
    setGoalDraft(previous=>previous?.allowMetered?{...previous,allowMetered:false}:previous);
    save(value);
  }
  const goal=goalDraft?.enabled?goalDraft:null;
  const lock=useRef(false);
  const visible=useRef(false);
  useEffect(()=>{visible.current=true;return ()=>{visible.current=false;};},[]);
  const parameters=workflow.parameters || [];
  const blocked=Boolean(workflow.packIssues?.length);
  const ready=!blocked && Boolean(project.trim()) && parameters.every(p=>p.automatic || p.id==='project' || p.id==='date' || p.required===false || Boolean(values[p.id]?.trim()));
  const previewKey=JSON.stringify([project,values,workflow.packVersion,blocked,goal]);
  const view=resolved?.key===previewKey?resolved:null;
  const awaitingGoal=Boolean(goal && !view?.plan?.goal);
  const costLimited=view?.input?.goal?.maxCost!=null && !view?.plan?.goal?.billing;
  const activeRules=(automations?.rules || []).filter(rule=>rule.enabled && rule.workflow?.id===workflow.id).length;
  useEffect(()=>{
    if(!ready || !api.resolveWorkflow) return;
    let cancelled=false;
    const timer=setTimeout(async()=>{
      try {
        const input={id:workflow.id,values,project,...(goal?{goal:readGoal(goal)}:{})};
        const plan=await api.resolveWorkflow(input);
        if(goal && !plan.goal) throw new Error('当前工作台未能核对持续目标，无法启动。');
        if(!cancelled) setResolved({key:previewKey,plan,input});
      }
      catch(problem){if(!cancelled)setResolved({key:previewKey,error:errorText(problem)});}
    },180);
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[ready,api,workflow.id,values,project,previewKey,goal]);
  async function act(action,perform) {
    if(lock.current) return;
    lock.current=true;setBusy(action);setError('');
    try {await perform();}
    catch(problem) {setError(errorText(problem));}
    finally {lock.current=false;setBusy('');}
  }
  function start(automate) {
    return act(automate?'automate':'run',async()=>{
      if(goal && (!view?.input?.goal || view.input.goal.deadline<=Date.now())) throw new Error('请重新核对目标和截止时间。');
      const approval=view?.plan?.goal?.billing?.version;
      const grant=approval?{costApproval:approval,costTicket:view.plan.goal.billing.ticket}:{};
      const input=goal?{...view.input,...grant}:{id:workflow.id,values,project};
      if(automate) return onAutomate({name:workflow.name,project,workflow:{id:workflow.id,values},...(goal?{goal:input.goal,...grant}:{})});
      const next=await api.runWorkflow(input);
      if(visible.current) await onOpenThread(next.threadId,next.runId);
    });
  }
  return <article className="automation-detail workflow-detail">
    <div className="automation-detail-head"><h3>{workflow.name}</h3>
      {workflow.packId?<PackOrigin item={workflow} onOpen={onOpenPack} testId="workflow-pack-origin"/>:
        workflow.source && <button type="button" className="workflow-origin" data-testid="workflow-origin" title="打开保存流程时的原对话" onClick={()=>onOpenThread(workflow.source.threadId,workflow.source.runId)}><Icon name="messages" size={14}/>来源对话</button>}</div>
    <PackIssues issues={workflow.packIssues} testId="workflow-pack-issues"/>
    <div className="workflow-run-fields"><div className="field" data-testid={parameters.some(p=>p.id==='project')?'workflow-value-project':undefined}><label htmlFor="workflow-project-path">本次运行的项目</label><div className="automation-project-field">
      <input id="workflow-project-path" data-testid="workflow-project" value={project} disabled={Boolean(busy)}
        onChange={event=>changeContext(setProject,event.target.value)} placeholder="选择或粘贴项目的绝对路径"/>
      <button className="subtle" type="button" data-testid="workflow-choose-project" disabled={Boolean(busy)}
        onClick={()=>act('project',async()=>{
          const chosen=await api.chooseDirectory();
          if(chosen && chosen!==project) changeContext(setProject,chosen);
        })}><Icon name="folder" size={14}/>选择</button>
    </div></div><WorkflowValues parameters={parameters} values={values} disabled={Boolean(busy)}
      onChange={next=>changeContext(setValues,next)}/></div>
    <GoalEditor draft={goalDraft} onChange={next=>{setGoalDraft(next);setResolved(null);setError('');}} workflow={workflow} busy={Boolean(busy)} trial={trial}/>
    {goal && view?.plan?.goal && <GoalSummary goal={view.plan.goal} testId="goal-preview"/>}
    {awaitingGoal && !view?.error && <p className="goal-muted" role="status">{!ready?'请先选择项目并填写流程参数。':api.resolveWorkflow?'正在核对持续目标…':'当前工作台不支持持续目标。'}</p>}
    <div className="workflow-actions"><button className="primary" type="button" data-testid="workflow-run" disabled={Boolean(busy) || !ready || awaitingGoal || Boolean(view?.error)} onClick={()=>start(false)}><Icon name="arrow" size={14}/>{busy==='run'?'正在派发…':goal?'启动目标':'立即运行'}</button>
      <button className="subtle" type="button" data-testid="workflow-automate" disabled={Boolean(busy) || blocked || awaitingGoal || costLimited} onClick={()=>start(true)}><Icon name="clock" size={15}/>创建自动化</button></div>
    {costLimited && <p className="goal-muted">自动化无法确认费用上限，带金额限制的目标仅可在计量可用时手动启动。</p>}
    {view?.plan?.goal?.billing && <p className="goal-muted">带金额上限的自动化只允许触发一个目标，首次触发即占用授权，计划不会重复扣费。</p>}
    {(error || view?.error) && <p className="inline-error" role="alert" data-testid="workflow-error">{error || view.error}</p>}
    <section className="workflow-preview"><h4>{view?.plan?'本次执行内容':'流程模板'}</h4><WorkflowPlan workflow={view?.plan || workflow} goal={Boolean(goal)}/></section>
    {!workflow.packId && (!remove?<button type="button" className="automation-link automation-remove workflow-remove" disabled={Boolean(busy)} data-testid="workflow-remove" onClick={()=>setRemove(true)}>删除流程</button>
      :<div className="automation-confirm"><p>删除「{workflow.name}」？{activeRules?'绑定它的 '+activeRules+' 条已启用规则将暂停。':''}</p><div>
        <button type="button" className="subtle" disabled={Boolean(busy)} onClick={()=>setRemove(false)}>取消</button>
        <button type="button" className="subtle" disabled={Boolean(busy)} data-testid="workflow-confirm-remove" onClick={()=>act('remove',()=>api.removeWorkflow(workflow.id))}>删除流程</button></div></div>)}
  </article>;
}

export default function Workflows({workflows=[],project,automations,focusId,api,onAutomate,onOpenThread,onOpenPack,trial=false}) {
  const [selected,setSelected]=useState(focusId || '');
  useEffect(()=>{if(focusId) setSelected(focusId);},[focusId]);
  const current=workflows.find(flow=>flow.id===selected) || workflows[0];
  return <section className="automation-page" data-testid="workflows-page" aria-labelledby="workflows-title"><div className="automation-content">
    <header className="automation-page-head"><div><h2 id="workflows-title">流程</h2><p>沿用已完成任务的职位、步骤和验收条件。</p></div></header>
    {!current?<div className="workflow-empty"><Icon name="route" size={25}/><h3>还没有保存的流程</h3><p>打开一轮已完成的任务，在执行详情旁点「保存为流程」。</p></div>:
      <div className="automation-split"><nav className="automation-rule-list" aria-label="已保存的流程">{workflows.map(item=><button type="button" key={item.id} data-testid={'workflow-item-'+item.id}
        aria-current={item.id===current.id?'true':undefined} onClick={()=>setSelected(item.id)}><span className="automation-list-icon"><Icon name="route" size={15}/></span><span><strong>{item.name}</strong><small>{item.steps.length} 个步骤{item.packId?' · '+(item.packIssues?.length?'缺少依赖':item.packName || item.packId):''}</small></span></button>)}</nav>
        <WorkflowDetail key={JSON.stringify([current.id,current.packVersion])} trial={trial} workflow={current} startProject={project} automations={automations} api={api} onAutomate={onAutomate} onOpenThread={onOpenThread} onOpenPack={onOpenPack}/></div>}
  </div></section>;
}
