'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {developmentWorkspace:workspace}=require('./proposal-workspace.cjs');
const {sha,rootIdentity,inventory,scan,entry,checkNames,maxFiles}=require('./relay-files-git.cjs');

const failure='交接恢复记录或文件已变化，已保留现场。请核对原项目、Git 暂存区和暂存目录。';
const ensure=condition=>{if(!condition) throw new Error(failure);};
const snapshotDigest=({base,files})=>sha(JSON.stringify({base,files}));
const info=value=>value?{identity:value.identity,hash:value.hash,mode:value.mode}:null;
const matches=(actual,expected)=>!actual?!expected:expected && actual.hash===expected.hash &&
  (!expected.identity || actual.identity===expected.identity) && actual.mode===expected.mode;
const paths=(file,index)=>({file,backup:index+'.old',pending:index+'.new'});

// The recovery log lives beside the ownership record in SQLite. Files in the
// untrusted project never get to supply a recovery path or a list of operations.
class RelayJournal {
  constructor(db,row) {
    this.db=db;
    this.row=row;
    this.record=null;
    db.exec('CREATE TABLE IF NOT EXISTS relay_install_v1 (id TEXT PRIMARY KEY, digest TEXT NOT NULL, body TEXT NOT NULL)');
  }
  binding() {
    const {id,root,phase,offer,receipt}=this.row;
    const current=this.db.prepare('SELECT phase,root FROM task_relay WHERE id=?').get(id);
    ensure(current?.root===root && current.phase===phase && ['installing','restoring'].includes(phase));
    return sha(JSON.stringify([id,root,phase,offer,receipt]));
  }
  checkpoint(phase,stage,stageId,snapshot,operations) {
    const rows=operations.map(({file,before,prepared,next,mode})=>({
      file,before:info(before),after:info(prepared) || (next.content===null?null:{hash:next.sha256,mode}),
    }));
    const body=JSON.stringify({binding:this.binding(),phase,stage:path.basename(stage),stageId,identity:snapshot.identity,
      base:snapshot.base,indexHash:snapshot.indexHash,prior:snapshotDigest(snapshot),rows});
    const id=this.row.id,digest=sha(body),prior=this.record;
    if(phase==='preparing') {
      ensure(!prior && this.db.prepare('INSERT OR IGNORE INTO relay_install_v1 VALUES(?,?,?)').run(id,digest,body).changes===1);
    } else ensure(prior && this.db.prepare('UPDATE relay_install_v1 SET digest=?,body=? WHERE id=? AND digest=? AND body=?')
      .run(digest,body,id,prior.digest,prior.body).changes===1);
    this.record={digest,body};
  }
  clear() {
    // A rejected first checkpoint never owned the other transaction's row.
    if(!this.record) return;
    this.binding();
    ensure(this.db.prepare('DELETE FROM relay_install_v1 WHERE id=? AND digest=? AND body=?')
      .run(this.row.id,this.record.digest,this.record.body).changes===1);
    this.record=null;
  }
  async recover(expectedDigest) {
    const record=this.db.prepare('SELECT digest,body FROM relay_install_v1 WHERE id=?').get(this.row.id);
    if(!record) return;
    ensure(sha(record.body)===record.digest);
    this.record=record;
    const data=JSON.parse(record.body);
    const root=this.row.root;
    ensure(data.binding===this.binding() && ['preparing','applying','committed'].includes(data.phase) &&
      /^\.agentdeck-relay-[\w-]{6}$/.test(data.stage) && data.base===this.row.base &&
      Array.isArray(data.rows) && data.rows.length<=2*maxFiles);
    const names=new Set(data.rows.map(row=>row.file));
    ensure(names.size===data.rows.length);
    checkNames(names);
    for(const file of names) entry(file,'delete',null);
    const stage=path.join(root,data.stage);
    const committed=data.phase==='committed';
    const same=this.db.prepare('SELECT 1 FROM relay_install_v1 WHERE id=? AND digest=? AND body=?');
    const guard=async()=>{
      this.binding();
      await rootIdentity(root,data.identity);
      const state=await workspace.statAt(stage);
      ensure(state?.isDirectory() && !state.isSymbolicLink() && workspace.identity(state)===data.stageId &&
        !path.relative(stage,await fs.realpath(stage)));
      ensure(same.get(this.row.id,record.digest,record.body));
    };
    const base=await inventory(root,data.identity,data.stage);
    ensure(base.base===data.base && base.indexHash===data.indexHash);
    const verify=async()=>{
      const state=await scan(root,data.identity,data.stage);
      ensure(state.indexHash===data.indexHash && snapshotDigest(state)===(committed?expectedDigest:data.prior));
    };
    if(!await workspace.statAt(stage)) {
      await verify();
      this.clear();
      return;
    }
    await guard();
    const known=new Set();
    const inspect=async(row,index)=>{
      const {file,backup,pending}=paths(row.file,index);
      known.add(backup);known.add(pending);
      const [target,old,next]=await Promise.all([workspace.readRegular(root,file),
        workspace.readRegular(stage,backup),workspace.readRegular(stage,pending)]);
      if(old) ensure(matches(old,row.before));
      if(next) ensure(matches(next,row.after));
      if(committed) ensure(matches(target,row.after) && !next);
      else if(data.phase==='preparing') ensure(matches(target,row.before) && !old);
      else {
        if(target) ensure(matches(target,row.before) || matches(target,row.after));
        if(row.before) ensure(old || matches(target,row.before));
      }
      const present=[target,old,next].filter(Boolean);
      for(const item of present)
        ensure(item.links===BigInt(present.filter(other=>other.identity===item.identity).length));
      return {target,old,next,file,backup,pending};
    };
    // Preflight every path before touching any. Rollback can itself be interrupted:
    // the two names of a hard link must refer to exactly the logged inode.
    for(const [index,row] of data.rows.entries()) await inspect(row,index);
    ensure((await fs.readdir(stage)).every(file=>known.has(file)));
    if(!committed) {
      for(let i=data.rows.length-1;i>=0;i--) {
        await guard();
        const row=data.rows[i];
        const {target,old,next,file,backup,pending}=await inspect(row,i);
        const dest=path.join(root,file);
        if(target && matches(target,row.after)) {
          if(next) await fs.unlink(dest);
          else await fs.rename(dest,path.join(stage,pending));
        }
        if(old) {
          if(!matches(target,row.before)) await fs.link(path.join(stage,backup),dest);
          const checked=await inspect(row,i);
          ensure(matches(checked.target,row.before));
          await fs.unlink(path.join(stage,backup));
        }
      }
    }
    await verify();
    for(const [index,row] of data.rows.entries()) {
      await guard();
      const files=await inspect(row,index);
      ensure(matches(files.target,committed?row.after:row.before));
      if(files.old) await fs.unlink(path.join(stage,files.backup));
      if(files.next) await fs.unlink(path.join(stage,files.pending));
    }
    await guard();
    await fs.rmdir(stage);
    this.clear();
  }
}

module.exports={RelayJournal};
