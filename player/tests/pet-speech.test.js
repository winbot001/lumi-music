'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const speech = require('../renderer/pet-speech.js');
const lines = require('../renderer/pet-lines.js');

const { createSpeechEngine, REASONS } = speech;

function at(hour, minute = 0) {
  return new Date(2026, 4, 12, hour, minute, 0, 0).getTime();
}

function makeEngine(overrides = {}) {
  let now = overrides.startAt === undefined ? at(10) : overrides.startAt;
  const engine = createSpeechEngine({
    now: () => now,
    random: () => 0,
    ...overrides,
  });
  return {
    engine,
    now: () => now,
    setNow: (value) => {
      now = value;
    },
    advance: (ms) => {
      now += ms;
    },
  };
}

function assertResultShape(result) {
  for (const key of ['spoken', 'id', 'scene', 'text', 'mood', 'action', 'reason']) {
    assert.ok(Object.prototype.hasOwnProperty.call(result, key), 'missing ' + key);
  }
  assert.equal(typeof result.spoken, 'boolean');
  assert.equal(typeof result.reason, 'string');
  assert.ok(result.reason.length > 0);
}

test('proactive channel allows at most one line per hour', () => {
  const { engine } = makeEngine();
  const first = engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
  assertResultShape(first);
  assert.equal(first.spoken, true);
  assert.equal(first.reason, REASONS.OK);
  assert.ok(first.text.length > 0);

  const second = engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
  assertResultShape(second);
  assert.equal(second.spoken, false);
  assert.equal(second.reason, REASONS.QUOTA_HOUR);
  assert.equal(second.id, null);
  assert.equal(engine.getState().proactiveHourCount, 1);
  assert.equal(engine.getState().proactiveDayCount, 1);
});

test('proactive channel allows at most eight lines per calendar day', () => {
  const { engine, advance } = makeEngine({ startAt: at(8) });
  let spoken = 0;
  for (let i = 0; i < 8; i += 1) {
    const result = engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
    assert.equal(result.spoken, true, 'day slot ' + (i + 1) + ' rejected: ' + result.reason);
    spoken += 1;
    advance(61 * 60 * 1000);
  }
  assert.equal(spoken, 8);
  assert.equal(engine.getState().proactiveDayCount, 8);

  const ninth = engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
  assert.equal(ninth.spoken, false);
  assert.equal(ninth.reason, REASONS.QUOTA_DAY);
  assert.equal(engine.getState().remainingDay, 0);
});

test('60-minute LRU never repeats a line until the pool is exhausted', () => {
  const { engine, advance } = makeEngine();
  const seen = new Set();
  for (let i = 0; i < 18; i += 1) {
    const result = engine.trigger('rapid_skip', {});
    assert.equal(result.spoken, true, 'rapid_skip #' + (i + 1) + ' denied: ' + result.reason);
    assert.ok(!seen.has(result.id), 'line repeated before the hour: ' + result.id);
    seen.add(result.id);
    // rapid_skip debounce is 2s, stay well inside the 60-minute window.
    advance(5000);
  }
  assert.equal(seen.size, 18);
  assert.equal(engine.getState().proactiveHourCount, 0, 'passive lines must not spend proactive quota');
});

test('exhausted pool falls back to the oldest line but never the previous one', () => {
  const { engine, advance } = makeEngine();
  const poolSize = lines.getPool('idle_wake').length;
  let previous = '';
  for (let i = 0; i < poolSize; i += 1) {
    const result = engine.trigger('idle_wake', {});
    assert.equal(result.spoken, true, 'pool walk #' + i + ' denied: ' + result.reason);
    assert.notEqual(result.id, previous);
    previous = result.id;
    advance(6000);
  }

  // All 18 lines were used inside the hour: fallback to the oldest, not previous.
  const fallback = engine.trigger('idle_wake', {});
  assert.equal(fallback.spoken, true);
  assert.equal(fallback.reason, REASONS.OK);
  assert.notEqual(fallback.id, previous);
  const logs = engine.getRecentLogs(1);
  assert.equal(logs[0].spoken, true);
  assert.equal(logs[0].reason, REASONS.OK);
});

