'use strict';

const SETTING_KEY = 'workbenchLabsV1';
const FRESH_DEFAULTS = Object.freeze({ deviceCollaboration: false, longGoals: false });
const EXISTING_DEFAULTS = Object.freeze({ deviceCollaboration: true, longGoals: true });

function hasObjectEntries(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0);
}

function hasNonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0;
}

function isFreshProfile(store, context = {}) {
  if (!store?.settings) return false;
  if (store.settings.get('project')) return false;
  if ((store.threads?.size || 0) > 0) return false;
  if (hasObjectEntries(store.settings.get('projectTeamsV1'))) return false;
  if (hasNonEmptyArray(store.settings.get('automations.v1'))) return false;
  if (hasObjectEntries(context.relayStates)) return false;
  if (context.nightPower?.active) return false;
  if (context.features?.handoff || context.features?.mobile) return false;
  return true;
}

function normalizeLabs(raw, fallback = FRESH_DEFAULTS) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    deviceCollaboration: typeof src.deviceCollaboration === 'boolean' ? src.deviceCollaboration : Boolean(fallback.deviceCollaboration),
    longGoals: typeof src.longGoals === 'boolean' ? src.longGoals : Boolean(fallback.longGoals),
  };
}

function createLabsPreferences(store, context = {}) {
  function defaultState() {
    return isFreshProfile(store, context) ? { ...FRESH_DEFAULTS } : { ...EXISTING_DEFAULTS };
  }

  function initialize() {
    if (!store?.settings) return defaultState();
    if (!store.settings.has(SETTING_KEY)) {
      const initial = defaultState();
      store.set(SETTING_KEY, initial);
      return initial;
    }
    return normalizeLabs(store.settings.get(SETTING_KEY), FRESH_DEFAULTS);
  }

  function read() {
    if (!store?.settings?.has(SETTING_KEY)) return defaultState();
    return normalizeLabs(store.settings.get(SETTING_KEY), FRESH_DEFAULTS);
  }

  function save(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('无效的实验室功能设置。');
    }
    const keys = Object.keys(patch);
    for (const key of keys) {
      if (key !== 'deviceCollaboration' && key !== 'longGoals') {
        throw new Error('不支持的实验室功能项：' + key);
      }
      if (typeof patch[key] !== 'boolean') {
        throw new Error('实验室功能开关必须是布尔值。');
      }
    }
    const current = read();
    const next = {
      deviceCollaboration: Object.hasOwn(patch, 'deviceCollaboration') ? patch.deviceCollaboration : current.deviceCollaboration,
      longGoals: Object.hasOwn(patch, 'longGoals') ? patch.longGoals : current.longGoals,
    };
    store.set(SETTING_KEY, next);
    return next;
  }

  return { initialize, read, save };
}

module.exports = {
  createLabsPreferences,
  normalizeLabs,
  isFreshProfile,
  SETTING_KEY,
};
