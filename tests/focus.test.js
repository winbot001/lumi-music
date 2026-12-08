'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const focus = require('../lib/focus');

const {
  PHASES,
  MINUTE_MS,
  LAST5_MS,
  PRESET_MINUTES,
  DEFAULT_CONFIG,
  normalizeConfig,
  mergeConfig,
  configEqual,
  last5ThresholdMs,
  normalizeState,
  createFocusTimer,
  focusStatePath,
  FocusStore,
} = focus;

const T0 = 1_700_000_000_000;
const FOCUS_25 = 25 * MINUTE_MS;

function newTimer(overrides = {}) {
  return createFocusTimer({ config: { ...DEFAULT_CONFIG, ...overrides } });
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-focus-'));
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows 文件占用时留给系统临时目录清理 */
  }
}

test('默认配置：25 分钟专注 / 5 分钟休息 / 静音关闭 / 完成通知开启', () => {
  const config = normalizeConfig(null);
  assert.deepEqual(config, {
    focusMinutes: 25,
    breakMinutes: 5,
    muteDuringFocus: false,
    notifyOnComplete: true,
  });
  assert.deepEqual(DEFAULT_CONFIG, config);
});

test('时长预设包含 15 / 25 / 45 / 60 分钟', () => {
  assert.deepEqual(PRESET_MINUTES, [15, 25, 45, 60]);
});

test('配置收敛：越界数字被钳制，脏类型回退默认值', () => {
  const config = normalizeConfig({
    focusMinutes: 999,
    breakMinutes: -3,
    muteDuringFocus: 'yes',
    notifyOnComplete: 0,
    hacked: true,
  });
  assert.equal(config.focusMinutes, 180);
  assert.equal(config.breakMinutes, 1);
  assert.equal(config.muteDuringFocus, false);
  assert.equal(config.notifyOnComplete, true);

  const low = normalizeConfig({ focusMinutes: 0.2, breakMinutes: 0 });
  assert.equal(low.focusMinutes, 1);
  assert.equal(low.breakMinutes, 1);
});

test('mergeConfig 只接受数字与布尔，非法值保持原值', () => {
  const base = normalizeConfig({ focusMinutes: 45, breakMinutes: 10 });
  const merged = mergeConfig(base, {
    focusMinutes: '30',
    breakMinutes: 8,
    muteDuringFocus: true,
    notifyOnComplete: 'false',
  });
  assert.equal(merged.focusMinutes, 45, '字符串数字不生效');
  assert.equal(merged.breakMinutes, 8);
  assert.equal(merged.muteDuringFocus, true);
  assert.equal(merged.notifyOnComplete, true);
  assert.equal(configEqual(merged, { ...base, breakMinutes: 8, muteDuringFocus: true }), true);
});

test('start：进入 focusing，endAt 与剩余时长严格一致', () => {
  const timer = newTimer();
  const snapshot = timer.start({ now: T0 });
  assert.equal(snapshot.phase, PHASES.FOCUSING);
  assert.equal(snapshot.startedAt, T0);
  assert.equal(snapshot.endAt, T0 + FOCUS_25);
  assert.equal(snapshot.durationMs, FOCUS_25);
  assert.equal(snapshot.breakMs, 5 * MINUTE_MS);
  assert.equal(snapshot.remainingMs, FOCUS_25);
  assert.equal(snapshot.active, true);
  assert.equal(snapshot.running, true);
  assert.equal(snapshot.completedCount, 0);
  assert.equal(timer.isRunning(), true);
});

test('tick：绝对时间推进，剩余时间单调递减且不为负', () => {
  const timer = newTimer();
  timer.start({ now: T0 });
  assert.equal(timer.getSnapshot(T0 + 60_000).remainingMs, FOCUS_25 - 60_000);
  assert.equal(timer.getSnapshot(T0 + 10 * MINUTE_MS).remainingMs, 15 * MINUTE_MS);
  const result = timer.tick(T0 + 12 * MINUTE_MS);
  assert.equal(result.events.length, 0);
  assert.equal(result.snapshot.remainingMs, 13 * MINUTE_MS);
  assert.equal(timer.getSnapshot(T0 + FOCUS_25 + 99_000).remainingMs, 0);
});

