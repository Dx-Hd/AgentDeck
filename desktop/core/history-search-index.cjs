'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {searchContent}=require('./history-search-content.cjs');
const {historyProjectKey}=require('./history-project-key.cjs');

const kinds=new Set(['all','title','prompt','reply','file','diff','verification','error']);
const applicationId=0x41444853;
const contentVersion='v9:';
const shortContext=56;

function folded(value,field) {
  const lower=value.toLowerCase().replace(/[ςßſ]/g,char=>({'ς':'σ','ß':'ss','ſ':'s'})[char]);
  return field==='file'?lower.replaceAll('\\','/'):lower;
}

// Each quoted FTS term is exactly one trigram. Candidate selection cannot
// interpret a user's operators or wildcards. instr() then verifies the entire
// literal, including its punctuation, whitespace and repeated trigrams.
function candidateExpression(needle) {
  const chars=Array.from(needle);
  if(chars.length<3 || /[\x00-\x1f]/.test(needle)) return '';
  const last=chars.length-3;
  const offsets=new Set([0,Math.floor(last/2),last]);
  return Array.from(offsets,i=>'"'+chars.slice(i,i+3).join('').replaceAll('"','""')+'"').join(' AND ');
}

function originalRange(value,searchable,start,length) {
  if(searchable.length===value.length) return [start,start+length];
  let original=0,normalized=0,left;
  for(const character of value) {
    const next=normalized+folded(character).length;
    if(left===undefined && start<next) left=original;
    original+=character.length;
    if(start+length<=next) return [left,original];
    normalized=next;
  }
  return [left ?? 0,original];
}

function excerpt(value,needle,field) {
  const searchable=folded(value,field),position=searchable.indexOf(needle);
  const [start,end]=originalRange(value,searchable,position,needle.length);
  let first=Math.max(0,start-shortContext),last=Math.min(value.length,end+shortContext);
  // A snippet starts and ends on whole UTF-16 scalar boundaries.
  if(first && value.charCodeAt(first)>=0xdc00 && value.charCodeAt(first)<=0xdfff) first--;
  if(last<value.length && value.charCodeAt(last)>=0xdc00 && value.charCodeAt(last)<=0xdfff) last++;
  const prefix=first?'…':'',suffix=last<value.length?'…':'';
  const matchStart=prefix.length+start-first;
  return {snippet:prefix+value.slice(first,last)+suffix,matchStart,matchEnd:matchStart+end-start,matchOffset:start};
}

function openCache(filename,fresh) {
  const db=new DatabaseSync(filename);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    if(fresh) {
      db.exec('BEGIN IMMEDIATE');
      db.exec("CREATE TABLE indexed_threads(id TEXT PRIMARY KEY, revision TEXT NOT NULL, title TEXT NOT NULL, project TEXT NOT NULL, project_key TEXT NOT NULL, updated INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0);"+
        "CREATE INDEX by_project ON indexed_threads(project_key,updated DESC,id);"+
        "CREATE TABLE entries(id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, field TEXT NOT NULL, location TEXT NOT NULL, body TEXT NOT NULL, folded TEXT);"+
        "CREATE UNIQUE INDEX by_thread ON entries(thread_id,ordinal); CREATE INDEX by_field ON entries(field,thread_id);");
      try {
        db.exec("CREATE VIRTUAL TABLE grams USING fts5(value, content='', contentless_delete=1, detail=none, tokenize='trigram case_sensitive 1')");
      } catch(error) {
        // SQLite builds without the optional tokenizer still support the
        // same exact search on the persisted fields.
        if(!/no such module|no such tokenizer|unrecognized option|unknown special query/i.test(error.message)) throw error;
      }
      db.exec('PRAGMA application_id='+applicationId);
      // The identifying header reaches the database itself before WAL mode,
      // so it can be recognized without opening an unknown database.
      db.exec('COMMIT');
    } else if(db.prepare('PRAGMA application_id').get().application_id!==applicationId ||
      db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='table' AND name IN('indexed_threads','entries')").get().n!==2) {
      throw new Error('历史搜索的缓存文件不是此工作台的索引。');
    } else if(!db.prepare('PRAGMA table_info(indexed_threads)').all().some(col=>col.name==='archived')) {
      db.exec('ALTER TABLE indexed_threads ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
    }
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL');
    return db;
  } catch(error) {db.close();throw error;}
}

