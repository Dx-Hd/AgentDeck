'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {isDeepStrictEqual}=require('node:util');
const {normalizeAcceptance,captureDeliveryBaseline,verifyDelivery}=require('./delivery-check.cjs');
const {developmentWorkspace}=require('./proposal-workspace.cjs');

function normalizeBranchAcceptance(value) {
  if(value==null) return null;
  if(typeof value!=='object' || Array.isArray(value)) throw new Error('职位的交付文件条件格式无效。');
  const freshness=value.freshness===undefined?'changed':value.freshness;
  const spec=normalizeAcceptance({...value,freshness});
  if(!spec.path) throw new Error('请指定这个职位需要交付的项目内相对文件路径。');
  if(spec.replyContains) throw new Error('职位验收必须核对文件内的文字。');
  try {developmentWorkspace.assertTracked(spec.path,true);}
  catch {throw new Error('此路径无法纳入并行开发副本，请指定受支持的项目源文件、配置、文档或资源。');}
  return {path:spec.path,contains:spec.contains,freshness};
}

function branchFilePrompt(input) {
  if(!input) return '';
  const spec=normalizeBranchAcceptance(input);
  const lines=['','', '这个职位的交付文件位于当前独立副本，相对路径为 '+JSON.stringify(spec.path)+'。',
    spec.freshness==='changed'?'完成时，该文件必须是本轮新建的文件，或其内容与运行前的版本有实际变化。':'完成时，该文件必须已经存在。'];
  if(spec.contains) {
    lines.push('文件必须包含下面 JSON 字符串解码后的完整字面文本，保留其中的空格和换行。',JSON.stringify(spec.contains));
  }
  return lines.join('\n');
}

// A project may legitimately contain local links, but parallel snapshots never
// copy them. In particular a hard link must not stand in for this role's file.
async function checkLocation(directory,relative) {
  const root=await fs.realpath(directory),parts=relative.split('/');
  let current=root;
  for(const [index,name] of parts.entries()) {
    current=path.join(current,name);
    const stat=await developmentWorkspace.statAt(current);
    if(!stat) return;
    if(stat.isSymbolicLink() || path.relative(current,await fs.realpath(current))!=='') throw new Error('指定文件或其父目录是链接。');
    if(index!==parts.length-1) {
      if(!stat.isDirectory()) throw new Error('指定文件的父路径不是目录。');
    } else {
      if(!stat.isFile() || stat.nlink!==1n) throw new Error('指定路径必须是独立的普通文件。');
      if(stat.size>BigInt(developmentWorkspace.maxFileBytes)) throw new Error('指定文件超出并行开发副本的单文件大小限制。');
    }
  }
}

async function captureBranchBaseline(step,directory) {
  const spec=normalizeBranchAcceptance(step.branchAcceptance);
  if(!spec || spec.freshness==='any') return null;
  if(step.branchBaseline) {
    const previous=step.branchBaseline;
    if(previous.path===spec.path && (previous.state==='missing' || (previous.state==='present' && /^[a-f\d]{64}$/.test(previous.sha256)))) return previous;
    throw new Error('保存的职位文件基线不完整，无法确认本轮变化。');
  }
  if(step.branchProviderAttempt || step.branchChecks?.length) throw new Error('已收到职位回执，无法补建运行前的文件基线。');
  try {
    await checkLocation(directory,spec.path);
    const baseline=await captureDeliveryBaseline(directory,spec);
    if(baseline.state!=='present' && baseline.state!=='missing') throw new Error(baseline.detail);
    await checkLocation(directory,spec.path);
    return step.branchBaseline ||= baseline;
  } catch(error) {throw new Error('无法建立职位文件运行前基线（'+spec.path+'）。'+error.message);}
}

async function verifyBranchFile(step,directory) {
  const spec=normalizeBranchAcceptance(step.branchAcceptance);
  if(!spec) return null;
  try {
    await checkLocation(directory,spec.path);
    const evidence=await verifyDelivery(directory,spec,'',step.branchBaseline,{fullDigest:true});
    await checkLocation(directory,spec.path);
    return evidence;
  } catch(error) {
    return {path:spec.path,state:'failed',fileState:'failed',checkedAt:Date.now(),bytes:null,sha256:'',
      detail:String(error.message || error).slice(0,500),failureKinds:['file'],...(spec.freshness==='changed'?{freshness:'unknown'}:{})};
  }
}

function hasReceipt(step,attempt) {
  return step.branchProviderAttempt===attempt && (!step.failure || step.failure.kind==='delivery') &&
    (step.state==='completed' || (step.state==='failed' && step.failure?.kind==='delivery'));
}

async function checkBranchDelivery(step,directory,reason) {
  if(!step.branchAcceptance) return null;
  if(!['reply','recheck','preview'].includes(reason)) throw new Error('职位文件的验收来源无效。');
  const attempt=step.attempt || 1;
  if(reason==='reply') {
    if(['interrupted','cancelled'].includes(step.state) || (step.failure && step.failure.kind!=='delivery')) throw new Error('这次 CLI 执行没有可核验的正常回执。');
    step.branchProviderAttempt=attempt;
  } else if(!hasReceipt(step,attempt)) throw new Error('这次 CLI 执行没有可核验的正常回执，请核对该职位的执行结果。');
  const evidence=await verifyBranchFile(step,directory);
  if(attempt!==(step.attempt || 1) || step.branchProviderAttempt!==attempt || (reason!=='reply' && !hasReceipt(step,attempt))) throw new Error('职位执行已变化，请重新查看本次回执。');
  const history=step.branchChecks ||= [],previous=history.at(-1);
  const {checkedAt,...observed}=evidence;
  let receipt;
  if(reason==='preview' && previous?.attempt===attempt) {
    const {checkedAt:priorTime,attempt:priorAttempt,reason:priorReason,...prior}=previous;
    if(isDeepStrictEqual(observed,prior)) receipt=previous;
  }
  if(!receipt) {
    receipt={...evidence,checkedAt:Math.max(checkedAt,(previous?.checkedAt || 0)+1),attempt,reason};
    history.push(receipt);
  }
  if(receipt.state==='failed') {
    step.state='failed';step.detail='职位文件验收未通过';
    step.error='职位文件验收未通过（'+receipt.path+'）。'+receipt.detail;
    step.failure={kind:'delivery',title:'职位交付文件未通过验收',hint:'可打开此职位副本核对文件，修正后重新验收，或重试这个职位。'};
  } else {
    step.state='completed';step.error='';step.detail='已核验职位交付文件';
    if(step.failure?.kind==='delivery') delete step.failure;
  }
  delete step.branchCheckPending;
  return receipt;
}

module.exports={normalizeBranchAcceptance,captureBranchBaseline,verifyBranchFile,checkBranchDelivery,branchFilePrompt};
