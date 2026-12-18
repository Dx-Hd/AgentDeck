'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {runInNewContext}=require('node:vm');
const {webcrypto}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {DeviceBridge}=require('../core/device-bridge.cjs');
const {client:browserClient}=require('../core/device-browser.cjs');
const {safeDetails,taskDetails}=require('../core/device-mobile.cjs');

const secret='private-directory-349';
const report={ref:'report',version:'v1',state:'completed',kind:'持续目标',round:1,
  checked:{passed:2,failed:0,unverified:0},actions:[],risks:[],
  details:{report:{type:'goal',state:'passed',stage:'done',round:2,totalRounds:3,actions:6,total:10,remaining:4,
    interventions:0,adoptedAt:1710000120000,secret,rounds:[{number:1,failed:1,state:'failed',durationMs:5},
      {number:2,state:'passed',durationMs:7,failed:0}]},changes:{scope:'adopted',files:1,path:secret},
    steps:[{number:1,kind:'work',role:'developer',access:'read',state:'completed',output:secret}],
    checks:[{kind:'test',state:'passed',required:true,detail:secret}]}};
const decision={ref:'attention',version:'v2',state:'failed',kind:'项目任务',round:2,
  checked:{passed:0,failed:1,unverified:0},actions:[{action:'reply',id:'local-reply'}],risks:['待决策',secret],
  details:{steps:[{number:1,kind:'review',role:secret,access:'read',state:'failed'}],
    changes:{scope:'workspace',created:1,changed:2,deleted:0,files:3,uncertain:1,partial:true,secret},
    checks:[{kind:'reply',state:'failed',required:true,text:secret}]}};

function simulatedPage() {
  const nodes=new Map(),timers=new Map();
  const events=()=>({addEventListener(name,handle){this[name]=handle;}});
  const flatten=node=>[node,...node.children.filter(child=>typeof child==='object').flatMap(flatten)];
  const select=(list,keys)=>list.filter(item=>keys.split(',').some(key=>key===item.tag || key==='.'+item.className));
  const node=tag=>({...events(),tag,dataset:{},value:'',children:[],isConnected:true,
    append(...children) {this.children.push(...children);},
    contains(child) {return flatten(this).includes(child);},
    removeChild(child) {
      assert.ok(this.children.includes(child));
      for(const item of flatten(child)) item.isConnected=false;
      this.children.splice(this.children.indexOf(child),1);
    },
    insertBefore(child,before) {
      assert.ok(before===null || this.children.includes(before));
      this.children.splice(before===null?this.children.length:this.children.indexOf(before),0,child);
    },
    setAttribute(key,value) {this[key]=value;},
    replaceChildren(...children) {
      for(const child of flatten(this).slice(1)) child.isConnected=false;
      this.children=children;
    },
    querySelectorAll(keys) {return select(flatten(this).slice(1),keys);},
    querySelector(key) {return this.querySelectorAll(key)[0];},
    focus(){},setSelectionRange(){},
  });
  function byId(id) {
    if(!nodes.has(id)) nodes.set(id,node(id));
    return nodes.get(id);
  }
  const all=()=>[...nodes.values()].flatMap(flatten);
  const document={...events(),hidden:false,getElementById:byId,createElement:node,querySelectorAll:keys=>select(all(),keys)};
  return {document,window:events(),byId,timers,navigator:{onLine:true},
    setTimeout(fn,ms) {const id=Symbol();timers.set(id,{fn,ms});return id;},
    clearTimeout(id) {timers.delete(id);},
    fire(ms) {
      const entry=[...timers].find(([,timer])=>timer.ms===ms);
      assert.ok(entry,'期望的重连计时器 '+ms);
      timers.delete(entry[0]);
      entry[1].fn();
    },
    control:name=>all().find(item=>item.dataset.testid==='device-'+name),
    text:()=>all().map(item=>item.textContent).join(' '),
  };
}

async function until(predicate,page) {
  const deadline=Date.now()+5000;
  while(!predicate()) {
    assert.ok(Date.now()<deadline,page.byId('feedback').textContent || '设备页未更新');
    await delay(5);
  }
}

function connectPage(page,client,crypto,origin,fetch,code,clock=Date) {
  runInNewContext(client,{crypto,window:page.window,document:page.document,navigator:page.navigator,location:{origin},
    fetch,Date:clock,TextEncoder,Uint8Array,btoa,AbortController,setTimeout:page.setTimeout,clearTimeout:page.clearTimeout},
    {timeout:4000});
  page.byId('code').value=code;
  page.byId('connect').click();
}

async function reportPage(tasks,{mobileTrial=true,permissions={details:true},now=Date.now(),target}={}) {
  const page=simulatedPage(),requests=[];
  page.now=now;
  const device={id:'local',expiresAt:now+60000};
  const mockFetch=async route=>{
    requests.push(route);
    if(route==='/api/pair') return Response.json(device);
    assert.equal(route,'/api/state');
    return Response.json({projectRef:'local',deviceId:device.id,expiresAt:device.expiresAt,
      ...(mobileTrial?{mobileTrial}:{}),permissions,tasks,target});
  };
  connectPage(page,browserClient,webcrypto,'https://example.invalid',mockFetch,'local',class extends Date {
    static now(){return page.now;}
  });
  await until(()=>page.control('row-'+tasks[0].ref),page);
  assert.deepEqual(requests,['/api/pair','/api/state']);
  return Object.assign(page,{requests,device});
}

