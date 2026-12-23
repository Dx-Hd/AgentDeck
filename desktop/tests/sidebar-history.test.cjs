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

test('sidebar search matches the first automation state and only the latest followup state', async () => {
  const {filterProjectGroups, historyBlocks} = await historyApi;
  const {HistoryProjection} = require('../core/history-projection.cjs');
  const projection = new HistoryProjection({threads:new Map()});
  const thread = {...run('daily', 1, 'daily'), title:'数据核对'};
  thread.runs[0].source.name = '日报核对';
  thread.runs.push({state:'failed'});
  const stateName = state => ({completed:'已完成', failed:'失败', interrupted:'已中断'}[state]);
  const search = (entry, query) => {
    const group = {name:'示例商城', path:thread.project, history:historyBlocks([entry])};
    return filterProjectGroups([group], query, stateName).flatMap(match => match.history.flatMap(block => ids(block.items)));
  };

  for (const entry of [thread, projection.remember(thread)]) {
    assert.deepEqual(search(entry, '日报 失败'), ['daily']);
    assert.deepEqual(search(entry, '日报 已完成'), ['daily']);
    assert.deepEqual(search(entry, '日报 09:01 失败'), ['daily']);
  }
  thread.runs.push({state:'interrupted'});
  for (const entry of [thread, projection.remember(thread)]) {
    assert.deepEqual(search(entry, '日报 已中断'), ['daily']);
    assert.deepEqual(search(entry, '日报 失败'), []);
    assert.deepEqual(search(entry, '日报 已完成'), ['daily']);
  }
});

test('sidebar project search returns the same project before and after its first conversation', async () => {
  const {filterProjectGroups} = await historyApi;
  const {projectGroups} = await import('../ui/project-groups.mjs');
  const portal = 'D:\\Atlas\\Portal';
  const otherPortal = 'D:\\Other\\Portal';
  const thread = {id:'portal-task', title:'上线清单', project:portal};
  const search = (groups, query) => filterProjectGroups(groups, query, state => state);
  const paths = groups => groups.map(group => group.path);
  const emptyProjects = projectGroups([], otherPortal, [portal, otherPortal]);
  const projectsWithHistory = projectGroups([thread], otherPortal, [portal, otherPortal]);

  for (const groups of [emptyProjects, projectsWithHistory]) {
    for (const query of ['atlas portal', 'PORTAL   ATLAS', portal, 'D:/Atlas/Portal', 'D:/Atlas\\Portal']) {
      assert.deepEqual(paths(search(groups, query)), [portal], query);
    }
    assert.deepEqual(paths(search(groups, 'Portal')), [portal, otherPortal]);
    assert.deepEqual(search(groups, 'atlas missing'), []);
  }
  assert.deepEqual(search(emptyProjects, thread.title), []);
  const titleResults = search(projectsWithHistory, thread.title);
  assert.deepEqual(paths(titleResults), [portal]);
  assert.deepEqual(titleResults[0].history.flatMap(block => ids(block.items)), [thread.id]);
});

test('sidebar search matches a quoted Windows project path exactly before and after its first conversation', async () => {
  const {filterProjectGroups} = await historyApi;
  const {projectGroups} = await import('../ui/project-groups.mjs');
  const portal = 'D:\\Work Space\\Portal';
  const archive = 'D:\\Archive\\Portal';
  const oldPortal = 'D:\\Work Space\\Portal-old';
  const thread = {id:'work-portal-task', title:'部署确认清单', project:portal};
  const search = (groups, query) => filterProjectGroups(groups, query, state => state);

  for (const threads of [[], [thread]]) {
    const groups = projectGroups(threads, archive, [portal, archive]);
    assert.deepEqual(search(groups, 'Portal').map(group => group.path), [portal, archive]);
    for (const query of [portal, 'd:/work space/portal', 'Work Portal']) {
      assert.deepEqual(search(groups, query).map(group => group.path), [portal], query);
    }

    const withOldPortal = projectGroups(threads, archive, [portal, archive, oldPortal]);
    const target = withOldPortal.find(group => group.path === portal);
    for (const query of [`"${portal}"`, '"d:/work space/portal"']) {
      const matches = search(withOldPortal, query);
      assert.equal(matches.length, 1, query);
      assert.equal(matches[0], target, query);
    }
    assert.deepEqual(search(withOldPortal, '"d:/work space/porta"'), []);
  }
});

test('带引号的项目路径可追加标题和状态，排除同名和近似路径下的同标题任务', async () => {
  const {filterProjectGroups} = await historyApi;
  const {projectGroups} = await import('../ui/project-groups.mjs');
  const portal = 'D:/Work Space/Portal';
  const threads = [portal, portal+'-old', 'D:/Archive/Portal'].map((project,i) =>
    ({id:String(i), project, title:'上线清单', latestRunState:'failed'}));
  const groups = projectGroups([...threads, {id:'other', project:portal, title:'其他任务'}]);
  const search = suffix => filterProjectGroups(groups, '"D:\\WORK Space\\Portal"  '+suffix, () => '失败');
  const matches = search('上线 失败');
  assert.deepEqual(matches.map(group => group.path), [portal]);
  assert.deepEqual(matches[0].history.flatMap(block => ids(block.items)), ['0']);
  assert.deepEqual(search('不存在'), []);
});

test('精确路径后的任务词与目录重名时仍筛选历史，普通项目搜索保留全部任务', async () => {
  const {filterProjectGroups} = await historyApi;
  const {projectGroups} = await import('../ui/project-groups.mjs');
  const project = 'D:/Work Space/Portal';
  const groups = projectGroups(['Portal 上线清单', '数据核对'].map((title,i) => ({id:String(i),title,project})));
  const search = query => filterProjectGroups(groups, query, String);
  assert.deepEqual(search('"D:/Work Space/Portal" Portal')[0].history.flatMap(block => ids(block.items)), ['0']);
  assert.deepEqual(search('"D:/Work Space/Portal" Work'), []);
  assert.deepEqual(search('Portal'), groups);
  assert.deepEqual(search('"D:/Work Space/Portal"'), groups);
});

test('sidebar search distinguishes project matches from history matches in each project', async () => {
  const {filterProjectGroups, historyBlocks} = await historyApi;
  const latest = run('latest', 25);
  const older = {...run('older', 1, 'nightly', 'failed'), title:'旧任务独有标题'};
  const history = historyBlocks([latest, older]);
  const portal = {name:'Portal', path:'D:/Atlas/Portal', history};
  const admin = {name:'Admin', path:'D:/Atlas/Admin', history:historyBlocks([{...latest, title:'Portal'}])};
  const search = query => filterProjectGroups([portal, admin], query, state => state === 'failed' ? '失败' : '已完成');

  for (const query of ['Portal', 'atlas portal']) {
    const [projectMatch, historyMatch] = search(query);
    assert.equal(projectMatch, portal);
    assert.equal(historyMatch.path, admin.path);
    assert.equal(historyMatch.historyFiltered, true);
  }
  for (const query of ['Portal 旧任务独有标题', 'Atlas\\Portal 旧任务独有标题', 'Portal 失败', 'Portal 09:01']) {
    const [match] = search(query);
    assert.equal(match.historyFiltered, true);
    assert.deepEqual(ids(match.history[0].items), ['older']);
  }
  const [ruleMatch] = search('Portal 夜间检查');
  assert.equal(ruleMatch.historyFiltered, true);
  assert.deepEqual(ids(ruleMatch.history[0].items), ['latest', 'older']);
});
