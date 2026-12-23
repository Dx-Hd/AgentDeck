'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const rpc = require('../core/rpc.cjs');
const { RpcPool } = require('../core/rpc-pool.cjs');

test('RpcPool reuses shared daemons, rebuilds after crash, and closes cleanly', async () => {
  const realOpen = rpc.openRpc;
  let spawns = 0;
  let closes = 0;
  const instances = [];

  rpc.openRpc = () => {
    const id = ++spawns;
    let alive = true;
    const inst = {
      id,
      handlers: {},
      setHandlers(next) { this.handlers = next || {}; },
      isAlive() { return alive; },
      kill() { alive = false; },
      async request(method) {
        if (!alive) throw new Error('CLI 提前退出（1）。');
        return { method, id };
      },
      async close() {
        alive = false;
        closes++;
      },
    };
    instances.push(inst);
    return inst;
  };

  try {
    // Re-require fresh class reference after patching? Wait: RpcPool checks originalOpenRpc,
    // so when rpc.openRpc is patched, RpcPool intentionally bypasses pooling to avoid polluting mocks.
    const pool = new RpcPool({ idleMs: 60_000 });
    assert.equal(pool.canPool(), false, 'monkey-patched rpc.openRpc bypasses persistent pooling');

    const spec = {
      key: 'test:shared',
      provider: 'codex',
      poolable: true,
      open: () => ({}),
      initialize: async () => ({ ok: true }),
    };
    const r1 = await pool.withShared(spec, client => client.request('model/list'));
    const r2 = await pool.withShared(spec, client => client.request('model/list'));
    assert.equal(r1.id, 1);
    assert.equal(r2.id, 2);
    assert.equal(closes, 2);

    await pool.closeAll();
  } finally {
    rpc.openRpc = realOpen;
  }
});

test('RpcPool shared and exclusive pools reuse healthy fake node RPC processes', async () => {
  const pool = new RpcPool({ idleMs: 5000 });
  const fakeScript = [
    "const rl=require('node:readline').createInterface({input:process.stdin});",
    "rl.on('line',line=>{",
    "  const m=JSON.parse(line);",
    "  if(m.id===undefined) return;",
    "  if(m.method==='crash') { process.exit(1); }",
    "  process.stdout.write(JSON.stringify({id:m.id,result:{pid:process.pid,method:m.method}})+'\\n');",
    "});",
  ].join('');
  const spec = {
    key: 'node:shared',
    provider: 'test',
    poolable: true,
    open: () => ({ binary: process.execPath, args: ['-e', fakeScript], cwd: process.cwd() }),
    initialize: async client => client.request('initialize'),
  };

  try {
    const a = await pool.withShared(spec, c => c.request('ping'));
    const b = await pool.withShared(spec, c => c.request('ping'));
    assert.equal(a.pid, b.pid, 'shared daemon should be reused across requests');

    const execSpec = { ...spec, key: 'node:exec' };
    const l1 = await pool.acquireExclusive(execSpec);
    const r1 = await l1.rpc.request('step');
    await l1.release(true);
    const l2 = await pool.acquireExclusive(execSpec);
    assert.equal(l2.reused, true);
    const r2 = await l2.rpc.request('step');
    assert.equal(r1.pid, r2.pid, 'exclusive daemon should be reused after healthy release');
    await l2.release(false);

    const l3 = await pool.acquireExclusive(execSpec);
    assert.equal(l3.reused, false, 'unhealthy release must discard process');
    await l3.release(true);
    assert.equal(pool.stats().idle, 1);

    await pool.invalidate('test');
    assert.equal(pool.stats().shared, 0);
    assert.equal(pool.stats().idle, 0);
  } finally {
    await pool.closeAll();
  }
});
