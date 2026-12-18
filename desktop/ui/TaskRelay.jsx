import React,{useEffect,useRef,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import {Button} from './affectui/index.jsx';
import RelayConnection,{RelayInbox,SendReceipt} from './RelayConnection.jsx';

const phases={outbound:'来源已冻结',installing:'接管中断，请重新导入原包',active:'本机已接管',returned:'已交还，本机只读',
  restoring:'恢复中断，请再次导入交还包',restored:'已恢复本机执行权',declined:'已拒收',rejected:'对端拒收，已解除冻结',archived:'前次交还已归档'};
const actions={offer:'确认冻结并生成交接包',receive:'确认接管并写入文件',return:'停止本机写入并生成交还包',restore:'确认恢复来源端'};
const exportNames={declined:'保存拒收回执',returned:'保存交还包',archived:'保存此前交还包'};
const verbs={add:'新增',modify:'修改',delete:'删除'};
const accessName=value=>value==='write'?'可写':'只读';
const results={passed:'通过',failed:'失败',unverified:'未验证',completed:'已完成',interrupted:'中断',cancelled:'已停止',
  queued:'排队中',running:'执行中',skipped:'已跳过'};
const checks={matched:'与冻结快照一致',changed:'冻结后工作区、暂存区或 Git 基线已变化',unverified:'未能完整核实冻结快照'};

function operationError(cause,operation,draft,projectMode) {
  const reason=String(cause.message || cause).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,'');
  if(operation==='select' && reason.includes('这个项目已不在工作台列表中'))
    return '这个文件夹尚未登记或已移除。请点「关闭窗口」，再点「新任务」。在输入区下方点文件夹名称，重新选择上方路径对应的原项目文件夹。然后回到「设备协作 → 跨电脑交接」'+
      (projectMode?'，核对已有交接或点「开启本项目交接」。':'核对交接状态。');
  if(operation==='decline' && draft?.id) return reason+' 请刷新并核对交接编号 '+draft.id.slice(0,8)+' 的拒收状态，不要使用其他轮次的回执。';
  return reason;
}

function Result({result,laterRunCount,local=false}) {
  if(!result) return <p>没有首轮续做记录。交还的文件仍需在来源端重新核验。</p>;
  return <div>
    <p>{local?'本机':'对端'}续做 · 首轮{results[result.state]} · <code>{result.runId}</code></p>
    {result.reply && <p>{result.reply}</p>}
    <small>{laterRunCount==null?'旧回执未记录后续轮次数。':
      '同一对话后续 '+laterRunCount+' 轮。'+(laterRunCount>0?'仅记录轮次数，不传后续对话正文。':'')}
      首轮结果仅供参考，交还文件需在来源端重新核验。</small>
    {result.progress && <details>
      <summary>接收机验证 {result.progress.receiptCount} 条 · 仅供参考</summary>
      {result.progress.receipts.map(row=><small key={row.id}>回执 {row.id} · {results[row.state]}
        {row.exitCode!=null && ' · 退出码 '+row.exitCode}</small>)}
      <small>对端证据摘要 {result.progress.evidenceKey}</small>
    </details>}
  </div>;
}

function ProjectCheck({result,onCheck}) {
  return <section className="device-section relay-check">
    <div className="device-buttons">
      <strong>移交前检查</strong>
      <Button variant="secondary" size="sm" data-testid="relay-check-project" onClick={onCheck}>
        {result?'重新检查':'检查本机项目'}
      </Button>
    </div>
    <small>仅在本机读取 Git 基线和未提交改动。不会建连、生成交接包或冻结项目。</small>
    {result && <div data-testid="relay-check-result" role="status">
      <p>检查时间 {new Date(result.checkedAt).toLocaleTimeString()} · Git HEAD <code>{result.base}</code></p>
      <p>新增 {result.changes.add} · 修改 {result.changes.modify} · 删除 {result.changes.delete} · {result.bytes.toLocaleString()} 字节</p>
      <small>暂存区有 {result.staged} 项改动，仅保留在本机。{result.excluded>0?'另有 '+result.excluded+' 个路径已排除。':''}</small>
      <small>接收端需准备同一 Git 提交的干净副本。正式移交时会重新核对文件。</small>
    </div>}
  </section>;
}

