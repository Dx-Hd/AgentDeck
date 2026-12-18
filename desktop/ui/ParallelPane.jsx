import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Icon,stateName,timeText} from './components.jsx';
import DiffPatch from './DiffPatch.jsx';
import PluginDialog from './PluginDialog.jsx';
import {BranchReceipt,CombinedDeliveries,currentBranchReceipt} from './BranchDelivery.jsx';
import ConflictEditor from './ConflictEditor.jsx';
import AdoptionUndo from './AdoptionUndo.jsx';
import {Origin,receiptId,sourcePath,useHistoryHit} from './HistoryOrigin.jsx';
import {stepChanges} from '../core/diff-lines.cjs';
import './parallel.css';

const states={preparing:'正在准备副本',running:'职位试改中',ready:'待验证',conflicts:'有文件冲突',unchanged:'没有文件改动',
  validated:'当前版本验证通过',applying:'正在采纳',applied:'已采纳',discarded:'已放弃',failed:'试改失败',interrupted:'试改中断'};
const checkStates={running:'执行中',passed:'通过',failed:'失败',interrupted:'已中断'};
const editable=new Set(['ready','conflicts','unchanged','validated']);
const discardable=new Set([...editable,'failed','interrupted']);
const cleanError=error=>String(error?.message || error || '操作失败。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
const choiceOf=(choices,file)=>choices && Object.hasOwn(choices,file)?choices[file]:'';
const fileLabel=files=>files?.length+' 个文件';

export function ParallelSummary({run,onOpen}) {
  const record=run.parallel;
  const check=record.checks?.findLast(check=>check.phase==='project');
  const conflictCount=record.review?.conflicts?.length;
  const contracted=(run.steps || []).filter(step=>step.branchAcceptance);
  const delivered=contracted.filter(step=>currentBranchReceipt(step)?.state==='passed').length;
  return <div className="parallel-summary"><button type="button" data-testid={'open-parallel-'+run.id} onClick={()=>onOpen(run.id)}>
    <Icon name="branch" size={16}/><span><strong>{run.source?.trialRunId?'方案试改':'并行改动'}</strong><small>{record.branches?.length || 0} 个目标 · {states[record.state] || record.state}
      {record.baseDigest && <span title={record.baseDigest}> · 基线 {record.baseDigest.slice(0,10)}</span>}
      {contracted.length?' · 职位文件验收 '+delivered+'/'+contracted.length:''}
      {conflictCount?' · '+conflictCount+' 个冲突':''}{check?' · 原项目验证'+(checkStates[check.state] || check.state):''}</small></span><Icon name="chevron" size={15}/></button></div>;
}

function Branches({run,project,parallel,review,request,visible,hydrated,waiting,busy,onOpen,onRecheck,onReview}) {
  const section=useRef(null);
  const hit=useHistoryHit('parallel-branch',run.id);
  useEffect(()=>{
    if(!visible || request?.panel!=='parallel' || request.run!==run.id || !request.step) return;
    const row=section.current?.querySelector('[data-branch="'+CSS.escape(request.step)+'"]');
    if(row) {row.open=true;row.scrollIntoView({block:'nearest'});}
  },[request,run.id,visible]);
  return <section ref={section} className="parallel-section"><h3>各职位的改动</h3>{parallel.branches?.map((branch,index)=>{
    const actual=review?.branches?.find(item=>item.id===branch.id);
    const step=run.steps?.find(item=>item.id===branch.id);
    const files=actual?.files || step?.files;
    const patch=actual?.diff || step?.diff;
    const original=onReview && step?.access==='write' && !['running','queued'].includes(run.state) &&
      ['ready','conflicts','validated','applied','failed','interrupted'].includes(parallel.state)?stepChanges(step,project):null;
    const receipt=step?.branchAcceptance && currentBranchReceipt(step);
    const target=hit?.stepId===branch.id?hit:null,[kind,indexInFile]=sourcePath(target,'branch') || [];
    return <details key={branch.id} className="parallel-branch" data-branch={branch.id} data-testid={'parallel-branch-'+branch.id}><summary><span>
      <strong>目标 {index+1} · {branch.roleName || branch.roleId}</strong><small>{branch.goal}</small></span>
      <em data-state={receipt?.state}>{step?.branchAcceptance?(receipt?.state==='passed'?'文件已通过':receipt?.state==='failed'?'文件未通过':'文件待验收'):files?.length?fileLabel(files):step?stateName(step.state):'待执行'}</em></summary>
      {step?.branchAcceptance && <BranchReceipt step={step} runId={run.id} runState={run.state} parallel={parallel} waiting={waiting}
        busy={busy==='recheck-'+step.id} onRecheck={onRecheck}/>}
      {parallel.prepared && step?.parallelBranchId && <button type="button" className="project-text-action branch-open-folder"
        data-testid={'parallel-open-branch-'+step.id} onClick={()=>onOpen(step)}><Icon name="folder" size={13}/>打开职位副本</button>}
      {files?.length>0 && <ul className="parallel-files">{files.map((file,i)=><li key={file}>{kind==='files' && i===indexInFile?<Origin hit={target} record={actual} anchor="branch"/>:file}</li>)}</ul>}
      {kind==='diff' && hydrated?<pre className="parallel-log"><Origin hit={target} record={actual} anchor="branch"/></pre>:
        original && [...original.values()].some(blocks=>blocks.length)?[...original].flatMap(([file,blocks])=>blocks.map((text,block)=><DiffPatch key={file+'|'+block} text={text}
          review={{file,block,roleName:step.roleName,onSubmit:selection=>onReview(run.id,step.id,selection)}}/>)):
        patch?<DiffPatch text={patch}/>:<p>{files?.length?'该文件的逐行差异未记录。':actual?'该目标没有文件改动。':'完成试改后可在这里查看差异。'}</p>}
    </details>;
  })}</section>;
}

function CheckHistory({runId,checks,reviewKey,branches,steps,request,visible,hydrated,onCancel,cancelling}) {
  const selected=useHistoryHit('parallel-check',runId);
  const section=useRef(null);
  const recordId=request?.run===runId && request.recordId;
  const found=Boolean(recordId && checks.some(check=>check.id===recordId));
  useEffect(()=>{
    if(!visible || !found)return;
    const row=section.current?.querySelector('[data-testid="parallel-check-'+CSS.escape(recordId)+'"]');
    if(row) {row.open=true;row.scrollIntoView({block:'nearest'});}
  },[request,visible,found,recordId]);
  return checks.length>0 && <section className="parallel-section" ref={section}><h3>验证记录</h3>
    {[...checks].reverse().map((check,index)=>{
      const hit=selected?.recordId===receiptId(check,checks.length-1-index)?selected:null,key=sourcePath(hit,'check')?.[0];
      const scope=check.phase==='project'?'原项目':'合并副本';
      const label=check.type==='files' || !check.scriptId?'文件完整性核对':check.command || check.scriptId;
      return <details className="parallel-check" key={check.id} data-testid={'parallel-check-'+check.id} data-state={check.state} data-phase={check.phase}
        open={Boolean(hit) || check.state==='running' || check.state==='failed' || check.state==='interrupted' || undefined}>
        <summary><span><strong>{scope} · {checkStates[check.state] || check.state}</strong><small>{key==='command'?<Origin hit={hit} record={check} anchor="check"/>:label}{check.reviewKey!==reviewKey?' · 旧预览':''}</small></span><time>{timeText(check.startedAt)}</time></summary>
        {check.finishedAt && <p>{Math.max(0,check.finishedAt-check.startedAt)/1000} 秒{Number.isInteger(check.exitCode)?' · 退出码 '+check.exitCode:''}</p>}
        <CombinedDeliveries check={check} branches={branches} steps={steps} hit={key==='deliveries'?hit:null}/>
        {check.error && <p className="inline-error">{key==='error'?<Origin hit={hit} record={check} anchor="check"/>:check.error}</p>}{(check.log || key==='log' && hydrated) && <pre className="parallel-log">{key==='log'?<Origin hit={hit} record={check} anchor="check"/>:check.log}</pre>}
        {check.state==='running' && <button type="button" className="subtle small-button" data-testid={'parallel-cancel-check-'+check.id} disabled={cancelling} onClick={()=>onCancel(check.id)}><Icon name="stop" size={12}/>{cancelling?'正在停止…':'停止验证'}</button>}
      </details>;
    })}
  </section>;
}

function ParallelReview({threadId,project,run,request,visible,onReview,api=window.agentDeck}) {
  const snapshot=run.parallel,runId=run.id;
  const hit=useHistoryHit('parallel-review',runId);
  const [section,prop,fileIndex]=sourcePath(hit,'parallel') || [];
  const [info,setInfo]=useState(null),[loadError,setLoadError]=useState(''),[revision,reload]=useState(0);
  const [edit,setEdit]=useState(null),[script,setScript]=useState(null),[confirm,setConfirm]=useState('');
  const [editor,setEditor]=useState(null),[unavailable,setUnavailable]=useState(null);
  const [confirmKey,setConfirmKey]=useState('');
  const [busy,setBusy]=useState(''),[error,setError]=useState('');
  const [cancelling,setCancelling]=useState(false);
  const lock=useRef(false),cancelLock=useRef(false),mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const latest=snapshot.checks?.at(-1);
  const stamp=JSON.stringify([snapshot.state,snapshot.review?.reviewKey,snapshot.choices,latest?.id,latest?.state,latest?.finishedAt,snapshot.error]);
  useEffect(()=>{
    if(!visible) return;
    let current=true;
    setLoadError('');
    (async()=>{
      try {
        const data=await api.parallelInfo({threadId,runId});
        if(!current) return;
        let parallel=data.parallel;
        if(parallel && !parallel.review && editable.has(parallel.state)) {
          const review=await api.parallelPreview({threadId,runId});
          parallel={...parallel,review};
        }
        if(current) setInfo({stamp,parallel,tests:data.tests || [],defaultTest:data.defaultTest,catalogError:data.error || '',project:data.project});
      } catch(problem){if(current)setLoadError(cleanError(problem));}
    })();
    return ()=>{current=false;};
  },[api,threadId,runId,stamp,revision,visible]);
  const parallel=info?.stamp===stamp && info.parallel?info.parallel:snapshot;
  const review=parallel.review,reviewKey=review?.reviewKey || '';
  const checks=parallel.checks || [];
  const allConflicts=review?.allConflicts || review?.conflicts || [];
  const saved=review?.choices || parallel.choices || {};
  const choices=edit?.key===reviewKey?edit.choices:saved;
  const dirty=allConflicts.some(({file})=>choiceOf(choices,file)!==choiceOf(saved,file));
  const applied=parallel.state==='applied',canEdit=editable.has(parallel.state);
  const activeCheck=checks.some(check=>check.state==='running');
  const latestCombined=checks.findLast(check=>check.reviewKey===reviewKey && check.phase==='combined');
  const tests=info?.tests || [];
  const catalogReady=info?.stamp===stamp && Array.isArray(info.tests) && !info.catalogError && !loadError;
  const scriptId=[script,latestCombined?.scriptId,info?.defaultTest,tests[0]?.id].find(id=>tests.some(test=>test.id===id)) || '';
  const completePreview=Boolean(reviewKey && review.files?.length && !review.conflicts?.length && !dirty);
  const passed=latestCombined?.state==='passed' && (latestCombined.scriptId || '')===scriptId && parallel.state==='validated';
  const waiting=Boolean(busy || activeCheck);
  const live=useRef(null);
  useLayoutEffect(()=>{
    live.current={editor,reviewKey,stamp,parallel,choices,canEdit,visible,waiting};
    return ()=>{live.current=null;};
  });
  useEffect(()=>{if(!visible)setEditor(null);},[visible]);
  async function act(key,fn) {
    if(lock.current) return;
    lock.current=true;setBusy(key);setError('');
    try {await fn();}
    catch(problem){if(mounted.current)setError(cleanError(problem));}
    finally {lock.current=false;if(mounted.current){setBusy('');reload(value=>value+1);}}
  }
  const identity={threadId,runId};
  async function openBranch(step) {
    try {await api.parallelOpenBranch({...identity,stepId:step.id});}
    catch(problem) {if(mounted.current) setError(cleanError(problem));}
  }
  function recheckBranch(step) {
    return act('recheck-'+step.id,()=>api.parallelRecheckBranch({...identity,stepId:step.id,expectedAttempt:step.attempt}));
  }
  function setChoice(file,value) {
    const updated={...choices};
    if(value) updated[file]=value;else delete updated[file];
    setEdit({key:reviewKey,choices:updated});setError('');
  }
  function closeEditor(reason) {
    if(reason && editor?.reviewKey===reviewKey) setUnavailable(previous=>({
      key:reviewKey,files:new Map([...(previous?.key===reviewKey?previous.files:[]),[editor.file,reason]])
    }));
    setEditor(null);
  }
  async function saveConflict(request,draft) {
    const view=live.current;
    if(view?.editor!==request || view.reviewKey!==request.reviewKey || !view.canEdit || !view.visible || view.waiting || lock.current) throw new Error('当前预览已经变化，请重新打开文件。');
    lock.current=true;setBusy('custom');setError('');
    try {
      const next=await api.parallelSaveConflictText({...identity,file:request.file,reviewKey:request.reviewKey,...draft,choices:view.choices});
      const current=live.current;
      if(!current || current.editor!==request || !current.visible) return;
      if(!current.canEdit || !next?.reviewKey || current.reviewKey!==request.reviewKey && current.reviewKey!==next.reviewKey) throw new Error('最新预览已经变化，请重新核对文件。');
      if(current.reviewKey===request.reviewKey) {
        const state=next.conflicts?.length?'conflicts':next.files?.length?'ready':'unchanged';
        setInfo(previous=>({...previous,stamp:current.stamp,parallel:{...current.parallel,review:next,choices:next.choices || {},state}}));
      }
      setEdit(null);setEditor(null);
    } finally {
      lock.current=false;if(mounted.current){setBusy('');reload(value=>value+1);}
    }
  }
  function preview() {
    return act('preview',async()=>{
      const next=await api.parallelPreview({...identity,choices});
      if(mounted.current) {setInfo(old=>({...old,stamp,parallel:{...parallel,review:next,choices:next.choices || choices}}));setEdit(null);}
    });
  }
  function verify(phase) {
    return act('verify',()=>api.parallelVerify({...identity,phase,reviewKey,scriptId:phase==='project'?latestCombined?.scriptId || '':scriptId}));
  }
  async function cancelCheck(id) {
    if(cancelLock.current) return;
    cancelLock.current=true;setCancelling(true);setError('');
    try {await api.parallelCancelCheck({...identity,id});}
    catch(problem){if(mounted.current)setError(cleanError(problem));}
    finally {cancelLock.current=false;if(mounted.current){setCancelling(false);reload(value=>value+1);}}
  }
  function decide() {
    const kind=confirm;
    if(kind==='accept' && (confirmKey!==reviewKey || !completePreview || !passed)) return;
    setConfirm('');
    return act(kind,async()=>{
      if(kind==='accept') await api.parallelAccept({...identity,reviewKey:confirmKey});
      else await api.parallelDiscard(identity);
    });
  }
  return <div className="parallel-review">
    <div className="parallel-status" data-testid="parallel-state" data-state={parallel.state}><Icon name="branch" size={15}/><strong>{states[parallel.state] || parallel.state}</strong></div>
    {parallel.state==='running' && <p>各目标正在独立副本中执行。</p>}
    {Boolean(parallel.error || error && !confirm) && <div className="inline-error" data-testid="parallel-error" role="alert">
      {[...new Set([parallel.error,!confirm && error].filter(Boolean))].map(text=><p key={text}>{section==='error' && text===parallel.error?<Origin hit={hit} record={parallel} anchor="parallel"/>:text}</p>)}</div>}
    {loadError && <div role="alert" className="inline-error">{loadError} <button className="project-text-action" type="button" onClick={()=>reload(value=>value+1)}>重新读取</button></div>}
    <Branches run={run} project={project} parallel={parallel} review={review} request={request} visible={visible} hydrated={info?.stamp===stamp} waiting={waiting} busy={busy} onReview={onReview}
      onOpen={openBranch} onRecheck={recheckBranch}/>
    {allConflicts.length>0 && <section className="parallel-section"><h3>同一文件的不同修改</h3><p>选择要保留的整份文件，也可以编辑文本，组合不同职位的修改。</p>
      {allConflicts.map(conflict=>{
        const file=conflict.file,choice=choiceOf(choices,file);
        const manualChoice=[conflict.manualChoice,choice,conflict.choice].find(value=>typeof value==='string' && value.startsWith('manual:'));
        const reason=conflict.editable===false?conflict.reason || '此文件只支持整份选择。':unavailable?.key===reviewKey && unavailable.files.get(file);
        return <div className="parallel-conflict-row" key={file}><label className="field parallel-conflict"><span>{file}</span>
        <select data-testid={'parallel-conflict-'+file} value={choice} disabled={!canEdit || waiting} onChange={event=>setChoice(file,event.target.value)}>
          <option value="">请选择版本</option><option value="base">保留基线文件</option>
          {conflict.branches.map(id=>{const index=parallel.branches.findIndex(branch=>branch.id===id),branch=parallel.branches[index];return <option key={id} value={id}>
            {branch?'目标 '+(index+1)+' · '+(branch.roleName || branch.roleId)+' · '+branch.goal:id}</option>;})}
          {manualChoice && <option value={manualChoice}>自定义结果</option>}
        </select></label>
        {reason?<p data-testid={'parallel-edit-unavailable-'+file}>{reason}</p>:canEdit && api.parallelConflictText &&
          <button type="button" className="project-text-action parallel-edit-conflict" data-testid={'parallel-edit-conflict-'+file} disabled={waiting || !reviewKey}
            onClick={()=>setEditor({...identity,file,reviewKey,choice,branches:parallel.branches})}><Icon name="edit" size={13}/>编辑合并结果</button>}
        </div>;
      })}
    </section>}
    {editor && visible && <ConflictEditor key={editor.file+'|'+editor.reviewKey} request={editor} api={api}
      stale={editor.reviewKey!==reviewKey || !canEdit} blocked={waiting} onClose={closeEditor} onSave={saveConflict}/>}
    {(review || canEdit) && <section className="parallel-section"><div className="parallel-heading"><h3>合并预览</h3>
      {canEdit && <button type="button" className="subtle small-button" data-testid="parallel-preview" disabled={waiting} onClick={preview}>{busy==='preview'?'正在生成…':dirty?'保存选择并更新':'刷新预览'}</button>}</div>
      {dirty && <p role="status">文件选择已更改。更新预览后可验证。</p>}
      {review && <div data-testid="parallel-diff">{review.files?.length>0 && <ul className="parallel-files">{review.files.map((file,i)=><li key={file}>{prop==='files' && fileIndex===i?<Origin hit={hit} record={parallel} anchor="parallel"/>:file}</li>)}</ul>}
        {prop==='diff' && info?.stamp===stamp?<pre className="parallel-log"><Origin hit={hit} record={parallel} anchor="parallel"/></pre>:review.diff?<DiffPatch key={reviewKey} text={review.diff}/>:<p>{review.conflicts?.length?'解决上方文件冲突后更新预览。':'当前预览没有可展示的逐行差异。'}</p>}</div>}
    </section>}
    {canEdit && <section className="parallel-section"><h3>验证与采纳</h3>
      {info?.catalogError && <div className="inline-error" role="alert">读取测试未完成 · {info.catalogError} <button type="button" className="project-text-action" onClick={()=>reload(value=>value+1)}>重新读取</button></div>}
      {catalogReady && (tests.length?<label className="field">在合并副本执行的项目测试<select data-testid="parallel-test-script" value={scriptId} disabled={waiting} onChange={event=>setScript(event.target.value)}>
        {tests.map(test=><option key={test.id} value={test.id}>{test.label || test.command || test.id}</option>)}</select></label>:<p data-testid="parallel-files-only">项目没有声明测试。此次只核对文件完整性。</p>)}
      <div className="parallel-actions"><button type="button" className="subtle small-button" data-testid="parallel-verify" disabled={!catalogReady || waiting || !completePreview} onClick={()=>verify('combined')}>
        {busy==='verify' || activeCheck?'正在验证…':catalogReady && !tests.length?'核对合并文件':'运行合并验证'}</button>
        <button type="button" className="primary small-button" data-testid="parallel-accept" disabled={!catalogReady || waiting || !completePreview || !passed} onClick={()=>{setError('');setConfirmKey(reviewKey);setConfirm('accept');}}>采纳到原项目</button></div>
    </section>}
    {applied && <section className="parallel-section"><h3>原项目验证</h3><p>{fileLabel(parallel.applied?.files || review?.files || [])}{parallel.applied?.undo?'已撤销采纳。':'已采纳。'}
      {!parallel.applied?.undo && (latestCombined?.scriptId?'使用采纳前的同一测试复核原项目。':'使用文件完整性核对复查原项目。')}</p>
      <div className="parallel-actions">
        {!parallel.applied?.undo && <button type="button" className="subtle small-button" data-testid="parallel-verify-project" disabled={waiting || !reviewKey} onClick={()=>verify('project')}>{activeCheck?'正在复核…':'重新验证原项目'}</button>}
        <AdoptionUndo target={identity} receipt={parallel.applied?.undo} api={api} disabled={waiting}/>
      </div></section>}
    <CheckHistory runId={runId} checks={checks} reviewKey={reviewKey} branches={parallel.branches || []} steps={run.steps || []} request={request} visible={visible} hydrated={info?.stamp===stamp} onCancel={cancelCheck} cancelling={cancelling}/>
    {discardable.has(parallel.state) && <button className="project-text-action parallel-discard" type="button" data-testid="parallel-discard" disabled={waiting} onClick={()=>{setError('');setConfirm('discard');}}>放弃本轮试改</button>}
    {confirm && <PluginDialog title={confirm==='accept'?'采纳到原项目？':'放弃本轮试改？'} testId={'parallel-'+confirm+'-dialog'} busy={Boolean(busy)} onClose={()=>{setConfirm('');setError('');}} actions={<>
      <button type="button" className="subtle" data-testid="parallel-cancel-decision" disabled={Boolean(busy)} onClick={()=>{setConfirm('');setError('');}}>取消</button>
      <button type="button" className={confirm==='accept'?'primary':'plugin-danger-button'} disabled={waiting || confirm==='accept' && (confirmKey!==reviewKey || !completePreview || !passed) || confirm==='discard' && !discardable.has(parallel.state)}
        data-testid={'parallel-confirm-'+confirm} onClick={decide}>{confirm==='accept'?'确认采纳':'确认放弃'}</button></>}>
      {confirm==='accept'?<><p>将当前预览中的 {review?.files?.length || 0} 个文件写入原项目，随后{latestCombined?.scriptId?'在原项目再执行一次 '+(latestCombined.command || latestCombined.scriptId):'再核对一次文件完整性'}。</p>
        {info?.project && <p className="parallel-project">{info.project}</p>}</>:<p>原项目会保留现有文件。这一轮将标为已放弃，验证和职位执行记录仍可查看。</p>}
      {error && <p className="plugin-error" data-testid="parallel-error" role="alert">{error}</p>}
      {confirm==='accept' && confirmKey!==reviewKey && <p className="plugin-error" role="alert">预览已更新。请关闭此处并检查新的合并结果。</p>}
    </PluginDialog>}
  </div>;
}

export default function ParallelPane({project,thread,runId,request,visible,onReview}) {
  const runs=(thread?.runs || []).filter(run=>run.parallel);
  const [choice,setChoice]=useState(runId);
  useEffect(()=>{if(request?.panel==='parallel' && request.run)setChoice(request.run);},[request]);
  const run=runs.find(item=>item.id===choice) || runs.at(-1);
  return <section className="parallel-pane" data-testid="parallel-pane">
    {!run?<div className="project-empty"><Icon name="branch" size={23}/><strong>还没有并行试改</strong><p>从聊天输入区选择「并行试改」，给两个或更多目标分别派活。</p></div>:<>
      <label className="field parallel-run-choice">并行任务<select data-testid="parallel-run" value={run.id} onChange={event=>setChoice(event.target.value)}>
        {[...runs].reverse().map(item=><option key={item.id} value={item.id}>{item.prompt || '并行试改'}</option>)}</select></label>
      <ParallelReview key={run.id} project={project} threadId={thread.id} run={run} request={request} visible={visible} onReview={onReview}/>
    </>}
  </section>;
}
