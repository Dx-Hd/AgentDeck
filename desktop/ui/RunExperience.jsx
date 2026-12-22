import React,{useEffect,useId,useRef,useState} from 'react';
import {Icon,projectName} from './components.jsx';
import {formatIpcError} from './errors.mjs';
import {localVerificationUrl} from './verification-view.mjs';
import './run-experience.css';

const labels={start:'启动中',restart:'重启中',stop:'停止中',connect:'连接中',inspect:'检测中',embed:'加载中'};
function localAddress(value) {
  const url=localVerificationUrl(value);
  return url && ['localhost','127.0.0.1','[::1]'].includes(new URL(url).hostname)?url:'';
}
const active=server=>['starting','running','stopping'].includes(server?.state);
const ready=server=>server?.state==='running' && localAddress(server.url)?server.url:'';
const tid=name=>'run-experience-'+name;

// Changing projects invalidates every pending request as well as the embedded frame.
export default function RunExperience(props) {
  return <Experience key={JSON.stringify([props.project,props.threadId,props.runId])} {...props}/>;
}

function Experience({api,project,threadId,runId,onFeedback,onClose}) {
  const dialog=useRef(null),timer=useRef(null),sequence=useRef(0),title=useId();
  const [info,setInfo]=useState(null),[selected,setSelected]=useState('');
  const [action,setAction]=useState('inspect'),[error,setError]=useState('');
  const [frame,setFrame]=useState(null);
  const [location,setLocation]=useState('');
  async function currentPage() {
    if(!url)return '';
    try {
      const current=await api.runExperience({project,threadId,action:'location',url});
      return localAddress(current.url) || url;
    } catch {return url;}
  }
  async function loaded() {
    const seq=sequence.current,address=await currentPage();
    if(seq===sequence.current)setLocation(address);
  }
  const [connecting,setConnecting]=useState(false),[address,setAddress]=useState('');
  const [writing,setWriting]=useState(false),[text,setText]=useState('');
  const {server,entries=[]}=info || {};
  const live=active(server),url=ready(server),busy=Boolean(action);
  const entry=entries.find(item=>item.id===selected);
  const addressUrl=localAddress(address);
  const status=labels[action] || (url?server.external?'已连接':'运行中':live?'等待地址':server?.state==='failed'?'启动失败':'未运行');

  function invalidate() {
    timer.current?.();
    timer.current=null;
    return ++sequence.current;
  }
  async function run(kind,initial=false) {
    const seq=invalidate();
    const current=()=>seq===sequence.current;
    const call=(action,id,link)=>api.runExperience({project,threadId,action,id,url:link});
    setError('');
    setAction(kind);
    try {
      if(kind==='window' || kind==='browser') {
        await call(kind,server.scriptId,url);
        return;
      }
      if(kind!=='embed') {setFrame(null);setLocation('');}
      let data=kind==='embed'?info:await call(kind,live?server.scriptId:selected,kind==='connect'?addressUrl:url);
      if(!current()) return;
      const preferred=data.entries.find(item=>item.id===data.recommendedId);
      if(initial && !data.projectHint && preferred?.autoStart===true &&
          (!data.server?.state || data.server.state==='stopped')) {
        setInfo(data);
        setSelected(preferred.id);
        setAction('start');
        data=await call('start',preferred.id);
      }
      const deadline=Date.now()+45000;
      while(current()) {
        const service=data.server;
        setInfo(data);
        setSelected((active(service) && service.scriptId) ||
          data.entries.find(item=>item.id===selected)?.id || data.recommendedId || data.entries[0]?.id || '');
        if(ready(service)) {
          setConnecting(false);
          setAction('embed');
          const response=await call('embed',service.scriptId,service.url);
          if(!current()) return;
          if(!localAddress(response.url)) throw new Error('预览地址不可用，请检查本机服务。');
          setFrame({key:seq,url:response.url});
          return;
        }
        if(!active(service)) {
          if(!service?.error && ['start','restart'].includes(kind)) setError('服务已退出，请查看日志或检查启动命令。');
          return;
        }
        if(Date.now()>=deadline) throw new Error('暂未检测到可访问的本机地址。请查看服务日志，或稍后重新检测。');
        // Wait only for startup. No background polling after the URL is ready.
        setAction('');
        await new Promise(resolve=>{
          const wait=setTimeout(resolve,650);
          timer.current=()=>{clearTimeout(wait);resolve();};
        });
        if(!current()) return;
        data=await call('inspect');
      }
    } catch(e) {
      if(current()) setError(formatIpcError(e));
    } finally {
      if(current()) setAction('');
    }
  }

  useEffect(()=>{
    const el=dialog.current;
    el.showModal();
    run('inspect',true);
    return ()=>{invalidate();if(el.open) el.close();};
  },[]);

  async function submit(event) {
    event.preventDefault();
    if(!text.trim() || busy) return;
    const seq=invalidate();
    setAction('feedback');
    try {
      const address=await currentPage();
      if(seq!==sequence.current)return;
      const accepted=await onFeedback({text:text.trim(),url:address,runId});
      if(seq===sequence.current && accepted!==false) onClose();
    } catch(e) {
      if(seq===sequence.current) setError(formatIpcError(e));
    } finally {
      if(seq===sequence.current) setAction('');
    }
  }
  const errorText=error || server?.error;
  return <dialog ref={dialog} className="plugin-dialog experience" aria-labelledby={title}
    data-testid={tid('dialog')} onCancel={event=>{event.preventDefault();onClose();}}>
    <div className="plugin-dialog-head">
      <h2 id={title}><Icon name="screen" size={18}/>运行体验</h2>
      <span className="experience-project" title={project}>{projectName(project)}</span>
      <span className="experience-state" data-ready={Boolean(url)} role="status" data-testid={tid('status')}>{status}</span>
      <button className="icon-btn" type="button" data-testid={tid('close')} title="关闭面板，保留运行中的服务" aria-label="关闭运行体验" onClick={onClose}><Icon name="close" size={17}/></button>
    </div>
    <div className="experience-bar">
      {url?<><button type="button" className="subtle" disabled={busy} data-testid={tid('refresh')} onClick={()=>run('embed')}><Icon name="refresh" size={14}/>刷新</button>
        <input className="experience-address" readOnly aria-label="本机服务地址" data-testid={tid('url')} value={location || url} onFocus={e=>e.target.select()}/>
        <button type="button" className="subtle" disabled={busy} data-testid={tid('window')} onClick={()=>run('window')}><Icon name="screen" size={14}/>独立窗口</button>
        <button type="button" className="subtle" disabled={busy} data-testid={tid('browser')} onClick={()=>run('browser')}><Icon name="open" size={14}/>浏览器打开</button></>:
        <span className="experience-path" title={info?.root || project}>{info?.root || project}</span>}
      {live && !server.external && <button type="button" className="subtle" disabled={busy} data-testid={tid('restart')} onClick={()=>run('restart')}>重启</button>}
      {live && <button type="button" className="subtle experience-stop" disabled={busy} data-testid={tid('stop')} onClick={()=>run('stop')}>{server.external?'断开':'停止'}</button>}
      {onFeedback && <button type="button" className="primary" aria-expanded={writing} data-testid={tid('feedback')} onClick={()=>setWriting(!writing)}><Icon name="messages" size={15}/>反馈问题</button>}
    </div>
    {errorText && <div className="experience-error" role="alert" data-testid={tid('error')}>{errorText}
      {url && <button type="button" className="subtle" data-testid={tid('inspect')} disabled={busy} onClick={()=>run('inspect')}>重新检测</button>}
    </div>}
    {frame && url?<iframe key={frame.key} src={frame.url} onLoad={loaded} data-testid={tid('frame')} title="项目运行预览"
      referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"/>:
      <div className="experience-empty"><div>
        <h3>{busy?status+'…':url?'无法嵌入页面':live?'等待服务就绪':connecting?'连接已有服务':entries.length?'选择启动方式':'未找到可用的启动入口'}</h3>
        {url?<p>可以在独立窗口或浏览器中打开，或点击刷新重新加载。</p>:
          live?<p>如长时间没有响应，请检查服务日志和项目依赖。</p>:
          info && <>
            {!connecting && info.hint && <p>{info.hint}</p>}
            {!connecting && entry && <>
              <select aria-label="启动入口" data-testid={tid('entry')} value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);setError('');}}>
                {entries.map(item=><option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
              <code>{entry.command}</code>
              <button className="primary" type="button" data-testid={tid('start')} disabled={busy} onClick={()=>run('start')}>启动并预览</button>
            </>}
            {connecting && <form onSubmit={e=>{e.preventDefault();if(addressUrl && !busy) run('connect');}}>
              <label>输入本机网址<input autoFocus type="text" data-testid={tid('address')} placeholder="http://127.0.0.1:8765" value={address} onChange={e=>setAddress(e.target.value)}/></label>
              {address.trim() && !addressUrl && <p>仅支持 localhost 或本机回环地址。</p>}
              <button type="submit" className="primary" disabled={!addressUrl || busy} data-testid={tid('connect')}>连接</button>
            </form>}
            <button className="subtle" type="button" data-testid={tid('connect-toggle')} disabled={busy} onClick={()=>{setError('');setConnecting(!connecting);}}>{connecting?'返回':'连接已有服务'}</button>
          </>}
        {!busy && !url && <button type="button" className="subtle" data-testid={tid('inspect')} onClick={()=>run('inspect')}>重新检测</button>}
      </div></div>}
    {server?.log && <details className="experience-log"><summary>服务日志</summary><pre>{server.log}</pre></details>}
    {writing && <form className="experience-feedback" onSubmit={submit}>
      <label>反馈给项目经理 <span>先带回对话草稿，确认后再发送</span>
        <textarea autoFocus data-testid={tid('feedback-text')} rows={3} maxLength={4000} placeholder="操作了什么？实际结果和期望有什么不同？" value={text} onChange={e=>setText(e.target.value)}/>
      </label>
      <button type="submit" data-testid={tid('feedback-submit')} className="primary" disabled={!text.trim() || busy}>带回对话</button>
    </form>}
  </dialog>;
}
