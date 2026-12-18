'use strict';

const {createHash}=require('node:crypto');
const {projectTeamKey}=require('./project-team.cjs');
const {normalizeCheck}=require('./github-checks.cjs');
const {ghCoordinates}=require('./git-delivery.cjs');
const {within}=require('./workspace.cjs');

const sourceId='public-pr:';
const checksum=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const positive=value=>Number.isSafeInteger(value) && value>0;
const size=1024*1024;
const problem=(code='scope')=>Object.assign(new Error(code==='scope'?
  '公开 PR、项目远程仓库或本机分支与已核对的版本不符。请核对后重新预览。':
  code==='rate'?'GitHub 公开读取额度暂不可用，请稍后重试。':'无法读取公开 GitHub 数据。'),{code});

function parsePull(url) {
  const match=typeof url==='string' && url.length<=400 &&
    /^https:\/\/github\.com\/([a-zA-Z0-9_-]+)\/(?!\.{1,2}\/)([\w.-]+)\/pull\/([1-9]\d*)\/?$/.exec(url);
  if(!match || !positive(Number(match[3]))) throw new Error('请粘贴本项目 GitHub 公开 PR 的完整链接。');
  const repository=('github.com/'+match[1]+'/'+match[2]).toLowerCase();
  return {url:'https://'+repository+'/pull/'+match[3],repository,prNumber:Number(match[3])};
}

const identity=scope=>checksum(['public-pull',scope.repository,scope.remote,scope.prNumber,scope.repoId,scope.pullId,scope.branch,scope.baseBranch,scope.commit]);
const branchName=value=>typeof value==='string' && /^[\p{L}\p{N}._/-]{1,240}$/u.test(value) &&
  !value.includes('..') && !value.startsWith('-') && !value.endsWith('.') &&
  value.split('/').every(part=>part && !part.startsWith('.') && !part.toLowerCase().endsWith('.lock'));

function validScope(scope) {
  if(!scope || typeof scope!=='object') return false;
  let parsed;
  try {parsed=parsePull(scope.url);} catch {return false;}
  return parsed.repository===scope.repository && parsed.prNumber===scope.prNumber && positive(scope.repoId) &&
    positive(scope.pullId) && positive(scope.openedAt) && branchName(scope.branch) && branchName(scope.baseBranch) &&
    typeof scope.commit==='string' && /^[0-9a-f]{40}$/.test(scope.commit) &&
    typeof scope.remote==='string' && /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,127}$/u.test(scope.remote);
}

function publicSource(policy) {
  const scope=policy?.publicPull;
  if(!policy?.enabled || !validScope(scope) || policy.account!==identity(scope) ||
      policy.repositories?.length!==1 || policy.repositories[0]!==scope.repository)
    throw problem();
  return {publicPull:scope,version:policy.version,project:policy.project,projectKey:projectTeamKey(policy.project),
    threadId:sourceId+policy.account,runId:sourceId+scope.pullId,repository:scope.repository,remote:scope.remote,
    branch:scope.branch,baseBranch:scope.baseBranch,commit:scope.commit,prNumber:scope.prNumber,
    minCommentAt:scope.openedAt,account:policy.account,directory:policy.directory};
}

function retryDeadline(response,now) {
  const exhausted=response.headers.get('x-ratelimit-remaining')==='0';
  const hint=response.headers.get('retry-after') || '';
  const after=/^\d{1,8}$/.test(hint)?now+Number(hint)*1000:hint.endsWith(' GMT')?Date.parse(hint):0;
  const secondary=Number.isSafeInteger(after) && after>now?after:0;
  if(response.status!==429 && !(response.status===403 && (secondary || exhausted)) &&
      !(response.status===200 && exhausted)) return 0;
  const seconds=response.headers.get('x-ratelimit-reset') || '';
  const primary=exhausted && /^\d{10}$/.test(seconds)?Number(seconds)*1000:0;
  const due=Math.max(primary,secondary);
  return due>now?due+1000:now+15*60000;
}

