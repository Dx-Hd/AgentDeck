import React, { useEffect, useState } from 'react';
import { Badge } from './affectui/index.jsx';
import { effortName, modelName } from './ModelChoices.jsx';

const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const statusMeta = {
  none: { label: '无受限记录', tone: 'neutral', cardClass: '' },
  limited: { label: '已确认额度受限', tone: 'danger', cardClass: 'failed' },
  'estimate-elapsed': { label: '预计恢复时间已过', tone: 'warning', cardClass: 'previous' },
  retested: { label: '同模型已复测通过', tone: 'success', cardClass: 'passed' },
};

export default function AntigravityQuotaStatus({ api, catalogs, check, active }) {
  const [state, setState] = useState({ status: 'none', record: null, retest: null });

  useEffect(() => {
    if (!active || typeof api?.antigravityQuotaStatus !== 'function') return;
    let cancelled = false;
    api.antigravityQuotaStatus()
      .then((next) => {
        if (!cancelled && next && typeof next === 'object') {
          setState(next);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [active, api, check?.status, check?.finishedAt]);

  const status = statusMeta[state?.status] ? state.status : 'none';
  const meta = statusMeta[status];
  const record = state?.record || null;
  const retest = state?.retest || null;
  const entry = catalogs?.entries?.antigravity;
  const displayModel = record
    ? (record.model ? modelName(entry, record.model) : 'CLI 默认模型（未确认具体模型）')
    : '';
  const quotaKindLabel = record?.quotaKind === 'third-party' ? '第三方模型额度' : '个人额度';

  return (
    <section
      className="connection-check"
      aria-label="Antigravity 额度状态"
      data-testid="antigravity-quota-status"
      data-state={status}
    >
      <div className="connection-heading">
        <h3>最近额度受限记录</h3>
        <Badge tone={meta.tone} dot={status !== 'none'} data-testid="antigravity-quota-badge">
          {meta.label}
        </Badge>
      </div>
      {!record ? (
        <p className="connection-result" data-testid="antigravity-quota-empty">
          暂无由工作台确认的额度受限记录。
        </p>
      ) : (
        <div
          className={'connection-result antigravity-quota-card' + (meta.cardClass ? ' ' + meta.cardClass : '')}
          data-testid="antigravity-quota-record"
        >
          <div className="connection-result-heading">
            <span className="connection-result-title">
              <strong data-testid="antigravity-quota-model">{displayModel}</strong>
              {record.effort && <span className="connection-result-meta">{effortName(record.effort)}</span>}
              <span className="connection-result-meta">{quotaKindLabel}</span>
            </span>
          </div>
          <div className="antigravity-quota-times">
            <span>
              检测时刻：
              <time dateTime={new Date(record.detectedAt).toISOString()} data-testid="antigravity-quota-detected-at">
                {dateTimeFormat.format(record.detectedAt)}
              </time>
            </span>
            {record.resetAt != null ? (
              <span>
                预计恢复：
                <time dateTime={new Date(record.resetAt).toISOString()} data-testid="antigravity-quota-reset-at">
                  {dateTimeFormat.format(record.resetAt)}
                </time>
              </span>
            ) : (
              <span data-testid="antigravity-quota-reset-missing">原回执未提供恢复时间估计</span>
            )}
            {status === 'retested' && retest && (
              <span>
                同模型复测通过：
                <time dateTime={new Date(retest.at).toISOString()} data-testid="antigravity-quota-retested-at">
                  {dateTimeFormat.format(retest.at)}
                </time>
              </span>
            )}
          </div>
          <p data-testid="antigravity-quota-note">
            {status === 'retested'
              ? '该模型在最近一次额度受限后已成功复测，当前以实际连接状态和后续真实结果为准。'
              : status === 'estimate-elapsed'
                ? '已过原回执的预计恢复时间，仍以实际连接状态和后续真实结果为准。可在下方对同一模型重新实测确认。'
                : record.message}
          </p>
        </div>
      )}
    </section>
  );
}
