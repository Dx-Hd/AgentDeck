'use strict';

// A second, real Electron process. Only the synthetic active-tray smoke
// profile may be opened, and the second process must stop before Store().
const {app}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');

try {
  const profile=app.commandLine.getSwitchValue('user-data-dir');
  const root=path.dirname(profile),original=path.join(root,'profile');
  assert.ok(app.commandLine.hasSwitch('background') && app.commandLine.hasSwitch('agentdeck-secondary-smoke'));
  assert.equal(path.dirname(root),path.resolve(os.tmpdir()));
  assert.match(path.basename(root),/^ad-active-tray-[a-f\d]{32}$/);
  assert.ok([original,path.join(root,'profile-alias')].includes(profile));
  assert.equal(profile,process.env.AGENTDECK_DATA_DIR);
  assert.equal(fs.realpathSync.native(root),root);
  assert.equal(fs.realpathSync.native(profile),original);
  const db=path.join(original,'workspace.sqlite');
  assert.equal(fs.realpathSync.native(db),db);
  assert.equal(fs.lstatSync(db).nlink,1);
  const desktop=path.join(process.env.AGENTDECK_SMOKE_APP,'desktop');
  require(path.join(desktop,'core/store.cjs')).Store=class {
    constructor() {app.exit(72);throw new Error('第二个工作台不应接触在途记录');}
  };
  require(path.join(desktop,'main.cjs'));
  if(app.hasSingleInstanceLock()) throw new Error('同一数据目录出现两个实例锁持有人');
} catch(error) {
  console.error(error.message);
  app.exit(71);
}
