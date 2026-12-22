'use strict';

const protocol = 'agentdeck.handoff.v1';
const maxDepth = 2, maxRequests = 8, maxPerTask = 4;
const logicalId = step => step.originStepId || step.id;

function peers(run, step) {
  if (!run.handoffVersion || run.noDelegation || step.noDelegation || !['work', 'continue'].includes(step.kind)) return [];
  if ((step.depth || 0) >= maxDepth) return [];
  const previous = run.steps.filter(s => s.handoff);
  if (previous.length >= maxRequests || previous.filter(s => logicalId(s) === logicalId(step)).length >= maxPerTask) return [];
  const excluded = new Set([step.roleId]);
  let ancestor = step;
  while (ancestor.parentStepId) {
    ancestor = run.steps.find(s => s.id === ancestor.parentStepId);
    if (!ancestor || excluded.has(ancestor.roleId)) break;
    excluded.add(ancestor.roleId);
  }
  // The manager's existing tasks already deliver to their named dependents.
  // A worker may ask an additional colleague without duplicating that plan.
  if (run.steps.some(s => s.kind === 'plan')) {
    for (const scheduled of run.steps) if (!scheduled.relation && !scheduled.repairOfStepId) excluded.add(scheduled.roleId);
  }
  return run.roles.filter(role => role.enabled !== false && !excluded.has(role.id)
    && (run.mentions.length < 2 || run.mentions.includes(role.id)));
}

function schemaFor(step, roles) {
  if (!roles.length) return undefined;
  return { type: 'object', additionalProperties: false, required: ['protocol', 'stepId', 'action', 'targetRoleId', 'goal', 'reply'], properties: {
    protocol: { type: 'string', enum: [protocol] }, stepId: { type: 'string', enum: [step.id] },
    action: { type: 'string', enum: ['complete', 'delegate', 'review'] },
    targetRoleId: { type: 'string', enum: ['', ...roles.map(role => role.id)] }, goal: { type: 'string' }, reply: { type: 'string' },
  } };
}

const receiptKeys = new Set(['protocol', 'stepId', 'action', 'targetRoleId', 'goal', 'reply']);

function skipWs(src, index) {
  while (index < src.length) {
    const code = src.charCodeAt(index);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) index++;
    else break;
  }
  return index;
}

function scanJsonString(src, start, repairBacktickEscape) {
  if (src[start] !== '"') return null;
  let i = start + 1;
  let segStart = start;
  let out = '';
  let repaired = false;
  while (i < src.length) {
    const ch = src[i];
    const code = src.charCodeAt(i);
    if (code < 0x20) return null;
    if (ch === '"') {
      out += src.slice(segStart, i + 1);
      return { next: i + 1, raw: out, repaired };
    }
    if (ch === '\\') {
      if (i + 1 >= src.length) return null;
      const esc = src[i + 1];
      if (esc === '`') {
        if (!repairBacktickEscape) return null;
        out += src.slice(segStart, i) + '\\\\`';
        repaired = true;
        i += 2;
        segStart = i;
        continue;
      }
      if ('"\\/bfnrt'.includes(esc)) {
        i += 2;
        continue;
      }
      if (esc === 'u') {
        const hex = src.slice(i + 2, i + 6);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
        i += 6;
        continue;
      }
      return null;
    }
    i++;
  }
  return null;
}

