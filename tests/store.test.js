'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../lib/store');

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('Store 排除异常根类型并读回带 BOM 的备份，避免启动污染备份', (t) => {
  const dir = tempDir(t);
  const file = path.join(dir, 'state.json');
  const saved = { library: [{ id: 'old' }], liked: { old: true } };
  fs.writeFileSync(file + '.bak', '\uFEFF' + JSON.stringify(saved));
  for (const value of ['[]', 'null', '{']) {
    fs.writeFileSync(file, value);
    const store = new Store(dir);
    assert.deepEqual(store.data, saved);
    store.set('volume', 0.5);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)).library, saved.library);
  }
});

test('Store 即时写合并延迟写，失败后保留 dirty，退出可补写', (t) => {
  const dir = tempDir(t);
  const store = new Store(dir);
  t.after(() => clearTimeout(store.pendingTimer));
  store.setDeferred('windowBounds', { width: 440 });
  store.merge({ queue: [] });
  assert.equal(store.pendingTimer, null);
  const tmp = store.file + '.tmp';
  fs.mkdirSync(tmp);
  t.mock.method(console, 'error', () => {});
  assert.equal(store.merge({ lastTrackId: 'legacy' }), false);
  assert.equal(store.dirty, true);
  fs.rmdirSync(tmp);
  assert.equal(store.flushNow(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(store.file)), store.data);
});
