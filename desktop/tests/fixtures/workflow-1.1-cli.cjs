'use strict';

// Copied under two different names. Each adapter has its own native executable,
// manifest, model and permissions. Writes are limited to the isolated test projects.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const protocol='agentdeck-cli-v1';
const writer=path.basename(__filename)==='writer.cjs';
const id=writer?'workflow-writer':'workflow-reader';
const model=writer?'local-author':'local-reader';
const access=writer?['read','write']:['read'];
const hash=value=>createHash('sha256').update(value).digest('hex');

function handle(packet) {
  if(packet.protocol!==protocol) throw Error('Unexpected protocol');
  if(packet.method==='describe') return {id,models:[{id:model,label:writer?'交付模型':'校对模型'}],defaultModel:model,access};
  const p=packet.params;
  const cfg=JSON.parse(fs.readFileSync(path.join(__dirname,'case.json'),'utf8'));
  if(packet.method!=='run' || p.model!==model || !access.includes(p.access)) throw Error('Unexpected tool or permission');
  const root=fs.realpathSync(p.project);
  const scene=root===cfg.origin?'origin':root===cfg.subject?'subject':null;
  if(!scene || root!==fs.realpathSync(process.cwd())) throw Error('Unexpected native working directory');
  const role=p.role.id;
  if((role==='developer')!==writer || (writer?p.access!=='write':p.access!=='read')) throw Error('Wrong provider for '+role);
  const journal=path.join(__dirname,'calls.jsonl');
  if(cfg.sourceProbe && p.prompt.includes(cfg.sourceProbe) && role==='reviewer') {
    const text=cfg.sourceReply;
    fs.appendFileSync(journal,JSON.stringify({stage:'source-review',id,model,role,access:p.access,project:root,
      native:path.basename(process.execPath),pid:process.pid,at:new Date().toISOString(),replySHA256:hash(text),files:[]})+'\n');
    return {text,model,access:p.access,files:[]};
  }
  const dates=[...new Set([...p.prompt.matchAll(/批次日期[=＝]([0-9]{4}-[0-9]{2}-[0-9]{2})/g)].map(match=>match[1]))];
  const files=[...new Set([...p.prompt.matchAll(/目标文件[=＝]([^，。；;\s<>"]+?\.txt)/g)].map(match=>match[1]))];
  if(dates.length!==1 || files.length!==1) throw Error('The rendered task must provide one effective date and path: '+JSON.stringify({dates,files}));
  const date=dates[0],target=files[0];
  const allowed=scene==='origin'?[cfg.originFile]:[cfg.manualFile,cfg.ruleFile];
  if(!allowed.includes(target)) throw Error('The task chose the wrong target '+target+' in '+scene);
  const copy='交接文案：'+path.basename(root)+'已核对书名与箱数，批次 '+date+'。';
  const past=fs.existsSync(journal)?fs.readFileSync(journal,'utf8').trim().split('\n').filter(Boolean).map(s=>JSON.parse(s)):[];
  let stage='',text='',written=[];
  if(p.outputSchema?.properties?.tasks) {
    if(scene!=='origin' || role!=='manager') throw Error('A fixed workflow unexpectedly called the planner');
    stage='plan';
    // Include the original literal path in a stored goal as well as in the task:
    // its substitution is observable when a template runs against the second project.
    text=JSON.stringify({reply:'先由交互设计师交付核对文案，再由开发工程师写入登记表。',tasks:[
      {key:'copy',role:'designer',goal:'为当批登记表准备一条可直接使用的交接文案。',after:[]},
      {key:'write',role:'developer',goal:'将同事给出的文案写入登记表，目标文件='+target+'。',after:['copy']},
    ]});
  } else if(role==='designer') {stage='copy';text=copy;}
  else if(role==='developer') {
    if(!p.prompt.includes(copy)) throw Error('The attached upstream output was missing or came from another project/date');
    stage='write';
    const previous=past.filter(call=>call.stage==='write' && call.project===root && call.target===target).length;
    const contents=[cfg.marker,copy,'批次日期='+date,'落盘编号 '+(previous+1)].join('\n')+'\n';
    fs.writeFileSync(path.join(root,target),contents);
    text='交付签认 '+date+'；登记表已经写入。';
    written=[target];
  } else if(role==='manager') {stage='summary';text='交付签认 '+date+'；两个职位的交接已完成。';}
  else throw Error('Unexpected role '+role);
  fs.appendFileSync(journal,JSON.stringify({stage,id,model,role,access:p.access,project:root,date,target,
    native:path.basename(process.execPath),pid:process.pid,at:new Date().toISOString(),replySHA256:hash(text),files:written,
    outputSHA256:written.length?hash(fs.readFileSync(path.join(root,target))):null})+'\n');
  return {text,model,access:p.access,files:written};
}
try {process.stdout.write(JSON.stringify({protocol,ok:true,result:handle(JSON.parse(fs.readFileSync(0,'utf8')))})+'\n');}
catch(error){process.stdout.write(JSON.stringify({protocol,ok:false,error:String(error.message)})+'\n');}
