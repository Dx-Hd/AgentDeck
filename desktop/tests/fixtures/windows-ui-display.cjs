'use strict';

function parseDisplayConfig(env = process.env) {
  const rawDisplay = typeof env?.AGENTDECK_UI_TEST_DISPLAY_ID === 'string'
    ? env.AGENTDECK_UI_TEST_DISPLAY_ID.trim() : '';
  let displayId = null;
  if (rawDisplay) {
    if (!/^-?\d+$/.test(rawDisplay)) {
      throw new Error(`无效的测试显示器编号：${rawDisplay}`);
    }
    displayId = Number(rawDisplay);
    if (!Number.isSafeInteger(displayId)) {
      throw new Error(`超出安全整数范围的测试显示器编号：${rawDisplay}`);
    }
  }
  const nativeFocus = env?.AGENTDECK_UI_TEST_NATIVE_FOCUS === '1';
  const primaryOnly = env?.AGENTDECK_UI_TEST_PRIMARY === '1';
  if (primaryOnly && displayId === null) throw new Error('主屏测试必须指定显示器编号。');
  if (primaryOnly && nativeFocus) throw new Error('主屏测试不允许使用原生焦点模式。');
  const preserveFocus = primaryOnly || (env?.AGENTDECK_UI_TEST_PRESERVE_FOCUS === '1' && !nativeFocus);
  return {
    ...(primaryOnly ? { primaryOnly } : {}),
    displayId,
    preserveFocus,
    nativeFocus,
    active: displayId !== null || preserveFocus,
  };
}

function checkPrimary(display, primary, configuredId) {
  if (!Number.isSafeInteger(configuredId) || display?.id !== configuredId || primary?.id !== configuredId ||
      !['x', 'y'].every(key => Number.isFinite(primary.bounds?.[key]) && display.bounds?.[key] === primary.bounds[key])) {
    throw new Error('指定测试屏幕与当前主屏的编号或坐标不一致。');
  }
}

function assertTestDisplay(display, primary, { fullRight = false } = {}) {
  const config = parseDisplayConfig();
  if (config.primaryOnly) return checkPrimary(display, primary, config.displayId);
  const x = display?.bounds?.x, left = primary?.bounds?.x, width = primary?.bounds?.width;
  if (!Number.isFinite(x) || !Number.isFinite(left) || x <= left ||
      (fullRight && (!Number.isFinite(width) || width <= 0 || x < left + width))) {
    throw new Error('测试窗口未位于主屏右侧的副屏。');
  }
}

function resolveTargetDisplay(screen, displayId, primaryOnly = false) {
  const displays = typeof screen?.getAllDisplays === 'function' ? screen.getAllDisplays() : [];
  const target = displays.find(display => display && display.id === displayId);
  if (!target) {
    const available = displays.map(display => display?.id).filter(id => id !== undefined).join(', ') || '无';
    throw new Error(`找不到指定的测试显示器 ${displayId}（可用显示器：${available}）。`);
  }
  if (primaryOnly) checkPrimary(target, screen.getPrimaryDisplay(), displayId);
  else if (screen.getPrimaryDisplay?.().id === target.id) throw new Error('指定副屏已成为主屏，停止测试。');
  return target;
}

function resolveInactiveDisplayId({ primary, displays }, configuredId, primaryOnly = false) {
  if (primaryOnly) {
    checkPrimary(displays.find(display => display.id === configuredId), primary, configuredId);
    return configuredId;
  }
  if (configuredId === primary.id) throw new Error('指定副屏已成为主屏，停止测试。');
  if (displays.some(display => display.id === configuredId)) return configuredId;
  const rightEdge = primary.bounds.x + primary.bounds.width;
  const right = displays.filter(display => display.id !== primary.id && display.bounds.x >= rightEdge);
  if (right.length === 1) return right[0].id;
  const available = displays.map(({ id, bounds }) => id + '（x=' + bounds.x + '）').join('、');
  if (configuredId === null) {
    throw new Error(`未指定测试显示器，无法确定唯一的右侧副屏。可用显示器：${available}。`);
  }
  throw new Error(`测试显示器 ${configuredId} 已不可用，无法确定唯一的右侧副屏。可用显示器：${available}。`);
}

