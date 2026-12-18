'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {PassThrough}=require('node:stream');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {watchShutdown,waitForExit,watchNightDisplay}=require('./fixtures/night-shutdown.cjs');
const proof=require('./fixtures/desktop-night-proof.cjs');

function displays() {
  return Object.assign(new EventEmitter(),{
    primary:1,ids:[1,2],
    getAllDisplays(){return this.ids.map(id=>({id}));},
    getPrimaryDisplay(){return {id:this.primary};}
  });
}

test('副屏短时掉线后恢复仍拒绝通过，同时保留窗口事件',()=>{
  const app=new EventEmitter(),win=new EventEmitter();
  const screen=displays(),guard=watchNightDisplay(screen,2,app,()=>true);
  app.emit('browser-window-created',{},win);
  screen.emit('display-removed',{}, {id:3});
  guard.check();
  screen.ids=[1];
  screen.emit('display-removed',{}, {id:2});
  win.emit('show');
  win.emit('hide');
  screen.ids.push(2);
  screen.emit('display-added',{}, {id:2});
  assert.throws(guard.check,/指定副屏已移除.*隐藏后显示/);
});

test('主副屏短暂对调或启动时缺屏，均不可接受',()=>{
  const app=new EventEmitter();
  const screen=displays(),guard=watchNightDisplay(screen,2,app,()=>false);
  assert.throws(()=>watchNightDisplay(displays(),3,new EventEmitter(),()=>false),/指定副屏不可用/);
  screen.primary=2;
  screen.emit('display-metrics-changed');
  screen.primary=1;
  assert.throws(guard.check,/指定副屏成为主屏/);
});

test('关闭请求与关库之间出现的短暂异常阻止发布回执',t=>{
  for(const reason of ['移除','获得焦点','新建窗口','隐藏后显示']) {
    const screen=displays(),app=new EventEmitter(),win=new EventEmitter(),f=station(t);
    let hidden=false;
    const guard=watchNightDisplay(screen,2,app,()=>hidden);
    app.emit('browser-window-created',{},win);
    win.emit('show');
    guard.check();
    hidden=true;
    f.quit(guard.verified(record=>f.records.push(record)));
    if(reason==='移除') screen.emit('display-removed',{}, {id:2});
    if(reason==='获得焦点') app.emit('browser-window-focus',{},win);
    if(reason==='新建窗口') app.emit('browser-window-created',{},new EventEmitter());
    if(reason==='隐藏后显示') win.emit('show');
    f.db.close();
    assert.deepEqual(f.finish(),{prevented:true,exits:[1],records:[]});
    assert.match(f.errors.at(-1)[1].message,new RegExp(reason));
  }
});

test('主屏必须显式选择，不能随主屏切换或缺屏自动回退',()=>{
  const screen=displays(),app=new EventEmitter();
  assert.throws(()=>watchNightDisplay(screen,1,new EventEmitter(),()=>false),/成为主屏/);
  assert.throws(()=>proof.displayRole('auto'),/primary/);
  const guard=watchNightDisplay(screen,1,app,()=>false,proof.displayRole('primary'));
  screen.ids=[1];
  screen.emit('display-removed',{}, {id:2});
  guard.check();
  screen.ids=[1,2];
  screen.primary=2;
  screen.emit('display-metrics-changed');
  screen.primary=1;
  assert.throws(guard.check,/指定主屏成为副屏/);
});

function pipes() {
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
  const done=waitForExit(child,'测试');
  const close=(code=0,signal=null)=>{
    child.stdout.end();
    child.stderr.end();
    child.emit('close',code,signal);
  };
  return {child,done,close};
}

test('zero exit cannot hide a late split UTF-8 workbench error or an unhandled Promise warning',async()=>{
  for(const [stream,text] of [['stderr','工作台关闭失败 store.close'],['stdout','关闭时未保存对话'],
    ['stderr','UnhandledPromiseRejectionWarning: dispatch'],['stdout','Unhandled promise rejection'],
    ['stderr','ERR_UNHANDLED_REJECTION'],['stderr','Uncaught Exception: quit']]) {
    const {child,done,close}=pipes();
    child.emit('exit',0,null);
    for(const byte of Buffer.from(text)) child[stream].write(Buffer.from([byte]));
    child.stderr.write('x'.repeat(9000));
    close();
    await assert.rejects(done,/进程未正常关闭 0/);
  }
});

test('normal Chromium diagnostics and separate pipes do not signal a failure',async()=>{
  const {child,done,close}=pipes();
  child.stderr.write('[285:ERROR:gpu_process_host.cc] GPU sandbox diagnostic\n工作台关');
  child.stdout.write('闭失败\n');
  child.stderr.write('\nExperimentalWarning: SQLite is an experimental feature\n');
  close();
  assert.equal(await done,0);
});

