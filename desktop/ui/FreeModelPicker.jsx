import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Icon} from './components.jsx';
import ModelIcon from './studio/ModelIcon.jsx';
import {accountRemaining} from './studio/studio-view.mjs';

const TOP_SAFE=74;
const EDGE_GAP=12;
const ANCHOR_GAP=8;
const pctFmt=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0});
const formatQuota=value=>value>0 && value<1?'<1%':pctFmt.format(value)+'%';

function minWindowRemaining(windows,now) {
  if(!Array.isArray(windows) || !windows.length) return null;
  const values=[];
  for(const w of windows) {
    const v=w?.remainingPercent;
    if(!Number.isFinite(v) || v<0 || v>100 || (w.resetsAt!=null && w.resetsAt*1000<=now)) return null;
    values.push(v);
  }
  return values.length?Math.min(...values):null;
}

const effortLabels={
  minimal:'极简',
  low:'低',
  medium:'中',
  high:'高',
  xhigh:'超高',
  max:'最高',
};
const effortLabel=value=>effortLabels[String(value||'').toLowerCase()] || String(value||'');

function computePopoverStyle(anchorRect, preferredWidth, maxH) {
  const vw=window.innerWidth;
  const vh=window.innerHeight;
  const width=Math.min(preferredWidth,Math.max(180,vw-EDGE_GAP*2));
  const left=Math.max(EDGE_GAP,Math.min(anchorRect.left,vw-width-EDGE_GAP));
  const spaceAbove=Math.max(0,anchorRect.top-TOP_SAFE-ANCHOR_GAP);
  const spaceBelow=Math.max(0,vh-anchorRect.bottom-EDGE_GAP-ANCHOR_GAP);
  const openAbove=spaceAbove>=260 || spaceAbove>=spaceBelow;
  if(openAbove) {
    return {
      width,
      left,
      bottom:vh-anchorRect.top+ANCHOR_GAP,
      maxHeight:Math.max(160,Math.min(maxH,spaceAbove)),
    };
  }
  return {
    width,
    left,
    top:Math.max(TOP_SAFE,anchorRect.bottom+ANCHOR_GAP),
    maxHeight:Math.max(160,Math.min(maxH,spaceBelow)),
  };
}