test('a singleton pool is denied instead of repeating the same line', () => {
  const bank = {
    getPool(scene) {
      return scene === 'track_change' ? [{ id: 'only.one', text: '只有一句。', mood: 'idle' }] : [];
    },
  };
  const { engine, advance } = makeEngine({ bank });
  const first = engine.trigger('track_change', {});
  assert.equal(first.spoken, true);
  assert.equal(first.id, 'only.one');
  advance(5000);
  const second = engine.trigger('track_change', {});
  assert.equal(second.spoken, false);
  assert.equal(second.reason, REASONS.ADJACENT_REPEAT);
  assert.equal(second.id, null);
});

test('adjacent repeat is banned even when two lines alternate in the LRU fallback', () => {
  const bank = {
    getPool(scene) {
      return scene === 'track_change'
        ? [
            { id: 'two.a', text: '甲。', mood: 'idle' },
            { id: 'two.b', text: '乙。', mood: 'idle' },
          ]
        : [];
    },
  };
  const { engine, advance } = makeEngine({ bank });
  const ids = [];
  for (let i = 0; i < 6; i += 1) {
    const result = engine.trigger('track_change', {});
    assert.equal(result.spoken, true, 'alternation #' + i + ' denied: ' + result.reason);
    ids.push(result.id);
    advance(2000);
  }
  for (let i = 1; i < ids.length; i += 1) {
    assert.notEqual(ids[i], ids[i - 1], 'adjacent duplicate at index ' + i);
  }
});

test('suppressProactive silences only the proactive channel', () => {
  const { engine } = makeEngine();
  assert.equal(engine.setSuppressProactive(true, 'focus'), true);
  const proactive = engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
  assert.equal(proactive.spoken, false);
  assert.equal(proactive.reason, REASONS.SUPPRESSED);

  const passive = engine.trigger('interact', { sub: 'hover' });
  assert.equal(passive.spoken, true, 'passive reply should still work in focus');

  const state = engine.getState();
  assert.equal(state.suppressProactive, true);
  assert.equal(state.suppressReason, 'focus');

  engine.setSuppressProactive(false);
  const after = engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
  assert.equal(after.spoken, true, 'proactive should resume after focus: ' + after.reason);
  assert.equal(engine.getState().suppressReason, '');
});

test('night hours double the proactive cooldown window', () => {
  const { engine, advance } = makeEngine({ startAt: at(23, 30) });
  const first = engine.trigger('late_night', {}, { proactive: true });
  assert.equal(first.spoken, true);
  assert.equal(engine.getState().night, true);
  assert.equal(engine.getState().proactiveWindowMs, 2 * 60 * 60 * 1000);

  advance(61 * 60 * 1000); // 00:31, one hour later but still inside the doubled window
  const second = engine.trigger('late_night', {}, { proactive: true });
  assert.equal(second.spoken, false);
  assert.equal(second.reason, REASONS.QUOTA_HOUR_NIGHT);

  advance(62 * 60 * 1000); // 01:33, now > 2h since the first line
  const third = engine.trigger('late_night', {}, { proactive: true });
  assert.equal(third.spoken, true, 'night window should release after 2h: ' + third.reason);
});

test('passive debounce blocks rapid hover copy without touching proactive quota', () => {
  const { engine, advance } = makeEngine();
  const first = engine.trigger('interact', { sub: 'hover' });
  assert.equal(first.spoken, true);
  const tooSoon = engine.trigger('interact', { sub: 'head' });
  assert.equal(tooSoon.spoken, false);
  assert.equal(tooSoon.reason, REASONS.COOLDOWN);
  advance(3500);
  const stillSoon = engine.trigger('interact', { sub: 'antenna' });
  assert.equal(stillSoon.reason, REASONS.COOLDOWN);
  advance(800);
  const allowed = engine.trigger('interact', { sub: 'antenna' });
  assert.equal(allowed.spoken, true, 'interact should release after 4.2s: ' + allowed.reason);

  const state = engine.getState();
  assert.equal(state.proactiveHourCount, 0);
  assert.equal(state.proactiveDayCount, 0);
});

