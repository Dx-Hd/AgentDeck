function startTime(run, thread) {
  for (const value of [run.createdAt, thread.createdAt, thread.updatedAt]) {
    if (value == null || value === '') continue;
    const stamp = new Date(value).getTime();
    if (Number.isFinite(stamp)) return stamp;
  }
  return null;
}

export function historyTime(stamp, today = new Date()) {
  if (!Number.isFinite(stamp)) return null;
  const date = new Date(stamp);
  const two = value => String(value).padStart(2, '0');
  const day = two(date.getMonth() + 1) + '-' + two(date.getDate());
  const calendar = date.getFullYear() + '-' + day;
  const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join(':');
  const sameYear = date.getFullYear() === today.getFullYear();
  const sameDay = sameYear && date.getMonth() === today.getMonth() && date.getDate() === today.getDate();
  return {
    iso: date.toISOString(),
    full: calendar + ' ' + time,
    short: sameDay ? time : (sameYear ? day : calendar) + ' ' + time,
  };
}

// Threads arrive in project activity order. A late retry can update a thread
// from yesterday, so the head of a rule uses the original run's start time.
export function historyBlocks(threads) {
  const blocks = [];
  const rules = new Map();
  for (const thread of threads) {
    const first = thread.firstRun ?? thread.runs?.[0];
    const run = first?.source?.kind === 'automation' ? first : null;
    const item = {thread, run, at: run ? startTime(run, thread) : null};
    const ruleId = run?.source.id;
    if ((thread.runCount ?? thread.runs?.length) !== 1 || typeof ruleId !== 'string' || !ruleId.trim()) {
      blocks.push({items:[item]});
      continue;
    }
    let block = rules.get(ruleId);
    if (!block) {
      block = {ruleId, items:[]};
      rules.set(ruleId, block);
      blocks.push(block);
    }
    block.items.push(item);
  }
  for (const block of rules.values()) {
    block.items.sort((a, b) => (b.at ?? -Number.MAX_VALUE) - (a.at ?? -Number.MAX_VALUE));
    block.olderProblems = block.items.slice(1).filter(({run}) => run.state === 'failed' || run.state === 'interrupted').length;
  }
  return blocks;
}

export function filterHistory(blocks, projectLabel, filter, stateName) {
  const terms = filter.trim().toLowerCase().split(/\s+/);
  const project = projectLabel.toLowerCase();
  if (terms.every(term => project.includes(term))) return blocks;
  const result = [];
  for (const block of blocks) {
    const items = block.items.filter(({thread, run, at}) => {
      const text = [project, thread.title, run?.source.name, run && stateName(run.state)].join(' ').toLowerCase();
      if (terms.every(term => text.includes(term))) return true;
      if (!run) return false;
      const time = historyTime(at)?.full || '';
      return terms.every(term => text.includes(term) || time.includes(term));
    });
    if (items.length) result.push({...block, items});
  }
  return result;
}

export function visibleHistory(items, selected, reveal) {
  if (reveal || items.length < 2) return items;
  const pinned = items.find(item => item.thread.id === selected);
  return pinned && pinned !== items[0] ? [items[0], pinned] : [items[0]];
}

export function pageHistory(blocks,limit,selected) {
  const visible=blocks.slice(0,limit);
  if(selected && blocks.length>limit && !visible.some(block=>block.items.some(item=>item.thread.id===selected))) {
    const current=blocks.slice(limit).find(block=>block.items.some(item=>item.thread.id===selected));
    if(current)visible.push(current);
  }
  return visible;
}
