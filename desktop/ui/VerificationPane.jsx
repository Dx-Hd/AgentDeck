import React,{useEffect,useMemo,useRef,useState} from 'react';
import {Icon,projectName,timeText} from './components.jsx';
import {failedTestSelection,localVerificationUrl,mergeVerifications,parseExpectedCount,verificationDuration,verificationSteps} from './verification-view.mjs';
import {Origin,receiptId,sourcePath,useHistoryHit} from './HistoryOrigin.jsx';
import VerificationLog from './VerificationLog.jsx';
import './verification.css';

const actionNames={fill:'填写',click:'点击',assertText:'断言文字',assertCount:'断言数量'};
const statusNames={running:'执行中',passed:'通过',failed:'失败',interrupted:'已中断',cancelled:'已停止',skipped:'未执行'};
const continuationNames={pending:'验证通过后继续审查',resumed:'已接回原审查',skipped:'未接回原审查'};
const serverNames={running:'运行中',starting:'启动中',stopping:'停止中',stopped:'已停止',failed:'启动失败',idle:'未启动'};
const noRecords=[];
const human=error=>String(error?.message || error || '操作未完成。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
let stepNumber=0;
const newStep=(action='assertText')=>({key:++stepNumber,action,selector:'',value:''});

function useInfo({api,visible,threadId,runId,project,revision,working,token,testRequest}) {
  const scope=JSON.stringify([project,threadId,runId]);
  const [result,setResult]=useState(null);
  useEffect(()=>{
    if(!visible || !project) return;
    let current=true,timer;
    async function read() {
      try {
        const info=await api.verificationInfo({...(threadId?{threadId}:{}),...(runId?{runId}:{})});
        if(!current) return;
        setResult({scope,info,testRequest});
        const active=working || ['running','starting','stopping'].includes(info.server?.state) || info.records?.some(record=>record?.state==='running');
        if(active) timer=setTimeout(read,info.server?.url&&!working?1800:650);
      } catch(error) {
        if(current) {setResult(old=>({scope,info:old?.scope===scope?old.info:null,error:human(error),testRequest}));if(working)timer=setTimeout(read,1000);}
      }
    }
    read();
    return ()=>{current=false;clearTimeout(timer);};
  },[api,visible,threadId,runId,project,scope,revision,working,token,testRequest]);
  return result?.scope===scope?result:null;
}

function ImageViewer({src,onClose}) {
  const dialog=useRef(null);
  useEffect(()=>{const target=dialog.current;target.showModal();return ()=>{if(target.open)target.close();};},[]);
  return <dialog className="verify-image-dialog" ref={dialog} aria-label="验证截图" onCancel={event=>{event.preventDefault();onClose();}}>
    <div><strong>验证截图</strong><button type="button" className="icon-btn" onClick={onClose} aria-label="关闭截图"><Icon name="close" size={16}/></button></div>
    <img src={src} alt="验证结束时的浏览器画面"/>
  </dialog>;
}

function EvidenceImage({record,threadId,runId,api}) {
  const [image,setImage]=useState(''),[open,setOpen]=useState(false),[zoom,setZoom]=useState(false);
  const [loading,setLoading]=useState(false),[error,setError]=useState('');
  const mounted=useRef(false);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  async function toggle() {
    if(image){setOpen(!open);return;}
    if(loading)return;
    setLoading(true);setError('');
    try {
      const url=await api.verificationImage({threadId,runId,id:record.id});
      if(typeof url!=='string' || !url.startsWith('data:image/jpeg;base64,')) throw new Error('未能读取这条记录的 JPEG 截图。');
      if(mounted.current){setImage(url);setOpen(true);}
    } catch(problem){if(mounted.current)setError(human(problem));}
    finally {if(mounted.current)setLoading(false);}
  }
  return <div className="verify-evidence"><button type="button" className="project-text-action" data-testid={'verification-image-'+record.id} onClick={toggle} disabled={loading} aria-expanded={open}>
    <Icon name="screen" size={13}/>{loading?'正在读取…':open?'收起截图':'查看截图'}</button>
    {error && <p className="inline-error" role="alert">{error}</p>}
    {open && <><button type="button" className="verify-thumbnail" aria-label="放大截图" onClick={()=>setZoom(true)}>
      <img data-testid={'verification-screenshot-'+record.id} src={image} alt="本次验证的页面截图"/></button>
      {record.imageSHA256 && <code className="verify-hash">SHA-256 {record.imageSHA256}</code>}</>}
    {zoom && <ImageViewer src={image} onClose={()=>setZoom(false)}/>}
  </div>;
}

function RecordCard({record,expanded,onExpand,onRepeat,onStop,onContinue,continueError,canRun,cancelling,threadId,runId,api,now,hit,visible}) {
  const running=record.state==='running';
  const liveLog=running && record.kind==='test' && !record.legacy;
  const elapsed=verificationDuration((record.finishedAt ?? (running?now:NaN))-record.startedAt);
  const browser=record.kind==='browser';
  const plan=record.steps || [],results=record.results || [];
  const rows=Array.from({length:Math.max(plan.length,results.length)},(_,i)=>({step:plan[i] || {},result:results[i]}));
  const repeatable=browser?Boolean(record.url && plan.length):Boolean(record.scriptId);
  const [key,number,part]=sourcePath(hit,'verification') || [];
  const origin=hit?<Origin hit={hit} record={record} anchor="verification"/>:null;
  return <article className="verify-record" data-testid={'verification-record-'+record.id}>
    <div className="verify-record-head"><button type="button" className="verify-disclosure" data-testid={'verification-details-'+record.id} onClick={onExpand} aria-expanded={expanded}>
      <Icon name={expanded?'down':'chevron'} size={12}/><strong>{browser?'浏览器验证':record.preReview?'审查前测试':record.automaticReview?'自动补测':record.required?'项目必跑测试':'项目测试'}</strong></button>
      <span className={'verify-state '+record.state} data-testid={'verification-status-'+record.id}>{statusNames[record.state] || record.state}</span>
    </div>
    <div className="verify-record-meta"><time title={new Date(record.startedAt).toLocaleString('zh-CN',{hour12:false})}>{timeText(record.startedAt)}</time>
      {elapsed && <span data-testid={'verification-duration-'+record.id}>{elapsed}</span>}
      {Number.isInteger(record.exitCode) && <span>退出码 {record.exitCode}</span>}
      {record.reviewContinuation && <span data-testid={'verification-review-status-'+record.id}>
        {continuationNames[record.reviewContinuation.state]}</span>}
      {onContinue && <button type="button" className="project-text-action" disabled={!canRun}
        data-testid={'verification-continue-saved-'+record.id} onClick={onContinue}>用这次结果继续审查</button>}
      {running?(!record.legacy && <button type="button" className="project-text-action" disabled={cancelling} data-testid={'verification-cancel-'+record.id} onClick={()=>onStop(record.id)}>{cancelling?'正在停止…':'停止验证'}</button>):
        repeatable && <button type="button" className="project-text-action" disabled={!canRun} data-testid={'verification-rerun-'+record.id}
          title={record.required?'复测本轮必跑脚本并更新任务结果':'使用这条记录的原脚本或浏览器步骤再次验证'} onClick={()=>onRepeat(record)}><Icon name="retry" size={12}/>{record.required?'复测必跑测试':'重新运行'}</button>}
    </div>
    {continueError && <p className="inline-error" role="alert">{continueError}</p>}
    {expanded && <div className="verify-record-body">
      {record.command && <code>{key==='command'?origin:record.command}</code>}{record.url && <code>{key==='url'?origin:record.url}</code>}{record.finalUrl && (record.finalUrl!==record.url || key==='finalUrl') && <p>结束地址 <code>{key==='finalUrl'?origin:record.finalUrl}</code></p>}
      {record.error && <p className="inline-error">{key==='error'?origin:record.error}</p>}
      {record.reviewContinuation?.error && <p className="verify-note">{record.reviewContinuation.error}</p>}
      {record.savedReviewProof?.fileScope && <p className="verify-note">
        {record.savedReviewProof.workspace?'已记录补测文件指纹。':'文件指纹无法确认，Codex 自动接续将停止。'}
        {record.savedReviewProof.fileScope}
      </p>}
      {rows.length>0 && <ol className="verify-result-list">{rows.map(({step,result},index)=>{
        const action=result?.action || step.action;
        const duration=verificationDuration(result?.durationMs ?? result?.elapsedMs ?? (result?.finishedAt-result?.startedAt));
        const state=result?.state || (running?'waiting':'skipped');
        const expectedCount=action==='assertCount'?(parseExpectedCount(step.value) ?? parseExpectedCount(result?.expectedCount)):null;
        const actualCount=action==='assertCount'?parseExpectedCount(result?.actualCount):null;
        return <li key={index} data-testid={'verification-result-'+record.id+'-'+index}>
          <div><strong>{index+1}. {actionNames[action] || '操作'}</strong><span className={'verify-state '+state}>{state==='waiting'?'等待':statusNames[state] || state}</span>{duration && <small>{duration}</small>}</div>
          <code>{number===index && part==='selector'?origin:result?.selector || step.selector}</code>
          {(step.action==='assertText' || number===index && part==='value' && action!=='assertCount') && <p>预期文字 <span>{number===index && part==='value'?origin:step.value}</span></p>}
          {action==='assertCount' && (expectedCount!==null || actualCount!==null) && <p>
            {expectedCount!==null && <>期望数量 <span>{number===index && (part==='value' || part==='expectedCount')?origin:String(expectedCount)}</span></>}
            {actualCount!==null && <>{expectedCount!==null?' · ':''}实际数量 <span>{number===index && part==='actualCount'?origin:String(actualCount)}</span></>}
          </p>}
          {result?.detail && <p>{number===index && part==='detail'?origin:result.detail}</p>}
          {number===index && !['selector','value','expectedCount','actualCount','detail'].includes(part) && origin}
        </li>;
      })}</ol>}
      {record.log && <VerificationLog id={record.id} log={record.log} active={visible && liveLog} visible={visible}
        origin={!liveLog && key==='log'?origin:null}/>}
      {record.hasImage && <EvidenceImage record={record} threadId={threadId} runId={runId} api={api}/>}
      {record.evidenceError && <p className="verify-note">截图记录 · {key==='evidenceError'?origin:record.evidenceError}</p>}
      {hit && !['command','url','finalUrl','error','steps','results','log','evidenceError'].includes(key) && origin}
    </div>}
  </article>;
}

function ScriptChoice({scripts,selected,onChange,id,label}) {
  const missing=selected && !scripts.some(script=>script.id===selected);
  return <label className="project-select"><span>{label}</span><select data-testid={id} value={selected || scripts[0]?.id || ''} disabled={!scripts.length && !missing} onChange={event=>onChange(event.target.value)}>
    {!scripts.length&&!missing && <option value="">未发现可用脚本</option>}
    {missing && <option value={selected} disabled>原脚本已不存在</option>}
    {scripts.map(script=><option value={script.id} key={script.id} title={script.command}>{script.label || script.id}</option>)}
  </select></label>;
}

function BrowserSteps({fields,onChange}) {
  const group=useRef(null);
  const edit=(key,patch)=>onChange(current=>current.map(item=>item.key===key?{...item,...patch}:item));
  function move(index,direction) {
    const target=index+direction;
    onChange(current=>{
      const next=[...current];
      [next[index],next[target]]=[next[target],next[index]];
      return next;
    });
    requestAnimationFrame(()=>group.current?.querySelector('[data-testid="verification-step-action-'+target+'"]')?.focus({preventScroll:true}));
  }
  function add() {
    onChange(current=>[...current,newStep()]);
    requestAnimationFrame(()=>group.current?.querySelector('[data-testid="verification-step-action-'+fields.length+'"]')?.focus());
  }
  return <div ref={group}><ol className="verify-step-list">{fields.map((step,i)=><li key={step.key}>
    <div className="verify-step-head"><span>步骤 {i+1}</span><div>
      <button type="button" disabled={!i} onClick={()=>move(i,-1)} data-testid={'verification-step-up-'+i} aria-label={'上移步骤 '+(i+1)} title="上移">↑</button>
      <button type="button" disabled={i===fields.length-1} onClick={()=>move(i,1)} data-testid={'verification-step-down-'+i} aria-label={'下移步骤 '+(i+1)} title="下移">↓</button>
      <button type="button" disabled={fields.length===1} onClick={()=>onChange(current=>current.filter(item=>item.key!==step.key))} data-testid={'verification-step-remove-'+i} aria-label={'移除步骤 '+(i+1)} title="移除"><Icon name="close" size={12}/></button>
    </div></div>
    <div className="verify-step-target"><label className="field">操作<select data-testid={'verification-step-action-'+i} value={step.action} onChange={e=>edit(step.key,{action:e.target.value})}>
      {Object.entries(actionNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
      <label className="field">CSS 选择器<input data-testid={'verification-step-selector-'+i} maxLength={512} value={step.selector} placeholder={step.action==='fill'?'例如，#search':step.action==='click'?'例如，button[type="submit"]':step.action==='assertCount'?'例如，.result-item':'例如，#result'} onChange={e=>edit(step.key,{selector:e.target.value})}/></label>
    </div>
    {step.action==='assertCount' ? <label className="field">期望数量<input type="text" inputMode="numeric" data-testid={'verification-step-value-'+i} maxLength={24} value={step.value ?? ''}
      placeholder="例如，0" onChange={e=>edit(step.key,{value:e.target.value})}/>
      <small className="verify-note" data-testid={'verification-step-count-hint-'+i}>统计所有匹配元素，包括隐藏元素。</small>
      {String(step.value ?? '').trim()!=='' && parseExpectedCount(step.value)===null && <span className="inline-error">请输入非负安全整数（如 0、1、3）。</span>}
    </label> : step.action!=='click' && <label className="field">{step.action==='fill'?'填写内容':'必须包含的文字'}<textarea data-testid={'verification-step-value-'+i} rows={2} maxLength={2000} value={step.value ?? ''}
      placeholder={step.action==='fill'?'可留空以清除输入':'输入页面元素应包含的原文'} onChange={e=>edit(step.key,{value:e.target.value})}/></label>}
  </li>)}</ol><button type="button" className="project-text-action" data-testid="verification-add-step" disabled={fields.length>=24} onClick={add}><Icon name="plus" size={13}/>添加步骤</button></div>;
}

function VerificationWorkspace({project,threadId,run,request,reviewContinuation,visible,api,draft,onDraft}) {
  const runId=run?.id || '',snapshot=run?.verifications || noRecords;
  const [token,setToken]=useState(0),[serverAction,setServerAction]=useState(''),[pending,setPending]=useState(false),[cancelling,setCancelling]=useState('');
  const [notice,setNotice]=useState(''),[completed,setCompleted]=useState([]),[expanded,setExpanded]=useState(null),[continuing,setContinuing]=useState(false);
  const [continueError,setContinueError]=useState(null);
  const [selectedRequest,setSelectedRequest]=useState(null);
  const [handledTestRequest,setHandledTestRequest]=useState(null);
  const hit=useHistoryHit('verification',runId);
  const [now,setNow]=useState(Date.now);
  const mounted=useRef(false),sendLock=useRef(false),controlLock=useRef(false),history=useRef(null);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  useEffect(()=>{if(!visible)setSelectedRequest(null);},[visible]);
  const revision=JSON.stringify([run?.state,snapshot.map((record,index)=>record &&
    [receiptId(record,index),record.state,record.reviewContinuation?.state])]);
  const testRequest=request?.selectFailedTest && request.run===runId?request:null;
  const state=useInfo({api,visible,threadId,runId,project,revision,working:Boolean(pending || serverAction || cancelling),token,testRequest});
  const info=state?.info,server=info?.server;
  const records=useMemo(()=>{
    const archived=snapshot.flatMap((item,index)=>item && !item.id && (item.state || receiptId(item,index)===hit?.recordId)?
      [{...item,id:receiptId(item,index),legacy:true,hasImage:false}]:[]);
    const live=info?.records?.filter(record=>record?.state==='running');
    return mergeVerifications(archived,info?.records,completed,snapshot,live);
  },[info?.records,completed,snapshot,hit]);
  const focused=hit?.recordId || (request?.panel==='verification' && request.run===runId && request.recordId);
  const hasFocused=Boolean(focused && records.some(record=>record.id===focused));
  useEffect(()=>{
    if(!visible || !hasFocused)return;
    setExpanded(focused);
    const frame=requestAnimationFrame(()=>history.current?.querySelector('[data-testid="verification-record-'+CSS.escape(focused)+'"]')?.scrollIntoView({block:'nearest'}));
    return ()=>cancelAnimationFrame(frame);
  },[request,visible,focused,hasFocused]);
  const last=records.at(-1),running=records.find(record=>record.state==='running' && !record.legacy);
  const canRun=Boolean(project && threadId && runId && !running && !pending && !continuing);
  const canRecheck=Boolean(canRun && api.recheckRequiredTest && run.requiredTest && !['running','queued'].includes(run.state) &&
    run.steps?.length && run.steps.every(step=>step.state==='completed'));
  const serverLive=['starting','running','stopping'].includes(server?.state);
  const urlText=draft.url ?? server?.url ?? '',url=localVerificationUrl(urlText);
  const plan=useMemo(()=>verificationSteps(draft.steps),[draft.steps]);
  const expected=(items,choice,defaultId)=>items?.find(item=>item.id===choice) || items?.find(item=>item.id===defaultId) || items?.[0];
  const dev=expected(info?.servers,draft.serverScript),test=expected(info?.tests,draft.testScript,info?.defaultTest);
  const update=(key,value)=>onDraft(current=>({...current,[key]:typeof value==='function'?value(current[key]):value}));
  const selectingTest=Boolean(testRequest && handledTestRequest!==testRequest);
  useEffect(()=>{
    if(!visible || !selectingTest || (canRun && state?.testRequest!==testRequest)) return;
    setHandledTestRequest(testRequest);
    if(!canRun || state.error) return;
    const id=failedTestSelection(snapshot,testRequest.recordId,project,info);
    if(id && draft.testScript!==id) onDraft({...draft,testScript:id});
  },[visible,selectingTest,canRun,state,testRequest,info,project,snapshot,draft,onDraft]);
  useEffect(()=>{
    if(!visible || !running) return;
    setNow(Date.now());const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[visible,running?.id]);
  const refresh=()=>setToken(n=>n+1);
  async function control(name,operation) {
    if(controlLock.current) return;
    controlLock.current=true;setServerAction(name);setNotice('');
    try {await operation();}
    catch(problem){if(mounted.current)setNotice(human(problem));}
    finally {controlLock.current=false;if(mounted.current){setServerAction('');refresh();}}
  }
  async function submit(input,required=false,allowContinuation=false) {
    if(!(required?canRecheck:canRun) || sendLock.current) return;
    const continuation=allowContinuation && visible && selectedRequest===request && reviewContinuation;
    setSelectedRequest(null);
    sendLock.current=true;setPending(true);setNotice('');setExpanded(null);
    try {
      const result=await (required?api.recheckRequiredTest:api.verifyProject)({threadId,runId,...input,
        ...(continuation?{reviewContinuation:continuation}:{})});
      if(mounted.current && result?.id) {
        setCompleted(old=>mergeVerifications(old,[result]));
        if(continuation) setExpanded(result.id);
      }
    } catch(problem){if(mounted.current)setNotice(human(problem));}
    finally {sendLock.current=false;if(mounted.current){setPending(false);refresh();}}
  }
  async function stop(id) {
    if(cancelling) return;
    setCancelling(id);setNotice('');
    try {await api.verificationCancel({threadId,runId,id});}
    catch(problem){if(mounted.current)setNotice(human(problem));}
    finally {if(mounted.current){setCancelling('');refresh();}}
  }
  async function continueReview(record) {
    if(!canRun || sendLock.current) return;
    sendLock.current=true;setContinuing(true);setExpanded(record.id);setContinueError(null);
    try {
      const result=await api.verificationContinueReview({threadId,runId,id:record.id});
      if(mounted.current) setCompleted(old=>mergeVerifications(old,[result]));
    } catch(problem){if(mounted.current)setContinueError({id:record.id,message:human(problem)});}
    finally {sendLock.current=false;if(mounted.current){setContinuing(false);refresh();}}
  }
  function repeat(record) {
    if(record.required) return submit(record.legacy?{}:{id:record.id},true);
    return submit(record.kind==='test'?{kind:'test',scriptId:record.scriptId}:{kind:'browser',url:record.url,steps:record.steps.map(({action,selector,value})=>({action,selector,...(action==='click'?{}:{value:value ?? ''})}))});
  }
  const context=threadId?{threadId}:{};
  function openHistory() {history.current?.scrollIntoView({block:'start'});history.current?.focus({preventScroll:true});}
  return <>
    <div className="verify-tools"><button type="button" className="project-text-action" data-testid="verification-refresh" onClick={refresh}><Icon name="retry" size={12}/>刷新脚本和服务</button>
      <button type="button" className="project-text-action" data-testid="verification-jump-history" onClick={openHistory}>验证记录 · {records.length}</button></div>
    {(notice || state?.error) && <p className="inline-error" role="alert">{notice || state.error}</p>}
    {info?.error && <p className="inline-error" role="alert" data-testid="verification-catalog-error">{info.error}</p>}
    {(running || pending) && <div className="verify-progress" role="status" data-testid="verification-progress"><Icon name="clock" size={13}/>
      <span>{running?(running.kind==='test'?(running.preReview?'审查前测试执行中':running.automaticReview?'自动补测进行中':running.required?'必跑测试执行中':'项目测试执行中'):'浏览器验证执行中'):'正在提交验证…'}</span>
      {running && <button type="button" className="project-text-action" disabled={Boolean(cancelling)} data-testid="verification-active-stop" onClick={()=>stop(running.id)}>停止</button>}</div>}
    <section className="verify-section"><h3><Icon name="screen" size={15}/>开发服务</h3>
      <div className="verify-script-row"><ScriptChoice scripts={info?.servers || []} selected={draft.serverScript} onChange={value=>update('serverScript',value)} id="verification-server-script" label="项目启动脚本"/>
        {serverLive?<button type="button" className="project-action" data-testid="verification-server-stop" disabled={Boolean(serverAction)} onClick={()=>control('stop',()=>api.verificationStopServer(context))}>停止服务</button>:
          <button type="button" className="project-action" data-testid="verification-server-start" disabled={!dev || Boolean(serverAction)} onClick={()=>control('start',()=>api.verificationStartServer({...context,scriptId:dev.id}))}>{serverAction==='start'?'启动中…':'启动服务'}</button>}</div>
      {server?.state && <p className="verify-server-state" data-testid="verification-server-state">{serverNames[server.state] || server.state}{server.command && <> · <code>{server.command}</code></>}{Number.isInteger(server.exitCode)?' · 退出码 '+server.exitCode:''}</p>}
      {server?.error && <p className="inline-error" data-testid="verification-server-error">{server.error}</p>}
      {server?.log && <details className="verify-server-log"><summary>服务日志</summary><pre className="verify-log" data-testid="verification-server-log" tabIndex={0}>{server.log}</pre></details>}
      <div className="verify-script-row"><label className="field">本机服务地址<input type="text" spellCheck={false} placeholder="http://localhost:3000" value={urlText} data-testid="verification-url" onChange={e=>update('url',e.target.value)}/></label>
        <button type="button" className="project-action" data-testid="verification-preview" disabled={!url || Boolean(serverAction)} onClick={()=>control('preview',()=>api.verificationPreview({...context,url}))}><Icon name="open" size={13}/>打开预览</button></div>
      {urlText.trim() && !url && <p className="inline-error">请输入 localhost、127.x.x.x 或 [::1] 的 HTTP 或 HTTPS 地址。</p>}
      {server?.url && localVerificationUrl(server.url)!==url && <button type="button" className="project-text-action" data-testid="verification-use-server-url" onClick={()=>update('url',server.url)}>使用脚本启动的地址</button>}
    </section>
    {!runId && <p className="verify-note" data-testid="verification-needs-run">运行一轮任务后，可把测试与浏览器验证记录保存到该轮。</p>}
    {reviewContinuation && <label className="verify-review-choice">
      <input type="checkbox" data-testid="verification-continue-review" disabled={!canRun}
        checked={selectedRequest===request} onChange={event=>setSelectedRequest(event.target.checked?request:null)}/>
      通过后继续审查
    </label>}
    <section className="verify-section"><h3><Icon name="terminal" size={15}/>项目测试</h3>
      <div className="verify-script-row"><ScriptChoice scripts={info?.tests || []} selected={test?.id} onChange={value=>{setHandledTestRequest(testRequest);update('testScript',value);}} id="verification-test-script" label="测试脚本"/>
        <button type="button" className="project-action" data-testid="verification-test-run" disabled={!canRun || !test || selectingTest} onClick={()=>submit({kind:'test',scriptId:test.id},false,true)}>运行测试</button></div>
      {test && <code className="verify-command">{test.command}</code>}
      {canRecheck && !records.some(record=>record.required) && <button type="button" className="project-text-action" data-testid="verification-required-start"
        onClick={()=>submit({},true)}><Icon name="retry" size={12}/>运行本轮必跑测试</button>}
    </section>
    <section className="verify-section"><h3><Icon name="verify" size={15}/>浏览器验证</h3>
      <BrowserSteps fields={draft.steps} onChange={value=>update('steps',value)}/>
      <div className="verify-browser-submit"><button type="button" className="primary" data-testid="verification-browser-run" disabled={!canRun || !plan || !url} onClick={()=>submit({kind:'browser',url,steps:plan},false,true)}>验证网页</button>
        {runId && !url && <small>先填写上方的本机服务地址。</small>}</div>
    </section>
    <section className="verify-history" ref={history} tabIndex={-1} aria-label="本轮验证记录" data-testid="verification-history"><h3>本轮验证记录 <span>{records.length}</span></h3>
      {!last?<p className="verify-note">执行后，这里会保留结果和日志。</p>:records.slice().reverse().map(record=>{
        const open=(expanded ?? last.id)===record.id;
        const onContinue=api.verificationContinueReview && info?.reviewReceipts?.includes(record.id) &&
          record.reviewContinuation?.state!=='resumed'?()=>continueReview(record):undefined;
        return <RecordCard key={record.id} record={record} expanded={open} hit={hit?.recordId===record.id?hit:null} onExpand={()=>setExpanded(open?'':record.id)} onRepeat={repeat} onStop={stop} onContinue={onContinue}
          continueError={continueError?.id===record.id?continueError.message:''} canRun={record.required?canRecheck:canRun} cancelling={cancelling===record.id} threadId={threadId} runId={runId} api={api} now={now} visible={visible}/>;
      })}
    </section>
  </>;
}

export default function VerificationPane({project,thread,runId,request,visible,api=window.agentDeck}) {
  const runs=thread?.runs || [];
  const [choice,setChoice]=useState(runId || ''),[drafts,setDrafts]=useState({});
  const run=runs.find(item=>item.id===choice) || runs.at(-1);
  const target=request?.run===run?.id && run===runs.at(-1) && !run?.parallel && !run?.proposalId && request?.reviewContinuation;
  const reviewContinuation=target && run.steps.some(step=>step.id===target.stepId && step.state==='failed' &&
    step.verdict==='unverified' && (step.attempt || 1)===target.expectedAttempt)?target:undefined;
  useEffect(()=>{if(runId)setChoice(runId);},[runId,request]);
  const key=run?.id || 'new';
  const emptyDraft=useMemo(()=>({url:null,serverScript:'',testScript:'',steps:[newStep()]}),[key]);
  return <div className="verification-pane" data-testid="verification-pane">
    {!project?<div className="project-empty"><Icon name="folder" size={23}/><strong>先选择项目文件夹</strong></div>:<>
      <div className="verify-heading"><h2>项目验证</h2><span title={project}><Icon name="folder" size={12}/>{projectName(project)}</span></div>
      {run && <label className="project-select">记录到任务轮次<select data-testid="verification-run" value={run.id} onChange={event=>setChoice(event.target.value)}>
        {runs.map((item,i)=><option value={item.id} key={item.id}>{i+1} · {item.prompt || '任务'}</option>)}</select></label>}
      <VerificationWorkspace key={key} project={project} threadId={thread?.id || ''} run={run} request={request} reviewContinuation={reviewContinuation} visible={visible} api={api} draft={drafts[key] || emptyDraft}
        onDraft={next=>setDrafts(old=>{
          const current=old[key] || emptyDraft;
          return {...old,[key]:typeof next==='function'?next(current):next};
        })}/>
    </>}
  </div>;
}
