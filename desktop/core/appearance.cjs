'use strict';

const choices = {
  mode: ['system', 'light', 'dark'],
  accent: ['graphite', 'blue', 'teal', 'violet'],
  fontSize: ['small', 'standard', 'large'],
};
const defaults = Object.freeze({mode:'system', accent:'graphite', fontSize:'standard'});

function savedAppearance(value) {
  const result = {...defaults};
  for (const [key, allowed] of Object.entries(choices)) {
    if (allowed.includes(value?.[key])) result[key] = value[key];
  }
  return result;
}

function updateAppearance(previous, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch) || !Object.keys(patch).length) {
    throw new Error('请选择要修改的外观设置。');
  }
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(choices, key) || !choices[key].includes(value)) throw new Error('外观选项无效，请重新选择。');
  }
  return {...savedAppearance(previous), ...patch};
}

function resolveAppearance(value, systemDark) {
  const preference = savedAppearance(value);
  const systemTheme = systemDark ? 'dark' : 'light';
  return {...preference, systemTheme, resolvedTheme:preference.mode === 'system' ? systemTheme : preference.mode};
}

module.exports = {updateAppearance, resolveAppearance};
