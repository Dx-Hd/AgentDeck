'use strict';

const {hash}=require('./relay-envelope.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {directoryId}=require('./relay-lock.cjs');
const {assertDeviceTool}=require('./model-routing.cjs');

const denied='接管状态、目录、职位或执行工具已变化，请核对本机交接记录。';

function relayRole(engine,project,task) {
  const store=engine.store;
  const original=store.rolesForRun(undefined,project).find(item=>item.id===task.roleId);
  const tool=engine.tools.find(item=>item.id===original?.provider && item.available);
  const access=task.access==='write' && original?.access==='write'?'write':'read';
  if(!original || !tool || tool.access && !tool.access.includes(access))
    throw new Error('本机相应职位或提供方不可用，请先检查配置。');
  const role={...original,access};
  const provider=role.provider;
  store.assertProviderAccess(provider,access);
  const adapter=store.settings.get('cliAdaptersV1')?.find(item=>item.id===provider);
  const reserve=assertDeviceTool(engine,project,role,tool,adapter);
  const identity=engine.adapters.cliIdentity?.(provider,engine.overrides[provider]);
  const version=hash(JSON.stringify([directoryId(project),role,tool.path,tool.access,engine.overrides[provider],adapter,
    identity,engine.adapters.providerRevision?.(provider),...(reserve==null?[]:[reserve])]));
  return {role,version};
}

function relayGuard(engine,thread,run,step,signal) {
  const grant=engine.relayGrants?.get(run);
  const check=actual=>{
    signal.throwIfAborted();
    if(engine.relayRecoveryOnly) throw new Error('交接功能仍在隔离验收，仅允许恢复和交还，不能重新派发。');
    const {project}=thread,{source}=run;
    if(engine.assertRelayAccess && (!engine.relayGrants?.has(run) || engine.assertRelayAccess(project)!==grant))
      throw new Error('本次交接授权已变化，未派发旧的续做请求。请核对原任务后重试。');
    const {store}=engine;
    store.assertProjectAvailable(project);
    const item=store.db.prepare("SELECT root,body FROM task_relay WHERE id=? AND phase='active'").get(source.transferId);
    if(!item || projectTeamKey(item.root)!==projectTeamKey(project) || engine.closing || !run.noDelegation ||
        run.steps.length!==1 || run.steps[0]!==step) throw new Error(denied);
    const record=JSON.parse(item.body);
    const {role,version}=relayRole(engine,project,record.task);
    if(record.phase!=='active' || record.id!==source.transferId || record.task.runId!==source.originRun ||
        record.task.threadId!==source.originThread || source.profile!==version || step.roleId!==role.id ||
        step.provider!==role.provider || step.access==='write' && (role.access!=='write' || run.reviewOnly) ||
        (step.role.model || '')!==(role.model || '') || (step.role.effort || '')!==(role.effort || '') ||
        actual && (actual.provider!=null && actual.provider!==role.provider ||
          actual.access!=null && actual.access!==step.access ||
          role.model && actual.model!==role.model || role.effort && actual.effort!==role.effort))
      throw new Error(denied);
  };
  check();
  return check;
}

module.exports={relayRole,relayGuard};
