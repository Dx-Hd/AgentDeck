'use strict';


const windowsUiSuites=require('./windows-ui-suites.cjs');

const maxLog=64*1024;
const maxReviewDiagnostics=4096;
const headLimit=3000;
const maxStderrLog=16*1024;
const stderrHeadLimit=8000;
const omitted='\n… 中间输出已省略 …\n';

function startsInsidePair(text,index) {
  const code=text.charCodeAt(index);
  return code>=0xdc00 && code<=0xdfff;
}

function headOf(text,limit) {
  return text.slice(0,startsInsidePair(text,limit)?limit-1:limit);
}

function tailOf(text,limit) {
  const start=Math.max(0,text.length-limit);
  return text.slice(startsInsidePair(text,start)?start+1:start);
}

function collectTestLog({maxLength=maxLog,headLength=headLimit}={}) {
  let head='',tail='';
  return {
    append(chunk) {
      tail+=chunk;
      if(!head && tail.length>maxLength) head=headOf(tail,headLength);
      if(head) tail=tailOf(tail,maxLength-head.length-omitted.length);
    },
    read() {return head?head+omitted+tail:tail;},
    truncated() {return Boolean(head);},
  };
}

function excerptTestLog(log) {
  if(!log || log.length<=2*headLimit) return log;
  return headOf(log,headLimit)+'\n… 中间输出已省略，见验证记录 …\n'+tailOf(log,headLimit);
}

function testLogTruncation(log) {
  if(log.length<maxLog-1 || log.length>maxLog) return null;
  const headEnd=log.startsWith(omitted,headLimit)?headLimit:headLimit-1;
  return log.startsWith(omitted,headEnd)?{headEnd,tailStart:headEnd+omitted.length}:null;
}

const reviewHeader='[Review] 分项摘要';
const reviewNodeStageRe=/^\[Review\] 阶段 1\/2 npm test 状态 (?:(通过|未通过)（退出码 (\d+)）|(未执行))$/;
const reviewNodeStatsRe=/^\[Review\] Node 统计 (?:(未执行)|总数 (\d+|未取得) · 通过 (\d+|未取得) · 失败 (\d+|未取得) · 跳过 (\d+|未取得))$/;
const reviewWinStageRe=/^\[Review\] 阶段 2\/2 npm run test:windows-ui 状态 (?:(通过|未通过)（退出码 (\d+)）|(未执行))$/;
const reviewWinStatsRe=/^\[Review\] Windows UI 统计 (?:(未执行)|(\d+) 套(?:\s+·\s+通过\s+(\d+)\s+·\s+失败\s+(\d+)\s+·\s+未执行\s+(\d+)(?:\s+·\s+中断\/未知\s+(\d+))?)?|(套数 未取得))$/;
const reviewFooterPassRe=/^\[Review\] 审查前组合测试全部通过（npm:test \+ npm:test:windows-ui，总退出码 0）。$/;
const reviewFooterFailRe=/^\[Review\] 审查前组合测试未通过（总退出码 (\d+)）。$/;
const npmTailRe=/^npm (?:error|ERR!)(?: .*)?$/;

const winUiHeaderRe=/^\[Windows UI\]\s*检查汇总（(\d+)\s*套）$/;
const winUiSuiteRowRe=/^([^\s·]+\.cjs)\s+·\s+(通过|失败|未执行|中断|启动错误|未知)\s+·\s+退出码\s+(\d+|未知)(?:\s+·\s+([^\s·]+)ms)?$/;
const winUiFingerprintRe=/^\[Windows UI\] 测试(前|后)源文件 SHA-256 ([a-f\d]{64})$/;
const winUiTotalExitRe=/^\[Windows UI\]\s*总退出码\s+(\d+|未知)$/;
const winUiStagePrefix='[Review] 阶段 2/2';
const winUiScriptLine='> node desktop/scripts/test-windows-ui.mjs';

function parseNonNegInt(text) {
  if(typeof text!=='string' || !/^\d+$/.test(text)) return null;
  const value=Number(text);
  return Number.isSafeInteger(value) && value>=0?value:null;
}

