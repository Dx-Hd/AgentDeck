'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const transport = require('../core/rpc.cjs');
const { Store } = require('../core/store.cjs');
const { Engine } = require('../core/engine.cjs');
const { saveDeliveryRecord } = require('../core/delivery-record.cjs');
const { selectModel, stateOf, confirmedStateOf } = require('../core/acp-models.cjs');
const { providerFailure } = require('../core/provider-errors.cjs');

function makeRpc(handler) {
  const calls = [];
  return {
    calls,
    async request(method, params) {
      calls.push({ method, params });
      if (!handler) throw new Error(`unexpected rpc call: ${method}`);
      return handler(method, params);
    },
  };
}

test('selectModel reuses confirmed model and effort without options or rpc calls', async () => {
  const rpc = makeRpc();
  const session = {
    sessionId: 'sess-empty-opts',
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'medium', options: [] },
    ],
  };

  const selected = await selectModel(rpc, session, 'gemini-4-neon', 'medium');
  assert.equal(rpc.calls.length, 0);
  assert.deepEqual(stateOf(selected), {
    available: [],
    model: 'gemini-4-neon',
    effort: 'medium',
    efforts: [],
  });

  const legacyRpc = makeRpc();
  const legacySession = {
    sessionId: 'sess-legacy-empty',
    models: { currentModelId: 'gemini-4-neon', availableModels: [] },
  };
  const legacySelected = await selectModel(legacyRpc, legacySession, 'gemini-4-neon', '');
  assert.equal(legacyRpc.calls.length, 0);
  assert.equal(stateOf(legacySelected).model, 'gemini-4-neon');
});

test('selectModel rejects different requested model or effort when options are empty', async () => {
  const rpc = makeRpc();
  const session = {
    sessionId: 'sess-different',
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'medium', options: [] },
    ],
  };

  await assert.rejects(
    selectModel(rpc, session, 'gemini-4-pro', 'medium'),
    error => {
      assert.match(error.message, /gemini-4-neon/);
      assert.match(error.message, /gemini-4-pro/);
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );

  await assert.rejects(
    selectModel(rpc, session, 'gemini-4-neon', 'high'),
    error => {
      assert.match(error.message, /medium/);
      assert.match(error.message, /high/);
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );
  assert.equal(rpc.calls.length, 0);
});

test('selectModel rejects unknown current model or effort without guessing or downgrading', async () => {
  const rpc = makeRpc();
  const unknownModelSession = {
    sessionId: 'sess-unknown-model',
    configOptions: [
      { id: 'model', category: 'model', currentValue: '', options: [] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'medium', options: [] },
    ],
  };

  await assert.rejects(
    selectModel(rpc, unknownModelSession, 'gemini-4-neon', 'medium'),
    error => {
      assert.match(error.message, /未确认当前模型/);
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );

  await assert.rejects(
    selectModel(rpc, unknownModelSession, '', 'medium'),
    error => {
      assert.match(error.message, /未确认当前模型/);
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );

  const unknownEffortSession = {
    sessionId: 'sess-unknown-effort',
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [] },
      { id: 'thought_level', category: 'thought_level', currentValue: '', options: [] },
    ],
  };

  await assert.rejects(
    selectModel(rpc, unknownEffortSession, 'gemini-4-neon', 'medium'),
    error => {
      assert.match(error.message, /未确认当前档位/);
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );
  assert.equal(rpc.calls.length, 0);
});

test('selectModel switches and verifies options in a normal catalogue', async () => {
  const rpc = makeRpc((method, params) => {
    assert.equal(method, 'session/set_config_option');
    if (params.configId === 'model') {
      return {
        configOptions: [
          {
            id: 'model',
            category: 'model',
            currentValue: params.value,
            options: [
              { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
              { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            ],
          },
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: 'low',
            options: [
              { value: 'low', name: 'Low' },
              { value: 'medium', name: 'Medium' },
            ],
          },
        ],
      };
    }
    return {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: params.value,
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
          ],
        },
      ],
    };
  });

  const session = {
    sessionId: 'sess-normal',
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-flash',
        options: [
          { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'low',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
        ],
      },
    ],
  };

  const selected = await selectModel(rpc, session, 'gemini-4-neon', 'medium');
  assert.deepEqual(rpc.calls.map(call => call.params), [
    { sessionId: 'sess-normal', configId: 'model', value: 'gemini-4-neon' },
    { sessionId: 'sess-normal', configId: 'thought_level', value: 'medium' },
  ]);
  assert.equal(stateOf(selected).model, 'gemini-4-neon');
  assert.equal(stateOf(selected).effort, 'medium');

  await assert.rejects(
    selectModel(rpc, session, 'missing-model', 'low'),
    error => {
      assert.equal(error.message, 'Antigravity 当前会话中模型 missing-model 不可用。');
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );
});

