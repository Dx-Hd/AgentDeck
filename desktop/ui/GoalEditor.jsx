import React from 'react';
import {Icon} from './components.jsx';
import {readChecklist} from './ChecklistEditor.jsx';
import {readConditions} from './DeliveryConditions.jsx';
import {displayAmount,readGoalBudget} from './goal-money.mjs';
import './goal-editor.css';

const kinds={file:'文件',reply:'最终答复',test:'项目测试',manual:'人工核对'};
const lines=value=>value.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
const newItem=()=>({id:crypto.randomUUID(),kind:'file',text:'',required:true});

function newGoal() {
  const deadline=new Date(Date.now()+3600000);
  const local=new Date(deadline.getTime()-deadline.getTimezoneOffset()*60000);
  return {enabled:true,paths:'',prohibited:'',deadline:local.toISOString().slice(0,16),maxRounds:3,maxReworks:1,
    maxActions:20,maxCost:'',maxRequestCost:'',items:[newItem()],extended:false,durationMinutes:60,parallelism:1,decompose:false,
    benchmark:false,scriptId:'',samples:3,minImprovementPercent:5,allowMetered:false,costCurrency:''};
}

export function readGoal(draft) {
  const deadline=new Date(draft.deadline).getTime();
  if(!Number.isSafeInteger(deadline) || deadline<=Date.now()) throw new Error('请选择未来的目标截止时间。');
  const maxRounds=Number(draft.maxRounds),maxReworks=Number(draft.maxReworks),maxActions=Number(draft.maxActions);
  const caps=draft.extended?[20,5,400]:[3,1,40];
  if(!Number.isInteger(maxRounds) || maxRounds<1 || maxRounds>caps[0] || draft.maxReworks==='' ||
      !Number.isInteger(maxReworks) || maxReworks<0 || maxReworks>caps[1] ||
      !Number.isInteger(maxActions) || maxActions<1 || maxActions>caps[2])
    throw new Error('请设置 1–'+caps[0]+' 轮、每项返工 0–'+caps[1]+' 次和 1–'+caps[2]+' 次动作。');
  const maxCost=readGoalBudget(draft.maxCost);
  const allowedPaths=lines(draft.paths).map(path=>readConditions({path,replyContains:''}).path);
  const acceptance=readChecklist(draft.items,readConditions);
  const result={allowedPaths,prohibited:lines(draft.prohibited),deadline,maxRounds,maxReworks,maxActions,
    ...(maxCost===null?{}:{maxCost}),acceptance};
  if(draft.extended) {
    const durationMinutes=Number(draft.durationMinutes),parallelism=Number(draft.parallelism);
    if(!Number.isInteger(durationMinutes) || durationMinutes<1 || durationMinutes>10080 ||
      ![1,2,3,4].includes(parallelism)) throw new Error('运行时长为 1–10080 分钟，最多并行 4 个只读步骤。');
    Object.assign(result,{version:2,durationMinutes,parallelism,decompose:draft.decompose});
    const maxRequestCost=readGoalBudget(draft.maxRequestCost ?? '',maxCost);
    if(maxRequestCost!==null) result.maxRequestCost=maxRequestCost;
    if(maxCost!==null) {
      if(!/^[A-Z]{3}$/.test(draft.costCurrency) || !draft.allowMetered)
        throw new Error('请填写三位币种代码，并单独确认本目标的计费权限。');
      Object.assign(result,{allowMetered:true,costCurrency:draft.costCurrency});
    }
    if(draft.benchmark) {
      const {scriptId}=draft;
      if(!acceptance.items.some(item=>item.kind==='test' && item.required && item.scriptId===scriptId))
        throw new Error('请从下面的必需测试中选择一个脚本测量性能。');
      const minImprovementPercent=Number(draft.minImprovementPercent);
      if(draft.minImprovementPercent==='' || !Number.isFinite(minImprovementPercent) ||
          minImprovementPercent<0 || minImprovementPercent>=100) throw new Error('请填写 0 至小于 100% 的改善要求。');
      result.performance={scriptId,samples:Number(draft.samples),minImprovementPercent};
    }
  }
  return result;
}

