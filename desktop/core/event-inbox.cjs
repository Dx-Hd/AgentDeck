'use strict';

const path=require('node:path');
const {realpathSync,statSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const {projectTeamKey}=require('./project-team.cjs');
const {projectThreads}=require('./project-threads.cjs');
const {failedLogExcerpt}=require('./github-checks.cjs');
const {within}=require('./workspace.cjs');
const {directoryId}=require('./relay-lock.cjs');
const {EventPolicy,classify,rules,issueFor,policyError,eventDirectory,resetRemovedPolicies}=require('./event-policy.cjs');
const {PublicPull,publicSource,sourceId}=require('./event-public-pull.cjs');

const table='event_inbox_v1';
const stale='事件已处理或版本已变化，请刷新收件箱。';
const unavailable='原项目、提交或关联事件已变化，请核对最新交付。';
const pageSize=30;
const pagesPerRead=3;
const maxSources=4;
const maxPending=300;
const maxResponse=1024*1024;
const failures=new Set(['FAILURE','TIMED_OUT','ACTION_REQUIRED','STARTUP_FAILURE','ERROR']);
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const scopedId=(id,directory)=>hash(['directory',id,directory]);
const validId=value=>typeof value==='string' && value.length>0 && value.length<=256;
const positive=value=>Number.isSafeInteger(value) && value>0;
const externalId=value=>positive(value) || typeof value==='string' && /^[1-9]\d{0,23}$/.test(value);
const repositoryPattern=/^github\.com\/[\w-]+\/(?!\.{1,2}$)[\w.-]+$/i;

function clean(value,limit) {
  if(typeof value!=='string') return '';
  return failedLogExcerpt(value)
    .replace(/(?:authorization|set-cookie|cookie|password|passwd|api[_-]?key|access[_-]?token|secret|token|密钥|密码)\s*["']?\s*[:=：][^\n]*/giu,'[已隐藏]')
    .replace(/\b(?:bearer|basic)\s+\S+/gi,'[已隐藏]')
    .replace(/\s+/gu,' ').trim().slice(0,limit).toWellFormed();
}

function sourceFor(thread,run,{allowLegacy=false}={}) {
  const receipt=run?.gitDelivery,pr=receipt?.pr;
  if(!validId(thread?.id) || !validId(run?.id) || typeof thread.project!=='string' || !path.isAbsolute(thread.project) ||
      ['inbox','ci-repair'].includes(run.source?.kind) || typeof receipt?.commit!=='string' ||
      !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(receipt.commit)) return null;
  const match=/^https:\/\/(github\.com\/[\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)$/i.exec(pr?.url || '');
  const remote=Array.isArray(receipt.remotes)?receipt.remotes.find(item=>item?.name===receipt.remote):null;
  if(remote?.repository && typeof remote.repository!=='string' || receipt.repository && typeof receipt.repository!=='string') return null;
  const repository=(match?.[1] || receipt.repository || remote?.repository || '').toLowerCase();
  const legacy=allowLegacy && !repository && !pr && remote?.github===true && remote.single===true;
  if(!legacy && !repositoryPattern.test(repository) || remote?.repository && remote.repository.toLowerCase()!==repository ||
      receipt.repository && receipt.repository.toLowerCase()!==repository) return null;
  const prNumber=pr?.number ?? Number(match?.[2] || 0);
  if(!pr && (!receipt.remote || !positive(receipt.pushedAt) || !/^agentdeck\/[a-f\d]{24}$/.test(receipt.branch))) return null;
  if(pr && (pr.state!=='OPEN' || !positive(prNumber) || pr.url && Number(match?.[2])!==prNumber ||
      pr.headRefOid && pr.headRefOid!==receipt.commit)) return null;
  const checks=Array.isArray(pr?.checks)?pr.checks:[];
  return {threadId:thread.id,runId:run.id,project:thread.project,projectKey:projectTeamKey(thread.project),
    branch:receipt.branch,baseBranch:receipt.baseBranch,remote:receipt.remote,
    repository,legacy,prNumber,commit:receipt.commit,receipt,checks,checkedAt:pr?.checkedAt || receipt.prCheckedAt || 0,
    pushedAt:receipt.pushedAt || receipt.at || 0};
}

function samePR(current,source,requireHead=false) {
  const {repository,prNumber,branch,baseBranch,commit}=source;
  if(current?.state!=='OPEN' || current.number!==prNumber ||
      current.url?.toLowerCase()!=='https://'+repository+'/pull/'+prNumber) return false;
  if(requireHead || current.headRefOid!=null || source.receipt.pr?.headRefOid!=null)
    return current.headRefOid===commit && current.headRefName===branch && current.baseRefName===baseBranch;
  return (!current.headRefName || current.headRefName===branch) && (!current.baseRefName || current.baseRefName===baseBranch);
}

function event(source,rule,remoteId,kind,title,excerpt,createdAt,identity) {
  const id=hash([source.projectKey,source.repository,rule,String(remoteId),source.commit]);
  return {id,kind,rule,remoteId:String(remoteId),revision:hash(identity),title:clean(title,140),excerpt:clean(excerpt,600),createdAt};
}

function failedChecks(source,checks=source.checks) {
  if(!source.prNumber || !Array.isArray(checks)) return [];
  const events=[];
  for(const check of checks.slice(0,100)) {
    if(!failures.has(check?.state) || check.commit && check.commit!==source.commit) continue;
    const name=clean(check.name,100);
    const jobId=check.jobId ?? check.id;
    const status=source.publicPull && typeof check.id==='string' && /^status-[1-9]\d{0,23}$/.test(check.id);
    if(!externalId(jobId) && !status && !name) continue;
    const key=status?check.id:externalId(jobId)?String(jobId):hash([source.prNumber,name]);
    const failure=source.receipt?.failure;
    const detail=externalId(jobId) && failure?.commit===source.commit && String(failure.jobId)===String(jobId)
      ?failure.excerpt:'';
    const evidence=[check.name,check.state,check.runId,check.jobId,detail];
    const item=event(source,'failed-check',key,'check','PR #'+source.prNumber+' · '+(name || '检查失败'),
      detail || 'GitHub 检查未通过 · '+check.state,source.checkedAt || source.pushedAt || Date.now(),
      status?[...evidence,key]:evidence);
    // Older public status rows keyed the context alone. Locate the existing
    // card on upgrade, but do not accept its unbound approval as the new ID.
    if(status) item.legacyStatus={remoteId:hash([source.prNumber,name]),revision:hash(evidence)};
    events.push(item);
  }
  return events;
}

function externalEvents(source,rows,viewer,rule) {
  const result=[];
  const issue=rule==='issue',inline=rule==='review-comment';
  const base='https://api.github.com/repos/'+source.repository.slice('github.com/'.length);
  for(const entry of rows.slice(0,pageSize)) {
    const login=entry?.user?.login;
    if(!externalId(entry?.id) || !validId(login) || login.toLowerCase()===viewer.login ||
        viewer.id && String(entry.user.id)===viewer.id ||
        entry.user.type && entry.user.type!=='User' || /(?:\[bot\]$|^agentdeck(?:-bot)?$)/i.test(login) ||
        entry.performed_via_github_app || entry.via_app || entry.deleted || entry.minimized) continue;
    const text=typeof entry.body==='string'?entry.body:'';
    const title=issue?clean(entry.title,120):'';
    if(/<!--\s*agentdeck\b|来自\s*AgentDeck\s*的任务交付|^\s*\[agentdeck\]|^\s*agentdeck\s*[:：]/im.test(title+'\n'+text)) continue;
    const createdAt=Date.parse(entry.created_at);
    if(!positive(createdAt)) continue;
    const identity=[viewer.account,entry.user.id,login,entry.created_at,entry.updated_at,entry.commit_id,entry.number,entry.title,
      entry.path,entry.line,entry.side,entry.in_reply_to_id,text];
    if(issue) {
      if(entry.pull_request || entry.state!=='open' || !positive(entry.number) || !title ||
          entry.repository_url && entry.repository_url.toLowerCase()!==base) continue;
      result.push(event(source,rule,entry.id,'issue','Issue #'+entry.number+' · '+title,text,createdAt,identity));
    } else {
      if(!text.trim() || entry.outdated || inline && (!entry.commit_id || entry.position===null && entry.subject_type!=='file') ||
          entry.commit_id && entry.commit_id!==source.commit ||
          entry.original_commit_id && entry.original_commit_id!==source.commit ||
          !entry.commit_id && createdAt+999<(source.minCommentAt ?? source.pushedAt) ||
          entry.issue_url && entry.issue_url.toLowerCase()!==base+'/issues/'+source.prNumber ||
          entry.pull_request_url && entry.pull_request_url.toLowerCase()!==base+'/pulls/'+source.prNumber) continue;
      const comment=event(source,rule,entry.id,'comment','PR #'+source.prNumber+(inline?' · 代码评论':' · 评论'),text,createdAt,identity);
      if(comment.excerpt) result.push(comment);
    }
  }
  return result;
}

async function readApi(delivery,root,endpoint,guard,single=false) {
  guard();
  const {stdout}=await delivery.ghCommand(root,['api',endpoint],{limit:maxResponse,timeout:15000,
    signal:guard.signal,extra:{GH_HOST:'github.com'}});
  guard();
  if(Buffer.byteLength(stdout)>maxResponse) throw new Error('GitHub 响应过大。');
  const value=JSON.parse(stdout.toString('utf8'));
  if(endpoint==='user') {
    if(!validId(value?.login)) throw new Error('无法确认当前 GitHub 账号。');
    const login=value.login.toLowerCase(),id=externalId(value.id)?String(value.id):'';
    return {login,id,account:hash([login,id])};
  }
  if(endpoint.includes('/git/ref/heads/')) return value?.object?.sha;
  if(single && externalId(value?.id)) return value;
  if(!Array.isArray(value) || value.some(entry=>!externalId(entry?.id))) throw new Error('GitHub 事件清单无效。');
  return value;
}

function publicEntry(row,trial=false) {
  const {id,version,project,repository,kind,title,excerpt,commitId,threadId,runId,createdAt,state}=row;
  return {id,version,project,repository,kind,title,excerpt,commit:commitId,
    ...(row.archived===1 && state==='dismissed'?{archived:true}:{}),
    ...(threadId?.startsWith(sourceId)?{publicPull:true}:{threadId,runId}),createdAt,state,
    ...(trial?{rule:row.rule,priority:row.priority}:{}),
    ...(row.taskThreadId?{task:{threadId:row.taskThreadId,runId:row.taskRunId}}:{})};
}

function assertDirectory(inbox,project) {
  const {store}=inbox;
  if(typeof project!=='string' || !path.isAbsolute(project)) throw new Error('请先选择明确的项目。');
  store.assertProjectAvailable(project);
  const key=projectTeamKey(project);
  if(inbox.committedRemovals().includes(key)) throw new Error(unavailable);
  if(!store.selectedProjects.some(item=>projectTeamKey(item)===key) &&
      projectThreads(store,key,true).next().done) throw new Error('请先选择工作台项目。');
  if(projectTeamKey(realpathSync(project))!==key || !statSync(project).isDirectory()) throw new Error('项目路径已变化。');
  return key;
}

class EventInbox {
  constructor(engine,options={}) {
    this.engine=engine;
    this.store=engine.store;
    this.database=this.store.db;
    this.refreshing=new Set();
    this.requests=new Map();
    this.operations=new Map();
    // Only opaque ids and the observed row versions live in this process.
    // Notifications do not survive a restart. The inbox itself does.
    this.noticeEvents=new Map();
    this.now=options.now || Date.now;
    this.database.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY, projectKey TEXT NOT NULL, project TEXT NOT NULL, repository TEXT NOT NULL,
      kind TEXT NOT NULL, rule TEXT NOT NULL, revision TEXT NOT NULL, title TEXT NOT NULL, excerpt TEXT NOT NULL,
      commitId TEXT NOT NULL, prNumber INTEGER NOT NULL,
      threadId TEXT NOT NULL, runId TEXT NOT NULL, createdAt INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1,
      state TEXT NOT NULL DEFAULT 'pending', taskThreadId TEXT, taskRunId TEXT
    );
    CREATE INDEX IF NOT EXISTS event_inbox_project ON ${table}(projectKey,state,createdAt DESC)`);
    const columns=new Set(this.database.prepare(`PRAGMA table_info(${table})`).all().map(row=>row.name));
    for(const name of ['account','remoteId','priority','directory']) if(!columns.has(name)) {
      this.database.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT NOT NULL DEFAULT ''`);
    }
    // Historical dismissals lack a reason and must retain the user's choice.
    if(!columns.has('archived')) this.database.exec(`ALTER TABLE ${table} ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`);
    this.database.exec(`UPDATE ${table} SET priority=CASE WHEN rule='failed-check' THEN 'high' ELSE 'normal' END
      WHERE priority=''; CREATE INDEX IF NOT EXISTS event_inbox_remote ON ${table}(projectKey,repository,rule,remoteId);
      CREATE INDEX IF NOT EXISTS event_inbox_source ON ${table}(projectKey,threadId,runId,directory)`);
    const missing=this.database.prepare(`SELECT id,projectKey FROM ${table} WHERE state='confirmed' AND taskThreadId IS NULL`).all();
    for(const row of missing) {
      const task=this.existingTask(row);
      if(task) this.attach(row.id,task);
      else this.database.prepare(`UPDATE ${table} SET state='pending',version=version+1
        WHERE id=? AND state='confirmed' AND taskThreadId IS NULL`).run(row.id);
    }
    this.readRemovals=this.database.prepare("SELECT body FROM settings WHERE key='removedProjectsV1'");
    resetRemovedPolicies(this.database,this.committedRemovals());
    this.publicOnly=options.publicOnly===true && options.trial!==true;
    if(options.trial===true || this.publicOnly) {
      this.public=new PublicPull(engine,options.publicFetch,this.now);
      this.watch=new EventPolicy(this,options);
    }
  }

  // Another window can commit a removal before its inbox is notified.
  // Recheck the saved list even while our own Store still has the old settings.
  committedRemovals() {
    const row=this.readRemovals.get();
    if(!row) return [];
    const removed=JSON.parse(row.body);
    if(!Array.isArray(removed)) throw new Error(unavailable);
    return removed;
  }

  start() {
    if(!this.closed && !this.suspended) this.watch?.start();
  }

  abort(key,except) {
    for(const [controller,active] of this.operations)
      if(controller.signal!==except && (!key || key===active.key)) controller.abort();
  }

  suspend() {
    this.suspended=true;
    this.watch?.suspend();
    this.abort();
  }

  wake() {
    this.suspended=false;
    this.start();
  }

  removeProject(project) {
    const key=projectTeamKey(project);
    if(!key || this.closed) return;
    this.abort(key);
    if(this.watch) this.watch.pause(key,true);
    else resetRemovedPolicies(this.database,[key]);
  }

  async close() {
    this.closed=true;
    this.suspend();
    await Promise.allSettled([...this.operations.values()].map(item=>item.finished));
    this.noticeEvents.clear();
  }

  async control(request) {
    if(!this.watch || this.closed || this.suspended || this.engine.closing) throw new Error('自动同步尚未在当前工作台开放。');
    return this.watch.control(request);
  }

  async operation(project,read) {
    if(this.closed || this.suspended || this.engine.closing) throw new Error('工作台正在关闭或暂停。');
    // Check a stored grant before assertDirectory can fail on a missing
    // path. Its physical identity cannot be inferred from the path alone.
    const initial=projectTeamKey(project);
    if(initial && this.watch) this.watch.scopedPolicy(initial);
    const key=assertDirectory(this,project);
    const controller=new AbortController();
    const {signal}=controller,directory=directoryId(project);
    const guard=()=>{
      if(signal.aborted || this.closed || this.suspended || this.engine.closing) throw new Error(unavailable);
      if(eventDirectory(project,key)!==directory) {
        this.watch?.scopedPolicy(key);
        throw policyError('scope');
      }
      if(assertDirectory(this,project)!==key) throw new Error(unavailable);
    };
    Object.assign(guard,{key,signal,directory});
    const {promise:finished,resolve}=Promise.withResolvers();
    this.operations.set(controller,{key,finished});
    try {return await read(guard);}
    finally {this.operations.delete(controller);resolve();}
  }

  noticeStatus(project,noticeId,noticeVersion,previousNotices) {
    const key=projectTeamKey(project);
    const empty={total:0,rows:[]};
    if(!this.watch || !key || this.store.isProjectRemoved(project) || this.committedRemovals().includes(key) ||
        !positive(noticeVersion) || !validId(noticeId) || !Array.isArray(previousNotices) ||
        previousNotices.length>255 || !previousNotices.every(validId)) return empty;
    const policy=this.watch.scopedPolicy(key);
    if(!policy.enabled || policy.version!==noticeVersion) return empty;
    const batches=new Set([...previousNotices,noticeId]);
    let count=0,high=0;
    const candidates=this.database.prepare(`SELECT id,version,priority FROM ${table}
      WHERE projectKey=? AND directory=? AND state='pending'`).all(key,policy.directory);
    for(const row of candidates) {
      const item=this.noticeEvents.get(row.id);
      if(!item || item.key!==key || item.version!==row.version ||
          item.policyVersion!==noticeVersion || !batches.has(item.batch)) continue;
      count++;
      if(row.priority==='high') high++;
    }
    const current=this.watch.status(key);
    if(!count || !current.enabled || current.version!==noticeVersion) return empty;
    return {total:count,rows:[],policy:current,notice:{count,high}};
  }

  list({project='',offset=0,limit=20,state='',priority='',rule='',noticeId,noticeVersion,previousNotices=[]}={},{fromUI=false}={}) {
    // A renderer refresh queued before pause can arrive after SQLite shutdown.
    if(fromUI && this.closed) return {total:0,rows:[]};
    if(typeof project!=='string' || project && !path.isAbsolute(project)) throw new Error('请选择项目。');
    if(noticeId!==undefined || noticeVersion!==undefined)
      return this.noticeStatus(project,noticeId,noticeVersion,previousNotices);
    const start=Number.isSafeInteger(offset) && offset>=0?offset:0;
    const size=positive(limit)?Math.min(100,limit):20;
    let where=`WHERE projectKey NOT IN (SELECT value FROM json_each(?))${project?' AND projectKey=?':''}`;
    const removed=new Set([...this.store.removedProjects,...this.committedRemovals()]);
    const params=[JSON.stringify([...removed])];
    if(project) params.push(projectTeamKey(project));
    if(this.watch) {
      if(state && !['pending','confirmed','dismissed'].includes(state) || priority && !['high','normal'].includes(priority) ||
          rule && !rules.includes(rule)) throw new Error('无效的事件筛选条件。');
      for(const [field,value] of Object.entries({state,priority,rule})) if(value) {
        where+=' AND '+field+'=?';
        params.push(value);
      }
    }
    // Scope both counts and pagination before returning any text. Do not stat
    // an arbitrary path supplied by the renderer or reuse a previous lookup.
    const candidates=this.database.prepare(`SELECT DISTINCT projectKey,project FROM ${table} ${where}`).all(...params);
    const locations=new Map();
    for(const row of candidates) {
      const identity=eventDirectory(row.project,row.projectKey);
      if(identity) locations.set(row.projectKey,identity);
    }
    where+=' AND (projectKey,directory) IN (SELECT key,value FROM json_each(?))';
    params.push(JSON.stringify(Object.fromEntries(locations)));
    const {total}=this.database.prepare(`SELECT COUNT(*) AS total FROM ${table} ${where}`).get(...params);
    const rows=this.database.prepare(`SELECT * FROM ${table} ${where}
      ORDER BY (state='pending') DESC,${this.watch?"(priority='high') DESC,":''}createdAt DESC,id LIMIT ? OFFSET ?`).all(...params,size,start);
    const grants=new Map();
    const result={total,rows:rows.map(row=>{
      const entry=publicEntry(row,!!this.watch);
      if(entry.state==='pending' && (entry.publicPull || fromUI && this.watch)) {
        if(!grants.has(row.projectKey)) grants.set(row.projectKey,this.watch?.scopedPolicy(row.projectKey));
        const grant=grants.get(row.projectKey);
        // A page can span projects. The version follows each individual
        // card, even when a newer policy has already reached the toolbar.
        if(fromUI && grant) entry.policyVersion=grant.version;
        if(entry.publicPull) {
          if(!grant?.enabled || !grant.publicPull || grant.account!==row.account || grant.directory!==row.directory ||
              !grant.filters.rules.includes(row.rule)) entry.analysisBlocked=true;
        } else if(grant.publicPull) entry.analysisBlocked=true;
      }
      return entry;
    })};
    if(this.watch && project && !removed.has(projectTeamKey(project))) result.policy=this.watch.status(projectTeamKey(project));
    return result;
  }

  existingTask(row) {
    for(const thread of projectThreads(this.store,row.projectKey)) {
      const run=thread.runs.find(item=>item.source?.kind==='inbox' && item.source.eventId===row.id);
      if(run) return {threadId:thread.id,runId:run.id};
    }
    return null;
  }

  attach(id,task) {
    this.database.prepare(`UPDATE ${table} SET state='confirmed',taskThreadId=?,taskRunId=?,version=version+1
      WHERE id=? AND taskThreadId IS NULL`).run(task.threadId,task.runId,id);
    return {threadId:task.threadId,runId:task.runId};
  }

  persist({source,events,complete,invalid,account='',directory=''},result,filters) {
    const {projectKey,project,repository,commit,prNumber,threadId,runId}=source;
    const incoming=new Map();
    const priorIssue=this.database.prepare(`SELECT id FROM ${table} WHERE projectKey=? AND repository=? AND rule='issue' AND remoteId=? AND directory=?`);
    const priorStatus=source.publicPull && this.database.prepare(`SELECT id FROM ${table}
      WHERE projectKey=? AND repository=? AND rule='failed-check' AND prNumber=? AND commitId=? AND directory=?
        AND threadId=? AND remoteId IN (?,?) ORDER BY remoteId=? DESC LIMIT 1`);
    const owner=this.database.prepare(`SELECT directory FROM ${table} WHERE id=?`);
    for(const entry of events) {
      // An Issue belongs to the repository, not to a particular PR. Keep its
      // decision when a newer verified push becomes the source of a refresh.
      const previous=entry.rule==='issue'?priorIssue.get(projectKey,repository,entry.remoteId,directory):
        entry.legacyStatus && priorStatus.get(projectKey,repository,prNumber,commit,directory,threadId,
          entry.remoteId,entry.legacyStatus.remoteId,entry.remoteId);
      const prior=owner.get(entry.id)?.directory;
      const id=previous?.id || (prior && prior!==directory?scopedId(entry.id,directory):entry.id);
      incoming.set(id,entry);
    }
    const pending=this.database.prepare(`SELECT id,rule,commitId,repository,prNumber FROM ${table}
      WHERE projectKey=? AND threadId=? AND runId=? AND directory=? AND state='pending'`).all(projectKey,threadId,runId,directory);
    const expire=this.database.prepare(`UPDATE ${table} SET state='dismissed',archived=1,version=version+1 WHERE id=? AND state='pending'`);
    for(const row of pending) {
      if(invalid || row.commitId!==commit || row.repository!==repository || row.prNumber!==prNumber ||
          complete.has(row.rule) && !incoming.has(row.id)) expire.run(row.id);
    }
    let {count}=this.database.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE projectKey=? AND directory=? AND state='pending'`).get(projectKey,directory);
    const insert=this.database.prepare(`INSERT INTO ${table}
      (id,projectKey,project,repository,kind,rule,revision,title,excerpt,commitId,prNumber,threadId,runId,createdAt,
       remoteId,priority,account,directory) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const previous=this.database.prepare(`SELECT * FROM ${table} WHERE id=?`);
    const update=this.database.prepare(`UPDATE ${table} SET title=?,excerpt=?,revision=?,priority=?,remoteId=?,account=?,
      directory=?,commitId=?,prNumber=?,threadId=?,runId=?,version=version+1,state='pending',archived=0
      WHERE id=? AND (state='pending' OR (state='dismissed' AND archived=1))`);
    const notice=filters && this.database.prepare(`INSERT OR IGNORE INTO event_notices_v1 (eventId,revision) VALUES (?,?)`);
    for(const [id,entry] of incoming) {
      const {kind,rule,revision,title,excerpt,createdAt,remoteId}=entry;
      const priority=classify(entry,filters);
      if(!priority) continue;
      const old=previous.get(id);
      if(old) {
        const reactivate=old.state==='dismissed' && old.archived===1;
        if(old.state!=='pending' && !reactivate || old.directory && old.directory!==directory) continue;
        if(reactivate && count>=maxPending) {result.partial=true;continue;}
        // Manual reads bypass keyword filters. Do not demote an unchanged
        // public event and invalidate the existing reminder just because
        // the automatic urgency keywords weren't applied to this read.
        const samePriority=old.priority===priority || !filters && source.publicPull &&
          old.priority==='high' && priority==='normal' && old.threadId===threadId && old.runId===runId;
        if(!reactivate && old.revision===revision && old.commitId===commit && old.prNumber===prNumber && samePriority &&
            (!account || old.account===account) && (!directory || old.directory===directory)) continue;
        update.run(title,excerpt,revision,priority,remoteId,account || old.account,directory || old.directory,
          commit,prNumber,threadId,runId,id);
        if(reactivate) {count++;result.added++;}
        if(old.revision===revision || entry.legacyStatus && entry.legacyStatus.remoteId===old.remoteId &&
            entry.legacyStatus.revision===old.revision) continue;
      } else {
        if(count>=maxPending) {result.partial=true;continue;}
        insert.run(id,projectKey,project,repository,kind,rule,revision,title,excerpt,commit,prNumber,
          threadId,runId,createdAt,remoteId,priority,account,directory);
        result.added++;
        count++;
      }
      if(notice && filters.notify!=='off' && (priority==='high' || filters.notify==='all') &&
          notice.run(id,revision).changes) {
        result.notified.push({id,version:(old?.version || 0)+1});
        result.count++;
        if(priority==='high') result.high++;
      }
    }
  }

  observe(thread,run) {
    if(!thread?.project || !thread.id || !run?.id || this.store.isProjectRemoved(thread.project)) return 0;
    const current=this.store.threads.get(thread.id);
    const latest=current?.runs.find(item=>item.id===run.id);
    if(!latest || projectTeamKey(current.project)!==projectTeamKey(thread.project) ||
        latest.gitDelivery?.commit!==run.gitDelivery?.commit) return 0;
    const key=projectTeamKey(thread.project),directory=eventDirectory(thread.project,key);
    if(!directory || !this.sameOrigin(key,thread.id,run.id,directory)) return 0;
    const source=sourceFor(current,latest,{allowLegacy:true});
    if(!source) {
      this.database.prepare(`UPDATE ${table} SET state='dismissed',archived=1,version=version+1
        WHERE projectKey=? AND threadId=? AND runId=? AND directory=? AND state='pending'`)
        .run(key,thread.id,run.id,directory);
      return 0;
    }
    if(source.legacy) return 0;
    const complete=new Set(source.checks.length<100 && latest.gitDelivery.pr?.checksComplete!==false?['failed-check']:[]);
    return this.saveSnapshots([{source,events:failedChecks(source),complete,directory}]).added;
  }

  sameOrigin(key,thread,run,directory) {
    return !this.database.prepare(`SELECT 1 FROM ${table} WHERE projectKey=? AND threadId=? AND runId=?
      AND directory<>'' AND directory<>? LIMIT 1`).get(key,thread,run,directory);
  }

  currentSource(row) {
    if(row.threadId?.startsWith(sourceId)) {
      const current=publicSource(this.watch?.policy(row.projectKey));
      if(current.threadId!==row.threadId || current.runId!==row.runId || current.repository!==row.repository ||
          current.prNumber!==row.prNumber || current.commit!==(row.commitId || row.commit) ||
          current.account!==row.account || current.directory!==row.directory ||
          this.store.isProjectRemoved(current.project)) throw new Error(unavailable);
      return current;
    }
    const thread=this.store.threads.get(row.threadId);
    const run=thread?.runs.find(item=>item.id===row.runId);
    const source=sourceFor(thread,run,{allowLegacy:true});
    if(source?.legacy && repositoryPattern.test(row.repository)) source.repository=row.repository;
    if(!source || source.projectKey!==row.projectKey || source.repository!==row.repository ||
        source.commit!==(row.commitId || row.commit) || source.prNumber!==row.prNumber ||
        this.store.isProjectRemoved(source.project)) throw new Error(unavailable);
    return source;
  }

  sources(projectKey,directory) {
    const latest=new Map();
    for(const thread of projectThreads(this.store,projectKey)) {
      for(const run of thread.runs) {
        let source=sourceFor(thread,run,{allowLegacy:true});
        if(!source || !source.receipt.remote || !source.pushedAt) continue;
        if(directory && !this.sameOrigin(projectKey,thread.id,run.id,directory)) continue;
        if(this.store.threads.cold?.has(thread.id)) source=this.currentSource(source);
        const key=(source.repository || source.receipt.remote)+'#'+source.prNumber;
        const prior=latest.get(key);
        if(!prior || prior.pushedAt<source.pushedAt ||
            prior.pushedAt===source.pushedAt && prior.checkedAt<source.checkedAt) latest.set(key,source);
      }
    }
    return [...latest.values()].sort((left,right)=>right.pushedAt-left.pushedAt || right.checkedAt-left.checkedAt);
  }

  async contextFor(source,guard) {
    guard();
    const {project,receipt}=source;
    this.currentSource(source);
    if(source.publicPull) {
      if(!this.watch || source.directory!==guard.directory) throw new Error(unavailable);
      return {root:source.project,repository:source.repository};
    }
    const context=await this.engine.gitDelivery.ghContext({project,receipt,remote:receipt.remote});
    guard();
    if(!repositoryPattern.test(context?.repository) || source.repository && context.repository.toLowerCase()!==source.repository ||
        !path.isAbsolute(context.root) || !within(realpathSync(context.root),project)) throw policyError('scope');
    return context;
  }

  async resolvedSources(key,guard) {
    const sources=this.sources(key,guard.directory);
    // Pre-upgrade pushes stored the selected remote's GitHub flag but omitted
    // its owner/repository. Resolve the original branch locally, then require
    // the remote ref to match the exact pushed commit before importing Issues.
    for(const source of sources) if(source.legacy) {
      try {
        const context=await this.contextFor(source,guard);
        source.repository=context.repository.toLowerCase();
      } catch {throw policyError('scope');}
    }
    return sources;
  }

  nextRefresh(key) {
    const now=this.now();
    const times=(this.requests.get('refresh:'+key) || []).filter(time=>now-time<60000);
    const available=times.length<5?now:Math.min(...times)+60000;
    return this.refreshing.has(key) || this.refreshing.size>=2?Math.max(available,now+15000):available;
  }

  reserve(key,confirm=false) {
    if(this.refreshing.has(key)) throw new Error('项目正在核对事件或工作台正在关闭。');
    const bucket=(confirm?'confirm:':'refresh:')+key,now=this.now();
    const times=(this.requests.get(bucket) || []).filter(time=>now-time<60000);
    if(this.refreshing.size>=2 || times.length>=(confirm?20:5)) throw new Error('请求过于频繁，请稍后再试。');
    this.requests.set(bucket,[...times,now]);
    this.refreshing.add(key);
  }

  async bindAccount(source,guard) {
    this.reserve(guard.key);
    try {
      const context=await this.contextFor(source,guard);
      return (await readApi(this.engine.gitDelivery,context.root,'user',guard)).account;
    } catch(error) {throw policyError(issueFor(error));}
    finally {this.refreshing.delete(guard.key);}
  }

  async snapshots(sources,guard,{row,policy,pages}) {
    const delivery=this.engine.gitDelivery,seen=new Set(),snapshots=[];
    const selected=row?[row.rule]:policy?.filters.rules || rules;
    const account=policy?.account || row?.account;
    let viewer,readUser,recheck;
    const verifyAccount=async read=>{
      const next=await read('user');
      if(account && account!==next.account || viewer && viewer.account!==next.account) throw policyError('account');
      return next;
    };
    for(const source of sources) {
      const {repository,receipt,prNumber,commit}=source;
      // Enabling anonymous polling must not expand a manual gh read.
      const extended=this.watch && (!this.publicOnly || source.publicPull);
      const context=await this.contextFor(source,guard);
      const base='repos/'+repository.slice('github.com/'.length);
      const read=(endpoint,single=false)=>source.publicPull?this.public.read(source.publicPull,endpoint,guard,single):
        readApi(delivery,context.root,endpoint,guard,single);
      if(source.publicPull) viewer={account:source.account,login:null};
      if(extended && !viewer) {
        viewer=await verifyAccount(read);
        readUser=read;
      }
      const events=[],complete=new Set();
      const snapshot={source,events,complete,directory:guard.directory,account:viewer?.account || ''};
      snapshots.push(snapshot);
      const collect=async (rule,endpoint)=>{
        if(!selected.includes(rule)) return;
        viewer ??= await verifyAccount(read);
        const key=hash([repository,prNumber,commit,rule]);
        const saved=policy?.pages?.[key];
        let number=1,full=true;
        const found=new Map(),listed=new Map();
        for(let index=0;index<(extended?pagesPerRead:1);index++) {
          const page=await read(endpoint+(number===1?'':'&page='+number));
          const rows=source.publicPull?page.value:page;
          for(const entry of rows) {
            const id=String(entry.id),revision=hash(entry),prior=listed.get(id);
            if(prior) {
              if(prior.revision!==revision) throw new Error('分页读取期间事件已变化。');
              // A moved page boundary can hide an item on either transport.
              // A short, single gh page can contain duplicate observations.
              if(source.publicPull || prior.page!==number || rows.length===pageSize) full=false;
            }
            listed.set(id,{revision,page:number});
          }
          for(const item of externalEvents(source,rows,viewer,rule)) {
            const prior=found.get(item.id);
            if(prior && prior.revision!==item.revision) throw new Error('分页读取期间事件已变化。');
            found.set(item.id,item);
          }
          if(rows.length<pageSize) {
            if(!source.publicPull || !page.more) {
              if(full) complete.add(rule);
              break;
            }
            full=false;
          }
          if(rows.length>pageSize) break;
          number=index===0 && Number.isSafeInteger(saved) && saved>2?saved:number+1;
          if(number>index+2) full=false;
          if(index===pagesPerRead-1) pages[key]=number;
        }
        if(!complete.has(rule)) {
          snapshot.partial=true;
          // A pending event outside the bounded page window can still be
          // confirmed by rechecking that single item and its parent URL.
          if(row && extended && !found.has(row.id) &&
              ![...found.keys()].some(id=>scopedId(id,guard.directory)===row.id) && externalId(row.remoteId)) {
            const match=rule==='issue' && /^Issue #([1-9]\d*) /.exec(row.title);
            const path=rule==='issue' && match?'/issues/'+match[1]:rule==='review-comment'?'/pulls/comments/'+row.remoteId:
              '/issues/comments/'+row.remoteId;
            const detail=await read(base+path,true);
            const target=source.publicPull?detail.value:detail;
            const parent=rule==='issue'?target.repository_url:rule==='review-comment'?target.pull_request_url:target.issue_url;
            if(!parent || String(target.id)!==row.remoteId) throw new Error(unavailable);
            for(const entry of externalEvents(source,[target],viewer,rule)) found.set(entry.id,entry);
          }
        }
        events.push(...found.values());
      };
      if(prNumber) {
        guard();
        const current=source.publicPull?await this.public.state(source,guard,selected.includes('failed-check')):
          await delivery.findPR(context,receipt,{signal:guard.signal,eventNumber:prNumber});
        guard();
        if(!samePR(current,source)) {
          snapshot.invalid=!!current && current.number===prNumber &&
            current.url?.toLowerCase()==='https://'+repository+'/pull/'+prNumber &&
            (['CLOSED','MERGED'].includes(current.state) || !!current.headRefOid && current.headRefOid!==commit);
          snapshot.partial=!snapshot.invalid;
          continue;
        }
        // GitDelivery.findPR resolves the exact PR including its head SHA.
        // Older unversioned summaries have no separate remote head to bind.
        if((row || source.publicPull) && current.headRefOid) recheck={source,snapshot,root:context.root};
        if(selected.includes('failed-check')) {
          if(!Array.isArray(current.checks)) throw new Error(unavailable);
          events.push(...failedChecks(source,current.checks));
          if(current.checksComplete!==false && current.checks.length<100) complete.add('failed-check');
          else snapshot.partial=true;
        }
        await collect('pr-comment',base+'/issues/'+prNumber+'/comments?per_page='+pageSize);
        await collect('review-comment',base+'/pulls/'+prNumber+'/comments?per_page='+pageSize);
      } else {
        const head=await read(base+'/git/ref/heads/'+receipt.branch);
        if(head!==commit) {
          snapshot.invalid=/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(head);
          snapshot.partial=!snapshot.invalid;
          continue;
        }
        if(row) recheck={source,snapshot,root:context.root};
      }
      if(!seen.has(repository)) {
        await collect('issue',base+'/issues?state=open&per_page='+pageSize);
        seen.add(repository);
      }
    }
    if(readUser) await verifyAccount(readUser);
    if(recheck && (recheck.source.publicPull || recheck.snapshot.events.length)) {
      // Paged comments and the final account lookup can both outlive the
      // checked commit. An empty public list can also dismiss earlier events.
      const {source,snapshot,root}=recheck;
      const context=await this.contextFor(source,guard);
      if(projectTeamKey(context.root)!==projectTeamKey(root)) throw policyError('scope');
      if(viewer && !readUser && !source.publicPull) await verifyAccount(endpoint=>readApi(delivery,root,endpoint,guard));
      if(source.prNumber) {
        guard();
        const latest=source.publicPull?await this.public.state(source,guard,row?.rule==='failed-check'):
          await delivery.findPR(context,source.receipt,{signal:guard.signal,eventNumber:source.prNumber});
        guard();
        if(!samePR(latest,source,true)) snapshot.events=[];
        else if(row?.rule==='failed-check') snapshot.events=failedChecks(source,latest.checks || []);
      } else {
        const base='repos/'+source.repository.slice('github.com/'.length);
        if(await readApi(delivery,root,base+'/git/ref/heads/'+source.branch,guard)!==source.commit) snapshot.events=[];
      }
    }
    return snapshots;
  }

  ensureSource(source) {
    const current=this.currentSource(source);
    if(source.publicPull && source.version!==current.version) throw new Error(unavailable);
    if(current.receipt!==source.receipt || current.checkedAt!==source.checkedAt || current.remote!==source.remote ||
        current.branch!==source.branch || current.baseBranch!==source.baseBranch ||
        current.pushedAt!==source.pushedAt) throw new Error(unavailable);
  }

  assertDisplayedPolicy(selected,version,fromUI) {
    if((fromUI && this.watch || version!==undefined) &&
        (!Number.isSafeInteger(version) || version<0 || selected?.version!==version))
      throw new Error('同步设置已变化，请刷新列表后重新核对同步来源。');
  }

  async readVerified(guard,{policy,row,version,fromUI}={}) {
    const {key}=guard;
    const scheduled=!!policy;
    if(this.publicOnly && policy && (!policy.enabled || policy.transport!=='anonymous' || !policy.publicPull))
      throw policyError('restricted');
    const selected=policy || this.watch?.policy(key);
    // Check the renderer's displayed version against the very policy used
    // below, before reserving a slot or looking up a gh account. Version 0
    // explicitly selects original manual delivery sync on a fresh project.
    this.assertDisplayedPolicy(selected,version,fromUI);
    if((fromUI || selected?.publicPull) && selected?.directory && selected.directory!==guard.directory)
      throw policyError('scope');
    if(!scheduled && !row && selected?.publicPull && !selected.enabled)
      throw new Error('公开 PR 同步已暂停，请重新预览并确认后再同步。');
    // No request will be made during the anonymous cooldown. Leave all
    // local refresh slots available when the server permits reads again.
    const reset=selected?.publicPull && this.public?.retryAt();
    if(reset) throw Object.assign(policyError('rate'),{reset});
    this.reserve(key,!!row);
    try {
      if(selected?.issue==='invalid') throw policyError('invalid');
      if(this.publicOnly && selected?.issue==='unverified') throw policyError('unverified');
      if(selected?.publicPull) {
        if(row && !row.threadId.startsWith(sourceId))
          throw new Error('当前仅允许匿名核对公开 PR，请先切换为工作台推送记录再确认账号事件。');
        if(row && !selected.filters.rules.includes(row.rule))
          throw new Error('该事件类型已不在公开读取授权范围内，请重新核对同步设置。');
        if(!row) policy=selected;
      }
      if(this.watch) {
        const scope=guard;
        guard=Object.assign(()=>{
          scope();
          const current=this.watch.policy(key);
          if(current.version!==selected.version || !!current.publicPull!==!!selected.publicPull ||
              this.publicOnly && current.transport!==selected.transport ||
              current.enabled!==selected.enabled || current.account!==selected.account ||
              scheduled && current.nextAt!==selected.nextAt) throw new Error(unavailable);
        },scope);
        guard();
      }
      if(policy && guard.directory!==policy.directory) throw policyError('scope');
      const sources=row?[this.currentSource(row)]:policy?.publicPull?[publicSource(policy)]:await this.resolvedSources(key,guard);
      if(!sources.length) {
        if(policy) throw policyError('scope');
        throw new Error('当前项目没有可核对的 GitHub 推送记录。');
      }
      if(policy && sources.some(item=>!policy.repositories.includes(item.repository))) {
        throw policyError('scope');
      }
      if(row?.directory && row.directory!==guard.directory) throw new Error(unavailable);
      const from=policy && Number.isSafeInteger(policy.cursor) && policy.cursor<sources.length?policy.cursor:0;
      const batch=sources.slice(from,from+maxSources);
      const cursor=from+batch.length<sources.length?from+batch.length:0;
      const pages={};
      for(const source of sources) for(const rule of ['pr-comment','review-comment','issue']) {
        const id=hash([source.repository,source.prNumber,source.commit,rule]);
        const next=policy?.pages?.[id];
        if(Number.isSafeInteger(next) && next>2 && !batch.includes(source)) pages[id]=next;
      }
      let snapshots;
      try {
        // Once a PR has been bound, check its known local ref before even
        // the first GET. inspect() rechecks it after the remote response.
        if(selected?.publicPull) await this.public.verifyHead(selected.project,selected.publicPull,guard);
        snapshots=await this.snapshots(batch,guard,{row,policy,pages});
      } catch(error) {
        if(!scheduled && selected?.publicPull && error?.code==='scope') {
          this.watch.invalidate(key,selected);
          throw policyError('scope');
        }
        if(policy || this.watch && error?.code==='account') throw Object.assign(policyError(issueFor(error)),
          Number.isSafeInteger(error?.reset)?{reset:error.reset}:{});
        throw new Error('读取 GitHub 事件失败，请核对仓库、提交和账号。');
      }
      guard();
      for(const {source} of snapshots) this.ensureSource(source);
      return {snapshots,pages,cursor,partial:sources.length>maxSources || snapshots.some(item=>item.partial)};
    } finally {this.refreshing.delete(key);}
  }

  refresh({project,version}={},{fromUI=false}={}) {
    return this.operation(project,async guard=>{
      const {snapshots,partial}=await this.readVerified(guard,{version,fromUI});
      guard();
      const saved=this.saveSnapshots(snapshots);
      const extended=this.watch && (!this.publicOnly || snapshots.some(item=>item.source.publicPull));
      return {added:saved.added,...(extended?{partial:partial || saved.partial}:{})};
    });
  }

  poll(policy) {
    return this.operation(policy.project,async guard=>{
      const {snapshots,partial,pages,cursor}=await this.readVerified(guard,{policy});
      guard();
      const saved=this.saveSnapshots(snapshots,policy.filters);
      const notice=saved.count?{id:randomUUID(),project:policy.project,count:saved.count,high:saved.high}:undefined;
      for(const {id,version} of saved.notified) {
        this.noticeEvents.delete(id);
        this.noticeEvents.set(id,{key:guard.key,policyVersion:policy.version,batch:notice.id,version});
        if(this.noticeEvents.size>4096) this.noticeEvents.delete(this.noticeEvents.keys().next().value);
      }
      return {notice,partial:partial || saved.partial,pages,cursor};
    });
  }

  saveSnapshots(snapshots,filters) {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const result={added:0,count:0,high:0,partial:false,notified:[]};
      for(const snapshot of snapshots) {
        this.ensureSource(snapshot.source);
        this.persist(snapshot,result,filters);
      }
      this.database.exec('COMMIT');
      return result;
    } catch(error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
  }

  decide(request={},{fromUI=false}={}) {
    return this.operation(request.project,guard=>this.decideVerified(request,guard,fromUI));
  }

  async decideVerified({id,version,action,policyVersion},guard,fromUI) {
    const {key}=guard;
    if(!['confirm','dismiss'].includes(action) || !validId(id) || !positive(version)) throw new Error('无效的事件处理请求。');
    const row=this.database.prepare(`SELECT * FROM ${table} WHERE projectKey=? AND id=? AND state='pending'
      AND version=?`).get(key,id,version);
    if(!row || row.directory!==guard.directory) throw new Error(stale);
    let source;
    const confirmCurrent=()=>{
      guard();
      // A reset need not change a delivery event's own version. Recheck
      // after the remote read and again after preparing the local thread.
      if(fromUI || policyVersion!==undefined)
        this.assertDisplayedPolicy(this.watch?.policy(key),policyVersion,fromUI);
      this.ensureSource(source);
    };
    if(action==='confirm') {
      const {snapshots:[snapshot]}=await this.readVerified(guard,{row,version:policyVersion,fromUI});
      source=snapshot.source;
      const matches=snapshot.events.filter(entry=>entry.id===id || scopedId(entry.id,guard.directory)===id ||
        row.rule==='failed-check' && entry.legacyStatus && entry.remoteId===row.remoteId ||
        row.rule==='issue' && entry.rule==='issue' && entry.remoteId===row.remoteId);
      if(!matches.length || matches.some(entry=>entry.revision!==row.revision))
        throw new Error('远端事件已更改、删除或失效，请刷新收件箱后重新核对。');
      confirmCurrent();
    }
    const state=action==='confirm'?'confirmed':'dismissed';
    const claimed=this.database.prepare(`UPDATE ${table} SET state=?,version=version+1
      WHERE id=? AND projectKey=? AND state='pending' AND version=?`).run(state,id,key,version);
    if(!claimed.changes) throw new Error(stale);
    if(action==='dismiss') return null;
    let task=this.existingTask(row);
    if(!task) {
      try {
        const validate=()=>{
          confirmCurrent();
          if(!this.database.prepare(`SELECT 1 FROM ${table}
            WHERE id=? AND projectKey=? AND version=? AND state='confirmed' AND taskThreadId IS NULL`).get(id,key,version+1))
            throw new Error(stale);
        };
        task=await this.engine.dispatchInbox(publicEntry(row),validate);
        if(!validId(task?.threadId) || !validId(task?.runId)) throw new Error('缺少只读任务回执。');
      } catch(error) {
        task=this.existingTask(row);
        if(!task) {
          this.database.prepare(`UPDATE ${table} SET state='pending',version=version+1
            WHERE id=? AND version=? AND state='confirmed' AND taskThreadId IS NULL`).run(id,version+1);
          throw error;
        }
      }
    }
    return this.attach(id,task);
  }
}

module.exports={EventInbox};
