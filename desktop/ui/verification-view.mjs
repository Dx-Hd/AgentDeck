import {browserStepActionLabel} from '../core/browser-steps.cjs';
import {receiptId} from '../core/history-search-content.cjs';
import {formatReviewWindowsCounts,reviewReceiptSummary} from '../core/project-test-log.cjs';
import {formatReviewStageTiming,interruptedReviewProgress,isInterruptedReviewReceipt,isReviewTestCommand,legacyNpmScriptId,parseExpectedCount,reviewInterruptionReason,reviewStageTimings,verificationDuration,verificationKind} from '../core/verification-results.cjs';

export {formatReviewStageTiming,formatReviewWindowsCounts,parseExpectedCount,reviewReceiptSummary,verificationDuration};
const actions=new Set(['fill','click','assertText','assertCount']);
const statusNames={running:'执行中',passed:'通过',failed:'失败',interrupted:'已中断',cancelled:'已停止',skipped:'未执行'};

function formatReceiptHeaderLines(record,statusLabel) {
  const lines=[];
  lines.push(`${verificationKind(record)} · ${statusLabel}`);
  lines.push(`回执 ID：${record.id.trim()}`);
  if(record.kind==='browser') {
    if(record.page) lines.push(`草稿网页：${record.page}`);
    if(record.url) lines.push(`页面：${record.url}`);
    if(record.finalUrl && record.finalUrl!==record.url) lines.push(`结束地址：${record.finalUrl}`);
  } else {
    if(record.scriptId) lines.push(`脚本：${record.scriptId}`);
    if(record.command && record.command!==record.scriptId) lines.push(`命令：${record.command}`);
  }
  if(Number.isInteger(record.exitCode)) lines.push(`退出码：${record.exitCode}`);
  const elapsed=Number.isFinite(record.startedAt) && Number.isFinite(record.finishedAt)
    ? verificationDuration(record.finishedAt-record.startedAt)
    : '';
  if(elapsed) lines.push(`实际耗时：${elapsed}`);
  lines.push(...reviewStageTimings(record).map(formatReviewStageTiming));
  return lines;
}

function formatReviewStatsLines(summary) {
  const lines=[];
  if(summary.node?.completeStats) {
    const s=summary.node.completeStats;
    lines.push(`Node 统计：总数 ${s.tests} · 通过 ${s.pass} · 失败 ${s.fail} · 跳过 ${s.skipped}`);
  } else if(summary.node && summary.node.state!=='skipped') {
    lines.push('Node 统计：统计未完整取得');
  }
  const winCounts=formatReviewWindowsCounts(summary.windowsUi);
  if(winCounts) {
    lines.push(`Windows UI 统计：${winCounts}`);
  } else if(summary.windowsUi && summary.windowsUi.suites===null && summary.windowsUi.state!=='skipped') {
    lines.push('Windows UI 统计：套数未取得');
  }
  if(summary.diagnostics?.schedule?.length) {
    lines.push(`调度记录：${summary.diagnostics.schedule.join('；')}`);
  }
  return lines;
}

