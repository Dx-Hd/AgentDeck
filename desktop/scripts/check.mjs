import { spawnSync } from 'node:child_process';
import { access, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, transform } from 'esbuild';

const defaultRoot = path.resolve(import.meta.dirname, '../..');

async function exists(file) {
  try { await access(file); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function listCssFiles(dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) result.push(...await listCssFiles(full));
    else if (/\.css$/i.test(entry.name)) result.push(full);
  }
  return result.sort();
}

export async function runChecks({ root = defaultRoot } = {}) {
  const desktop = path.join(root, 'desktop');
  const errors = [];
  const summary = {
    manifest: false,
    syntaxFiles: 0,
    bundleMain: false,
    bundleUi: false,
    cssFiles: 0,
    ipc: 'skipped',
    tsc: 'skipped',
  };

  // 1. Manifest check
  try {
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    if (typeof pkg.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(pkg.version)) {
      errors.push(`package.json version is not valid semver: ${String(pkg.version)}`);
    }
    if ('allowScripts' in pkg) {
      errors.push('package.json contains obsolete allowScripts field.');
    }
    if (!pkg.engines?.node) {
      errors.push('package.json is missing engines.node.');
    }
    summary.manifest = true;
  } catch (error) {
    errors.push(`Manifest check failed: ${error.message}`);
  }

  // 2. Syntax check for core, preload, and scripts
  const syntaxTargets = [path.join(desktop, 'preload.cjs')];
  for (const [folder, pattern] of [
    [path.join(desktop, 'core'), /\.cjs$/i],
    [path.join(desktop, 'scripts'), /\.(?:cjs|mjs)$/i],
  ]) {
    if (!await exists(folder)) continue;
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (entry.isFile() && pattern.test(entry.name)) syntaxTargets.push(path.join(folder, entry.name));
    }
  }
  for (const file of syntaxTargets) {
    try {
      const code = await readFile(file, 'utf8');
      await transform(code, {
        loader: 'js',
        sourcefile: path.relative(root, file),
        target: 'node24',
        format: file.endsWith('.mjs') ? 'esm' : 'cjs',
      });
      summary.syntaxFiles++;
    } catch (error) {
      errors.push(`Syntax error in ${path.relative(root, file)}: ${error.message}`);
    }
  }

  // 3. Bundle dry-runs (main + ui)
  try {
    await build({
      entryPoints: [path.join(desktop, 'main.cts')],
      outfile: path.join(os.tmpdir(), 'agentdeck-check-main.cjs'),
      bundle: true,
      platform: 'node',
      target: 'node24',
      format: 'cjs',
      external: ['electron', 'node-pty'],
      write: false,
      logLevel: 'silent',
    });
    summary.bundleMain = true;
  } catch (error) {
    errors.push(`Main bundle check failed: ${error.message}`);
  }

  try {
    await build({
      absWorkingDir: path.join(desktop, 'ui'),
      entryPoints: ['src.jsx'],
      outdir: path.join(os.tmpdir(), 'agentdeck-check-ui'),
      entryNames: 'ui',
      chunkNames: 'chunks/[name]-[hash]',
      assetNames: 'assets/[name]-[hash]',
      bundle: true,
      splitting: true,
      platform: 'browser',
      target: 'chrome150',
      format: 'esm',
      jsx: 'automatic',
      write: false,
      logLevel: 'silent',
      define: { 'process.env.NODE_ENV': '"production"' },
      loader: {
        '.svg': 'file',
        '.png': 'file',
        '.webp': 'file',
        '.woff': 'file',
        '.woff2': 'file',
      },
    });
    summary.bundleUi = true;
  } catch (error) {
    errors.push(`UI bundle check failed: ${error.message}`);
  }

  // 4. CSS regression check (disallowed undefined var(--line))
  const uiDir = path.join(desktop, 'ui');
  if (await exists(uiDir)) {
    const cssFiles = await listCssFiles(uiDir);
    for (const file of cssFiles) {
      summary.cssFiles++;
      const text = await readFile(file, 'utf8');
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (/var\(\s*--line\s*[,)]/.test(lines[i])) {
          errors.push(`Undefined CSS token var(--line) in ${path.relative(root, file)}:${i + 1}`);
        }
      }
    }
  }

  // 5. IPC contract alignment check (preload.cjs vs main.cts handlers)
  try {
    const preloadSrc = await readFile(path.join(desktop, 'preload.cjs'), 'utf8');
    const mainSrc = await readFile(path.join(desktop, 'main.cts'), 'utf8');
    const preloadMethods = new Set();
    const listMatch = preloadSrc.match(/for\s*\(\s*const\s+method\s+of\s*\[([\s\S]*?)\]\s*\)/);
    if (listMatch) {
      for (const m of listMatch[1].matchAll(/'([a-zA-Z0-9_]+)'/g)) preloadMethods.add(m[1]);
    }
    for (const m of preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*'deck:([a-zA-Z0-9_]+)'/g)) {
      preloadMethods.add(m[1]);
    }
    const mainMethods = new Set();
    const handlersStart = mainSrc.indexOf('const handlers={');
    if (handlersStart === -1) throw new Error('Could not locate const handlers={ in desktop/main.cts');
    const braceStart = mainSrc.indexOf('{', handlersStart);
    let depth = 0;
    let lineStart = true;
    let i = braceStart;
    while (i < mainSrc.length) {
      const ch = mainSrc[i];
      if (ch === "'" || ch === '"') {
        const quote = ch;
        i++;
        while (i < mainSrc.length) {
          if (mainSrc[i] === '\\') { i += 2; continue; }
          if (mainSrc[i] === quote) { i++; break; }
          i++;
        }
        continue;
      }
      if (ch === '/' && mainSrc[i + 1] === '/') {
        while (i < mainSrc.length && mainSrc[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && mainSrc[i + 1] === '*') {
        i += 2;
        while (i < mainSrc.length && !(mainSrc[i] === '*' && mainSrc[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      if (depth === 1 && lineStart) {
        const rest = mainSrc.slice(i);
        const keyMatch = rest.match(/^\s*([a-zA-Z0-9_]+)\s*(?:[:,]|$)/);
        if (keyMatch && !['return', 'const', 'let', 'if', 'else'].includes(keyMatch[1])) {
          mainMethods.add(keyMatch[1]);
        }
        lineStart = false;
      }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) break;
      } else if (ch === '\n') lineStart = true;
      i++;
    }
    const missingInMain = [...preloadMethods].filter(m => !mainMethods.has(m)).sort();
    const missingInPreload = [...mainMethods].filter(m => !preloadMethods.has(m)).sort();
    if (missingInMain.length || missingInPreload.length) {
      summary.ipc = 'failed';
      if (missingInMain.length) errors.push(`IPC methods exposed in preload.cjs but missing in main.cts handlers: ${missingInMain.join(', ')}`);
      if (missingInPreload.length) errors.push(`IPC handlers registered in main.cts but missing in preload.cjs: ${missingInPreload.join(', ')}`);
    } else {
      summary.ipc = `${preloadMethods.size} ok`;
    }
  } catch (error) {
    summary.ipc = 'failed';
    errors.push(`IPC contract check failed: ${error.message}`);
  }

  // 6. Optional TypeScript check when tsc is installed locally
  const tscBin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc');
  if (await exists(tscBin)) {
    const result = spawnSync(tscBin, ['--noEmit'], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      shell: process.platform === 'win32',
    });
    if (result.status === 0) summary.tsc = 'passed';
    else {
      summary.tsc = 'failed';
      errors.push(`tsc --noEmit failed:\n${(result.stdout || '') + (result.stderr || '')}`.trim());
    }
  }

  return { ok: errors.length === 0, errors, summary };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runChecks();
  if (!result.ok) {
    console.error('[check] Failed:');
    for (const err of result.errors) console.error(' -', err);
    process.exitCode = 1;
  } else {
    const s = result.summary;
    console.log(
      `[check] OK · manifest=${s.manifest ? 'ok' : 'fail'} · syntax=${s.syntaxFiles} files · main=${s.bundleMain ? 'ok' : 'fail'} · ui=${s.bundleUi ? 'ok' : 'fail'} · css=${s.cssFiles} files · ipc=${s.ipc} · tsc=${s.tsc}`
    );
  }
}
