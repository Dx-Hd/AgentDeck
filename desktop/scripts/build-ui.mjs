import { access, cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, context, transform } from 'esbuild';

const desktop = path.resolve(import.meta.dirname, '..');
const source = path.join(desktop, 'ui');
const globalStylesheets = ['style.css', 'theme.css', 'glass.css', 'studio/studio.css'];

export async function buildUI(output = path.join(desktop, 'compiled'), options = {}) {
  const dev = Boolean(options.dev ?? (process.env.DEV === '1'));
  const watch = Boolean(options.watch);
  await Promise.all(['src.jsx', 'index.html', 'style.css'].map((name) => access(path.join(source, name))));
  await mkdir(output, { recursive: true });
  for (const entry of await readdir(output, { withFileTypes: true })) {
    if (
      ['ui.js', 'ui.js.map', 'ui.css', 'ui.css.map', 'index.html', 'assets', 'chunks', 'studio'].includes(entry.name) ||
      /\.css$/i.test(entry.name)
    ) {
      await rm(path.join(output, entry.name), { recursive: true, force: true });
    }
  }
  const buildOptions = {
    absWorkingDir: source,
    entryPoints: ['src.jsx'],
    outdir: output,
    entryNames: 'ui',
    chunkNames: 'chunks/[name]-[hash]',
    assetNames: 'assets/[name]-[hash]',
    bundle: true,
    splitting: true,
    platform: 'browser',
    target: 'chrome150',
    format: 'esm',
    jsx: 'automatic',
    minify: !dev,
    sourcemap: dev ? 'linked' : false,
    legalComments: 'eof',
    define: { 'process.env.NODE_ENV': dev ? '"development"' : '"production"' },
    loader: {
      '.svg': 'file',
      '.png': 'file',
      '.webp': 'file',
      '.woff': 'file',
      '.woff2': 'file',
    },
  };

  // Copy index.html and non-CSS static assets; minify the 4 global stylesheets
  // in production without duplicating the 32+ CSS files already bundled into ui.css.
  await cp(path.join(source, 'index.html'), path.join(output, 'index.html'));
  await Promise.all(globalStylesheets.map(async (rel) => {
    const dest = path.join(output, rel);
    await mkdir(path.dirname(dest), { recursive: true });
    if (dev) {
      await cp(path.join(source, rel), dest);
      return;
    }
    const raw = await readFile(path.join(source, rel), 'utf8');
    const { code } = await transform(raw, { loader: 'css', minify: true });
    await writeFile(dest, code, 'utf8');
  }));
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || /\.[cm]?[jt]sx?$/.test(entry.name) || entry.name === 'index.html' || /\.css$/i.test(entry.name)) continue;
    await cp(path.join(source, entry.name), path.join(output, entry.name), {
      recursive: entry.isDirectory(),
      filter: (file) => !/\.[cm]?[jt]sx?$/.test(file) && !/\.css$/i.test(file),
    });
  }
  if (watch) {
    const ctx = await context(buildOptions);
    await ctx.watch();
    console.log(`Watching UI (${dev ? 'dev' : 'prod'}) -> ${output}`);
    return ctx;
  }
  await build(buildOptions);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dev = args.includes('--dev') || process.env.DEV === '1';
  const watch = args.includes('--watch');
  await buildUI(undefined, { dev, watch });
  if (!watch) console.log('Built desktop/compiled/index.html and ui.js');
}
