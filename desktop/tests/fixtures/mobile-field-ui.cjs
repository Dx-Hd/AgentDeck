'use strict';

const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {withBrowser}=require('./device-ui.cjs');
const {openLoopback,validateReceipt}=require('../../scripts/verify-mobile-field-session.cjs');

module.exports=async function mobileFieldUI({win,wait}) {
  // Real Electron network, clock and browser code. The device label is
  // synthetic, and openLoopback refuses to use a Tailscale listener.
  const field=await openLoopback(['Android']);
  const [peer]=field.peers;
  const control=op=>field.control(peer.family,op,peer.revision);
  const displayed=async(browser,ref)=>browser.visible('device-row-'+ref);
  try {
    assert.ok(field.simulation);
    await withBrowser({address:peer.url,win,wait,androidLoopback:true,interruptFirstRead:true},async browser=>{
      const {input,press,visible,content,inspect}=browser;
      await input('device-input',peer.code);
      await press('device-connect');
      await wait('首次摘要在隔离回环中断，配对仍有效',async()=>peer.observed.paired && await visible('device-reconnect'));
      assert.ok(!await visible('device-tasks') && !await visible('device-input'));
      await wait('接收实际项目变更',async()=>peer.observed.summary && await displayed(browser,peer.workRef));
      assert.deepEqual(browser.firstRequests,['/api/pair','/api/state','/api/state']);
      assert.equal(field.status(peer).devices.length,1);
      console.log('PASS 模拟手机首次摘要中断，实窗配对一次、读取两次、无操作，恢复原授权。');
      await press('device-report-tab');
      assert.ok((await content()).includes('第 1 / 2 轮'));
      assert.ok(!await displayed(browser,peer.workRef));
      await press('device-all-tab');
      if(!await inspect(ref=>document.querySelector('[data-testid="device-detail-'+ref+'"]')?.open,peer.workRef))
        await inspect(ref=>document.querySelector('[data-testid="device-detail-'+ref+'"] summary').click(),peer.workRef);
      assert.match(await content(),/工作区快照 · 新增 1 · 修改 1/);
      const suffix=peer.workRef+'-1';
      await input('device-approve-note-'+suffix,peer.approvalText);
      await press('device-approve-'+suffix);
      const ready=async()=>await inspect(()=>!document.getElementById('refresh').disabled);
      await wait('审批生效',async()=>peer.observed.approval && await ready());
      await press('device-attention-tab');
      assert.ok(await displayed(browser,peer.decisionRef));
      await input('device-decision-text-'+peer.decisionRef,peer.decisionText);
      await press('device-decision-'+peer.decisionRef);
      await wait('意见落库',async()=>peer.observed.decision && await ready());
      await press('device-all-tab');
      const before=await inspect(()=>document.getElementById('access').textContent);
      await control('renew');
      await press('device-refresh');
      await wait('页面显示续期',async()=>peer.observed.renewalRead && await ready() &&
        await inspect(()=>document.getElementById('access').textContent)!==before);
      await control('timeout');
      await press('device-refresh');
      await wait('读取进入等待',()=>peer.observed.readHeld);
      const deadline=performance.now()+16500;
      while(!await visible('device-reconnect')) {
        if(performance.now()>deadline) assert.fail('12 秒读取截止后仍未清屏');
        await delay(35);
      }
      assert.ok(!await visible('device-tasks') && !(await content()).includes(peer.workRef));
      await wait('原授权只读恢复',async()=>peer.observed.recovered && await displayed(browser,peer.workRef));
      const elapsed=peer.events.find(item=>item.event==='timeout')?.elapsedMs;
      assert.ok(elapsed>=10000 && elapsed<17000,'读取必须由客户端按期取消');
      assert.equal(peer.duplicates || 0,0);
      await control('revoke');
      await press('device-refresh');
      await wait('已撤销的签名请求被拒绝',async()=>peer.observed.denied && await visible('device-input'));
      assert.ok(!await visible('device-tasks') && !(await content()).includes(peer.workRef));
      console.log('PASS 移动窗口回环，模拟 Android 标识，真实读取等待 '+elapsed+' ms 后清屏、恢复，撤权后 401。');
    });
    const result=await field.close();
    const check=validateReceipt(result);
    assert.equal(check.transport,'loopback');
    assert.equal(check.physical,'unverified');
    assert.equal(check.protocol,'passed');
    assert.deepEqual(result.body.devices[0].applied,{approve:1,decision:1,renew:1});
  } finally {await field.close();}
};
