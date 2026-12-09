'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {queryOverview}=require('../core/automation-recovery.cjs');
const ui=import('../ui/recovery-view.mjs');

test('only a queued run with a project wait reason shows the dispatched waiting label',async()=>{
  const {automationStateLabel}=await ui;
  assert.equal(automationStateLabel({state:'queued',waitingForProject:true}),'已派出，等待同项目执行结束');
  assert.equal(automationStateLabel({state:'queued'}),'等待执行');
  assert.equal(automationStateLabel({state:'dispatching'}),'正在派活');
  assert.equal(automationStateLabel({state:'interrupted',waitingForProject:true}),'已中断');
});

test('overview matches server category counts, skipped and cancelled, project case and local day boundaries',async()=>{
  const {filterOverview}=await ui;
  const local=(day,hour=0)=>new Date(2026,4,day,hour).getTime();
  const now=local(13,15),project='D:\\Work\\Book';
  const row=(id,day,category,state,folder=project)=>({key:id,project:folder,at:local(day),category,state});
  const entries=[row('network',13,'attention','failed'),row('pause',13,'skipped','cancelled','d:/work/book/'),
    row('busy',12,'skipped','skipped'),row('done',7,'recovered','completed'),row('other',13,'delivered','completed','D:\\Other')];
  const report={entries,since:local(7),generatedAt:now,counts:{skipped:2,attention:1,recovered:1,delivered:1,running:0}};
  for(const range of ['today','week']) for(const filter of ['all','skipped','attention','recovered']) {
    const localView=filterOverview(entries,{range,project,category:filter==='all'?'':filter,now});
    const server=queryOverview(report,{range,project,category:filter,limit:60});
    assert.deepEqual(localView.visible.map(item=>item.key),server.entries.map(item=>item.key));
    const {all,...counts}=localView.counts;
    assert.deepEqual(counts,server.counts);
    assert.equal(all,Object.values(server.counts).reduce((sum,count)=>sum+count,0));
    assert.equal(counts.skipped,range==='today'?1:2);
  }
  const today=filterOverview([...entries,row('old',6,'delivered','completed','D:\\Outdated')],{range:'today',now});
  assert.ok(!today.projects.includes('D:\\Outdated'));
  assert.equal(today.projects.length,2);
});

test('rolling 24 hours uses the same cross-midnight bounds for rows, counts and project options before paging',async()=>{
  const {filterOverview}=await ui;
  const now=Date.parse('2026-12-03T01:15:00-08:00');
  const cutoff=Date.parse('2026-12-02T01:15:00-08:00');
  const first='D:\\Work\\First',second='D:\\Work\\Second';
  const row=(key,at,project,category='attention')=>({key,at,project,category});
  const entries=[row('future',now+1,'Future'),row('now',now,first),row('before-midnight',Date.parse('2026-12-02T23:50:00-08:00'),first),
    row('other',cutoff+3,second),row('delivered',cutoff+2,first,'delivered'),row('inside',cutoff+1,'d:/work/first/'),
    row('edge',cutoff,first),row('outside',cutoff-1,'Outside')];
  const report={entries,generatedAt:now,counts:{attention:6,delivered:1}};
  const all=filterOverview(entries,{range:'day',now});
  assert.deepEqual(all.visible.map(item=>item.key),['now','before-midnight','other','delivered','inside','edge']);
  assert.deepEqual(all.projects,[first,second]);
  const query={range:'day',project:first,category:'attention'};
  const local=filterOverview(entries,{...query,now});
  const firstPage=queryOverview(report,{...query,limit:2});
  const secondPage=queryOverview(report,{...query,limit:2,offset:2});
  assert.equal(firstPage.since,cutoff);
  assert.deepEqual(firstPage.entries.map(item=>item.key),['now','before-midnight']);
  assert.deepEqual(secondPage.entries.map(item=>item.key),['inside','edge']);
  assert.deepEqual([...firstPage.entries,...secondPage.entries],local.visible);
  assert.equal(firstPage.total,4);
  assert.equal(secondPage.total,firstPage.total);
  const {all:total,...counts}=local.counts;
  assert.equal(total,5);
  assert.deepEqual(firstPage.counts,counts);
  assert.deepEqual(secondPage.counts,counts);
  assert.deepEqual(firstPage.projects,local.projects);
  assert.deepEqual(queryOverview(report,{...query,project:second}).entries.map(item=>item.key),['other']);
  assert.equal(queryOverview({...report,generatedAt:now+1},query).entries.some(item=>item.key==='edge'),false);
});

test('automation tab and overview filters share preferences without overwriting each other',async t=>{
  const {readAutomationArea,writeAutomationArea,readOverviewFilters,writeOverviewFilters}=await ui;
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  const values=new Map();
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{
    getItem:key=>values.get(key) ?? null,setItem:(key,value)=>values.set(key,value),
  }});
  t.after(()=>{
    if(descriptor) Object.defineProperty(globalThis,'localStorage',descriptor);
    else delete globalThis.localStorage;
  });
  const defaults={range:'today',project:'',category:'all'};
  assert.deepEqual(readOverviewFilters(),defaults);
  assert.equal(readAutomationArea(),'rules');
  const filters={range:'day',project:'D:\\Work',category:'attention'};
  writeOverviewFilters({...filters,offset:120,limit:60});
  assert.deepEqual(readOverviewFilters(),filters);
  assert.deepEqual(JSON.parse(values.values().next().value),filters);
  assert.equal(readAutomationArea(),'rules');
  writeAutomationArea('overview');
  assert.deepEqual(readOverviewFilters(true),{range:'week',project:'',category:'attention'});
  assert.deepEqual(readOverviewFilters(),filters);
  writeOverviewFilters({...filters,range:'week'});
  assert.equal(readAutomationArea(),'overview');
  writeAutomationArea('rules');
  assert.deepEqual(readOverviewFilters(),{...filters,range:'week'});
  const key=values.keys().next().value;
  values.set(key,JSON.stringify({...filters,area:['overview']}));
  assert.equal(readAutomationArea(),'rules');
  assert.deepEqual(readOverviewFilters(),filters);
  for(const corrupt of ['{','null','[]']) {
    values.set(key,corrupt);
    assert.equal(readAutomationArea(),'rules');
    assert.deepEqual(readOverviewFilters(),defaults);
  }
});
