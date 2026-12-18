'use strict';

const {randomUUID}=require('node:crypto');

// This is a lease for the current application process only. It grants no
// permission to run a task and is never restored from a profile or a rule.
class NightPower {
  constructor({monitor,blocker,onChange=()=>{},now=Date.now,tick=()=>performance.now()}) {
    this.monitor=monitor;
    this.blocker=blocker;
    this.now=now;
    this.tick=tick;
    this.onChange=onChange;
    this.version=randomUUID();
    this.reason='off';
    this.request=null;
    this.onBattery=this.battery();
    this.events={
      'on-battery':()=>this.powerChanged(true),
      'on-ac':()=>this.powerChanged(this.battery()),
      suspend:()=>this.interrupt(),
      resume:()=>{this.interrupt();this.refresh();},
      'lock-screen':()=>this.invalidateIdle(),
      'unlock-screen':()=>this.invalidateIdle(),
    };
    for(const [event,handle] of Object.entries(this.events)) monitor.on(event,handle);
  }
  battery() {
    try {return this.monitor.isOnBatteryPower()!==false;}
    catch {return true;}
  }
  snapshot() {
    return {version:this.version,active:!!this.request,until:this.request?.until ?? null,
      reason:this.reason,onBattery:this.onBattery};
  }
  publish(reason) {
    this.reason=reason;
    this.version=randomUUID();
    const state=this.snapshot();
    if(!this.closed) this.onChange(state);
    return state;
  }
  refresh() {
    if(!this.closed) this.powerChanged(this.battery());
  }
  invalidateIdle() {
    if(!this.request && this.reason!=='suspend') this.publish(this.reason);
  }
  interrupt() {
    if(this.request) this.release('suspend');
    else this.invalidateIdle();
  }
  powerChanged(onBattery) {
    const changed=this.onBattery!==onBattery;
    this.onBattery=onBattery;
    if(onBattery && this.request && this.reason!=='release') this.release('battery');
    else if(changed) this.publish(this.reason);
  }
  change(input) {
    if(this.closed || !input || input.version!==this.version)
      throw new Error('保持运行状态已变化，请核对当前状态。');
    const {action,until}=input;
    if(action==='stop' && this.request && Object.keys(input).length===2) return this.release('manual');
    if(action!=='start' || this.request || Object.keys(input).length!==3)
      throw new Error('请选择本次保持运行的操作，不能延长正在使用的时限。');
    const duration=Number.isSafeInteger(until)?until-this.now():0;
    if(!(duration>0 && duration<=86400000))
      throw new Error('请设置未来 24 小时内的结束时间。');
    if(this.onBattery || this.battery()) {
      this.powerChanged(true);
      throw new Error('请接通电源后再开启保持运行。');
    }
    const end=this.tick()+duration;
    const id=this.blocker.start('prevent-app-suspension');
    this.request={id,until,end,retries:0};
    let active=false;
    try {active=this.blocker.isStarted(id)===true;} catch { /* Must verify the native handle. */ }
    if(!active) {
      this.release('lost');
      throw new Error('未能确认系统保持运行，请核对电源状态。');
    }
    this.check();
    return this.request && this.reason!=='release'?this.publish('running'):this.snapshot();
  }
  check() {
    const request=this.request;
    if(!request || this.closed) return;
    if(this.reason!=='release' && this.battery()) return this.powerChanged(true);
    const left=Math.min(request.until-this.now(),request.end-this.tick());
    let active;
    try {active=this.blocker.isStarted(request.id);} catch { /* unknown */ }
    if(active===false) {
      this.request=null;
      return this.publish('lost');
    }
    if(!(left>0) && !request.deadlineAttempted) return this.release('deadline');
    if(active!==true && this.reason!=='release') return this.release('lost');
    // Use monotonic time as well as wall time so that adjusting the clock
    // backwards cannot extend the request. Locking the display is unrelated.
    this.timer=setTimeout(()=>this.check(),left>0?Math.min(30000,Math.ceil(left)):30000);
    this.timer.unref?.();
  }
  release(reason) {
    clearTimeout(this.timer);
    const request=this.request;
    if(!request) return this.snapshot();
    if(reason==='deadline') request.deadlineAttempted=true;
    try {this.blocker.stop(request.id);} catch { /* check actual state */ }
    let stopped=false;
    try {stopped=this.blocker.isStarted(request.id)===false;} catch { /* keep the handle */ }
    if(!stopped) {
      if(!this.closed) {
        const left=Math.min(request.until-this.now(),request.end-this.tick());
        const retry=request.retries++<3;
        const wait=retry?1000:30000;
        const due=!request.deadlineAttempted && left<=wait;
        this.timer=setTimeout(()=>due || !retry?this.check():this.release(reason),due?Math.max(1,Math.ceil(left)):wait);
        this.timer.unref?.();
      }
      return this.publish('release');
    }
    this.request=null;
    return this.publish(reason);
  }
  close() {
    if(this.closed) return;
    this.closed=true;
    for(const [event,handle] of Object.entries(this.events)) this.monitor.removeListener(event,handle);
    if(this.release('manual').active) throw new Error('系统没有确认解除保持运行，正在退出工作台。');
  }
}

module.exports={NightPower};
