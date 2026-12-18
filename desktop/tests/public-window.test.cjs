'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {parse,verifyCycle,verifyDatabase,sha}=require('./observe-public-window.cjs');

// Pure input checks. No browser, fetch, external repository or issued record.
const temporary=fs.realpathSync.native(os.tmpdir());
const dir=path.join(temporary,'ad-public-events-000000');
const url='https://github.com/fixture/empty/pull/7',commit='a'.repeat(40);
const config={...parse(['--read',dir,url,commit]),version:sha('test-version'),display:2,original:sha('sample')};
test('public window requires a complete explicit request for a temporary folder and a local commit',()=>{
  assert.equal(parse([]),null);
  assert.equal(parse(['--help']),null);
  assert.deepEqual(parse(['--read-standard',dir,url,commit]),{...parse(['--read',dir,url,commit]),standard:true});
  assert.throws(()=>parse(['--read-standard',process.cwd(),url,commit]));
  assert.throws(()=>parse(['--read-standard',dir,url,'HEAD']));
  for(const args of [['--read'],['--read',process.cwd(),url,commit],['--read',dir,url,commit,'extra'],
    ['--read',path.join(dir,'nested'),url,commit],['--read',dir,url,'HEAD'],['--read',dir,url+'?token=test',commit],
    ['--read',dir,'https://example.invalid/fixture/empty/pull/7',commit],['--check',dir,'summary.json']])
    assert.throws(()=>parse(args));
});

test('a missing reply, wrong page, unrequested action or inconsistent window total invalidates the cycle',()=>{
  const feeds=['pr','pr','check-runs','statuses','pr-comment','review-comment','issue','issue','pr'];
  const record={phase:'live-public-window',version:config.version,project:config.original,display:config.display,
    repository:sha(config.scope.repository),commit:sha(commit),number:7,opened:1,synced:2,finished:3,
    reset:true,dispatches:0,accounts:0,blocked:0,notices:1,reads:feeds.length,
    requests:feeds.map((type,index)=>({type,page:index===7?2:1,status:200})),
    total:35,events:{'failed-check':1,'pr-comment':1,'review-comment':2,issue:31}};
  verifyCycle(record,config);
  const visible=structuredClone(record);
  const current={...config,viewVersion:2};
  assert.throws(()=>verifyCycle(record,current));
  visible.pages=Object.fromEntries(Object.entries(record.events).map(([rule,n])=>
    [rule,{count:Math.ceil(n/20) || 1,ids:sha('ids')}]));
  verifyCycle(visible,current);
  const restricted={...current,standard:true};
  assert.throws(()=>verifyCycle(visible,restricted));
  const published={...visible,policyMode:'public-only',accountSync:false,initiallyDisabled:true};
  verifyCycle(published,restricted);
  const withBanner={...restricted,bannerProof:1};
  assert.throws(()=>verifyCycle(published,withBanner));
  const banner={count:35,high:1,otherProjectHidden:true,visible:true,consumed:true};
  verifyCycle({...published,banner},withBanner);
  for(const change of [{count:1},{high:0},{otherProjectHidden:false},{visible:false},{consumed:false}])
    assert.throws(()=>verifyCycle({...published,banner:{...banner,...change}},withBanner));
  assert.throws(()=>verifyCycle(published,current));
  assert.throws(()=>verifyCycle({...published,accountSync:true},restricted));
  assert.throws(()=>verifyCycle({...published,initiallyDisabled:false},restricted));
  visible.pages.issue.count=1;
  assert.throws(()=>verifyCycle(visible,current));
  for(const change of [r=>r.requests.pop(),r=>r.requests[5].status=404,r=>r.requests[7].page=1,
    r=>r.requests[7].page=3,r=>r.requests[8].type='check-runs',r=>r.reset=false,r=>r.number++,
    r=>r.accounts++,r=>r.dispatches++,r=>r.blocked++,r=>r.notices++,r=>r.synced=5,r=>r.total--,
    r=>{r.events.issue=61;r.total+=30;},r=>{r.requests[1].body='unexpected';}]) {
    const copy=structuredClone(record);
    change(copy);
    assert.throws(()=>verifyCycle(copy,config));
  }
});

test('a disabled policy must agree with the original inbox rows, distinct notifications and zero dispatches',t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec("CREATE TABLE threads(id TEXT);CREATE TABLE event_policy_v1(project,enabled,nextAt,body);"+
    "CREATE TABLE event_inbox_v1(id,project,rule,remoteId,repository,commitId,prNumber,priority,state,taskThreadId,taskRunId,revision);"+
    "CREATE TABLE event_notices_v1(eventId,revision)");
  db.prepare('INSERT INTO event_policy_v1 VALUES(?,0,0,?)').run(dir,JSON.stringify({repositories:[]}));
  for(const id of ['a','b']) {
    db.prepare("INSERT INTO event_inbox_v1 VALUES(?,?,'issue',?,?,?,7,'normal','pending',NULL,NULL,?)")
      .run(id,dir,id,config.scope.repository,commit,sha(id));
    db.prepare("INSERT INTO event_notices_v1 VALUES(?,?)").run(id,sha(id));
  }
  const check=()=>verifyDatabase(db,config,{events:{issue:2},total:2});
  check();
  const view={events:{issue:2},total:2,pages:{issue:{ids:sha(JSON.stringify(['a','b']))}}};
  verifyDatabase(db,{...config,viewVersion:2},view);
  view.pages.issue.ids=sha(JSON.stringify(['a','a']));
  assert.throws(()=>verifyDatabase(db,{...config,viewVersion:2},view));
  for(const change of ["UPDATE event_policy_v1 SET enabled=1","UPDATE event_policy_v1 SET nextAt=55",
    "UPDATE event_inbox_v1 SET project='other'","UPDATE event_inbox_v1 SET remoteId='same'",
    "UPDATE event_inbox_v1 SET priority='high'","UPDATE event_inbox_v1 SET taskThreadId='task'",
    "UPDATE event_inbox_v1 SET state='dismissed'","UPDATE event_inbox_v1 SET commitId='stale'",
    "UPDATE event_notices_v1 SET revision='old'","DELETE FROM event_notices_v1","INSERT INTO threads VALUES('x')"]) {
    db.exec('BEGIN');
    try {db.exec(change);assert.throws(check,change);} finally {db.exec('ROLLBACK');}
    check();
  }
});
