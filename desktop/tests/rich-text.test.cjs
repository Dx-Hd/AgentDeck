const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { buildSync } = require('esbuild');
const { createElement } = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const { outputFiles } = buildSync({
  entryPoints: [path.join(__dirname, '../ui/components.jsx')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['react'],
  write: false,
});
const components = { exports: {} };
new Function('require', 'module', outputFiles[0].text)(require, components);
const render = text => renderToStaticMarkup(createElement(components.exports.RichText, { text }));

const mallPath = 'D:/Codex/exports/AgentDeck/自开发-2026-12-03/03-商城试用/示例商城/search.js:6';
const mallReference = `[search.js](<${mallPath}>)`;

test('模型回复将商城路径和既有 file URI 渲染为带提示的文件标签', () => {
  const references = [
    ['search.js', mallPath, mallReference],
    ['browse.js', 'file:///D:/workspace/browse.js:8'],
    ['readme.md', 'file:///D:/My Project/readme.md', '[readme.md](<file:///D:/My Project/readme.md>)'],
    ['cart.js', String.raw`D:\Mall\cart.js:12`],
    ['index.js', 'D:/Mall/index.js'],
    ['test.js', String.raw`D:\My Project (local)\test.js`, String.raw`[test.js](<D:\My Project (local)\test.js>)`],
    ['stock.js', String.raw`\\server\share\stock.js`],
  ];
  const html = render(`已更新${references.map(([label, target, reference]) => reference ?? `[${label}](${target})`).join('、')}。`);
  const rendered = [...html.matchAll(/<span class="inline-file" title="([^"]+)"><svg\b[^>]*>.*?<\/svg>([^<]+)<\/span>/g)];

  assert.deepEqual(rendered.map(([, title, label]) => [label, title]), references.map(([label, target]) => [label, target]));
  assert.doesNotMatch(html, /<a\b|<button\b|\[search\.js\]/);
  assert.ok(html.startsWith('<div class="rich-text"><p>已更新<span'));
  assert.ok(html.endsWith('</span>。</p></div>'));
});

test('网址、不完整引用和代码中的文件引用保留原来的展示', () => {
  const html = render([
    '[商城](https://example.com/search.js) [相对路径](D:search.js) [缺少文件](D:/) [缺少右括号](D:/search.js',
    `\`${mallReference}\``,
    '```md',
    mallReference,
    '```',
  ].join('\n'));

  const escapedReference = `[search.js](&lt;${mallPath}&gt;)`;
  assert.doesNotMatch(html, /inline-file/);
  assert.ok(html.includes('[商城](https://example.com/search.js) [相对路径](D:search.js) [缺少文件](D:/) [缺少右括号](D:/search.js'));
  assert.ok(html.includes(`<code>${escapedReference}</code>`));
  assert.ok(html.includes(`<pre class="code-block" aria-label="md">${escapedReference}</pre>`));
});
