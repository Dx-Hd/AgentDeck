'use strict';
const {mergeModelLimits}=require('./model-limits.cjs');

const LOCAL_MODEL_WRITE = Symbol('localModelWrite');

function nonEmptyString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

const normalized=value=>nonEmptyString(value).normalize('NFKC').toLowerCase();

function uniqueOptions(rows) {
  const visible=new Map(),limits=new Map();
  for(const row of rows) {
    const key=normalized(row.id);
    if(!key) continue;
    visible.set(row.id,row);
    limits.set(key,mergeModelLimits(limits.get(key),row));
  }
  return [...visible.values()].map(row=>({...row,...limits.get(normalized(row.id))}));
}

// Nested ACP groups and duplicate options cannot remove an inherited limit.
function choices(option) {
  const rows=[];
  function walk(items,parent) {
    for(const item of items || []) {
      const limits=mergeModelLimits(parent,item,item?.hidden?{available:false}:null);
      if(Array.isArray(item?.options)) walk(item.options,limits);
      else if(typeof item?.value==='string' && item.value) rows.push({id:item.value,label:item.name || item.value,...limits});
    }
  }
  walk(option?.options,option);
  return uniqueOptions(rows);
}

function legacyChoices(session) {
  return uniqueOptions((session.models?.availableModels || []).map(option=>({
    id:option.modelId,label:option.name || option.modelId,...mergeModelLimits(option,option.hidden?{available:false}:null),
  })));
}

function config(session, category) {
  const options = session.configOptions || [];
  const categories = category === 'model' ? ['model'] : ['thought_level', 'reasoning_effort', 'thinking_level'];
  return options.find(option => categories.includes(option.category) || categories.includes(option.id));
}

function stateOf(session) {
  const modelConfig = config(session, 'model'), effortConfig = config(session, 'effort');
  const available = modelConfig ? choices(modelConfig) : legacyChoices(session);
  return { available, model: modelConfig?.currentValue || session.models?.currentModelId || '',
    effort: effortConfig?.currentValue || '', efforts: choices(effortConfig).map(option => option.id) };
}

function restrictions(session,model) {
  const catalog=config(session,'model');
  const legacy=legacyChoices(session);
  const key=normalized(model);
  const selected=[...choices(catalog),...legacy].filter(row=>normalized(row.id)===key);
  const limits=mergeModelLimits(session,session.models,catalog,...selected);
  const current=normalized(catalog?.currentValue || session.models?.currentModelId);
  const effortConfig=current && current!==key?undefined:config(session,'effort');
  const efforts=choices(effortConfig);
  const names=new Set(efforts.map(item=>item.id));
  if(effortConfig?.currentValue) names.add(effortConfig.currentValue);
  const forEffort=effort=>{
    const possible=effort?efforts.filter(item=>normalized(item.id)===normalized(effort)):efforts;
    const variants=legacy.filter(item=>normalized(item.id)===normalized(model+'-'+effort));
    return mergeModelLimits(effortConfig,...possible,...variants);
  };
  return {limits,names,forEffort};
}

function selectedLimits(session,model,effort) {
  const {limits,forEffort}=restrictions(session,model);
  return mergeModelLimits(limits,forEffort(effort));
}

function catalogEntry(option,initial,current,state) {
  const first=restrictions(initial,option.id),latest=restrictions(current,option.id);
  const levels=new Set([...latest.names,...first.names]);
  const entries=[];
  for(const name of levels) {
    const limits=mergeModelLimits(first.forEffort(name),latest.forEffort(name));
    if(Object.keys(limits).length) entries.push([name,limits]);
  }
  return {...option,...mergeModelLimits(first.limits,latest.limits,
      !levels.size && first.forEffort(''),!levels.size && latest.forEffort('')),
    efforts:state.efforts,...(state.effort?{defaultEffort:state.effort}:{}),
    ...(entries.length?{effortLimits:Object.fromEntries(entries)}:{})};
}

function confirmedStateOf(session) {
  const modelConfig = config(session, 'model'), effortConfig = config(session, 'effort');
  const modernModel = nonEmptyString(modelConfig?.currentValue);
  const legacyModel = !session?.[LOCAL_MODEL_WRITE] ? nonEmptyString(session?.models?.currentModelId) : '';
  return {
    model: modernModel || legacyModel,
    effort: nonEmptyString(effortConfig?.currentValue),
  };
}

function confirmedModelOf(session, modelConfig) {
  const modern = typeof modelConfig?.currentValue === 'string' ? modelConfig.currentValue : '';
  if (modern) return modern;
  return typeof session.models?.currentModelId === 'string' ? session.models.currentModelId : '';
}

