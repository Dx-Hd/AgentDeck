import React, {useEffect,useState} from 'react';
import PluginDialog from './PluginDialog.jsx';
import DeviceControl from './DeviceControl.jsx';
import {projectName, useProviderName} from './components.jsx';
import ModelIcon from './studio/ModelIcon.jsx';
import {Button} from './affectui/index.jsx';
import {effortName, modelName} from './ModelChoices.jsx';
import {effortDefaults} from './model-defaults.mjs';
import {modelGroupPlan, projectRolesFor} from '../core/project-team.cjs';
import {strategyNames,previewTypes} from '../core/model-strategy.cjs';
import {Recommendation} from './StepModelDecision.jsx';
import './project-models.css';

function formatModel(entry, modelId) {
  if (modelId) return modelName(entry, modelId);
  return 'CLI 默认' + (entry?.defaultModel ? '（' + modelName(entry, '') + '）' : '');
}

function formatEffort(entry, modelId, effortId) {
  if (effortId) return effortName(effortId);
  const {defaultEffort} = effortDefaults(entry || {models: []}, modelId);
  return defaultEffort ? '默认（' + effortName(defaultEffort) + '）' : 'CLI 默认';
}

const originNames = {round: '本轮指定', project: '项目职位', candidate: '候选', global: '全局默认'};

function StrategyPreview({project, role, override, api}) {
  const providerName=useProviderName();
  const [type,setType]=useState(role.access==='read'?'只读任务':'普通任务');
  const [result,setResult]=useState(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const testId=part=>'model-preview-'+part+'-'+role.id;
  async function check() {
    if(busy) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const decision=await api.previewModelStrategy({project,roleId:role.id,taskType:type,...(override?{override}:{})});
      setResult(decision);
    } catch(error) {setError(String(error.message || error).replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/,''));}
    finally {setBusy(false);}
  }
  return <div className="model-strategy-preview">
    <div className="model-strategy-fields">
      <select aria-label={role.name+'的预览任务类型'} value={type} disabled={busy} data-testid={testId('type')}
        onChange={event=>{setType(event.target.value);setResult(null);setError('');}}>
        {previewTypes.map(name=><option value={name} key={name}>{name}</option>)}
      </select>
      <button type="button" className="subtle small-button" data-testid={testId('check')} onClick={check} disabled={busy}>
        {busy?'正在核对…':'预览模型选择'}
      </button>
    </div>
    {error && <div className="inline-error" role="alert">{error}</div>}
    {result && <div data-testid={testId('result')} role="status">
      <strong>{result.selected?providerName(result.selected.provider)+' · '+result.selected.model:'无可用候选'}</strong>
      <Recommendation decision={result} preview/>
      {!!result.skipped.length && <ul>{result.skipped.map((entry,index)=><li key={index}>
        跳过 {entry.model || '工具默认'} · {entry.detail}</li>)}</ul>}
      <div className="model-group-guide">本次只核对已保存的项目配置、可用模型和历史样本。实际派发时还会核对本轮权限、预算和上游交付。</div>
    </div>}
  </div>;
}

function ModelGroupSummary({role, team, override, catalogs, project, api, scope}) {
  const providerName = useProviderName();
  const group = team?.modelGroups?.[role.id];
  const testId = 'project-models-group-' + role.id;
  if (!group) return <div className="project-models-override" data-testid={testId}>模型组已关闭</div>;
  if(scope==='checking') return <div className="project-models-override">正在核对目录…</div>;
  if(scope==='review') return <div className="project-models-group" data-testid={testId}>
    <strong>模型组待重新授权</strong>
    <div className="project-models-group-policy">保留了 {group.candidates.length} 个候选。请在项目团队中核对当前目录与权限。</div>
  </div>;
  const plan = modelGroupPlan(role, team, override, Boolean(override));
  const choices = plan?.candidates || group.candidates;
  return (
    <div className="project-models-group" data-testid={testId}>
      <div className="project-models-group-head">
        <strong>模型组{group.enabled ? '已启用' : '已关闭'}</strong>
        <span>{group.candidates.length} 个候选 · 最多重试 {group.maxRetries} 次{group.autoFailover===false?'（当前不重试）':''}</span>
      </div>
      <div className="project-models-group-policy">
        {strategyNames[group.strategy || 'fixed']} · 自动容灾{group.autoFailover===false?'已关闭':'已开启'}
        {group.independentReview && ' · 独立审查'}
        {group.codexReservePercent!=null && ' · Codex 保留 '+group.codexReservePercent+'%'}
      </div>
      <div className="project-models-group-policy">
        跨来源{group.allowCrossProvider ? '已授权' : '未授权'} · 付费或费用不明的外部工具{group.allowPaid ? '已授权' : '未授权'}
        {!group.enabled && '（关闭期间不生效）'}
      </div>
      {choices.length > 0 && (
        <ol aria-label={plan ? '去重后的模型顺序' : '已保留的候选'}>
          {choices.map((choice, index) => {
            const entry = catalogs?.entries?.[choice.provider];
            return (
              <li key={index}>
                <span>{originNames[choice.origin] || '候选'}</span>
                {providerName(choice.provider)} · {formatModel(entry, choice.model)} · {formatEffort(entry, choice.model, choice.effort)}
              </li>
            );
          })}
        </ol>
      )}
      {plan && api?.previewModelStrategy && <StrategyPreview key={JSON.stringify([project,role.id,plan])}
        project={project} role={role} override={override} api={api}/>}
    </div>
  );
}

