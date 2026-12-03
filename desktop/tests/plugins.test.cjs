'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Plugins}=require('../core/plugins.cjs');
const {Store,defaults}=require('../core/store.cjs');

function memoryStore() {
  const settings=new Map();
  return {settings,roles:structuredClone(defaults),set:(key,value)=>settings.set(key,structuredClone(value))};
}

function registry() { return new Plugins({store:memoryStore()}); }

test('installation previews are inert, updates preserve disablement and semantic version ordering protects existing commands',()=>{
  const plugins=registry(),pkg=plugins.example();
  pkg.version='1.0.0-beta.2';
  const preview=plugins.preview(pkg);
  assert.equal(preview.action,'install');
  assert.deepEqual(preview.changes.added,['检查交付物']);
  assert.ok(!plugins.snapshot().some(item=>item.id===pkg.id));
  preview.plugin.commands[0].template='edited preview';
  const saved=plugins.install(pkg);
  assert.notEqual(saved.commands[0].template,'edited preview');
  assert.equal(plugins.preview(pkg).action,'installed');
  plugins.toggle(pkg.id,false);
  const update=structuredClone(pkg);
  update.version='1.0.0-beta.10';
  update.commands[0].description='更新后的说明';
  update.commands.push({id:'report',name:'生成摘要',template:'总结当前项目。'});
  const proposed=plugins.preview(update);
  assert.equal(proposed.previousVersion,'1.0.0-beta.2');
  assert.equal(proposed.action,'update');
  assert.deepEqual(proposed.changes,{added:['生成摘要'],changed:['检查交付物'],removed:[]});
  assert.equal(plugins.install(update).enabled,false);
  assert.throws(()=>plugins.install(pkg),/较新/);
  assert.throws(()=>plugins.install({...update,name:'同版本改名'}),/提高版本号/);
  const stable={...update,version:'1.0.0',commands:[update.commands[1]]};
  assert.deepEqual(plugins.preview(stable).changes.removed,['检查交付物']);
  plugins.install(stable);
  assert.equal(plugins.preview(stable).action,'installed');
  assert.equal(plugins.snapshot().find(item=>item.id===pkg.id).version,'1.0.0');
});

test('an import with executable fields, mismatched template parameters or duplicate identifiers cannot change installed plugins',()=>{
  const plugins=registry(),pkg=plugins.example();
  plugins.install(pkg);
  const baseline=plugins.snapshot();
  const variants=[
    item=>{item.entry='run.js';}, item=>{item.commands[0].shell='echo x';},
    item=>{item.commands[0].inputs[0].run='do-something';}, item=>{item.schemaVersion=2;},
    item=>{item.commands[0].template+=' {{unknown}}';},item=>{item.commands[0].template+=' {{not closed';},
    item=>{item.commands[0].inputs.push({key:'unused',label:'未引用'});},
    item=>{item.commands[0].inputs.push({...item.commands[0].inputs[0]});},
    item=>{item.commands.push({...item.commands[0]});}, item=>{item.commands[0].inputs[0].key='constructor';},
    item=>{item.version='2.0.0-01';}, item=>{item.id='workspace-review';},
  ];
  for(const change of variants) {
    const invalid=structuredClone(pkg);
    invalid.version='2.0.0';change(invalid);
    assert.throws(()=>plugins.install(invalid));
    assert.deepEqual(plugins.snapshot(),baseline);
  }
  assert.throws(()=>plugins.remove('workspace-review'),/内置/);
});

test('commands use current role status, required fields, single-pass substitutions and normalized automation parameters',()=>{
  const store=memoryStore(),plugins=new Plugins({store});
  const pkg=plugins.example();
  plugins.install(pkg);
  const request={pluginId:pkg.id,commandId:'check-delivery'};
  assert.throws(()=>plugins.resolve(request),/交付物/);
  assert.throws(()=>plugins.resolve({...request,values:{target:'a',unrecognized:'drop me'}}),/不支持的字段/);
  const result=plugins.resolve({...request,values:{target:'  {{criteria}} $&  '}});
  assert.match(result.text,/当前项目的 \{\{criteria\}\} \$&，对照 项目现有的验收要求/);
  assert.equal(result.values.target,'{{criteria}} $&');
  assert.equal(result.values.criteria,'项目现有的验收要求');
  assert.equal(result.roleId,'reviewer');
  store.roles.find(role=>role.id==='reviewer').enabled=false;
  assert.throws(()=>plugins.resolve({...request,values:result.values}),/职位不可用/);
  assert.equal(plugins.resolve({...request,values:result.values,roleId:'manager'}).roleId,'manager');
  plugins.toggle(pkg.id,false);
  assert.throws(()=>plugins.resolve({...request,values:result.values,roleId:'manager'}),/已停用/);
  plugins.remove(pkg.id);
  assert.throws(()=>plugins.resolve({...request,values:result.values,roleId:'manager'}),/已卸载/);
});

test('a real workspace restart restores local manifests and disabled built-ins, while uninstall does not reappear',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-plugins-'));
  const file=path.join(dir,'workspace.sqlite');
  let store=new Store(file),plugins=new Plugins({store});
  t.after(()=>{store.close();for(const suffix of ['', '-wal', '-shm'])fs.rmSync(file+suffix,{force:true});fs.rmdirSync(dir);});
  const pkg=plugins.example();
  plugins.install(pkg);plugins.toggle('workspace-review',false);
  store.close();store=new Store(file);plugins=new Plugins({store});
  assert.equal(plugins.snapshot().filter(p=>p.builtin).length,2);
  assert.ok(plugins.snapshot().find(p=>p.id===pkg.id).enabled);
  assert.throws(()=>plugins.resolve({pluginId:'workspace-review',commandId:'review-changes'}),/已停用/);
  plugins.remove(pkg.id);plugins.toggle('workspace-review',true);
  store.close();store=new Store(file);plugins=new Plugins({store});
  assert.ok(!plugins.snapshot().some(p=>p.id===pkg.id));
  assert.equal(plugins.resolve({pluginId:'workspace-review',commandId:'review-changes'}).roleId,'reviewer');
});

test('a storage write failure leaves both dispatch and the published catalog untouched',()=>{
  let events=0;
  const store=memoryStore(),plugins=new Plugins({store,onChange:()=>events++});
  const pkg=plugins.example();
  plugins.install(pkg);
  assert.equal(events,1);
  store.set=()=>{throw new Error('磁盘写入失败');};
  assert.throws(()=>plugins.toggle(pkg.id,false),/磁盘/);
  assert.throws(()=>plugins.remove(pkg.id),/磁盘/);
  assert.equal(events,1);
  assert.equal(plugins.resolve({pluginId:pkg.id,commandId:'check-delivery',values:{target:'README.md'}}).roleId,'reviewer');
});