async function fixture(context,{permissions={},tasks=[]}={}) {
  const page=simulatedPage();
  const requests=[],actions=[],summaries=[];
  const bridge=new DeviceBridge({mobileTrial:true,
    onState:device=>({deviceId:device.id,projectRef:'project',expiresAt:device.expiresAt,
      permissions:{reply:true,details:true,...permissions},tasks:[report,decision,...tasks]}),
    onAction:async(device,body)=>{actions.push(body);return {state:'applied',duplicate:false};},
  });
  context.after(()=>bridge.close());
  const {url,code}=await bridge.open();
  const {origin,hostname}=new URL(url);
  assert.equal(hostname,'127.0.0.1');
  const client=await (await fetch(url+'client.js')).text();
  const localFetch=async(route,request)=>{
    assert.ok(['/api/pair','/api/state','/api/act'].includes(route));
    requests.push(route);
    if(page.unavailable) throw new TypeError('模拟网络波动');
    const response=await fetch(origin+route,{...request,headers:{...request.headers,Origin:origin}});
    if(page.dropAck && route==='/api/act') {
      await response.text();
      throw new TypeError('模拟服务端保存后回执丢失');
    }
    if(route==='/api/state' && page.holdRead) await page.holdRead();
    if(route==='/api/state' && response.ok) summaries.push(await response.clone().json());
    if(page.intercept) return page.intercept(route,request,response);
    return response;
  };
  const crypto={getRandomValues:bytes=>webcrypto.getRandomValues(bytes),subtle:{
    generateKey:(...args)=>webcrypto.subtle.generateKey(...args),exportKey:(...args)=>webcrypto.subtle.exportKey(...args),
    digest:(...args)=>webcrypto.subtle.digest(...args),
    async sign(...args) {
      const signed=await webcrypto.subtle.sign(...args);
      if(page.holdSignature) await page.holdSignature();
      return signed;
    },
  }};
  connectPage(page,client,crypto,origin,localFetch,code);
  await until(()=>page.control('row-report') && page.control('row-attention'),page);
  return Object.assign(page,{bridge,requests,actions,summaries});
}

test('手机报告区分对话和目标轮次，常规记录与实测结果不显示截断提示',async()=>{
  const performance={state:'passed',samples:3,baseline:24,current:20};
  const page=await reportPage([{...report,details:safeDetails({...report.details,report:{...report.details.report,performance}})}]);
  page.byId('report-tab').click();
  assert.equal(page.control('row-report').querySelector('h3').textContent,'持续目标 · 对话第 1 轮');
  assert.ok(page.control('detail-report').open);
  assert.match(page.text(),/目标第 2 \/ 3 轮 · 达标/);
  assert.match(page.text(),/目标第 1 轮 · 失败.*目标第 2 轮 · 通过/);
  assert.match(page.text(),/性能测试 · 实测达标 · 每组 3 次 · 进程耗时中位数 24\.00 → 20\.00 毫秒/);
  assert.doesNotMatch(page.text(),/仅显示最近|private-directory/);
});

test('手机报告分别标明实测未达标和缺少样本，缺项时不显示残缺耗时',async()=>{
  const task=(ref,performance)=>({...report,ref,state:'failed',checked:{passed:0,failed:0,unverified:1},
    details:safeDetails({report:{type:'goal',state:'paused',stage:'proof',round:1,performance}})});
  const page=await reportPage([task('measured',{state:'failed',samples:5,baseline:12,current:14}),
    task('incomplete',{state:'passed',samples:5,baseline:12,detail:secret})]);
  const lines=ref=>page.control('detail-'+ref).querySelector('.report').querySelectorAll('p').map(row=>row.textContent).join(' ');
  assert.match(lines('measured'),/目标第 1 轮 · 补证.*性能测试 · 实测未达标 · 每组 5 次 · 进程耗时中位数 12\.00 → 14\.00 毫秒/);
  assert.match(lines('incomplete'),/性能测试 · 未验证.*暂无目标轮次验收记录/);
  assert.doesNotMatch(lines('incomplete'),/毫秒|实测|private-directory/);
});

