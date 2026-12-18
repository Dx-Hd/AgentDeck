'use strict';

// A deadline can be observed in a queue, a worker or an open report. Keep
// the observation outside the signed run so a read never rewrites evidence.
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const clocks=new WeakMap();
const live=goal=>goal && ['queued','running','paused'].includes(goal.state);
const rollback='系统时间早于目标的创建或执行记录。请核对本机时间后再继续。';
const unknown='无法核对本次目标的截止记录，已停止继续执行。请核对工作台数据库。';

// A transaction in another process can prevent a deadline from being saved
// in the workspace WAL. The recovery log is used only in that case or if
// the caller's transaction can still roll back. It contains timestamps only.
function recovery(clock,stamp) {
  const file=clock.recovery;
  if(!file) return 0;
  const info=fs.lstatSync(file,{throwIfNoEntry:false,bigint:true});
  if(!info && !stamp) return 0;
  if(info && (!info.isFile() || info.nlink!==1n || info.size>16777216n)) throw new Error(unknown);
  const fd=fs.openSync(file,stamp?(info?'a':'ax'):'r',0o600);
  try {
    const actual=fs.fstatSync(fd,{bigint:true});
    if(!actual.isFile() || actual.nlink!==1n || info && (info.dev!==actual.dev || info.ino!==actual.ino))
      throw new Error(unknown);
    if(stamp) {
      fs.writeFileSync(fd,String(stamp)+'\n');
      fs.fsyncSync(fd);
      return stamp;
    }
    const data=fs.readFileSync(fd,'utf8');
    if(!data.endsWith('\n')) throw new Error(unknown);
    let latest=0;
    for(const line of data.slice(0,-1).split('\n')) {
      const at=Number(line);
      if(!Number.isSafeInteger(at) || at<=0 || at>clock.key[2] || String(at)!==line) throw new Error(unknown);
      latest=Math.max(latest,at);
    }
    return latest;
  } finally {fs.closeSync(fd);}
}

function endsAt(run) {
  const config=run.goal.config;
  return config.version===2?Math.min(config.deadline,run.createdAt+config.durationMinutes*60000):config.deadline;
}