function repairCompleteReceipt(trimmed, step, extract=false) {
  let i = skipWs(trimmed, 0);
  if (trimmed[i] !== '{') return null;
  let out = '{';
  i = skipWs(trimmed, i + 1);
  if (trimmed[i] === '}') return null;

  const seen = new Set();
  let repaired = false;

  while (true) {
    const keyToken = scanJsonString(trimmed, i, false);
    if (!keyToken) return null;
    let key;
    try { key = JSON.parse(keyToken.raw); } catch { return null; }
    if (!receiptKeys.has(key) || seen.has(key)) return null;
    seen.add(key);
    out += keyToken.raw;

    i = skipWs(trimmed, keyToken.next);
    if (trimmed[i] !== ':') return null;
    out += ':';
    i = skipWs(trimmed, i + 1);

    const allowRepair = key === 'reply' && keyToken.raw === '"reply"';
    const valToken = scanJsonString(trimmed, i, allowRepair);
    if (!valToken) return null;
    if (valToken.repaired) repaired = true;
    out += valToken.raw;

    i = skipWs(trimmed, valToken.next);
    if (trimmed[i] === ',') {
      out += ',';
      i = skipWs(trimmed, i + 1);
      continue;
    }
    if (trimmed[i] === '}') {
      out += '}';
      i = skipWs(trimmed, i + 1);
      break;
    }
    return null;
  }

  if ((!extract && (i !== trimmed.length || !repaired)) || seen.size !== receiptKeys.size) return null;

  let value;
  try { value = JSON.parse(out); } catch { return null; }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== receiptKeys.size || keys.some(k => !receiptKeys.has(k))) return null;
  if (value.protocol !== protocol || value.stepId !== step?.id || value.action !== 'complete'
    || value.targetRoleId !== '' || value.goal !== ''
    || typeof value.reply !== 'string' || !value.reply.trim()) {
    return null;
  }
  return extract ? {value,rest:trimmed.slice(i)} : value;
}

// Decode only an envelope at the beginning. Never search prose for commands,
// merge fields across objects, or repair a delegation / review request.
function recoverCompletion(text,step) {
  if(!step?.id || typeof text!=='string' || text.length>160000) return null;
  let rest=text.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,'');
  const replies=[];
  while(rest && replies.length<3) {
    const parsed=repairCompleteReceipt(rest,step,true);
    if(!parsed) return null;
    replies.push(parsed.value.reply);
    const boundary=parsed.rest.indexOf('{');
    const gap=(boundary<0?parsed.rest:parsed.rest.slice(0,boundary)).replaceAll('`}`','');
    if(gap.length>2048 || /[}\[\]]|agentdeck\.handoff|"(?:protocol|stepId|action|targetRoleId|goal)"\s*:/i.test(gap)) return null;
    rest=boundary<0?'':parsed.rest.slice(boundary);
  }
  if(rest || !replies.length) return null;
  const reply=replies.at(-1);
  // Different wording is not authority to certify either account. Only
  // reconcile a near-duplicate when an independent check still follows.
  const differs=replies.some(item=>item!==reply);
  if(differs && !replies.every(item=>{
    if(item===reply) return true;
    if(Math.min(item.length,reply.length)<256 || Math.abs(item.length-reply.length)!==1) return false;
    const [a,b]=item.length>reply.length?[item,reply]:[reply,item];
    let n=0;
    while(n<b.length && a[n]===b[n]) n++;
    return a.slice(n+1)===b.slice(n) && !/[\d不未没无否禁勿错]/u.test(a[n]);
  })) return null;
  return {action:'complete',protocol,stepId:step.id,targetRoleId:'',goal:'',reply,
    recovery:{count:replies.length,differs}};
}

function readReceipt(text, step) {
  const trimmed = text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
  let value;
  try { value = JSON.parse(trimmed); }
  catch {
    value = repairCompleteReceipt(trimmed, step);
    if (!value && trimmed.includes('"protocol"') && trimmed.includes(protocol)) throw new Error('职位的委派回执不完整，请重试该步骤。');
  }
  // Free-form replies and quoted @mentions are deliveries. Only the envelope
  // expressly bound to this CLI turn can dispatch another role.
  if (!value || value.protocol !== protocol) {
    if (value && typeof value === 'object' && 'stepId' in value && 'targetRoleId' in value && 'action' in value) throw new Error('职位返回了无法识别的委派协议，请重试。');
    return { action: 'complete', reply: text };
  }
  if (value.stepId !== step.id || !['complete', 'delegate', 'review'].includes(value.action)
    || ['targetRoleId', 'goal', 'reply'].some(key => typeof value[key] !== 'string') || !value.reply.trim()) {
    throw new Error('职位的委派回执与本次步骤不匹配，请重试。');
  }
  if (value.action === 'complete') {
    if (value.targetRoleId || value.goal.trim()) throw new Error('完成回执同时包含了委派目标，请重试。');
  } else if (!value.targetRoleId || !value.goal.trim() || value.goal.length > 5000) {
    throw new Error('委派需要有效的职位和不超过 5000 字的具体任务。');
  }
  return value;
}