test('pause：冻结剩余时间，期间时间流逝不扣时', () => {
  const timer = newTimer();
  timer.start({ now: T0 });
  const paused = timer.pause(T0 + 4 * MINUTE_MS);
  assert.equal(paused.phase, PHASES.PAUSED);
  assert.equal(paused.endAt, 0);
  assert.equal(paused.remainingMs, 21 * MINUTE_MS);
  assert.equal(timer.isRunning(), false);
  assert.equal(timer.getSnapshot(T0 + 60 * MINUTE_MS).remainingMs, 21 * MINUTE_MS);
  const result = timer.tick(T0 + 90 * MINUTE_MS);
  assert.equal(result.events.length, 0);
  assert.equal(result.snapshot.remainingMs, 21 * MINUTE_MS);
});

test('resume：从暂停处继续，endAt 按剩余时间重算', () => {
  const timer = newTimer();
  timer.start({ now: T0 });
  timer.pause(T0 + 10 * MINUTE_MS);
  const resumed = timer.resume(T0 + 30 * MINUTE_MS);
  assert.equal(resumed.phase, PHASES.FOCUSING);
  assert.equal(resumed.startedAt, T0 + 30 * MINUTE_MS);
  assert.equal(resumed.endAt, T0 + 30 * MINUTE_MS + 15 * MINUTE_MS);
  assert.equal(resumed.remainingMs, 15 * MINUTE_MS);
  assert.equal(timer.getSnapshot(T0 + 35 * MINUTE_MS).remainingMs, 10 * MINUTE_MS);
});

test('stop：回到 idle 并清空剩余时间，保留历史完成数', () => {
  const timer = newTimer();
  timer.start({ now: T0 });
  timer.tick(T0 + FOCUS_25); // 完成一轮 -> breaking
  timer.stop(T0 + FOCUS_25 + 1000);
  const snapshot = timer.getSnapshot(T0 + FOCUS_25 + 2000);
  assert.equal(snapshot.phase, PHASES.IDLE);
  assert.equal(snapshot.remainingMs, 0);
  assert.equal(snapshot.endAt, 0);
  assert.equal(snapshot.completedCount, 1);
  assert.equal(timer.isRunning(), false);
});

test('剩余 5 分钟提示：25 分钟场次在最后 5 分钟只触发一次', () => {
  const timer = newTimer();
  timer.start({ now: T0 });
  const justBefore = timer.tick(T0 + 20 * MINUTE_MS - 1);
  assert.equal(justBefore.events.length, 0, '剩余 5 分零 1 毫秒不触发');
  const first = timer.tick(T0 + 20 * MINUTE_MS);
  assert.deepEqual(first.events.map((event) => event.type), ['last5']);
  assert.equal(first.snapshot.last5Done, true);
  const later = timer.tick(T0 + 22 * MINUTE_MS);
  assert.equal(later.events.length, 0, '同一场次不重复触发');
  const more = timer.tick(T0 + 24 * MINUTE_MS);
  assert.equal(more.events.length, 0);
});

test('短秒数测试模式：最后提示阈值收缩为时长一半，长时段仍为 5 分钟', () => {
  assert.equal(last5ThresholdMs(FOCUS_25), LAST5_MS);
  assert.equal(last5ThresholdMs(15 * MINUTE_MS), LAST5_MS);
  assert.equal(last5ThresholdMs(5000), 2500);
  assert.equal(last5ThresholdMs(0), LAST5_MS);

  const timer = newTimer();
  timer.start({ durationMs: 5000, now: T0 });
  assert.equal(timer.tick(T0 + 2000).events.length, 0);
  const hint = timer.tick(T0 + 2500);
  assert.deepEqual(hint.events.map((event) => event.type), ['last5']);
  assert.equal(timer.tick(T0 + 3000).events.length, 0);
});

