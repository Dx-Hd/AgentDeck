'use strict';

const P=require('./permission-policy.cjs');
const {maskReferenceEvidenceBlocks,compactReferenceEvidenceBlocks}=require('./evidence-block.cjs');

// Only a complete, standalone preservation clause can be removed for policy evaluation.
const file=String.raw`(?:[\p{L}\p{N}_-]+[\\/])*[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+`;
const quoted='(?:'+file+'|`'+file+'`|「'+file+'」)';
const list=String.raw`${quoted}(?:\s*(?:和|与|及|、|,|，|and)\s*${quoted})*`;
const boundary=String.raw`(?:^|(?<=[。；;！？\n]))`;
const preservation=new RegExp(String.raw`${boundary}\s*(?:项目(?:中|内)(?:的)?\s*)?(?<paths>${list})\s*(?:(?:是|为)独立验收条件\s*[，,]\s*|\s+)?(?:请)?(?:不要|不得|禁止|不允许|不能)\s*(?:修改|改动|编辑|删除|重命名)(?=[。；;！？\n]|$)`,'gdu');
const preserveAfter=new RegExp(String.raw`${boundary}\s*(?:请)?(?:不要|请勿|不得|禁止|不允许|不能)\s*(?:修改|改动|编辑|删除|重命名)\s+(?<paths>${list})\s*(?=[。；;！？\n]|$)`,'gdu');
const retain=new RegExp(String.raw`(?:^|(?<=[。；;！？\n，,]))\s*(?:请)?保留\s+(?<paths>${list})\s*(?:的(?:原内容|原文件|路径和内容))?\s*(?=[。；;！？\n]|$)`,'gdu');
const directedEdit=new RegExp(String.raw`(?:^|[。；;！？\n，,]|\s)(?:请|只允许|仅允许)\s*(?:在|修改|编辑|更新)\s+(?<paths>${list})(?=\s|[。；;!！？，,、]|$)`,'gdu');
const pageCall=/并让(?:唯一(?:的)?|该|此)?页面调用该函数(?=[。；;！？\n]|$)/gu;
const arbitraryScope=/(?:任意|所有|整个|随意|任何)[^。；;！？\n]{0,14}(?:文件|目录|项目|工作区)|(?:按需|自行决定|不限)[^。；;！？\n]{0,12}(?:文件|目录|范围)|(?:工作区|项目|开发(?:工程师)?)[^。；;！？\n]{0,12}(?:仍为|保持|只能|均为|全程|一律)?只读/u;

function references(match) {
  const group=match.groups.paths, start=match.indices.groups.paths[0];
  return [...group.matchAll(new RegExp(file,'gu'))].map(item=>({
    path:item[0],start:start+item.index,end:start+item.index+item[0].length,
  }));
}

function namedFileRequest(text) {
  const visibleText=maskReferenceEvidenceBlocks(text);
  const clauses=[...visibleText.matchAll(preservation),...visibleText.matchAll(preserveAfter),...visibleText.matchAll(retain)];
  if(!clauses.length) {
    const suspicious=new RegExp(String.raw`(?:保留|禁止|不得|请勿|不要|不能|不允许)[^。；;！？\n]{0,50}${file}|${file}[^。；;！？\n]{0,50}(?:请勿|不要|不得|禁止|不允许|不能)\s*(?:修改|改动|编辑|删除|重命名)`,'u');
    return suspicious.test(visibleText)?{eligible:false,protected:[]}:null;
  }
  const result={eligible:false,protected:clauses.flatMap(references)};
  if(clauses.length!==1) return result;
  const clause=clauses[0], start=clause.index,end=start+clause[0].length;
  const masked=visibleText.slice(0,start)+' '.repeat(end-start)+visibleText.slice(end);
  const edits=[...masked.matchAll(directedEdit)], pages=[...masked.matchAll(pageCall)];
  const policy=P.runPermissionPolicy(compactReferenceEvidenceBlocks(text,{maskedText:masked}));
  if(policy.reviewOnly || arbitraryScope.test(masked) || /请(?:创建|新建|删除|重命名|移动|覆盖)[^。；;！？\n]/u.test(masked) ||
      edits.length!==1 || pages.length>1 ||
      pages.length && pages[0].index<edits[0].index) return result;
  return {...result,eligible:true,allowed:references(edits[0]),clause:{start,end},
    ...(pages.length?{page:{start:pages[0].index,end:pages[0].index+pages[0][0].length}}:{})};
}

module.exports={namedFileRequest};
