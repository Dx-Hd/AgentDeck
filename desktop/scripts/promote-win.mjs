import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { buildMain } from './build-main.mjs';
import { buildUI } from './build-ui.mjs';

// Promote an inspected versioned package within one distribution directory.
const repository = path.resolve(import.meta.dirname, '../..');
const metadata = createRequire(import.meta.url)('../../package.json');
const versionNumber = /^\d+\.\d+\.\d+$/;
const base = process.argv[2];
if (process.platform !== 'win32' || process.argv.length !== 3 || !path.isAbsolute(base)) {
  throw new Error('Usage: node desktop/scripts/promote-win.mjs ABSOLUTE_RELEASE_DIRECTORY');
}
const parent = await fs.realpath(base);
if (path.dirname(parent) === parent) throw new Error('Choose a release directory inside a drive.');
const version = metadata.version;
if (!versionNumber.test(version)) throw new Error('Expected a numeric release version.');
const stable = path.join(parent, 'Windows');
const candidate = path.join(parent, 'Windows-' + version);

async function inventory(folder, relative = '') {
  const entries = await fs.readdir(path.join(folder, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const name = path.posix.join(relative, entry.name);
    if (entry.isDirectory() && !entry.isSymbolicLink()) files.push(...await inventory(folder, name));
    else if (entry.isFile()) files.push(name);
    else throw new Error('Unexpected package entry: ' + name);
  }
  return files.sort();
}

async function inspect(folder) {
  const resolved = await fs.realpath(folder);
  if (resolved !== folder || path.dirname(resolved) !== parent || (await fs.lstat(folder)).isSymbolicLink()) {
    throw new Error('Unexpected package location: ' + resolved);
  }
  const marker = '.agentdeck-package.json';
  const manifest = JSON.parse(await fs.readFile(path.join(folder, marker), 'utf8'));
  const app = JSON.parse(await fs.readFile(path.join(folder, 'resources/app/package.json'), 'utf8'));
  if (manifest.kind !== 'agentdeck-windows-distribution' || !versionNumber.test(manifest.version) ||
      app.version !== manifest.version || app.name !== metadata.name) throw new Error('Not an AgentDeck distribution: ' + folder);
  const actual = await inventory(folder);
  const expected = [...manifest.files, marker].sort();
  if (!actual.includes('AgentDeck.exe') || actual.length !== expected.length || actual.some((entry, i) => entry !== expected[i])) {
    throw new Error('Package file list differs from its release manifest: ' + folder);
  }
  return { version: manifest.version, files: actual.length };
}

const current = await inspect(stable);
if (current.version === version) {
  console.log('Already current: ' + stable);
} else {
  const incoming = await inspect(candidate);
  if (incoming.version !== version) throw new Error('The candidate version differs from the source package.');
  const sourceDir = path.join(repository, 'desktop');
  const packaged = path.join(candidate, 'resources/app/desktop');
  await Promise.all([buildMain(), buildUI()]);
  const sourceFiles = ['main.cjs', 'preload.cjs', 'CLI-ADAPTERS.md', 'scripts/agentdeck.ico'];
  for (const name of ['core', 'cli-examples', 'extensions', 'sample']) {
    sourceFiles.push(...(await inventory(path.join(sourceDir, name))).map(file => name + '/' + file));
  }
  sourceFiles.push(...(await inventory(path.join(packaged, 'compiled'))).map(file => 'compiled/' + file));
  const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
  for (const name of sourceFiles) {
    if (await hash(path.join(sourceDir, name)) !== await hash(path.join(packaged, name))) {
      throw new Error('Rebuild after the change to ' + name);
    }
  }
  if (await hash(path.join(sourceDir, 'README.md')) !== await hash(path.join(candidate, '试用说明.md'))) {
    throw new Error('Rebuild after the change to the user guide.');
  }
  if (await hash(path.join(sourceDir, 'CHANGELOG.md')) !== await hash(path.join(candidate, '版本记录.md'))) {
    throw new Error('Rebuild after the change to the release notes.');
  }
  const archive = path.join(parent, 'Windows-' + current.version);
  const existing = await fs.lstat(archive).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (existing || archive === candidate) throw new Error('The previous version already has an archive: ' + archive);
  await fs.rename(stable, archive);
  try { await fs.rename(candidate, stable); }
  catch (error) {
    try { await fs.rename(archive, stable); }
    catch (restoreError) { throw new AggregateError([error, restoreError], 'The previous release is preserved in ' + archive); }
    throw error;
  }
  console.log(JSON.stringify({ release: version, launch: path.join(stable, 'AgentDeck.exe'), previous: archive, ...incoming, checkedSourceFiles: sourceFiles.length }));
}
