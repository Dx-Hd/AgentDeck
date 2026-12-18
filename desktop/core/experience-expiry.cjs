'use strict';

const {createHash}=require('node:crypto');
const fs=require('node:fs');

// Remember only the identity of an expired version. Never rewrite the
// confirmed expiry, source, body, or reference history during a read.
class ExperienceExpiry {
  constructor(db) {
    db.exec('CREATE TABLE IF NOT EXISTS experience_expired_v1 (token TEXT PRIMARY KEY) WITHOUT ROWID');
    this.db=db;
    this.has=db.prepare('SELECT 1 FROM experience_expired_v1 WHERE token=?');
    this.save=db.prepare('INSERT INTO experience_expired_v1(token) VALUES(?) ON CONFLICT DO NOTHING');
    this.file=db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get().file;
    this.pending=new Set();
    this.backed=new Set();
  }
  // Reuse the time of the actual decision. A query that returned just
  // before expiry must not let a later rejection go unrecorded.
  expired(row,now=Date.now()) {
    if(!row || row.retiredAt!==null || row.expiresAt===null) return false;
    if(!row.expired && now>=row.expiresAt) this.inspect(row,now);
    return row.expired===true;
  }
  inspect(row,now) {
    if(!row || row.retiredAt!==null || row.expiresAt===null) return row;
    const {id,version,expiresAt}=row;
    if(!Number.isSafeInteger(expiresAt) || expiresAt<1 || expiresAt>8640000000000000)
      return Object.assign(row,{expired:true});
    const token=createHash('sha256').update(JSON.stringify([id,version,expiresAt])).digest('hex');
    if(this.pending.has(token) || this.backed.has(token) || this.has.get(token)) return Object.assign(row,{expired:true});
    if((now ?? Date.now())<expiresAt) {
      if(!this.file) return row;
      try {
        if(!fs.lstatSync(this.marker(token),{throwIfNoEntry:false})) return row;
      } catch {
        throw new Error('无法核对经验有效期，请检查工作台数据目录。');
      }
    }
    this.pending.add(token);
    if(!this.collecting) this.flush();
    return Object.assign(row,{expired:true});
  }
  marker(token) {return this.file+'.experience-'+token+'.expired';}
  // A dispatch can check hundreds of notes and their origins. The outer
  // synchronous read must persist all observed cutoffs before returning.
  collect(read) {
    if(this.collecting) return read();
    this.collecting=true;
    try {return read();}
    finally {this.collecting=false;this.flush();}
  }
  writePending() {
    for(const token of this.pending) {
      this.save.run(token);
      if(!this.has.get(token)) throw new Error('无法核对经验有效期。');
    }
  }
  committed() {this.pending.clear();}
  flush(closing=false) {
    // A marker is already durable. Do not wait on the same writer again
    // for every read. Give one final batch a chance to consolidate it.
    if(closing) for(const token of this.backed) this.pending.add(token);
    if(!this.pending.size) return;
    if(!this.db.isTransaction) {
      try {
        // Upgrade a read snapshot, without changing the connection's busy
        // timeout for ordinary edits. A busy upgrade uses the marker below.
        this.db.exec('BEGIN DEFERRED; SELECT token FROM experience_expired_v1 LIMIT 1');
        this.writePending();
        this.db.exec('COMMIT');
        this.committed();
        return;
      } catch {
        if(this.db.isTransaction) this.db.exec('ROLLBACK');
      }
    }
    // A different writer or a transaction that could still roll back must
    // not allow a second workbench to reuse an expired version.
    if(!this.file) return;
    for(const token of this.pending) {
      try {
        const fd=fs.openSync(this.marker(token),'wx',0o600);
        try {fs.fsyncSync(fd);}
        finally {fs.closeSync(fd);}
      } catch(error) {
        if(error.code!=='EEXIST') continue;
      }
      this.backed.add(token);
      this.pending.delete(token);
    }
    if(this.pending.size) throw new Error('无法保存已过期经验的状态，请检查工作台存储。');
  }
}

module.exports={ExperienceExpiry};