function diskCache(filename) {
  const existing=fs.lstatSync(filename,{throwIfNoEntry:false});
  const regular=stat=>stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1;
  if(existing && !regular(existing)) return null;
  for(const ext of ['-wal','-shm','-journal']) {
    const sidecar=fs.lstatSync(filename+ext,{throwIfNoEntry:false});
    if(sidecar && (!existing || !regular(sidecar))) return null;
  }
  if(!existing) {
    // An existing user file, including an empty file, is never claimed.
    fs.closeSync(fs.openSync(filename,'wx',0o600));
    return openCache(filename,true);
  }
  const header=Buffer.alloc(72),fd=fs.openSync(filename,'r');
  try {
    if(fs.readSync(fd,header)!==header.length || header.toString('ascii',0,16)!=='SQLite format 3\0' ||
       header.readUInt32BE(68)!==applicationId) return null;
  } finally {fs.closeSync(fd);}
  return openCache(filename,false);
}

function freeChatContent(chat,id) {
  const entries=[];
  const push=(field,location,value)=>{
    if(typeof value==='string' && value.trim()) entries.push({field,location,value});
  };
  push('title',{scope:'free-chat',freeChatId:id,valuePath:['title']},chat?.title);
  const messages=Array.isArray(chat?.messages)?chat.messages:[];
  for(let idx=0;idx<messages.length;idx++) {
    const m=messages[idx];
    if(!m) continue;
    const roleName=m.model || '自由对话';
    push('prompt',{scope:'free-chat',freeChatId:id,turnIndex:idx,roleName:'自由对话',valuePath:['messages',idx,'question']},m.question);
    push('reply',{scope:'free-chat',freeChatId:id,turnIndex:idx,roleName,valuePath:['messages',idx,'answer']},m.answer);
    push('error',{scope:'free-chat',freeChatId:id,turnIndex:idx,roleName,valuePath:['messages',idx,'error']},m.error);
    if(Array.isArray(m.files)) {
      for(const file of m.files) push('file',{scope:'free-chat',freeChatId:id,turnIndex:idx,roleName,valuePath:['messages',idx,'files']},file);
    }
  }
  return entries;
}

class HistorySearchIndex {
  constructor({database}) {
    if(typeof database!=='string' || !path.isAbsolute(database)) throw new Error('找不到历史数据库。');
    const sourceFile=fs.realpathSync(database),cacheFile=sourceFile+'.history-search-v2.sqlite';
    this.source=new DatabaseSync(sourceFile,{readOnly:true});
    try {
      this.source.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON');
      this.readVersion=this.source.prepare('PRAGMA data_version');
      this.readRevisions=this.source.prepare('SELECT id,revision FROM history_search_revisions');
      this.readThread={get:require('./thread-storage.cjs').archivedReader(this.source)};
      try {
        this.cache=diskCache(cacheFile);
        if(this.cache) {this.prepareCache();this.persistent=true;}
      } catch {
        // Another application's file, a full/read-only volume or an invalid
        // derivative is never repaired or deleted by the search feature.
        this.cache?.close();this.cache=null;
      }
      if(!this.cache) this.useMemory();
    } catch(error) {this.close();throw error;}
  }

