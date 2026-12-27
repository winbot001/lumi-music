'use strict';

/**
 * LumiMusic · 包 B：桌宠「屏幕来回穿梭」纯逻辑内核。
 *
 * 这一层刻意不 require('electron')：多屏几何、礼让规则、平滑轨迹与
 * 停靠/贴边偷看的判定全部是纯函数，主进程只负责 33ms 定时器 + 固定宽高
 * setBounds，`node --test` 可以 100% 覆盖，不需要真的启动 Electron。
 *
 * 三条硬约束：
 * 1. 绝不改变窗口宽高：每帧都带 width/height，Windows 125% / 150% DPI
 *    下也不会出现「跑一趟大一圈」的滚雪球。
 * 2. 走 3~6 秒、歇 28~55 秒：休息期只有一个 setTimeout，零高频定时器。
 * 3. 用户优先：指针靠近、拖拽、长按、专注、全屏/锁屏/休眠、深夜 23:00~05:59
 *    等任一条件成立就挂起巡航，安静陪着。
 */

// ---------------------------------------------------------------- 常量

/** 巡航节奏与会话几何：主进程与测试共用同一份数值。 */
const PATROL = Object.freeze({
  stepMs: 33,
  fps: 30,
  walkMinMs: 3000,
  walkMaxMs: 6000,
  restMinMs: 28000,
  restMaxMs: 55000,
  // 恢复巡航时不必再干等半分钟，给一个短一点的缓冲。
  resumeMinMs: 5000,
  resumeMaxMs: 9000,
  // 屏幕底部走廊：任务栏上方留 12px，并允许 ±16px 柔和起伏。
  bottomMargin: 12,
  undulationPx: 16,
  // 距显示器左/右缘 ≤18px 视为「贴边停靠」，可以探头张望。
  edgePeekPx: 18,
  peekHoldMs: 2600,
  // 视觉上贴着边缘停靠，但留 6px 余量避免被裁切。
  edgeInsetPx: 6,
  // 收到礼让信号后的刹车：最多 5 帧 / 44px，肉眼是平滑收步而不是急停。
  brakeSteps: 5,
  brakeMaxPx: 44,
});

/** 巡航挂起原因（主进程与渲染层日志共用，避免散落魔法字符串）。 */
const YIELD_REASONS = Object.freeze({
  SNAPSHOT: 'snapshot',
  PREVIEW: 'preview',
  DISABLED: 'disabled',
  PRESENCE: 'presence',
  HIDDEN: 'hidden',
  FOCUS: 'focusing',
  POINTER: 'pointer',
  CURSOR: 'cursor',
  LATE_NIGHT: 'late-night',
});

const YIELD_REASON_LABELS = Object.freeze({
  [YIELD_REASONS.SNAPSHOT]: '快照模式',
  [YIELD_REASONS.PREVIEW]: '桌宠预览模式',
  [YIELD_REASONS.DISABLED]: '桌面漫步已关闭',
  [YIELD_REASONS.PRESENCE]: '全屏 / 锁屏 / 休眠抑制',
  [YIELD_REASONS.HIDDEN]: '桌宠不在屏幕上',
  [YIELD_REASONS.FOCUS]: '专注中',
  [YIELD_REASONS.POINTER]: '指针靠近 / 拖拽 / 长按',
  [YIELD_REASONS.CURSOR]: '指针就在附近',
  [YIELD_REASONS.LATE_NIGHT]: '深夜安静陪伴',
});

/** 巡航阶段：主进程据此决定下一个定时器。 */
const PHASES = Object.freeze({
  IDLE: 'idle',
  WALKING: 'walking',
  PEEKING: 'peeking',
  RESTING: 'resting',
  PAUSED: 'paused',
});

// ---------------------------------------------------------------- 基础工具