function DeclineReceipt({receipt,entry,submit}) {
  const delivered=receipt.delivery==='delivered';
  return <section className="device-section" data-testid={'relay-decline-receipt-'+entry.id}>
    <strong>最近拒收 · 交接编号 {entry.id.slice(0,8)}</strong>
    <small>{new Date(entry.at).toLocaleString()} · 原轮次 {entry.runId}</small>
    <p>{delivered?'拒收回执已直传送达。若来源电脑尚未恢复，请在那台电脑点「查收并核对」，再点「确认恢复来源端」。':
      '未确认直传送达。若来源电脑尚未恢复，请把这份拒收回执交给来源电脑，在那台电脑点「打开交接包或回执」，再点「确认恢复来源端」。'}</p>
    <div className="device-buttons">
      <Button variant="secondary" size="sm" data-testid={'relay-decline-export-'+entry.id}
        onClick={()=>submit('export',{id:entry.id})}>保存本次拒收回执</Button>
    </div>
  </section>;
}

function PauseStatus({task,waiting,notice}) {
  if(task?.pause==='stopping') return <p role="status">{waiting?'正在等待本轮停止，尚未冻结。':'上次停止没有完成回执。请核对本机进程和工作区，并在上方确认停止。'}</p>;
  if(task?.blockedReason) return notice.includes(task.blockedReason)?null:
    <p role="status" className="plugin-error" data-testid="relay-task-blocked">{task.blockedReason}</p>;
  if(task?.pause==='paused' && task.ready) return <p role="status">本轮已暂停，核对预览后再确认冻结。</p>;
  return null;
}

function Context({task}) {
  const detail=task.progress;
  return <section className="device-section">
    <strong>原轮次 · {task.runId} · {accessName(task.access)}</strong>
    {detail?.paused && <small>来源端已暂停。请先核对已写入的部分。</small>}
    <p>{task.prompt}</p>
    {task.reply && <p>上次答复 · {task.reply}</p>}
    {!!task.checks.length && <strong>来源端验收 · 本机需重新核验</strong>}
    {task.checks.map((item,index)=><div key={index}>{results[item.state]} · {item.text}
      {item.detail && <small>{item.detail}</small>}
      {item.receipt && <small>回执 {item.receipt}</small>}
      {item.sha256 && <small>SHA-256 {item.sha256}</small>}
    </div>)}
    {detail && <details>
      <summary>步骤 {detail.stepCount} · 补充 {detail.noteCount} · 验证 {detail.receiptCount}（各列最近 8 条）</summary>
      {detail.steps.map((step,index)=><div key={index}>{step.roleId} · {results[step.state]} · 第 {step.attempt} 次
        <small>{step.goal} {step.detail}</small></div>)}
      {detail.notes.map((note,index)=><p key={index}>{note.queued?'下一轮待确认':'补充要求'} · {note.text}</p>)}
      {detail.receipts.map(row=><small key={row.id}>回执 {row.id} · {results[row.state]}
        {row.exitCode!=null && ' · 退出码 '+row.exitCode}</small>)}
      <small>来源证据摘要 {detail.evidenceKey}</small>
    </details>}
    {task.note && <p>交接说明 · {task.note}</p>}
  </section>;
}

