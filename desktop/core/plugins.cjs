'use strict';

const fs = require('node:fs');
const path = require('node:path');

const stateKey = 'plugins.v1';
const maxBytes = 256 * 1024;
const idPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)*$/;
const inputPattern = /^[A-Za-z][A-Za-z0-9_]*$/;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const placeholderPattern = /\{\{\s*([A-Za-z][A-Za-z0-9_]*)\s*\}\}/g;

function record(value) {
  return value !== null && typeof value === 'object' && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function fields(value, allowed, label) {
  if (!record(value)) throw new Error(label+'必须是 JSON 对象。');
  const extra = Object.keys(value).find(key => !allowed.includes(key));
  if (extra) throw new Error(label+'含有不支持的字段「'+extra+'」。');
}

function text(value, label, max, {optional=false, multiline=false}={}) {
  if (optional && value === undefined) return '';
  if (typeof value !== 'string') throw new Error(label+'必须是文本。');
  const result = value.trim();
  const invalid = multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/ : /[\x00-\x1f\x7f]/;
  if ((!optional && !result) || result.length > max || invalid.test(result)) throw new Error(label+'格式无效或超过 '+max+' 个字符。');
  return result;
}

function identifier(value, label, pattern=idPattern) {
  if (typeof value !== 'string' || value.length > 72 || !pattern.test(value) || value === 'prototype' || Object.hasOwn(Object.prototype,value)) {
    throw new Error(label+'格式无效。');
  }
  return value;
}

function versionParts(value) {
  const match = typeof value === 'string' && value.length <= 96 && versionPattern.exec(value);
  if (!match || match[4]?.split('.').some(part => /^0\d+$/.test(part))) throw new Error('版本号须使用语义化版本，例如 1.0.0 或 1.1.0-beta.1。');
  return {numbers:match.slice(1,4).map(BigInt), pre:match[4]?.split('.')};
}

function compareVersions(left, right) {
  const a = versionParts(left), b = versionParts(right);
  for (let i=0; i<3; i++) {
    if (a.numbers[i] !== b.numbers[i]) return a.numbers[i] > b.numbers[i] ? 1 : -1;
  }
  if (!a.pre || !b.pre) return Number(!a.pre) - Number(!b.pre);
  for (let i=0; i<Math.min(a.pre.length,b.pre.length); i++) {
    const x=a.pre[i], y=b.pre[i];
    if (x===y) continue;
    const xn=/^\d+$/.test(x), yn=/^\d+$/.test(y);
    if (xn && yn) return BigInt(x)>BigInt(y) ? 1 : -1;
    if (xn!==yn) return xn ? -1 : 1;
    return x>y ? 1 : -1;
  }
  return Math.sign(a.pre.length-b.pre.length);
}

function unique(items, key, label) {
  const ids = new Set();
  for (const item of items) {
    if (ids.has(item[key])) throw new Error(label+'重复：「'+item[key]+'」。');
    ids.add(item[key]);
  }
}

function normalizeInput(raw) {
  fields(raw,['key','label','required','default','placeholder'],'命令参数');
  if (raw.required !== undefined && typeof raw.required !== 'boolean') throw new Error('参数的 required 须为 true 或 false。');
  return {key:identifier(raw.key,'参数名',inputPattern),label:text(raw.label,'参数标签',72),required:raw.required===true,
    default:text(raw.default,'参数默认值',6000,{optional:true,multiline:true}),placeholder:text(raw.placeholder,'参数占位文字',180,{optional:true})};
}

function normalizeCommand(raw) {
  fields(raw,['id','name','description','roleId','template','inputs'],'插件命令');
  if (raw.inputs !== undefined && (!Array.isArray(raw.inputs) || raw.inputs.length>16)) throw new Error('每个命令最多支持 16 个参数。');
  const inputs=(raw.inputs || []).map(normalizeInput);
  unique(inputs,'key','参数名');
  const template=text(raw.template,'命令模板',23000,{multiline:true});
  const used=new Set();
  const remainder=template.replace(placeholderPattern,(_token,key)=>{
    if (!inputs.some(input=>input.key===key)) throw new Error('模板引用了未声明的参数「'+key+'」。');
    used.add(key);
    return '';
  });
  if (remainder.includes('{{')) throw new Error('模板占位符应使用 {{参数名}}。');
  const unused=inputs.find(input=>!used.has(input.key));
  if (unused) throw new Error('模板没有使用已声明的参数「'+unused.key+'」。');
  return {id:identifier(raw.id,'命令 ID'),name:text(raw.name,'命令名称',100),description:text(raw.description,'命令说明',600,{optional:true}),
    roleId:identifier(raw.roleId===undefined?'manager':raw.roleId,'执行职位 ID',/^[a-zA-Z][a-zA-Z0-9_-]*$/),template,inputs};
}

function normalizeManifest(raw) {
  fields(raw,['schemaVersion','id','name','version','description','commands'],'插件清单');
  if (raw.schemaVersion!==1) throw new Error('此版本支持 schemaVersion 为 1 的插件清单。');
  if (!Array.isArray(raw.commands) || !raw.commands.length || raw.commands.length>40) throw new Error('插件需要包含 1 至 40 个命令。');
  versionParts(raw.version);
  const commands=raw.commands.map(normalizeCommand);
  unique(commands,'id','命令 ID');
  const result={schemaVersion:1,id:identifier(raw.id,'插件 ID'),name:text(raw.name,'插件名称',100),version:raw.version,
    description:text(raw.description,'插件说明',1000),commands};
  if (Buffer.byteLength(JSON.stringify(result),'utf8')>maxBytes) throw new Error('插件清单超过 256 KiB。');
  return result;
}

function builtinsFrom(dir) {
  const manifests = fs.readdirSync(dir,{withFileTypes:true}).filter(entry=>entry.isFile() && entry.name.endsWith('.json'))
    .sort((a,b)=>a.name.localeCompare(b.name,'en')).map(entry=>{
      const contents=fs.readFileSync(path.join(dir,entry.name),'utf8').replace(/^\uFEFF/,'');
      return normalizeManifest(JSON.parse(contents));
    });
  unique(manifests,'id','内置插件 ID');
  return new Map(manifests.map(item=>[item.id,item]));
}

function defaultBuiltinDir() {
  const direct=path.join(__dirname,'extensions');
  if(fs.existsSync(direct)) return direct;
  return path.join(__dirname,'..','extensions');
}

class Plugins {
  constructor({store,builtinDir=defaultBuiltinDir(),onChange=()=>{}}) {
    this.store=store;
    this.onChange=onChange;
    this.builtins=builtinsFrom(builtinDir);
    const state=store.settings.get(stateKey) || {};
    this.installed=new Map();
    for (const record of state.installed || []) {
      const manifest=normalizeManifest(record);
      if (!this.builtins.has(manifest.id)) this.installed.set(manifest.id,manifest);
    }
    this.disabled=new Set(state.disabled || []);
  }
  entry(manifest) {
    return {...structuredClone(manifest),enabled:!this.disabled.has(manifest.id) && !manifest.packIssues?.length,builtin:this.builtins.has(manifest.id)};
  }
  find(id) {
    const manifest=this.builtins.get(id) || this.installed.get(id) || this.packs?.content('plugins').find(item=>item.id===id);
    if (!manifest) throw new Error('插件已卸载或不存在。');
    return manifest;
  }
  snapshot() {
    return [...this.builtins.values(),...this.installed.values(),...(this.packs?.content('plugins') || [])].map(manifest=>this.entry(manifest));
  }
  preview(raw) {
    const manifest=normalizeManifest(raw);
    if (this.builtins.has(manifest.id)) throw new Error('该 ID 已由内置插件使用。请为本地插件使用其他 ID。');
    if (this.packs?.content('plugins').some(item=>item.id===manifest.id)) throw new Error('该插件由扩展包管理，请更新所属的包。');
    const previous=this.installed.get(manifest.id);
    let action='install';
    if (previous) {
      const cmp=compareVersions(manifest.version,previous.version);
      if (cmp<0) throw new Error('已安装较新的版本 '+previous.version+'。');
      if (cmp===0 && JSON.stringify(manifest)!==JSON.stringify(previous)) throw new Error('该版本已安装，但清单内容有变。请提高版本号后更新。');
      action=cmp===0?'installed':'update';
    }
    const oldCommands=new Map((previous?.commands || []).map(command=>[command.id,command]));
    const newIds=new Set(manifest.commands.map(command=>command.id));
    const changes={added:[],changed:[],removed:[]};
    for (const command of manifest.commands) {
      const old=oldCommands.get(command.id);
      if (!old) changes.added.push(command.name);
      else if (JSON.stringify(command)!==JSON.stringify(old)) changes.changed.push(command.name);
    }
    for (const old of oldCommands.values()) if (!newIds.has(old.id)) changes.removed.push(old.name);
    return {action,previousVersion:previous?.version || null,plugin:this.entry(manifest),changes};
  }
  persist(installed,disabled) {
    this.store.set(stateKey,{installed:[...installed.values()],disabled:[...disabled]});
    this.installed=installed;
    this.disabled=disabled;
    this.onChange();
  }
  install(raw) {
    const {action,plugin}=this.preview(raw);
    if (action==='installed') return plugin;
    const {builtin,enabled,...manifest}=plugin;
    this.persist(new Map(this.installed).set(manifest.id,manifest),this.disabled);
    return this.entry(manifest);
  }
  toggle(id,enabled) {
    const current=this.find(id);
    if (typeof enabled!=='boolean') throw new Error('请选择插件启停状态。');
    if ((!this.disabled.has(id))!==enabled) {
      const disabled=new Set(this.disabled);
      if (enabled) disabled.delete(id); else disabled.add(id);
      this.persist(this.installed,disabled);
    }
    return this.entry(current);
  }
  remove(id) {
    if(this.find(id).packId) throw new Error('请在扩展包中管理这个插件。');
    if (this.builtins.has(id)) throw new Error('可在插件页停用内置插件。');
    const installed=new Map(this.installed),disabled=new Set(this.disabled);
    installed.delete(id);
    disabled.delete(id);
    this.persist(installed,disabled);
    return id;
  }
  resolve({pluginId,commandId,values={},roleId}={}) {
    const plugin=this.find(pluginId);
    if(plugin.packId) this.packs.assertUsable(plugin.packId);
    if (this.disabled.has(pluginId)) throw new Error('插件「'+plugin.name+'」已停用。请先在插件页启用它。');
    const command=plugin.commands.find(item=>item.id===commandId);
    if (!command) throw new Error('插件当前版本中找不到该命令。');
    fields(values,command.inputs.map(input=>input.key),'命令参数值');
    const resolved=Object.fromEntries(command.inputs.map(input=>{
      const value=Object.hasOwn(values,input.key)?text(values[input.key],input.label,6000,{optional:true,multiline:true}):input.default;
      if (input.required && !value) throw new Error('请填写「'+input.label+'」。');
      return [input.key,value];
    }));
    const prompt=command.template.replace(placeholderPattern,(_token,key)=>resolved[key]).trim();
    if (!prompt || prompt.length>23900) throw new Error('生成的任务为空或超过可派发的长度。请调整参数。');
    const role=identifier(roleId===undefined?command.roleId:roleId,'执行职位 ID',/^[a-zA-Z][a-zA-Z0-9_-]*$/);
    if (Array.isArray(this.store.roles) && !this.store.roles.some(item=>item.id===role && item.enabled!==false)) throw new Error('执行职位不可用，请选择其他已启用的职位。');
    return {pluginId,pluginVersion:plugin.version,commandId,name:command.name,roleId:role,text:prompt,values:resolved,
      ...(plugin.packId?{packId:plugin.packId,packVersion:plugin.packVersion}:{})};
  }
  example() {
    return {schemaVersion:1,id:'team-checklist',name:'团队交付检查',version:'1.0.0',description:'根据团队指定的交付物生成一份可复核的检查记录。',commands:[{
      id:'check-delivery',name:'检查交付物',roleId:'reviewer',description:'逐项核对文件和验收依据。',
      template:'请只读检查当前项目的 {{target}}，对照 {{criteria}} 逐项列出证据、结论和待确认项。',
      inputs:[{key:'target',label:'交付物',required:true,placeholder:'例如 README.md'},{key:'criteria',label:'验收依据',default:'项目现有的验收要求'}]
    }]};
  }
}

module.exports={Plugins,normalizeManifest,versionParts,compareVersions};
