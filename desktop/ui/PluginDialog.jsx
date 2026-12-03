import React, {useEffect, useId, useRef} from 'react';
import {Icon} from './components.jsx';

export default function PluginDialog({title,children,actions,busy,onClose,testId}) {
  const dialog=useRef(null);
  const label=useId();
  useEffect(()=>{
    const element=dialog.current;
    element.showModal();
    return ()=>{if(element.open) element.close();};
  },[]);
  return <dialog ref={dialog} className="plugin-dialog" data-testid={testId} aria-labelledby={label}
    onCancel={event=>{event.preventDefault();if(!busy) onClose();}}>
    <div className="plugin-dialog-head"><h2 id={label}>{title}</h2><button type="button" className="icon-btn" aria-label="关闭" onClick={onClose} disabled={busy}><Icon name="close" size={16}/></button></div>
    <div className="plugin-dialog-content">{children}</div><div className="plugin-dialog-actions">{actions}</div>
  </dialog>;
}
