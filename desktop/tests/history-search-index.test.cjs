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

test('upgrades already indexed file paths and treats separators as equivalent only in file fields',t=>{
  const f=fixture(t);
  const gitPath='desktop/ui/TaskBoard.jsx',windowsPath=gitPath.replaceAll('/','\\');
  const originals=new Map([['git-path',gitPath],['windows-path',windowsPath]]);
  for(const [id,file] of originals) {
    const git=file===gitPath;
    f.store.save(thread(id,{runs:[{id:id+'-run',
      steps:[{id:id+'-step',files:[file],...(git?{output:'修改 '+file,diff:'+++ '+file}:{})}],
      verifications:git?[{id:file}]:[],
    }]}));
  }
  const first=f.open();
  assert.equal(first.persistent,true);
  first.synchronize();

  // Restore the literal file keys and trigrams that v5 persisted for these rows.
  const cache=first.cache;
  const files=cache.prepare("SELECT id,body FROM entries WHERE field='file'").all();
  assert.equal(files.length,2);
  for(const {id,body} of files) {
    const lower=body.toLowerCase();
    cache.prepare('UPDATE entries SET folded=? WHERE id=?').run(lower,id);
    if(first.trigrams) {
      cache.prepare('DELETE FROM grams WHERE rowid=?').run(id);
      cache.prepare('INSERT INTO grams(rowid,value) VALUES(?,?)').run(id,lower);
    }
  }
  cache.exec("UPDATE indexed_threads SET revision='v5:' || substr(revision,4)");

  const upgraded=f.open();
  for(const query of [gitPath,windowsPath]) {
    const {total,results}=upgraded.query({query,kind:'file'});
    assert.equal(total,2);
    assert.deepEqual(results.map(hit=>hit.threadId),[...originals.keys()]);
    for(const hit of results) {
      assert.equal(hit.runId,hit.threadId+'-run');
      assert.equal(hit.stepId,hit.threadId+'-step');
      assert.deepEqual(hit.valuePath,['runs',0,'steps',0,'files',0]);
      assert.equal(hit.matchOffset,0);
      assert.equal(hit.snippet.slice(hit.matchStart,hit.matchEnd),originals.get(hit.threadId));
    }
  }
  assert.deepEqual(upgraded.query({query:windowsPath}).results.map(hit=>hit.field),['file','file']);
  assert.deepEqual(upgraded.query({query:gitPath}).results.map(hit=>hit.field).sort(),['diff','file','file','reply','verification']);
  for(const kind of ['reply','diff','verification']) {
    assert.equal(upgraded.query({query:windowsPath,kind}).total,0);
    assert.equal(upgraded.query({query:gitPath,kind}).total,1);
  }
});

test('matches build locations as file paths and preserves literal verification log matches',t=>{
  const f=fixture(t);
  const file='desktop/ui/TaskBoard.jsx',stored=file.replaceAll('/','\\');
  const location=file+':42:7',otherLocation=file+':43:7';
  f.store.save(thread('build',{runs:[{id:'build-run',steps:[{id:'build-step',files:[stored,'qz']}],
    verifications:[{id:'matching',log:'Error at '+location},{id:'different',log:'Error at '+otherLocation}],
  }]}));
  const index=f.open();
  const highlighted=hit=>hit.snippet.slice(hit.matchStart,hit.matchEnd);
  for(const query of [file,file+':42',stored+':42:7']) {
    const {total,results}=index.query({query,kind:'file'});
    assert.equal(total,1);
    assert.deepEqual(results.map(hit=>[hit.runId,hit.stepId,highlighted(hit)]),[['build-run','build-step',stored]]);
  }
  const {total,results}=index.query({query:location});
  assert.equal(total,2);
  assert.deepEqual(results.map(hit=>[hit.field,hit.recordId,highlighted(hit)]),[
    ['file',undefined,stored],['verification','matching',location],
  ]);
  assert.deepEqual(index.query({query:stored+':42:7'}).results.map(hit=>hit.field),['file']);
  assert.deepEqual(index.query({query:'qz:42'}).results.map(hit=>[hit.field,highlighted(hit)]),[['file','qz']]);
});

