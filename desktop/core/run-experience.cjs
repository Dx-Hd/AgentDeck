'use strict';
const net=require('node:net');
const {localUrl}=require('./local-browser.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {ExperienceServer}=require('./experience-server.cjs');

function checkedURL(value) {
  const url=localUrl(value);
  if(!['localhost','127.0.0.1','[::1]'].includes(url.hostname)) throw new Error('仅支持本机回环地址。');
  return url;
}
function listening(url) {
  return new Promise((resolve,reject)=>{
    const socket=net.connect({host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port || (url.protocol==='https:'?443:80))});
    const end=ok=>{socket.destroy();if(ok)resolve();else reject(new Error('本机服务未响应，请检查地址或先启动项目。'));};
    socket.once('connect',()=>end(true));
    socket.once('error',()=>end(false));
    socket.setTimeout(2000,()=>end(false));
  });
}
class RunExperience {
  constructor({commands,browser,openExternal,frameURLs=()=>[],services=new ExperienceServer(commands)}) {
    this.services=services;
    this.browser=browser;
    this.openExternal=openExternal;
    this.frameURLs=frameURLs;
    this.external=new Map();
    this.busy=new Set();
    this.frame=null;
    this.closed=false;
  }
  allows(value) {
    if(!this.frame || this.closed) return false;
    try {return checkedURL(value).origin===this.frame.origin;} catch{return false;}
  }
  release(project) {
    if(!project || this.frame?.key===projectTeamKey(project))this.frame=null;
  }
  current(key,url) {
    const base=checkedURL(url);
    if(this.frame?.key!==key || this.frame.origin!==base.origin)return base;
    const address=this.frameURLs().find(value=>this.allows(value));
    return address?checkedURL(address):base;
  }
  async remove(project) {
    this.release(project);
    this.external.delete(projectTeamKey(project));
    await this.services.stop(project);
  }
  async perform(project,{action,id,url},check=()=>{}) {
    const key=projectTeamKey(project);
    const valid=()=>{if(this.closed)throw new Error('工作台正在退出。');check();};
    valid();
    if(action==='release'){this.release(project);return;}
    if(this.busy.has(key) && action!=='inspect') throw new Error('项目服务操作中，请稍后重试。');
    if(action!=='inspect') this.busy.add(key);
    try {
      const info=await this.services.inspect(project);
      valid();
      const live=info.server?.state==='running' || info.server?.state==='starting';
      if(live)this.external.delete(key);
      const linked=this.external.get(key);
      const state=linked?{...info,server:{state:'running',external:true,url:linked,scriptId:'',log:'',error:''}}:info;
      if(action==='inspect') return state;
      if(action==='connect') {
        if(live) throw new Error('请先停止当前项目服务。');
        const target=checkedURL(url);
        await listening(target);
        valid();
        this.release(project);
        this.external.set(key,target.href);
        return {...info,server:{state:'running',external:true,url:target.href,scriptId:'',log:'',error:''}};
      }
      if(action==='stop') {
        this.release(project);
        if(linked){this.external.delete(key);return info;}
        return await this.services.stop(project);
      }
      if(action==='start' || action==='restart') {
        if(linked)throw new Error('请先断开已有服务。');
        if(!info.entries.some(entry=>entry.id===id)) throw new Error('项目入口已变化，请重新选择。');
        this.release(project);
        return await this.services[action](project,id);
      }
      if(!['embed','browser','window','location'].includes(action)) throw new Error('未知体验操作。');
      if(state.server?.state!=='running' || !url || url!==state.server.url) throw new Error('服务地址已变化，请重新加载。');
      const target=this.current(key,url);
      if(action==='location')return {url:target.href};
      if(action==='embed'){
        this.frame={key,origin:target.origin};
        return {url:target.href};
      }
      if(action==='window')return await this.browser.preview(target.href);
      await this.openExternal(target.href);
      return {url:target.href};
    } finally {if(action!=='inspect')this.busy.delete(key);}
  }
  async close() {this.closed=true;this.frame=null;this.external.clear();await this.services.close();}
}
module.exports={RunExperience,checkedURL};
