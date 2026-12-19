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

test('支持列表、引用、表格、分割线、斜体与代码块头栏复制按钮，且不误伤标识符', () => {
  const html = render([
    '变量 foo_bar_baz 和 *斜体* 以及 **加粗**。',
    '',
    '> 第一行引用',
    '> 第二行引用',
    '',
    '- 苹果',
    '- 香蕉',
    '',
    '1. 步骤一',
    '2. 步骤二',
    '',
    '---',
    '',
    '| 名称 | 说明 |',
    '| --- | --- |',
    '| A | 内容 A |',
    '',
    '```js',
    'console.log(1);',
    '```',
  ].join('\n'));

  assert.ok(html.includes('foo_bar_baz'));
  assert.ok(html.includes('<em>斜体</em>'));
  assert.ok(html.includes('<strong>加粗</strong>'));
  assert.ok(html.includes('<blockquote><p>第一行引用\n第二行引用</p></blockquote>'));
  assert.ok(html.includes('<ul><li>苹果</li><li>香蕉</li></ul>'));
  assert.ok(html.includes('<ol><li>步骤一</li><li>步骤二</li></ol>'));
  assert.ok(html.includes('<hr/>'));
  assert.ok(html.includes('<div class="rich-table-wrap"><table><thead><tr><th>名称</th><th>说明</th></tr></thead><tbody><tr><td>A</td><td>内容 A</td></tr></tbody></table></div>'));
  assert.ok(html.includes('<div class="code-block-head"><span class="code-block-lang">js</span><button type="button" class="code-copy-btn"'));
  assert.ok(html.includes('<pre class="code-block" aria-label="js">console.log(1);</pre>'));
});