function windowsUiBreakdown(lines,suites,exitCode) {
  if(suites!==windowsUiSuites.length || ![0,1].includes(exitCode)) return null;
  const stageMarkers=lines.flatMap((line,index)=>line.startsWith(winUiStagePrefix)?[index]:[]);
  const [start,end]=stageMarkers;
  const outcome=exitCode===0?'通过':'未通过';
  if(stageMarkers.length!==2 || lines[start]!==winUiStagePrefix+'：运行 npm run test:windows-ui' ||
      lines[end]!==winUiStagePrefix+'（npm run test:windows-ui）'+outcome+'（退出码 '+exitCode+'）。') return null;

  const headers=lines.flatMap((line,index)=>/^\[Windows UI\]\s*检查汇总/.test(line)?[index]:[]);
  const [header]=headers;
  const script=lines.indexOf(winUiScriptLine,start+1);
  if(headers.length!==1 || script<=start || script>=header ||
      parseNonNegInt(winUiHeaderRe.exec(lines[header])?.[1])!==suites) return null;

  const totalIndex=header+suites+3;
  if(totalIndex>=end ||
      lines.slice(totalIndex+1).some(line=>line.startsWith('[Windows UI]'))) return null;
  return parseWindowsUiResults(lines.slice(header,totalIndex+1),suites,exitCode);
}

function parseWindowsUiResults(lines,suites,exitCode,ordered=false) {
  if(suites!==windowsUiSuites.length || ![0,1].includes(exitCode) || lines.length!==suites+4 ||
      lines.some(line=>typeof line!=='string') ||
      parseNonNegInt(winUiHeaderRe.exec(lines[0])?.[1])!==suites) return null;
  const before=winUiFingerprintRe.exec(lines[suites+1]);
  const after=winUiFingerprintRe.exec(lines[suites+2]);
  const total=winUiTotalExitRe.exec(lines[suites+3]);
  if(before?.[1]!=='前' || after?.[1]!=='后' || before[2]!==after[2] ||
      parseNonNegInt(total?.[1])!==exitCode) return null;
  const remaining=new Set(windowsUiSuites.map(([name])=>name));
  const counts={passed:0,failed:0,skipped:0,unverified:0};
  const results=[];
  const timed=[];
  for(let i=1;i<=suites;i++) {
    const row=winUiSuiteRowRe.exec(lines[i]);
    if(!row) return null;
    const [,name,status,rawExitCode,rawDurationMs]=row;
    if(!remaining.delete(name) || ordered && name!==windowsUiSuites[i-1][0]) return null;
    const code=parseNonNegInt(rawExitCode);
    if(rawExitCode!=='未知' && code===null) return null;
    if(status==='通过' && code!==0 || status==='失败' && !(code>0) ||
        status==='未执行' && code!==null || status==='未知' && code!==null) return null;
    const durationMs=rawDurationMs===undefined?null:parseNonNegInt(rawDurationMs);
    const state=status==='通过'?'passed':status==='失败'?'failed':status==='未执行'?'skipped':'unverified';
    counts[state]++;
    const result={name,status,state,exitCode:code};
    if(durationMs!==null && state!=='skipped' && status!=='启动错误') {
      result.durationMs=durationMs;
      timed.push(result);
    }
    results.push(result);
  }
  if(remaining.size || (counts.passed===suites)!==(exitCode===0)) return null;
  const slowest=timed.sort((a,b)=>b.durationMs-a.durationMs).slice(0,3);
  return {counts,results,slowest};
}

function formatReviewWindowsCounts(stage) {
  if(!Number.isInteger(stage?.suites)) return '';
  const counts=stage.breakdown?.counts;
  if(!counts) return stage.suites+' 套';
  return '共 '+stage.suites+' 套 · 通过 '+counts.passed+' · 失败 '+counts.failed+' · 未执行 '+counts.skipped+
    (counts.unverified?' · 中断/未知 '+counts.unverified:'');
}

function stageState(outcome,unrun) {
  if(unrun) return 'skipped';
  return outcome==='通过'?'passed':'failed';
}

function validStageExitCode(state,exitCode) {
  if(state==='skipped') return exitCode===null;
  if(state==='passed') return exitCode===0;
  if(state==='failed') return Number.isSafeInteger(exitCode) && exitCode>0;
  return false;
}

