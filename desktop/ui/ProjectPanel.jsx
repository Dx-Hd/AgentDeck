import React, {useEffect, useId, useMemo, useRef, useState} from 'react';
import {Icon} from './components.jsx';
import {Button} from './affectui/index.jsx';
import VisualPreview from './VisualPreview.jsx';
import VerificationPane from './VerificationPane.jsx';
import ParallelPane from './ParallelPane.jsx';
import Patch from './DiffPatch.jsx';
import GitDelivery from './GitDelivery.jsx';
import {stepChanges} from '../core/diff-lines.cjs';
import './preview.css';

const tabs=[['environment','环境'],['run','执行'],['preview','预览'],['diff','差异'],['verification','验证'],['parallel','并行改动'],['git','Git 交付']];
const message=error=>String(error?.message || error || '差异加载失败。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');

function RunChanges({run,project,initialStep,initialFile,location,showSteps=true,onReview}) {
  const [stepChoice,setStepChoice]=useState(initialStep || '');
  const [fileChoice,setFileChoice]=useState(initialFile || '');
  const [target,setTarget]=useState(location);
  const changes=useMemo(()=>(run.steps || []).map((step,index)=>({step,index,files:stepChanges(step,project)}))
    .filter(row=>row.files.size || row.step.id===target?.stepId),[run,project,target]);
  const stepId=target?.stepId || (changes.some(row=>row.step.id===stepChoice)?stepChoice:'');
  const visible=stepId?changes.filter(row=>row.step.id===stepId):changes;
  const names=[...new Set(visible.flatMap(row=>Array.from(row.files.keys())))];
  if(target?.file && !names.includes(target.file)) names.push(target.file);
  const file=target?.file || (names.includes(fileChoice)?fileChoice:names[0] || '');
  const selected=visible.filter(row=>row.files.has(file));

  if(!changes.length) return <div className="project-empty" data-testid="diff-empty"><Icon name="file" size={23}/><strong>这次任务没有记录文件差异</strong></div>;
  return <>
    <div className="project-diff-filters">
      {showSteps && <label className="project-select"><span>执行步骤</span><select value={stepId} data-testid="diff-step" onChange={e=>{setTarget(null);setStepChoice(e.target.value);}}>
        <option value="">全部有变更的步骤</option>{changes.map(({step,index})=><option key={step.id} value={step.id}>{index+1} · {step.roleName || step.goal || '执行步骤'}</option>)}
      </select></label>}
      <label className="project-select"><span>文件</span><select value={file} data-testid="diff-file" onChange={e=>{setTarget(null);setFileChoice(e.target.value);}}>
        {names.map(name=><option key={name} value={name}>{name}</option>)}
      </select></label>
    </div>
    <div className="project-diff-content" data-testid="diff-content">
      {target && !selected.length && <p className="project-file-note">原步骤未记录此文件的差异。</p>}
      {selected.map(({step,index,files})=><section className="project-file-change" key={step.id}>
        {showSteps && <h3><span>{index+1} · {step.roleName || '执行步骤'}</span></h3>}
        {files.get(file).length?files.get(file).map((patch,i)=><Patch key={file+i} text={patch}
          location={target?.stepId===step.id && target.file===file && target.block===i?target:undefined}
          review={onReview && step.access==='write'?{file,block:i,roleName:step.roleName,onSubmit:selection=>onReview(run.id,step.id,selection)}:undefined}/>):
          <p className="project-file-note">{target?'原步骤未记录此文件的差异。':'此步骤记录了文件路径，未提供逐行差异。'}</p>}
      </section>)}
    </div>
  </>;
}

function DiffPane({thread,project,runId,stepId,file,location,onReview}) {
  const runs=thread?.runs || [];
  const [choice,setChoice]=useState(runId || '');
  const run=runs.find(r=>r.id===choice) || (location?null:runs.at(-1));
  if(location && (!run || (run.id===runId && !run.steps?.some(step=>step.id===stepId)))) {
    return <div className="project-empty" data-testid="diff-empty"><Icon name="file" size={23}/><strong>原任务或步骤已不可用</strong></div>;
  }
  if(!run) return <div className="project-empty" data-testid="diff-empty"><Icon name="file" size={23}/><strong>还没有任务差异</strong><p>职位修改文件后，可以在这里按步骤查看。</p></div>;
  return <div className="project-diff-view">
    {runs.length>1 && <label className="project-select project-run-choice"><span>任务</span><select data-testid="diff-run" value={run.id} onChange={e=>setChoice(e.target.value)}>
      {runs.map((item,i)=><option key={item.id} value={item.id}>{i+1} · {item.prompt || '任务'}</option>)}
    </select></label>}
    <RunChanges key={run.id+'|'+(stepId || '')} run={run} project={project} initialStep={run.id===runId?stepId:null}
      initialFile={run.id===runId?file:null} location={run.id===runId?location:undefined} onReview={onReview}/>
  </div>;
}