function GoalItem({item,index,onChange,onRemove}) {
  const prefix='goal-item-'+index;
  const field=key=>({'data-testid':prefix+'-'+key,value:item[key] ?? '',onChange:event=>onChange({[key]:event.target.value})});
  return <fieldset className="goal-item" data-testid={prefix}>
    <legend>验收项 {index+1}</legend>
    <div className="goal-item-head">
      <label className="field">核对方式
        <select {...field('kind')}>{Object.entries(kinds).map(([kind,label])=><option key={kind} value={kind}>{label}</option>)}</select>
      </label>
      <label className="automation-command-choice"><input type="checkbox" checked={item.required}
        data-testid={prefix+'-required'} onChange={event=>onChange({required:event.target.checked})}/>必需</label>
      <button type="button" className="automation-link" data-testid={prefix+'-remove'} onClick={onRemove}>移除</button>
    </div>
    <label className="field">验收要求原文
      <textarea rows={2} maxLength={1000} placeholder="写明要核对的结果" {...field('text')}/>
    </label>
    {item.kind==='file' && <>
      <div className="goal-pair">
        <label className="field">项目内相对文件路径<input maxLength={512} placeholder="例如 search.js" {...field('path')}/></label>
        <label className="field">文件变化要求
          <select {...field('freshness')} value={item.freshness || 'any'}>
            <option value="any">允许沿用已有文件</option><option value="changed">必须新建或更改内容</option>
          </select>
        </label>
      </div>
      <label className="field">文件必须包含的原文（可选）<textarea rows={2} maxLength={2000} {...field('contains')}/></label>
    </>}
    {item.kind==='reply' && <label className="field">最终答复必须包含的原文
      <textarea rows={2} maxLength={2000} {...field('replyContains')}/>
    </label>}
    {item.kind==='test' && <label className="field">可信项目测试脚本 ID
      <input maxLength={124} list="goal-test-commands" placeholder="例如 node:test 或 npm:test" {...field('scriptId')}/>
      <span className="goal-muted">仅选择你信任的本机测试。支持 Node、Python unittest 和 Go 模块，测试进程会执行项目代码。</span>
    </label>}
    {item.kind==='manual' && <span className="goal-muted">需要你在自动化页核对这条原始要求并填写依据。</span>}
  </fieldset>;
}