function parseReviewFooter(lines,startIndex,footer) {
  for(let i=startIndex;i<lines.length;i++) {
    const tailLine=lines[i].trim();
    if(!tailLine) continue;
    if(footer && npmTailRe.test(tailLine)) continue;
    if(footer) return null;
    footer=parseReviewFooterLine(tailLine);
    if(!footer) return null;
  }
  return footer;
}

function findPrevNonEmptyIndex(lines,fromIndex) {
  for(let i=fromIndex;i>=0;i--) {
    if(lines[i].trim()) return i;
  }
  return -1;
}

function parseReviewFooterLine(line) {
  if(reviewFooterPassRe.test(line)) return {state:'passed',exitCode:0};
  const failMatch=reviewFooterFailRe.exec(line);
  if(!failMatch) return null;
  const exitCode=parseNonNegInt(failMatch[1]);
  return exitCode!==null && exitCode>0?{state:'failed',exitCode}:null;
}

const diagStartLine='[Review] 诊断开始';
const diagEndLine='[Review] 诊断结束';
const diagPrefix='[Review] 诊断 ';

function parseReviewDiagnostics(priorLines) {
  let endIndex=-1;
  for(let i=priorLines.length-1;i>=0;i--) {
    const trimmed=priorLines[i].trim();
    if(!trimmed) continue;
    if(trimmed===diagEndLine) {endIndex=i;break;}
    if(reviewFooterFailRe.test(trimmed)) continue;
    return null;
  }
  if(endIndex<0) return null;
  let startIndex=-1;
  for(let i=endIndex-1;i>=0;i--) {
    const trimmed=priorLines[i].trim();
    if(trimmed===diagStartLine) {startIndex=i;break;}
    if(trimmed===diagEndLine || trimmed===reviewHeader || trimmed===omitted.trim()) return null;
  }
  if(startIndex<0) return null;
  if(priorLines.slice(startIndex,endIndex+1).join('\n').length>maxReviewDiagnostics) return null;

  const schedule=[];
  const windowsEvidence=[];
  const createStageDiag=()=>({sourceLabel:'',failures:[],errors:[],missingEvidence:''});
  const byStage={node:createStageDiag(),'windows-ui':createStageDiag()};
  let truncated=false;
  let windowsResults=null;

  for(let i=startIndex+1;i<endIndex;i++) {
    const line=priorLines[i].trim();
    if(!line.startsWith(diagPrefix)) return null;
    const body=line.slice(diagPrefix.length);
    if(body.startsWith('调度：')) {
      schedule.push('[组合测试包装器] '+body.slice(3).trim());
      continue;
    }
    const winSchedule=/^调度 windows-ui \[(stdout|stderr)\]：(.+)$/.exec(body);
    if(winSchedule) {
      schedule.push('['+winSchedule[1]+'] '+winSchedule[2].trim());
      continue;
    }
    const stageMeta=/^阶段 \d+\/2 (node|windows-ui)：状态 .+ · 来源 (stdout|stderr|stdout\+stderr|无输出|未运行)$/.exec(body);
    if(stageMeta) {
      if(byStage[stageMeta[1]].sourceLabel) return null;
      byStage[stageMeta[1]].sourceLabel=stageMeta[2].trim();
      continue;
    }
    const suiteResults=/^套件 windows-ui \[stdout\]：(.+)$/.exec(body);
    if(suiteResults) {
      if(windowsResults) return null;
      try {windowsResults=JSON.parse(suiteResults[1]);}
      catch {return null;}
      if(!Array.isArray(windowsResults)) return null;
      continue;
    }
    const winEv=/^证据 windows-ui \[(stdout|stderr)\]：(.+)$/.exec(body);
    if(winEv) {
      windowsEvidence.push('['+winEv[1]+'] '+winEv[2].trim());
      continue;
    }
    const failItem=/^失败 (node|windows-ui) \[(stdout|stderr)\]：(.+)$/.exec(body);
    if(failItem) {
      byStage[failItem[1]].failures.push('['+failItem[2]+'] '+failItem[3].trim());
      continue;
    }
    const errItem=/^报错 (node|windows-ui)：(.+)$/.exec(body);
    if(errItem) {
      byStage[errItem[1]].errors.push(errItem[2].trim());
      continue;
    }
    const missingItem=/^缺证据 (node|windows-ui)：(.+)$/.exec(body);
    if(missingItem) {
      byStage[missingItem[1]].missingEvidence=missingItem[2].trim();
      continue;
    }
    if(body==='提示：部分明细因长度上限已省略') {truncated=true;continue;}
    return null;
  }

  if(!byStage.node.sourceLabel || !byStage['windows-ui'].sourceLabel) return null;
  return {
    windowsResults,
    data:{
      schedule,
      windowsEvidence,
      node:byStage.node,
      windowsUi:byStage['windows-ui'],
      truncated,
    },
  };
}

