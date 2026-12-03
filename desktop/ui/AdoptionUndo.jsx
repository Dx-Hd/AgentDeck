import React,{useEffect,useState} from 'react';
import {Icon,timeText} from './components.jsx';
import DiffPatch from './DiffPatch.jsx';
import PluginDialog from './PluginDialog.jsx';
import './adoption-undo.css';

const message=error=>String(error?.message || error || '撤销未完成。').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');
const versions=[['current','当前文件'],['adopted','采纳后'],['original','采纳前']];

function UndoDialog({api,target,onClose,onApplied}) {
  const [review,setReview]=useState(null);
  const [choices,setChoices]=useState({});
  const [knownConflicts,setKnownConflicts]=useState([]);
  const [manual,setManual]=useState(null);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    api.adoptionUndoPreview(target).then(value=>{
      if(active) {setReview(value);setKnownConflicts(value.conflicts || []);}
    }).catch(err=>{if(active)setError(message(err));}).finally(()=>{if(active)setBusy(false);});
    return ()=>{active=false;};
  },[api,target]);

  async function preview(next,reset=false) {
    setBusy(true);setError('');
    try {
      const value=await api.adoptionUndoPreview({...target,choices:next});
      setReview(value);setChoices(next);setManual(null);
      setKnownConflicts(old=>reset?value.conflicts || []:[...new Map([...old,...(value.conflicts || [])].map(item=>[item.file,item])).values()]);
    } catch(err) {setError(message(err));}
    finally {setBusy(false);}
  }
  async function undo() {
    if(busy || review?.state!=='available' || review.conflicts?.length) return;
    setBusy(true);setError('');
    try {
      const value=await api.adoptionUndoApply({...target,choices,reviewKey:review.reviewKey});
      setReview(value);onApplied?.(value.receipt);
    } catch(err) {setError(message(err));}
    finally {setBusy(false);}
  }
  function choose(item,value) {
    if(value==='manual') {setManual({file:item.file,text:item.versions?.current ?? ''});return;}
    const next={...choices};
    if(value) next[item.file]=value;
    else delete next[item.file];
    preview(next);
  }

  const available=review?.state==='available',receipt=review?.receipt;
  return <PluginDialog title={receipt?'撤销记录':'预览撤销已采纳的改动'} testId="adoption-undo-dialog" busy={busy} onClose={onClose} actions={<>
    {available && <button type="button" className="subtle" disabled={busy} onClick={()=>preview({},true)}>重新读取差异</button>}
    <button type="button" className="subtle" disabled={busy} onClick={onClose}>{receipt?'完成':'关闭'}</button>
    {available && <button type="button" className="primary" data-testid="adoption-undo-confirm" disabled={busy || Boolean(manual || review.conflicts?.length)} onClick={undo}>确认撤销</button>}
  </>}>
    {busy && <p role="status">正在核对原项目文件…</p>}
    {error && <p className="plugin-error" role="alert">{error}</p>}
    {review?.state==='unavailable' && <p>{review.reason || '此记录缺少可用于撤销的文件版本。'}</p>}
    {receipt && <><p>已记录 {receipt.files?.length || 0} 个文件的撤销 · {timeText(receipt.at)}</p>
      {(receipt.files || []).map(file=><code className="undo-file" key={file}>{file}</code>)}
      {receipt.preservedFiles?.length>0 && <p>保留当前版本的文件 · {receipt.preservedFiles.join('、')}</p>}</>}
    {available && <>
      {knownConflicts.map(item=>{
        const choice=choices[item.file];
        const value=manual?.file===item.file || typeof choice==='object'?'manual':choice || '';
        return <section key={item.file} className="undo-conflict">
          <strong>{item.file}</strong><p>{item.reason}</p>
          <label className="field">撤销时采用的版本<select value={value} disabled={busy} onChange={e=>choose(item,e.target.value)}>
            <option value="">选择处理方式</option><option value="current">保留当前文件</option>
            <option value="original">恢复采纳前的文件</option>{item.versions && <option value="manual">编辑合并结果</option>}
          </select></label>
          {item.versions && <details><summary>对照文件版本</summary><div className="undo-versions">{versions.map(([id,label])=>
            <div key={id}><span>{label}</span><pre>{item.versions[id] ?? '文件不存在'}</pre></div>)}</div></details>}
          {manual?.file===item.file && <div className="undo-manual"><textarea aria-label="合并结果" rows={8} value={manual.text} onChange={e=>setManual({...manual,text:e.target.value})}/>
            <button className="subtle" type="button" disabled={busy} onClick={()=>preview({...choices,[item.file]:{text:manual.text}})}>使用编辑结果</button></div>}
        </section>;
      })}
      {review.diff?<DiffPatch key={review.reviewKey} text={review.diff}/>:<p>{review.conflicts?.length?'解决冲突后可查看完整差异。':'项目文件已处于选定的撤销结果。'}</p>}
    </>}
  </PluginDialog>;
}

export default function AdoptionUndo({target,receipt,onApplied,disabled=false,api=window.agentDeck}) {
  const [opened,setOpened]=useState(false);
  const [stableTarget,setStableTarget]=useState(null);
  if(!api?.adoptionUndoPreview) return null;
  return <><button type="button" className="project-action" disabled={disabled} data-testid="adoption-undo-open"
    onClick={()=>{setStableTarget(target);setOpened(true);}}><Icon name="retry" size={13}/>{receipt?'查看撤销记录':'预览撤销'}</button>
    {opened && <UndoDialog target={stableTarget} api={api} onApplied={onApplied} onClose={()=>setOpened(false)}/>}
  </>;
}
