'use strict';

const {createHash}=require('node:crypto');
const {measuredTest,isTestProcessResult}=require('./project-commands.cjs');
const {completeCases}=require('./project-test-script.cjs');

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const metric='项目测试进程耗时';
const mismatch='性能样本缺失、运行环境不同或测试清单已变化，不能判定达标。';
const validHash=value=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value);

function signature(run,record,sample) {
  return digest([run.goal.binding,run.goal.baseline,run.id,record.id,record.goalRound,
    record.kind,record.scriptId,record.project,record.state,record.startedAt,record.finishedAt,
    record.workbenchTest,record.exitCode,record.command,record.criteriaBinding,
    record.nodeTest,record.localTest,
    sample.index,sample.key,sample.version,sample.content,sample.elapsedMs,sample.runtimeId,sample.manifest]);
}

// This function accepts the actual process result, not the persisted projection.
// A model response or a pasted timing has no entry in measuredTest.
function capture(run,record,result,index) {
  if(!isTestProcessResult(result) || !measuredTest(result) || !validHash(result.testManifest))
    throw new Error('缺少本次测试的进程计时或受保护测试文件清单。');
  const observed=result.localTest ?? result.nodeTest;
  if(result.state==='passed' && !completeCases(result))
    throw new Error('测试未报告实际通过的用例，不能用作性能证据。');
  const {runtimeId,elapsedMs}=measuredTest(result);
  const goal=run.goal;
  const sample={index,runtimeId,elapsedMs,manifest:result.testManifest,version:goal.draftVersion,content:goal.contentVersion};
  sample.key=digest([runtimeId,result.testManifest,result.scriptId,goal.config.performance,observed]);
  sample.seal=signature(run,record,sample);
  record.goalSample=sample;
}

function sampleSet(run,round) {
  const config=run.goal.config.performance;
  return (run.verifications || []).filter(row=>row.goalRound===round && row.kind==='test' && row.scriptId===config.scriptId);
}

function series(run,round) {
  const goal=run.goal,config=goal.config.performance;
  const records=sampleSet(run,round);
  if(records.length!==config.samples+1 || new Set(records.map(row=>row.id)).size!==records.length) return null;
  const key=records[0].goalSample?.key;
  const baseline=round===0;
  const version=baseline?goal.originVersion:goal.draftVersion;
  const content=baseline?goal.originContent:goal.contentVersion;
  const times=[];
  for(const [index,record] of records.entries()) {
    const sample=record.goalSample;
    if(!sample || !validHash(sample.key) || !validHash(sample.runtimeId) || !validHash(sample.manifest) ||
       !validHash(sample.version) || !validHash(sample.content) || !validHash(record.criteriaBinding) ||
       !record.id || (run.verifications || []).filter(other=>other.id===record.id).length!==1 ||
       record.state!=='passed' || !record.workbenchTest || !completeCases(record) || record.project!==goal.directory || record.exitCode!==0 ||
       !Number.isSafeInteger(record.startedAt) || !Number.isSafeInteger(record.finishedAt) ||
       record.startedAt>record.finishedAt || index && records[index-1].finishedAt>record.startedAt ||
       sample.seal!==signature(run,record,sample) || sample.key!==key || sample.index!==index ||
       sample.version!==version || sample.content!==content || !Number.isFinite(sample.elapsedMs) || sample.elapsedMs<=0)
      return null;
    if(index) times.push(sample.elapsedMs);
  }
  const sorted=times.slice().sort((a,b)=>a-b);
  return {key,version,content,ids:records.map(row=>row.id),warmupMs:records[0].goalSample.elapsedMs,
    times,medianMs:sorted[Math.floor(sorted.length/2)],p95Ms:sorted[Math.ceil(.95*sorted.length)-1]};
}

function compare(run) {
  const {goal}=run,config=goal.config.performance;
  const before=series(run,0),after=series(run,goal.round);
  const result={state:'unverified',metric,scriptId:config.scriptId,minImprovementPercent:config.minImprovementPercent,before,after};
  if(!before || !after || before.key!==after.key) return {...result,detail:mismatch};
  const improvement=100*(before.medianMs-after.medianMs)/before.medianMs;
  const changed=before.content!==after.content;
  const passed=changed && improvement>=config.minImprovementPercent;
  return {...result,improvement,state:passed?'passed':'failed',
    detail:metric+'中位数 '+before.medianMs.toFixed(2)+' → '+after.medianMs.toFixed(2)+' ms，改善 '+
      improvement.toFixed(2)+'%，要求至少 '+config.minImprovementPercent+'%。'+(changed?'':'草稿内容与基线一致，无法归因。')};
}

function attach(run,proof) {
  const config=run.goal.config.performance;
  if(!config) return proof;
  const comparison=compare(run);
  const items=run.acceptance.items;
  for(const [index,item] of items.entries()) {
    if(item.kind!=='test' || item.scriptId!==config.scriptId) continue;
    const row=proof.items[index];
    if(row.state==='passed') {
      row.state=comparison.after?.ids.at(-1)===row.verificationId?comparison.state:'unverified';
      row.detail+=' · '+(row.state==='unverified'?mismatch:comparison.detail);
    }
  }
  const required=proof.items.filter((_,index)=>items[index].required);
  const failed=required.filter(row=>row.state==='failed').length;
  const missing=required.filter(row=>row.state==='unverified').length;
  proof.state=failed?'failed':missing?'unverified':'passed';
  proof.detail='必需 '+required.length+' 项，已通过 '+(required.length-failed-missing)+' 项，失败 '+failed+' 项，未验证 '+missing+' 项。';
  proof.performance=comparison;
  proof.revision=digest([proof.revision,comparison,proof.items.map(item=>[item.id,item.state])]);
  return proof;
}

module.exports={capture,sampleSet,series,compare,attach};
