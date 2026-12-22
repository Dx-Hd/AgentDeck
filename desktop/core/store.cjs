'use strict';

const { DatabaseSync } = require('node:sqlite');
const { randomBytes,createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {recoverCompactions} = require('./session-context.cjs');
const {ProjectExperience} = require('./project-experience.cjs');
const {StreamJournal,ThreadHeaders}=require('./thread-storage.cjs');
const {projectTeamKey,projectRolesFor,isRequiredTestId} = require('./project-team.cjs');
const {directoryIdentity}=require('./project-directory.cjs');

const projectTeamsKey='projectTeamsV1';
const modelDirectoriesKey='projectModelDirectoriesV1';
const modelScopeVersion=(key,directory,team)=>createHash('sha256')
  .update(JSON.stringify([key,directory,team?.profiles,team?.modelGroups])).digest('hex');
const reviewModels='目录已变化或旧记录缺少目录凭据，请在项目团队重新核对模型组、跨工具和付费授权。';
const automationKey='automations.v1';
const retiredKey='automationRetiredHistory.v1';
// Only these settings can change the identity, project or capabilities of a
// dispatched step. UI preferences and connection observations are independent.
const dispatchKeys=new Set(['roles',projectTeamsKey,modelDirectoriesKey,'removedProjectsV1','tools','cliAdaptersV1',
  'plugins.v1','workflowsV1','extensionPacks.v1']);
const guardedKey=key=>dispatchKeys.has(key) || key===automationKey || key===retiredKey;

// Compare all required settings in one SQLite snapshot. A missing row is
// different from a stored JSON null. Preserve legacy UTF-16 text comparisons.
function settingsGuard(db,keys,utf8) {
  const placeholders=keys.map(()=>'(?,?)').join(',');
  const value=utf8?'CAST(s.body AS BLOB)':'s.body COLLATE BINARY';
  const difference=db.prepare(`WITH expected(name,stamp) AS (VALUES ${placeholders})
    SELECT 1 FROM expected LEFT JOIN settings s ON s.key=expected.name
    WHERE CASE WHEN expected.stamp IS NULL THEN s.key IS NOT NULL
      ELSE typeof(s.body)!='text' OR ${value} IS NOT expected.stamp END LIMIT 1`);
  return bodies=>!difference.get(...keys.flatMap(key=>[key,bodies.get(key) ?? null]));
}

function plainRecord(value) {
  if (!value || typeof value!=='object') return false;
  const prototype=Object.getPrototypeOf(value);
  return prototype===Object.prototype || prototype===null;
}

function projectKey(project) {
  if (typeof project!=='string' || !path.isAbsolute(project) || project.includes('\0')) return '';
  if (process.platform==='win32' && path.parse(project).root.length===1) return '';
  return projectTeamKey(path.resolve(project));
}

const defaults = [
  { id: 'manager', name: '项目经理', provider: 'codex', access: 'read',
    prompt: '理解用户要达到的结果，直接回答简单问题，拆分需要多个职位的任务，核对交付物并汇总。' },
  { id: 'designer', name: '交互设计师', provider: 'antigravity', access: 'read',
    prompt: '从用户实际遇到的场景出发，交付具体的交互说明或可以原样使用的中文文案，注明适用条件。' },
  { id: 'developer', name: '开发工程师', provider: 'codex', access: 'write',
    prompt: '按用户要求与上游交付物在选定的项目内实施，保留其他改动。验证相关行为并报告改动文件和实际结果。' },
  { id: 'reviewer', name: '审查员', provider: 'codex', access: 'read',
    prompt: '独立核对原始要求、上游产物和实际文件。需要验证时运行只读检查。区分已经验证、失败和仍待验证的事项。' },
].map(role => ({ ...role, model: '', effort: '', enabled: true }));

function loadRoles(saved) {
  const roles = (saved ?? defaults).map(role => ({
    ...role, model: role.model ?? '', effort: role.effort ?? '',
    enabled: role.id === 'manager' || role.enabled !== false,
  }));
  if (!roles.some(role => role.id === 'manager')) {
    const manager = {...defaults[0]};
    let index = 1;
    while (roles.some(role => role.name === manager.name)) manager.name = '项目经理-' + index++;
    roles.unshift(manager);
  }
  return roles;
}

const builtinProvider=id=>id==='codex'||id==='antigravity';

function modelSettings(previous, input, hasProvider=builtinProvider) {
  const provider = input.provider === undefined ? previous.provider : input.provider;
  if (!hasProvider(provider)) throw new Error('请选择已注册的执行工具。');
  const sameProvider = provider === previous.provider;
  const model = input.model === undefined ? (sameProvider ? previous.model || '' : '') : input.model;
  if (typeof model !== 'string' || model.length > 120 || /[\x00-\x1f]/.test(model)) throw new Error('模型名称无效。');
  const sameModel = sameProvider && model.trim() === (previous.model || '');
  const effort = input.effort === undefined ? (sameModel ? previous.effort || '' : '') : input.effort;
  if (typeof effort !== 'string' || (effort && !/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(effort))) throw new Error('思考强度无效。');
  return { provider, model: model.trim(), effort };
}

function rolesForRun(roles, overrides = {}, hasProvider=builtinProvider) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new Error('本轮模型设置无效。');
  for (const [id, choice] of Object.entries(overrides)) {
    const role = roles.find(role => role.id === id);
    if (!role || !choice || typeof choice !== 'object' || Array.isArray(choice)) {
      throw new Error('本轮模型设置包含无效职位。');
    }
    if (role.enabled === false && role.id !== 'manager') throw new Error('「'+role.name+'」已停用。请清除该职位的本轮设置，或到职位管理重新启用。');
  }
  return roles.filter(role => role.id === 'manager' || role.enabled !== false).map(role => ({
    ...role, enabled: true,
    ...modelSettings(role, Object.hasOwn(overrides, role.id) ? overrides[role.id] : {},hasProvider),
  }));
}

