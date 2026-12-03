'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {Plugins}=require('../core/plugins.cjs');
const {Workflows}=require('../core/workflows.cjs');
const {ExtensionPacks,normalizePack}=require('../core/extension-packs.cjs');

function profile(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-pack-profile-'));
  const project=path.join(root,'project');fs.mkdirSync(project);
  const db=path.join(root,'workspace.sqlite');
  let store;
  const open=()=>{
    store=new Store(db);
    const plugins=new Plugins({store}),workflows=new Workflows({store});
    const packs=new ExtensionPacks({store,plugins,workflows});
    return {store,plugins,workflows,packs,project};
  };
  t.after(()=>{
    if(store?.db.isOpen) store.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:60});
  });
  return {...open(),reopen(){store.close();return open();}};
}
function plugin(version='1.0.0') {
  return {schemaVersion:1,id:'check',name:'交接核对',version,description:'核对交付文件',commands:[{
    id:'report',name:'查报告',roleId:'reviewer',template:'按版本 '+version+' 核对报告。',inputs:[]
  }]};
}
function flow(version='1.0.0') {
  return {id:'review',name:'复核 '+version,text:'在 {{project}} 检查报告。',steps:[{
    id:'step-1',roleId:'reviewer',roleName:'审查员',kind:'review',access:'read',goal:'按 '+version+' 检查。',dependsOn:[],
  }],acceptance:{replyContains:'已核对'}};
}
const pack=(id='team',version='1.0.0',requires={})=>({schemaVersion:1,kind:'agentdeck-pack',id,name:id,version,description:'团队复用包',
  requires,plugins:[plugin(version)],workflows:[flow(version)]});

test('missing dependencies prevent installation, and a dependency removed after preview prevents dispatch',t=>{
  const {store,plugins,workflows,packs,project}=profile(t);
  const spec=pack('night','1.0.0',{providers:['local-tool'],plugins:[{id:'helper',version:'1.2.0'}]});
  assert.equal(packs.preview(spec).issues.length,2);
  assert.throws(()=>packs.install(spec),/需要 CLI/);
  assert.equal(packs.snapshot().length,0);
  store.set('cliAdaptersV1',[{id:'local-tool',access:['read']}]);
  plugins.install({...plugin('1.2.0'),id:'helper'});
  assert.equal(packs.preview(spec).canInstall,true);
  plugins.toggle('helper',false);
  assert.throws(()=>packs.install(spec),/已启用的插件/);
  plugins.toggle('helper',true);
  packs.install(spec);
  assert.equal(plugins.resolve({pluginId:'night.check',commandId:'report'}).packVersion,'1.0.0');
  assert.equal(workflows.resolve({id:'night.review'},{project}).packId,'night');
  plugins.toggle('helper',false);
  assert.equal(plugins.snapshot().find(item=>item.id==='night.check').enabled,false);
  assert.throws(()=>workflows.resolve({id:'night.review'},{project}),/已启用的插件/);
  assert.throws(()=>plugins.resolve({pluginId:'night.check',commandId:'report'}),/已启用的插件/);
  assert.equal(packs.snapshot()[0].issues.length,1);
});

test('a pinned pack, version history and immutable previously seen releases survive reopening the database',t=>{
  const old=profile(t);
  const first=pack(),second=pack('team','2.0.0');
  old.packs.install(first);
  old.packs.pin('team',true);
  assert.equal(old.packs.preview(second).canInstall,false);
  assert.throws(()=>old.packs.install(second),/锁定/);
  old.packs.pin('team',false);
  old.packs.install(second);
  const next=old.reopen();
  assert.deepEqual(next.packs.snapshot()[0].versions,['1.0.0']);
  assert.equal(next.workflows.resolve({id:'team.review'},{project:next.project}).packVersion,'2.0.0');
  next.packs.rollback('team','1.0.0');
  const current=next.plugins.resolve({pluginId:'team.check',commandId:'report'});
  assert.equal(current.packVersion,'1.0.0');assert.match(current.text,/1\.0\.0/);
  const altered=pack('team','2.0.0');altered.plugins[0].commands[0].template='内容已改';
  assert.throws(()=>next.packs.install(altered),/相同版本/);
  next.packs.rollback('team','2.0.0');
  assert.equal(next.packs.snapshot()[0].version,'2.0.0');
  assert.throws(()=>next.plugins.remove('team.check'),/扩展包/);
  assert.throws(()=>next.workflows.remove('team.review'),/扩展包/);
  assert.deepEqual(next.packs.remove('team').workflows.map(x=>x.id),['team.review']);
  assert.equal(next.packs.snapshot().length,0);
  assert.throws(()=>next.plugins.resolve({pluginId:'team.check',commandId:'report'}));
});

