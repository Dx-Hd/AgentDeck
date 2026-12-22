'use strict';

const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const {lstatSync}=require('node:fs');
const path=require('node:path');
const {validReviewFile}=require('./diff-lines.cjs');
const {writeUtf8File}=require('./manifest-intake.cjs');
const {deliveryGrant}=require('./project-directory.cjs');
const {finalDeliveryView,finalChanges,taskTitle,verificationKind,verificationStatus}=require('./final-delivery-view.cjs');
const {isProjectTestScriptId}=require('./project-commands.cjs');
const {acceptanceFor,hasGoalReply}=require('./delivery-answer.cjs');
const {requiredTestError}=require('./project-verification.cjs');
const {formatReviewWindowsCounts,reviewReceiptSummary}=require('./project-test-log.cjs');
const {savedVerificationId}=require('./history-search-content.cjs');
const {formatReviewStageTiming,reviewInterruptionReason,reviewStageTimings}=require('./verification-results.cjs');
const {browserStepActionLabel}=require('./browser-steps.cjs');

const timestamp=value=>Number.isFinite(value) && value>0 && Number.isFinite(new Date(value).getTime())
  ?new Date(value).toISOString():'';
const markdownText=value=>value.replace(/[&<>\\*_#\x60[\]~]/g,
  character=>/[&<>]/.test(character)?{'&':'&amp;','<':'&lt;','>':'&gt;'}[character]:'\\'+character);
const hash=value=>typeof value==='string' && /^[a-f\d]{64}$/i.test(value);

function suggestedFilename(title) {
  let name=Array.from(title.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_')).slice(0,120).join('').replace(/^[. ]+|[. ]+$/g,'');
  if(/^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])\s*(?:\.|$)/i.test(name)) name='_'+name;
  return (name || '交付记录')+'.md';
}

function manualDeliveryFilename(thread,runIndex) {
  const used=new Set();
  let filename;
  for(let index=0;index<=runIndex;index++) {
    filename=suggestedFilename(taskTitle(thread,thread.runs[index]));
    if(used.has(filename)) {
      const stem=filename.slice(0,-3);
      const suffix='-第'+(index+1)+'轮.md';
      filename=stem+suffix;
      for(let number=2;used.has(filename);number++) filename=stem+'-'+number+suffix;
    }
    used.add(filename);
  }
  return filename;
}

function changedFiles(thread,run) {
  const files=Array.isArray(run.taskChanges)
    ?run.taskChanges.filter(entry=>entry && !entry.conflict && entry.before!==entry.after &&
      (entry.before===null || hash(entry.before)) && (entry.after===null || hash(entry.after))).map(entry=>entry.file)
    :finalChanges(run,thread.project).map(([file])=>file);
  return [...new Set(files.filter(validReviewFile))];
}

