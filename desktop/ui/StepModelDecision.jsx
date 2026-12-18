import React from 'react';
import {useProviderName} from './components.jsx';
import {strategyNames} from '../core/model-strategy.cjs';
import {displayAmount} from './goal-money.mjs';

const source={round:'本轮选择',project:'项目职位',candidate:'有序候选',global:'全局默认'};

function describe(providerName,choice) {
  return choice?providerName(choice.provider)+' · '+(choice.model || '工具默认')+(choice.effort?' · '+choice.effort:''):'无可用候选';
}

export function Recommendation({decision,preview=false}) {
  const providerName=useProviderName();
  const {recommendation,reason,taskType,strategy,independentReview,autoFailover}=decision;
  if(!strategy && !recommendation && !reason) return null;
  return <div className="model-recommendation">
    <p>{[strategyNames[strategy],taskType,independentReview?'独立审查':'',autoFailover===false?'自动容灾已关闭':''].filter(Boolean).join(' · ')}</p>
    {recommendation?.selected && <strong>推荐 {describe(providerName,recommendation.selected)}</strong>}
    {recommendation?.reason && <p>{recommendation.reason}</p>}
    {reason && <p>{preview?'预计选择':'实际选择'} · {reason}</p>}
    {decision.blocked && <p className="inline-error">{decision.blocked}</p>}
    {recommendation?.rows?.length>0 && <details>
      <summary>候选的历史依据</summary>
      <p>只统计能归到该模型的首验结果。耗时和费用取实际执行步骤的回执。</p>
      <ul>{recommendation.rows.map(row=><li key={JSON.stringify([row.provider,row.model])}>
        <strong>{describe(providerName,row)}</strong>
        <div>{row.samples} 轮 · 首验 {row.known?row.passed+' / '+row.known+' 通过':'缺少结论'} · 未验证 {row.unverified} 轮</div>
        <div>{row.medianMs==null?'缺少耗时回执':'耗时中位数 '+row.medianMs+' 毫秒（'+row.durationSamples+' 轮）'} · {
          row.mixedCurrencies?'币种不一致':row.medianCost==null?'缺少费用回执':'费用中位数 '+displayAmount(row.medianCost)+' '+row.currency+'（'+row.costSamples+' 轮）'}</div>
        {row.remainingPercent!=null && <div>检查时剩余额度 {row.remainingPercent}%</div>}
      </li>)}</ul>
    </details>}
  </div>;
}

export default function ModelDecision({step}) {
  const providerName=useProviderName();
  const decisions=[...(step.attemptHistory || []),step].filter(item=>item.modelDecision);
  if(!decisions.length) return null;
  const current=decisions.at(-1).modelDecision;
  return <details className="text-fold model-decision" data-testid={'model-decision-'+step.id}>
    <summary>{step.roleName} · {describe(providerName,current.selected)} · 剩余自动重试 {current.remaining} 次</summary>
    {decisions.map(item=>{
      const {selected,skipped,remaining,dispatchedAt,submittedAt,evidenceRefs}=item.modelDecision;
      const dispatchState=submittedAt?'已派发':dispatchedAt?'已调用工具，未确认发送':'未派发';
      return <div key={item.attempt}>
        <strong>第 {item.attempt || 1} 次 · {selected?source[selected.origin]+' · ':''}{describe(providerName,selected)}</strong>
        <span> · {dispatchState} · 当时剩余 {remaining} 次</span>
        {item.confirmedModel && <p>工具回报 {item.confirmedModel}</p>}
        <Recommendation decision={item.modelDecision}/>
        {!!skipped?.length && <ul>{skipped.map((entry,index)=><li key={index}>跳过 {describe(providerName,entry)} · {entry.detail}</li>)}</ul>}
        {!!evidenceRefs?.length && <p>接续参考 · {evidenceRefs.map(ref=>ref.id).join('、')}</p>}
      </div>;
    })}
  </details>;
}
