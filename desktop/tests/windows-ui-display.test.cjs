'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  assertTestDisplay,
  parseDisplayConfig,
  resolveTargetDisplay,
  resolveInactiveDisplayId,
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

test('primary screen mode requires an explicit matching ID without fallback or native focus', async () => {
  const { buildDisplayTestEnv, resolveParallelGroupCount } = await import('../scripts/test-windows-ui.mjs');
  const env = { AGENTDECK_UI_TEST_PRIMARY: '1', AGENTDECK_UI_TEST_DISPLAY_ID: '7' };
  const primary = { id: 7, bounds: { x: 0, y: 0, width: 1200, height: 900 } };
  const right = { id: 8, bounds: { ...primary.bounds, x: 1200 } };
  const layout = { primary, displays: [primary, right] };
  assert.throws(() => buildDisplayTestEnv({ AGENTDECK_UI_TEST_PRIMARY: '1' }), /指定显示器编号/);
  assert.throws(() => buildDisplayTestEnv({ ...env, AGENTDECK_UI_TEST_NATIVE_FOCUS: '1' }), /原生焦点/);
  const active = buildDisplayTestEnv(env);
  assert.equal(active.AGENTDECK_UI_TEST_PRESERVE_FOCUS, '1');
  assert.equal(resolveParallelGroupCount(active, 'win32'), 1);
  assert.equal(resolveInactiveDisplayId(layout, 7, true), 7);
  for (const id of [null, 8, 9]) {
    assert.throws(() => resolveInactiveDisplayId(layout, id, true), /主屏/);
  }
});

test('smoke checks distinguish strict primary coordinates from both right-screen policies', () => {
  const old = { ...process.env };
  const primary = { id: 7, bounds: { x: 0, y: 0, width: 1920 } };
  const right = { id: 8, bounds: { x: 1600, y: 0 } };
  try {
    process.env.AGENTDECK_UI_TEST_PRIMARY = '1';
    process.env.AGENTDECK_UI_TEST_DISPLAY_ID = '7';
    delete process.env.AGENTDECK_UI_TEST_NATIVE_FOCUS;
    assertTestDisplay(primary, primary, { fullRight: true });
    assert.throws(() => assertTestDisplay(right, primary), /主屏/);
    assert.throws(() => assertTestDisplay({ id: 7, bounds: { x: 0, y: 1 } }, primary), /主屏/);
    process.env.AGENTDECK_UI_TEST_DISPLAY_ID = '9';
    assert.throws(() => assertTestDisplay(primary, primary), /主屏/);
    delete process.env.AGENTDECK_UI_TEST_PRIMARY;
    assert.throws(() => assertTestDisplay(primary, primary), /右侧/);
    assertTestDisplay(right, primary);
    assert.throws(() => assertTestDisplay(right, primary, { fullRight: true }), /右侧/);
    right.bounds.x = 1920;
    assertTestDisplay(right, primary, { fullRight: true });
  } finally {
    for (const key of ['AGENTDECK_UI_TEST_PRIMARY', 'AGENTDECK_UI_TEST_DISPLAY_ID', 'AGENTDECK_UI_TEST_NATIVE_FOCUS']) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  }
});

test('changing the primary while a hidden window waits fails even before show', async () => {
  const app = fakeApp(), failures = [], screen = fakeApp();
  const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
  const target = { id: 7, bounds, workArea: bounds };
  screen.getAllDisplays = () => [target];
  screen.getPrimaryDisplay = () => target;
  installElectronDisplayHook({
    electron: { app, screen }, onFatal: error => failures.push(error),
    env: { AGENTDECK_UI_TEST_PRIMARY: '1', AGENTDECK_UI_TEST_DISPLAY_ID: '7' },
  });
  await app.whenReady();
  const win = fakeWindow();
  app.emit('browser-window-created', {}, win);
  win.show();
  assert.deepEqual(win.calls.at(-1), ['showInactive']);
  assert.deepEqual(failures, []);
  screen.getPrimaryDisplay = () => ({ ...target, id: 8 });
  screen.emit('display-metrics-changed');
  assert.match(failures[0].message, /主屏/);
});

