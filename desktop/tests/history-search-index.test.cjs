'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {HistorySearchIndex}=require('../core/history-search-index.cjs');
const {replyTimeoutReason}=require('../core/summary-recovery-view.cjs');

const sha=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const thread=(id,body={})=>({id,title:'历史 '+id,project:'D:\\项目\\甲',updatedAt:42,runs:[],...body});
function fixture(t) {
  const temp=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(temp,'ad-index-'));
  const database=path.join(dir,'history.sqlite');
  const context={database,cacheFile:database+'.history-search-v2.sqlite',store:new Store(database),
    open(){this.index?.close();return this.index=new HistorySearchIndex({database});}};
  t.after(()=>{
    context.index?.close();context.store.close();
    const actual=fs.realpathSync(dir);
    assert.equal(actual,dir);assert.equal(path.dirname(actual),temp);assert.match(path.basename(actual),/^ad-index-[A-Za-z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true});
  });
  return context;
}

test('visible original strings navigate to the exact run, role, archived attempt and verification record',t=>{
  const f=fixture(t),mark='私有秘密';
  const run={id:'work-2',prompt:'原始请求',error:'本轮出错',roles:[{prompt:mark}],
    source:{acceptance:{path:'旧条件.txt',contains:'旧指定词',replyContains:'旧答复词'}},
    steps:[{id:'author',roleName:'编写员',attempt:3,goal:'当前目标',output:'当前回复',rawOutput:'原始模型文字',
      detail:'当前执行进度',diff:'+新差异',files:['现有.md'],error:'本次错误',failure:{kind:'auth',hint:'登录提示'},
      previewNote:'人工试用记录',visualEvidence:{error:'测量错误'},
      role:{prompt:mark},sessionId:mark,handoff:{goal:'交接目标'},
      attemptHistory:[{attempt:1,output:'归档回复',diff:'+旧差异',files:['往期.md'],error:'归档错误',rawOutput:mark}],
      branchAcceptance:{path:'职位.md',contains:'职位条件'},branchChecks:[{checkedAt:7,attempt:2,detail:'分支旧回执',sha256:'分支摘要'}]}],
    deliveryBaseline:{sha256:'开始时摘要'},deliveryChecks:[{checkedAt:8,detail:'验收纪要',sha256:'证据摘要',replySHA256:'答复摘要'}],
    verifications:[{id:'test1',log:'本机测试输出',command:'npm run check',error:'命令错误',imageBytes:mark},
      {id:'browser1',url:'http://localhost/首页',hasImage:true,imageSHA256:'图片证据摘要',steps:[{action:'fill',selector:'#账户',value:mark},{action:'assertText',value:'合法断言'}],
        results:[{detail:'输入成功'},{selector:'#检验',detail:'浏览器测试结果'}]}],
    parallel:{error:'并行异常',review:{diff:'+合并差异',files:['合并.md'],branches:[{id:'author',diff:'+独立差异',files:['独立.md']}]},
      checks:[{id:'parallel1',command:'node --test',log:'合并验证日志',error:'合并错误',deliveries:[{stepId:'author',path:'预览.md',detail:'核对签名'}]}]}};
  const original=thread('老任务',{title:'很早以前的任务',runs:[run]});f.store.save(original);
  const index=f.open(),one=query=>{
    const result=index.query({query});
    assert.equal(result.total,1,query);
    const hit=result.results[0];
    const value=hit.valuePath.reduce((obj,key)=>obj[key],original);
    assert.equal(hit.matchOffset,value.indexOf(query),query);
    assert.equal(hit.snippet.slice(hit.matchStart,hit.matchEnd),query);
    assert.equal(hit.threadTitle,original.title);
    return hit;
  };
  for(const [query,scope,field,attempt,id] of [
    ['很早以前','thread','title'],['原始请求','run','prompt'],['本轮出错','run','error'],
    ['当前目标','step','prompt',3],['交接目标','step','prompt',3],['当前回复','step','reply',3],
    ['原始模型文字','step','reply',3],['当前执行进度','step','reply',3],['人工试用记录','step','verification',3],['测量错误','step','error',3],
    ['新差异','step','diff',3],['现有.md','step','file',3],
    ['登录提示','step','error',3],['归档回复','attempt','reply',1],['旧差异','attempt','diff',1],['往期.md','attempt','file',1],['归档错误','attempt','error',1],
    ['旧条件.txt','delivery','file'],['旧答复词','delivery','verification'],['开始时摘要','delivery','verification'],['验收纪要','delivery','verification',undefined,'8'],
    ['答复摘要','delivery','verification',undefined,'8'],['职位.md','branch-delivery','file',3],['分支旧回执','branch-delivery','verification',2,'7'],
    ['本机测试输出','verification','verification',undefined,'test1'],['命令错误','verification','error',undefined,'test1'],
    ['合法断言','verification','verification',undefined,'browser1'],['浏览器测试结果','verification','verification',undefined,'browser1'],
    ['图片证据摘要','verification','verification',undefined,'browser1'],
    ['合并差异','parallel-review','diff'],['合并.md','parallel-review','file'],['并行异常','parallel-review','error'],
    ['独立差异','parallel-branch','diff'],['独立.md','parallel-branch','file'],
    ['合并验证日志','parallel-check','verification',undefined,'parallel1'],['合并错误','parallel-check','error',undefined,'parallel1'],
    ['预览.md','parallel-check','file',undefined,'parallel1'],['核对签名','parallel-check','verification',undefined,'parallel1']
  ]) {
    const hit=one(query);
    assert.deepEqual([hit.scope,hit.field,hit.attempt,hit.recordId],[scope,field,attempt,id],query);
    if(hit.stepId) {assert.equal(hit.stepId,'author');assert.equal(hit.roleName,'编写员');}
    if(scope!=='thread') assert.equal(hit.runId,'work-2');
  }
  assert.equal(index.query({query:mark}).total,0);
});

