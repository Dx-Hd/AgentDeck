'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../core/store.cjs');
const { FreeChat } = require('../core/free-chat.cjs');

test('FreeChat resumes native sessionId for same config, falls back on invalid session, and reuses empty sandbox', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ad-freechat-session-'));
  const store = new Store(path.join(root, 'workspace.sqlite'));
  t.after(async () => {
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const calls = [];
  let failResume = false;
  const engine = {
    store,
    overrides: {},
    tools: [{ id: 'codex', name: 'Codex', available: true, access: ['read', 'write'] }],
    adapters: {
      providerRevision: () => 'rev1',
      cliIdentity: () => ({ binary: 'codex', identity: null }),
      async listModels() {
        return {
          provider: 'codex',
          defaultModel: 'gpt-5',
          models: [{ id: 'gpt-5', label: 'GPT-5', efforts: ['low', 'medium'], defaultEffort: 'low' }],
        };
      },
      async runStep(opts) {
        calls.push({ sessionId: opts.sessionId, prompt: opts.prompt, project: opts.project });
        if (failResume && opts.sessionId) {
          throw new Error('session not found');
        }
        return {
          text: 'reply-' + calls.length,
          sessionId: opts.sessionId || 'sess-' + calls.length,
          model: opts.role.model,
          effort: opts.role.effort,
        };
      },
    },
  };

  const fc = new FreeChat(engine, null, null, root);
  t.after(() => fc.close());

  const opts = await fc.options({ provider: 'codex' });
  const c1 = fc.start({ ticket: opts.ticket, text: '第一轮长问题'.repeat(40), model: 'gpt-5', effort: 'low' });
  await fc.jobs.get(c1.id)?.done;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sessionId, undefined);
  assert.equal(calls[0].project, path.join(fc.dataDir, 'free-chat-empty'));

  const c2 = fc.start({ id: c1.id, ticket: opts.ticket, text: '第二轮追问', model: 'gpt-5', effort: 'low' });
  await fc.jobs.get(c2.id)?.done;
  assert.equal(calls.length, 2);
  assert.equal(calls[1].sessionId, 'sess-1');
  assert.equal(calls[1].project, calls[0].project);
  assert.ok(!calls[1].prompt.includes('第一轮长问题'), 'resumed turn must omit re-sent JSON history');

  // If native resume fails with session-not-found, FreeChat clears session and retries once with contextOf
  failResume = true;
  const c3 = fc.start({ id: c1.id, ticket: opts.ticket, text: '第三轮恢复', model: 'gpt-5', effort: 'low' });
  await fc.jobs.get(c3.id)?.done;
  assert.equal(calls.length, 4);
  assert.equal(calls[2].sessionId, 'sess-1');
  assert.equal(calls[3].sessionId, undefined);
  assert.ok(calls[3].prompt.includes('第二轮追问'), 'fallback retry must restore contextOf history');
  assert.equal(fc.read(c1.id).session.id, 'sess-4');
});
