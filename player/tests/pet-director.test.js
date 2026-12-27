'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../renderer/pet-motion-library');
const { createDirector, DIRECTOR_LIMITS } = require('../renderer/pet-director');

function seeded(seed = 424242) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

test('director never repeats the same id or label adjacently and mutates params within range', () => {
  const director = createDirector({ library: lib, rng: seeded(11) });
  const stances = ['calm_float', 'curious_scan', 'vibe_groove', 'shy_peek', 'focus_quiet', 'sulky'];
  let previousId = null;
  let previousLabel = null;
  let now = 0;
  const picked = [];

  for (let i = 0; i < 20; i += 1) {
    now += 9000;
    const decision = director.pickAction({ stance: stances[i % stances.length], now });
    assert.equal(decision.kind, 'atom');
    assert.ok(lib.ATOMS[decision.id], 'unknown atom ' + decision.id);
    assert.ok(lib.ATOM_LABELS.includes(decision.label));
    assert.notEqual(decision.id, previousId, 'adjacent id repeat at ' + i);
    assert.notEqual(decision.label, previousLabel, 'adjacent label repeat at ' + i);
    assert.ok(decision.params.mirror === -1 || decision.params.mirror === 1);
    assert.ok(decision.params.speed >= lib.ARM_LIMITS.speed[0] && decision.params.speed <= lib.ARM_LIMITS.speed[1]);
    assert.ok(
      decision.params.intensity >= lib.ARM_LIMITS.intensity[0] &&
        decision.params.intensity <= lib.ARM_LIMITS.intensity[1]
    );
    previousId = decision.id;
    previousLabel = decision.label;
    picked.push(decision);
  }
  assert.equal(picked.length, 20);
});

test('director respects 60~120s LRU cooldown', () => {
  const director = createDirector({ library: lib, rng: seeded(77) });
  let now = 0;
  const decisions = [];
  for (let i = 0; i < 24; i += 1) {
    now += 9000;
    const decision = director.pickAction({ stance: 'calm_float', now });
    decisions.push(decision);
  }

  // 每条动作的冷却窗口都必须落在 60~120 秒；窗口内不允许再次选择同一 id。
  for (const decision of decisions) {
    const span = decision.cooldownUntil - decision.at;
    assert.ok(span >= DIRECTOR_LIMITS.cooldown[0] - 1, 'cooldown too short: ' + span);
    assert.ok(span <= DIRECTOR_LIMITS.cooldown[1] + 1, 'cooldown too long: ' + span);
    for (const later of decisions) {
      if (later.at > decision.at && later.at < decision.cooldownUntil) {
        assert.notEqual(later.id, decision.id, `${decision.id} replayed inside cooldown`);
      }
    }
  }
});

test('director emits roughly 30% quiet-breath gaps and keeps history', () => {
  const director = createDirector({ library: lib, rng: seeded(2024) });
  let breaths = 0;
  for (let i = 0; i < 500; i += 1) {
    const decision = director.choose({ stance: 'calm_float', now: i * 4500 });
    if (decision.kind === 'breath') breaths += 1;
  }
  const ratio = breaths / 500;
  assert.ok(ratio > 0.2 && ratio < 0.42, 'breath ratio ' + ratio);

  const history = director.getHistory(5);
  assert.equal(history.length, 5);
  for (const entry of history) {
    assert.ok(['atom', 'sequence', 'breath'].includes(entry.kind));
  }
});

test('stance transition graph stays inside the catalog and dwelves forward over time', () => {
  for (const id of lib.STANCE_IDS) {
    assert.ok(lib.STANCES[id].next.length > 0);
    for (const next of lib.STANCES[id].next) assert.ok(lib.STANCES[next]);
  }

  const director = createDirector({ library: lib, rng: seeded(9) });
  const seen = new Set();
  let now = 0;
  for (let i = 0; i < 60; i += 1) {
    now += 7000;
    director.pickAction({ stance: 'calm_float', now });
    seen.add(director.getState().stance);
  }
  assert.ok(seen.size >= 2, 'director never advanced stance: ' + [...seen].join(','));
  for (const id of seen) assert.ok(lib.STANCES[id]);
});

test('director can schedule sequences and keeps their own cooldown ids', () => {
  const director = createDirector({ library: lib, rng: seeded(31415) });
  const decision = director.pickSequence({ stance: 'vibe_groove', now: 5000 });
  assert.equal(decision.kind, 'sequence');
  assert.ok(lib.SEQUENCES[decision.id]);
  assert.ok(decision.cooldownUntil - decision.at >= DIRECTOR_LIMITS.cooldown[0] - 1);
  assert.equal(director.getState().lastId, decision.id);
});

test('parameter mutation never leaves the declared mirror/speed/intensity ranges', () => {
  const director = createDirector({ library: lib, rng: seeded(555) });
  for (let i = 0; i < 200; i += 1) {
    const decision = director.pickAction({ stance: lib.STANCE_IDS[i % 12], now: i * 4000 });
    const { mirror, speed, intensity } = decision.params;
    assert.ok(mirror === -1 || mirror === 1);
    assert.ok(speed >= 0.85 && speed <= 1.15);
    assert.ok(intensity >= 0.75 && intensity <= 1.25);
  }
});