import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { buildDeviceClient, stageDeviceClient } from './build-device-network.mjs';

const desktop = path.resolve(import.meta.dirname, '..');

export async function buildMain(output = path.join(desktop, 'main.cjs'), options = {}) {
  const dev = Boolean(options.dev ?? (process.env.DEV === '1'));
  await build({
    entryPoints: [path.join(desktop, 'main.cts')],
    outfile: output,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
    sourcemap: dev ? 'inline' : false,
  });
  const target = path.dirname(path.resolve(output));
  if (target !== desktop) await stageDeviceClient(path.join(target, 'core'));
  else await writeFile(path.join(desktop, 'device-network-client.js'), await buildDeviceClient());
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dev = process.argv.includes('--dev') || process.env.DEV === '1';
  await buildMain(undefined, { dev });
  console.log('Built desktop/main.cjs');
}
