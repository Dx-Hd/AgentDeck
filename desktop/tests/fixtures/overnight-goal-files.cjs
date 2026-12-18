'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {digest,identity}=require('./overnight-goal-record.cjs');
const stamp=file=>identity(fs.lstatSync(file,{bigint:true}));

function allowed(relative,directory,timed) {
  const project=timed?'project':'fixture';
  if(/^\w+\.sqlite(?:-shm|-wal)?$/.test(relative))
    return !directory && relative.split('.')[0]===(timed?'jobs':'workspace');
  if(!directory && relative.startsWith(project+'/'))
    return [project+'/title.txt',project+'/check.test.cjs'].includes(relative);
  if(directory) return !relative || [project,'proposal-workspaces','proposal-workspaces/locks',
    'proposal-workspaces/transactions'].includes(relative) ||
    /^proposal-workspaces\/[a-f0-9]{64}(?:\/(?:project|base-text))?$/.test(relative);
  return /^proposal-workspaces\/[a-f0-9]{64}\/project\/(?:title\.txt|check\.test\.cjs)$/.test(relative) ||
    /^proposal-workspaces\/locks\/(?:goal|draft)-[a-f0-9]{64}\.sqlite$/.test(relative) ||
    /^proposal-workspaces\/[a-f0-9]{64}\/(?:manifest\.json|base-text\/[a-f0-9]{64})$/.test(relative);
}

// No caller can supply a workspace. Freeze identities and bytes before the
// long wait, including the test and the current version of the repair draft.
function inventory(f) {
  const temp=fs.realpathSync.native(os.tmpdir());
  const timed=path.basename(f.root)==='lab';
  if(timed) {
    const dir=path.dirname(f.root);
    assert.equal(path.dirname(dir),temp);
    assert.match(path.basename(dir),/^ad-timed-check-[\w-]{6}$/);
    assert.equal(fs.realpathSync.native(dir),dir);
  } else {
    assert.equal(path.dirname(f.root),temp);
    assert.match(path.basename(f.root),/^ad-long-goal-[\w-]{6}$/);
  }
  assert.equal(fs.realpathSync.native(f.root),f.root);
  const items=[];
  function visit(folder,depth) {
    assert.ok(depth<6 && items.length<100);
    const stat=fs.lstatSync(folder,{bigint:true});
    const directory=stat.isDirectory();
    assert.ok(!stat.isSymbolicLink() && (directory || stat.isFile() && stat.nlink===1n));
    const relative=path.relative(f.root,folder).split(path.sep).join('/');
    assert.ok(allowed(relative,directory,timed),'隔离目录出现未登记内容，已保留现场。');
    const sqlite=/\.sqlite(?:-shm|-wal)?$/.test(relative);
    assert.ok(directory || stat.size<16n*1024n*1024n);
    items.push({file:folder,directory,id:identity(stat),hash:directory || sqlite?null:digest(fs.readFileSync(folder))});
    if(directory) for(const child of fs.readdirSync(folder).sort()) visit(path.join(folder,child),depth+1);
  }
  visit(f.root,0);
  for(const [file,id] of f.guards) assert.equal(stamp(file),id);
  return items;
}

function clean(f) {
  assert.ok(f.closed===true);
  for(const row of inventory(f).reverse()) {
    assert.equal(fs.realpathSync.native(row.file),row.file);
    assert.equal(stamp(row.file),row.id);
    if(row.directory) fs.rmdirSync(row.file);
    else {
      if(row.hash) assert.equal(digest(fs.readFileSync(row.file)),row.hash);
      fs.unlinkSync(row.file);
    }
  }
}

module.exports={inventory,clean,stamp};