test('single and double Chinese characters, punctuation, operator syntax and Unicode offsets search literally',t=>{
  const f=fixture(t),prefix='前🙂'.repeat(160);
  const value=prefix+'原中😺文  _%*?" OR "" [ab].+😀 İ ß ΟΣ CODE。\0后段标点。';
  f.store.save(thread('unicode',{runs:[{id:'r',steps:[{id:'s',output:value,rawOutput:value}]}]}));
  const index=f.open();
  for(const [query,actual] of [['原','原'],['原中','原中'],['😺文','😺文'],['  _%','  _%'],['*?" OR ""','*?" OR ""'],
    ['[ab].+','[ab].+'],['😀','😀'],['i\u0307','İ'],['SS','ß'],['οσ','ΟΣ'],['code','CODE'],['后段标点。','后段标点。']]) {
    const hit=index.query({query,kind:'reply'}).results[0];
    assert.ok(hit,query);
    assert.equal(hit.matchOffset,value.indexOf(actual),query);
    assert.equal(hit.snippet.slice(hit.matchStart,hit.matchEnd),actual,query);
    assert.ok(hit.snippet.length<160);
  }
  for(const query of ['" OR bogus','[^中]','_%%','x?*y']) assert.equal(index.query({query}).total,0,query);
  assert.deepEqual(index.query({query:'  '}),{results:[],total:0,offset:0,limit:30,hasMore:false});
  assert.throws(()=>index.query({query:'x'.repeat(257)}),/256/);
});

test('same-millisecond replacement, deletion/reinsertion and removal invalidate only their own archived strings',t=>{
  const f=fixture(t);
  const first=thread('changed',{title:'先前字样'}),still=thread('stable',{title:'固定字样'});
  f.store.save(first);f.store.save(still);
  const index=f.open();assert.equal(index.query({query:'字样'}).total,2);
  const reads=[],read=index.readThread;
  index.readThread={get(id){reads.push(id);return read.get(id);}};
  first.title='替换字样';f.store.save(first);
  assert.equal(index.query({query:'先前'}).total,0);
  assert.equal(index.query({query:'替换'}).total,1);
  assert.deepEqual(reads,['changed']);
  f.store.db.prepare('DELETE FROM threads WHERE id=?').run('changed');
  f.store.save(thread('changed',{title:'重建字样'}));
  assert.equal(index.query({query:'替换'}).total,0);
  assert.equal(index.query({query:'重建'}).total,1);
  assert.deepEqual(reads,['changed','changed']);
  f.store.db.prepare('DELETE FROM threads WHERE id=?').run('changed');
  assert.equal(index.query({query:'重建'}).total,0);
  assert.equal(index.query({query:'固定'}).total,1);
  assert.deepEqual(reads,['changed','changed']);
  assert.throws(()=>index.source.exec("DELETE FROM threads"),/readonly/i);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM threads').get().n,1);
});

