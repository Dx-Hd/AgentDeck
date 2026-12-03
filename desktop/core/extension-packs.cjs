'use strict';

const {normalizeManifest,compareVersions,versionParts}=require('./plugins.cjs');
const {portableRecipe}=require('./workflows.cjs');

const stateKey='extensionPacks.v1';
const nameId=/^[a-z][a-z0-9-]{0,39}$/;
const childId=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,67}$/;
const providerId=/^[A-Za-z][A-Za-z0-9_.-]{0,71}$/;
const bare=value=>value!=null && typeof value==='object' && !Array.isArray(value);
function fields(value,allowed,title) {
  if(!bare(value) || Object.keys(value).some(key=>!allowed.includes(key))) throw new Error(title+'含有未支持的字段。');
}
function label(value,max,title) {
  if(typeof value!=='string' || !value.trim() || value.length>max || /[\x00-\x1f]/.test(value)) throw new Error(title+'无效。');
  return value.trim();
}
function list(value,title,max=48) {
  if(value===undefined) return [];
  if(!Array.isArray(value) || value.length>max) throw new Error(title+'数量无效。');
  return value;
}
function distinct(values,title,key=x=>x) {
  if(new Set(values.map(key)).size!==values.length) throw new Error(title+'重复。');
  return values;
}
function identifier(id,re,title) {
  if(typeof id!=='string' || !re.test(id) || id==='prototype' || Object.hasOwn(Object.prototype,id)) throw new Error(title+'无效。');
  return id;
}
function dependency(raw,type) {
  fields(raw,['id','version'],'依赖');
  const id=identifier(raw.id,type==='packs'?nameId:/^[a-z][a-z0-9.-]{0,119}$/,'依赖 ID');
  versionParts(raw.version);
  return {id,version:raw.version};
}
function requirements(raw={}) {
  fields(raw,['providers','plugins','packs'],'依赖声明');
  return {providers:distinct(list(raw.providers,'CLI 依赖').map(id=>identifier(id,providerId,'CLI ID')),'CLI 依赖'),
    plugins:distinct(list(raw.plugins,'插件依赖').map(item=>dependency(item,'plugins')),'插件依赖',x=>x.id),
    packs:distinct(list(raw.packs,'扩展包依赖').map(item=>dependency(item,'packs')),'扩展包依赖',x=>x.id)};
}
function normalizePack(raw) {
  fields(raw,['schemaVersion','kind','id','name','version','description','requires','plugins','workflows'],'扩展包');
  if(raw.schemaVersion!==1 || raw.kind!=='agentdeck-pack') throw new Error('请选择 schemaVersion 为 1 的 AgentDeck 扩展包。');
  const id=identifier(raw.id,nameId,'扩展包 ID');
  versionParts(raw.version);
  const requires=requirements(raw.requires);
  if(requires.packs.some(ref=>ref.id===id)) throw new Error('扩展包不能依赖自身。');
  const plugins=distinct(list(raw.plugins,'插件',32).map(normalizeManifest),'包内插件 ID',x=>x.id);
  const workflows=distinct(list(raw.workflows,'流程',32).map(value=>{
    fields(value,['id','name','text','steps','acceptance'],'包内流程');
    return {id:identifier(value.id,childId,'包内流程 ID'),...portableRecipe(value)};
  }),'包内流程 ID',x=>x.id);
  if(!plugins.length && !workflows.length) throw new Error('扩展包至少需要包含一个插件或流程。');
  const pack={schemaVersion:1,kind:'agentdeck-pack',id,name:label(raw.name,100,'包名称'),version:raw.version,
    description:raw.description?label(raw.description,600,'包说明'):'',requires,plugins,workflows};
  if(Buffer.byteLength(JSON.stringify(pack))>256*1024) throw new Error('扩展包超过 256 KiB。');
  return pack;
}
const entryId=(packId,localId)=>packId+'.'+localId;
function brief(record) {
  const m=record.manifest;
  return {id:m.id,name:m.name,version:m.version,description:m.description,requires:m.requires,
    plugins:m.plugins.map(p=>({id:entryId(m.id,p.id),name:p.name,version:p.version})),
    workflows:m.workflows.map(w=>({id:entryId(m.id,w.id),name:w.name,steps:w.steps.length})),
    pinned:record.pinned,versions:record.history.map(x=>x.version)};
}

