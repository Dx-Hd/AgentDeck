'use strict';

const {createHash,randomBytes}=require('node:crypto');

const digest=value=>createHash('sha256').update(value).digest('hex');
const sizeThreshold=256*1024;
const active=run=>run?.state==='running' || run?.state==='queued';
function stableFields({runs,updatedAt,sessionContexts,...fields}) {
  return JSON.stringify(fields);
}
function staleThread() {
  return Object.assign(new Error('对话已被其他工作台更新，已停止覆盖。请核对文件和新记录，关闭重复的工作台后重新打开。'),{code:'STALE_THREAD'});
}

// Full saves stay in the original table. While a long conversation streams,
// journal only the active round. The head token changes in the same SQLite
// transaction, so a search reader sees either the old or the new pair.
function decodeThread(row) {
  if(!row) return null;
  const thread=JSON.parse(row.body);
  if(row.patch==null) return thread;
  const patch=JSON.parse(row.patch);
  const run=thread.runs.at(-1);
  if(digest(row.patch)!==row.stamp || patch.id!==thread.id || patch.count!==thread.runs.length ||
      patch.project!==thread.project || !active(run) || !active(patch.run) || patch.run.id!==run.id)
    throw new Error('长对话进度与原轮次不匹配。请保留本机数据库并核对恢复记录。');
  thread.updatedAt=patch.updatedAt;
  thread.runs[thread.runs.length-1]=patch.run;
  if(Object.hasOwn(patch,'sessionContexts')) thread.sessionContexts=patch.sessionContexts;
  else if(patch.clearSessions===true) delete thread.sessionContexts;
  return thread;
}

function archivedReader(db) {
  const hasJournal=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='thread_stream_v1'").get();
  const stmt=db.prepare(hasJournal?
    'SELECT t.body,s.patch,s.stamp FROM threads t LEFT JOIN thread_stream_v1 s ON t.id=s.id WHERE t.id=?':
    'SELECT body FROM threads WHERE id=?');
  return id=>decodeThread(stmt.get(id));
}