function codeSpan(value) {
  let length=1;
  for(const match of value.matchAll(/`+/g)) length=Math.max(length,match[0].length+1);
  const delimiter='`'.repeat(length);
  return delimiter+' '+value+' '+delimiter;
}

function reviewStageLines(record) {
  const summary=reviewReceiptSummary(record);
  if(!summary) return [];
  const {node,windowsUi}=summary;
  const nodeStats=node.completeStats
    ?' · 总数 '+node.completeStats.tests+' · 通过 '+node.completeStats.pass+
      ' · 失败 '+node.completeStats.fail+' · 跳过 '+node.completeStats.skipped
    :'';
  const winExit=Number.isInteger(windowsUi.exitCode)?' · 退出码 '+windowsUi.exitCode:'';
  const winCounts=formatReviewWindowsCounts(windowsUi);
  return [
    '  - Node（'+node.label+'） · '+(verificationStatus[node.state] || '未执行')+' · 退出码 '+node.exitCode+nodeStats,
    '  - Windows UI（'+windowsUi.label+'） · '+(verificationStatus[windowsUi.state] || '未执行')+winExit+(winCounts?' · '+winCounts:''),
  ];
}

function checklistLines(checklist) {
  const rows=['- 交付验收 · '+verificationStatus[checklist.state]+
    (timestamp(checklist.checkedAt)?' · '+timestamp(checklist.checkedAt):'')];
  const kinds={file:'文件',reply:'回复',test:'项目测试',browser:'浏览器',manual:'人工确认'};
  for(const {condition,evidence,state} of checklist.items) {
    const {id,text,kind,required}=condition;
    const quote=value=>codeSpan(String(value).replace(/\r/g,'\\r').replace(/\n/g,'\\n'));
    rows.push(`  - ${required===false?'选填':'必需'} · ${kinds[kind]} · ${verificationStatus[state]} · ${quote(id)} · ${quote(text)}`);
    const field=(name,value)=>{
      if(value!=null && value!=='') rows.push(`    - ${name}：${quote(value)}`);
    };
    if(kind==='file') {
      field('文件',condition.path);
      field('包含',condition.contains);
      field('变化要求',condition.freshness);
    } else if(kind==='reply') field('回复包含',condition.replyContains);
    else if(kind==='test') field('脚本',condition.scriptId);
    else if(kind==='browser') {
      field('网址',condition.url);
      for(const [index,step] of condition.steps.entries()) {
        const expected=['assertCount','assertText'].includes(step.action)?' = '+step.value:'';
        field('第 '+(index+1)+' 步',browserStepActionLabel(step.action)+' '+step.selector+expected);
      }
    }
    if(!evidence) continue;
    field('检查时间',timestamp(evidence.checkedAt));
    field('依据',evidence.detail);
    field('回执 ID',evidence.verificationId);
    field('文件 SHA256',evidence.sha256);
    field('回复步骤',evidence.replyStepId);
    field('回复 SHA256',evidence.replySHA256);
    field('变化检查',evidence.freshness);
    field('人工说明',evidence.manualNote);
    field('尝试',evidence.attempt);
    field('工作区',evidence.workspace);
    field('工作区版本',evidence.workspaceVersion);
  }
  return rows;
}

function verificationLines(run,checklist) {
  const rows=[];
  const append=(text,at,id)=>rows.push('- '+text+(at?' · '+at:'')+(id?' · 回执 ID '+codeSpan(id):''));
  for(const record of run.verifications || []) {
    if(!record || !['test','browser'].includes(record.kind) || !['passed','failed','interrupted'].includes(record.state)) continue;
    const exit=Number.isInteger(record.exitCode)?record.exitCode:null;
    const results=Array.isArray(record.results)?record.results:[];
    if(record.state==='passed' && (record.kind==='test' && exit!==null && exit!==0 ||
      record.kind==='browser' && results.some(item=>item?.state!=='passed'))) continue;
    let script='';
    if(record.kind==='test') {
      if(isProjectTestScriptId(record.scriptId)) script='（'+record.scriptId+'）';
      else if(typeof record.command==='string') {
        const legacy=/^npm (?:run )?(\S+)$/.exec(record.command);
        if(legacy && isProjectTestScriptId('npm:'+legacy[1])) script='（'+record.command+'）';
      }
    }
    const outcome=record.kind==='test' && exit!==null?' · 退出码 '+exit:
      record.kind==='browser' && record.state==='passed' && results.length?' · '+results.length+' 项通过':'';
    append(verificationKind(record)+script+' · '+verificationStatus[record.state]+outcome,
      timestamp(record.finishedAt),savedVerificationId(record));
    const interruptionReason=reviewInterruptionReason(record);
    if(interruptionReason) rows.push('  - 中断原因：'+interruptionReason);
    if(record.kind==='browser' && record.state==='failed') {
      const steps=Array.isArray(record.steps)?record.steps:[];
      results.forEach((result,index)=>{
        if(result?.state==='failed') {
          const label=browserStepActionLabel(result.action || steps[index]?.action);
          rows.push('  - 第 '+(index+1)+' 步 · '+label);
        }
      });
    }
    rows.push(...reviewStageLines(record));
    for(const timing of reviewStageTimings(record)) rows.push('  - '+formatReviewStageTiming(timing));
  }
  if(checklist) rows.push(...checklistLines(checklist));
  else if(run.acceptance || run.source?.acceptance) {
    for(const record of run.deliveryChecks || []) {
      if(['passed','failed'].includes(record?.state)) append('交付验收 · '+verificationStatus[record.state],timestamp(record.checkedAt));
    }
  }
  return rows;
}

const plain=(value,fallback)=>{
  const text=typeof value==='string'?value.replace(/\s+/g,' ').trim():'';
  return text?markdownText(Array.from(text).slice(0,80).join('')):fallback;
};

// Only explicit tool-reported confirmation recorded on the step or its attempt history is used;
// initial request values, legacy records without confirmation fields, or current settings never fill gaps.
function actualField(ran,confirmedValue) {
  if(!ran || typeof confirmedValue!=='string') return '未确认';
  const text=plain(confirmedValue,'');
  return text?text+'（工具回报）':'未确认';
}

function attemptLine(role,number,kind,item,request) {
  const ran=Number.isFinite(item.startedAt) || item.state==='completed';
  const state={completed:'已完成',failed:'失败',interrupted:'已中断',cancelled:ran?'已取消':'未启动',
    queued:'未启动',skipped:'已跳过（未启动）',running:'执行中，未见结束回执'}[item.state] || '未确认';
  const requested=request && typeof request==='object'?request:{};
  const provider=plain(item.provider || requested.provider,'未提供');
  const requestedModel=plain(requested.model,'未提供');
  const requestedEffort=plain(requested.effort,'未提供');
  const actualModel=actualField(ran,item.confirmedModel);
  const actualEffort=actualField(ran,item.confirmedEffort);
  return '- '+role+' · 第 '+number+' 次（'+kind+'） · 工具 '+provider+
    ' · 请求模型 '+requestedModel+' · 请求思考程度 '+requestedEffort+
    ' · 实际模型 '+actualModel+' · 实际思考程度 '+actualEffort+' · '+state;
}

const sameRequest=(a,b)=>['provider','model','effort'].every(key=>(a[key] ?? '')===(b[key] ?? ''));

function executionLines(run) {
  const rows=[];
  for(const step of Array.isArray(run.steps)?run.steps:[]) {
    if(!step || typeof step!=='object') continue;
    if(step.localSummary) {
      rows.push('工作台本地汇总 · 未调用经理模型');
      continue;
    }
    const history=(Array.isArray(step.attemptHistory)?step.attemptHistory:[]).filter(entry=>entry && typeof entry==='object');
    const current=step.role && typeof step.role==='object'
      ?{provider:step.role.provider,model:step.role.model,effort:step.role.effort}:undefined;
    if(!step.provider && !step.model && !step.effort && !Number.isFinite(step.startedAt) && !history.length && !current) continue;
    const role=plain(step.roleName || step.role?.name || step.roleId,'未提供职位');
    const attempts=[...history.map((entry,index)=>({number:entry.attempt || index+1,item:entry,
      request:entry.requested && typeof entry.requested==='object'?entry.requested:undefined})),
      {number:step.attempt || history.length+1,item:step,request:current}];
    attempts.forEach(({number,item,request},index)=>{
      let kind='首次';
      if(index>0) {
        const previous=attempts[index-1].request;
        kind=!previous || !request?'后续尝试':sameRequest(previous,request)?'重试':'切换模型';
      }
      rows.push(attemptLine(role,Number.isSafeInteger(number) && number>0?number:index+1,kind,item,request));
    });
  }
  return rows;
}

const replyHeading='## 最终回复原文';
function deliverySource(thread,run) {
  return run && hasGoalReply(run)?require('./project-evidence-view.cjs').evidenceRun(thread,run):run;
}

function buildDeliveryRecord(thread,{runId,stepId,attempt}) {
  const runIndex=thread?.runs.findIndex(item=>item.id===runId);
  const run=deliverySource(thread,thread?.runs[runIndex]);
  const {saveableReply:result,checklist}=run?finalDeliveryView(run):{};
  if(!result?.id || result.id!==stepId || (result.attempt || 1)!==attempt) {
    throw new Error('这轮最终交付已变化或不可保存，请重新打开任务。');
  }

  const title=taskTitle(thread,run);
  const at=timestamp(run.finishedAt) || run.steps.map(step=>timestamp(step.finishedAt)).sort().at(-1);
  const sections=['# '+markdownText(title)];
  if(at) sections.push('完成时间 · '+at);
  const files=changedFiles(thread,run);
  const verified=verificationLines(run,checklist);
  const git=[];
  const {commit,pr}=run.gitDelivery || {};
  if(typeof commit==='string' && /^[a-f\d]{40}(?:[a-f\d]{24})?$/i.test(commit)) {
    git.push('- 提交 '+commit);
    if(Number.isSafeInteger(pr?.number) && pr.number>0) {
      const url=typeof pr.url==='string' && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/i.test(pr.url) &&
        pr.url.endsWith('/'+pr.number)?' · <'+pr.url+'>':'';
      const label=pr.isDraft===true?'草稿 PR':'PR';
      git.push('- '+label+' #'+pr.number+url);
    }
  }
  if(files.length) sections.push('## 改动文件\n\n'+files.map(file=>'- '+codeSpan(file)).join('\n'));
  if(verified.length) sections.push('## 验证结果\n\n'+verified.join('\n'));
  if(run.goal) sections.push(require('./workflow-goal.cjs').goalMarkdown(thread,run));
  if(git.length) sections.push('## Git 交付\n\n'+git.join('\n'));
  const execution=executionLines(run);
  if(execution.length) sections.push('## 职位执行信息\n\n'+execution.join('\n'));
  sections.push(replyHeading);
  return {runIndex,body:sections.join('\n\n')+'\n\n'+result.output};
}

async function saveDeliveryRecord(store,ref,choosePath) {
  if(!ref || typeof ref.threadId!=='string' || typeof ref.runId!=='string' || typeof ref.stepId!=='string' ||
    !Number.isSafeInteger(ref.attempt) || ref.attempt<1) throw new Error('请选择要保存的最终交付。');
  const thread=store.readArchivedThread(ref.threadId);
  const {runIndex,body}=buildDeliveryRecord(thread,ref);
  const defaultPath=manualDeliveryFilename(thread,runIndex);
  return saveMarkdownFile({title:'保存交付记录',defaultPath,body,relayLock:store.relayLock},choosePath);
}

async function saveMarkdownFile({title,defaultPath,body,relayLock},choosePath) {
  const result=await choosePath({title,defaultPath,filters:[{name:'Markdown',extensions:['md']}]});
  if(result.canceled || !result.filePath) return false;
  await writeUtf8File(result.filePath,body,{relayLock});
  return true;
}

function automationDeliveryFilename(thread,run) {
  const round=createHash('sha256').update(JSON.stringify([thread.id,run.id])).digest('hex').slice(0,32);
  const label=Array.from(run.source.name || '交付记录').slice(0,40).join('');
  return suggestedFilename(label).slice(0,-3)+'-'+round+'.md';
}

const isDeliveryDirectory=directory=>typeof directory==='string' && path.isAbsolute(directory) && !directory.includes('\0') &&
  (process.platform!=='win32' || /^[a-z]:[\\/]/i.test(directory));

function automationDeliveryPlan(thread,run,{retry=false}={}) {
  const source=run.source;
  const receipt=run.deliveryRecord;
  if(source?.kind!=='automation' || !source.deliveryDirectory ||
    (retry?receipt?.state!=='failed' || !isDeliveryDirectory(source.deliveryDirectory):Boolean(receipt)) ||
    run.state!=='completed' || !timestamp(run.finishedAt) || run.deliveryCheckPending ||
    !run.steps.every(step=>['completed','skipped'].includes(step.state)) ||
    (!retry && ((acceptanceFor(run) && run.deliveryChecks?.at(-1)?.state!=='passed') || requiredTestError(run)))) return null;
  const filename=automationDeliveryFilename(thread,run);
  if(retry && receipt.filename!==filename) return null;
  const cached=typeof run.deliveryRecordBody==='string';
  if(retry && cached && !hasGoalReply(run)) return {filename,directory:source.deliveryDirectory};
  const reply=finalDeliveryView(deliverySource(thread,run)).saveableReply;
  if(!reply?.id) return null;
  // A prior version could cache a superseded summary on a failed save.
  if(cached && hasGoalReply(run) && !run.deliveryRecordBody.endsWith(replyHeading+'\n\n'+reply.output)) return null;
  return {filename,directory:source.deliveryDirectory,
    ref:{runId:run.id,stepId:reply.id,attempt:reply.attempt || 1}};
}

function automationDeliveryStatus(thread,run) {
  if(!run.deliveryRecord) return {};
  const retry=automationDeliveryPlan(thread,run,{retry:true});
  return {deliveryRecord:run.deliveryRecord,canRetryDelivery:Boolean(retry),...(retry?{retryDirectory:retry.directory}:{})};
}

async function saveAutomationDeliveryRecord(thread,{filename,directory,ref},{retry=false,body,grant,relayLock}={}) {
  try {
    if(!isDeliveryDirectory(directory)) throw new Error('保存目录必须是本机绝对路径。');
    body??=buildDeliveryRecord(thread,ref).body;
    // Check the same resolved destination that the relay lock holds, including
    // first publication and recovery before the original receipt reached SQLite.
    const publish=async file=>{
      if(path.relative(directory,path.dirname(file))) {
        throw new Error('原保存目录已指向其他位置，无法'+(retry?'重新':'')+'保存交付记录。');
      }
      const assertDestination=()=>{
        if(grant!==undefined && (!grant || grant!==deliveryGrant(path.dirname(file))))
          throw new Error('原保存目录已更换或缺少目录记录。请核对原路径后重新保存，后续任务请编辑规则确认保存目录。');
      };
      assertDestination();
      try {
        await writeUtf8File(file,body,{exclusive:true,assertDestination});
      } catch(error) {
        assertDestination();
        if(error.code!=='EEXIST') throw error;
        // The file may already exist if the app stopped after publication and before saving the receipt.
        const stat=await fs.lstat(file);
        if(!stat.isFile() || stat.size!==Buffer.byteLength(body) ||
          !(await fs.readFile(file)).equals(Buffer.from(body,'utf8'))) {
          throw new Error('同名路径已存在，内容与本轮交付不同。');
        }
      }
      assertDestination();
    };
    if(relayLock) await relayLock.output(path.join(directory,filename),publish);
    else await publish(path.join(await fs.realpath(directory),filename));
    return {state:'saved',filename,...(grant?{proof:publicationProof(body,grant)}:{})};
  } catch(error) {
    const reason=['ENOENT','ENOTDIR'].includes(error.code)?'保存目录不存在或不可用。':String(error.message || error).slice(0,1000);
    return {state:'failed',filename,error:reason,body};
  }
}

function publicationProof(body,grant) {
  return {grant,size:Buffer.byteLength(body),digest:createHash('sha256').update(body).digest('hex')};
}

const changedRecord=()=>new Error('无法确认交付记录与本轮保存的原文一致。请打开原任务查看。');
function expectedPublication(thread,run) {
  if(Object.hasOwn(run,'deliveryRecordProof')) {
    const proof=run.deliveryRecordProof;
    if(!proof?.grant || !Number.isSafeInteger(proof.size) || proof.size<1 || !/^[a-f0-9]{64}$/.test(proof.digest))
      throw changedRecord();
    return proof;
  }
  // Old databases recorded only a filename. Reconstruct a known original,
  // without granting trust to the folder currently at that path.
  try {
    const reply=finalDeliveryView(deliverySource(thread,run)).saveableReply;
    const ref={runId:run.id,stepId:reply.id,attempt:reply.attempt || 1};
    return publicationProof(buildDeliveryRecord(thread,ref).body,null);
  } catch {throw changedRecord();}
}

function sameFile(a,b) {
  return b?.isFile() && ['dev','ino','birthtimeNs','size','mtimeNs','ctimeNs'].every(key=>a[key]===b[key]);
}

async function verifyPublication(handle,expected,stat) {
  const current=await handle.stat({bigint:true});
  if(!sameFile(stat,current) || current.size!==BigInt(expected.size)) throw changedRecord();
  const hash=createHash('sha256'),buffer=Buffer.alloc(Math.min(expected.size,64*1024));
  let offset=0;
  while(offset<expected.size) {
    const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,expected.size-offset),offset);
    if(!bytesRead) throw changedRecord();
    hash.update(buffer.subarray(0,bytesRead));
    offset+=bytesRead;
  }
  if(hash.digest('hex')!==expected.digest) throw changedRecord();
}