test('持续目标由工作台判定截止，同一版本轮询换成截止提示并保留未验证证据',async t=>{
  const {workspace,acceptance,file,manual}=require('./fixtures/long-goal.cjs');
  const {taskEntry}=require('../core/device-actions.cjs');
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,manual)});
  const run=await f.settle();
  assert.equal(run.goal.stage,'proof');
  const cutoff=f.report().endsAt;
  assert.ok(cutoff<run.goal.config.deadline);
  const permissions={details:true,resume:true,cancel:true};
  const item=now=>taskEntry(f.engine,{key:Buffer.alloc(32),projectKey:f.project,permissions,now:()=>now},
    'local',f.thread(),run);
  const tasks=[item(cutoff-1)];
  const {ref,version}=tasks[0];
  assert.equal(tasks[0].details.report.deadline,cutoff);
  // The phone is ahead. It cannot close a goal that the desktop still holds.
  const page=await reportPage(tasks,{permissions,now:cutoff+3600000});
  page.byId('report-tab').click();
  assert.match(page.text(),/待补证.*已暂停.*目标第 1 .*补证/);
  assert.doesNotMatch(page.text(),/已截止/);
  tasks[0]=item(cutoff);
  assert.equal(tasks[0].version,version);
  assert.ok(tasks[0].risks.includes('已过截止时间'));
  assert.deepEqual(tasks[0].actions.map(action=>action.action),['cancel']);
  page.fire(10000);
  await until(()=>page.requests.length===3 && scheduled(page,10000),page);
  assert.equal(page.control('row-'+ref).querySelector('.task-head').querySelector('span').textContent,'已截止');
  assert.equal(page.control('detail-'+ref).open,true);
  assert.match(page.text(),/截止时缺证.*未验证 1.*持续目标 · 运行记录 · 已截止.*保留.*核对.*不能补证或恢复执行/);
  assert.doesNotMatch(page.text(),/待补证|已暂停|轮 · 补证|确认继续/);
  assert.ok(page.control('cancel-'+ref));
  assert.equal(run.goal.state,'paused');
  assert.equal(run.deliveryChecks.at(-1).state,'unverified');
  assert.deepEqual(page.requests,['/api/pair','/api/state','/api/state']);
});

test('手机时钟滞后和只看摘要均遵从工作台截止结论，保留失败、旧报告和可用操作的区别',async()=>{
  const overdue={ref:'past',version:'v1',state:'failed',kind:'持续目标',round:1,
    risks:['待补证','验收失败','已过截止时间'],checked:{passed:0,failed:1,unverified:1},
    actions:[{id:'stale',action:'resume'},{id:'pause',action:'pause'},{id:'approve',action:'approve',item:1},
      {id:'rework',action:'rework',item:1},{id:'cancel',action:'cancel'}],
    details:safeDetails({report:{type:'goal',state:'paused',stage:'proof',deadline:1710000060000}})};
  for(const details of [true,false]) {
    const permissions={details,cancel:true,resume:true,pause:true,approve:true,rework:true};
    const page=await reportPage([overdue],{permissions,now:1710000000000});
    assert.match(page.text(),/已截止.*截止时缺证.*验收失败.*失败 1.*未验证 1/);
    assert.doesNotMatch(page.text(),/待补证|已暂停|确认继续/);
    for(const id of ['resume-past','pause-past','approve-past-1','rework-past-1']) assert.equal(page.control(id),undefined);
    assert.ok(page.control('cancel-past'));
    assert.equal(Boolean(page.control('detail-past')),details);
  }
  const legacy=await reportPage([{...overdue,actions:[],risks:['待补证'],
    details:safeDetails({report:{type:'goal',state:'paused',stage:'proof'}})}]);
  assert.match(legacy.text(),/待补证.*已暂停/);
  assert.doesNotMatch(legacy.text(),/截止|不能补证/);
});

test('手机报告仅在实际截断时提示最近八轮，缺失的轮次和性能回执不推断为通过',async()=>{
  const rows=Array.from({length:10},(_,i)=>({number:i+1,state:'failed',failed:[secret],durationMs:i+1}));
  rows[9]={number:10,state:'unverified'};
  const goal={round:10,state:'unverified',stage:'done',config:{maxRounds:20,performance:{samples:3}},rounds:rows};
  const page=await reportPage([{...report,details:safeDetails(taskDetails({goal}))},
    {...report,ref:'eight',details:taskDetails({goal:{...goal,rounds:rows.slice(0,8)}})},
    {...report,ref:'missing',round:undefined,details:taskDetails({goal:{rounds:[{}]}})}]);
  page.byId('report-tab').click();
  const box=page.control('detail-report').querySelector('.report');
  assert.equal(box.querySelectorAll('li').length,8);
  assert.match(box.querySelector('li').textContent,/目标第 3 轮 · 失败/);
  assert.equal(box.querySelectorAll('li').at(-1).textContent,'目标第 10 轮 · 未验证');
  assert.equal(page.text().match(/仅显示最近 8 轮/g)?.length,1);
  assert.match(page.text(),/性能测试 · 未验证/);
  assert.match(page.text(),/对话轮次未记录.*目标轮次未记录/);
  assert.doesNotMatch(page.text(),/达标|实测|第 未知|undefined|private-directory/);
});

test('手机报告仅看摘要的旧端和未授权设备均不显示目标轮次和报告',async()=>{
  for(const mobileTrial of [false,true]) {
    const page=await reportPage([{...report,details:mobileTrial?report.details:undefined}],{mobileTrial,permissions:{}});
    assert.match(page.byId('access').textContent,/仅查看摘要/);
    assert.equal(page.control('detail-report'),undefined);
    assert.ok(!page.control('row-report').hidden);
    if(mobileTrial) assert.equal(page.byId('report-tab').hidden,true);
    page.byId('report-tab').click();
    page.byId('report-night').click();
    assert.notEqual(page.byId('report-period').hidden,false);
    assert.ok(!page.byId('report-range').textContent);
    assert.ok(!page.control('row-report').hidden);
    assert.doesNotMatch(page.text(),/目标第|仅显示最近|已用动作|private-directory/);
  }
});