function replaceDependency(run, from, to) {
  for (const item of run.steps) {
    if (item.dependsOn.includes(from)) item.dependsOn = item.dependsOn.map(id => id === from ? to : id);
    if (item.returnFromStepId === from) item.returnFromStepId = to;
  }
}

function deliveryFiles(run, step) {
  const nodes = new Map(run.steps.map(s => [s.id, s])), files = new Set(), visited = new Set();
  function collect(item) {
    if (!item || visited.has(item.id)) return;
    visited.add(item.id);
    for (const file of item.files || []) files.add(file);
    collect(nodes.get(item.resumeFromStepId));
    collect(nodes.get(item.returnFromStepId));
    if (item.repairOfStepId) for (const id of item.dependsOn) collect(nodes.get(id));
  }
  collect(step);
  return [...files];
}

function add(run, source, receipt, createStep) {
  if (source.handoff) return;
  const target = peers(run, source).find(role => role.id === receipt.targetRoleId);
  if (!target) throw new Error('该职位未在本轮可委派范围内，或委派已到上限。可重试让原职位直接交付。');
  const normalized = value => value.replace(/\s+/g, ' ').trim();
  const duplicate = run.steps.some(s => logicalId(s) === logicalId(source) && s.handoff?.kind === receipt.action
    && s.handoff.targetRoleId === target.id && normalized(s.handoff.goal) === normalized(receipt.goal));
  if (duplicate) throw new Error('这个委派已经完成，请重试让原职位使用同事的既有交付。');
  const review = receipt.action === 'review';
  const child = createStep(target, review ? 'review' : 'work', receipt.goal.trim(), [source.id], run.reviewOnly || source.access === 'read' || review);
  Object.assign(child, { parentStepId: source.id, relation: review ? 'review' : 'delegation', depth: (source.depth || 0) + 1 });
  const resume = createStep(source.role, 'continue', source.goal, [child.id], review || source.access === 'read' || run.reviewOnly);
  if (source.explicitRetryModel && source.modelDecision?.selected) {
    const { provider, model, effort } = source.modelDecision.selected;
    resume.explicitRetryModel = { provider, model, effort };
  }
  Object.assign(resume, { relation: 'return', resumeFromStepId: source.id, returnFromStepId: child.id,
    originStepId: logicalId(source), depth: source.depth || 0, noDelegation: review });
  if (source.parentStepId) resume.parentStepId = source.parentStepId;
  replaceDependency(run, source.id, resume.id);
  run.steps.splice(run.steps.indexOf(source) + 1, 0, child, resume);
  source.handoff = { kind: receipt.action, targetRoleId: target.id, targetRoleName: target.name, goal: child.goal, childStepId: child.id, continuationStepId: resume.id };
  source.detail = '已委托' + target.name + (review ? '独立审查。' : '协助完成任务。');
}

function instructions(step, roles) {
  if (!roles.length) return '本阶段直接完成并回复，当前没有可再次委派的职位。';
  return [
    '工作台提供结构化委派，每次真实 CLI 回合只作一个决定。简单事项自行完成，action=complete，reply 放最终交付，targetRoleId 和 goal 留空。',
    '遵守原始用户对参与人和权限的限制。用户要求你单独完成时直接交付，不得借同事执行超出授权的工作。',
    '遇到确需其他专长或用户要求合作的事项，在依赖对方的工作之前停下，action=delegate，targetRoleId 填下列一个 ID，goal 写清需要的具体交付，reply 记录已做工作和交接原因。工作台将执行并带回同事原文。',
    '当用户需要独立验收，先完成并验证自己的交付，再用 action=review 请求一位同事实际只读核验；验收通过后你只读收尾。用于实施前听取建议时用 delegate。不要用普通文字声称已经派活或通过验收。',
    '可请求的同事（ID、名称、本次可用权限、职责）：\n' + roles.map(r => `${r.id} | ${r.name} | ${step.access === 'read' ? 'read' : r.access} | ${r.prompt}`).join('\n'),
    `返回惟一 JSON 对象，protocol=${protocol}，stepId=${step.id}。reply 保留需要交付的原文。`,
  ].join('\n');
}

module.exports = { peers, schemaFor, readReceipt, recoverCompletion, add, replaceDependency, deliveryFiles, instructions };