test('到期转休息：completedCount +1，进入 breaking 并使用默认休息时长', () => {
  const timer = newTimer({ breakMinutes: 5 });
  timer.start({ now: T0 });
  const result = timer.tick(T0 + FOCUS_25 + 1000); // 模拟定时器晚到 1s
  assert.deepEqual(
    result.events.map((event) => event.type),
    ['focus-complete', 'break-start']
  );
  assert.equal(result.snapshot.phase, PHASES.BREAKING);
  assert.equal(result.snapshot.completedCount, 1);
  assert.equal(result.snapshot.breakMs, 5 * MINUTE_MS);
  assert.equal(result.snapshot.remainingMs, 5 * MINUTE_MS);
  assert.equal(result.snapshot.endAt, T0 + FOCUS_25 + 1000 + 5 * MINUTE_MS);
  assert.equal(result.snapshot.remainingMs >= 0, true);
});

test('休息到期 -> completed，剩余时间归零且不产生负数', () => {
  const timer = newTimer();
  timer.start({ now: T0 });
  timer.tick(T0 + FOCUS_25);
  const done = timer.tick(T0 + FOCUS_25 + 5 * MINUTE_MS + 3000);
  assert.deepEqual(done.events.map((event) => event.type), ['break-complete']);
  assert.equal(done.snapshot.phase, PHASES.COMPLETED);
  assert.equal(done.snapshot.remainingMs, 0);
  assert.equal(done.snapshot.active, false);
  assert.equal(done.snapshot.running, false);
  assert.equal(timer.isRunning(), false);
});

test('短时长场次到期只结算一次，随后进入休息', () => {
  const timer = createFocusTimer({ config: { ...DEFAULT_CONFIG, breakMinutes: 1 } });
  timer.start({ durationMs: 2000, now: T0 });
  // 通过 setConfig 在开跑前把休息压到 0 不可行（下限 1 分钟），这里直接验证
  // 到期的 focus-complete 流程仍然只结算一次；breaking -> completed 由上一测试覆盖。
  const result = timer.tick(T0 + 2000);
  assert.equal(result.events[0].type, 'focus-complete');
  assert.equal(result.snapshot.completedCount, 1);
});

test('断电恢复（未到期）：保留 endAt 无缝续跑，剩余时间按当前时间计算', () => {
  const oldTimer = newTimer();
  oldTimer.start({ now: T0 });
  const serialized = oldTimer.serialize(T0 + 2 * MINUTE_MS);
  const fresh = newTimer();
  const restored = fresh.restore(serialized, T0 + 5 * MINUTE_MS);
  assert.equal(restored.restored, true);
  assert.equal(restored.expired, false);
  assert.equal(restored.snapshot.phase, PHASES.FOCUSING);
  assert.equal(restored.snapshot.endAt, T0 + FOCUS_25);
  assert.equal(restored.snapshot.remainingMs, FOCUS_25 - 5 * MINUTE_MS);
  assert.equal(restored.snapshot.completedCount, 0);
});

test('断电恢复（专注已过期）：结算 completed，完成数 +1，无负数', () => {
  const oldTimer = newTimer();
  oldTimer.start({ now: T0 });
  const serialized = oldTimer.serialize(T0 + 60_000);
  const fresh = newTimer();
  const restored = fresh.restore(serialized, T0 + FOCUS_25 + 30 * MINUTE_MS);
  assert.equal(restored.expired, true);
  assert.equal(restored.expiredPhase, PHASES.FOCUSING);
  assert.equal(restored.recovered, PHASES.COMPLETED);
  assert.equal(restored.snapshot.phase, PHASES.COMPLETED);
  assert.equal(restored.snapshot.remainingMs, 0);
  assert.equal(restored.snapshot.completedCount, 1);
  assert.equal(restored.events[0].type, 'expired');
});

test('断电恢复（休息已过期）：结算 completed 且不重复累加完成数', () => {
  const oldTimer = newTimer();
  oldTimer.start({ now: T0 });
  oldTimer.tick(T0 + FOCUS_25); // 进入 5 分钟休息
  const serialized = oldTimer.serialize(T0 + FOCUS_25 + 30_000);
  const fresh = newTimer();
  const restored = fresh.restore(serialized, T0 + FOCUS_25 + 10 * MINUTE_MS);
  assert.equal(restored.expired, true);
  assert.equal(restored.expiredPhase, PHASES.BREAKING);
  assert.equal(restored.snapshot.phase, PHASES.COMPLETED);
  assert.equal(restored.snapshot.completedCount, 1);
  assert.equal(restored.snapshot.remainingMs, 0);
});

