'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {Worker}=require('node:worker_threads');

function resolveWorkerScript(name) {
  const direct=path.join(__dirname,name);
  if(fs.existsSync(direct)) return direct;
  return path.join(__dirname,'core',name);
}

// SQLite index work lives outside Electron's main thread. The sidebar never
// starts a worker, even when opening an old profile for the first time.
class HistorySearch {
  constructor({database}) {
    if(typeof database!=='string' || !path.isAbsolute(database)) throw new Error('找不到历史数据库。');
    this.database=database;
    this.worker=null;
    this.pending=new Map();
    this.sequence=0;
    this.latest=new Int32Array(new SharedArrayBuffer(4));
    this.closed=false;
  }
  open() {
    if(this.worker) return this.worker;
    const worker=new Worker(resolveWorkerScript('history-search-worker.cjs'),{
      workerData:{database:this.database,latest:this.latest.buffer}
    });
    this.worker=worker;
    worker.on('message',message=>{
      const request=this.pending.get(message.id);
      if(!request || request.worker!==worker) return;
      this.pending.delete(message.id);
      if(message.error) request.reject(new Error(message.error));
      else request.resolve(message.result);
    });
    const detach=error=>{
      if(this.worker===worker) this.worker=null;
      for(const [id,request] of this.pending) if(request.worker===worker) {
        this.pending.delete(id);request.reject(error);
      }
    };
    worker.on('error',detach);
    worker.on('exit',()=>detach(new Error('历史搜索已结束。重新搜索即可再次打开。')));
    return worker;
  }
  async query(input,{latest=false}={}) {
    if(this.closed) throw new Error('工作台正在关闭。');
    if(!input || typeof input.query!=='string' || input.query.length>256 || input.query.includes('\0')) throw new Error('搜索词须在 256 个字符以内。');
    const {query,kind='all',project='',limit=30,offset=0,includeArchived=true}=input;
    if(typeof project!=='string' || project.length>32767 || !['all','title','prompt','reply','file','diff','verification','error'].includes(kind) ||
       !Number.isSafeInteger(offset) || offset<0 || !Number.isInteger(limit) || limit<1 || limit>50 || typeof includeArchived!=='boolean') throw new Error('搜索范围或页码无效。');
    const token=latest?((Atomics.add(this.latest,0,1)+1)|0):null;
    if(!query.trim()) return {results:[],total:0,offset,limit,hasMore:false};
    const worker=this.open(),id=++this.sequence;
    return new Promise((resolve,reject)=>{
      this.pending.set(id,{worker,resolve,reject});
      try {worker.postMessage({id,token,input:{query,kind,project,offset,limit,includeArchived}});}
      catch(error) {this.pending.delete(id);reject(error);}
    });
  }
  async close() {
    if(this.closePromise) return this.closePromise;
    this.closed=true;
    const worker=this.worker;
    if(!worker) return;
    this.closePromise=new Promise(resolve=>{
      const timeout=setTimeout(()=>{worker.terminate().catch(()=>{});},1500);
      timeout.unref();
      worker.once('exit',()=>{clearTimeout(timeout);resolve();});
      worker.postMessage({close:true});
    });
    return this.closePromise;
  }
}

module.exports={HistorySearch};
