import React,{useMemo,useRef,useState} from 'react';
import {linesInRange,maxReviewNote} from '../core/diff-lines.cjs';
import PluginDialog from './PluginDialog.jsx';

const labelOf=side=>side==='before'?'修改前':'修改后';
const keyOf=(hunk,side)=>`${hunk}/${side}`;
const message=error=>String(error?.message || error || '返工留言发送失败。').replace(/^Error invoking remote method '[^']+':\s*/,'');

function availableRanges(rows) {
  const groups=new Map();
  for(const row of rows) for(const side of ['before','after']) {
    const line=row[side];
    if(line===undefined) continue;
    const id=keyOf(row.hunk,side),existing=groups.get(id);
    if(existing) existing.last=line;
    else groups.set(id,{id,hunk:row.hunk,side,first:line,last:line});
  }
  return [...groups.values()];
}

export default function DiffReview({text,rows,review,start,onClose}) {
  const ranges=useMemo(()=>availableRanges(rows),[rows]);
  const [rangeId,setRangeId]=useState(keyOf(start.row.hunk,start.side));
  const [startText,setStart]=useState(String(start.row[start.side]));
  const [endText,setEnd]=useState(String(start.row[start.side]));
  const [note,setNote]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const submitLock=useRef(false);
  const form=useRef(null);
  const range=ranges.find(item=>item.id===rangeId);
  const startLine=Number(startText),endLine=Number(endText);
  const selection=range && {side:range.side,hunk:range.hunk,startLine,endLine};
  const lines=selection && linesInRange(rows,selection);

  function chooseRange(id) {
    const selected=ranges.find(item=>item.id===id);
    setRangeId(id);setStart(String(selected.first));setEnd(String(selected.first));
  }
  function changeStart(value) {
    setStart(value);
    if(endText===startText || Number(value)>Number(endText)) setEnd(value);
  }
  async function send(event) {
    event.preventDefault();
    if(submitLock.current || !lines || !note.trim()) return;
    submitLock.current=true;setBusy(true);setError('');
    try {
      const bytes=await globalThis.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
      const patchKey=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
      const result=await review.onSubmit({...selection,file:review.file,block:review.block ?? 0,lines,note,patchKey});
      if(result===false || result?.ok===false) throw new Error('返工任务未启动，请重新核对所选行。');
      onClose();
    } catch(cause) {setError(message(cause));}
    finally {submitLock.current=false;setBusy(false);}
  }

  return <PluginDialog title="按差异行返工" onClose={onClose} busy={busy} testId="diff-review-dialog" actions={<>
    <button type="button" className="subtle" disabled={busy} onClick={onClose}>取消</button>
    <button type="button" className="primary" data-testid="diff-review-send" disabled={busy || !lines || !note.trim()}
      onClick={()=>form.current?.requestSubmit()}>{busy?'正在发送…':review.roleName?'发给'+review.roleName:'发给原职位'}</button>
  </>}>
    <form ref={form} className="diff-review-form" onSubmit={send}>
      <code className="diff-review-file">{review.file}</code>
      <label className="field">差异位置<select data-testid="diff-review-range" value={rangeId} disabled={busy} onChange={event=>chooseRange(event.target.value)}>
        {ranges.map(item=><option key={item.id} value={item.id}>{labelOf(item.side)} · 第 {item.first}–{item.last} 行</option>)}
      </select></label>
      <div className="diff-review-range">
        <label className="field">开始行<input type="number" data-testid="diff-review-first" min={range?.first} max={range?.last} step={1}
          required value={startText} disabled={busy} onChange={event=>changeStart(event.target.value)}/></label>
        <label className="field">结束行<input type="number" data-testid="diff-review-last" min={startLine} max={range?.last} step={1}
          required value={endText} disabled={busy} onChange={event=>setEnd(event.target.value)}/></label>
      </div>
      {lines?<pre className="diff-review-quote">{lines.join('\n')}</pre>:<p role="status">请选择同一段差异中的连续行，或缩小所选范围。</p>}
      <label className="field">返工留言<textarea data-testid="diff-review-note" maxLength={maxReviewNote} rows={4} required value={note}
        disabled={busy} onChange={event=>setNote(event.target.value)} autoFocus placeholder="说明这一处要怎样改"/></label>
      {error && <p className="plugin-error" role="alert">{error}</p>}
    </form>
  </PluginDialog>;
}
