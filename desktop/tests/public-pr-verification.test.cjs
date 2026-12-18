'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const {parse,simulate}=require('../scripts/verify-public-pr.cjs');

const root=fs.realpathSync.native(process.cwd());
const url='https://github.com/TestOrg/Fixture/pull/4';
const args=['--read',url];
const sha='7'.repeat(40);
const hidden='private-demo-reference';
const repository={id:801,private:false,full_name:'TestOrg/Fixture',visibility:'public'};
const record={created_at:'2026-01-11T01:00:00Z',user:{login:hidden,id:44,type:'User'},body:hidden};
const digest=value=>createHash('sha256').update(value).digest('hex');

function fixtures() {
  const calls=[];
  const f={calls,branch:sha};
  f.git={
    async repo(project) {assert.equal(project,root);return {root};},
    async remotes() {return [{github:true,single:true,name:'origin',repository:'github.com/testorg/fixture'}];},
    async text(project,command,options) {
      assert.equal(project,root);
      if(command[0]==='remote') {
        assert.deepEqual(command,['remote','get-url','--all','origin']);
        return 'git@github.com:TestOrg/Fixture.git';
      }
      assert.equal(options.extra.GIT_NO_LAZY_FETCH,'1');
      assert.equal(options.extra.GIT_ALLOW_PROTOCOL,'');
      if(command.at(-1)==='refs/heads/'+hidden+'^{commit}') return f.branch;
      assert.deepEqual(command,['rev-parse','--verify','--quiet','refs/remotes/origin/'+hidden+'^{commit}']);
      return sha;
    },
  };
  f.request=async(value,options)=>{
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent']);
    const base='https://api.github.com/repos/testorg/fixture/';
    assert.ok(value.startsWith(base));
    const endpoint=value.slice(base.length);
    calls.push(endpoint);
    if(f.override) {
      const replacement=f.override(endpoint);
      if(replacement) return replacement;
    }
    const responses=new Map([
      ['pulls/4',{id:31,state:'open',number:4,html_url:url,created_at:record.created_at,
        head:{ref:hidden,sha,repo:repository},base:{ref:'main',repo:repository}}],
      ['commits/'+sha+'/check-runs?per_page=100',{total_count:2,check_runs:[
        {id:301,name:'build',head_sha:sha,conclusion:'success'},
        {id:302,name:hidden,head_sha:sha,conclusion:'failure'},
      ]}],
      ['commits/'+sha+'/status?per_page=100',{sha,total_count:1,statuses:[{context:'style',state:'success',id:88}]}],
      ['issues/4/comments?per_page=30',[{...record,id:77,issue_url:base+'issues/4'}]],
      ['pulls/4/comments?per_page=30',[{...record,id:78,commit_id:sha,pull_request_url:base+'pulls/4'}]],
      ['issues?state=open&per_page=30',[{...record,id:79,number:9,title:hidden,state:'open'}]],
    ]);
    assert.ok(responses.has(endpoint),endpoint);
    return Response.json(responses.get(endpoint),{headers:{'x-ratelimit-remaining':String(60-calls.length)}});
  };
  return f;
}

function verifyReceipt(receipt) {
  const {body}=receipt;
  assert.equal(receipt.sha256,digest(JSON.stringify(body)));
  assert.equal(body.transport,'simulated');
  assert.equal(body.policyMode,'public-only');
  assert.equal(body.previewReads,0);
  assert.equal(body.accountCalls,0);
  assert.equal(body.threads,0);
  assert.equal(body.dispatches,0);
  assert.equal(body.closed,true);
  assert.equal(body.disabled,true);
  assert.equal(body.integrity,true);
  assert.equal(body.sameSource,true);
  for(const unwanted of [hidden,sha,url,root,'github.com','TestOrg','Bearer','authorization'])
    assert.ok(!JSON.stringify(body).toLowerCase().includes(unwanted.toLowerCase()),unwanted);
}

test('the public verification entry point requires an explicit URL and never upgrades a mock to live reads',async()=>{
  assert.equal(parse([]),null);
  assert.equal(parse(['--help']),null);
  for(const argv of [[url],['--read'],['--read',url,'--account'],['--read',url+'/files'],['--read',url+'?token=foo'],
    ['--read','https://someone@github.com/example/project/pull/9']]) assert.throws(()=>parse(argv));
  await assert.rejects(simulate(args,{}));
  await assert.rejects(simulate(args,{git:fixtures().git}));
});

test('a single explicit read uses the production scheduler exactly once and records only anonymous aggregates',async()=>{
  const f=fixtures();
  f.branch='';
  const receipt=await simulate(args,f),{body}=receipt;
  verifyReceipt(receipt);
  assert.equal(body.status,'complete');
  assert.equal(body.authorized,true);
  assert.equal(body.ticks,1);
  assert.equal(f.calls.length,8);
  assert.equal(body.requests.length,8);
  assert.deepEqual(body.requests.map(item=>item.type),['pr','pr','check-runs','statuses','pr-comment','review-comment','issue','pr']);
  assert.equal(body.requests.filter(row=>row.phase==='authorize').length,1);
  assert.ok(body.requests.every(row=>row.status===200 && row.method==='GET' && row.page===1 && row.more===false));
  assert.equal(body.requests.at(-1).remaining,52);
  assert.deepEqual(body.checks,{succeeded:2,failed:1,other:0,complete:true});
  assert.deepEqual(body.events,{'failed-check':1,'pr-comment':1,'review-comment':1,issue:1});
  assert.equal(body.pending,4);
  assert.equal(body.notices,1);
});