function timedReport(ref,startedAt,finishedAt,state='passed') {
  return {...report,ref,details:safeDetails({startedAt,finishedAt,report:{type:'goal',state}})};
}

test('手机报告在本地按最近一夜的交集筛选，跨年、首尾边界、排队和无时间记录各自处理',async()=>{
  const start=+new Date(2027,11,31,20),end=+new Date(2028,0,1,8),now=+new Date(2028,0,1,14);
  const tasks=[timedReport('before',start-500,start-1),timedReport('touch',start-500,start),
    timedReport('cross',start-1,end+1),timedReport('first',start,start),timedReport('last',end-1,end),
    timedReport('day',end,now),timedReport('running',start-1,null,'running'),timedReport('queued',start-1,null,'queued'),
    timedReport('paused',start-1,null,'paused'),timedReport('missing',null,start+1),
    timedReport('point',start+1,null),timedReport('reversed',end-1,start),
    {...report,ref:'auto',kind:'自动化',state:'running',details:safeDetails({startedAt:start-1,report:{type:'automation'}})},
    {...decision,details:safeDetails({startedAt:start,finishedAt:end})}];
  const {byId,control,requests}=await reportPage(tasks,{now});
  const visible=()=>tasks.filter(task=>!control('row-'+task.ref).hidden).map(task=>task.ref);
  assert.equal(byId('report-period').hidden,true);
  byId('report-tab').click();
  assert.equal(byId('report-period').hidden,false);
  assert.equal(byId('report-all')['aria-pressed'],'true');
  assert.match(byId('report-range').textContent,/含日间/);
  assert.deepEqual(visible(),tasks.slice(0,-1).map(item=>item.ref));
  byId('report-night').click();
  assert.equal(byId('report-all')['aria-pressed'],'false');
  assert.equal(byId('report-night')['aria-pressed'],'true');
  assert.match(byId('report-range').textContent,/手机本地时间.*2027-12-31 20:00.*2028-01-01 08:00.*3 份报告无法按时间判断/);
  assert.deepEqual(visible(),['touch','cross','first','last','running','queued','point','auto']);
  byId('attention-tab').click();
  assert.equal(byId('report-period').hidden,true);
  assert.deepEqual(visible(),['attention']);
  byId('report-tab').click();
  assert.equal(byId('report-night')['aria-pressed'],'true');
  byId('report-all').click();
  assert.deepEqual(visible(),tasks.slice(0,-1).map(item=>item.ref));
  assert.deepEqual(requests,['/api/pair','/api/state']);
});

test('手机报告按本地日历跨越夏令时，空结果可恢复，收回详情授权时清除时段和报告',async()=>{
  const now=+new Date(2028,2,12,11),end=+new Date(2028,2,12,8);
  const permissions={details:true},tasks=[timedReport('day',end,end+1000)];
  const page=await reportPage(tasks,{now,permissions});
  const {byId,control,requests}=page;
  byId('report-tab').click();
  byId('report-night').click();
  assert.match(byId('report-range').textContent,/2028-03-11 20:00.*2028-03-12 08:00/);
  assert.equal(byId('empty').hidden,false);
  assert.equal(control('row-day').hidden,true);
  byId('report-all').click();
  assert.equal(byId('empty').hidden,true);
  assert.equal(control('row-day').hidden,false);
  byId('report-night').click();
  permissions.details=false;
  page.fire(10000);
  await until(()=>requests.length===3 && scheduled(page,10000),page);
  assert.equal(byId('report-period').hidden,true);
  assert.equal(byId('report-range').textContent,'');
  assert.equal(byId('report-tab').hidden,true);
  assert.equal(control('detail-day'),undefined);
  assert.equal(control('row-day').hidden,false);
  permissions.details=true;
  page.fire(10000);
  await until(()=>requests.length===4 && scheduled(page,10000),page);
  byId('report-tab').click();
  assert.equal(byId('report-all')['aria-pressed'],'true');
  assert.equal(control('row-day').hidden,false);
});

test('手机报告本地时钟到 20 点后随原轮询换夜，筛选不重建留言或发请求，换配对恢复全部时段',async()=>{
  const boundary=+new Date(2028,1,29,20);
  const old={...timedReport('old',+new Date(2028,1,29,7),boundary-1),actions:[{id:'keep',action:'reply'}]};
  const tasks=[old,timedReport('evening',boundary,null,'running'),timedReport('future',boundary+1,null,'running')];
  const page=await reportPage(tasks,{now:boundary-1,permissions:{details:true,reply:true}});
  const {byId,control,requests}=page;
  byId('report-tab').click();
  const field=control('reply-text-old');
  field.value='保留本次草稿';
  byId('report-night').click();
  assert.match(byId('report-range').textContent,/2028-02-28 20:00.*2028-02-29 08:00/);
  assert.equal(control('row-old').hidden,false);
  assert.equal(control('row-evening').hidden,true);
  page.now=boundary;
  page.fire(10000);
  await until(()=>requests.length===3 && scheduled(page,10000),page);
  assert.match(byId('report-range').textContent,/2028-02-29 20:00.*2028-03-01 08:00/);
  assert.equal(control('row-old').hidden,true);
  assert.equal(control('row-evening').hidden,false);
  assert.equal(control('row-future').hidden,true);
  byId('report-all').click();
  assert.equal(control('reply-text-old'),field);
  assert.equal(field.value,'保留本次草稿');
  byId('report-night').click();
  assert.deepEqual(requests,['/api/pair','/api/state','/api/state']);
  page.window.pagehide({persisted:false});
  assert.equal(byId('report-period').hidden,true);
  assert.equal(byId('report-range').textContent,'');
  assert.equal(field.value,'');
  page.device.id='other';
  byId('code').value='other';
  byId('connect').click();
  await until(()=>control('row-old'),page);
  byId('report-tab').click();
  assert.equal(byId('report-all')['aria-pressed'],'true');
  assert.equal(control('row-old').hidden,false);
  assert.equal(control('reply-text-old').value,'');
});

