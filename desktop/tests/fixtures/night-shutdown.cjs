'use strict';

const assert=require('node:assert/strict');
const {format}=require('node:util');

// Chromium also writes startup and graphics diagnostics to stderr. Reject
// workbench failures and uncaught JS errors, not arbitrary stderr output.
const failure=/工作台关闭失败|关闭时未保存对话|持续目标时间记录待核对|交付记录回执保存失败|关闭设备授权失败|关闭电脑直传失败|自动化(?:调度|恢复)失败|Unhandled ?(?:Promise ?)?Rejection|ERR_UNHANDLED_REJECTION|Uncaught ?(?:Exception|Error)/iu;

function waitForExit(child,label) {
  return new Promise((resolve,reject)=>{
    let tail='',fault;
    for(const stream of [child.stdout,child.stderr]) {
      // Keep the decoder and overlap separate for each pipe. A diagnostic
      // can span writes, or be followed by more than a whole tail of output.
      let previous='';
      stream.setEncoding('utf8');
      stream.on('data',part=>{
        const chunk=previous+part;
        fault ||= chunk.match(failure)?.[0];
        previous=chunk.slice(-96);
        tail=(tail+part).slice(-4000);
      });
      stream.once('error',reject);
    }
    child.once('error',reject);
    // 'exit' may fire before the final writes reach the parent.
    child.once('close',(code,reason)=>{
      if(code!==0 || fault) reject(Error(label+' 进程未正常关闭 '+(code ?? reason)+' '+(fault || '')+'\n'+tail));
      else resolve(code);
    });
  });
}

// Observe only the isolated Electron main process. Its normal before-quit
// handler drains the engine and closes this exact connection. An early
// app.exit(0) skips will-quit and cannot produce a successful receipt.
function watchShutdown(app,database,{runtime=process,logger=console}={}) {
  const log=logger.error.bind(logger);
  let fault,publish;
  const fail=reason=>{
    log('跨夜验收进程异常退出',reason);
    app.exit(1);
  };
  runtime.once('uncaughtException',fail);
  runtime.once('unhandledRejection',fail);
  logger.error=(...args)=>{
    fault ||= format(...args).match(failure)?.[0];
    log(...args);
  };
  app.once('will-quit',event=>{
    try {
      assert.ok(publish,'实窗观测尚未结束。');
      assert.ok(!fault,fault);
      assert.equal(database()?.isOpen,false,'实际工作台数据库没有关闭。');
      publish({pid:runtime.pid,at:Date.now(),databaseClosed:true});
    } catch(error) {
      event.preventDefault();
      fail(error);
    }
  });
  return complete=>{
    publish=complete;
    app.quit();
  };
}

// Keep transient failures even when the screen returns before the next sample.
function watchNightDisplay(screen,display,app,isHidden,role='secondary') {
  assert.ok(['primary','secondary'].includes(role),'无效的测试屏幕角色');
  const label=role==='primary'?'主屏':'副屏';
  const faults=new Map();
  function record(reason) {
    if(!faults.has(reason)) faults.set(reason,new Date().toISOString());
  }
  function inspect() {
    const ids=screen.getAllDisplays().map(d=>d.id);
    if(!ids.includes(display)) record('指定'+label+'不可用');
    if((screen.getPrimaryDisplay().id===display)!==(role==='primary'))
      record(role==='primary'?'指定主屏成为副屏':'指定副屏成为主屏');
  }
  screen.on('display-removed',(_,removed)=>{
    if(removed.id===display) record('指定'+label+'已移除');
    inspect();
  });
  screen.on('display-added',inspect);
  screen.on('display-metrics-changed',inspect);
  function check() {
    inspect();
    if(faults.size) throw Error('跨夜窗口异常 '+JSON.stringify({
      display,available:screen.getAllDisplays().map(d=>d.id),events:[...faults]
    }));
  }
  let created=false;
  app.on('browser-window-focus',()=>record('获得焦点'));
  app.on('browser-window-created',(_,win)=>{
    if(created) record('新建窗口');
    created=true;
    win.on('show',()=>{if(isHidden()) record('隐藏后显示');});
  });
  check();
  return {check,verified:save=>exit=>{check();save(exit);}};
}

module.exports={waitForExit,watchShutdown,watchNightDisplay};
