'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {createHash}=require('node:crypto');
const cwd=fs.realpathSync(process.cwd()),cfg=JSON.parse(fs.readFileSync(path.join(cwd,'fixture.json'),'utf8'));
const trial=fs.realpathSync(path.dirname(cfg.project));
assert.equal(path.dirname(trial),fs.realpathSync(os.tmpdir()));assert.match(path.basename(trial),/^agentdeck-branch17-[A-Za-z0-9]{6}$/);
assert.equal(cfg.nonce,path.basename(trial));const rel=path.relative(trial,cwd);assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const text=fs.readFileSync(path.join(cwd,cfg.textFile)),binary=fs.readFileSync(path.join(cwd,cfg.binaryFile));
let exitCode=0,error='';
try{
  assert.equal(sha(text),cfg.expectedTextSHA,'手工合并后的正文、BOM 或换行不一致。');
  if(cfg.scenario==='binary')assert.equal(sha(binary),cfg.expectedBinarySHA,'所选职位的二进制字节不一致。');
}catch(e){error=e.message;exitCode=8;}
const result={pid:process.pid,at:Date.now(),scenario:cfg.scenario,stage:cwd===cfg.project?'project':'combined',cwd,textSHA256:sha(text),binarySHA256:sha(binary),
  scriptSHA256:sha(fs.readFileSync(path.join(cwd,'verify.cjs'))),bom:text.subarray(0,3).toString('hex'),crlf:[...text.toString('utf8').matchAll(/\r\n/g)].length,exitCode,error};
fs.appendFileSync(path.join(trial,'npm18.jsonl'),JSON.stringify(result)+'\n');
console.log(exitCode?error:'手编验收通过 BR18-NPM-OK');process.exitCode=exitCode;