test('a second scheduled observation keeps stable event identities and emits no duplicate notices',async()=>{
  const f=fixtures();
  const receipt=await simulate(['--watch',url],f),{body}=receipt;
  verifyReceipt(receipt);
  assert.equal(body.clock,'simulated');
  assert.equal(body.status,'complete');
  assert.equal(body.ticks,2);
  assert.equal(f.calls.length,15);
  assert.equal(body.pending,4);
  assert.equal(body.notices,1);
  assert.deepEqual(body.cycles.map(row=>[row.reads,row.pending,row.notices]),[[7,4,1],[7,4,0]]);
  const [first,second]=body.cycles;
  assert.equal(second.unchanged,true);
  assert.equal(second.startedAt,first.lastAt+15*60000);
  assert.deepEqual(second.checks,first.checks);
  assert.deepEqual(body.checks,second.checks);
  assert.deepEqual(body.events,first.events);
});

test('an incomplete first cycle, insufficient remaining reads or a changed second branch cannot finish both cycles',async t=>{
  for(const mode of ['partial','rate','branch']) await t.test(mode,async()=>{
    const f=fixtures();
    f.override=endpoint=>{
      if(mode==='partial' && endpoint.startsWith('issues?state=open')) return Response.json(
        Array.from({length:30},(_,index)=>({...record,id:f.calls.length*30+index,number:index+1,title:'issue',state:'open'})),
        {headers:{link:'<https://example.invalid/>; rel="next"'}});
      if(mode==='branch' && f.calls.length===9) f.branch='6'.repeat(40);
      if(mode==='rate' && f.calls.length===8) return Response.json({id:31,state:'open',number:4,html_url:url,
        created_at:record.created_at,head:{ref:hidden,sha,repo:repository},base:{ref:'main',repo:repository}},
        {headers:{'x-ratelimit-remaining':'5'}});
    };
    const receipt=await simulate(['--watch',url],f);
    verifyReceipt(receipt);
    assert.equal(receipt.body.status,mode==='partial'?'partial':'blocked');
    assert.equal(receipt.body.cycles.length,1);
    if(mode==='rate') {
      assert.equal(receipt.body.reason,'rate');
      assert.equal(f.calls.length,8);
    }
    if(mode==='branch') assert.equal(receipt.body.reason,'scope');
  });
});

test('a capped three-page read cannot be reported as complete or follow an untrusted URL',async()=>{
  const f=fixtures();
  let page=0;
  f.override=endpoint=>{
    if(!endpoint.startsWith('issues?')) return;
    ++page;
    return Response.json(Array.from({length:30},(_,index)=>({...record,id:500*page+index,number:500*page+index,
      title:hidden,state:'open'})),{headers:{link:'<https://example.invalid/other?token='+hidden+'>; rel="next"'}});
  };
  const receipt=await simulate(args,f);
  verifyReceipt(receipt);
  assert.equal(receipt.body.status,'partial');
  assert.equal(receipt.body.ticks,1);
  assert.equal(page,3);
  assert.deepEqual(receipt.body.requests.filter(item=>item.type==='issue').map(row=>row.page),[1,2,3]);
  assert.equal(receipt.body.events.issue,90);
  assert.equal(receipt.body.pending,93);
  assert.equal(f.calls.length,10);
});

test('a changed local branch, a rejected request, an empty check list and a quota refusal remain distinct',async t=>{
  for(const mode of ['branch','rate','network','redirect','no-checks']) await t.test(mode,async()=>{
    const f=fixtures();
    if(mode==='branch') f.branch='b'.repeat(40);
    if(mode==='rate') f.override=()=>new Response(hidden,{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':'1944444444'}});
    if(mode==='network') f.override=()=>{throw Error(hidden);};
    if(mode==='redirect') f.override=()=>new Response('',{status:302,headers:{location:'https://example.invalid'}});
    if(mode==='no-checks') f.override=endpoint=>{
      if(endpoint.includes('/check-runs')) return Response.json({total_count:0,check_runs:[]});
      if(endpoint.includes('/status')) return Response.json({sha,total_count:0,statuses:[]});
    };
    const receipt=await simulate(args,f),{body}=receipt;
    verifyReceipt(receipt);
    if(mode==='no-checks') {
      assert.equal(body.status,'complete');
      assert.deepEqual(body.checks,{succeeded:0,failed:0,other:0,complete:true});
      assert.equal(body.events['failed-check'],0);
      return;
    }
    assert.equal(body.status,'blocked');
    assert.equal(body.reason,{branch:'scope',rate:'rate',network:'network',redirect:'scope'}[mode]);
    assert.equal(body.ticks,0);
    assert.equal(f.calls.length,1);
    if(mode==='rate') assert.equal(body.requests[0].resetAt,1944444444000);
    assert.equal(body.pending,0);
    assert.equal(body.authorized,false);
  });
});
