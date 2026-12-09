'use strict';

const {extractRoleMentions}=require('./mention-text.cjs');
const {compactReferenceEvidenceBlocks}=require('./evidence-block.cjs');

const mentions=(text,roles)=>extractRoleMentions(compactReferenceEvidenceBlocks(text),roles,{strict:true});

const continuationLead='(?:^|[。！？；;\\n]|[，,](?=\\s*请))\\s*(?:请\\s*)?(?:(?:(?:请|让|由)\\s*)?(?:[@＠][\\p{L}\\p{N}_-]+[\\s、，,]+|(?:开发|设计|前端|后端|全栈|架构|工程|测试|项目)(?:工程师|设计师|人员|经理)[\\s、，,]*))*(?:请\\s*)?(?:(?:(?:先|直接|实际)\\s*){0,2}(?:继续|接着|接续)\\s*(?:(?:先|直接|实际)\\s*){0,2}(?:在(?:当前)?[^。！？；;，,\\r\\n]{0,40}?(?:项目|目录|工作区|工作树|仓库)\\s*(?:(?:先|直接|实际)\\s*){0,2})?|(?:在(?:当前)?[^。！？；;，,\\r\\n]{0,40}?(?:项目|目录|工作区|工作树|仓库)\\s*)(?:(?:先|直接|实际)\\s*){0,2}(?:继续|接着|接续)\\s*(?:(?:先|直接|实际)\\s*){0,2})';
const continuationCodeTarget='(?:代码|源码|文件|脚本|配置|样式|接口|函数|方法|模块|组件|逻辑|实现|功能|特性|入口|路径|路由|页面|界面|弹窗|按钮|菜单|表单|列表|文案|标题|副标题|提示(?:语|文案|文字|内容|信息)?|标签|占位符|文档|注释|测试|单测|用例|日志|构建|依赖|补丁|问题|错误|报错|故障|异常|缺陷|漏洞|(?<![a-z])bug|[a-z0-9_.-]+\\.(?:cjs|mjs|js|ts|tsx|jsx|json|md|html|css|scss|less|py|yml|yaml|txt))';
const continuationExecutionTarget='(?:修复|修改|改动|变更|调整|重构|实现|开发|优化|更新)';
const continuationClauseEnd='\\s*(?:(?=[。！；;\\r\\n]|$)|(?=[，,][^。！？；;\\r\\n？?]*?(?:[。！；;\\r\\n]|$)))';
// Closed positive matcher for continuation edits: only allow unambiguous
// bare edit verbs or bounded software-engineering targets so open-ended
// analytical/ambiguous phrasing falls back to the 2.5.84 conservative path.
const continuationEditPattern=new RegExp(
  `${continuationLead}(?:`+
    `(?:修复|实施|实现|修改|写入|写到|写进|编辑|新增|创建|更新|添加)${continuationClauseEnd}|`+
    `(?:修复|实施|实现|修改|写入|写到|写进|编辑|新增|创建|更新|添加)(?!\\s*的)[^。！？；;，,\\r\\n？?]{0,40}?${continuationCodeTarget}${continuationClauseEnd}|`+
    `实施(?!\\s*的)[^。！？；;，,\\r\\n？?]{0,40}?${continuationExecutionTarget}${continuationClauseEnd}|`+
    `(?:修改|编辑|更新)(?!\\s*的)[^。！？；;，,\\r\\n？?的]{0,20}?方案(?:的)?\\s*分析${continuationClauseEnd}|`+
    `给(?:[^。！？；;，,\\r\\n？?]{1,40}?(?:添加|新增)(?!\\s*的)[^。！？；;，,\\r\\n？?]{0,30}?${continuationCodeTarget}|[^。！？；;\\r\\n？?]{1,160}?补(?:上)?(?:一个|个)?\\s*入口)${continuationClauseEnd}`+
  `)`,
  'iu',
);

const entryAssignment=/^\s*((?:[@＠][\p{L}\p{N}_-]+[\s、，,]+)*)(?:请\s*)?((?:[@＠][\p{L}\p{N}_-]+[\s、，,]+)*)/u;
const entryName='[\\p{L}\\p{N}·-]';
const entrySurface=`${entryName}{1,32}?(?:页面|页(?!面)|界面|列表|面板|菜单|弹窗|工具栏)`;
const entryQuantity='(?:(?:[一二两三四五六七八九十\\d]+|某)?[个项处]\\s*)?';
const entryTarget=`${entryQuantity}(?:\\uFFFC|${entryName}{1,40})\\s*入口`;
const genericEntryTarget=new RegExp(`^${entryQuantity}(?:该|此|相关|对应|现有|新的?|其他|任意|合适)?\\s*入口$`,'u');
const nonProductEntry=/(?:方案|计划|建议|方向|分析|讨论|解释|设计|文档|文件|证据|回执|示例|原文)/u;
const uiEntryEditPattern=new RegExp(
  `^(?:(?:在${entrySurface}(?:内|中|上)?\\s*(?:新增|添加|补齐)\\s*|`+
  `为${entrySurface}\\s*(?:新增|添加|补齐)\\s*|补齐\\s*${entrySurface}的?(?!的))(?<target>${entryTarget})|`+
  `补齐\\s*${entryName}{0,32}浏览器验收的(?<browserTarget>(?:修正|复测)入口))${continuationClauseEnd}`,
  'u',
);

function explicitlyRequestsUiEntry(text) {
  // Keep quoted labels as data. Match only a direct assignment at the start.
  const labels=new Map();
  const instruction=text.replace(permissionQuotes,(label,index)=>{
    labels.set(index,label.slice(1,-1));
    return '\uFFFC'+' '.repeat(label.length-1);
  });
  const [lead,before,after]=entryAssignment.exec(instruction);
  if(!/[@＠](?:开发工程师|developer)(?=[\s、，,])/iu.test(after || before)) return false;
  const edit=uiEntryEditPattern.exec(instruction.slice(lead.length));
  if(!edit) return false;
  // The surface identifies where the edit goes. Filter only the deliverable.
  const target=edit.groups.target ?? edit.groups.browserTarget;
  const label=labels.get(lead.length+edit[0].indexOf('\uFFFC'));
  const purpose=target.replace('\uFFFC',label ?? '');
  return !genericEntryTarget.test(purpose) && !nonProductEntry.test(purpose);
}

const boardDisplayResult='(?:原因|状态|进度)';
const boardDisplayDetail='[^\\s。！？；;，,？?\\r\\n\\uFFFC][^。！？；;，,？?\\r\\n\\uFFFC]{0,79}?';
const boardDisplayEditPattern=new RegExp(
  `^(?:请\\s*)?(?:(?:先|直接)\\s*)?(?:完善|优化)(?:一下|下)?\\s*(?:当前|现有|项目的?)?\\s*(?:AgentDeck\\s*)?(?:任务)?看板\\s*[。．，,]?\\s*`+
  `(?:并\\s*)?(?:让|使)(?:任务)?看板\\s*(?:在\\s*${boardDisplayDetail}时\\s*)?`+
  `(?:(?:直接|能够|能|可以)\\s*)*(?:显示|展示|呈现)\\s*${boardDisplayDetail}${boardDisplayResult}${continuationClauseEnd}`,
  'iu',
);
const ambiguousBoardEdit=/(?:如果|若|倘若|假如|假设|只要|只有|除非|确认|批准|审批|同意|是否|能否|可否|要不要|怎么|如何|为什么|吗|方案|思路|示例|例子|讨论)/u;
const boardDisplayTail=/^(?:覆盖失败待处理和待验收|便于从失败待处理和待验收入口定位步骤|分工顺序：开发完成后再审查)$/u;

