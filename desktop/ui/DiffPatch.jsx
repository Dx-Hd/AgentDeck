import React,{useMemo,useState} from 'react';
import {diffRows,validReviewFile} from '../core/diff-lines.cjs';
import DiffReview from './DiffReview.jsx';
import './diff-review.css';

function toneFor(row) {
  if(row.hunk===undefined && /^(?:\+\+\+ |--- |@@|diff --git |\*\*\* )/.test(row.line)) return 'header';
  return row.line.startsWith('+')?'add':row.line.startsWith('-')?'delete':'context';
}

export default function DiffPatch({text,review}) {
  const [all,setAll]=useState(false);
  const [draft,setDraft]=useState(null);
  const rows=useMemo(()=>diffRows(text),[text]);
  const first=review?.onSubmit && validReviewFile(review.file) &&
    (rows.find(row=>row.after && row.line.startsWith('+')) || rows.find(row=>row.before || row.after));
  const shown=all?rows:rows.slice(0,240);
  function open(row,side) {setDraft({text,rows,review,start:{row,side}});}

  return <>
    {first && <button type="button" className="project-text-action diff-review-open" data-testid="diff-review-open"
      onClick={()=>open(first,first.after?'after':'before')}>选行留言</button>}
    <pre className={'project-patch'+(first?' project-patch-review':'')} tabIndex="0" aria-label="文件差异"><code>{shown.map((row,i)=>
      first?<span key={row.index} className={'diff-review-line patch-'+toneFor(row)}>
        {['before','after'].map(side=>row[side]===undefined?<span key={side} aria-hidden="true"/>:
          <button className="diff-review-gutter" type="button" key={side} tabIndex={-1} data-side={side} data-line={row[side]}
            aria-label={`${side==='before'?'修改前':'修改后'}第 ${row[side]} 行留言`} onClick={()=>open(row,side)}>{row[side]}</button>)}
        <span className="diff-review-line-text">{row.line || ' '}{i<shown.length-1?'\n':''}</span>
      </span>:<span key={row.index} className={'patch-'+toneFor(row)}>{row.line || ' '}{i<shown.length-1?'\n':''}</span>
    )}</code></pre>
    {rows.length>240 && <button type="button" className="project-text-action" onClick={()=>setAll(!all)}>{all?'收起':`显示全部 ${rows.length} 行`}</button>}
    {draft && <DiffReview {...draft} onClose={()=>setDraft(null)}/>}
  </>;
}
