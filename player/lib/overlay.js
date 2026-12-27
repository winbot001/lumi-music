'use strict';

/**
 * LumiMusic · 桌面叠加层纯逻辑（Phase 7 / P7-1 + P7-2）
 *
 * 桌面歌词窗的定位钳制、歌词行推送归一化，以及桌宠滚轮调音量的步进/防抖与
 * 胸口弧形音量条的 stroke-dashoffset 几何，全部放在这里：主进程与渲染进程
 * 都只调用这些函数，几何与边界行为因此可以用 node --test 直接覆盖。
 */

// ---------------------------------------------------------------- 桌面歌词窗

const OVERLAY = Object.freeze({
  width: 760,
  height: 148,
  marginX: 24,
  marginBottom: 44,
  /** 只要标题栏/首行还有这么多像素在屏内，就认为保存的位置仍然可用。 */
  minVisible: 96,
});

const FONT_SCALE = Object.freeze({ min: 0.8, max: 1.8, step: 0.1, initial: 1 });

const LYRIC_LIMITS = Object.freeze({ line: 64, next: 48, title: 40, artist: 32 });

function clampNumber(value, min, max, fallback = min) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function cleanText(value, maxLength) {
  if (value === undefined || value === null) return '';
  const text = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? maxLength : 0;
  if (!limit || text.length <= limit) return text;
  return text.slice(0, Math.max(1, limit - 1)).trimEnd() + '…';
}

/**
 * 把播放器推来的歌词快照收敛成稳定结构。
 * @param {object} payload { line, nextLine, playing, title, artist, index }
 * @param {object} [previous] 上一帧归一化结果，用于判断是否值得再推一次 IPC
 * @returns {{ line, nextLine, playing, title, artist, index, changed, empty }}
 */
function normalizeLyricsUpdate(payload, previous) {
  const input = payload && typeof payload === 'object' ? payload : {};
  const line = cleanText(input.line, LYRIC_LIMITS.line);
  const nextLine = cleanText(input.nextLine, LYRIC_LIMITS.next);
  const title = cleanText(input.title, LYRIC_LIMITS.title);
  const artist = cleanText(input.artist, LYRIC_LIMITS.artist);
  const index = Number.isFinite(input.index) ? Math.round(input.index) : -1;
  const playing = !!input.playing;
  const empty = !line;
  const prev = previous && typeof previous === 'object' ? previous : null;
  const changed =
    !prev ||
    prev.line !== line ||
    prev.nextLine !== nextLine ||
    prev.playing !== playing ||
    prev.title !== title ||
    prev.artist !== artist ||
    prev.index !== index;
  return { line, nextLine, playing, title, artist, index, changed, empty };
}

/** 字号缩放步进：只允许 FONT_SCALE 区间内的两位小数。 */
function stepFontScale(current, delta) {
  const base = clampNumber(current, FONT_SCALE.min, FONT_SCALE.max, FONT_SCALE.initial);
  const raw = base + (Number(delta) || 0);
  const rounded = Math.round(raw * 100) / 100;
  return clampNumber(rounded, FONT_SCALE.min, FONT_SCALE.max, FONT_SCALE.initial);
}

/** 字号缩放后的真实像素尺寸（歌词窗按此 resize）。 */
function overlaySize(fontScale) {
  const scale = clampNumber(fontScale, FONT_SCALE.min, FONT_SCALE.max, FONT_SCALE.initial);
  return {
    width: Math.round(OVERLAY.width * Math.min(1.25, scale)),
    height: Math.round(OVERLAY.height * Math.min(1.35, scale)),
  };
}

/** 默认位置：主屏（或指定屏）工作区底部水平居中。 */
function defaultOverlayBounds(workArea, size = overlaySize()) {
  const area = workArea && typeof workArea === 'object' ? workArea : { x: 0, y: 0, width: 1920, height: 1040 };
  const width = clampNumber(size && size.width, 240, area.width, OVERLAY.width);
  const height = clampNumber(size && size.height, 80, area.height, OVERLAY.height);
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + area.height - height - OVERLAY.marginBottom),
    width,
    height,
  };
}

function rectOverlap(a, b) {
  if (!a || !b) return 0;
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  return width * height;
}

/** 选一块与目标矩形重叠最多的屏幕（多屏/负坐标都安全）。 */
function pickDisplay(displays, bounds) {
  const list = Array.isArray(displays) ? displays.filter((d) => d && d.workArea) : [];
  if (!list.length) return null;
  let best = null;
  let bestArea = 0;
  for (const display of list) {
    const area = rectOverlap(bounds, display.workArea);
    if (area > bestArea) {
      best = display;
      bestArea = area;
    }
  }
  return best || null;
}

/**
 * 位置持久化后的安全钳制：
 * - 保存位置在某块屏上仍然可见 -> 保留，只把越界部分推回工作区；
 * - 屏幕被拔掉 / 位置完全在屏外 -> 回到该屏底部居中。
 *
 * @param {object} saved  { x, y }
 * @param {object} input  { displays, primary, size, minVisible }
 */
