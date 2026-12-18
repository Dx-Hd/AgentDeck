'use strict';

const assert=require('node:assert/strict');
const path=require('node:path');
const decode=require('jsqr');

// A real loopback bridge and a synthetic display address. Neither the test
// process nor the renderer connects to that address.
module.exports=function deviceAddressUI(desktop) {
  const network=require(path.join(desktop,'core/device-network.cjs'));
  const bridge=require(path.join(desktop,'core/device-bridge.cjs'));
  const {DeviceHub}=require(path.join(desktop,'core/device-hub.cjs'));
  const peers=[{id:'fixture-first',name:'测试手机',os:'iOS'},{id:'fixture-second',name:'测试手机',os:'android'}];
  const address='http://100.95.12.7:54029/';
  const {DeviceBridge}=bridge,fetchPeers=network.listDevicePeers;
  const submitted=[];
  let search,loopback;
  network.listDevicePeers=async()=>{
    assert.ok(search,'只允许明示的测试设备查询');
    return search.promise;
  };
  return async({win,dom,button,wait,project})=>{
    const get=id=>dom(name=>document.querySelector('[data-testid="'+name+'"]')?.tagName,id);
    const checked=()=>dom(()=>Array.from(document.querySelectorAll('.device-permissions input:checked')).length);
    const choose=async id=>{
      await dom(value=>{
        const select=document.querySelector('[data-testid="device-peer"]');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,value);
        select.dispatchEvent(new Event('change',{bubbles:true}));
      },id);
      await wait('核对目标切换',()=>dom(value=>document.querySelector('[data-testid="device-peer"]').value===value,id));
    };
    const status=DeviceHub.prototype.status;
    bridge.DeviceBridge=class extends DeviceBridge {
      constructor(options) {
        super({...options,network:undefined});
        submitted.push(options.network);
      }
      async open() {
        const result=await super.open();
        assert.equal(new URL(result.url).hostname,'127.0.0.1');
        loopback=result.url;
        return {...result,url:address,network:submitted.at(-1)};
      }
    };
    try {
      assert.equal(await get('device-qr'),undefined);
      search=Promise.withResolvers();
      await button('device-find');
      await wait('查找时不能提前启用浏览器',()=>dom(()=>document.querySelector('[data-testid="device-enable"]')?.disabled));
      assert.deepEqual(submitted,[]);
      search.resolve(peers);
      await wait('两台同名测试设备',()=>dom(()=>document.querySelector('[data-testid="device-peer"]')?.options.length===3));
      const iphoneSharing=await dom(async()=> (await window.agentDeck.snapshot()).features.iphoneSharing);
      assert.equal(await get('device-permission-details'),undefined);
      await choose(peers[0].id);
      if(iphoneSharing) {
        await wait('选中 iOS 后单独选择详情',()=>get('device-iphone-scope'));
        assert.equal(await get('device-permission-details'),'INPUT');
      } else assert.equal(await get('device-permission-details'),undefined);
      await button('device-permission-approve');
      await wait('首台勾选授权',async()=>await checked()===1);
      await choose(peers[1].id);
      assert.equal(await checked(),0);
      assert.equal(await get('device-permission-details'),undefined);
      await button('device-permission-route');
      await wait('第二台单独选择',async()=>await checked()===1);
      await choose('');
      assert.equal(await checked(),0);
      await choose(peers[0].id);
      await button('device-enable');
      await wait('访问二维码可见',()=>get('device-qr'));
      assert.deepEqual(submitted,[{peerId:peers[0].id}]);
      const state=await dom(root=>window.agentDeck.deviceStatus({project:root}),project);
      assert.equal(state.url,address);
      assert.equal(state.iphoneOnly,undefined);
      assert.ok(!Object.values(state.permissions).some(Boolean));
      const rect=await dom(async()=>{
        const qr=document.querySelector('[data-testid="device-qr"]');
        qr.scrollIntoView({behavior:'instant',block:'center'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        const {left,top,right,bottom}=qr.getBoundingClientRect();
        if(left<0 || top<0 || right>innerWidth || bottom>innerHeight ||
            !qr.contains(document.elementFromPoint((left+right)/2,(top+bottom)/2))) return null;
        return {x:Math.floor(left),y:Math.floor(top),width:Math.ceil(right)-Math.floor(left),height:Math.ceil(bottom)-Math.floor(top)};
      });
      assert.ok(rect && rect.width>=128 && rect.height>=128);
      // requestAnimationFrame observes the renderer, not the compositor.
      // Require two identical presented frames, then decode exactly once.
      // At fractional display scale, DIP dimensions can round independently.
      // Read the pixel dimensions of the same native image representation.
      let previous,frames=0;
      const {bitmap,w,h}=await wait('二维码区域画面已稳定',async()=>{
        await dom(()=>new Promise(resolve=>requestAnimationFrame(()=>resolve(true))));
        const shot=await win.webContents.capturePage(rect);
        const png=shot.toPNG(),bitmap=shot.toBitmap();
        const w=png.readUInt32BE(16),h=png.readUInt32BE(20);
        assert.equal(bitmap.length,w*h*4);
        frames++;
        const same=previous?.w===w && previous.h===h && previous.bitmap.equals(bitmap);
        previous={bitmap,w,h};
        return same && previous;
      });
      console.log('[设备二维码] '+JSON.stringify({frames,rect,w,h}));
      const decoded=decode(new Uint8ClampedArray(bitmap),w,h);
      assert.equal(decoded?.data,address,'指定屏幕实际像素仅可识别出访问地址');
      assert.ok(!win.isFocused());
      const first=await dom(()=>document.querySelector('[data-testid="device-code"]').textContent);
      await button('device-pair');
      await wait('重新签发配对码',()=>dom(before=>document.querySelector('[data-testid="device-code"]')?.textContent!==before,first));
      assert.equal(await get('device-qr'),'svg');
      DeviceHub.prototype.status=()=>{throw new Error('模拟设备状态中断');};
      await button('device-status-refresh');
      await wait('读取失败立即隐藏地址和配对码',()=>get('device-error'));
      for(const id of ['device-qr','device-code','device-url']) assert.equal(await get(id),undefined);
      DeviceHub.prototype.status=status;
      await button('device-status-refresh');
      await wait('仅恢复地址',()=>get('device-url'));
      for(const id of ['device-qr','device-code']) assert.equal(await get(id),undefined);
      await button('device-stop');
      await wait('停用后返回授权面板',()=>get('device-enable'));
      assert.equal(await get('device-qr'),undefined);
      console.log('PASS 同名手机切换清空额外授权，指定屏幕实际二维码仅含地址，断开不重显配对码。');
      if(iphoneSharing) {
        await button('device-find');
        await wait('显示两台测试手机',()=>dom(()=>document.querySelector('[data-testid="device-peer"]')?.options.length===3));
        await choose(peers[0].id);
        await button('device-permission-details');
        await wait('仅选择任务详情',async()=>await checked()===1);
        await button('device-enable');
        await wait('仅单台 Safari 增强授权',()=>get('device-iphone-active'));
        const status=()=>dom(root=>window.agentDeck.deviceStatus({project:root}),project);
        const scoped=await status();
        assert.equal(scoped.iphoneOnly,true);
        assert.equal(scoped.mobileTrial,undefined);
        assert.equal(scoped.channels,undefined);
        assert.deepEqual(Object.keys(scoped.permissions).filter(key=>scoped.permissions[key]),['details']);
        const code=await dom(()=>document.querySelector('[data-testid="device-code"]').textContent);
        const {withBrowser}=require('./device-ui.cjs');
        await withBrowser({address:loopback,win,wait,iphoneLoopback:true},async browser=>{
          await browser.input('device-input',code);
          await browser.press('device-connect');
          await wait('按所选设备读取项目摘要',()=>browser.visible('device-tasks'));
          const data=await browser.summary();
          assert.equal(data.permissions.details,true);
          assert.equal(data.mobileTrial,true);
          const ref=data.tasks[0].ref;
          await browser.viewport(390,844);
          await button('device-status-refresh');
          const [device]=(await status()).devices;
          assert.equal(device.family,'iPhone');
          await wait('配对后不显示额外配对入口',()=>dom(()=>document.querySelector('[data-testid="device-pair"]')?.disabled));
          assert.equal(await get('device-qr'),undefined);
          await button('device-renew-'+device.id);
          assert.equal((await status()).devices[0].expiresAt,device.expiresAt);
          await button('device-renew-confirm-'+device.id);
          await wait('此设备续期一次',async()=>(await status()).devices[0]?.expiresAt===device.renewUntil);
          assert.equal((await browser.summary()).expiresAt,device.renewUntil);
          await browser.interruption(ref);
          assert.equal((await browser.summary()).deviceId,device.id);
          await button('device-revoke-'+device.id);
          await wait('撤权落库',async()=>!(await status()).devices.length);
          await browser.cleared(ref);
          assert.ok(!browser.resources.has('/api/act'));
        });
        await button('device-stop');
        await wait('解除单机授权',()=>get('device-enable'));
        assert.deepEqual(submitted,[{peerId:peers[0].id},{peerId:peers[0].id}]);
        console.log('PASS 标准候选只对选定 iOS 提供额外勾选，模拟 iPhone 回环签名、续期一次、断线重读和撤权清屏。');
      }
    } finally {
      search?.resolve([]);
      DeviceHub.prototype.status=status;
      bridge.DeviceBridge=DeviceBridge;
      network.listDevicePeers=fetchPeers;
    }
  };
};
