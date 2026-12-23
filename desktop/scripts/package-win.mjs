import {
  access, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath,
  rename, rm, writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { rcedit } from 'rcedit';
import { buildUI } from './build-ui.mjs';
import { buildMain } from './build-main.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '../..');
const desktop = path.join(root, 'desktop');
const meta = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const marker = '.agentdeck-package.json';

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function filesUnder(folder, prefix = '') {
  const names = [];
  for (const entry of await readdir(path.join(folder, prefix), { withFileTypes: true })) {
    const file = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isSymbolicLink()) throw new Error('Unexpected link in distribution: ' + file);
    if (entry.isDirectory()) names.push(...await filesUnder(folder, file));
    else names.push(file);
  }
  return names.sort();
}

async function confirmExistingPackage(folder) {
  if (!await exists(folder)) return false;
  const stat = await lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Target must be a regular directory: ' + folder);
  if (!await exists(path.join(folder, marker))) {
    throw new Error('Target already exists and is not a managed AgentDeck build. Use a new destination: ' + folder);
  }
  const previous = JSON.parse(await readFile(path.join(folder, marker), 'utf8'));
  if (previous.kind !== 'agentdeck-windows-distribution' || !Array.isArray(previous.files)) {
    throw new Error('Unrecognized output directory: ' + folder);
  }
  const expected = new Set([...previous.files, marker]);
  const extra = (await filesUnder(folder)).find((file) => !expected.has(file));
  if (extra) throw new Error('Output contains extra files. Use a new destination to preserve: ' + extra);
  return true;
}