function VisualChanges({thread,choice,project,onBack,onReview}) {
  const p=thread?.visualEdits?.find(item=>item.id===choice.id);
  const [view,setView]=useState({data:null,error:''});
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let current=true;
    setView({data:null,error:''});
    Promise.resolve().then(()=>window.agentDeck.visualDiff({threadId:thread.id,proposalId:choice.id})).then(
      data=>{if(current)setView({data,error:''});},
      err=>{if(current)setView({data:null,error:message(err)});}
    );
    return ()=>{current=false;};
  },[thread?.id,choice.id,p?.revision,p?.state,retry]);
  const run=useMemo(()=>view.data?{id:p?.runId,steps:[{id:choice.id,roleName:p?.roleName || '负责职位',access:'write',files:view.data.files || [],diff:view.data.diff || ''}]}:null,[view.data,choice.id,p?.runId,p?.roleName]);
  return <div className="project-diff-view">
    <div className="visual-diff-heading"><strong>此处累计试改</strong><button type="button" className="project-text-action" data-testid="visual-diff-back" onClick={onBack}>返回预览</button></div>
    {run?<RunChanges run={run} project={project} initialFile={choice.file} showSteps={false} onReview={onReview && p && ['ready','accepted'].includes(p.state)?(id,_step,selection)=>onReview(id,undefined,selection,p.id):undefined}/>:
      <div className="project-empty" role={view.error?'alert':'status'}><strong>{view.error || '正在读取累计差异…'}</strong>{view.error && <button type="button" className="project-text-action" onClick={()=>setRetry(n=>n+1)}>重试</button>}</div>}
  </div>;
}

