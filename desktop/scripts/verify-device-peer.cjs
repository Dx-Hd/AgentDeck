'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {listDevicePeers}=require('../core/device-network.cjs');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {DeviceHub}=require('../core/device-hub.cjs');

async function verify(name) {
  const peers=(await listDevicePeers()).filter(peer=>peer.name===name);
  assert.equal(peers.length,1,'请明确指定一台名称唯一的在线测试设备。');
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-device-'));
  const project=path.join(folder,'demo');
  const store=new Store(path.join(folder,'test.sqlite'));
  const engine=new Engine(store,{runStep:async call=>{
    call.beforePrompt?.(call.role);
    return {text:'模拟只读答复'};
  }});
  const hub=new DeviceHub(engine);
  try {
    await fs.mkdir(project);
    await engine.setProject(project);
    engine.tools=[{id:'codex',available:true,access:['read'],path:'simulation'}];
    const ref=await engine.send({text:'@开发工程师 只读核对示例任务，禁止二次委派。',
      acceptance:{version:1,items:[{id:'progress',text:'核对远端显示 1 个步骤与 1 个待验证人工项',kind:'manual',required:true}]}});
    const {run}=engine.resolve(ref);
    const deadline=Date.now()+12000;
    while(engine.active.has(run.id) || ['running','queued'].includes(run.state)) {
      assert.ok(Date.now()<deadline);
      await delay(50);
    }
    assert.equal(run.deliveryChecks.at(-1).state,'unverified');
    const session=await hub.control({operation:'enable',project,network:{peerId:peers[0].id},permissions:{approve:true}});
    assert.equal(session.network.peerId,peers[0].id);
    console.log('PASS 正式通道已绑定指定设备',session.url,session.code);
    console.log('请核对脱敏进度为 1 步、1 项待验证，并以 progress-1 为测试依据。');
    let deviceId;
    while(Date.now()<session.expiresAt && (deviceId || Date.now()<session.codeExpiresAt)) {
      const status=hub.status({project});
      if(!status.enabled) throw new Error('会话已中断。');
      if(!deviceId && status.devices.length) {
        assert.equal(status.devices.length,1);
        deviceId=status.devices[0].id;
        console.log('PASS 真实浏览器已配对');
      }
      if(deviceId && run.deliveryChecks.at(-1).state==='passed') {
        assert.equal(run.deliveryChecks.at(-1).items[0].manualNote,'设备 '+deviceId+' 确认 · progress-1');
        if(status.activity.some(row=>row.state==='pending')) {await delay(100);continue;}
        assert.equal(status.activity.filter(row=>row.action==='approve' && row.state==='applied').length,1);
        console.log('PASS 人工项已核对，正式服务已记录一次审批');
        await delay(2500);
        const revoked=await hub.control({operation:'revoke',project,sessionId:session.sessionId,deviceId});
        assert.equal(revoked.devices.length,0);
        console.log('PASS 撤权完成，请在对端核对清屏');
        await delay(20000);
        return;
      }
      await delay(300);
    }
    throw new Error('未收到对端完整回执。');
  } finally {
    await hub.close();
    await engine.stop();
    store.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4});
  }
}

verify(process.argv[2]).catch(error=>{console.error(error);process.exitCode=1;});
