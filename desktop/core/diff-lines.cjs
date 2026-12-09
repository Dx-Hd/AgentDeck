'use strict';

const maxReviewLines=50;
const maxReviewQuote=6500;
const maxReviewNote=3000;
const unlabeledDiffFile='未标注文件的差异';

function hunkHeader(line,index) {
  const git=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/.exec(line);
  if(git) {
    const before=Number(git[1]),beforeLeft=Number(git[2] ?? 1);
    const after=Number(git[3]),afterLeft=Number(git[4] ?? 1);
    if(!Number.isSafeInteger(before+beforeLeft) || !Number.isSafeInteger(after+afterLeft) ||
       (!before && beforeLeft) || (!after && afterLeft)) return null;
    return {index,before,after,beforeLeft,afterLeft};
  }
  const snapshot=/^@@ 原文件第 (\d+) 行附近 @@$/.exec(line);
  const start=Number(snapshot?.[1]);
  if(Number.isSafeInteger(start) && start>0) return {index,before:start,after:start,beforeLeft:Infinity,afterLeft:Infinity};
  return null;
}

function diffRows(text) {
  let current=null;
  return text.replaceAll('\r\n','\n').split('\n').map((line,index)=>{
    const header=hunkHeader(line,index);
    if(header) {current=header;return {line,index};}
    const marker=line[0];
    if(current && [' ','-','+'].includes(marker)) {
      const useBefore=marker!=='+',useAfter=marker!=='-';
      if((!useBefore || current.beforeLeft>0) && (!useAfter || current.afterLeft>0)) {
        const position={line,index,hunk:current.index,text:line.slice(1)};
        if(useBefore) {position.before=current.before++;current.beforeLeft--;}
        if(useAfter) {position.after=current.after++;current.afterLeft--;}
        return position;
      }
    }
    // The standard no-newline marker belongs to the preceding line.
    if(!line.startsWith('\\ ')) current=null;
    return {line,index};
  });
}

function unquotePath(value) {
  if(!value.startsWith('"') || !value.endsWith('"')) return value;
  return value.slice(1,-1).replace(/(?:\\[0-7]{3})+|\\(["\\tnr])/g,(match,escape)=>{
    if(escape) return ({t:'\t',n:'\n',r:'\r'})[escape] || escape;
    const bytes=match.match(/[0-7]{3}/g).map(part=>parseInt(part,8));
    return new TextDecoder().decode(Uint8Array.from(bytes));
  });
}

function fileName(raw,project,git=false) {
  let value=unquotePath(String(raw || '').split('\t')[0].trim()).replaceAll('\\','/');
  if(!value || value==='/dev/null') return '';
  if(git) value=value.replace(/^[ab]\//,'');
  const root=String(project || '').replaceAll('\\','/').replace(/\/+$/,'');
  if(root && value.toLowerCase().startsWith(root.toLowerCase()+'/')) value=value.slice(root.length+1);
  return value.replace(/^\.\//,'');
}

// Git and workbench snapshots both emit paired file headers. Numbered hunk
// rows can also start with --- or +++, in which case they are source text.
function stepChanges(step,project) {
  const files=new Map();
  const remember=name=>{if(!files.has(name)) files.set(name,[]);return files.get(name);};
  for(const file of step.files || []) {const name=fileName(file,project);if(name) remember(name);}
  if(!step.diff) return files;
  const rows=diffRows(String(step.diff));
  let block=[],name='',hadPair=false;
  const flush=()=>{
    if(block.some(line=>line.trim())) {
      const label=name || (files.size===1?[...files.keys()][0]:unlabeledDiffFile);
      // Preserve trailing spaces on changed lines for an exact selection.
      while(block.at(-1)==='') block.pop();
      remember(label).push(block.join('\n'));
    }
    block=[];name='';hadPair=false;
  };
  for(let i=0;i<rows.length;i++) {
    const {line,hunk}=rows[i],next=rows[i+1];
    if(hunk!==undefined) {block.push(line);continue;}
    if(line.startsWith('diff --git ')) {
      flush();
      const include=line.match(/ ("b\/.*"|b\/.*)$/);
      if(include) name=fileName(include[1],project,true);
    } else if(/^\*\*\* (?:Update|Add|Delete) File: /.test(line)) {
      flush();
      name=fileName(line.replace(/^\*\*\* (?:Update|Add|Delete) File: /,''),project);
    } else if(line.startsWith('--- ') && next?.hunk===undefined && next?.line.startsWith('+++ ')) {
      if(hadPair) flush();
      name=fileName(next.line.slice(4),project,true) || fileName(line.slice(4),project,true) || name;
      hadPair=true;
      block.push(line,next.line);i++;continue;
    } else if(line.startsWith('rename to ')) {
      name=fileName(line.slice(10),project);
    } else if(/^\*\*\* (?:Begin|End) Patch$/.test(line)) {
      continue;
    }
    block.push(line);
  }
  flush();
  return files;
}

function validReviewFile(value) {
  return typeof value==='string' && value.length>0 && value.length<=4096 && !/[\\:\x00-\x1f\x7f]/.test(value) &&
    value.split('/').every(segment=>segment && segment!=='.' && segment!=='..');
}

function validReviewPatch({file,block,patchKey}) {
  return validReviewFile(file) && Number.isSafeInteger(block) && block>=0 &&
    typeof patchKey==='string' && /^[0-9a-f]{64}$/.test(patchKey);
}

async function diffPatchKey(text) {
  const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
}

function linesInRange(rows,{hunk,side,startLine,endLine}) {
  if((side!=='before' && side!=='after') || !Number.isSafeInteger(hunk) || hunk<0 ||
     !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine<1 || endLine<startLine || endLine-startLine>=maxReviewLines) return null;
  const selected=[];
  let length=0;
  for(const row of rows) {
    const line=row[side];
    if(row.hunk!==hunk || line===undefined || line<startLine || line>endLine) continue;
    if(line!==startLine+selected.length) return null;
    length+=row.text.length+1;
    if(length>maxReviewQuote) return null;
    selected.push(row.text);
  }
  return selected.length===endLine-startLine+1?selected:null;
}

module.exports={diffRows,stepChanges,unlabeledDiffFile,validReviewFile,validReviewPatch,diffPatchKey,linesInRange,maxReviewNote,maxReviewLines};
