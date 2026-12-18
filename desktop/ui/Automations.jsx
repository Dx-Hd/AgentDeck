import React, {useEffect, useRef, useState} from 'react';
import {Icon, projectName} from './components.jsx';
import {ConditionFields,conditionLines,editConditions,readConditions} from './DeliveryConditions.jsx';
import {WorkflowPlan,WorkflowValues} from './Workflows.jsx';
import {GoalSummary} from './GoalEditor.jsx';
import GoalReports from './GoalReports.jsx';
import {PackIssues,PackOrigin} from './Packs.jsx';
import {AutomationOverview,AutomaticReviewStatus,DeliveryRecordStatus,OriginalReviewStatus,OverviewBack,PreReviewTestStatus,RecoveryFields,RecoveryLog,RecoveryPolicyText} from './AutomationRecovery.jsx';
import {automationStateLabel,readAutomationArea,recoveryCategories,writeAutomationArea} from './recovery-view.mjs';
import {originalReviewLabels} from '../core/verification-results.cjs';
import './automations.css';

const weekdays=['周日','周一','周二','周三','周四','周五','周六'];
const examples=[
  {name:'每日项目巡检',roleId:'reviewer',schedule:{type:'daily',time:'09:00'},text:'只读检查项目近期改动，优先列出会影响使用者的问题。每项写明文件和依据，最后给出已核对与尚待验证的内容。'},
  {name:'每周工作交接',roleId:'manager',schedule:{type:'weekly',weekday:5,time:'16:00'},text:'汇总本周项目内已有的变更、验证结果和待办。按事实给出一份简短的交接说明，列出需要接手者优先关注的文件。'},
];
const formatDate=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
const timestamp=value=>value?formatDate.format(new Date(value)):'—';
const errorText=err=>String(err?.message || err || '操作未完成。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');

function triggerText(schedule) {
  if (schedule.type==='interval') return '每 '+schedule.minutes+' 分钟';
  if (schedule.type==='daily') return '每天 '+schedule.time;
  if (schedule.type==='weekly') return '每'+weekdays[schedule.weekday]+' '+schedule.time;
  return '手动运行';
}

function draftFrom(initial,project,roles) {
  const enabled=roles.filter(role=>role.enabled!==false);
  const suggested=enabled.find(role=>role.id==='reviewer') || enabled[0];
  return {name:'',project:project || '',roleId:suggested?.id || '',text:'',schedule:{type:'manual'},enabled:true,...initial};
}

function useFolderReview(api,initial,purpose,active) {
  const [status,setStatus]=useState(null);
  const [confirmed,setConfirmed]=useState('');
  useEffect(()=>{
    let current=true;
    setStatus(null);
    setConfirmed('');
    if(active && api.reviewAutomationProject) {
      api.reviewAutomationProject({id:initial.id,editVersion:initial.editVersion,purpose}).then(
        result=>{if(current) setStatus(result);},
        problem=>{if(current) setStatus({error:errorText(problem)});});
    }
    return ()=>{current=false;};
  },[api,initial.id,initial.editVersion,purpose,active]);
  const version=active && status?.needsReview?status.version:'';
  return {version,required:Boolean(version && confirmed!==version),error:active && status?.error,
    confirm:checked=>setConfirmed(checked?version:'')};
}

