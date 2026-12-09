function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function stepModelDisplay(entry, {isCurrent = false, providerName = id => id || '未知工具', effortName = id => id} = {}) {
  const ran = Number.isFinite(entry?.startedAt) || entry?.state === 'completed';
  const reqSource = isCurrent
    ? (entry?.requestedProfile && typeof entry.requestedProfile === 'object' ? entry.requestedProfile
      : entry?.role && typeof entry.role === 'object' ? entry.role : null)
    : (entry?.requested && typeof entry.requested === 'object' ? entry.requested : null);
  const hasRequested = Boolean(reqSource);
  const requestedProvider = nonEmpty(reqSource?.provider) || nonEmpty(entry?.provider);
  const actualProvider = nonEmpty(entry?.provider) || requestedProvider;
  const requestedModel = hasRequested ? nonEmpty(reqSource.model) : '';
  const requestedEffort = hasRequested ? nonEmpty(reqSource.effort) : '';
  const confirmedModel = ran ? nonEmpty(entry?.confirmedModel) : '';
  const confirmedEffort = ran ? nonEmpty(entry?.confirmedEffort) : '';

  const requestedLabel = requestedProvider ? providerName(requestedProvider) : '未知工具';
  const actualLabel = actualProvider ? providerName(actualProvider) : '未知工具';
  const providerLabel = requestedProvider && actualProvider && requestedProvider !== actualProvider
    ? `${requestedLabel} → ${actualLabel}`
    : actualLabel;

  return {
    providerLabel,
    requestedModelText: hasRequested ? (requestedModel || 'CLI 默认') : '未指定',
    requestedEffortText: hasRequested ? (requestedEffort ? effortName(requestedEffort) : 'CLI 默认') : '未指定',
    actualModelText: confirmedModel || '未回报',
    actualEffortText: confirmedEffort ? effortName(confirmedEffort) : '未回报',
  };
}
