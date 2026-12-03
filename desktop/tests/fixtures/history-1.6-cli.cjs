'use strict';

// All filesystem effects belong to a disposable QA profile, outside user projects.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');

const trial = fs.realpathSync(__dirname);
assert.equal(path.dirname(trial), fs.realpathSync(os.tmpdir()));
assert.match(path.basename(trial), /^agentdeck-history16-[a-zA-Z0-9]{6}$/);
const protocol = 'agentdeck-cli-v1';
const provider = 'history-offline';
const model = 'catalog-1';
const ledger = path.join(trial, 'requests.jsonl');
const record = (event, values) => fs.appendFileSync(ledger, JSON.stringify({event, at: Date.now(), pid: process.pid, ...values})+'\n');

async function execute(packet) {
  assert.equal(packet.protocol, protocol);
  if (packet.method === 'describe') {
    return {id: provider, access: ['read'], defaultModel: model, models: [{id: model, label: '离线编目', efforts: []}]};
  }
  assert.equal(packet.method, 'run');
  const {project, prompt, role, access, model: requested} = packet.params;
  assert.equal(role.id, 'reviewer');
  assert.equal(access, 'read');
  assert.equal(requested, model);
  const cwd = fs.realpathSync(process.cwd());
  assert.equal(fs.realpathSync(project), cwd);
  assert.equal(path.dirname(path.dirname(cwd)), trial);
  const proof = fs.readFileSync(path.join(cwd, '馆藏码.txt'), 'utf8').trim();
  const action = prompt.includes('H16-PENDING') ? 'pending' : prompt.includes('H16-COMPLETE') ? 'complete' : '';
  assert.ok(action, 'Unexpected fixture request');
  record('start', {action, cwd, proof});
  const gate = path.join(trial, action+'.allow');
  const deadline = Date.now()+100_000;
  while (!fs.existsSync(gate) && !fs.existsSync(path.join(trial,'abort')) && Date.now()<deadline) await delay(65);
  assert.ok(fs.existsSync(gate), 'Offline fixture waited past its deadline');
  const text = '离线审查员已核对本项目的馆藏码 '+proof+'。本次回复已完成。';
  record('result', {action, cwd, proof});
  return {access, model, text, files: []};
}

execute(JSON.parse(fs.readFileSync(0, 'utf8')))
  .then(result => process.stdout.write(JSON.stringify({protocol, ok:true, result})+'\n'))
  .catch(error => process.stdout.write(JSON.stringify({protocol, ok:false, error:error.message})+'\n'));
