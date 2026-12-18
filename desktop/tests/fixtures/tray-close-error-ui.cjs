'use strict';

// Reopen the first tray test's temporary profile. Inject an error after
// real shutdown starts or after the real database closes, never instead.
const {app,BrowserWindow}=require('electron');
const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

module.exports=function checkExit({profile,project,bundle,earlyFault}) {
  const file=path.join(profile,'workspace.sqlite');
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const {Engine}=require(path.join(bundle,'desktop/core/engine.cjs'));
  const original=Store.prototype.close;
  let closed=0,reported=0,began=false,stopped=0;
  const message=earlyFault?'模拟工作台停止派发时报错':'模拟工作台存储收尾失败';
  const fail=error=>{console.error(error);app.exit(1);};
  // An uncaught exception would otherwise show Electron's blocking dialog
  // and prevent the Node timer from recording the failed launch.
  process.once('uncaughtException',fail);
  const deadline=setTimeout(()=>fail(Error('存储报错后工作台没有退出')),15000);
  function inspect() {
    assert.equal(fs.realpathSync.native(file),file);
    const stat=fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.nlink===1);
    const db=new DatabaseSync(file,{readOnly:true});
    try {
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      const rows=db.prepare('SELECT body FROM threads').all().map(row=>JSON.parse(row.body));
      assert.equal(rows.length,1);
      assert.equal(rows[0].id,'tray-thread');
      assert.equal(rows[0].project,project);
      assert.deepEqual(rows[0].runs.map(run=>run.id),['tray-run']);
    } finally {db.close();}
  }
  inspect();
  const begin=Engine.prototype.beginClose,stop=Engine.prototype.stop;
  Engine.prototype.beginClose=function(...args) {
    begin.apply(this,args);
    if(began) return;
    began=true;
    if(earlyFault) throw Error(message);
  };
  Engine.prototype.stop=async function(...args) {
    if(earlyFault) {
      // A second Quit while an interrupted request is still draining must
      // wait for the first shutdown, not run it twice or bypass the store.
      await delay(30);
      app.quit();
      await delay(40);
    }
    await stop.apply(this,args);
    assert.equal(this.stopped,true);
    stopped++;
  };
  Store.prototype.close=function(...args) {
    assert.equal(stopped,1,'应在执行器收尾后关库');
    original.apply(this,args);
    if(this.db.isOpen) return fail(Error('实际数据库没有关闭'));
    closed++;
    if(!earlyFault) throw Error(message);
  };
  const log=console.error;
  console.error=(...args)=>{
    if(args[0]==='工作台关闭失败' && args[1]===message) reported++;
    log(...args);
  };
  app.once('will-quit',event=>{
    clearTimeout(deadline);
    try {
      assert.equal(began,true);
      assert.equal(stopped,1);
      assert.equal(closed,1);
      assert.equal(reported,1);
      inspect();
      console.log('PASS · '+(earlyFault?'停止派发时报错并再次请求退出':'存储收尾失败')+'时仍能退出。执行器停止，实际数据库仅关闭一次、完整性通过，原任务无重派。');
    } catch(error) {event.preventDefault();fail(error);}
  });
  require(path.join(bundle,'desktop/main.cjs'));
  app.whenReady().then(async()=>{
    for(;;) {
      const win=BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html'));
      if(win && win.isVisible() && !win.webContents.isLoading() &&
         await win.webContents.executeJavaScript('!!document.querySelector(\'[data-testid="nav-automations"]\')')) break;
      await delay(40);
    }
    app.quit();
  }).catch(fail);
};
