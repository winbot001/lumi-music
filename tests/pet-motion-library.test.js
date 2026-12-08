'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('../renderer/pet-motion-library');

const REQUIRED_STANCES = [
  'calm_float',
  'daydream',
  'curious_scan',
  'bored_slump',
  'drowsy',
  'deep_sleep',
  'vibe_chill',
  'vibe_groove',
  'vibe_hype',
  'shy_peek',
  'sulky',
  'focus_quiet',
  // Pack A · 四套生活化活动姿态
  'wooden_fish',
  'typing_work',
  'sweeping_tidy',
  'charging_sip',
];

const REQUIRED_SEQUENCES = [
  'drowsy_fight',
  'signal_hunt',
  'caught_staring',
  'self_check',
  'groove_buildup',
  'overheat_poke',
  'morning_stretch',
  'daydream_drift',
  'proud_encore',
  'shy_hide',
];

const NEW_MOODS = ['drowsy', 'shy', 'sulky', 'starry', 'dizzy', 'calm_closed'];

test('catalog keeps 16 stances, 10 sequences, 28 atoms and is internally consistent', () => {
  assert.equal(lib.STANCE_IDS.length, 16);
  assert.deepEqual([...lib.STANCE_IDS].sort(), [...REQUIRED_STANCES].sort());
  assert.equal(lib.SEQUENCE_IDS.length, 10);
  assert.deepEqual([...lib.SEQUENCE_IDS].sort(), [...REQUIRED_SEQUENCES].sort());
  assert.equal(lib.ATOM_IDS.length, 28);

  const report = lib.validateCatalog();
  assert.deepEqual(report.errors, []);
  assert.equal(report.ok, true);

  for (const mood of NEW_MOODS) assert.ok(lib.MOODS.includes(mood), 'missing mood ' + mood);
  assert.equal(lib.MOODS.length, 16);

  // 姿态引用合法性：mood / core / next / 手臂 / dwell / breathScale
  for (const id of lib.STANCE_IDS) {
    const stance = lib.STANCES[id];
    assert.ok(lib.MOODS.includes(stance.mood));
    assert.ok(lib.CORE_TEMPERATURES[stance.core.temperature]);
    assert.ok(stance.dwell[0] > 0 && stance.dwell[0] < stance.dwell[1]);
    assert.ok(stance.breathScale > 0);
    assert.ok(stance.tags.length > 0 || id === 'deep_sleep');
    for (const next of stance.next) assert.ok(lib.STANCES[next]);
    for (const side of ['L', 'R']) {
      const pose = lib.STANCES[id].arms[side];
      assert.ok(Number.isFinite(pose.lift) && Number.isFinite(pose.fold) && Number.isFinite(pose.shrug));
    }
  }

  // 5 条正交轨道
  assert.deepEqual(Object.keys(lib.TRACKS).sort(), ['antenna', 'arms', 'core', 'eyes', 'head']);
  assert.ok(lib.TRACKS.eyes.moods.length >= 16);

  // 所有 sequence 3~8 秒、至少 3 步、引用合法的 mood/tag/endStance
  for (const id of lib.SEQUENCE_IDS) {
    const seq = lib.SEQUENCES[id];
    assert.ok(seq.duration >= 3000 && seq.duration <= 8000, id + ' duration');
    assert.ok(seq.steps.length >= 3, id + ' steps');
    assert.ok(lib.MOODS.includes(seq.mood));
    if (seq.endStance) assert.ok(lib.STANCES[seq.endStance]);
    for (const step of seq.steps) {
      assert.ok(step.at >= 0);
      assert.ok(step.at + (step.dur || 0) <= seq.duration + 1);
      if (step.mood) assert.ok(lib.MOODS.includes(step.mood));
      if (step.core) assert.ok(lib.CORE_TEMPERATURES[step.core.temperature]);
    }
  }

  // 原子主标签全部落在 8 个主标签内，且每类至少 2 个（保证导演相邻规则有解）
  const labels = new Set(lib.ATOM_IDS.map((id) => lib.ATOMS[id].label));
  for (const id of lib.ATOM_IDS) assert.ok(lib.ATOM_LABELS.includes(lib.ATOMS[id].label));
  assert.deepEqual([...labels].sort(), [...lib.ATOM_LABELS].sort());
  for (const label of lib.ATOM_LABELS) {
    const count = lib.ATOM_IDS.filter((id) => lib.ATOMS[id].label === label).length;
    assert.ok(count >= 2, `label ${label} needs at least 2 atoms, got ${count}`);
  }
  for (const id of lib.ATOM_IDS) {
    const atom = lib.ATOMS[id];
    assert.ok(atom.duration >= 200);
    assert.ok(['none', 'side', 'lateral'].includes(atom.mirror));
    assert.ok(lib.MOODS.includes(atom.mood));
    assert.deepEqual(atom.speedRange, lib.ARM_LIMITS.speed);
    assert.deepEqual(atom.intensityRange, lib.ARM_LIMITS.intensity);
    assert.ok(Array.isArray(atom.mirrorRange) && atom.mirrorRange.length >= 1);
    if (atom.mirror === 'none') assert.deepEqual(atom.mirrorRange, [1]);
  }
});

