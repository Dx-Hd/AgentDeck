import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { stageDeviceClient } from './build-device-network.mjs';

const desktop = path.resolve(import.meta.dirname, '..');

export async function buildMain(output = path.join(desktop, 'main.cjs')) {
  await build({
    entryPoints: [path.join(desktop, 'main.cts')],
    outfile: output,
    platform: 'node',
    target: 'node24',
    format: 'cjs',
  });
  const target = path.dirname(path.resolve(output));
  if (target !== desktop) await stageDeviceClient(path.join(target, 'core'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildMain();
  console.log('Built desktop/main.cjs');
}
