import React,{useRef,useState} from 'react';
import DiffPatch from './DiffPatch.jsx';
import './git-delivery.css';

const kindLabel={add:'新增',change:'修改',delete:'删除'};
const evidenceLabel={passed:'通过',completed:'通过',failed:'失败',running:'运行中',interrupted:'已中断',stale:'待复测'};
const prLabel={OPEN:'打开',MERGED:'已合并',CLOSED:'已关闭'};
const checkLabel={SUCCESS:'通过',FAILURE:'失败',CANCELLED:'已取消',PENDING:'待运行',QUEUED:'排队中',IN_PROGRESS:'运行中',SKIPPED:'已跳过',TIMED_OUT:'超时'};
const sameSelection=(a,b)=>a.length===b.length && a.every(file=>b.includes(file));

function Evidence({items,onOpen}) {
  if (!items?.length) return null;
  return <div className="git-delivery-evidence" data-testid="git-delivery-evidence">
    <div className="git-delivery-row"><strong>本轮工作区验收</strong>{onOpen && <button type="button" className="project-text-action" onClick={onOpen}>查看验证记录</button>}</div>
    <ul>{items.map((item,i)=><li key={item.id || i}><span>{item.label || item.name || item.command || '项目验证'}</span><span>{evidenceLabel[item.state] || item.state}</span></li>)}</ul>
  </div>;
}

