'use strict';

const path=require('node:path');
const fs=require('node:fs');
const {projectTeamKey}=require('./project-team.cjs');

function overlaps(left,right) {
  if(!left || !right) return false;
  const first=projectTeamKey(path.resolve(left)),second=projectTeamKey(path.resolve(right));
  return first===second || first.startsWith(path.join(second,path.sep)) || second.startsWith(path.join(first,path.sep));
}

function directoryId(project) {
  const stat=fs.statSync(project,{bigint:true});
  if(!stat.isDirectory()) throw new Error('项目目录不可用。');
  return [stat.dev,stat.ino,stat.birthtimeNs].join('-');
}

// stat follows junctions. The old name may now be an alias to the moved
// directory, in which case the file ID alone does not prove it stayed put.
function inPlace(root,identity) {
  return directoryId(root)===identity && projectTeamKey(fs.realpathSync.native(root))===projectTeamKey(root);
}

function ancestors(project) {
  const ids=new Set();
  if(!project) return ids;
  let current=path.resolve(project);
  while(true) {
    try {
      const canonical=fs.realpathSync.native(current);
      ids.add(directoryId(canonical));
      current=canonical;
    } catch { /* The destination may be a file or not exist yet. Check its parents. */ }
    const parent=path.dirname(current);
    if(parent===current) return ids;
    current=parent;
  }
}