test('其他任务刷新和插队时保留正在组词的原输入框，换版、撤权和离线不沿用',async()=>{
  const tasks=[decision,report],permissions={details:true,reply:true};
  const page=await reportPage(tasks,{permissions});
  const field=()=>page.control('reply-text-attention');
  const input=field();
  input.value='正在组词';
  page.document.activeElement=input;
  const poll=async()=>{
    const next=page.requests.length+1;
    page.fire(10000);
    await until(()=>page.requests.length===next && scheduled(page,10000),page);
  };
  tasks.unshift({...report,ref:'new'});
  await poll();
  assert.ok(field()===input && input.isConnected);
  assert.deepEqual(page.byId('tasks').children.map(card=>card.dataset.testid),
    ['device-row-new','device-row-attention','device-row-report']);
  tasks.splice(0,1);
  await poll();
  assert.ok(field()===input && input.isConnected);
  tasks[0]={...decision,version:'v3',actions:[{action:'reply',id:'renewed'}]};
  await poll();
  assert.equal(input.isConnected,false);
  assert.equal(field().value,'');
  page.document.activeElement=field();
  field().value='撤权前';
  permissions.reply=false;
  await poll();
  assert.equal(field(),undefined);
  permissions.reply=true;
  await poll();
  assert.equal(field().value,'');
  page.document.activeElement=field();
  field().value='离线前';
  page.window.offline();
  assert.equal(field(),undefined);
  assert.equal(page.document.activeElement.value,'');
  assert.ok(page.requests.slice(1).every(route=>route==='/api/state'));
});

test('相同动作编号不应把旧草稿带给新版任务或新的设备基线',async()=>{
  const target={id:'device',available:true,baseline:'initial',version:'v1',actionId:'first'};
  const tasks=[{...decision}];
  const page=await reportPage(tasks,{permissions:{reply:true,route:true},target});
  const first=page.control('reply-text-attention'),route=page.control('route-text');
  first.value='旧任务意见';
  route.value='原工作区申请';
  page.document.activeElement=first;
  tasks[0].version='v3';
  target.baseline='updated';
  page.fire(10000);
  await until(()=>!first.isConnected && !route.isConnected && scheduled(page,10000),page);
  assert.equal(page.control('reply-text-attention').value,'');
  assert.equal(page.control('route-text').value,'');
});

test('只读申请组词期间刷新任务不替换输入框，目标基线变更后清除旧草稿',async()=>{
  const target={id:'device',available:true,baseline:'initial',version:'v1',actionId:'first'};
  const tasks=[report];
  const page=await reportPage(tasks,{permissions:{details:true,route:true},target});
  const field=()=>page.control('route-text');
  const input=field();
  page.document.activeElement=input;
  input.value='只读申请';
  tasks.unshift(decision);
  page.fire(10000);
  await until(()=>page.control('row-attention') && scheduled(page,10000),page);
  assert.ok(field()===input && input.isConnected);
  Object.assign(target,{baseline:'updated',version:'v2',actionId:'second'});
  page.fire(10000);
  await until(()=>field()?.actionId==='second',page);
  assert.equal(input.isConnected,false);
  assert.equal(field().value,'');
  assert.deepEqual(page.requests,['/api/pair','/api/state','/api/state','/api/state']);
});

test('签名回环页面按任务筛选待办和夜间结果，仅展示允许的结论与动作数量',async context=>{
  const page=await fixture(context);
  const {control,byId}=page;
  assert.ok(!page.text().includes(secret));
  assert.ok(!JSON.stringify(page.summaries).includes(secret));
  const text=page.text();
  assert.ok(!text.includes('隔离草稿'));
  for(const expected of ['第 1 轮 · 失败','第 2 轮 · 通过','本机已采纳','已用动作 6 / 10','待核对 1 项',
    '工作区快照 · 新增 1 · 修改 2 · 删除 0','自定义职位','第 1 项 · 测试 · 必需 · 通过'])
    assert.ok(text.includes(expected),expected);
  byId('report-tab').click();
  assert.equal(control('row-attention').hidden,true);
  assert.equal(control('row-report').hidden,false);
  assert.ok(control('detail-report').open);
  byId('attention-tab').click();
  assert.equal(control('row-attention').hidden,false);
  assert.equal(control('row-report').hidden,true);
  byId('all-tab').click();
  assert.equal(control('row-report').hidden,false);
  assert.equal(page.requests.filter(route=>route==='/api/act').length,0);
});

