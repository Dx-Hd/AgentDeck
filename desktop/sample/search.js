'use strict';

// Shared by the sample page and its Node tests.
function getSearchView(items, failed = false) {
  if (failed) return { kind: 'error', message: '网络连接失败，请重试。' };
  if (items.length === 0) return { kind: 'empty', message: '暂无记录' };
  return { kind: 'results', message: '找到 ' + items.length + ' 件商品' };
}

if (typeof module !== 'undefined') module.exports = { getSearchView };

