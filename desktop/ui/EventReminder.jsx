import React,{useEffect,useLayoutEffect,useReducer,useRef,useState} from 'react';
import {Icon} from './components.jsx';
import {projectTeamKey} from '../core/project-team.cjs';
import {EventReminders} from './event-reminders.mjs';

// A notice can arrive between two React renders or be followed immediately
// by a different project's update. Observe each accepted workspace frame.
export default function EventReminder({history,api,project,visible,inbox,signal}) {
  const [queue]=useState(()=>new EventReminders());
  const [,update]=useReducer(n=>n+1,0);
  useLayoutEffect(()=>{
    const receive=()=>{
      const {workspace,loaded}=history.read();
      if(loaded && queue.capture(workspace)) update();
    };
    receive();
    return history.subscribe(receive);
  },[history,queue]);
  const key=projectTeamKey(project);
  const item=queue.pending.get(key);
  const opened=inbox?.key===key;
  useEffect(()=>{
    if(visible && opened && item && inbox.revision>=item.revision) queue.discard(item);
  },[visible,opened,inbox,item,queue]);
  if(!visible || opened || !item) return null;
  return <Message key={item.id} {...{api,queue,project,item,signal}}
    dismiss={()=>{if(queue.discard(item)) update();}}/>;
}

function Message({api,queue,project,item,signal,dismiss}) {
  const [data,setData]=useState(null);
  const banner=useRef(null);
  useEffect(()=>{
    let live=true;
    queue.verify(api,project,item,()=>live).then(result=>{
      if(live) setData(result || null);
    }).catch(()=>{if(live) setData(null);});
    return ()=>{live=false;};
  },[api,project,item,queue,signal]);
  useLayoutEffect(()=>{
    if(!data || !banner.current) return;
    const element=banner.current;
    const frame=requestAnimationFrame(()=>{
      if(element.isConnected && element.getClientRects().length && !document.hidden && !document.querySelector('dialog[open]'))
        item.shown=true;
    });
    return ()=>cancelAnimationFrame(frame);
  },[data,item]);
  useLayoutEffect(()=>()=>{if(item.shown) queue.discard(item);},[item,queue]);
  if(!data) return null;
  return <div className="notice info" role="status" ref={banner} data-testid="workbench-notice">
    <span data-testid="github-event-reminder">GitHub 有 {data.count} 条新事件{data.high?'，优先处理 '+data.high+' 条':''}。请查看任务看板的事件收件箱。</span>
    <button type="button" className="icon-btn" title="关闭提示" aria-label="关闭提示" data-testid="dismiss-notice" onClick={dismiss}><Icon name="close" size={14}/></button>
  </div>;
}
