'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  REASONS,
  REASON_LIST,
  REASON_LABELS,
  FULLSCREEN_DEFAULTS,
  normalizeReason,
  reasonLabel,
  mapPowerEvent,
  createPresenceGuard,
  toRect,
  rectArea,
  intersectRect,
  coverageRatio,
  classifyForegroundWindow,
  evaluateFullscreen,
} = require('../lib/presence-guard.js');

const DISPLAY_1920 = { x: 0, y: 0, width: 1920, height: 1080 };
const FULLSCREEN_WINDOW = { x: 0, y: 0, width: 1920, height: 1080, processName: 'game.exe', className: 'UnityWndClass' };

// ---------------------------------------------------------------- 常量

test('presence-guard: 四类抑制原因固定且有序', () => {
  assert.deepEqual(REASON_LIST, ['locked', 'suspended', 'fullscreen', 'manual']);
  assert.equal(REASONS.LOCKED, 'locked');
  assert.equal(REASONS.SUSPENDED, 'suspended');
  assert.equal(REASONS.FULLSCREEN, 'fullscreen');
  assert.equal(REASONS.MANUAL, 'manual');
  for (const reason of REASON_LIST) {
    assert.equal(typeof REASON_LABELS[reason], 'string');
    assert.ok(REASON_LABELS[reason].length > 0);
  }
});

test('presence-guard: normalizeReason 只接受白名单，脏输入返回空串', () => {
  assert.equal(normalizeReason('LOCKED'), 'locked');
  assert.equal(normalizeReason('  Fullscreen '), 'fullscreen');
  assert.equal(normalizeReason('manual'), 'manual');
  for (const bad of ['', null, undefined, 0, 42, {}, [], 'sleep', 'locked;rm -rf']) {
    assert.equal(normalizeReason(bad), '');
  }
  assert.equal(reasonLabel('locked'), '锁屏');
  assert.equal(reasonLabel('nope'), '');
});

test('presence-guard: mapPowerEvent 覆盖锁屏/休眠四件套，未知事件降级', () => {
  assert.deepEqual(mapPowerEvent('lock-screen'), { type: 'lock-screen', action: 'suppress', reason: 'locked', mood: 'sleep' });
  assert.deepEqual(mapPowerEvent('suspend'), { type: 'suspend', action: 'suppress', reason: 'suspended', mood: 'sleep' });
  assert.deepEqual(mapPowerEvent('unlock-screen'), { type: 'unlock-screen', action: 'release', reason: 'locked', mood: 'wake' });
  assert.deepEqual(mapPowerEvent('resume'), { type: 'resume', action: 'release', reason: 'suspended', mood: 'wake' });
  assert.equal(mapPowerEvent('shutdown').action, 'suppress');
  for (const bad of ['', 'on-ac', null, undefined, 123]) {
    assert.equal(mapPowerEvent(bad).action, 'none');
  }
});

// ---------------------------------------------------------------- 状态机

test('presence-guard: 首次抑制隐藏，清空后恢复抑制前的可见性', () => {
  const guard = createPresenceGuard();
  assert.equal(guard.isSuppressed(), false);
  assert.equal(guard.snapshot().wasVisible, null);

  const hidden = guard.suppress(REASONS.LOCKED, { visible: true });
  assert.equal(hidden.changed, true);
  assert.equal(hidden.shouldHide, true);
  assert.equal(hidden.wasVisible, true);
  assert.equal(guard.isSuppressed(), true);

  const shown = guard.release(REASONS.LOCKED);
  assert.equal(shown.changed, true);
  assert.equal(shown.shouldShow, true);
  assert.equal(shown.suppressed, false);
  assert.equal(guard.snapshot().wasVisible, null, '清空后快照归零，避免下一轮误用旧值');
});

test('presence-guard: 抑制前用户已手动隐藏时，恢复不弹窗', () => {
  const guard = createPresenceGuard();
  guard.suppress(REASONS.LOCKED, { visible: false });
  const released = guard.release(REASONS.LOCKED);
  assert.equal(released.shouldShow, false);
});