export function reviewFailureItems(record,summary=reviewReceiptSummary(record)) {
  if(!record || record.state!=='failed' || !summary) return null;
  const items=[];
  if(summary.node?.state==='failed') {
    const stats=summary.node.completeStats;
    items.push({
      id:'node',
      stageId:'node',
      label:summary.node.label,
      state:'failed',
      statusLabel:'失败',
      exitCode:summary.node.exitCode,
      reason:summary.node.failureReason || (Number.isInteger(summary.node.exitCode)?'退出码 '+summary.node.exitCode:''),
      statsText:stats?`总数 ${stats.tests} · 通过 ${stats.pass} · 失败 ${stats.fail} · 跳过 ${stats.skipped}`:'',
    });
  }
  const win=summary.windowsUi;
  const winDiag=summary.diagnostics?.windowsUi;
  const winDiagDetailBySuite=new Map();
  for(const entry of winDiag?.failures || []) {
    const sep=entry.indexOf(' | ');
    const head=sep>=0?entry.slice(0,sep):entry;
    const suiteMatch=/^\[(stdout|stderr)\] ([^\s(|]+\.cjs)(?:\s+\(([^)]+)\))?/.exec(head);
    if(suiteMatch && sep>=0) {
      const detail=`[${suiteMatch[1]}] ${entry.slice(sep+3).trim()}`;
      const statusTag=suiteMatch[3] || '';
      const list=winDiagDetailBySuite.get(suiteMatch[2]) || [];
      list.push({detail,statusTag});
      winDiagDetailBySuite.set(suiteMatch[2],list);
    }
  }
  const matchSuiteDetail=(suite)=>{
    const candidates=winDiagDetailBySuite.get(suite.name);
    if(!candidates?.length) return '';
    const exitText=Number.isInteger(suite.exitCode)?`退出码 ${suite.exitCode}`:'退出码 未知';
    const exact=candidates.find(c=>c.statusTag && c.statusTag.includes(suite.status) && c.statusTag.includes(exitText));
    if(exact) return exact.detail;
    const compatible=candidates.find(c=>!c.statusTag || (c.statusTag.includes(suite.status) && c.statusTag.includes(exitText)));
    return compatible?compatible.detail:'';
  };
  let skippedSuites=0;
  let incompleteBreakdown=false;
  if(win?.state==='failed') {
    if(win.breakdown?.results?.length) {
      skippedSuites=win.breakdown.counts?.skipped || 0;
      for(const suite of win.breakdown.results) {
        if(suite.state!=='failed' && suite.state!=='unverified') continue;
        const exitText=Number.isInteger(suite.exitCode)?'退出码 '+suite.exitCode:'退出码 未知';
        const errDetail=matchSuiteDetail(suite);
        items.push({
          id:'windows-ui:'+suite.name,
          stageId:'windows-ui',
          label:suite.name,
          state:suite.state,
          statusLabel:suite.state==='failed'?'失败':'待核实（'+suite.status+'）',
          exitCode:suite.exitCode,
          reason:errDetail?`${exitText} · ${errDetail}`:exitText,
        });
      }
      if(!items.some(item=>item.stageId==='windows-ui')) {
        items.push({
          id:'windows-ui',
          stageId:'windows-ui',
          label:win.label,
          state:'failed',
          statusLabel:'失败',
          exitCode:win.exitCode,
          reason:win.failureReason || (Number.isInteger(win.exitCode)?'退出码 '+win.exitCode:''),
        });
      }
    } else {
      incompleteBreakdown=true;
      items.push({
        id:'windows-ui',
        stageId:'windows-ui',
        label:win.label,
        state:'failed',
        statusLabel:'失败',
        exitCode:win.exitCode,
        reason:win.failureReason || (Number.isInteger(win.exitCode)?'退出码 '+win.exitCode:''),
      });
    }
  }
  if(!items.length) return null;
  return {
    items,
    skippedSuites,
    incompleteBreakdown,
    hasOriginalOutput:Boolean(record.log || record.stderrExcerpt),
  };
}

