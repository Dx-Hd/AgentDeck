'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {openField,validateReceipt}=require('./verify-mobile-field-session.cjs');
const {openPanel}=require('./verify-mobile-field-panel.cjs');
const {requireFact}=require('./verify-mobile-field-fixture.cjs');

const help=[
  'AgentDeck 手机验收 · 默认不监听、不查询网络设备',
  '  node desktop/scripts/verify-mobile-field.cjs --self-test',
  '  node desktop/scripts/verify-mobile-field.cjs --field --iphone "<在线节点名称或 ID>" [--android "<在线节点名称或 ID>"]',
  '  node desktop/scripts/verify-mobile-field.cjs --field --android "<在线节点名称或 ID>"',
  '  node desktop/scripts/verify-mobile-field.cjs --check "<记录文件>"  读回历史或演练记录',
  '  node desktop/scripts/verify-mobile-field.cjs --check-iphone "<记录文件>"  核对本版标准单机协议，屏幕另验',
  '仅在取得设备操作授权后使用 --field。配对、续期、模拟超时和撤权均在本机控制页操作。',
].join('\n');

function parse(args) {
  if(!args.length || args.length===1 && args[0]==='--help') return {mode:'help'};
  if(args.length===1 && args[0]==='--self-test') return {mode:'test'};
  if(args.length===2 && args[0]==='--check' && args[1]) return {mode:'check',file:args[1]};
  if(args.length===2 && args[0]==='--check-iphone' && args[1]) return {mode:'check-iphone',file:args[1]};
  requireFact(args[0]==='--field' && [3,5].includes(args.length),help);
  const targets=[];
  for(let i=1;i<args.length;i+=2) {
    const family=args[i]==='--iphone'?'iPhone':args[i]==='--android'?'Android':null;
    const name=args[i+1];
    requireFact(family && !targets.some(item=>item.family===family) && name?.trim() && name.length<=128 &&
      !name.startsWith('--') && !/[\x00-\x1f\x7f]/.test(name),help);
    targets.push({family,name});
  }
  return {mode:'field',targets};
}

async function readReceipt(file,options) {
  requireFact(typeof file==='string' && !/^[\\/]{2}/.test(path.resolve(file)),'请选择本机演练生成的 JSON 文件。');
  const stat=await fs.lstat(file);
  requireFact(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1 && stat.size<=65536 &&
    path.extname(file)==='.json','请选择本机演练生成的 JSON 文件。');
  return validateReceipt(JSON.parse(await fs.readFile(file,'utf8')),options);
}

async function saveReceipt(receipt) {
  const result=validateReceipt(receipt);
  requireFact(result.transport==='tailscale' && /^[a-f0-9-]{36}$/.test(result.id));
  let dir=await fs.realpath(path.join(__dirname,'../..'));
  for(const name of ['.agentdeck-overview-test','progress8','mobile-field']) {
    dir=path.join(dir,name);
    try {await fs.mkdir(dir);}
    catch(error) {if(error.code!=='EEXIST') throw error;}
    const info=await fs.lstat(dir);
    requireFact(info.isDirectory() && !info.isSymbolicLink() && await fs.realpath(dir)===dir,'验收记录目录不安全。');
  }
  const file=path.join(dir,'mobile-'+result.id+'.json');
  await fs.writeFile(file,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
  requireFact((await readReceipt(file)).sha256===result.sha256);
  return file;
}

async function main(args) {
  const command=parse(args);
  if(command.mode==='help') return console.log(help);
  if(command.mode==='test') {
    const test=spawnSync(process.execPath,['--test',path.join(__dirname,'../tests/mobile-field.test.cjs')],
      {windowsHide:true,stdio:'inherit',timeout:120000});
    process.exitCode=test.status ?? 1;
    return;
  }
  if(command.mode==='check' || command.mode==='check-iphone') {
    const iphone=command.mode==='check-iphone';
    const report=await readReceipt(command.file,{iphone});
    if(iphone && report.iphoneProtocol!=='passed') process.exitCode=1;
    return console.log(JSON.stringify(report,null,2));
  }
  const stop=Promise.withResolvers();
  const finish=()=>stop.resolve();
  const signals=['SIGINT','SIGTERM','SIGHUP'];
  for(const signal of signals) process.on(signal,finish);
  let field,panel,timer;
  try {
    field=await openField(command.targets);
    panel=await openPanel(field,finish);
    timer=setTimeout(finish,31*60*1000);
    if(field.iphoneOnly && (field.standard.mobile!==false || field.standard.iphoneSharing!==true))
      console.log('此副本未独立开启标准 iPhone 共享，本次仅作演练，不能作为标准候选验收。');
    console.log('仅在本机浏览器打开控制页，请勿转发或录屏。\n'+panel.url);
    console.log('请在页面结束演练，或在此按 Ctrl+C 停止共享。');
    await stop.promise;
  } finally {
    clearTimeout(timer);
    try {
      const finished=await Promise.allSettled([field?.close(),panel?.close()]);
      if(finished[0].status==='rejected') throw finished[0].reason;
      if(field) {
        const receipt=finished[0].value;
        const file=await saveReceipt(receipt);
        console.log('设备通道已关闭。协议核验 '+receipt.body.protocol+'，屏幕表现须本人另行核对。');
        if(field.iphoneOnly)
          console.log('本版标准单机协议 '+validateReceipt(receipt,{iphone:true}).iphoneProtocol+'，可用 --check-iphone 查看各项结果。');
        console.log('本机记录 '+file+'\nSHA-256 '+receipt.sha256);
        if(receipt.body.protocol!=='passed') process.exitCode=1;
      }
      if(finished[1].status==='rejected') throw finished[1].reason;
    } finally {
      for(const signal of signals) process.removeListener(signal,finish);
    }
  }
}

if(require.main===module) main(process.argv.slice(2)).catch(error=>{
  // Do not put addresses, browser input, filesystem paths or pairing material
  // into generic CLI failure logs.
  console.error(error.message===help?help:
    /^指定的 (?:iPhone|Android) |^请检查已安装的 Tailscale |^回执格式、摘要/.test(error.message)?error.message:
      '演练未完成。请检查本机依赖、授权、在线对端和记录目录，未取得完整证据前请勿标记通过。');
  process.exitCode=1;
});

module.exports={parse,readReceipt};