test('selectModel supports mixed modern and legacy model fields without extra model rpc calls', async () => {
  let currentModel = '';
  let currentEffort = 'low';
  const rpc = makeRpc((method, params) => {
    assert.equal(method, 'session/set_config_option');
    if (params.configId === 'model') currentModel = params.value;
    if (params.configId === 'thought_level') currentEffort = params.value;
    return {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: currentModel,
          options: [
            { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: currentEffort,
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
          ],
        },
      ],
    };
  });

  const mixedSession = {
    sessionId: 'sess-mixed-fallback',
    models: { currentModelId: 'gemini-4-neon', availableModels: [] },
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: '',
        options: [
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'low',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
        ],
      },
    ],
  };

  // Only effort requested: reuse legacy confirmedModelId without sending model set_config_option.
  const effortOnly = await selectModel(rpc, mixedSession, '', 'medium');
  assert.deepEqual(rpc.calls.map(call => call.params), [
    { sessionId: 'sess-mixed-fallback', configId: 'thought_level', value: 'medium' },
  ]);
  assert.equal(stateOf(effortOnly).model, 'gemini-4-neon');
  assert.equal(stateOf(effortOnly).effort, 'medium');

  // Continuing the same legacy-confirmed model with already-confirmed effort sends zero RPC calls.
  rpc.calls.length = 0;
  const sameModelAndEffort = await selectModel(rpc, effortOnly, 'gemini-4-neon', 'medium');
  assert.equal(rpc.calls.length, 0);
  assert.equal(stateOf(sameModelAndEffort).model, 'gemini-4-neon');
  assert.equal(stateOf(sameModelAndEffort).effort, 'medium');

  // Switching to a different model in options sends model set_config_option and verifies confirmation.
  // Even if legacy models.currentModelId still points to A, final state reports confirmed B and new effort.
  rpc.calls.length = 0;
  currentModel = '';
  currentEffort = 'low';
  const switched = await selectModel(rpc, mixedSession, 'gemini-4-carbon', 'medium');
  assert.deepEqual(rpc.calls.map(call => call.params), [
    { sessionId: 'sess-mixed-fallback', configId: 'model', value: 'gemini-4-carbon' },
    { sessionId: 'sess-mixed-fallback', configId: 'thought_level', value: 'medium' },
  ]);
  assert.equal(switched.models.currentModelId, 'gemini-4-neon');
  assert.equal(stateOf(switched).model, 'gemini-4-carbon');
  assert.equal(stateOf(switched).effort, 'medium');

  // Negative case 1: effort response clears modern model.currentValue leaving mismatched legacy model A.
  const clearedModelRpc = makeRpc((method, params) => {
    assert.equal(method, 'session/set_config_option');
    return {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: params.configId === 'model' ? params.value : '',
          options: [
            { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: params.configId === 'thought_level' ? params.value : 'low',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
          ],
        },
      ],
    };
  });
  await assert.rejects(
    selectModel(clearedModelRpc, mixedSession, 'gemini-4-carbon', 'medium'),
    /Antigravity 未确认所选模型或推理档位。/,
  );

  // Negative case 2: effort response reports a different model than the confirmed target.
  const driftedModelRpc = makeRpc((method, params) => {
    assert.equal(method, 'session/set_config_option');
    return {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: params.configId === 'model' ? params.value : 'gemini-4-flash',
          options: [
            { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
            { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: params.configId === 'thought_level' ? params.value : 'low',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
          ],
        },
      ],
    };
  });
  await assert.rejects(
    selectModel(driftedModelRpc, mixedSession, 'gemini-4-carbon', 'medium'),
    /Antigravity 未确认所选模型或推理档位。/,
  );

  // Modern currentValue takes precedence over legacy currentModelId when both are present.
  const modernWinsSession = {
    sessionId: 'sess-modern-wins',
    models: { currentModelId: 'gemini-4-neon', availableModels: [] },
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-carbon',
        options: [{ value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'medium',
        options: [{ value: 'medium', name: 'Medium' }],
      },
    ],
  };
  rpc.calls.length = 0;
  const modernSelected = await selectModel(rpc, modernWinsSession, '', 'medium');
  assert.equal(rpc.calls.length, 0);
  assert.equal(stateOf(modernSelected).model, 'gemini-4-carbon');

  // Neither modern nor legacy confirmed model: still rejects without inventing a default model.
  const unconfirmedMixed = {
    sessionId: 'sess-mixed-unconfirmed',
    models: { currentModelId: '', availableModels: [] },
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: '',
        options: [{ value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'low',
        options: [{ value: 'medium', name: 'Medium' }],
      },
    ],
  };
  await assert.rejects(
    selectModel(makeRpc(), unconfirmedMixed, '', 'medium'),
    error => {
      assert.match(error.message, /未确认当前模型/);
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );
});

