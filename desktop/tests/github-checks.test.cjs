'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { failedLogExcerpt, normalizeCheck } = require('../core/github-checks.cjs');

const repository = 'github.com/Acme-Labs/AgentDeck.Windows';
const jobUrl = 'https://github.com/acme-labs/agentdeck.windows/actions/runs/9007199254740993/job/9007199254740995';

test('normalizeCheck keeps the conclusion and exact decimal job coordinates from the same repository', () => {
  assert.deepEqual(normalizeCheck({
    name: 'Windows tests',
    conclusion: 'FAILURE',
    state: 'PENDING',
    status: 'COMPLETED',
    detailsUrl: jobUrl,
  }, repository), {
    name: 'Windows tests',
    state: 'FAILURE',
    url: jobUrl,
    runId: '9007199254740993',
    jobId: '9007199254740995',
  });
});

test('normalizeCheck rejects cross-repository URLs and noncanonical job links', () => {
  const invalidUrls = [
    jobUrl.replace('/acme-labs/', '/another-owner/'),
    jobUrl.replace('/agentdeck.windows/', '/another-repo/'),
    jobUrl.replace('/agentdeck.windows/', '/agentdeck.windows-fork/'),
    jobUrl.replace('github.com', 'github.com.example.test'),
    jobUrl.replace('github.com', 'name@github.com'),
    jobUrl.replace('github.com', 'github.com:443'),
    jobUrl.replace('https:', 'http:'),
    jobUrl.replace('/acme-labs/', '/other/../acme-labs/'),
    jobUrl.replace('/job/', '/%6aob/'),
    jobUrl.replace('/job/9007199254740995', '/job/1e8'),
    jobUrl.replace('/job/9007199254740995', ''),
    jobUrl + '/',
    jobUrl + '?attempt=2',
    jobUrl + '#step:1:2',
    jobUrl + '\n',
  ];
  for (const detailsUrl of invalidUrls) {
    assert.deepEqual(normalizeCheck({ name: 'Windows tests', status: 'IN_PROGRESS', detailsUrl }, repository),
      { name: 'Windows tests', state: 'IN_PROGRESS' }, JSON.stringify(detailsUrl));
  }
  assert.deepEqual(normalizeCheck({ name: 'Windows tests', detailsUrl: jobUrl }, null),
    { name: 'Windows tests', state: '' });
});

test('normalizeCheck supports StatusContext rows and missing fields', () => {
  assert.deepEqual(normalizeCheck({
    name: null, context: 'Partner CI', conclusion: '', state: 'ERROR', status: 'COMPLETED', targetUrl: jobUrl,
  }, repository), { name: 'Partner CI', state: 'ERROR' });
  assert.deepEqual(normalizeCheck({ name: 'Build', conclusion: null, state: '', status: 'QUEUED' }, repository),
    { name: 'Build', state: 'QUEUED' });
  assert.deepEqual(normalizeCheck(null, repository), { name: '', state: '' });
  assert.deepEqual(normalizeCheck({ name: null, detailsUrl: null, status: null }), { name: '', state: '' });
});

test('failedLogExcerpt preserves a short exception and stack while removing terminal controls', () => {
  const raw = '\x1b]0;terminal title\x07\x1b[31mError: Cannot find module "fixture"\x1b[0m\0\r\n' +
    '    at load (desktop/core/loader.cjs:12:2)\x7f\r\n' +
    '\x9b31m##[error]Process completed with exit code 1.\x9b0m\r\n';
  assert.equal(failedLogExcerpt(Buffer.from(raw)), [
    'Error: Cannot find module "fixture"',
    '    at load (desktop/core/loader.cjs:12:2)',
    'error: Process completed with exit code 1.',
  ].join('\n'));
  assert.equal(failedLogExcerpt('SyntaxError: Unexpected token: "?"'), 'SyntaxError: Unexpected token: "?"');
  assert.equal(failedLogExcerpt(null), '');
  assert.equal(failedLogExcerpt(' \r\n\x1b[0m\t\x1b]0;unfinished terminal title'), '');
});

const runLine = message => 'CI (Windows)\tRun tests\t2026-12-03T09:00:00.1234567Z ' + message;

