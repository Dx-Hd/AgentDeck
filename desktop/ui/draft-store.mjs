import { readDraftMap, writeDraftMap } from './preferences.mjs';

export function createDraftStore(storageKey, maxEntries = 30) {
  let state = readDraftMap(storageKey);
  let timer = null;
  const listeners = new Map();

  function schedulePersist() {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      writeDraftMap(storageKey, state, maxEntries);
    }, 300);
  }

  function emit(key) {
    const subs = listeners.get(key);
    if (!subs) return;
    for (const listener of subs) listener();
  }

  return {
    get(key) {
      return state[key] || '';
    },
    set(key, value) {
      const next = typeof value === 'string' ? value : '';
      const prev = state[key] || '';
      if (prev === next) return;
      if (next) state = { ...state, [key]: next };
      else {
        const copy = { ...state };
        delete copy[key];
        state = copy;
      }
      emit(key);
      schedulePersist();
    },
    subscribe(key, listener) {
      let subs = listeners.get(key);
      if (!subs) {
        subs = new Set();
        listeners.set(key, subs);
      }
      subs.add(listener);
      return () => {
        subs.delete(listener);
        if (!subs.size) listeners.delete(key);
      };
    },
  };
}
