import { projectTeamKey } from '../core/project-team.cjs';

export const BOARD_PROJECT_STORAGE_KEY = 'agentdeck:task-board-project';
export const BOARD_STATUS_STORAGE_KEY = 'agentdeck:task-board-status';
export const BOARD_RECENT_PROJECT_STORAGE_KEY = 'agentdeck:task-board-recent-project';
export const BOARD_RECENT_SORT_STORAGE_KEY = 'agentdeck:task-board-recent-sort';

const VALID_BOARD_STATUSES = new Set(['action', 'attention', 'review', 'adopt', 'running', 'queued']);

export function storageRead(key) { try {return localStorage.getItem(key);} catch {return null;} }
export function storageWrite(key,value) { try {localStorage.setItem(key,value);} catch {} }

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