test('断电恢复（暂停中）：保留剩余时间，等待用户继续', () => {
  const oldTimer = newTimer();
  oldTimer.start({ now: T0 });
  oldTimer.pause(T0 + 10 * MINUTE_MS);
  const serialized = oldTimer.serialize(T0 + 10 * MINUTE_MS);
  const fresh = newTimer();
  const restored = fresh.restore(serialized, T0 + 2 * 60 * MINUTE_MS);
  assert.equal(restored.snapshot.phase, PHASES.PAUSED);
  assert.equal(restored.snapshot.remainingMs, 15 * MINUTE_MS);
  assert.equal(restored.snapshot.endAt, 0);
  const resumed = fresh.resume(T0 + 2 * 60 * MINUTE_MS);
  assert.equal(resumed.remainingMs, 15 * MINUTE_MS);
  assert.equal(resumed.phase, PHASES.FOCUSING);
});

test('idle / completed 态 tick 零事件，也不会凭空造出计时', () => {
  const timer = newTimer();
  for (const now of [T0, T0 + 60_000, T0 + 3600_000]) {
    const result = timer.tick(now);
    assert.equal(result.events.length, 0);
    assert.equal(result.snapshot.phase, PHASES.IDLE);
    assert.equal(result.snapshot.remainingMs, 0);
  }
  timer.start({ now: T0 });
  timer.tick(T0 + FOCUS_25);
  timer.tick(T0 + FOCUS_25 + 5 * MINUTE_MS);
  const completed = timer.tick(T0 + FOCUS_25 + 60 * MINUTE_MS);
  assert.equal(completed.events.length, 0);
  assert.equal(completed.snapshot.phase, PHASES.COMPLETED);
});

test('配置变更：进行中的专注不改 endAt，只让下一次休息生效', () => {
  const timer = newTimer();
  const started = timer.start({ now: T0 });
  const config = timer.setConfig({ focusMinutes: 45, breakMinutes: 10, muteDuringFocus: true });
  assert.equal(config.focusMinutes, 45);
  assert.equal(config.breakMinutes, 10);
  const snapshot = timer.getSnapshot(T0);
  assert.equal(snapshot.durationMs, started.durationMs);
  assert.equal(snapshot.endAt, started.endAt);
  assert.equal(snapshot.breakMs, 10 * MINUTE_MS);
  assert.equal(snapshot.config.focusMinutes, 45);

  timer.stop(T0 + 1000);
  const idle = timer.getSnapshot(T0 + 1000);
  assert.equal(idle.durationMs, 45 * MINUTE_MS);
  assert.equal(idle.breakMs, 10 * MINUTE_MS);
});

test('时长钳制：start 999 分钟收敛到 180 分钟，startBreak 收敛到 60 分钟', () => {
  const timer = newTimer();
  const started = timer.start({ minutes: 999, now: T0 });
  assert.equal(started.durationMs, 180 * MINUTE_MS);
  const resting = timer.startBreak({ minutes: 999, now: T0 });
  assert.equal(resting.breakMs, 60 * MINUTE_MS);
  assert.equal(resting.phase, PHASES.BREAKING);
});

test('startBreak 可直接启动 5 分钟休息（rest_hint 场景）', () => {
  const timer = newTimer();
  const resting = timer.startBreak({ minutes: 5, now: T0 });
  assert.equal(resting.phase, PHASES.BREAKING);
  assert.equal(resting.breakMs, 5 * MINUTE_MS);
  assert.equal(resting.remainingMs, 5 * MINUTE_MS);
  const done = timer.tick(T0 + 5 * MINUTE_MS);
  assert.deepEqual(done.events.map((event) => event.type), ['break-complete']);
  assert.equal(done.snapshot.phase, PHASES.COMPLETED);
});

