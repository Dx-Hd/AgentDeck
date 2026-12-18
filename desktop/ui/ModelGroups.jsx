import React,{useId,useState} from 'react';
import {Icon,useProviderName} from './components.jsx';
import {EffortField,ModelField,useVisibleCatalogs} from './ModelChoices.jsx';
import {strategyNames,strategyOptions,minimumSamples} from '../core/model-strategy.cjs';

const emptyGroup={enabled:false,allowCrossProvider:false,allowPaid:false,maxRetries:1,candidates:[]};
const candidateLimit=4;

export function modelGroupError(group) {
  if(!group) return '';
  try {strategyOptions(group);} catch(error) {return error.message;}
  if(group.enabled && !group.candidates.length) return '启用模型组至少需要 1 个候选模型。';
  if(group.candidates.length>candidateLimit) return '每个职位最多可设置 4 个候选模型。';
  const seen=new Set();
  for(const [index,choice] of group.candidates.entries()) {
    if(!choice.provider || !choice.model) return '请为候选 '+(index+1)+' 选择明确的模型，或移除该行。';
    const key=JSON.stringify([choice.provider,choice.model]);
    if(seen.has(key)) return '候选 '+(index+1)+' 与前面的配置重复，请修改或移除。';
    seen.add(key);
  }
  return '';
}

function CandidateList({roleId,provider,group,tools,catalogs,change,busy}) {
  const providerName=useProviderName();
  const {candidates}=group;
  useVisibleCatalogs(catalogs,candidates.map(choice=>choice.provider));

  function update(index,patch) {
    change({candidates:candidates.map((choice,position)=>position===index?{...choice,...patch}:choice)});
  }

  function move(index,offset) {
    const ordered=[...candidates];
    const [choice]=ordered.splice(index,1);
    ordered.splice(index+offset,0,choice);
    change({candidates:ordered});
  }

  return <>
    {candidates.map((choice,index)=>{
      const testId=field=>'model-group-'+field+'-'+roleId+'-'+index;
      const entry=catalogs.entries[choice.provider];
      const tool=tools.find(item=>item.id===choice.provider);
      const label='候选 '+(index+1);
      return <div className="model-group-row" key={index} role="group" aria-label={label}>
        <div className="model-group-order">
          <strong>{label}</strong>
          <button type="button" disabled={busy || !index} data-testid={testId('up')} aria-label={'上移'+label}
            onClick={()=>move(index,-1)}>上移</button>
          <button type="button" disabled={busy || index===candidates.length-1} data-testid={testId('down')} aria-label={'下移'+label}
            onClick={()=>move(index,1)}>下移</button>
          <button type="button" disabled={busy} data-testid={testId('remove')} aria-label={'移除'+label}
            onClick={()=>change({candidates:candidates.filter((item,position)=>position!==index)})}>移除</button>
        </div>
        <div className="team-role-model">
          <label className="field">执行工具
            <select value={choice.provider} disabled={busy} data-testid={testId('provider')}
              onChange={event=>update(index,{provider:event.target.value,model:'',effort:''})}>
              {!tool && <option value={choice.provider} disabled>{providerName(choice.provider)} · 不可用</option>}
              {tools.map(option=><option key={option.id} value={option.id} disabled={option.available===false}>
                {providerName(option.id)}{option.available===false?' · 未连接':option.external?' · 外部工具':''}
              </option>)}
            </select>
          </label>
          <ModelField entry={entry} current={choice.model} requireExplicit testId={testId('model')}
            onRetry={()=>catalogs.load(choice.provider,true)} onChange={model=>update(index,{model,effort:''})}/>
          {choice.model && <EffortField entry={entry} model={choice.model} value={choice.effort} testId={testId('effort')}
            onChange={effort=>update(index,{effort})}/>}
        </div>
        {choice.provider!==provider && !group.allowCrossProvider && <div className="model-group-warning">与职位模型来源不同，需授权才能自动切换。</div>}
        {tool?.external && !group.allowPaid && <div className="model-group-warning">未授权使用付费或费用不明的外部工具。</div>}
      </div>;
    })}
    <button type="button" className="subtle small-button model-group-add" data-testid={'model-group-add-'+roleId}
      disabled={busy || candidates.length>=candidateLimit}
      onClick={()=>change({candidates:[...candidates,{provider,model:'',effort:''}]})}>
      <Icon name="plus" size={13}/>添加候选（{candidates.length}/{candidateLimit}）
    </button>
  </>;
}