test('签名操作已生效但回执丢失，立即清屏；自动恢复仅重读摘要，不重发操作或找回旧输入',async context=>{
  const page=await fixture(context);
  const {control,byId}=page;
  const [device]=page.bridge.devices();
  page.dropAck=true;
  const old=control('reply-attention');
  control('reply-text-attention').value='仅本次提交';
  old.click();
  await until(()=>byId('recovery').hidden===false,page);
  assert.equal(page.actions.length,1);
  assert.equal(control('row-attention'),undefined);
  assert.equal(byId('access').textContent,'');
  assert.equal(byId('overview').textContent,'');
  assert.equal(byId('tasks').children.length,0);
  assert.ok(!page.text().includes(device.id));
  assert.equal(byId('summary').hidden,true);
  page.fire(1200);
  await until(()=>control('row-attention') && !byId('summary').hidden,page);
  assert.equal(control('reply-text-attention').value,'');
  assert.match(byId('feedback').textContent,/未确认.*未自动重发/);
  old.click();
  assert.deepEqual(page.requests,['/api/pair','/api/state','/api/act','/api/state']);
  assert.equal(page.actions.length,1);
  assert.equal(page.bridge.devices()[0].id,device.id);
});

test('临时离线保留短期凭据，仍需服务器原授权；后台恢复、逐设备续期和撤权均以服务端为准',async context=>{
  const page=await fixture(context);
  const {control,byId}=page;
  const [device]=page.bridge.devices();
  control('reply-text-attention').value='不能带到恢复后的页面';
  page.navigator.onLine=false;
  page.window.offline();
  assert.equal(byId('tasks').children.length,0);
  assert.equal(byId('recovery').hidden,false);
  page.bridge.renew(device.id,device.expiresAt);
  page.navigator.onLine=true;
  page.window.online();
  await until(()=>control('row-report'),page);
  assert.equal(control('reply-text-attention').value,'');
  assert.equal(page.summaries.at(-1).expiresAt,device.renewUntil);
  page.document.hidden=true;
  page.document.visibilitychange();
  assert.equal(control('row-report'),undefined);
  page.bridge.revoke(device.id);
  page.document.hidden=false;
  page.document.visibilitychange();
  await until(()=>byId('pair').hidden===false,page);
  assert.equal(byId('summary').hidden,true);
  assert.equal(byId('recovery').hidden,true);
  assert.ok(!page.text().includes(device.id));
  assert.equal(page.actions.length,0);
  assert.equal(page.timers.size,0);
});

test('断线读取有次数上限，清除本页凭据后不再持有自动恢复计时器',async context=>{
  const page=await fixture(context);
  page.unavailable=true;
  page.byId('refresh').click();
  for(const ms of [1200,3200,7000]) {
    await until(()=>[...page.timers.values()].some(timer=>timer.ms===ms),page);
    page.fire(ms);
  }
  await until(()=>page.byId('feedback').textContent.includes('手动重试'),page);
  assert.equal(page.requests.filter(route=>route==='/api/state').length,5);
  assert.equal(page.actions.length,0);
  assert.equal(page.byId('tasks').children.length,0);
  page.byId('forget').click();
  assert.equal(page.timers.size,0);
  page.window.online();
  assert.equal(page.requests.length,6);
  assert.ok(!page.byId('pair').hidden);
});

test('签名完成前页面进入离线状态，不得在旧签名返回后补发动作',async context=>{
  const page=await fixture(context);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  page.holdSignature=()=>{entered.resolve();return release.promise;};
  page.control('reply-text-attention').value='不应送达';
  page.control('reply-attention').click();
  await entered.promise;
  page.navigator.onLine=false;
  page.window.offline();
  page.holdSignature=null;
  release.resolve();
  page.navigator.onLine=true;
  page.window.online();
  await until(()=>page.control('row-attention'),page);
  assert.deepEqual(page.requests,['/api/pair','/api/state','/api/state']);
  assert.equal(page.actions.length,0);
});

test('摘要轮询期间用户点击一次立即送达，迟到的旧读取不能覆盖操作回执',async context=>{
  const page=await fixture(context);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  page.holdRead=()=>{entered.resolve();return release.promise;};
  page.fire(10000);
  await entered.promise;
  page.holdRead=null;
  page.control('reply-text-attention').value='本次提交';
  const button=page.control('reply-attention');
  button.click();
  button.click();
  await until(()=>page.byId('feedback').textContent.includes('已完成'),page);
  release.resolve();
  await delay(10);
  assert.equal(page.actions.length,1);
  assert.equal(page.actions[0].text,'本次提交');
  assert.match(page.byId('feedback').textContent,/已完成/);
  assert.deepEqual(page.requests,['/api/pair','/api/state','/api/state','/api/act','/api/state']);
});

const scheduled=(page,ms)=>[...page.timers.values()].some(item=>item.ms===ms);