class ExtensionPacks {
  constructor({store,plugins,workflows,onChange=()=>{}}) {
    this.store=store;this.plugins=plugins;this.workflows=workflows;this.onChange=onChange;
    this.records=new Map((store.settings.get(stateKey) || []).map(item=>[item.manifest.id,item]));
    plugins.packs=this;workflows.packs=this;
  }
  save(next) {
    this.store.set(stateKey,[...next.values()]);
    this.records=next;
    this.onChange();
  }
  record(id) {
    const found=this.records.get(id);
    if(!found) throw new Error('扩展包不存在。');
    return found;
  }
  issues(manifest,records=this.records,memo=new Map(),chain=new Set()) {
    if(chain.has(manifest.id)) return ['扩展包存在循环依赖。'];
    if(memo.has(manifest)) return memo.get(manifest);
    const seen=new Set(chain).add(manifest.id),problems=[];
    for(const id of manifest.requires.providers) if(!this.store.hasProvider(id)) problems.push('需要 CLI '+id+'。');
    for(const ref of manifest.requires.plugins) {
      let plugin=this.plugins.builtins.get(ref.id) || this.plugins.installed.get(ref.id);
      let owner;
      if(!plugin) {
        const owners=[manifest,...[...records.values()].map(entry=>entry.manifest).filter(item=>item.id!==manifest.id)];
        for(const candidate of owners) {
          plugin=candidate.plugins.find(item=>entryId(candidate.id,item.id)===ref.id);
          if(plugin) {owner=candidate;break;}
        }
      }
      if(!plugin || plugin.version!==ref.version || this.plugins.disabled.has(ref.id)) problems.push('需要已启用的插件 '+ref.id+' '+ref.version+'。');
      else if(owner && owner.id!==manifest.id && this.issues(owner,records,memo,seen).length) problems.push('所需插件 '+ref.id+' 的扩展包不可用。');
    }
    for(const ref of manifest.requires.packs) {
      const installed=records.get(ref.id)?.manifest;
      if(installed?.version!==ref.version) problems.push('需要扩展包 '+ref.id+' '+ref.version+'。');
      else if(this.issues(installed,records,memo,seen).length) problems.push('依赖的扩展包 '+ref.id+' 当前不可用。');
    }
    for(const plugin of manifest.plugins) {
      const id=entryId(manifest.id,plugin.id);
      if(this.plugins.builtins.has(id) || this.plugins.installed.has(id)) problems.push('插件 ID 已被占用：'+id+'。');
    }
    const roles=new Set([...manifest.plugins.flatMap(p=>p.commands.map(c=>c.roleId)),...manifest.workflows.flatMap(w=>w.steps.map(s=>s.roleId))]);
    for(const id of roles) if(!this.store.roles.some(role=>role.id===id && role.enabled!==false)) problems.push('需要启用职位 '+id+'。');
    memo.set(manifest,problems);
    return problems;
  }
  assertUsable(id) {
    const issues=this.issues(this.record(id).manifest);
    if(issues.length) throw new Error(issues.join(' '));
  }
  snapshot() {
    const memo=new Map();
    return [...this.records.values()].map(item=>({...brief(item),issues:this.issues(item.manifest,this.records,memo)}));
  }
  content(type) {
    const entries=[],memo=new Map();
    for(const {manifest} of this.records.values()) {
      const problems=this.issues(manifest,this.records,memo);
      for(const entry of manifest[type]) entries.push({...structuredClone(entry),id:entryId(manifest.id,entry.id),
        packId:manifest.id,packVersion:manifest.version,packName:manifest.name,packIssues:problems});
    }
    return entries;
  }
  preview(raw) {
    const manifest=normalizePack(raw);
    const prior=this.records.get(manifest.id);
    const projected=new Map(this.records).set(manifest.id,{manifest});
    const memo=new Map();
    const problems=[...this.issues(manifest,projected,memo)];
    let action='install';
    if(prior) {
      const cmp=compareVersions(manifest.version,prior.manifest.version);
      action=cmp===0?'installed':'update';
      if(cmp<0) problems.push('要恢复旧版本，请从已安装版本中选择回退。');
      const known=[prior.manifest,...prior.history].find(item=>compareVersions(item.version,manifest.version)===0);
      if(known && JSON.stringify(manifest)!==JSON.stringify(known)) problems.push('相同版本的内容已经发生变化，请使用新的版本号。');
      if(cmp!==0 && prior.pinned) problems.push('当前版本已锁定，请先解锁。');
    }
    const current=new Map(),affected=[];
    for(const {manifest:other} of this.records.values()) if(other.id!==manifest.id &&
      !this.issues(other,this.records,current).length && this.issues(other,projected,memo).length) affected.push(other.name);
    return {action,previousVersion:prior?.manifest.version || '',pack:brief({manifest,pinned:Boolean(prior?.pinned),history:prior?.history || []}),
      issues:problems,affected,canInstall:problems.length===0};
  }
  install(raw) {
    const preview=this.preview(raw);
    if(!preview.canInstall) throw new Error(preview.issues.join(' '));
    if(preview.action==='installed') return preview.pack;
    const manifest=normalizePack(raw),prior=this.records.get(manifest.id);
    const previous=prior?[prior.manifest,...prior.history.filter(item=>item.version!==manifest.version)]:[];
    this.save(new Map(this.records).set(manifest.id,{manifest,pinned:false,history:previous}));
    return brief(this.record(manifest.id));
  }
  pin(id,pinned) {
    if(typeof pinned!=='boolean') throw new Error('请选择版本锁定状态。');
    const prior=this.record(id);
    this.save(new Map(this.records).set(id,{...prior,pinned}));
    return brief(this.record(id));
  }
  rollback(id,version) {
    const prior=this.record(id);
    if(prior.pinned) throw new Error('当前版本已锁定，请先解锁。');
    const manifest=prior.history.find(item=>item.version===version);
    if(!manifest) throw new Error('找不到此包已保存的版本。');
    const issues=this.issues(manifest,new Map(this.records).set(id,{manifest}));
    if(issues.length) throw new Error(issues.join(' '));
    this.save(new Map(this.records).set(id,{manifest,pinned:false,history:[prior.manifest,...prior.history.filter(item=>item.version!==version)]}));
    return brief(this.record(id));
  }
  remove(id) {
    const prior=this.record(id),old=brief(prior),next=new Map(this.records);
    const versions=[prior.manifest,...prior.history];
    const members=type=>[...new Set(versions.flatMap(m=>m[type].map(item=>entryId(id,item.id))))];
    next.delete(id);this.save(next);return {...old,pluginIds:members('plugins'),workflowIds:members('workflows')};
  }
  export(input) {
    const pluginIds=distinct(list(input?.pluginIds,'要导出的插件',32),'选择的插件');
    const workflowIds=distinct(list(input?.workflowIds,'要导出的流程',32),'选择的流程');
    const plugins=pluginIds.map(id=>{
      const item=this.plugins.find(id);
      if(item.packId) throw new Error('请选择本地插件或内置插件。');
      return normalizeManifest(item);
    });
    const workflows=workflowIds.map(id=>{
      const flow=this.workflows.local().find(item=>item.id===id);
      if(!flow) throw new Error('找不到要导出的本地流程。');
      return {id:flow.id,name:flow.name,text:flow.text,steps:flow.steps,acceptance:flow.acceptance || null};
    });
    return normalizePack({schemaVersion:1,kind:'agentdeck-pack',id:input.id,name:input.name,version:input.version,
      description:input.description || '',requires:input.requires || {},plugins,workflows});
  }
}
module.exports={ExtensionPacks,normalizePack};