function extractStageFailureReason(lines,stageId,exitCode,stageDiag=null) {
  const reasons=[];
  const seen=new Set();
  const pushReason=text=>{
    const clean=String(text || '').trim();
    if(!clean || seen.has(clean)) return;
    seen.add(clean);
    reasons.push(clean);
  };
  if(stageDiag) {
    for(const item of stageDiag.failures || []) {
      pushReason(item);
      if(reasons.length>=2) break;
    }
    if(reasons.length===0 || (stageId==='node' && reasons.length<2)) {
      for(const err of stageDiag.errors || []) {
        pushReason(err);
        if(reasons.length>=2) break;
      }
    }
  } else {
    const stagePrefix=stageId==='node'?'[Review] 阶段 1/2 ':'[Review] 阶段 2/2 ';
    for(const line of lines) {
      if(reasons.length>=2) break;
      if(line.startsWith(stagePrefix) && (line.includes('启动失败：') || line.includes('被信号终止：'))) {
        pushReason(line.slice(stagePrefix.length));
      } else if(stageId==='node') {
        const m=/^\s*✖\s+(.+)$/.exec(line);
        if(m && m[1].trim()!=='failing tests:') pushReason(m[1]);
      } else {
        const winFail=/^\[Windows UI\]\s+(.+?\.cjs\s+执行失败.*)$/.exec(line) ||
          /^([^\s]+\.cjs\s+·\s+(?:失败|中断|启动错误|未知)\s+·\s+退出码\s+.+)$/.exec(line);
        if(winFail) pushReason(winFail[1]);
      }
    }
  }
  const parts=[];
  if(Number.isInteger(exitCode)) parts.push('退出码 '+exitCode);
  if(reasons.length) parts.push(reasons.join('；'));
  else if(stageDiag?.missingEvidence) parts.push(stageDiag.missingEvidence);
  const summary=parts.join(' · ');
  return summary.length>240?summary.slice(0,237)+'...':summary;
}

