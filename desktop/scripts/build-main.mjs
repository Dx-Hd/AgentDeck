import { writeFile, readdir, readFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildDeviceClient, stageDeviceClient } from './build-device-network.mjs';

const desktop = path.resolve(import.meta.dirname, '..');

// Include local source edits even when a preview uses the release version.
// Resolve once at build time; the packaged app never needs Git.
async function buildIdentity(dev = false) {
  let commit = '';
  try {
    commit = execFileSync('git', ['rev-parse','--short=8','HEAD'], {
      cwd:desktop, windowsHide:true, stdio:['ignore','pipe','ignore'], encoding:'utf8',
    }).trim();
  } catch { /* Source archives still have a reproducible build id. */ }
  if (dev) return [commit, 'dev'].filter(Boolean).join(' / ');
  const files = ['../package-lock.json','main.cts','preload.cjs'];
  const folders = await Promise.all(['core','ui','extensions'].map(async (folder) => {
    const entries = await readdir(path.join(desktop,folder),{recursive:true,withFileTypes:true});
    return entries.filter(file => file.isFile()).map(file => path.relative(desktop,path.join(file.parentPath,file.name)).replaceAll('\\','/'));
  }));
  for (const list of folders) files.push(...list);
  files.sort();
  const buffers = new Array(files.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(16, files.length) }, async () => {
    while (next < files.length) {
      const idx = next++;
      buffers[idx] = await readFile(path.join(desktop, files[idx]));
    }
  });
  await Promise.all(workers);
  const hash = createHash('sha256');
  for (let i = 0; i < files.length; i++) hash.update(files[i]).update('\0').update(buffers[i]).update('\0');
  return [commit,hash.digest('hex').slice(0,10)].filter(Boolean).join(' / ');
}

export async function buildMain(output = path.join(desktop, 'main.cjs'), options = {}) {
  const dev = Boolean(options.dev ?? (process.env.DEV === '1'));
  const bundle = Boolean(options.bundle ?? false);
  await build({
    entryPoints: [path.join(desktop, 'main.cts')],
    outfile: output,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    ...(bundle ? { bundle: true, external: ['electron', 'node-pty'] } : {}),
    define: { __AGENTDECK_BUILD__: JSON.stringify(await buildIdentity(dev)) },
    sourcemap: dev ? 'inline' : false,
  });
  const target = path.dirname(path.resolve(output));
  if (target !== desktop) {
    const coreOut = path.join(target, 'core');
    await mkdir(coreOut, { recursive: true });
    const tasks = [stageDeviceClient(coreOut)];
    if (bundle) {
      tasks.push(build({
        entryPoints: [path.join(desktop, 'core', 'history-search-worker.cjs')],
        outfile: path.join(coreOut, 'history-search-worker.cjs'),
        bundle: true,
        platform: 'node',
        target: 'node24',
        format: 'cjs',
        external: ['electron', 'node-pty'],
        sourcemap: dev ? 'inline' : false,
      }));
    }
    await Promise.all(tasks);
  } else await writeFile(path.join(desktop, 'device-network-client.js'), await buildDeviceClient());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dev = process.argv.includes('--dev') || process.env.DEV === '1';
  const bundle = process.argv.includes('--bundle');
  await buildMain(undefined, { dev, bundle });
  console.log('Built desktop/main.cjs');
}