export function GoalEditor({draft,onChange,workflow,busy,trial=false}) {
  const enabled=Boolean(draft?.enabled);
  const writes=workflow.steps.some(step=>step.access==='write');
  // A checked box applies only to the exact goal the user reviewed. Editing
  // any field, including disabling and re-enabling the goal, revokes it.
  const update=patch=>onChange({...draft,allowMetered:false,...patch});
  const requiredTests=[...new Set((draft?.items || []).filter(item=>item.required && item.kind==='test' && item.scriptId?.trim())
    .map(item=>item.scriptId.trim()))];
  const field=(key,testId)=>({'data-testid':'goal-'+testId,value:draft[key],onChange:event=>update({[key]:event.target.value})});
  return <section className="goal-editor" data-testid="goal-editor" inert={busy}>
    <label className="automation-command-choice goal-toggle">
      <input type="checkbox" checked={enabled} data-testid="goal-enabled" disabled={busy}
        onChange={event=>draft?update({enabled:event.target.checked}):onChange(newGoal())}/>
      启用持续目标
    </label>
    <p className="goal-muted">适用于有明确验收要求的流程。模型只读执行，工作台在隔离草稿中应用获准的 UTF-8 文本改动，通过复核后由你采纳。</p>
    {enabled && <div className="goal-fields">
      <datalist id="goal-test-commands">
        {['node:test','npm:test',...(trial?['python:unittest','go:test']:[])].map(id=><option key={id} value={id}/>)}
      </datalist>
      <label className="field">允许修改的文件（项目内精确相对路径，每行一个）
        <textarea rows={2} placeholder={writes?'例如 src/search.js，不支持目录或通配符':'只读流程请留空'} {...field('paths','paths')}/>
      </label>
      <label className="field">额外禁止的动作（每行一条）
        <textarea rows={2} placeholder="例如，不改变现有接口" {...field('prohibited','prohibited')}/>
      </label>
      <div className="goal-muted">始终禁止提交、推送、发布、扩大范围或权限、删除文件和修改测试及依赖配置。</div>
      {trial && <label className="automation-command-choice goal-toggle">
        <input type="checkbox" checked={draft.extended} data-testid="goal-extended" onChange={event=>update({extended:event.target.checked})}/>
        长期运行与分工
      </label>}
      {draft.extended && <fieldset className="goal-item">
        <legend>运行边界</legend>
        <div className="goal-pair">
          <label className="field">最长运行（分钟）<input type="number" min="1" max="10080" {...field('durationMinutes','duration')}/></label>
          <label className="field">同时只读执行<select {...field('parallelism','parallelism')}>
            {[1,2,3,4].map(value=><option key={value} value={value}>{value} 个步骤</option>)}
          </select></label>
        </div>
        <label className="automation-command-choice"><input type="checkbox" checked={draft.decompose} data-testid="goal-decompose"
          onChange={event=>update({decompose:event.target.checked})}/>按必需验收项自动拆分只读规划</label>
        <p className="goal-muted">排队、暂停及休眠计入时长，先到时长或截止时间即停止。规划最多增加 8 次只读调用，写入逐项在隔离草稿中完成。</p>
      </fieldset>}
      <div className="goal-pair">
        <label className="field">截止时间（本地时间）<input type="datetime-local" {...field('deadline','deadline')}/></label>
        <label className="field">费用上限（可选）<input type="text" inputMode="decimal" placeholder="最多 8 位小数" {...field('maxCost','max-cost')}/></label>
      </div>
      {draft.extended && (draft.maxCost!=='' || draft.maxRequestCost) && <fieldset className="goal-item">
        <legend>计费授权 · 限本次目标</legend>
        <div className="goal-pair">
          <label className="field">币种代码
            <input type="text" maxLength={3} placeholder="例如 CNY 或 USD" data-testid="goal-currency" value={draft.costCurrency}
              onChange={event=>update({costCurrency:event.target.value.trim().toUpperCase()})}/>
          </label>
          <label className="field">单次费用上限（可选）
            <input type="text" inputMode="decimal" placeholder="留空沿用适配器硬上限" {...field('maxRequestCost','max-request-cost')}/>
          </label>
        </div>
        <p className="goal-muted">执行职位和复核经理只能使用能在扣费前逐笔封顶的适配器和明确模型。月度限额不能代替单次硬上限。留空沿用适配器硬上限，填 0 仅允许零上限。按每次最高金额预留，不能计量、币种不一致或回执缺失时停止。修改后需重新勾选。</p>
        <label className="automation-command-choice"><input type="checkbox" data-testid="goal-metered" checked={draft.allowMetered}
          onChange={event=>update({allowMetered:event.target.checked})}/>我授权本目标使用已配置的计费模型，总上限 {draft.maxCost} {draft.costCurrency}
          {draft.maxRequestCost!=='' && '，单次上限 '+draft.maxRequestCost+' '+draft.costCurrency}，仍遵守模型组付费限制</label>
      </fieldset>}
      <div className="goal-limits">
        <label className="field">最多轮次<input type="number" min="1" max={draft.extended?20:3} {...field('maxRounds','max-rounds')}/></label>
        <label className="field">每项最多返工<input type="number" min="0" max={draft.extended?5:1} {...field('maxReworks','max-reworks')}/></label>
        <label className="field">动作总上限<input type="number" min="1" max={draft.extended?400:40} {...field('maxActions','max-actions')}/></label>
      </div>
      <p className="goal-muted">派发、重试、补证、返工、测试和只读复核共用动作预算。设置费用上限后，无法计量费用时不启动。</p>
      <div><strong>目标验收</strong><p className="goal-muted">至少设置一条必需项。原流程验收和项目团队必跑测试始终保留。</p></div>
      {draft.items.map((item,index)=><GoalItem key={item.id} item={item} index={index}
        onChange={patch=>update({items:draft.items.map(entry=>entry===item?{...entry,...patch}:entry)})}
        onRemove={()=>update({items:draft.items.filter(entry=>entry!==item)})}/>)}
      <button type="button" className="subtle small-button" data-testid="goal-add" disabled={draft.items.length>=20 || busy}
        onClick={()=>update({items:[...draft.items,newItem()]})}><Icon name="plus" size={13}/>添加验收项</button>
      {draft.extended && writes && <>
        <label className="automation-command-choice"><input type="checkbox" checked={draft.benchmark} data-testid="goal-benchmark"
          onChange={event=>update({benchmark:event.target.checked,scriptId:requiredTests[0] || ''})}/>比较修改前后的测试进程耗时</label>
        {draft.benchmark && <fieldset className="goal-item">
          <legend>性能验收</legend>
          <label className="field">必需测试<select {...field('scriptId','metric-script')}>
            <option value="">选择下方可复测的脚本</option>{requiredTests.map(id=><option key={id}>{id}</option>)}
          </select></label>
          <div className="goal-pair">
            <label className="field">每组样本数<select {...field('samples','samples')}>{[3,5,7,9].map(n=><option key={n}>{n}</option>)}</select></label>
            <label className="field">中位数至少改善（%）<input type="number" min="0" max="99.99" step="any" {...field('minImprovementPercent','improvement')}/></label>
          </div>
          <p className="goal-muted">基线与每轮复测先预热 1 次，再采样 {draft.samples} 次。每次消耗 1 个动作。测量包含进程启动，业务耗时需另行验证。</p>
        </fieldset>}
      </>}
    </div>}
  </section>;
}