function throttled(reset) {
  const error=problem('rate');
  error.message='GitHub 公开读取限流，请在本机时间 '+new Date(reset).toLocaleString('zh-CN',{hour12:false})+' 后重试。';
  return Object.assign(error,{reset});
}

async function publicJSON(url,signal,request=globalThis.fetch,limits) {
  const target=new URL(url);
  if(target.origin!=='https://api.github.com' || target.username || target.password ||
     !target.pathname.startsWith('/repos/') || target.hash) throw problem();
  const timeout=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  let response;
  try {
    timeout.throwIfAborted();
    response=await request(target.href,{method:'GET',redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',
      headers:{Accept:'application/vnd.github+json','User-Agent':'AgentDeck-public-read'},signal:timeout});
  } catch {throw problem('network');}
  if(response.redirected || response.url && response.url!==target.href) {
    await response.body?.cancel().catch(()=>{});
    throw problem();
  }
  let reset;
  try {reset=limits(response);}
  catch(error) {
    await response.body?.cancel().catch(()=>{});
    throw error;
  }
  if(response.status!==200) {
    await response.body?.cancel().catch(()=>{});
    if(reset) throw throttled(reset);
    throw problem([301,302,303,307,308,401,403,404,410].includes(response.status)?'scope':'network');
  }
  const length=response.headers.get('content-length');
  if(!response.body || response.headers.has('content-range') ||
     length!=null && (!/^\d+$/.test(length) || Number(length)>size) ||
     !/^application\/(?:[\w.-]+\+)?json\s*(?:;|$)/i.test(response.headers.get('content-type') || '')) {
    await response.body?.cancel().catch(()=>{});
    throw problem('network');
  }
  try {
    const blocks=[];
    let total=0;
    for await(const block of response.body) {
      timeout.throwIfAborted();
      total+=block.length;
      if(total>size) throw problem('network');
      blocks.push(block);
    }
    timeout.throwIfAborted();
    if(length!=null && !response.headers.get('content-encoding') && total!==Number(length)) throw problem('network');
    const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(blocks)));
    // Only a terminal page can expire tasks. A pagination header is evidence
    // of more data, never a URL to follow or a source of query parameters.
    const link=response.headers.get('link');
    const more=!!link && link.split(/,\s*(?=<)/).some(part=>
      !/^\s*<[^>]+>\s*;\s*rel\s*=\s*"(?:prev|first)"\s*$/i.test(part));
    return {value,more};
  } catch {throw problem('network');}
}

function validateList(scope,suffix,rows) {
  if(!Array.isArray(rows) || rows.length>30) throw problem('network');
  const root='https://api.github.com/repos/'+scope.repository.slice('github.com/'.length);
  const issue=suffix.startsWith('/issues?') || /^\/issues\/\d+$/.test(suffix);
  const inline=suffix.startsWith('/pulls/');
  for(const row of rows) {
    if(!positive(row?.id)) throw problem('network');
    if(issue && row.repository_url!==undefined && row.repository_url?.toLowerCase()!==root) throw problem('network');
    if(issue && row.pull_request) continue;
    if(!positive(row.user?.id) || typeof row.user.login!=='string' || !row.user.login.trim() ||
        !positive(Date.parse(row.created_at))) throw problem('network');
    if(issue) {
      if(!positive(row.number) || !['open','closed'].includes(row.state) || typeof row.title!=='string' ||
          !row.title.trim() || row.body!==null && typeof row.body!=='string') throw problem('network');
    } else {
      const parent=inline?row.pull_request_url:row.issue_url;
      if(typeof parent!=='string' || parent.toLowerCase()!==root+(inline?'/pulls/':'/issues/')+scope.prNumber ||
          typeof row.body!=='string' || !row.body.trim() || inline && !/^[a-f0-9]{40}$/.test(row.commit_id))
        throw problem('network');
    }
  }
}

