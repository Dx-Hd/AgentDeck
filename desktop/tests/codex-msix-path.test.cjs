'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');
const {createRequire} = require('node:module');
const {transformSync} = require('esbuild');
const {Engine} = require('../core/engine.cjs');

const windows = path.win32;
const appRoot = 'C:\\Program Files\\WindowsApps';
const project = 'C:\\project';
const family = 'OpenAI.Codex_2p2nqsd0c76g0';
const resolver = require.resolve('../core/providers.cjs');
const source = fs.readFileSync(resolver, 'utf8');

function packageAt(version, architecture = 'x64') {
  const name = 'OpenAI.Codex_' + version + '_' + architecture + '__2p2nqsd0c76g0';
  return {
    Name: 'OpenAI.Codex', PackageFullName: name, PackageFamilyName: family, Architecture: architecture.toUpperCase(),
    InstallLocation: windows.join(appRoot, name), SignatureKind: 'Store', Status: 'Ok',
    IsDevelopmentMode: false, IsPartiallyStaged: false,
  };
}

const binaryOf = pkg => windows.join(pkg.InstallLocation, 'app', 'resources', 'codex.exe');
const legacy = binaryOf(packageAt('26.1123.13983.0'));
const current = packageAt('26.1201.5006.0');
const next = packageAt('26.1202.20.0');

function openRoundModelMenu({tools, catalog, load}) {
  const filename = path.resolve(__dirname, '../ui/ModelChoices.jsx');
  const effects = [];
  const stubs = {
    react: {...require('react'), useState: () => ['model'], useRef: () => ({}), useEffect: effect => effects.push(effect)},
    './components.jsx': {Icon: () => null, providerOptions: value => value, useProviderName: () => id => id},
  };
  const components = path.resolve(path.dirname(filename), 'components.jsx');
  function loadView(file) {
    const {code} = transformSync(fs.readFileSync(file, 'utf8'), {loader: 'jsx', format: 'cjs'});
    const requireActual = createRequire(file);
    const view = {exports: {}};
    vm.runInNewContext('(function(require, module) {\n' + code + '\n})', {
      document: {addEventListener() {}, removeEventListener() {}},
      requestAnimationFrame() {},
      cancelAnimationFrame() {},
    }, {filename:file})(id => {
      if (!id.endsWith('.jsx')) return stubs[id] ?? requireActual(id);
      const nested = requireActual.resolve(id);
      return nested === components ? stubs['./components.jsx'] : loadView(nested);
    }, view);
    return view.exports;
  }
  const role = {id: 'developer', name: 'Developer', provider: 'codex', model: catalog.defaultModel};
  loadView(filename).RoundModels({roles: [role], role, overrides: {},
    catalogs: {providers: tools, entries: {codex: {...catalog, status: 'ready'}}, load}});
  for (const effect of effects) effect()?.();
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-codex-msix-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const realRoot = fs.realpathSync.native(root);
  const local = filename => path.join(root, ...windows.relative('C:\\', filename).split('\\'));
  const state = {packages: [current], calls: [], syncCalls: [], reads: [], env: {}, clock: 0, version: 'codex-cli 0.174.0', protocol: 'stdio://', redirected: false};
  const fileSystem = {
    constants: fs.constants,
    accessSync: filename => fs.accessSync(local(filename)),
    statSync: (filename, options) => fs.statSync(local(filename), options),
    lstatSync: filename => fs.lstatSync(local(filename)),
    readdirSync: filename => fs.readdirSync(local(filename)),
    realpathSync: {native: filename => {
      const actual = fs.realpathSync.native(local(filename));
      return state.redirected ? 'C:\\Tools\\codex.exe' : windows.join('C:\\', path.relative(realRoot, actual));
    }},
  };
  function commandOutput(filename, args) {
    state.calls.push([filename, ...args]);
    if (windows.basename(filename) === 'powershell.exe') {
      if (state.queryError) throw new Error('AppX unavailable');
      return typeof state.packages === 'string' ? state.packages : JSON.stringify(state.packages);
    }
    if (args[0] === '--version') return state.version;
    if (args[0] === 'app-server') return state.protocol;
    if (args.join(' ') === 'login status') return 'Logged in';
    throw new Error('Unexpected executable command');
  }
  const commands = {
    execFileSync(filename, args) {
      state.syncCalls.push([filename, ...args]);
      return commandOutput(filename, args);
    },
    execFile(filename, args, options, callback) {
      setImmediate(() => {
        try { callback(null, {stdout: commandOutput(filename, args), stderr: ''}); }
        catch (error) { callback(error); }
      });
    },
  };
  function load() {
    const module = {exports: {}};
    const requireActual = createRequire(resolver);
    const record = kind => async ({binary}) => {
      state.reads.push([kind, binary]);
      if (kind === 'models') {
        if (state.modelError) throw new Error('Model query failed');
        const id = windows.basename(windows.dirname(windows.dirname(windows.dirname(binary))));
        return {models: [{id}], defaultModel: id};
      }
      if (kind === 'quota') return {status: 'ready'};
      return {text: 'ran'};
    };
    const stubs = {
      'node:fs': fileSystem, 'node:child_process': commands, 'node:path': windows, 'node:os': {homedir: () => 'C:\\user'},
      'node:perf_hooks': {performance: {now: () => state.clock}},
      './workspace.cjs': {directory: async value => value},
      './codex-provider.cjs': {runCodex: record('task'), listCodexModels: record('models'), readCodexRateLimits: record('quota')},
      './antigravity-provider.cjs': {},
    };
    const requireIsolated = id => Object.hasOwn(stubs, id) ? stubs[id] : requireActual(id);
    requireIsolated.resolve = requireActual.resolve;
    const script = vm.runInThisContext('(function(require, module, process) {\n' + source + '\n})', {filename: resolver});
    script(requireIsolated, module, {platform: 'win32', arch: 'x64', env: state.env});
    return module.exports;
  }
  return Object.assign(state, {
    load,
    install(binary, content = 'Static CLI fixture. Process execution is simulated.') {
      const filename = local(binary);
      fs.mkdirSync(path.dirname(filename), {recursive: true});
      fs.writeFileSync(filename, content);
    },
    remove(binary) {fs.unlinkSync(local(binary));},
  });
}

