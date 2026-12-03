'use strict';

function latestReview(parallel) {
  if(parallel.state==='applied' && parallel.applied && !parallel.applied.undo) {
    const projectCheck=parallel.checks?.findLast(item=>item.phase==='project' && item.reviewKey===parallel.applied.reviewKey);
    if(projectCheck?.state==='failed' || projectCheck?.state==='interrupted') {
      return {kind:'parallel',status:'review',detail:'需要复核原项目验证',recordId:projectCheck.id,at:projectCheck.finishedAt};
    }
  }
  if(!['ready','conflicts','validated'].includes(parallel.state)) return null;
  const review=parallel.review;
  if(parallel.pendingManual || parallel.state==='conflicts' || review?.conflicts?.length) {
    return {kind:'parallel',status:'review',detail:'处理文件冲突'};
  }
  if(!review?.reviewKey || !review.files?.length) return null;
  const check=parallel.checks?.findLast(item=>item.phase==='combined' && item.reviewKey===review.reviewKey);
  if(parallel.state==='validated' && check?.state==='passed') {
    return {kind:'parallel',status:'adopt',detail:'合并验证已通过',at:check.finishedAt};
  }
  return {kind:'parallel',status:'review',detail:check?.state==='failed'?'合并验证未通过':'需要验证合并结果',recordId:check?.id,at:check?.finishedAt};
}

function unresolvedVerification(history=[]) {
  const checked=new Set();
  for(let index=history.length-1;index>=0;index--) {
    const item=history[index];
    if(!item) continue;
    const key=item.kind==='browser'?JSON.stringify([item.kind,item.url,item.steps]):JSON.stringify([item.kind,item.scriptId,Boolean(item.required)]);
    if(checked.has(key)) continue;
    checked.add(key);
    if(item.state==='failed' || item.state==='interrupted') return item;
  }
  return null;
}

function runEntry(run,edit,isLatest) {
  const verification=run.verifications?.at(-1);
  if(run.state==='queued' || run.state==='running') {
    const step=run.steps?.find(item=>item.state===run.state);
    if(!step && verification?.state==='running') {
      return {kind:'run',status:'running',panel:'verification',detail:'运行项目验证',recordId:verification.id,at:verification.startedAt};
    }
    return {kind:'run',status:run.state,stepId:step?.id,detail:step?.roleName,at:step?.startedAt};
  }

  const parallel=run.parallel;
  const parallelCheck=parallel?.checks?.findLast(check=>check.state==='running');
  if(parallel?.state==='applying' || parallelCheck) {
    return {kind:'parallel',status:'running',detail:parallelCheck?'验证并行改动':'采纳并行改动',recordId:parallelCheck?.id,at:parallelCheck?.startedAt};
  }
  if(edit?.applying) return {kind:'visual',status:'running',detail:'采纳网页试改',at:edit.updatedAt};
  if(verification?.state==='running') {
    return {kind:'run',status:'running',panel:'verification',detail:'运行项目验证',recordId:verification.id,at:verification.startedAt};
  }

  if(run.state==='completed') {
    const configuredReview=parallel && latestReview(parallel);
    if(configuredReview) return configuredReview;
    if(edit?.state==='ready' && edit.files?.length) {
      return edit.reviewStale
        ? {kind:'visual',status:'review',detail:'需要重新核对网页草稿',at:edit.updatedAt}
        : {kind:'visual',status:'adopt',detail:'网页试改已完成',at:edit.updatedAt};
    }
  }

  if(!isLatest) return null;
  const branch=run.state==='failed' && parallel && run.steps?.find(step=>step.failure?.kind==='delivery');
  if(branch) return {kind:'parallel',status:'review',stepId:branch.id,detail:'需要复核职位交付',at:branch.finishedAt};
  const delivery=run.deliveryChecks?.at(-1);
  if(delivery?.state==='failed') {
    return {kind:'run',status:'review',panel:'delivery',detail:'需要复核交付条件',at:delivery.checkedAt};
  }
  if(run.requiredTest && run.steps?.length && run.steps.every(step=>step.state==='completed')) {
    const required=run.verifications?.findLast(item=>item?.required && item.scriptId===run.requiredTest);
    if(required?.state!=='passed') {
      return {kind:'run',status:'review',panel:'verification',detail:'需要复测本轮必跑测试',recordId:required?.id,at:required?.finishedAt};
    }
  }
  if(edit?.state==='failed' && (run.state==='failed' || run.state==='interrupted' || run.state==='completed')) {
    return {kind:'visual',status:'attention',panel:'preview',detail:'处理网页试改',at:edit.updatedAt};
  }
  const reviewStep=run.state==='failed' && run.steps?.findLast(step=>step.kind==='review' && ['fail','unverified'].includes(step.verdict));
  if(reviewStep) return {kind:'run',status:'review',stepId:reviewStep.id,detail:'职位审查待复核',at:reviewStep.finishedAt};

  if(run.state==='failed' || run.state==='interrupted') {
    const step=run.steps?.find(item=>item.state===run.state) || run.steps?.find(item=>['failed','interrupted'].includes(item.state));
    const reason=run.state==='failed'?'执行失败':'执行中断';
    return {kind:parallel && !step?'parallel':'run',status:'attention',stepId:step?.id,
      detail:step?.roleName?step.roleName+' · '+reason:reason,at:step?.finishedAt || run.finishedAt};
  }
  if(parallel?.state==='failed') return {kind:'parallel',status:'attention',detail:'需要检查合并预览',at:run.finishedAt};

  const remaining=unresolvedVerification(run.verifications);
  if(remaining) return {kind:'run',status:'review',panel:'verification',detail:'需要复核项目验证',recordId:remaining.id,at:remaining.finishedAt};
  return null;
}

function titleText(value) {
  return typeof value==='string'?value.slice(0,220).replace(/\s+/g,' ').trim().slice(0,150):'';
}

function getTaskBoard(threads) {
  const rows=[];
  for(const thread of threads) {
    if(!thread?.id || !thread.runs?.length) continue;
    const edits=new Map((thread.visualEdits || []).map(edit=>[edit.runId,edit]));
    const latest=thread.runs.at(-1);
    for(const run of thread.runs) {
      if(!run?.id) continue;
      const edit=run.proposalId && edits.get(run.id);
      const {at,kind,status,stepId,panel,detail,recordId}=runEntry(run,edit?.id===run.proposalId?edit:null,run===latest) || {};
      if(!status) continue;
      rows.push({id:`${thread.id}/${run.id}`,threadId:thread.id,runId:run.id,kind,status,project:thread.project || '',
        title:titleText(run.prompt) || titleText(thread.title) || '任务对话',updatedAt:at || run.finishedAt || run.createdAt || thread.updatedAt || 0,
        ...(kind==='visual'?{proposalId:edit.id}:{}),...(stepId?{stepId}:{}),...(panel?{panel}:{}),...(detail?{detail}:{}),...(recordId?{recordId}:{})});
    }
  }
  return rows.sort((a,b)=>b.updatedAt-a.updatedAt || a.id.localeCompare(b.id));
}

module.exports={getTaskBoard};