test('inactive secondary display must not become the primary before launch or while waiting', async () => {
  const app=fakeApp(), screen=fakeApp(), failures=[];
  const primary={id:1,bounds:{x:0,width:1920}}, right={id:2,bounds:{x:1920,width:1920}};
  screen.getAllDisplays=()=>[primary,right];
  screen.getPrimaryDisplay=()=>primary;
  assert.throws(()=>resolveInactiveDisplayId({primary,displays:screen.getAllDisplays()},1),/主屏/);
  installElectronDisplayHook({electron:{app,screen},onFatal:error=>failures.push(error),
    env:{AGENTDECK_UI_TEST_DISPLAY_ID:'2',AGENTDECK_UI_TEST_PRESERVE_FOCUS:'1'}});
  await app.whenReady();
  assert.deepEqual(failures,[]);
  screen.getPrimaryDisplay=()=>right;
  screen.emit('display-metrics-changed');
  assert.match(failures[0].message,/主屏/);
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

test('replaces an unavailable display in inactive mode only when one display is to the right of the primary', () => {
  const primary = { id: 1, bounds: { x: 0, width: 2560 } };
  const left = { id: 2, bounds: { x: -1920 } };
  const right = { id: 3, bounds: { x: 2560 } };
  const fartherRight = { id: 4, bounds: { x: 4268 } };
  const displays = [primary, left, right];
  assert.equal(resolveInactiveDisplayId({ primary, displays }, 2), 2);
  assert.equal(resolveInactiveDisplayId({ primary, displays }, 9), 3);
  assert.equal(resolveInactiveDisplayId({ primary, displays }, null), 3);
  assert.throws(() => resolveInactiveDisplayId({ primary, displays: [primary, left] }, null), /未指定测试显示器.*唯一的右侧副屏/);
  assert.throws(() => resolveInactiveDisplayId({ primary, displays: [...displays, fartherRight] }, null), /未指定测试显示器.*唯一的右侧副屏/);
  assert.throws(() => resolveInactiveDisplayId({ primary, displays: [primary, left] }, 9), /唯一的右侧副屏/);
  assert.throws(() => resolveInactiveDisplayId({ primary, displays: [...displays, fartherRight] }, 9), /唯一的右侧副屏/);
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

test('parallelizes only confirmed hidden-window suites on secondary display with preserve-focus mode', async () => {
  const {
    HIDDEN_WINDOW_SUITES,
    planWindowsUiSuites,
    scheduleWindowsUiSuites,
    shouldParallelizeHiddenSuites,
  } = await import('../scripts/test-windows-ui.mjs');
  const windowsUiSuites = require('../core/windows-ui-suites.cjs');
  const makeSuites = () => windowsUiSuites.map(([file, prefix, ...reopenSwitches]) => ({
    file,
    prefix,
    reopenSwitches,
    state: '未执行',
  }));

  assert.deepEqual([...HIDDEN_WINDOW_SUITES], [
    'smoke-history-search-ui.cjs',
    'smoke-diff-review.cjs',
    'smoke-verification-log-ui.cjs',
    'smoke-delivery-record-ui.cjs',
  ]);

  assert.equal(shouldParallelizeHiddenSuites({}, 'win32'), false);
  assert.equal(shouldParallelizeHiddenSuites({ AGENTDECK_UI_TEST_DISPLAY_ID: '413813444' }, 'win32'), false);
  assert.equal(shouldParallelizeHiddenSuites({ AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1' }, 'win32'), false);
  assert.equal(shouldParallelizeHiddenSuites({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_NATIVE_FOCUS: '1',
  }, 'win32'), false);
  assert.equal(shouldParallelizeHiddenSuites({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  }, 'linux'), false);

  const serialPlan = planWindowsUiSuites(makeSuites(), {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_NATIVE_FOCUS: '1',
  }, 'win32');
  assert.equal(serialPlan.parallel, false);
  assert.equal(serialPlan.groups.length, 1);
  assert.equal(serialPlan.groups[0].length, windowsUiSuites.length);

  const parallelSuites = makeSuites();
  const parallelEnv = {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  };
  const parallelPlan = planWindowsUiSuites(parallelSuites, parallelEnv, 'win32');
  assert.equal(parallelPlan.parallel, true);
  assert.equal(parallelPlan.groups.length, 2);
  assert.deepEqual(
    parallelPlan.groups[1].map(suite => suite.file),
    [
      'smoke-delivery-record-ui.cjs',
      'smoke-verification-log-ui.cjs',
      'smoke-history-search-ui.cjs',
      'smoke-diff-review.cjs',
    ],
  );
  assert.deepEqual(
    parallelPlan.groups[0].map(suite => suite.file),
    windowsUiSuites.map(([file]) => file).filter(file => !HIDDEN_WINDOW_SUITES.has(file)),
  );

  const counts = new Map();
  let active = 0;
  let maxActive = 0;
  const order = [];
  await scheduleWindowsUiSuites(parallelSuites, async suite => {
    counts.set(suite.file, (counts.get(suite.file) || 0) + 1);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, HIDDEN_WINDOW_SUITES.has(suite.file) ? 15 : 3));
    suite.state = suite.file === 'smoke-diff-review.cjs' ? '失败' : '通过';
    suite.exitCode = suite.file === 'smoke-diff-review.cjs' ? 1 : 0;
    order.push(suite.file);
    active -= 1;
  }, { env: parallelEnv, platform: 'win32' });

  assert.equal(active, 0);
  assert.equal(maxActive, 2);
  assert.equal(order.length, windowsUiSuites.length);
  for (const [file] of windowsUiSuites) {
    assert.equal(counts.get(file), 1, `${file} 应仅执行一次`);
  }
  assert.deepEqual(
    parallelSuites.map(suite => suite.file),
    windowsUiSuites.map(([file]) => file),
  );
  assert.equal(parallelSuites.find(suite => suite.file === 'smoke-diff-review.cjs').exitCode, 1);
  assert.equal(parallelSuites.filter(suite => suite.state === '通过').length, windowsUiSuites.length - 1);
});

test('supports optional 3-group parallel scheduling on secondary display with preserve-focus mode while keeping 2-group default and serial native-focus', async () => {
  const {
    HIDDEN_WINDOW_SUITES,
    PARALLEL_SECOND_GROUP_SUITES,
    PARALLEL_SPLIT_SUITES,
    planWindowsUiSuites,
    resolveParallelGroupCount,
    scheduleWindowsUiSuites,
  } = await import('../scripts/test-windows-ui.mjs');
  const windowsUiSuites = require('../core/windows-ui-suites.cjs');
  const makeSuites = () => windowsUiSuites.map(([file, prefix, ...reopenSwitches]) => ({
    file,
    prefix,
    reopenSwitches,
    state: '未执行',
  }));

  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
  }, 'win32'), 2);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '1',
  }, 'win32'), 2);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '2',
  }, 'win32'), 3);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_NATIVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '2',
  }, 'win32'), 1);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '2',
  }, 'win32'), 1);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '2',
  }, 'linux'), 1);

  const threeGroupEnv = {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '2',
  };
  const threeGroupSuites = makeSuites();
  const plan = planWindowsUiSuites(threeGroupSuites, threeGroupEnv, 'win32');
  assert.equal(plan.parallel, true);
  assert.equal(plan.groups.length, 3);
  assert.deepEqual(plan.groups.map(group => group.length), [12, 4, 2]);
  assert.deepEqual(
    plan.groups[2].map(suite => suite.file),
    [
      'smoke-named-browser-receipts.cjs',
      'smoke-history-search-ui.cjs',
    ],
  );
  assert.deepEqual(
    plan.groups[1].map(suite => suite.file),
    [
      'smoke-delivery-record-ui.cjs',
      'smoke-verification-log-ui.cjs',
      'smoke-composer-order-ui.cjs',
      'smoke-diff-review.cjs',
    ],
  );
  assert.deepEqual(
    plan.groups[0].map(suite => suite.file),
    windowsUiSuites
      .map(([file]) => file)
      .filter(file => !HIDDEN_WINDOW_SUITES.has(file) && !PARALLEL_SPLIT_SUITES.has(file) && !PARALLEL_SECOND_GROUP_SUITES.has(file)),
  );
  const plannedFiles = plan.groups.flat().map(suite => suite.file);
  assert.equal(plannedFiles.length, windowsUiSuites.length);
  assert.equal(new Set(plannedFiles).size, windowsUiSuites.length);

  const counts = new Map();
  let active = 0;
  let maxActive = 0;
  await scheduleWindowsUiSuites(threeGroupSuites, async suite => {
    counts.set(suite.file, (counts.get(suite.file) || 0) + 1);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(
      resolve,
      PARALLEL_SPLIT_SUITES.has(suite.file) ? 18 : (HIDDEN_WINDOW_SUITES.has(suite.file) || PARALLEL_SECOND_GROUP_SUITES.has(suite.file)) ? 14 : 4,
    ));
    suite.state = '通过';
    suite.exitCode = 0;
    active -= 1;
  }, { env: threeGroupEnv, platform: 'win32' });

  assert.equal(active, 0);
  assert.equal(maxActive, 3);
  for (const [file] of windowsUiSuites) {
    assert.equal(counts.get(file), 1, `${file} 应仅执行一次`);
  }
  assert.deepEqual(
    threeGroupSuites.map(suite => suite.file),
    windowsUiSuites.map(([file]) => file),
  );
});