export default function ProjectModelsDialog({
  api = globalThis.window?.agentDeck,
  project,
  projectHandoff=false,
  projectRemoved = false,
  roles = [],
  team = null,
  catalogs,
  overrides = {},
  onOpenTeam,
  onPickProject,
  onClose,
}) {
  const providerName = useProviderName();
  const [deviceProject, setDeviceProject] = useState(null);
  const activeProject = Boolean(project) && !projectRemoved;
  const scopeKey=activeProject && team?.modelGroups?JSON.stringify([project,team.modelGroups,team.profiles]):'';
  const [scope,setScope]=useState(null);
  useEffect(()=>{
    if(!scopeKey || !api?.projectModelStatus) return;
    let active=true;
    api.projectModelStatus(project).then(result=>{
      if(active) setScope({key:scopeKey,state:result?.needsReview===false?'current':'review'});
    },()=>{if(active) setScope({key:scopeKey,state:'review'});});
    return ()=>{active=false;};
  },[api,project,scopeKey]);
  const modelStatus=!scopeKey?'':!api?.projectModelStatus?'review':scope?.key===scopeKey?scope.state:'checking';
  const canManageDevices = activeProject && typeof project === 'string' && project.trim().length > 0 &&
    typeof api?.deviceStatus === 'function' && typeof api?.deviceControl === 'function';
  if (canManageDevices && deviceProject === project) {
    return <DeviceControl key={project} project={project} api={api} projectHandoff={projectHandoff} onClose={onClose}/>;
  }
  const resolvedRoles = activeProject ? projectRolesFor(roles, team) : [];
  const enabledRoles = resolvedRoles.filter(role => role.enabled !== false);
  const disabledCount = resolvedRoles.length - enabledRoles.length;
  const hasActiveGroup = enabledRoles.some(role => team?.modelGroups?.[role.id]?.enabled);

  const title = activeProject ? '项目模型 · ' + projectName(project) : '项目模型配置';
  const quotaFallback = activeProject ? team?.antigravityQuotaFallback : null;
  const reviewFallback = activeProject ? team?.reviewFallback : null;

  const quotaProvider = quotaFallback?.provider || 'codex';
  const quotaCatalog = catalogs?.entries?.[quotaProvider];
  const reviewCatalog = reviewFallback ? catalogs?.entries?.[reviewFallback.provider] : null;

  return (
    <PluginDialog
      title={title}
      testId="project-models-dialog"
      onClose={onClose}
      actions={
        <>
          {!activeProject && onPickProject && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="project-models-pick-project"
              onClick={onPickProject}
            >
              选择项目
            </Button>
          )}
          {canManageDevices && (
            <Button variant="secondary" size="sm" data-testid="device-open" onClick={() => setDeviceProject(project)}>
              设备协作
            </Button>
          )}
          {activeProject && onOpenTeam && (
            <Button
              variant="secondary"
              size="sm"
              data-testid="project-models-edit-team"
              onClick={onOpenTeam}
            >
              编辑项目团队
            </Button>
          )}
          <Button
            variant="primary"
            size="sm"
            data-testid="project-models-close"
            onClick={onClose}
          >
            关闭
          </Button>
        </>
      }
    >
      {!project ? (
        <p className="project-models-empty" data-testid="project-models-no-project">
          当前任务对话尚未关联项目。选择项目后可查看该项目各启用岗位的模型与思考程度配置。
        </p>
      ) : projectRemoved ? (
        <p className="project-models-empty" data-testid="project-models-removed-project">
          此项目已从工作台删除，不再显示原项目配置快照。重新选择项目文件夹后可查看或调整配置。
        </p>
      ) : (
        <>
          <div className="project-models-meta">
            <p className="project-models-path" title={project}>{project}</p>
            <span className="project-models-source-note" data-testid="project-models-source-note">
              {team ? '已启用项目团队配置 · 只读' : '沿用全局职位配置 · 只读'}
            </span>
          </div>

          {hasActiveGroup && modelStatus==='current' && <div className="project-models-group-guide">
            按本轮指定 → 项目职位模型 → 有序候选 → 全局默认去重。优先使用本轮指定，其他候选按职位策略选择。启用模型组后不沿用其他自动回退授权。
          </div>}
          {enabledRoles.length > 0 ? (
            <ul className="project-models-list" data-testid="project-models-list">
              {enabledRoles.map(role => {
                const entry = catalogs?.entries?.[role.provider];
                const isProjectSet = Boolean(team && Object.hasOwn(team.profiles || {}, role.id));
                const modelText = formatModel(entry, role.model);
                const effortText = formatEffort(entry, role.model, role.effort);
                const roundOverride = overrides?.[role.id];
                const overrideEntry = roundOverride ? catalogs?.entries?.[roundOverride.provider] : null;
                return (
                  <li
                    key={role.id}
                    className="project-models-item"
                    data-testid={'project-models-role-' + role.id}
                  >
                    <div className="project-models-item-head">
                      <ModelIcon provider={role.provider} model={role.model || entry?.defaultModel} size={19}/>
                      <strong>{role.name}</strong>
                      <span className="studio-role-access">{role.access==='write'?'可修改文件':'只读'}</span>
                      <span className={'project-models-tag' + (isProjectSet ? ' is-project' : '')}>
                        {isProjectSet ? '项目设定' : '继承全局'}
                      </span>
                    </div>
                    <div className="project-models-item-detail">
                      <span>{providerName(role.provider)}</span>
                      <span className="project-models-sep" aria-hidden="true">·</span>
                      <span>{modelText}</span>
                      <span className="project-models-sep" aria-hidden="true">·</span>
                      <span>思考：{effortText}</span>
                    </div>
                    {roundOverride && (
                      <div className="project-models-override" data-testid={'project-models-override-' + role.id}>
                        本轮临时调整：{providerName(roundOverride.provider)} · {formatModel(overrideEntry, roundOverride.model)} · 思考：{formatEffort(overrideEntry, roundOverride.model, roundOverride.effort)}
                      </div>
                    )}
                    <ModelGroupSummary
                      scope={modelStatus}
                      api={api}
                      project={project}
                      role={roles.find(globalRole => globalRole.id === role.id)}
                      team={team}
                      override={roundOverride}
                      catalogs={catalogs}
                    />
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="project-models-empty">当前项目没有已启用的执行岗位。</p>
          )}

          {disabledCount > 0 && (
            <p className="project-models-disabled-note" data-testid="project-models-disabled-note">
              另有 {disabledCount} 个已停用岗位（不参与执行）。
            </p>
          )}

          <div className="project-models-extras" data-testid="project-models-extras">
            <div className="project-models-extra-row" data-testid="project-models-quota-fallback">
              <span className="project-models-extra-label">Codex 额度接续</span>
              {quotaFallback ? (
                <span className="project-models-extra-value">
                  {providerName(quotaProvider)} · {formatModel(quotaCatalog, quotaFallback.model)} · 思考：{formatEffort(quotaCatalog, quotaFallback.model, quotaFallback.effort)}
                  {quotaFallback.codexReservePercent != null ? ` · 最低保留 ${quotaFallback.codexReservePercent}% 剩余额度` : ''}
                </span>
              ) : (
                <span className="project-models-extra-value is-empty">未配置</span>
              )}
            </div>
            <div className="project-models-extra-row" data-testid="project-models-review-fallback">
              <span className="project-models-extra-label">审查备用</span>
              {reviewFallback ? (
                <span className="project-models-extra-value">
                  {providerName(reviewFallback.provider)} · {formatModel(reviewCatalog, reviewFallback.model)} · 思考：{formatEffort(reviewCatalog, reviewFallback.model, reviewFallback.effort)}
                </span>
              ) : (
                <span className="project-models-extra-value is-empty">未配置</span>
              )}
            </div>
          </div>
        </>
      )}
    </PluginDialog>
  );
}
