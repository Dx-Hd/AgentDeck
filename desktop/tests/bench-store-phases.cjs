'use strict';

// Optional diagnostics in an isolated bench-store-runtime child. Never change
// SQLite settings or request a manual checkpoint. Report raw cumulative times.
const fs=require('node:fs');
const {performance}=require('node:perf_hooks');
const {DatabaseSync}=require('node:sqlite');

function observe(file) {
  const rows=[],restore=[];
  let row;
  function wrap(object,key,operation) {
    const original=object[key];
    object[key]=function(...args){return operation(original,this,args);};
    restore.push(()=>{object[key]=original;});
  }
  function timed(name,fn,owner,args) {
    if(!row || !name) return fn.apply(owner,args);
    const start=performance.now();
    try {return fn.apply(owner,args);}
    finally {row[name]=(row[name] || 0)+performance.now()-start;}
  }
  wrap(DatabaseSync.prototype,'exec',(fn,db,args)=>{
    const name=/^BEGIN/i.test(args[0])?'beginMs':/^COMMIT/i.test(args[0])?'commitMs':'schemaMs';
    return timed(name,fn,db,args);
  });
  wrap(DatabaseSync.prototype,'prepare',(fn,db,args)=>{
    const statement=fn.apply(db,args);
    if(/^(INSERT INTO threads\b|UPDATE threads SET body)/i.test(args[0]))
      wrap(statement,'run',(write,owner,input)=>timed('writeMs',write,owner,input));
    if(/FROM threads\b/i.test(args[0])) wrap(statement,'iterate',(iterate,owner,input)=>{
      const cursor=iterate.apply(owner,input);
      wrap(cursor,'next',(read,source,params)=>timed('readMs',read,source,params));
      return cursor;
    });
    return statement;
  });
  wrap(JSON,'stringify',(fn,owner,args)=>timed(args[0]?.runs?'encodeMs':null,fn,owner,args));
  wrap(JSON,'parse',(fn,owner,args)=>timed(args[0]?.length>8192?'decodeMs':null,fn,owner,args));
  return {
    rows,
    enter(name) {row={name};row.start=performance.now();},
    leave(store) {
      const {start,...result}=row;
      row=null;
      result.totalMs=performance.now()-start;
      for(const key of ['page_count','freelist_count','cache_size']) {
        result[key]=Object.values(store.db.prepare('PRAGMA '+key).get())[0];
      }
      result.dbBytes=fs.statSync(file).size;
      result.walBytes=fs.statSync(file+'-wal',{throwIfNoEntry:false})?.size || 0;
      rows.push(result);
    },
    close() {for(const undo of restore.reverse()) undo();},
  };
}

module.exports={observe};