test('supports optional 4-group parallel scheduling when AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES=3 while keeping defaults and serial native-focus', async () => {
  const {
    PARALLEL_FOUR_GROUP_LANES,
    planWindowsUiSuites,
    resolveParallelGroupCount,
    scheduleWindowsUiSuites,
  } = await import('../scripts/test-windows-ui.mjs');
  const windowsUiSuites = require('../core/windows-ui-suites.cjs');
  const makeSuites = () => windowsUiSuites.map(([file, prefix, ...reopenSwitches]) => ({
    file,
    prefix,
    reopenSwitches,
    state: '未执行',
  }));

  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '3',
  }, 'win32'), 4);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_NATIVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '3',
  }, 'win32'), 1);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '3',
  }, 'win32'), 1);
  assert.equal(resolveParallelGroupCount({
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '3',
  }, 'linux'), 1);

  const fourGroupEnv = {
    AGENTDECK_UI_TEST_DISPLAY_ID: '413813444',
    AGENTDECK_UI_TEST_PRESERVE_FOCUS: '1',
    AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES: '3',
  };
  const fourGroupSuites = makeSuites();
  const plan = planWindowsUiSuites(fourGroupSuites, fourGroupEnv, 'win32');
  assert.equal(plan.parallel, true);
  assert.equal(plan.groups.length, 4);
  assert.deepEqual(plan.groups.map(group => group.length), [11, 2, 2, 3]);

  assert.deepEqual(plan.groups[1].map(suite => suite.file), [
    'smoke-delivery-record-ui.cjs',
    'smoke-verification-log-ui.cjs',
  ]);
  assert.deepEqual(plan.groups[2].map(suite => suite.file), [
    'smoke-automation-delivery-record-ui.cjs',
    'smoke-history-search-ui.cjs',
  ]);
  assert.deepEqual(plan.groups[3].map(suite => suite.file), [
    'smoke-readonly-result-ui.cjs',
    'smoke-named-browser-receipts.cjs',
    'smoke-diff-review.cjs',
  ]);
  const assigned = new Set(PARALLEL_FOUR_GROUP_LANES.flatMap(set => [...set]));
  assert.deepEqual(
    plan.groups[0].map(suite => suite.file),
    windowsUiSuites.map(([file]) => file).filter(file => !assigned.has(file)),
  );

  // Search and named-browser receipts are separated; delivery/result suites are balanced across lanes.
  assert.equal(plan.groups[2].some(s => s.file === 'smoke-named-browser-receipts.cjs'), false);
  assert.equal(plan.groups[3].some(s => s.file === 'smoke-history-search-ui.cjs'), false);

  const plannedFiles = plan.groups.flat().map(suite => suite.file);
  assert.equal(plannedFiles.length, windowsUiSuites.length);
  assert.equal(new Set(plannedFiles).size, windowsUiSuites.length);

  const laneByFile = new Map();
  plan.groups.forEach((group, groupIndex) => {
    for (const suite of group) laneByFile.set(suite.file, groupIndex);
  });

  const counts = new Map();
  const activePerLane = [0, 0, 0, 0];
  let active = 0;
  let maxActive = 0;
  await scheduleWindowsUiSuites(fourGroupSuites, async suite => {
    const lane = laneByFile.get(suite.file);
    activePerLane[lane] += 1;
    assert.equal(activePerLane[lane], 1, `组 ${lane + 1} 内应保持串行`);
    counts.set(suite.file, (counts.get(suite.file) || 0) + 1);
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, lane === 1 ? 18 : lane >= 2 ? 12 : 4));
    suite.state = suite.file === 'smoke-history-search-ui.cjs' ? '失败' : '通过';
    suite.exitCode = suite.file === 'smoke-history-search-ui.cjs' ? 1 : 0;
    active -= 1;
    activePerLane[lane] -= 1;
  }, { env: fourGroupEnv, platform: 'win32' });

  assert.equal(active, 0);
  assert.equal(maxActive, 4);
  for (const [file] of windowsUiSuites) {
    assert.equal(counts.get(file), 1, `${file} 应仅执行一次`);
  }
  assert.deepEqual(
    fourGroupSuites.map(suite => suite.file),
    windowsUiSuites.map(([file]) => file),
  );
  assert.equal(fourGroupSuites.find(suite => suite.file === 'smoke-history-search-ui.cjs').exitCode, 1);
  assert.equal(fourGroupSuites.filter(suite => suite.state === '通过').length, windowsUiSuites.length - 1);
});