export function failedTestSelection(records,id,project,catalog) {
  if(!id || !catalog || catalog.project!==project) return;
  const record=records.find((item,index)=>item && receiptId(item,index)===id);
  if(record?.kind!=='test' || record.state!=='failed') return;
  const scriptId=record.scriptId || legacyNpmScriptId(record.command);
  return catalog.tests.find(item=>item.id===scriptId)?.id;
}
export function localVerificationUrl(input) {
  const text=String(input || '').trim();
  if(!text) return '';
  const qualified=/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/i.test(text)?'http://'+text:text;
  try {
    const url=new URL(qualified);
    const loopback=url.hostname==='localhost' || url.hostname==='[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
    if(['http:','https:'].includes(url.protocol) && loopback && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}

export function verificationSteps(fields) {
  if(!Array.isArray(fields) || fields.length<1 || fields.length>24) return null;
  const steps=[];
  for(const item of fields) {
    if(!item || !actions.has(item.action) || typeof item.selector!=='string' || !item.selector.trim() ||
      item.selector.length>512 || /[\x00-\x1f]/.test(item.selector)) return null;
    const selector=item.selector.trim();
    if(item.action==='click') {steps.push({action:item.action,selector}); continue;}
    if(item.action==='assertCount') {
      const count=parseExpectedCount(item.value);
      if(count===null) return null;
      steps.push({action:item.action,selector,value:count});
      continue;
    }
    if(typeof item.value!=='string' || item.value.length>2000 || (item.action==='assertText' && !item.value.trim())) return null;
    steps.push({action:item.action,selector,value:item.value});
  }
  return steps;
}

export function mergeVerifications(...groups) {
  const records=new Map();
  for(const group of groups) for(const item of group || []) {
    if(!item?.id) continue;
    const old=records.get(item.id);
    if(old && old.state!=='running' && item.state==='running') continue;
    records.set(item.id,{...old,...item});
  }
  return [...records.values()].sort((a,b)=>(a.startedAt || 0)-(b.startedAt || 0));
}

export function formatInterruptedWindowsProgress({completed,total,passed,failed}) {
  const counts=passed===undefined?'':` · 通过 ${passed} · 失败 ${failed}`;
  return `Windows UI 已结束 ${completed}/${total} 套${counts}`;
}

export function formatInterruptedReceiptSummary(record) {
  if(!isInterruptedReviewReceipt(record)) return '';
  const reason=reviewInterruptionReason(record);

  const lines=formatReceiptHeaderLines(record,statusNames[record.state]);
  if(reason) lines.push(`中断原因：${reason}`);
  const progress=interruptedReviewProgress(record);
  if(progress) lines.push(formatInterruptedWindowsProgress(progress));
  lines.push('证据状态：仅记录已保存的阶段信息，组合验证完整结果待补证。');
  return lines.join('\n');
}

export function formatFailureReceiptSummary(record) {
  if(!record || record.state!=='failed' || record.legacy || typeof record.id!=='string' || !record.id.trim()) return '';
  const lines=formatReceiptHeaderLines(record,'失败');

  const summary=reviewReceiptSummary(record);
  const failures=reviewFailureItems(record,summary);
  const isReviewCommand=isReviewTestCommand(record);

  if(summary) {
    lines.push(...formatReviewStatsLines(summary));
  }

  if(failures) {
    lines.push('失败项：');
    for(const item of failures.items) {
      const detail=[item.label,item.statusLabel,item.reason,item.statsText].filter(Boolean).join(' · ');
      lines.push(`- ${detail}`);
    }
    if(failures.skippedSuites>0) lines.push(`另有 ${failures.skippedSuites} 套 Windows UI 未执行（已跳过）。`);
    if(failures.incompleteBreakdown) lines.push('未取得完整 Windows 套件明细，请查看工作台原始日志。');
    if(summary.diagnostics) {
      const failedWinSuites=new Set(
        (summary.windowsUi?.breakdown?.results || [])
          .filter(item=>item.state==='failed' || item.state==='unverified')
          .map(item=>item.name)
      );
      const hasConfirmedWinSuites=failedWinSuites.size>0;
      for(const [label,stage] of [['Node',summary.diagnostics.node],['Windows UI',summary.diagnostics.windowsUi]]) {
        const isWinConfirmed=label==='Windows UI' && hasConfirmedWinSuites;
        const stageFailures=isWinConfirmed
          ? stage.failures.filter(entry=>{
              const m=/^\[(?:stdout|stderr)\]\s+([^\s(|]+\.cjs)/.exec(entry);
              return !m || failedWinSuites.has(m[1]);
            })
          : stage.failures;
        const stageErrors=isWinConfirmed?[]:stage.errors;
        const details=[...stageFailures,...stageErrors,stage.missingEvidence].filter(Boolean);
        if(!details.length) continue;
        lines.push(`${label} 阶段诊断（来源 ${stage.sourceLabel}）`,...details.map(detail=>`- ${detail}`));
      }
      if(summary.diagnostics.truncated) lines.push('部分诊断明细因长度上限已省略。');
    }
  } else if(isReviewCommand && !summary) {
    lines.push('证据状态：回执摘要不完整或为旧格式，仅记录已保存的确定内容，未推断失败项。');
  } else if(record.kind==='browser') {
    const plan=Array.isArray(record.steps)?record.steps:[];
    const results=Array.isArray(record.results)?record.results:[];
    const failedSteps=[];
    for(let i=0;i<Math.max(plan.length,results.length);i++) {
      const step=plan[i] || {},result=results[i];
      if(result?.state!=='failed') continue;
      const action=result?.action || step.action;
      const label=browserStepActionLabel(action);
      const selector=result?.selector || step.selector || '';
      const parts=[`步骤 ${i+1} · ${label}${selector?' '+selector:''}`,'失败'];
      if(action==='assertText' && typeof step.value==='string' && step.value.trim()) {
        parts.push(`预期文字 ${step.value}`);
      }
      if(action==='assertCount') {
        const expectedCount=parseExpectedCount(step.value) ?? parseExpectedCount(result?.expectedCount);
        const actualCount=parseExpectedCount(result?.actualCount);
        if(expectedCount!==null) parts.push(`期望数量 ${expectedCount}`);
        if(actualCount!==null) parts.push(`实际数量 ${actualCount}`);
      }
      if(result?.detail) parts.push(result.detail);
      failedSteps.push(`- ${parts.join(' · ')}`);
    }
    if(failedSteps.length) {
      lines.push('失败项：');
      lines.push(...failedSteps);
    }
    if(record.error) lines.push(`错误：${record.error}`);
  } else if(record.error) {
    lines.push(`错误：${record.error}`);
  }

  return lines.join('\n');
}

export function formatPassedReceiptSummary(record) {
  const id=typeof record?.id==='string'?record.id.trim():'';
  if(!record || record.kind!=='test' || record.workbenchTest!==true || record.state!=='passed' ||
      record.exitCode!==0 || record.legacy || !id || id.startsWith('index:')) return '';
  const lines=formatReceiptHeaderLines(record,'通过');
  const summary=reviewReceiptSummary(record);

  if(summary) {
    if(summary.node?.completeStats) {
      const s=summary.node.completeStats;
      lines.push(`Node 统计：总数 ${s.tests} · 通过 ${s.pass} · 失败 ${s.fail} · 跳过 ${s.skipped}`);
    }
    const winCounts=formatReviewWindowsCounts(summary.windowsUi);
    if(winCounts) {
      lines.push(`Windows UI 统计：${winCounts}`);
    }
    if(summary.diagnostics?.schedule?.length) {
      lines.push(`调度记录：${summary.diagnostics.schedule.join('；')}`);
    }
    lines.push('分项结果：');
    for(const stage of summary.stages) {
      const parts=[stage.label,statusNames[stage.state] || stage.state];
      if(Number.isInteger(stage.exitCode)) parts.push(`退出码 ${stage.exitCode}`);
      if(stage.id==='node' && stage.completeStats) {
        const s=stage.completeStats;
        parts.push(`总数 ${s.tests} · 通过 ${s.pass} · 失败 ${s.fail} · 跳过 ${s.skipped}`);
      } else if(stage.id==='windows-ui') {
        const stageWinCounts=formatReviewWindowsCounts(stage);
        if(stageWinCounts) parts.push(stageWinCounts);
      }
      lines.push(`- ${parts.join(' · ')}`);
    }
    if(summary.windowsUi?.breakdown?.results?.length) {
      lines.push('Windows UI 套件：');
      for(const suite of summary.windowsUi.breakdown.results) {
        const exitText=Number.isInteger(suite.exitCode)?`退出码 ${suite.exitCode}`:'退出码 未知';
        const duration=verificationDuration(suite.durationMs);
        lines.push(`- ${suite.name} · ${suite.status} · ${exitText}${duration?' · '+duration:''}`);
      }
    }
    if(summary.diagnostics?.windowsEvidence?.length) {
      lines.push('Windows UI 证据：');
      for(const ev of summary.diagnostics.windowsEvidence) {
        lines.push(`- ${ev}`);
      }
    }
    if(summary.diagnostics?.truncated) {
      lines.push('部分诊断明细因长度上限已省略。');
    }
  }

  return lines.join('\n');
}
