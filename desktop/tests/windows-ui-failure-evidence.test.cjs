'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

async function collectFailureEvidence(stdout, stderr, result = { status: 1 }) {
  const { createBoundedSuiteStreamCollector, extractSuiteFailureEvidence } = await import('../scripts/test-windows-ui.mjs');
  const collector = createBoundedSuiteStreamCollector();
  collector.stdout.push(Buffer.from(stdout));
  collector.stderr.push(Buffer.from(stderr));
  collector.flush();
  return extractSuiteFailureEvidence(collector.snapshot(), result);
}

test('Windows suite stdout assertion outranks an ordinary stderr notice', async () => {
  const text = 'AssertionError [ERR_ASSERTION]: Tab selection chose the wrong shortcut';
  const notice = 'Electron environment notice for this suite';
  assert.deepEqual(await collectFailureEvidence(text, notice), { source: 'stdout', text });
  assert.deepEqual(await collectFailureEvidence(notice, text), { source: 'stderr', text });
  assert.deepEqual(await collectFailureEvidence(text, 'Error: cleanup failed'), { source: 'stdout', text });
});

test('Windows suite timeout outranks other error text and survives the timeout kill signal', async () => {
  const text = 'Error: 等待超时：keyboard focus';
  assert.deepEqual(await collectFailureEvidence(text, 'Error: cleanup failed'), { source: 'stdout', text });

  const error = Object.assign(new Error('Command timed out after 90000ms'), { code: 'ETIMEDOUT' });
  assert.deepEqual(await collectFailureEvidence('', 'Electron environment notice for this suite', {
    status: null,
    signal: 'SIGTERM',
    error,
  }), { source: 'stderr', text: error.message });
});

test('Windows suite uses other errors as evidence and leaves ordinary output to the raw log', async () => {
  const text = 'TypeError: Cannot read properties of undefined';
  assert.deepEqual(await collectFailureEvidence(text, 'Electron environment notice for this suite'), { source: 'stdout', text });
  assert.equal(await collectFailureEvidence(
    'PASS · 超时和失败处理路径\n',
    'Electron environment notice for this suite\n[123:456:ERROR:gpu_init.cc] ERR_GPU_WARNING\n    at runSmoke (smoke.cjs:8:3)',
  ), null);
});
