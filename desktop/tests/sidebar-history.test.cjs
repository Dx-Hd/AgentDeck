'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const historyApi = import('../ui/sidebar-history.mjs');
const at = minute => new Date(2026, 11, 2, 9, minute, 12).getTime();
const ids = items => items.map(item => item.thread.id);
const run = (id, minute, ruleId = 'nightly', state = 'completed') => ({
  id, title:'夜间检查', project:'C:\\Work', createdAt:at(minute), updatedAt:at(minute),
  runs:[{createdAt:at(minute), state, source:{kind:'automation', id:ruleId, name:'夜间检查'}}],
});

test('the latest actual trigger heads each rule and a selected older thread stays visible', async () => {
  const {historyBlocks, visibleHistory} = await historyApi;
  const retry = run('retried', 11, 'nightly', 'failed');
  retry.updatedAt = at(59);
  const blocks = historyBlocks([retry, run('new', 14), run('paused', 13, 'nightly', 'interrupted'), run('other-rule', 12, 'other')]);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].olderProblems, 2);
  const items = blocks[0].items;
  assert.deepEqual(ids(visibleHistory(items, '', false)), ['new']);
  assert.deepEqual(ids(visibleHistory(items, 'retried', false)), ['new', 'retried']);
  assert.deepEqual(ids(visibleHistory(items, 'new', false)), ['new']);
  assert.deepEqual(ids(visibleHistory(items, '', true)), ['new', 'paused', 'retried']);
});

test('manual followups, matching titles and incomplete old history stay independent', async () => {
  const {historyBlocks, historyTime} = await historyApi;
  const followed = run('followed', 13);
  followed.runs.push({state:'completed', prompt:'手动补充'});
  const sameTitle = {id:'manual', title:'夜间检查', runs:[{state:'completed'}]};
  const orphan = run('unknown-rule', 10, '');
  const old = {id:'legacy', title:'旧记录'};
  const items = [followed, run('a', 15), sameTitle, orphan, old, run('b', 8)];
  assert.deepEqual(historyBlocks([]), []);
  assert.deepEqual(historyBlocks(items).map(block => ids(block.items)), [['followed'], ['a','b'], ['manual'], ['unknown-rule'], ['legacy']]);
  const legacy = {id:'old-run', updatedAt:at(3), runs:[{source:{kind:'automation', id:'old'}, createdAt:'无效'}]};
  assert.equal(historyBlocks([legacy])[0].items[0].at, at(3));
  assert.equal(historyTime(historyBlocks([{...legacy, updatedAt:null}])[0].items[0].at), null);
});

test('search reaches older runs by historic name, project, time and failure state', async () => {
  const {historyBlocks, filterHistory, historyTime} = await historyApi;
  const older = run('renamed', 1, 'nightly', 'failed');
  older.title = '改名前的检查';
  const blocks = historyBlocks([run('current', 25), older]);
  const search = query => filterHistory(blocks, '示例商城 C:\\Work', query, state => state === 'failed' ? '失败' : '已完成').flatMap(block => ids(block.items));
  assert.deepEqual(search('改名前'), ['renamed']);
  assert.deepEqual(search('示例商城 09:01 失败'), ['renamed']);
  assert.deepEqual(search('09:25'), ['current']);
  assert.deepEqual(search('work'), ['current','renamed']);
  assert.deepEqual(search('不存在'), []);
  const time = historyTime(at(1), new Date(at(20)));
  assert.equal(time.short, '09:01:12');
  assert.equal(time.full, '2026-12-02 09:01:12');
  assert.equal(historyTime(at(1), new Date(2027, 0, 1)).short, '2026-12-02 09:01:12');
});
