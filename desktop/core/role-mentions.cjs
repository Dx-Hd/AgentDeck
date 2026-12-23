'use strict';

const {extractRoleMentions}=require('./mention-text.cjs');
const {compactReferenceEvidenceBlocks}=require('./evidence-block.cjs');

const mentions=(text,roles)=>extractRoleMentions(compactReferenceEvidenceBlocks(text),roles,{strict:true});
const reviewRoleNames=new Set(['审查员','审查角色','审查同事','验收员','验收角色','验收同事','质检员','质检角色','质检同事','reviewer']);

function isReviewRole(role) {
  if(!role || typeof role!=='object') return false;
  if(role.id==='reviewer') return true;
  return reviewRoleNames.has(String(role.name || '').trim().toLowerCase());
}

module.exports={mentions,reviewRoleNames,isReviewRole};
