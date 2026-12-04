'use strict';

const replyTimeoutReason='原审查等待答复超时，未收到正文。';
const attemptDisplayError=attempt=>attempt?.failure?.recoverableKind==='reply-timeout'?replyTimeoutReason:attempt?.error;

function summaryRecoveryState(record,state) {
  const known=['running','completed','failed','cancelled','interrupted'];
  const activeHost=state==='running' || state==='queued';
  return record?.state==='running'
    ?(activeHost?'running':['failed','cancelled','interrupted'].includes(state)?state:'unknown')
    :known.includes(record?.state)?record.state:'unknown';
}

function summaryRecoveryVisibleErrors(record,state,error) {
  if(!record || typeof record!=='object' || Array.isArray(record)) return {};
  const norm=value=>typeof value==='string'?value.trim():'';
  const hostError=norm(error),originalError=norm(record.error),recoveryError=norm(record.recoveryError);
  const result={};
  if(originalError && originalError!==hostError) result.error=record.error;
  if(summaryRecoveryState(record,state)!=='completed' && recoveryError && recoveryError!==hostError && recoveryError!==originalError) {
    result.recoveryError=record.recoveryError;
  }
  return result;
}

module.exports={replyTimeoutReason,attemptDisplayError,summaryRecoveryState,summaryRecoveryVisibleErrors};
