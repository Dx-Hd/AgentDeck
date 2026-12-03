const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getSearchView } = require('./search.js');

test('查询成功且返回零条时使用空结果状态', () => {
  const result = getSearchView([]);
  assert.equal(result.kind, 'empty');
  assert.ok(result.message.trim());
});

test('请求失败时保留网络错误与重试提示', () => {
  const result = getSearchView([], true);
  assert.equal(result.kind, 'error');
  assert.match(result.message, /重试/);
  assert.notEqual(result.message, getSearchView([]).message);
});

test('有商品时显示匹配数量', () => {
  assert.deepEqual(getSearchView(['马克杯']), { kind: 'results', message: '找到 1 件商品' });
});

