import {projectTeamKey} from '../core/project-team.cjs';

// Keep counters and opaque batch ids, never titles, excerpts or login data.
// Workspace globals retain the last notice across unrelated thread updates.
export class EventReminders {
  constructor() {
    this.pending=new Map();
    this.seen=new Set();
  }

  capture({features,eventNotice:notice,removedProjects=[],revision=0}) {
    const publicOnly=features?.eventSync!==true && features?.publicEventSync===true;
    if(!publicOnly && features?.eventSync!==true) {
      const changed=!!this.pending.size;
      this.pending.clear();
      return changed;
    }
    let changed=false;
    for(const removed of removedProjects) {
      if(this.pending.delete(projectTeamKey(removed))) changed=true;
    }
    if(!notice || typeof notice.id!=='string' || !notice.id || this.seen.has(notice.id)) return changed;
    this.seen.add(notice.id);
    if(this.seen.size>256) this.seen.delete(this.seen.values().next().value);
    const {id,policyVersion,count,high}=notice;
    const key=projectTeamKey(notice.project);
    if(!key || removedProjects.some(path=>projectTeamKey(path)===key) ||
        !Number.isSafeInteger(policyVersion) || policyVersion<1 ||
        !Number.isSafeInteger(count) || count<=0 || !Number.isSafeInteger(high) || high<0 || high>count)
      return changed;
    const old=this.pending.get(key);
    if(old?.policyVersion>policyVersion) return changed;
    const merge=old?.policyVersion===policyVersion && !old.shown;
    this.pending.set(key,{key,id,revision,policyVersion,...(publicOnly?{publicOnly:true}:{}),
      ...(merge?{previousNotices:[...(old.previousNotices || []),old.id].slice(-255)}:{}),
      count:count+(merge?old.count:0),high:high+(merge?old.high:0)});
    return true;
  }

  discard(item) {
    return this.pending.get(item.key)===item && this.pending.delete(item.key);
  }

  async verify(api,project,item,active=()=>true) {
    if(projectTeamKey(project)!==item.key || this.pending.get(item.key)!==item) return;
    // Local reads only. The main process also rechecks the physical directory
    // before returning its policy. A removed and subsequently re-added path
    // cannot inherit a notice from a different authorization.
    const result=await api.eventInbox({project,state:'pending',limit:1,noticeId:item.id,
      noticeVersion:item.policyVersion,previousNotices:item.previousNotices || []});
    if(!active() || this.pending.get(item.key)!==item) return;
    const {count,high}=result?.notice || {};
    if(result?.policy?.enabled!==true || result.policy.version!==item.policyVersion ||
        item.publicOnly && !result.policy.publicPull?.url ||
        !Number.isSafeInteger(count) || count<=0 || count>item.count || result.total!==count ||
        !Number.isSafeInteger(high) || high<0 || high>count || high>item.high || count-high>item.count-item.high) {
      this.discard(item);
      return;
    }
    return {count,high};
  }
}