function parseReviewSummaryLog(log) {
  if(typeof log!=='string' || !log) return null;
  const truncation=testLogTruncation(log);
  const region=truncation?log.slice(truncation.tailStart):log;
  const lines=region.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n');
  let headerIndex=-1;
  for(let i=lines.length-1;i>=0;i--) {
    if(lines[i]===reviewHeader) {headerIndex=i;break;}
  }
  if(headerIndex<0) return null;

  const priorLines=lines.slice(0,headerIndex);
  const parsedDiag=parseReviewDiagnostics(priorLines);
  // Older runs wrote the failure footer to stderr, so it can arrive before or inside the summary.
  const precedingIndex=findPrevNonEmptyIndex(lines,headerIndex-1);
  let earlyFooter=null;
  for(let i=0;!parsedDiag && i<headerIndex;i++) {
    const line=lines[i].trim();
    if(!reviewFooterFailRe.test(line) && !reviewFooterPassRe.test(line)) continue;
    if(i!==precedingIndex) return null;
    earlyFooter=parseReviewFooterLine(line);
    if(earlyFooter?.state!=='failed') return null;
  }

  let index=headerIndex+1;
  const summaryMatches=[];
  for(const pattern of [reviewNodeStageRe,reviewNodeStatsRe,reviewWinStageRe,reviewWinStatsRe]) {
    const possibleFooter=parseReviewFooterLine(lines[index]?.trim() ?? '');
    if(!parsedDiag && possibleFooter) {
      if(earlyFooter || possibleFooter.state!=='failed') return null;
      earlyFooter=possibleFooter;
      index++;
    }
    const match=pattern.exec(lines[index] ?? '');
    if(!match) return null;
    summaryMatches.push(match);
    index++;
  }
  const [nodeStageMatch,nodeStatsMatch,winStageMatch,winStatsMatch]=summaryMatches;
  const footer=parseReviewFooter(lines,index,earlyFooter);
  if(!footer) return null;

  const nodeState=stageState(nodeStageMatch[1],nodeStageMatch[3]);
  const nodeExitCode=nodeStageMatch[2]?parseNonNegInt(nodeStageMatch[2]):null;
  if(nodeState==='skipped' || !validStageExitCode(nodeState,nodeExitCode)) return null;

  const nodeStatsSkipped=Boolean(nodeStatsMatch[1]);
  if(nodeStatsSkipped) return null;
  let nodeCompleteStats=null;
  {
    const tests=parseNonNegInt(nodeStatsMatch[2]);
    const pass=parseNonNegInt(nodeStatsMatch[3]);
    const fail=parseNonNegInt(nodeStatsMatch[4]);
    const skipped=parseNonNegInt(nodeStatsMatch[5]);
    if(tests!==null && pass!==null && fail!==null && skipped!==null) {
      nodeCompleteStats={tests,pass,fail,skipped};
    }
  }

  const winState=stageState(winStageMatch[1],winStageMatch[3]);
  const winExitCode=winStageMatch[2]?parseNonNegInt(winStageMatch[2]):null;
  if(!validStageExitCode(winState,winExitCode)) return null;

  const winStatsSkipped=Boolean(winStatsMatch[1]);
  if((winState==='skipped')!==winStatsSkipped) return null;
  const winSuites=winStatsMatch[2]?parseNonNegInt(winStatsMatch[2]):null;

  if(footer.state==='passed') {
    if(nodeState!=='passed' || winState!=='passed') return null;
  } else {
    if(nodeState!=='failed' && winState!=='failed') return null;
    const expectedTotalExit=nodeState==='failed'?nodeExitCode:winExitCode;
    if(footer.exitCode!==expectedTotalExit) return null;
  }

  // Use the retained head for stage markers. Keep the omission marker in the
  // input so a suite summary split across the head and tail cannot validate.
  const context=truncation
    ? [...log.slice(0,truncation.headEnd).split(/\r\n|\r|\n/),'… 中间输出已省略 …',...priorLines]
    : priorLines;
  const breakdown=parsedDiag
    ? parseWindowsUiResults(parsedDiag.windowsResults || [],winSuites,winExitCode,true)
    : windowsUiBreakdown(context,winSuites,winExitCode);
  const nodeStage={
    id:'node',
    label:'npm test',
    state:nodeState,
    exitCode:nodeExitCode,
    completeStats:nodeCompleteStats,
    failureReason:nodeState==='failed'?extractStageFailureReason(context,'node',nodeExitCode,parsedDiag?.data.node):'',
  };
  const windowsUiStage={
    id:'windows-ui',
    label:'npm run test:windows-ui',
    state:winState,
    exitCode:winExitCode,
    suites:winSuites,
    ...(breakdown?{breakdown}:{}),
    failureReason:winState==='failed'?extractStageFailureReason(context,'windows-ui',winExitCode,parsedDiag?.data.windowsUi):'',
  };
  return {
    footer,
    node:nodeStage,
    windowsUi:windowsUiStage,
    stages:[nodeStage,windowsUiStage],
    ...(parsedDiag?{diagnostics:parsedDiag.data}:{}),
  };
}

function reviewReceiptSummary(record) {
  if(!record || record.kind!=='test' || record.workbenchTest!==true) return null;
  const validPassed=record.state==='passed' && record.exitCode===0;
  const validFailed=record.state==='failed' && Number.isSafeInteger(record.exitCode) && record.exitCode>0;
  if(!validPassed && !validFailed) return null;
  const isReviewScript=record.scriptId==='npm:test:review' ||
    (!record.scriptId && typeof record.command==='string' && record.command.trim()==='npm run test:review');
  if(!isReviewScript) return null;
  const summary=parseReviewSummaryLog(record.log);
  if(!summary || summary.footer.state!==record.state || summary.footer.exitCode!==record.exitCode) return null;
  return summary;
}

module.exports={maxLog,maxReviewDiagnostics,maxStderrLog,stderrHeadLimit,collectTestLog,excerptTestLog,testLogTruncation,parseReviewSummaryLog,reviewReceiptSummary,formatReviewWindowsCounts,parseWindowsUiResults};
