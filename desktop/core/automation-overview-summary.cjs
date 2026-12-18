'use strict';

const {codeSpan,saveMarkdownFile,resolveAutomationDeliveryPath}=require('./delivery-record.cjs');
const {automaticReviewLabels,preReviewTestLabels,originalReviewLabels}=require('./verification-results.cjs');

const ranges={today:'今天',day:'最近 24 小时',week:'最近 7 天'};
const categories={all:'全部',delivered:'已交付',recovered:'已自动恢复',attention:'需要处理',running:'执行中',skipped:'已跳过'};
const states={queued:'等待中',dispatching:'正在派活',failed:'失败',cancelled:'已取消',interrupted:'已中断'};
const maxBytes=1024*1024;
const markdownText=value=>String(value).replace(/\s+/g,' ').trim().replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~-]/g,'\\$&');
const code=value=>codeSpan(value.replace(/[\r\n]/g,' '));
const pad=value=>String(value).padStart(2,'0');
const localDate=date=>[date.getFullYear(),pad(date.getMonth()+1),pad(date.getDate())].join('-');
function time(value) {
  const date=new Date(value);
  const offset=-date.getTimezoneOffset();
  const minutes=Math.abs(offset);
  const zone='UTC'+(offset<0?'-':'+')+pad(Math.floor(minutes/60))+':'+pad(minutes%60);
  const clock=[date.getHours(),date.getMinutes(),date.getSeconds()].map(pad).join(':');
  const fraction=date.getMilliseconds()?'.'+String(date.getMilliseconds()).padStart(3,'0'):'';
  return localDate(date)+' '+clock+fraction+' '+zone;
}

function summaryRow(entry,store) {
  const receipt=entry.deliveryRecord;
  const state=entry.category==='attention' && entry.state==='completed'?'已完成':
    Object.hasOwn(states,entry.state)?states[entry.state]:'';
  const result=entry.state==='queued' && entry.waitingForProject===true?'已派出，等待同项目执行结束':
    [categories[entry.category],state].filter(Boolean).join(' · ');
  const lines=['## '+markdownText(entry.ruleName || '原自动化'),'',
    '- 项目 · '+(entry.project?code(entry.project):'项目未记录'),
    '- 结果 · '+result];
  if(entry.category==='running' && entry.progress) lines.push('- 当前阶段 · '+markdownText(entry.progress));
  lines.push('- 时间 · '+time(entry.at),'- 触发方式 · '+(entry.trigger==='schedule'?'定时':'手动'));
  const stopReason=entry.category==='attention' || entry.category==='skipped'?entry.recovery?.lastStop?.detail:'';
  const testLabel=preReviewTestLabels[entry.preReviewTest?.state];
  const testAttention=entry.preReviewTest && entry.preReviewTest.recordId===entry.deliveryAttentionRecordId;
  const reasons=new Set([entry.error,testAttention?'':entry.deliveryAttention,stopReason,receipt?.error,receipt?.originalError,receipt?.retryError].filter(Boolean));
  if(reasons.size) lines.push('- 原因 · '+[...reasons].map(markdownText).join(' · '));
  if(entry.deliveryPreview) lines.push('- 交付预览 · '+markdownText(entry.deliveryPreview));
  const automaticReview=entry.autoReview?.state;
  if(Object.hasOwn(automaticReviewLabels,automaticReview)) lines.push('- '+automaticReviewLabels[automaticReview]);
  const originalReview=originalReviewLabels[entry.originalReview?.state];
  if(originalReview) lines.push('- '+originalReview);
  if(testLabel) {
    const details=testAttention?[entry.preReviewTest.scriptId,entry.preReviewTest.reason]:[];
    lines.push('- '+[testLabel,...details].filter(Boolean).map(markdownText).join(' · '));
  }

  const filename=receipt?.filename;
  const hasFilename=typeof filename==='string' && filename!=='.' && filename!=='..' && filename.length>0 &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(filename);
  if(hasFilename) lines.push('- '+(receipt.state==='failed'?'交付记录保存失败':'交付文件')+' · '+code(filename));
  let location;
  if(hasFilename && receipt.state==='saved') {
    const run=store.threads?.get(entry.threadId)?.runs.find(item=>item.id===entry.runId);
    if(run) location={id:run.id,source:{...run.source},deliveryRecord:{state:receipt.state,filename},
      deliveryRecordProof:run.deliveryRecordProof?{...run.deliveryRecordProof}:undefined};
  }
  return {body:lines.join('\n'),threadId:entry.threadId,location};
}

async function saveAutomationOverviewSummary(store,automations,filters,choosePath) {
  if(!filters || typeof filters.range!=='string' || !Object.hasOwn(ranges,filters.range) || typeof filters.project!=='string' ||
    typeof filters.category!=='string' || !Object.hasOwn(categories,filters.category) || Object.keys(filters).length!==3) {
    throw new Error('总览筛选条件无效。');
  }
  const {range,project,category}=filters;
  const report=automations.readOverview({range,project,category},{complete:true});
  const header=['# 自动化运行摘要','',
    '- 时区 · '+Intl.DateTimeFormat().resolvedOptions().timeZone,
    '- 时间范围 · '+ranges[range]+' · '+time(report.since)+' 至 '+time(report.through),
    '- 生成时间 · '+time(report.generatedAt),
    '- 项目筛选 · '+(project?code(project):'全部项目'),
    '- 处理状态 · '+categories[category],
    '- 匹配记录 · '+report.total+' 条'].join('\n');
  let size=0;
  function addSize(section) {
    size+=Buffer.byteLength(section);
    if(size>maxBytes) throw new Error('运行摘要超过 1 MiB，请缩小筛选范围后重试。');
  }
  addSize(header+'\n');
  const rows=report.entries.map(entry=>{
    const row=summaryRow(entry,store);
    addSize('\n\n'+row.body);
    return row;
  });

  // Snapshot the row text and location inputs before awaiting any filesystem reads.
  for(const row of rows) {
    if(!row.location) continue;
    const file=await resolveAutomationDeliveryPath({id:row.threadId},row.location).catch(()=>null);
    if(file) {
      const line='\n- 本机路径 · '+code(file);
      addSize(line);
      row.body+=line;
    }
  }
  return saveMarkdownFile({title:'保存运行摘要',defaultPath:'自动化运行摘要-'+localDate(new Date(report.generatedAt))+'.md',
    body:[header,...rows.map(row=>row.body)].join('\n\n')+'\n',relayLock:store.relayLock},choosePath);
}

module.exports={saveAutomationOverviewSummary};
