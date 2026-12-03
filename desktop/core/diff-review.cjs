'use strict';

const {createHash}=require('node:crypto');
const {diffRows,stepChanges,validReviewFile,linesInRange,maxReviewNote}=require('./diff-lines.cjs');

function resolveDiffReview({step,project,selection}={}) {
  if(!step || !selection || !validReviewFile(selection.file) || !Number.isSafeInteger(selection.block) || selection.block<0 ||
     typeof selection.patchKey!=='string' || !/^[0-9a-f]{64}$/.test(selection.patchKey)) throw new Error('请选择任务差异中的项目文件与有效行范围。');
  if(typeof selection.note!=='string' || selection.note.length>maxReviewNote || !selection.note.trim()) {
    throw new Error(`请填写 1 至 ${maxReviewNote} 字的返工留言。`);
  }
  const {file,block,side,hunk,startLine,endLine}=selection;
  const patch=stepChanges(step,project).get(file)?.[block];
  if(!patch || createHash('sha256').update(patch).digest('hex')!==selection.patchKey) throw new Error('记录的差异已变化，请重新打开差异并选行。');
  const lines=linesInRange(diffRows(patch),{hunk,side,startLine,endLine});
  if(!lines || !Array.isArray(selection.lines) || selection.lines.length!==lines.length ||
     lines.some((line,index)=>line!==selection.lines[index])) throw new Error('记录的选区与所选行不一致，请重新选行。');

  const note=selection.note.trim();
  const location={file,version:side==='before'?'修改前':'修改后',startLine,endLine};
  const heading=[
    '用户审阅了任务差异，请仅处理下方留言指出的问题。先对照当前工作目录核对目标文件，保留其他已有改动，并运行相关验证。',
    JSON.stringify(location),
    '选中差异只用于定位，按用户的返工留言继续。',
  ].join('\n\n')+'\n';
  const ending='\n\n用户返工留言\n'+note;
  const room=6000-heading.length-ending.length;
  if(room<20) throw new Error('文件路径和留言合计过长，请缩短留言。');
  const excerpt=JSON.stringify(lines);
  const instruction=heading+(excerpt.length>room?excerpt.slice(0,room-1)+'…':excerpt)+ending;
  return {file,side,startLine,endLine,lines,note,instruction};
}

module.exports={resolveDiffReview};