test('selectModel resolves legacy full variants only when present in catalogue and rejects conflicts', async () => {
  const rpc = makeRpc((method, params) => {
    assert.equal(method, 'session/set_config_option');
    return {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: params.configId === 'thought_level' ? params.value : 'medium',
          options: [
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    };
  });

  const session = {
    sessionId: 'sess-legacy-variant',
    models: {
      currentModelId: 'gemini-4-flash',
      availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' }],
    },
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-flash',
        options: [
          { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'medium',
        options: [
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ],
  };

  const selected = await selectModel(rpc, session, 'gemini-4-neon-high', '');
  assert.equal(stateOf(selected).model, 'gemini-4-neon');
  assert.equal(stateOf(selected).effort, 'high');

  await assert.rejects(
    selectModel(rpc, session, 'gemini-4-neon-high', 'low'),
    /所选推理档位与该历史模型变体不一致。/,
  );

  const emptyOptsSession = {
    sessionId: 'sess-empty-variant',
    configOptions: [
      { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [] },
      { id: 'thought_level', category: 'thought_level', currentValue: 'medium', options: [] },
    ],
  };
  await assert.rejects(
    selectModel(makeRpc(), emptyOptsSession, 'gemini-4-neon-high', ''),
    error => {
      assert.equal(providerFailure(error).kind, 'model');
      return true;
    },
  );
});

test('confirmedStateOf distinguishes real ACP values/acks from legacy local model writes', async () => {
  const modernSession = {
    sessionId: 'sess-confirmed-modern',
    configOptions: [
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-flash',
        options: [
          { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'low',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
        ],
      },
    ],
  };
  assert.deepEqual(confirmedStateOf(modernSession), { model: 'gemini-4-flash', effort: 'low' });

  const modernRpc = makeRpc((method, params) => {
    assert.equal(method, 'session/set_config_option');
    return {
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: params.value,
          options: [
            { value: 'gemini-4-flash', name: 'Gemini 4 Flash' },
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          ],
        },
      ],
    };
  });
  const switchedModern = await selectModel(modernRpc, modernSession, 'gemini-4-neon', '');
  assert.deepEqual(confirmedStateOf(switchedModern), { model: 'gemini-4-neon', effort: '' });

  const legacyRpc = makeRpc((method, params) => {
    assert.equal(method, 'session/set_model');
    assert.equal(params.modelId, 'gemini-4-neon');
    return {};
  });
  const legacySession = {
    sessionId: 'sess-confirmed-legacy',
    models: {
      currentModelId: 'gemini-4-flash',
      availableModels: [
        { modelId: 'gemini-4-flash', name: 'Gemini 4 Flash' },
        { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      ],
    },
  };
  assert.deepEqual(confirmedStateOf(legacySession), { model: 'gemini-4-flash', effort: '' });
  const legacySame = await selectModel(makeRpc(), legacySession, 'gemini-4-flash', '');
  assert.deepEqual(confirmedStateOf(legacySame), { model: 'gemini-4-flash', effort: '' });

  const legacySwitched = await selectModel(legacyRpc, legacySession, 'gemini-4-neon', '');
  assert.equal(stateOf(legacySwitched).model, 'gemini-4-neon');
  assert.deepEqual(confirmedStateOf(legacySwitched), { model: '', effort: '' });
});

test('runAntigravity refreshes or clears confirmed fields on complete config_option_update snapshots', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-acp-snapshot-'));
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  function runWithUpdates(sub, updates) {
    const mock = sub.mock.method(transport, 'openRpc', handlers => {
      const sessionId = 'sess-acp-snapshot';
      return {
        notify() {},
        async close() {},
        async request(method) {
          if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
          if (method === 'session/new') {
            return {
              sessionId,
              modes: { availableModes: [{ id: 'plan' }], currentModeId: 'plan' },
              configOptions: [
                {
                  id: 'model',
                  category: 'model',
                  currentValue: 'gemini-4-neon',
                  options: [
                    { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
                    { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
                  ],
                },
                {
                  id: 'thought_level',
                  category: 'thought_level',
                  currentValue: 'medium',
                  options: [
                    { value: 'medium', name: 'Medium' },
                    { value: 'high', name: 'High' },
                  ],
                },
              ],
            };
          }
          if (method === 'session/prompt') {
            for (const configOptions of updates) {
              handlers.onNotify('session/update', {
                sessionId,
                update: { sessionUpdate: 'config_option_update', configOptions },
              });
            }
            handlers.onNotify('session/update', {
              sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已完成' } },
            });
            return { stopReason: 'end_turn' };
          }
          throw new Error(`Unexpected RPC: ${method}`);
        },
      };
    });

    const file = require.resolve('../core/antigravity-provider.cjs');
    const previous = require.cache[file];
    delete require.cache[file];
    const { runAntigravity } = require(file);
    mock.mock.restore();
    if (previous) require.cache[file] = previous;
    else delete require.cache[file];

    const patches = [];
    return runAntigravity({
      binary: 'antigravity',
      role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: 'medium' },
      project: dir,
      prompt: '检查配置快照',
      onUpdate: patch => { patches.push(patch); },
    }).then(result => ({ result, patches }));
  }

  await t.test('keeps explicit effort and clears missing model when full snapshot omits model', async sub => {
    const { result, patches } = await runWithUpdates(sub, [[
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: 'high',
        options: [{ value: 'high', name: 'High' }],
      },
    ]]);
    assert.equal(result.model, 'gemini-4-neon');
    assert.equal(result.confirmedModel, null);
    assert.equal(result.confirmedEffort, 'high');
    assert.deepEqual(
      patches.filter(patch => Object.hasOwn(patch, 'confirmedModel') || Object.hasOwn(patch, 'confirmedEffort')),
      [
        {
          sessionId: 'sess-acp-snapshot',
          model: 'gemini-4-neon',
          effort: 'medium',
          confirmedModel: 'gemini-4-neon',
          confirmedEffort: 'medium',
          detail: 'Antigravity 已连接。',
        },
        {
          confirmedModel: null,
          confirmedEffort: 'high',
        },
      ],
    );
  });

  await t.test('clears both confirmed fields when full snapshot is empty', async sub => {
    const { result, patches } = await runWithUpdates(sub, [[]]);
    assert.equal(result.model, 'gemini-4-neon');
    assert.equal(result.confirmedModel, null);
    assert.equal(result.confirmedEffort, null);
    assert.deepEqual(
      patches.at(-2),
      { confirmedModel: null, confirmedEffort: null },
    );
  });

  await t.test('refreshes new model and clears missing effort when full snapshot omits effort', async sub => {
    const { result } = await runWithUpdates(sub, [[
      {
        id: 'model',
        category: 'model',
        currentValue: 'gemini-4-carbon',
        options: [{ value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }],
      },
    ]]);
    assert.equal(result.model, 'gemini-4-carbon');
    assert.equal(result.effort, '');
    assert.equal(result.confirmedModel, 'gemini-4-carbon');
    assert.equal(result.confirmedEffort, null);
  });
});

test('runAntigravity honors pre-prompt config_option_update order and exports final delivery record', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-acp-preprompt-'));
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  function loadMockedAntigravity(sub, rpcHandler) {
    const mock = sub.mock.method(transport, 'openRpc', rpcHandler);
    const file = require.resolve('../core/antigravity-provider.cjs');
    const previous = require.cache[file];
    delete require.cache[file];
    const { runAntigravity } = require(file);
    mock.mock.restore();
    if (previous) require.cache[file] = previous;
    else delete require.cache[file];
    return runAntigravity;
  }

  async function assertExport(sub, scenario, runAntigravity) {
    const store = new Store(path.join(dir, `${scenario.name.replace(/\W+/g, '_')}.sqlite`));
    const engine = new Engine(store, {
      probeTools: async () => [],
      runStep: call => runAntigravity({ ...call, binary: 'antigravity' }),
    });
    sub.after(async () => { await engine.stop(); store.close(); });
    await engine.setProject(dir);
    store.updateRole(scenario.role);
    const ids = await engine.send({ text: '请 @审查员 核对并输出结论。' });
    for (let i = 0; i < 200; i++) {
      const { run } = engine.resolve(ids);
      if (run.state === 'completed' && !engine.active.has(run.id)) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const { run } = engine.resolve(ids);
    assert.equal(run.state, 'completed');
    const step = run.steps[0];
    assert.equal(step.confirmedModel ?? null, scenario.expectedConfirmed.model);
    assert.equal(step.confirmedEffort ?? null, scenario.expectedConfirmed.effort);
    const output = path.join(dir, `${step.id}.md`);
    assert.equal(
      await saveDeliveryRecord(store, { threadId: ids.threadId, runId: run.id, stepId: step.id, attempt: 1 }, async () => ({ filePath: output })),
      true,
    );
    const content = await fs.readFile(output, 'utf8');
    const line = content.split('## 职位执行信息\n\n')[1].split('\n\n## 最终回复原文')[0].trim();
    assert.equal(line, scenario.expectedExport);
  }

  function baseSession(sessionId) {
    return {
      sessionId,
      modes: { availableModes: [{ id: 'default' }, { id: 'plan' }], currentModeId: 'default' },
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'gemini-4-neon',
          options: [
            { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
            { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    };
  }

  for (const scenario of [
    {
      name: 'carbon without effort during set_mode exports matching model and unconfirmed effort',
      role: { id: 'reviewer', name: '审查员', provider: 'antigravity', access: 'read', model: '', effort: '' },
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'gemini-4-carbon', options: [{ value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }] },
      ],
      expectedConfirmed: { model: 'gemini-4-carbon', effort: null },
      expectedExport: '- 审查员 · 第 1 次（首次） · 工具 antigravity · 请求模型 未提供 · 请求思考程度 未提供 · 实际模型 gemini-4-carbon（工具回报） · 实际思考程度 未确认 · 已完成',
    },
    {
      name: 'high without model during set_mode exports explicit effort and unconfirmed model',
      role: { id: 'reviewer', name: '审查员', provider: 'antigravity', access: 'read', model: '', effort: '' },
      configOptions: [
        { id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
      ],
      expectedConfirmed: { model: null, effort: 'high' },
      expectedExport: '- 审查员 · 第 1 次（首次） · 工具 antigravity · 请求模型 未提供 · 请求思考程度 未提供 · 实际模型 未确认 · 实际思考程度 high（工具回报） · 已完成',
    },
    {
      name: 'empty configOptions during set_mode clears both confirmed fields in export',
      role: { id: 'reviewer', name: '审查员', provider: 'antigravity', access: 'read', model: '', effort: '' },
      configOptions: [],
      expectedConfirmed: { model: null, effort: null },
      expectedExport: '- 审查员 · 第 1 次（首次） · 工具 antigravity · 请求模型 未提供 · 请求思考程度 未提供 · 实际模型 未确认 · 实际思考程度 未确认 · 已完成',
    },
  ]) {
    await t.test(scenario.name, async sub => {
      const runAntigravity = loadMockedAntigravity(sub, handlers => {
        const sessionId = 'sess-preprompt-mode';
        return {
          notify() {},
          async close() {},
          async request(method) {
            if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
            if (method === 'session/new') return baseSession(sessionId);
            if (method === 'session/set_mode') {
              handlers.onNotify('session/update', {
                sessionId,
                update: { sessionUpdate: 'config_option_update', configOptions: scenario.configOptions },
              });
              // Later cross-session noise must leave the active session snapshot intact.
              handlers.onNotify('session/update', {
                sessionId: 'other-session',
                update: {
                  sessionUpdate: 'config_option_update',
                  configOptions: [
                    { id: 'model', category: 'model', currentValue: 'wrong-model', options: [] },
                    { id: 'thought_level', category: 'thought_level', currentValue: 'wrong-effort', options: [] },
                  ],
                },
              });
              return {};
            }
            if (method === 'session/prompt') {
              handlers.onNotify('session/update', {
                sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '仅提示前配置更新完成' } },
              });
              return { stopReason: 'end_turn' };
            }
            throw new Error(`Unexpected RPC: ${method}`);
          },
        };
      });

      await assertExport(sub, scenario, runAntigravity);
    });
  }

  for (const scenario of [
    {
      name: 'model confirmation wins over a notification received before its response',
      timing: 'beforeConfigResponse',
      configId: 'model',
      role: { id: 'reviewer', name: '审查员', provider: 'antigravity', access: 'read', model: 'gemini-4-carbon', effort: 'high' },
      expectedConfirmed: { model: 'gemini-4-carbon', effort: 'high' },
      expectedExport: '- 审查员 · 第 1 次（首次） · 工具 antigravity · 请求模型 gemini-4-carbon · 请求思考程度 high · 实际模型 gemini-4-carbon（工具回报） · 实际思考程度 high（工具回报） · 已完成',
    },
    {
      name: 'pre-prompt notification immediately after effort response wins in export',
      timing: 'afterConfigResponse',
      configId: 'thought_level',
      role: { id: 'reviewer', name: '审查员', provider: 'antigravity', access: 'read', model: 'gemini-4-neon', effort: 'low' },
      expectedConfirmed: { model: null, effort: 'high' },
      expectedExport: '- 审查员 · 第 1 次（首次） · 工具 antigravity · 请求模型 gemini-4-neon · 请求思考程度 low · 实际模型 未确认 · 实际思考程度 high（工具回报） · 已完成',
    },
    {
      name: 'notification immediately after prompt response cannot change completed turn export',
      timing: 'afterPromptResponse',
      configId: 'thought_level',
      role: { id: 'reviewer', name: '审查员', provider: 'antigravity', access: 'read', model: 'gemini-4-neon', effort: 'low' },
      expectedConfirmed: { model: 'gemini-4-neon', effort: 'low' },
      expectedExport: '- 审查员 · 第 1 次（首次） · 工具 antigravity · 请求模型 gemini-4-neon · 请求思考程度 low · 实际模型 gemini-4-neon（工具回报） · 实际思考程度 low（工具回报） · 已完成',
    },
  ]) {
    await t.test(scenario.name, async sub => {
      const runAntigravity = loadMockedAntigravity(sub, handlers => {
        const sessionId = 'sess-config-order';
        const session = baseSession(sessionId);
        const [model, effort] = session.configOptions;
        const publishSnapshot = () => handlers.onNotify('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'config_option_update',
            configOptions: [{ ...effort, currentValue: 'high' }],
          },
        });
        return {
          notify() {},
          async close() {},
          async request(method, params, _timeout, _timeoutError, onResponse) {
            if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
            if (method === 'session/new') return session;
            if (method === 'session/set_mode') return {};
            if (method === 'session/set_config_option') {
              assert.equal(params.sessionId, sessionId);
              assert.equal(params.configId, scenario.configId);
              assert.equal(params.value, scenario.configId === 'model' ? scenario.role.model : scenario.role.effort);
              if (scenario.timing === 'beforeConfigResponse') publishSnapshot();
              // Match two messages parsed synchronously from one stdout chunk.
              onResponse();
              if (scenario.timing === 'afterConfigResponse') publishSnapshot();
              return {
                configOptions: [
                  { ...model, currentValue: scenario.role.model },
                  { ...effort, currentValue: scenario.role.effort },
                ],
              };
            }
            if (method === 'session/prompt') {
              handlers.onNotify('session/update', {
                sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '配置顺序检查完成' } },
              });
              onResponse();
              if (scenario.timing === 'afterPromptResponse') publishSnapshot();
              return { stopReason: 'end_turn' };
            }
            throw new Error(`Unexpected RPC: ${method}`);
          },
        };
      });
      await assertExport(sub, scenario, runAntigravity);
    });
  }
});

