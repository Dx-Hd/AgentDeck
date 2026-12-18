'use strict';

// Explicit read-only verification. Never load a user workspace, gh profile,
// extension, provider or model. A synthetic run cannot produce a live receipt.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {GitDelivery}=require('../core/git-delivery.cjs');
const {EventInbox}=require('../core/event-inbox.cjs');
const {parsePull}=require('../core/event-public-pull.cjs');
const {rules}=require('../core/event-policy.cjs');

const usage='用法 node desktop/scripts/verify-public-pr.cjs --read|--watch https://github.com/owner/repository/pull/1';
const hash=value=>createHash('sha256').update(value).digest('hex');
function requireFact(value) {
  if(!value) throw Object.assign(Error('匿名同步验收未满足预期条件。'),{code:'verification'});
}
function parse(args) {
  if(!args.length || args.length===1 && args[0]==='--help') return null;
  if(args.length!==2 || !['--read','--watch'].includes(args[0])) throw Error(usage);
  return {...parsePull(args[1]),...(args[0]==='--watch'?{watch:true}:{})};
}
function sourceHash() {
  const files=['scripts/verify-public-pr.cjs',...['event-inbox','event-policy','event-public-pull','github-checks','git-delivery',
    'store','engine','project-team','project-threads','workspace','relay-lock'].map(name=>'core/'+name+'.cjs')];
  return hash(JSON.stringify(files.map(file=>[file,hash(fs.readFileSync(path.join(__dirname,'..',file)))])));
}

function localReader() {
  const git=new GitDelivery();
  const command=git.command.bind(git);
  git.command=(root,args,options={})=>{
    requireFact(args[0]==='rev-parse' || args[0]==='remote' && (args.length===1 || args[1]==='get-url'));
    return command(root,args,{...options,extra:{GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:'',
      GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'credential.helper',GIT_CONFIG_VALUE_0:''}});
  };
  return git;
}

function endpoint(scope,commit,href,options) {
  const base='https://api.github.com/repos/'+scope.repository.slice('github.com/'.length);
  requireFact(href.startsWith(base+'/') && options.method==='GET' && options.body===undefined &&
    options.redirect==='error' && options.credentials==='omit' && options.referrerPolicy==='no-referrer' &&
    Object.keys(options.headers).sort().join(',')==='Accept,User-Agent' &&
    options.headers.Accept==='application/vnd.github+json' && options.headers['User-Agent']==='AgentDeck-public-read');
  const suffix=href.slice(base.length);
  const routes=new Map([['/pulls/'+scope.prNumber,'pr']]);
  if(commit) {
    const ref='/commits/'+commit;
    routes.set(ref+'/check-runs?per_page=100','check-runs');
    routes.set(ref+'/status?per_page=100','statuses');
    routes.set('/issues/'+scope.prNumber+'/comments?per_page=30','pr-comment');
    routes.set('/pulls/'+scope.prNumber+'/comments?per_page=30','review-comment');
    routes.set('/issues?state=open&per_page=30','issue');
  }
  const match=/&page=([23])$/.exec(suffix);
  const type=routes.get(match?suffix.slice(0,match.index):suffix);
  requireFact(type && (!match || ['issue','pr-comment','review-comment'].includes(type)));
  return {type,page:match?Number(match[1]):1};
}

function recordPage(row,{value,more},checks) {
  row.more=more;
  if(row.type==='pr') return;
  const outcomes=row.type==='check-runs'?value.check_runs.map(item=>item.conclusion || item.status):
    row.type==='statuses'?value.statuses.map(item=>item.state):null;
  if(!outcomes) {row.rows=value.length;return;}
  row.rows=outcomes.length;
  row.total=value.total_count;
  for(const outcome of outcomes) {
    if(outcome==='success') checks.succeeded++;
    else if(['failure','error','timed_out','startup_failure','action_required'].includes(outcome)) checks.failed++;
    else checks.other++;
  }
}

