'use strict';

// Sample only on failure. Keep the original assertion and never log pairing data.
async function diagnoseSession(step, action, detail) {
  try {
    return await action();
  } catch (error) {
    let state='unknown', message='';
    try { state=require('electron').powerMonitor.getSystemIdleState(1); } catch {}
    if(detail) {
      try { message=await detail() || '界面未提供错误提示'; }
      catch { message='无法读取错误提示'; }
    }
    throw new Error(`${step} [idleState=${state}] ${message} ${error.message}`,{cause:error});
  }
}

module.exports={diagnoseSession};