test('track change debounce is 1.5 seconds', () => {
  const { engine, advance } = makeEngine();
  assert.equal(engine.trigger('track_change', {}).spoken, true);
  assert.equal(engine.trigger('track_change', {}).reason, REASONS.COOLDOWN);
  advance(1499);
  assert.equal(engine.trigger('track_change', {}).reason, REASONS.COOLDOWN);
  advance(2);
  assert.equal(engine.trigger('track_change', {}).spoken, true);
});

test('master switch silences every channel and logs the refusal', () => {
  const { engine } = makeEngine();
  engine.setEnabled(false);
  const proactive = engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
  const passive = engine.trigger('interact', { sub: 'hover' });
  for (const result of [proactive, passive]) {
    assert.equal(result.spoken, false);
    assert.equal(result.reason, REASONS.DISABLED);
  }
  assert.equal(engine.getState().enabled, false);
  const logs = engine.getRecentLogs();
  assert.equal(logs.at(-1).reason, REASONS.DISABLED);
  assert.equal(logs.at(-1).spoken, false);
  assert.equal(logs.at(-1).id, null);

  engine.setEnabled(true);
  assert.equal(engine.trigger('interact', { sub: 'hover' }).spoken, true);
});

test('decision log keeps the last 30 entries with traceable reasons', () => {
  const { engine, advance } = makeEngine();
  for (let i = 0; i < 40; i += 1) {
    engine.trigger('interact', { sub: 'hover' });
    advance(5000);
  }
  const logs = engine.getRecentLogs();
  assert.equal(logs.length, 30);
  for (const entry of logs) {
    assert.equal(typeof entry.at, 'string');
    assert.equal(entry.scene, 'interact');
    assert.equal(typeof entry.spoken, 'boolean');
    assert.equal(typeof entry.reason, 'string');
    assert.ok(Object.prototype.hasOwnProperty.call(entry, 'id'));
  }
  assert.equal(engine.getRecentLogs(3).length, 3);

  // Returned log entries are copies: callers cannot mutate internal state.
  logs[0].reason = 'tampered';
  assert.notEqual(engine.getRecentLogs(30)[0].reason, 'tampered');
});

test('trigger returns a safe refusal for unknown and disabled scenes', () => {
  const { engine } = makeEngine();
  const unknown = engine.trigger('does_not_exist', {});
  assertResultShape(unknown);
  assert.equal(unknown.spoken, false);
  assert.equal(unknown.reason, REASONS.UNKNOWN_SCENE);

  const empty = createSpeechEngine({
    bank: { SCENE_DEFS: { doomed: {} }, getPool: () => [] },
    now: () => at(10),
  });
  const noLines = empty.trigger('doomed', {});
  assert.equal(noLines.spoken, false);
  assert.equal(noLines.reason, REASONS.EMPTY_POOL);
});

test('getState reports quota, cooldown and identity without leaking internals', () => {
  const { engine } = makeEngine({ displayName: '阿灯' });
  assert.equal(engine.getState().displayName, '阿灯');
  assert.equal(engine.getState().enabled, true);
  engine.trigger('boot', { bucket: 'morning' }, { proactive: true });
  const state = engine.getState();
  assert.equal(state.proactiveHourCount, 1);
  assert.equal(state.proactiveHourLimit, 1);
  assert.equal(state.proactiveDayLimit, 8);
  assert.equal(state.remainingHour, 0);
  assert.equal(state.dedupeWindowMs, 60 * 60 * 1000);
  assert.ok(state.cooldowns && typeof state.cooldowns.interact === 'number');
  assert.equal(JSON.stringify(state).includes('usedAtById'), false);
});