class GoalClock {
  constructor(db) {
    db.exec('CREATE TABLE IF NOT EXISTS goal_expired_v1 ('+
      'runId TEXT NOT NULL,binding TEXT NOT NULL,deadline INTEGER NOT NULL,'+
      'PRIMARY KEY(runId,binding,deadline)) WITHOUT ROWID');
    this.find=db.prepare('SELECT 1 FROM goal_expired_v1 WHERE runId=? AND binding=? AND deadline=?');
    this.save=db.prepare('INSERT INTO goal_expired_v1(runId,binding,deadline) VALUES(?,?,?) ON CONFLICT DO NOTHING');
    db.exec('CREATE TABLE IF NOT EXISTS goal_observed_v1 (token TEXT PRIMARY KEY, observed INTEGER NOT NULL) WITHOUT ROWID');
    this.readTime=db.prepare('SELECT observed FROM goal_observed_v1 WHERE token=?');
    this.saveTime=db.prepare('INSERT INTO goal_observed_v1 VALUES(?,?) ON CONFLICT(token) DO UPDATE '+
      'SET observed=MAX(observed,excluded.observed) RETURNING observed');
    this.file=db.prepare("SELECT file FROM pragma_database_list WHERE name='main'").get().file;
    this.db=db;
    this.pending=new Set();
  }
  restore(threads) {
    this.#batchExpired(()=>{
      for(const thread of threads) for(const run of thread.runs) if(run.goal) this.track(run);
    });
  }
  // A profile can reopen with hundreds of expired goals. Keep all the
  // normal per-goal checks, but reserve the WAL writer at most once. Only
  // our own COMMIT can turn an observation into a durable cutoff.
  #batchExpired(inspect) {
    if(this.db.isTransaction) return inspect();
    const batch=this.batch=[];
    try {inspect();}
    finally {this.batch=null;}
    if(!batch.length) return;
    try {
      this.db.exec('BEGIN IMMEDIATE');
      for(const clock of batch) {
        this.save.run(...clock.key);
        if(!this.find.get(...clock.key)) throw new Error(unknown);
      }
      this.db.exec('COMMIT');
      for(const clock of batch) {
        clock.saved=true;
        this.pending.delete(clock);
      }
    } catch {
      if(this.db.isTransaction) this.db.exec('ROLLBACK');
      let failed=0;
      for(const clock of batch) {
        this.pending.add(clock);
        try {
          if(!clock.recovery) throw new Error(unknown);
          if(recovery(clock)<clock.key[2]) recovery(clock,clock.key[2]);
        } catch {failed++;}
      }
      if(failed) this.#warn(failed);
    }
  }
  track(run) {
    const goal=run?.goal;
    if(!live(goal) || goal.config?.version!==2 || !run.id || typeof goal.binding!=='string') return;
    const end=endsAt(run);
    if(!Number.isSafeInteger(end) || !Number.isSafeInteger(run.createdAt)) return;
    const current=clocks.get(goal);
    if(current?.owner===this && current.key[0]===run.id && current.key[1]===goal.binding && current.key[2]===end) return;
    const now=Date.now(),key=[run.id,goal.binding,end];
    const token=createHash('sha256').update(JSON.stringify(key)).digest('hex');
    const saved=Math.max(run.createdAt,Number.isSafeInteger(goal.lastObserved)?goal.lastObserved:0);
    const start=Math.max(now,saved);
    const tick=performance.now();
    clocks.set(goal,{owner:this,key,token,seen:saved,tick,until:tick+Math.max(0,end-start),
      recovery:this.file && this.file+'.goal-'+token+'.clock'});
    if(start>=end) timeState(run);
  }
  observe(clock,at) {
    const {key,token}=clock;
    if(clock.saved) return;
    const end=key[2],backup=recovery(clock);
    const prior=this.find.get(...key)?end:this.readTime.get(token)?.observed ?? 0;
    if(!Number.isSafeInteger(prior) || prior<0 || prior>end) throw new Error(unknown);
    const seen=Math.min(end,Math.max(clock.seen,at,prior,backup));
    if(seen>clock.seen) {
      clock.seen=seen;
      clock.tick=performance.now();
      clock.external=seen>at;
    }
    if(at<seen) clock.until=Math.min(clock.until,clock.tick+(end-seen));
    if(seen>=end || performance.now()>=clock.until) clock.expired=true;
    const cutoff=clock.expired?end:clock.seen;
    if(prior===end && !this.db.isTransaction) {
      clock.saved=true;
      this.pending.delete(clock);
      return;
    }
    // Work already persists lastObserved on transitions. Checkpoint idle
    // intervals at most once per second instead of writing on every paint.
    if(!clock.expired && cutoff-Math.max(prior,clock.persisted || 0)<1000 && !this.pending.has(clock)) return;
    if(clock.expired && this.batch) {
      this.batch.push(clock);
      return;
    }
    try {
      if(this.db.isTransaction) throw new Error(unknown);
      if(clock.expired) this.save.run(...key);
      else clock.seen=this.saveTime.get(token,cutoff).observed;
      if(this.find.get(...key)) clock.saved=clock.expired=true;
      else if(clock.expired) throw new Error(unknown);
      this.pending.delete(clock);
    } catch(error) {
      this.pending.add(clock);
      if(!clock.recovery) throw error;
      if(Date.now()>=end || performance.now()>=clock.until) clock.expired=true;
      const value=clock.expired?end:cutoff;
      if(backup<value) recovery(clock,value);
    }
  }
  flush() {
    // One torn recovery record must not stop other cutoffs from being
    // persisted. Keep the damaged file so future opens also block its run.
    let failed=0;
    this.#batchExpired(()=>{
      for(const clock of this.pending) {
        try {this.observe(clock,clock.seen);}
        catch {failed++;}
      }
    });
    if(failed) this.#warn(failed);
  }
  #warn(failed) {
    console.error('有 '+failed+' 条持续目标时间记录待核对。请检查本地存储，相关目标不能继续。');
  }
}

function timeState(run,now=Date.now()) {
  const goal=run.goal,end=endsAt(run);
  let left=end-now;
  if(goal.config.version!==2 || !live(goal)) return {left,expired:left<=0};
  if(!Number.isSafeInteger(end) || !Number.isSafeInteger(run.createdAt) ||
      goal.lastObserved!==undefined && (!Number.isSafeInteger(goal.lastObserved) || goal.lastObserved<0))
    return {left:0,expired:false,message:unknown};
  const clock=clocks.get(goal);
  if(clock) {
    if(clock.key[0]!==run.id || clock.key[1]!==goal.binding || clock.key[2]!==end)
      return {left:0,expired:false,message:unknown};
    left=Math.min(left,clock.until-performance.now());
    if(left<=0) clock.expired=true;
    clock.persisted=Math.max(run.createdAt,goal.lastObserved || 0);
    try {
      clock.owner.observe(clock,now);
      // A WAL writer or a slow storage device can consume the last time
      // slice while checking the grant. Recheck before returning it.
      now=Date.now();
      left=Math.min(left,end-now,clock.until-performance.now());
      if(!clock.expired && left<=0) {
        clock.expired=true;
        clock.owner.observe(clock,end);
      }
    }
    catch {
      if(clock.expired) clock.owner.pending.add(clock);
      return {left:0,expired:!!clock.expired,message:unknown};
    }
    if(clock.expired) return {left:0,expired:true};
    if(now<clock.seen) {
      // A queue scan can see a later wall time than a subsequent worker.
      // Retain the smaller window, without dropping a still-authorized job.
      // New operator approvals must wait until the clock is trustworthy.
      left=Math.min(left,end-clock.seen,clock.until-performance.now());
      if((clock.external || goal.state==='paused') && now+1000<clock.seen) return {left:0,expired:false,message:rollback};
    }
  }
  if(left<=0) return {left:0,expired:true};
  if(now<run.createdAt || now+1000<(goal.lastObserved || 0)) return {left:0,expired:false,message:rollback};
  return {left,expired:false};
}

module.exports={GoalClock,endsAt,timeState};
