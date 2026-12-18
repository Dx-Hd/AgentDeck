'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {workbenchFeatures}=require('../core/workbench-features.cjs');

function setup(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-caps-'));
  const daily=path.join(root,'daily'),lab=path.join(root,'lab');
  for(const dir of [daily,lab,path.join(daily,'child')]) fs.mkdirSync(dir);
  t.after(()=>{
    assert.equal(fs.realpathSync.native(root),root);
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(root),/^ad-caps-[\w-]{6}$/);
    fs.rmSync(root,{recursive:true,maxRetries:3});
  });
  const flags=(dataDir,configured=dataDir,requested='1')=>workbenchFeatures(dataDir,daily,
    {AGENTDECK_RELAY_TRIAL:requested,AGENTDECK_DATA_DIR:configured});
  return {root,daily,lab,flags};
}

test('日常模式的设备、长期目标、自动联网和移动增强保持独立，项目记录不提供开启权限',t=>{
  const {root,daily,lab,flags}=setup(t);
  const standard=workbenchFeatures(daily,daily,{});
  assert.equal(Object.isFrozen(standard),true);
  assert.deepEqual([standard.handoff,standard.eventSync,standard.mobile],[false,false,false]);
  assert.equal(standard.longGoals,true);
  assert.equal(standard.publicEventSync,true);
  assert.equal(standard.projectHandoff,true);
  assert.equal(standard.iphoneSharing,true);
  for(const dir of [root,daily,path.join(daily,'child'),path.join(root,'missing'),'relative'])
    assert.deepEqual(flags(dir),standard);
  assert.deepEqual(flags(lab,daily),standard);
  assert.deepEqual(flags(lab,'','1'),standard);
  assert.deepEqual(flags(lab,lab,'true'),standard);
  assert.deepEqual(flags(lab,lab,'0'),standard);
  assert.deepEqual(workbenchFeatures(lab,daily,{AGENTDECK_RELAY_TRIAL:'1',AGENTDECK_DATA_DIR:lab},true),standard);
  assert.deepEqual(flags(lab),{handoff:true,projectHandoff:true,experience:true,longGoals:true,eventSync:true,publicEventSync:true,projectOverview:true,mobile:true,iphoneSharing:true});
  assert.throws(()=>{standard.handoff=true;});
});

test('指向常用资料目录的别名及共用的数据库或日志文件不能成为隔离配置',t=>{
  const {root,daily,lab,flags}=setup(t);
  const standard=workbenchFeatures(daily,daily,{});
  const alias=path.join(root,'other');
  fs.symlinkSync(daily,alias,process.platform==='win32'?'junction':'dir');
  try {
    assert.deepEqual(flags(alias),standard);
    assert.deepEqual(flags(path.join(alias,'child')),standard);
  } finally {fs.unlinkSync(alias);}
  for(const suffix of ['','-journal','-shm','-wal']) {
    const file='workspace.sqlite'+suffix;
    const source=path.join(daily,file),link=path.join(lab,file);
    fs.writeFileSync(source,'synthetic',{flag:'wx'});
    fs.linkSync(source,link);
    assert.deepEqual(flags(lab),standard);
    fs.unlinkSync(link);
    assert.equal(fs.readFileSync(source,'utf8'),'synthetic');
    fs.writeFileSync(link,'separate',{flag:'wx'});
    assert.equal(flags(lab).handoff,true);
  }
});