class PublicPull {
  constructor(engine,request,now) {
    this.engine=engine;
    this.request=request;
    this.now=now;
    // Anonymous requests share one GitHub allowance across all projects in
    // the profile. Keep only its deadline, independent of policy or account.
    const db=engine.store.db;
    db.exec('CREATE TABLE IF NOT EXISTS event_public_limit_v1(slot INTEGER PRIMARY KEY CHECK(slot=1),retryAt INTEGER NOT NULL)');
    this.readLimit=db.prepare('SELECT retryAt FROM event_public_limit_v1 WHERE slot=1');
    this.saveLimit=db.prepare('INSERT INTO event_public_limit_v1 VALUES(1,?) ON CONFLICT(slot) DO UPDATE SET retryAt=max(retryAt,excluded.retryAt)');
  }
  retryAt() {
    const retry=this.readLimit.get()?.retryAt;
    return Number.isSafeInteger(retry) && retry>this.now()?retry:0;
  }
  async localRead(guard,read) {
    guard();
    // Local Git lookup failures mean the binding cannot be established.
    // Do not turn a missing repository or branch into a network retry.
    try {return await read();}
    catch {guard();throw problem();}
  }
  async local(project,url,guard) {
    const expected=parsePull(url),git=this.engine.gitDelivery;
    const {root}=await this.localRead(guard,()=>git.repo(project));
    if(!within(root,project)) throw problem();
    const remotes=(await this.localRead(guard,()=>git.remotes(root))).filter(row=>row.github && row.single &&
      row.repository.toLowerCase()===expected.repository && /^[\p{L}\p{N}_][\p{L}\p{N}_.-]{0,127}$/u.test(row.name));
    if(remotes.length!==1) throw problem();
    const remote=remotes[0].name;
    const fetchUrl=await this.localRead(guard,()=>git.text(root,['remote','get-url','--all',remote],{signal:guard.signal}));
    guard();
    if(ghCoordinates(fetchUrl).toLowerCase()!==expected.repository) throw problem();
    return {...expected,remote};
  }
  async read(scope,endpoint,guard,single=false) {
    const base='repos/'+scope.repository.slice('github.com/'.length);
    if(typeof endpoint!=='string' || !endpoint.startsWith(base+'/')) throw problem();
    const suffix=endpoint.slice(base.length);
    // Never follow links returned in comments or in API response bodies.
    const parent='/pulls/'+scope.prNumber;
    const detail=/^\/(?:issues|issues\/comments|pulls\/comments)\/[1-9]\d*$/.test(suffix);
    const checks=scope.commit && ['check-runs','status'].some(kind=>suffix==='/commits/'+scope.commit+'/'+kind+'?per_page=100');
    const list=suffix.replace(/&page=[1-9]\d*$/,'');
    if(single?(!detail && !checks && suffix!==parent):!['/issues?state=open&per_page=30',
        '/issues/'+scope.prNumber+'/comments?per_page=30',parent+'/comments?per_page=30'].includes(list)) throw problem();
    guard();
    const retry=this.retryAt();
    if(retry) throw throttled(retry);
    const result=await publicJSON('https://api.github.com/'+endpoint,guard.signal,this.request,response=>{
      guard();
      const reset=retryDeadline(response,this.now());
      if(reset) this.saveLimit.run(reset);
      return reset;
    });
    guard();
    if(single && !checks && result.more) throw problem('network');
    if(!single || detail) validateList(scope,suffix,single?[result.value]:result.value);
    return result;
  }
  async inspect(project,scope,guard) {
    const preview=await this.local(project,scope.url,guard);
    if(preview.remote!==scope.remote || preview.repository!==scope.repository || preview.prNumber!==scope.prNumber) throw problem();
    const name=scope.repository.slice('github.com/'.length);
    const {value:pr}=await this.read(scope,'repos/'+name+'/pulls/'+scope.prNumber,guard,true);
    const validRepo=repo=>positive(repo?.id) && repo.private===false && repo.full_name?.toLowerCase()===name &&
      (!repo.visibility || repo.visibility==='public');
    if(pr.state!=='open' || pr.merged || pr.number!==scope.prNumber || pr.html_url?.toLowerCase()!==scope.url ||
        !validRepo(pr.head?.repo) || !validRepo(pr.base?.repo) || pr.head.repo.id!==pr.base.repo.id) throw problem();
    const binding={...preview,repoId:pr.base.repo.id,pullId:pr.id,branch:pr.head.ref,baseBranch:pr.base.ref,
      commit:pr.head.sha,openedAt:Date.parse(pr.created_at)};
    if(!validScope(binding) || scope.commit && (identity(scope)!==identity(binding) || scope.openedAt!==binding.openedAt)) throw problem();
    await this.verifyHead(project,binding,guard);
    if((await this.local(project,scope.url,guard)).remote!==scope.remote) throw problem();
    return binding;
  }
  async verifyHead(project,binding,guard) {
    if(!validScope(binding)) throw problem();
    const git=this.engine.gitDelivery;
    const {root}=await this.localRead(guard,()=>git.repo(project));
    if(!within(root,project)) throw problem();
    const reference='refs/heads/'+binding.branch;
    // A partial clone must not fetch a missing object using the user's
    // transport or credential helper when the user chose anonymous reads.
    const options={allow:[0,1],signal:guard.signal,extra:{GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''}};
    const resolve=ref=>this.localRead(guard,()=>git.text(root,['rev-parse','--verify','--quiet',ref+'^{commit}'],options));
    const local=await resolve(reference);
    const tracked=local || await resolve('refs/remotes/'+binding.remote+'/'+binding.branch);
    guard();
    if(tracked!==binding.commit) throw problem();
  }
  async state(source,guard,withChecks) {
    const scope=await this.inspect(source.project,source.publicPull,guard);
    const checks=[];
    let checksComplete=true;
    if(withChecks) {
      const base='repos/'+scope.repository.slice('github.com/'.length)+'/commits/'+scope.commit;
      const {value:rows,more:moreChecks}=await this.read(scope,base+'/check-runs?per_page=100',guard,true);
      if(!Array.isArray(rows?.check_runs) || rows.check_runs.length>100 ||
          !Number.isSafeInteger(rows.total_count) || rows.total_count<rows.check_runs.length)
        throw problem('network');
      const ids=new Set();
      for(const row of rows.check_runs) {
        if(!positive(row?.id) || row.head_sha!==scope.commit || typeof row.name!=='string' || !row.name.trim()) throw problem('scope');
        const state=row.conclusion || row.status;
        if(ids.has(row.id) || !['success','failure','cancelled','timed_out','action_required','neutral','skipped',
          'stale','startup_failure','queued','in_progress','waiting','pending','requested'].includes(state)) throw problem('network');
        ids.add(row.id);
        checks.push({...normalizeCheck({name:row.name,conclusion:state.toUpperCase(),
          detailsUrl:row.html_url},scope.repository),id:row.id,commit:row.head_sha});
      }
      const {value:status,more:moreStates}=await this.read(scope,base+'/status?per_page=100',guard,true);
      if(!Array.isArray(status?.statuses) || status.statuses.length>100 || status.sha!==scope.commit ||
          !Number.isSafeInteger(status.total_count) || status.total_count<status.statuses.length) throw problem('network');
      ids.clear();
      for(const row of status.statuses) {
        if(!positive(row?.id) || ids.has(row.id) || typeof row.context!=='string' || !row.context.trim() ||
           !['error','failure','pending','success'].includes(row.state)) throw problem('network');
        ids.add(row.id);
        checks.push({name:row.context,id:'status-'+row.id,state:row.state.toUpperCase(),commit:status.sha});
      }
      checksComplete=!moreChecks && !moreStates && rows.total_count===rows.check_runs.length &&
        status.total_count===status.statuses.length && checks.length<100;
    }
    return {state:'OPEN',number:scope.prNumber,url:scope.url,headRefOid:scope.commit,headRefName:scope.branch,
      baseRefName:scope.baseBranch,checks,checksComplete};
  }
}

module.exports={PublicPull,validScope,publicSource,identity,sourceId,parsePull};
