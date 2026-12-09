'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeAgentDeckVersion,
  buildSingleInstanceData,
  resolveSecondInstanceLaunch,
} = require('../core/single-instance-version.cjs');

test('normalizeAgentDeckVersion accepts short valid versions and rejects invalid text', () => {
  assert.equal(normalizeAgentDeckVersion('2.5.113'), '2.5.113');
  assert.equal(normalizeAgentDeckVersion(' 2.5.112-rc.1+win '), '2.5.112-rc.1+win');
  assert.equal(normalizeAgentDeckVersion(''), '');
  assert.equal(normalizeAgentDeckVersion(null), '');
  assert.equal(normalizeAgentDeckVersion('2'), '');
  assert.equal(normalizeAgentDeckVersion('2.5.113 --background'), '');
  assert.equal(normalizeAgentDeckVersion('2.5.113 ' + 'a'.repeat(40)), '');
});

test('buildSingleInstanceData includes version only for foreground launches', () => {
  assert.deepEqual(buildSingleInstanceData({ version: '2.5.113', background: false }), { agentDeckVersion: '2.5.113' });
  assert.equal(buildSingleInstanceData({ version: '2.5.113', background: true }), undefined);
  assert.equal(buildSingleInstanceData({ version: 'not-a-version', background: false }), undefined);
});

test('resolveSecondInstanceLaunch reports mismatch only on foreground launch with different valid version', () => {
  assert.deepEqual(
    resolveSecondInstanceLaunch({
      argv: ['AgentDeck.exe'],
      additionalData: { agentDeckVersion: '2.5.112' },
      currentVersion: '2.5.113',
    }),
    { show: true, mismatch: { runningVersion: '2.5.113', launchedVersion: '2.5.112' } },
  );

  assert.deepEqual(
    resolveSecondInstanceLaunch({
      argv: ['AgentDeck.exe'],
      additionalData: { agentDeckVersion: '2.5.113' },
      currentVersion: '2.5.113',
    }),
    { show: true, mismatch: null },
  );

  assert.deepEqual(
    resolveSecondInstanceLaunch({
      argv: ['AgentDeck.exe'],
      additionalData: undefined,
      currentVersion: '2.5.113',
    }),
    { show: true, mismatch: null },
  );

  assert.deepEqual(
    resolveSecondInstanceLaunch({
      argv: ['AgentDeck.exe', '--agentdeck-version=2.5.999'],
      additionalData: { agentDeckVersion: 'invalid --arg' },
      currentVersion: '2.5.113',
    }),
    { show: true, mismatch: null },
  );

  assert.deepEqual(
    resolveSecondInstanceLaunch({
      argv: ['AgentDeck.exe', '--background'],
      additionalData: { agentDeckVersion: '2.5.112' },
      currentVersion: '2.5.113',
    }),
    { show: false, mismatch: null },
  );
});
