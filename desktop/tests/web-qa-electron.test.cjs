'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runWebQA } = require('../core/web-qa.cjs');

test('web-qa Electron BrowserWindow CDP adapter enforces isolation, serves assets, runs smoke and saves PNG', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'web-qa-electron-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(root, 'site');
  const dataDir = path.join(root, 'evidence');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'index.html'), '<main><input type="text"></main>');

  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const commands = [];
  const events = [];
  const clearedPartitions = [];
  let destroyed = false;
  const beforeRequestHandlers = [];
  let attachedVersion = '';
  let insertedText = '';

  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.debugger = new EventEmitter();
      this.debugger.attach = version => { events.push('attach:' + version); attachedVersion = version; };
      this.debugger.isAttached = () => Boolean(attachedVersion);
      this.debugger.detach = () => { attachedVersion = ''; };
      this.debugger.sendCommand = async (method, params = {}) => {
        commands.push({ method, params });
        if (method === 'Page.navigate') {
          this.debugger.emit('message', null, 'Fetch.requestPaused', {
            requestId: 'req-1',
            request: { method: 'GET', url: params.url },
          });
          this.debugger.emit('message', null, 'Fetch.requestPaused', {
            requestId: 'req-2',
            request: { method: 'GET', url: 'https://example.invalid/blocked' },
          });
          queueMicrotask(() => this.debugger.emit('message', null, 'Page.loadEventFired', {}));
          return {};
        }
        if (method === 'Runtime.evaluate') {
          if (params.expression.includes('innerText')) return { result: { value: true } };
          if (params.expression.includes('querySelectorAll')) return { result: { value: true } };
          if (params.expression.includes('activeElement?.value')) return { result: { value: insertedText } };
          return { result: { value: true } };
        }
        if (method === 'Input.insertText') {
          insertedText = params.text;
          return {};
        }
        if (method === 'Page.captureScreenshot') {
          return { data: pngBytes.toString('base64') };
        }
        return {};
      };
      this.session = {
        removeAllListeners() {},
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        on() {},
        setProxy: async () => {},
        clearStorageData: async () => { clearedPartitions.push(opts.webPreferences.partition); },
        clearCache: async () => {},
        webRequest: {
          onBeforeRequest: handler => { beforeRequestHandlers.push(handler); },
        },
      };
      this.webContents = Object.assign(new EventEmitter(), {
        session: this.session,
        debugger: this.debugger,
        setWindowOpenHandler() {},
      });
    }
    removeMenu() {}
    async loadURL(url) { events.push('loadURL:' + url); }
    isDestroyed() { return destroyed; }
    destroy() {
      if (destroyed) return;
      destroyed = true;
      this.emit('closed');
    }
  }

  const result = await runWebQA({ project, dataDir, BrowserWindow: FakeBrowserWindow });
  assert.deepEqual(events, ['loadURL:about:blank', 'attach:1.3']);
  assert.equal(attachedVersion, '');
  assert.equal(destroyed, true);
  assert.equal(typeof beforeRequestHandlers[0], 'function');
  assert.equal(beforeRequestHandlers.at(-1), null, 'partition release clears webRequest handler');
  assert.equal(clearedPartitions.length, 1);
  let blockedExternal = false;
  beforeRequestHandlers[0]({ url: 'https://example.invalid/x', resourceType: 'xhr' }, res => { blockedExternal = res.cancel; });
  assert.equal(blockedExternal, true);
  const fulfilled = commands.find(cmd => cmd.method === 'Fetch.fulfillRequest' && cmd.params.requestId === 'req-1');
  const failed = commands.find(cmd => cmd.method === 'Fetch.failRequest' && cmd.params.requestId === 'req-2');
  assert.ok(fulfilled && fulfilled.params.responseCode === 200);
  assert.ok(failed && failed.params.errorReason === 'BlockedByClient');
  assert.equal(result.state, 'unverified', result.summary);
  assert.match(result.summary, /Electron Chromium/);
  assert.match(result.summary, /文本输入及回读/);
  assert.match(result.summary, /外部请求被阻止/);
  assert.ok(result.evidence && (await fs.readFile(result.evidence)).equals(pngBytes));
});

test('web-qa Electron adapter cleans up window and partition when loadURL fails', async t => {
  const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'web-qa-electron-fail-'));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }));
  const project = path.join(root, 'site');
  const dataDir = path.join(root, 'evidence');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'index.html'), '<main>hi</main>');

  const clearedPartitions = [];
  let destroyed = false;
  let attached = false;

  class FailingBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.debugger = Object.assign(new EventEmitter(), {
        attach() { attached = true; },
        isAttached: () => attached,
        detach() { attached = false; },
        sendCommand: async () => ({}),
      });
      this.session = {
        removeAllListeners() {},
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        on() {},
        setProxy: async () => {},
        clearStorageData: async () => { clearedPartitions.push(opts.webPreferences.partition); },
        clearCache: async () => {},
        webRequest: { onBeforeRequest() {} },
      };
      this.webContents = Object.assign(new EventEmitter(), {
        session: this.session,
        debugger: this.debugger,
        setWindowOpenHandler() {},
      });
    }
    removeMenu() {}
    async loadURL() { throw new Error('模拟初始化失败'); }
    isDestroyed() { return destroyed; }
    destroy() {
      if (destroyed) return;
      destroyed = true;
      this.emit('closed');
    }
  }

  const result = await runWebQA({ project, dataDir, BrowserWindow: FailingBrowserWindow });
  assert.equal(result.state, 'unverified', result.summary);
  assert.match(result.summary, /模拟初始化失败/);
  assert.equal(attached, false);
  assert.equal(destroyed, true);
  assert.equal(clearedPartitions.length, 1);
});