function computeDisplayBounds(windowBounds = {}, workArea = {}) {
  const areaX = Number.isFinite(workArea.x) ? workArea.x : 0;
  const areaY = Number.isFinite(workArea.y) ? workArea.y : 0;
  const areaWidth = Number.isFinite(workArea.width) && workArea.width > 0 ? workArea.width : 1280;
  const areaHeight = Number.isFinite(workArea.height) && workArea.height > 0 ? workArea.height : 720;
  const requestedWidth = Number.isFinite(windowBounds.width) && windowBounds.width > 0 ? windowBounds.width : 800;
  const requestedHeight = Number.isFinite(windowBounds.height) && windowBounds.height > 0 ? windowBounds.height : 600;
  const width = Math.min(requestedWidth, areaWidth);
  const height = Math.min(requestedHeight, areaHeight);
  const x = areaX + Math.floor((areaWidth - width) / 2);
  const y = areaY + Math.floor((areaHeight - height) / 2);
  return { x, y, width, height };
}

function applyWindowIsolation(win, { screen, app, config }) {
  if (!win || !config?.active) return;
  if (config.displayId !== null) {
    const display = resolveTargetDisplay(screen, config.displayId, config.primaryOnly);
    const workArea = display.workArea || display.bounds;
    if (!workArea || !Number.isFinite(workArea.x) || !Number.isFinite(workArea.y) ||
        !Number.isFinite(workArea.width) || !Number.isFinite(workArea.height) ||
        workArea.width <= 0 || workArea.height <= 0) {
      throw new Error('指定测试显示器没有有效的工作区。');
    }
    const minimum = typeof win.getMinimumSize === 'function' ? win.getMinimumSize() : [0, 0];
    if (minimum[0] > workArea.width || minimum[1] > workArea.height) {
      throw new Error('指定测试显示器太小，无法容纳窗口的最小尺寸。');
    }
    const setBounds = win.setBounds.bind(win);
    const place = () => {
      const current = typeof win.getBounds === 'function' ? win.getBounds() : {};
      const desired = computeDisplayBounds(current, workArea);
      setBounds(desired);
      // Moving between monitors with different DPI may resize the native window.
      // Reapply once after the move using the target monitor's coordinates.
      const moved = typeof win.getBounds === 'function' ? win.getBounds() : desired;
      if (['x', 'y', 'width', 'height'].some(key => moved[key] !== desired[key])) {
        setBounds(desired);
      }
      const actual = typeof win.getBounds === 'function' ? win.getBounds() : desired;
      if (actual.x < workArea.x || actual.y < workArea.y ||
          actual.x + actual.width > workArea.x + workArea.width ||
          actual.y + actual.height > workArea.y + workArea.height) {
        throw new Error('测试窗口无法完整放入指定显示器的工作区。');
      }
    };
    place();
    win.center = place;
    for (const method of ['setSize', 'setContentSize']) {
      if (typeof win[method] !== 'function') continue;
      const resize = win[method].bind(win);
      win[method] = (...args) => {
        const result = resize(...args);
        const getter = method === 'setSize' ? 'getSize' : 'getContentSize';
        const requested = args.slice(0, 2);
        const adjusted = [...args];
        // On mixed-DPI Windows displays Electron may round a requested DIP size.
        // Correct the native request without changing what the test asked for.
        const calibrate = () => {
          if (typeof win[getter] !== 'function' || !requested.every(Number.isFinite)) return;
          for (let attempt = 0; attempt < 2; attempt++) {
            const actual = win[getter]();
            if (actual[0] === requested[0] && actual[1] === requested[1]) break;
            adjusted[0] += requested[0] - actual[0];
            adjusted[1] += requested[1] - actual[1];
            if (adjusted[0] <= 0 || adjusted[1] <= 0) break;
            resize(...adjusted);
          }
        };
        calibrate();
        const current = win.getBounds();
        if (current.width > workArea.width || current.height > workArea.height) {
          throw new Error('测试窗口尺寸超出指定显示器的工作区。');
        }
        const x = workArea.x + Math.floor((workArea.width - current.width) / 2);
        const y = workArea.y + Math.floor((workArea.height - current.height) / 2);
        if (typeof win.setPosition === 'function') win.setPosition(x, y);
        else setBounds({ ...current, x, y });
        calibrate();
        const actual = win.getBounds();
        if (actual.x < workArea.x || actual.y < workArea.y ||
            actual.x + actual.width > workArea.x + workArea.width ||
            actual.y + actual.height > workArea.y + workArea.height) {
          throw new Error('调整尺寸后的测试窗口无法完整放入指定显示器。');
        }
        return result;
      };
    }
  }
  if (config.preserveFocus) {
    // Also prevent native restore() from activating the user's foreground app.
    if (typeof win.setFocusable === 'function') win.setFocusable(false);
    if (typeof win.showInactive === 'function') {
      win.show = () => win.showInactive();
    }
    win.focus = () => {};
    if (app && typeof app.focus === 'function') {
      app.focus = () => {};
    }
  }
}

