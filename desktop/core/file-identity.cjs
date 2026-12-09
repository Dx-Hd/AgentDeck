'use strict';

const fs=require('node:fs');
const path=require('node:path');

const stamp=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.mode].map(String).join('/');

function fileIdentity(value) {
  if(typeof value!=='string' || !path.isAbsolute(value)) return null;
  try {
    const real=fs.realpathSync(value),stat=fs.statSync(real,{bigint:true});
    return stat.isFile()?{path:real,signature:stamp(stat)}:null;
  } catch {return null;}
}

module.exports={stamp,fileIdentity};