function Review({draft,submit,cancel}) {
  const [proof,setProof]=useState('');
  const incoming=draft.kind==='receive';
  const blocked=incoming && !!draft.problem;
  const files=blocked?draft.files:draft.changes || draft.files;
  return <>
    {draft.id && <small>交接编号 {draft.id.slice(0,8)}</small>}
    <Context task={draft.task}/>
    {(draft.kind==='return' || draft.kind==='restore' && !draft.declined) &&
      <Result result={draft.result} laterRunCount={draft.laterRunCount} local={draft.kind==='return'}/>}
    {draft.declined && <p>对端已拒收，不改动本机文件。{checks[draft.refusalReview]}。请先核对本机改动。</p>}
    {draft.declineOnly && <p>此包尚未接管。当前只能核对指纹并拒收，随后将加密回执交给来源电脑。</p>}
    {draft.base && <p>Git HEAD · <code>{draft.base}</code></p>}
    {draft.digest && <small>工作区摘要 {draft.digest}</small>}
    {draft.staged!=null && <small>本机暂存改动 {draft.staged} 项，保留在本机。排除的敏感路径与本机配置 {draft.excluded} 项，忽略文件不传输。</small>}
    {draft.sendTo && <p>{incoming?'拒收时自动发送回执到':'确认后自动发送到'}设备 {draft.sendTo}</p>}
    <strong>{blocked || draft.declineOnly?'交接包中的文件':draft.changes?'即将写入本机':'待发送的未提交改动'} · {files.length} 项</strong>
    {blocked && <p>本次预览未写入文件。请先保留本机改动，处理冲突后重新预览原包，或核对指纹后拒收。</p>}
    <div className="relay-files" data-testid="relay-review-files">{files.map(file=><div key={file.path}>
      {verbs[file.action]} · {file.path} · {file.size} B <small>{file.sha256}</small></div>)}</div>
    {incoming?<label>输入来源电脑上显示的 16 位交接指纹
      <input data-testid="relay-proof" maxLength={16} value={proof} onChange={event=>setProof(event.target.value)}/></label>:
      draft.kind!=='restore' && <p>确认后整个项目只读。{!draft.sendTo && '请保存加密包并通过可信渠道交付。'}断网、关闭应用或丢失对端密钥都不会自动解除只读。</p>}
    {draft.problem && <p role="alert" className="plugin-error">{draft.problem}</p>}
    <div className="device-buttons">
      <Button size="sm" variant="secondary" onClick={cancel} data-testid="relay-cancel">取消预览</Button>
      {incoming && <Button variant="secondary" size="sm" disabled={proof.length!==16} data-testid="relay-decline" onClick={()=>submit('decline',{token:draft.token,proof})}>拒收并生成回执</Button>}
      {!draft.declineOnly && <Button variant="primary" size="sm" disabled={!!draft.problem || incoming && proof.length!==16} data-testid="relay-confirm"
        onClick={()=>submit('confirm',{token:draft.token,proof})}>{actions[draft.kind]}</Button>}
    </div>
  </>;
}

