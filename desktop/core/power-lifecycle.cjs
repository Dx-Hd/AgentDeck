'use strict';

// Lock and suspend often arrive in either order. Resume does not imply unlock.
// No device credential is ever issued again by a power event.
function powerLifecycle({monitor,inbox,stopSharing,wakeScheduler}) {
  let suspended=false,locked=false,closed=false,revision=0;
  const blocked=()=>suspended || locked || closed;
  const interrupt=()=>{
    revision++;
    inbox.suspend();
    stopSharing();
  };
  const idleLocked=()=>{
    try {return monitor.getSystemIdleState?.(1)==='locked';}
    catch {return false;}
  };
  const handlers={
    suspend(){suspended=true;interrupt();},
    'lock-screen'(){locked=true;interrupt();},
    resume(){
      suspended=false;
      if(idleLocked() && !locked) {locked=true;interrupt();}
      if(!blocked()) inbox.wake();
      if(!closed) wakeScheduler();
    },
    'unlock-screen'(){locked=false;if(!blocked()) inbox.wake();},
  };
  for(const [name,fn] of Object.entries(handlers)) monitor.on(name,fn);
  if(idleLocked()) handlers['lock-screen']();
  return {
    start(){if(!blocked()) inbox.start();},
    guard(){
      const token=revision;
      const check=()=>{
        if(blocked() || revision!==token) throw new Error('设备授权已结束或工作台已锁定，请解锁后重新核对。');
      };
      check();
      return check;
    },
    close(){
      if(closed) return;
      closed=true;
      for(const [name,fn] of Object.entries(handlers)) monitor.removeListener(name,fn);
      inbox.suspend();
    },
  };
}

module.exports={powerLifecycle};
