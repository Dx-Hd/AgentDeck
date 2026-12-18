'use strict';

const {randomUUID}=require('node:crypto');
const {realpathSync}=require('node:fs');
const {isAbsolute}=require('node:path');
const {projectTeamKey}=require('./project-team.cjs');
const {directoryId}=require('./relay-lock.cjs');
const publicPR=require('./event-public-pull.cjs');

const rules=['failed-check','pr-comment','review-comment','issue'];
const defaults={rules,interval:15,notify:'all',include:[],exclude:[],urgent:[]};
const stale='同步设置或授权已变化，请重新预览。';
const accountClosed='账号自动同步尚未在当前工作台开放。';
const minute=60000;
const validHash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);

// Events stay with the physical directory. Restoring it can make saved rows
// visible again, but must not reactivate a grant revoked during its absence.
function eventDirectory(project,key) {
  try {
    if(typeof project==='string' && isAbsolute(project) && projectTeamKey(project)===key &&
        projectTeamKey(realpathSync.native(project))===key) return directoryId(project);
  } catch {}
  return null;
}

function parseFilters(input) {
  if(!input || !Array.isArray(input.rules) || !input.rules.length || input.rules.length>rules.length ||
      input.rules.some(rule=>!rules.includes(rule)) || ![5,15,30,60].includes(input.interval) ||
      !['all','high','off'].includes(input.notify)) throw new Error('请选择事件类型、同步间隔与提醒方式。');
  const result={interval:input.interval,notify:input.notify,rules:[...new Set(input.rules)]};
  for(const field of ['include','exclude','urgent']) {
    const words=input[field] ?? [];
    if(!Array.isArray(words) || words.length>10 || words.some(word=>typeof word!=='string' || !word.trim() ||
        word.length>48 || /[\p{C}]/u.test(word))) throw new Error('每项最多 10 个关键词，每个关键词限 48 个字符。');
    result[field]=[...new Set(words.map(word=>word.trim().toLowerCase()))];
  }
  return result;
}

function classify(event,filters=defaults) {
  const text=(event.title+'\n'+event.excerpt).toLowerCase();
  const has=word=>text.includes(word);
  if(!filters.rules.includes(event.rule) || filters.exclude.some(has) ||
      filters.include.length && !filters.include.some(has)) return null;
  return event.rule==='failed-check' || filters.urgent.some(has)?'high':'normal';
}

function issueFor(error) {
  if(['scope','account','rate'].includes(error?.code)) return error.code;
  if(/rate limit|too many requests|\b429\b/i.test(error?.message || '')) return 'rate';
  return 'network';
}

const issues={
  scope:'项目目录、推送仓库或原始提交已变化，已暂停。请重新核对授权范围。',
  account:'GitHub 账号已变化，已暂停。请确认当前账号并重新启用。',
  network:'GitHub 读取失败，已保留收件箱并延后重试。',
  rate:'GitHub 限流，已延后同步。',
  invalid:'原同步设置无效，已暂停。请重新预览。',
  restricted:accountClosed+'原账号策略已暂停，不会自动启用。',
  unverified:'同步来源或身份未验证，已暂停。请重新核对来源和授权。',
};

function policyError(code) {
  return Object.assign(new Error(issues[code]),{code});
}

function rotatePendingPublic(db,key) {
  // Keep the event and prior decisions, invalidate approvals shown before revocation.
  db.prepare(`UPDATE event_inbox_v1 SET version=version+1
    WHERE projectKey=? AND state='pending' AND threadId GLOB ?`).run(key,publicPR.sourceId+'*');
}

