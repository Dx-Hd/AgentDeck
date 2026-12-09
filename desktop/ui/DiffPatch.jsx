import React,{useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {diffPatchKey,diffRows,linesInRange,validReviewFile,validReviewPatch} from '../core/diff-lines.cjs';
import DiffReview from './DiffReview.jsx';
import './diff-review.css';

function toneFor(row) {
  if(row.hunk===undefined && /^(?:\+\+\+ |--- |@@|diff --git |\*\*\* )/.test(row.line)) return 'header';
  return row.line.startsWith('+')?'add':row.line.startsWith('-')?'delete':'context';
}

export default function DiffPatch({text,review,location}) {
  const [all,setAll]=useState(null);
  const [draft,setDraft]=useState(null);
  const [verified,setVerified]=useState(null);
  const firstMatch=useRef(null);
  const rows=useMemo(()=>diffRows(text),[text]);
  useEffect(()=>{
    if(!location || !validReviewPatch(location) || !linesInRange(rows,location)) return;
    let current=true;
    diffPatchKey(text).then(key=>{
      if(current && key===location.patchKey) setVerified({location,text});
    },()=>{});
    return ()=>{current=false;};
  },[location,rows,text]);
  const range=verified?.location===location && verified?.text===text?location:null;
  const matches=row=>range && row.hunk===range.hunk && row[range.side]>=range.startLine && row[range.side]<=range.endLine;
  const expanded=all ?? Boolean(range && rows.slice(240).some(matches));
  useLayoutEffect(()=>{
    if(range) firstMatch.current?.scrollIntoView({block:'center',inline:'nearest'});
  },[range,expanded]);
  const first=review?.onSubmit && validReviewFile(review.file) &&
    (rows.find(row=>row.after && row.line.startsWith('+')) || rows.find(row=>row.before || row.after));
  const numbered=Boolean(first || range);
  const shown=expanded?rows:rows.slice(0,240);
  function open(row,side) {setDraft({text,rows,review,start:{row,side}});}

  return <>
    {first && <button type="button" className="project-text-action diff-review-open" data-testid="diff-review-open"
      onClick={()=>open(first,first.after?'after':'before')}>选行留言</button>}
    <pre className={'project-patch'+(numbered?' project-patch-review':'')} tabIndex="0" aria-label="文件差异"><code>{shown.map((row,i)=>{
      const matched=matches(row);
      return numbered?<span key={row.index} className={'diff-review-line patch-'+toneFor(row)+(matched?' diff-review-located':'')}
        ref={matched && row[range.side]===range.startLine?firstMatch:undefined}>
        {['before','after'].map(side=>{
          const line=row[side];
          const marked=matched && side===range.side;
          const gutter={className:'diff-review-gutter','data-side':side,'data-line':line,'data-review-located':marked?'true':undefined};
          if(line===undefined) return <span key={side} aria-hidden="true"/>;
          return first?<button {...gutter} type="button" key={side} tabIndex={-1}
            aria-label={`${side==='before'?'修改前':'修改后'}第 ${line} 行留言`} onClick={()=>open(row,side)}>{line}</button>:
            <span {...gutter} key={side}>{line}</span>;
        })}
        <span className="diff-review-line-text">{row.line || ' '}{i<shown.length-1?'\n':''}</span>
      </span>:<span key={row.index} className={'patch-'+toneFor(row)}>{row.line || ' '}{i<shown.length-1?'\n':''}</span>
    })}</code></pre>
    {rows.length>240 && <button type="button" className="project-text-action" onClick={()=>setAll(!expanded)}>{expanded?'收起':`显示全部 ${rows.length} 行`}</button>}
    {draft && <DiffReview {...draft} onClose={()=>setDraft(null)}/>}
  </>;
}
