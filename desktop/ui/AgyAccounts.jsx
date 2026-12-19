import React,{useEffect,useRef,useState} from 'react';

const pct=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:2});
function Summary({item,now}) {
  if(!item.windows?.length) return <small>{item.signedIn?'已登录，暂时无法读取额度':'无法核验登录，请刷新'}</small>;
  return [...new Set(item.windows.map(w=>w.group))].map(group=><div key={group} className="agy-summary">
    <b>{group}</b>
    {item.windows.filter(w=>w.group===group).map((w,i)=>{
      const expired=w.resetsAt!=null&&w.resetsAt*1000<=now;
      return <span key={i} className={!expired&&w.remainingPercent<=15?'agy-warning':''}
        title={w.resetsAt?'重置于 '+new Date(w.resetsAt*1000).toLocaleString('zh-CN'):'未提供重置时间'}>
        {w.label}剩余 {expired?'待更新':w.remainingPercent>0&&w.remainingPercent<.01?'<0.01%':pct.format(w.remainingPercent)+'%'}
      </span>;
    })}</div>);
}

export default function AgyAccounts({api,roles=[],result,reload,now}) {
  const [edit,setEdit]=useState(null),[remove,setRemove]=useState(''),[busy,setBusy]=useState(false);
  const [url,setUrl]=useState(''),[message,setMessage]=useState('');
  const [plans,setPlans]=useState([]);
  const auth=useRef(false),mounted=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    return ()=>{mounted.current=false;if(auth.current)api.agyAccount({op:'cancel'}).catch(()=>{});};
  },[api]);
  async function act(request) {
    if(busy)return;
    setBusy(true);setMessage('');
    try {
      const reply=await api.agyAccount(request);
      if(reply?.copied){setMessage('已复制 Google 验证链接。请在浏览器中打开并核对账号，完成后点「刷新额度」。');return;}
      if(reply?.plans){
        if(!mounted.current){await api.agyAccount({op:'cancel'});return;}
        setPlans(reply.plans);setUrl('');return;
      }
      if(reply?.retry){setMessage(reply.retry);return;}
      if(request.op==='add') {
        if(!mounted.current){await api.agyAccount({op:'cancel'});return;}
        auth.current=true;setUrl(reply.url);return;
      }
      if(['finish','plan','cancel'].includes(request.op)){auth.current=false;setUrl('');setPlans([]);}
      setEdit(null);setRemove('');
      if(request.op!=='cancel')await reload();
    } catch(e){
      if(request.op==='finish'||request.op==='plan'){auth.current=false;setUrl('');setPlans([]);await api.agyAccount({op:'cancel'}).catch(()=>{});}
      setMessage(e.message.split('Error: ').pop());
    } finally {setBusy(false);}
  }
  const {accounts,selected,bindings}=result;
  const choices=roles.filter(r=>r.provider==='antigravity'||bindings[r.id]);
  return <div className="agy-accounts">
    <div className="connection-heading"><strong>Google 账号</strong>
      <button type="button" className="subtle small-button" disabled={busy||!!url||plans.length>0} onClick={()=>act({op:'add'})} data-testid="agy-add">＋ 添加账号</button>
    </div>
    {!url&&!plans.length&&<details className="agy-classic">
      <summary>个人 Gmail 兼容登录</summary>
      <p>仅在默认登录提示套餐不匹配时使用。此入口使用本机 CLI 的旧版 Google OAuth，可能随 CLI 更新而失效。</p>
      <p>权限比默认登录更广，包括查看和管理你有权访问的 Google Cloud 资源。请核对 Google 授权页，不接受可取消。不会替你选择付费套餐。</p>
      <button type="button" className="subtle small-button" disabled={busy} data-testid="agy-classic"
        onClick={()=>act({op:'add',mode:'classic'})}>生成兼容登录链接</button>
    </details>}
    {message&&<p role="alert">{message}</p>}
    {plans.length>0&&<div className="agy-login" data-testid="agy-plans">
      <strong>选择反重力套餐</strong>
      <p>Google 授权已返回。请从官方 CLI 提供的选项中选择你要使用的套餐。请核对计费方式，不确定时可以取消。</p>
      {plans.map(({number,label})=><div key={number}>
        <button type="button" className="subtle small-button" disabled={busy}
          style={{height:'auto',whiteSpace:'normal',textAlign:'left',marginBottom:6}}
          onClick={()=>act({op:'plan',number})}>{number}. {label}</button>
      </div>)}
      <button type="button" disabled={busy} className="subtle small-button" onClick={()=>act({op:'cancel'})}>取消登录</button>
    </div>}
    {url&&<form className="agy-login" onSubmit={e=>{
      e.preventDefault();const field=e.currentTarget.elements.code;const code=field.value;field.value='';act({op:'finish',code});
    }}>
      <p>请在浏览器中打开下方链接，确认选中另一个账号。个人套餐使用个人 Google 账号。工作或学校账号请确认组织已授权的套餐。授权后请复制结果页提供的授权码，粘贴到第二栏。请在 10 分钟内完成。凭据由 CLI 保存在当前 Windows 用户的独立本地目录。</p>
      <input aria-label="Google 登录地址" title="点击后按 Ctrl+C 复制，在浏览器打开" readOnly value={url} onFocus={e=>e.target.select()}/>
      <input name="code" type="password" required autoComplete="off" maxLength={8192} placeholder="粘贴授权码或完整回调地址" aria-label="授权码"/>
      <button className="subtle small-button" type="submit" disabled={busy}>{busy?'正在核验…':'完成登录'}</button>
      <button className="subtle small-button" type="button" disabled={busy} onClick={()=>act({op:'cancel'})}>取消</button>
    </form>}
    {accounts.map(item=>{
      const id=item.id,active=id===selected;
      return <div className="agy-row" key={id} data-active={active}>
        <div className="agy-controls">
          {edit?.id===id?<form onSubmit={e=>{e.preventDefault();act({op:'rename',id,name:edit.name});}}>
            <input autoComplete="off" aria-label="账号备注" maxLength={28} required value={edit.name}
              onChange={e=>setEdit({id,name:e.target.value})}/>
            <button type="submit" className="subtle small-button" disabled={busy}>保存</button>
            <button type="button" className="subtle small-button" onClick={()=>setEdit(null)}>取消</button>
          </form>:<>
            <strong>{item.name}</strong><small>{item.label}{item.mode==='classic'?' · 兼容登录':''}</small>
            <button type="button" className="subtle small-button" disabled={busy} onClick={()=>setEdit(item)}>备注</button>
            {active?<b>默认</b>:<button type="button" disabled={busy||!item.signedIn} className="subtle small-button"
              onClick={()=>act({op:'select',id})}>切换</button>}
            {!active&&id!=='local'&&<button type="button" disabled={busy} className="subtle small-button" onClick={()=>setRemove(id)}>移除</button>}
          </>}
        </div>
        {remove===id&&<div>将删除该账号在本机的独立登录和 CLI 历史。
          <button type="button" className="subtle small-button" disabled={busy} onClick={()=>act({op:'remove',id})}>确认移除</button>
          <button type="button" className="subtle small-button" onClick={()=>setRemove('')}>取消</button></div>}
        {!item.signedIn&&id!=='local'&&<button className="subtle small-button" type="button" disabled={busy||!!url||plans.length>0} onClick={()=>act({op:'add',id})}>重新登录</button>}
        {item.status==='duplicate'?<small>与「{item.duplicateOf}」是同一 Google 账号，额度只显示一次。请添加另一个账号。</small>:item.status==='verificationRequired'?<div>
          <p className="agy-warning">已登录，额度暂时无法读取。Google 额度服务仍要求验证。</p>
          <button type="button" className="subtle small-button" disabled={busy} data-testid="agy-verify"
            onClick={()=>act({op:'copyVerification',id})}>复制 Google 验证链接</button>
        </div>:(accounts.length>1||!active)&&<Summary item={item} now={now}/>}
      </div>;
    })}
    {choices.length>0&&<details><summary>职位账号绑定</summary>
      <p>仅用于反重力任务。不同职位可以使用不同账号。切换后请新建对话。</p>
      {choices.map(r=><label key={r.id}>{r.name}
        <select disabled={busy} value={bindings[r.id]||''} onChange={e=>act({op:'bind',role:r.id,id:e.target.value})}>
          <option value="">跟随默认账号</option>
          {accounts.map(a=><option key={a.id} value={a.id} disabled={!a.signedIn}>{a.name} · {a.label}</option>)}
        </select></label>)}
    </details>}
    {accounts.some(a=>a.id===selected&&a.windows?.some(w=>w.remainingPercent<=15))&&accounts.length>1&&
      <p className="agy-warning">默认账号额度偏低，可核对其他账号的同组额度后手动切换。</p>}
  </div>;
}