function clampNumber(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function normalizeSize(size) {
  const width = Number.isFinite(size && size.width) ? Math.max(1, Math.round(size.width)) : 260;
  const height = Number.isFinite(size && size.height) ? Math.max(1, Math.round(size.height)) : 236;
  return { width, height };
}

function normalizeArea(area) {
  if (!area || !Number.isFinite(area.x) || !Number.isFinite(area.y)) return null;
  const width = Number.isFinite(area.width) ? Math.max(1, Math.round(area.width)) : 0;
  const height = Number.isFinite(area.height) ? Math.max(1, Math.round(area.height)) : 0;
  if (!width || !height) return null;
  return { x: Math.round(area.x), y: Math.round(area.y), width, height };
}

/** 深夜窗口 23:00~05:59：不乱跑，安静陪着。 */
function isLateNightHour(hour) {
  const h = Math.round(Number(hour));
  if (!Number.isFinite(h)) return false;
  const wrapped = ((h % 24) + 24) % 24;
  return wrapped >= 23 || wrapped < 6;
}

/** 统一的缓入缓出曲线：起步和收尾都慢，中段匀速。 */
function easeInOutCubic(t) {
  const x = clampNumber(t, 0, 1);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

/** 从 [min, max) 取整数，random 可注入，便于单测复现。 */
function randomBetween(random, min, max) {
  const value = typeof random === 'function' ? Number(random()) : NaN;
  const unit = Number.isFinite(value) ? Math.min(0.999999, Math.max(0, value)) : 0.5;
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.round(lo + (hi - lo) * unit);
}

// ---------------------------------------------------------------- 礼让规则

/**
 * 巡航是否应该挂起。返回空字符串表示可以继续。
 * 顺序即优先级：模式类 > 用户设置 > 在场抑制 > 焦点 > 指针 > 深夜。
 */
function resolveYield(input = {}) {
  if (input.isSnapshot === true) return YIELD_REASONS.SNAPSHOT;
  if (input.isPetPreview === true) return YIELD_REASONS.PREVIEW;
  if (input.enabled === false) return YIELD_REASONS.DISABLED;
  if (input.presenceSuppressed === true) return YIELD_REASONS.PRESENCE;
  if (input.hidden === true) return YIELD_REASONS.HIDDEN;
  if (input.focusing === true) return YIELD_REASONS.FOCUS;
  if (input.pointerHold === true) return YIELD_REASONS.POINTER;
  if (input.cursorNear === true) return YIELD_REASONS.CURSOR;
  if (isLateNightHour(input.hour)) return YIELD_REASONS.LATE_NIGHT;
  return '';
}

function yieldReasonLabel(reason) {
  return YIELD_REASON_LABELS[reason] || '';
}

// ---------------------------------------------------------------- 多屏几何

function rectOf(point, size) {
  const normalized = normalizeSize(size);
  return {
    x: Number.isFinite(point && point.x) ? Math.round(point.x) : 0,
    y: Number.isFinite(point && point.y) ? Math.round(point.y) : 0,
    width: normalized.width,
    height: normalized.height,
  };
}

function intersectionArea(a, b) {
  if (!a || !b) return 0;
  const left = Math.max(a.x, b.x);
  const top = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  if (right <= left || bottom <= top) return 0;
  return (right - left) * (bottom - top);
}

function centerOf(rect) {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/**
 * 找到窗口当前所在（重叠面积最大）的显示器；完全在屏幕外时退化为
 * 中心点距离最近的一块，保证拔插副屏后桌宠还能被拽回主屏。
 */
function displayForPoint(displays, point, size) {
  const list = Array.isArray(displays) ? displays.filter((item) => normalizeArea(item && item.workArea)) : [];
  if (!list.length) return null;
  const rect = rectOf(point, size);
  let best = null;
  let bestArea = 0;
  for (const display of list) {
    const area = normalizeArea(display.workArea);
    const overlap = intersectionArea(rect, area);
    if (overlap > bestArea) {
      bestArea = overlap;
      best = { ...display, workArea: area };
    }
  }
  if (best) return best;
  const windowCenter = centerOf(rect);
  let nearest = null;
  let nearestDistance = Infinity;
  for (const display of list) {
    const area = normalizeArea(display.workArea);
    const center = centerOf(area);
    const distance = Math.hypot(center.x - windowCenter.x, center.y - windowCenter.y);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = { ...display, workArea: area };
    }
  }
  return nearest;
}

/** 把坐标钳制进某块 workArea 内（宽高按窗口尺寸计算）。 */
function clampPoint(point, area, size) {
  const normalizedArea = normalizeArea(area);
  const normalizedSize = normalizeSize(size);
  if (!normalizedArea) {
    return {
      x: Math.round(Number(point && point.x) || 0),
      y: Math.round(Number(point && point.y) || 0),
    };
  }
  const maxX = normalizedArea.x + Math.max(0, normalizedArea.width - normalizedSize.width);
  const maxY = normalizedArea.y + Math.max(0, normalizedArea.height - normalizedSize.height);
  return {
    x: clampNumber(Math.round(Number(point && point.x) || 0), normalizedArea.x, maxX),
    y: clampNumber(Math.round(Number(point && point.y) || 0), normalizedArea.y, maxY),
  };
}

/** 底部走廊：任务栏上方 12px，允许 ±16px 柔和起伏。 */
function corridorFor(area, size, options = {}) {
  const normalizedArea = normalizeArea(area);
  const normalizedSize = normalizeSize(size);
  const bottomMargin = Number.isFinite(options.bottomMargin) ? options.bottomMargin : PATROL.bottomMargin;
  const undulation = Number.isFinite(options.undulationPx) ? options.undulationPx : PATROL.undulationPx;
  if (!normalizedArea) {
    return { baseY: 0, minY: 0, maxY: 0, undulationPx: undulation, area: null };
  }
  const rawBase = normalizedArea.y + normalizedArea.height - normalizedSize.height - bottomMargin;
  const baseY = clampNumber(
    rawBase,
    normalizedArea.y,
    normalizedArea.y + Math.max(0, normalizedArea.height - normalizedSize.height)
  );
  const maxTop = normalizedArea.y + Math.max(0, normalizedArea.height - normalizedSize.height);
  const minY = Math.max(normalizedArea.y, baseY - undulation);
  const maxY = Math.min(maxTop, baseY + undulation);
  return { baseY, minY, maxY, undulationPx: undulation, area: normalizedArea };
}

function corridorYAt(corridor, progress) {
  const p = clampNumber(progress, 0, 1);
  const wave = Math.sin(p * Math.PI * 2) * (corridor.undulationPx || 0);
  return Math.round(clampNumber(corridor.baseY + wave, corridor.minY, corridor.maxY));
}

/** 左缘 / 中间 / 右缘三个安全停靠点，全部钳制在 workArea 内。 */
function parkingSpots(area, size, options = {}) {
  const normalizedArea = normalizeArea(area);
  const normalizedSize = normalizeSize(size);
  if (!normalizedArea) {
    return {
      left: { x: 0, y: 0, side: 'left' },
      center: { x: 0, y: 0, side: 'center' },
      right: { x: 0, y: 0, side: 'right' },
    };
  }
  const inset = Number.isFinite(options.edgeInsetPx) ? Math.max(0, options.edgeInsetPx) : PATROL.edgeInsetPx;
  const corridor = corridorFor(normalizedArea, normalizedSize, options);
  const maxX = normalizedArea.x + Math.max(0, normalizedArea.width - normalizedSize.width);
  const leftX = clampNumber(normalizedArea.x + inset, normalizedArea.x, maxX);
  const rightX = clampNumber(maxX - inset, normalizedArea.x, maxX);
  const centerX = clampNumber(
    Math.round(normalizedArea.x + (normalizedArea.width - normalizedSize.width) / 2),
    normalizedArea.x,
    maxX
  );
  return {
    left: { x: leftX, y: corridor.baseY, side: 'left' },
    center: { x: centerX, y: corridor.baseY, side: 'center' },
    right: { x: rightX, y: corridor.baseY, side: 'right' },
  };
}

/**
 * 判断是否贴边停靠：距左缘或右缘 ≤ edgePeekPx 时返回 'left' / 'right'。
 * 窗口宽高固定，因此用窗口矩形到屏幕边缘的像素距离计算。
 */
function edgePeekSide(point, area, size, edgePx = PATROL.edgePeekPx) {
  const normalizedArea = normalizeArea(area);
  const normalizedSize = normalizeSize(size);
  if (!normalizedArea) return '';
  const x = Number.isFinite(point && point.x) ? Math.round(point.x) : normalizedArea.x;
  const leftDistance = x - normalizedArea.x;
  const rightDistance = normalizedArea.x + normalizedArea.width - (x + normalizedSize.width);
  const threshold = Number.isFinite(edgePx) ? Math.max(0, edgePx) : PATROL.edgePeekPx;
  if (leftDistance <= threshold && leftDistance <= rightDistance) return 'left';
  if (rightDistance <= threshold) return 'right';
  return '';
}

/** 选一个与当前位置不同的停靠点；命中 hint 时优先，方便验收与联调。 */
function pickTargetSpot({ area, size, fromX, random, options = {}, hint = '' }) {
  const spots = parkingSpots(area, size, options);
  if (hint === 'left' || hint === 'right' || hint === 'center') return spots[hint];
  const currentX = Number.isFinite(fromX) ? fromX : spots.center.x;
  const candidates = [spots.left, spots.center, spots.right].filter(
    (spot) => Math.abs(spot.x - currentX) > Math.max(8, Math.round(normalizeSize(size).width / 4))
  );
  const pool = candidates.length ? candidates : [spots.left, spots.right];
  return pool[randomBetween(random, 0, pool.length - 1)];
}

// ---------------------------------------------------------------- 轨迹生成

/**
 * 生成一段 33ms/帧的缓入缓出巡航轨迹。
 * 每帧都带固定 width/height（DPI 安全的根本保障）。
 */
function buildCruisePlan({
  area,
  size,
  fromX,
  targetX,
  durationMs,
  random,
  stepMs = PATROL.stepMs,
  options = {},
} = {}) {
  const normalizedArea = normalizeArea(area);
  const normalizedSize = normalizeSize(size);
  const from = Number.isFinite(fromX) ? Math.round(fromX) : normalizedArea ? normalizedArea.x : 0;
  const to = Number.isFinite(targetX) ? Math.round(targetX) : from;
  const rawDuration = Number.isFinite(durationMs)
    ? durationMs
    : randomBetween(random, PATROL.walkMinMs, PATROL.walkMaxMs);
  const duration = clampNumber(rawDuration, PATROL.walkMinMs, PATROL.walkMaxMs);
  const step = Number.isFinite(stepMs) && stepMs > 0 ? Math.round(stepMs) : PATROL.stepMs;
  const count = Math.max(1, Math.round(duration / step));
  const corridor = corridorFor(normalizedArea, normalizedSize, options);
  const direction = to > from ? 'right' : to < from ? 'left' : '';
  const frames = [];
  for (let i = 0; i < count; i += 1) {
    const t = count === 1 ? 1 : (i + 1) / count;
    const eased = easeInOutCubic(t);
    const x = Math.round(from + (to - from) * eased);
    frames.push({
      x: normalizedArea ? clampPoint({ x, y: corridor.baseY }, normalizedArea, normalizedSize).x : x,
      y: corridorYAt(corridor, t),
      width: normalizedSize.width,
      height: normalizedSize.height,
    });
  }
  return {
    width: normalizedSize.width,
    height: normalizedSize.height,
    stepMs: step,
    durationMs: duration,
    fromX: from,
    targetX: to,
    direction,
    area: normalizedArea,
    frames,
  };
}

/**
 * 礼让刹车：从当前帧速度平滑收步，最多 5 帧 / 44px，绝不越出 workArea。
 */
function buildBrakePlan({ area, size, fromX, y, direction, pxPerStep, options = {} } = {}) {
  const normalizedArea = normalizeArea(area);
  const normalizedSize = normalizeSize(size);
  const startX = Number.isFinite(fromX) ? Math.round(fromX) : 0;
  const baseY = Number.isFinite(y) ? Math.round(y) : 0;
  const dir = direction === 'left' ? -1 : direction === 'right' ? 1 : 0;
  const rawStep = Math.abs(Number(pxPerStep) || 0);
  const stepPx = dir === 0 ? 0 : clampNumber(rawStep, 0, PATROL.brakeMaxPx / PATROL.brakeSteps);
  const total = Math.min(PATROL.brakeMaxPx, stepPx * PATROL.brakeSteps);
  const frames = [];
  if (dir === 0 || total <= 0) return { width: normalizedSize.width, height: normalizedSize.height, frames };
  let travelled = 0;
  for (let i = 0; i < PATROL.brakeSteps; i += 1) {
    const t = (i + 1) / PATROL.brakeSteps;
    // 速度线性衰减，位移按梯形累积：越往后每帧挪得越少。
    travelled = total * (t - (t * t) / 2);
    const x = startX + dir * travelled;
    const point = clampPoint({ x, y: baseY }, normalizedArea, normalizedSize);
    frames.push({ x: point.x, y: point.y, width: normalizedSize.width, height: normalizedSize.height });
  }
  return { width: normalizedSize.width, height: normalizedSize.height, frames };
}

// ---------------------------------------------------------------- 状态机

/**
 * 可注入随机数 / 时钟的巡航状态机。主进程负责真正执行 setBounds，
 * 这里只回答「下一步该走 / 该歇 / 该探头 / 该停下」。
 */
function createPatrolMachine(options = {}) {
  const timing = { ...PATROL, ...(options.timing && typeof options.timing === 'object' ? options.timing : {}) };
  let random = typeof options.random === 'function' ? options.random : Math.random;
  let now = typeof options.now === 'function' ? options.now : Date.now;
  let displays = Array.isArray(options.displays) ? options.displays.slice() : [];
  let size = normalizeSize(options.size);
  let corridorOptions = options.corridor && typeof options.corridor === 'object' ? { ...options.corridor } : {};
  let targetHint = typeof options.targetHint === 'string' ? options.targetHint : '';

  const state = {
    phase: PHASES.IDLE,
    paused: false,
    reason: '',
    x: 0,
    y: 0,
    area: null,
    side: '',
    direction: '',
    plan: null,
    readyAt: 0,
    peekUntil: 0,
  };

  function currentArea() {
    const display = displayForPoint(displays, { x: state.x, y: state.y }, size);
    const area = display ? display.workArea : normalizeArea(options.fallbackArea) || null;
    state.area = area;
    return area;
  }

  function clampIntoPlace(point) {
    const area = currentArea();
    const next = clampPoint(point, area, size);
    state.x = next.x;
    state.y = next.y;
    return { x: state.x, y: state.y };
  }

  function walkDuration() {
    return randomBetween(random, timing.walkMinMs, timing.walkMaxMs);
  }

  function restDelay() {
    return randomBetween(random, timing.restMinMs, timing.restMaxMs);
  }

  function resumeDelay() {
    return randomBetween(random, timing.resumeMinMs, timing.resumeMaxMs);
  }

  function snapshot() {
    return {
      phase: state.phase,
      paused: state.paused,
      reason: state.reason,
      x: state.x,
      y: state.y,
      area: state.area ? { ...state.area } : null,
      side: state.side,
      direction: state.direction,
      walking: !!state.plan,
      readyAt: state.readyAt,
      peekUntil: state.peekUntil,
    };
  }

  function place(point) {
    // 拖动可能跨屏：按落点重新选屏再钳制，绝不把宠物硬拽回原显示器。
    const probe = {
      x: Number.isFinite(point && point.x) ? Math.round(point.x) : state.x,
      y: Number.isFinite(point && point.y) ? Math.round(point.y) : state.y,
    };
    const display = displayForPoint(displays, probe, size);
    const area = display ? display.workArea : normalizeArea(options.fallbackArea) || state.area;
    const next = clampPoint(probe, area, size);
    state.x = next.x;
    state.y = next.y;
    state.area = area ? { ...area } : null;
    return { ...next };
  }

  function setDisplays(nextDisplays) {
    if (Array.isArray(nextDisplays)) displays = nextDisplays.slice();
    // 拔插副屏 / 任务栏挪动后立刻把坐标拉回仍然存在的显示器。
    const next = clampIntoPlace({ x: state.x, y: state.y });
    return next;
  }

  function setSize(nextSize) {
    size = normalizeSize(nextSize);
    const next = clampIntoPlace({ x: state.x, y: state.y });
    return next;
  }

  function setTargetHint(hint) {
    targetHint = typeof hint === 'string' ? hint : '';
    return targetHint;
  }

  function pause(reason = 'manual') {
    state.paused = true;
    state.reason = String(reason || 'manual');
    state.plan = null;
    state.phase = PHASES.PAUSED;
    state.side = '';
    state.direction = '';
    state.readyAt = 0;
    state.peekUntil = 0;
    return snapshot();
  }

  function resume(clock, { delayMs } = {}) {
    state.paused = false;
    state.reason = '';
    state.plan = null;
    state.phase = PHASES.RESTING;
    state.readyAt = (Number.isFinite(clock) ? clock : now()) + (Number.isFinite(delayMs) ? delayMs : resumeDelay());
    return { type: 'rest', delayMs: Math.max(0, state.readyAt - (Number.isFinite(clock) ? clock : now())), readyAt: state.readyAt };
  }

  function begin(clock) {
    const at = Number.isFinite(clock) ? clock : now();
    if (state.paused) return { type: 'paused', reason: state.reason };
    const area = currentArea();
    const point = clampIntoPlace({ x: state.x, y: state.y });
    const spot = pickTargetSpot({
      area,
      size,
      fromX: point.x,
      random,
      options: corridorOptions,
      hint: targetHint,
    });
    const plan = buildCruisePlan({
      area,
      size,
      fromX: point.x,
      targetX: spot.x,
      durationMs: walkDuration(),
      stepMs: timing.stepMs,
      options: corridorOptions,
    });
    state.plan = plan;
    state.phase = PHASES.WALKING;
    state.direction = plan.direction;
    state.side = '';
    state.readyAt = at + plan.durationMs;
    return { type: 'walk', plan, target: spot };
  }

  function finishWalk(clock) {
    const at = Number.isFinite(clock) ? clock : now();
    if (state.plan && state.plan.frames.length) {
      const last = state.plan.frames[state.plan.frames.length - 1];
      state.x = last.x;
      state.y = last.y;
    }
    state.direction = '';
    state.plan = null;
    const area = currentArea();
    const side = edgePeekSide({ x: state.x, y: state.y }, area, size, corridorOptions.edgePeekPx);
    if (side) {
      state.phase = PHASES.PEEKING;
      state.side = side;
      state.peekUntil = at + timing.peekHoldMs;
      return { type: 'peek', side, holdMs: timing.peekHoldMs, until: state.peekUntil };
    }
    state.phase = PHASES.RESTING;
    state.readyAt = at + restDelay();
    return { type: 'rest', delayMs: Math.max(0, state.readyAt - at), readyAt: state.readyAt };
  }

  function finishPeek(clock) {
    const at = Number.isFinite(clock) ? clock : now();
    state.side = '';
    state.phase = PHASES.RESTING;
    state.readyAt = at + restDelay();
    return { type: 'rest', delayMs: Math.max(0, state.readyAt - at), readyAt: state.readyAt };
  }

  const initial = normalizeArea(options.initialArea) || (displays.length ? displayForPoint(displays, { x: 0, y: 0 }, size)?.workArea : null);
  if (initial) {
    const spots = parkingSpots(initial, size, corridorOptions);
    state.x = Number.isFinite(options.initialX) ? Math.round(options.initialX) : spots.center.x;
    state.y = Number.isFinite(options.initialY) ? Math.round(options.initialY) : spots.center.y;
    state.area = initial;
  }
  if (options.phase && Object.values(PHASES).includes(options.phase)) state.phase = options.phase;

  return {
    timing,
    get phase() {
      return state.phase;
    },
    snapshot,
    place,
    setDisplays,
    setSize,
    setTargetHint,
    setRandom(fn) {
      if (typeof fn === 'function') random = fn;
    },
    setClock(fn) {
      if (typeof fn === 'function') now = fn;
    },
    getArea: () => {
      const area = currentArea();
      return area ? { ...area } : null;
    },
    pause,
    resume,
    begin,
    finishWalk,
    finishPeek,
  };
}

module.exports = {
  PATROL,
  PHASES,
  YIELD_REASONS,
  YIELD_REASON_LABELS,
  isLateNightHour,
  easeInOutCubic,
  randomBetween,
  clampNumber,
  normalizeSize,
  normalizeArea,
  resolveYield,
  yieldReasonLabel,
  displayForPoint,
  clampPoint,
  corridorFor,
  corridorYAt,
  parkingSpots,
  edgePeekSide,
  pickTargetSpot,
  buildCruisePlan,
  buildBrakePlan,
  createPatrolMachine,
};