test('updating a dependency identifies affected packs and a restored version makes their entries usable again',t=>{
  const {packs,plugins}=profile(t);
  packs.install(pack('base'));
  const dep=pack('weekly','1.0.0',{packs:[{id:'base',version:'1.0.0'}],plugins:[{id:'base.check',version:'1.0.0'}]});
  packs.install(dep);
  packs.install(pack('plugin-only','1.0.0',{plugins:[{id:'base.check',version:'1.0.0'}]}));
  const next=pack('base','2.0.0');
  assert.deepEqual(packs.preview(next).affected,['weekly','plugin-only']);
  assert.equal(packs.preview(pack('base','2.0.0',{packs:[{id:'weekly',version:'1.0.0'}]})).canInstall,false);
  packs.install(next);
  assert.throws(()=>plugins.resolve({pluginId:'weekly.check',commandId:'report'}),/base/);
  packs.rollback('base','1.0.0');
  assert.equal(plugins.resolve({pluginId:'weekly.check',commandId:'report'}).packVersion,'1.0.0');
});

test('a saved flow exports without private conversation links and bundled content never becomes a separately installed local item',t=>{
  const a=profile(t),b=profile(t);
  const source={threadId:'source-thread',runId:'internal-id'};
  a.store.save({id:source.threadId,project:a.project,runs:[{id:source.runId,prompt:'检查报告',state:'completed',steps:[{
    id:'internal-step',kind:'work',roleId:'reviewer',roleName:'审查员',access:'read',goal:'检查报告',state:'completed',dependsOn:[],output:'已经完成检查。'}]}]});
  a.plugins.install(plugin());
  a.packs.install(pack('sample'));
  const local=a.workflows.save({source,name:'本地复核'});
  assert.equal(a.store.settings.get('workflowsV1').length,1);
  const raw=a.packs.export({id:'share',name:'分享的团队流程',version:'1.1.0',pluginIds:['check'],workflowIds:[local.id]});
  const data=JSON.stringify(raw);
  assert.doesNotMatch(data,/source-thread|internal-id|internal-step|agentdeck-pack-profile-/);
  assert.deepEqual(normalizePack(JSON.parse(data)),raw);
  b.packs.install(raw);
  const imported=b.workflows.resolve({id:'share.'+local.id},{project:b.project});
  assert.equal(imported.project,b.project);assert.equal(imported.steps[0].roleId,'reviewer');assert.equal(imported.packVersion,'1.1.0');
  assert.equal(b.workflows.local().length,0);
  assert.equal(b.plugins.installed.size,0);
});

test('malformed graphs, undocumented permissions and silent plugin ID replacement are rejected',t=>{
  const {packs,plugins}=profile(t);
  const broken=pack();broken.workflows[0].steps[0].dependsOn=['later'];
  assert.throws(()=>packs.install(broken),/依赖/);
  const escaped=pack();escaped.workflows[0].text='在 C:/private/file.md 读取';
  assert.throws(()=>packs.install(escaped),/路径/);
  const writable=pack();writable.workflows[0].steps[0].access='write';
  assert.throws(()=>packs.install(writable),/只读/);
  plugins.install({...plugin(),id:'team.check'});
  assert.throws(()=>packs.install(pack()),/占用/);
  assert.equal(packs.snapshot().length,0);
});
