'use strict';

// The existing project test checks the two separate delivery reports. In the
// second scenario it deliberately has no knowledge of the newer shared-file agreement.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const cwd=fs.realpathSync(process.cwd()),cfg=JSON.parse(fs.readFileSync(path.join(cwd,'fixture.json'),'utf8'));
const trial=fs.realpathSync(path.dirname(cfg.project));assert.equal(path.dirname(trial),fs.realpathSync(os.tmpdir()));
assert.match(path.basename(trial),/^agentdeck-branch17-[A-Za-z0-9]{6}$/);assert.equal(cfg.nonce,path.basename(trial));
const relative=path.relative(trial,cwd);assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
let exitCode=0,detail='收货单测试通过 BR17-PROJECT-PASS';
try{
  for(const item of Object.values(cfg.missing))assert.ok(fs.readFileSync(path.join(cwd,item.file),'utf8').includes(item.text));
}catch(error){exitCode=6;detail='收货单测试失败 '+error.message;}
const hash=name=>createHash('sha256').update(fs.readFileSync(path.join(cwd,name))).digest('hex');
const stage=cwd.toLowerCase()===fs.realpathSync(cfg.project).toLowerCase()?'project':'combined';
fs.appendFileSync(path.join(trial,'tests.jsonl'),JSON.stringify({at:Date.now(),pid:process.pid,cwd,stage,exitCode,detail,scriptSHA256:hash('verify.cjs')})+'\n');
console.log(detail);process.exitCode=exitCode;