// Removal can happen in a build with both readers disabled, or be interrupted
// after the project list is saved. Reset existing grants without creating a
// scheduler, creating tables or changing versions again on the next startup.
function resetRemovedPolicies(db,keys) {
  if(!keys?.length || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='event_policy_v1'").get()) return;
  const empty=JSON.stringify({filters:defaults,repositories:[]});
  const own=!db.isTransaction;
  if(own) db.exec('BEGIN IMMEDIATE');
  try {
    const changed=db.prepare(`UPDATE event_policy_v1 SET enabled=0,nextAt=0,version=version+1,body=?
      WHERE projectKey IN (SELECT value FROM json_each(?)) AND (enabled<>0 OR nextAt<>0 OR body<>?)
      RETURNING projectKey`).all(empty,JSON.stringify(keys),empty);
    for(const {projectKey} of changed) rotatePendingPublic(db,projectKey);
    if(own) db.exec('COMMIT');
  } catch(error) {
    if(own && db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

// One read-only scheduler for the workspace. Every future read is bound to a
// saved project identity, repositories and an account or anonymous PR.
class EventPolicy {
  constructor(inbox,{onChange=()=>{},now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}) {
    this.inbox=inbox;
    this.db=inbox.database;
    this.now=now;
    this.onChange=onChange;
    this.setTimer=setTimer;
    this.clearTimer=clearTimer;
    this.previews=new Map();
    this.running=false;
    this.db.exec(`CREATE TABLE IF NOT EXISTS event_policy_v1 (
      projectKey TEXT PRIMARY KEY,project TEXT NOT NULL,version INTEGER NOT NULL,enabled INTEGER NOT NULL,
      nextAt INTEGER NOT NULL,body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS event_policy_due ON event_policy_v1(enabled,nextAt);
    CREATE TABLE IF NOT EXISTS event_notices_v1 (
      eventId TEXT NOT NULL,revision TEXT NOT NULL,PRIMARY KEY(eventId,revision)
    )`);
    // Revoke old account grants before scheduling. An enabled row that is
    // merely hidden from status would keep the due timer firing on restart.
    if(inbox.publicOnly) for(const row of this.db.prepare('SELECT projectKey FROM event_policy_v1 WHERE enabled=1').all())
      this.policy(row.projectKey);
  }

  policy(key) {
    const row=this.db.prepare('SELECT * FROM event_policy_v1 WHERE projectKey=?').get(key);
    if(!row) return {version:0,enabled:false,filters:defaults,repositories:[]};
    if(row.enabled && this.inbox.committedRemovals().includes(key)) {
      resetRemovedPolicies(this.db,[key]);
      return {version:row.version+1,enabled:false,filters:defaults,repositories:[]};
    }
    let body;
    try {
      body=JSON.parse(row.body);
      body.filters=parseFilters(body.filters);
      // A damaged anonymous policy must never be interpreted as an earlier
      // delivery policy and silently start looking up a local gh identity.
      if(body.transport!==undefined && body.transport!==(body.publicPull?'anonymous':'gh')) throw new Error();
      if(body.publicPull && (!publicPR.validScope(body.publicPull) || body.filters.interval<15 ||
          body.repositories?.length!==1 || body.repositories[0]!==body.publicPull.repository ||
          row.enabled && body.account!==publicPR.identity(body.publicPull))) throw new Error();
      if(!Array.isArray(body.repositories) || body.repositories.some(item=>!/^github\.com\/[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(item)) ||
          projectTeamKey(row.project)!==key || row.enabled && (!body.repositories.length || !validHash(body.account) ||
            !body.directory || typeof body.directory!=='string')) throw new Error();
    } catch {
      this.db.prepare('UPDATE event_policy_v1 SET enabled=0,nextAt=0 WHERE projectKey=? AND version=? AND body=?')
        .run(key,row.version,row.body);
      return {version:row.version,enabled:false,filters:defaults,repositories:[],issue:'invalid'};
    }
    if(this.inbox.publicOnly && body.transport!=='anonymous' &&
        (row.enabled || body.transport || body.directory || body.publicPull || body.account || body.repositories.length)) {
      if(row.enabled) {
        const changed=this.db.prepare(`UPDATE event_policy_v1 SET enabled=0,nextAt=0,version=version+1
          WHERE projectKey=? AND version=? AND enabled=1`).run(key,row.version);
        if(changed.changes) row.version++;
      }
      const issue=body.transport==='gh' && validHash(body.account)?'restricted':'unverified';
      return {...body,version:row.version,enabled:false,project:row.project,nextAt:0,issue};
    }
    return {...body,version:row.version,enabled:row.enabled===1,project:row.project,nextAt:row.nextAt};
  }

  // A second window can disable or replace a policy between any two
  // statements. Polls also compare the due time so only one window can take
  // the same slot. Rotate pending approvals only for a committed change.
  write(key,{project,version,enabled,nextAt=0,...body},previous,{renewPublic=false,scheduled=false}={}) {
    const own=renewPublic && !this.db.isTransaction;
    if(own) this.db.exec('BEGIN IMMEDIATE');
    try {
      const values=[project,version,enabled?1:0,nextAt,JSON.stringify(body),key];
      const result=previous.version===0?
        this.db.prepare(`INSERT INTO event_policy_v1(project,version,enabled,nextAt,body,projectKey)
          VALUES (?,?,?,?,?,?) ON CONFLICT(projectKey) DO NOTHING`).run(...values):
        this.db.prepare(`UPDATE event_policy_v1 SET project=?,version=?,enabled=?,nextAt=?,body=?
          WHERE projectKey=? AND version=? AND enabled=?`+(scheduled?' AND nextAt=?':''))
          .run(...values,previous.version,previous.enabled?1:0,...(scheduled?[previous.nextAt]:[]));
      if(renewPublic && result.changes) rotatePendingPublic(this.db,key);
      if(own) this.db.exec('COMMIT');
      return result.changes===1;
    } catch(error) {
      if(own && this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  invalidate(key,current,issue='scope') {
    if(!current?.enabled) return false;
    const changed=this.write(key,{...current,account:null,issue,enabled:false,nextAt:0,version:current.version+1},
      current,{renewPublic:!!current.publicPull});
    if(changed) {
      this.previews.delete(key);
      this.inbox.abort(key);
      this.schedule();
      this.notify();
    }
    return changed;
  }

  scopedPolicy(key) {
    const current=this.policy(key);
    if(!current.directory || eventDirectory(current.project,key)===current.directory) return current;
    // Do not hand a replacement directory any of the old source or filters.
    // The version is still needed for the user's explicit reset.
    const changed=this.invalidate(key,current);
    return {version:changed?current.version+1:current.version,scopeChanged:true,enabled:false,
      filters:defaults,repositories:[],issue:'scope'};
  }

  status(key) {
    const {enabled,version,filters,repositories,nextAt,lastAt,issue,partial,publicPull,scopeChanged}=this.scopedPolicy(key);
    const publicRetryAt=this.inbox.public.retryAt();
    if(scopeChanged) return {enabled:false,scopeChanged,version,filters:defaults,repositories:[],nextAt:null,lastAt:null,
      message:issues.scope,partial:false};
    return {enabled,version,filters,repositories,nextAt:enabled?Math.max(nextAt,this.after || 0,publicPull?publicRetryAt:0):null,
      ...(publicRetryAt?{publicRetryAt}:{}),lastAt:lastAt || null,
      ...(publicPull?{publicPull:{url:publicPull.url,commit:publicPull.commit,branch:publicPull.branch}}:{}),
      message:issues[issue] || '',partial:!!partial};
  }

  notify(notice,version) {
    try {this.onChange(notice,version);} catch { /* A closed window need not invalidate a committed read. */ }
  }

  pause(key,reset=false,current=this.policy(key)) {
    if(current.project || !reset) {
      const project=current.project || key;
      const saved=reset?{project,filters:defaults,repositories:[]}:{...current,project,account:null,issue:''};
      if(!this.write(key,{...saved,enabled:false,nextAt:0,version:current.version+1},current,
          {renewPublic:!!current.publicPull})) throw new Error(stale);
    }
    this.previews.delete(key);
    this.inbox.abort(key);
    this.schedule();
    this.notify();
    return this.status(key);
  }

  async control({project,operation,version,filters,token,confirmed,publicURL}={}) {
    const publicOnly=this.inbox.publicOnly;
    if(publicOnly && operation==='preview' && (typeof publicURL!=='string' || !publicURL.trim()))
      throw new Error(accountClosed);
    const key=projectTeamKey(project);
    if(!key || this.inbox.store.isProjectRemoved(project) || this.inbox.committedRemovals().includes(key))
      throw new Error('请先选择工作台项目。');
    if(operation==='status') return this.status(key);
    const current=this.policy(key);
    if(current.version!==version) throw new Error(stale);
    if(operation==='pause' || operation==='disable') {
      if(!current.project) throw new Error(stale);
      return this.pause(key,operation==='disable',current);
    }
    if(!['preview','save'].includes(operation)) throw new Error('无效的同步设置请求。');
    return this.inbox.operation(project,async guard=>{
      const preview=this.previews.get(key);
      if(operation==='save') {
        if(confirmed!==true || !preview || preview.token!==token || preview.version!==version ||
            preview.directory!==guard.directory || preview.expiresAt<=this.now()) throw new Error(stale);
        if(publicOnly && (!preview.publicPull || publicURL!==undefined && publicPR.parsePull(publicURL).url!==preview.publicPull.url))
          throw new Error(stale);
      }
      // Both anonymous reads and account lookup can follow slow local Git
      // work. Consume the preview immediately and recheck its authorization
      // before any remote call, including when a newer preview is in flight.
      const scope=guard,request={};
      this.previews.set(key,request);
      guard=Object.assign(()=>{
        scope();
        const live=this.policy(key);
        if(this.previews.get(key)!==request || live.version!==version || live.enabled!==current.enabled ||
            live.account!==current.account || live.transport!==current.transport ||
            operation==='save' && preview.expiresAt<=this.now()) throw new Error(stale);
      },scope);
      const next=operation==='preview'?parseFilters(filters):preview.filters;
      const url=operation==='preview'?publicURL:preview.publicPull?.url;
      if(url!==undefined && (!url || typeof url!=='string' || next.interval<15))
        throw new Error('请提供公开 PR，并选择至少 15 分钟的同步间隔。');
      const checkSource=async read=>{
        try {return await read();}
        catch(error) {
          if(error?.code==='scope' && current.publicPull && publicPR.parsePull(url).url===current.publicPull.url)
            this.invalidate(key,current);
          throw error;
        }
      };
      const local=url?await checkSource(()=>this.inbox.public.local(project,url,guard)):null;
      if(publicOnly && !local) throw new Error(accountClosed);
      const sources=local?[local]:await this.inbox.resolvedSources(key,guard);
      const repositories=[...new Set(sources.map(item=>item.repository))].sort();
      if(!sources.length) throw new Error('当前项目没有可核对的 GitHub 推送记录。');
      guard();
      if(this.policy(key).version!==version) throw new Error(stale);
      if(operation==='preview') {
        const pending=this.db.prepare(`SELECT rule,title,excerpt,repository FROM event_inbox_v1
          WHERE projectKey=? AND directory=? AND state='pending'${publicOnly?' AND threadId GLOB ? AND prNumber=?':''}`)
          .all(key,guard.directory,...(publicOnly?[publicPR.sourceId+'*',local.prNumber]:[]));
        const matches=pending.filter(row=>repositories.includes(row.repository)).map(row=>classify(row,next)).filter(Boolean);
        const value={version,directory:guard.directory,token:randomUUID(),expiresAt:this.now()+2*minute,repositories,filters:next,
          ...(local?{publicPull:local}:{})};
        this.previews.set(key,value);
        return {token:value.token,expiresAt:value.expiresAt,repositories,total:pending.length,matched:matches.length,
          high:matches.filter(item=>item==='high').length,sources:sources.length,...(local?{publicURL:local.url}:{})};
      }
      if(JSON.stringify(repositories)!==JSON.stringify(preview.repositories)) throw new Error(stale);
      if(local && (preview.publicPull?.remote!==local.remote || preview.publicPull?.prNumber!==local.prNumber))
        throw new Error(stale);
      const publicPull=local?await checkSource(()=>this.inbox.public.inspect(project,local,guard)):null;
      if(publicOnly && !publicPull) throw new Error(accountClosed);
      const account=publicPull?publicPR.identity(publicPull):await this.inbox.bindAccount(sources[0],guard).catch(error=>{
        // bindAccount translates provider errors. Keep a stale preview
        // actionable even when it expired before gh could be called.
        guard();
        throw error;
      });
      guard();
      this.previews.delete(key);
      if(!this.write(key,{project,version:version+1,filters:next,directory:guard.directory,repositories,
        transport:publicPull?'anonymous':'gh',...(publicPull?{publicPull}:{}),
        account,enabled:true,nextAt:Math.max(this.inbox.nextRefresh(key),current.retryAt || 0),cursor:0,pages:{}},
        current,{renewPublic:!!(publicPull || current.publicPull)})) throw new Error(stale);
      // The success of this explicit confirmation revokes all previous
      // reads for the project, even if a fetch has not returned yet.
      this.inbox.abort(key,guard.signal);
      this.schedule();
      this.notify();
      return this.status(key);
    });
  }

  start() {
    for(const {projectKey} of this.db.prepare('SELECT projectKey FROM event_policy_v1 WHERE enabled=1').all())
      this.scopedPolicy(projectKey);
    this.running=true;
    this.schedule();
  }

  suspend() {
    this.running=false;
    this.clearTimer(this.timer);
    this.previews.clear();
  }

  schedule() {
    this.clearTimer(this.timer);
    if(!this.running || this.polling) return;
    const due=this.db.prepare('SELECT MIN(nextAt) AS at FROM event_policy_v1 WHERE enabled=1').get().at;
    if(due==null) return;
    const delay=Math.min(60*minute,Math.max(0,Math.max(due,this.after || 0)-this.now()));
    this.timer=this.setTimer(()=>this.tick(),delay);
    this.timer?.unref?.();
  }

  async tick() {
    if(!this.running || this.polling) return;
    this.polling=true;
    try {
      const due=this.db.prepare(`SELECT projectKey FROM event_policy_v1 WHERE enabled=1 AND nextAt<=?
        ORDER BY nextAt,projectKey LIMIT 1`).get(this.now());
      if(!due) return;
      const key=due.projectKey;
      const current=this.scopedPolicy(key);
      if(!current.enabled || current.nextAt>this.now()) return;
      // A manual read can take the last local slot while a timer is pending.
      // Keep the actual pending events and the prior GitHub failure count.
      const eligible=Math.max(this.inbox.nextRefresh(key),current.publicPull?this.inbox.public.retryAt():0);
      if(eligible>this.now()) {
        if(this.write(key,{...current,nextAt:eligible},current,{scheduled:true})) this.notify();
        return;
      }
      const interval=current.filters.interval*minute;
      // Lease the next read before awaiting gh, so a process interruption
      // cannot create a tight retry loop during repeated restarts.
      const lease={...current,nextAt:this.now()+interval};
      if(!this.write(key,lease,current,{scheduled:true})) return;
      const active=()=>{
        if(!this.running || this.inbox.closed) return false;
        const live=this.policy(key);
        return live.enabled && live.version===current.version && live.account===current.account && live.nextAt===lease.nextAt;
      };
      try {
        const result=await this.inbox.poll(lease);
        if(!active()) return;
        if(this.write(key,{...current,issue:'',failures:0,lastAt:this.now(),nextAt:this.now()+interval,
            retryAt:0,cursor:result.cursor,pages:result.pages,partial:result.partial},lease,{scheduled:true}))
          this.notify(result.notice,current.version);
      } catch(error) {
        if(!active()) return;
        const issue=issueFor(error);
        const failures=Math.min(8,(current.failures || 0)+1);
        if(issue==='scope' || issue==='account') {this.invalidate(key,lease,issue);return;}
        const reset=issue==='rate' && Number.isSafeInteger(error.reset)?Math.min(this.now()+360*minute,error.reset):0;
        const retryAt=Math.max(reset,this.now()+Math.min(360*minute,Math.max(issue==='rate'?15*minute:0,interval*2**failures)));
        if(this.write(key,{...current,issue,failures,nextAt:retryAt,retryAt},lease,{scheduled:true})) this.notify();
      }
    } finally {
      this.after=this.now()+15000;
      this.polling=false;
      this.schedule();
    }
  }
}

module.exports={EventPolicy,classify,rules,issueFor,policyError,eventDirectory,resetRemovedPolicies};
