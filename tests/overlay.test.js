'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  OVERLAY,
  FONT_SCALE,
  VOLUME,
  ARC,
  cleanText,
  normalizeLyricsUpdate,
  stepFontScale,
  overlaySize,
  defaultOverlayBounds,
  clampOverlayBounds,
  pickDisplay,
  resolveWheelStep,
  stepVolume,
  arcGeometry,
  arcDash,
} = require('../lib/overlay.js');

const PRIMARY = { x: 0, y: 0, width: 1920, height: 1040 };
const DISPLAYS = [
  { id: 1, isPrimary: true, workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
  { id: 2, workArea: { x: 1920, y: 0, width: 1280, height: 1000 } },
];

// ---------------------------------------------------------------- 歌词推送

test('overlay: cleanText 去控制字符、压空白、超长省略', () => {
  assert.equal(cleanText('  a\u0000b\n c '), 'a b c');
  assert.equal(cleanText(null), '');
  assert.equal(cleanText(undefined), '');
  assert.equal(cleanText('x'.repeat(30), 10).length, 10);
  assert.ok(cleanText('x'.repeat(30), 10).endsWith('…'));
});

test('overlay: normalizeLyricsUpdate 收敛字段并截断超长歌词', () => {
  const payload = {
    line: '雨滴敲在玻璃窗的节拍里'.repeat(6),
    nextLine: '下一站灯火还在远处轻轻晃动'.repeat(4),
    playing: 1,
    title: 'T'.repeat(60),
    artist: 'A'.repeat(60),
    index: 12,
  };
  const out = normalizeLyricsUpdate(payload);
  assert.equal(out.playing, true);
  assert.equal(out.line.length, 64);
  assert.equal(out.nextLine.length, 48);
  assert.equal(out.title.length, 40);
  assert.equal(out.artist.length, 32);
  assert.equal(out.index, 12);
  assert.equal(out.empty, false);
  assert.equal(out.changed, true);
});

test('overlay: normalizeLyricsUpdate 用 previous 判断是否需要再推 IPC', () => {
  const first = normalizeLyricsUpdate({ line: '第一句', nextLine: '第二句', playing: true, index: 0 });
  assert.equal(first.changed, true);

  const same = normalizeLyricsUpdate({ line: '第一句', nextLine: '第二句', playing: true, index: 0 }, first);
  assert.equal(same.changed, false, '完全一样时不重复广播');

  const nextLineChanged = normalizeLyricsUpdate(
    { line: '第一句', nextLine: '新的下一句', playing: true, index: 0 },
    first
  );
  assert.equal(nextLineChanged.changed, true);

  const playStateChanged = normalizeLyricsUpdate(
    { line: '第一句', nextLine: '第二句', playing: false, index: 0 },
    first
  );
  assert.equal(playStateChanged.changed, true);

  const indexChanged = normalizeLyricsUpdate({ line: '第一句', nextLine: '第二句', playing: true, index: 3 }, first);
  assert.equal(indexChanged.changed, true);
});

test('overlay: 空歌词标记 empty，索引非法回落 -1', () => {
  const out = normalizeLyricsUpdate({ line: '', index: 'abc', playing: false, title: '歌名', artist: '歌手' });
  assert.equal(out.empty, true);
  assert.equal(out.index, -1);
  assert.equal(out.title, '歌名');
  assert.equal(out.artist, '歌手');
  assert.doesNotThrow(() => normalizeLyricsUpdate(null));
  assert.equal(normalizeLyricsUpdate(null).empty, true);
});

// ---------------------------------------------------------------- 字号与尺寸

test('overlay: 字号缩放步进钳制在区间内', () => {
  assert.equal(stepFontScale(1, 0.1), 1.1);
  assert.equal(stepFontScale(1, -0.1), 0.9);
  assert.equal(stepFontScale(FONT_SCALE.min, -0.5), FONT_SCALE.min);
  assert.equal(stepFontScale(FONT_SCALE.max, 0.5), FONT_SCALE.max);
  assert.equal(stepFontScale('bad', 0.1), 1.1);
  assert.equal(stepFontScale(1.05, 0.1), 1.15, '两位小数保持稳定，避免 0.1 浮点漂移');
});

test('overlay: 尺寸随字号增长但有上限', () => {
  assert.deepEqual(overlaySize(1), { width: OVERLAY.width, height: OVERLAY.height });
  const big = overlaySize(FONT_SCALE.max);
  assert.ok(big.width > OVERLAY.width);
  assert.ok(big.width <= Math.round(OVERLAY.width * 1.25));
  assert.ok(big.height <= Math.round(OVERLAY.height * 1.35));
  assert.deepEqual(overlaySize('nope'), { width: OVERLAY.width, height: OVERLAY.height });
});

// ---------------------------------------------------------------- 位置钳制

test('overlay: 默认位置是工作区底部居中', () => {
  const bounds = defaultOverlayBounds(PRIMARY, overlaySize(1));
  assert.equal(bounds.width, OVERLAY.width);
  assert.equal(bounds.x, Math.round((1920 - OVERLAY.width) / 2));
  assert.equal(bounds.y, 1040 - OVERLAY.height - OVERLAY.marginBottom);
});

test('overlay: 没有保存位置时回到底部居中', () => {
  const result = clampOverlayBounds(null, { displays: DISPLAYS, primary: DISPLAYS[0] });
  assert.equal(result.reason, 'default');
  assert.equal(result.clamped, false);
  assert.equal(result.y, 1040 - OVERLAY.height - OVERLAY.marginBottom);
});

test('overlay: 合法保存位置原样保留', () => {
  const size = overlaySize(1);
  const saved = { x: 400, y: 700 };
  const result = clampOverlayBounds(saved, { displays: DISPLAYS, primary: DISPLAYS[0], size });
  assert.equal(result.x, 400);
  assert.equal(result.y, 700);
  assert.equal(result.clamped, false);
  assert.equal(result.reason, 'saved');
});

test('overlay: 越界位置被推回工作区', () => {
  const size = overlaySize(1);
  const pushRight = clampOverlayBounds({ x: 1500, y: 700 }, { displays: DISPLAYS, primary: DISPLAYS[0], size });
  assert.equal(pushRight.x, 1920 - size.width);
  assert.equal(pushRight.clamped, true);
  assert.equal(pushRight.reason, 'edge');

  const fullyOff = clampOverlayBounds({ x: 5000, y: 700 }, { displays: DISPLAYS, primary: DISPLAYS[0], size });
  assert.equal(fullyOff.reason, 'off-screen', '完全离屏直接用默认位置');
  assert.equal(fullyOff.x, Math.round((1920 - size.width) / 2));

  const pushTop = clampOverlayBounds({ x: 100, y: -50 }, { displays: DISPLAYS, primary: DISPLAYS[0], size });
  assert.equal(pushTop.y, 0);
  assert.equal(pushTop.clamped, true);
});

test('overlay: 副屏位置保留在副屏，拔掉副屏后回主屏底部', () => {
  const size = overlaySize(1);
  const onSecond = clampOverlayBounds({ x: 2200, y: 500 }, { displays: DISPLAYS, primary: DISPLAYS[0], size });
  assert.equal(onSecond.x, 2200);
  assert.equal(onSecond.y, 500);
  assert.equal(onSecond.clamped, false);

  const orphan = clampOverlayBounds({ x: 2200, y: 500 }, { displays: [DISPLAYS[0]], primary: DISPLAYS[0], size });
  assert.equal(orphan.reason, 'off-screen');
  assert.equal(orphan.y, 1040 - OVERLAY.height - OVERLAY.marginBottom);
});

test('overlay: 负坐标副屏同样安全', () => {
  const displays = [{ workArea: { x: -1920, y: 0, width: 1920, height: 1040 } }];
  const size = overlaySize(1);
  const result = clampOverlayBounds({ x: -1800, y: 600 }, { displays, primary: displays[0], size });
  assert.equal(result.x, -1800);
  assert.equal(result.clamped, false);
});

test('overlay: 没有显示器数据时也不抛错', () => {
  assert.doesNotThrow(() => clampOverlayBounds({ x: 10, y: 10 }, {}));
  assert.doesNotThrow(() => clampOverlayBounds({ x: 10, y: 10 }, { displays: [null, 1, {}] }));
  assert.equal(pickDisplay([], { x: 0, y: 0, width: 10, height: 10 }), null);
});

// ---------------------------------------------------------------- 滚轮防抖

test('overlay: 滚轮防抖只放行间隔足够的事件', () => {
  const first = resolveWheelStep({ deltaY: -120, now: 1000, lastAt: 0 });
  assert.equal(first.applied, true);
  assert.equal(first.direction, 1, '上滚增益');
  assert.equal(first.step, VOLUME.step);

  const tooFast = resolveWheelStep({ deltaY: -120, now: 1010, lastAt: 1000 });
  assert.equal(tooFast.applied, false);
  assert.equal(tooFast.direction, 0);

  const later = resolveWheelStep({ deltaY: 120, now: 1100, lastAt: 1000 });
  assert.equal(later.applied, true);
  assert.equal(later.direction, -1, '下滚减益');
  assert.equal(later.step, -VOLUME.step);
});

test('overlay: 滚轮 0 与非法 deltaY 直接忽略', () => {
  for (const deltaY of [0, null, undefined, 'x', NaN]) {
    assert.equal(resolveWheelStep({ deltaY, now: 1000 }).applied, false);
  }
  assert.doesNotThrow(() => resolveWheelStep());
});

// ---------------------------------------------------------------- 音量步进

test('overlay: 音量步进 ±5% 并钳制 0~100%', () => {
  assert.deepEqual(stepVolume({ volume: 0.5, muted: false }, 0.05), {
    volume: 0.55,
    percent: 55,
    muted: false,
    changed: true,
    direction: 1,
  });
  assert.equal(stepVolume({ volume: 0.5 }, -0.05).volume, 0.45);
  assert.equal(stepVolume({ volume: 1 }, 0.05).volume, 1);
  assert.equal(stepVolume({ volume: 1 }, 0.05).changed, false);
  assert.equal(stepVolume({ volume: 0 }, -0.05).volume, 0);
  assert.equal(stepVolume({ volume: 0.03 }, -0.05).volume, 0);
});

test('overlay: 音量步进在静音时的语义', () => {
  const up = stepVolume({ volume: 0.4, muted: true }, 0.05);
  assert.equal(up.muted, false, '上滚顺带解除静音');
  assert.equal(up.volume, 0.45);

  const down = stepVolume({ volume: 0.4, muted: true }, -0.05);
  assert.equal(down.muted, true, '下滚不会解锁静音');
  assert.equal(down.volume, 0.35);
});

test('overlay: 音量步进对脏输入安全', () => {
  assert.equal(stepVolume(null, 0.05).volume, 0.9);
  assert.equal(stepVolume({ volume: 'x' }, 0.05).volume, 0.9);
  assert.equal(stepVolume({ volume: 0.5 }, 'x').changed, false);
  assert.equal(stepVolume({ volume: 0.5 }, 'x').direction, 0);
});

// ---------------------------------------------------------------- 弧形音量条

test('overlay: 弧长几何按 270° 计算', () => {
  const geometry = arcGeometry();
  assert.equal(geometry.radius, ARC.radius);
  assert.equal(geometry.sweepDeg, ARC.sweepDeg);
  assert.ok(Math.abs(geometry.circumference - 2 * Math.PI * ARC.radius) < 1e-9);
  assert.ok(Math.abs(geometry.arcLength - geometry.circumference * 0.75) < 1e-9);
  assert.ok(Math.abs(geometry.gapLength - geometry.circumference * 0.25) < 1e-9);
  assert.equal(geometry.trackDasharray.split(' ').length, 2);
});

test('overlay: 弧形音量条的 dashoffset 随百分比单调递减', () => {
  const zero = arcDash({ percent: 0 });
  const half = arcDash({ percent: 50 });
  const full = arcDash({ percent: 100 });
  const geometry = arcGeometry();

  assert.equal(zero.visible, false);
  assert.ok(Math.abs(Number(zero.dashoffset) - geometry.arcLength) < 0.01);
  assert.ok(Math.abs(Number(half.dashoffset) - geometry.arcLength / 2) < 0.02);
  assert.equal(Number(full.dashoffset), 0);
  assert.equal(half.percent, 50);
  assert.equal(full.visible, true);
});

test('overlay: 弧形音量条对越界百分比与坏参数安全', () => {
  assert.equal(arcDash({ percent: 999 }).percent, 100);
  assert.equal(arcDash({ percent: -20 }).percent, 0);
  assert.equal(arcDash({ percent: 'x' }).percent, 0);
  assert.equal(arcGeometry({ radius: 0 }).radius > 0, true);
  assert.equal(arcGeometry({ sweepDeg: 9999 }).sweepDeg, 360);
  assert.doesNotThrow(() => arcDash(null));
  assert.doesNotThrow(() => arcGeometry(undefined));
});