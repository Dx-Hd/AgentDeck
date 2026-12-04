'use strict';

const maxLog=64*1024;
const headLimit=3000;
const omitted='\n… 中间输出已省略 …\n';

function startsInsidePair(text,index) {
  const code=text.charCodeAt(index);
  return code>=0xdc00 && code<=0xdfff;
}

function headOf(text,limit) {
  return text.slice(0,startsInsidePair(text,limit)?limit-1:limit);
}

function tailOf(text,limit) {
  const start=Math.max(0,text.length-limit);
  return text.slice(startsInsidePair(text,start)?start+1:start);
}

function collectTestLog() {
  let head='',tail='';
  return {
    append(chunk) {
      tail+=chunk;
      if(!head && tail.length>maxLog) head=headOf(tail,headLimit);
      if(head) tail=tailOf(tail,maxLog-head.length-omitted.length);
    },
    read() {return head?head+omitted+tail:tail;},
  };
}

function excerptTestLog(log) {
  if(!log || log.length<=2*headLimit) return log;
  return headOf(log,headLimit)+'\n… 中间输出已省略，见验证记录 …\n'+tailOf(log,headLimit);
}

function testLogTruncation(log) {
  if(log.length<maxLog-1 || log.length>maxLog) return null;
  const headEnd=log.startsWith(omitted,headLimit)?headLimit:headLimit-1;
  return log.startsWith(omitted,headEnd)?{headEnd,tailStart:headEnd+omitted.length}:null;
}

module.exports={maxLog,collectTestLog,excerptTestLog,testLogTruncation};
