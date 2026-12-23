'use strict';

const {runPermissionPolicy,isReviewRole,reviewRoleNames}=require('./permission-policy.cjs');
const {namedFileRequest}=require('./named-file-request.cjs');

function resolveDispatchPermissions(text,roles,{source=null,ordinary=true,continuesNamedDraft=false,explicitAccess='auto'}={}) {
  const readOnly={reviewOnly:true,restrictedRoleIds:[]};
  if(['aside','inbox','device'].includes(source?.kind)) return {...readOnly,namedRequest:null};
  if(explicitAccess==='read') return {reviewOnly:true,restrictedRoleIds:[],namedRequest:null,explicitAccess:'read'};
  const allowContentPreservation=ordinary && (!source || source.kind==='followup' || source.kind==='relay');
  const namedRequest=allowContentPreservation
    ? namedFileRequest(text) || (continuesNamedDraft?{eligible:false,protected:[]}:null)
    : null;
  if(namedRequest) return {...readOnly,namedRequest};
  if(source?.kind==='ci-repair') return {reviewOnly:false,restrictedRoleIds:[],namedRequest:null};
  if(explicitAccess==='write') return {reviewOnly:false,restrictedRoleIds:[],namedRequest:null,explicitAccess:'write'};
  const permission=runPermissionPolicy(source?.kind==='diff-review'?source.note:text,{allowContentPreservation});
  if(!permission.restrictedRoleIds.includes('reviewer')) return {...permission,namedRequest};

  // A renamed reviewer can coexist with a custom role using a review label.
  const hasReviewLabel=role=>reviewRoleNames.has(String(role.name || '').toLowerCase());
  if(!roles.some(hasReviewLabel)) return {...readOnly,namedRequest};
  const restrictedRoleIds=roles.filter(role=>role.id==='reviewer' || hasReviewLabel(role)).map(role=>role.id);
  return {...permission,restrictedRoleIds,namedRequest};
}

function canPrepareNamedDraft(request,requested,roles,team,criteria) {
  return Boolean(request.eligible && requested.length===2 && requested.includes('developer') &&
    roles.some(role=>requested.includes(role.id) && isReviewRole(role)) &&
    roles.some(role=>role.id==='developer' && role.access==='write') &&
    roles.filter(role=>role.id==='manager' || requested.includes(role.id)).every(role=>role.provider==='codex') &&
    team?.requiredTest && (!team.autoReviewTest || team.autoReviewTest===team.requiredTest) && !criteria);
}

module.exports={resolveDispatchPermissions,canPrepareNamedDraft};