export default function TaskRelay({api,project,onClose,onBack,initialRun,projectMode=false}) {
  const [state,setState]=useState(null),[draft,setDraft]=useState(null),[error,setError]=useState('');
  const [busy,setBusy]=useState(true),pending=useRef(false);
  const token=useRef(null);
  const [runId,setRunId]=useState(initialRun || ''),[code,setCode]=useState(''),[text,setText]=useState('');
  const [notice,setNotice]=useState('');
  const [projectCheck,setProjectCheck]=useState(null);
  const [confirmRecovery,setConfirmRecovery]=useState('');
  function release(id) {
    if(id) void api.relayControl({project,operation:'cancelPreview',token:id}).catch(()=>{});
  }
  async function submit(operation,fields={},leave) {
    if(pending.current) return;
    const identity={};
    pending.current=identity;
    if(token.current && !operation) operation='cancelPreview';
    if(operation==='cancelPreview') fields={token:token.current};
    setBusy(true);setNotice('');setError('');setProjectCheck(null);
    try {
      if(operation==='select') {await api.switchProject(project);operation='';}
      const next=operation?await api.relayControl({project,operation,...fields}):await api.relayStatus({project,...fields});
      if(pending.current!==identity) {release(next.preview?.token);return;}
      token.current=next.preview?.token || null;
      if(next.projectCheck) setProjectCheck(next.projectCheck);
      else if(next.preview) setDraft(next.preview);
      else {
        setState(next);setDraft(null);
        if(next.exported) setNotice(state?.history?.some(row=>row.id===fields.id && row.phase==='declined')?
          '已保存加密包。请通过可信渠道把交接编号 '+fields.id.slice(0,8)+' 的拒收回执交给来源电脑。':
          '已保存加密包。请通过可信渠道传给对应电脑。');
        else if(next.notice) setNotice(next.notice);
        else if(operation==='resend') setNotice('对端已保存密文，仍须在对端核对并确认。');
        if(operation==='connect' || operation==='listen') setCode('');
        if(operation==='closeProject') {setText('');setCode('');setConfirmRecovery('');}
        if(['confirm','decline','continue'].includes(operation)) {setText('');setCode('');setRunId('');}
        if(leave) leave();
      }
    } catch(cause) {
      if(pending.current!==identity) return;
      setError(operationError(cause,operation,draft,projectMode));
      release(token.current);
      token.current=null;
      setDraft(null);
      if(operation) try {
        const refreshed=await api.relayStatus({project});
        if(pending.current===identity) setState(refreshed);
      } catch {}
    } finally {
      if(pending.current===identity) {pending.current=false;setBusy(false);}
    }
  }
  function leavePanel(action) {
    if(!pending.current) token.current?submit('cancelPreview',{},action):action();
  }
  useEffect(()=>{
    submit();
    return ()=>{pending.current=false;release(token.current);token.current=null;};
  },[project]);
  useEffect(()=>{
    if(!draft || busy || !Number.isSafeInteger(draft.expiresAt)) return;
    const timer=setTimeout(()=>{
      if(token.current===draft.token) void submit('cancelPreview',{},()=>setNotice('预览已过期，请重新核对交接内容。'));
    },Math.max(0,draft.expiresAt-Date.now()));
    return ()=>clearTimeout(timer);
  },[draft,busy]);
  const transfer=state?.transfer,task=state?.tasks?.find(item=>item.runId===runId);
  const decline=!error && state?.declineReceipt && state.history.find(row=>row.id===state.declineReceipt.id);
  const session=state?.link?.session,paired=session?.state==='connected';
  const waiting=task?.pause==='stopping' && !state.interrupted?.some(item=>item.runId===task.runId) ||
    ['running','queued'].includes(transfer?.continuation?.state);
  const tracking=waiting || ['running','queued'].includes(task?.state);
  const opened=projectMode && !!state?.link;
  useEffect(()=>{
    if(busy || !opened && (draft || !tracking && !session)) return;
    let active=true,reading=false;
    const timer=setInterval(async()=>{
      if(reading || pending.current) return;
      reading=true;
      try {
        const response=await api.relayStatus({project,linkOnly:!tracking || !!draft});
        if(!active || pending.current) return;
        if(response.disabled || response.recoveryOnly) {
          token.current=null;
          setDraft(null);setText('');setCode('');setConfirmRecovery('');setProjectCheck(null);
          setState(response);
          setNotice('本次项目交接入口已关闭。已有交接仍按原写入权处理。');
        } else if(!draft) setState(old=>tracking?response:{...old,link:response.link});
      } catch {
        if(active && !pending.current) {
          release(token.current);token.current=null;
          setDraft(null);setState(null);setCode('');setText('');setConfirmRecovery('');
          setError('项目或连接已变化，请刷新交接状态。');
        }
      } finally {reading=false;}
    },waiting?600:2000);
    return ()=>{active=false;clearInterval(timer);};
  },[api,busy,project,draft,tracking,waiting,session?.state,opened]);
  return <PluginDialog title="跨电脑交接" testId="device-dialog" busy={busy} onClose={()=>leavePanel(onClose)}
    actions={<>
      <Button variant="secondary" size="sm" disabled={busy} onClick={()=>leavePanel(onBack)} data-testid="relay-back">返回设备协作</Button>
      <Button variant="secondary" size="sm" disabled={busy} onClick={()=>submit()} data-testid="relay-refresh">刷新</Button>
      <Button variant="secondary" size="sm" disabled={busy} onClick={()=>leavePanel(onClose)} data-testid="relay-close">关闭窗口</Button>
    </>}>
    <fieldset disabled={busy} className="device-control relay-panel">
      <small>{project}</small>
      {busy && <p role="status">正在核对交接状态…</p>}
      {error && <p role="alert" className="plugin-error" data-testid="relay-error">{error}</p>}
      {error.includes('请先选择本机原项目') && <Button variant="secondary" size="sm" data-testid="relay-select-project"
        onClick={()=>submit('select')}>切换到此项目后继续</Button>}
      {notice && <p role="status" data-testid="relay-notice">{notice}</p>}
      {state?.disabled && !projectMode && <p>当前工作台未开放新移交。可在设备协作中申请新的只读任务。</p>}
      {projectMode && state && !draft && <section className="device-section">
        <div className="device-buttons">
          <strong>{opened?'本项目交接已开启':'在另一台电脑继续工作'}</strong>
          {opened?<Button variant="secondary" size="sm" data-testid="relay-close-project"
            onClick={()=>submit('closeProject')}>关闭本项目交接</Button>:
            <Button variant="primary" size="sm" data-testid="relay-open-project"
              onClick={()=>submit('openProject',{confirmed:true})}>开启本项目交接</Button>}
        </div>
        <small>{opened?'切换项目、锁屏、休眠或退出会断开通道。关闭入口不会解除冻结。':
          '开启后可选择电脑、暂停原任务或使用手动加密包。开启本身不联网、不改文件，双方核对后才能交接。'}</small>
      </section>}
      {state && !draft && !state.transfer && !session && !state.interrupted?.length && !state.savedInbox?.length && !state.link?.inbox?.length &&
        <ProjectCheck result={projectCheck} onCheck={()=>submit('checkProject')}/>}
      {draft?<Review draft={draft} submit={submit} cancel={()=>submit('cancelPreview')}/>:state && !state.disabled && <>
        {decline && <DeclineReceipt receipt={state.declineReceipt} entry={decline} submit={submit}/>}
        {state.link && <RelayConnection api={api} link={state.link} submit={submit}/>}
        {state.recoveryOnly && <>
          <p>{projectMode?'入口关闭时仅可恢复原交接或拒收。要重新连接、接管或续做，请开启本项目交接。':
            '仅允许恢复已存在的交接，不能发起新移交或调用模型。尚未接管的本机收件只能拒收。'}</p>
          <RelayInbox inbox={state.savedInbox} submit={submit} recoveryOnly/>
        </>}
        {state.interrupted?.map(item=><section className="device-session" key={item.runId}>
          <strong>停止回执缺失 · {item.title}</strong>
          <p>请先核对原工具已退出并检查工作区文件。本机确认后可恢复操作，不会派发任务或移交。</p>
          <Button size="sm" variant="secondary" onClick={()=>submit('confirmStop',{...item,confirmed:true})}>已核对进程停止和文件状态</Button>
        </section>)}
        {transfer && <>
          {decline && transfer.phase==='returned' && <small>以下是此前交还的记录。上方拒收回执和此前交还包各自对应不同的交接编号。</small>}
          <strong data-testid="relay-phase">{phases[transfer.phase]}</strong>
          <small>交接编号 {transfer.id.slice(0,8)}</small>
          <p>交接指纹 <code data-testid="relay-fingerprint">{transfer.fingerprint}</code> · Git HEAD <code>{transfer.base}</code></p>
          {!error && !session && (transfer.phase==='outbound' || transfer.phase==='returned' && !decline) &&
            state.history.some(entry=>entry.id===transfer.id && entry.canExport) &&
            <small>本机仍为只读。若对端未收件，可{state.link && '连接原电脑后从「本机交接记录」发送原包，或'}点「{exportNames[transfer.phase] || '保存加密包'}」手动交付。</small>}
          <Context task={transfer.task}/>
        </>}
        {transfer?.canRecover && <section className="device-session">
          <strong>上次写入未完成</strong>
          <p>可先核对文件身份和摘要，回退未完成的写入或清理已验证的暂存文件，再重新预览原包。冲突时保留现场。此步骤不会解除只读。</p>
          <Button variant="secondary" size="sm" data-testid="relay-recover" onClick={()=>{
            if(confirmRecovery!==transfer.id) return setConfirmRecovery(transfer.id);
            setConfirmRecovery('');submit('recover',{id:transfer.id,confirmed:true});
          }}>{confirmRecovery===transfer.id?'确认核对并恢复现场':'恢复上次交接'}</Button>
        </section>}
        {transfer?.phase==='active' && <>
          {transfer.continuation?<Result result={transfer.continuation} laterRunCount={transfer.laterRunCount} local/>:state.recoveryOnly?null:
            transfer.role?<><p>使用本机 {transfer.role.name} · {transfer.role.provider} · {transfer.role.model || '默认模型'} · {accessName(transfer.role.access)}</p>
              <label>本机续做指令<textarea data-testid="relay-instruction" maxLength={1800} value={text} onChange={event=>setText(event.target.value)}/></label>
              <Button size="sm" variant="primary" data-testid="relay-continue" disabled={!text.trim()}
                onClick={()=>submit('continue',{id:transfer.id,version:transfer.role.version,text})}>确认调用本机模型续做</Button>
            </>:<p role="alert">{transfer.error}</p>}
          <Button variant="secondary" size="sm" data-testid="relay-return" disabled={waiting} onClick={()=>submit('prepareReturn',{id:transfer.id})}>预览交还</Button>
        </>}
        {!state.recoveryOnly && !paired && (!transfer || transfer.phase==='returned') && <>
          <strong>手动加密包交接</strong>
          <p>两端需使用相同 Git 提交。接收端请准备干净副本，将下方接收码交给来源端。工作台只传递本次上下文和未提交文件。</p>
          <label>本项目接收码<input readOnly value={state.code} data-testid="relay-code" onFocus={event=>event.target.select()}/></label>
        </>}
        <Button variant="secondary" size="sm" data-testid="relay-import" onClick={()=>submit('inspect')}>打开交接包或回执</Button>
        {!transfer && !state.recoveryOnly && <><strong>从本机移交</strong>
          <label>原任务<select data-testid="relay-run" value={task?runId:''} onChange={event=>{setRunId(event.target.value);setText('');}}>
            <option value="">选择普通对话的最新一轮</option>
            {state.tasks.map(entry=><option key={entry.runId} value={entry.runId}>{entry.title} · {entry.runId.slice(0,8)} · {results[entry.state]}</option>)}
          </select></label>
          {task?.canPause && <><p>暂停会停止本轮调用，保留已写入的文件。等所有调用退出后才能预览交接。</p>
            <Button size="sm" variant="secondary" data-testid="relay-pause" onClick={()=>submit('pause',{runId,threadId:task.threadId})}>暂停此轮并准备交接</Button></>}
          <PauseStatus task={task} waiting={waiting} notice={notice}/>
          {!paired && <label>对端接收码<input value={code} data-testid="relay-target" onChange={event=>setCode(event.target.value)}/></label>}
          <label>补充说明<textarea maxLength={1800} value={text} data-testid="relay-note" onChange={event=>setText(event.target.value)}/></label>
          <Button variant="primary" size="sm" data-testid="relay-preview" disabled={!task?.ready || !paired && !code.trim()}
            onClick={()=>submit('prepare',{threadId:task.threadId,runId,note:text,...(paired?
              {direct:true,peerId:session.peerId,code:session.code}:{code})})}>预览交接清单</Button></>}
        {state.history.length>0 && <strong>本机交接记录</strong>}
        {state.history.map(entry=><div key={entry.id} className="device-row">
          <div>{phases[entry.phase]} · {new Date(entry.at).toLocaleString()}<small>交接编号 {entry.id.slice(0,8)} · 原轮次 {entry.runId}</small>
            {entry.refusalReview && <small>解冻时核对 · {checks[entry.refusalReview]}</small>}
            <SendReceipt entry={entry} link={state.link} submit={submit}/>
            {['returned','restored','archived'].includes(entry.phase) &&
              <Result result={entry.result} laterRunCount={entry.laterRunCount} local={entry.phase!=='restored'}/>}</div>
          {entry.canExport && <Button variant="secondary" size="sm" data-testid={'relay-export-'+entry.id}
            onClick={()=>submit('export',{id:entry.id})}>{exportNames[entry.phase] || '保存加密包'}</Button>}
        </div>)}
        {state.hasMore && <Button variant="secondary" size="sm" onClick={()=>submit('',{historyLimit:state.history.length+12})}>查看更早交接</Button>}
      </>}
    </fieldset>
  </PluginDialog>;
}