export function GoalSummary({goal,testId}) {
  return <div className="goal-summary" data-testid={testId}>
    <strong>持续目标 · 截止 {new Date(goal.deadline).toLocaleString('zh-CN',{hour12:false})}</strong>
    <div>最多 {goal.maxRounds} 轮 · 每项最多返工 {goal.maxReworks} 次 · 共 {goal.maxActions} 次动作{goal.maxCost!=null && ' · 费用上限 '+displayAmount(goal.maxCost)+' '+(goal.costCurrency || '')}</div>
    {goal.maxRequestCost!=null && <div>单次费用上限 {displayAmount(goal.maxRequestCost)} {goal.costCurrency}</div>}
    {goal.billing?.participants?.map(role=><div key={role.roleId}>{role.name} · {role.choices.map(
      ([provider,model,effort,price])=>provider+' / '+model+(effort?' / '+effort:'')+' 每次最多 '+displayAmount(price)+' '+goal.costCurrency).join('，')}</div>)}
    {goal.billing?.expiresAt && <div>本次计费确认有效至 {new Date(goal.billing.expiresAt).toLocaleTimeString('zh-CN',{hour12:false})}，只能用于一次启动或创建一条规则。</div>}
    {goal.version===2 && <div>最长 {goal.durationMinutes} 分钟 · 最多并行 {goal.parallelism} 个只读步骤{goal.decompose?' · 按验收项拆分规划':''}</div>}
    {goal.performance && <div>性能验收 · {goal.performance.scriptId} 预热 1 次，每组 {goal.performance.samples} 次，中位数至少改善 {goal.performance.minImprovementPercent}%</div>}
    <div>{goal.allowedPaths.length?'可修改文件 · '+goal.allowedPaths.join('、'):'只读流程，不修改文件'}</div>
    {goal.prohibited.length>0 && <div>额外禁止 · {goal.prohibited.join('、')}</div>}
    <ul>{goal.acceptance.items.map(item=><li key={item.id}>
      {item.required?'必需':'选填'} · {item.text}
      {item.kind==='test' && ' · '+item.scriptId}
      {item.kind==='file' && ' · '+item.path+(item.freshness==='changed'?'（必须变化）':'')+(item.contains?' · 包含「'+item.contains+'」':'')}
      {item.kind==='reply' && ' · 包含「'+item.replyContains+'」'}
      {item.kind==='manual' && ' · 人工核对'}
    </li>)}</ul>
  </div>;
}
