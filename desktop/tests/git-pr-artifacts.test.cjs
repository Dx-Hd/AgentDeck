'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { GitDelivery } = require('../core/git-delivery.cjs');

test('pullRequestStatus prefers the PR portable artifact and keeps unique push artifacts', async () => {
  const delivery = new GitDelivery();
  const repository = 'github.com/test/project';
  const commit = 'a'.repeat(40);
  const portable = 'AgentDeck-Windows-portable';
  const runsPath = 'repos/test/project/actions/runs';
  const runsUrl = `https://${repository}/actions/runs`;

  delivery.ghContext = async () => ({ root: '.', repository });
  delivery.findPR = async () => ({
    number: 7,
    url: `https://${repository}/pull/7`,
    state: 'OPEN',
    isDraft: true,
    checks: [
      { name: 'Test and build Windows portable', state: 'SUCCESS', runId: '11', jobId: '111', url: `${runsUrl}/11/job/111` },
      { name: 'Test and build Windows portable', state: 'SUCCESS', runId: '22', jobId: '222', url: `${runsUrl}/22/job/222` },
    ],
  });

  const responses = new Map([
    [`${runsPath}/11`, { id: 11, event: 'push', head_sha: commit }],
    [`${runsPath}/22`, { id: 22, event: 'pull_request', head_sha: commit }],
    [`${runsPath}/11/artifacts`, {
      total_count: 2,
      artifacts: [
        { id: 301, name: portable, expired: false, workflow_run: { id: 11, head_sha: commit } },
        { id: 302, name: 'diagnostics', expired: false, workflow_run: { id: 11, head_sha: commit } },
      ],
    }],
    [`${runsPath}/22/artifacts`, {
      total_count: 1,
      artifacts: [
        { id: 201, name: portable, expired: false, workflow_run: { id: 22, head_sha: commit } },
      ],
    }],
  ]);
  delivery.ghCommand = async (_root, args) => {
    const endpoint = args.find(arg => arg.startsWith(`${runsPath}/`))?.split('?')[0];
    const response = responses.get(endpoint);
    if (args[0] !== 'api' || !response) throw new Error(`Unexpected gh command: ${args.join(' ')}`);
    return { stdout: Buffer.from(JSON.stringify(response)) };
  };

  const { artifacts } = await delivery.pullRequestStatus({ project: '.', remote: 'origin', receipt: { commit } });
  assert.deepEqual([...artifacts].sort((a, b) => a.id.localeCompare(b.id)), [
    { id: '201', name: portable, url: `${runsUrl}/22/artifacts/201` },
    { id: '302', name: 'diagnostics', url: `${runsUrl}/11/artifacts/302` },
  ]);
});
