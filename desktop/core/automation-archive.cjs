'use strict';

const {deliveryGrant}=require('./project-directory.cjs');
const {automationDeliveryPlan,saveAutomationDeliveryRecord}=require('./delivery-record.cjs');

// Jobs are keyed by the original run object. Keep the job registered until
// both the file write and the matching receipt save have settled.
function archiveAutomationDeliveries(engine,thread,errorText) {
  if(engine.closing) return;
  for(const run of thread.runs) {
    if(engine.deliveryRecordJobs.has(run)) continue;
    const plan=automationDeliveryPlan(thread,run);
    if(!plan) continue;
    void engine.writeAutomationDelivery(thread,run,plan).catch(error=>{
      console.error('交付记录回执保存失败：',errorText(error));
    });
  }
}

function writeAutomationDelivery(engine,thread,run,plan) {
  const previous=run.deliveryRecord,body=run.deliveryRecordBody,oldProof=run.deliveryRecordProof;
  const retry=previous?.state==='failed';
  const grant=retry?deliveryGrant(plan.directory):run.source.deliveryGrant ?? null;
  const job=saveAutomationDeliveryRecord(thread,plan,{retry,body,grant,relayLock:engine.store.relayLock}).then(({body:failedBody,proof,...receipt})=>{
    if(!retry) run.deliveryRecord=receipt;
    else if(receipt.state==='saved') run.deliveryRecord={...receipt,originalError:previous.error};
    else run.deliveryRecord={...previous,retryError:receipt.error};
    if(receipt.state==='saved') run.deliveryRecordProof=proof;
    if(failedBody===undefined) delete run.deliveryRecordBody;
    else run.deliveryRecordBody=failedBody;
    try {engine.persistThread(thread,undefined,{archive:!retry});}
    catch(error) {
      if(previous) run.deliveryRecord=previous;
      else delete run.deliveryRecord;
      if(oldProof===undefined) delete run.deliveryRecordProof;
      else run.deliveryRecordProof=oldProof;
      if(body===undefined) delete run.deliveryRecordBody;
      else run.deliveryRecordBody=body;
      throw error;
    }
    return run.deliveryRecord;
  }).finally(()=>engine.deliveryRecordJobs.delete(run));
  engine.deliveryRecordJobs.set(run,job);
  return job;
}

function retryAutomationDeliveryRecord(engine,ref={}) {
  if(engine.closing) throw new Error('应用正在关闭。');
  const {thread,run}=engine.resolve(ref);
  if(run.deliveryRecord?.state==='saved') return run.deliveryRecord;
  const plan=automationDeliveryPlan(thread,run,{retry:true});
  if(!plan) throw new Error('这一轮没有可重新保存的失败交付记录。');
  return engine.deliveryRecordJobs.get(run) || engine.writeAutomationDelivery(thread,run,plan);
}

async function recoverAutomationDeliveryRecords(engine) {
  for(const thread of engine.store.threads.loaded?.() || engine.store.threads.values()) engine.archiveAutomationDeliveries(thread);
  await Promise.allSettled(engine.deliveryRecordJobs.values());
}

module.exports={archiveAutomationDeliveries,writeAutomationDelivery,retryAutomationDeliveryRecord,recoverAutomationDeliveryRecords};
