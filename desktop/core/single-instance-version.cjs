'use strict';

const VERSION_PATTERN = /^[0-9]+(?:\.[0-9]+)+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const MAX_VERSION_LENGTH = 40;

function normalizeAgentDeckVersion(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_VERSION_LENGTH) return '';
  return VERSION_PATTERN.test(trimmed) ? trimmed : '';
}

function buildSingleInstanceData({ version, background = false } = {}) {
  if (background) return undefined;
  const normalized = normalizeAgentDeckVersion(version);
  return normalized ? { agentDeckVersion: normalized } : undefined;
}

function resolveSecondInstanceLaunch({ argv, additionalData, currentVersion } = {}) {
  if (Array.isArray(argv) && argv.includes('--background')) {
    return { show: false, mismatch: null };
  }
  const runningVersion = normalizeAgentDeckVersion(currentVersion);
  const rawLaunched = additionalData && typeof additionalData === 'object' && !Array.isArray(additionalData)
    ? additionalData.agentDeckVersion
    : '';
  const launchedVersion = normalizeAgentDeckVersion(rawLaunched);
  if (runningVersion && launchedVersion && runningVersion !== launchedVersion) {
    return {
      show: true,
      mismatch: { runningVersion, launchedVersion },
    };
  }
  return { show: true, mismatch: null };
}

module.exports = {
  normalizeAgentDeckVersion,
  buildSingleInstanceData,
  resolveSecondInstanceLaunch,
};
