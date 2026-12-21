'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { Store } = require('../core/store.cjs');
const { createLabsPreferences, isFreshProfile, SETTING_KEY } = require('../core/labs-preferences.cjs');
const { workbenchFeatures } = require('../core/workbench-features.cjs');

async function makeTempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'agentdeck-m4-labs-'));
}

test('fresh profile initializes labs toggles to false and persists them across later activity', async () => {
  const dir = await makeTempDir();
  const dbPath = path.join(dir, 'workspace.sqlite');
  let store = new Store(dbPath);
  try {
    assert.equal(isFreshProfile(store, {}), true);
    const labs = createLabsPreferences(store, {});
    assert.deepEqual(labs.initialize(), { deviceCollaboration: false, longGoals: false });
    assert.deepEqual(store.settings.get(SETTING_KEY), { deviceCollaboration: false, longGoals: false });

    // Adding a project or thread afterwards must not flip previously persisted toggles.
    store.set('project', dir);
    store.save({ id: 't1', project: dir, title: 'first', createdAt: 1, updatedAt: 1, runs: [] });
  } finally {
    store.close();
  }

  store = new Store(dbPath);
  try {
    const labs = createLabsPreferences(store, {});
    assert.deepEqual(labs.initialize(), { deviceCollaboration: false, longGoals: false });
    assert.deepEqual(labs.read(), { deviceCollaboration: false, longGoals: false });
  } finally {
    store.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('existing profiles with project, threads, teams, automations, relay states, or trial flags preserve labs enabled', async () => {
  const cases = [
    ['project', store => store.set('project', 'C:\\repo'), {}],
    ['threads', store => store.save({ id: 't1', project: 'C:\\repo', title: 'old', createdAt: 1, updatedAt: 1, runs: [] }), {}],
    ['projectTeamsV1', store => store.set('projectTeamsV1', { 'c:\\repo': { roleIds: ['developer'] } }), {}],
    ['automations.v1', store => store.set('automations.v1', [{ id: 'a1' }]), {}],
    ['relayStates', () => {}, { relayStates: { 'c:\\repo': { state: 'holding' } } }],
    ['nightPower', () => {}, { nightPower: { active: true } }],
    ['handoffTrial', () => {}, { features: { handoff: true } }],
    ['mobileTrial', () => {}, { features: { mobile: true } }],
  ];

  for (const [label, seed, context] of cases) {
    const dir = await makeTempDir();
    const store = new Store(path.join(dir, 'workspace.sqlite'));
    try {
      seed(store);
      assert.equal(isFreshProfile(store, context), false, `expected ${label} not fresh`);
      const labs = createLabsPreferences(store, context);
      assert.deepEqual(labs.initialize(), { deviceCollaboration: true, longGoals: true }, `expected ${label} enabled`);
    } finally {
      store.close();
      await fsp.rm(dir, { recursive: true, force: true });
    }
  }
});

test('save validates input, updates individual toggles, and never alters workbenchFeatures', async () => {
  const dir = await makeTempDir();
  const store = new Store(path.join(dir, 'workspace.sqlite'));
  try {
    const labs = createLabsPreferences(store, {});
    labs.initialize();
    assert.deepEqual(labs.save({ deviceCollaboration: true }), { deviceCollaboration: true, longGoals: false });
    assert.deepEqual(labs.save({ longGoals: true }), { deviceCollaboration: true, longGoals: true });
    assert.throws(() => labs.save(null), /无效/);
    assert.throws(() => labs.save([]), /无效/);
    assert.throws(() => labs.save({ unknownFlag: true }), /不支持/);
    assert.throws(() => labs.save({ deviceCollaboration: 'yes' }), /布尔值/);

    const daily = path.join(dir, 'daily');
    const before = workbenchFeatures(daily, daily, {});
    labs.save({ deviceCollaboration: false, longGoals: false });
    const after = workbenchFeatures(daily, daily, {});
    assert.deepEqual(after, before);
  } finally {
    store.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
