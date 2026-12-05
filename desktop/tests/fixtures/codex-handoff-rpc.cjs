'use strict';

const transport = require('../../core/rpc.cjs');

function codexHandoffRpc(t, {defaults, onFormalThread, onFreshProbe, text = '已接续'}) {
  const requests = [];
  let connections = 0;
  const mock = t.mock.method(transport, 'openRpc', handlers => {
    // Simulate a server that keeps the CLI configuration it loaded at startup.
    const connection = ++connections;
    const loaded = {...defaults};
    const {binary, cwd} = handlers;
    const threadId = 'fixture-handoff';
    return {
      notify() {},
      async close() {},
      async request(method, params) {
        requests.push({binary, cwd, method, params, connection});
        if (method === 'initialize' || method === 'thread/unsubscribe') return {};
        if (method === 'thread/start') {
          if (!params.ephemeral) await onFormalThread?.(params);
          else if (connection > 1) await onFreshProbe?.({cwd, loaded: {...loaded}});
          const sandbox = params.sandbox === 'workspace-write'
            ? {type:'workspaceWrite', writableRoots:[cwd], excludeTmpdirEnvVar:true, excludeSlashTmp:true}
            : {type:'readOnly'};
          return {thread:{id:threadId, cwd}, sandbox, model:params.model || loaded.model,
            reasoningEffort:params.config.model_reasoning_effort || loaded.effort};
        }
        if (method === 'turn/start') {
          const id = 'fixture-turn';
          handlers.onNotify('turn/started', {threadId, turn:{id}});
          handlers.onNotify('turn/completed', {threadId, turn:{id, status:'completed',
            items:[{id:'answer', type:'agentMessage', phase:'final_answer', text}]}});
          return {turn:{id}};
        }
        throw new Error('Unexpected RPC: ' + method);
      },
    };
  });
  const file = require.resolve('../../core/codex-provider.cjs');
  const previous = require.cache[file];
  delete require.cache[file];
  try {
    const {runCodex} = require(file);
    return {requests, run:call=>runCodex({...call, binary:call.overrides.codex})};
  } finally {
    mock.mock.restore();
    if (previous) require.cache[file] = previous;
    else delete require.cache[file];
  }
}

module.exports = {codexHandoffRpc};