test('failedLogExcerpt redacts common credentials across GitHub log lines', () => {
  const pat = 'ghp_' + 'X'.repeat(36);
  const fineGrained = 'github_pat_' + 'a1b2_'.repeat(15);
  const raw = [
    'Error: Registry authentication failed',
    'Authorization: Bearer demo-access-value',
    'curl attempted Basic Zml4dHVyZTpmaXh0dXJl',
    'remote: https://fixture:demo-password@example.test/download?sig=fixture-signature',
    'env API_KEY="a quoted api value" DB_PASSWORD=demo-db-value',
    '  DEPLOY_PASSWORD: demo pass phrase',
    'request: {"accessToken":"demo-json-token","clientSecret":"demo-client-secret"}',
    'token: ' + pat.slice(0, 10) + '\x1b[32m' + pat.slice(10) + '\x1b[0m',
    'received ' + fineGrained,
    '-----BEGIN OPENSSH PRIVATE KEY-----',
    'demo-key-material',
    '-----END OPENSSH PRIVATE KEY-----',
    '::add-mask::demo-masked-value',
    'Expected: status 200',
    'Received: status 403',
  ].map(runLine).join('\n');
  const excerpt = failedLogExcerpt(raw);
  for (const secret of [
    'demo-access-value', 'Zml4dHVyZTpmaXh0dXJl', 'demo-password', 'fixture-signature',
    'a quoted api value', 'demo-db-value', 'demo pass phrase', 'demo-json-token', 'demo-client-secret',
    pat, fineGrained, 'demo-key-material', 'demo-masked-value',
  ]) {
    assert.ok(!excerpt.includes(secret), secret);
  }
  assert.match(excerpt, /Registry authentication failed/);
  assert.match(excerpt, /Expected: status 200\nReceived: status 403/);
  assert.ok(!excerpt.includes('CI (Windows)'));
});

test('failedLogExcerpt retains specific assertion details near failures in verbose logs', () => {
  const noise = Array.from({ length: 800 }, (_, index) => 'progress: loading dependency ' + index);
  const raw = [
    ...noise,
    'not ok 18 - restores the prior order',
    'AssertionError [ERR_ASSERTION]: arrays should match',
    '  + actual - expected',
    '  + ["paid", "pending"]',
    '  - ["pending", "paid"]',
    '    at checkOrder (desktop/tests/order.test.cjs:73:9)',
    ...noise,
    '##[error]Process completed with exit code 1.',
  ].map(runLine).join('\r\n');
  const excerpt = failedLogExcerpt(raw);
  assert.ok(excerpt.length <= 6000);
  assert.match(excerpt, /not ok 18 - restores the prior order/);
  assert.match(excerpt, /AssertionError \[ERR_ASSERTION\]/);
  assert.ok(excerpt.includes('  + ["paid", "pending"]\n  - ["pending", "paid"]'));
  assert.match(excerpt, /desktop\/tests\/order\.test\.cjs:73:9/);
  assert.match(excerpt, /Process completed with exit code 1/);
  assert.ok(!excerpt.includes('progress: loading dependency 400'));
});

test('failedLogExcerpt keeps compiler and GitHub annotation locations in verbose logs', () => {
  const noise = 'progress: loading fixtures\n'.repeat(500);
  const compilerError = 'src/runner.ts(9,12): error TS2322: Type string is not assignable to number.';
  const annotation = '::error file=C:\\build\\runner.ts,line=9::Alternate compiler configuration is invalid';
  const excerpt = failedLogExcerpt(noise + compilerError + '\n' + annotation + '\n' + noise);
  assert.ok(excerpt.includes(compilerError));
  assert.ok(excerpt.includes('error: file=C:\\build\\runner.ts,line=9: Alternate compiler configuration is invalid'));
});

test('failedLogExcerpt caps competing diagnostics and preserves well-formed Unicode', () => {
  const bigErrors = Array.from({ length: 40 }, (_, index) => 'Error: ' + index + ' ' + '😀'.repeat(1500));
  const excerpt = failedLogExcerpt([...bigErrors, 'AssertionError: 实际结果不同', 'Actual: 已取消'].join('\n'));
  assert.ok(excerpt.length <= 6000);
  assert.ok(excerpt.isWellFormed());
  assert.match(excerpt, /AssertionError: 实际结果不同\nActual: 已取消/);
});

test('failedLogExcerpt retains nearby output when only the exit status looks like an error', () => {
  const noise = 'downloading fixture files\n'.repeat(600);
  const excerpt = failedLogExcerpt(noise + 'missing build manifest.json\n##[error]Process completed with exit code 2.\n' + noise);
  assert.ok(excerpt.length <= 6000);
  assert.match(excerpt, /missing build manifest\.json\nerror: Process completed with exit code 2\./);
});
