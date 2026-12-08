'use strict';

const {createLineParser}=require('./test-output-lines.cjs');
const {isPreReviewCombination,validSuiteProgress,validSuiteBreakdown}=require('./verification-results.cjs');

const reviewStageTokenEnv='AGENTDECK_REVIEW_STAGE_TOKEN';
const stageIds=['node','windows-ui'];

function reviewStageLine(token,stage,event) {
  return '\n[AgentDeck review stage '+token+'] '+stage+' '+event+'\n';
}

function observeReviewStages(token,onStage) {
  const prefix='[AgentDeck review stage '+token+'] ';
  return createLineParser(line=>{
    if(!line.startsWith(prefix)) return;
    const body=line.slice(prefix.length);
    const stage=/^(node|windows-ui) (start|end)(?: (\d{13}))?$/.exec(body);
    if(stage) {
      onStage(stage[1],stage[2],stage[3]===undefined?undefined:Number(stage[3]));
      return;
    }
    const suites=/^windows-ui suites (\d{1,9})\/(\d{1,9})(?: passed (\d{1,9}) failed (\d{1,9}))?$/.exec(body);
    if(!suites) return;
    const completed=Number(suites[1]),total=Number(suites[2]);
    if(suites[3]===undefined) onStage('windows-ui','suites',completed,total);
    else {
      const breakdown={passed:Number(suites[3]),failed:Number(suites[4])};
      if(validSuiteBreakdown(completed,breakdown)) onStage('windows-ui','suites',completed,total,breakdown);
    }
  },prefix.length+'windows-ui suites 123456789/123456789 passed 123456789 failed 123456789'.length+1);
}

function runningReviewStage(record) {
  const progress=record?.reviewStages;
  if(!isPreReviewCombination(record) || record.state!=='running' || record.finishedAt!=null ||
      typeof record.id!=='string' || !record.id || progress?.receiptId!==record.id ||
      !Number.isFinite(record.startedAt) || record.startedAt<=0) return;
  const active=stageIds.filter(id=>{
    const stage=progress.stages?.[id];
    return Number.isFinite(stage?.startedAt) && stage.startedAt>=record.startedAt && stage.finishedAt==null;
  });
  const windowsStage=progress.stages?.['windows-ui'];
  const suites=windowsStage?.suites;
  const windowsSuiteProgress=Number.isFinite(windowsStage?.startedAt) && windowsStage.startedAt>=record.startedAt &&
    validSuiteProgress(suites?.completed,suites?.total)?{completed:suites.completed,total:suites.total}:undefined;
  if(!active.length && !windowsSuiteProgress) return;
  return {
    stageLabel:active.length===2?'Node 验证与 Windows 界面验证并行中':
      active[0]==='node'?'正在运行 Node 验证':active[0]==='windows-ui'?'正在运行 Windows 界面验证':'正在审查前测试',
    stageStartedAt:active.length?Math.max(...active.map(id=>progress.stages[id].startedAt)):record.startedAt,
    ...(windowsSuiteProgress?{windowsSuiteProgress}:{}),
  };
}

module.exports={reviewStageTokenEnv,reviewStageLine,observeReviewStages,isPreReviewCombination,validSuiteProgress,runningReviewStage};
