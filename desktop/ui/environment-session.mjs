const kinds = {plan:'分派', work:'执行', review:'审查', continue:'续办', summary:'汇总'};

export function entriesFor(thread) {
  return (thread?.runs || []).flatMap((run, round) =>
    (run.steps || []).map((step, index) => ({run, step, round:round + 1, index:index + 1})));
}

function mostRecent(entries) {
  let chosen, latest = -1;
  for (const entry of entries) {
    const time = Number(entry.step.finishedAt || entry.step.startedAt) || 0;
    if (time >= latest) { chosen = entry; latest = time; }
  }
  return chosen;
}

export function focusedEntry(entries, runId, stepId) {
  const scoped = runId ? entries.filter(entry => entry.run.id === runId) : entries;
  const selected = scoped.find(entry => entry.step.id === stepId);
  if (selected) return selected;
  const running = mostRecent(scoped.filter(({step}) => step.state === 'running'));
  if (running) return running;
  const executed = scoped.filter(({step}) => step.sessionId || step.startedAt || ['completed','failed'].includes(step.state));
  const recent = mostRecent(executed);
  if (recent) return recent;
  return scoped.find(entry => entry.run === scoped.at(-1)?.run);
}

export function stepCaption({step, index}) {
  return index + '. ' + step.roleName + ' · ' + (kinds[step.kind] || '执行');
}

const compactNumber = new Intl.NumberFormat('en-US', {notation:'compact', maximumFractionDigits:1});
export const shortCount = value => compactNumber.format(value).replace('K','k');

export function readUsage(usage) {
  if (!Number.isSafeInteger(usage?.used) || usage.used < 0) return null;
  const capacity = Number.isSafeInteger(usage.capacity) && usage.capacity > 0 ? usage.capacity : null;
  const ratio = capacity === null ? null : usage.used / capacity * 100;
  const percent = ratio === null ? '' : ratio > 0 && ratio < 1 ? '<1%' : Math.round(ratio) + '%';
  return {used:usage.used, capacity, percent};
}
