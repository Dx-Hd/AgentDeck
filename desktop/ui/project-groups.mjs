import { historyBlocks } from './sidebar-history.mjs';
import { projectTeamKey } from '../core/project-team.cjs';

export function projectGroups(threads = [], activeProject = '', selectedProjects = [], removedProjects = [], pinnedProjects = []) {
  const groups = new Map();
  function add(path) {
    const key = projectTeamKey(path);
    if (groups.has(key)) return groups.get(key);
    const parts = String(path || '').split(/[\\/]+/).filter(Boolean);
    const group = { key, path: path || '', parts, name: parts.at(-1) || '未关联项目', threads: [], pinned: false };
    groups.set(key, group);
    return group;
  }
  const removed = new Set((removedProjects || []).map(item => projectTeamKey(item)).filter(Boolean));
  for (const thread of [...(threads || [])].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const path = thread?.project || '';
    if (!removed.has(projectTeamKey(path))) add(path).threads.push(thread);
  }
  for (const path of selectedProjects || []) {
    if (path && !removed.has(projectTeamKey(path))) add(path);
  }
  if (activeProject && !removed.has(projectTeamKey(activeProject))) add(activeProject);
  const pinOrder = new Map();
  for (const item of pinnedProjects || []) {
    const key = projectTeamKey(item);
    if (key && !removed.has(key) && !pinOrder.has(key)) pinOrder.set(key, pinOrder.size);
  }
  const result = [...groups.values()];
  const groupsByName = new Map();
  for (const group of result) {
    group.pinned = Boolean(group.path) && pinOrder.has(group.key);
    group.history = historyBlocks(group.threads);
    const name = group.name.toLowerCase();
    const peers = groupsByName.get(name);
    if (peers) peers.push(group);
    else groupsByName.set(name, [group]);
  }
  for (const peers of groupsByName.values()) {
    if (peers.length < 2) continue;
    for (const group of peers) {
      let depth = 2;
      while (depth < group.parts.length) {
        const suffix = group.parts.slice(-depth).join('/').toLowerCase();
        if (!peers.some(other => other !== group && other.parts.slice(-depth).join('/').toLowerCase() === suffix)) break;
        depth++;
      }
      group.parent = group.parts.slice(-depth, -1).join(' / ') || group.path;
    }
  }
  if (!pinOrder.size) return result;
  const pinned = [];
  const unpinned = [];
  for (const group of result) {
    if (group.pinned) pinned.push(group);
    else unpinned.push(group);
  }
  pinned.sort((a, b) => pinOrder.get(a.key) - pinOrder.get(b.key));
  return [...pinned, ...unpinned];
}

export function boardProjectOptions(groups = []) {
  return (groups || [])
    .filter(group => Boolean(group?.path && group?.key))
    .map(group => ({
      key: group.key,
      path: group.path,
      name: group.name,
      parent: group.parent || '',
      pinned: Boolean(group.pinned),
      label: group.parent ? `${group.name} · ${group.parent}` : group.name,
    }));
}