test('presence-guard: 多重原因共存时任何单一解除都不显示', () => {
  const guard = createPresenceGuard();
  guard.suppress(REASONS.LOCKED, { visible: true });
  const second = guard.suppress(REASONS.FULLSCREEN, { visible: false });
  assert.equal(second.shouldHide, false, '已经处于抑制中，不重复隐藏');
  assert.deepEqual(second.reasons, ['locked', 'fullscreen']);

  const unlock = guard.release(REASONS.LOCKED);
  assert.equal(unlock.suppressed, true);
  assert.equal(unlock.shouldShow, false);

  const leaveFullscreen = guard.release(REASONS.FULLSCREEN);
  assert.equal(leaveFullscreen.suppressed, false);
  assert.equal(leaveFullscreen.shouldShow, true, '抑制前的可见性来自第一次抑制，而不是第二次');
});

test('presence-guard: 重复抑制同一原因幂等且不重复入栈', () => {
  const guard = createPresenceGuard();
  guard.suppress(REASONS.MANUAL, { visible: true });
  const again = guard.suppress(REASONS.MANUAL, { visible: false });
  assert.equal(again.changed, false);
  assert.equal(again.shouldHide, false);
  assert.deepEqual(guard.reasonList(), ['manual']);
  const released = guard.release(REASONS.MANUAL);
  assert.equal(released.shouldShow, true, 'wasVisible 应保留第一次抑制前的快照');
});

test('presence-guard: 解除未存在的原因为无害 no-op', () => {
  const guard = createPresenceGuard();
  const result = guard.release(REASONS.FULLSCREEN);
  assert.equal(result.changed, false);
  assert.equal(result.shouldShow, false);
  assert.equal(result.suppressed, false);
  assert.deepEqual(result.reasons, []);
});

test('presence-guard: 非法原因被拒绝且不污染状态', () => {
  const guard = createPresenceGuard();
  const result = guard.suppress('gaming', { visible: true });
  assert.equal(result.changed, false);
  assert.equal(result.rejected, 'unknown-reason');
  assert.equal(guard.isSuppressed(), false);
  const release = guard.release('gaming');
  assert.equal(release.rejected, 'unknown-reason');
  assert.deepEqual(guard.reasonList(), []);
});

test('presence-guard: 主原因按固定顺序返回，便于托盘文案稳定', () => {
  const guard = createPresenceGuard();
  guard.suppress(REASONS.MANUAL, { visible: true });
  guard.suppress(REASONS.FULLSCREEN, { visible: true });
  guard.suppress(REASONS.LOCKED, { visible: true });
  assert.deepEqual(guard.reasonList(), ['locked', 'fullscreen', 'manual']);
  assert.equal(guard.primaryReason(), 'locked');
  assert.equal(guard.snapshot().primaryLabel, '锁屏');
});

test('presence-guard: forceRestore 只清环境级与用户级，坚持不看锁屏', () => {
  const guard = createPresenceGuard();
  guard.suppress(REASONS.LOCKED, { visible: true });
  guard.suppress(REASONS.FULLSCREEN, { visible: true });

  const first = guard.forceRestore();
  assert.deepEqual(first.cleared, ['fullscreen']);
  assert.equal(first.shouldShow, false);
  assert.equal(first.suppressed, true);

  guard.release(REASONS.LOCKED);
  guard.suppress(REASONS.FULLSCREEN, { visible: false });
  const second = guard.forceRestore();
  assert.equal(second.shouldShow, true, '误判全屏被兜底恢复时无条件显示');
  assert.equal(second.suppressed, false);
});

test('presence-guard: 全屏开关关闭时立刻解除 fullscreen 抑制', () => {
  const guard = createPresenceGuard();
  guard.suppress(REASONS.FULLSCREEN, { visible: true });
  const off = guard.setFullscreenSuppression(false);
  assert.equal(off.changed, true);
  assert.equal(off.shouldShow, true);
  const on = guard.setFullscreenSuppression(true);
  assert.equal(on.changed, false);
  assert.equal(guard.isSuppressed(), false);
});

test('presence-guard: releaseAll 清空全部并回报清掉的原因', () => {
  const guard = createPresenceGuard();
  guard.suppress(REASONS.LOCKED, { visible: true });
  guard.suppress(REASONS.SUSPENDED, { visible: true });
  const result = guard.releaseAll();
  assert.deepEqual(result.cleared, ['locked', 'suspended']);
  assert.equal(result.shouldShow, true);
  assert.equal(guard.isSuppressed(), false);
  assert.equal(guard.releaseAll().changed, false);
});

