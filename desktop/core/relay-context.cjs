'use strict';

const {sensitiveValue}=require('./relay-files-git.cjs');
const {hash}=require('./relay-envelope.cjs');
const {restrictedGoal,relayText}=require('./experience-context.cjs');

const terminal=['completed','failed','interrupted','cancelled'];
const field=/(?:^|[^a-z0-9_-])(?:cookie|set-cookie|authorization|(?:access|refresh|id)[_-]?token|password|passwd|secret|api[_-]?key|密钥|密码)(?:\\?["'])?\s*[:=：]/i;
const secret=/-----BEGIN .*KEY-----|https?:\/\/\S+\?[^ ]*(?:key|signature|token|auth)=/i;
const privateText=value=>secret.test(value) || field.test(value) || sensitiveValue.test(value);
const location=/(?:[a-z]:[\\/]|\\\\|\/(?:home|Users|var|root|mnt)\/)[^\s，。；]*/gi;
const identifier=value=>typeof value==='string' && /^[\w-]{1,80}$/.test(value);
const plain=(value,limit)=>typeof value==='string' && value.length<=limit && !privateText(value);
const keys=(obj,list)=>obj && typeof obj==='object' && !Array.isArray(obj) &&
  Object.keys(obj).length===list.length && list.every(key=>Object.hasOwn(obj,key));
const invalid=()=>new Error('交接上下文无效或包含敏感信息。');
const status=value=>['passed','failed'].includes(value)?value:'unverified';

function excerpt(source,limit,filter) {
  const value=String(source || '');
  if(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(value) ||
     value.split(/\r?\n/).some(line=>field.test(line) && /[:=：]\s*["'{[]?\s*$/.test(line)))
    return '【已移除敏感内容】';
  const safe=value.split(/\r?\n/).map(line=>privateText(line)?'【已移除敏感内容】':line).join('\n');
  const cleaned=(filter?filter(safe):safe).replace(location,'【本机路径】');
  return cleaned.length>limit?cleaned.slice(0,limit-5).toWellFormed()+'…（节选）':cleaned;
}

function isOrdinary(run) {
  return Boolean(run?.steps?.length && !run.workflow && !run.parallel && !run.goal && !run.proposalId &&
    !run.namedDraft && (!run.source || run.source.kind==='followup'));
}

function readiness(run) {
  if(!isOrdinary(run) || !terminal.includes(run.state) || run.relayPause?.state==='stopping') return {ready:false};
  if(run.steps.some(step=>step.unverifiedFileChanges?.some(item=>item.recoveryPending)))
    return {ready:false,blockedReason:'文件恢复记录待核实，暂不能移交。请回到原任务，展开「Antigravity 文件变更待验证」，核对恢复位置与工作区文件。请保留恢复目录。'};
  if(run.deliveryCheckPending && run.state==='completed')
    return {ready:false,blockedReason:'交付验收尚未完成，暂不能移交。请回到原任务核对验收结果。'};
  return {ready:true};
}

const eligible=run=>readiness(run).ready;

function evidence(run) {
  const proof=!run.deliveryCheckPending && run.deliveryChecks?.at(-1);
  const checks=(run.acceptance?.items || []).slice(0,20).map(item=>{
    const entry=proof?.items?.find(result=>result.id===item.id);
    return {text:excerpt(item.text,240),state:status(entry?.state),required:item.required,kind:item.kind,
      receipt:identifier(entry?.verificationId)?entry.verificationId:'',
      sha256:/^[0-9a-f]{64}$/.test(entry?.sha256)?entry.sha256:'',
      detail:excerpt(entry?.detail,180)};
  });
  if(!checks.length && run.acceptance) {
    const req=run.acceptance;
    const text=[req.path && '文件 '+req.path,req.contains && '文件须含 '+req.contains,
      req.freshness==='changed' && '须改动',req.replyContains && '答复须含 '+req.replyContains].filter(Boolean).join(' · ');
    if(text) checks.push({text:excerpt(text,240),state:status(proof?.state),kind:'legacy',required:true,
      receipt:'',sha256:/^[0-9a-f]{64}$/.test(proof?.sha256)?proof.sha256:'',detail:excerpt(proof?.detail,180)});
  }
  return checks;
}

// No provider credentials, CLI sessions, absolute workspace paths, raw logs or execution options.
function contextOf(thread,run,experience) {
  const worker=run.steps.findLast(step=>step.access==='write') || run.steps.at(-1);
  const last=run.steps.findLast(step=>step.output);
  const filter=(step,field)=>text=>relayText(experience,thread,run,step,text,field);
  const reply=last?excerpt(last.output,4000,filter(last,'output')):'';
  const notes=(run.supplements || []).filter(item=>!item.withdrawnAt);
  const records=(run.verifications || []).filter(record=>identifier(record.id));
  const progress={
    paused:run.relayPause?.state==='paused',stepCount:run.steps.length,
    steps:run.steps.slice(-8).map(step=>({roleId:step.roleId,state:step.state,
      attempt:step.attempt || 1,goal:restrictedGoal(experience,thread,run,step)?'【已省略涉及来源经验的分工】':excerpt(step.goal,240),
      detail:excerpt(step.error || step.detail,180,step.error?filter(step,'error'):undefined)})),
    noteCount:notes.length,notes:notes.slice(-8).map(note=>({queued:note.mode==='next',text:excerpt(note.text,400)})),
    receiptCount:records.length,receipts:records.slice(-8).map(record=>({
      id:record.id,state:status(record.state),kind:record.kind==='test'?'test':record.kind==='browser'?'browser':'other',
      exitCode:record.workbenchTest && Number.isSafeInteger(record.exitCode)?record.exitCode:null,
      checkedAt:Number.isSafeInteger(record.finishedAt)?record.finishedAt:null})),
    evidenceKey:hash(JSON.stringify([run.id,run.deliveryChecks?.at(-1)?.revision || null,records.map(row=>[row.id,row.state,row.finishedAt])])),
  };
  return {threadId:thread.id,runId:run.id,state:run.state,prompt:excerpt(run.prompt,8000),reply,
    roleId:worker.roleId,access:worker.access==='write' && !run.reviewOnly?'write':'read',checks:evidence(run),progress};
}

function checkTask(task) {
  const fields=['threadId','runId','roleId','state','access','prompt','reply','note','checks'];
  const legacy=keys(task,fields);
  if(!legacy && !keys(task,[...fields,'progress']) || !terminal.includes(task.state) || !['read','write'].includes(task.access) ||
      ![task.threadId,task.runId,task.roleId].every(identifier) || !plain(task.prompt,8000) || !plain(task.reply,4000) ||
      !plain(task.note,1800) || !Array.isArray(task.checks) || task.checks.length>20) throw invalid();
  for(const item of task.checks) {
    if(!plain(item?.text,240) || item.state!==status(item.state)) throw invalid();
    if(legacy && keys(item,['text','state'])) continue;
    if(legacy || !keys(item,['text','state','kind','required','detail','receipt','sha256']) ||
       !['legacy','file','reply','test','browser','manual'].includes(item.kind) ||
       typeof item.required!=='boolean' || !plain(item.detail,180) ||
       item.receipt!=='' && !identifier(item.receipt) || item.sha256!=='' && (typeof item.sha256!=='string' || !/^[0-9a-f]{64}$/.test(item.sha256)))
      throw invalid();
  }
  if(legacy) return;
  checkProgress(task.progress);
}

function checkProgress(p) {
  const list=(entries,count,valid)=>Number.isSafeInteger(count) && count>=0 && Array.isArray(entries) &&
    entries.length===Math.min(count,8) && entries.every(valid);
  if(!keys(p,['paused','stepCount','steps','noteCount','notes','receiptCount','receipts','evidenceKey']) ||
     typeof p.paused!=='boolean' || typeof p.evidenceKey!=='string' || !/^[0-9a-f]{64}$/.test(p.evidenceKey) ||
     !list(p.steps,p.stepCount,s=>keys(s,['roleId','state','attempt','goal','detail']) && identifier(s.roleId) &&
       [...terminal,'queued','skipped'].includes(s.state) && Number.isSafeInteger(s.attempt) && s.attempt>0 &&
       plain(s.goal,240) && plain(s.detail,180)) ||
     !list(p.notes,p.noteCount,n=>keys(n,['queued','text']) && typeof n.queued==='boolean' && plain(n.text,400)) ||
     !list(p.receipts,p.receiptCount,r=>keys(r,['id','state','kind','exitCode','checkedAt']) && identifier(r.id) &&
       r.state===status(r.state) && ['test','browser','other'].includes(r.kind) &&
       (r.checkedAt===null || Number.isSafeInteger(r.checkedAt)) && (r.exitCode===null || Number.isSafeInteger(r.exitCode)))) throw invalid();
}

function checkResult(result) {
  if(result==null) return;
  const fields=['threadId','runId','state','reply'];
  if(!terminal.includes(result.state) || !identifier(result.threadId) ||
      !identifier(result.runId) || !plain(result.reply,4000)) throw invalid();
  if(keys(result,fields)) return;
  if(!keys(result,[...fields,'progress'])) throw invalid();
  checkProgress(result.progress);
}

module.exports={excerpt,contextOf,eligible,readiness,isOrdinary,checkTask,checkResult};
