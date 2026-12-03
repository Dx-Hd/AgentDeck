'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {queryOverview}=require('../core/automation-recovery.cjs');
const ui=import('../ui/recovery-view.mjs');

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