function RuleEditor({initial,project,roles,workflowTemplates,plugins,tools,checks,catalogs,api,onClose,onSaved}) {
  const dialog=useRef(null);
  const [draft,setDraft]=useState(()=>draftFrom(initial,project,roles));
  const [useCommand,setUseCommand]=useState(Boolean(initial?.command));
  const [verify,setVerify]=useState(Boolean(initial?.acceptance));
  const [acceptance,setAcceptance]=useState(()=>editConditions(initial?.acceptance));
  const [frequency,setFrequency]=useState(()=>({minutes:60,time:'09:00',weekday:1,...initial?.schedule}));
  const [recovery,setRecovery]=useState(()=>initial.recoveryPolicy || {maxRetries:0});
  const [reserveCodex,setReserveCodex]=useState(initial.codexReservePercent!=null);
  const [reservePercent,setReservePercent]=useState(initial.codexReservePercent ?? 60);
  const [saveDelivery,setSaveDelivery]=useState(Boolean(initial.deliveryDirectory));
  const sameProject=Boolean(initial.id && initial.project===draft.project);
  const sameOutput=Boolean(initial.id && saveDelivery && initial.deliveryDirectory && initial.deliveryDirectory===draft.deliveryDirectory);
  const review=useFolderReview(api,initial,'project',sameProject);
  const outputReview=useFolderReview(api,initial,'delivery',sameOutput);
  const reviewRequired=review.required || outputReview.required;
  const [pending,setPending]=useState('');
  const [error,setError]=useState('');
  const set=(key,value)=>setDraft(old=>({...old,[key]:value}));
  const changeFrequency=(key,value)=>setFrequency(old=>({...old,[key]:value}));
  const bound=draft.workflow;
  const flow=bound && workflowTemplates.find(item=>item.id===bound.id);
  const goal=bound && bound.id===initial.workflow?.id?draft.goal:null;
  const meteredPreview=Boolean(!initial.id && initial.goal?.allowMetered);
  const packMember=flow || (useCommand && plugins.find(item=>item.id===initial.command?.pluginId));
  function chooseWorkflow(id) {
    setDraft(old=>({...old,workflow:id?{id,values:initial.workflow?.id===id?initial.workflow.values:{}}:null,
      roleId:old.roleId || roles.find(item=>item.enabled!==false)?.id || '',text:old.workflow && !id?'':old.text}));
  }
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    return ()=>{if(node.open)node.close();};
  },[]);
  async function choose(key) {
    if (pending) return;
    setPending('directory');
    setError('');
    try {const picked=await api.chooseDirectory(key==='deliveryDirectory'?'deliveryRecord':undefined); if (picked) set(key,picked);}
    catch (err) {setError(errorText(err));}
    finally {setPending('');}
  }
  async function submit(event) {
    event.preventDefault();
    if (pending || reviewRequired) return;
    setPending('save');
    setError('');
    try {
      if(saveDelivery && !draft.deliveryDirectory) throw new Error('请选择交付记录的保存目录。');
      const conditions=!bound && verify?readConditions(acceptance):null;
      const type=draft.schedule.type;
      const schedule=type==='interval'?{type,minutes:Number(frequency.minutes)}:type==='weekly'?{type,time:frequency.time,weekday:Number(frequency.weekday)}:type==='daily'?{type,time:frequency.time}:{type};
      const task=bound?{workflow:bound,command:null,acceptance:null}:{workflow:null,roleId:draft.roleId,text:draft.text,command:useCommand?initial.command:null,acceptance:conditions};
      const recoveryPolicy=recovery.maxRetries>0?recovery:null;
      const codexReservePercent=reserveCodex?Number(reservePercent):null;
      const saved=await api.saveAutomation({id:draft.id,editVersion:initial.editVersion,name:draft.name,project:draft.project,enabled:draft.enabled,schedule,recoveryPolicy,codexReservePercent,
        ...(review.version?{projectReview:{confirmed:true,version:review.version}}:{}),
        ...(outputReview.version?{deliveryReview:{confirmed:true,version:outputReview.version}}:{}),
        deliveryDirectory:saveDelivery?draft.deliveryDirectory:null,...task,...(initial.goal?{goal}:{}),
        ...(goal?.allowMetered?{costApproval:initial.costApproval,costTicket:initial.costTicket}:{})});
      onSaved(saved.id);
    } catch (err) {setError(errorText(err));}
    finally {setPending('');}
  }
  const visibleRoles=roles.filter(role=>role.enabled!==false || role.id===draft.roleId);
  const selectedRole=roles.find(role=>role.id===draft.roleId);
  const neededAccess=bound?[...new Set((flow?.steps || []).map(step=>step.access).filter(Boolean))]:selectedRole?.access?[selectedRole.access]:[];
  const type=draft.schedule.type;
  return <dialog ref={dialog} className="editor-dialog automation-editor" aria-labelledby="automation-edit-title" data-testid="automation-editor"
    onCancel={event=>{event.preventDefault();if(!pending)onClose();}}>
    <form onSubmit={submit} aria-busy={Boolean(pending)}>
      <div className="dialog-head"><h2 id="automation-edit-title">{draft.id?'编辑自动化':'新建自动化'}</h2>
        <button className="icon-btn" type="button" aria-label="关闭规则编辑" disabled={Boolean(pending)} onClick={onClose}><Icon name="close"/></button></div>
      <div className="dialog-body">
        <label className="field">规则名称<input autoFocus required maxLength={80} value={draft.name} placeholder="例如，每日项目巡检" onChange={e=>set('name',e.target.value)} data-testid="automation-name"/></label>
        <div className="field" data-testid={flow?.parameters?.some(p=>p.id==='project')?'automation-workflow-value-project':undefined}><label htmlFor="automation-project-path">项目文件夹</label>
          <div className="automation-project-field"><input id="automation-project-path" required value={draft.project} disabled={meteredPreview} onChange={e=>set('project',e.target.value)} placeholder="选择或粘贴项目的绝对路径" data-testid="automation-project"/>
            <button type="button" className="subtle" disabled={Boolean(pending) || meteredPreview} onClick={()=>choose('project')} data-testid="automation-choose-project"><Icon name="folder" size={14}/>选择</button></div></div>
        {meteredPreview && <p className="goal-muted" data-testid="automation-cost-scope">计费授权仅适用于已预览的项目和流程参数。如需更换，请返回流程重新预览并确认费用。</p>}
        {review.error && <p className="inline-error" role="status">{review.error}</p>}
        {review.version && <div className="automation-confirm" data-testid="automation-project-review">
          <p>目录已更换或原规则缺少目录记录。请核对上方路径及任务内容，保存后规则将使用当前文件夹。</p>
          <label className="automation-command-choice"><input type="checkbox" data-testid="automation-project-confirm"
            checked={!review.required} disabled={Boolean(pending)} onChange={e=>review.confirm(e.target.checked)}/>
            确认在当前文件夹运行此规则</label>
        </div>}
        {!initial.command && (workflowTemplates.length>0 || bound) && <label className="field">任务来源<select value={bound?.id || ''} disabled={meteredPreview} onChange={event=>chooseWorkflow(event.target.value)} data-testid="automation-workflow">
          <option value="">直接指派给职位</option>{bound && !flow && <option value={bound.id}>{initial.workflowName || '原流程'} · 已删除</option>}
          {workflowTemplates.map(item=><option key={item.id} value={item.id}>{item.name}{item.packId?' · '+(item.packName || item.packId):''}{item.packIssues?.length?' · 需要处理':''}</option>)}
        </select></label>}
        {bound && (flow?<div className="automation-workflow"><strong><Icon name="route" size={14}/>{flow.steps.map(step=>step.roleName).join(' → ')}</strong>
          <WorkflowValues parameters={flow.parameters} values={bound.values} disabled={meteredPreview} onChange={values=>set('workflow',{id:bound.id,values})} prefix="automation-workflow-value"/>
          <details className="workflow-rule-preview"><summary>查看流程步骤和验收</summary><WorkflowPlan workflow={flow} goal={Boolean(goal)}/></details>
        </div>:<p className="inline-error">原流程已删除。选择现有流程即可重新绑定这条规则。</p>)}
        {goal && <div>
          <GoalSummary goal={goal} testId="automation-goal"/>
          {goal.allowMetered && <p className="goal-muted">计费授权限一次。手动或定时首次触发后，后续计划自动停用。重试和返工共用同一费用上限。</p>}
          <p className="goal-muted">截止时间固定，不随计划顺延。请安排在截止前触发。原流程验收和团队必跑测试仍会追加，草稿通过后需在本机采纳。</p>
        </div>}
        {initial.goal && !goal && <p className="inline-error" role="alert">已更换任务来源，保存后将移除原流程的持续目标和写入限制。</p>}
        <PackIssues issues={packMember?.packIssues} testId="automation-editor-pack-issues"/>
        <div className={bound?'field':'field-pair'}>{!bound && <label className="field">负责职位<select required value={draft.roleId} onChange={e=>set('roleId',e.target.value)} data-testid="automation-role">
          {!selectedRole && <option value={draft.roleId} disabled>{draft.roleId?'原职位已不存在':'请选择职位'}</option>}
          {visibleRoles.map(role=><option key={role.id} value={role.id} disabled={role.enabled===false}>{role.name}{role.enabled===false?' · 已停用':''}</option>)}
        </select></label>}<label className="field">触发方式<select value={type} onChange={e=>set('schedule',{type:e.target.value})} data-testid="automation-type">
          <option value="manual">手动运行</option><option value="interval">按间隔</option><option value="daily">每天</option><option value="weekly">每周</option>
        </select></label></div>
        {type==='interval' && <label className="field">间隔分钟数<input type="number" min="1" max="43200" step="1" required value={frequency.minutes} onChange={e=>changeFrequency('minutes',e.target.value)} data-testid="automation-minutes"/></label>}
        {(type==='daily' || type==='weekly') && <div className={type==='weekly'?'field-pair':'field'}>
          {type==='weekly' && <label className="field">星期<select value={frequency.weekday} onChange={e=>changeFrequency('weekday',Number(e.target.value))} data-testid="automation-weekday">
            {[1,2,3,4,5,6,0].map(day=><option key={day} value={day}>{weekdays[day]}</option>)}</select></label>}
          <label className="field">本地时间<input type="time" required value={frequency.time} onChange={e=>changeFrequency('time',e.target.value)} data-testid="automation-time"/></label></div>}
        {initial?.command && <label className="automation-command-choice"><input type="checkbox" checked={useCommand} onChange={e=>setUseCommand(e.target.checked)} data-testid="automation-use-command"/>
          <span>使用插件指令 <code>{initial.command.pluginId} / {initial.command.commandId}</code></span></label>}
        {!bound && <><label className="field">{useCommand?'插件任务预览':'任务内容'}<textarea required rows={4} maxLength={24000} readOnly={useCommand} value={draft.text}
          placeholder="写下要完成的工作，以及怎样核对结果。" onChange={e=>set('text',e.target.value)} data-testid="automation-text"/></label>
        <div className="automation-verification"><label className="automation-command-choice"><input type="checkbox" checked={verify} aria-controls="automation-verification-fields"
          onChange={e=>setVerify(e.target.checked)} data-testid="automation-verification-toggle"/>交付验收</label>
          {verify && <div id="automation-verification-fields"><ConditionFields draft={acceptance} onChange={setAcceptance} prefix="automation-verification"/></div>}
        </div></>}
        <label className="automation-command-choice"><input type="checkbox" checked={saveDelivery} aria-controls="automation-delivery-directory-field"
          onChange={e=>setSaveDelivery(e.target.checked)} data-testid="automation-save-delivery-toggle"/>自动保存交付记录</label>
        {saveDelivery && <div className="field" id="automation-delivery-directory-field">
          <label htmlFor="automation-delivery-directory">交付记录保存目录</label>
          <div className="automation-project-field"><input id="automation-delivery-directory" readOnly value={draft.deliveryDirectory || ''} placeholder="请选择本机文件夹"
            data-testid="automation-delivery-directory"/>
            <button type="button" className="subtle" disabled={Boolean(pending)} onClick={()=>choose('deliveryDirectory')} data-testid="automation-choose-delivery-directory"><Icon name="folder" size={14}/>选择</button>
          </div></div>}
        {outputReview.error && <p className="inline-error" role="status">{outputReview.error}</p>}
        {outputReview.version && <div className="automation-confirm">
          <p>保存目录已更换或缺少原目录记录。请核对上方路径，也可以关闭自动保存。</p>
          <label className="automation-command-choice"><input type="checkbox" data-testid="automation-delivery-confirm"
            checked={!outputReview.required} disabled={Boolean(pending)} onChange={e=>outputReview.confirm(e.target.checked)}/>
            确认将后续交付记录写入当前保存目录</label>
        </div>}
        <label className="automation-command-choice"><input type="checkbox" checked={reserveCodex}
          onChange={e=>setReserveCodex(e.target.checked)} data-testid="automation-codex-reserve-toggle"/>保留 Codex 额度</label>
        {reserveCodex && <label className="field">保留百分比（%）<input type="number" min="0" max="100" step="any" required
          value={reservePercent} onChange={e=>setReservePercent(e.target.value)} data-testid="automation-codex-reserve-percent"/></label>}
        <RecoveryFields policy={recovery} onChange={setRecovery} tools={tools} checks={checks} catalogs={catalogs} neededAccess={neededAccess}/>
        {error && <p className="inline-error" role="alert" data-testid="automation-editor-error">{error}</p>}
      </div>
      <div className="dialog-actions"><button className="subtle" type="button" onClick={onClose} disabled={Boolean(pending)} data-testid="automation-cancel-edit">取消</button>
        <button className="primary" type="submit" disabled={Boolean(pending) || reviewRequired} data-testid="automation-save">{pending==='save'?'正在保存…':'保存规则'}</button></div>
    </form>
  </dialog>;
}