test('Codex uses the same registered MSIX replacement for detection, tasks, models and quota', async t => {
  const f = fixture(t);
  f.install(legacy);
  f.install(binaryOf(current));
  f.install(binaryOf(next));
  const providers = f.load();
  const overrides = Object.freeze({codex: legacy.replaceAll('\\', '/'), antigravity: 'not-in-scope'});
  const store = {settings: new Map([['project', project], ['tools', overrides]]), hasProvider: id => id === 'codex'};
  const adapters = providers.createProviders(store);
  const engine = new Engine(store, adapters);

  assert.equal(adapters.findBinary('codex', overrides.codex), legacy);
  assert.equal(f.calls.length, 0);
  const savedCatalog = await engine.listModels('codex');
  assert.equal(savedCatalog.defaultModel, packageAt('26.1123.13983.0').PackageFullName);
  f.remove(legacy);

  const tool = (await engine.refreshTools()).find(tool => tool.id === 'codex');
  const actual = binaryOf(current);
  assert.equal(tool.path, actual);
  assert.equal(tool.available, true);
  assert.equal(tool.recovered, true);
  assert.match(tool.detail, /旧版 Codex 路径已失效.*同源 MSIX CLI/);
  const recoveredCatalog = await engine.listModels('codex');
  assert.equal(recoveredCatalog.defaultModel, current.PackageFullName);
  assert.deepEqual(recoveredCatalog.models, [{id: current.PackageFullName}]);
  assert.strictEqual(await engine.listModels('codex'), recoveredCatalog);
  await adapters.runStep({role: {provider: 'codex', access: 'read'}, project, prompt: 'Read only', overrides});
  assert.equal((await engine.readCodexRateLimits({id: 'quota', path: actual}, project)).status, 'ready');
  assert.deepEqual(f.reads, [['models', legacy], ['models', actual], ['task', actual], ['quota', actual]]);
  assert.equal(store.settings.get('tools'), overrides);
  assert.equal(f.load().findBinary('codex', overrides.codex), actual);

  // The old replacement can still be on disk after its registration moves.
  f.packages = [current, next];
  assert.strictEqual(await engine.listModels('codex'), recoveredCatalog);
  f.clock += 5000;
  await engine.listModels('codex');
  assert.deepEqual(f.reads.at(-1), ['models', binaryOf(next)]);
  assert.equal((await engine.readCodexRateLimits({id: 'stale', path: actual}, project)).status, 'unavailable');
  f.packages = [];
  f.clock += 5000;
  await assert.rejects(engine.listModels('codex'), /无法读取模型/);
  assert.equal(adapters.findBinary('codex', overrides.codex), null);
  assert.equal(f.calls.some(call => windows.basename(call[0]) === 'agy.exe'), false);
  const queries = f.calls.filter(call => windows.basename(call[0]) === 'powershell.exe');
  assert.ok(queries.length);
  for (const query of queries) {
    assert.match(query.at(-1), /Get-AppxPackage -Name OpenAI\.Codex -PackageTypeFilter Main/);
    assert.doesNotMatch(query.at(-1), /-AllUsers/);
  }
});

