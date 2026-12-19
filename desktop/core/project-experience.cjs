'use strict';

const {createHash,randomUUID}=require('node:crypto');
const {realpathSync,statSync}=require('node:fs');
const {basename,isAbsolute,parse}=require('node:path');
const {taskTitle}=require('./final-delivery-view.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {topicKey,sameScope,sameTopic,shortText,overlaps}=require('./experience-policy.cjs');
const {candidatesFor}=require('./experience-candidates.cjs');
const {ExperienceExpiry}=require('./experience-expiry.cjs');
const {table,taskTable,globalTable,threadTable,installLayers,scopeSettings,setScope,localScope,available,safeItem,
  experienceItem,selectGroups,usageFor,promotionFor}=require('./experience-layers.cjs');

const preferences='project_experience_settings_v1';
const stale='经验已更新或不存在，请刷新后重试。';
const invalidSource='经验来源已失效，请选择本项目对应职位参与的已结束轮次。';
const staleSource='经验来源已更新，请重新核对交付记录后确认。';
const duplicate='该范围已有同主题经验，请核对现有版本后修改。';
const replaced='原对话的项目目录已变化，请在当前项目新建任务。';

function validateExpiry(value,now=Date.now()) {
  if(value!==null && (!Number.isSafeInteger(value) || value<=now || value>8640000000000000))
    throw new Error('请选择未来的过期时间。');
}

function relatedFlag(value,fallback) {
  if(value===undefined) return Number(Boolean(fallback));
  if(typeof value!=='boolean') throw new Error('请选择是否按任务相关性引用。');
  return Number(value);
}

function deliverySource(thread,key,threadId,runId) {
  if(thread?.id!==threadId || projectTeamKey(thread.project)!==key || !Array.isArray(thread.runs)) return null;
  const run=thread.runs.find(item=>item?.id===runId);
  if(!run || !['completed','failed'].includes(run.state) || !Array.isArray(run.steps)) return null;
  const participants=new Set();
  for(const step of run.steps) {
    if(typeof step?.roleId!=='string' || !step.roleId) continue;
    if(['queued','skipped','cancelled'].includes(step.state) && !step.startedAt && !step.attemptHistory?.length) continue;
    participants.add(step.roleId);
  }
  const title=taskTitle(thread,run);
  const {deviceReplies,...delivery}=run;
  const revision=createHash('sha256').update(JSON.stringify([key,threadId,thread.createdAt,title,delivery])).digest('hex');
  return {threadId,runId,title,roleIds:[...participants],revision};
}

function sourceLookup(store,key) {
  const threads=new Map();
  return ({threadId,runId})=>{
    if(typeof threadId!=='string' || !threadId || typeof runId!=='string' || !runId) return null;
    if(!threads.has(threadId)) threads.set(threadId,{archive:store.readArchivedThread(threadId),sources:new Map()});
    const {archive,sources}=threads.get(threadId);
    if(!sources.has(runId)) {
      const source=deliverySource(store.threads.get(threadId),key,threadId,runId);
      const saved=source && deliverySource(archive,key,threadId,runId);
      sources.set(runId,saved && saved.revision===source.revision?source:null);
    }
    return sources.get(runId);
  };
}

function sourceAvailable(row,source) {
  return Boolean(source && (!row.roleId || source.roleIds.includes(row.roleId)) &&
    (row.sourceRevision===null || row.sourceRevision===source.revision));
}

function previewRevision(source,identity) {
  return createHash('sha256').update(identity+'\n'+source.revision).digest('hex');
}

function sameDirectory(row,identity) {
  return row.directoryIdentity===null || row.directoryIdentity===identity;
}

class ProjectExperience {
  constructor(store) {
    this.store=store;
    store.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY, projectKey TEXT NOT NULL, roleId TEXT NOT NULL,
      topic TEXT NOT NULL, body TEXT NOT NULL, threadId TEXT NOT NULL, runId TEXT NOT NULL,
      confirmedAt INTEGER NOT NULL, version INTEGER NOT NULL, expiresAt INTEGER, retiredAt INTEGER, sourceRevision TEXT,
      UNIQUE(projectKey,roleId,topic)
    );
    CREATE TABLE IF NOT EXISTS ${preferences} (projectKey TEXT PRIMARY KEY, enabled INTEGER NOT NULL)`);
    if(!store.db.prepare(`PRAGMA table_info(${table})`).all().some(column=>column.name==='sourceRevision'))
      store.db.exec(`ALTER TABLE ${table} ADD COLUMN sourceRevision TEXT`);
    installLayers(store.db);
    this.expiry=new ExperienceExpiry(store.db);
    this.changedDirectory=store.db.prepare(`SELECT 1 FROM (
      SELECT projectKey,directoryIdentity FROM ${threadTable} WHERE threadId=?
      UNION ALL SELECT projectKey,directoryIdentity FROM ${table} WHERE threadId=?
      UNION ALL SELECT projectKey,directoryIdentity FROM ${taskTable} WHERE threadId=?
    ) WHERE projectKey<>? OR directoryIdentity<>? LIMIT 1`);
    this.rememberDirectory=store.db.prepare(`INSERT INTO ${threadTable}(threadId,projectKey,directoryIdentity)
      VALUES(?,?,?) ON CONFLICT(threadId) DO NOTHING`);
    this.hasDirectory=store.db.prepare(`SELECT 1 FROM ${threadTable} WHERE threadId=?`);
    this.extended=true;
  }
  scope(project,managed=false) {
    if(typeof project!=='string' || !isAbsolute(project) || project.includes('\0') ||
        process.platform==='win32' && parse(project).root.length===1) throw new Error('请选择本机项目文件夹。');
    const key=projectTeamKey(project);
    this.store.assertProjectAvailable(project);
    if(managed && !this.store.selectedProjects.some(item=>projectTeamKey(item)===key)) {
      const {threads}=this.store;
      let known=false;
      for(const id of threads.keys()) {
        const item=threads.cold?.get(id) || threads.get(id);
        if(projectTeamKey(item?.project)===key) {known=true;break;}
      }
      if(!known) throw new Error('请先在工作台选择该项目文件夹。');
    }
    let root,identity;
    try {
      root=realpathSync(project);
      const stat=statSync(root,{bigint:true});
      if(!stat.isDirectory()) throw new Error();
      identity=[stat.dev,stat.ino,stat.birthtimeNs].join('/');
    } catch {
      throw new Error('项目文件夹不存在或无法打开。');
    }
    if(managed && projectTeamKey(root)!==key) throw new Error('项目路径已变化，请重新选择项目文件夹。');
    this.store.assertProjectAvailable(root);
    return {root,key:projectTeamKey(root),identity};
  }
  matchesThread({key,identity},id) {
    return typeof id==='string' && !!id && !this.changedDirectory.get(id,id,id,key,identity);
  }
  hasMatchingDirectory(project,threadId) {
    // Reading an older task must not bind it to today's directory.
    if(!this.hasDirectory.get(threadId)) return false;
    const current=this.scope(project);
    return current.key===projectTeamKey(project) && this.matchesThread(current,threadId);
  }
  bindThread(project,threadId) {
    const current=this.scope(project);
    if(projectTeamKey(project)!==current.key || !this.matchesThread(current,threadId)) throw new Error(replaced);
    // Bind one thread when it is actually used. Opening an old archive neither
    // invents a historical identity nor rewrites its conversation bodies.
    if(!this.hasDirectory.get(threadId)) this.rememberDirectory.run(threadId,current.key,current.identity);
    return ()=>{
      const next=this.scope(project);
      if(next.key!==current.key || next.identity!==current.identity || !this.hasDirectory.get(threadId) ||
          !this.matchesThread(next,threadId))
        throw new Error(replaced);
    };
  }
  maskHistory(project,ref,text,provided) {
    const hidden='[已隐藏无法核对的历史回复]';
    if(typeof ref?.id!=='string' || !Number.isSafeInteger(ref.version)) return hidden;
    const global=ref.scope==='global';
    const row=global?this.store.db.prepare(`SELECT * FROM ${globalTable} WHERE id=?`).get(ref.id):this.localById(ref.id);
    // Retirement changes the version, but not the text. For a deleted or
    // overwritten note there is deliberately no second plaintext copy.
    if(!row || !global && (row.projectKey!==projectTeamKey(project) || localScope(row)!==ref.scope) ||
        row.version!==ref.version && !(row.retiredAt && row.version===ref.version+1)) return hidden;
    for(const quote of [row.body,row.topic]) if(quote && !provided?.(quote)) {
      for(const variant of new Set([quote,JSON.stringify(quote).slice(1,-1)]))
        if(!provided?.(variant)) text=text.replaceAll(variant,'[已隐藏历史经验]');
    }
    return text;
  }
  enabledForKey(key) {
    return this.store.db.prepare(`SELECT enabled FROM ${preferences} WHERE projectKey=?`).get(key)?.enabled!==0;
  }
  enabled(project) {
    return this.enabledForKey(this.scope(project).key);
  }
  rows(key,{dispatch=false,threadId}={}) {
    const db=this.store.db;
    const rows=db.prepare(`SELECT * FROM ${table} WHERE projectKey=? ORDER BY confirmedAt DESC,id`).all(key);
    if(this.extended && (!dispatch || threadId)) {
      const condition=dispatch?' AND threadId=?':'';
      const query=db.prepare(`SELECT *, 'task' AS scope FROM ${taskTable} WHERE projectKey=?${condition}`);
      rows.push(...(dispatch?query.all(key,threadId):query.all(key)));
    }
    return rows.map(row=>this.expiry.inspect(row));
  }
  localById(id) {
    if(typeof id!=='string' || !id) return;
    const db=this.store.db;
    return this.expiry.inspect(db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id) ||
      (this.extended && db.prepare(`SELECT *, 'task' AS scope FROM ${taskTable} WHERE id=?`).get(id)));
  }
  sourceChecker(current) {
    const lookups=new Map(),roles=new Map(),directories=new Map();
    if(current) directories.set(current.key,current);
    const check=row=>{
      if(!directories.has(row.projectKey)) {
        const project=this.store.threads.get(row.threadId)?.project;
        try {directories.set(row.projectKey,this.scope(project));}
        catch {directories.set(row.projectKey,null);}
      }
      const directory=directories.get(row.projectKey);
      if(!directory || directory.key!==row.projectKey || !sameDirectory(row,directory.identity) ||
          !this.matchesThread(directory,row.threadId)) return false;
      if(!lookups.has(row.projectKey)) lookups.set(row.projectKey,sourceLookup(this.store,row.projectKey));
      return sourceAvailable(row,lookups.get(row.projectKey)(row));
    };
    return (row,origins)=>{
      if(row.scope!=='global') return check(row);
      if(typeof row.originId==='string' && row.originId.startsWith('manual:')) return true;
      const origin=row.origin || this.localById(row.originId);
      if(!origin?.sourceRevision || !origin.directoryIdentity || origin.version!==row.originVersion ||
          !available(origin,this.expiry) || !safeItem(origin)) return false;
      try {
        if(!check(origin)) return false;
        if(origin.roleId) {
          const project=directories.get(origin.projectKey).root;
          if(!roles.has(origin.projectKey)) roles.set(origin.projectKey,new Set(this.store.projectRoles(project)
            .filter(role=>role.enabled!==false).map(role=>role.id)));
          if(!roles.get(origin.projectKey).has(origin.roleId)) return false;
        }
        if(this.expiry.expired(origin)) return false;
        if(origin.expiresAt!==null) origins?.set(row,origin);
        return true;
      } catch {return false;}
    };
  }
  globals() {
    if(!this.extended) return [];
    // Dispatch can discard irrelevant or superseded topics before opening any
    // original delivery. The origin key stays private to the store.
    return this.store.db.prepare(`SELECT g.*, 'global' AS scope,
        COALESCE(p.projectKey,t.projectKey) AS originKey
      FROM ${globalTable} g LEFT JOIN ${table} p ON p.id=g.originId
      LEFT JOIN ${taskTable} t ON t.id=g.originId ORDER BY g.confirmedAt DESC,g.id`).all()
      .map(row=>this.expiry.inspect(row));
  }
  suggestions({threadId,runId}) {
    return candidatesFor(this.store.threads.get(threadId)?.runs.find(run=>run.id===runId));
  }
  list(project) {
    return this.expiry.collect(()=>this.#list(project));
  }
  #list(project) {
    const current=this.scope(project);
    const check=this.sourceChecker(current);
    const sameOrigin=row=>!!row && sameDirectory(row,current.identity) && this.matchesThread(current,row.threadId);
    const visible=this.globals().filter(row=>row.originKey===current.key?sameOrigin(this.localById(row.originId)):
      available(row,this.expiry) && check(row) && !this.expiry.expired(row));
    return [...this.rows(current.key).filter(sameOrigin),...visible].filter(safeItem).map(experienceItem);
  }
  listGlobal() {
    if(!this.extended) return [];
    return this.expiry.collect(()=>{
      return this.store.db.prepare(`SELECT *, 'global' AS scope FROM ${globalTable}
        WHERE retiredAt IS NULL ORDER BY confirmedAt DESC,id`).all()
        .map(row=>this.expiry.inspect(row))
        .filter(row=>!this.expiry.expired(row) && available(row,this.expiry))
        .map(row=>({...experienceItem(row),manual:typeof row.originId==='string' && row.originId.startsWith('manual:')}));
    });
  }
  activeGlobalForChat(limit=8) {
    const max=Math.max(0,Number.isFinite(limit)?Math.floor(limit):8);
    if(!max) return [];
    return this.listGlobal().filter(item=>safeItem({...item,scope:'global'})).slice(0,max);
  }
  saveManualGlobal(input={}) {
    if(!this.extended) throw new Error('当前工作台版本不支持全局经验。');
    const topic=shortText(input.topic,60,true),body=shortText(input.body,400,true);
    const tKey=topicKey(topic);
    const now=Date.now();
    const db=this.store.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      if(input.id) {
        if(typeof input.id!=='string') throw new Error(stale);
        const existing=db.prepare(`SELECT * FROM ${globalTable} WHERE id=?`).get(input.id);
        if(!existing) throw new Error('该条全局经验不存在或已删除。');
        if(typeof existing.originId!=='string' || !existing.originId.startsWith('manual:'))
          throw new Error('该条经验来自项目提升，请在原项目中修改，或在此删除。');
        const conflict=db.prepare(`SELECT id FROM ${globalTable} WHERE topicKey=? AND id<>?`).get(tKey,input.id);
        if(conflict) throw new Error('全局已有同主题经验，请直接编辑现有条目。');
        db.prepare(`UPDATE ${globalTable} SET topic=?,topicKey=?,body=?,confirmedAt=?,retiredAt=NULL,version=version+1 WHERE id=?`)
          .run(topic,tKey,body,now,input.id);
      } else {
        const id=randomUUID();
        const result=db.prepare(`INSERT INTO ${globalTable}
          (id,originId,originVersion,topic,topicKey,body,confirmedAt,version,expiresAt,retiredAt,relatedOnly)
          VALUES(?,?,1,?,?,?,?,1,NULL,NULL,0) ON CONFLICT DO NOTHING`)
          .run(id,'manual:'+id,topic,tKey,body,now);
        if(!result.changes) throw new Error('全局已有同主题经验，请直接编辑现有条目。');
      }
      db.exec('COMMIT');
    } catch(error) {
      if(db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
    return this.listGlobal();
  }
  removeGlobal(id) {
    if(!this.extended) throw new Error('当前工作台版本不支持全局经验。');
    if(typeof id!=='string' || !id) throw new Error('请选择要删除的全局经验。');
    const result=this.store.db.prepare(`DELETE FROM ${globalTable} WHERE id=?`).run(id);
    if(!result.changes) throw new Error('该条全局经验不存在或已删除。');
    return this.listGlobal();
  }
  info(ref) {
    return this.expiry.collect(()=>this.#info(ref));
  }
  #info(ref) {
    const current=this.scope(ref?.project,true);
    const {root,key,identity}=current;
    const details=this.extended && ref.details===true;
    const check=this.sourceChecker(current);
    const items=[],ownedSources=new Map();
    for(const row of [...this.rows(key),...this.globals()]) {
      const own=row.scope!=='global' || row.originKey===key;
      const local=own && row.scope==='global'?this.localById(row.originId):row;
      const moved=own && (!local || !sameDirectory(local,identity) || !this.matchesThread(current,local.threadId));
      const safe=!moved && safeItem(row);
      const valid=safe && check(row);
      if(!own && (!valid || !available(row,this.expiry))) continue;
      if(own) this.expiry.expired(row);
      const item={...experienceItem(row),sourceAvailable:valid};
      if(!safe) Object.assign(item,{topic:'内容已隐藏',body:moved?'项目文件夹已变化，原经验无法引用。':'旧记录未通过隐私检查，请删除后重新确认。'});
      if(details) {
        item.owned=own;
        item.relatedOnly=!!row.relatedOnly;
        if(row.scope!=='global' && safe) ownedSources.set(row.id,item);
        if(row.scope==='global' && own && safe && ownedSources.has(row.originId))
          ownedSources.get(row.originId).promoted=promotionFor(this.store.db,row);
        if(row.scope!=='global' && (!row.sourceRevision || !row.directoryIdentity)) item.needsConfirmation=true;
        if(row.candidateId && valid) item.candidate=this.suggestions(row).find(entry=>entry.id===row.candidateId)?.label;
      }
      items.push(item);
    }
    const result={enabled:this.enabledForKey(key),
      items,
      roles:this.store.projectRoles(root).map(({id,name,enabled})=>({id,name,enabled:enabled!==false}))};
    if(ref.threadId!==undefined || ref.runId!==undefined) {
      result.source=sourceLookup(this.store,key)(ref);
      if(!result.source) throw new Error(invalidSource);
      result.source.revision=previewRevision(result.source,identity);
      const moved=!this.matchesThread(current,ref.threadId);
      if(moved) Object.assign(result.source,{title:'原项目目录已变化',roleIds:[],sourceAvailable:false});
      if(details) result.candidates=moved?[]:this.suggestions(ref);
    }
    if(details) {
      result.scopeEnabled=scopeSettings(this.store.db,key);
      const usage=usageFor(this.store,key,items,id=>this.matchesThread(current,id));
      const now=Date.now();
      const active=items.filter(item=>result.enabled && item.sourceAvailable && !item.needsConfirmation &&
        !this.expiry.expired(item,now) && item.retiredAt==null && result.scopeEnabled[item.scope] &&
        (!item.roleId || result.roles.some(role=>role.id===item.roleId && role.enabled)));
      const byTopic=Map.groupBy(active,item=>topicKey(item.topic));
      for(const item of items) {
        item.usage=usage.get(item.id);
        const related=byTopic.get(topicKey(item.topic)) || [];
        item.conflicts=related.includes(item)?related.filter(other=>other!==item && overlaps(item,other)).map(other=>other.id):[];
      }
    }
    return result;
  }
  change(ref) {
    return this.expiry.collect(()=>this.#change(ref));
  }
  #change(ref) {
    const {root,key}=this.scope(ref?.project,true);
    const {action,enabled,expectedEnabled}=ref;
    const database=this.store.db;
    database.exec('BEGIN IMMEDIATE');
    try {
      if(['confirm','promote','reconfirmGlobal','editGlobal'].includes(action))
        this.store.assertDispatchSettingsCurrent?.();
      if(action==='confirm') {
        if(typeof ref.sourceRevision!=='string' || !ref.sourceRevision) throw new Error(staleSource);
        if(typeof ref.roleId!=='string') throw new Error('请选择项目或职位经验范围。');
        this.confirm(root,ref);
      } else if(this.extended && (action==='promote' || action==='reconfirmGlobal')) {
        if(action==='reconfirmGlobal' && ref.targetScope!=='global') throw new Error(stale);
        this.promote(root,key,ref);
      } else if(this.extended && action==='editGlobal') {
        this.saveGlobal(key,ref);
      } else if(this.extended && action==='toggleScope') {
        setScope(database,key,ref);
      } else if(action==='retire' || action==='delete') {
        this.withdraw(root,ref,action);
      } else if(action==='toggle') {
        if(typeof enabled!=='boolean' || expectedEnabled!==this.enabledForKey(key))
          throw new Error('经验引用开关已更新，请刷新后重试。');
        database.prepare(`INSERT INTO ${preferences} (projectKey,enabled) VALUES(?,?)
          ON CONFLICT(projectKey) DO UPDATE SET enabled=excluded.enabled`).run(key,Number(enabled));
      } else throw new Error('请选择有效的经验操作。');
      const result=this.info({project:root,details:ref.details});
      // Persist successful changes and observed expirations together. On
      // rollback the enclosing read saves just the expiration evidence.
      this.expiry.writePending();
      database.exec('COMMIT');
      this.expiry.committed();
      return result;
    } catch(error) {
      if(database.isTransaction) database.exec('ROLLBACK');
      throw error;
    }
  }
  confirmedFor(project,roleId,context) {
    return this.confirmedGroups(project,[{id:roleId}],context)[0]?.[1] || [];
  }
  confirmedGroups(project,roles,context={}) {
    return this.expiry.collect(()=>this.#confirmedGroups(project,roles,context));
  }
  #confirmedGroups(project,roles,context) {
    const current=this.scope(project);
    const {root,key}=current;
    if(!roles.length || !this.enabledForKey(key) || projectTeamKey(project)!==key) return [];
    const settings=scopeSettings(this.store.db,key);
    const rows=this.rows(key,{dispatch:true,threadId:context.threadId});
    if(settings.global) rows.push(...this.globals());
    if(!rows.length) return [];
    const participants=new Set(this.store.projectRoles(root).filter(role=>role.enabled!==false).map(role=>role.id));
    const groups=new Map();
    for(const role of roles) {
      if(role.enabled!==false && participants.has(role.id)) groups.set(role.id,[]);
    }
    if(!groups.size) return [];
    return selectGroups(rows,groups,settings,context,this.sourceChecker(current),this.expiry);
  }
  confirm(project,input) {
    const {root,key,identity}=this.scope(project);
    const {id,expectedVersion,roleId='',threadId,runId,expiresAt=null}=input;
    if(input.confirmed!==true || typeof roleId!=='string' ||
        roleId && !this.store.projectRoles(root).some(role=>role.id===roleId && role.enabled!==false))
      throw new Error('请明确确认经验并选择当前项目可用的职位。');
    const scope=input.scope===undefined?(roleId?'role':'project'):input.scope;
    if(scope!==(roleId?'role':'project') && !(this.extended && scope==='task' && !roleId))
      throw new Error('请选择有效范围。全局经验必须从已确认的经验主动提升。');
    const source=sourceLookup(this.store,key)(input);
    if(!source || roleId && !source.roleIds.includes(roleId)) throw new Error(invalidSource);
    if(!this.matchesThread({key,identity},threadId)) throw new Error(staleSource);
    if(input.sourceRevision!==undefined && input.sourceRevision!==previewRevision(source,identity)) throw new Error(staleSource);
    const topic=shortText(input.topic,60),body=shortText(input.body,400),now=Date.now();
    validateExpiry(expiresAt);
    const db=this.store.db,storage=scope==='task'?taskTable:table;
    if(input.candidateId!==undefined && (!this.extended || !this.suggestions(input).some(item=>item.id===input.candidateId)))
      throw new Error('经验候选已变化，请重新核对。');
    if(id===undefined && expectedVersion===undefined) {
      const request={scope,topic,roleId,threadId};
      if(this.rows(key).some(row=>sameTopic(row,request) && sameScope(experienceItem(row),request))) throw new Error(duplicate);
      const related=relatedFlag(input.relatedOnly,input.candidateId);
      const row=db.prepare(`INSERT INTO ${storage}
        (id,projectKey,roleId,topic,body,threadId,runId,confirmedAt,version,expiresAt,sourceRevision,relatedOnly,candidateId,directoryIdentity)
        VALUES(?,?,?,?,?,?,?,?,1,?,?,?,?,?) ON CONFLICT DO NOTHING RETURNING *`)
        .get(randomUUID(),key,roleId,topic,body,threadId,runId,now,expiresAt,source.revision,related,input.candidateId ?? null,identity);
      if(!row) throw new Error(duplicate);
      this.rememberDirectory.run(threadId,key,identity);
      return experienceItem({...row,scope});
    }
    if(!Number.isSafeInteger(expectedVersion) || typeof id!=='string' || input.candidateId!==undefined) throw new Error(stale);
    const related=input.relatedOnly===undefined?null:relatedFlag(input.relatedOnly);
    const updated=db.prepare(`UPDATE ${storage} SET body=?,confirmedAt=?,expiresAt=?,sourceRevision=?,retiredAt=NULL,
      relatedOnly=COALESCE(?,relatedOnly),directoryIdentity=?,version=version+1
      WHERE projectKey=? AND id=? AND version=? AND roleId=? AND topic=? AND threadId=? AND runId=?
      AND (directoryIdentity IS NULL OR directoryIdentity=?) RETURNING *`)
      .get(body,now,expiresAt,source.revision,related,identity,key,id,expectedVersion,roleId,topic,threadId,runId,identity);
    if(!updated) throw new Error(stale);
    this.rememberDirectory.run(threadId,key,identity);
    return experienceItem({...updated,scope});
  }
  promote(root,key,input) {
    const original=this.localById(input.id);
    if(!original || original.projectKey!==key || original.version!==input.expectedVersion || !available(original,this.expiry)) throw new Error(stale);
    if(!original.sourceRevision || !original.directoryIdentity) throw new Error('请先修改并确认旧经验的来源，再提升适用范围。');
    if(!this.sourceChecker()(original) || !safeItem(original)) throw new Error(staleSource);
    if(original.roleId && !this.store.projectRoles(root).some(role=>role.id===original.roleId && role.enabled!==false))
      throw new Error(invalidSource);
    if(input.targetScope==='global') return this.saveGlobal(key,input,original);
    if(input.targetScope!=='project' || localScope(original)==='project') throw new Error('只能提升到更大的经验范围。');
    this.confirm(root,{scope:'project',roleId:'',threadId:original.threadId,runId:original.runId,
      sourceRevision:previewRevision({revision:original.sourceRevision},original.directoryIdentity),
      topic:input.topic,body:input.body,confirmed:input.confirmed,
      expiresAt:input.expiresAt===undefined?original.expiresAt:input.expiresAt,
      relatedOnly:input.relatedOnly ?? Boolean(original.relatedOnly)});
  }
  ownGlobal(key,input) {
    if(typeof input.id!=='string') throw new Error(stale);
    const row=this.store.db.prepare(`SELECT *, 'global' AS scope FROM ${globalTable} WHERE id=?`).get(input.id);
    if(!row || row.version!==input.expectedVersion) throw new Error(stale);
    row.origin=this.localById(row.originId);
    if(row.origin?.projectKey!==key) throw new Error(stale);
    return this.expiry.inspect(row);
  }
  saveGlobal(key,input,origin) {
    if(input.confirmed!==true || input.globalConfirmed!==true)
      throw new Error('请单独确认通用内容可供其他项目引用。');
    let prior;
    if(input.action==='reconfirmGlobal') {
      prior=this.ownGlobal(key,{id:input.globalId,expectedVersion:input.expectedGlobalVersion});
      if(!origin || prior.originId!==origin.id || prior.originVersion!==input.expectedOriginVersion ||
          prior.originVersion>=origin.version || !safeItem(prior)) throw new Error(stale);
    } else if(!origin) {
      prior=this.ownGlobal(key,input);
      if(!this.sourceChecker()(prior)) throw new Error(staleSource);
    }
    const parent=origin || prior.origin;
    const topic=shortText(input.topic,60,true),body=shortText(input.body,400,true);
    const text=topicKey(topic+' '+body);
    const privateNames=[basename(key),this.store.threads.get(parent.threadId)?.title,parent.threadId,parent.runId,parent.id];
    if(privateNames.some(value=>value?.length>=2 && text.includes(topicKey(value))))
      throw new Error('通用经验不能包含项目名称或来源标识。');
    const expiresAt=input.expiresAt===undefined?(prior || parent).expiresAt:input.expiresAt;
    const now=Date.now();
    // Updating either the text or its source can restore a withdrawn global
    // version. Verify reactivation at save time, even after a valid preview.
    if(!available(parent,this.expiry,now)) throw new Error(staleSource);
    if(prior && (prior.retiredAt!==null || this.expiry.expired(prior,now)) && input.reactivate!==true)
      throw new Error('旧通用版已停用或过期，请重新预览并单独确认重新启用。');
    validateExpiry(expiresAt,now);
    const db=this.store.db,related=relatedFlag(input.relatedOnly,prior?prior.relatedOnly:true);
    if(prior) {
      const result=db.prepare(`UPDATE ${globalTable} SET body=?,confirmedAt=?,expiresAt=?,retiredAt=NULL,
        relatedOnly=?,originVersion=?,version=version+1
        WHERE id=? AND version=? AND topic=? AND originId=? AND originVersion=?`)
        .run(body,now,expiresAt,related,parent.version,prior.id,prior.version,topic,parent.id,prior.originVersion);
      if(!result.changes) throw new Error(stale);
    } else {
      const result=db.prepare(`INSERT INTO ${globalTable}
        (id,originId,originVersion,topic,topicKey,body,confirmedAt,version,expiresAt,relatedOnly)
        VALUES(?,?,?,?,?,?,?,1,?,?) ON CONFLICT DO NOTHING`)
        .run(randomUUID(),parent.id,parent.version,topic,topicKey(topic),body,now,expiresAt,related);
      if(!result.changes) throw new Error('全局已有同主题经验或该条已提升，请核对原有通用版本。');
    }
  }
  withdraw(project,input,action) {
    const {id,expectedVersion,scope}=input;
    const {key}=this.scope(project);
    if(!Number.isSafeInteger(expectedVersion) || typeof id!=='string') throw new Error(stale);
    const db=this.store.db;
    let storage,where,args;
    if(this.extended && scope==='global') {
      this.ownGlobal(key,input);
      storage=globalTable;
      where='WHERE id=? AND version=?';
      args=[id,expectedVersion];
    } else {
      const local=this.localById(id);
      if(!local || local.projectKey!==key || scope!==undefined && scope!==localScope(local)) throw new Error(stale);
      storage=local.scope==='task'?taskTable:table;
      where='WHERE projectKey=? AND id=? AND version=?';
      args=[key,id,expectedVersion];
    }
    if(action==='retire') {
      if(db.prepare(`UPDATE ${storage} SET retiredAt=?,version=version+1 ${where} AND retiredAt IS NULL`)
        .run(Date.now(),...args).changes) return;
    } else if(action==='delete' && db.prepare(`DELETE FROM ${storage} ${where}`).run(...args).changes) {
      if(storage!==globalTable) db.prepare(`DELETE FROM ${globalTable} WHERE originId=?`).run(id);
      return;
    }
    throw new Error(stale);
  }
}

module.exports={ProjectExperience};