export function ProjectPanel({project,thread,runId,stepId,inspectRequest,initialChoice,onTabSelect,onClose,environment,children,roles,visualFocus,onVisualSubmit,onVisualAccept,onVisualDiscard,onRetry,onReview,onOpenVerification,overviewBack}) {
  const pending=(thread?.visualEdits || []).filter(item=>item.state==='ready').length;
  const deliveryRun=thread?.runs.find(item=>item.id===runId) || thread?.runs.at(-1);
  const restored=initialChoice?.proposalId && thread?.visualEdits?.find(item=>item.id===initialChoice.proposalId);
  const initialTab=initialChoice?.proposalId && !restored?'preview':initialChoice?.tab;
  const initialPreview=initialTab?initialTab==='preview':Boolean(visualFocus?.id || visualFocus?.open);
  const [tab,setTab]=useState(()=>initialTab || (visualFocus?.diff?'diff':initialPreview?'preview':inspectRequest?.panel || 'environment'));
  const [expanded,setExpanded]=useState(false);
  const [previewOpened,setPreviewOpened]=useState(initialPreview);
  const [verificationOpened,setVerificationOpened]=useState(false);
  const [parallelOpened,setParallelOpened]=useState(false);
  useEffect(()=>{if(tab==='verification')setVerificationOpened(true);},[tab]);
  useEffect(()=>{if(tab==='parallel')setParallelOpened(true);},[tab]);
  const [visualDiff,setVisualDiff]=useState(()=>restored?{id:restored.id,file:restored.target.file}:
    !initialTab && visualFocus?.diff?{id:visualFocus.id}:null);
  const group=useId();
  const prior=useRef({inspectRequest,runId,stepId,visualFocus});
  useEffect(()=>{
    const previous=prior.current;
    if((visualFocus?.id || visualFocus?.open) && previous.visualFocus!==visualFocus) {
      setPreviewOpened(true);
      setTab(visualFocus.diff?'diff':'preview');
      setVisualDiff(visualFocus.diff?{id:visualFocus.id}:null);
    } else if(previous.inspectRequest!==inspectRequest || previous.runId!==runId || previous.stepId!==stepId) {
      setTab(inspectRequest?.panel || 'environment');
      setVisualDiff(null);
    }
    prior.current={inspectRequest,runId,stepId,visualFocus};
  },[inspectRequest,runId,stepId,visualFocus]);
  const scope=(thread?.id || '')+'|'+(project || '');
  function selectTab(id) {
    if(id==='preview') setPreviewOpened(true);
    if(id==='verification') setVerificationOpened(true);
    if(id==='diff') setVisualDiff(null);
    onTabSelect?.(id);
    setTab(id);
  }
  function keyDown(e,index) {
    const next=({ArrowRight:(index+1)%tabs.length,ArrowLeft:(index+tabs.length-1)%tabs.length,Home:0,End:tabs.length-1})[e.key];
    if(next===undefined) return;
    e.preventDefault();selectTab(tabs[next][0]);
    e.currentTarget.parentElement.querySelectorAll('[role=tab]')[next]?.focus();
  }
  return <section className={'project-panel project-'+tab+(expanded?' project-expanded':'')} aria-label="项目面板" data-testid="project-panel">
    {overviewBack && <div className="project-overview-back">{overviewBack}</div>}
    <div className="project-panel-bar"><div className="project-tabs" role="tablist" aria-label="项目面板">
      {tabs.map(([id,label],i)=><button key={id} type="button" role="tab" id={group+'-'+id} aria-selected={tab===id} aria-controls={group+'-body'} tabIndex={tab===id?0:-1} data-testid={'panel-tab-'+id} onClick={()=>selectTab(id)} onKeyDown={e=>keyDown(e,i)}>{label}{id==='preview' && pending>0 && <small className="visual-pending-count" title={pending+' 处待采纳'} aria-label={pending+' 处待采纳'}>{pending}</small>}</button>)}
    </div><div className="project-panel-actions">
      <Button className="icon-btn" size="sm" variant="ghost" title={expanded?'还原面板宽度':'展开面板'} aria-label={expanded?'还原面板宽度':'展开面板'}
        aria-pressed={expanded} data-testid="panel-expand" onClick={()=>setExpanded(!expanded)} icon={<Icon name="sidebar" size={16}/>}/>
      <Button className="icon-btn" size="sm" variant="ghost" title="收起项目面板" aria-label="收起项目面板"
        data-testid="panel-close" onClick={onClose} icon={<Icon name="close" size={16}/>}/>
    </div></div>
    <div role="tabpanel" id={group+'-body'} aria-labelledby={group+'-'+tab} className="project-panel-body">
      {tab==='environment' && environment}
      {tab==='run' && children}
      {(parallelOpened || tab==='parallel') && <div className="project-parallel-slot" hidden={tab!=='parallel'}><ParallelPane key={scope} project={project} thread={thread} runId={runId} request={inspectRequest} visible={tab==='parallel'} onReview={onReview}/></div>}
      {(verificationOpened || tab==='verification') && <div className="project-verification-slot" hidden={tab!=='verification'}><VerificationPane key={scope} project={project} thread={thread} runId={runId} request={inspectRequest} visible={tab==='verification'}/></div>}
      {previewOpened && <div className="project-preview-slot" hidden={tab!=='preview'}><VisualPreview key={scope} project={project} thread={thread} roles={roles} visible={tab==='preview'} visualFocus={visualFocus} onVisualSubmit={onVisualSubmit} onVisualAccept={onVisualAccept} onVisualDiscard={onVisualDiscard} onRetry={onRetry} onDiff={(id,file)=>{onTabSelect?.('diff',id);setVisualDiff({id,file});setTab('diff');}}/></div>}
      {tab==='diff' && (visualDiff?<VisualChanges key={scope+'|'+visualDiff.id} thread={thread} choice={visualDiff} project={project} onBack={()=>selectTab('preview')} onReview={onReview}/>:
        <DiffPane key={scope+'|'+runId+'|'+(inspectRequest?.diffRevision || 0)} project={project} thread={thread}
          runId={runId} stepId={stepId} file={inspectRequest?.file} location={inspectRequest?.location} onReview={onReview}/>)}
      {tab==='git' && <GitDelivery key={scope} thread={thread} threadId={thread?.id} runId={deliveryRun?.id} run={deliveryRun}
        request={inspectRequest} onOpenVerification={onOpenVerification}/>}
    </div>
  </section>;
}
