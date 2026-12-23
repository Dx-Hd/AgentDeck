'use strict';

const childProcess=require('node:child_process');
const filesystem=require('node:fs/promises');
const {BlockList,isIPv4}=require('node:net');
const path=require('node:path');

const executable='C:\\Program Files\\Tailscale\\tailscale.exe';
const unavailable='请检查已安装的 Tailscale 客户端和本机连接。';
const invalidPeer='请选择当前在线的 Tailscale 对端设备。';
const stableId=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const tailscaleIPv4=new BlockList();
tailscaleIPv4.addSubnet('100.64.0.0',10);

function nodeIdentity(node) {
  if(!stableId(node?.ID) || node.Online!==true || node.InNetworkMap!==true || node.Expired ||
      typeof node.PublicKey!=='string' || !/^nodekey:[0-9a-f]{64}$/.test(node.PublicKey) ||
      node.KeyExpiry && !(Date.parse(node.KeyExpiry)>Date.now()) || !Array.isArray(node.TailscaleIPs)) return null;
  const addresses=node.TailscaleIPs.filter(isIPv4);
  if(addresses.length!==1 || !tailscaleIPv4.check(addresses[0])) return null;
  return {id:node.ID,key:node.PublicKey,address:addresses[0]};
}

function label(value,fallback) {
  return typeof value==='string' && value.trim() && value.length<=128 &&
    !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value)?value.trim():fallback;
}

async function status() {
  try {
    if(await filesystem.realpath(executable)!==executable) throw new Error();
    const stdout=await new Promise((resolve,reject)=>{
      childProcess.execFile(executable,['status','--json'],{
        windowsHide:true,timeout:3500,maxBuffer:4*1024*1024,env:{SystemRoot:process.env.SystemRoot},
      },(error,output)=>error?reject(error):resolve(output));
    });
    const {BackendState,Self,Peer}=JSON.parse(stdout);
    const local=nodeIdentity(Self);
    if(BackendState!=='Running' || !local || !Peer || typeof Peer!=='object' || Array.isArray(Peer)) throw new Error();
    const peers=new Map(),addresses=new Set([local.address]);
    for(const [key,node] of Object.entries(Peer)) {
      const peer=nodeIdentity(node);
      if(!peer) continue;
      if(key!==peer.key || key===local.key || local.id===peer.id || peers.has(peer.id) || addresses.has(peer.address))
        throw new Error();
      addresses.add(peer.address);
      peers.set(peer.id,{...peer,name:label(node.HostName,peer.id),os:label(node.OS,'未知')});
    }
    return {local,peers};
  } catch {
    throw new Error(unavailable);
  }
}

async function listDevicePeers() {
  const {peers}=await status();
  return Array.from(peers.values(),({id,name,os})=>({id,name,os}));
}

const matches=(previous,current)=>previous.id===current?.id && previous.key===current.key && previous.address===current.address;

async function deviceNetwork(network,{windowsOnly=false,iosOnly=false}={}) {
  if(!network || typeof network!=='object' || Array.isArray(network) || Object.keys(network).length!==1 ||
      !Object.hasOwn(network,'peerId') || !stableId(network.peerId)) throw new Error(invalidPeer);
  const {peerId}=network;
  const {local,peers}=await status();
  const peer=peers.get(peerId);
  if(!peer) throw new Error(invalidPeer);
  // Desktop transfer has a narrower target set than browser sharing. This
  // option is selected by the service, never by the renderer's network object.
  const supported=selected=>(!windowsOnly || selected.os.toLowerCase()==='windows') &&
    (!iosOnly || selected.os.toLowerCase()==='ios');
  if(iosOnly && !supported(peer)) throw Object.assign(new Error('请重新选择在线的 iOS 设备并用 iPhone Safari 配对。'),
    {code:'IOS_PEER_REQUIRED'});
  if(!supported(peer)) throw Object.assign(new Error('电脑直传仅支持在线的 Windows 电脑，请重新查找设备。'),
    {code:'WINDOWS_PEER_REQUIRED'});
  let checking,queued;
  async function check() {
    const current=await status();
    const selected=current.peers.get(peerId);
    return matches(local,current.local) && matches(peer,selected) && supported(selected);
  }
  function verify() {
    if(!checking) {
      checking=check().catch(()=>false).finally(()=>{checking=null;});
      return checking;
    }
    if(!queued) queued=checking.then(valid=>{
      queued=null;
      return valid && verify();
    });
    return queued;
  }
  return {peerId,localAddress:local.address,remoteAddress:peer.address,verify};
}

let builtClient=null;
const dynamicImport=new Function('u','return import(u)');

async function networkClient() {
  const candidates=[
    path.join(__dirname,'device-network-client.js'),
    path.join(__dirname,'core','device-network-client.js'),
    path.join(__dirname,'..','device-network-client.js'),
  ];
  for(const candidate of candidates) {
    try { return await filesystem.readFile(candidate,'utf8'); }
    catch(error) { if(error.code!=='ENOENT') throw error; }
  }
  const builder=path.join(__dirname,'..','scripts','build-device-network.mjs');
  const hasBuilder=await filesystem.access(builder).then(()=>true,()=>false);
  if(hasBuilder) {
    if(!builtClient) {
      builtClient=dynamicImport(require('node:url').pathToFileURL(builder).href)
        .then(mod=>mod.buildDeviceClient())
        .catch(error=>{builtClient=null;throw error;});
    }
    return builtClient;
  }
  throw new Error('缺少设备网络客户端脚本，请先运行 npm run build:main。');
}

module.exports={listDevicePeers,deviceNetwork,networkClient};