test('project, field, stable ordering and bounded pages apply before offset',t=>{
  const f=fixture(t);
  for(const id of ['d','b','a','c']) {
    const project=id==='b'?'D:\\其他':'D:\\项目\\甲';
    f.store.save(thread(id,{title:'查找项目 '+id,project,updatedAt:id==='d'?500:42,runs:[{id:'r',prompt:'查找项目 '+id,
      steps:[{id:'s',output:('查找项目 '+id+' ').repeat(1500)}]}]}));
  }
  const index=f.open(),query={query:'查找项目',project:'d:/项目/甲/',kind:'reply',limit:2};
  const first=index.query(query),next=index.query({...query,offset:2});
  assert.deepEqual(first.results.map(x=>x.threadId),['d','a']);
  assert.equal(first.total,3);assert.equal(first.hasMore,true);
  assert.deepEqual(next.results.map(x=>x.threadId),['c']);assert.equal(next.hasMore,false);
  assert.ok(JSON.stringify(first).length<1000);
  assert.deepEqual(index.query(query),first);
  assert.equal(index.query({query:'查找项目'}).total,12);
  assert.equal(index.query({query:'查找项目',offset:12}).results.length,0);
  assert.throws(()=>index.query({...query,limit:51}),/页码/);
});

test('an existing valid cache survives worker restart and does not reread matching archived bodies',t=>{
  const f=fixture(t);f.store.save(thread('cache',{title:'热启动存档'}));
  const original=f.open();
  assert.equal(original.query({query:'热启动存档'}).total,1);
  const next=f.open();
  assert.equal(next.persistent,true);
  next.readThread={get(){assert.fail('unchanged source bodies must not be read on restart');}};
  assert.equal(next.query({query:'热启动存档'}).total,1);
  f.store.set('example',42);
  assert.equal(next.query({query:'热启动存档'}).total,1);
});

for(const type of ['sqlite','plain','empty']) test('occupied cache filename remains byte-identical: '+type,t=>{
  const f=fixture(t);f.store.save(thread('collision',{title:'完整旧历史'}));
  if(type==='sqlite') {
    const own=new DatabaseSync(f.cacheFile);
    own.exec("CREATE TABLE unrelated(value TEXT); INSERT INTO unrelated VALUES('important')");
    own.close();
  } else fs.writeFileSync(f.cacheFile,type==='empty'?'':'Important content that is not a database.');
  const before=sha(f.cacheFile);
  const index=f.open();assert.equal(index.persistent,false);
  assert.equal(index.query({query:'旧历史'}).total,1);
  f.store.save(thread('changed',{title:'刚存的历史'}));
  assert.equal(index.query({query:'刚存的历史'}).total,1);
  assert.equal(sha(f.cacheFile),before);
  for(const suffix of ['-wal','-shm','-journal']) assert.equal(fs.existsSync(f.cacheFile+suffix),false);
  if(type==='sqlite') {
    const read=new DatabaseSync(f.cacheFile,{readOnly:true});
    assert.deepEqual(read.prepare('SELECT name FROM sqlite_schema').all().map(x=>x.name),['unrelated']);
    assert.equal(read.prepare('SELECT value FROM unrelated').get().value,'important');
    read.close();
  }
});