  prepareCache() {
    this.trigrams=Boolean(this.cache.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grams'").get());
    this.indexedRevisions=this.cache.prepare('SELECT id,revision FROM indexed_threads');
    this.removeThread=this.cache.prepare('DELETE FROM indexed_threads WHERE id=?');
    this.removeEntries=this.cache.prepare('DELETE FROM entries WHERE thread_id=?');
    this.saveThread=this.cache.prepare('INSERT INTO indexed_threads(id,revision,title,project,project_key,updated,archived) VALUES(?,?,?,?,?,?,?)');
    this.saveEntry=this.cache.prepare('INSERT INTO entries(thread_id,ordinal,field,location,body,folded) VALUES(?,?,?,?,?,?)');
    this.removeGrams=this.trigrams?this.cache.prepare('DELETE FROM grams WHERE rowid IN(SELECT id FROM entries WHERE thread_id=?)'):null;
    this.saveGrams=this.trigrams?this.cache.prepare('INSERT INTO grams(rowid,value) VALUES(?,?)'):null;
  }

  useMemory() {
    this.cache?.close();
    this.cache=openCache(':memory:',true);
    this.prepareCache();
    this.persistent=false;
    this.lastStamp=undefined;
  }

  dropThread(id) {
    this.removeGrams?.run(id);
    this.removeEntries.run(id);
    this.removeThread.run(id);
  }

  indexThread(id,revision,thread) {
    const project=typeof thread.project==='string'?thread.project:'';
    const updated=Number(thread.updatedAt ?? thread.createdAt) || 0;
    const title=typeof thread.title==='string'?thread.title:'';
    const archived=thread.archivedAt?1:0;
    this.saveThread.run(id,revision,title,project,historyProjectKey(project),updated,archived);
    for(const [i,{field,location,value}] of searchContent(thread).entries()) {
      const lower=folded(value,field);
      const {lastInsertRowid}=this.saveEntry.run(id,i,field,JSON.stringify(location),value,lower===value?null:lower);
      this.saveGrams?.run(lastInsertRowid,lower.replaceAll('\0',' '));
    }
  }

  indexFreeChat(id,revision,row) {
    let chat;
    try {chat=JSON.parse(row.body);}
    catch {return;}
    const key='free:'+id;
    const project=typeof row.project==='string'?row.project:(typeof chat?.project==='string'?chat.project:'');
    const updated=Number(row.updated) || 0;
    const title=typeof chat?.title==='string'?chat.title:(typeof row.title==='string'?row.title:'自由对话');
    const archived=Number(row.archived_at)>0 || Number(chat?.archivedAt)>0?1:0;
    this.saveThread.run(key,revision,title,project,historyProjectKey(project),updated,archived);
    for(const [i,{field,location,value}] of freeChatContent(chat,id).entries()) {
      const lower=folded(value,field);
      const {lastInsertRowid}=this.saveEntry.run(key,i,field,JSON.stringify(location),value,lower===value?null:lower);
      this.saveGrams?.run(lastInsertRowid,lower.replaceAll('\0',' '));
    }
  }

  synchronize() {
    const stamp=this.readVersion.get().data_version;
    if(stamp===this.lastStamp) return;
    this.cache.exec('BEGIN IMMEDIATE');
    try {
      this.source.exec('BEGIN');
      try {
        const known=new Map(this.indexedRevisions.all().map(r=>[r.id,r.revision]));
        for(const {id,revision} of this.readRevisions.iterate()) {
          const expected=contentVersion+revision;
          const old=known.get(id);
          known.delete(id);
          if(old===expected) continue;
          if(old!==undefined) this.dropThread(id);
          const item=this.readThread.get(id);
          if(item) this.indexThread(id,expected,item);
        }
        if(this.source.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='free_chats'").get()) {
          const cols=this.source.prepare('PRAGMA table_info(free_chats)').all();
          const hasProject=cols.some(col=>col.name==='project');
          const hasArchived=cols.some(col=>col.name==='archived_at');
          const projExpr=hasProject?'project':"'' AS project";
          const archExpr=hasArchived?'archived_at':'0 AS archived_at';
          const readFull=this.source.prepare('SELECT id,title,updated,'+projExpr+','+archExpr+',body FROM free_chats WHERE id=?');
          for(const row of this.source.prepare('SELECT id,updated,'+archExpr+' FROM free_chats').iterate()) {
            const key='free:'+row.id;
            const expected='free:'+contentVersion+String(row.updated ?? 0)+':'+String(row.archived_at ?? 0);
            const old=known.get(key);
            known.delete(key);
            if(old===expected) continue;
            if(old!==undefined) this.dropThread(key);
            const full=readFull.get(row.id);
            if(full) this.indexFreeChat(row.id,expected,full);
          }
        }
        for(const id of known.keys()) this.dropThread(id);
        this.source.exec('COMMIT');
      } catch(error) {this.source.exec('ROLLBACK');throw error;}
      this.cache.exec('COMMIT');
      this.lastStamp=stamp;
    } catch(error) {this.cache.exec('ROLLBACK');throw error;}
  }

  query(input) {
    try {return this.find(input);}
    catch(error) {
      // SQLITE_IOERR, FULL, CORRUPT, READONLY, CANTOPEN, NOTADB, BUSY or
      // LOCKED on the derivative must not strand searches of intact history.
      if(!this.persistent || ![5,6,8,10,11,13,14,26].includes(error.errcode & 255)) throw error;
      this.useMemory();
      return this.find(input);
    }
  }

  find({query,kind='all',project='',offset=0,limit=30,includeArchived=true}={}) {
    if(typeof query!=='string' || query.length>256 || query.includes('\0')) throw new Error('搜索词须在 256 个字符以内。');
    if(!kinds.has(kind) || typeof project!=='string' || project.length>32767 || !Number.isSafeInteger(offset) || offset<0 ||
       !Number.isInteger(limit) || limit<1 || limit>50 || typeof includeArchived!=='boolean') throw new Error('搜索范围或页码无效。');
    const results=[],empty={results,total:0,offset,limit,hasMore:false};
    if(!query.trim()) return empty;
    this.synchronize();
    // Build diagnostics append :line or :line:column to project-relative paths.
    const fileQuery=query.replace(/^(?![/\\])([^:\r\n]+):\d+(?::\d+)?$/,'$1');
    const needle=folded(query),fileNeedle=folded(fileQuery.trim()?fileQuery:query,'file');
    const scopedNeedle=kind==='file'?fileNeedle:needle;
    const split=kind==='all' && needle!==fileNeedle;
    const grams=this.trigrams && candidateExpression(scopedNeedle);
    const fileGrams=split && this.trigrams && candidateExpression(fileNeedle);
    const where=[],parameters=[];
    if(grams && (!split || fileGrams)) {
      where.push('e.id IN (SELECT rowid FROM grams WHERE grams MATCH ?)');
      parameters.push(split?'('+grams+') OR ('+fileGrams+')':grams);
    }
    if(project) {where.push('t.project_key=?');parameters.push(historyProjectKey(project));}
    if(!includeArchived) {where.push('t.archived=0');}
    if(kind!=='all') {where.push('e.field=?');parameters.push(kind);}
    where.push("instr(COALESCE(e.folded,e.body),"+(split?"CASE WHEN e.field='file' THEN ? ELSE ? END":"?")+")>0");
    if(split) parameters.push(fileNeedle);
    parameters.push(scopedNeedle);
    const from=' FROM entries e JOIN indexed_threads t ON t.id=e.thread_id WHERE '+where.join(' AND ');
    this.cache.exec('BEGIN');
    try {
      const {total}=this.cache.prepare('SELECT count(*) AS total'+from).get(...parameters);
      if(offset<total) {
        const statement=this.cache.prepare('SELECT t.id AS threadId,t.title AS threadTitle,t.project,t.project_key AS searchProjectKey,t.archived AS archived,e.field,e.location,CAST(e.body AS BLOB) AS value'+
          from+' ORDER BY t.updated DESC,t.id,e.ordinal LIMIT ? OFFSET ?');
        for(const row of statement.iterate(...parameters,limit,offset)) {
          const {location,value,archived,...header}=row;
          const original=Buffer.from(value.buffer,value.byteOffset,value.byteLength).toString('utf8');
          results.push({...header,...(archived?{archived:true}:{}),...JSON.parse(location),...excerpt(original,header.field==='file'?fileNeedle:needle,header.field)});
        }
      }
      this.cache.exec('COMMIT');
      return {results,total,offset,limit,hasMore:offset+results.length<total};
    } catch(error) {this.cache.exec('ROLLBACK');throw error;}
  }

  close() {
    this.cache?.close();this.cache=null;
    this.source?.close();this.source=null;
  }
}

module.exports={HistorySearchIndex};
