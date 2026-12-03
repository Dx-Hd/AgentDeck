'use strict';

// An actual native process for each writer. It can write only to a marked
// workbench copy inside this trial. The two writers rendezvous outside the copies.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const trial=fs.realpathSync(path.dirname(__dirname)),side=process.argv[2];
assert.match(path.basename(trial),/^agentdeck-par-15-[a-f0-9]{32}$/);
assert.equal(path.dirname(trial),fs.realpathSync(os.tmpdir()));assert.ok(['left','right'].includes(side));
const provider='inventory-'+side,model='inventory-'+side+'-v1',protocol='agentdeck-cli-v1';
const hash=value=>createHash('sha256').update(value).digest('hex');
const audit=(name,event)=>fs.appendFileSync(path.join(trial,'writers.jsonl'),JSON.stringify({side,provider,model,pid:process.pid,native:path.basename(process.execPath),at:Date.now(),event:name,...event})+'\n');
async function run(packet){
  assert.equal(packet.protocol,protocol);
  if(packet.method==='describe')return {id:provider,access:['read','write'],defaultModel:model,models:[{id:model,label:side==='left'?'北架盘点':'南架盘点',efforts:['low','high'],defaultEffort:'low'}]};
  assert.equal(packet.method,'run');const p=packet.params;assert.equal(p.access,'write');assert.equal(p.model,model);
  const cwd=fs.realpathSync(process.cwd());assert.equal(cwd,fs.realpathSync(p.project));assert.ok(!path.relative(trial,cwd).startsWith('..'));
  const cfg=JSON.parse(fs.readFileSync(path.join(cwd,'fixture.json'),'utf8'));
  assert.ok(['combine','conflict','external'].includes(cfg.scenario));assert.equal(cfg.nonce,path.basename(trial));
  const original=fs.realpathSync(path.join(trial,cfg.projectName));assert.notEqual(cwd.toLowerCase(),original.toLowerCase());
  const prefix=cfg.scenario+'-'+side,root=path.join(trial,'rendezvous');
  assert.ok(p.prompt.includes('SHELF15-'+cfg.scenario.toUpperCase()),'Missing original parallel job');
  const file=path.join(cwd,'库存.json'),note=fs.readFileSync(path.join(cwd,'值班便笺.txt'),'utf8');
  const source=fs.readFileSync(file,'utf8'),before=JSON.parse(source);
  assert.equal(before.note,'工作树中的手改说明 15');assert.equal(note.trim(),'只在工作区的便笺 15');
  const receipt={scenario:cfg.scenario,cwd,original,role:p.role.id,effort:p.effort,access:p.access,sourceSHA256:hash(source),noteSHA256:hash(note)};
  const start=Date.now();audit('enter',{...receipt,start});fs.writeFileSync(path.join(root,prefix+'.ready'),String(process.pid),{flag:'wx'});
  const deadline=start+25000;
  while(!fs.existsSync(path.join(root,cfg.scenario+'.release')) && !fs.existsSync(path.join(root,'stop')) && Date.now()<deadline)await delay(45);
  if(!fs.existsSync(path.join(root,cfg.scenario+'.release')))throw Error('两名写者没有同时到达');
  assert.ok(fs.existsSync(path.join(root,cfg.scenario+'-'+(side==='left'?'right':'left')+'.ready')));
  let files;
  if(cfg.scenario==='conflict'){
    fs.writeFileSync(path.join(cwd,'上架标签.txt'),side==='left'?'标签归北架\n':'标签归南架\n');
    fs.writeFileSync(path.join(cwd,'归架位置.txt'),side==='left'?'位置在北架\n':'位置在南架\n');
    files=['上架标签.txt','归架位置.txt'];
  }else{
    const key=side==='left'?'north':'south';before[key]=side==='left'?'北架已点 15':'南架已点 15';
    fs.writeFileSync(file,JSON.stringify(before,null,2)+'\n');
    const unique=side==='left'?'北架新增.txt':'南架新增.txt';fs.writeFileSync(path.join(cwd,unique),before[key]+'\n');
    files=['库存.json',unique];
  }
  await delay(230);audit('leave',{...receipt,start,files});
  return {text:(side==='left'?'北架':'南架')+'已在独立副本中盘点完成。',model,effort:p.effort,access:'write',files};
}
run(JSON.parse(fs.readFileSync(0,'utf8'))).then(result=>process.stdout.write(JSON.stringify({protocol,ok:true,result})+'\n'))
  .catch(error=>process.stdout.write(JSON.stringify({protocol,ok:false,error:String(error.message)})+'\n'));