function attachModelSelectionFailure(error, failure) {
  return Object.assign(error, { modelSelectionFailure: failure });
}

function unavailableModelError(target, confirmedModel, available) {
  const failure = {
    category: target && available.length ? 'model-not-in-catalog' : 'session-model-unconfirmed',
    requestedModel: target || '',
    confirmedModel: confirmedModel || '',
    catalogReturned: available.length > 0,
    catalogCount: available.length,
  };
  if (!target) {
    return attachModelSelectionFailure(
      new Error('Antigravity 当前会话未确认当前模型，无法设置推理档位。'),
      failure,
    );
  }
  if (!available.length) {
    if (confirmedModel) {
      return attachModelSelectionFailure(
        new Error(`Antigravity 当前会话仅确认当前模型为 ${confirmedModel}，未返回可选模型目录，请求的模型 ${target} 不可用。`),
        failure,
      );
    }
    return attachModelSelectionFailure(
      new Error(`Antigravity 当前会话未返回可选模型目录，且未确认当前模型，请求的模型 ${target} 不可用。`),
      failure,
    );
  }
  return attachModelSelectionFailure(new Error(`Antigravity 当前会话中模型 ${target} 不可用。`), failure);
}

function unavailableEffortError(target, effort, effortConfig, availableEfforts) {
  const currentEffort = typeof effortConfig?.currentValue === 'string' ? effortConfig.currentValue : '';
  const failure = {
    category: availableEfforts.length ? 'effort-not-in-catalog' : 'effort-unconfirmed',
    requestedModel: target || '',
    confirmedModel: target || '',
    requestedEffort: effort || '',
    confirmedEffort: currentEffort,
    effortCatalogReturned: availableEfforts.length > 0,
    effortCatalogCount: availableEfforts.length,
  };
  if (!effortConfig) {
    return attachModelSelectionFailure(new Error(`Antigravity 模型 ${target} 不支持推理档位 ${effort}。`), failure);
  }
  if (!availableEfforts.length) {
    if (currentEffort) {
      return attachModelSelectionFailure(
        new Error(`Antigravity 模型 ${target} 当前仅确认推理档位为 ${currentEffort}，未返回可选档位目录，不支持切换为 ${effort}。`),
        failure,
      );
    }
    return attachModelSelectionFailure(
      new Error(`Antigravity 模型 ${target} 的推理档位目录为空且未确认当前档位，不支持切换为 ${effort}。`),
      failure,
    );
  }
  return attachModelSelectionFailure(new Error(`Antigravity 模型 ${target} 不支持推理档位 ${effort}。`), failure);
}

async function changeOption(rpc, session, control, value, onConfigResponse, context = {}) {
  if (control.currentValue === value) return session;
  let confirmConfig;
  const changed = await rpc.request('session/set_config_option', { sessionId: session.sessionId, configId: control.id, value },
    undefined, undefined, onConfigResponse && (() => { confirmConfig = onConfigResponse(); }));
  if (!Array.isArray(changed?.configOptions) || !changed.configOptions.some(option => option.id === control.id && option.currentValue === value)) {
    const nextSession = Array.isArray(changed?.configOptions) ? { ...session, configOptions: changed.configOptions } : session;
    const confirmed = confirmedStateOf(nextSession);
    if (context.kind === 'effort') {
      throw attachModelSelectionFailure(new Error('Antigravity 未确认所选模型或推理档位。'), {
        category: 'effort-unconfirmed',
        requestedModel: context.target || '',
        confirmedModel: confirmed.model || context.target || '',
        requestedEffort: value || '',
        confirmedEffort: confirmed.effort || '',
        effortCatalogReturned: (context.availableEfforts?.length || 0) > 0,
        effortCatalogCount: context.availableEfforts?.length || 0,
      });
    }
    throw attachModelSelectionFailure(new Error('Antigravity 未确认所选模型或推理档位。'), {
      category: 'session-model-unconfirmed',
      requestedModel: value || '',
      confirmedModel: confirmed.model || '',
      catalogReturned: (context.availableModels?.length || 0) > 0,
      catalogCount: context.availableModels?.length || 0,
    });
  }
  const updated = { ...session, ...mergeModelLimits(session,changed), configOptions: changed.configOptions };
  confirmConfig?.(updated);
  return updated;
}