async function resolveAutomationDeliveryPath(thread,run,{verifyContent=false}={}) {
  if(!run) throw new Error('找不到原任务的这一轮。');
  const {source,deliveryRecord}=run;
  if(deliveryRecord?.state!=='saved') throw new Error('原轮次没有成功保存的交付记录。');
  const directory=source?.deliveryDirectory,filename=deliveryRecord.filename;
  if(source?.kind!=='automation' || !isDeliveryDirectory(directory) || filename!==automationDeliveryFilename(thread,run)) {
    throw new Error('本轮交付记录的保存回执已失效。');
  }
  let file;
  try {
    const root=await fs.realpath(directory);
    if(path.relative(directory,root)) throw new Error('原保存目录已指向其他位置，无法打开交付记录。');
    const grant=deliveryGrant(root);
    const checkFolder=current=>{
      if(!current || current!==grant || run.deliveryRecordProof && current!==run.deliveryRecordProof.grant)
        throw new Error('原保存目录已更换，无法确认这是原来的交付记录。');
    };
    checkFolder(grant);
    file=path.join(root,filename);
    const stat=await fs.lstat(file,{bigint:true});
    if(stat.isSymbolicLink()) throw new Error('交付记录路径现在指向链接。');
    if(!stat.isFile()) throw new Error('交付记录路径现在不是普通 Markdown 文件。');
    if(path.relative(file,await fs.realpath(file))) throw new Error('交付记录路径现在指向链接。');
    // Opening for read checks the file's effective permissions, including on Windows.
    const handle=await fs.open(file,'r');
    try {
      if(verifyContent) await verifyPublication(handle,expectedPublication(thread,run),stat);
    } finally {await handle.close();}
    checkFolder(deliveryGrant(root));
    if(!sameFile(stat,lstatSync(file,{bigint:true,throwIfNoEntry:false}))) throw changedRecord();
  } catch(error) {
    if(['ENOENT','ENOTDIR'].includes(error.code)) throw new Error('找不到交付记录，文件或原保存目录可能已移走。');
    if(['EACCES','EPERM'].includes(error.code)) throw new Error('没有权限读取交付记录或访问原保存目录。');
    if(error.code==='ELOOP') throw new Error('交付记录或原保存目录的链接已失效。');
    throw error;
  }
  return file;
}

async function openAutomationDeliveryRecord(store,ref,openPath) {
  if(typeof ref?.threadId!=='string' || !ref.threadId || typeof ref.runId!=='string' || !ref.runId) {
    throw new Error('缺少原任务或轮次标识。');
  }
  const thread=store.readArchivedThread(ref.threadId);
  const run=thread?.runs.find(item=>item.id===ref.runId);
  const error=await openPath(await resolveAutomationDeliveryPath(thread,run,{verifyContent:true}));
  if(error) throw new Error('系统无法打开交付记录 · '+error);
}

module.exports={codeSpan,saveDeliveryRecord,saveMarkdownFile,automationDeliveryPlan,automationDeliveryStatus,saveAutomationDeliveryRecord,
  resolveAutomationDeliveryPath,openAutomationDeliveryRecord};