function History({rule,onOpenThread,onOpenOriginalReview,overview,api}) {
  return <section className="automation-history" aria-label="运行记录" data-testid={'automation-history-'+rule.id}>
    <h4>运行记录</h4>
    {rule.history.length===0?<p className="automation-muted">首次运行后，可以在这里查看结果和任务对话。</p>:
      <ol>{rule.history.map(entry=><li key={entry.occurrence}>
        <span className={'automation-history-dot state-'+(entry.deliveryAttention?'failed':entry.state)} aria-hidden="true"/>
        <div className="automation-history-main"><div><strong>{entry.deliveryAttention?'需要处理':
          entry.originalReview?.state==='recovered'?recoveryCategories.recovered:
          entry.originalReview?.stepId?originalReviewLabels[entry.originalReview.state]:automationStateLabel(entry)}</strong><span>{entry.trigger==='schedule'?'定时':'手动'} · <time dateTime={new Date(entry.at).toISOString()}>{timestamp(entry.at)}</time></span></div>
          {entry.error && <p>{entry.error}</p>}
          {entry.deliveryAttention && entry.deliveryAttention!==entry.error &&
            !(entry.preReviewTest && entry.preReviewTest.recordId===entry.deliveryAttentionRecordId) && <p>{entry.deliveryAttention}</p>}
          {entry.deliveryPreview && <p className="automation-delivery-preview" data-testid={'automation-history-delivery-preview-'+entry.runId}>{entry.deliveryPreview}</p>}
          <AutomaticReviewStatus review={entry.autoReview} testId={'automation-history-auto-review-'+entry.runId}
            onOpenLog={recordId=>onOpenThread(entry.threadId,entry.runId,recordId)}/>
          <OriginalReviewStatus review={entry.originalReview} testId={'automation-history-original-review-'+entry.runId}
            onOpen={entry.threadId && entry.runId?target=>onOpenOriginalReview(entry.threadId,entry.runId,target):undefined}/>
          <PreReviewTestStatus test={entry.preReviewTest} testId={'automation-history-pre-review-test-'+entry.runId}
            onOpenLog={recordId=>onOpenThread(entry.threadId,entry.runId,recordId)}/>
          <DeliveryRecordStatus record={entry.deliveryRecord} canRetry={entry.canRetryDelivery} directory={entry.retryDirectory} threadId={entry.threadId} runId={entry.runId}
            api={api} testId={'automation-history-delivery-record-'+entry.runId}/>
          <RecoveryLog recovery={entry.recovery || overview.find(item=>item.runId && item.runId===entry.runId)?.recovery} testId={'automation-history-recovery-'+(entry.runId || entry.occurrence)}/></div>
        {entry.threadId && <button type="button" className="automation-link" onClick={()=>onOpenThread?.(entry.threadId,entry.runId)} data-testid={'automation-open-'+entry.runId}>打开任务<Icon name="open" size={13}/></button>}
      </li>)}</ol>}
  </section>;
}