test('indexes visible summarySessionRecovery errors on step and attemptHistory with dedup and privacy',t=>{
  const f=fixture(t);
  f.store.save(thread('recovery-errors',{
    title:'汇总恢复会话搜索',
    runs:[{
      id:'r1',
      prompt:'汇总进度',
      state:'failed',
      steps:[
        {
          id:'s1',
          kind:'summary',
          role:'项目经理',
          access:'read',
          state:'failed',
          error:'主步骤宿主错误',
          summarySessionRecovery:{
            state:'failed',
            sessionId:'secret-session-id-step',
            prompt:'secret prompt text',
            params:{token:'secret-param'},
            error:'触发恢复的唯一原因-STEP',
            recoveryError:'新会话恢复失败原因-STEP',
          },
          attemptHistory:[
            {
              attempt:1,
              state:'failed',
              error:'历史宿主错误重复项',
              summarySessionRecovery:{
                state:'failed',
                sessionId:'secret-session-id-attempt-1',
                error:'历史宿主错误重复项',
                recoveryError:'历史尝试恢复失败原因-A1',
              },
            },
            {
              attempt:2,
              state:'completed',
              error:'历史尝试错误',
              summarySessionRecovery:{
                state:'completed',
                sessionId:'secret-session-id-attempt-2',
                error:'历史尝试触发原因-A2',
                recoveryError:'已完成状态不应索引此恢复错误-A2',
              },
            },
            {
              attempt:3,
              state:'failed',
              error:'历史宿主错误-A3',
              summarySessionRecovery:{
                state:'failed',
                error:'历史重复原因-A3',
                recoveryError:'历史重复原因-A3',
              },
            },
          ],
        },
        {
          id:'s2',
          kind:'summary',
          role:'项目经理',
          access:'read',
          state:'completed',
          output:'无恢复记录步骤',
        },
      ],
    }],
  }));

  const index=f.open();

  const stepTrigger=index.query({query:'触发恢复的唯一原因-STEP'});
  assert.equal(stepTrigger.total,1);
  assert.deepEqual(
    {
      scope:stepTrigger.results[0].scope,
      field:stepTrigger.results[0].field,
      attempt:stepTrigger.results[0].attempt,
      valuePath:stepTrigger.results[0].valuePath,
      matchOffset:stepTrigger.results[0].matchOffset,
    },
    {
      scope:'step',
      field:'error',
      attempt:1,
      valuePath:['runs',0,'steps',0,'summarySessionRecovery','error'],
      matchOffset:0,
    },
  );
  assert.match(stepTrigger.results[0].snippet,/触发恢复的唯一原因-STEP/);

  const stepRecovery=index.query({query:'新会话恢复失败原因-STEP'});
  assert.equal(stepRecovery.total,1);
  assert.equal(stepRecovery.results[0].scope,'step');
  assert.equal(stepRecovery.results[0].field,'error');
  assert.equal(stepRecovery.results[0].attempt,1);
  assert.deepEqual(stepRecovery.results[0].valuePath,['runs',0,'steps',0,'summarySessionRecovery','recoveryError']);

  const attempt1Recovery=index.query({query:'历史尝试恢复失败原因-A1'});
  assert.equal(attempt1Recovery.total,1);
  assert.equal(attempt1Recovery.results[0].scope,'attempt');
  assert.equal(attempt1Recovery.results[0].field,'error');
  assert.equal(attempt1Recovery.results[0].attempt,1);
  assert.deepEqual(attempt1Recovery.results[0].valuePath,['runs',0,'steps',0,'attemptHistory',0,'summarySessionRecovery','recoveryError']);

  // attempt 1 的 summarySessionRecovery.error 与宿主 error 完全一致时去重，仅保留宿主 error 一条命中
  const dedupedHostError=index.query({query:'历史宿主错误重复项'});
  assert.equal(dedupedHostError.total,1);
  assert.deepEqual(dedupedHostError.results[0].valuePath,['runs',0,'steps',0,'attemptHistory',0,'error']);

  // state === 'completed' 时 summarySessionRecovery.error 可见，但 recoveryError 不可见，不索引
  assert.equal(index.query({query:'历史尝试触发原因-A2'}).total,1);
  assert.equal(index.query({query:'已完成状态不应索引此恢复错误-A2'}).total,0);

  // attempt 3 中 recoveryError 与 record.error 相同，去重后仅索引 summarySessionRecovery.error 一条
  const dedupedSame=index.query({query:'历史重复原因-A3'});
  assert.equal(dedupedSame.total,1);
  assert.deepEqual(dedupedSame.results[0].valuePath,['runs',0,'steps',0,'attemptHistory',2,'summarySessionRecovery','error']);

  // 隐私字段（sessionId、prompt、params）不进入索引
  assert.equal(index.query({query:'secret-session-id-step'}).total,0);
  assert.equal(index.query({query:'secret-session-id-attempt-1'}).total,0);
  assert.equal(index.query({query:'secret prompt text'}).total,0);
  assert.equal(index.query({query:'secret-param'}).total,0);
});