function explicitlyRequestsBoardEdit(text) {
  const instruction=text.replace(permissionQuotes,'\uFFFC');
  if (/[？?]/u.test(instruction)) return false;
  const [lead,before,after]=entryAssignment.exec(instruction);
  const assigned=after || before;
  if (!/[@＠](?:开发工程师|developer)(?=[\s、，,])/iu.test(assigned) ||
      !/[@＠](?:审查员|审查角色|reviewer)(?=[\s、，,])/iu.test(assigned)) return false;
  const request=instruction.slice(lead.length);
  const edit=boardDisplayEditPattern.exec(request);
  if (!edit || ambiguousBoardEdit.test(edit[0])) return false;

  // Unknown trailing clauses can qualify the edit or defer authorization.
  let reviewerOnly=false;
  for (const {0:raw} of request.slice(edit[0].length).matchAll(/[^。！？；;，,\r\n]+/gu)) {
    const clause=raw.trim();
    if (!clause || boardDisplayTail.test(clause) || workbenchTestTail.test(clause)) continue;
    if (!isSingleReviewerConstraintClause(clause,{explicitReadOnly:true})) return false;
    reviewerOnly=true;
  }
  return reviewerOnly;
}

function explicitlyRequestsEdit(text) {
  const instruction=text.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"\r\n]*"|\x60[^\x60\r\n]*\x60/gu,' ');
  if (/(?:^|[。！？；;\n]|[，,](?=\s*请))\s*(?:请\s*)?(?:(?:(?:请|让|由)\s*)?(?:[@＠][\p{L}\p{N}_-]+[\s、，,]+|(?:开发|设计|前端|后端|全栈|架构|工程|测试|项目)(?:工程师|设计师|人员|经理)[\s、，,]*))*(?:请\s*)?(?:在(?:当前)?[^。！？；;，,\r\n]{0,40}?(?:项目|目录|工作区|工作树|仓库)\s*)?(?:(?:先|直接|实际)\s*)*(?:修复|实施|实现|修改|写入|写到|写进|编辑|新增|创建|更新|添加|给(?:[^。！？；;，,\r\n]{1,40}?(?:添加|新增)|[^。！？；;\r\n]{1,160}?补(?:上)?(?:一个|个)?\s*入口))/u.test(instruction)
    || /请[^。！？；;，,\r\n]{1,60}?并(?:写入|写到|写进|落盘)/u.test(instruction)) {
    return true;
  }
  return continuationEditPattern.test(instruction) || explicitlyRequestsUiEntry(text) || explicitlyRequestsPlannedEdit(instruction);
}

const quotedText=/「[^」\r\n]*」|『[^』\r\n]*』|“[^”\r\n]*”|"[^"\r\n]*"|\x60[^\x60\r\n]*\x60/gu;
const permissionQuotes=new RegExp(quotedText.source+String.raw`|‘[^’\r\n]*’|'[^'\r\n]*'`,'gu');
const proposalDeliverable='(?:(?:一份|一个|一版|个)\\s*)?(?:(?:详细|技术|实施|设计|修复|迁移|执行|改造|初步)(?:的)?\\s*)*(?:方案|计划)';
const proposalDeliveryVerb='(?:交付?|提交|撰写|编写|写|给出|给|提供|出)';
const proposalConfirmation='(?:等(?:待)?|待)\\s*(?:我(?:们)?|用户|审批人)?\\s*(?:确认|批准|审批)';
const deferredImplementation=/^(?:(?:先|暂时)\s*(?:别|不要|不)|暂不|暂缓)\s*(?:做|实施|实现|开发|修改|改动|修复|新增|添加|补齐|写入|执行)(?:\s*(?:这项|本项|上述|该)(?:任务|改动|工作))?$/u;
const implementationAfterConfirmation=new RegExp(
  `^${proposalConfirmation}\\s*(?:之后|后)?\\s*(?:再|才)\\s*(?:实施|实现|开发|修改|改动|修复|新增|添加|补齐|写入|执行)(?:\\s*(?:这项|本项|上述|该)(?:任务|改动|工作))?$`,
  'u',
);
const proposalOnlyPhrase=new RegExp(
  `^(?:只|仅)(?:需要|需|要|能|可)?\\s*(?:${proposalDeliveryVerb}\\s*${proposalDeliverable}|讨论(?:\\s*${proposalDeliverable})?)`+
  `(?:\\s*(?:即可|${proposalConfirmation})|\\s*(?:并且?|然后|再)\\s*(?:实施|实现|开发|修改|修复|执行)[^？?]*)?$`,
  'u',
);
const proposalFirstPhrase=new RegExp(
  `^先\\s*(?:${proposalDeliveryVerb}|讨论)\\s*${proposalDeliverable}`+
  `(?<confirmation>\\s*${proposalConfirmation}(?:\\s*后?\\s*再(?:实施|开发|修改|修复|执行))?)?$`,
  'u',
);
const plannedEditPattern=new RegExp(
  `^先\\s*${proposalDeliveryVerb}\\s*${proposalDeliverable}\\s*[，,]?\\s*`+
  `(?:然后|接着|随后|再)\\s*(?:实施|实现|修改|修复)`+
  `(?:[^。！？；;，,\\r\\n？?]{0,40}?(?:改动|${continuationCodeTarget}))?${continuationClauseEnd}`,
  'u',
);
const proposalScope=/^(?:请\s*)?(?:(?:本轮|本次|整轮|这次|此轮|全程)\s*(?:[：:]\s*)?)?(?:(?:[@＠]?(?:开发工程师|开发职位|开发角色|开发|全员|全体|所有人)|[@＠]developer)\s*)?(?:(?:本轮|本次|整轮|这次|此轮|全程)\s*(?:[：:]\s*)?)?(?:(?:都|均|一律|请)\s*)?/iu;

function proposalRoleRestriction(body) {
  const action=body.replace(/^(?:本轮|本次|整轮|这次|此轮|全程)\s*(?:请\s*)?/u,'');
  return proposalOnlyPhrase.test(action) || proposalFirstPhrase.test(action);
}

function explicitlyRequestsPlannedEdit(text) {
  const [lead,before,after]=entryAssignment.exec(text);
  return /[@＠](?:开发工程师|developer)(?=[\s、，,])/iu.test(after || before) &&
    plannedEditPattern.test(text.slice(lead.length));
}

function hasRoundImplementationLimit(text) {
  const visible=text.replace(permissionQuotes,'\uFFFC');
  const clauses=[...visible.matchAll(/([^。！？；;，,\r\n？?]+)([？?]?)/gu)];
  return clauses.some(([,raw,question],index)=>{
    if(question) return false;
    const clause=raw.trim().replace(/^(?:[@＠][\p{L}\p{N}_-]+[\s、]+){2,}/u,'').replace(reviewerLead,'');
    const scoped=clause.replace(proposalScope,'');
    if(proposalOnlyPhrase.test(scoped) || scoped==='禁改' ||
      deferredImplementation.test(scoped) || implementationAfterConfirmation.test(scoped)) return true;
    const joined=clause.match(/(?:并且?|但(?:是)?)\s*((?:(?:本轮|本次|整轮|这次)\s*(?:[：:]\s*)?)?(?:只|仅).+)$/u);
    if(joined && proposalOnlyPhrase.test(joined[1].replace(proposalScope,''))) return true;
    const first=proposalFirstPhrase.exec(scoped);
    if(!first) return false;
    const next=clauses[index+1]?.[1].trim() ?? '';
    return Boolean(first.groups.confirmation) ||
      !/^(?:然后|接着|随后|再)\s*(?:实施|实现|开发|修改|改动|修复|写入|执行|做完)/u.test(next);
  });
}