function checkedRole(input, prior, roles, hasProvider) {
  const name = String(input.name ?? prior.name ?? '').trim();
  if (!/^[\p{L}\p{N}_-]{1,20}$/u.test(name)) throw new Error('职位名可用 1 至 20 个汉字、字母、数字、下划线或短横线。');
  const duplicate = roles.find(role => role.id !== prior.id && role.name === name);
  if (duplicate) throw new Error(duplicate.enabled === false ? '「'+name+'」已被停用职位使用。可以重新启用它，或换一个名称。' : '职位名「'+name+'」已被使用。');
  const access = input.access === undefined ? prior.access : input.access;
  if (!['read','write'].includes(access)) throw new Error('请选择工作权限。');
  const prompt = String(input.prompt ?? prior.prompt ?? '').trim();
  if (!prompt || prompt.length > 6000) throw new Error('请填写 1 至 6000 字的职责。');
  return { ...prior, name, prompt, ...modelSettings(prior,input,hasProvider), access };
}

function installHistoryRevisions(db) {
  // Triggers also observe an older portable release writing to this profile.
  // A fresh token distinguishes two writes in one millisecond and deletion
  // followed by reusing a thread ID. The search worker only reads these tokens.
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='history_search_revisions'").get()) return;
  const mark = `INSERT INTO history_search_revisions(id,revision) VALUES(NEW.id,lower(hex(randomblob(16))))
    ON CONFLICT(id) DO UPDATE SET revision=excluded.revision;`;
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS history_search_revisions (id TEXT PRIMARY KEY, revision TEXT NOT NULL);
      INSERT OR IGNORE INTO history_search_revisions(id,revision) SELECT id,lower(hex(randomblob(16))) FROM threads;
      CREATE TRIGGER IF NOT EXISTS history_search_insert AFTER INSERT ON threads BEGIN ${mark} END;
      CREATE TRIGGER IF NOT EXISTS history_search_update AFTER UPDATE ON threads BEGIN
        DELETE FROM history_search_revisions WHERE id=OLD.id AND OLD.id<>NEW.id;
        ${mark} END;
      CREATE TRIGGER IF NOT EXISTS history_search_delete AFTER DELETE ON threads BEGIN
        DELETE FROM history_search_revisions WHERE id=OLD.id; END;
      COMMIT;`);
  } catch(error) {
    if(db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function clearRemovedCommitBackups(run) {
  if (process.platform!=='win32') return false;
  let changed=false;
  for (const step of run.steps) {
    for (const attempt of [step,...(step.attemptHistory || [])]) {
      for (const receipt of attempt.unverifiedFileChanges || []) {
        const recoveryPath=receipt?.recoveryPath;
        if (receipt?.committed!==true || receipt.recoveryPending!==true || typeof recoveryPath!=='string' ||
            !/^[a-z]:\\/i.test(recoveryPath) ||
            !/^\.agentdeck-acp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(path.basename(recoveryPath))) continue;
        try { fs.lstatSync(recoveryPath); }
        catch(error) {
          if (!['ENOENT','ENOTDIR'].includes(error.code)) continue;
          delete receipt.recoveryPath;
          delete receipt.recoveryPending;
          changed=true;
        }
      }
    }
  }
  return changed;
}

// The last streamed round and an ordinary persisted round share the same
// interruption rules. No project or filesystem checks belong in this step.
function interruptRun(run) {
  if (!['running', 'queued'].includes(run.state)) return false;
  delete run.waitingForProject;
  run.state = 'interrupted';
  run.error = '上次运行中断。可核对已完成的步骤后继续。';
  for (const step of run.steps) {
    if (step.summarySessionRecovery?.state === 'running') {
      const state = ['completed','failed','cancelled'].includes(step.state) ? step.state : 'interrupted';
      Object.assign(step.summarySessionRecovery,{state,finishedAt:step.finishedAt || Date.now()});
      if (state === 'failed' && step.error) step.summarySessionRecovery.recoveryError = step.error;
    }
    if (['connecting','running'].includes(step.originalReviewContinuation?.state)) {
      Object.assign(step.originalReviewContinuation,{state:'interrupted',finishedAt:Date.now()});
    }
    if (step.state === 'running') {
      step.state = 'interrupted';
      step.error = '应用关闭前该步骤尚未取得完成回执。';
    }
  }
  // A queued step is the entry point if the app stopped between two steps.
  if (!run.steps.some(s => ['failed','interrupted'].includes(s.state))) {
    const reserved=run.recovery?.events?.findLast(event=>event.status==='reserved' && !event.startedAt);
    const next=run.steps.find(s=>s.id===reserved?.stepId && s.attempt===reserved.attempt && s.state==='queued') || run.steps.find(s=>s.state==='queued');
    if (next) { next.state = 'interrupted'; next.error = run.error; }
    else if (run.steps.every(s => s.state === 'completed')) {
      run.state = 'completed'; run.error = '';
    }
  }
  return true;
}

// The sidebar can detect also the import and recovery paths that write to
// this Map directly. SQLite changes to settings or indexes do not affect it.
class ThreadRecords extends Map {
  constructor(headers,journal) {
    super();
    this.revision=0;
    this.cold=new Map();
    this.read=id=>{
      const thread=journal.load(id);
      const header=this.cold.get(id);
      if(header && (!thread || thread.id!==id || projectTeamKey(header.project)!==projectTeamKey(thread.project) ||
          journal.versions.get(thread)?.revision!==journal.known.get(id)))
        throw new Error('这条历史记录的项目或版本已变化，请重开工作台后核对。');
      return thread;
    };
    for(const row of headers.rows()) {
      journal.known.set(row.id,row.revision);
      const summary=headers.validated(row);
      if(summary) {
        this.cold.set(row.id,summary);
        super.set(row.id,undefined);
      } else {
        const thread=row.body==null?this.read(row.id):journal.observe(JSON.parse(row.body),row.revision);
        const projected=headers.schedule(thread,row.revision);
        if(headers.initial && projected) {
          // First migration can release a completed body immediately, without
          // waiting for the next restart or rewriting any conversation.
          this.cold.set(row.id,projected);
          super.set(row.id,undefined);
        } else super.set(row.id,thread);
      }
    }
  }
  get(id) {
    if(!this.cold.has(id)) return super.get(id);
    const thread=this.read(id);
    if(!thread || thread.id!==id) throw new Error('历史对话已变更，请刷新工作台。');
    this.cold.delete(id);
    super.set(id,thread);
    return thread;
  }
  *loaded() {for(const [id,thread] of super.entries()) if(!this.cold.has(id)) yield thread;}
  *detachedValues() {
    for(const id of this.keys()) yield this.cold.has(id)?this.read(id):super.get(id);
  }
  *values() {for(const id of this.keys()) yield this.get(id);}
  *entries() {for(const id of this.keys()) yield [id,this.get(id)];}
  [Symbol.iterator]() {return this.entries();}
  forEach(callback,owner) {for(const [id,thread] of this) callback.call(owner,thread,id,this);}
  set(id,thread) {this.cold.delete(id);super.set(id,thread);this.revision++;return this;}
  delete(id) {
    this.cold.delete(id);
    const removed=super.delete(id);
    if(removed) this.revision++;
    return removed;
  }
  clear() {
    if(this.size) this.revision++;
    this.cold.clear();
    super.clear();
  }
}

class Store {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    try {this.#initialize();}
    catch(error) {
      try {if(this.db.isTransaction) this.db.exec('ROLLBACK');}
      finally {this.db.close();}
      throw error;
    }
  }
  #initialize() {
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, body TEXT NOT NULL);');
    installHistoryRevisions(this.db);
    this.journal=new StreamJournal(this.db,interruptRun);
    // Group the DDL on first migration. A deferred savepoint avoids taking
    // a write lock on an existing, up-to-date profile during a normal reopen.
    this.db.exec('SAVEPOINT workspace_schema');
    this.headers=new ThreadHeaders(this.db);
    this.relayLock=new (require('./relay-lock.cjs').RelayLock)(this.db);
    this.goalClock=new (require('./goal-clock.cjs').GoalClock)(this.db);
    this.projectExperience=new ProjectExperience(this);
    this.db.exec('RELEASE workspace_schema');
    this.putThread = this.db.prepare('INSERT INTO threads(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body');
    this.putSetting = this.db.prepare('INSERT INTO settings(key,body) VALUES(?,CAST(? AS TEXT)) ON CONFLICT(key) DO UPDATE SET body=excluded.body');
    // Keep the exact original bytes, including legacy JSON whitespace and
    // ordering. Read the value and token from the same SQLite snapshot.
    const utf8=this.db.prepare('PRAGMA encoding').get().encoding==='UTF-8';
    this.settingStamp=body=>utf8?Buffer.from(body,'utf8'):body;
    this.dispatchUnchanged=settingsGuard(this.db,[...dispatchKeys],utf8);
    this.automationUnchanged=settingsGuard(this.db,[...dispatchKeys,retiredKey,automationKey],utf8);
    this.guardedBodies=new Map();
    this.settings = new Map(this.db.prepare('SELECT key,body FROM settings').all().map(row => {
      if(guardedKey(row.key)) this.guardedBodies.set(row.key,this.settingStamp(row.body));
      return [row.key, JSON.parse(row.body)];
    }));
    this.threads = new ThreadRecords(this.headers,this.journal);
    this.conflicts=new Map();
    const savedRoles = this.settings.get('roles');
    this.roles = loadRoles(savedRoles);
    if (savedRoles && JSON.stringify(savedRoles) !== JSON.stringify(this.roles)) this.set('roles', this.roles);
    this.goalClock.restore(this.threads.loaded());
    for (const thread of this.threads.loaded()) {
      let changed = recoverCompactions(thread);
      for (const run of thread.runs) {
        if(run.relayPause?.state==='stopping') this.relayLock.unsettled.set(run.id,thread.project);
        if (clearRemovedCommitBackups(run)) changed = true;
        if (interruptRun(run)) changed = true;
      }
      if (changed) this.save(thread);
    }
  }
  readArchivedThread(id) {
    return this.threads.read(id);
  }

  automationChanged() {
    this.automationConflict??=Object.assign(new Error('另一工作台的自动化规则、权限或任务已变化。本窗口已停止调度，请关闭重复的工作台并重新打开。'),
      {code:'STALE_AUTOMATIONS'});
    return this.automationConflict;
  }
  assertDispatchSettingsCurrent() {
    if(!this.dispatchUnchanged(this.guardedBodies)) throw new Error('另一工作台的项目、职位或执行权限已变化，请重新打开工作台核对。');
  }
  assertAutomationsCurrent() {
    if(this.automationConflict || !this.automationUnchanged(this.guardedBodies))
      throw this.automationChanged();
  }
  assertAutomationStart(project) {
    // Two processes can both recover the exact same pending reservation.
    // Only the first may add a run. Check the durable thread set while the
    // journal holds the same writer transaction that inserts this thread.
    this.assertAutomationsCurrent();
    try {this.assertThreadSetCurrent();}
    catch(error) {
      if(error.code==='STALE_THREAD') throw this.automationChanged();
      throw error;
    }
    this.assertProjectAvailable(project);
  }
  set(key, value) {
    if(guardedKey(key)) return this.setMany([[key,value]]);
    this.putSetting.run(key, JSON.stringify(value));
    this.settings.set(key, value);
  }
  setMany(entries) {
    const guarded=new Map();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      // A batch can remove a project and pause its rules together. Compare
      // the original settings once, before writing any member of the batch.
      if(entries.some(([key])=>key===automationKey || key===retiredKey)) this.assertAutomationsCurrent();
      else if(entries.some(([key])=>dispatchKeys.has(key))) this.assertDispatchSettingsCurrent();
      for (const [key,value] of entries) {
        const body=JSON.stringify(value);
        // Reuse the encoded bytes for the write. Existing readers still see
        // the original TEXT column, including on UTF-16 databases.
        const data=guardedKey(key)?this.settingStamp(body):body;
        if(guardedKey(key)) guarded.set(key,data);
        this.putSetting.run(key,data);
      }
      this.db.exec('COMMIT');
    } catch(error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    for(const [key,body] of guarded) this.guardedBodies.set(key,body);
    for (const [key,value] of entries) this.settings.set(key,value);
  }
  get removedProjects() { return this.settings.get('removedProjectsV1') || []; }
  get pinnedProjects() {
    const saved=this.settings.get('pinnedProjectsV1');
    if (!Array.isArray(saved)) return [];
    const removed=new Set(this.removedProjects);
    const seen=new Set();
    const result=[];
    for (const item of saved) {
      const key=projectTeamKey(item);
      if (!key || removed.has(key) || seen.has(key)) continue;
      seen.add(key);
      result.push(key);
    }
    return result;
  }
  get selectedProjects() {
    const saved=this.settings.get('selectedProjectsV1');
    if (Array.isArray(saved)) return saved;
    // Older profiles only saved the current project.
    const current=this.settings.get('project');
    return projectKey(current) && !this.isProjectRemoved(current) ? [current] : [];
  }
  isProjectRemoved(project) { return this.removedProjects.includes(projectKey(project)); }
  assertProjectAvailable(project) {
    this.relayLock.assert(project);
    if (this.isProjectRemoved(project)) throw new Error('该项目已从工作台删除，请重新选择项目文件夹。');
  }
  assertThreadCurrent(thread) {
    if(this.conflicts.has(thread.id)) throw this.conflicts.get(thread.id);
    this.journal.assertCurrent(thread);
  }
  assertThreadSetCurrent() {
    if(this.conflicts.size) throw this.conflicts.values().next().value;
    this.journal.assertSet(this.threads);
  }
  assertRelayStart(project,source) {
    // The second window may have continued or returned this transfer between
    // preview and insertion. Hold the same write transaction for both checks
    // and the new conversation. Later saves use the normal revision token.
    this.assertThreadSetCurrent();
    this.assertProjectAvailable(project);
    const active=this.db.prepare("SELECT root,json_extract(body,'$.task.threadId') AS originThread,"+
      "json_extract(body,'$.task.runId') AS originRun FROM task_relay WHERE id=? AND phase='active'").get(source.transferId);
    if(!active || projectTeamKey(active.root)!==projectTeamKey(project) || active.originThread!==source.originThread ||
        active.originRun!==source.originRun) throw new Error('交接状态已变化，请核对当前工作台的接管记录。');
  }
  save(thread,streams,checkpoint) {
    if(this.conflicts.has(thread.id)) throw this.conflicts.get(thread.id);
    try {
      if(!(streams || checkpoint) || !this.journal.append(thread,streams,checkpoint)) {
        const source=thread.runs?.at(-1)?.source;
        let check;
        if(source && thread.runs.at(-1).state==='queued' && !this.threads.has(thread.id)) {
          if(source.kind==='relay') check=()=>this.assertRelayStart(thread.project,source);
          if(source.kind==='automation') check=()=>this.assertAutomationStart(thread.project);
        }
        const revision=this.journal.full(thread,this.putThread,check);
        this.headers.schedule(thread,revision);
      }
      this.threads.set(thread.id, thread);
      const latest=thread.runs?.at(-1);
      if(latest?.goal) this.goalClock.track(latest);
    } catch(error) {
      if(error.code==='STALE_THREAD') {
        this.conflicts.set(thread.id,error);
        this.headers.queue.delete(thread.id);
        this.journal.large.delete(thread.id);
        const current=this.journal.load(thread.id);
        if(current) this.threads.set(thread.id,current);
        else this.threads.delete(thread.id);
      }
      throw error;
    }
  }
  deleteThread(id) {
    if(this.conflicts.has(id)) throw this.conflicts.get(id);
    if(!this.threads.has(id)) return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result=this.db.prepare('DELETE FROM threads WHERE id=?').run(id);
      this.db.exec('COMMIT');
      this.headers.queue.delete(id);
      this.journal.large.delete(id);
      this.journal.known.delete(id);
      this.threads.delete(id);
      this.conflicts.delete(id);
      return result.changes>0;
    } catch(error) {
      if(this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }
  assertProviderAccess(provider,access) {
    const adapter=this.settings.get('cliAdaptersV1')?.find(def=>def.id===provider);
    if(adapter && !adapter.access.includes(access)) throw new Error('该 CLI 未声明此职位要求的文件权限。');
  }
  persistRole(role) {
    this.assertProviderAccess(role.provider,role.access);
    const roles = this.roles.slice();
    const index = roles.findIndex(current => current.id === role.id);
    if (index < 0) roles.push(role);
    else roles[index] = role;
    this.set('roles', roles);
    this.roles = roles;
    return {...role};
  }
  createRole(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请填写职位配置。');
    if (input.enabled !== undefined && typeof input.enabled !== 'boolean') throw new Error('请选择启用或停用状态。');
    let id;
    do { id = 'role_' + randomBytes(16).toString('base64url'); } while (this.roles.some(role => role.id === id));
    const prior = {id, provider:'codex', model:'', effort:'', access:'read', enabled:input.enabled ?? true};
    return this.persistRole(checkedRole(input, prior, this.roles,id=>this.hasProvider(id)));
  }
  findRole(id) {
    const role = this.roles.find(item => item.id === id);
    if (!role) throw new Error('找不到这个职位。');
    return role;
  }
  updateRole(input) {
    const prior = this.findRole(input?.id);
    if (prior.id === 'manager' && input.enabled === false) throw new Error('调度入口必须保持启用。');
    return this.persistRole(checkedRole(input, prior, this.roles,id=>this.hasProvider(id)));
  }
  hasProvider(id) {
    return builtinProvider(id) || Boolean(this.settings.get('cliAdaptersV1')?.some(def=>def.id===id));
  }
  checkedTeamProfile(role,choice) {
    if (!plainRecord(choice) || Object.keys(choice).some(key=>!['provider','model','effort'].includes(key))) {
      throw new Error('项目职位设置只接受执行工具、模型和思考强度。');
    }
    const profile=modelSettings(role,choice,id=>this.hasProvider(id));
    this.assertProviderAccess(profile.provider,role.access);
    return profile;
  }
  checkedModelGroup(group,{loading=false,previous}={}) {
    if(!plainRecord(group) || Object.keys(group).some(key=>!['enabled','allowCrossProvider','allowPaid','maxRetries','candidates',
      'strategy','autoFailover','independentReview','codexReservePercent'].includes(key)))
      throw new Error('职位模型组设置无效。');
    const {enabled,allowCrossProvider,allowPaid,maxRetries,candidates}=group;
    if(typeof enabled!=='boolean' || typeof allowCrossProvider!=='boolean' || typeof allowPaid!=='boolean')
      throw new Error('请明确设置模型组开关、跨来源和付费授权。');
    if(![1,2,3].includes(maxRetries)) throw new Error('模型组重试次数须为 1 至 3 次。');
    if(!Array.isArray(candidates) || candidates.length>4 || enabled && !candidates.length)
      throw new Error('模型组最多配置 4 个候选，启用时至少需要 1 个。');
    const choices=[];
    for(const choice of candidates) {
      if(!plainRecord(choice) || Object.keys(choice).some(key=>!['provider','model','effort'].includes(key)))
        throw new Error('模型组候选只接受执行工具、模型和思考强度。');
      const profile=modelSettings({},choice,id=>typeof id==='string' && /^[a-z][a-z0-9-]{1,39}$/.test(id));
      if(!profile.model) throw new Error('请为模型组候选指定明确的模型。');
      if(!loading && !this.hasProvider(profile.provider)) {
        const retained=!enabled && Array.isArray(previous?.candidates) && previous.candidates.some(candidate=>
          candidate?.provider===profile.provider && candidate.model===profile.model && (candidate.effort ?? '')===profile.effort);
        if(!retained) throw new Error('请为模型组候选选择已注册的执行工具。');
      }
      if(!choices.some(item=>item.provider===profile.provider && item.model===profile.model)) choices.push(profile);
    }
    return {enabled,allowCrossProvider,allowPaid,maxRetries,candidates:choices,...require('./model-strategy.cjs').strategyOptions(group)};
  }
  checkedReviewFallback(choice) {
    const profile=this.checkedTeamProfile({access:'read'},choice);
    if (!profile.model) throw new Error('请选择明确的备用审查模型。');
    return profile;
  }
  checkedAntigravityQuotaFallback(choice) {
    if (!plainRecord(choice) || Object.keys(choice).some(key=>!['provider','model','effort','codexReservePercent'].includes(key))) {
      throw new Error('Antigravity 额度不足接续配置只接受 Codex 模型、思考强度和最低剩余额度保留百分比。');
    }
    if (choice.provider!=='codex') throw new Error('Antigravity 额度不足自动接续仅支持选择 Codex。');
    const profile=modelSettings({provider:'codex',model:'',effort:''},choice,id=>this.hasProvider(id));
    this.assertProviderAccess(profile.provider,'read');
    const reserve=choice.codexReservePercent;
    if (reserve!==undefined && reserve!==null) {
      if (typeof reserve!=='number' || !Number.isFinite(reserve) || reserve<0 || reserve>100) {
        throw new Error('请输入 0 至 100 之间的 Codex 最低剩余额度保留百分比。');
      }
      return {...profile,codexReservePercent:reserve};
    }
    return profile;
  }
  readProjectTeam(saved) {
    if (!plainRecord(saved) || !Array.isArray(saved.roleIds)) return null;
    const members=new Set(['manager',...saved.roleIds]);
    const profiles=[];
    const choices=plainRecord(saved.profiles)?saved.profiles:{};
    for(const role of this.roles) {
      if (!Object.hasOwn(choices,role.id)) continue;
      try { profiles.push([role.id,this.checkedTeamProfile(role,choices[role.id])]); }
      catch { /* A removed provider or changed role returns to the current global profile. */ }
    }
    const team={roleIds:this.roles.filter(role=>members.has(role.id)).map(role=>role.id),profiles:Object.fromEntries(profiles),
      ...(isRequiredTestId(saved.requiredTest)?{requiredTest:saved.requiredTest}:{}),
      ...(isRequiredTestId(saved.autoReviewTest)?{autoReviewTest:saved.autoReviewTest}:{})};
    if(plainRecord(saved.modelGroups)) {
      const groups=[];
      for(const roleId of team.roleIds) {
        if(!Object.hasOwn(saved.modelGroups,roleId)) continue;
        try { groups.push([roleId,this.checkedModelGroup(saved.modelGroups[roleId],{loading:true})]); }
        catch { continue; }
      }
      if(groups.length) team.modelGroups=Object.fromEntries(groups);
    }
    if(team.autoReviewTest && saved.autoReviewTiming==='before-review') team.autoReviewTiming=saved.autoReviewTiming;
    if(saved.smartQA===true) team.smartQA=true;
    if(saved.continueOriginalReview===true) team.continueOriginalReview=true;
    if (saved.reviewFallback) {
      try {team.reviewFallback=this.checkedReviewFallback(saved.reviewFallback);}
      catch { /* A removed provider or one without read access cannot serve as a fallback. */ }
    }
    if (saved.antigravityQuotaFallback) {
      try {team.antigravityQuotaFallback=this.checkedAntigravityQuotaFallback(saved.antigravityQuotaFallback);}
      catch { /* An invalid quota fallback setting stays disabled. */ }
    }
    return team;
  }
  projectTeamSnapshot(project) {
    const key=projectKey(project),records=this.settings.get(projectTeamsKey);
    return key && plainRecord(records) && Object.hasOwn(records,key)?records[key]:null;
  }
  projectTeam(project) {
    return this.readProjectTeam(this.projectTeamSnapshot(project));
  }
  projectModelScope(project,directory=directoryIdentity(project)) {
    const key=projectKey(project),saved=this.projectTeamSnapshot(project);
    const version=modelScopeVersion(key,directory,saved);
    const grants=this.settings.get(modelDirectoriesKey);
    const recorded=plainRecord(grants) && Object.hasOwn(grants,key)?grants[key]:undefined;
    return {version,needsReview:!!saved?.modelGroups && recorded!==version};
  }
  assertProjectModelScope(project) {
    const groups=this.projectTeamSnapshot(project)?.modelGroups;
    if(groups && Object.values(groups).some(group=>group?.enabled===true) &&
       this.projectModelScope(project).needsReview) throw new Error(reviewModels);
  }
  projectTeams() {
    const records=this.settings.get(projectTeamsKey);
    if (!plainRecord(records)) return {};
    return Object.fromEntries(Object.entries(records).flatMap(([key,value])=>{
      const team=this.readProjectTeam(value);
      return team?[[key,team]]:[];
    }));
  }
  projectTeamDraft(project,source) {
    const key=projectKey(project),records=this.settings.get(projectTeamsKey);
    // Source IDs are existing Store keys. Looking one up never opens its directory.
    const saved=key && typeof source==='string' && source!==key && plainRecord(records) &&
      Object.hasOwn(records,source)?records[source]:null;
    if (!plainRecord(saved) || !Array.isArray(saved.roleIds)) throw new Error('找不到可沿用的其他项目团队。');

    const members=new Set(['manager',...saved.roleIds]);
    const roles=this.roles.filter(role=>members.has(role.id) && role.enabled!==false);
    const roleIds=roles.map(role=>role.id);
    const names=new Map(this.roles.map(role=>[role.id,role.name]));
    const skipped=[...members].filter(id=>!roleIds.includes(id))
      .map(id=>'职位「'+(names.get(id) || id)+'」已停用或不存在');
    const choices=plainRecord(saved.profiles)?saved.profiles:{};
    const profiles=[];
    for(const role of roles) {
      if(!Object.hasOwn(choices,role.id)) continue;
      try { profiles.push([role.id,this.checkedTeamProfile(role,choices[role.id])]); }
      catch { skipped.push('「'+role.name+'」的项目模型设置已失效'); }
    }
    let reviewFallback=null;
    if (saved.reviewFallback!=null) {
      try { reviewFallback=this.checkedReviewFallback(saved.reviewFallback); }
      catch { skipped.push('备用审查模型设置已失效'); }
    }
    let antigravityQuotaFallback=null;
    if (saved.antigravityQuotaFallback!=null) {
      try { antigravityQuotaFallback=this.checkedAntigravityQuotaFallback(saved.antigravityQuotaFallback); }
      catch { skipped.push('Antigravity 额度不足 Codex 接续设置已失效'); }
    }
    return {roleIds,profiles:Object.fromEntries(profiles),reviewFallback,
      ...(antigravityQuotaFallback?{antigravityQuotaFallback}:{}),skipped};
  }
  projectRoles(project) {
    return projectRolesFor(this.roles,this.projectTeam(project));
  }
  saveProjectTeam(project,input,review) {
    if (!projectKey(project)) throw new Error('请选择本机项目文件夹。');
    let key,root;
    try {
      root=fs.realpathSync.native(project);
      if(fs.statSync(root).isDirectory()) key=projectKey(root);
    } catch { /* Report a consistent error for missing and inaccessible folders. */ }
    if (!key) throw new Error('项目文件夹不存在或无法打开。');
    const records={...this.settings.get(projectTeamsKey)};
    // Keep projectTeamsV1 readable by earlier workbenches. The second
    // settings row is compared and committed in the same SQLite transaction.
    const bindings={...this.settings.get(modelDirectoriesKey)};
    if (input===null) {
      delete records[key];
      delete bindings[key];
      this.setMany([[projectTeamsKey,records],[modelDirectoriesKey,bindings]]);
      return null;
    }
    if (!plainRecord(input) || !Array.isArray(input.roleIds) || Object.keys(input).some(key=>!['roleIds','profiles','modelGroups','smartQA','requiredTest','autoReviewTest','autoReviewTiming','reviewFallback','continueOriginalReview','antigravityQuotaFallback'].includes(key))) {
      throw new Error('请选择参与这个项目的职位。');
    }
    const known=new Map(this.roles.map(role=>[role.id,role]));
    const members=new Set(['manager',...input.roleIds]);
    for(const id of members) if(!known.has(id)) throw new Error('项目团队包含不存在的职位。');
    const choices=input.profiles===undefined?{}:input.profiles;
    if (!plainRecord(choices)) throw new Error('项目团队的模型设置无效。');
    const profiles=Object.fromEntries(Object.entries(choices).map(([id,choice])=>{
      const role=known.get(id);
      if (!role) throw new Error('项目模型设置包含不存在的职位。');
      return [id,this.checkedTeamProfile(role,choice)];
    }));
    const requiredTest=input.requiredTest ?? '',autoReviewTest=input.autoReviewTest ?? '';
    if(requiredTest!=='' && !isRequiredTestId(requiredTest)) throw new Error('请选择本项目清单中的必跑测试。');
    if(autoReviewTest!=='' && !isRequiredTestId(autoReviewTest)) throw new Error('请选择本项目清单中的自动补测脚本。');
    if(input.autoReviewTiming!==undefined && (input.autoReviewTiming!=='before-review' || !autoReviewTest))
      throw new Error('请选择本项目的测试脚本和执行时机。');
    const team={roleIds:this.roles.filter(role=>members.has(role.id)).map(role=>role.id),profiles,
      ...(requiredTest?{requiredTest}:{}),...(autoReviewTest?{autoReviewTest}:{})};
    if(input.modelGroups!==undefined) {
      if(!plainRecord(input.modelGroups)) throw new Error('项目模型组设置无效。');
      const groups=Object.entries(input.modelGroups).map(([roleId,group])=>{
        if(!members.has(roleId)) throw new Error('模型组须属于当前项目团队的职位。');
        return [roleId,this.checkedModelGroup(group,{previous:records[key]?.modelGroups?.[roleId]})];
      });
      if(groups.length) team.modelGroups=Object.fromEntries(groups);
    }
    if(input.autoReviewTiming) team.autoReviewTiming=input.autoReviewTiming;
    if(input.smartQA!==undefined && typeof input.smartQA!=='boolean') throw new Error('请选择是否开启智能验收。');
    if(input.smartQA) {
      if(!members.has('reviewer') || known.get('reviewer')?.enabled===false) throw new Error('智能验收需要启用项目中的审查员。');
      this.assertProviderAccess('codex','read');
      team.smartQA=true;
    }
    if(input.continueOriginalReview!==undefined && typeof input.continueOriginalReview!=='boolean')
      throw new Error('请选择是否自动继续原审查。');
    if(input.continueOriginalReview) team.continueOriginalReview=true;
    if (input.reviewFallback!=null) team.reviewFallback=this.checkedReviewFallback(input.reviewFallback);
    if (input.antigravityQuotaFallback!=null) team.antigravityQuotaFallback=this.checkedAntigravityQuotaFallback(input.antigravityQuotaFallback);
    if(team.modelGroups || review) {
      const directory=directoryIdentity(root);
      const scope=this.projectModelScope(root,directory);
      if(review && review.version!==scope.version) throw new Error('目录或模型组已变化，请重新打开项目团队核对。');
      if(team.modelGroups && scope.needsReview && review?.confirmed!==true) throw new Error(reviewModels);
      if(team.modelGroups) bindings[key]=modelScopeVersion(key,directory,team);
    }
    if(!team.modelGroups) delete bindings[key];
    this.setMany([[projectTeamsKey,{...records,[key]:team}],[modelDirectoriesKey,bindings]]);
    return structuredClone(team);
  }
  rolesForRun(overrides,project) {
    this.assertProjectModelScope(project);
    return rolesForRun(this.projectRoles(project),overrides,id=>this.hasProvider(id));
  }
  setRoleEnabled(id, enabled) {
    const role = this.findRole(id);
    if (typeof enabled !== 'boolean') throw new Error('请选择启用或停用状态。');
    if (id === 'manager' && !enabled) throw new Error('调度入口必须保持启用。');
    if (role.enabled === enabled) return {...role};
    return this.persistRole({...role, enabled});
  }
  close() {
    try {
      try {this.projectExperience.expiry.flush(true);}
      finally {this.goalClock.flush();}
    }
    finally {
      try {this.headers.flush(true);}
      finally {this.db.close();}
    }
  }
}

module.exports = { Store, defaults, rolesForRun, modelSettings, builtinProvider };