test('presence-guard: snapshot 历史有界且注入时钟可控', () => {
  let t = 1000;
  const guard = createPresenceGuard({ now: () => t, historyLimit: 3 });
  for (const reason of ['locked', 'suspended', 'fullscreen', 'manual']) {
    t += 10;
    guard.suppress(reason, { visible: true });
  }
  const snap = guard.snapshot();
  assert.equal(snap.history.length, 3);
  assert.deepEqual(snap.history.map((entry) => entry.reason), ['suspended', 'fullscreen', 'manual']);
  assert.equal(snap.lastChangeAt, 1040);

  guard.reset();
  assert.equal(guard.isSuppressed(), false);
  assert.deepEqual(guard.snapshot().history, []);
});

// ---------------------------------------------------------------- 矩形工具

test('presence-guard: 矩形工具容忍脏输入', () => {
  assert.deepEqual(toRect({ x: 0, y: 0, width: 10, height: 20 }), {
    x: 0, y: 0, width: 10, height: 20, right: 10, bottom: 20,
  });
  for (const bad of [null, undefined, {}, { x: 0, y: 0, width: 0, height: 10 }, { x: 'a', y: 0, width: 1, height: 1 }]) {
    assert.equal(toRect(bad), null);
  }
  assert.equal(rectArea({ x: 0, y: 0, width: 4, height: 5 }), 20);
  assert.equal(rectArea({ width: 4, height: 5 }), 0, '缺坐标的矩形不参与面积计算');
  assert.equal(rectArea(null), 0);
  assert.equal(intersectRect({ x: 0, y: 0, width: 10, height: 10 }, { x: 20, y: 20, width: 5, height: 5 }), null);
  assert.equal(coverageRatio({ x: 0, y: 0, width: 1920, height: 1080 }, DISPLAY_1920), 1);
  assert.equal(coverageRatio({ x: 0, y: 0, width: 960, height: 1080 }, DISPLAY_1920), 0.5);
  assert.equal(coverageRatio(null, DISPLAY_1920), 0);
  assert.equal(coverageRatio({ x: 0, y: 0, width: 10, height: 10 }, null), 0);
});

// ---------------------------------------------------------------- 全屏判定

test('presence-guard: 精确铺满屏幕的前台窗口判定为全屏', () => {
  const result = classifyForegroundWindow({ window: FULLSCREEN_WINDOW, display: DISPLAY_1920 });
  assert.equal(result.fullscreen, true);
  assert.equal(result.skip, '');
  assert.ok(result.ratio >= 0.995);
});

test('presence-guard: 边界 1~2px 误差仍算全屏，超过容差不算', () => {
  const within = classifyForegroundWindow({
    window: { x: 1, y: 2, width: 1918, height: 1076 },
    display: DISPLAY_1920,
  });
  assert.equal(within.fullscreen, true);

  const beyond = classifyForegroundWindow({
    window: { x: 0, y: 0, width: 1824, height: 1080 },
    display: DISPLAY_1920,
  });
  assert.equal(beyond.fullscreen, false);
  assert.equal(beyond.skip, 'partial');
  assert.ok(beyond.ratio > 0.9 && beyond.ratio < 1);
});

test('presence-guard: 排除桌面、任务栏、自身窗口与过小窗口', () => {
  const cases = [
    [{ className: 'Progman', processName: 'explorer.exe', width: 1920, height: 1080 }, 'desktop'],
    [{ className: 'WorkerW', processName: 'explorer.exe', width: 1920, height: 1080 }, 'desktop'],
    [{ className: 'Shell_TrayWnd', processName: 'explorer.exe', width: 1920, height: 48 }, 'taskbar'],
    [{ className: 'Shell_SecondaryTrayWnd', processName: 'explorer.exe', width: 1080, height: 40 }, 'taskbar'],
    [{ className: 'Chrome_WidgetWin_1', processName: 'lumi music.exe', width: 1920, height: 1080 }, 'self'],
    [{ className: 'x', processName: 'notepad.exe', width: 200, height: 100 }, 'too-small'],
  ];
  for (const [partial, expected] of cases) {
    const result = classifyForegroundWindow({
      window: { x: 0, y: 0, ...partial },
      display: DISPLAY_1920,
      self: { processName: 'lumi music.exe', titles: ['Lumi'] },
    });
    assert.equal(result.fullscreen, false, `${partial.className} 不应触发全屏抑制`);
    assert.equal(result.skip, expected);
  }
});

