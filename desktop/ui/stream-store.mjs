import { useCallback, useSyncExternalStore } from 'react';

const latest = new Map();
const listeners = new Map();
let unsubscribe = null;
let totalListeners = 0;

function keyOf(threadId, runId, stepId) {
  return threadId && runId && stepId ? `${threadId}:${runId}:${stepId}` : '';
}

function handleDelta(payload) {
  const key = keyOf(payload?.threadId, payload?.runId, payload?.stepId);
  if (!key) return;
  latest.set(key, payload);
  const subs = listeners.get(key);
  if (subs) for (const fn of subs) fn();
}

function ensureSubscribed() {
  if (unsubscribe || typeof window === 'undefined') return;
  const sub = window.agentDeck?.subscribeStreamDelta;
  if (typeof sub === 'function') unsubscribe = sub(handleDelta);
}

function maybeUnsubscribe() {
  if (totalListeners > 0 || !unsubscribe) return;
  try { unsubscribe(); } catch { /* Ignore teardown errors. */ }
  unsubscribe = null;
  latest.clear();
}

export function clearStreamDelta(threadId, runId, stepId) {
  const key = keyOf(threadId, runId, stepId);
  if (key) latest.delete(key);
}

export function useStreamDelta(threadId, runId, stepId) {
  const key = keyOf(threadId, runId, stepId);
  const subscribe = useCallback(listener => {
    if (!key) return () => {};
    ensureSubscribed();
    let set = listeners.get(key);
    if (!set) listeners.set(key, set = new Set());
    set.add(listener);
    totalListeners++;
    return () => {
      const active = listeners.get(key);
      if (active?.delete(listener)) {
        totalListeners = Math.max(0, totalListeners - 1);
        if (!active.size) {
          listeners.delete(key);
          latest.delete(key);
        }
      }
      maybeUnsubscribe();
    };
  }, [key]);
  const getSnapshot = useCallback(() => (key ? latest.get(key) || null : null), [key]);
  return useSyncExternalStore(subscribe, getSnapshot, () => null);
}