async function firstRead({version='read-v1',failure='unavailable',then='ready'}={}) {
  const page=simulatedPage(),requests=[];
  const issued={id:'first',expiresAt:Date.now()+60000};
  page.now=issued.expiresAt-60000;
  const respond=async(path,options)=>{
    requests.push([path,options.headers['X-Device-Id']]);
    if(path==='/api/pair') return Response.json(issued,{
      headers:version?{'X-AgentDeck-Mobile-Recovery':version}:{},
    });
    assert.equal(path,'/api/state');
    if(requests.length===2) {
      if(failure==='hidden') {
        page.document.hidden=true;
        page.document.visibilitychange();
      }
      if(failure==='offline') {
        page.navigator.onLine=false;
        page.window.offline();
      }
      if(failure==='drop') throw new TypeError('模拟首次读取断线');
      return new Response(null,{status:failure==='rejected'?401:503});
    }
    if(then==='revoked') return new Response(null,{status:401});
    return Response.json({projectRef:'first-project',deviceId:then==='different'?'other':issued.id,
      mobileTrial:then!=='downgraded',expiresAt:issued.expiresAt+(then==='renewed'?900000:0),
      permissions:{details:true},tasks:[report]});
  };
  connectPage(page,browserClient,webcrypto,'https://example.invalid',respond,'local',class extends Date {
    static now(){return page.now;}
  });
  await until(()=>requests.length>=2 && (page.byId('recovery').hidden===false || page.byId('pair').hidden===false),page);
  return Object.assign(page,{requests,issued});
}

test('配对成功后首次摘要遇到断线、暂时不可用或切到后台，只用本次授权恢复读取',async t=>{
  for(const failure of ['drop','unavailable','offline','hidden']) await t.test(failure,async()=>{
    const page=await firstRead({failure,then:'renewed'});
    assert.equal(page.byId('recovery').hidden,false);
    assert.equal(page.byId('summary').hidden,true);
    assert.equal(page.byId('tasks').children.length,0);
    if(failure==='offline' || failure==='hidden') {
      assert.equal(scheduled(page,1200),false);
      page.navigator.onLine=true;
      page.document.hidden=false;
      page.document.visibilitychange();
      page.window.online();
    } else page.fire(1200);
    await until(()=>page.control('row-report') && scheduled(page,10000),page);
    assert.deepEqual(page.requests,[['/api/pair',undefined],['/api/state','first'],['/api/state','first']]);
    assert.equal(scheduled(page,960000),true);
    assert.equal(page.byId('pair').hidden,true);
  });
});

test('首次摘要恢复时仍须核对设备、增强模式、有效期和撤权，无声明的旧模式不自动重试',async()=>{
  for(const version of ['', 'unknown']) {
    const page=await firstRead({version});
    page.window.online();
    assert.equal(page.byId('pair').hidden,false);
    assert.equal(page.timers.size,0);
    assert.equal(page.requests.length,2);
  }
  const denied=await firstRead({failure:'rejected'});
  assert.equal(denied.byId('pair').hidden,false);
  assert.equal(denied.timers.size,0);
  for(const then of ['revoked','different','downgraded']) {
    const page=await firstRead({then});
    page.fire(1200);
    await until(()=>page.byId('pair').hidden===false,page);
    assert.equal(page.byId('tasks').children.length,0);
    assert.equal(page.timers.size,0);
    assert.equal(page.requests.length,3);
  }
  const expired=await firstRead({failure:'hidden'});
  expired.now=expired.issued.expiresAt;
  expired.document.hidden=false;
  expired.document.visibilitychange();
  assert.equal(expired.byId('pair').hidden,false);
  assert.equal(expired.requests.length,2);
  assert.equal(expired.timers.size,0);
});

test('同标签缓存返回只重读一次，续期仍有效，撤权后 401 立即清屏且不再自动读取',async context=>{
  const page=await fixture(context);
  const {control,byId}=page;
  const [device]=page.bridge.devices();
  const field=control('reply-text-attention');
  field.value='缓存恢复不能带回的内容';
  page.window.pagehide({persisted:true});
  page.document.visibilitychange();
  page.window.online();
  await delay(5);
  assert.equal(field.value,'');
  assert.equal(byId('summary').hidden,true);
  assert.equal(byId('recovery').hidden,false);
  assert.equal(byId('tasks').children.length,0);
  assert.deepEqual(page.requests,['/api/pair','/api/state']);
  page.bridge.renew(device.id,device.expiresAt);
  page.window.pageshow({persisted:true});
  page.document.visibilitychange();
  page.window.online();
  await until(()=>control('row-attention') && scheduled(page,10000),page);
  assert.equal(control('reply-text-attention').value,'');
  assert.deepEqual(page.requests,['/api/pair','/api/state','/api/state']);
  assert.equal(page.summaries.at(-1).expiresAt,device.renewUntil);
  page.fire(10000);
  await until(()=>page.summaries.length===3 && scheduled(page,10000),page);
  page.bridge.revoke(device.id);
  page.fire(10000);
  await until(()=>byId('pair').hidden===false,page);
  assert.equal(page.requests.filter(path=>path==='/api/state').length,4);
  assert.equal(byId('summary').hidden,true);
  assert.equal(byId('recovery').hidden,true);
  assert.equal(page.timers.size,0);
  assert.equal(page.actions.length,0);
});

