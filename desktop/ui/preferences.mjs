import { projectTeamKey } from '../core/project-team.cjs';

export const BOARD_PROJECT_STORAGE_KEY = 'agentdeck:task-board-project';
export const BOARD_STATUS_STORAGE_KEY = 'agentdeck:task-board-status';
export const BOARD_RECENT_PROJECT_STORAGE_KEY = 'agentdeck:task-board-recent-project';
export const BOARD_RECENT_SORT_STORAGE_KEY = 'agentdeck:task-board-recent-sort';
export const WORKBENCH_MODE_STORAGE_KEY = 'agentdeck:last-mode';
export const FREE_LAST_CHAT_STORAGE_KEY = 'agentdeck:last-free-chat';
export const FREE_LAST_PROJECT_STORAGE_KEY = 'agentdeck:last-free-project';
export const TEAM_DRAFTS_STORAGE_KEY = 'agentdeck:team-drafts-v1';
export const FREE_DRAFTS_STORAGE_KEY = 'agentdeck:free-drafts-v1';
export const GLOBAL_AGENT_DRAFT_STORAGE_KEY = 'agentdeck:global-agent-draft-v1';
export const NAV_EXPANDED_STORAGE_KEY = 'agentdeck:nav-expanded';

const VALID_BOARD_STATUSES = new Set(['action', 'attention', 'review', 'adopt', 'running', 'queued']);

export function storageRead(key) { try {return localStorage.getItem(key);} catch {return null;} }
export function storageWrite(key,value) { try {localStorage.setItem(key,value);} catch {} }
export function storageRemove(key) { try {localStorage.removeItem(key);} catch {} }

export function readDraftMap(key) {
  const raw = storageRead(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && typeof v === 'string' && v.trim()) out[k] = v.slice(0, 24000);
    }
    return out;
  } catch {
    return {};
  }
}

export function writeDraftMap(key, map, maxEntries = 30) {
  const entries = [];
  for (const [k, v] of Object.entries(map || {})) {
    if (typeof k !== 'string' || typeof v !== 'string' || !v.trim()) continue;
    entries.push([k, v.slice(0, 24000)]);
  }
  const bounded = entries.slice(-maxEntries);
  if (!bounded.length) {
    storageRemove(key);
    return;
  }
  storageWrite(key, JSON.stringify(Object.fromEntries(bounded)));
}

export function normalizeBoardStatus(value) {
  return typeof value === 'string' && VALID_BOARD_STATUSES.has(value) ? value : '';
}

export function normalizeBoardRecentSort(value) {
  return value === 'duration' || value === 'execution' ? value : 'completed';
}

export function normalizeStoredBoardProject(value) {
  return typeof value === 'string' && value.trim() ? value : '';
}

export function resolveBoardProject(value, projectOptions = []) {
  const key = projectTeamKey(normalizeStoredBoardProject(value));
  if (!key) return '';
  const match = (projectOptions || []).find(item => item?.key === key);
  return match?.path || '';
}