test('reopening the Codex model menu revalidates a catalog recovered after startup detection failed', async t => {
  const f = fixture(t);
  const providers = f.load();
  const overrides = {codex: legacy, antigravity: 'not-in-scope'};
  const store = {settings: new Map([['project', project], ['tools', overrides]]), hasProvider: id => id === 'codex'};
  const engine = new Engine(store, providers.createProviders(store));
  f.install(binaryOf(current));
  f.queryError = true;
  const tools = await engine.refreshTools();
  assert.equal(tools[0].available, false);
  assert.equal(tools[0].recovered, undefined);

  f.queryError = false;
  const first = await engine.listModels('codex');
  assert.deepEqual(first.models, [{id: current.PackageFullName}]);
  const reopen = catalog => {
    let request;
    openRoundModelMenu({tools, catalog, load: (provider, retry, refresh) => {
      assert.deepEqual([provider, retry, refresh], ['codex', false, true]);
      request = engine.listModels(provider);
    }});
    assert.ok(request, 'reopening must query Codex even if startup detection failed');
    return request;
  };
  f.install(binaryOf(next));
  f.packages = [next];
  f.clock += 5000;
  const updated = await reopen(first);
  assert.deepEqual(updated.models, [{id: next.PackageFullName}]);
  assert.equal(updated.defaultModel, next.PackageFullName);
  f.remove(binaryOf(next));
  await assert.rejects(reopen(updated), /无法读取模型/);
  assert.deepEqual(f.reads, [['models', binaryOf(current)], ['models', binaryOf(next)]]);
  assert.equal(f.syncCalls.length, 0);
  assert.strictEqual(engine.tools, tools);
  assert.strictEqual(store.settings.get('tools'), overrides);
});

test('Codex reuses successful recovery for three consecutive resolutions and forces re-detection', async t => {
  const f = fixture(t);
  const actual = binaryOf(current);
  f.install(actual);
  f.install(binaryOf(next));
  const {findBinary, probeTools} = f.load();
  for (const selected of [legacy, legacy.replaceAll('\\', '/'), legacy.toLowerCase()]) {
    assert.equal(findBinary('codex', selected), actual);
  }
  assert.equal(f.calls.length, 3); // One AppX query, version probe and protocol probe.

  f.install(legacy);
  assert.equal(findBinary('codex', legacy), legacy);
  assert.equal(f.calls.length, 3);
  f.remove(legacy);

  f.packages = [next];
  const overrides = {codex: legacy, antigravity: 'not-in-scope'};
  assert.equal((await probeTools(overrides))[0].path, binaryOf(next));
  assert.equal(f.calls.length, 7); // Force checks the current registration and login.
  assert.equal(findBinary('codex', legacy), binaryOf(next));
  assert.equal(f.calls.length, 7);

  f.queryError = true;
  assert.equal((await probeTools(overrides))[0].available, false);
  assert.equal(findBinary('codex', legacy), null);
  f.queryError = false;
  assert.equal(findBinary('codex', legacy), binaryOf(next));
});

test('Codex immediately invalidates removed and replaced CLI files within the recovery window', t => {
  const f = fixture(t);
  const actual = binaryOf(current);
  f.install(actual);
  const {findBinary} = f.load();
  assert.equal(findBinary('codex', legacy), actual);
  f.install(actual, 'Different CLI fixture.');
  f.protocol = 'websocket only';
  assert.equal(findBinary('codex', legacy), null);
  assert.equal(f.calls.length, 6);
  f.protocol = 'stdio://';
  assert.equal(findBinary('codex', legacy), actual);
  f.remove(actual);
  assert.equal(findBinary('codex', legacy), null);
  assert.equal(f.calls.length, 10);
});