const powerLimit=24*60*60*1000;
const powerReasons={off:'未开启',manual:'已手动结束',deadline:'已到设定时间，保持运行已结束',
  battery:'已因切换到电池而结束',suspend:'已因电脑睡眠而结束',lost:'系统已中断保持运行'};
const powerTime=value=>new Date(value).toLocaleString('zh-CN',{dateStyle:'long',timeStyle:'short',hourCycle:'h23'});
function localMinute(value) {
  return new Date(value-new Date(value).getTimezoneOffset()*60000).toISOString().slice(0,16);
}
function nextMorning() {
  const now=Date.now(),target=new Date(now);
  target.setHours(8,0,0,0);
  if(target.getTime()<=now) target.setDate(target.getDate()+1);
  return localMinute(target.getTime());
}

function NightPower({power,api}) {
  const {active,version,onBattery,reason}=power;
  const [draft,setDraft]=useState(nextMorning);
  const [now,setNow]=useState(Date.now);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState('');
  const requested=useRef(false);
  const until=new Date(draft).getTime();
  const validAt=time=>until>time && until<=time+powerLimit && localMinute(until)===draft;
  const valid=validAt(now);
  useEffect(()=>{
    if(active || onBattery || pending) return;
    // Move the allowed range without ever moving the user's chosen deadline.
    const timer=setTimeout(()=>setNow(Date.now()),60000-Date.now()%60000);
    return ()=>clearTimeout(timer);
  },[active,onBattery,pending,now]);
  async function change(event) {
    if(requested.current || event.detail>1) return;
    const current=Date.now();
    if(!active && (onBattery || !validAt(current))) {setNow(current);return;}
    requested.current=true;
    setPending(true);
    setError('');
    try {
      // A successful request stays pending until the workbench broadcasts a new version.
      await api.changeNightPower(active?{action:'stop',version}:{action:'start',version,until});
    } catch(err) {
      requested.current=false;
      setPending(false);
      setNow(Date.now());
      setError(errorText(err));
    }
  }
  const releasing=active && reason==='release';
  const end=power.until!=null?powerTime(power.until):'';
  const state=active?(releasing?(end?'原定于 '+end+' 结束。':'')+'Windows 尚未确认解除。重试后仍未解除时，请在系统托盘右键选择「退出 AgentDeck」。':
    '已开启'+(end?' · 将于 '+end+' 结束':'')):
    (powerReasons[reason] || '未开启')+' · '+(onBattery?'正在使用电池，请接通电源后开启。':
      valid?'预计结束于 '+powerTime(until):'请选择未来 24 小时内的本地时间。');
  return <section className="night-power" aria-label="保持运行" data-testid="night-power" aria-busy={pending}>
    <div className="night-power-head">
      <h3><Icon name="plug" size={16}/>保持运行</h3>
      <span id="night-power-state" data-testid="night-power-state" role="status"
        className={releasing || !active && !onBattery && !valid?'warning':active?'active':''}>{state}</span>
      {active && <button type="button" className="subtle" disabled={pending} onClick={change}
        data-testid="night-power-stop">{pending?'正在结束…':releasing?'重试结束':'结束保持运行'}</button>}
    </div>
    <p>开启后，本机不会因空闲自动睡眠，最长持续 24 小时，仍可锁屏和熄屏。切换到电池、手动睡眠或退出工作台即结束，重启后不会自动开启。规则和预算不变。</p>
    {!active && <div className="night-power-controls">
      <label className="field">结束时间（本地）<input type="datetime-local" step="60" required
        min={localMinute(now+60000)} max={localMinute(now+powerLimit)} disabled={pending || onBattery}
        aria-describedby="night-power-state" aria-invalid={!onBattery && !valid} value={draft}
        onChange={event=>{setDraft(event.target.value);setNow(Date.now());setError('');}} data-testid="night-power-until"/></label>
      <button type="button" className="subtle" disabled={pending || onBattery || !valid} onClick={change}
        data-testid="night-power-start">{pending?'正在开启…':'开启保持运行'}</button>
    </div>}
    {error && <div className="inline-error" role="alert">{error}</div>}
  </section>;
}

