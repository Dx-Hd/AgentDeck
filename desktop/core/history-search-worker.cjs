'use strict';

const {parentPort,workerData}=require('node:worker_threads');
const {HistorySearchIndex}=require('./history-search-index.cjs');
const latest=new Int32Array(workerData.latest);
let index;
parentPort.on('message',message=>{
  if(message.close) {
    try {index?.close();} finally {parentPort.close();}
    return;
  }
  const {input,id,token}=message;
  const obsolete=()=>token!==null && Atomics.load(latest,0)!==token;
  const empty={results:[],total:0,offset:input.offset,limit:input.limit,hasMore:false,superseded:true};
  try {
    if(obsolete()) {parentPort.postMessage({id,result:empty});return;}
    index??=new HistorySearchIndex({database:workerData.database});
    const result=index.query(input);
    parentPort.postMessage({id,result:obsolete()?empty:result});
  } catch(error) {
    parentPort.postMessage({id,error:String(error?.message || error).slice(0,1500)});
  }
});
