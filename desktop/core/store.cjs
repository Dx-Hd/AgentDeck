'use strict';

const { DatabaseSync } = require('node:sqlite');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {recoverCompactions} = require('./session-context.cjs');
const {projectTeamKey,projectRolesFor,isRequiredTestId} = require('./project-team.cjs');

const projectTeamsKey='projectTeamsV1';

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

// The sidebar can detect also the import and recovery paths that write to
// this Map directly. SQLite changes to settings or indexes do not affect it.
class ThreadRecords extends Map {
  constructor(rows) {
    super();
    this.revision=0;
    for(const {id,body} of rows) super.set(id,JSON.parse(body));
  }
  set(id,thread) {super.set(id,thread);this.revision++;return this;}
  delete(id) {
    const removed=super.delete(id);
    if(removed) this.revision++;
    return removed;
  }
  clear() {
    if(this.size) this.revision++;
    super.clear();
  }
}

class Store {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, body TEXT NOT NULL);');
    installHistoryRevisions(this.db);
    this.putThread = this.db.prepare('INSERT INTO threads(id,body) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body');
    this.getThread = this.db.prepare('SELECT body FROM threads WHERE id=?');
    this.putSetting = this.db.prepare('INSERT INTO settings(key,body) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body');
    this.settings = new Map(this.db.prepare('SELECT key,body FROM settings').all().map(row => [row.key, JSON.parse(row.body)]));
    this.threads = new ThreadRecords(this.db.prepare('SELECT id,body FROM threads').iterate());
    const savedRoles = this.settings.get('roles');
    this.roles = loadRoles(savedRoles);
    if (savedRoles && JSON.stringify(savedRoles) !== JSON.stringify(this.roles)) this.set('roles', this.roles);
    for (const thread of this.threads.values()) {
      let changed = recoverCompactions(thread);
      for (const run of thread.runs) {
        if (clearRemovedCommitBackups(run)) changed = true;
        if (!['running', 'queued'].includes(run.state)) continue;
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
        changed = true;
      }
      if (changed) this.save(thread);
    }
  }
  readArchivedThread(id) {
    const row=this.getThread.get(id);
    return row ? JSON.parse(row.body) : null;
  }

  set(key, value) {
    this.putSetting.run(key, JSON.stringify(value));
    this.settings.set(key, value);
  }
  setMany(entries) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const [key,value] of entries) this.putSetting.run(key,JSON.stringify(value));
      this.db.exec('COMMIT');
    } catch(error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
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
    if (this.isProjectRemoved(project)) throw new Error('该项目已从工作台删除，请重新选择项目文件夹。');
  }
  save(thread) {
    this.putThread.run(thread.id, JSON.stringify(thread));
    this.threads.set(thread.id, thread);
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
    if(team.autoReviewTest && saved.autoReviewTiming==='before-review') team.autoReviewTiming=saved.autoReviewTiming;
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
  saveProjectTeam(project,input) {
    if (!projectKey(project)) throw new Error('请选择本机项目文件夹。');
    let key;
    try {
      const root=fs.realpathSync(project);
      if(fs.statSync(root).isDirectory()) key=projectKey(root);
    } catch { /* Report a consistent error for missing and inaccessible folders. */ }
    if (!key) throw new Error('项目文件夹不存在或无法打开。');
    const records={...this.settings.get(projectTeamsKey)};
    if (input===null) {
      delete records[key];
      this.set(projectTeamsKey,records);
      return null;
    }
    if (!plainRecord(input) || !Array.isArray(input.roleIds) || Object.keys(input).some(key=>!['roleIds','profiles','requiredTest','autoReviewTest','autoReviewTiming','reviewFallback','continueOriginalReview','antigravityQuotaFallback'].includes(key))) {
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
    if(input.autoReviewTiming) team.autoReviewTiming=input.autoReviewTiming;
    if(input.continueOriginalReview!==undefined && typeof input.continueOriginalReview!=='boolean')
      throw new Error('请选择是否自动继续原审查。');
    if(input.continueOriginalReview) team.continueOriginalReview=true;
    if (input.reviewFallback!=null) team.reviewFallback=this.checkedReviewFallback(input.reviewFallback);
    if (input.antigravityQuotaFallback!=null) team.antigravityQuotaFallback=this.checkedAntigravityQuotaFallback(input.antigravityQuotaFallback);
    this.set(projectTeamsKey,{...records,[key]:team});
    return structuredClone(team);
  }
  rolesForRun(overrides,project) {
    return rolesForRun(this.projectRoles(project),overrides,id=>this.hasProvider(id));
  }
  setRoleEnabled(id, enabled) {
    const role = this.findRole(id);
    if (typeof enabled !== 'boolean') throw new Error('请选择启用或停用状态。');
    if (id === 'manager' && !enabled) throw new Error('调度入口必须保持启用。');
    if (role.enabled === enabled) return {...role};
    return this.persistRole({...role, enabled});
  }
  close() { this.db.close(); }
}

module.exports = { Store, defaults, rolesForRun, modelSettings, builtinProvider };

