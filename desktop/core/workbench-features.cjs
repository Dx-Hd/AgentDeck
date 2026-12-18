'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {overlaps}=require('./relay-lock.cjs');

// Availability in the standard workbench is a build decision for each
// feature. A renderer request, saved preference or project cannot change it.
const standard=Object.freeze({
  handoff:false,
  projectHandoff:true,
  experience:true,
  longGoals:true,
  eventSync:false,
  publicEventSync:true,
  projectOverview:true,
  mobile:false,
  iphoneSharing:true,
});

function isolated(dataDir,ordinaryProfile) {
  if(!path.isAbsolute(dataDir) || !path.isAbsolute(ordinaryProfile) || overlaps(dataDir,ordinaryProfile)) return false;
  try {
    const actual=fs.realpathSync.native(dataDir);
    const ordinary=fs.existsSync(ordinaryProfile)?fs.realpathSync.native(ordinaryProfile):ordinaryProfile;
    if(overlaps(actual,ordinary) || !fs.statSync(actual).isDirectory()) return false;
    // Do not follow an alias to an ordinary database or any of its sidecars.
    for(const suffix of ['','-wal','-shm','-journal']) {
      let stat;
      try {stat=fs.lstatSync(path.join(actual,'workspace.sqlite'+suffix));}
      catch(error) {if(error.code==='ENOENT') continue;throw error;}
      if(!stat.isFile() || stat.nlink!==1) return false;
    }
    return true;
  } catch {return false;}
}

function workbenchFeatures(dataDir,ordinaryProfile,env=process.env,packaged=false) {
  // Only source-based acceptance runs can opt into the isolated trials.
  if(packaged || env.AGENTDECK_RELAY_TRIAL!=='1' || env.AGENTDECK_DATA_DIR!==dataDir || !isolated(dataDir,ordinaryProfile)) return standard;
  return Object.freeze({...standard,handoff:true,eventSync:true,mobile:true});
}

module.exports={workbenchFeatures};