test('uses isolated v2 cache without deleting legacy v1 cache and upgrades stale entries cleanly',t=>{
  const f=fixture(t);
  f.store.save(thread('legacy-cache',{
    title:'旧缓存升级验证',
    runs:[{
      id:'r1',
      prompt:'p',
      state:'failed',
      steps:[{
        id:'s1',
        kind:'summary',
        role:'项目经理',
        access:'read',
        state:'failed',
        summarySessionRecovery:{
          state:'failed',
          error:'旧缓存未索引的恢复原因-V2',
        },
      }],
    }],
  }));

  // 模拟旧版程序已在同一工作区生成 .history-search-v1.sqlite，且源数据库不再发生修订
  const legacyV1File=f.database+'.history-search-v1.sqlite';
  const legacyV1=new DatabaseSync(legacyV1File);
  legacyV1.exec("CREATE TABLE indexed_threads(id TEXT PRIMARY KEY, revision TEXT NOT NULL); INSERT INTO indexed_threads VALUES('legacy-cache','legacy-rev');");
  legacyV1.close();
  const v1Before=sha(legacyV1File);

  // 新版首次打开时创建独立 .history-search-v2.sqlite 并完成索引，同时保留旧版 v1 文件不变
  const first=f.open();
  assert.equal(first.persistent,true);
  assert.equal(first.query({query:'旧缓存未索引的恢复原因-V2'}).total,1);
  assert.equal(fs.existsSync(f.cacheFile),true);
  assert.equal(sha(legacyV1File),v1Before);

  // 模拟旧版在并发/交错打开时改写 v1 缓存且源数据库 data_version 未变化，新版查询仍保持准确
  const concurrentV1=new DatabaseSync(legacyV1File);
  concurrentV1.exec("DELETE FROM indexed_threads; INSERT INTO indexed_threads VALUES('legacy-cache','old-v1-overwrite');");
  concurrentV1.close();
  assert.equal(first.query({query:'旧缓存未索引的恢复原因-V2'}).total,1);
  first.close();

  // 若 v2 缓存中的行修订缺少 'v2:' 前缀（模拟内容版本升级），无需源表修订也应自动重建
  const db=new DatabaseSync(f.cacheFile);
  const storedRow=db.prepare('SELECT revision FROM indexed_threads WHERE id=?').get('legacy-cache');
  assert.ok(storedRow && storedRow.revision.startsWith('v2:'));
  const rawRevision=storedRow.revision.slice(3);
  db.prepare('UPDATE indexed_threads SET revision=? WHERE id=?').run(rawRevision,'legacy-cache');
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grams'").get()) {
    db.prepare('DELETE FROM grams WHERE rowid IN(SELECT id FROM entries WHERE thread_id=?)').run('legacy-cache');
  }
  db.prepare('DELETE FROM entries WHERE thread_id=?').run('legacy-cache');
  db.close();

  const upgraded=f.open();
  const hit=upgraded.query({query:'旧缓存未索引的恢复原因-V2'});
  assert.equal(hit.total,1);
  assert.deepEqual(hit.results[0].valuePath,['runs',0,'steps',0,'summarySessionRecovery','error']);

  const verifyDb=new DatabaseSync(f.cacheFile,{readOnly:true});
  const upgradedRevision=verifyDb.prepare('SELECT revision FROM indexed_threads WHERE id=?').get('legacy-cache').revision;
  verifyDb.close();
  assert.equal(upgradedRevision,'v2:'+rawRevision);
});

test('indexes historical summary recovery errors according to the displayed timeout reason',t=>{
  const f=fixture(t);
  f.store.save(thread('timeout-visibility',{runs:[{id:'run',steps:[{id:'step',attempt:2,attemptHistory:[{
    attempt:1,state:'failed',error:'底层原始错误',failure:{recoverableKind:'reply-timeout'},
    summarySessionRecovery:{state:'failed',error:replyTimeoutReason,recoveryError:'底层原始错误'},
  }]}]}]}));
  const index=f.open();
  assert.equal(index.query({query:replyTimeoutReason}).total,0);
  const recovered=index.query({query:'底层原始错误'}).results.filter(hit=>hit.valuePath.includes('summarySessionRecovery'));
  assert.equal(recovered.length,1);
  assert.deepEqual(recovered[0].valuePath,['runs',0,'steps',0,'attemptHistory',0,'summarySessionRecovery','recoveryError']);
});