export default function Automations({automations,roles=[],project='',goalRevision,initialCommand,onConsumeCommand,onOpenThread,onOpenOverviewTask,onOpenOriginalReview,initialOverview,api,
  showOverview,startupPreference,onStartupChange,nightPower,focusRuleId,workflowTemplates=[],plugins=[],initialWorkflow,onConsumeWorkflow,onOpenWorkflow,onOpenPack,tools=[],checks={},catalogs}) {
  const rules=automations?.rules || [];
  const conflict=automations?.conflict || '';
  const overview=automations?.overview?.entries || [];
  const attentionCount=automations?.overview?.counts?.attention ?? overview.filter(entry=>entry.category==='attention').length;
  const [area,setArea]=useState(()=>{
    if(focusRuleId || initialCommand || initialWorkflow) return 'rules';
    return initialOverview || showOverview?'overview':readAutomationArea();
  });
  const [attentionOnly,setAttentionOnly]=useState(initialOverview?.attentionOnly ?? false);
  const [restore,setRestore]=useState(initialOverview);
  const [selected,setSelected]=useState(focusRuleId || '');
  const [editor,setEditor]=useState(null);
  const [confirm,setConfirm]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState('');
  const current=rules.find(rule=>rule.id===selected) || rules[0];
  const consumed=useRef(null);
  const flowConsumed=useRef(null);
  useEffect(()=>{
    if(!initialWorkflow){flowConsumed.current=null;return;}
    if(flowConsumed.current===initialWorkflow) return;
    flowConsumed.current=initialWorkflow;
    setEditor({...initialWorkflow,schedule:initialWorkflow.goal?{type:'manual'}:{type:'daily',time:'09:00'}});
    onConsumeWorkflow?.();
  },[initialWorkflow,onConsumeWorkflow]);
  useEffect(()=>{
    if (!initialCommand) {consumed.current=null;return;}
    if (consumed.current===initialCommand) return;
    consumed.current=initialCommand;
    const {pluginId,commandId,values,name,text,roleId}=initialCommand;
    setEditor({name,text,roleId,command:{pluginId,commandId,values},schedule:{type:'daily',time:'09:00'}});
    onConsumeCommand?.();
  },[initialCommand,onConsumeCommand]);
  function selectArea(name,attention=false) {setRestore(null);setAttentionOnly(attention);setArea(name);}
  function selectTab(name) {
    if(name!==area) writeAutomationArea(name);
    selectArea(name);
  }
  function openRule(id,view) {
    setSelected(id);
    setConfirm('');
    setRestore(view);
    setAttentionOnly(view?.attentionOnly ?? false);
    setArea('rules');
  }
  function tabKey(event) {
    let next;
    if(event.key==='ArrowLeft' || event.key==='ArrowRight') next=area==='rules'?'overview':'rules';
    else if(event.key==='Home') next='rules';
    else if(event.key==='End') next='overview';
    else return;
    event.preventDefault();selectTab(next);event.currentTarget.querySelector('#automation-'+next+'-tab')?.focus();
  }
  function open(initial={}) {setNotice('');setConfirm('');setEditor(initial);}
  async function act(key,operation) {
    if (busy) return;
    setBusy(key);
    setNotice('');
    try {await operation();}
    catch (err) {setNotice(errorText(err));}
    finally {setBusy('');}
  }
  const role=roles.find(item=>item.id===current?.roleId);
  const currentFlow=current?.workflow && workflowTemplates.find(item=>item.id===current.workflow.id);
  const packMember=currentFlow || (current?.command && plugins.find(item=>item.id===current.command.pluginId));
  return <section className="automation-page" data-testid="automations-page" aria-labelledby="automations-title"><div className="automation-content">
    <header className="automation-page-head"><div><h2 id="automations-title">自动化</h2><p>按计划运行职位或流程，查看每次交付。</p></div>
      <button type="button" className="primary" disabled={!!conflict} onClick={()=>open()} data-testid="automation-new"><Icon name="plus" size={15}/>新建规则</button></header>
    {conflict && <p className="automation-error" role="alert" data-testid="automation-conflict">{conflict}</p>}
    <GoalReports key={project} project={project} api={api} goalRevision={goalRevision} onOpenThread={onOpenThread}/>
    <div className="automation-view-switch"><div role="tablist" aria-label="自动化视图" onKeyDown={tabKey}>
      {[['rules','规则'],['overview','运行总览']].map(([id,label])=><button type="button" key={id} role="tab" aria-controls={'automation-'+id+'-panel'}
        aria-selected={area===id} tabIndex={area===id?0:-1} id={'automation-'+id+'-tab'} data-testid={'automation-'+id+'-tab'} onClick={()=>selectTab(id)}>{label}</button>)}</div>
      {area==='rules' && (restore?<OverviewBack reveal onClick={()=>setArea('overview')}/>:attentionCount>0 &&
        <button className="automation-attention-shortcut" type="button" data-testid="automation-attention-shortcut" onClick={()=>selectArea('overview',true)}>
          <i className="overview-dot attention"/>近 7 天有 {attentionCount} 项待处理<Icon name="chevron" size={12}/></button>)}
    </div>
    {notice && <div className="automation-error" role="alert">{notice}<button type="button" className="icon-btn" onClick={()=>setNotice('')} aria-label="关闭提示"><Icon name="close" size={14}/></button></div>}
    {area==='overview'?<div role="tabpanel" id="automation-overview-panel" aria-labelledby="automation-overview-tab"><AutomationOverview key={attentionOnly?'attention':'overview'} report={automations?.overview} rules={rules} api={api} onOpenTask={onOpenOverviewTask} onOpenRule={openRule} attentionOnly={attentionOnly} restore={restore}/></div>:
      <div role="tabpanel" id="automation-rules-panel" aria-labelledby="automation-rules-tab">
    {!rules.length?<section className="automation-starters" aria-labelledby="automation-starter-title">
      <h3 id="automation-starter-title">从常用任务开始</h3>
      <div className="automation-example-list">{examples.map(example=><button key={example.name} type="button" onClick={()=>open({...example,
        roleId:roles.some(r=>r.id===example.roleId && r.enabled!==false)?example.roleId:roles.find(r=>r.enabled!==false)?.id})}>
        <span className="automation-example-icon"><Icon name={example.roleId==='reviewer'?'search':'route'} size={19}/></span>
        <span><strong>{example.name}</strong><small>{triggerText(example.schedule)}</small></span><Icon name="chevron" size={14}/></button>)}</div>
    </section>:<div className="automation-split">
      <nav className="automation-rule-list" aria-label="自动化规则">{rules.map(rule=><button key={rule.id} type="button" aria-current={rule.id===current?.id?'true':undefined}
        onClick={()=>{setSelected(rule.id);setNotice('');setConfirm('');}} data-testid={'automation-rule-'+rule.id}>
        <span className="automation-list-icon"><Icon name="clock" size={15}/></span>
        <span><strong>{rule.name}</strong><small>{rule.workflow?'流程 · ':''}{rule.goalWindow==='expired'?'已到截止时间':!rule.enabled?'已暂停':triggerText(rule.schedule)}</small></span>
        {rule.busy && <i aria-label="运行中"/>}</button>)}</nav>
      {current && <article className="automation-detail">
        <div className="automation-detail-head"><h3>{current.name}</h3><span className={'automation-status'+(!current.enabled || current.goalWindow==='expired'?' paused':'')}><i/>{current.goalWindow==='expired'?'已到截止时间':current.enabled?'已启用':'已暂停'}</span></div>
        <dl className="automation-meta">
          <div><dt>项目</dt><dd title={current.project}><Icon name="folder" size={14}/>{projectName(current.project)}</dd></div>
          {current.workflow?<div className="automation-plugin-meta"><dt>绑定流程</dt><dd>
            <button type="button" className="automation-link" data-testid={'automation-workflow-'+current.id} onClick={()=>onOpenWorkflow?.(current.workflow.id)}><Icon name="route" size={13}/>{currentFlow?.name || current.workflowName || '原流程'}{currentFlow?'':' · 已删除'}<Icon name="chevron" size={12}/></button>
          </dd>{Object.entries(current.workflow.values || {}).map(([id,value])=><dd key={id}>{currentFlow?.parameters?.find(p=>p.id===id)?.label || (id==='filename'?'文件名':id)} · {value}</dd>)}</div>:
          <div><dt>负责职位</dt><dd>{role?.name || '原职位已不存在'}{role?.enabled===false?' · 已停用':''}</dd></div>}
          <div><dt>触发方式</dt><dd>{triggerText(current.schedule)}</dd></div>
          {current.codexReservePercent!=null && <div><dt>保留 Codex 额度</dt><dd data-testid={'automation-codex-reserve-'+current.id}>{current.codexReservePercent}%</dd></div>}
          {current.deliveryDirectory && <div className="automation-plugin-meta"><dt>交付记录保存目录</dt><dd>{current.deliveryDirectory}</dd></div>}
          <div><dt>下次运行</dt><dd data-testid={'automation-next-'+current.id}>{
            current.costClaim?'计费授权已占用，不再触发':current.goalWindow==='expired'?'已到截止时间，不再触发':
              current.goalWindow==='last'?'截止前没有下次计划':current.nextAt?timestamp(current.nextAt):current.enabled?'按需运行':'已暂停'}</dd></div>
          <div className="automation-plugin-meta"><dt>自动恢复</dt><dd data-testid={'automation-policy-'+current.id}><RecoveryPolicyText policy={current.recoveryPolicy}/></dd></div>
          {current.command && <div className="automation-plugin-meta"><dt>插件指令</dt><dd title={current.command.pluginId+' / '+current.command.commandId}>{current.command.pluginId} / {current.command.commandId}</dd></div>}
          {packMember?.packId && <div className="automation-plugin-meta"><dt>来源</dt><dd><PackOrigin item={packMember} onOpen={onOpenPack} testId="automation-pack-origin"/></dd></div>}
          {current.acceptance && <div className="automation-plugin-meta" data-testid={'automation-conditions-'+current.id}><dt>交付验收</dt>
            {conditionLines(current.acceptance).map((line,i)=><dd key={i} title={line}>{line}</dd>)}
          </div>}
        </dl>
        <PackIssues issues={packMember?.packIssues} testId="automation-pack-issues"/>
        {current.projectReviewRequired && <p className="inline-error" role="status" data-testid="automation-project-warning">
          请先编辑规则，重新核对项目文件夹。核对前不会派发任务。</p>}
        {current.goal && <GoalSummary goal={current.goal} testId={'automation-goal-'+current.id}/>}
        {currentFlow?<details className="workflow-rule-preview"><summary>查看职位、步骤和验收条件</summary><WorkflowPlan workflow={currentFlow} goal={Boolean(current.goal)}/></details>:
          <p className="automation-instruction">{current.text}</p>}
        <div className="automation-actions">
          <button type="button" className="subtle automation-run" disabled={!!conflict || Boolean(busy) || current.busy || current.projectReviewRequired || Boolean(current.costClaim) || current.goalWindow==='expired' || Boolean(packMember?.packIssues?.length)} onClick={()=>act('run',()=>api.runAutomation(current.id))} data-testid={'automation-run-'+current.id}>
            <Icon name="arrow" size={14}/>{current.busy?'运行中':'立即运行'}</button>
          <button type="button" className="automation-link" disabled={!!conflict} onClick={()=>open(current)} data-testid={'automation-edit-'+current.id}>编辑</button>
          <button type="button" className="automation-link" disabled={!!conflict || Boolean(busy) || current.goalWindow==='expired' || !current.enabled && Boolean(current.costClaim || current.projectReviewRequired)} onClick={()=>act('toggle',()=>api.toggleAutomation({id:current.id,enabled:!current.enabled}))} data-testid={'automation-toggle-'+current.id}>{current.enabled?'暂停':'启用'}</button>
          <button type="button" className="automation-link automation-remove" disabled={!!conflict || Boolean(busy) || current.busy} onClick={()=>setConfirm(current.id)} data-testid={'automation-remove-'+current.id}>删除</button>
        </div>
        {confirm===current.id && <div className="automation-confirm"><p>删除「{current.name}」及此处的运行记录？已创建的任务仍可从左侧项目打开。</p>
          <div><button type="button" className="subtle" onClick={()=>setConfirm('')}>取消</button>
            <button type="button" className="subtle" disabled={!!conflict || Boolean(busy)} onClick={()=>act('remove',async()=>{await api.removeAutomation(current.id);setConfirm('');})} data-testid="automation-confirm-remove">删除规则</button></div></div>}
        <History rule={current} onOpenThread={onOpenThread} onOpenOriginalReview={onOpenOriginalReview} overview={overview} api={api}/>
      </article>}
    </div>}
    <section className="automation-background" aria-label="后台运行"><div><Icon name="screen" size={16}/><strong>后台运行</strong></div>
      <p>启用定时规则后，关闭窗口会继续在系统托盘运行。电脑休眠或应用退出时错过的计划，会在恢复后补最近一次。</p>
      {startupPreference?.supported && <label><input type="checkbox" checked={Boolean(startupPreference.enabled)} disabled={Boolean(busy)}
        onChange={e=>{const enabled=e.target.checked;act('startup',()=>onStartupChange?onStartupChange(enabled):api.setStartupPreference(enabled));}} data-testid="automation-login-start"/>随 Windows 登录在后台启动</label>}
      {nightPower && <NightPower key={nightPower.version} power={nightPower} api={api}/>}
    </section></div>}
    {editor && <RuleEditor initial={editor} roles={roles} workflowTemplates={workflowTemplates} plugins={plugins} tools={tools} checks={checks} catalogs={catalogs} project={project} api={api} onClose={()=>setEditor(null)} onSaved={id=>{openRule(id,editor.id===id?restore:undefined);setEditor(null);}}/>}
  </div></section>;
}
