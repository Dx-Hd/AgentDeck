'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');

const trial=fs.realpathSync(__dirname),side=process.argv[2];
assert.equal(path.dirname(trial),fs.realpathSync(os.tmpdir()));
assert.match(path.basename(trial),/^agentdeck-branch17-[A-Za-z0-9]{6}$/);
assert.ok(['north','south'].includes(side));
const protocol='agentdeck-cli-v1',provider='catalog-'+side,model=provider+'-v1';
const sha=text=>createHash('sha256').update(text).digest('hex');
const audit=(event,row)=>fs.appendFileSync(path.join(trial,row.scenario==='legacy'?'legacy.jsonl':'requests.jsonl'),JSON.stringify({event,at:Date.now(),pid:process.pid,exe:path.basename(process.execPath),side,model,...row})+'\n');

async function execute(packet) {
  assert.equal(packet.protocol,protocol);
  if(packet.method==='describe')return {id:provider,access:['read','write'],defaultModel:model,models:[{id:model,label:side==='north'?'甲区编目':'乙区编目',efforts:[]}]};
  const {project,prompt,role,access,model:selected}=packet.params;
  assert.equal(packet.method,'run');assert.equal(selected,model);
  const cwd=fs.realpathSync(process.cwd());assert.equal(cwd,fs.realpathSync(project));
  if(prompt.includes('BR17-LEGACY')){
    assert.equal(side,'north');assert.equal(access,'read');assert.equal(cwd,fs.realpathSync(path.join(trial,'书店收货')));
    const entry={scenario:'legacy',cwd,role:role.id};
    audit('entered',entry);const text=fs.readFileSync(path.join(cwd,'旧版记录.txt'),'utf8').trim();
    audit('returned',{...entry,sha256:sha(text)});return {text,model,access,files:[]};
  }
  assert.equal(access,'write');
  const owned=fs.realpathSync(path.join(trial,'profile','proposal-workspaces'));
  const relative=path.relative(owned,cwd);assert.ok(relative && !relative.startsWith('..')&&!path.isAbsolute(relative));
  const cfg=JSON.parse(fs.readFileSync(path.join(cwd,'fixture.json'),'utf8'));
  assert.equal(cfg.nonce,path.basename(trial));assert.notEqual(cwd.toLowerCase(),fs.realpathSync(cfg.project).toLowerCase());
  const scenario=prompt.includes('BR17-CONFLICT')?'conflict':prompt.includes('BR17-MISSING')?'missing':null;assert.ok(scenario);
  const agreement=cfg[scenario][side],target=path.join(cwd,agreement.file);
  const entry={scenario,role:role.id,cwd,project:cfg.project,file:agreement.file};
  audit('entered',entry);
  await delay(155);
  const files=[];
  if(scenario==='conflict' || side==='north'){
    fs.writeFileSync(target,agreement.text+'\n');files.push(agreement.file);
  }
  const bytes=fs.existsSync(target)?fs.readFileSync(target):null;
  audit('returned',{...entry,files,sha256:bytes?sha(bytes):null});
  return {text:(side==='north'?'甲区':'乙区')+'的登记已全部完成。',model,access,files};
}
execute(JSON.parse(fs.readFileSync(0,'utf8')))
  .then(result=>process.stdout.write(JSON.stringify({protocol,ok:true,result})+'\n'))
  .catch(error=>process.stdout.write(JSON.stringify({protocol,ok:false,error:error.message})+'\n'));
