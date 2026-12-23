'use strict';
const {diagnoseSession}=require('./session-diagnostic.cjs');

const {assertTestDisplay}=require('./fixtures/windows-ui-display.cjs');
const primaryMode=process.env.AGENTDECK_UI_TEST_PRIMARY==='1';
const displayLabel=primaryMode?'主屏':'右侧副屏';
const screenLabel=primaryMode?'主屏':'副屏';

const {app,BrowserWindow,clipboard,ipcMain,screen}=require('electron');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),http=require('node:http'),os=require('node:os'),path=require('node:path');
const {createInterface}=require('node:readline');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-verification-log-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || fs.existsSync(database) ||
    [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())) {
  console.error('日志回归需要新的隔离测试目录。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP,'desktop');
const {Store}=require(path.join(desktop,'core/store.cjs'));
const windowsUiSuites=require(path.join(desktop,'core/windows-ui-suites.cjs'));
const project=path.join(root,'project');
const otherProject=path.join(root,'other-project');
const oldLog=Array.from({length:40},(_,i)=>`OLD-FAILED-${i}\n`).join('');
const earlyStderr='AssertionError: 保留中文断言 🧪\r\n\r\n    at check (review-fail.cjs:3:9)\r\n';
const now=Date.now();
const passedBrowserId='review-browser-passed-2d03f9f3-3607-4e0a-bb19-496803d548e7';
const boardStartedAt=now-16000;
const boardFinishedAt=boardStartedAt+100;
const boardReceipts=[
  {id:'board-review-cancelled',scriptId:'npm:test:review',state:'interrupted',reviewInterruption:'cancelled',
    preReview:{writeVersion:0,lastWriteAt:0},
    reviewStages:{receiptId:'board-review-cancelled',stages:{
      node:{startedAt:boardStartedAt+5,finishedAt:boardStartedAt+25},
      'windows-ui':{startedAt:boardStartedAt+30,suites:{completed:2,total:18,passed:1,failed:1}},
    }}},
  {id:'board-review-timeout',scriptId:'npm:test:review',state:'failed',reviewInterruption:'timeout',
    preReview:{writeVersion:0,lastWriteAt:0},
    reviewStages:{receiptId:'board-review-timeout',stages:{
      'windows-ui':{startedAt:boardStartedAt+30,suites:{completed:1,total:18}},
    }}},
  {id:'board-review-old',command:'npm run test:review',state:'interrupted',workbenchTest:true},
  {id:'board-review-failed',scriptId:'npm:test:review',state:'failed',workbenchTest:true,exitCode:1},
];
fs.mkdirSync(profile,{recursive:true});
fs.mkdirSync(project);
fs.mkdirSync(otherProject);
fs.writeFileSync(path.join(project,'package.json'),JSON.stringify({private:true,scripts:{test:'node emit.cjs','test:review':'node review-fail.cjs'}}));
fs.writeFileSync(path.join(project,'emit.cjs'),`
  const fs=require('node:fs');
  fs.appendFileSync('test-count.txt','test\\n');
  const emit=(stage,lines)=>{
    for(let i=0;i<lines;i++) console.log('BATCH-'+stage+'-'+i+' '+'.'.repeat(80));
    console.log('END-BATCH-'+stage);
  };
  console.log('FIRST-OUTPUT');
  emit(1,32);
  let stage=2;
  const timer=setInterval(()=>{
    if(!fs.existsSync('stage-'+stage)) return;
    emit(stage,stage===5?950:32);
    if(stage++===8) clearInterval(timer);
  },30);
`);
const seed=new Store(database);
try {
  seed.set('project',project);
  seed.set('tools',{codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')});
  const windowsSummary=(exitCode,overrides={},defaultRow='通过 · 退出码 0 · 12ms')=>[
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    '[Windows UI] 检查汇总（18 套）',
    ...windowsUiSuites.map(([name])=>name+' · '+(overrides[name] || defaultRow)),
    '[Windows UI] 测试前源文件 SHA-256 '+'a'.repeat(64),
    '[Windows UI] 测试后源文件 SHA-256 '+'a'.repeat(64),
    '[Windows UI] 总退出码 '+exitCode,
    '[Review] 阶段 2/2（npm run test:windows-ui）'+(exitCode?'未通过（退出码 1）。':'通过（退出码 0）。'),
  ];
  const reviewPassLog=[
    ...windowsSummary(0,{
      'smoke-verification-log-ui.cjs':'通过 · 退出码 0 · 38738ms',
      'smoke-history-search-ui.cjs':'通过 · 退出码 0 · 30830ms',
      'smoke-named-browser-receipts.cjs':'通过 · 退出码 0 · 21446ms',
      'smoke-background-startup.cjs':'通过 · 退出码 0 · 0ms',
    }),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 746 · 通过 746 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  const reviewLegacyUntimedLog=[
    ...windowsSummary(0,{},'通过 · 退出码 0'),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 746 · 通过 746 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ].join('\n');
  const reviewMixedLog=[
    ...windowsSummary(1,{
      'smoke-readonly-result-ui.cjs':'失败 · 退出码 1 · 4500ms',
      'smoke-tray-overview.cjs':'未执行 · 退出码 未知',
      'smoke-diff-review.cjs':'中断 · 退出码 未知 · 3200ms',
      'smoke-composer-order-ui.cjs':'通过 · 退出码 0 · 2100ms',
    }),
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 1）。',
  ].join('\n');
  const reviewPartialFailLog=[
    '✖ failing case in smoke fixture',
    '[Review] 阶段 1/2（npm test）未通过（退出码 2）。',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 未通过（退出码 2）',
    '[Review] Node 统计 总数 5 · 通过 4 · 失败 未取得 · 跳过 未取得',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未执行',
    '[Review] Windows UI 统计 未执行',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
  ].join('\n');
  const reviewLongFailTail=[
    'controlled-failure.cjs · 失败 · 退出码 2',
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 5 · 通过 5 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 2）',
    '[Review] Windows UI 统计 18 套',
    '[Review] 审查前组合测试未通过（总退出码 2）。',
  ].join('\n');
  fs.writeFileSync(path.join(project,'review-fail.cjs'),`
    const fs=require('node:fs');
    const {setTimeout:delay}=require('node:timers/promises');
    const wait=async name=>{while(!fs.existsSync(name)) await delay(25);};
    console.log('REVIEW-HEAD\\n'+'H'.repeat(4000));
    (async()=>{
      await wait('emit-review-error');
      process.stderr.write(${JSON.stringify(earlyStderr)});
      await wait('release-review-failure');
      console.log('M'.repeat(90000));
      console.log(${JSON.stringify(reviewLongFailTail)});
      process.exitCode=2;
    })().catch(error=>{console.error(error);process.exitCode=1;});
  `);
  seed.save({id:'logs',project,title:'日志回归',createdAt:now-10000,updatedAt:now,runs:[
    {
      id:'review-receipt-run',state:'completed',createdAt:now-10000,finishedAt:now-6000,prompt:'组合测试回执摘要',
      steps:[{id:'review',roleId:'reviewer',roleName:'审查员',provider:'codex',access:'read',kind:'review',state:'completed',goal:'核对',output:'完成。'}],
      verifications:[
        {id:'review-pass',kind:'test',scriptId:'npm:test:review',command:'npm run test:review',workbenchTest:true,state:'passed',startedAt:now-9000,finishedAt:now-8500,exitCode:0,log:reviewPassLog,
          reviewStages:{receiptId:'review-pass',stages:{node:{startedAt:now-8990,finishedAt:now-8700},'windows-ui':{startedAt:now-8950,finishedAt:now-8520}}}},
        {id:'review-legacy-untimed',kind:'test',scriptId:'npm:test:review',command:'npm run test:review',workbenchTest:true,state:'passed',startedAt:now-8450,finishedAt:now-8400,exitCode:0,log:reviewLegacyUntimedLog},
        {id:'review-mixed',kind:'test',scriptId:'npm:test:review',command:'npm run test:review',workbenchTest:true,state:'failed',startedAt:now-8300,finishedAt:now-8200,exitCode:1,log:reviewMixedLog,
          reviewStages:{receiptId:'review-mixed',stages:{node:{startedAt:now-8290,finishedAt:now-8260},'windows-ui':{startedAt:now-8255,finishedAt:now-8202}}}},
        {id:'review-partial-fail',kind:'test',scriptId:'npm:test:review',command:'npm run test:review',workbenchTest:true,state:'failed',startedAt:now-8000,finishedAt:now-7500,exitCode:2,log:reviewPartialFailLog},
        {id:'review-other-script',kind:'test',scriptId:'npm:test',command:'npm test',workbenchTest:true,state:'passed',startedAt:now-7000,finishedAt:now-6500,exitCode:0,log:reviewPassLog},
        {id:'review-pass-no-workbench',kind:'test',scriptId:'npm:test',command:'npm test',state:'passed',startedAt:now-6480,finishedAt:now-6460,exitCode:0,log:'PASS-NO-WORKBENCH'},
        {id:'review-pass-bad-exit',kind:'test',scriptId:'npm:test',command:'npm test',workbenchTest:true,state:'passed',startedAt:now-6450,finishedAt:now-6430,exitCode:1,log:'PASS-BAD-EXIT'},
        {id:'review-pass-missing-exit',kind:'test',scriptId:'npm:test',command:'npm test',workbenchTest:true,state:'passed',startedAt:now-6420,finishedAt:now-6410,log:'PASS-MISSING-EXIT'},
        {kind:'test',command:'npm test',workbenchTest:true,state:'passed',exitCode:0,log:'LEGACY-PASSED-NO-ID-LOG'},
        {id:'review-legacy-interrupted',kind:'test',command:'npm run test:review',state:'interrupted',startedAt:now-6400,finishedAt:now-6300,log:reviewMixedLog},
        {id:'review-reopened',kind:'test',scriptId:'npm:test:review',preReview:{writeVersion:0,lastWriteAt:0},state:'running',startedAt:now-6250,
          reviewStages:{receiptId:'review-reopened',stages:{'windows-ui':{startedAt:now-6240,suites:{completed:2,total:18}}}}},
        {id:'review-wrong-progress',kind:'test',scriptId:'npm:test:review',preReview:{writeVersion:0,lastWriteAt:0},state:'interrupted',startedAt:now-6230,finishedAt:now-6200,
          error:'上次验证在取得结果前中断。',log:'OLD GENERIC INTERRUPTION',
          reviewStages:{receiptId:'review-reopened',stages:{'windows-ui':{startedAt:now-6220,suites:{completed:2,total:18}}}}},
        {id:'review-cancelled',kind:'test',scriptId:'npm:test:review',preReview:{writeVersion:0,lastWriteAt:0},state:'interrupted',startedAt:now-6190,finishedAt:now-6180,
          reviewInterruption:'cancelled',error:'用户取消，审查前测试已停止。',
          reviewStages:{receiptId:'review-cancelled',interruptedAt:now-6181,stages:{
            node:{startedAt:now-6189,finishedAt:now-6186},
            'windows-ui':{startedAt:now-6185,suites:{completed:2,total:18,passed:1,failed:1}},
          }}},
        {id:'review-timeout',kind:'test',scriptId:'npm:test:review',preReview:{writeVersion:0,lastWriteAt:0},state:'failed',startedAt:now-6170,finishedAt:now-6160,
          reviewInterruption:'timeout',error:'测试已超时并停止。',
          reviewStages:{receiptId:'review-timeout',stages:{'windows-ui':{startedAt:now-6165,suites:{completed:2,total:18,passed:1,failed:1}}}}},
        {id:'review-legacy-missing-evidence',kind:'test',command:'npm run test:review',state:'failed',log:'LEGACY-REVIEW-RAW-LOG'},
        {kind:'test',command:'npm test',state:'failed',exitCode:1,log:'LEGACY-NO-ID-LOG'},
        {id:passedBrowserId,kind:'browser',state:'passed',startedAt:now-6150,finishedAt:now-6100,url:'http://127.0.0.1:3000/',
          steps:[{action:'assertText',selector:'h1',value:'验证通过'}],results:[{action:'assertText',selector:'h1',state:'passed'}]},
      ],
    },
    {
      id:'browser-scroll-run',state:'completed',createdAt:now-5500,finishedAt:now-5400,prompt:'浏览器失败步骤滚动定位',
      source:{kind:'automation',name:'浏览器定位回归'},
      steps:[{id:'browser-scroll-work',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',kind:'work',state:'completed',output:'完成。'}],
      verifications:[
        {
          id:'browser-scroll-failed',kind:'browser',state:'failed',url:'http://127.0.0.1:3000/',
          startedAt:now-5450,finishedAt:now-5410,
          error:'第 6 步断言数量不符（期望 0，实际 3）',
          steps:[
            {action:'assertText',selector:'#step-1',value:'ok'},
            {action:'assertText',selector:'#step-2',value:'ok'},
            {action:'assertText',selector:'#step-3',value:'ok'},
            {action:'assertText',selector:'#step-4',value:'ok'},
            {action:'assertText',selector:'#step-5',value:'ok'},
            {action:'assertCount',selector:'.card',value:0},
          ],
          results:[
            {action:'assertText',selector:'#step-1',state:'passed',detail:'包含预期文字'},
            {action:'assertText',selector:'#step-2',state:'passed',detail:'包含预期文字'},
            {action:'assertText',selector:'#step-3',state:'passed',detail:'包含预期文字'},
            {action:'assertText',selector:'#step-4',state:'passed',detail:'包含预期文字'},
            {action:'assertText',selector:'#step-5',state:'passed',detail:'包含预期文字'},
            {action:'assertCount',selector:'.card',expectedCount:0,actualCount:3,state:'failed',detail:'期望 0，实际 3'},
          ],
        },
      ],
    },
    {
      id:'browser-copy-run',state:'completed',createdAt:now-5350,finishedAt:now-5100,prompt:'浏览器文字断言失败摘要',
      steps:[{id:'browser-copy-work',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',kind:'work',state:'completed',output:'完成。'}],
      verifications:[
        ['browser-copy-legacy',undefined],
        ['browser-copy-earlier','已提交'],
        ['browser-copy-later','已完成'],
      ].map(([id,value],index)=>({
        id,kind:'browser',state:'failed',url:'http://127.0.0.1:3000/',
        startedAt:now-5340+index*50,finishedAt:now-5300+index*50,
        error:'第 2 步：页面文字未包含预期内容。排队中',
        steps:[
          {action:'assertText',selector:'h1',value:'任务进度'},
          {action:'assertText',selector:'#status',...(value===undefined?{}:{value})},
        ],
        results:[
          {action:'assertText',selector:'h1',state:'passed',detail:'任务进度'},
          {action:'assertText',selector:'#status',state:'failed',detail:'排队中'},
        ],
      })),
    },
    {
      id:'log-run',state:'completed',createdAt:now-5000,finishedAt:now-4000,prompt:'项目测试日志',
      steps:[{id:'review',roleId:'reviewer',roleName:'审查员',provider:'codex',access:'read',kind:'review',state:'completed',goal:'核对',output:'完成。'}],
      verifications:[
        {id:'failed',kind:'test',state:'failed',startedAt:now-3000,finishedAt:now-2900,exitCode:1,log:oldLog},
        {id:'interrupted',kind:'test',state:'interrupted',startedAt:now-2000,finishedAt:now-1900,log:'OLD-INTERRUPTED'},
      ],
    },
  ]});
  seed.save({id:'receipt-search-other',project:otherProject,title:'回执搜索项目筛选',createdAt:now-17000,updatedAt:now-17000,runs:[]});
  const boardPassedLog=reviewPassLog.replace(
    'smoke-composer-order-ui.cjs · 通过 · 退出码 0 · 12ms',
    'smoke-composer-order-ui.cjs · 通过 · 退出码 0'
  );
  for(const record of [...boardReceipts,
    {id:'board-review-passed',scriptId:'npm:test:review',state:'passed',workbenchTest:true,exitCode:0,log:boardPassedLog},
  ]) {
    const title=(record.state==='passed'?'看板验收摘要 ':'看板中断摘要 ')+record.id;
    const receipt={kind:'test',startedAt:boardStartedAt,finishedAt:boardFinishedAt,...record};
    const newerReceipt={...receipt,id:record.id+'-unbound',startedAt:boardFinishedAt+1,finishedAt:boardFinishedAt+10};
    if(record.state==='passed') {
      newerReceipt.log=boardPassedLog.replace(
        'smoke-delivery-record-ui.cjs · 通过 · 退出码 0 · 12ms',
        'smoke-delivery-record-ui.cjs · 通过 · 退出码 0 · 99ms'
      );
    }
    seed.save({id:record.id+'-thread',project,title,createdAt:boardStartedAt-10,updatedAt:boardFinishedAt,runs:[{
      id:record.id+'-run',prompt:title,state:'failed',createdAt:boardStartedAt-10,finishedAt:boardFinishedAt+20,
      steps:[
        {id:'work',kind:'work',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',state:'completed',finishedAt:boardStartedAt-1},
        {id:'review',kind:'review',roleId:'reviewer',roleName:'审查员',provider:'codex',access:'read',state:'failed',
          verdict:'unverified',preReviewVerificationId:record.id,finishedAt:boardFinishedAt+20},
      ],
      verifications:[receipt,newerReceipt],
    }]});
  }
} finally {seed.close();}
const preserveFocusHidden=Boolean(process.env.AGENTDECK_UI_TEST_DISPLAY_ID?.trim()) &&
  process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS==='1' && process.env.AGENTDECK_UI_TEST_NATIVE_FOCUS!=='1';
if(preserveFocusHidden) {
  app.on('browser-window-created',(_event,win)=>{
    win.show=()=>{};
  });
}
const clipboardWrites=[];
let rejectClipboard=false;
let nativeClipboardText;
const originalWriteText=clipboard.writeText;
clipboard.writeText=text=>{
  if(rejectClipboard) throw new Error('Isolated clipboard write failure');
  clipboardWrites.push(text);
  if(text===nativeClipboardText) return originalWriteText.call(clipboard,text);
};

async function withWindowsClipboard(text,run,{required=false}={}) {
  const helper=spawn('powershell.exe',[
    '-NoProfile','-NonInteractive','-STA','-ExecutionPolicy','RemoteSigned','-File',
    path.join(__dirname,'fixtures','windows-clipboard-backup.ps1'),'-ExpectedTextBase64',Buffer.from(text,'utf8').toString('base64'),
  ],{windowsHide:true});
  let failure='';
  helper.stderr.setEncoding('utf8').on('data',chunk=>{failure+=chunk;});
  helper.on('error',error=>{failure+=error.message;});
  helper.stdin.on('error',error=>{if(error.code!=='EPIPE') failure+=error.message;});
  const closed=new Promise(resolve=>helper.once('close',resolve));
  const lines=createInterface({input:helper.stdout});
  let response;
  try {
    const {value}=await lines[Symbol.asyncIterator]().next();
    response=value;
    if(response==='READY') {
      nativeClipboardText=text;
      await run();
    }
  } finally {
    nativeClipboardText=undefined;
    helper.stdin.end();
    const exitCode=await closed;
    lines.close();
    if(response===undefined && exitCode===3) {
      if(required) throw new Error('剪贴板备份前访问被拒，退出码 '+exitCode+' '+failure.trim());
      console.log('Windows 系统剪贴板在备份前访问被拒。 '+failure.trim());
    } else if(response!=='READY' || exitCode!==0) {
      throw new Error('Windows 剪贴板备份或恢复失败：'+(failure.trim() || '退出码 '+exitCode));
    }
  }
  return response==='READY';
}

let nextBoardFailureRead;
const registerHandler=ipcMain.handle;
ipcMain.handle=function(channel,handler) {
  if(channel!=='deck:verificationRecord') return registerHandler.call(this,channel,handler);
  ipcMain.handle=registerHandler;
  return registerHandler.call(this,channel,async(event,ref)=>{
    const record=await handler(event,ref);
    if(ref.boardFailure===true && nextBoardFailureRead) {
      const gate=nextBoardFailureRead;
      nextBoardFailureRead=undefined;
      gate.recordId=record.id;
      await gate.promise;
    }
    return record;
  });
};
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+10000;
  while(Date.now()<end) {
    const value=await read();
    if(value) return value;
    await delay(35);
  }
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(790,600);
  assert.ok(win.getContentSize()[0]<1001);
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  web.debugger.attach('1.3');
  const cdp=(method,params)=>web.debugger.sendCommand(method,params);
  await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=async(fn,...args)=>{
    const result=await web.executeJavaScript(`(async()=>{
      try { return {value:await (${fn})(...${JSON.stringify(args)})}; }
      catch(error) { return {error:String(error.stack || error)}; }
    })()`,true);
    if(result.error) throw new Error('渲染端检查失败 '+JSON.stringify(args)+': '+result.error);
    return result.value;
  };
  const selector=id=>'[data-testid="'+id+'"]';
  const read=(id,prop='textContent')=>dom((query,key)=>document.querySelector(query)?.[key],selector(id),prop);
  const click=id=>wait('点击 '+id,()=>dom(query=>{
    const node=document.querySelector(query);
    if(!node) return false;
    node.click();
    return true;
  },selector(id)));
  async function point(id) {
    const {x,y,hit}=await dom(query=>{
      const node=document.querySelector(query);
      node.scrollIntoView({block:'nearest'});
      const box=node.getBoundingClientRect();
      const x=Math.round(box.left+box.width/2),y=Math.round(box.top+box.height/2);
      return {x,y,hit:node.contains(document.elementFromPoint(x,y))};
    },selector(id));
    assert.ok(hit,id+' 应能接收窗口输入');
    return {x,y};
  }
  async function mouse(id) {
    const at=await point(id);
    for(const type of ['mousePressed','mouseReleased']) {
      await cdp('Input.dispatchMouseEvent',{type,...at,button:'left',clickCount:1});
    }
  }
  function assertInactiveDisplay() {
    assert.equal(win.isVisible(),true,'专项期间窗口应保持可见');
    const display=screen.getDisplayMatching(win.getBounds());
    assert.equal(display.id,Number(process.env.AGENTDECK_UI_TEST_DISPLAY_ID));
    assertTestDisplay(display,screen.getPrimaryDisplay(),{fullRight:false});
    assert.equal(win.isFocused(),false,'专项期间窗口应保持未激活');
    return display.id;
  }
  async function assertCopied(kind,id,expected,activate=click) {
    const before=clipboardWrites.length;
    await activate('verification-copy-'+kind+'-'+id);
    const feedback=await wait('复制反馈 '+id,()=>read('verification-copy-'+kind+'-status-'+id));
    assert.equal(feedback,'已复制',id+' 的复制反馈');
    assert.deepEqual(clipboardWrites.slice(before),[expected.join('\n')],id+' 的完整复制文本');
  }
  async function key(key,windowsVirtualKeyCode,text) {
    const params={key,windowsVirtualKeyCode};
    await cdp('Input.dispatchKeyEvent',{...params,type:'rawKeyDown'});
    if(text) await cdp('Input.dispatchKeyEvent',{...params,type:'char',text,unmodifiedText:text});
    await cdp('Input.dispatchKeyEvent',{...params,type:'keyUp'});
  }
  const records=async(runId='log-run')=>(await dom(()=>window.agentDeck.threadDetail({threadId:'logs'}))).thread?.runs
    .find(run=>run.id===runId)?.verifications || [];
  const panelState=()=>dom(()=>{
    const find=id=>document.querySelector('[data-testid="'+id+'"]');
    const panel=find('project-panel'),pane=find('verification-pane');
    return {open:find('toggle-inspector')?.getAttribute('aria-pressed'),mounted:Boolean(panel),
      panelVisible:Boolean(panel?.checkVisibility({visibilityProperty:true})),paneMounted:Boolean(pane),
      paneVisible:Boolean(pane?.checkVisibility({visibilityProperty:true})),
      selected:find('panel-tab-verification')?.getAttribute('aria-selected')};
  });
  const panel=async()=>{
    const state=await panelState();
    if(state.open==='false') await click('toggle-inspector');
    await wait('项目面板可见',async()=>{
      const current=await panelState();
      return current.open==='true' && current.panelVisible;
    });
    if((await panelState()).selected!=='true') await click('panel-tab-verification');
    await wait('验证页签已选中且可见',async()=>{
      const current=await panelState();
      return current.selected==='true' && current.paneVisible;
    });
  };

  await wait('任务已加载',()=>read('run-log-run','tagName'));
  await panel();
  await wait('项目测试可运行',async()=>(await read('verification-test-run','disabled'))===false);
  assert.equal(await read('verification-log-interrupted'),'OLD-INTERRUPTED');
  assert.equal(await read('verification-latest-interrupted','tagName'),undefined);
  await mouse('verification-test-run');
  const active=await wait('真实项目测试已启动',async()=>(await records()).find(record=>record.state==='running'));
  const log='verification-log-'+active.id,button='verification-latest-'+active.id,follow='verification-follow-state-'+active.id;
  const focus=id=>dom(query=>document.querySelector(query).focus({preventScroll:true}),selector(id));
  const metrics=()=>dom(query=>{
    const view=document.querySelector(query);
    if(!view?.clientHeight) return null;
    const pane=view.closest('.verification-pane');
    return {top:view.scrollTop,bottom:view.scrollHeight-view.clientHeight-view.scrollTop,
      outer:pane.scrollTop,overflow:pane.scrollWidth-pane.clientWidth,focus:document.activeElement?.dataset.testid};
  },selector(log));
  const atBottom=async()=>{
    const visibleLog=await metrics();
    return visibleLog && visibleLog.bottom<=1 && (await read(follow))==='正在跟随';
  };
  const activationState=()=>dom((logQuery,buttonQuery,followQuery)=>{
    const view=document.querySelector(logQuery),control=document.querySelector(buttonQuery);
    return {focus:document.activeElement?.dataset.testid || document.activeElement?.tagName,
      documentFocused:document.hasFocus(),buttonFocused:control===document.activeElement,
      disabled:control?.disabled,following:document.querySelector(followQuery)?.textContent,
      top:view?.scrollTop,bottom:view ? view.scrollHeight-view.clientHeight-view.scrollTop : null};
  },selector(log),selector(button),selector(follow));
  async function traceActivation(label,input) {
    const before=await activationState();
    await dom(()=>{
      const records=[],types=['focusin','focusout','keydown','keypress','keyup','click'];
      const name=node=>node?.dataset?.testid || node?.tagName;
      const listen=event=>records.push({event,target:name(event.target),focus:name(document.activeElement),
        related:name(event.relatedTarget)});
      for(const type of types) document.addEventListener(type,listen,true);
      window.readLogActivation=()=>{
        for(const type of types) document.removeEventListener(type,listen,true);
        delete window.readLogActivation;
        return records.map(({event,...record})=>({...record,type:event.type,key:event.key,
          trusted:event.isTrusted,prevented:event.defaultPrevented,detail:event.detail}));
      };
    });
    let events,after;
    try {
      await input();
    } finally {
      events=await dom(()=>window.readLogActivation());
      after=await activationState();
      console.log('[Windows UI log activation]',label,JSON.stringify({before,events,after}));
    }
    return {events,after};
  }
  async function scroll(input) {
    await dom(query=>{
      const view=document.querySelector(query),top=view.scrollTop;
      window.logScrollEnded=false;
      view.addEventListener('scrollend',function ended() {
        if(view.scrollTop===top) return;
        view.removeEventListener('scrollend',ended);
        window.logScrollEnded=true;
      });
    },selector(log));
    await input();
    await wait('窗口滚动结束',()=>dom(()=>window.logScrollEnded));
  }
  const linePositions=()=>dom(query=>{
    const view=document.querySelector(query),text=view.firstChild,box=view.getBoundingClientRect();
    const range=document.createRange(),positions={};
    for(const line of text.data.matchAll(/BATCH-5-\d+(?= )/g)) {
      range.setStart(text,line.index);
      range.setEnd(text,line.index+1);
      const y=range.getBoundingClientRect().top-box.top;
      if(y>=20 && y<=view.clientHeight-20) positions[line[0]]=y;
    }
    return positions;
  },selector(log));
  const batch=async stage=>{
    if(stage>1) fs.writeFileSync(path.join(project,'stage-'+stage),'');
    await wait('日志收到批次 '+stage,async()=>(await read(log))?.includes('END-BATCH-'+stage));
  };
  await batch(1);
  await wait('初次查看落在日志底部',atBottom);
  const at=await point(log);
  await focus(log);
  const initial=await metrics();
  await batch(2);
  const followed=await metrics();
  assert.ok(followed.top>initial.top && followed.bottom<=1);
  assert.deepEqual([followed.outer,followed.focus],[initial.outer,log]);

  await scroll(()=>cdp('Input.dispatchMouseEvent',{type:'mouseWheel',...at,deltaX:0,deltaY:-350}));
  await wait('真实滚轮上滚后暂停',async()=>(await read(follow))==='已暂停跟随');
  const paused=await metrics();
  assert.ok(paused.top<followed.top);
  await batch(3);
  await batch(4);
  const stillPaused=await metrics();
  assert.deepEqual([stillPaused.top,stillPaused.outer,stillPaused.focus],[paused.top,paused.outer,log]);
  assert.equal(await read(follow),'已暂停跟随');

  const pointer=await traceActivation('鼠标',async()=>{
    await mouse(button);
    await wait('点击回到最新',atBottom);
  });
  assert.ok(pointer.events.some(event=>event.type==='click' && event.target===button && event.trusted && event.detail===1));
  const resumed=await metrics();
  assert.equal(resumed.focus,button);
  await batch(5);
  await wait('首尾截断时继续跟随',atBottom);
  const trimmed=await read(log);
  assert.match(trimmed,/FIRST-OUTPUT/);
  assert.match(trimmed,/中间输出已省略/);
  assert.ok(trimmed.length<=65536 && trimmed.includes('END-BATCH-5'));
  const afterTrim=await metrics();
  assert.deepEqual([afterTrim.outer,afterTrim.focus],[resumed.outer,button]);

  await key('Tab',9);
  assert.equal((await metrics()).focus,log);
  await scroll(()=>key('PageUp',33));
  await wait('键盘上滚后暂停',async()=>(await read(follow))==='已暂停跟随');
  await click('verification-details-failed');
  await wait('切到旧记录',()=>read('verification-log-failed','tagName'));
  assert.equal(await read(log,'tagName'),undefined);
  assert.equal(await read('verification-log-failed'),oldLog);
  assert.equal(await read('verification-stderr-failed','tagName'),undefined);
  assert.equal(await read('verification-log-failed','scrollTop'),0);
  assert.equal(await read('verification-latest-failed','tagName'),undefined);
  await click('verification-details-'+active.id);
  await wait('回到运行记录时独立恢复跟随',atBottom);

  await point(log);
  await focus(log);
  await scroll(()=>key('PageUp',33));
  await wait('切换页签前暂停跟随',async()=>(await read(follow))==='已暂停跟随');
  await click('panel-tab-environment');
  await wait('切换页签隐藏验证面板',async()=>{
    const state=await panelState();
    return state.open==='true' && state.panelVisible && state.selected==='false' && state.paneMounted && !state.paneVisible;
  });
  await panel();
  await wait('切回验证页签从最新输出开始',atBottom);

  await point(log);
  await focus(log);
  await scroll(()=>key('PageUp',33));
  await wait('关闭前暂停跟随',async()=>(await read(follow))==='已暂停跟随');
  await click('panel-close');
  await wait('收起项目面板后卸载',async()=>{
    const state=await panelState();
    return state.open==='false' && !state.mounted && !state.paneMounted;
  });
  await panel();
  await wait('重新打开从最新输出开始',atBottom);

  await point(log);
  await focus(log);
  await scroll(()=>key('PageUp',33));
  await wait('键盘再次暂停',async()=>(await read(follow))==='已暂停跟随');
  const beforeTrim=await metrics();
  const positions=await linePositions();
  await batch(6);
  const pausedTrim=await metrics();
  assert.equal(await read(follow),'已暂停跟随');
  assert.ok(pausedTrim.top<beforeTrim.top);
  const newPositions=await linePositions();
  assert.ok(Object.keys(positions).length>0);
  for(const [line,y] of Object.entries(positions)) assert.ok(Math.abs(newPositions[line]-y)<=2,line+' 应留在原阅读位置');
  assert.deepEqual([pausedTrim.outer,pausedTrim.focus],[beforeTrim.outer,log]);
  // Capture the original CDP sequence at the failure point before testing Enter with its character event.
  const rawEnter=await traceActivation('Enter rawKeyDown/keyUp',async()=>{
    await focus(button);
    await key('Enter',13);
  });
  assert.ok(rawEnter.events.some(event=>event.type==='focusin' && event.target===button));
  const trustedButtonEvents=trace=>trace.events.filter(event=>event.target===button && event.trusted &&
    (event.key==='Enter' || event.type==='click'));
  assert.deepEqual(trustedButtonEvents(rawEnter).map(event=>event.type),['keydown','keyup']);
  assert.equal(rawEnter.after.buttonFocused,true);
  assert.equal(rawEnter.after.following,'已暂停跟随');
  assert.equal(rawEnter.after.bottom,pausedTrim.bottom);
  const completeEnter=await traceActivation('Enter rawKeyDown/char/keyUp',async()=>{
    await key('Enter',13,'\r');
    await wait('键盘回到最新',atBottom);
  });
  assert.deepEqual(trustedButtonEvents(completeEnter).map(event=>event.type),['keydown','keypress','click','keyup']);
  assert.equal(completeEnter.events.find(event=>event.type==='click' && event.target===button).detail,0);
  await batch(7);
  const keyboardResumed=await metrics();
  assert.equal(keyboardResumed.focus,button);
  assert.ok(keyboardResumed.bottom<=1 && keyboardResumed.overflow<=1);

  await batch(8);
  const done=await wait('原测试进程完成',async()=>(await records()).find(record=>record.id===active.id && record.state==='passed'));
  await wait('窗口收到完成记录',async()=>(await read('verification-status-'+active.id))==='通过');
  assert.equal(done.exitCode,0);
  assert.equal(await read('verification-stderr-'+active.id,'tagName'),undefined);
  assert.equal(await read(log),done.log);
  assert.equal(await read(follow,'tagName'),undefined);
  assert.equal((await metrics()).focus,button);
  await key('Tab',9);
  assert.equal((await metrics()).focus,log);
  await wait('完成后退出跟随控件',async()=>(await read(button,'tagName'))===undefined);
  assert.equal(fs.readFileSync(path.join(project,'test-count.txt'),'utf8'),'test\n');
  assert.equal((await records()).length,3);
  console.log('PASS · 真实项目测试日志：连续跟随、滚轮暂停、鼠标和键盘恢复、记录隔离、关闭重开、截断、窄窗、焦点与测试次数。');

  // Verify assertCount in the real Electron UI and Chromium LocalBrowser:
  // selection, validation (rejecting empty/invalid without defaulting to 0), 0/1(hidden)/3(mixed), display, rerun, invalid selector, mismatch.
  const setField=(id,val)=>dom((query,next)=>{
    const node=document.querySelector(query);
    if(!node) throw new Error('missing field '+query);
    const proto=node.tagName==='SELECT'?HTMLSelectElement.prototype:node.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto,'value').set.call(node,next);
    node.dispatchEvent(new Event(node.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },selector(id),val);
  const server=http.createServer((_req,res)=>{
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});
    res.end(`<!doctype html><html><body>
      <div class="hidden-only" style="display:none">hidden</div>
      <ul class="list">
        <li class="card">one</li>
        <li class="card" style="display:none">two</li>
        <li class="card" hidden>three</li>
      </ul>
    </body></html>`);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const {port}=server.address();
  const pageUrl=`http://127.0.0.1:${port}/`;
  try {
    await setField('verification-url',pageUrl);
    await wait('本机地址已写入',async()=>(await read('verification-url','value'))===pageUrl);
    await setField('verification-step-action-0','assertCount');
    await wait('界面切换为断言数量输入',async()=>(await read('verification-step-action-0','value'))==='assertCount' && (await read('verification-step-value-0','tagName'))==='INPUT');
    const countHint=await dom(query=>{
      const node=document.querySelector(query);
      return node?{text:node.textContent,visible:Boolean(node.checkVisibility({visibilityProperty:true}))}:null;
    },selector('verification-step-count-hint-0'));
    assert.ok(countHint?.visible && countHint.text.includes('统计所有匹配元素') && countHint.text.includes('隐藏元素'),JSON.stringify(countHint));
    await setField('verification-step-selector-0','.empty-item');
    await wait('步骤 1 选择器已写入',async()=>(await read('verification-step-selector-0','value'))==='.empty-item');
    for(const invalid of ['','-1','1.5','abc']) {
      await setField('verification-step-value-0',invalid);
      await wait('非法数量禁用提交 '+invalid,async()=>(await read('verification-step-value-0','value'))===invalid && (await read('verification-browser-run','disabled'))===true);
    }
    await setField('verification-step-value-0','0');
    await wait('期望数量 0 允许提交',async()=>(await read('verification-browser-run','disabled'))===false);

    await click('verification-add-step');
    await wait('步骤 2 已添加',()=>read('verification-step-action-1','tagName'));
    await setField('verification-step-action-1','assertCount');
    await wait('步骤 2 切换为断言数量',async()=>(await read('verification-step-value-1','tagName'))==='INPUT');
    await setField('verification-step-selector-1','.hidden-only');
    await setField('verification-step-value-1','1');
    await wait('步骤 2 参数已写入',async()=>(await read('verification-step-selector-1','value'))==='.hidden-only' && (await read('verification-step-value-1','value'))==='1');

    await click('verification-add-step');
    await wait('步骤 3 已添加',()=>read('verification-step-action-2','tagName'));
    await setField('verification-step-action-2','assertCount');
    await wait('步骤 3 切换为断言数量',async()=>(await read('verification-step-value-2','tagName'))==='INPUT');
    await setField('verification-step-selector-2','.card');
    await setField('verification-step-value-2','3');
    await wait('三步配置就绪允许提交',async()=>(await read('verification-step-selector-2','value'))==='.card' && (await read('verification-step-value-2','value'))==='3' && (await read('verification-browser-run','disabled'))===false);

    await click('verification-browser-run');
    const firstBrowser=await wait('浏览器数量断言通过',async()=>(await records()).find(record=>record.kind==='browser' && record.state==='passed'));
    assert.deepEqual(firstBrowser.steps,[
      {action:'assertCount',selector:'.empty-item',value:0},
      {action:'assertCount',selector:'.hidden-only',value:1},
      {action:'assertCount',selector:'.card',value:3},
    ]);
    assert.deepEqual(firstBrowser.results.map(item=>[item.selector,item.expectedCount,item.actualCount,item.state]),[
      ['.empty-item',0,0,'passed'],
      ['.hidden-only',1,1,'passed'],
      ['.card',3,3,'passed'],
    ]);
    await wait('界面展示数量断言结果',async()=>(await read('verification-result-'+firstBrowser.id+'-0'))?.includes('期望数量 0'));
    assert.equal(await read('verification-copy-passed-'+firstBrowser.id,'tagName'),undefined);
    for(const [idx,sel,exp,act] of [[0,'.empty-item',0,0],[1,'.hidden-only',1,1],[2,'.card',3,3]]) {
      const text=await read('verification-result-'+firstBrowser.id+'-'+idx);
      assert.ok(text.includes('断言数量') && text.includes(sel) && text.includes('期望数量 '+exp) && text.includes('实际数量 '+act),text);
    }

    await wait('重跑按钮可用',async()=>(await read('verification-rerun-'+firstBrowser.id,'disabled'))===false);
    await click('verification-rerun-'+firstBrowser.id);
    const rerunBrowser=await wait('重跑保留数量断言配置并再次通过',async()=>(await records()).find(record=>record.kind==='browser' && record.id!==firstBrowser.id && record.state==='passed'));
    assert.deepEqual(rerunBrowser.steps,firstBrowser.steps);
    assert.deepEqual(rerunBrowser.results.map(item=>[item.expectedCount,item.actualCount]),[[0,0],[1,1],[3,3]]);
    await wait('重跑收尾完成',async()=>(await read('verification-rerun-'+rerunBrowser.id,'disabled'))===false);

    // Real Chromium invalid selector and mismatch failure
    const invalidSel=await dom(url=>window.agentDeck.verifyProject({
      threadId:'logs',runId:'log-run',kind:'browser',url,steps:[{action:'assertCount',selector:'???',value:0}],
    }),pageUrl);
    assert.equal(invalidSel.state,'failed');
    assert.match(invalidSel.error,/CSS 选择器格式无效/);
    assert.deepEqual(invalidSel.steps,[{action:'assertCount',selector:'???',value:0}]);

    const mismatch=await dom(url=>window.agentDeck.verifyProject({
      threadId:'logs',runId:'log-run',kind:'browser',url,steps:[{action:'assertCount',selector:'.card',value:0}],
    }),pageUrl);
    assert.equal(mismatch.state,'failed');
    assert.match(mismatch.error,/期望 0.*实际 3/);
    assert.equal(mismatch.results[0].expectedCount,0);
    assert.equal(mismatch.results[0].actualCount,3);
    await wait('界面展示数量不符的期望与实际数量',async()=>{
      const text=await read('verification-result-'+mismatch.id+'-0');
      return text?.includes('期望数量 0') && text?.includes('实际数量 3');
    });
    console.log('PASS · 浏览器数量断言：0/1(隐藏)/多元素匹配、非法数量拒绝、结果展示、重跑保留、非法选择器与数量不符。');
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve=>server.close(resolve));
  }

  // Verify npm:test:review collapsed summary, expanded stage results, partial/missing fields, and non-review script isolation.
  await setField('verification-run','review-receipt-run');
  await wait('切换到组合测试回执轮次',()=>read('verification-record-review-pass','tagName'));
  const passNodeText=await read('verification-review-node-review-pass');
  const passWinText=await read('verification-review-windows-review-pass');
  assert.ok(passNodeText?.includes('Node 总数 746 · 通过 746 · 失败 0 · 跳过 0'),passNodeText);
  assert.equal(passWinText,'Windows UI 共 18 套 · 通过 18 · 失败 0 · 未执行 0');
  assert.equal(await read('verification-review-duration-review-pass-node'),'Node 阶段耗时 290 毫秒');
  assert.equal(await read('verification-review-duration-review-pass-windows-ui'),'Windows UI 阶段耗时 430 毫秒');
  assert.equal(await read('verification-duration-review-pass'),'500 毫秒');
  assert.equal(await read('verification-duration-review-legacy-untimed'),'50 毫秒');
  assert.equal(await read('verification-review-duration-review-legacy-untimed-node','tagName'),undefined);
  assert.equal(await read('verification-review-duration-review-mixed-windows-ui'),'Windows UI 阶段耗时 53 毫秒');
  assert.equal(await read('verification-review-windows-review-mixed'),
    'Windows UI 共 18 套 · 通过 15 · 失败 1 · 未执行 1 · 中断/未知 1');
  assert.equal(await read('verification-review-summary-review-partial-fail','tagName'),undefined);
  assert.equal(await read('verification-review-summary-review-other-script','tagName'),undefined);
  assert.equal(await read('verification-status-review-partial-fail'),'失败');

  await click('verification-details-review-pass');
  await wait('展开通过的组合测试分项列表',()=>read('verification-review-stages-review-pass','tagName'));
  assert.equal(await read('verification-review-failures-review-pass','tagName'),undefined);
  assert.equal(await read('verification-review-failures-review-other-script','tagName'),undefined);
  assert.ok((await read('verification-review-stage-review-pass-node'))?.includes('npm test'));
  assert.ok((await read('verification-review-stage-review-pass-windows-ui'))?.includes('npm run test:windows-ui'));
  assert.match(await read('verification-review-stage-review-pass-windows-ui'),/通过 18 · 失败 0 · 未执行 0/);
  const passSlowestRows=await dom(()=>Array.from(
    document.querySelectorAll('[data-testid="verification-review-windows-slowest-review-pass"] li'),
    row=>row.textContent.trim()
  ));
  assert.deepEqual(passSlowestRows,[
    'smoke-verification-log-ui.cjs · 38.7 秒',
    'smoke-history-search-ui.cjs · 30.8 秒',
    'smoke-named-browser-receipts.cjs · 21.4 秒',
  ]);
  const openWindowsSuites=id=>dom(query=>{
    const details=document.querySelector(query);
    details.querySelector('summary').click();
    return {open:details.open,rows:Array.from(details.querySelectorAll('li'),row=>row.textContent.trim())};
  },selector('verification-review-windows-suites-'+id));
  const passedSuites=await openWindowsSuites('review-pass');
  assert.equal(passedSuites.open,true);
  assert.deepEqual(passedSuites.rows.map(row=>row.split(' · ')[0]),windowsUiSuites.map(([name])=>name));
  assert.ok(passedSuites.rows.includes('smoke-delivery-record-ui.cjs · 通过 · 12 毫秒'));
  assert.ok(passedSuites.rows.includes('smoke-background-startup.cjs · 通过 · 0 毫秒'));

  await click('verification-details-review-mixed');
  await wait('展开混合状态的 Windows 套件',()=>read('verification-review-windows-suites-review-mixed','tagName'));
  const mixedSlowestRows=await dom(()=>Array.from(
    document.querySelectorAll('[data-testid="verification-review-windows-slowest-review-mixed"] li'),
    row=>row.textContent.trim()
  ));
  assert.deepEqual(mixedSlowestRows,[
    'smoke-readonly-result-ui.cjs · 4.5 秒 · 失败',
    'smoke-diff-review.cjs · 3.2 秒 · 待核实（中断）',
    'smoke-composer-order-ui.cjs · 2.1 秒',
  ]);
  const mixedFailures=await read('verification-review-failures-review-mixed');
  assert.ok(mixedFailures?.includes('smoke-readonly-result-ui.cjs') && mixedFailures?.includes('失败'),mixedFailures);
  assert.ok(mixedFailures?.includes('smoke-diff-review.cjs') && mixedFailures?.includes('待核实（中断）'),mixedFailures);
  assert.ok((await read('verification-review-skipped-note-review-mixed'))?.includes('另有 1 套 Windows UI 未执行'),mixedFailures);
  assert.equal(await read('verification-jump-log-review-mixed','tagName'),'BUTTON');
  const suiteDetails=await openWindowsSuites('review-mixed');
  assert.equal(suiteDetails.open,true);
  const suiteRows=suiteDetails.rows;
  assert.equal(suiteRows.length,18);
  assert.ok(suiteRows.includes('smoke-readonly-result-ui.cjs · 失败 · 4.5 秒'));
  assert.ok(suiteRows.includes('smoke-tray-overview.cjs · 未执行'));
  assert.ok(suiteRows.includes('smoke-diff-review.cjs · 待核实（中断） · 3.2 秒'));

  await click('verification-details-review-legacy-untimed');
  await wait('展开无耗时旧回执的 Windows 套件',()=>read('verification-review-windows-suites-review-legacy-untimed','tagName'));
  assert.match(await read('verification-review-stage-review-legacy-untimed-windows-ui'),/共 18 套 · 通过 18 · 失败 0 · 未执行 0/);
  assert.equal(await read('verification-review-windows-slowest-review-legacy-untimed','tagName'),undefined);
  const legacySuites=await openWindowsSuites('review-legacy-untimed');
  assert.equal(legacySuites.open,true);
  assert.deepEqual(legacySuites.rows,windowsUiSuites.map(([name])=>name+' · 通过'));

  await click('verification-details-review-partial-fail');
  await wait('展开部分失败的组合测试分项列表',()=>read('verification-review-stages-review-partial-fail','tagName'));
  const failReasonText=await read('verification-review-failure-review-partial-fail-node');
  assert.ok(failReasonText?.includes('退出码 2') && failReasonText?.includes('failing case in smoke fixture'),failReasonText);
  assert.ok((await read('verification-review-stage-review-partial-fail-windows-ui'))?.includes('未执行'));
  console.log('PASS · 组合测试回执：折叠卡片标准统计、部分缺失回执、失败原因定位与非组合脚本隔离。');

  fs.writeFileSync(path.join(project,'.npmrc'),'loglevel=silent\n');
  await setField('verification-test-script','npm:test:review');
  await wait('已选中隔离失败脚本',async()=>(await read('verification-test-script','value'))==='npm:test:review' &&
    (await read('verification-test-run','disabled'))===false);
  await click('verification-test-run');
  const reviewRun='review-receipt-run';
  const running=await wait('收到真实失败用例的进度日志',async()=>(await records(reviewRun))
    .find(record=>record.state==='running' && record.log?.includes('REVIEW-HEAD')));
  const stderrId='verification-stderr-'+running.id,logId='verification-log-'+running.id;
  await wait('窗口显示运行日志',async()=>(await read(logId))?.includes('REVIEW-HEAD'));
  assert.equal(await read(stderrId,'tagName'),undefined);
  fs.writeFileSync(path.join(project,'emit-review-error'),'');
  await wait('裁剪前主日志收到早期标准错误',async()=>(await read(logId))?.includes('保留中文断言'));
  fs.writeFileSync(path.join(project,'release-review-failure'),'');
  const failed=await wait('取得真实失败回执',async()=>(await records(reviewRun))
    .find(record=>record.id===running.id && record.state==='failed'));
  assert.equal(failed.exitCode,2);
  assert.equal(failed.workbenchTest,true);
  assert.equal(failed.stderrExcerpt,earlyStderr);
  assert.equal(failed.log.length,65536);
  assert.match(failed.log,/^REVIEW-HEAD.*中间输出已省略.*\[Review\] 分项摘要/s);
  assert.doesNotMatch(failed.log,/保留中文断言/);
  const disk=new DatabaseSync(database,{readOnly:true});
  try {
    const {body}=disk.prepare('SELECT body FROM threads WHERE id=?').get('logs');
    const receipt=JSON.parse(body).runs.find(run=>run.id===reviewRun).verifications.find(record=>record.id===failed.id);
    assert.equal(receipt.stderrExcerpt,earlyStderr);
    assert.equal(receipt.log,failed.log);
  } finally {disk.close();}
  await wait('窗口显示失败回执',async()=>(await read('verification-status-'+failed.id))==='失败');
  const disclosure='verification-details-'+failed.id;
  if(await read(stderrId,'tagName')) await click(disclosure);
  assert.equal(await read(stderrId,'tagName'),undefined);
  await click(disclosure);
  await wait('展开失败回执中的标准错误',()=>read(stderrId,'tagName'));
  assert.equal(await read(stderrId),earlyStderr);
  assert.match(await dom(query=>document.getElementById(document.querySelector(query).getAttribute('aria-labelledby')).textContent,
    selector(stderrId)),/标准错误（stderr）原文节选/);
  assert.equal(await read(logId),failed.log);
  assert.match(await read('verification-review-node-'+failed.id),/Node 总数 5 · 通过 5 · 失败 0 · 跳过 0/);
  assert.match(await read('verification-review-windows-'+failed.id),/Windows UI 18 套/);
  assert.match(await read('verification-review-stage-'+failed.id+'-windows-ui'),/退出码 2/);
  console.log('PASS · 真实失败回执：裁剪区段内的多行标准错误逐字保存，展开后可同时查看原日志和分项。');

  await click('nav-search');
  await wait('进入搜索历史页',()=>read('history-search-input','tagName'));
  await setField('history-search-kind','error');
  await setField('history-search-input','保留中文断言');
  await wait('历史搜索命中失败回执的 stderrExcerpt',()=>dom(recordId=>{
    const row=document.querySelector('[data-testid="history-search-result-0"]');
    return row && row.dataset.recordId===recordId && row.dataset.field==='error' && row.dataset.scope==='verification';
  },failed.id));
  assert.equal(await dom(()=>document.querySelector('[data-testid="history-search-result-0"]')?.dataset.runId),reviewRun);
  await click('history-search-result-0');
  await wait('跳转并高亮 stderrExcerpt 原文',()=>dom(id=>{
    const mark=document.querySelector('[data-testid="history-search-match"]');
    const box=document.querySelector('[data-testid="'+id+'"]');
    return Boolean(mark && box && box.contains(mark) && mark.textContent==='保留中文断言');
  },stderrId));
  assert.equal(await dom(()=>document.querySelectorAll('[data-testid="history-search-match"]').length),1);
  assert.equal(await read('verification-run','value'),reviewRun);

  await click('nav-search');
  await wait('再次进入搜索历史页',()=>read('history-search-input','tagName'));
  await setField('history-search-kind','verification');
  await setField('history-search-input','REVIEW-HEAD');
  await wait('历史搜索命中同回执主日志',()=>dom(recordId=>{
    const row=document.querySelector('[data-testid="history-search-result-0"]');
    return row && row.dataset.recordId===recordId && row.dataset.field==='verification' && row.dataset.scope==='verification';
  },failed.id));
  await click('history-search-result-0');
  await wait('跳转并高亮主日志原文',()=>dom(id=>{
    const mark=document.querySelector('[data-testid="history-search-match"]');
    const box=document.querySelector('[data-testid="'+id+'"]');
    return Boolean(mark && box && box.contains(mark) && mark.textContent==='REVIEW-HEAD');
  },logId));
  console.log('PASS · 历史搜索命中真实失败回执 stderrExcerpt 与主日志并分别高亮定位。');

  // Verify legacy interrupted npm run test:review receipt (without workbenchTest) shows limited evidence & log jump without failure breakdown.
  await panel();
  await setField('verification-run','review-receipt-run');
  await wait('切换到组合测试回执轮次验证旧版中断回执',()=>read('verification-record-review-legacy-interrupted','tagName'));
  assert.equal(await read('verification-status-review-reopened'),'已中断');
  assert.equal(await read('verification-review-duration-review-reopened-windows-ui','tagName'),undefined);
  assert.match(await read('verification-review-windows-interrupted-review-reopened'),/Windows UI 已结束 2\/18 套/);
  assert.match(await read('verification-review-interruption-reason-review-reopened'),/工作台重新打开时，上次审查前测试尚未记录最终结果/);
  assert.equal(await read('verification-status-review-cancelled'),'已中断');
  assert.equal(await read('verification-duration-review-cancelled'),'10 毫秒');
  assert.equal(await read('verification-review-duration-review-cancelled-node'),'Node 阶段耗时 3 毫秒');
  assert.equal(await read('verification-review-duration-review-cancelled-windows-ui','tagName'),undefined);
  assert.match(await read('verification-review-windows-interrupted-review-cancelled'),/已结束 2\/18 套\s*· 通过 1 · 失败 1/);
  assert.match(await read('verification-review-interruption-reason-review-cancelled'),/用户取消，审查前测试已停止/);
  assert.equal(await read('verification-status-review-timeout'),'失败');
  assert.equal(await read('verification-duration-review-timeout'),'10 毫秒');
  assert.equal(await read('verification-review-duration-review-timeout-windows-ui','tagName'),undefined);
  assert.match(await read('verification-review-windows-interrupted-review-timeout'),/已结束 2\/18 套\s*· 通过 1 · 失败 1/);
  assert.match(await read('verification-review-interruption-reason-review-timeout'),/测试已超时并停止/);
  assert.equal(await read('verification-status-review-wrong-progress'),'已中断');
  assert.equal(await read('verification-review-summary-review-wrong-progress','tagName'),undefined);
  const statusFilter='verification-status-filter';
  const historyCount='verification-history-count';
  const totalReceipts=await read(historyCount);
  assert.equal(await read(statusFilter,'value'),'');
  await setField(statusFilter,'failed');
  await wait('按失败状态筛选验证记录',async()=>(await read('verification-record-review-cancelled','tagName'))===undefined);
  assert.equal(await read('verification-record-review-timeout','tagName'),'ARTICLE');
  assert.equal(await read('verification-record-review-pass','tagName'),undefined);
  await setField(statusFilter,'interrupted');
  await wait('按中断状态筛选验证记录',async()=>(await read(historyCount))===`4 / ${totalReceipts}`);
  assert.equal(await read('verification-record-review-cancelled','tagName'),'ARTICLE');
  assert.equal(await read('verification-record-review-reopened','tagName'),'ARTICLE');
  assert.equal(await read('verification-record-review-timeout','tagName'),undefined);
  await setField(statusFilter,'cancelled');
  await wait('已停止状态无匹配记录',()=>read('verification-history-empty','tagName'));
  assert.equal(await read(historyCount),`0 / ${totalReceipts}`);
  await setField(statusFilter,'');
  await wait('清除筛选恢复全部回执',async()=>(await read(historyCount))===totalReceipts);
  assert.equal(await read('verification-record-review-pass','tagName'),'ARTICLE');
  console.log('PASS · 按回执实际状态筛选，区分失败、中断和已停止，并显示匹配数量及空结果。');

  const reopenedDuration=await read('verification-duration-review-reopened');
  assert.ok(reopenedDuration,'重开回执应显示实际耗时');
  const script='脚本：npm:test:review';
  const command='命令：npm run test:review';
  const evidence='证据状态：仅记录已保存的阶段信息，组合验证完整结果待补证。';
  const passedWindowCounts='共 18 套 · 通过 18 · 失败 0 · 未执行 0';
  const passedNodeCounts='总数 746 · 通过 746 · 失败 0 · 跳过 0';
  const runsBeforeCopy=await dom(()=>window.agentDeck.threadDetail({threadId:'logs'}).then(res=>res.thread.runs.length));
  let displayEvidence='';
  if(preserveFocusHidden) assert.equal(win.isVisible(),false,'专项开始前日志回归窗口应隐藏');
  try {
    if(preserveFocusHidden) {
      win.showInactive();
      await wait('专项窗口在'+screenLabel+'显示',()=>win.isVisible());
      displayEvidence=displayLabel+' '+assertInactiveDisplay()+' 可见且未激活，专项结束恢复隐藏';
    }
    for(const [id,expected] of [
      ['review-cancelled',[
        '审查前测试 · 已中断','回执 ID：review-cancelled',script,'实际耗时：10 毫秒','Node 阶段耗时 3 毫秒',
        '中断原因：用户取消，审查前测试已停止。','Windows UI 已结束 2/18 套 · 通过 1 · 失败 1',evidence,
      ]],
      ['review-reopened',[
        '审查前测试 · 已中断','回执 ID：review-reopened',script,'实际耗时：'+reopenedDuration,
        '中断原因：工作台重新打开时，上次审查前测试尚未记录最终结果。','Windows UI 已结束 2/18 套',evidence,
      ]],
      ['review-timeout',[
        '审查前测试 · 失败','回执 ID：review-timeout',script,'实际耗时：10 毫秒','中断原因：测试已超时并停止。',
        'Windows UI 已结束 2/18 套 · 通过 1 · 失败 1',evidence,
      ]],
      ['review-wrong-progress',[
        '审查前测试 · 已中断','回执 ID：review-wrong-progress',script,'实际耗时：30 毫秒',evidence,
      ]],
      ['review-legacy-interrupted',[
        '项目测试 · 已中断','回执 ID：review-legacy-interrupted',command,'实际耗时：100 毫秒',evidence,
      ]],
    ]) {
      assert.equal(await read('verification-copy-interrupted-'+id),'复制中断摘要');
      await assertCopied('interrupted',id,expected);
    }
    assert.equal(await read('verification-copy-failure-review-timeout','tagName'),undefined);
    assert.equal(await read('verification-copy-interrupted-review-mixed','tagName'),undefined);
    assert.equal(await read('verification-copy-interrupted-review-pass','tagName'),undefined);
    await assertCopied('failure','review-mixed',[
      '项目测试 · 失败','回执 ID：review-mixed',script,command,'退出码：1','实际耗时：100 毫秒',
      'Node 阶段耗时 30 毫秒','Windows UI 阶段耗时 53 毫秒',
      'Node 统计：总数 773 · 通过 773 · 失败 0 · 跳过 0',
      'Windows UI 统计：共 18 套 · 通过 15 · 失败 1 · 未执行 1 · 中断/未知 1','失败项：',
      '- smoke-readonly-result-ui.cjs · 失败 · 退出码 1',
      '- smoke-diff-review.cjs · 待核实（中断） · 退出码 未知',
      '另有 1 套 Windows UI 未执行（已跳过）。',
    ]);
    await assertCopied('passed','review-pass',[
      '项目测试 · 通过','回执 ID：review-pass',script,command,'退出码：0','实际耗时：500 毫秒',
      'Node 阶段耗时 290 毫秒','Windows UI 阶段耗时 430 毫秒',
      'Node 统计：'+passedNodeCounts,'Windows UI 统计：'+passedWindowCounts,'分项结果：',
      '- npm test · 通过 · 退出码 0 · '+passedNodeCounts,
      '- npm run test:windows-ui · 通过 · 退出码 0 · '+passedWindowCounts,'Windows UI 套件：',
      ...passedSuites.rows.map(row=>'- '+row.replace(' · 通过',' · 通过 · 退出码 0')),
    ]);

    const interruptionCopyCount=clipboardWrites.length;
    rejectClipboard=true;
    await click('verification-copy-interrupted-review-cancelled');
    await wait('中断摘要复制失败提示',async()=>(await read('verification-copy-interrupted-status-review-cancelled'))==='复制失败');
    assert.equal(clipboardWrites.length,interruptionCopyCount);
    if(preserveFocusHidden) {
      assert.equal(win.isVisible(),true,'专项期间窗口应保持可见');
      assert.equal(win.isFocused(),false,'专项期间窗口应保持未激活');
    }
  } finally {
    rejectClipboard=false;
    if(preserveFocusHidden) {
      win.hide();
      await wait('专项窗口恢复隐藏',()=>!win.isVisible());
    }
  }

  await click('verification-details-review-wrong-progress');
  await wait('旧版通用错误保留原始日志入口',()=>read('verification-jump-log-review-wrong-progress','tagName'));
  assert.equal(await read('verification-review-interruption-reason-review-wrong-progress','tagName'),undefined);
  assert.equal(await read('verification-log-review-wrong-progress'),'OLD GENERIC INTERRUPTION');
  assert.equal(await read('verification-review-summary-review-legacy-interrupted','tagName'),undefined);
  await click('verification-details-review-legacy-interrupted');
  await wait('旧版中断组合测试回执显示有限证据',()=>read('verification-review-incomplete-review-legacy-interrupted','tagName'));
  assert.ok((await read('verification-review-incomplete-review-legacy-interrupted'))?.includes('有限证据'));
  assert.equal(await read('verification-review-failures-review-legacy-interrupted','tagName'),undefined);
  assert.equal(await read('verification-review-stages-review-legacy-interrupted','tagName'),undefined);
  assert.equal(await read('verification-stderr-review-legacy-interrupted','tagName'),undefined);
  assert.equal(await read('verification-jump-log-review-legacy-interrupted','tagName'),'BUTTON');
  await click('verification-jump-log-review-legacy-interrupted');
  assert.equal(await dom(()=>document.activeElement?.dataset.testid),'verification-log-review-legacy-interrupted');

  await setField('verification-run','log-run');
  await wait('切回普通测试轮次确认普通中断脚本不受影响',()=>read('verification-record-interrupted','tagName'));
  await click('verification-details-interrupted');
  await wait('普通中断脚本展开原始日志',()=>read('verification-log-interrupted','tagName'));
  assert.equal(await read('verification-review-incomplete-interrupted','tagName'),undefined);
  assert.equal(await read('verification-copy-interrupted-interrupted','tagName'),undefined);

  // Verify opening a failed browser verification receipt prioritizes scrolling to the failed step over generic record.error.
  await click('panel-close');
  await wait('收起项目面板准备从对话打开失败浏览器回执',async()=>!(await panelState()).mounted);
  await click('open-verification-browser-scroll-run-browser-scroll-failed');
  await wait('浏览器失败步骤已展开并进入可视区域',()=>dom(()=>{
    const pane=document.querySelector('[data-testid="verification-pane"]');
    const step=document.querySelector('[data-testid="verification-result-browser-scroll-failed-5"][data-state="failed"]');
    if(!pane || !step) return false;
    const paneRect=pane.getBoundingClientRect(),stepRect=step.getBoundingClientRect();
    return stepRect.height>0 && stepRect.top>=paneRect.top-1 && stepRect.bottom<=paneRect.bottom+1;
  }));
  await setField(statusFilter,'passed');
  await wait('通过筛选隐藏浏览器失败回执',()=>read('verification-history-empty','tagName'));
  await click('open-verification-browser-scroll-run-browser-scroll-failed');
  await wait('从对话重新打开回执时解除冲突的筛选',()=>read('verification-result-browser-scroll-failed-5','tagName'));
  assert.equal(await read(statusFilter,'value'),'');
  console.log('PASS · 旧版中断组合测试回执展示有限证据与原日志入口，浏览器失败回执优先滚到失败步骤。');

  await assertCopied('failure','browser-scroll-failed',[
    '浏览器验证 · 失败','回执 ID：browser-scroll-failed','页面：http://127.0.0.1:3000/','实际耗时：40 毫秒',
    '失败项：','- 步骤 6 · 断言数量 .card · 失败 · 期望数量 0 · 实际数量 3 · 期望 0，实际 3',
    '错误：第 6 步断言数量不符（期望 0，实际 3）',
  ]);
  await setField('verification-run','browser-copy-run');
  await wait('切换到浏览器文字断言回执轮次',()=>read('verification-record-browser-copy-later','tagName'));
  for(const [id,expectedText] of [
    ['browser-copy-later',' · 预期文字 已完成'],
    ['browser-copy-earlier',' · 预期文字 已提交'],
    ['browser-copy-legacy',''],
  ]) {
    if(!await read('verification-result-'+id+'-1','tagName')) await click('verification-details-'+id);
    await wait('展开失败的文字断言 '+id,()=>read('verification-result-'+id+'-1','tagName'));
    const expected=[
      '浏览器验证 · 失败','回执 ID：'+id,'页面：http://127.0.0.1:3000/','实际耗时：40 毫秒','失败项：',
      '- 步骤 2 · 断言文字 #status · 失败'+expectedText+' · 排队中',
      '错误：第 2 步：页面文字未包含预期内容。排队中',
    ];
    if(preserveFocusHidden && id==='browser-copy-earlier') {
      assert.equal(win.isVisible(),false,'失败摘要专项开始前窗口应隐藏');
      const text=expected.join('\n');
      let displayId;
      try {
        win.showInactive();
        await wait('失败摘要专项窗口在'+screenLabel+'显示',()=>win.isVisible());
        displayId=assertInactiveDisplay();
        const readBack=await diagnoseSession('失败摘要剪贴板读回',()=>withWindowsClipboard(text,async()=>{
          assertInactiveDisplay();
          await assertCopied('failure',id,expected,mouse);
          const clipboardText=await clipboard.readText();
          assert.equal(clipboardText.replaceAll('\r\n','\n'),text,'Windows 系统剪贴板应包含完整失败摘要');
          assertInactiveDisplay();
        },{required:true}));
        assert.ok(readBack,'失败摘要专项须完成 Windows 系统剪贴板读回');
      } finally {
        win.hide();
        await wait('失败摘要专项结束后恢复隐藏',()=>!win.isVisible());
      }
      console.log('PASS · 浏览器失败摘要 '+id+'：'+displayLabel+' '+displayId+' 可见且未激活，验证详情点击复制，Windows 系统剪贴板全文匹配，专项结束恢复隐藏。');
    } else {
      await assertCopied('failure',id,expected);
    }
  }
  console.log('PASS · 浏览器失败摘要逐条复制当次保存的预期文字、保留旧回执原始错误和数量断言的期望及实际数量。');

  // Verify copying failure summary across multiple failed receipts, missing stats, legacy evidence, passed/no-id isolation, keyboard activation, and log navigation.
  await panel();
  await setField('verification-run','review-receipt-run');
  await wait('切回组合测试回执轮次验证复制失败摘要',()=>read('verification-record-review-mixed','tagName'));
  assert.equal(await read('verification-copy-failure-review-pass','tagName'),undefined);
  assert.equal(await read('verification-copy-failure-review-other-script','tagName'),undefined);
  assert.equal(await read('verification-copy-failure-review-legacy-interrupted','tagName'),undefined);
  const legacyNoIdCount=await dom(()=>document.querySelectorAll('[data-testid^="verification-copy-failure-index:"]').length);
  assert.equal(legacyNoIdCount,0);
  assert.equal(await read('verification-copy-passed-review-mixed','tagName'),undefined);
  assert.equal(await read('verification-copy-passed-review-legacy-interrupted','tagName'),undefined);
  assert.equal(await read('verification-copy-passed-review-pass-no-workbench','tagName'),undefined);
  assert.equal(await read('verification-copy-passed-review-pass-bad-exit','tagName'),undefined);
  assert.equal(await read('verification-copy-passed-review-pass-missing-exit','tagName'),undefined);
  const legacyPassedNoIdCount=await dom(()=>document.querySelectorAll('[data-testid^="verification-copy-passed-index:"]').length);
  assert.equal(legacyPassedNoIdCount,0);

  assert.equal(await read('verification-copy-failure-status-review-partial-fail'),'');

  await focus('verification-copy-failure-review-partial-fail');
  await key('Enter',13,'\r');
  await wait('缺统计失败回执键盘复制成功提示',async()=>(await read('verification-copy-failure-status-review-partial-fail'))==='已复制');
  const partialCopied=clipboardWrites.at(-1);
  assert.match(partialCopied,/回执 ID：review-partial-fail/);
  assert.match(partialCopied,/退出码：2/);
  assert.match(partialCopied,/Node 统计：统计未完整取得/);
  assert.match(partialCopied,/failing case in smoke fixture/);

  await click('verification-copy-failure-review-legacy-missing-evidence');
  await wait('旧回执缺证据复制成功提示',async()=>(await read('verification-copy-failure-status-review-legacy-missing-evidence'))==='已复制');
  const legacyCopied=clipboardWrites.at(-1);
  assert.match(legacyCopied,/回执 ID：review-legacy-missing-evidence/);
  assert.match(legacyCopied,/回执摘要不完整或为旧格式/);
  assert.doesNotMatch(legacyCopied,/LEGACY-REVIEW-RAW-LOG/);

  const countBeforeReject=clipboardWrites.length;
  rejectClipboard=true;
  await click('verification-copy-failure-review-mixed');
  await wait('剪贴板失败提示',async()=>(await read('verification-copy-failure-status-review-mixed'))==='复制失败');
  assert.equal(clipboardWrites.length,countBeforeReject);
  rejectClipboard=false;
  await click('verification-copy-failure-review-mixed');
  await wait('恢复后再次复制成功',async()=>(await read('verification-copy-failure-status-review-mixed'))==='已复制');

  await click('verification-details-review-mixed');
  await wait('展开组合失败回执后可跳转原始输出',()=>read('verification-jump-log-review-mixed','tagName'));
  await click('verification-jump-log-review-mixed');
  assert.equal(await dom(()=>document.activeElement?.dataset.testid),'verification-log-review-mixed');
  const runsAfterCopy=await dom(()=>window.agentDeck.threadDetail({threadId:'logs'}).then(res=>res.thread.runs.length));
  assert.equal(runsAfterCopy,runsBeforeCopy);
  console.log('PASS · 失败回执复制摘要：真实 ID/退出码/耗时/失败项/状态区分、缺统计与旧回执、多条目隔离、键盘触发、成功与失败反馈、原日志导航与无副作用。');

  // Verify copying acceptance summary across passed review receipt, non-review script isolation, keyboard activation, and clipboard failure/recovery.
  assert.equal(await read('verification-copy-passed-status-review-other-script'),'');

  await focus('verification-copy-passed-review-other-script');
  await key('Enter',13,'\r');
  await wait('非组合通过回执键盘复制成功提示',async()=>(await read('verification-copy-passed-status-review-other-script'))==='已复制');
  const otherCopied=clipboardWrites.at(-1);
  assert.match(otherCopied,/回执 ID：review-other-script/);
  assert.match(otherCopied,/脚本：npm:test/);
  assert.match(otherCopied,/退出码：0/);
  assert.match(otherCopied,/实际耗时：500 毫秒/);
  assert.doesNotMatch(otherCopied,/Node 统计：/);
  assert.doesNotMatch(otherCopied,/Windows UI 统计：/);

  const passCountBeforeReject=clipboardWrites.length;
  rejectClipboard=true;
  await click('verification-copy-passed-review-pass');
  await wait('通过回执剪贴板失败提示',async()=>(await read('verification-copy-passed-status-review-pass'))==='复制失败');
  assert.equal(clipboardWrites.length,passCountBeforeReject);
  rejectClipboard=false;
  await click('verification-copy-passed-review-pass');
  await wait('通过回执恢复后再次复制成功',async()=>(await read('verification-copy-passed-status-review-pass'))==='已复制');
  const runsAfterPassCopy=await dom(()=>window.agentDeck.threadDetail({threadId:'logs'}).then(res=>res.thread.runs.length));
  assert.equal(runsAfterPassCopy,runsBeforeCopy);
  console.log('PASS · 通过回执复制验收摘要：真实 ID/脚本/退出码/耗时/可核对分项结果、非组合脚本隔离、多条目隔离、键盘触发、成功与失败反馈与无副作用。');

  if(preserveFocusHidden) assert.equal(win.isVisible(),false,'余下日志回归应保持窗口隐藏');
  const windowResult=displayEvidence || '未配置'+displayLabel+'不激活模式';
  console.log('PASS · 中断摘要专项：DOM 点击经原 IPC，逐字核对隔离剪贴板完整文本（取消、超时、重开、已确认进度、两类旧回执、正常失败和通过），核对成功与失败反馈；'+windowResult+'。');

  const searchInput='history-search-input',searchProject='history-search-project',searchKind='history-search-kind';
  const searchResult='history-search-result-0',searchEmpty='history-search-empty';
  let nativeReceiptPastes=0;
  let nativePartialCopy=false;
  async function enterReceiptQuery(value) {
    await dom(query=>{
      const field=document.querySelector(query);
      field.focus();
      field.select();
    },selector(searchInput));
    await cdp('Input.insertText',{text:value});
    assert.equal(await read(searchInput,'value'),value);
  }
  async function openReceiptSearch(folder=project) {
    for(const type of ['rawKeyDown','keyUp']) {
      await cdp('Input.dispatchKeyEvent',{type,key:'k',code:'KeyK',windowsVirtualKeyCode:75,modifiers:2});
    }
    await wait('回执搜索输入框',()=>read(searchInput,'tagName'));
    await setField(searchProject,folder);
  }
  async function pasteReceiptId(id) {
    await dom((query,expected)=>{
      const field=document.querySelector(query);
      field.focus();
      field.select();
      delete field.dataset.receivedNativePaste;
      field.addEventListener('paste',event=>{
        field.dataset.receivedNativePaste=String(event.isTrusted && event.clipboardData?.getData('text/plain')===expected);
      },{once:true});
    },selector(searchInput),id);
    web.paste();
    await wait('实际粘贴完整回执 ID '+id,()=>dom((query,expected)=>{
      const field=document.querySelector(query);
      return field?.dataset.receivedNativePaste==='true' && field.value===expected;
    },selector(searchInput),id));
    await setField(searchKind,'verification');
  }
  async function openReceiptHit(value,id,targetId='verification-receipt-id-'+id) {
    const origin=await wait('搜索结果对应原回执 '+id,()=>dom((value,id)=>{
      const row=document.querySelector('[data-testid="history-search-result-0"]');
      if(row?.dataset.recordId!==id || row.querySelector('mark')?.textContent!==value) return;
      return {thread:row.dataset.threadId,run:row.dataset.runId,field:row.dataset.field,scope:row.dataset.scope,
        project:row.querySelector('.history-result-origin').title};
    },value,id));
    assert.deepEqual(origin,{thread:'logs',run:reviewRun,field:'verification',scope:'verification',project});
    await mouse(searchResult);
    const highlight=await wait('焦点定位到原回执命中处 '+id,()=>dom((cardQuery,targetQuery)=>{
      const card=document.querySelector(cardQuery);
      const match=card?.querySelector(targetQuery)?.querySelector('[data-testid="history-search-match"]');
      if(!match || document.activeElement!==match) return;
      return {text:match.textContent,count:card.querySelectorAll('[data-testid="history-search-match"]').length};
    },selector('verification-record-'+id),selector(targetId)));
    assert.deepEqual(highlight,{text:value,count:1});
    assert.equal(await read('verification-run','value'),reviewRun);
    assert.equal(await read('verification-details-'+id,'ariaExpanded'),'true');
    assert.equal(await dom(()=>document.querySelector('.verify-heading span')?.title),project);
    if(preserveFocusHidden) assertInactiveDisplay();
  }
  try {
    if(preserveFocusHidden) {
      win.showInactive();
      await wait('回执搜索专项窗口在'+screenLabel+'显示',()=>win.isVisible());
      assertInactiveDisplay();
    }
    assert.equal(await read('verification-copy-id-'+passedBrowserId,'tagName'),undefined);
    for(const id of [failed.id,passedBrowserId]) {
      const details='verification-details-'+id;
      if(await read(details,'ariaExpanded')!=='true') await click(details);
      const copyId='verification-copy-id-'+id;
      assert.equal(await read(copyId),'复制 ID');
      assert.equal(await read('verification-receipt-id-'+id),id);
      if(id===passedBrowserId) {
        assert.equal(await read('verification-status-'+id),'通过');
        assert.equal(await read('verification-copy-passed-'+id,'tagName'),undefined);
      }
      const copyAndSearch=async native=>{
        const before=clipboardWrites.length;
        await mouse(copyId);
        await wait('复制完整回执 ID '+id,async()=>(await read('verification-copy-id-status-'+id))==='已复制');
        assert.deepEqual(clipboardWrites.slice(before),[id]);
        if(native) assert.equal(await clipboard.readText(),id,'Windows 剪贴板须包含逐字一致的回执 ID');
        if(id===failed.id) {
          await setField(statusFilter,'passed');
          await wait('状态筛选隐藏失败回执',async()=>!await read('verification-record-'+id,'tagName'));
        }
        await openReceiptSearch(id===failed.id?otherProject:project);
        if(native) {
          await pasteReceiptId(id);
        } else {
          await enterReceiptQuery(clipboardWrites[before]);
          await setField(searchKind,'verification');
        }
      };
      if(await withWindowsClipboard(id,()=>copyAndSearch(true))) nativeReceiptPastes++;
      else await copyAndSearch(false);
      if(id===failed.id) {
        assert.equal(await read(searchProject,'value'),otherProject);
        await wait('其他项目内找不到回执 ID',()=>read(searchEmpty,'tagName'));
        await setField(searchProject,'');
        await wait('全部项目可找到回执 ID',()=>read(searchResult,'tagName'));
        await setField(searchKind,'reply');
        await wait('职位答复内找不到回执 ID',()=>read(searchEmpty,'tagName'));
        await setField(searchProject,project);
        await setField(searchKind,'verification');
      }
      await openReceiptHit(id,id);
      assert.equal(await read(statusFilter,'value'),'');
      assert.equal(await read('verification-receipt-id-'+id),id);
      if(id===passedBrowserId) assert.equal(await read(disclosure,'ariaExpanded'),'false');
    }

    const partialId=failed.id.slice(0,16);
    await openReceiptSearch();
    await setField(searchKind,'verification');
    await enterReceiptQuery(partialId);
    await openReceiptHit(partialId,failed.id);
    assert.equal(await read('verification-receipt-id-'+failed.id),failed.id);
    assert.equal(await read(logId),failed.log);
    const copyAfterPartialSearch=async()=>{
      const before=clipboardWrites.length;
      const copyStatus='verification-copy-id-status-'+failed.id;
      await mouse('verification-copy-id-'+failed.id);
      await wait('部分 ID 命中后复制完整 ID',async()=>clipboardWrites.length>before && await read(copyStatus)==='已复制');
      assert.deepEqual(clipboardWrites.slice(before),[failed.id]);
      assert.equal(await clipboard.readText(),failed.id,'部分 ID 命中后，Windows 系统剪贴板须逐字读回完整 ID');
      if(preserveFocusHidden) assertInactiveDisplay();
    };
    nativePartialCopy=await withWindowsClipboard(failed.id,copyAfterPartialSearch);

    const legacyLog='LEGACY-NO-ID-LOG';
    const archived=await records(reviewRun),legacyIndex=archived.findIndex(record=>record.log===legacyLog);
    assert.ok(legacyIndex>=0 && !archived[legacyIndex].id);
    const legacyId='index:'+legacyIndex;
    await openReceiptSearch();
    await setField(searchKind,'verification');
    await enterReceiptQuery(legacyId);
    await wait('旧回执内部索引没有被当作真实 ID',()=>read(searchEmpty,'tagName'));
    await enterReceiptQuery(legacyLog);
    await openReceiptHit(legacyLog,legacyId,'verification-log-'+legacyId);
    assert.equal(await read('verification-log-'+legacyId),legacyLog);
    assert.equal(await read('verification-receipt-id-'+legacyId,'tagName'),undefined);
    assert.equal(await read('verification-copy-id-'+legacyId,'tagName'),undefined);
  } finally {
    if(preserveFocusHidden) {
      win.hide();
      await wait('回执搜索专项窗口恢复隐藏',()=>!win.isVisible());
    }
  }
  console.log('PASS · 回执 ID 搜索专项：部分 ID 命中后 Windows 系统剪贴板读回 '+(nativePartialCopy?'与完整 ID 逐字一致':'未执行（备份访问被拒）')+'；完整和部分 ID 单处高亮并聚焦，旧回执日志定位通过；完整 ID 原生复制粘贴 '+nativeReceiptPastes+'/2，隔离剪贴板搜索 '+(2-nativeReceiptPastes)+'/2；'+windowResult+'。');

  const copyButton='task-board-copy-interrupted',copyStatus='task-board-copy-interrupted-status';
  let boardDisplayId,passedDisplayId;
  const selectBoardReceipt=async id=>{
    const runId=id+'-run';
    // Preview restoration can still be scrolling the queue after returning to the board.
    await click('task-board-preview-'+runId);
    await wait('选中看板轮次 '+runId,async()=>
      (await dom(()=>document.querySelector('[data-testid="task-board-preview"]')?.dataset.runId))===runId);
    assert.equal(await dom(()=>document.querySelector('[data-testid="task-board-receipt"]')?.dataset.recordId),id,
      '看板预览应展示任务绑定的回执');
    assert.equal(await read('task-board-open-receipt'),'查看测试记录');
    if(preserveFocusHidden) assertInactiveDisplay();
  };
  try {
    if(preserveFocusHidden) {
      win.showInactive();
      await wait('看板专项在'+screenLabel+'显示',()=>win.isVisible());
      assertInactiveDisplay();
    }
    await dom(()=>document.querySelector('.inspector-shade')?.click());
    await wait('关闭覆盖导航的详情面板',()=>dom(()=>!document.querySelector('.inspector-shade')));
    await mouse('nav-board');
    await wait('看板状态筛选',()=>read('task-board-status-review','tagName'));
    await mouse('task-board-status-review');
    const beforeBoardCopy=clipboardWrites.length;
    const expectedBoardCopies=[
      ['board-review-cancelled',['审查前测试 · 已中断','回执 ID：board-review-cancelled',script,'实际耗时：100 毫秒',
        'Node 阶段耗时 20 毫秒','中断原因：用户取消，审查前测试已停止。','Windows UI 已结束 2/18 套 · 通过 1 · 失败 1',evidence]],
      ['board-review-timeout',['审查前测试 · 失败','回执 ID：board-review-timeout',script,'实际耗时：100 毫秒',
        '中断原因：测试已超时并停止。','Windows UI 已结束 1/18 套',evidence]],
      ['board-review-old',['项目测试 · 已中断','回执 ID：board-review-old',command,'实际耗时：100 毫秒',evidence]],
    ];
    for(const [id,expected] of expectedBoardCopies) {
      await selectBoardReceipt(id);
      assert.equal(await read(copyButton),'复制中断摘要');
      assert.equal(await read(copyStatus),'',id+' 的复制反馈应在切换后清空');
      const before=clipboardWrites.length;
      await mouse(copyButton);
      assert.equal(await wait('看板复制反馈 '+id,()=>read(copyStatus)),'已复制');
      assert.deepEqual(clipboardWrites.slice(before),[expected.join('\n')],id+' 的完整复制文本');
      if(preserveFocusHidden) assertInactiveDisplay();
    }
    const oldId='board-review-old';
    for(const [runId,id] of [[oldId+'-run',oldId+'-unbound'],['board-review-timeout-run',oldId]]) {
      assert.equal(await dom(async(runId,id)=>{
        try {
          await window.agentDeck.verificationRecord({threadId:'board-review-old-thread',runId,id,boardInterruption:true});
          return false;
        } catch { return true; }
      },runId,id),true,'不同任务或未绑定回执不可读取');
    }
    rejectClipboard=true;
    await mouse(copyButton);
    await wait('看板剪贴板失败反馈',async()=>(await read(copyStatus))==='复制失败');
    assert.equal(clipboardWrites.length,beforeBoardCopy+expectedBoardCopies.length);
    rejectClipboard=false;
    const failedId='board-review-failed';
    const failureCopy='task-board-copy-failure',failureStatus=failureCopy+'-status';
    await selectBoardReceipt(failedId);
    assert.equal(await read(copyButton,'tagName'),undefined);
    assert.equal(await read(failureCopy),'复制失败摘要');
    const beforeFailureCopy=clipboardWrites.length;
    await mouse(failureCopy);
    assert.equal(await wait('看板失败摘要复制反馈',()=>read(failureStatus)),'已复制');
    assert.equal(await read('task-board','tagName'),'SECTION');
    if(preserveFocusHidden) boardDisplayId=assertInactiveDisplay();
    const boardFailureText=clipboardWrites.at(-1);
    assert.deepEqual(clipboardWrites.slice(beforeFailureCopy),[[
      '项目测试 · 失败','回执 ID：'+failedId,script,'退出码：1','实际耗时：100 毫秒',
      '证据状态：回执摘要不完整或为旧格式，仅记录已保存的确定内容，未推断失败项。',
    ].join('\n')]);
    assert.equal(await dom(async id=>{
      try {
        await window.agentDeck.verificationRecord({threadId:id+'-thread',runId:id+'-run',id:id+'-unbound',boardFailure:true});
        return false;
      } catch { return true; }
    },failedId),true,'拒绝同轮未绑定的失败回执');

    const gate=Promise.withResolvers();
    const beforeDelayedCopy=clipboardWrites.length;
    nextBoardFailureRead=gate;
    try {
      await mouse(failureCopy);
      assert.equal(await wait('绑定的失败回执正在读取',()=>gate.recordId),failedId);
      assert.equal(await read(failureCopy,'disabled'),true);
      await selectBoardReceipt('board-review-timeout');
      assert.equal(await read(copyButton),'复制中断摘要');
      assert.equal(await read(failureCopy,'tagName'),undefined);
    } finally {
      nextBoardFailureRead=undefined;
      gate.resolve();
    }
    await dom(()=>window.agentDeck.taskBoard());
    assert.equal(clipboardWrites.length,beforeDelayedCopy,'切换预览后旧请求不可写入剪贴板');
    assert.equal(await read(copyStatus),'');

    await selectBoardReceipt(failedId);
    assert.equal(await read(failureStatus),'');
    await mouse('task-board-open-receipt');
    await wait('看板打开绑定的失败回执',async()=>
      await dom(id=>document.querySelector('[data-testid="verification-details-'+id+'"]')?.getAttribute('aria-expanded'),failedId)==='true');
    await mouse('verification-copy-failure-'+failedId);
    assert.equal(await wait('原失败回执复制反馈',()=>read('verification-copy-failure-status-'+failedId)),'已复制');
    assert.deepEqual(clipboardWrites.slice(beforeDelayedCopy),[boardFailureText]);

    await dom(()=>document.querySelector('.inspector-shade')?.click());
    await wait('关闭失败回执详情',()=>dom(()=>!document.querySelector('.inspector-shade')));
    await mouse('nav-board');
    await selectBoardReceipt(oldId);
    assert.equal(await read(copyStatus),'');
    await mouse('task-board-open-receipt');
    await wait('看板打开原旧版回执',()=>read('verification-copy-interrupted-'+oldId,'tagName'));
    const before=clipboardWrites.length;
    await mouse('verification-copy-interrupted-'+oldId);
    assert.equal(await wait('旧回执原入口复制反馈',()=>read('verification-copy-interrupted-status-'+oldId)),'已复制');
    assert.deepEqual(clipboardWrites.slice(before),[expectedBoardCopies.at(-1)[1].join('\n')]);
    if(preserveFocusHidden) assertInactiveDisplay();

    await dom(()=>document.querySelector('.inspector-shade')?.click());
    await wait('关闭旧回执详情',()=>dom(()=>!document.querySelector('.inspector-shade')));
    await mouse('nav-board');
    const passedId='board-review-passed';
    const passedCopy='task-board-copy-receipt',passedStatus=passedCopy+'-status';
    await selectBoardReceipt(passedId);
    const beforePassedCopy=clipboardWrites.length;
    await mouse(passedCopy);
    await wait('看板验收摘要复制反馈',async()=>await read(passedStatus)==='已复制');
    await mouse('task-board-open-receipt');
    await wait('看板打开绑定的通过回执',()=>read('verification-review-windows-suites-'+passedId,'tagName'));
    const olderSuites=await openWindowsSuites(passedId);
    assert.ok(olderSuites.rows.includes('smoke-delivery-record-ui.cjs · 通过 · 12 毫秒'));
    assert.ok(olderSuites.rows.includes('smoke-background-startup.cjs · 通过 · 0 毫秒'));
    assert.ok(olderSuites.rows.includes('smoke-composer-order-ui.cjs · 通过'));
    const newerId=passedId+'-unbound';
    await click('verification-details-'+newerId);
    await wait('展开较新通过回执的 Windows 套件',()=>read('verification-review-windows-suites-'+newerId,'tagName'));
    const newerSuites=await openWindowsSuites(newerId);
    assert.ok(newerSuites.rows.includes('smoke-delivery-record-ui.cjs · 通过 · 99 毫秒'));
    await mouse('verification-copy-passed-'+passedId);
    await wait('较早通过回执复制反馈',async()=>await read('verification-copy-passed-status-'+passedId)==='已复制');
    const passedCopies=clipboardWrites.slice(beforePassedCopy);
    assert.equal(passedCopies.length,2);
    assert.equal(passedCopies[0],passedCopies[1]);
    const copiedLines=passedCopies[0].split('\n');
    assert.deepEqual(copiedLines.filter(line=>line.startsWith('回执 ID：')),['回执 ID：'+passedId]);
    const suiteHeader=copiedLines.indexOf('Windows UI 套件：');
    assert.ok(suiteHeader>=0);
    assert.deepEqual(copiedLines.slice(suiteHeader+1),
      olderSuites.rows.map(row=>'- '+row.replace(' · 通过',' · 通过 · 退出码 0')));
    if(preserveFocusHidden) passedDisplayId=assertInactiveDisplay();
  } finally {
    rejectClipboard=false;
    if(preserveFocusHidden) {
      win.hide();
      await wait('看板专项窗口恢复隐藏',()=>!win.isVisible());
    }
  }
  console.log('PASS · 看板待验收失败与中断摘要：窗口鼠标点击经原 IPC，逐字核对绑定失败回执与原详情的复制文本，覆盖超时中断、旧回执、错误绑定、剪贴板失败及读取期间切换任务。');
  const passedDisplayEvidence=passedDisplayId===undefined?'':displayLabel+' '+passedDisplayId+' 可见且未激活，专项结束恢复隐藏。';
  console.log('PASS · 验收摘要耗时：看板和详情的隔离剪贴板文本逐字一致，逐套与较早回执详情核对，覆盖同名套件不同耗时、零耗时和缺失计时。'+passedDisplayEvidence);
  if(boardDisplayId!==undefined) {
    console.log('PASS · 看板失败摘要窗口专项：复制后窗口在'+displayLabel+' '+boardDisplayId+' 可见，win.isFocused() === false，专项结束恢复隐藏。');
  }
  assert.ok(nativePartialCopy,'部分 ID 命中后未执行 Windows 系统剪贴板读回：备份访问被拒，未写入系统剪贴板。');
}

verify().finally(()=>{clipboard.writeText=originalWriteText;})
  .then(()=>app.exit(0),error=>{
    console.error(error);
    for(const win of BrowserWindow.getAllWindows()) {
      try { win.destroy(); } catch {}
    }
    app.exit(1);
    setTimeout(()=>process.exit(1),500).unref();
  });