test('uses isolated v2 cache without deleting legacy v1 cache and upgrades stale entries cleanly',t=>{
  const f=fixture(t);
  const conflictPath='desktop/项目归档/'+ '长路径段'.repeat(40) +'/冲突 文件.cjs';
  const savedId='524af1ae-edea-4f62-8179-1269d81bc440',checkedAt=1675049608206;
  f.store.save(thread('legacy-cache',{
    title:'旧缓存升级验证',
    runs:[{
      id:'r1',
      prompt:'p',
      state:'failed',
      verifications:[{id:savedId,log:'原验证日志'},{checkedAt,log:'旧验证没有 ID'},{log:'旧验证按位置导航'}],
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
      },{
        id:'s2',provider:'antigravity',state:'failed',
        failure:{kind:'empty',observedPermissionDenial:true,denialReasons:['write-conflict']},
        unverifiedFileChanges:[{status:'conflict',paths:[conflictPath]}],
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

  // 若 v2 缓存中的行修订使用旧版本前缀（模拟内容版本升级），无需源表修订也应自动重建
  const db=new DatabaseSync(f.cacheFile);
  const storedRow=db.prepare('SELECT revision FROM indexed_threads WHERE id=?').get('legacy-cache');
  assert.ok(storedRow && storedRow.revision.startsWith('v8:'));
  const rawRevision=storedRow.revision.slice(3);
  db.prepare('UPDATE indexed_threads SET revision=? WHERE id=?').run('v4:'+rawRevision,'legacy-cache');
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grams'").get()) {
    db.prepare('DELETE FROM grams WHERE rowid IN(SELECT id FROM entries WHERE thread_id=?)').run('legacy-cache');
  }
  db.prepare('DELETE FROM entries WHERE thread_id=?').run('legacy-cache');
  db.close();

  const upgraded=f.open();
  const hit=upgraded.query({query:'旧缓存未索引的恢复原因-V2'});
  assert.equal(hit.total,1);
  assert.deepEqual(hit.results[0].valuePath,['runs',0,'steps',0,'summarySessionRecovery','error']);
  const conflict=upgraded.query({query:conflictPath,kind:'file'});
  assert.equal(conflict.total,1);
  assert.equal(conflict.results[0].snippet,conflictPath);
  assert.deepEqual(conflict.results[0].valuePath,['runs',0,'steps',1,'unverifiedFileChanges',0,'paths',0]);
  const receipts=upgraded.query({query:savedId,kind:'verification'});
  assert.equal(receipts.total,1);
  assert.equal(receipts.results[0].recordId,savedId);
  assert.deepEqual(receipts.results[0].valuePath,['runs',0,'verifications',0,'id']);
  for(const [key,log] of [[String(checkedAt),'旧验证没有 ID'],['index:2','旧验证按位置导航']]) {
    assert.equal(upgraded.query({query:key,kind:'verification'}).total,0);
    assert.equal(upgraded.query({query:log,kind:'verification'}).results[0].recordId,key);
  }

  const verifyDb=new DatabaseSync(f.cacheFile,{readOnly:true});
  const upgradedRevision=verifyDb.prepare('SELECT revision FROM indexed_threads WHERE id=?').get('legacy-cache').revision;
  verifyDb.close();
  assert.equal(upgradedRevision,'v8:'+rawRevision);
});

test('upgrades 2.5.212 cached receipts to search saved script IDs across runs and projects',t=>{
  const f=fixture(t);
  const scriptId='npm:test:review',command='npm run test:review',project='D:\\项目\\甲',otherProject='D:\\项目\\乙';
  const run=(id,record)=>({id,verifications:[{kind:'test',id:id+'-receipt',command,log:'测试完成',...record}]});
  f.store.save(thread('main-project',{project,runs:[run('first',{scriptId}),run('second',{scriptId}),run('legacy')]}));
  f.store.save(thread('other-project',{project:otherProject,runs:[run('other',{scriptId})]}));
  const first=f.open();
  assert.equal(first.persistent,true);
  assert.equal(first.query({query:scriptId}).total,3);
  first.close();

  // Recreate the old cache contents while keeping the source revisions intact.
  const cache=new DatabaseSync(f.cacheFile);
  if(cache.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grams'").get()) {
    cache.prepare('DELETE FROM grams WHERE rowid IN(SELECT id FROM entries WHERE body=?)').run(scriptId);
  }
  cache.prepare('DELETE FROM entries WHERE body=?').run(scriptId);
  cache.exec("UPDATE indexed_threads SET revision='v6:' || substr(revision,4)");
  cache.close();

  const upgraded=f.open();
  for(const kind of ['all','verification']) {
    assert.equal(upgraded.query({query:scriptId,kind}).total,3);
    const {results}=upgraded.query({query:scriptId,kind,project});
    assert.deepEqual(results.map(({runId,recordId,scope,field,valuePath})=>[runId,recordId,scope,field,valuePath]),[
      ['first','first-receipt','verification','verification',['runs',0,'verifications',0,'scriptId']],
      ['second','second-receipt','verification','verification',['runs',1,'verifications',0,'scriptId']],
    ]);
    assert.deepEqual(upgraded.query({query:scriptId,kind,project:otherProject}).results.map(hit=>hit.recordId),['other-receipt']);
  }
  assert.deepEqual(upgraded.query({query:command,project}).results.map(hit=>hit.recordId),
    ['first-receipt','second-receipt','legacy-receipt']);
  const {results}=upgraded.query({query:'first-receipt'});
  assert.deepEqual(results.map(({runId,valuePath})=>[runId,valuePath]),[['first',['runs',0,'verifications',0,'id']]]);
});

test('upgrades 2.5.216 cached receipts to search review continuation reasons without saving the thread again',t=>{
  const f=fixture(t);
  const reason='工作台关闭前未接回原审查。',duplicate='测试与接续记录使用相同原因。';
  f.store.save(thread('continuation-history',{runs:[
    {id:'first',verifications:[{id:'earlier',kind:'test',state:'passed'}]},
    {id:'second',verifications:[
      {id:'passed',kind:'test',state:'passed',reviewContinuation:{state:'skipped',error:reason}},
      {id:'failed',kind:'test',state:'failed',error:duplicate,reviewContinuation:{state:'skipped',error:duplicate}},
    ]},
  ]}));
  const source=f.store.db.prepare('SELECT body, revision FROM threads JOIN history_search_revisions USING(id)');
  const before=source.get();
  const first=f.open();
  assert.equal(first.persistent,true);
  assert.equal(first.query({query:'earlier'}).total,1);
  first.close();

  // Recreate the 2.5.216 derivative, including its FTS rows and unchanged source revision.
  const cache=new DatabaseSync(f.cacheFile);
  if(cache.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='grams'").get()) {
    cache.prepare('DELETE FROM grams WHERE rowid IN(SELECT id FROM entries WHERE body=?)').run(reason);
  }
  cache.prepare('DELETE FROM entries WHERE body=?').run(reason);
  cache.exec("UPDATE indexed_threads SET revision='v7:' || substr(revision,4)");
  cache.close();

  const upgraded=f.open();
  for(const kind of ['error','all']) {
    const query='关闭前未接回';
    const found=upgraded.query({query,kind});
    assert.equal(found.total,1);
    const [hit]=found.results;
    assert.deepEqual([hit.runId,hit.recordId,hit.scope,hit.field,hit.valuePath],
      ['second','passed','verification','error',['runs',1,'verifications',0,'reviewContinuation','error']]);
    assert.equal(hit.snippet.slice(hit.matchStart,hit.matchEnd),query);
    const identical=upgraded.query({query:'使用相同原因',kind});
    assert.equal(identical.total,1);
    assert.equal(identical.results[0].recordId,'failed');
    assert.deepEqual(identical.results[0].valuePath,['runs',1,'verifications',1,'error']);
  }
  assert.deepEqual(source.get(),before);
});

test('indexes visible summary recovery errors according to the displayed timeout reason',t=>{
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

test('indexes visible stderrExcerpt on failed workbench tests and isolates invisible or non-workbench records',t=>{
  const f=fixture(t);
  f.store.save(thread('stderr-search',{
    title:'标准错误节选搜索',
    runs:[{
      id:'run-stderr',
      prompt:'运行项目测试',
      state:'failed',
      verifications:[
        {
          id:'wb-failed-with-stderr',
          kind:'test',
          workbenchTest:true,
          state:'failed',
          command:'npm run test:review',
          log:'MAIN-LOG-ONLY\n中间输出已省略\nTAIL-ONLY',
          stderrExcerpt:'AssertionError: 节选独有错误-STDERR\n    at check (spec.cjs:3:9)\n',
          error:'进程退出码为 2。',
        },
        {
          id:'wb-failed-no-stderr',
          kind:'test',
          workbenchTest:true,
          state:'failed',
          log:'NO-STDERR-LOG',
          error:'无节选原错误-OLD',
        },
        {
          id:'wb-passed-hidden-stderr',
          kind:'test',
          workbenchTest:true,
          state:'passed',
          log:'PASSED-LOG',
          stderrExcerpt:'成功回执隐藏节选-HIDDEN',
        },
        {
          id:'non-wb-failed-stderr',
          kind:'test',
          workbenchTest:false,
          state:'failed',
          log:'NON-WB-LOG',
          stderrExcerpt:'非工作台测试节选-HIDDEN',
        },
        {
          id:'browser-failed-stderr',
          kind:'browser',
          workbenchTest:true,
          state:'failed',
          url:'http://localhost:3000',
          stderrExcerpt:'浏览器记录不应索引节选-HIDDEN',
        },
      ],
    }],
  }));

  const index=f.open();

  const stderrErrorHit=index.query({query:'节选独有错误-STDERR',kind:'error'});
  assert.equal(stderrErrorHit.total,1);
  assert.deepEqual(
    {
      threadId:stderrErrorHit.results[0].threadId,
      runId:stderrErrorHit.results[0].runId,
      scope:stderrErrorHit.results[0].scope,
      field:stderrErrorHit.results[0].field,
      recordId:stderrErrorHit.results[0].recordId,
      valuePath:stderrErrorHit.results[0].valuePath,
      matchOffset:stderrErrorHit.results[0].matchOffset,
    },
    {
      threadId:'stderr-search',
      runId:'run-stderr',
      scope:'verification',
      field:'error',
      recordId:'wb-failed-with-stderr',
      valuePath:['runs',0,'verifications',0,'stderrExcerpt'],
      matchOffset:'AssertionError: '.length,
    },
  );
  assert.equal(stderrErrorHit.results[0].snippet.slice(stderrErrorHit.results[0].matchStart,stderrErrorHit.results[0].matchEnd),'节选独有错误-STDERR');

  assert.equal(index.query({query:'节选独有错误-STDERR',kind:'all'}).total,1);
  assert.equal(index.query({query:'节选独有错误-STDERR',kind:'verification'}).total,0);

  const mainLogHit=index.query({query:'MAIN-LOG-ONLY',kind:'verification'});
  assert.equal(mainLogHit.total,1);
  assert.equal(mainLogHit.results[0].recordId,'wb-failed-with-stderr');
  assert.equal(mainLogHit.results[0].field,'verification');
  assert.deepEqual(mainLogHit.results[0].valuePath,['runs',0,'verifications',0,'log']);
  assert.equal(index.query({query:'MAIN-LOG-ONLY',kind:'error'}).total,0);

  const oldErrorHit=index.query({query:'无节选原错误-OLD',kind:'error'});
  assert.equal(oldErrorHit.total,1);
  assert.equal(oldErrorHit.results[0].recordId,'wb-failed-no-stderr');
  assert.deepEqual(oldErrorHit.results[0].valuePath,['runs',0,'verifications',1,'error']);

  for(const hidden of ['成功回执隐藏节选-HIDDEN','非工作台测试节选-HIDDEN','浏览器记录不应索引节选-HIDDEN']) {
    assert.equal(index.query({query:hidden,kind:'all'}).total,0,hidden);
    assert.equal(index.query({query:hidden,kind:'error'}).total,0,hidden);
  }
});
