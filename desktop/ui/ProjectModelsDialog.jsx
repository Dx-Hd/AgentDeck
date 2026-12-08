import React from 'react';
import PluginDialog from './PluginDialog.jsx';
import {Avatar, projectName, useProviderName} from './components.jsx';
import {Button} from './affectui/index.jsx';
import {effortName, modelName} from './ModelChoices.jsx';
import {effortDefaults} from './model-defaults.mjs';
import {projectRolesFor} from '../core/project-team.cjs';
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

export default function ProjectModelsDialog({
  project,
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
  const activeProject = Boolean(project) && !projectRemoved;
  const resolvedRoles = activeProject ? projectRolesFor(roles, team) : [];
  const enabledRoles = resolvedRoles.filter(role => role.enabled !== false);
  const disabledCount = resolvedRoles.length - enabledRoles.length;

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
                      <Avatar role={role} small />
                      <strong>{role.name}</strong>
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