function clampOverlayBounds(saved, input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const displays = Array.isArray(config.displays) ? config.displays.filter((d) => d && d.workArea) : [];
  const primary = config.primary && config.primary.workArea
    ? config.primary
    : displays.find((display) => display.isPrimary) || displays[0] || null;
  const workArea = primary ? primary.workArea : { x: 0, y: 0, width: 1920, height: 1040 };
  const size = config.size && typeof config.size === 'object' ? config.size : overlaySize();
  const minVisible = Number.isFinite(config.minVisible) ? config.minVisible : OVERLAY.minVisible;

  const hasSaved = saved && Number.isFinite(saved.x) && Number.isFinite(saved.y);
  if (!hasSaved) return { ...defaultOverlayBounds(workArea, size), clamped: false, reason: 'default' };

  const candidate = {
    x: Math.round(saved.x),
    y: Math.round(saved.y),
    width: size.width || OVERLAY.width,
    height: size.height || OVERLAY.height,
  };
  const display = pickDisplay(displays, candidate);
  const area = display ? display.workArea : workArea;

  // 完全离屏（比如拔掉了保存位置所在的那块副屏）：回到底部居中。
  const visibleWidth = Math.min(candidate.x + candidate.width, area.x + area.width) - Math.max(candidate.x, area.x);
  const visibleHeight = Math.min(candidate.y + candidate.height, area.y + area.height) - Math.max(candidate.y, area.y);
  if (visibleWidth < minVisible || visibleHeight < Math.min(40, candidate.height)) {
    return { ...defaultOverlayBounds(area, size), clamped: true, reason: 'off-screen' };
  }

  const x = Math.round(clampNumber(candidate.x, area.x, area.x + area.width - candidate.width, area.x));
  const y = Math.round(clampNumber(candidate.y, area.y, area.y + area.height - candidate.height, area.y));
  const moved = x !== candidate.x || y !== candidate.y;
  return { x, y, width: candidate.width, height: candidate.height, clamped: moved, reason: moved ? 'edge' : 'saved' };
}

// ---------------------------------------------------------------- 滚轮音量

const VOLUME = Object.freeze({
  step: 0.05,
  min: 0,
  max: 1,
  /** 两次滚轮事件的最小间隔：触控板一次滑动会连发几十个 wheel。 */
  debounceMs: 45,
});

/**
 * 滚轮步进防抖：返回本次是否生效，以及方向。
 * @param {object} input { deltaY, now, lastAt, debounceMs }
 */
function resolveWheelStep(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const deltaY = Number(config.deltaY);
  const now = Number.isFinite(config.now) ? config.now : Date.now();
  const lastAt = Number.isFinite(config.lastAt) ? config.lastAt : 0;
  const debounceMs = Number.isFinite(config.debounceMs) ? Math.max(0, config.debounceMs) : VOLUME.debounceMs;
  if (!Number.isFinite(deltaY) || deltaY === 0) return { applied: false, direction: 0, now, percent: null };
  if (lastAt && now - lastAt < debounceMs) return { applied: false, direction: 0, now, percent: null };
  const direction = deltaY < 0 ? 1 : -1; // 上滚（deltaY<0）增大
  return { applied: true, direction, now, percent: null, step: VOLUME.step * direction };
}

/**
 * 音量步进：上滚 +5%、下滚 -5%，钳制 0~100%。
 * 静音状态下滚不解除静音，上滚会顺带解除。
 * @returns {{ volume: number, percent: number, muted: boolean, changed: boolean, direction: number }}
 */
function stepVolume(current, delta) {
  const state = current && typeof current === 'object' ? current : {};
  const before = clampNumber(state.volume, VOLUME.min, VOLUME.max, 0.85);
  const mutedBefore = !!state.muted;
  const rawDelta = Number(delta) || 0;
  const next = Math.round(clampNumber(before + rawDelta, VOLUME.min, VOLUME.max, before) * 100) / 100;
  const muted = rawDelta > 0 ? false : mutedBefore;
  return {
    volume: next,
    percent: Math.round(next * 100),
    muted,
    changed: next !== before || muted !== mutedBefore,
    direction: rawDelta > 0 ? 1 : rawDelta < 0 ? -1 : 0,
  };
}

// ---------------------------------------------------------------- 弧形音量条

const ARC = Object.freeze({ radius: 21, sweepDeg: 270, strokeWidth: 2.4 });

/**
 * 胸口弧形音量条的几何：只靠 stroke-dasharray / stroke-dashoffset 表达，
 * 不做任何滤镜或逐帧重绘。
 * @returns {{ radius, circumference, arcLength, gapLength, trackDasharray, trackOffset }}
 */
function arcGeometry(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const radius = Number.isFinite(config.radius) ? Math.max(1, config.radius) : ARC.radius;
  const sweepDeg = Number.isFinite(config.sweepDeg) ? Math.min(360, Math.max(10, config.sweepDeg)) : ARC.sweepDeg;
  const circumference = 2 * Math.PI * radius;
  const arcLength = (circumference * sweepDeg) / 360;
  const gapLength = circumference - arcLength;
  return {
    radius,
    sweepDeg,
    circumference,
    arcLength,
    gapLength,
    /** 轨道只画 sweepDeg 那一段：可见段 + 长空白段。 */
    trackDasharray: arcLength.toFixed(2) + ' ' + gapLength.toFixed(2),
  };
}

/**
 * 给定百分比，算出弧形音量条的 stroke-dasharray / stroke-dashoffset。
 * 采用「dasharray = 弧长 + 整个圆周，dashoffset = 弧长 × (1-p)」的经典写法：
 * 只有 dashoffset 变化，因此渲染层可以直接给它加 CSS 过渡，零重绘。
 * @returns {{ dasharray: string, dashoffset: string, percent: number, visible: boolean }}
 */
function arcDash(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const geometry = arcGeometry(config);
  const percent = Math.round(clampNumber(config.percent, 0, 100, 0));
  const offset = geometry.arcLength * (1 - percent / 100);
  return {
    dasharray: geometry.arcLength.toFixed(2) + ' ' + geometry.circumference.toFixed(2),
    dashoffset: offset.toFixed(2),
    percent,
    visible: percent > 0,
  };
}

module.exports = {
  OVERLAY,
  FONT_SCALE,
  LYRIC_LIMITS,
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
};