test('presence-guard: 按窗口 id 排除自身窗口', () => {
  const result = classifyForegroundWindow({
    window: { id: 42, x: 0, y: 0, width: 1920, height: 1080 },
    display: DISPLAY_1920,
    self: { windowIds: [42, '43'] },
  });
  assert.equal(result.skip, 'self');
  assert.equal(result.fullscreen, false);
});

test('presence-guard: 窗口标题等于 Lumi 时不算全屏', () => {
  const result = classifyForegroundWindow({
    window: { title: 'Lumi', x: 0, y: 0, width: 1920, height: 1080 },
    display: DISPLAY_1920,
    self: { titles: ['Lumi'] },
  });
  assert.equal(result.skip, 'self');
});

test('presence-guard: 空白字段不误判（无 class/process 时只看几何）', () => {
  const result = classifyForegroundWindow({
    window: { x: 0, y: 0, width: 1920, height: 1080 },
    display: DISPLAY_1920,
  });
  assert.equal(result.fullscreen, true);
});

test('presence-guard: 多显示器只认覆盖该屏的那块', () => {
  const displays = [
    { x: 0, y: 0, width: 1920, height: 1080 },
    { x: 1920, y: 0, width: 2560, height: 1440 },
  ];
  const onSecond = evaluateFullscreen({
    foreground: { x: 1920, y: 0, width: 2560, height: 1440, processName: 'zoom.exe' },
    displays,
  });
  assert.equal(onSecond.suppress, true);
  assert.equal(onSecond.reason, 'fullscreen');
  assert.equal(onSecond.displayIndex, 1);

  const onFirstPartial = evaluateFullscreen({
    foreground: { x: 0, y: 0, width: 1920, height: 1000, processName: 'zoom.exe' },
    displays,
  });
  assert.equal(onFirstPartial.suppress, false);
  assert.equal(onFirstPartial.skip, 'partial');
});

test('presence-guard: 负坐标显示器（主屏右侧偏移）同样可用', () => {
  const displays = [{ x: -2560, y: -200, width: 2560, height: 1440 }];
  const result = evaluateFullscreen({
    foreground: { x: -2560, y: -200, width: 2560, height: 1440 },
    displays,
  });
  assert.equal(result.suppress, true);
  assert.equal(result.displayIndex, 0);
});

test('presence-guard: 没有前台窗口 / 没有显示器时静默降级', () => {
  assert.deepEqual(evaluateFullscreen({}), {
    suppress: false, reason: '', displayIndex: -1, ratio: 0, skip: 'no-window',
  });
  assert.equal(evaluateFullscreen({ foreground: FULLSCREEN_WINDOW, displays: [] }).suppress, false);
  assert.equal(
    evaluateFullscreen({ foreground: FULLSCREEN_WINDOW, displays: [null] }).suppress,
    false,
    '坏显示器数据不能让检测器抛错'
  );
});

test('presence-guard: 自定义阈值生效', () => {
  const result = classifyForegroundWindow({
    window: { x: 0, y: 0, width: 1600, height: 900 },
    display: DISPLAY_1920,
    coverage: 0.69,
  });
  assert.equal(result.fullscreen, true);
  assert.equal(FULLSCREEN_DEFAULTS.coverage, 0.995);
});

test('presence-guard: 检测器绝不抛错（fuzz）', () => {
  const weird = [undefined, null, 0, '', [], {}, { window: {} }, { display: {} }];
  for (const input of weird) {
    assert.doesNotThrow(() => classifyForegroundWindow(input));
    assert.doesNotThrow(() => evaluateFullscreen(input));
  }
  assert.doesNotThrow(() => createPresenceGuard(null).snapshot());
});