async function selectModel(rpc, session, requestedModel, requestedEffort, onConfigResponse) {
  const start = stateOf(session), modelConfig = config(session, 'model');
  if (!requestedModel && !requestedEffort && !start.available.length) return session;
  const confirmedModel = confirmedModelOf(session, modelConfig);
  let target = requestedModel || confirmedModel, effort = requestedEffort || '';
  if (!target) throw unavailableModelError('', confirmedModel, start.available);
  const legacy = (session.models?.availableModels || []).find(option => option.modelId === target);
  if (confirmedModel !== target && !start.available.some(option => option.id === target)) {
    // Older AgentDeck roles may store a full variant such as gemini-4-neon-high.
    // Resolve it only when both the variant and base occur in this account's list.
    const base = legacy && modelConfig && start.available.filter(option => target.startsWith(option.id + '-')).sort((a, b) => b.id.length - a.id.length)[0];
    if (!base) throw unavailableModelError(target, confirmedModel, start.available);
    const variantEffort = target.slice(base.id.length + 1);
    if (effort && effort !== variantEffort) {
      throw attachModelSelectionFailure(new Error('所选推理档位与该历史模型变体不一致。'), {
        category: 'variant-effort-mismatch',
        requestedModel: target,
        confirmedModel: confirmedModel || '',
        requestedEffort: effort,
        confirmedEffort: variantEffort,
        effortCatalogReturned: true,
        effortCatalogCount: 1,
      });
    }
    target = base.id;
    effort = variantEffort;
  }
  if (confirmedModel !== target) {
    if (modelConfig) session = await changeOption(rpc, session, modelConfig, target, onConfigResponse, { kind: 'model', availableModels: start.available });
    else {
      const changed=await rpc.request('session/set_model', { sessionId: session.sessionId, modelId: target });
      session = { ...session,...mergeModelLimits(session,changed), models: { ...session.models, currentModelId: target }, [LOCAL_MODEL_WRITE]: true };
    }
  }
  if (effort) {
    const effortConfig = config(session, 'effort');
    const effortConfirmed = typeof effortConfig?.currentValue === 'string' && effortConfig.currentValue === effort;
    if (!effortConfirmed) {
      const availableEfforts = choices(effortConfig).map(option => option.id);
      if (!availableEfforts.includes(effort)) throw unavailableEffortError(target, effort, effortConfig, availableEfforts);
      session = await changeOption(rpc, session, effortConfig, effort, onConfigResponse, { kind: 'effort', target, availableEfforts });
    }
  }
  const finalConfirmedModel = confirmedModelOf(session, config(session, 'model'));
  if (finalConfirmedModel !== target) {
    const finalAvailable = stateOf(session).available;
    throw attachModelSelectionFailure(new Error('Antigravity 未确认所选模型或推理档位。'), {
      category: 'session-model-unconfirmed',
      requestedModel: target,
      confirmedModel: finalConfirmedModel || '',
      catalogReturned: finalAvailable.length > 0,
      catalogCount: finalAvailable.length,
    });
  }
  return session;
}

async function catalogue(rpc, session,observer) {
  const initial = stateOf(session);
  if (!initial.available.length) throw new Error('Antigravity 当前账户未返回可选模型。');
  const models = [];
  // Every selection is made in this short-lived discovery session. The CLI can
  // return different thinking levels (or no control at all) for each model.
  let current = session;
  const limits=mergeModelLimits(session,session.models);
  if (!config(session, 'model')) return {provider:'antigravity',defaultModel:initial.model,defaultEffort:'',...limits,
    models:initial.available.map(option=>catalogEntry(option,session,session,{efforts:[]}))};
  const observe=observer && (()=>{
    const accept=observer.nextResponseToken();
    return updated=>accept(updated.configOptions);
  });
  try {
    for (const option of initial.available) {
      const before=observer?.latestSeq;
      current = await selectModel(rpc, current, option.id, '',observe);
      // Older transports need not report the wire position of a response.
      // Never apply a pre-selection notification over a newer positive reply.
      if(observer && observer.latestSeq!==before) current=observer.applyToSession(current);
      const actual = stateOf(current);
      if(actual.model!==option.id) throw new Error('Antigravity 在读取目录时切换了模型，请重新核对。');
      models.push(catalogEntry(option,session,current,actual));
    }
  } finally {
    if (initial.model) await selectModel(rpc, current, initial.model, initial.effort);
  }
  return { provider: 'antigravity', defaultModel: initial.model, defaultEffort: initial.effort, models,...limits };
}

module.exports = { catalogue, selectModel, stateOf, confirmedStateOf,selectedLimits };