export default function FreeModelPicker({
  choices,
  provider,
  tool,
  agy,
  accounts,
  account,
  catalog,
  entry,
  effort,
  blocked,
  failure,
  quotas,
  codexReading,
  onSelectProvider,
  onSelectAccount,
  onSelectModel,
}) {
  const [open,setOpen]=useState(false);
  const [expandedModel,setExpandedModel]=useState('');
  const [pos,setPos]=useState(null);
  const wrapRef=useRef(null);
  const triggerRef=useRef(null);
  const popoverRef=useRef(null);

  const updatePos=useCallback(()=>{
    if(!triggerRef.current) return;
    setPos(computePopoverStyle(triggerRef.current.getBoundingClientRect(),368,440));
  },[]);

  useLayoutEffect(()=>{
    if(!open) {setPos(null);return;}
    updatePos();
  },[open,updatePos]);

  const closeAndFocus=useCallback(()=>{
    setOpen(false);
    triggerRef.current?.focus({preventScroll:true});
  },[]);

  useEffect(()=>{
    if(!open) return;
    let raf=0;
    const schedulePos=()=>{
      if(raf) return;
      raf=requestAnimationFrame(()=>{raf=0;updatePos();});
    };
    function onDocDown(e){
      if(wrapRef.current?.contains(e.target) || popoverRef.current?.contains(e.target)) return;
      setOpen(false);
    }
    function onKeyDown(e){
      if(e.key==='Escape'){
        e.stopPropagation();
        closeAndFocus();
        return;
      }
      if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key)) return;
      const popover=popoverRef.current;
      if(!popover) return;
      const items=[...popover.querySelectorAll('button:not(:disabled)')];
      if(!items.length) return;
      e.preventDefault();
      const idx=items.indexOf(document.activeElement);
      const next=e.key==='Home'?0:e.key==='End'?items.length-1:
        e.key==='ArrowDown'?(idx+1)%items.length:(idx<=0?items.length-1:idx-1);
      items[next]?.focus({preventScroll:true});
    }
    document.addEventListener('pointerdown',onDocDown);
    document.addEventListener('keydown',onKeyDown);
    window.addEventListener('resize',schedulePos);
    window.addEventListener('scroll',schedulePos,true);
    return ()=>{
      if(raf) cancelAnimationFrame(raf);
      document.removeEventListener('pointerdown',onDocDown);
      document.removeEventListener('keydown',onKeyDown);
      window.removeEventListener('resize',schedulePos);
      window.removeEventListener('scroll',schedulePos,true);
    };
  },[open,updatePos,closeAndFocus]);

  useEffect(()=>{
    if(!open || !pos) return;
    const popover=popoverRef.current;
    if(!popover) return;
    const target=popover.querySelector('.free-model-row.selected:not(:disabled)') ||
      popover.querySelector('[aria-selected="true"]:not(:disabled)') ||
      popover.querySelector('button:not(:disabled)');
    target?.focus({preventScroll:true});
  },[open,pos]);

  const currentEffortText=effort?effortLabel(effort):(entry?.defaultEffort?effortLabel(entry.defaultEffort):'');
  const displayName=entry?(entry.label||entry.id):(catalog||failure||!tool?'选择模型':'读取模型中…');
  const now=Date.now();
  const toolRemaining=t=>{
    const reading=t.id==='codex'?codexReading:quotas?.[t.id]?.result;
    return accountRemaining(reading,t.path,now);
  };
  const agyQuotaAccounts=quotas?.antigravity?.result?.accounts;

  function toggleOpen(){
    if(blocked) return;
    setExpandedModel(entry?.id||'');
    setOpen(v=>!v);
  }

  return <div className="free-picker" ref={wrapRef}>
    <div className="free-picker-triggers">
      <button ref={triggerRef} type="button" className={'free-model-trigger'+(open?' is-open':'')}
        data-testid="free-model-trigger" aria-haspopup="dialog" aria-expanded={open}
        disabled={blocked} onClick={toggleOpen} title={entry?.id||displayName}>
        {tool?<ModelIcon provider={provider} model={entry?.id||''} size={16}/>:<Icon name="terminal" size={15}/>}
        <span className="free-model-trigger-name">{displayName}</span>
        {currentEffortText && <span className="free-model-trigger-effort">{currentEffortText}</span>}
        <Icon name="down" size={12} className="free-model-trigger-arrow"/>
      </button>
      {agy && accounts.length>1 && account && <button type="button" className="free-account-chip"
        disabled={blocked} onClick={toggleOpen} title={'当前 Google 账号：'+account.name+' · '+account.label}>
        <span>{account.name}</span>
      </button>}
    </div>
    {open && pos && createPortal(<div className="free-model-popover" ref={popoverRef} style={pos}
      role="dialog" aria-label="选择工具、账号与模型" data-testid="free-model-popover">
      {choices.length>0 && <div className="free-provider-tabs" role="tablist" aria-label="对话工具">
        {choices.map(t=>{
          const rem=toolRemaining(t);
          return <button key={t.id} type="button" role="tab" aria-selected={provider===t.id}
            className={'free-provider-tab'+(provider===t.id?' active':'')}
            data-testid={'free-provider-'+t.id}
            onClick={()=>{
              if(provider!==t.id){
                setExpandedModel('');
                onSelectProvider(t.id);
              }
            }}>
            <ModelIcon provider={t.id} size={15}/>
            <span>{t.name}</span>
            {rem!=null && <em className={'free-quota-pill'+(rem<=15?' low':'')}>{formatQuota(rem)}</em>}
          </button>;
        })}
      </div>}
      <div className="free-popover-body">
        {agy && <div className="free-account-list">
          <div className="free-popover-label">Google 账号</div>
          {!accounts.length && <div className="free-popover-empty">{failure||'正在读取账号…'}</div>}
          {accounts.map(a=>{
            const qAcc=Array.isArray(agyQuotaAccounts)?agyQuotaAccounts.find(item=>item.id===a.id):null;
            const rem=qAcc && qAcc.status!=='duplicate' && qAcc.status!=='verificationRequired'?minWindowRemaining(qAcc.windows,now):null;
            return <button key={a.id} type="button" disabled={a.unavailable}
              className={'free-account-item'+(account?.id===a.id?' selected':'')}
              onClick={()=>{
                if(account?.id!==a.id){
                  setExpandedModel('');
                  onSelectAccount(a.id);
                }
              }}>
              <span className="free-account-name">{a.name}</span>
              <small>{a.unavailable?'请在工具与额度中登录':a.label}</small>
              {rem!=null && <em className={'free-quota-pill'+(rem<=15?' low':'')}>{formatQuota(rem)}</em>}
              {account?.id===a.id && <Icon name="check" size={14}/>}
            </button>;
          })}
        </div>}
        <div className="free-model-list" role="listbox" aria-label="模型列表">
          <div className="free-popover-label">模型</div>
          {!catalog && <div className="free-popover-empty">{failure||(!tool?'请先在工具与额度中连接可用 CLI':'正在读取模型…')}</div>}
          {catalog?.models?.map(m=>{
            const hasEfforts=Array.isArray(m.efforts) && m.efforts.length>0;
            const isCurrent=entry?.id===m.id;
            const isExpanded=expandedModel===m.id;
            const badge=isCurrent&&effort?effortLabel(effort):(m.defaultEffort?effortLabel(m.defaultEffort):'');
            return <div className={'free-model-group'+(isCurrent?' is-current':'')} key={m.id}>
              <button type="button" role="option" aria-selected={isCurrent}
                className={'free-model-row'+(isCurrent?' selected':'')}
                data-testid={'free-model-'+m.id}
                onClick={()=>{
                  if(hasEfforts){
                    if(isExpanded){
                      onSelectModel(m.id,isCurrent?(effort||''):'');
                      closeAndFocus();
                    } else {
                      setExpandedModel(m.id);
                    }
                  } else {
                    onSelectModel(m.id,'');
                    closeAndFocus();
                  }
                }}>
                <ModelIcon provider={provider} model={m.id} size={18}/>
                <span className="free-model-title">{m.label||m.id}</span>
                {badge && <span className="free-model-badge">{badge}</span>}
                {isCurrent && !hasEfforts && <Icon name="check" size={14} className="free-model-check"/>}
                {hasEfforts && <Icon name={isExpanded?'down':'chevron'} size={14} className="free-model-chevron"/>}
              </button>
              {hasEfforts && isExpanded && <div className="free-effort-row" role="group" aria-label={(m.label||m.id)+' 思考强度'}>
                <button type="button" className={isCurrent&&!effort?'active':''}
                  onClick={()=>{onSelectModel(m.id,'');closeAndFocus();}}>默认</button>
                {m.efforts.map(item=><button key={item} type="button"
                  className={isCurrent&&effort===item?'active':''}
                  onClick={()=>{onSelectModel(m.id,item);closeAndFocus();}}>{effortLabel(item)}</button>)}
              </div>}
            </div>;
          })}
        </div>
      </div>
    </div>,document.body)}
  </div>;
}
