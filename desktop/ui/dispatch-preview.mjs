import {mentions, isReviewRole, noDelegation} from '../core/permission-policy.cjs';
import {resolveDispatchPermissions, canPrepareNamedDraft} from '../core/dispatch-permissions.cjs';

export const developThenReviewLine='分工顺序：开发完成后再审查。';
export const hasDevelopThenReviewLine=text=>text.split('\n').some(line=>line.trim()===developThenReviewLine);

// Presets are visible, editable instructions. Only ever undo the boundaries
// inserted by this picker, never user-authored @ mentions or restrictions.
export function presetBody(text,preset) {
  if(!preset || !text.startsWith(preset.prefix) || !text.endsWith(preset.suffix)) return text;
  return text.slice(preset.prefix.length,text.length-preset.suffix.length);
}

export function buildPreset(body,kind,members=[],named=new Set()) {
  let prefix='',suffix='';
  if(kind==='read') prefix='本轮只读分析，禁止修改文件。\n';
  if(kind==='ordered') {
    prefix=members.filter(role=>!named.has(role.id)).map(role=>'@'+role.name+' ').join('');
    if(!hasDevelopThenReviewLine(body)) suffix='\n'+developThenReviewLine;
  }
  const preset=prefix || suffix?{kind,prefix,suffix}:null;
  return {text:prefix+body+suffix,caret:prefix.length+body.length,preset};
}

export function reviewSelection({roles,allRoles=roles,named,tools,overrides}) {
  const available=role=>Boolean(role && tools.some(tool=>tool.available &&
    tool.id===(overrides?.[role.id]?.provider || role.provider)));
  const developerRole=roles.find(role=>role.id==='developer');
  const availableReviewers=roles.filter(role=>isReviewRole(role) && available(role));
  const unavailable=allRoles.some(role=>isReviewRole(role) && named.has(role.id) &&
    !available(roles.find(item=>item.id===role.id)));
  if(!available(developerRole) || (!availableReviewers.length && !unavailable)) return null;
  if(unavailable) return {hint:'所选审查职位不可用'};
  const mentioned=availableReviewers.filter(role=>named.has(role.id));
  const reviewers=mentioned.length?mentioned:availableReviewers.length===1?availableReviewers:
    availableReviewers.filter(role=>role.id==='reviewer');
  if(!reviewers.length) return {hint:'请先 @ 点名审查职位'};
  return {members:[developerRole,...reviewers]};
}

function testPlan(team,permission,hasPluginCommands,acceptance) {
  if(permission?.kind==='named-files') {
    return permission.canPrepare?'草稿审查前必测 '+team.requiredTest:'不运行草稿测试';
  }
  const tests=[];
  if(team?.smartQA && permission?.kind!=='round-read-only' && !hasPluginCommands) tests.push('智能验收 · 测试工程师实测后独立审查');
  const auto=permission?.kind!=='round-read-only' && !hasPluginCommands && team?.autoReviewTest;
  if(auto) {
    const timing=team.autoReviewTiming==='before-review'?'审查前':'审查待验证时补测';
    tests.push(timing+' '+auto+(auto===team.requiredTest?'（必测）':''));
  }
  if(team?.requiredTest && team.requiredTest!==auto) tests.push('必测 '+team.requiredTest);
  const checks=acceptance?.items?.filter(item=>item.kind==='test') || [];
  if(checks.length) tests.push('验收清单含 '+checks.length+' 项测试');
  return tests.join(' · ') || '未设自动测试';
}

// Resolve the draft with the same policy, project roles and active provider
// overrides as Engine.send. A manager plan has no fixed participants yet.
export function dispatchPreview({text,roles,allRoles=roles,team,overrides,acceptance,
  hasPluginCommands=false,continuesNamedDraft=false,developThenReview=false,quickDevelopReview=false,explicitAccess='auto'}) {
  const prompt=text.trim();
  const blank={assignment:'',access:'',tests:'',permission:null,error:'',named:[]};
  if(!prompt) return blank;
  if(prompt.length>24000) return {...blank,error:'任务超过 24000 字，请精简。'};
  const cleanAccess=explicitAccess==='read' || explicitAccess==='write'?explicitAccess:'auto';
  const policy=resolveDispatchPermissions(prompt,roles,{
    source:hasPluginCommands?{kind:'plugin'}:null,continuesNamedDraft,explicitAccess:cleanAccess,
  });
  let named=[],error='';
  try {
    named=mentions(prompt,allRoles);
    const disabled=named.find(id=>!roles.some(role=>role.id===id));
    if(disabled) error='当前项目未启用「'+allRoles.find(role=>role.id===disabled).name+'」。';
  } catch (err) {
    error=err.message;
  }
  const request=policy.namedRequest;
  const requested=named.filter(id=>id!=='manager');
  const selected=requested.map(id=>roles.find(role=>role.id===id)).filter(Boolean);
  const restricted=roles.filter(role=>policy.restrictedRoleIds.includes(role.id));
  let permission=null;
  if(request) {
    const execution=roles.map(role=>({...role,provider:overrides?.[role.id]?.provider || role.provider}));
    const canPrepare=!error && canPrepareNamedDraft(request,requested,execution,team,acceptance);
    permission={kind:'named-files',canPrepare,request};
  } else if(policy.explicitAccess==='read') permission={kind:'round-read-only',explicit:true};
  else if(policy.explicitAccess==='write') permission={kind:'explicit-write'};
  else if(policy.reviewOnly) permission={kind:'round-read-only'};
  else if(restricted.length) permission={kind:'reviewer-only',roles:restricted};
  if(error) return {...blank,error,named,permission};

  const manager=roles.find(role=>role.id==='manager')?.name || '项目经理';
  const managerOnly=!selected.length && (request || noDelegation(prompt));
  const developer=selected.find(role=>role.id==='developer');
  const reviewers=selected.filter(isReviewRole);
  const ordered=Boolean((quickDevelopReview || developThenReview || request?.eligible) && developer && reviewers.length);
  const candidates=selected.length?selected:roles.filter(role=>role.id!=='manager');
  const writable=role=>role.access==='write' && !restricted.includes(role);
  const canWrite=!policy.reviewOnly && !managerOnly && candidates.some(writable);
  let assignment=managerOnly?manager:'由'+manager+'安排';
  if(selected.length) {
    assignment=ordered
      ?[developer.name,...selected.filter(role=>role!==developer && !isReviewRole(role)).map(role=>role.name)].join('、')+
        ' → '+reviewers.map(role=>role.name).join('、')
      :selected.map(role=>role.name).join('、');
  }
  const access=permission?.canPrepare?'仅限隔离草稿':
    canWrite?(ordered && writable(developer)?'开发可修改 · 审查只读':'可直接修改项目'):'只读';
  return {assignment,access,tests:testPlan(team,permission,hasPluginCommands,acceptance),permission,named,error};
}
