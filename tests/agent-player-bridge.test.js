'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPlayerBridge } = require('../lib/agent-player-bridge');
const { createExecutor } = require('../renderer/agent-player-actions');

function setupBridge() {
  const owner = {};
  let currentOwner = owner;
  let count = 0;
  const sent = [];
  const timers = new Map();
  const bridge = createPlayerBridge({
    getOwner: () => currentOwner,
    send: (target, message) => { sent.push({ target, message }); return true; },
    makeId: () => 'req-' + ++count,
    setTimer: (fn) => { const key = Symbol(); timers.set(key, fn); return key; },
    clearTimer: (key) => timers.delete(key),
  });
  return { bridge, owner, sent, timers, replaceOwner: (value) => { currentOwner = value; } };
}

test('player bridge requires the exact trusted renderer and matching request ID', async () => {
  const { bridge, owner, sent, timers } = setupBridge();
  const result = bridge.run('volume-up', { delta: 0.05 });
  assert.equal(bridge.pendingCount(), 1);
  assert.equal(sent[0].message.action, 'volume-up');
  assert.equal(bridge.receive({}, { id: 'req-1', ok: true }), false);
  assert.equal(bridge.receive(owner, { id: 'other', ok: true }), false);
  assert.equal(bridge.receive(owner, { id: 'req-1', ok: 'yes' }), false);
  assert.equal(bridge.receive(owner, { id: 'req-1', ok: true }), true);
  assert.deepEqual(await result, { status: 'completed', reason: 'renderer-confirmed' });
  assert.equal(bridge.receive(owner, { id: 'req-1', ok: true }), false);
  assert.equal(timers.size, 0);
});

test('player bridge does not retry or report completion on missing/late ACKs', async () => {
  const { bridge, owner, sent, timers } = setupBridge();
  const result = bridge.run('next', {});
  [...timers.values()][0]();
  assert.deepEqual(await result, { status: 'dispatched', reason: 'timeout-unconfirmed' });
  assert.equal(sent.length, 1);
  assert.equal(bridge.receive(owner, { id: 'req-1', ok: true }), false);
  assert.equal(bridge.pendingCount(), 0);
});

test('player bridge cancels waiting, rejects stale owner, and clears pending', async () => {
  const { bridge, owner, replaceOwner, sent, timers } = setupBridge();
  const ctrl = new AbortController();
  const result = bridge.run('next', {}, ctrl.signal);
  ctrl.abort();
  assert.equal((await result).status, 'cancelled');
  assert.equal(timers.size, 0);
  assert.equal(bridge.receive(owner, { id: 'req-1', ok: true }), false);
  assert.equal((await bridge.run('play', {}, ctrl.signal)).status, 'cancelled');
  assert.equal(sent.length, 1);
  const later = bridge.run('pause', {});
  replaceOwner({});
  assert.equal(bridge.receive(owner, { id: 'req-2', ok: true }), false);
  bridge.closeOwner(owner);
  assert.equal((await later).reason, 'player-disconnected-unconfirmed');
  assert.equal(bridge.pendingCount(), 0);
});

test('player bridge handles negative ACKs and unavailable player', async () => {
  const { bridge, owner, replaceOwner } = setupBridge();
  const result = bridge.run('play', {});
  assert.equal(bridge.receive(owner, { id: 'req-1', ok: false }), true);
  assert.equal((await result).status, 'failed');
  replaceOwner(null);
  assert.equal((await bridge.run('pause', {})).reason, 'player-unavailable');
  assert.equal((await bridge.run('shell', {})).reason, 'unregistered-tool');
});

function setupExecutor() {
  const state = { trackId: 'a', queueLength: 2, time: 0, pending: false, playing: true, paused: false, volume: 0.6, audioVolume: 0.6, muted: false, audioMuted: false, liked: false };
  let calls = 0;
  const executor = createExecutor({ snapshot: () => ({ ...state }), operations: {
    'volume-up': (delta) => { calls++; state.volume = state.audioVolume = Math.min(1, state.volume + delta); },
    'volume-set': (value) => { state.volume = value; /* simulate missing audio update */ },
    pause: () => { state.paused = true; state.playing = false; },
    play: async () => { /* simulate failed playback */ },
    next: async () => { state.trackId = 'b'; state.paused = false; state.playing = true; },
    'mute-toggle': () => { state.muted = state.audioMuted = !state.muted; },
    like: () => { state.liked = !state.liked; },
  } });
  return { state, executor, calls: () => calls };
}

test('renderer verifies actual audio state and prevents double execution', async () => {
  const { executor, state, calls } = setupExecutor();
  const cmd = { id: 'id-1', action: 'volume-up', args: { delta: 0.05 } };
  assert.equal((await executor.execute(cmd)).ok, true);
  assert.equal((await executor.execute(cmd)).ok, true);
  assert.equal(calls(), 1);
  assert.ok(Math.abs(state.audioVolume - 0.65) < 0.001);
  assert.equal((await executor.execute({ id: 'id-2', action: 'volume-up', args: { delta: 1 } })).ok, false);
  assert.equal((await executor.execute({ id: 'id-3', action: 'volume-set', args: { volume: 0.3 } })).ok, false);
});

test('renderer verifies playback, song selection, mute and like', async () => {
  const { executor, state } = setupExecutor();
  assert.equal((await executor.execute({ id: '1', action: 'pause' })).ok, true);
  assert.equal((await executor.execute({ id: '2', action: 'play' })).ok, false);
  assert.equal((await executor.execute({ id: '3', action: 'next' })).ok, true);
  assert.equal(state.trackId, 'b');
  assert.equal((await executor.execute({ id: '4', action: 'mute-toggle' })).ok, true);
  assert.equal((await executor.execute({ id: '5', action: 'like' })).ok, true);
  assert.equal((await executor.execute({ id: '6', action: 'shell' })).ok, false);
});