test('ARM_LIMITS clamps every joint and combined pose inside the geometric envelope', () => {
  assert.equal(lib.clampAngle('upper', 999), lib.ARM_LIMITS.upper.max);
  assert.equal(lib.clampAngle('upper', -999), lib.ARM_LIMITS.upper.min);
  assert.equal(lib.clampAngle('forearm', 999), lib.ARM_LIMITS.forearm.max);
  assert.equal(lib.clampAngle('shrug', 999), lib.ARM_LIMITS.shrug.max);

  let checked = 0;
  for (const side of ['L', 'R']) {
    for (let lift = -12; lift <= 120; lift += 4) {
      for (let fold = -95; fold <= 118; fold += 4) {
        for (const shrug of [-1, 0, 4, 10]) {
          const pose = lib.clampArmPose(side, { lift, fold, shrug });
          checked += 1;
          assert.ok(pose.lift >= lib.ARM_LIMITS.upper.min && pose.lift <= lib.ARM_LIMITS.upper.max);
          assert.ok(pose.fold >= lib.ARM_LIMITS.forearm.min && pose.fold <= lib.ARM_LIMITS.forearm.max);
          assert.ok(pose.shrug >= lib.ARM_LIMITS.shrug.min && pose.shrug <= lib.ARM_LIMITS.shrug.max);
          assert.equal(lib.isArmPoseSafe(side, pose), true, `${side} ${lift}/${fold}/${shrug}`);

          const points = lib.armPosePoints(side, pose);
          const pad = lib.ARM_LIMITS.viewBox.padding;
          for (const point of [points.shoulder, points.elbow, points.wrist, points.hand]) {
            assert.ok(point.x >= pad && point.x <= lib.ARM_LIMITS.viewBox.width - pad);
            assert.ok(point.y >= pad && point.y <= lib.ARM_LIMITS.viewBox.height - pad);
          }
        }
      }
    }
  }
  assert.ok(checked > 1000);
});

test('unsafe raw poses collapse to the nearest safe pose and presets stay collision free', () => {
  const raw = { lift: 0, fold: 118, shrug: 0 };
  assert.equal(lib.isArmPoseSafe('L', raw), false);
  const clamped = lib.clampArmPose('L', raw);
  assert.equal(clamped.adjusted, true);
  assert.ok(clamped.fold < raw.fold);
  assert.equal(lib.isArmPoseSafe('L', clamped), true);

  const extreme = lib.clampArmPose('R', { lift: 999, fold: 999, shrug: 999 });
  assert.ok(extreme.lift <= lib.ARM_LIMITS.upper.max);
  assert.ok(extreme.fold <= lib.ARM_LIMITS.forearm.max);
  assert.ok(extreme.shrug <= lib.ARM_LIMITS.shrug.max);
  assert.equal(lib.isArmPoseSafe('R', extreme), true);

  for (const id of Object.keys(lib.ARM_PRESETS)) {
    const preset = lib.ARM_PRESETS[id];
    for (const side of ['L', 'R']) {
      const pose = lib.clampArmPose(side, preset[side]);
      assert.equal(lib.isArmPoseSafe(side, pose), true, `${id} ${side}`);
    }
  }
});

test('arm transform conversion keeps shoulders attached and uses pure rotation signs', () => {
  const left = lib.armPoseToCSS('L', { lift: 60, fold: 20, shrug: 4 });
  const right = lib.armPoseToCSS('R', { lift: 60, fold: 20, shrug: 4 });
  assert.equal(left.rig, 'translateY(-4.00px)');
  assert.equal(right.rig, 'translateY(-4.00px)');
  assert.ok(left.arm.startsWith('rotate(60'));
  assert.ok(right.arm.startsWith('rotate(-60'));
  assert.ok(left.forearm.startsWith('rotate(-20'));
  assert.ok(right.forearm.startsWith('rotate(20'));
  // 肩关节轴心必须与 #shoulderL/#shoulderR 圆心一致
  assert.deepEqual(lib.ARM_GEOMETRY.L.shoulder, { x: 88, y: 179 });
  assert.deepEqual(lib.ARM_GEOMETRY.R.shoulder, { x: 192, y: 179 });
});
test('Pack A: four activity stances stay inside ARM_LIMITS and map to prop nodes', () => {
  assert.deepEqual(lib.ACTIVITY_STANCES, ['wooden_fish', 'typing_work', 'sweeping_tidy', 'charging_sip']);
  for (const id of lib.ACTIVITY_STANCES) {
    const stance = lib.STANCES[id];
    assert.equal(stance.id, id);
    assert.equal(stance.group, 'activity');
    assert.ok(lib.ACTIVITY_LABELS[id], id + ' missing label');
    assert.ok(lib.ACTIVITY_PROPS[id], id + ' missing prop mapping');
    assert.ok(lib.MOODS.includes(stance.mood));
    assert.ok(lib.CORE_TEMPERATURES[stance.core.temperature]);
    assert.ok(stance.dwell[0] > 0 && stance.dwell[0] < stance.dwell[1]);
    assert.ok(stance.tags.length > 0);
    for (const next of stance.next) assert.ok(lib.STANCES[next], id + ' -> ' + next);
  }

  // 16 套 Stance 的手臂全部落在几何安全包络内，且不需要二分收敛。
  for (const id of lib.STANCE_IDS) {
    for (const side of ['L', 'R']) {
      const raw = lib.STANCES[id].arms[side];
      assert.ok(Number.isFinite(raw.lift) && Number.isFinite(raw.fold) && Number.isFinite(raw.shrug));
      const pose = lib.clampArmPose(side, raw);
      assert.equal(pose.adjusted, false, id + ' ' + side + ' needed clamping');
      assert.equal(lib.isArmPoseSafe(side, pose), true, id + ' ' + side + ' collides');
    }
  }
});