class RelayLock {
  constructor(database) {
    database.exec("CREATE TABLE IF NOT EXISTS task_relay (id TEXT PRIMARY KEY, root TEXT NOT NULL, phase TEXT NOT NULL, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS relay_identity (root TEXT PRIMARY KEY, body TEXT NOT NULL)");
    this.rows=database.prepare("SELECT root,phase FROM task_relay WHERE phase NOT IN ('declined','rejected','restored','archived')");
    this.identity=database.prepare('SELECT body FROM relay_identity WHERE root=?');
    // Validate the envelope and its lookup columns together. The temp epoch
    // observes writes by this connection, data_version observes other clients.
    // Do not parse every archived multi-MiB payload on every keystroke.
    database.exec('CREATE TEMP TABLE IF NOT EXISTS relay_epoch(slot INTEGER PRIMARY KEY,stamp TEXT);'+
      'INSERT OR IGNORE INTO relay_epoch VALUES (1,hex(randomblob(16)));'+
      ['insert','update','delete'].map(kind=>'CREATE TEMP TRIGGER IF NOT EXISTS relay_epoch_'+kind+
        ' AFTER '+kind+' ON main.task_relay BEGIN UPDATE relay_epoch SET stamp=hex(randomblob(16)) WHERE slot=1; END;').join(''));
    this.epoch=database.prepare("SELECT stamp||':'||data_version AS token FROM relay_epoch,pragma_data_version WHERE slot=1");
    this.errors=database.prepare("SELECT root,CASE WHEN json_valid(body) THEN json_extract(body,'$.root') END AS claimed "+
      "FROM task_relay WHERE CASE WHEN json_valid(body) THEN json_extract(body,'$.id') IS NOT id OR "+
      "json_extract(body,'$.phase') IS NOT phase OR json_extract(body,'$.root') IS NOT root ELSE 1 END");
    this.pending=new Set();
    this.unsettled=new Map();
    this.outputs=new Map();
  }
  invalidEntries() {
    const {token}=this.epoch.get();
    if(token!==this.lastEpoch) {
      this.invalid=this.errors.all();
      this.lastEpoch=token;
    }
    return this.invalid;
  }
  assertConsistent(project) {
    if(!project || !this.invalidEntries().length) return;
    let actual;
    try {actual=fs.realpathSync.native(project);} catch {}
    if(this.invalid.some(({root,claimed})=>[root,claimed].some(pathname=>typeof pathname==='string' &&
      this.reserved(pathname,project,actual)) ||
      !root || !path.isAbsolute(root)))
      throw new Error('交接记录不一致，本项目保持只读。请保留两端资料并核对。');
  }
  moved(root,project) {
    const saved=this.identity.get(projectTeamKey(root));
    if(!saved) return false;
    const identity=JSON.parse(saved.body).directory;
    try {if(inPlace(root,identity)) return false;} catch {}
    return ancestors(project).has(identity);
  }
  // Pauses and in-flight snapshots own the original directory even before
  // an outbound row exists. Renaming it must not open another write path.
  reserved(root,project,real) {
    return overlaps(root,project) || overlaps(root,real) || this.moved(root,real || project);
  }
  awaitingStop(project,real) {
    for(const root of this.unsettled.values()) if(this.reserved(root,project,real)) return true;
    return false;
  }
  // This is only a display hint. assert() remains authoritative on every
  // write. Neither packet contents nor thread history belong in the sidebar.
  projectStates(projects=[],owners={}) {
    const rows=this.rows.all(),invalid=this.invalidEntries();
    if(!rows.length && !invalid.length && !this.unsettled.size) return {};
    if(typeof projects==='function') projects=projects();
    const roots=[...this.unsettled.values()];
    const candidates=new Map([...projects,...roots,...rows.map(row=>row.root)].filter(dir=>
      typeof dir==='string' && path.isAbsolute(dir)).map(dir=>[projectTeamKey(dir),dir]));
    // Inspect each reserved root once. Only a displaced directory needs
    // ancestry checks across other names in the project list.
    const displaced=new Map();
    for(const root of new Set([...rows.map(row=>row.root),...roots])) {
      const key=projectTeamKey(root);
      let identity;
      try {
        identity=JSON.parse(this.identity.get(key)?.body || 'null')?.directory;
        if(identity && inPlace(root,identity)) continue;
      } catch { /* Preserve any verified directory id while the path is missing. */ }
      displaced.set(root,identity);
    }
    const displacedIds=new Set([...displaced.values()].filter(Boolean));
    const states={};
    for(const [key,dir] of candidates) {
      try {
        if(invalid.length) this.assertConsistent(dir);
        if([...displaced.keys()].some(root=>overlaps(root,dir)) ||
            displacedIds.size && [...ancestors(dir)].some(id=>displacedIds.has(id))) {
          states[key]='review';
          continue;
        }
        const stopping=roots.find(root=>overlaps(root,dir));
        if(stopping) {
          states[key]='stopping';
          if(projectTeamKey(stopping)!==key) owners[key]=stopping;
          continue;
        }
        const matches=rows.filter(row=>overlaps(row.root,dir));
        if(!matches.length) continue;
        if(matches.length===1 && projectTeamKey(matches[0].root)!==key) owners[key]=matches[0].root;
        const frozen=matches.find(row=>row.phase!=='active');
        if(frozen) {
          states[key]=['outbound','restoring','returned','installing'].includes(frozen.phase)?frozen.phase:'review';
          continue;
        }
        this.assert(dir);
        states[key]=matches.some(row=>projectTeamKey(row.root)===key)?'active':'related';
      } catch {states[key]='review';delete owners[key];}
    }
    return states;
  }
  assert(project,changingBase=false) {
    this.assertConsistent(project);
    const rows=this.rows.all();
    if(!project || !rows.length && !this.pending.size && !this.unsettled.size) return;
    let real;
    try {real=fs.realpathSync.native(project);} catch {}
    if(this.awaitingStop(project,real))
      throw new Error('上次暂停尚未确认结束，本项目只读。请在电脑交接面板核对进程与文件。');
    const blocked=rows.some(({root,phase})=>{
      if(!overlaps(root,project) && !overlaps(root,real)) return this.moved(root,real || project);
      if(changingBase || phase!=='active') return true;
      try {
        // An accepted project cannot lend its authority to a replacement directory.
        const saved=this.identity.get(projectTeamKey(root));
        return !inPlace(root,JSON.parse(saved.body).directory);
      } catch {return true;}
    });
    if(blocked || [...this.pending].some(root=>this.reserved(root,project,real)))
      throw new Error('跨电脑交接期间本项目只读。请到设备协作核对接管状态和交还凭据。');
  }
  writing(project) {
    return [...this.outputs.values()].some(destination=>overlaps(destination,project));
  }
  // The destination of a report or an export need not be in its originating project.
  // Register it synchronously with the freeze check, and keep it until publication settles.
  async output(filename,write) {
    const parent=fs.realpathSync.native(path.dirname(filename));
    const destination=path.join(parent,path.basename(filename));
    this.assert(filename);
    this.assert(destination);
    const token=Symbol();
    this.outputs.set(token,destination);
    try {return await write(destination);}
    finally {this.outputs.delete(token);}
  }
}
module.exports={RelayLock,overlaps,directoryId};
