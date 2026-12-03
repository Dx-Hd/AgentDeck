'use strict';

// ACP select options may be flat or nested in named groups.
function choices(option) {
  const seen = new Map();
  function walk(items) {
    for (const item of items || []) {
      if (Array.isArray(item.options)) walk(item.options);
      else if (typeof item.value === 'string' && item.value) seen.set(item.value, { id: item.value, label: item.name || item.value });
    }
  }
  walk(option?.options);
  return [...seen.values()];
}

function config(session, category) {
  const options = session.configOptions || [];
  const categories = category === 'model' ? ['model'] : ['thought_level', 'reasoning_effort', 'thinking_level'];
  return options.find(option => categories.includes(option.category) || categories.includes(option.id));
}

function stateOf(session) {
  const modelConfig = config(session, 'model'), effortConfig = config(session, 'effort');
  const available = modelConfig ? choices(modelConfig) : (session.models?.availableModels || []).map(option => ({ id: option.modelId, label: option.name || option.modelId }));
  return { available, model: modelConfig?.currentValue || session.models?.currentModelId || '',
    effort: effortConfig?.currentValue || '', efforts: choices(effortConfig).map(option => option.id) };
}

async function changeOption(rpc, session, control, value) {
  if (control.currentValue === value) return session;
  const changed = await rpc.request('session/set_config_option', { sessionId: session.sessionId, configId: control.id, value });
  if (!Array.isArray(changed.configOptions) || !changed.configOptions.some(option => option.id === control.id && option.currentValue === value)) {
    throw new Error('Antigravity 未确认所选模型或推理档位。');
  }
  return { ...session, configOptions: changed.configOptions };
}

async function selectModel(rpc, session, requestedModel, requestedEffort) {
  const start = stateOf(session), modelConfig = config(session, 'model');
  if (!requestedModel && !requestedEffort && !start.available.length) return session;
  let target = requestedModel || start.model, effort = requestedEffort || '';
  const legacy = (session.models?.availableModels || []).find(option => option.modelId === target);
  if (!start.available.some(option => option.id === target)) {
    // Older AgentDeck roles may store a full variant such as gemini-4-neon-high.
    // Resolve it only when both the variant and base occur in this account's list.
    const base = legacy && modelConfig && start.available.filter(option => target.startsWith(option.id + '-')).sort((a, b) => b.id.length - a.id.length)[0];
    if (!base) throw new Error(`Antigravity 当前账户没有模型 ${target}。`);
    const variantEffort = target.slice(base.id.length + 1);
    if (effort && effort !== variantEffort) throw new Error('所选推理档位与该历史模型变体不一致。');
    target = base.id;
    effort = variantEffort;
  }
  if (modelConfig) session = await changeOption(rpc, session, modelConfig, target);
  else if (start.model !== target) {
    await rpc.request('session/set_model', { sessionId: session.sessionId, modelId: target });
    session = { ...session, models: { ...session.models, currentModelId: target } };
  }
  if (effort) {
    const effortConfig = config(session, 'effort');
    if (!choices(effortConfig).some(option => option.id === effort)) throw new Error(`Antigravity 模型 ${target} 不支持推理档位 ${effort}。`);
    session = await changeOption(rpc, session, effortConfig, effort);
  }
  return session;
}

async function catalogue(rpc, session) {
  const initial = stateOf(session);
  if (!initial.available.length) throw new Error('Antigravity 当前账户未返回可选模型。');
  const models = [];
  // Every selection is made in this short-lived discovery session. The CLI can
  // return different thinking levels (or no control at all) for each model.
  let current = session;
  if (!config(session, 'model')) return { provider: 'antigravity', defaultModel: initial.model, defaultEffort: '', models: initial.available.map(option => ({ ...option, efforts: [] })) };
  try {
    for (const option of initial.available) {
      current = await selectModel(rpc, current, option.id, '');
      const actual = stateOf(current);
      models.push({ ...option, efforts: actual.efforts, ...(actual.effort ? { defaultEffort: actual.effort } : {}) });
    }
  } finally {
    if (initial.model) await selectModel(rpc, current, initial.model, initial.effort);
  }
  return { provider: 'antigravity', defaultModel: initial.model, defaultEffort: initial.effort, models };
}

module.exports = { catalogue, selectModel, stateOf };
