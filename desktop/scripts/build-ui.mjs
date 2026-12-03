import { access, cp, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const desktop = path.resolve(import.meta.dirname, '..');
const source = path.join(desktop, 'ui');

export async function buildUI(output = path.join(desktop, 'compiled')) {
  await Promise.all(['src.jsx', 'index.html', 'style.css'].map((name) => access(path.join(source, name))));
  await mkdir(output, { recursive: true });
  await build({
    absWorkingDir: source,
    entryPoints: ['src.jsx'],
    outdir: output,
    entryNames: 'ui',
    assetNames: 'assets/[name]-[hash]',
    bundle: true,
    platform: 'browser',
    target: 'chrome150',
    format: 'iife',
    jsx: 'automatic',
    minify: true,
    legalComments: 'eof',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: {
      '.svg': 'file',
      '.png': 'file',
      '.webp': 'file',
      '.woff': 'file',
      '.woff2': 'file',
    },
  });

  // Keep the HTML shell, declared stylesheet and local images available under file://.
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || /\.[cm]?[jt]sx?$/.test(entry.name)) continue;
    await cp(path.join(source, entry.name), path.join(output, entry.name), {
      recursive: entry.isDirectory(),
      filter: (file) => !/\.[cm]?[jt]sx?$/.test(file),
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildUI();
  console.log('Built desktop/compiled/index.html and ui.js');
}
