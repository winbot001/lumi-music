'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { STATUS, PERMISSION, createToolRegistry, acceptedActions, explicitLibraryIntent, executionNotice } = require('../lib/agent-tools');
const { sanitizeAction } = require('../lib/pet-companion');

function setup() {
  const calls = [];
  const registry = createToolRegistry({
    sanitize: sanitizeAction,
    tools: [
      { name: 'next', group: 'music', permission: PERMISSION.LOCAL, run: (args) => { calls.push(['next', args]); return { status: STATUS.DISPATCHED }; } },
      { name: 'volume-set', group: 'music', permission: PERMISSION.LOCAL, run: (args) => { calls.push(['volume', args]); return { status: STATUS.DISPATCHED }; } },
      { name: 'library-tidy', group: 'library', permission: PERMISSION.EXPLICIT, run: () => { calls.push(['tidy']); return { status: STATUS.DISPATCHED }; } },
      { name: 'focus-stop', group: 'focus', permission: PERMISSION.LOCAL, run: () => { throw new Error('private stack'); } },
    ],
  });
  return { registry, calls };
}

test('registry denies unknown tools and never exposes handlers in catalog', async () => {
  const { registry, calls } = setup();
  assert.equal(registry.list().length, 4);
  assert.equal(Object.hasOwn(registry.list()[0], 'run'), false);
  const result = await registry.executeBatch([{ action: 'powershell', args: { command: 'bad' } }]);
  assert.equal(result[0].status, STATUS.BLOCKED);
  assert.equal(result[0].reason, 'unregistered-tool');
  assert.deepEqual(calls, []);
});

test('registry clamps known args and deduplicates a request', async () => {
  const { registry, calls } = setup();
  const result = await registry.executeBatch([
    { action: 'volume-set', args: { volume: 4, shell: 'ignored' } },
    { action: 'volume-set', args: { volume: 1 } },
    { action: 'next' },
  ]);
  assert.deepEqual(calls, [['volume', { volume: 1 }], ['next', {}]]);
  assert.deepEqual(result.map((r) => r.status), [STATUS.DISPATCHED, STATUS.SKIPPED, STATUS.DISPATCHED]);
  assert.deepEqual(acceptedActions(result), [{ action: 'volume-set', args: { volume: 1 } }, { action: 'next', args: {} }]);
  assert.match(executionNotice(result), /尚未确认/);
});

test('explicit permission is not supplied by a tool argument', async () => {
  const { registry, calls } = setup();
  const result = await registry.executeBatch([{ action: 'library-tidy', args: { approved: true } }]);
  assert.equal(result[0].reason, 'explicit-user-intent-required');
  assert.deepEqual(calls, []);
  assert.match(executionNotice(result), /未执行/);
  const allowed = await registry.executeBatch([{ action: 'library-tidy' }], { explicitAction: 'library-tidy' });
  assert.equal(allowed[0].status, STATUS.DISPATCHED);
  assert.deepEqual(calls, [['tidy']]);
});

test('registry does not run cancelled work or expose private exceptions', async () => {
  const { registry, calls } = setup();
  const controller = new AbortController();
  controller.abort();
  assert.equal((await registry.executeBatch([{ action: 'next' }], { signal: controller.signal }))[0].status, STATUS.CANCELLED);
  assert.deepEqual(calls, []);
  const result = await registry.executeBatch([{ action: 'focus-stop' }]);
  assert.equal(result[0].status, STATUS.FAILED);
  assert.equal(result[0].reason, 'execution-failed');
  assert.doesNotMatch(JSON.stringify(result), /private stack/);
  assert.deepEqual(acceptedActions(result), []);
});

test('direct cleanup authorization accepts only narrow affirmative commands', async () => {
  for (const text of ['整理曲库', '帮我整理一下曲库吧', '请清理我的歌单！', 'Lumi，帮我整理曲库']) {
    assert.equal(explicitLibraryIntent(text), true, text);
  }
  for (const text of ['别整理曲库', '不要整理曲库', '整理曲库会删除文件吗？', '如果我说整理曲库', '他说“整理曲库”', '翻译：整理曲库']) {
    assert.equal(explicitLibraryIntent(text), false, text);
  }
});

test('handler must report a receipt and registration must be valid', async () => {
  const registry = createToolRegistry({ sanitize: sanitizeAction, tools: [
    { name: 'next', permission: PERMISSION.LOCAL, run: () => undefined },
  ] });
  assert.equal((await registry.executeBatch([{ action: 'next' }]))[0].reason, 'missing-receipt');
  assert.throws(() => createToolRegistry({ sanitize: sanitizeAction, tools: [
    { name: 'next', permission: '', run: () => true },
  ] }));
});
