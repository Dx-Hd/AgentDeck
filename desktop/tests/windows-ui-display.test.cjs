'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  parseDisplayConfig,
  resolveTargetDisplay,
  computeDisplayBounds,
  applyWindowIsolation,
  installElectronDisplayHook,
} = require('./fixtures/windows-ui-display.cjs');

function fakeWindow(initial = { x: 0, y: 0, width: 1000, height: 700 }) {
  let bounds = { ...initial };
  const calls = [];
  return {
    calls,
    getBounds: () => ({ ...bounds }),
    getSize: () => [bounds.width, bounds.height],
    setBounds: next => {
      bounds = { ...next };
      calls.push(['setBounds', { ...next }]);
    },
    setPosition: (x, y) => {
      bounds = { ...bounds, x, y };
      calls.push(['setPosition', x, y]);
    },
    setSize: (width, height) => {
      bounds = { ...bounds, width, height };
      calls.push(['setSize', width, height]);
    },
    setFocusable: value => calls.push(['setFocusable', value]),
    show: () => calls.push(['show']),
    showInactive: () => calls.push(['showInactive']),
    focus: () => calls.push(['focus']),
    center: () => calls.push(['center']),
  };
}

function fakeApp() {
  const listeners = new Map();
  const calls = [];
  return {
    calls,
    whenReady: () => Promise.resolve(),
    focus: () => calls.push(['app.focus']),
    on: (event, handler) => {
      const list = listeners.get(event) || [];
      list.push(handler);
      listeners.set(event, list);
    },
    emit: (event, ...args) => {
      for (const handler of listeners.get(event) || []) handler(...args);
    },
  };
}