test('antigravity handshake accepts early and set_mode config_option_update snapshots across new, resumed, and catalogue sessions', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentdeck-acp-handshake-'));
  t.after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  function loadMockedProvider(sub, rpcHandler) {
    const mock = sub.mock.method(transport, 'openRpc', rpcHandler);
    const file = require.resolve('../core/antigravity-provider.cjs');
    const previous = require.cache[file];
    delete require.cache[file];
    const mod = require(file);
    mock.mock.restore();
    if (previous) require.cache[file] = previous;
    else delete require.cache[file];
    return mod;
  }

  function fullConfigOptions(modelValue = 'gemini-4-neon', effortValue = 'medium') {
    return [
      {
        id: 'model',
        category: 'model',
        currentValue: modelValue,
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        currentValue: effortValue,
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
        ],
      },
    ];
  }

  for (const timing of ['beforeSessionResponse', 'afterSessionResponse', 'beforeSetModeResponse']) {
    for (const mode of ['new', 'resume']) {
      await t.test(`${mode} session accepts ${timing} config_option_update and sends prompt`, async sub => {
        const sessionId = `sess-${mode}-${timing}`;
        const requests = [];
        const lifecycle = [];
        const patches = [];
        const { runAntigravity } = loadMockedProvider(sub, handlers => ({
          notify() {},
          async close() {},
          async request(method, params, _timeout, _timeoutError, onResponse) {
            requests.push(method);
            if (method === 'initialize') {
              return {
                protocolVersion: 1,
                agentCapabilities: mode === 'resume' ? { sessionCapabilities: { resume: {} } } : {},
              };
            }
            if (method === 'session/new' || method === 'session/resume') {
              if (timing === 'beforeSessionResponse') {
                handlers.onNotify('session/update', {
                  sessionId: 'other-session',
                  update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('wrong-model', 'low') },
                });
                handlers.onNotify('session/update', {
                  sessionId,
                  update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
                });
              }
              onResponse?.();
              if (timing === 'afterSessionResponse') {
                handlers.onNotify('session/update', {
                  sessionId,
                  update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
                });
                handlers.onNotify('session/update', {
                  sessionId: 'other-session',
                  update: { sessionUpdate: 'config_option_update', configOptions: [] },
                });
              }
              return {
                sessionId,
                modes: { availableModes: [{ id: 'default' }, { id: 'plan' }], currentModeId: 'default' },
              };
            }
            if (method === 'session/set_mode') {
              assert.equal(params.modeId, 'plan');
              if (timing === 'beforeSetModeResponse') {
                handlers.onNotify('session/update', {
                  sessionId: 'other-session',
                  update: { sessionUpdate: 'config_option_update', configOptions: [] },
                });
                handlers.onNotify('session/update', {
                  sessionId,
                  update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
                });
              }
              return {};
            }
            if (method === 'session/prompt') {
              handlers.onNotify('session/update', {
                sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '握手配置正常' } },
              });
              return { stopReason: 'end_turn' };
            }
            throw new Error(`Unexpected RPC: ${method}`);
          },
        }));

        const result = await runAntigravity({
          binary: 'antigravity',
          role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: 'medium' },
          project: dir,
          prompt: '检查握手配置',
          ...(mode === 'resume' ? { sessionId } : {}),
          onUpdate: patch => { patches.push(patch); },
          beforePrompt: info => { lifecycle.push(info); },
        });

        assert.equal(result.text, '握手配置正常');
        assert.equal(result.sessionId, sessionId);
        assert.equal(result.model, 'gemini-4-neon');
        assert.equal(result.effort, 'medium');
        assert.equal(result.confirmedModel, 'gemini-4-neon');
        assert.equal(result.confirmedEffort, 'medium');
        assert.deepEqual(lifecycle, [{ sessionId, model: 'gemini-4-neon', effort: 'medium' }]);
        assert.ok(requests.includes('session/prompt'));
        assert.ok(!requests.includes('session/set_config_option'));
        assert.deepEqual(
          patches.find(patch => patch.detail === 'Antigravity 已连接。'),
          {
            sessionId,
            model: 'gemini-4-neon',
            effort: 'medium',
            confirmedModel: 'gemini-4-neon',
            confirmedEffort: 'medium',
            detail: 'Antigravity 已连接。',
          },
        );
      });
    }
  }

  await t.test('ignores mismatched session updates and fails without prompt when target has no config', async sub => {
    const requests = [];
    const { runAntigravity } = loadMockedProvider(sub, handlers => ({
      notify() {},
      async close() {},
      async request(method, _params, _timeout, _timeoutError, onResponse) {
        requests.push(method);
        if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
        if (method === 'session/new') {
          handlers.onNotify('session/update', {
            sessionId: 'other-before',
            update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
          });
          onResponse?.();
          handlers.onNotify('session/update', {
            sessionId: 'other-after',
            update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
          });
          return {
            sessionId: 'sess-target',
            modes: { availableModes: [{ id: 'plan' }], currentModeId: 'plan' },
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    }));

    await assert.rejects(
      runAntigravity({
        binary: 'antigravity',
        role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: 'medium' },
        project: dir,
        prompt: '不应发送',
        onUpdate() {},
      }),
      error => {
        assert.match(error.message, /未返回可选模型目录/);
        assert.equal(providerFailure(error).kind, 'model');
        return true;
      },
    );
    assert.deepEqual(requests, ['initialize', 'session/new']);
  });

  await t.test('preserves wire-order clear semantics when session/new returns explicit [] after early update', async sub => {
    const requests = [];
    const { runAntigravity } = loadMockedProvider(sub, handlers => ({
      notify() {},
      async close() {},
      async request(method, _params, _timeout, _timeoutError, onResponse) {
        requests.push(method);
        if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
        if (method === 'session/new') {
          handlers.onNotify('session/update', {
            sessionId: 'sess-clear-response',
            update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
          });
          onResponse?.();
          return {
            sessionId: 'sess-clear-response',
            modes: { availableModes: [{ id: 'plan' }], currentModeId: 'plan' },
            configOptions: [],
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    }));

    await assert.rejects(
      runAntigravity({
        binary: 'antigravity',
        role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: 'medium' },
        project: dir,
        prompt: '不应发送',
        onUpdate() {},
      }),
      /未返回可选模型目录/,
    );
    assert.deepEqual(requests, ['initialize', 'session/new']);
  });

  await t.test('rejects requested model when set_mode config_option_update explicitly clears config', async sub => {
    const requests = [];
    const { runAntigravity } = loadMockedProvider(sub, handlers => ({
      notify() {},
      async close() {},
      async request(method) {
        requests.push(method);
        if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
        if (method === 'session/new') {
          return {
            sessionId: 'sess-clear-setmode',
            modes: { availableModes: [{ id: 'default' }, { id: 'plan' }], currentModeId: 'default' },
            configOptions: fullConfigOptions('gemini-4-neon', 'medium'),
          };
        }
        if (method === 'session/set_mode') {
          handlers.onNotify('session/update', {
            sessionId: 'sess-clear-setmode',
            update: { sessionUpdate: 'config_option_update', configOptions: [] },
          });
          return {};
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    }));

    await assert.rejects(
      runAntigravity({
        binary: 'antigravity',
        role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: 'medium' },
        project: dir,
        prompt: '不应发送',
        onUpdate() {},
      }),
      /未返回可选模型目录/,
    );
    assert.deepEqual(requests, ['initialize', 'session/new', 'session/set_mode']);
  });

  await t.test('allows unconfigured session when role requests no model or effort', async sub => {
    const { runAntigravity } = loadMockedProvider(sub, handlers => ({
      notify() {},
      async close() {},
      async request(method) {
        if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
        if (method === 'session/new') {
          return {
            sessionId: 'sess-no-config',
            modes: { availableModes: [{ id: 'plan' }], currentModeId: 'plan' },
          };
        }
        if (method === 'session/prompt') {
          handlers.onNotify('session/update', {
            sessionId: 'sess-no-config',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '无配置执行完成' } },
          });
          return { stopReason: 'end_turn' };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    }));

    const result = await runAntigravity({
      binary: 'antigravity',
      role: { id: 'reviewer', name: '审查员', access: 'read', model: '', effort: '' },
      project: dir,
      prompt: '执行',
      onUpdate() {},
    });
    assert.equal(result.text, '无配置执行完成');
    assert.equal(result.model, '');
    assert.equal(result.effort, '');
    assert.equal(result.confirmedModel, null);
    assert.equal(result.confirmedEffort, null);
  });

  await t.test('listAntigravityModels accepts early and post-response config_option_update and ignores wrong session', async sub => {
    for (const timing of ['beforeSessionResponse', 'afterSessionResponse']) {
      await sub.test(timing, async nested => {
        const { listAntigravityModels } = loadMockedProvider(nested, handlers => ({
          notify() {},
          async close() {},
          async request(method, params, _timeout, _timeoutError, onResponse) {
            if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
            if (method === 'session/new') {
              if (timing === 'beforeSessionResponse') {
                handlers.onNotify('session/update', {
                  sessionId: 'wrong-catalogue',
                  update: { sessionUpdate: 'config_option_update', configOptions: [] },
                });
                handlers.onNotify('session/update', {
                  sessionId: 'sess-catalogue',
                  update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
                });
              }
              onResponse?.();
              if (timing === 'afterSessionResponse') {
                handlers.onNotify('session/update', {
                  sessionId: 'sess-catalogue',
                  update: { sessionUpdate: 'config_option_update', configOptions: fullConfigOptions('gemini-4-neon', 'medium') },
                });
                handlers.onNotify('session/update', {
                  sessionId: 'wrong-catalogue',
                  update: { sessionUpdate: 'config_option_update', configOptions: [] },
                });
              }
              return { sessionId: 'sess-catalogue' };
            }
            if (method === 'session/set_config_option') {
              assert.equal(params.sessionId, 'sess-catalogue');
              return { configOptions: fullConfigOptions(params.value, params.value === 'gemini-4-carbon' ? 'high' : 'medium') };
            }
            throw new Error(`Unexpected RPC: ${method}`);
          },
        }));

        const result = await listAntigravityModels({ binary: 'antigravity', project: dir });
        assert.equal(result.defaultModel, 'gemini-4-neon');
        assert.equal(result.defaultEffort, 'medium');
        assert.deepEqual(
          result.models.map(item => ({ id: item.id, efforts: item.efforts })),
          [
            { id: 'gemini-4-neon', efforts: ['low', 'medium', 'high'] },
            { id: 'gemini-4-carbon', efforts: ['low', 'medium', 'high'] },
          ],
        );
      });
    }
  });

  await t.test('applies legacy session/set_model result when session/new returns thought_level configOptions and legacy models', async sub => {
    const requests = [];
    const patches = [];
    const lifecycle = [];
    const { runAntigravity } = loadMockedProvider(sub, handlers => ({
      notify() {},
      async close() {},
      async request(method, params) {
        requests.push({ method, params });
        if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
        if (method === 'session/new') {
          return {
            sessionId: 'sess-legacy-set-model',
            modes: { availableModes: [{ id: 'plan' }], currentModeId: 'plan' },
            configOptions: [
              {
                id: 'thought_level',
                category: 'thought_level',
                currentValue: 'medium',
                options: [
                  { value: 'medium', name: 'Medium' },
                  { value: 'high', name: 'High' },
                ],
              },
            ],
            models: {
              currentModelId: 'gemini-4-carbon',
              availableModels: [
                { modelId: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
                { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' },
              ],
            },
          };
        }
        if (method === 'session/set_model') {
          assert.equal(params.modelId, 'gemini-4-neon');
          return {};
        }
        if (method === 'session/prompt') {
          handlers.onNotify('session/update', {
            sessionId: 'sess-legacy-set-model',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '旧模型切换完成' } },
          });
          return { stopReason: 'end_turn' };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    }));

    const result = await runAntigravity({
      binary: 'antigravity',
      role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: 'medium' },
      project: dir,
      prompt: '检查旧模型切换',
      onUpdate: patch => { patches.push(patch); },
      beforePrompt: info => { lifecycle.push(info); },
    });

    assert.equal(result.text, '旧模型切换完成');
    assert.equal(result.model, 'gemini-4-neon');
    assert.equal(result.effort, 'medium');
    assert.equal(result.confirmedModel, null);
    assert.equal(result.confirmedEffort, 'medium');
    assert.deepEqual(lifecycle, [{ sessionId: 'sess-legacy-set-model', model: 'gemini-4-neon', effort: 'medium' }]);
    assert.deepEqual(
      patches.find(patch => patch.detail === 'Antigravity 已连接。'),
      {
        sessionId: 'sess-legacy-set-model',
        model: 'gemini-4-neon',
        effort: 'medium',
        confirmedModel: null,
        confirmedEffort: 'medium',
        detail: 'Antigravity 已连接。',
      },
    );
    assert.deepEqual(requests.map(req => req.method), ['initialize', 'session/new', 'session/set_model', 'session/prompt']);
  });

  await t.test('preserves newer session/new legacy models after earlier thought_level-only config_option_update', async sub => {
    const requests = [];
    const { runAntigravity } = loadMockedProvider(sub, handlers => ({
      notify() {},
      async close() {},
      async request(method, _params, _timeout, _timeoutError, onResponse) {
        requests.push(method);
        if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
        if (method === 'session/new') {
          handlers.onNotify('session/update', {
            sessionId: 'other-session',
            update: { sessionUpdate: 'config_option_update', configOptions: [] },
          });
          handlers.onNotify('session/update', {
            sessionId: 'sess-early-effort-legacy-models',
            update: {
              sessionUpdate: 'config_option_update',
              configOptions: [
                {
                  id: 'thought_level',
                  category: 'thought_level',
                  currentValue: 'medium',
                  options: [{ value: 'medium', name: 'Medium' }],
                },
              ],
            },
          });
          onResponse?.();
          return {
            sessionId: 'sess-early-effort-legacy-models',
            modes: { availableModes: [{ id: 'plan' }], currentModeId: 'plan' },
            models: {
              currentModelId: 'gemini-4-neon',
              availableModels: [{ modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' }],
            },
          };
        }
        if (method === 'session/prompt') {
          handlers.onNotify('session/update', {
            sessionId: 'sess-early-effort-legacy-models',
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '旧模型目录保留成功' } },
          });
          return { stopReason: 'end_turn' };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    }));

    const result = await runAntigravity({
      binary: 'antigravity',
      role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: '' },
      project: dir,
      prompt: '检查较晚响应的旧模型目录',
      onUpdate() {},
    });

    assert.equal(result.text, '旧模型目录保留成功');
    assert.equal(result.model, 'gemini-4-neon');
    assert.equal(result.effort, 'medium');
    assert.equal(result.confirmedModel, 'gemini-4-neon');
    assert.equal(result.confirmedEffort, 'medium');
    assert.deepEqual(requests, ['initialize', 'session/new', 'session/prompt']);
  });

  await t.test('surfaces structured modelSelectionFailure for round-336 empty catalog without sending prompt', async sub => {
    const requests = [];
    const { runAntigravity } = loadMockedProvider(sub, () => ({
      notify() {},
      async close() {},
      async request(method) {
        requests.push(method);
        if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: {} };
        if (method === 'session/new') {
          return {
            sessionId: 'sess-round-336',
            modes: { availableModes: [{ id: 'plan' }], currentModeId: 'plan' },
            configOptions: [],
          };
        }
        throw new Error(`Unexpected RPC: ${method}`);
      },
    }));

    let caught;
    await assert.rejects(
      runAntigravity({
        binary: 'antigravity',
        role: { id: 'reviewer', name: '审查员', access: 'read', model: 'gemini-4-neon', effort: '' },
        project: dir,
        prompt: 'round 336 shape',
        onUpdate() {},
      }),
      error => {
        caught = error;
        return true;
      },
    );

    assert.deepEqual(requests, ['initialize', 'session/new']);
    assert.deepEqual(caught.modelSelectionFailure, {
      category: 'session-model-unconfirmed',
      requestedModel: 'gemini-4-neon',
      confirmedModel: '',
      catalogReturned: false,
      catalogCount: 0,
    });
    const failure = providerFailure(caught);
    assert.equal(failure.kind, 'model');
    assert.equal(failure.title, '会话尚未确认模型');
    assert.equal(failure.modelFailure?.badgeLabel, '目录缺失');
    assert.match(failure.hint, /未返回可选模型目录/);
    assert.match(failure.hint, /gemini-4-neon/);
  });

  await t.test('distinguishes catalog missing, model not in catalog, effort unconfirmed, effort not in catalog, and legacy errors', async () => {
    const rpc = makeRpc();

    // 1. Confirmed model + empty catalog
    await assert.rejects(
      selectModel(rpc, {
        sessionId: 's1',
        configOptions: [{ id: 'model', category: 'model', currentValue: 'gemini-4-pro', options: [] }],
      }, 'gemini-4-neon', ''),
      err => {
        const failure = providerFailure(err);
        assert.equal(failure.kind, 'model');
        assert.equal(failure.title, '会话尚未确认所选模型');
        assert.equal(failure.modelFailure?.badgeLabel, '目录缺失');
        assert.match(failure.hint, /gemini-4-pro/);
        assert.match(failure.hint, /gemini-4-neon/);
        return true;
      },
    );

    // 2. Non-empty catalog without requested model
    await assert.rejects(
      selectModel(rpc, {
        sessionId: 's2',
        configOptions: [{
          id: 'model',
          category: 'model',
          currentValue: 'gemini-4-pro',
          options: [{ value: 'gemini-4-pro', name: 'Gemini 4 Pro' }],
        }],
      }, 'gemini-4-neon', ''),
      err => {
        const failure = providerFailure(err);
        assert.equal(failure.kind, 'model');
        assert.equal(failure.title, '所选模型不在当前目录中');
        assert.equal(failure.modelFailure?.badgeLabel, '目录不支持');
        assert.match(failure.hint, /gemini-4-neon/);
        assert.match(failure.hint, /gemini-4-pro/);
        return true;
      },
    );

    // 3. Model confirmed, effort not reported / empty effort catalog
    await assert.rejects(
      selectModel(rpc, {
        sessionId: 's3',
        configOptions: [
          { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [] },
          { id: 'thought_level', category: 'thought_level', currentValue: '', options: [] },
        ],
      }, 'gemini-4-neon', 'medium'),
      err => {
        const failure = providerFailure(err);
        assert.equal(failure.kind, 'model');
        assert.equal(failure.title, '模型已确认，档位未回报');
        assert.equal(failure.modelFailure?.badgeLabel, '档位未确认');
        assert.match(failure.hint, /gemini-4-neon/);
        assert.match(failure.hint, /medium/);
        return true;
      },
    );

    // 4. Model confirmed, non-empty effort catalog without requested effort
    await assert.rejects(
      selectModel(rpc, {
        sessionId: 's4',
        configOptions: [
          { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [] },
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: 'low',
            options: [{ value: 'low', name: 'Low' }],
          },
        ],
      }, 'gemini-4-neon', 'high'),
      err => {
        const failure = providerFailure(err);
        assert.equal(failure.kind, 'model');
        assert.equal(failure.title, '所选档位不在当前目录中');
        assert.equal(failure.modelFailure?.badgeLabel, '档位不支持');
        assert.match(failure.hint, /gemini-4-neon/);
        assert.match(failure.hint, /high/);
        return true;
      },
    );

    // 5. Effort catalog returned, but session/set_config_option kept previous effort
    const unconfirmedEffortRpc = makeRpc(() => ({
      configOptions: [
        { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
        {
          id: 'thought_level',
          category: 'thought_level',
          currentValue: 'low',
          options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
        },
      ],
    }));
    await assert.rejects(
      selectModel(unconfirmedEffortRpc, {
        sessionId: 's5',
        configOptions: [
          { id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: 'low',
            options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
          },
        ],
      }, 'gemini-4-neon', 'high'),
      err => {
        const failure = providerFailure(err);
        assert.equal(failure.kind, 'model');
        assert.equal(failure.title, '模型已确认，档位未确认');
        assert.equal(failure.modelFailure?.badgeLabel, '档位未确认');
        assert.doesNotMatch(failure.hint, /未返回可选档位目录/);
        assert.match(failure.hint, /未确认切换至 high/);
        assert.match(failure.hint, /low/);
        return true;
      },
    );

    // 6. Legacy model variant conflicts with requested effort before model is confirmed
    await assert.rejects(
      selectModel(rpc, {
        sessionId: 's6',
        configOptions: [
          { id: 'model', category: 'model', currentValue: '', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
        ],
        models: {
          currentModelId: '',
          availableModels: [{ modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon High' }],
        },
      }, 'gemini-4-neon-high', 'low'),
      err => {
        const failure = providerFailure(err);
        assert.equal(failure.kind, 'model');
        assert.equal(failure.title, '所选档位与历史模型变体不一致');
        assert.equal(failure.modelFailure?.badgeLabel, '档位冲突');
        assert.doesNotMatch(failure.hint, /已确认/);
        assert.match(failure.hint, /gemini-4-neon-high/);
        return true;
      },
    );

    await assert.rejects(selectModel(rpc, { sessionId: 'keyword' }, 'gemini-quota-preview', ''), error => {
      const failure = providerFailure(error);
      assert.equal(failure.kind, 'model');
      assert.equal(failure.modelFailure.category, 'session-model-unconfirmed');
      return true;
    });
    const quotaWarning = '⚠️ Individual quota reached. Please upgrade your subscription to increase your limits.';
    assert.equal(providerFailure(new Error(quotaWarning)).kind, 'quota');

    await assert.rejects(selectModel(rpc, {
      sessionId: 'no-current-model',
      configOptions: [{ id: 'model', category: 'model', currentValue: '',
        options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] }],
    }, '', 'medium'), error => {
      const failure = providerFailure(error);
      assert.equal(failure.modelFailure.category, 'session-model-unconfirmed');
      assert.equal(failure.modelFailure.catalogReturned, true);
      assert.match(failure.hint, /尚未确认当前模型/);
      return true;
    });

    // Legacy unstructured error keeps original prompt.
    const legacy = providerFailure(new Error('Unknown model selected'));
    assert.deepEqual(legacy, {
      kind: 'model',
      title: '当前模型不可用',
      hint: '刷新本机模型目录，选择账号实际可用的模型后再试。',
    });
  });
});