async function verify(scope,driver) {
  const simulation=driver!==undefined,request=simulation?driver?.request:globalThis.fetch;
  const git=simulation?driver?.git:localReader();
  requireFact(git && typeof request==='function');
  const openedAt=Date.now();
  const watch=scope.watch===true;
  let virtual=openedAt;
  const now=watch && simulation?()=>virtual:Date.now;
  const result={schema:'agentdeck-public-pr-read-v1',transport:simulation?'simulated':'anonymous-https',policyMode:'public-only',
    status:'blocked',openedAt,sourceSha256:sourceHash(),repositorySha256:hash(scope.repository),pr:scope.prNumber,
    previewReads:0,authorized:false,ticks:0,requests:[],checks:{succeeded:0,failed:0,other:0,complete:false},
    events:Object.fromEntries(rules.map(rule=>[rule,0])),pending:0,notices:0,threads:0,dispatches:0,accountCalls:0};
  if(watch) Object.assign(result,{cycles:[],clock:simulation?'simulated':'wall',intervalMinutes:15});
  const store=new Store(':memory:');
  const refused=()=>{result.dispatches++;throw Error('未授权派发。');};
  const engine=new Engine(store,{runStep:refused});
  engine.dispatchInbox=refused;
  engine.gitDelivery=Object.fromEntries(['repo','remotes','text'].map(name=>[name,(...args)=>git[name](...args)]));
  engine.gitDelivery.ghCommand=engine.gitDelivery.findPR=engine.gitDelivery.ghContext=()=>{
    result.accountCalls++;throw Error('禁止访问账号。');
  };
  let phase='preview',commit,timer,inbox,project;
  // The watch uses native timers with the actual delays computed by the
  // scheduler. Tests can advance their own clock only on the simulated path.
  function setTimer(run,after) {
    const item={run,after,scheduledFor:now()+after};
    if(watch && !simulation) {
      const done=Promise.withResolvers();
      item.done=done.promise;
      item.handle=setTimeout(()=>{
        item.startedAt=Date.now();
        run().then(done.resolve,done.reject);
      },after);
    }
    return timer=item;
  }
  function clearTimer(item) {
    if(item?.handle) clearTimeout(item.handle);
    if(timer===item) timer=undefined;
  }
  async function waitFor(item) {
    if(!watch || simulation) {
      if(watch) virtual=item.scheduledFor;
      item.startedAt=now();
      await item.run();
      return;
    }
    let deadline;
    try {
      await Promise.race([item.done,new Promise((_,reject)=>{
        deadline=setTimeout(()=>reject(new Error('公开读取观察超时。')),Math.max(1,openedAt+20*60000-Date.now()));
      })]);
    } finally {clearTimeout(deadline);}
  }
  const publicFetch=async(href,options)=>{
    if(phase==='preview') result.previewReads++;
    requireFact((phase==='authorize' || phase==='tick') && result.requests.length<(watch?27:14));
    const row={phase,method:'GET',...endpoint(scope,commit,href,options),status:null};
    result.requests.push(row);
    const response=await request(href,options);
    row.status=response.status;
    const remaining=response.headers.get('x-ratelimit-remaining'),reset=response.headers.get('x-ratelimit-reset');
    if(/^\d{1,5}$/.test(remaining)) row.remaining=Number(remaining);
    if(/^\d{10}$/.test(reset)) row.resetAt=Number(reset)*1000;
    return response;
  };
  const list=()=>inbox.list({project,limit:100});
  const control=(operation,extra)=>inbox.control({project,operation,version:list().policy.version,...extra});
  try {
    project=await engine.setProject(fs.realpathSync.native(process.cwd()));
    requireFact((await git.repo(project)).root===project);
    inbox=engine.inbox=new EventInbox(engine,{publicOnly:true,publicFetch,now,setTimer,clearTimer,
      onChange:notice=>{if(notice) result.notices++;}});
    requireFact(inbox.publicOnly===true);
    // Only observe the production parser's bounded, verified pages. Do not
    // clone, persist or log the returned JSON, URLs, request headers or text.
    const read=inbox.public.read.bind(inbox.public);
    inbox.public.read=async(...args)=>{
      const page=await read(...args);
      recordPage(result.requests.at(-1),page,result.checks);
      return page;
    };
    const filters={rules:[...rules],interval:15,notify:'all'};
    const preview=await control('preview',{filters,publicURL:scope.url});
    requireFact(!result.previewReads && !result.requests.length && preview.publicURL===scope.url &&
      preview.repositories.length===1 && preview.repositories[0]===scope.repository);
    phase='authorize';
    const policy=await control('save',{confirmed:true,token:preview.token});
    requireFact(policy.enabled && policy.publicPull?.url===scope.url && result.requests.length===1);
    result.authorized=true;
    commit=policy.publicPull.commit;
    result.commitSha256=hash(commit);
    phase='tick';
    inbox.start();
    if(policy.publicRetryAt) throw Object.assign(Error('公开读取额度已用完。'),{code:'rate'});
    requireFact(timer && timer.after===0);
    let previous;
    for(let index=0;index<(watch?2:1);index++) {
      const scheduled=timer,start=result.requests.length,noticesBefore=result.notices;
      if(index) {
        const last=result.requests.at(-1);
        if(list().policy.publicRetryAt || last.remaining!=null && last.remaining<7)
          throw Object.assign(Error('公开读取额度不足以核对第二轮。'),{code:'rate'});
        requireFact(scheduled.after>0 && scheduled.after<=15*60000);
        result.checks={succeeded:0,failed:0,other:0,complete:false};
      }
      await waitFor(scheduled);
      result.ticks++;
      const {policy:after,total}=list();
      const live=inbox.watch.policy(require('../core/project-team.cjs').projectTeamKey(project));
      if(live.issue) throw Object.assign(Error('公开读取未完成。'),{code:live.issue});
      requireFact(after.enabled && after.lastAt>=scheduled.startedAt && timer && timer!==scheduled &&
        timer.after>0 && after.publicPull?.commit===commit);
      if(index) requireFact(scheduled.startedAt>=previous.nextAt && after.lastAt>=previous.lastAt+15*60000);
      const events=Object.fromEntries(rules.map(rule=>[rule,0]));
      const unique=new Map();
      for(let offset=0;offset<total;offset+=100) {
        const {rows}=inbox.list({project,offset,limit:100});
        for(const row of rows) {
          requireFact(row.state==='pending' && row.publicPull && !row.task && row.repository===scope.repository &&
            row.commit===commit && rules.includes(row.rule) && row.id && !unique.has(row.id));
          unique.set(row.id,row.version);
          events[row.rule]++;
        }
      }
      const requests=result.requests.slice(start);
      const checks=requests.filter(row=>['check-runs','statuses'].includes(row.type));
      requireFact(unique.size===total && result.requests.every(row=>row.status===200) &&
        requests.filter(row=>row.type==='pr').length===2 && requests.at(-1).type==='pr' &&
        ['check-runs','statuses','pr-comment','review-comment','issue'].every(type=>requests.some(row=>row.type===type)));
      result.checks.complete=checks.every(row=>row.total===row.rows && !row.more) && checks.reduce((n,row)=>n+row.rows,0)<100;
      result.events=events;
      result.pending=total;
      result.partial=after.partial;
      if(watch) {
        const unchanged=!!previous && previous.unique.size===total &&
          [...unique].every(([id,version])=>previous.unique.get(id)===version);
        if(unchanged) requireFact(result.notices===noticesBefore);
        const cycle={startedAt:scheduled.startedAt,lastAt:after.lastAt,nextAt:after.nextAt,reads:requests.length,
          notices:result.notices-noticesBefore,pending:total,events,checks:result.checks,partial:after.partial,
          ...(index?{unchanged}:{})};
        result.cycles.push(cycle);
        previous={...cycle,unique};
        if(!simulation) console.error('公开只读同步第 '+(index+1)+' 次已核对，共 '+total+' 条待处理事件。');
      }
      if(after.partial) break;
    }
    result.status=result.partial?'partial':'complete';
  } catch(error) {
    result.reason=['network','scope','rate','verification'].includes(error?.code)?error.code:phase;
  } finally {
    phase='stop';
    try {
      if(inbox) {
        if(list().policy.repositories.length) await control('disable');
        const final=list().policy;
        result.disabled=!final.enabled && !final.publicPull && !final.repositories.length && !timer;
      }
    } finally {
      await inbox?.close();
      result.closed=!!inbox?.closed && !inbox.watch.running && !inbox.operations.size && !timer;
      await engine.stop();
      result.threads=store.db.prepare('SELECT COUNT(*) AS n FROM threads').get().n;
      result.integrity=store.db.prepare('PRAGMA integrity_check').get().integrity_check==='ok';
      store.close();
    }
  }
  result.closedAt=Date.now();
  result.sameSource=sourceHash()===result.sourceSha256;
  if(result.previewReads || result.threads || result.dispatches || result.accountCalls || !result.closed ||
      !result.disabled || !result.sameSource || !result.integrity) result.status='blocked';
  return {body:result,sha256:hash(JSON.stringify(result))};
}

async function main(args) {
  const scope=parse(args);
  if(!scope) return console.log(usage);
  const receipt=await verify(scope);
  process.stdout.write(JSON.stringify(receipt,null,2)+'\n');
  if(receipt.body.status!=='complete') process.exitCode=1;
}

if(require.main===module) main(process.argv.slice(2)).catch(()=>{
  console.error('未完成匿名公开 PR 验收。请从 Git 项目根目录提供本项目的公开 PR。'+usage);
  process.exitCode=1;
});

module.exports={parse,endpoint,localReader,simulate:(args,driver)=>verify(parse(args),driver || {})};
