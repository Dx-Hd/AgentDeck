import {applyDetailPatch} from './stream-detail.mjs';

const cleanError=err=>String(err?.message || err || '读取对话失败。').replace(/^Error invoking remote method '[^']+':\s*/,'').replace(/^Error:\s*/,'');
const sameProject=(a,b)=>Boolean(a && b) && a.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase()===b.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();
const revisionOf=data=>Number.isSafeInteger(data?.revision)?data.revision:0;

export class WorkspaceHistory {
  constructor(api,empty) {
    this.api=api;
    this.incremental=typeof api?.selectedDetail==='function';
    this.light=Boolean(api?.workspaceState && (this.incremental || api?.threadDetail) && api?.subscribeWorkspace);
    this.value={workspace:empty,loaded:false,id:'',thread:null,missing:false,detailError:'',searchRevision:0};
    this.listeners=new Set();
    this.active=false;this.generation=0;this.selection=0;
    this.baseRevision=-1;this.threadRevisions=new Map();this.removals=new Map();this.globalRevisions=new Map();
    this.requiredRevision=-1;this.detailRevision=-1;this.request=null;this.legacyEvents=0;
    this.detailCursor='';this.fullEpoch=0;
    this.subscribe=fn=>{this.listeners.add(fn);return ()=>this.listeners.delete(fn);};
    this.read=()=>this.value;
  }
  publish(patch) {
    this.value={...this.value,...patch};
    for(const fn of this.listeners) fn();
  }
  start(onError) {
    this.active=true;
    this.detailCursor='';this.fullEpoch++;
    const reopen=this.value.id;
    const epoch=++this.generation;
    const valid=()=>this.active && this.generation===epoch;
    const off=this.light?this.api.subscribeWorkspace(event=>{if(valid() && event)this.applyEvent(event);}):
      this.api.subscribe?.(state=>{if(valid() && state){this.legacyEvents++;this.applyLegacy(state);}});
    this.refresh(false).then(()=>{if(valid() && reopen && this.value.id===reopen && !this.request && this.light)this.fetchDetail(true);}).catch(error=>{if(valid())onError(error);});
    return ()=>{if(valid()){this.active=false;this.generation++;this.request=null;}off?.();};
  }
  applyLegacy(workspace) {
    const id=this.value.id;
    const thread=id?workspace.threads.find(item=>item.id===id) || null:null;
    this.publish({workspace,loaded:true,thread,missing:Boolean(id && !thread),detailError:'',searchRevision:this.value.searchRevision+1});
  }
  applyWorkspace(incoming) {
    const revision=revisionOf(incoming);
    if(revision<this.baseRevision) return;
    this.baseRevision=revision;
    const previous=this.value.workspace,workspace={...previous};
    for(const [key,value] of Object.entries(incoming)) {
      if(key==='threads' || key==='revision') continue;
      if((this.globalRevisions.get(key) ?? -1)<=revision) workspace[key]=value;
    }
    // An earlier list may return after one or several newer per-thread updates.
    const threads=new Map((incoming.threads || []).map(row=>[row.id,row]));
    for(const row of previous.threads) if((this.threadRevisions.get(row.id) ?? -1)>revision) threads.set(row.id,row);
    for(const [id,at] of this.removals) if(at>revision) threads.delete(id);else this.removals.delete(id);
    workspace.threads=[...threads.values()];
    workspace.revision=Math.max(revision,previous.revision ?? -1);
    this.publish({workspace,loaded:true,searchRevision:this.value.searchRevision+1});
  }
  applyEvent(event) {
    const revision=revisionOf(event);
    if(revision<=this.baseRevision) return;
    const current=this.value.workspace,workspace={...current,revision:Math.max(current.revision ?? -1,revision)};
    let changed=false,permissionsChanged=false,searchRevision=this.value.searchRevision;
    for(const [key,value] of Object.entries(event.globals || {})) {
      if(key==='threads' || key==='revision' || revision<=(this.globalRevisions.get(key) ?? -1)) continue;
      this.globalRevisions.set(key,revision);workspace[key]=value;changed=true;
      if(key==='roles' && JSON.stringify(current.roles)!==JSON.stringify(value)) permissionsChanged=true;
    }
    const row=event.thread;
    if(row?.id && revision>(this.threadRevisions.get(row.id) ?? -1)) {
      this.threadRevisions.set(row.id,revision);this.removals.delete(row.id);
      const index=current.threads.findIndex(item=>item.id===row.id);
      const prior=current.threads[index];
      if(!prior || prior.active!==row.active || prior.runCount!==row.runCount || prior.title!==row.title || !row.active && prior.updatedAt!==row.updatedAt)searchRevision++;
      workspace.threads=[...current.threads];
      if(index<0) workspace.threads.push(row);else workspace.threads[index]=row;
      changed=true;
    }
    const removed=event.removedThreadId;
    if(removed && revision>(this.threadRevisions.get(removed) ?? -1)) {
      this.threadRevisions.set(removed,revision);this.removals.set(removed,revision);
      workspace.threads=workspace.threads.filter(item=>item.id!==removed);
      searchRevision++;
      if(removed===this.value.id) {
        this.selection++;this.request=null;this.detailCursor='';this.fullEpoch++;this.detailRevision=revision;this.requiredRevision=revision;
        this.publish({workspace,thread:null,missing:true,detailError:'',searchRevision});return;
      }
      changed=true;
    }
    if(changed)this.publish({workspace,searchRevision,...(event.boardNotice?{boardNotice:event.boardNotice}:{})});
    const {id,thread}=this.value;
    const project=thread?.project || workspace.threads.find(item=>item.id===id)?.project;
    const refreshPermission=permissionsChanged || sameProject(event.refreshProject,project);
    if(id && (id===row?.id || refreshPermission))this.invalidate(revision,refreshPermission);
  }
  async refresh(detail=true) {
    const epoch=this.generation,events=this.legacyEvents,selected=this.value.id;
    const data=this.light?await this.api.workspaceState():await this.api.snapshot();
    if(this.active && epoch===this.generation) {
      if(this.light) {
        this.applyWorkspace(data);
        if(detail && selected && this.value.id===selected) await this.invalidate(revisionOf(data),true);
      } else if(events===this.legacyEvents) this.applyLegacy(data);
    }
    return this.value.workspace;
  }
  select(id) {
    id=id || '';
    if(id===this.value.id) return;
    this.selection++;this.request=null;this.detailRevision=-1;this.detailCursor='';this.fullEpoch++;
    this.requiredRevision=id?(this.value.workspace.revision ?? this.threadRevisions.get(id) ?? -1):-1;
    const thread=!this.light && id?this.value.workspace.threads.find(item=>item.id===id) || null:null;
    this.publish({id,thread,missing:Boolean(!this.light && id && this.value.loaded && !thread),detailError:''});
    if(id && this.light && this.active)this.fetchDetail(true);
  }
  invalidate(revision,force=false) {
    this.requiredRevision=Math.max(this.requiredRevision,revision);
    if(force || this.detailRevision<this.requiredRevision)return this.fetchDetail(force);
  }
  fetchDetail(full=true) {
    if(!this.light || !this.active || !this.value.id) return Promise.resolve();
    if(full){this.detailCursor='';this.fullEpoch++;}
    if(this.request)return this.request;
    const epoch=this.generation,selection=this.selection,id=this.value.id;
    const current=()=>this.active && epoch===this.generation && selection===this.selection && id===this.value.id;
    if(this.value.detailError)this.publish({detailError:''});
    const work=async()=>{
      let retried=-1,basis=this.value.thread,cursor=this.detailCursor,fullEpoch=this.fullEpoch;
      while(current()) {
        if(fullEpoch!==this.fullEpoch){fullEpoch=this.fullEpoch;basis=this.value.thread;cursor='';retried=-1;}
        let response;
        try {
          response=this.incremental?await this.api.selectedDetail(cursor?{threadId:id,cursor}:{threadId:id}):await this.api.threadDetail({threadId:id});
        } catch(error) {
          if(!current())return;
          if(fullEpoch!==this.fullEpoch)continue;
          if(!this.incremental || !this.api.threadDetail || !/No handler registered for ['"]deck:selectedDetail['"]/i.test(String(error?.message || error)))throw error;
          this.incremental=false;cursor='';continue;
        }
        if(!current())return;
        if(fullEpoch!==this.fullEpoch)continue;
        const at=revisionOf(response);
        if(response?.patch) {
          const next=applyDetailPatch(basis,cursor,response);
          if(!next) {
            if(!cursor)throw new Error('完整读取没有返回可用的对话记录，请重新读取。');
            basis=this.value.thread;cursor='';this.detailCursor='';continue;
          }
          basis=next;
        } else {
          if(!response || !Object.hasOwn(response,'thread') || response.thread && (response.thread.id!==id || !Array.isArray(response.thread.runs)))throw new Error('返回的对话记录与所选任务不符。');
          basis=response.thread || null;
        }
        cursor=this.incremental && basis && typeof response.cursor==='string'?response.cursor:'';
        if(at<this.requiredRevision) {
          if(retried===this.requiredRevision) throw new Error('对话已更新，暂未读到最新记录。');
          retried=this.requiredRevision;continue;
        }
        this.detailRevision=at;this.detailCursor=cursor;
        this.publish({thread:basis,missing:!basis,detailError:''});
        return;
      }
    };
    const task=work().catch(error=>{if(current())this.publish({detailError:cleanError(error)});})
      .finally(()=>{
        if(this.request!==task)return;
        this.request=null;
        if(current() && !this.value.detailError && this.detailRevision<this.requiredRevision)this.fetchDetail(false);
      });
    this.request=task;return task;
  }
}
