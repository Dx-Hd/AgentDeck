'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const proof=require('./fixtures/desktop-night-proof.cjs');
const {schedule}=require('./fixtures/resident-evidence.cjs');
const {assertDue,publish,ledger,name}=require('./soak-workbench-resident.cjs');

function folder(t) {
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-night-window-'));
  const id=proof.rootId(root);
  t.after(()=>{
    assert.equal(proof.rootId(root),id);
    for(const file of fs.readdirSync(root)) {
      assert.match(file,/^resident-(?:open|closed|\d{3})(?:\.pending)?\.json$/u);
      fs.unlinkSync(path.join(root,file));
    }
    fs.rmdirSync(root);
  });
  const body={plan:schedule(Date.now(),'quick')};
  const sha256=publish(root,'resident-open',body);
  return {root,meta:{body,sha256}};
}

test('pause during preflight cannot dispatch a late read or catch up by replaying an old position',()=>{
  for(const mode of ['quick','overnight']) {
    const plan=schedule(Date.UTC(2026,11,14,12),mode);
    const due=plan.first+plan.intervalMs;
    assertDue(plan,1,plan.first,due);
    for(const at of [due-1,due+(mode==='quick'?3001:90001),plan.deadline])
      assert.throws(()=>assertDue(plan,1,plan.first,at),/不补发/);
    assert.throws(()=>assertDue(plan,plan.count,plan.first,due));
  }
});

test('only a complete non-overwritten prefix is visible during publication',t=>{
  const {root,meta}=folder(t);
  const first={row:{index:0},previous:meta.sha256};
  const before=publish(root,name(0),first);
  assert.throws(()=>publish(root,name(0),{}),/不能覆盖/);
  const state={previous:before,rows:[first.row],complete:false};
  assert.deepEqual(ledger(root,meta),state);
  const staged=path.join(root,name(1)+'.pending.json');
  fs.writeFileSync(staged,'{',{flag:'wx'});
  assert.deepEqual(ledger(root,meta),state);
  fs.unlinkSync(staged);
  const second={previous:before,row:{index:1}};
  const next=proof.save(root,name(1)+'.pending',second);
  fs.linkSync(staged,path.join(root,name(1)+'.json'));
  assert.deepEqual(ledger(root,meta),state);
  fs.unlinkSync(staged);
  assert.deepEqual(ledger(root,meta),{previous:next,rows:[first.row,second.row],complete:false});
  fs.writeFileSync(path.join(root,name(0)+'.json'),'{}');
  assert.throws(()=>ledger(root,meta));
});

test('observation rejects a missing intermediate row and unrelated closed record cannot fill the gap',t=>{
  const {root,meta}=folder(t);
  publish(root,name(1),{previous:meta.sha256,row:{index:1}});
  publish(root,'resident-closed',{previous:meta.sha256});
  assert.throws(()=>ledger(root,meta));
});