test('buildDisplayTestEnv injects preload without clobbering NODE_OPTIONS and handles paths with spaces', async () => {
  const { buildDisplayTestEnv } = await import('../scripts/test-windows-ui.mjs');
  const spaced = 'D:\\My Workspace\\AgentDeck Windows\\desktop\\tests\\fixtures\\windows-ui-display.cjs';

  const unchanged = buildDisplayTestEnv({ NODE_OPTIONS: '--max-old-space-size=4096' }, spaced);
  assert.equal(unchanged.NODE_OPTIONS, '--max-old-space-size=4096');

  const withDisplay = buildDisplayTestEnv({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    NODE_OPTIONS: '--max-old-space-size=4096',
  }, spaced);
  assert.equal(
    withDisplay.NODE_OPTIONS,
    '--max-old-space-size=4096 --require "D:/My Workspace/AgentDeck Windows/desktop/tests/fixtures/windows-ui-display.cjs"',
  );

  const withFocusOnly = buildDisplayTestEnv({ AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1' }, spaced);
  assert.equal(
    withFocusOnly.NODE_OPTIONS,
    '--require "D:/My Workspace/AgentDeck Windows/desktop/tests/fixtures/windows-ui-display.cjs"',
  );

  const nativeFocus = buildDisplayTestEnv({
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_NATIVE_FOCUS: '1',
  }, spaced);
  assert.equal(nativeFocus.NODE_OPTIONS, undefined);
});

test('selects the specified display workArea, clamps oversized windows, and preserves center()', () => {
  const screen = {
    getAllDisplays: () => [
      { id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
      { id: 413813444, workArea: { x: 1920, y: 40, width: 1600, height: 900 } },
    ],
  };
  const config = parseDisplayConfig({ AGENTDECK_UI_TEST_DISPLAY_ID: '413813444' });
  assert.deepEqual(config, { displayId: 413813444, preserveFocus: false, nativeFocus: false, active: true });

  const win = fakeWindow({ x: 50, y: 50, width: 1800, height: 1000 });
  const app = fakeApp();
  applyWindowIsolation(win, { screen, app, config });

  assert.deepEqual(win.getBounds(), { x: 1920, y: 40, width: 1600, height: 900 });
  win.center();
  assert.deepEqual(win.getBounds(), { x: 1920, y: 40, width: 1600, height: 900 });
  win.setSize(1500, 850);
  assert.deepEqual(win.getBounds(), { x: 1970, y: 65, width: 1500, height: 850 });

  assert.deepEqual(
    computeDisplayBounds({ width: 800, height: 600 }, { x: 1920, y: 0, width: 1920, height: 1040 }),
    { x: 2480, y: 220, width: 800, height: 600 },
  );
});

test('reapplies bounds when moving to a monitor with a different DPI changes the window size', () => {
  const screen = { getAllDisplays: () => [{ id: 2, workArea: { x: 2560, y: 7, width: 1708, height: 1068 } }] };
  const config = parseDisplayConfig({ AGENTDECK_UI_TEST_DISPLAY_ID: '2' });
  let bounds = { x: 0, y: 0, width: 1340, height: 870 };
  const calls = [];
  const win = {
    getBounds: () => ({ ...bounds }),
    setBounds: next => {
      calls.push({ ...next });
      bounds = calls.length === 1 ? { ...next, width: 2010, height: 1305 } : { ...next };
    },
  };
  applyWindowIsolation(win, { screen, app: fakeApp(), config });
  assert.equal(calls.length, 2);
  assert.deepEqual(bounds, { x: 2744, y: 106, width: 1340, height: 870 });
});

test('corrects native DPI rounding while keeping a requested test size on the target display', () => {
  const screen = { getAllDisplays: () => [{ id: 2, workArea: { x: 2560, y: 7, width: 1708, height: 1068 } }] };
  let bounds = { x: 0, y: 0, width: 1000, height: 700 };
  const requests = [];
  const win = {
    getBounds: () => ({ ...bounds }),
    getSize: () => [bounds.width, bounds.height],
    setBounds: next => { bounds = { ...next }; },
    setPosition: (x, y) => { bounds = { ...bounds, x, y }; },
    setSize: (width, height) => {
      requests.push([width, height]);
      bounds = { ...bounds, width: width + 1, height };
    },
  };
  applyWindowIsolation(win, { screen, app: fakeApp(), config: parseDisplayConfig({ AGENTDECK_UI_TEST_DISPLAY_ID: '2' }) });
  win.setSize(850, 700);
  assert.deepEqual(requests, [[850, 700], [849, 700]]);
  assert.deepEqual(win.getSize(), [850, 700]);
  assert.equal(win.getBounds().x >= 2560, true);
});

test('fails explicitly when the specified display does not exist or is invalid', async () => {
  const screen = {
    getAllDisplays: () => [{ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1040 } }],
  };
  assert.throws(() => parseDisplayConfig({ AGENTDECK_UI_TEST_DISPLAY_ID: 'not-a-number' }), /无效的测试显示器编号/);
  assert.throws(() => resolveTargetDisplay(screen, 413813444), /找不到指定的测试显示器 413813444.*1/);
  const tooSmall = fakeWindow();
  tooSmall.getMinimumSize = () => [2000, 1200];
  assert.throws(() => applyWindowIsolation(tooSmall, {
    screen, app: fakeApp(), config: parseDisplayConfig({ AGENTDECK_UI_TEST_DISPLAY_ID: '1' }),
  }), /太小/);

  const failures = [];
  const app = fakeApp();
  installElectronDisplayHook({
    electron: { app, screen },
    env: { AGENTDECK_UI_TEST_DISPLAY_ID: '413813444' },
    onFatal: error => failures.push(error),
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(failures.length, 1);
  assert.match(failures[0].message, /找不到指定的测试显示器 413813444/);
});

test('focus preservation uses showInactive and suppresses focus without affecting native focus mode', () => {
  const screen = {
    getAllDisplays: () => [{ id: 413813444, workArea: { x: 1920, y: 0, width: 1920, height: 1040 } }],
  };
  const app = fakeApp();
  const win = fakeWindow({ width: 800, height: 600 });

  installElectronDisplayHook({
    electron: { app, screen },
    env: { AGENTDECK_UI_TEST_DISPLAY_ID: '413813444', AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1' },
  });
  app.emit('browser-window-created', {}, win);
  win.show();
  win.focus();
  app.focus();
  assert.deepEqual(win.calls, [
    ['setBounds', { x: 2480, y: 220, width: 800, height: 600 }],
    ['setFocusable', false],
    ['showInactive'],
  ]);
  assert.deepEqual(app.calls, []);

  const nativeApp = fakeApp();
  const nativeWin = fakeWindow({ width: 800, height: 600 });
  installElectronDisplayHook({
    electron: { app: nativeApp, screen },
    env: {
      AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
      AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
      AGENTDECK_UI_TEST_NATIVE_FOCUS: '1',
    },
  });
  nativeApp.emit('browser-window-created', {}, nativeWin);
  nativeWin.show();
  nativeWin.focus();
  nativeApp.focus();
  assert.deepEqual(nativeWin.calls, [
    ['setBounds', { x: 2480, y: 220, width: 800, height: 600 }],
    ['show'],
    ['focus'],
  ]);
  assert.deepEqual(nativeApp.calls, [['app.focus']]);
});