class StreamJournal {
  constructor(db,interruptRun) {
    this.db=db;
    this.large=new Map();
    this.versions=new WeakMap();
    this.known=new Map();
    db.exec('CREATE TABLE IF NOT EXISTS thread_stream_v1 (id TEXT PRIMARY KEY, patch TEXT NOT NULL, stamp TEXT NOT NULL);' +
      'CREATE TRIGGER IF NOT EXISTS stream_replace AFTER UPDATE ON threads BEGIN DELETE FROM thread_stream_v1 WHERE id=OLD.id; END;' +
      'CREATE TRIGGER IF NOT EXISTS stream_remove AFTER DELETE ON threads BEGIN DELETE FROM thread_stream_v1 WHERE id=OLD.id; END;'+
      'CREATE TRIGGER IF NOT EXISTS stream_insert AFTER INSERT ON threads BEGIN DELETE FROM thread_stream_v1 WHERE id=NEW.id; END;');
    // Importers may deliberately delete and recreate an ID using this connection.
    // A deletion from another client never creates this connection-local marker.
    db.exec('CREATE TEMP TABLE IF NOT EXISTS removed_threads_local(id TEXT PRIMARY KEY);'+
      'CREATE TEMP TRIGGER IF NOT EXISTS thread_removed_here AFTER DELETE ON main.threads BEGIN INSERT OR REPLACE INTO removed_threads_local VALUES(OLD.id); END;'+
      'CREATE TEMP TRIGGER IF NOT EXISTS thread_created_here AFTER INSERT ON main.threads BEGIN DELETE FROM removed_threads_local WHERE id=NEW.id; END;');
    this.removedHere=db.prepare('SELECT 1 FROM removed_threads_local WHERE id=?');
    this.read=archivedReader(db);
    this.readToken=db.prepare('SELECT revision FROM history_search_revisions WHERE id=?');
    this.change=db.prepare('UPDATE history_search_revisions SET revision=? WHERE id=? AND revision=?');
    this.put=db.prepare('INSERT INTO thread_stream_v1 VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET patch=excluded.patch,stamp=excluded.stamp');
    // Recover before normal Store interruption handling runs. Never replay a CLI request.
    const pending=db.prepare('SELECT s.id,s.stamp,r.revision FROM thread_stream_v1 s '+
      'LEFT JOIN history_search_revisions r ON r.id=s.id ORDER BY s.id');
    const startup=pending.all();
    if(startup.length) {
      db.exec('BEGIN IMMEDIATE');
      try {
        // A stream that changed while waiting for the lock still has a
        // writer. Do not interrupt that writer or partially recover a batch.
        const locked=pending.all();
        if(locked.length!==startup.length || locked.some(({id,stamp,revision},index)=>{
          const saved=startup[index];
          return id!==saved.id || stamp!==saved.stamp || revision!==saved.revision;
        })) throw staleThread();
        const write=db.prepare('UPDATE threads SET body=? WHERE id=?');
        for(const {id} of locked) {
          const thread=this.read(id);
          if(!thread) continue;
          if(thread.id!==id) throw new Error('长对话进度与原对话不匹配。请保留本机数据库并核对恢复记录。');
          // Publish the validated patch and the interrupted state together.
          // Store still checks every other round and any outstanding repairs.
          interruptRun?.(thread.runs.at(-1));
          write.run(JSON.stringify(thread),id);
        }
        db.exec('COMMIT');
      } catch(error) {
        if(db.isTransaction) db.exec('ROLLBACK');
        throw error;
      }
    }
  }
  observe(thread,revision) {
    if(thread && revision) this.versions.set(thread,{id:thread.id,revision});
    return thread;
  }
  sameArchive(id,revision) {
    // A writer may recreate a locally deleted ID. Reusing a previous read
    // requires an existing, unchanged full row and no pending stream patch.
    if(!revision || this.known.get(id)!==revision) return false;
    this.archiveVersion ||= this.db.prepare('SELECT 1 FROM threads t JOIN history_search_revisions r ON r.id=t.id '+
      'WHERE t.id=? AND r.revision=? AND NOT EXISTS (SELECT 1 FROM thread_stream_v1 s WHERE s.id=t.id)');
    return !!this.archiveVersion.get(id,revision);
  }
  load(id) {
    // Observe the body and token in one snapshot, even when materialising a cached head.
    if(!this.loaded) {
      const utf8=this.db.prepare('PRAGMA encoding').get().encoding==='UTF-8';
      const body=utf8?'CAST(t.body AS BLOB)':'t.body';
      this.loaded=this.db.prepare('SELECT '+body+' AS body,s.patch,s.stamp,r.revision FROM threads t '+
        'LEFT JOIN thread_stream_v1 s ON t.id=s.id JOIN history_search_revisions r ON t.id=r.id WHERE t.id=?');
    }
    const row=this.loaded.get(id);
    if(row?.body instanceof Uint8Array) row.body=Buffer.from(row.body.buffer,row.body.byteOffset,row.body.byteLength).toString('utf8');
    return this.observe(decodeThread(row),row?.revision);
  }
  assertCurrent(thread) {
    const seen=this.versions.get(thread);
    const token=this.readToken.get(thread.id)?.revision;
    if(seen && (thread.id!==seen.id || token!==seen.revision)) throw staleThread();
    if(!seen && token!==this.known.get(thread.id) && (token || !this.removedHere.get(thread.id))) throw staleThread();
  }
  assertSet(threads) {
    // Per-row checks cannot observe a conversation inserted after startup.
    // Read only indexed identities, including missing revision rows, in one
    // SQLite snapshot. A caller changing ownership holds BEGIN IMMEDIATE.
    this.list ||= this.db.prepare('SELECT t.id,r.revision FROM threads t LEFT JOIN history_search_revisions r ON r.id=t.id');
    const rows=this.list.all();
    if(rows.length!==threads.size || rows.some(({id,revision})=>!revision || !threads.has(id) || this.known.get(id)!==revision))
      throw staleThread();
  }
  full(thread,write,beforeWrite) {
    const body=JSON.stringify(thread);
    const own=!this.db.isTransaction;
    let revision;
    if(own) this.db.exec('BEGIN IMMEDIATE');
    try {
      // The final answer, cancellation and shutdown must honour the same token
      // as streaming writes. A stale object can never adopt a new token by retrying.
      this.assertCurrent(thread);
      beforeWrite?.();
      write.run(thread.id,body);
      revision=this.readToken.get(thread.id)?.revision;
      if(!revision) throw new Error('无法核验对话保存版本。');
      if(own) this.db.exec('COMMIT');
    } catch(error) {
      if(own && this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    this.observe(thread,revision);
    this.known.set(thread.id,revision);
    const run=thread.runs?.at(-1);
    // A previous verification can still append logs between its start and
    // finish saves. A last-run patch cannot capture those in-flight writes.
    if(body.length<sizeThreshold || !active(run) || thread.runs.length<2 || run.parallel || run.goal || run.namedDraft || run.proposalId ||
        thread.runs.some((prior,index)=>index<thread.runs.length-1 &&
          (active(prior) || prior.verifications?.some(record=>record?.state==='running')))) {
      this.large.delete(thread.id);
    } else {
      this.large.set(thread.id,{thread,run,runId:run.id,count:thread.runs.length,project:thread.project,
        fields:stableFields(thread),revision});
    }
    return revision;
  }
  append(thread,streams,checkpoint) {
    const item=this.large.get(thread.id);
    if(!item?.revision || item.thread!==thread || item.run!==thread.runs.at(-1) || thread.runs.length!==item.count ||
        thread.project!==item.project || item.run.id!==item.runId || !active(item.run) || this.db.isTransaction ||
        stableFields(thread)!==item.fields) return false;
    if(checkpoint) {
      if(streams || checkpoint!==item.run || checkpoint.source || checkpoint.parallel || checkpoint.namedDraft ||
          checkpoint.goal || checkpoint.workflow || checkpoint.proposalId || checkpoint.relayPause || checkpoint.recovery) return false;
    } else if(!streams?.length ||
        !streams.every(ref=>ref.runId===item.run.id && item.run.steps.some(step=>step.id===ref.stepId))) return false;
    const patch=JSON.stringify({id:thread.id,count:item.count,project:item.project,updatedAt:thread.updatedAt,
      run:item.run,sessionContexts:thread.sessionContexts,clearSessions:thread.sessionContexts===undefined});
    const revision=randomBytes(16).toString('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if(!this.change.run(revision,thread.id,item.revision).changes)
        throw staleThread();
      this.put.run(thread.id,patch,digest(patch));
      this.db.exec('COMMIT');
      item.revision=revision;
      this.observe(thread,revision);
      this.known.set(thread.id,revision);
    } catch(error) {
      if(this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
    return true;
  }
}

// Only closed, ordinary conversations with no startup repair work are eligible.
// A stale, missing or malformed index is ignored; the source is always threads.body.
function archivable(thread) {
  return !thread.visualEdits?.length && !Object.values(thread.sessionContexts || {}).some(row=>row?.compaction?.state==='running') &&
    Array.isArray(thread.runs) && thread.runs.length && thread.runs.every(run=>run.state==='completed' &&
      !run.relayPause && !run.goal && !run.recovery && !run.namedDraft && !run.parallel && !run.proposalId &&
      !run.requiredTest && !run.deliveryCheckPending && (!run.acceptance || run.deliveryChecks?.length) &&
      !run.source && !run.workflow && !run.verifications?.some(record=>record?.state==='running' || record?.reviewContinuation?.state==='pending') &&
      Array.isArray(run.steps) && run.steps.every(step=>step.state==='completed' &&
        !step.unverifiedFileChanges?.length && !step.attemptHistory?.some(attempt=>attempt.unverifiedFileChanges?.length)));
}

class ThreadHeaders {
  constructor(db) {
    this.db=db;
    db.exec('CREATE TABLE IF NOT EXISTS thread_heads_v1 (id TEXT PRIMARY KEY, revision TEXT NOT NULL, summary TEXT NOT NULL, stamp TEXT NOT NULL);'+
      'CREATE TRIGGER IF NOT EXISTS thread_heads_removed AFTER DELETE ON threads BEGIN DELETE FROM thread_heads_v1 WHERE id=OLD.id; END;'+
      'CREATE TRIGGER IF NOT EXISTS thread_heads_changed AFTER UPDATE ON threads BEGIN DELETE FROM thread_heads_v1 WHERE id=OLD.id; END;');
    this.cache=db.prepare('INSERT OR REPLACE INTO thread_heads_v1 SELECT id,revision,?,? FROM history_search_revisions WHERE id=? AND revision=?');
    this.token=db.prepare('SELECT revision FROM history_search_revisions WHERE id=?');
    this.queue=new Map();
  }
  *rows() {
    // The native Buffer decoder avoids one large string conversion for each
    // uncached UTF-8 row. Other database encodings keep SQLite's text decoder.
    const utf8=this.db.prepare('PRAGMA encoding').get().encoding==='UTF-8';
    const body=utf8?'CAST(t.body AS BLOB)':'t.body';
    const cached=this.db.prepare('SELECT 1 FROM thread_heads_v1 LIMIT 1').get();
    this.initial=!cached;
    // Journal recovery finished before the sidebar scan. If a different
    // writer has since published a patch, t.body is older than r.revision.
    // Read the signal in the same snapshot and leave the active writer alone.
    const head='SELECT t.id,r.revision,EXISTS(SELECT 1 FROM thread_stream_v1 s WHERE s.id=t.id) AS pending,';
    const sql=cached?head+'h.summary,h.stamp,CASE WHEN h.id IS NULL THEN '+body+' END AS body '+
      'FROM threads t LEFT JOIN history_search_revisions r ON r.id=t.id '+
      'LEFT JOIN thread_heads_v1 h ON h.id=t.id AND h.revision=r.revision':
      head+body+' AS body FROM threads t LEFT JOIN history_search_revisions r ON r.id=t.id';
    for(const row of this.db.prepare(sql).iterate()) {
      if(row.pending) throw staleThread();
      if(utf8 && row.body!=null) row.body=Buffer.from(row.body.buffer,row.body.byteOffset,row.body.byteLength).toString('utf8');
      yield row;
    }
  }
  validated({summary,stamp,id,revision}) {
    if(!summary || digest(JSON.stringify([id,revision,summary]))!==stamp) return null;
    try {
      const row=JSON.parse(summary);
      return row.id===id && row.active===false && row.latestRunState==='completed'?row:null;
    } catch {return null;}
  }
  schedule(thread,revision) {
    const id=thread.id;
    if(!archivable(thread)) {this.queue.delete(id);return;}
    if(revision===undefined) revision=this.token.get(id)?.revision;
    if(!revision) return;
    const {summarize}=require('./history-projection.cjs');
    const row=summarize(thread);
    this.queue.set(id,{row,revision});
    if(!this.timer) {
      this.timer=this.initial?setTimeout(()=>this.flush(),2000):setImmediate(()=>this.flush());
      this.timer.unref?.();
    }
    return row;
  }
  flush(closing=false) {
    if(this.initial) clearTimeout(this.timer);
    else clearImmediate(this.timer);
    this.initial=false;
    this.timer=null;
    if(!this.queue.size || !this.db.isOpen || this.db.isTransaction) return;
    // A busy derivative cache must never fail or delay publication of a task.
    try {
      this.db.exec('BEGIN IMMEDIATE');
      let count=0;
      for(const [id,{row,revision}] of this.queue) {
        const summary=JSON.stringify(row);
        this.cache.run(summary,digest(JSON.stringify([id,revision,summary])),id,revision);
        this.queue.delete(id);
        if(!closing && ++count===32) break;
      }
      this.db.exec('COMMIT');
    } catch {
      if(this.db.isTransaction) this.db.exec('ROLLBACK');
      this.queue.clear();
    }
    if(!closing && this.queue.size) this.timer=setImmediate(()=>this.flush());
  }
}
module.exports={archivedReader,StreamJournal,ThreadHeaders};