test('cold model lookups share asynchronous recovery and failed model queries can retry', async t => {
  const f = fixture(t);
  const actual = binaryOf(current);
  f.install(actual);
  const providers = f.load();
  const store = {
    settings: new Map([['project', project], ['tools', {codex: legacy, antigravity: 'not-in-scope'}]]),
    set(key, value) { this.settings.set(key, value); },
    hasProvider: id => id === 'codex',
  };
  const engine = new Engine(store, providers.createProviders(store));
  f.modelError = true;
  const requests = await Promise.allSettled([engine.listModels('codex'), engine.listModels('codex')]);
  assert.deepEqual(requests.map(item => item.reason?.message), ['Model query failed', 'Model query failed']);
  assert.equal(f.syncCalls.length, 0);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(f.reads, [['models', actual]]);
  f.modelError = false;
  const catalog = await engine.listModels('codex');
  assert.equal(catalog.defaultModel, current.PackageFullName);
  assert.strictEqual(await engine.listModels('codex'), catalog);
  f.install(actual, 'Replacement that still supports stdio.');
  assert.notStrictEqual(await engine.listModels('codex'), catalog);
  assert.equal(f.calls.length, 6);
  assert.equal(f.reads.length, 3);

  const explicit = binaryOf(next);
  f.install(explicit);
  await engine.setBinary('codex', explicit);
  const explicitCatalog = await engine.listModels('codex');
  assert.equal(explicitCatalog.defaultModel, next.PackageFullName);
  assert.deepEqual(explicitCatalog.models, [{id: next.PackageFullName}]);
  assert.deepEqual(f.reads.at(-1), ['models', explicit]);
  assert.equal(store.settings.get('project'), project);
});

test('Codex respects manual paths and rejects an unverified MSIX replacement', async t => {
  const f = fixture(t);
  const manual = 'C:\\Tools\\codex.exe';
  const unrelated = 'C:\\OtherTools\\codex.exe';
  f.env.PATH = windows.dirname(unrelated);
  f.install(unrelated);
  f.install(manual);
  f.install(binaryOf(current));
  const {findBinary, probeTools} = f.load();
  assert.equal(findBinary('codex'), unrelated);
  assert.equal(findBinary('codex', manual), manual);
  f.remove(manual);
  assert.equal(findBinary('codex', manual), null);
  assert.equal(findBinary('codex', legacy.replace(appRoot, 'C:\\other\\WindowsApps')), null);
  assert.equal(findBinary('codex', legacy.replace('2p2nqsd0c76g0', 'fakepublisher')), null);
  assert.equal(findBinary('codex', windows.join(windows.dirname(windows.dirname(legacy)), 'codex.exe')), null);
  assert.equal(f.calls.length, 1); // Only the different volume root qualified for registration lookup.

  for (const packages of [
    [], [null], '{invalid', [packageAt('26.1201.5006.0', 'arm64')],
    [{...current, Architecture: 'ARM64'}],
    [{...current, PackageFamilyName: 'OpenAI.Codex_fakepublisher'}],
    [{...current, PackageFullName: current.PackageFullName.replace('2p2nqsd0c76g0', 'fakepublisher')}],
    [{...current, InstallLocation: 'C:\\Tools'}],
    [{...current, SignatureKind: 'Developer', IsDevelopmentMode: true}],
    [{...current, Status: 'Modified'}], [{...current, IsPartiallyStaged: true}],
    [packageAt('26.1123.13983.0')], [packageAt('26.1110.3.0')],
  ]) {
    f.packages = packages;
    assert.equal(findBinary('codex', legacy), null, JSON.stringify(packages));
  }
  assert.ok(f.calls.every(call => windows.basename(call[0]) === 'powershell.exe'));

  f.packages = [current];
  f.queryError = true;
  assert.equal(findBinary('codex', legacy), null);
  f.queryError = false;
  f.redirected = true;
  assert.equal(findBinary('codex', legacy), null);
  f.redirected = false;
  f.version = 'other-cli 1.0.0';
  assert.equal(findBinary('codex', legacy), null);
  f.version = 'codex-cli 0.174.0';
  f.protocol = 'websocket only';
  const tool = (await probeTools({codex: legacy, antigravity: 'not-in-scope'})).find(tool => tool.id === 'codex');
  assert.equal(tool.path, '');
  assert.equal(tool.available, false);
  assert.match(tool.detail, /重新选择可执行文件/);
  f.protocol = 'stdio://';
  f.remove(binaryOf(current));
  assert.equal(findBinary('codex', legacy), null);
});