test('脏数据收敛：负数 / 字符串 / 非法阶段都退化为安全状态', () => {
  const dirty = normalizeState({
    phase: 'hacking',
    startedAt: -100,
    endAt: 'soon',
    remainingMs: -50,
    durationMs: -1,
    breakMs: -9,
    completedCount: -3,
    config: { focusMinutes: -4, breakMinutes: 999 },
  });
  assert.equal(dirty.phase, PHASES.IDLE);
  assert.equal(dirty.startedAt, 0);
  assert.equal(dirty.endAt, 0);
  assert.equal(dirty.remainingMs, 0);
  assert.equal(dirty.completedCount, 0);
  assert.equal(dirty.config.focusMinutes, 1);
  assert.equal(dirty.config.breakMinutes, 60);
});

test('serialize 记录 phase / startedAt / endAt / remainingMs / durationMs / breakMs / completedCount / config', () => {
  const timer = newTimer();
  timer.start({ now: T0 });
  const serialized = timer.serialize(T0 + 60_000);
  for (const key of [
    'phase',
    'startedAt',
    'endAt',
    'remainingMs',
    'durationMs',
    'breakMs',
    'completedCount',
    'config',
  ]) {
    assert.equal(Object.prototype.hasOwnProperty.call(serialized, key), true, `缺少 ${key}`);
  }
  assert.equal(serialized.phase, PHASES.FOCUSING);
  assert.equal(serialized.remainingMs, 24 * MINUTE_MS);
  assert.equal(typeof serialized.savedAt, 'number');
});

test('FocusStore：原子写入 focus-state.json（无 .tmp 残留）并可回读', () => {
  const dir = tempDir();
  try {
    const store = new FocusStore(dir);
    assert.equal(store.file, path.join(dir, 'focus-state.json'));
    const timer = newTimer({ focusMinutes: 45, breakMinutes: 10, muteDuringFocus: true });
    timer.start({ now: T0 });
    store.save(timer);
    assert.equal(fs.existsSync(store.file), true);
    assert.equal(fs.existsSync(store.file + '.tmp'), false, 'rename 后不应留下临时文件');
    const raw = JSON.parse(fs.readFileSync(store.file, 'utf8'));
    assert.equal(raw.phase, PHASES.FOCUSING);
    assert.equal(raw.config.focusMinutes, 45);
    assert.equal(raw.config.muteDuringFocus, true);
    const loaded = store.read();
    assert.equal(loaded.endAt, T0 + 45 * MINUTE_MS);

    const fresh = newTimer();
    const restored = fresh.restore(loaded, T0 + 5 * MINUTE_MS);
    assert.equal(restored.snapshot.phase, PHASES.FOCUSING);
    assert.equal(restored.snapshot.remainingMs, 40 * MINUTE_MS);
  } finally {
    removeDir(dir);
  }
});

test('FocusStore：文件损坏时读取返回 null，不抛出', () => {
  const dir = tempDir();
  try {
    const store = new FocusStore(dir);
    fs.writeFileSync(store.file, '{ not json', 'utf8');
    assert.equal(store.read(), null);
    fs.rmSync(store.file);
    assert.equal(store.read(), null);
    assert.equal(store.exists(), false);
  } finally {
    removeDir(dir);
  }
});

test('FocusStore：带 UTF-8 BOM 的文件仍能正常读取', () => {
  const dir = tempDir();
  try {
    const store = new FocusStore(dir);
    const timer = newTimer();
    timer.start({ now: T0 });
    const payload = '\uFEFF' + JSON.stringify(timer.serialize(T0));
    fs.writeFileSync(store.file, payload, 'utf8');
    const loaded = store.read();
    assert.equal(loaded && loaded.phase, PHASES.FOCUSING);
    assert.equal(loaded.endAt, T0 + FOCUS_25);
  } finally {
    removeDir(dir);
  }
});

test('focusStatePath 同时接受目录与完整文件名', () => {
  assert.equal(focusStatePath('C:\\Users\\lumi\\AppData'), path.join('C:\\Users\\lumi\\AppData', 'focus-state.json'));
  assert.equal(focusStatePath('C:\\Users\\lumi\\focus-state.json'), 'C:\\Users\\lumi\\focus-state.json');
});