test('a launch failure, a nonzero exit, a broken log pipe and a killed process stay failures',async()=>{
  for(const kind of ['launch','nonzero','pipe','killed']) {
    const {child,done,close}=pipes();
    if(kind==='launch') child.emit('error',Error('launch'));
    if(kind==='pipe') child.stderr.emit('error',Error('pipe'));
    if(kind==='killed') close(null,'SIGTERM');
    else close(kind==='nonzero'?7:0);
    await assert.rejects(done,/launch|pipe|未正常关闭 (?:7|SIGTERM)/);
  }
});

function station(t) {
  const db=new DatabaseSync(':memory:');
  t.after(()=>{if(db.isOpen) db.close();});
  const errors=[],records=[],exits=[];
  const logger={error:(...args)=>errors.push(args)};
  const runtime=Object.assign(new EventEmitter(),{pid:process.pid});
  const app=Object.assign(new EventEmitter(),{quit(){this.emit('before-quit');},exit:code=>exits.push(code)});
  const quit=watchShutdown(app,()=>db,{runtime,logger});
  function finish() {
    let prevented=false;
    app.emit('will-quit',{preventDefault(){prevented=true;}});
    return {prevented,exits,records};
  }
  return {db,quit,finish,errors,logger,runtime,records,exits};
}

test('an exit receipt requires will-quit and the exact SQLite connection to close',t=>{
  const f=station(t);
  f.quit(record=>f.records.push(record));
  assert.deepEqual(f.records,[]);
  f.db.close();
  assert.deepEqual(f.records,[]);
  const {prevented,records,exits}=f.finish();
  assert.deepEqual(exits,[]);
  assert.equal(prevented,false);
  assert.equal(records.length,1);
  assert.ok(Number.isSafeInteger(records[0].at));
  assert.equal(records[0].databaseClosed,true);
  assert.equal(records[0].pid,process.pid);
});

test('an open database or a premature quit cannot publish a successful exit receipt',t=>{
  for(const early of [true,false]) {
    const f=station(t);
    if(early) f.db.close();
    else f.quit(record=>f.records.push(record));
    assert.deepEqual(f.finish(),{prevented:true,exits:[1],records:[]});
    assert.match(f.errors.at(-1)[1].message,early?/尚未结束/:/没有关闭/);
  }
});

test('a shutdown Promise caught and logged after closing SQLite still invalidates the run',async t=>{
  const f=station(t);
  f.quit(record=>f.records.push(record));
  f.db.close();
  await Promise.reject(Error('写入失败')).catch(error=>f.logger.error('工作台关闭失败',error.message));
  assert.deepEqual(f.finish(),{prevented:true,exits:[1],records:[]});
  assert.deepEqual(f.errors[0],['工作台关闭失败','写入失败']);
});

test('unhandled asynchronous failures and failed exit writes cannot leave a successful receipt',t=>{
  for(const name of ['uncaughtException','unhandledRejection']) {
    const f=station(t);
    f.runtime.emit(name,Error('异步失败'));
    assert.deepEqual(f.exits,[1]);
    assert.deepEqual(f.records,[]);
  }
  const f=station(t);
  f.quit(()=>{throw Error('写入失败');});
  f.db.close();
  assert.deepEqual(f.finish(),{prevented:true,exits:[1],records:[]});
});

test('a shutdown receipt binds the phase, process, previous observation and its time window',t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-night-window-'));
  const id=proof.rootId(root);
  const phases=[...proof.phases,'resident'];
  t.after(()=>{
    assert.equal(proof.rootId(root),id);
    for(const phase of phases) {
      const file=path.join(root,phase+'-exit.json');
      if(fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(root);
  });
  for(const phase of phases) {
    const previous='a'.repeat(64),pid=42;
    const check=(hash=previous,worker=pid,start=100,end=200)=>proof.verifyShutdown(root,phase,hash,worker,start,end);
    assert.throws(()=>check());
    const entry=proof.save(root,phase+'-exit',{phase,previous,pid,at:150,databaseClosed:true});
    assert.equal(check(),entry);
    assert.throws(()=>check('b'.repeat(64)));
    assert.throws(()=>check(previous,43));
    assert.throws(()=>check(previous,pid,151));
    assert.throws(()=>check(previous,pid,100,149));
  }
});

test('a correctly hashed result cannot replace the wrong phase or a missing database close',t=>{
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-night-window-'));
  const id=proof.rootId(root);
  const files=[];
  t.after(()=>{
    assert.equal(proof.rootId(root),id);
    for(const file of files) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  const previous='f'.repeat(64);
  for(const [name,extra] of [['set',{phase:'report',databaseClosed:true}],['background',{databaseClosed:false}],
    ['report',{}],['resident',{databaseClosed:'true'}]]) {
    const phase=name+'-exit';
    const sha=proof.save(root,phase,{phase:name,previous,at:150,pid:42,...extra});
    files.push(path.join(root,phase+'.json'));
    assert.equal(proof.read(root,phase).sha256,sha);
    assert.throws(()=>proof.verifyShutdown(root,name,previous,42,100,200));
  }
});