function installElectronDisplayHook({ electron, env = process.env, onFatal } = {}) {
  const fail = error => {
    if (typeof onFatal === 'function') {
      onFatal(error);
      return;
    }
    console.error('[Windows UI Display]', error?.message || error);
    electron?.app?.exit?.(1);
  };
  let config;
  try {
    config = parseDisplayConfig(env);
  } catch (error) {
    fail(error);
    return { installed: false, error };
  }
  if (!config.active) return { installed: false, config };
  const { app, screen } = electron;
  if (config.preserveFocus && typeof app.focus === 'function') {
    app.focus = () => {};
  }
  if (config.displayId !== null && typeof app.whenReady === 'function') {
    Promise.resolve(app.whenReady()).then(() => {
      resolveTargetDisplay(screen, config.displayId, config.primaryOnly);
      if (typeof screen.on === 'function') {
        const recheck = () => {
          try { resolveTargetDisplay(screen, config.displayId, config.primaryOnly); } catch (error) { fail(error); }
        };
        screen.on('display-removed', (_, removed) => {
          if (removed.id === config.displayId) fail(new Error('指定的测试屏幕已移除。'));
          else recheck();
        });
        screen.on('display-added', recheck);
        screen.on('display-metrics-changed', recheck);
      }
    }).catch(fail);
  }
  app.on('browser-window-created', (_event, win) => {
    try {
      applyWindowIsolation(win, { screen, app, config });
      if (typeof win.on === 'function' && config.preserveFocus) {
        win.on('focus', () => fail(new Error('不激活模式下测试窗口意外取得系统焦点。')));
      }
      if (typeof win.on === 'function' && config.displayId !== null) {
        win.on('show', () => {
          try {
            const area = resolveTargetDisplay(screen, config.displayId, config.primaryOnly).workArea;
            const bounds = win.getBounds();
            if (!area || bounds.x < area.x || bounds.y < area.y ||
                bounds.x + bounds.width > area.x + area.width ||
                bounds.y + bounds.height > area.y + area.height) {
              throw new Error('显示的测试窗口超出指定显示器。');
            }
            console.log('[Windows UI Display] ' + (config.primaryOnly ? '主屏窗口 ' : '指定屏幕窗口 ') + JSON.stringify(bounds));
          } catch (error) { fail(error); }
        });
      }
    } catch (error) {
      fail(error);
    }
  });
  return { installed: true, config };
}

if (process.versions?.electron && process.type === 'browser') {
  // NODE_OPTIONS preloads run before Electron registers its main-process API.
  // Install before the test receives that API, rather than requiring it here.
  const Module = require('node:module');
  const load = Module._load;
  Module._load = function(request, parent, isMain) {
    const result = load.call(this, request, parent, isMain);
    if (request === 'electron' && result && typeof result === 'object' && result.app && result.screen) {
      Module._load = load;
      installElectronDisplayHook({ electron: result, env: process.env });
    }
    return result;
  };
}

module.exports = {
  assertTestDisplay,
  parseDisplayConfig,
  resolveTargetDisplay,
  resolveInactiveDisplayId,
  computeDisplayBounds,
  applyWindowIsolation,
  installElectronDisplayHook,
};