function DeliveryPanel({threadId,runId,run,api,onOpenVerification}) {
  const [view,setView]=useState(null);
  const [chosen,setChosen]=useState(null);
  const [operation,setOperation]=useState('');
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [returned,setReturned]=useState(null);
  const [selectedRemote,setSelectedRemote]=useState('');
  const [prTitle,setPrTitle]=useState(null);
  const lock=useRef(false),ref={threadId,runId};
  const receipt=returned || run?.gitDelivery;
  const files=chosen || view?.selectedFiles || [];
  const fresh=Boolean(view?.reviewKey && sameSelection(files,view.selectedFiles));
  const remoteOptions=(receipt?.remotes || view?.remotes || []).filter(item=>item.single!==false);
  const remote=selectedRemote || receipt?.remote || (remoteOptions.find(item=>item.name==='origin') || remoteOptions[0])?.name || '';
  const github=remoteOptions.find(item=>item.name===remote)?.github;
  const pushed=receipt?.remote===remote && receipt?.pushedAt;
  const title=prTitle ?? receipt?.message?.split('\n')[0] ?? '';
  const items=receipt?.evidence || view?.evidence || [];
  const openEvidence=onOpenVerification?()=>onOpenVerification(runId,items[0]):null;

  async function act(name,job) {
    if(lock.current) return;
    lock.current=true;
    setOperation(name);setError('');
    try {await job();}
    catch(error) {setError(String(error?.message || error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,''));}
    finally {lock.current=false;setOperation('');}
  }

  function preview() {
    return act('preview',async()=>{
      const result=await api.gitDeliveryPreview({...ref,...(chosen?{files:chosen}:{})});
      setView(result);setChosen(result.selectedFiles || []);
    });
  }

  function toggle(file) {
    setChosen(files.includes(file)?files.filter(name=>name!==file):[...files,file]);
    setError('');
  }

  function save() {
    return act('commit',async()=>{
      setReturned(await api.gitDeliveryCommit({...ref,files,reviewKey:view.reviewKey,message}));
    });
  }

  function publish(name,args={}) {
    return act(name,async()=>{
      const method={push:'gitDeliveryPush',create:'gitDeliveryPullRequest',status:'gitDeliveryStatus'}[name];
      setReturned(await api[method]({...ref,remote,...args}));
    });
  }

  if(!threadId || !runId) return <div className="git-delivery" data-testid="git-delivery"><p>打开一轮任务后可以查看 Git 交付。</p></div>;

  return <section className="git-delivery" aria-label="Git 交付" data-testid="git-delivery">
    {error && <p className="inline-error" role="alert">{error}</p>}
    {receipt?.commit ? <>
      <h3>本地提交已生成</h3>
      <dl className="git-delivery-facts"><dt>交付分支</dt><dd>{receipt.branch}</dd><dt>基准分支</dt><dd>{receipt.baseBranch}</dd><dt>提交号</dt><dd><code data-testid="git-delivery-sha">{receipt.commit}</code></dd></dl>
      <ul className="git-delivery-files">{(receipt.files || []).map(file=><li key={file}><code>{file}</code></li>)}</ul>
      <Evidence items={items} onOpen={openEvidence}/>
      {remoteOptions.length>0 && <div className="git-delivery-remote">
        <label className="field">推送目标<select aria-label="推送目标" value={remote} onChange={event=>setSelectedRemote(event.target.value)} disabled={Boolean(operation)}>
          {remoteOptions.map(item=><option key={item.name} value={item.name}>{item.name}</option>)}
        </select></label>
        <button type="button" className="subtle small-button" data-testid="git-delivery-push" disabled={!remote || Boolean(operation)} onClick={()=>publish('push')}>{operation==='push'?'正在推送…':pushed?'再次推送':'推送交付分支'}</button>
        {pushed && <p role="status">已推送到 {remote}</p>}
        {pushed && github && receipt.baseCommit && (receipt.pr ? <div className="git-delivery-pr">
          <p>PR {receipt.pr.number?`#${receipt.pr.number} `:''}{receipt.pr.isDraft?'草稿':prLabel[receipt.pr.state] || receipt.pr.state}</p>
          <code>{receipt.pr.url}</code>
          {receipt.pr.checks?.length>0 && <ul>{receipt.pr.checks.map((check,i)=><li key={i}><span>{check.name}</span><span>{checkLabel[check.state] || check.state}</span></li>)}</ul>}
          <button type="button" className="subtle small-button" data-testid="git-delivery-pr-status" disabled={Boolean(operation)} onClick={()=>publish('status')}>{operation==='status'?'正在读取…':'刷新 PR 状态'}</button>
        </div>:<>
          {receipt.prCheckedAt && <p role="status">尚无与本轮提交匹配的 PR。</p>}
          <label className="field">草稿 PR 标题<input value={title} maxLength={200} onChange={e=>setPrTitle(e.target.value)} /></label>
          <div className="git-delivery-row"><button type="button" className="subtle small-button" data-testid="git-delivery-pr-create" disabled={Boolean(operation) || !title.trim()} onClick={()=>publish('create',{title})}>{operation==='create'?'正在创建…':'创建草稿 PR'}</button>
            <button type="button" className="project-text-action" data-testid="git-delivery-pr-status" disabled={Boolean(operation)} onClick={()=>publish('status')}>{operation==='status'?'正在读取…':'查询 PR 状态'}</button></div>
        </>)}
      </div>}
    </>:<>
      <div className="git-delivery-row"><h3>提交任务改动</h3><button type="button" className="subtle small-button" data-testid="git-delivery-preview" disabled={Boolean(operation)} onClick={preview}>{operation==='preview'?'正在预览…':view?'更新提交预览':'预览任务改动'}</button></div>
      <Evidence items={items} onOpen={openEvidence}/>
      {!view && <p>提交将写入独立的交付分支，便于从本轮验收追溯到提交。</p>}
      {view && <>
        {view.branch && <dl className="git-delivery-facts"><dt>基准分支</dt><dd>{view.baseBranch}</dd><dt>交付分支</dt><dd>{view.branch}</dd></dl>}
        {view.reason && <p className="inline-error" role="status">{view.reason}</p>}
        {view.files.length>0 && <div className="git-delivery-choices" aria-label="可提交的任务文件">{view.files.map(item=><label key={item.file}>
          <input type="checkbox" checked={files.includes(item.file)} disabled={Boolean(operation) || item.status!=='available' && !files.includes(item.file)} onChange={()=>toggle(item.file)}/>
          <code>{item.file}</code><span>{kindLabel[item.kind] || item.kind}</span>{item.reason && <small>{item.reason}</small>}
        </label>)}</div>}
        {fresh && view.diff && <DiffPatch text={view.diff}/>}
        {fresh && <><label className="field">提交说明<input data-testid="git-delivery-message" value={message} maxLength={4000} onChange={e=>setMessage(e.target.value)} /></label>
          <button type="button" className="primary small-button" data-testid="git-delivery-commit" disabled={Boolean(operation) || !message.trim()} onClick={save}>{operation==='commit'?'正在提交…':'提交已选改动'}</button></>}
        {!fresh && view.reviewKey && <p role="status">文件选择已变化，更新预览后可以提交。</p>}
      </>}
    </>}
  </section>;
}

export function GitDelivery({api=window.agentDeck,...props}) {
  return <DeliveryPanel key={`${props.threadId || ''}:${props.runId || ''}`} api={api} {...props}/>;
}

export default GitDelivery;
