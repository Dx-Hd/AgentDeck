'use strict';

// Executed by the actual package's npm test project command in either snapshot.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const trial=fs.realpathSync(process.env.AGENTDECK_PARALLEL15_TRIAL),cwd=fs.realpathSync(process.cwd());
assert.match(path.basename(trial),/^agentdeck-par-15-[a-f0-9]{32}$/);assert.equal(path.dirname(trial),fs.realpathSync(os.tmpdir()));
assert.ok(!path.relative(trial,cwd).startsWith('..'));
const read=name=>fs.readFileSync(path.join(cwd,name),'utf8').trim();
const cfg=JSON.parse(read('fixture.json'));assert.equal(cfg.nonce,path.basename(trial));
const original=fs.realpathSync(path.join(trial,cfg.projectName)),stage=cwd.toLowerCase()===original.toLowerCase()?'project':'combined';
const sha=name=>createHash('sha256').update(fs.readFileSync(path.join(cwd,name))).digest('hex');
let exitCode=0,detail='',values;
try{
  const inv=JSON.parse(read('库存.json'));assert.equal(inv.note,'工作树中的手改说明 15');assert.equal(read('值班便笺.txt'),'只在工作区的便笺 15');
  if(cfg.scenario==='conflict'){
    values=[read('上架标签.txt'),read('归架位置.txt')];
    assert.deepEqual(values,['标签归北架','位置在南架']);
  }else{
    values=[inv.north,inv.south,read('北架新增.txt'),read('南架新增.txt')];
    assert.deepEqual(values,['北架已点 15','南架已点 15','北架已点 15','南架已点 15']);
  }
  detail='盘点验收通过 SHELF15-PASS';
}catch(error){exitCode=9;detail='盘点验收失败 SHELF15-FAIL-9 '+error.message;}
fs.appendFileSync(path.join(trial,'tests.jsonl'),JSON.stringify({at:Date.now(),pid:process.pid,scenario:cfg.scenario,stage,cwd,exitCode,values,
  scriptSHA256:sha('verify.cjs'),inventorySHA256:sha('库存.json'),detail})+'\n');
if(exitCode)console.error(detail);else console.log(detail);process.exitCode=exitCode;
