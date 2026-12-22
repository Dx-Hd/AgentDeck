'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { rightDisplay, selfDevelopmentTest } = require('../core/self-development.cjs');

const display = (id, x) => ({ id, bounds: { x, width: 1600 } });
const monitor = (...others) => ({
  getPrimaryDisplay: () => display(10, 0),
  getAllDisplays: () => [display(10, 0), ...others],
});

test('self-development never uses the primary, a left monitor or an ambiguous layout', () => {
  for (const layout of [monitor(), monitor(display(2, -1600)), monitor(display(3, 1400)),
    monitor(display(3, 1600), display(4, 3200))]) {
    assert.throws(() => rightDisplay(layout), /右侧副屏/);
  }
  assert.equal(rightDisplay(monitor(display(2, -1600), display(3, 1600))), '3');
});

test('only enrolled workspaces get focus protection and the full review time budget', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-test-policy-'));
  const original = process.env.LOCALAPPDATA;
  t.after(() => {
    if (original === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = original;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  process.env.LOCALAPPDATA = dir;
  const root = path.join(dir, 'source');
  const screen = monitor(display(11, 1600));
  assert.equal(selfDevelopmentTest(root, 'npm:test:review', screen), null);
  fs.mkdirSync(path.join(dir, 'AgentDeck'));
  fs.writeFileSync(path.join(dir, 'AgentDeck', 'self-development.json'), JSON.stringify({ projects: [root] }));
  assert.equal(selfDevelopmentTest(root + '-other', 'npm:test:review', screen), null);
  assert.equal(selfDevelopmentTest(root, 'npm:test:custom', screen), null);
  assert.throws(() => selfDevelopmentTest(root, 'npm:test:review', monitor()), /右侧副屏/);
  for (const id of ['npm:test:review', 'npm:test:windows-ui']) {
    const { env, timeoutMs } = selfDevelopmentTest(root, id, screen);
    assert.equal(env.AGENTDECK_UI_TEST_DISPLAY_ID, '11');
    assert.equal(env.AGENTDECK_UI_TEST_PRESERVE_FOCUS, '1');
    assert.equal(env.AGENTDECK_UI_TEST_NATIVE_FOCUS, '0');
    assert.equal(env.AGENTDECK_UI_TEST_PRIMARY, '0');
    assert.equal(env.AGENTDECK_REVIEW_SERIAL_PHASES, '1');
    assert.ok(timeoutMs > 300_000);
  }
});
