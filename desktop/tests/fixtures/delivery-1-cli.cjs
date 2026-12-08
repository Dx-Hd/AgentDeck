'use strict';

// Deterministic, offline native adapter for smoke-delivery-1.cjs. The test copies it
// into its private temp folder. Every real run is recorded outside the project.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const protocol='agentdeck-cli-v1';
const id='receipt-fixture';
const model='receipt-local';

async function waitForStageGate(cfg,scenario,stage,invocation) {
  const gates=Array.isArray(cfg.stageGates)?cfg.stageGates:[];
  const gate=gates.find(item=>item && item.scenario===scenario &&
    (!item.stage || item.stage===stage) && (!item.invocation || item.invocation===invocation));
  if(!gate || !gate.file) return;
  const gatePath=path.isAbsolute(gate.file)?gate.file:path.join(__dirname,gate.file);
  const timeoutMs=Number.isFinite(cfg.gateTimeoutMs)?cfg.gateTimeoutMs:20000;
  const deadline=Date.now()+timeoutMs;
  while(fs.existsSync(gatePath)) {
    if(Date.now()>=deadline) throw Error(`Stage gate timeout (${scenario}/${stage}#${invocation}): ${gate.file}`);
    await delay(20);
  }
}

async function run(request) {
  if(request.protocol!==protocol) throw Error('Unexpected CLI protocol');
  const cfg=JSON.parse(fs.readFileSync(path.join(__dirname,'case.json'),'utf8'));
  if(request.method==='describe') return {id,access:['read','write'],defaultModel:model,models:[
    {id:model,label:'本机验收模型'},...(cfg.cases.fallback?[{id:'receipt-backup',label:'本机备用审查'}]:[]),
  ]};
  const p=request.params;
  if(request.method!=='run' || !cfg || fs.realpathSync(p.project)!==fs.realpathSync(cfg.project) ||
     fs.realpathSync(process.cwd())!==fs.realpathSync(cfg.project) ||
     (p.model!==model && !(cfg.cases.fallback && p.model==='receipt-backup' && p.role.id==='reviewer'))) {
    throw Error('Unexpected project, model or CLI request');
  }
  const journal=path.join(__dirname,'invocations.jsonl');
  const previous=fs.existsSync(journal)?fs.readFileSync(journal,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
  const scenario=Object.keys(cfg.cases).find(key=>p.prompt.includes(cfg.cases[key]));
  if(!scenario) throw Error('Unknown smoke scenario');
  const role=p.role.id;
  const invocation=previous.filter(call=>call.scenario===scenario && call.role===role).length+1;
  let text='',stage=role,files=[];
  function write(relative,value,create=false) {
    if(p.access!=='write' || role!=='developer' || ![cfg.file,cfg.newFile].includes(relative)) throw Error('Unexpected write');
    const target=path.join(cfg.project,relative);
    fs.writeFileSync(target,value,{flag:create?'wx':'w'});
    files.push(relative);
  }
  if(scenario==='file') {
    if(p.outputSchema?.properties?.tasks) {
      stage='plan';
      text=JSON.stringify({reply:'交互设计师先确认交接文案，开发工程师据此更新发货单。',tasks:[
        {key:'copy',role:'designer',goal:'给开发工程师一句可直接使用的发货交接文案。',after:[]},
        {key:'write',role:'developer',goal:'用上游文案更新用户指定的发货单并核对。',after:['copy']},
      ]});
    } else if(role==='designer') {
      text=cfg.upstream;
    } else if(role==='developer') {
      if(!p.prompt.includes(cfg.upstream)) throw Error('The developer did not receive the original upstream copy');
      if(invocation===1) text='发货单里已有该批次标记，本次保留了原文件。';
      else if(invocation===2) {write(cfg.file,cfg.changedText);text='已更新发货单，补入先前确认的交接文案。';}
      else throw Error('The application repeated a writer unexpectedly');
    } else if(role==='manager') {stage='summary';text='已收到交互设计师和开发工程师的交付，可以核对发货单。';}
  } else if(scenario==='reply' && role==='reviewer' && p.access==='read') {
    if(invocation===1) text='已只读检查交接信息，原始答复没有附上签收语句。';
    else if(invocation===2) text='只读核对完成。'+cfg.replyMarker;
    else throw Error('The application repeated the reader unexpectedly');
  } else if(scenario==='created' && role==='developer' && invocation===1) {
    write(cfg.newFile,cfg.newText,true);text='已在项目内新建点收单。';
  } else if(scenario==='legacy' && role==='reviewer' && p.access==='read') {
    text='已按旧规则核对已有的登记表。';
  } else if(['autoPass','autoFail','fallback'].includes(scenario)) {
    if(p.outputSchema?.properties?.tasks) {
      stage='plan';
      text=JSON.stringify({reply:'分派开发和独立审查',tasks:[
        {key:'write',role:'developer',goal:'写入本轮交付',after:[]},
        {key:'review',role:'reviewer',goal:'核对本轮交付',after:['write']},
      ]});
    } else if(role==='developer') {
      write(cfg.file,scenario==='autoFail'?'rejected':'ready');
      text='已写入本轮交付。';
    } else if(role==='reviewer' && p.access==='read') {
      if(scenario==='fallback') {
        if(invocation===1 && p.model===model) text=' ';
        else if(invocation===2 && p.model==='receipt-backup') {
          text=JSON.stringify({verdict:'pass',summary:'备用模型已通过审查',checks:[]});
        }
      } else {
        if(invocation>2 || invocation===2 && (scenario!=='autoPass' ||
        !p.prompt.includes('自动补测 · 通过 · node:test') || !p.prompt.includes('Windows 后台 Node 证据'))) {
          throw Error('Unexpected review invocation or missing test evidence');
        }
        text=JSON.stringify({verdict:invocation===2?'pass':'unverified',
          summary:invocation===2?'已复审真实测试日志':'原审查仍待验证',checks:[]});
      }
    } else if(role==='manager' && p.access==='read') {
      stage='summary';
      text=scenario==='fallback'?'备用审查完成，本轮交付已汇总。\n\n原任务保留的完整交付详情。':'已汇总后台开发、补测和原位复审。';
    }
  }
  if(!text) throw Error('Unexpected role '+role+' in '+scenario);
  await waitForStageGate(cfg,scenario,stage,invocation);
  const replyHash=crypto.createHash('sha256').update(text).digest('hex');
  fs.appendFileSync(journal,JSON.stringify({scenario,role,stage,invocation,access:p.access,files,replyHash,at:new Date().toISOString()})+'\n');
  return {text,model:p.model,access:p.access,files};
}
(async()=>{
  try {
    const result=await run(JSON.parse(fs.readFileSync(0,'utf8')));
    process.stdout.write(JSON.stringify({protocol,ok:true,result})+'\n');
  } catch(error) {
    process.stdout.write(JSON.stringify({protocol,ok:false,error:String(error.message)})+'\n');
  }
})();