test('真正离开页面丢弃本页授权，缓存返回时若仍在后台则必须等到前台再复核',async context=>{
  const page=await fixture(context);
  page.document.hidden=true;
  page.document.visibilitychange();
  page.window.pagehide({persisted:true});
  page.window.pageshow({persisted:true});
  page.window.online();
  await delay(5);
  assert.equal(page.requests.length,2);
  assert.equal(page.control('row-report'),undefined);
  page.document.hidden=false;
  page.document.visibilitychange();
  await until(()=>page.control('row-report'),page);
  assert.equal(page.requests.length,3);
  page.window.pagehide({persisted:false});
  page.window.pageshow({persisted:true});
  page.document.visibilitychange();
  page.window.online();
  page.byId('reconnect').click();
  await delay(5);
  assert.equal(page.requests.length,3);
  assert.equal(page.byId('pair').hidden,false);
  assert.equal(page.control('row-report'),undefined);
  assert.equal(page.timers.size,0);
});

test('单次签名、等待响应及解析正文均受同一截止时间约束，迟到答复不复原旧内容',async context=>{
  for(const stage of ['sign','fetch','body']) await context.test(stage,async t=>{
    const page=await fixture(t);
    const started=Promise.withResolvers(),release=Promise.withResolvers();
    let observed;
    const hold=()=>{started.resolve();return release.promise;};
    if(stage==='sign') page.holdSignature=hold;
    else page.intercept=async(route,request,response)=>{
      assert.equal(route,'/api/state');
      observed=request.signal;
      if(stage==='fetch') {
        await hold();
        return response;
      }
      return {ok:true,json:async()=>{await hold();return {deviceId:'obsolete'};}};
    };
    page.control('reply-text-attention').value='丢弃的草稿';
    page.byId('refresh').click();
    await started.promise;
    page.fire(12000);
    await until(()=>page.byId('recovery').hidden===false,page);
    if(observed) assert.equal(observed.aborted,true);
    assert.equal(page.byId('summary').hidden,true);
    assert.equal(page.byId('tasks').children.length,0);
    assert.equal(page.byId('access').textContent,'');
    page.holdSignature=null;
    page.intercept=null;
    page.fire(1200);
    await until(()=>page.control('row-report'),page);
    release.resolve();
    await delay(10);
    assert.equal(page.control('reply-text-attention').value,'');
    assert.equal(page.requests.filter(path=>path==='/api/state').length,stage==='sign'?2:3);
    assert.equal(page.actions.length,0);
    assert.equal(scheduled(page,10000),true);
  });
});

test('限流、冲突、服务异常及空响应均清屏，至多自动重读三次，事件风暴不能扩大预算',async context=>{
  for(const status of [429,409,503,200]) await context.test(String(status),async t=>{
    const page=await fixture(t);
    const delays=status===429?[10000,20000,30000]:[1200,3200,7000];
    page.intercept=()=>Response.json({},{status});
    page.byId('refresh').click();
    for(const ms of delays) {
      await until(()=>page.byId('recovery').hidden===false && scheduled(page,ms),page);
      assert.equal(page.byId('summary').hidden,true);
      assert.equal(page.control('row-attention'),undefined);
      page.fire(ms);
    }
    await until(()=>page.byId('feedback').textContent.includes('手动重试'),page);
    for(let i=0;i<5;i++) {
      page.window.online();
      page.document.visibilitychange();
      page.window.pagehide({persisted:true});
      page.window.pageshow({persisted:true});
    }
    await delay(10);
    assert.equal(page.requests.filter(path=>path==='/api/state').length,5);
    assert.equal(page.actions.length,0);
    assert.equal(page.byId('tasks').children.length,0);
    page.intercept=null;
    page.byId('reconnect').click();
    await until(()=>page.control('row-attention'),page);
    assert.equal(page.requests.filter(path=>path==='/api/state').length,6);
    assert.equal(scheduled(page,10000),true);
  });
});

test('审批和处理意见在回执丢失、切换页面或服务异常后仅允许恢复读取',async context=>{
  for(const action of ['approve','decision']) await context.test(action,async t=>{
    const approval=action==='approve';
    const item={...decision,ref:'controlled',actions:[{id:'limited-'+action,action,...(approval?{item:1}:{})}]};
    const page=await fixture(t,{permissions:{[action]:true},tasks:[item]});
    const pressed=Promise.withResolvers(),release=Promise.withResolvers();
    page.intercept=async(route,request,response)=>{
      if(route!=='/api/act') return response;
      pressed.resolve();
      await release.promise;
      return new Response('',{status:503});
    };
    const field=page.control(approval?'approve-note-controlled-1':'decision-text-controlled');
    const button=page.control(approval?'approve-controlled-1':'decision-controlled');
    field.value='用户本次确认';
    button.click();
    button.click();
    await pressed.promise;
    if(approval) {
      page.window.pagehide({persisted:true});
      page.window.pageshow({persisted:true});
    } else {
      release.resolve();
      await until(()=>page.byId('recovery').hidden===false,page);
      page.fire(1200);
    }
    await until(()=>page.byId('feedback').textContent.includes('未自动重发'),page);
    release.resolve();
    button.click();
    await delay(10);
    assert.equal(field.value,'');
    assert.equal(page.actions.length,1);
    assert.equal(page.actions[0].action,action);
    assert.deepEqual(page.requests,['/api/pair','/api/state','/api/act','/api/state']);
    assert.ok(page.control('row-report'));
  });
});
