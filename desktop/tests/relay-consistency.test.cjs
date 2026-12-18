'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {RelayTransfer}=require('../core/relay-transfer.cjs');
const {directoryId}=require('../core/relay-lock.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

test('an inconsistent ownership index remains read-only and cannot erase a pending packet on restart',async t=>{
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ad-relay-integrity-')));
  const project=path.join(root,'project'),other=path.join(root,'other'),dbFile=path.join(root,'profile.sqlite');
  fs.mkdirSync(project);fs.mkdirSync(other);
  const store=new Store(dbFile),db=store.db;
  const relay={db,store};
  const transport=new RelayTransfer(relay);
  const external=new DatabaseSync(dbFile);
  t.after(async()=>{
    await transport.close();
    external.close();
    store.close();
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(root),/^ad-relay-integrity-[\w-]{6}$/);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  const checked=()=>store.assertProjectAvailable(project);
  const packet=()=>db.prepare("SELECT state, packet FROM relay_transfer_in_v1 WHERE id='transfer'").get();
  const row={id:'transfer',root:project,phase:'outbound'};
  db.prepare('INSERT INTO relay_identity VALUES(?,?)').run(projectTeamKey(project),JSON.stringify({directory:directoryId(project)}));
  db.prepare('INSERT INTO task_relay VALUES(?,?,?,?)').run(row.id,project,row.phase,JSON.stringify(row));
  db.prepare('INSERT INTO relay_transfer_in_v1 VALUES(?,?,?,?,?,?,?,?,?,?)').run(project,row.id,'decline','local','other','peer','digest',1,'pending','protected');
  assert.throws(checked,/只读/);
  for(const phase of ['active','declined','rejected','restored','archived']) {
    external.prepare('UPDATE task_relay SET phase=?').run(phase);
    assert.throws(checked,/不一致.*只读/);
    store.assertProjectAvailable(other);
    const pass=new RelayTransfer(relay);
    assert.equal(packet().state,'pending');
    assert.equal(packet().packet,'protected');
    await pass.close();
  }
  db.prepare("UPDATE task_relay SET root=?, phase='rejected'").run(other);
  assert.throws(checked,/不一致.*只读/);
  assert.throws(()=>store.assertProjectAvailable(other),/不一致.*只读/);
  db.prepare("UPDATE task_relay SET root=?, body='bad json'").run(project);
  assert.throws(checked,/不一致.*只读/);
  const verify=new RelayTransfer(relay);
  assert.equal(packet().packet,'protected');
  await verify.close();
  db.prepare('UPDATE task_relay SET body=?').run(JSON.stringify({...row,phase:'rejected'}));
  checked();
  const reconciled=new RelayTransfer(relay);
  assert.equal(packet().state,'consumed');
  assert.equal(packet().packet,null);
  await reconciled.close();
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

function projectionFixture(t,{phase='outbound',identity=true}={}) {
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ad-relay-projection-')));
  const parent=path.join(root,'registered'),project=path.join(parent,'Project');
  const nested=path.join(project,'History'),other=path.join(root,'another');
  fs.mkdirSync(nested,{recursive:true});
  fs.mkdirSync(other);
  const dbFile=path.join(root,'profile.sqlite');
  const app={root,parent,project,nested,other,store:new Store(dbFile)};
  t.after(async()=>{
    await app.engine?.stop();
    app.store.close();
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(root),/^ad-relay-projection-[\w-]{6}$/);
    assert.equal(fs.realpathSync.native(root),root);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  app.restart=()=>{
    app.store.close();
    app.store=new Store(dbFile);
  };
  const {db}=app.store;
  if(identity) db.prepare('INSERT INTO relay_identity VALUES(?,?)')
    .run(projectTeamKey(project),JSON.stringify({directory:directoryId(project)}));
  const row={id:'handoff',root:project,phase,packet:'private-packet'};
  db.prepare('INSERT INTO task_relay VALUES(?,?,?,?)').run(row.id,project,phase,JSON.stringify(row));
  return app;
}

for(const phase of ['outbound','active']) test('交接状态投影 · 原目录被替换、移动及移回 · '+phase,t=>{
  const app=projectionFixture(t,{phase});
  const {root,project,nested,other}=app;
  const moved=path.join(root,'moved'),child=path.join(moved,'History'),spare=path.join(root,'spare');
  const states=()=>app.store.relayLock.projectStates([project,moved,child,other]);
  const current=()=>phase==='active'?app.store.assertProjectAvailable(project):
    assert.throws(()=>app.store.assertProjectAvailable(project),/只读/);
  const original=directoryId(project);
  current();
  assert.deepEqual(states(),{[projectTeamKey(project)]:phase});
  fs.renameSync(project,moved);
  const displaced=states();
  for(const dir of [moved,child]) assert.throws(()=>app.store.assertProjectAvailable(dir),/只读/);
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project,'keep.txt'),'独立目录',{flag:'wx'});
  assert.equal(directoryId(moved),original);
  for(const dir of [project,moved,child]) assert.throws(()=>app.store.assertProjectAvailable(dir),/只读/);
  const replaced=states();
  app.restart();
  const reopened=states();
  fs.renameSync(project,spare);
  fs.renameSync(moved,project);
  assert.equal(directoryId(project),original);
  assert.equal(fs.readFileSync(path.join(spare,'keep.txt'),'utf8'),'独立目录');
  current();
  const restored=app.store.relayLock.projectStates([project,nested,moved,child,other,spare]);
  assert.deepEqual(restored,{[projectTeamKey(project)]:phase,[projectTeamKey(nested)]:phase==='active'?'related':'outbound'});
  const review=Object.fromEntries([project,moved,child].map(dir=>[projectTeamKey(dir),'review']));
  assert.deepEqual(replaced,review);
  assert.deepEqual(displaced,review);
  assert.deepEqual(reopened,review);
});

test('交接状态投影 · 冻结记录缺少目录身份时提示核对，不创建身份',t=>{
  const {store,project,other}=projectionFixture(t,{identity:false});
  assert.throws(()=>store.assertProjectAvailable(project),/只读/);
  const states=store.relayLock.projectStates([project,other]);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM relay_identity').get().n,0);
  assert.deepEqual(states,{[projectTeamKey(project)]:'review'});
});

test('交接状态投影 · 旧库未登记的历史子项目与真实父目录按项目键显示冻结',t=>{
  const app=projectionFixture(t);
  const {parent,project,nested,other}=app;
  app.store.set('project',project);
  app.store.save({id:'legacy',title:'历史对话',project:nested,createdAt:1,updatedAt:2,
    runs:[{id:'old-run',state:'completed',prompt:'原任务正文',createdAt:1,finishedAt:2,
      steps:[{id:'step',kind:'work',roleId:'developer',access:'read',state:'completed'}]}]});
  app.restart();
  const {store}=app;
  const engine=app.engine=new Engine(store,{});
  assert.equal(store.settings.has('selectedProjectsV1'),false);
  assert.deepEqual(store.selectedProjects,[project]);
  for(const dir of [parent,project,nested]) assert.throws(()=>store.assertProjectAvailable(dir),/只读/);
  store.assertProjectAvailable(other);
  assert.deepEqual(store.relayLock.projectStates([parent,project,nested,other]),
    Object.fromEntries([parent,project,nested].map(dir=>[projectTeamKey(dir),'outbound'])));
  const expected={[projectTeamKey(project)]:'outbound',[projectTeamKey(nested)]:'outbound'};
  const owners={};
  assert.deepEqual(engine.relayStates(owners),expected);
  assert.deepEqual(owners,{[projectTeamKey(nested)]:project});
  assert.deepEqual(engine.relayStates(),expected);
  assert.ok(engine.threadIndex().some(item=>item.project===nested));
  assert.deepEqual(store.selectedProjects,[project]);
});