async function assemble(stage) {
  await cp(path.dirname(require('electron')), stage, { recursive: true });
  const keepLocales = new Set(['zh-cn.pak', 'en-us.pak']);
  const localesDir = path.join(stage, 'locales');
  if (await exists(localesDir)) {
    for (const entry of await readdir(localesDir, { withFileTypes: true })) {
      if (entry.isFile() && /\.pak$/i.test(entry.name) && !keepLocales.has(entry.name.toLowerCase())) {
        await rm(path.join(localesDir, entry.name), { force: true });
      }
    }
  }
  const exe = path.join(stage, 'AgentDeck.exe');
  await rename(path.join(stage, 'electron.exe'), exe);
  const crashReporter = path.join(stage, 'electron_wer.dll');
  if (await exists(crashReporter)) await rename(crashReporter, path.join(stage, 'AgentDeck_wer.dll'));
  await rm(path.join(stage, 'resources', 'default_app.asar'), { force: true });
  await rcedit(exe, {
    icon: path.join(import.meta.dirname, 'agentdeck.ico'),
    'product-version': meta.version,
    'file-version': meta.version,
    'version-string': {
      ProductName: meta.productName,
      FileDescription: 'AgentDeck Windows 协作工作台',
      CompanyName: 'AgentDeck',
      InternalName: 'AgentDeck',
      OriginalFilename: 'AgentDeck.exe',
    },
  });

  const appDir = path.join(stage, 'resources', 'app');
  const appDesktop = path.join(appDir, 'desktop');
  await mkdir(appDesktop, { recursive: true });
  await cp(path.join(desktop, 'README.md'), path.join(stage, '试用说明.md'));
  await cp(path.join(desktop, 'CHANGELOG.md'), path.join(stage, '版本记录.md'));
  await cp(path.join(desktop, 'CLI-ADAPTERS.md'), path.join(stage, 'CLI-ADAPTERS.md'));
  const appManifest = {
    name: meta.name, productName: meta.productName, version: meta.version,
    description: meta.description, main: meta.main,
  };
  await writeFile(path.join(appDir, 'package.json'), JSON.stringify(appManifest, null, 2) + '\n');
  for (const name of ['preload.cjs', 'sample', 'extensions', 'cli-examples', 'CLI-ADAPTERS.md']) {
    await cp(path.join(desktop, name), path.join(appDesktop, name), { recursive: true });
  }
  const appCore = path.join(appDesktop, 'core');
  await mkdir(path.join(appCore, 'windows-job'), { recursive: true });
  await Promise.all([
    cp(path.join(desktop, 'core', 'agy-login-terminal.cjs'), path.join(appCore, 'agy-login-terminal.cjs')),
    cp(path.join(desktop, 'core', 'windows-job', 'AgentDeck.ProjectJob.exe'), path.join(appCore, 'windows-job', 'AgentDeck.ProjectJob.exe')),
  ]);
  await mkdir(path.join(appDesktop,'scripts'), {recursive:true});
  await cp(path.join(import.meta.dirname,'agentdeck.ico'),path.join(appDesktop,'scripts','agentdeck.ico'));
  await Promise.all([
    buildMain(path.join(appDesktop, 'main.cjs'), { bundle: true }),
    buildUI(path.join(appDesktop, 'compiled')),
  ]);

  const ptySource=path.join(root,'node_modules','node-pty');
  const ptyTarget=path.join(appDir,'node_modules','node-pty');
  const arch='win32-'+process.arch;
  await mkdir(path.join(ptyTarget,'prebuilds',arch),{recursive:true});
  for(const name of ['lib','package.json','LICENSE',...['conpty.node','conpty_console_list.node'].map(n=>path.join('prebuilds',arch,n))]){
    await cp(path.join(ptySource,name),path.join(ptyTarget,name),{
      recursive:true,
      ...(name==='lib'?{filter:src=>!/\.(?:test\.js|map)$/i.test(src) && path.basename(src).toLowerCase()!=='unixterminal.js'}:{}),
    });
  }
  const licenses = path.join(stage, 'resources', 'licenses');
  await mkdir(licenses, { recursive: true });
  for (const name of ['react', 'react-dom', 'scheduler', 'uqr', 'node-pty']) {
    await cp(path.join(root, 'node_modules', name, 'LICENSE'), path.join(licenses, name + '.txt'));
  }
  for (const [pkg, targetName] of [
    ['@noble/curves', 'noble-curves.txt'],
    ['@noble/hashes', 'noble-hashes.txt'],
  ]) {
    await cp(path.join(root, 'node_modules', pkg, 'LICENSE'), path.join(licenses, targetName));
  }
  const record = {
    kind: 'agentdeck-windows-distribution', version: meta.version,
    electron: meta.devDependencies?.electron || meta.dependencies?.electron, files: await filesUnder(stage),
  };
  await writeFile(path.join(stage, marker), JSON.stringify(record, null, 2) + '\n');
}

if (process.platform !== 'win32') throw new Error('Build the Windows package on Windows.');
if (process.argv.length > 3) throw new Error('Usage: npm run package:win -- [destination-folder]');
const requested = path.resolve(process.argv[2] || path.join(root, 'release', 'Windows'));
const parent = path.dirname(requested);
if (parent === requested) throw new Error('A drive root is not a package destination.');
await mkdir(parent, { recursive: true });
const actualParent = await realpath(parent);
const target = path.join(actualParent, path.basename(requested));
const replacing = await confirmExistingPackage(target);
const scratch = await mkdtemp(path.join(actualParent, '.agentdeck-build-'));
const stage = path.join(scratch, 'current');
const old = path.join(scratch, 'previous');
let keepScratch = false;

try {
  await assemble(stage);
  if (replacing) await rename(target, old);
  try {
    await rename(stage, target);
  } catch (error) {
    if (replacing) {
      try { await rename(old, target); }
      catch (restoreError) {
        keepScratch = true;
        throw new AggregateError([error, restoreError], 'Previous package preserved at ' + old);
      }
    }
    throw error;
  }
  console.log('Windows app: ' + path.join(target, 'AgentDeck.exe'));
} finally {
  if (!keepScratch) {
    const owned = await realpath(scratch);
    if (path.dirname(owned) !== actualParent || !path.basename(owned).startsWith('.agentdeck-build-')) {
      throw new Error('Refusing to clean unexpected build directory: ' + owned);
    }
    await rm(owned, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  }
}
