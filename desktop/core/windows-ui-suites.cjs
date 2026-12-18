'use strict';

module.exports = [
  ['smoke-delivery-record-ui.cjs', 'agentdeck-delivery-ui-'],
  ['smoke-readonly-result-ui.cjs', 'agentdeck-readonly-result-'],
  ['smoke-automation-delivery-record-ui.cjs', 'agentdeck-automation-delivery-ui-'],
  ['smoke-tray-overview.cjs', 'ad-tray-', '--agentdeck-check-store-close-error', '--agentdeck-check-engine-begin-error'],
  ['smoke-background-startup.cjs', 'ad-bg-startup-', '--agentdeck-background-probe-failure'],
  ['smoke-tray-active-work.cjs', 'ad-active-tray-', '--agentdeck-check-explicit-exit'],
  ['smoke-recovery-pages.cjs', 'agentdeck-recovery-pages-', '--agentdeck-overview-reopened', '--agentdeck-rules-reopened'],
  ['smoke-saved-review-ui.cjs', 'agentdeck-saved-review-', '--agentdeck-saved-review-reopened'],
  ['smoke-named-browser-receipts.cjs', 'agentdeck-named-browser-'],
  ['smoke-verification-log-ui.cjs', 'agentdeck-verification-log-'],
  ['smoke-dispatch-access-ui.cjs', 'agentdeck-dispatch-access-'],
  ['smoke-composer-order-ui.cjs', 'agentdeck-composer-order-'],
  ['smoke-project-team-ui.cjs', 'agentdeck-project-team-'],
  ['smoke-project-selection-ui.cjs', 'agentdeck-project-selection-', '--agentdeck-project-selection-reopened', '--agentdeck-project-removal-reopened'],
  ['smoke-history-search-ui.cjs', 'agentdeck-search-ui-', '--agentdeck-conflict-fallback-reopened'],
  ['smoke-codex-rate-limits.cjs', 'agentdeck-codex-rate-ui-'],
  ['smoke-connection-checks-ui.cjs', 'agentdeck-connection-checks-', '--agentdeck-connection-checks-reopened'],
  ['smoke-diff-review.cjs'],
];
