// An in-flight model handoff can replace a step's attempt without changing
// its ID. Never silently choose another step or even a newer attempt.
export function supplementRecipients(run,{canSteer,canQueue}) {
  if(!run || run.goal) return [];
  const recipients=[{key:'steps',label:'本轮后续步骤',hint:'仅随后启动的步骤会收到，不打断当前步骤。'}];
  if(canSteer) for(const step of run.steerSteps || []) {
    const attempt=step.attempt || 1;
    const index=run.steps?.findIndex(item=>item.id===step.id) ?? -1;
    const which=index>=0 && run.steerSteps.length>1?'第 '+(index+1)+' 步':'当前';
    recipients.push({key:'steer:'+step.id+':'+attempt,stepId:step.id,attempt,label:which+' · '+step.roleName,
      hint:'即时发给'+step.roleName+'的第 '+attempt+' 次执行，等待工具确认。'});
  }
  if(canQueue) recipients.push({key:'next',label:'下一轮',hint:'本轮成功完成后合并发送，重新判断权限。'});
  return recipients;
}

export function resolveRecipient(run,recipients,selection) {
  if(selection && selection.runId!==run?.id) return null;
  return recipients.find(item=>item.key===(selection?.key || 'steps')) || null;
}