export default function ModelGroupEditor({role,provider,group=emptyGroup,tools,catalogs,onChange,busy}) {
  const [expanded,setExpanded]=useState(group.enabled);
  const panelId=useId();
  const testId=field=>'model-group-'+field+'-'+role.id;
  const change=patch=>onChange({...group,...patch});
  const error=modelGroupError(group);
  const strategy=group.strategy || 'fixed';
  const automatic=group.autoFailover!==false;
  function reserve(value) {
    const next={...group};
    if(value==='') delete next.codexReservePercent;
    else next.codexReservePercent=Number(value);
    onChange(next);
  }
  return <div className="model-group">
    <div className="model-group-head">
      <label><input type="checkbox" checked={group.enabled} disabled={busy} data-testid={testId('enabled')}
        onChange={event=>{
          if(event.target.checked) setExpanded(true);
          change({enabled:event.target.checked});
        }}/>启用模型组</label>
      <span>{group.candidates.length?strategyNames[strategy]+' · '+group.candidates.length+' 个候选 · '+
        (automatic?'最多重试 '+group.maxRetries+' 次':'不自动重试'):'未设置候选'}</span>
      <button type="button" aria-controls={panelId} aria-expanded={expanded} disabled={busy} data-testid={testId('edit')}
        onClick={()=>setExpanded(!expanded)}>{expanded?'收起':'配置候选'}<Icon name={expanded?'down':'chevron'} size={13}/></button>
    </div>
    {expanded && <div className="model-group-fields" id={panelId}>
      <div className="model-strategy-fields">
        <label className="field">调度策略
          <select value={strategy} data-testid={testId('strategy')} disabled={busy}
            onChange={event=>change({strategy:event.target.value})}>
            {Object.entries(strategyNames).map(([key,label])=><option value={key} key={key}>{label}</option>)}
          </select>
        </label>
        <label className="field">Codex 最低保留（%）
          <input type="number" min="0" max="100" step="any" value={group.codexReservePercent ?? ''}
            placeholder="沿用已有保留线" data-testid={testId('reserve')} disabled={busy} onChange={event=>reserve(event.target.value)}/>
        </label>
      </div>
      <div className="model-group-guide">{strategy==='fixed'
        ?'本轮指定 → 项目职位模型 → 有序候选 → 全局默认。重复配置只尝试一次。'
        :'优先使用本轮指定。其余模型先核对权限与额度，再按本项目同职位、同任务类型的历史记录比较。至少两个候选各有 '+minimumSamples+' 轮可比记录，样本不足时沿用顺序。'}</div>
      {strategy==='balanced' && <div className="model-group-guide">均衡模式比较首验通过率、耗时和同币种费用。至少有两项指标可比才排序。</div>}
      <CandidateList roleId={role.id} provider={provider} group={group} tools={tools} catalogs={catalogs} change={change} busy={busy}/>
      <div className="model-group-policy">
        <div>
          <label><input type="checkbox" checked={automatic} disabled={busy} data-testid={testId('failover')}
            onChange={event=>change({autoFailover:event.target.checked})}/>自动容灾</label>
          <label><input type="checkbox" checked={group.independentReview===true} disabled={busy} data-testid={testId('independent')}
            onChange={event=>change({independentReview:event.target.checked})}/>独立审查</label>
          <label><input type="checkbox" checked={group.allowCrossProvider} disabled={busy} data-testid={testId('cross')}
            onChange={event=>change({allowCrossProvider:event.target.checked})}/>允许自动跨来源切换</label>
          <label><input type="checkbox" checked={group.allowPaid} disabled={busy} data-testid={testId('paid')}
            onChange={event=>change({allowPaid:event.target.checked})}/>允许使用付费或费用不明的外部工具</label>
        </div>
        <label className="field">最多重试
          <select value={group.maxRetries} disabled={busy || !automatic} data-testid={testId('retries')}
            onChange={event=>change({maxRetries:Number(event.target.value)})}>
            {[1,2,3].map(count=><option key={count} value={count}>{count} 次</option>)}
          </select>
        </label>
      </div>
      {group.independentReview && <div className="model-group-guide">复核时新建只读会话，排除上游交付使用的模型。无法确认独立性时暂停审查。</div>}
      {group.codexReservePercent!=null && <div className="model-group-guide">派发前须确认 Codex 剩余额度高于本组、项目和自动化中最严格的保留线。</div>}
      <div className="model-group-guide">{group.enabled
        ?automatic?'已派发的写入、权限拒绝、测试失败或收到部分答复时不会自动换模型。自动化和持续目标还受各自预算约束。'
          :'关闭自动容灾后，首选不可用时会停下。模型调用失败时不会自动重试或改派。'
        :'关闭后保留配置，恢复原有模型选择和回退规则。'}</div>
    </div>}
    {error && <div className="inline-error" data-testid={testId('error')} role="alert">{error}</div>}
  </div>;
}