const textItem=/(?:提示(?:语|信息|文案|文字|内容)?|文案|副标题|标题|说明|标签|文字|句子|段落)$/u;
const editItem=/^(?:修复|修改|改动|更改|更新|替换|编辑|调整|改写|重写|重构|删除|移除|改(?!完|好|后))\s*(.+?)(?:\s*(?:改[成为]|[成为])\s*\uFFFC)?$/u;
const editTo=/^(?:把|将)\s*(.+?)\s*(?:改[成为]|修改为|换成|换为|替换为|更新为)\s*\uFFFC$/u;
const editProhibition=/(?:不要|不得|严禁|禁止|不用|暂不|不允许|不能|不准|不应该|不应|不许|不可以|不可|无权|(?<![分特个识辨鉴甄区类级性差])别)(?:现在|当前|直接|实际|任何|一切|\s)*(?:修改|改动|变更|更改|编辑|写入|实施|落盘|(?:改|动|写)(?:(?:任何|项目|源代码?|代码)?文件|(?:任何|项目|源)?代码)|对(?:当前|本|此|任何|项目|源代码?|代码)*文件(?:做|作|进行)(?:任何|一切)?(?:修改|改动|变更|更改|编辑))/u;
const preserveItem=/^(?:(?:不要|不得|禁止|别|不能|不准)\s*(?:修改|改动|变更|更改|编辑)\s*(.+)|(.+?)\s*(?:不要|不得|禁止|别|不能|不准)\s*(?:修改|改动|变更|更改|编辑))$/u;
const generalLocation=/^(?:(?:本|此|该|这个)?(?:页面|前端|项目|工作区|工作树|仓库|网站|系统|界面|产品|商城|商品搜索|搜索|查询))(?:里面?|内(?:部)?|中|上)?$/u;
const namedRegion=/(?:页面?|界面|区(?:域|块)?|模块|面板|窗口|组件|板块|栏目|列表)(?:里面?|内(?:部)?|中|上|处)?$/u;
const compoundEdit=/(?:并且?|也|再|同时|顺便|顺手|一并|接着|然后|随后|最后|另外)\s*(?:[：:]\s*)?(?:请\s*)?(?:把|将|修复|修改|改动|更改|更新|替换|编辑|调整|改写|重写|重构|删除|移除|改|写入|实施|新增|添加)/u;
const verificationClause=/^(?:由|让|交给)?\s*(?:[@＠]?(?:审查员|验收员|质检员|质检同事|同事)\s*)?(?:只读\s*)?(?:验证|核对|检查|审查|复核|验收)(?:\s*(?:结果|改动|交付|文案|(?:[一二三四五六七八九十两\d]+项)?测试))?$/u;
const textValueClause=/^([\p{Script=Han}]{1,48})的目标(?:文案|文字|内容)(?:是|为)\s*\uFFFC$/u;
const allowedContext=/^(?:保持原文|保持原样|禁止二次委派)$/u;

function textItemScope(value,{preserving=false}={}) {
  const target=value.replace(/\s+/gu,'').replace(/^(?:那句|那条|那段)/u,'');
  const subject=target.replace(textItem,'').replace(/(?:时)?的$/u,'');
  if(subject===target || !/^[\p{Script=Han}a-z\d_.-]{1,48}$/iu.test(subject) ||
    /任何|任意|所有|全部|部分|其余|其他|原来|原有|当前|现有|上述|本轮|本次|这次|全局|整轮|整个|这[句条段处里些]|那[句条段处里些]|有关|相关|和|及|与/u.test(subject) ||
    /^(?:某?[一二三四五六七八九十两\d]*[句条段处个]|该|原)$/u.test(subject) || generalLocation.test(subject) ||
    (preserving && namedRegion.test(subject.replace(textItem,'')))) return '';
  return subject.toLowerCase()
    .replace(/^(?:(?:商品)?搜索|查询)的?/u,'')
    .replace(/(?:没有|未找到|查不到|找不到|搜不到|无)(?:匹配)?(?:结果|商品)(?:时)?|空结果/u,'空结果')
    .replace(/网络(?:连接)?(?:失败|错误|异常)/u,'网络异常')
    .replace(/的/gu,'');
}

// Remove only prohibitions that already affect permissions and refer to a
// separate named item. The dispatcher receives the untouched request.
function scopeContentPreservation(text) {
  if(text.includes('\uFFFC')) return text;
  const visible=text.replace(quotedText,quote=>'\uFFFC'+' '.repeat(quote.length-1));
  const edits=[], preserved=[];
  for(const {0:clause,index} of visible.matchAll(/[^。！？；;，,、\r\n]+/gu)) {
    const instruction=clause.trim().replace(/^(?:[@＠][\p{L}\p{N}_-]+\s+)*(?:(?:但是?|并且?|同时|另外|此外|然后|随后|最后|接着|改完后?|完成后|顺便|顺手|一并|还|也|再|请)\s*(?:[：:]\s*)?)*/u,'');
    if(compoundEdit.test(instruction)) return text;
    if(allowedContext.test(instruction) || verificationClause.test(instruction)) continue;
    const textValue=textValueClause.exec(instruction);
    if(textValue && edits.some(edit=>edit.scope===textItemScope(textValue[1]+'提示'))) continue;
    const keep=preserveItem.exec(instruction);
    if(keep && editProhibition.test(instruction)) {
      const target=keep[1] ?? keep[2];
      // A second restriction can be captured as part of an apparent item name.
      if(reviewOnly(target,{allowContentPreservation:false})) return text;
      preserved.push({index,length:clause.length,scope:textItemScope(target,{preserving:true})});
      continue;
    }
    // Only interpret a request whose remaining clauses each have a known purpose.
    // A later instruction in another form might change a protected item.
    const edit=editTo.exec(instruction) || editItem.exec(instruction.replace(/^(?:只|仅|直接|实际|先)\s*/u,''));
    const scope=edit && textItemScope(edit[1]);
    if(!scope) return text;
    edits.push({index,scope});
  }
  const [edit]=edits;
  if(!edit || edits.some(other=>other.scope!==edit.scope)) return text;
  let scoped=text;
  for(const {index,length,scope} of preserved.reverse()) {
    if(scope && edit.index<index && !edit.scope.includes(scope) && !scope.includes(edit.scope)) {
      scoped=scoped.slice(0,index)+' '.repeat(length)+scoped.slice(index+length);
    }
  }
  return scoped;
}

