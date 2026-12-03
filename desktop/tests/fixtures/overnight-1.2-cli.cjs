'use strict';

// Each request is a real native child process with a bounded, offline response.
// A separate ledger records successful and failed provider calls outside both projects.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const protocol='agentdeck-cli-v1';
const fallback=path.basename(__filename)==='night-b.cjs';
const provider=fallback?'night-backup':'night-primary',model=fallback?'night-spare':'night-main';
const sha=value=>createHash('sha256').update(value).digest('hex');
const access=['read','write'];

async function handle(packet) {
  if(packet.protocol!==protocol) throw Error('Unexpected protocol');
  if(packet.method==='describe') return {id:provider,access,defaultModel:model,models:[{id:model,label:fallback?'备用校对模型':'主用盘点模型',
    efforts:['low','high'],defaultEffort:'low'}]};
  const p=packet.params;
  if(packet.method!=='run' || p.model!==model) throw Error('Unexpected request/model');
  const cfg=JSON.parse(fs.readFileSync(path.join(__dirname,'case.json'),'utf8'));
  const scenario=Object.keys(cfg.jobs).find(key=>p.prompt.includes(cfg.jobs[key].tag));
  if(!scenario) throw Error('Unknown fixture case');
  const job=cfg.jobs[scenario],root=fs.realpathSync(p.project);
  if(root!==fs.realpathSync(process.cwd()) || root!==cfg.projects[job.project]) throw Error('Unexpected project');
  const journal=path.join(__dirname,'calls.jsonl');
  const past=fs.existsSync(journal)?fs.readFileSync(journal,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
  const previous=past.filter(c=>c.scenario===scenario);
  const role=p.role.id;
  const stage=p.outputSchema?.properties?.tasks?'plan':role==='developer'?'write':role==='reviewer'?'review':'summary';
  const occurrence=previous.filter(c=>c.stage==='plan').length+(stage==='plan'?1:0);
  const stepCalls=previous.filter(c=>c.occurrence===occurrence && c.stage===stage);
  const file=path.join(root,'夜间',job.file);
  const entry={scenario,occurrence,stage,role,provider,model,effort:p.effort || '',access:p.access,
    native:path.basename(process.execPath),pid:process.pid,at:new Date().toISOString(),project:root};
  let text='',files=[];
  try {
    if(fallback && role!=='reviewer') throw Error('Unexpected fallback for a non-review stage');
    if(stage==='plan' && role==='manager' && p.access==='read'){
      text=JSON.stringify({reply:'开发工程师先写盘点表，审查员再核对实际文件。',tasks:[
        {key:'stock',role:'developer',goal:'将本轮盘点信息写入项目中的书目登记表。',after:[]},
        {key:'audit',role:'reviewer',goal:'检查本轮盘点表的实际内容。',after:['stock']},
      ]});
    } else if(stage==='write' && role==='developer' && p.access==='write'){
      if(job.gate) {
        const limit=Date.now()+30000;
        while(!fs.existsSync(path.join(__dirname,'writer-allowed')) && Date.now()<limit) await delay(70);
        if(!fs.existsSync(path.join(__dirname,'writer-allowed'))) throw Error('Fixture gate timed out');
      }
      const contents=[cfg.marker,job.tag,'第 '+occurrence+' 轮，实际写入 '+(stepCalls.length+1)+' 次'].join('\n')+'\n';
      fs.writeFileSync(file,contents);
      entry.fileSHA256=sha(fs.readFileSync(file));files=['夜间/'+job.file];text='盘点表已实际落盘，供审查员核对。';
    } else if(stage==='review' && role==='reviewer' && p.access==='read'){
      const actual=fs.readFileSync(file);
      entry.fileSHA256=sha(actual);
      if(!actual.toString('utf8').includes(job.tag)) throw Error('Previous step did not deliver the requested file');
      if(scenario==='cycle' && !fallback && occurrence===1) throw Error('ECONNRESET: offline fixture connection reset');
      if(scenario==='cycle' && !fallback) throw Error('User location not supported for this request (controlled offline response)');
      if(scenario==='budget') throw Error('Network connection timed out (controlled offline response)');
      text=JSON.stringify({verdict:'pass',summary:'已实际读取本轮盘点文件。',checks:['文件内有约定的盘点标记。']});
    } else if(stage==='summary' && role==='manager' && p.access==='read'){
      text='盘点与复核步骤已结束。';
    } else throw Error('Unexpected role or permission');
    Object.assign(entry,{outcome:'ok',files});return {text,model,effort:p.effort || '',access:p.access,files};
  } catch(error) {
    Object.assign(entry,{outcome:'error',error:String(error.message)});throw error;
  } finally {fs.appendFileSync(journal,JSON.stringify(entry)+'\n');}
}
handle(JSON.parse(fs.readFileSync(0,'utf8'))).then(result=>process.stdout.write(JSON.stringify({protocol,ok:true,result})+'\n'))
  .catch(error=>process.stdout.write(JSON.stringify({protocol,ok:false,error:String(error.message)})+'\n'));