const reviewerSubject=/^(?:[@＠]?(?:审查员|审查角色)|[@＠]reviewer(?![a-z0-9_]))/iu;
const reviewerLead=/^(?:(?:并且?|而且|同时|另外|此外|注意|其中|但是|但|不过|而|且|最后|然后|随后|完成后|再|请|让|由|交给|交由|并)\s*(?:[：:]\s*)?)*/u;
const reviewerProhibitVerb=/^(?:(?:仍|依然|仍然|还|也)\s*)*(?:不要|不得|禁止|不用|暂不|不允许|不能|不准|不可|别)\s*(?:直接|实际|自行|任意|任何|\s)*(?:(?:修改|改动|变更|更改|编辑|写入|落盘)(?:\s*(?:任何|项目|当前|本|此|源代码?|代码)*\s*(?:文件|代码|内容))?|(?:改|动|写)(?:(?:任何|项目|当前|本|此|源代码?|代码)*文件|代码)|对(?:当前|本|此|任何|项目|源代码?|代码)*文件(?:做|作|进行)(?:任何|一切)?(?:修改|改动|变更|更改|编辑))$/u;
const advisoryAction='(?:(?:给|给出|提|提出|出|提供)\\s*(?:一个|一版|一点|些|个)?\\s*(?:解决)?(?:建议|意见|方案|计划|结论|答复|回复|说明|思路|看法|方向)|(?:告诉|告知|回复|答复)\\s*(?:我|我们|用户)?\\s*(?:一下|下)?\\s*(?:原因|情况|问题|现状|结论|思路|方向|看法|建议)?|(?:说明|解释|阐明)\\s*(?:一下|下)?\\s*(?:原因|情况|问题|现状|背景|差异|影响|方案|思路)?|(?:回答|解答)(?:\\s*(?:问题|用户|即可))?|(?:列出|列举|总结|汇总|归纳)\\s*(?:当前|现有|本轮|上述)?\\s*(?:问题|原因|风险|现状|建议|意见|方案|结论|要点|情况|思路)?)';
const reviewerAdvisoryCompound=new RegExp(`^(?:(?:仍|依然|仍然|还|也)\\s*)*(?:只|仅)(?:能|可|许|准|需|需要|允许|可以|做|进行)?\\s*${advisoryAction}(?:\\s*(?:并且|并|以及|和|与|及)\\s*(?:${advisoryAction}|建议|意见|方案|计划|结论|答复|回复|说明|思路|看法|方向|原因|问题|风险)){1,3}$`,'u');
const reviewerEvidenceAdverbial='(?:(?:依据|根据|结合|基于|按照|按|对照|参照)\\s*(?:(?:(?:工作台|项目|审查前|自动|最新|新|实际|真实|本轮|本次|上述)(?:的)?\\s*){0,3}(?:测试|验证|验收|补测)(?:的)?\\s*(?:回执|结果|输出|报告|日志)|(?:(?:工作台|项目|审查前|自动补测|补测|最新|新|实际|真实)(?:的)?\\s*){1,3}回执|工作台(?:的)?\\s*(?:(?:最新|新|实际|真实|本轮|本次)(?:的)?\\s*)?(?:结果|输出|报告|日志)))';
const generalRestrictiveAdverbial='(?:(?:依据|根据|结合|基于|按照|按|对照|参照|针对|就)\\s*(?:(?!(?:修改|改动|修复|编辑|写入|实现|实施|更新|新增|添加|创建|删除|移除|改|写|并|且|后|再|然后))[^。！？；;，,、\\r\\n]){1,20}\\s*)';
const runTestOnlyAction='(?:(?:跑|运行|执行|做|进行|负责)\\s*(?:一下|下)?\\s*(?:(?:当前|现有|本次|本轮|项目|相关|指定|特定|某个|这个|该|单元|集成|回归|全部|所有|构建|部署|发布|检查|验证|npm|ci)\\s*)*(?:测试|单测|用例|脚本|命令|部署|发布|构建|打包|ci|流水线|验证|检查)|(?:负责\\s*)?(?:部署|发布|构建|打包|ci|流水线))';
const explicitRoleOrAllSubject='(?:[@＠][\\p{L}\\p{N}_-]{1,30}|(?:(?:本轮|本次|此轮|当前|整轮|全程)\\s*)?(?:全体(?:职位|角色|成员|人员)?|全员|所有人|全部人|(?:所有|全部|每个|各个|各)(?:职位|角色|成员|人员|工程师)|(?:开发|研发|前端|后端|全栈|架构|设计|交互设计|测试|运维|项目|产品|工程)(?:工程师|设计师|人员|经理|职位|角色)|工程师|设计师|开发职位|开发角色))';
const reviewerEvidenceAction='(?:(?:审查|验收|检查|核对|查看|复核|审阅|核查|验证)(?:\\s*(?:当前|现有|本次|本轮|上述|所有|相关|已知|这个|该|实际|最终|测试|验证)?\\s*(?:代码|源码|项目|文件|改动|修改|交付|结果|问题|原因|日志|错误|报错|故障|异常|缺陷|风险|配置|连接|输出|回执|结论|状态|实现))?(?:\\s*即可)?)';
const reviewerEvidenceReadOnlyPhrase=new RegExp(`^(?:(?:请|应|应该|应当|需|需要|须|必须|要|仍|依然|仍然|继续|始终|一律)\\s*)*(?:${reviewerEvidenceAdverbial}\\s*(?:(?:保持|使用|沿用|保留|维持|处于|按|为|是)\\s*)?(?:只读(?:\\s*${reviewerEvidenceAction})?|(?:只|仅)(?:允许|需要|需|能|可|许|要|准|准许|可以|限于|限|做|进行)?\\s*(?:只读\\s*)?${reviewerEvidenceAction})|(?:(?:保持|使用|沿用|保留|维持|处于|按|为|是)\\s*)?(?:只读(?:权限|模式)?(?:\\s*(?:并|并且|且))?|(?:只|仅)(?:允许|需要|需|能|可|许|要|准|准许|可以|限于|限|做|进行)?)\\s*${reviewerEvidenceAdverbial}\\s*${reviewerEvidenceAction})$`,'u');
const reviewerReadOnlyPhrase=new RegExp(`^(?:(?:仅|只|应|应该|应当|需|需要|须|必须|要|仍|依然|仍然|继续|始终|一律)\\s*)*(?:(?:保持|使用|沿用|保留|维持|处于|按|为|是)\\s*)?(?:(?:原有|既有|原|当前)\\s*)?(?:只读(?:权限|模式)?|查看权限|仅查看(?:\\s*[/／]\\s*只读)?|(?:只|仅)(?:允许|需要|需|能|可|许|要|准|准许|可以|限于|限|做|进行)?\\s*(?:(?:审查|验收|检查|核对|查看|阅读|读取|查阅|检视|浏览|复核|排查|调查|诊断|审阅|梳理|定位|核查|看(?!到|见)|读)(?:\\s*(?:当前|现有|本次|本轮|上述|所有|相关|已知|这个|该)?\\s*(?:代码|源码|项目|文件|改动|交付|结果|问题|原因|日志|错误|报错|故障|异常|缺陷|风险|配置|连接|输出|回执))?|${advisoryAction})|只读(?:审查|验收|检查|核对|查看|复核))$`,'u');
const directedEditProhibition=/(?:禁止|不允许|不准|不可|不能|不应该|不应)\s*[@＠]?[\p{L}\p{N}_-]{1,20}\s*(?:直接|自行)?\s*(?:修改|改动|变更|更改|编辑|写入|落盘|(?:改|动|写)(?:(?:任何|项目|源代码?|代码)?文件|代码))/u;
const currentImplementationCheck=/((?:^|[。！？；;，,：:\r\n「『“"（(]|但|因为|由于)\s*(?:当前|现有)实现\s*)(?:只|仅)(?=\s*检查)/gu;
const inheritedRoleRestriction=/(?:^|[。！？；;，,\r\n])\s*(?:而|并且?|同时|另外|此外|且)?\s*[@＠]?[\p{L}\p{N}_-]{1,40}\s*(?:(?:也|亦|同样|均|都|一律)\s*(?:一样|如此|相同|受限|只读|保持只读|保持一致|一致|照此|按此|遵循|遵守|适用|继承|沿用|不应|不应该|不可|不能|不得|不许|不准|无权)|(?:同理|同上|亦然|照此|按此(?:执行|办理|处理|约束|限制)?|保持一致|(?:与|跟|和)(?:审查员|审查角色|其|此|上述)(?:一样|一致|相同)|(?:遵循|遵守|适用|继承|沿用|受)(?:同样|相同|同等|一致|上述|该|此)?(?:限制|约束|权限|规则|要求)))/u;
const otherRoleRestriction=new RegExp(`(?:^|[。！？；;，,\\r\\n])\\s*(?:而|并且?|同时|另外|此外)?\\s*[@＠]?[\\p{L}\\p{N}_-]{1,30}\\s*(?:(?:也|亦|同样|均|都|一律)\\s*)?(?:(?:只|仅)(?:能|可|许|准|要|需|需要|允许|可以|限于|限|做|进行)?\\s*(?:${generalRestrictiveAdverbial})?(?:查看|检查|核对|阅读|读取|查阅|检视|浏览|复核|审查|排查|调查|诊断|审阅|梳理|定位|核查|验证|看(?!到|见)|读|分析|${advisoryAction}|${runTestOnlyAction})|(?:${generalRestrictiveAdverbial})(?:(?:保持|使用|沿用|保留|维持|处于|按|为|是)\\s*)?(?:只读|(?:只|仅)(?:能|可|许|准|要|需|需要|允许|可以|限于|限|做|进行)?\\s*(?:查看|检查|核对|阅读|读取|查阅|检视|浏览|复核|审查|排查|调查|诊断|审阅|梳理|定位|核查|验证|看(?!到|见)|读|分析|${advisoryAction}|${runTestOnlyAction}))|(?:不要|别|勿|严禁|禁止|不得|不能|不可|不允许|不许|不准|不应|不应该|无权|避免)\\s*(?:直接|自行|任何|额外)?\\s*(?:写|改|动|修改|编辑|变更|落盘)|(?:没有|无|不具备|不拥有)\\s*(?:写|写入|修改|编辑)(?:权限|能力))`,'iu');

function scopeReviewerConstraints(text) {
  if(!explicitlyRequestsEdit(text) && !explicitlyRequestsBoardEdit(text)) return {text,restrictedRoleIds:[]};
  const restricted=new Set();
  let next=text;
  const spans=[];
  for(const {0:clause,index} of text.matchAll(/[^。！？；;，,\r\n]+/gu)) {
    const trimmed=clause.trim();
    if(!trimmed || /["“”'‘’「」『』`]/u.test(trimmed)) continue;
    const withoutLead=trimmed.replace(reviewerLead,'');
    const directed=withoutLead.match(/^(禁止|不允许|不准|不能)\s*([@＠]?(?:审查员|审查角色)|[@＠]reviewer(?![a-z0-9_]))\s*(.+)$/iu);
    if(directed) {
      const restriction=(directed[1]+directed[3]).replace(/\s*或\s*(?:自行)?(?:运行|执行|启动)(?:项目)?(?:测试|验证|命令)\s*$/u,'');
      if(reviewerProhibitVerb.test(restriction)) {restricted.add('reviewer');spans.push({index,length:clause.length});}
      continue;
    }
    const subject=reviewerSubject.exec(withoutLead);
    if(!subject) continue;
    const leadPart=trimmed.slice(0,trimmed.length-withoutLead.length);
    if(/(?:如果|若|倘若|假如|假设|只要|只有|除非|无论|不管|即使|哪怕|不是|并非|并不|未必|可能|是否|能否|显示|提示|报错|日志|输出|原文|标题|文案|写着|写道|除|除了|非|包括|连同|连|和|与|及|以及|跟|同|、|\/)/u.test(leadPart)) continue;
    const body=withoutLead.slice(subject[0].length).trim();
    if(!body || /^(?:[和与及跟同、/]|以及|等|以外|之外|都|均|一律|全部|一起|共同)/u.test(body)) continue;
    const advisoryCompound=reviewerAdvisoryCompound.test(body);
    if(/[和与及跟同、/]/u.test(body.replace(/仅查看\s*[/／]\s*只读/gu,'')) && !advisoryCompound) continue;
    const writeRestriction=body.replace(/\s*或\s*(?:自行)?(?:运行|执行|启动)(?:项目)?(?:测试|验证|命令)\s*$/u,'');
    if(reviewerProhibitVerb.test(writeRestriction) || reviewerReadOnlyPhrase.test(body) || reviewerEvidenceReadOnlyPhrase.test(body) ||
        proposalRoleRestriction(body) || advisoryCompound) {
      restricted.add('reviewer');
      spans.push({index,length:clause.length});
    }
  }
  for(const {index,length} of spans.reverse()) {
    next=next.slice(0,index)+' '.repeat(length)+next.slice(index+length);
  }
  return {text:next,restrictedRoleIds:[...restricted]};
}

// Scope literal UI copy targets only for permission evaluation so that
// role-mention extraction in mention-text.cjs evolves independently.
function scopeLiteralTargets(text) {
  const target=/((?:文案|标题|副标题|按钮文字|标签|提示语|提示文案|提示文字|提示内容|消息|说明|文字|内容)\s*(?:修改为|更改为|替换为|更新为|设置为|改为|改成|换成|设为|写为|写成)\s*)(「[^」\r\n]*」|『[^』\r\n]*』|“[^”\r\n]*”|"[^"\r\n]*"|\x60[^\x60\r\n]*\x60)/gu;
  return text.replace(target,(match,lead,literal,index,source)=>{
    // A later instruction may adopt the literal as a rule rather than data.
    if(/(?:按(?:照)?|根据|依照|依循|照着|参照|遵照|遵从|遵守|遵循)\s*(?:此|该|这|那|上述|前述|以上|上面|刚才|文案|标题|内容|提示|字面|文字|它|其)|依此|照此|以(?:此|该|这|那|上述|前述|以上|上面|刚才|文案|标题|内容|提示|字面|文字).{0,8}为准|(?:并|请|必须|应当|严格)\s*(?:严格)?(?:执行|遵守|遵循|遵照|遵从)(?=\s*[。！？；;，,]|\s*$)|(?:这|该|此).{0,8}(?:是|作为|当作)(?:权限|规则|要求|限制|约束)|(?:作为|当作).{0,6}(?:权限|规则|要求|限制|约束)|(?:这|该|此)(?:条|个|项)?(?:规则|权限|要求)|执行.{0,6}(?:规则|要求)/u.test(source.slice(index+match.length))) return match;
    return lead+' '.repeat(literal.length);
  });
}

function isSingleReviewerConstraintClause(clause,{explicitReadOnly=false}={}) {
  const withoutLead=clause.replace(reviewerLead,'');
  const leadPart=clause.slice(0,clause.length-withoutLead.length);
  if(/(?:如果|若|倘若|假如|假设|只要|只有|除非|无论|不管|即使|哪怕|不是|并非|并不|未必|可能|是否|能否|显示|提示|报错|日志|输出|原文|标题|文案|写着|写道|除|除了|非|包括|连同|连|和|与|及|以及|跟|同|、|\/)/u.test(leadPart)) return false;
  const directed=withoutLead.match(/^(禁止|不允许|不准|不能)\s*([@＠]?(?:审查员|审查角色)|[@＠]reviewer(?![a-z0-9_]))\s*(.+)$/iu);
  if(directed && reviewerProhibitVerb.test(directed[1]+directed[3])) return true;
  const subject=reviewerSubject.exec(withoutLead);
  if(!subject) return false;
  const body=withoutLead.slice(subject[0].length).trim();
  if(!body || /^(?:[和与及跟同、/]|以及|等|以外|之外|都|均|一律|全部|一起|共同)/u.test(body)) return false;
  const advisoryCompound=!explicitReadOnly && reviewerAdvisoryCompound.test(body);
  if(/[和与及跟同、/]/u.test(body.replace(/仅查看\s*[/／]\s*只读/gu,'')) && !advisoryCompound) return false;
  return reviewerProhibitVerb.test(body) || reviewerEvidenceReadOnlyPhrase.test(body) ||
    (reviewerReadOnlyPhrase.test(body) && (!explicitReadOnly || /只读|查看权限/u.test(body))) ||
    (!explicitReadOnly && proposalRoleRestriction(body)) || advisoryCompound;
}

const workbenchTestTail=/^(?:(?:项目|相关)?(?:测试|验证)(?:由|交由|交给)工作台(?:自动)?(?:执行|运行)|(?:由|交由|交给)工作台(?:自动)?(?:执行|运行)(?:项目|相关)?(?:测试|验证)|工作台(?:负责|执行|运行)(?:项目|相关)?(?:测试|验证))$/u;

// Narrow, isolated positive matcher for standalone UI-copy assignment requests
// without changing the general 2.5.77 permission classifier.
function isolatedUiCopyEdit(text) {
  const quote=/「[^」\r\n]*」|『[^』\r\n]*』|“[^”\r\n]*”|"[^"\r\n]*"|‘[^’\r\n]*’|'[^'\r\n]*'|\x60[^\x60\r\n]*\x60/gu;
  const withPlaceholder=String(text ?? '').replace(quote,'\uFFFC');
  const orderLine='分工顺序：开发完成后再审查。';
  const remaining=withPlaceholder.split(/\r?\n/).filter(line=>{
    const trimmed=line.trim();
    if(!trimmed || trimmed===orderLine) return false;
    return !/^(?:[@＠][\p{L}\p{N}_-]+(?:\s+[@＠][\p{L}\p{N}_-]+)*)$/u.test(trimmed);
  }).join('\n');
  const clauses=[];
  for(const {0:raw} of remaining.matchAll(/[^。！？；;，,\r\n]+([。！？；;，,\r\n]*)/gu)) {
    const trimmed=raw.trim();
    if(!trimmed) continue;
    if(/[？?]/u.test(trimmed)) return null;
    clauses.push(trimmed.replace(/[。！？；;，,]+$/u,'').trim());
  }
  if(!clauses.length) return null;
  const uiCopyClause=/^(?:(?:[@＠][\p{L}\p{N}_-]+\s*)+)?(?:(?:请|让|由)\s*(?:(?:[@＠][\p{L}\p{N}_-]+\s*)+)?(?:(?:把|将)\s*)?|(?:(?:再|然后|随后|接着|并|最后)\s*)*(?:把|将)\s*)(?:(?:界面|页面|弹窗|错误|报错|空状态|按钮|默认|占位|目标|显示)\s*)?(?:提示(?:文案|语|文字|内容|信息)?|文案|标题|副标题|按钮文字|占位符|标签|字样)\s*(?:修改为|更改为|替换为|更新为|设置为|调整为|变更为|改为|改成|换成|换为|设为|写为|写成)\s*\uFFFC$/u;
  const preCheckClause=/^(?:(?:[@＠][\p{L}\p{N}_-]+\s*)+)?(?:请\s*)?先(?:检查|查看|核对|确认)(?:当前|现有)?(?:页面|界面|代码|文案|实现|问题)?$/u;
  let hasUiCopyEdit=false;
  const restricted=new Set();
  for(let i=0;i<clauses.length;i++) {
    const clause=clauses[i];
    if(uiCopyClause.test(clause)) {
      if(!/(?:请|让|由|把|将)/u.test(clause)) return null;
      hasUiCopyEdit=true;
      continue;
    }
    if(!hasUiCopyEdit && preCheckClause.test(clause) && i+1<clauses.length && uiCopyClause.test(clauses[i+1])) {
      continue;
    }
    if(hasUiCopyEdit && workbenchTestTail.test(clause)) {
      continue;
    }
    if(hasUiCopyEdit && isSingleReviewerConstraintClause(clause)) {
      restricted.add('reviewer');
      continue;
    }
    return null;
  }
  return hasUiCopyEdit ? {reviewOnly:false,restrictedRoleIds:[...restricted]} : null;
}

function evaluateReviewOnly(text,{allowContentPreservation=true}={}) {
  text=compactReferenceEvidenceBlocks(text);
  // Proposal-only and deferred work stay read-only even when a concrete edit is named.
  if(hasRoundImplementationLimit(text)) return {reviewOnly:true,restrictedRoleIds:[]};
  const originalText=text;
  const restricted=new Set();
  if (allowContentPreservation) {
    const scopedRole=scopeReviewerConstraints(text);
    // A later subject may inherit the same prohibition without repeating it.
    // Keep the whole request restricted when that scope is not reviewer-only,
    // while avoiding false positives on descriptive "当前实现只检查..." text.
    const otherRoleCheckText=scopedRole.text.replace(currentImplementationCheck,'$1 ');
    if(scopedRole.restrictedRoleIds.length && (otherRoleRestriction.test(otherRoleCheckText) || inheritedRoleRestriction.test(otherRoleCheckText))) {
      return {reviewOnly:true,restrictedRoleIds:[]};
    }
    text=scopedRole.text;
    for(const id of scopedRole.restrictedRoleIds) restricted.add(id);
    if (editProhibition.test(text)) text=scopeContentPreservation(text);
  }
  // Explicit prohibitions take precedence over an edit or a scoped review.
  if (editProhibition.test(text) || directedEditProhibition.test(text)
    || /(?:本轮|本次|这次|当前|现在|全程)\s*不(?:再)?写(?:入)?(?:任何|项目|源代码?|代码)*文件/u.test(text)) {
    const uiCopyPolicy=allowContentPreservation?isolatedUiCopyEdit(originalText):null;
    if(uiCopyPolicy) return uiCopyPolicy;
    return {reviewOnly:true,restrictedRoleIds:[]};
  }
  // A separate clause can limit the whole request even when another clause asks
  // for edits. Do not erase that limit as though it were a feature name.
  if (/(?:^|[。！？；;，,\n])\s*(?:当前|现在|整个项目|整个工作区)\s*(?:(?:都|均|一律|为|是)\s*)?只读(?=(?:\s*(?:与|和|及|或|[/／])\s*(?:可写|写入|编辑)|(?:提示|文案|说明|示例|用例|边界|场景)))/u.test(text)) {
    return {reviewOnly:true,restrictedRoleIds:[]};
  }

  // Keep the surrounding instruction visible to the round-wide restrictions.
  let scoped=text.replace(/((?:最后|然后|随后|完成后|再请|再让|再找|并请|交给)[，,]?\s*(?:请|让|找)?\s*(?:[@＠]?[\p{L}\p{N}_-]{0,24}(?:同事|审查员|验收员|质检员))?\s*)(只读(?=审查|验收|检查|核对|验证|复核)|(?:审查|验收|检查|核对|验证|复核)\s*(?:只读|不改文件))/gu,(phrase,lead,restriction,index)=>{
    if(!explicitlyRequestsEdit(text.slice(0,index))) return phrase;
    if(/(?:审查|验收|质检|检查|核对|验证|复核)/u.test(phrase)) restricted.add('reviewer');
    return lead+restriction.replace(/只读|不改文件/u,' ');
  });
  if (explicitlyRequestsEdit(text)) {
    // Mask wording attached to implementation behavior, a feature, or a reviewer.
    scoped=scoped
      .replace(currentImplementationCheck,'$1 ')
      .replace(/(\bAntigravity\s+)只读(?=审查交接)/giu,'$1 ')
      .replace(/(原有|既有|原)只读(审查(?:步骤)?["”」』]?\s*(?:仍为|仍是|仍保持|继续保持|保持)\s*(?:同一|原))/gu,'$1$2')
      .replace(/((?:^|[。！？；;，,：:\r\n「『“"])\s*(?:审查|验收)(?:阶段|步骤)\s*)(?:仅查看(?:\s*[/／]\s*只读)?|只读)(?=\s*(?:[。！？；;，,、\r\n」』”"]|$))/gu,(_,prefix)=>{restricted.add('reviewer');return prefix+' ';})
      .replace(/((?:原有|既有|原|主|备用|后续)?(?:审查|验收)(?:角色|员)?\s*(?:(?:仍|继续)\s*|(?:仍|继续)?\s*(?:保持|使用|沿用|保留|维持|按|是)\s*)(?:原有|既有|原)?)(?:只读权限|查看权限|只读(?=\s*[。！？；;，,、\r\n」』”"）)]|\s*$))/gu,(_,prefix)=>{restricted.add('reviewer');return prefix+' ';})
      .replace(/([@＠]审查员\s*(?:请\s*)?)(?:只读|(?:只|仅)(?:做|进行)?)(?=检查|核对|查看|审查|验收|验证|复核)/gu,(_,prefix)=>{restricted.add('reviewer');return prefix+' ';})
      .replace(/只读(?=(?:审查|验收|质检)(?:员|角色|同事))/gu,()=>{restricted.add('reviewer');return ' ';})
      .replace(/((?:修复|解决|修改|调整|优化|改善|实现|更新|覆盖)\s*(?:Antigravity\s*)?(?:的\s*)?)只读(?=\s*(?:summary|汇总|总结)\s*(?:会话|步骤|阶段|功能|逻辑|恢复|续接|模式|机制|提示|问题))/giu,'$1 ')
      .replace(/(上游(?:工作|任务|交付|开发|实现)(?:和|与|及)\s*)只读(?=(?:审查|验收|检查|核对|验证|复核)(?:工作|阶段|步骤|任务|环节)?\s*(?:已(?:经)?完成|已结束|已经结束)(?=[。！？；;，,\s]|$))/gu,'$1 ')
      .replace(/(?<!(?:(?:本|此|该|这|当前|现在|整|全)(?:轮|次|局|程|任务|流程|过程)|(?:本轮|本次|此轮|此次|该轮|该次|这轮|这次|当前|现在|整个|整轮|整次)(?:任务|流程|过程)|保持|维持|设为|改为)(?:\s*(?:都|均|一律|为|是))?\s*)只读(?=(?:\s*(?:与|和|及|或|[/／])\s*(?:可写|写入|编辑)|(?:提示|文案|说明|示例|用例|边界|场景)))/gu,' ')
      .replace(/(?:备用(?:工具|模型)?|待审查角色|(?:审查|验收)(?:角色|员)?)以(?:原有|既有|原)?只读权限/gu,phrase=>{if(/(?:审查|验收)(?:角色|员)/u.test(phrase)) restricted.add('reviewer');return phrase.replace('只读','');})
      .replace(/(?:有|具有|具备|支持)只读(?:能力|权限)的(?:备用)?(?:工具|模型)|备用(?:工具|模型)(?:有|具有|具备|支持)只读(?:能力|权限)/gu,phrase=>phrase.replace('只读',''))
      .replace(/(?:『只读模式』|「只读模式」|“只读模式”|"只读模式")(?=的?(?:设置|选项|开关))/gu,label=>label.replace('只读',''));

    const acceptance=scoped.search(/(?:^|[。！？；;，,\n])\s*验收\s*[:：]/u);
    if (acceptance!==-1) {
      scoped=scoped.slice(0,acceptance)+scoped.slice(acceptance)
        .replace(/仅在(?:只读(?:审查|验收)(?:步骤|阶段)|(?:审查|验收)(?:步骤|阶段)的(?:既有|原有|原)?只读权限)(?=(?:[（(][^）)\r\n]{1,100}[）)])?(?:中|内|上)?\s*(?:才)?(?:启用|使用|选用|调用|切换|触发|生效))/gu,phrase=>phrase.replace('只读',''));
    }
    if(allowContentPreservation) scoped=scopeLiteralTargets(scoped);
  }

  const isReviewOnly=new RegExp(`(?:只读|保持查看权限|(?<!不|不要|并非|不是)(?:只|仅)(?:允许|需要|需|能|可|许|要|准|准许|可以|限于|限|做|进行)?\\s*(?:${generalRestrictiveAdverbial})?(?:检查|核对|查看|阅读|读取|查阅|复核|审查|检视|浏览|排查|调查|诊断|审阅|梳理|定位|核查|看(?!到|见)|读|分析|${advisoryAction})|(?<!不|不要|并非|不是)(?:只|仅)(?:允许|需要|需|能|可|许|要|准|准许|可以|限于|限|做|进行)?\\s*${reviewerEvidenceAdverbial}\\s*验证|(?:^|[。！？；;，,\\r\\n])\\s*(?:而|并且?|同时|另外|此外|请|让|由)?\\s*${explicitRoleOrAllSubject}\\s*(?:(?:也|亦|同样|均|都|一律)\\s*)?(?:只|仅)(?:允许|需要|需|能|可|许|要|准|准许|可以|限于|限|做|进行)?\\s*(?:${generalRestrictiveAdverbial})?${runTestOnlyAction}|只(?:要|出|给|做)(?:一个|一版|个)?(?:方案|计划|分析)|不(?:改|修改|编辑)(?:任何|项目)*文件|方案.{0,12}(?:我来看看|给我看看|等我确认|等我看|再决定)|\\bread.only\\b|\\bdo not (?:edit|write|modify) (?:any )?files\\b)`,'iu').test(scoped)
    || (/先(?:出|给|给出|写|做|提交|提供|提|提出|说明|解释).{0,6}(?:方案|计划|建议|意见|原因|思路|看法|方向)/u.test(scoped) && !/(?:然后|接着|随后|再).{0,12}(?:实施|实现|开发|修改|改动|修复|改|写入|执行|做完)/u.test(scoped));
  if(isReviewOnly && allowContentPreservation) {
    const uiCopyPolicy=isolatedUiCopyEdit(originalText);
    if(uiCopyPolicy) return uiCopyPolicy;
  }
  return {reviewOnly:isReviewOnly,restrictedRoleIds:isReviewOnly?[]:[...restricted]};
}

function reviewOnly(text,{allowContentPreservation=true}={}) {
  return evaluateReviewOnly(text,{allowContentPreservation}).reviewOnly;
}

function baseNoDelegation(text) {
  const visible=String(text ?? '').replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]*\x60/g,' ');
  const forbidAction=/(?:不要|不得|禁止|不许|不允许|不准|不能|无需|不用|(?<![分特个识辨鉴甄区类级性差])别)(?:再|主动|自行|额外|另行|二次|向(?:其他职位|别人)?|做|进行|任何|把(?:本次|这项)?任务){0,3}(?:转交|转派|委托|委派|派活|分派|派单|分工|协作|求助|(?:找|喊|请|让|叫|联系|通知|调用)(?:任何|别人|别的|其他|同事))/u;
  const forbidOthers=/(?:不要|禁止|无需|不用|别)(?:其他|别的)(?:同事|职位|人|角色)(?:参与|介入)|(?:只能由|仅由|只由|只允许)[@＠]?[\p{L}\p{N}_-]{1,24}(?:完成|处理|执行)/u;
  const workAlone=/(?:只(?:能|需|由|让|要)?你|你(?:独自|独立|单独|一个人|亲自)|(?:^|[，,。]|[@＠][\p{L}\p{N}_-]+\s+)\s*(?:请)?(?:独自|独立|单独))(?:自己|一人|执行|来)?(?:处理|完成|负责|回答|做)/u;
  return forbidAction.test(visible) || forbidOthers.test(visible) || workAlone.test(visible)
    || /\b(?:do not|don't|never)\s+delegat|\bno\s+delegation\b|\bwork\s+alone\b/iu.test(visible);
}

// Narrow closed allowlist for standalone literal UI-copy requests so that any
// rule adoption or unknown trailing clause falls back to 2.5.78 noDelegation.
function isolatedUiCopyDelegationAllowed(text) {
  const withoutCode=String(text ?? '').replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]*\x60/g,' ');
  const quote=/「[^」\r\n]*」|『[^』\r\n]*』|“[^”\r\n]*”|"[^"\r\n]*"|‘[^’\r\n]*’|'[^'\r\n]*'|\x60[^\x60\r\n]*\x60/gu;
  const withPlaceholder=withoutCode.replace(quote,'\uFFFC');
  const orderLine='分工顺序：开发完成后再审查。';
  const remaining=withPlaceholder.split(/\r?\n/).filter(line=>{
    const trimmed=line.trim();
    if(!trimmed || trimmed===orderLine) return false;
    return !/^(?:[@＠][\p{L}\p{N}_-]+(?:\s+[@＠][\p{L}\p{N}_-]+)*)$/u.test(trimmed);
  }).join('\n');
  if(baseNoDelegation(remaining)) return false;
  const clauses=[];
  for(const {0:raw} of remaining.matchAll(/[^。！？；;，,\r\n]+([。！？；;，,\r\n]*)/gu)) {
    const trimmed=raw.trim();
    if(!trimmed) continue;
    if(/[？?]/u.test(trimmed)) return false;
    clauses.push(trimmed.replace(/[。！？；;，,]+$/u,'').trim());
  }
  if(!clauses.length) return false;
  const leadEditClause=/^(?:(?:[@＠][\p{L}\p{N}_-]+\s*)+)?(?:请\s*)?(?:修改|改动|更新|调整|修复)(?:当前|本|此|该|这个)?(?:项目|页面|界面|前端|系统|代码|组件)?$/u;
  const uiTargetAssign=/^(?:(?:[@＠][\p{L}\p{N}_-]+\s*)+)?(?:(?:请|让|由)\s*(?:(?:[@＠][\p{L}\p{N}_-]+\s*)+)?(?:(?:把|将)\s*)?|(?:(?:再|然后|随后|接着|并|最后)\s*)*(?:(?:把|将)\s*)?)?(?:(?:界面|页面|弹窗|错误|报错|空状态|按钮|默认|占位|目标|显示)\s*)?(?:提示(?:文案|语|文字|内容|信息)?|文案|标题|副标题|按钮文字|占位符|标签|字样)\s*(?:修改为|更改为|替换为|更新为|设置为|调整为|变更为|定为|赋值为|指定为|改为|改成|换成|换为|设为|写为|写成)\s*\uFFFC$/u;
  const uiTargetWrite=/^(?:(?:[@＠][\p{L}\p{N}_-]+\s*)+)?(?:请\s*)?(?:把|将)\s*\uFFFC\s*(?:写入|写到|写进|填入|填充到|放进|放到|更新到|设置到)\s*(?:(?:界面|页面|弹窗|错误|报错|空状态|按钮|默认|占位|目标|显示)\s*)?(?:提示(?:文案|语|文字|内容|信息)?|文案|标题|副标题|按钮文字|占位符|标签|字样)$/u;
  const guardWord=/(?:权限|规则|约束|限制|要求|条件|协作|分工|委派|派活|本轮|本次|此轮|如果|若|倘若|假如|假设|只要|只有|除非|是否|能否|可否|吗)/u;
  const preserveTail=/^(?:请\s*)?(?:保留|保持)(?:其他|其余|原有)(?:改动|修改|内容|文件|代码)$/u;
  const checkTail=/^(?:请|让|由)?\s*(?:[@＠][\p{L}\p{N}_-]+\s*)?(?:核对|检查|审查|验收|复核)(?:一下|下)?(?:结果|改动|交付|文案)?$/u;
  let hasUiTarget=false;
  for(const clause of clauses) {
    if(uiTargetAssign.test(clause) || uiTargetWrite.test(clause)) {
      if(guardWord.test(clause)) return false;
      hasUiTarget=true;
      continue;
    }
    if(leadEditClause.test(clause)) continue;
    if(hasUiTarget && (preserveTail.test(clause) || checkTail.test(clause) || workbenchTestTail.test(clause) || isSingleReviewerConstraintClause(clause))) continue;
    return false;
  }
  return hasUiTarget;
}

function noDelegation(text) {
  const visible=compactReferenceEvidenceBlocks(text);
  if(!baseNoDelegation(visible)) return false;
  return !isolatedUiCopyDelegationAllowed(visible);
}

const reviewRoleNames=new Set(['审查员','审查角色','审查同事','验收员','验收角色','验收同事','质检员','质检角色','质检同事','reviewer']);

function isReviewRole(role) {
  if(!role || typeof role!=='object') return false;
  if(role.id==='reviewer') return true;
  return reviewRoleNames.has(String(role.name || '').trim().toLowerCase());
}

function runPermissionPolicy(text,{allowContentPreservation=true}={}) {
  return evaluateReviewOnly(text,{allowContentPreservation});
}

module.exports={mentions,reviewOnly,runPermissionPolicy,isReviewRole,noDelegation,reviewRoleNames};
