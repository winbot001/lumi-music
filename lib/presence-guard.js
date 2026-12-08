'use strict';

/**
 * LumiMusic · 在场守卫（Phase 7 / P7-3，对齐 complete-pet-proposal-v2 DT-05）
 *
 * 这一层刻意不 require('electron')：锁屏 / 挂起 / 全屏 / 手动隐藏四类抑制原因
 * 由主进程把系统事件注入进来，模块本身只做「状态机 + 全屏边界判定」的纯逻辑，
 * 因此可以被 node --test 100% 覆盖，不需要真的锁屏或启动全屏游戏。
 *
 * 设计要点：
 * - 抑制原因是一个集合，而不是单一布尔：锁屏时用户可能同时处于全屏抑制里，
 *   任何单一原因的解除都不能让桌宠提前冒出来。
 * - 集合从空 -> 非空时记录「抑制前是否可见」，回到空时据此精确还原，
 *   用户自己手动隐藏的桌宠不会因为解锁屏幕而突然弹出来。
 * - 全屏判定只做矩形面积覆盖计算，不依赖任何原生模块；桌面（Progman /
 *   WorkerW）、任务栏（Shell_TrayWnd）、Lumi 自身窗口与过小的窗口一律排除，
 *   避免会议软件 / 桌面 / 任务栏造成误判。
 */

// ---------------------------------------------------------------- 抑制原因

const REASONS = Object.freeze({
  LOCKED: 'locked',
  SUSPENDED: 'suspended',
  FULLSCREEN: 'fullscreen',
  MANUAL: 'manual',
});

/**
 * 恢复顺序：先系统级（锁屏 / 挂起），再环境级（全屏），最后用户级（手动）。
 * 顺序只影响广播与日志，不影响「集合清空才恢复」的判定。
 */
const REASON_LIST = Object.freeze([
  REASONS.LOCKED,
  REASONS.SUSPENDED,
  REASONS.FULLSCREEN,
  REASONS.MANUAL,
]);

const REASON_LABELS = Object.freeze({
  [REASONS.LOCKED]: '锁屏',
  [REASONS.SUSPENDED]: '系统休眠',
  [REASONS.FULLSCREEN]: '全屏应用',
  [REASONS.MANUAL]: '手动隐藏',
});

function normalizeReason(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim().toLowerCase();
  return REASON_LIST.includes(key) ? key : '';
}

function reasonLabel(reason) {
  const key = normalizeReason(reason);
  return key ? REASON_LABELS[key] : '';
}

// ---------------------------------------------------------------- 系统电源事件

/**
 * Electron powerMonitor 的事件名 -> 抑制动作。
 * 未列出的系统事件一律返回 action: 'none'，调用方不需要写 switch。
 */
const POWER_EVENTS = Object.freeze({
  'lock-screen': Object.freeze({ action: 'suppress', reason: REASONS.LOCKED, mood: 'sleep' }),
  suspend: Object.freeze({ action: 'suppress', reason: REASONS.SUSPENDED, mood: 'sleep' }),
  'unlock-screen': Object.freeze({ action: 'release', reason: REASONS.LOCKED, mood: 'wake' }),
  resume: Object.freeze({ action: 'release', reason: REASONS.SUSPENDED, mood: 'wake' }),
  shutdown: Object.freeze({ action: 'suppress', reason: REASONS.SUSPENDED, mood: 'sleep' }),
});

/** 把系统事件名映射成稳定的抑制动作，未知事件优雅降级为 none。 */
function mapPowerEvent(type) {
  const key = typeof type === 'string' ? type.trim().toLowerCase() : '';
  const def = POWER_EVENTS[key];
  if (!def) return { type: key, action: 'none', reason: '', mood: '' };
  return { type: key, action: def.action, reason: def.reason, mood: def.mood };
}

// ---------------------------------------------------------------- 抑制状态机

/**
 * @param {object} [options]
 *   - now: () => number 注入时钟，便于测试时间线
 *   - historyLimit: 默认 24，历史只用于诊断与设置页展示
 */
function createPresenceGuard(options = {}) {
  const config = options && typeof options === 'object' ? options : {};
  const clock = typeof config.now === 'function' ? config.now : () => Date.now();
  const historyLimit = Number.isFinite(config.historyLimit) ? Math.max(0, config.historyLimit) : 24;

  const reasons = new Set();
  let wasVisible = null;
  let history = [];
  let lastChangeAt = 0;

  function reasonList() {
    // 固定顺序输出，避免 Set 插入顺序导致广播抖动。
    return REASON_LIST.filter((reason) => reasons.has(reason));
  }

  function primaryReason() {
    const list = reasonList();
    return list.length ? list[0] : '';
  }

  function record(type, reason) {
    if (historyLimit === 0) return;
    lastChangeAt = Number(clock()) || 0;
    history.push({ type, reason, at: lastChangeAt });
    if (history.length > historyLimit) history = history.slice(history.length - historyLimit);
  }

  /**
   * 进入抑制。
   * @param {string} reason 四类原因之一
   * @param {object} [state] { visible, source } 当前桌宠是否可见
   */
  function suppress(reason, state = {}) {
    const key = normalizeReason(reason);
    if (!key) {
      return {
        changed: false,
        rejected: 'unknown-reason',
        suppressed: reasons.size > 0,
        shouldHide: false,
        reasons: reasonList(),
        wasVisible,
      };
    }
    const visible = typeof state.visible === 'boolean' ? state.visible : null;
    const entering = reasons.size === 0;
    if (entering) {
      // 集合首次非空：快照抑制前的可见性，恢复时精确还原。
      wasVisible = visible;
    }
    const changed = !reasons.has(key);
    reasons.add(key);
    if (changed) record('suppress', key);
    return {
      changed,
      rejected: '',
      suppressed: true,
      // 只有在「之前没有被任何原因抑制」且「桌宠确实可见」时才需要隐藏。
      shouldHide: entering && visible !== false,
      reasons: reasonList(),
      wasVisible,
      reason: key,
    };
  }

  /**
   * 解除某一条抑制原因。
   * 只有当集合清空且抑制前可见时才 shouldShow。
   */
  function release(reason) {
    const key = normalizeReason(reason);
    if (!key) {
      return {
        changed: false,
        rejected: 'unknown-reason',
        suppressed: reasons.size > 0,
        shouldShow: false,
        reasons: reasonList(),
        wasVisible,
      };
    }
    const changed = reasons.delete(key);
    if (changed) record('release', key);
    const suppressed = reasons.size > 0;
    const shouldShow = changed && !suppressed && wasVisible !== false;
    const result = {
      changed,
      rejected: '',
      suppressed,
      shouldShow,
      reasons: reasonList(),
      wasVisible,
      reason: key,
    };
    if (!suppressed) wasVisible = null;
    return result;
  }

  /** 清空全部抑制（退出登录 / 关闭功能时用），返回被清掉的原因。 */
  function releaseAll() {
    const cleared = reasonList();
    for (const reason of cleared) reasons.delete(reason);
    if (cleared.length) record('release-all', '');
    const shouldShow = cleared.length > 0 && wasVisible !== false;
    wasVisible = null;
    return { changed: cleared.length > 0, cleared, suppressed: false, shouldShow, reasons: [] };
  }

  /**
   * 托盘一键兜底：只解除「可能误判」的环境级与用户级抑制，
   * 锁屏 / 休眠期间坚持不显示，避免顶到锁屏界面上。
   */
  function forceRestore() {
    const cleared = reasonList().filter(
      (reason) => reason === REASONS.FULLSCREEN || reason === REASONS.MANUAL
    );
    for (const reason of cleared) reasons.delete(reason);
    if (cleared.length) record('force-restore', cleared.join('+'));
    const suppressed = reasons.size > 0;
    const result = {
      cleared,
      changed: cleared.length > 0,
      suppressed,
      // 一键恢复就是无条件显示：即便抑制前是隐藏的，用户此刻明确要它回来。
      shouldShow: !suppressed,
      reasons: reasonList(),
    };
    if (!suppressed) wasVisible = null;
    return result;
  }

  /** 全屏抑制开关变化：关闭时立即解除 fullscreen，开启时交给检测器。 */
  function setFullscreenSuppression(enabled, state = {}) {
    if (enabled) return { changed: false, suppressed: reasons.size > 0, reasons: reasonList() };
    return release(REASONS.FULLSCREEN);
  }

  function has(reason) {
    const key = normalizeReason(reason);
    return !!key && reasons.has(key);
  }

  function isSuppressed() {
    return reasons.size > 0;
  }

  function snapshot() {
    return {
      suppressed: reasons.size > 0,
      reasons: reasonList(),
      primaryReason: primaryReason(),
      primaryLabel: reasonLabel(primaryReason()),
      wasVisible,
      lastChangeAt,
      history: history.map((entry) => ({ ...entry })),
    };
  }

  /** 只给测试与「重新登录」路径用：彻底回到初始态。 */
  function reset() {
    reasons.clear();
    wasVisible = null;
    history = [];
    lastChangeAt = 0;
  }

  return {
    suppress,
    release,
    releaseAll,
    forceRestore,
    setFullscreenSuppression,
    has,
    isSuppressed,
    reasonList,
    primaryReason,
    snapshot,
    reset,
  };
}

// ---------------------------------------------------------------- 全屏边界判定

const FULLSCREEN_DEFAULTS = Object.freeze({
  /** 前台窗口覆盖显示器面积的比例阈值（留 0.5% 给圆角 / 阴影误差）。 */
  coverage: 0.995,
  /** 允许的边界像素误差（DIP）。 */
  tolerance: 2,
  /** 低于该尺寸的窗口不可能是一个有用的全屏应用。 */
  minWidth: 320,
  minHeight: 240,
});

/** 判定时需要排除的系统窗口：桌面、任务栏、桌宠自身。 */
const SHELL_WINDOW_HINTS = Object.freeze({
  classNames: Object.freeze([
    'progman',
    'workerw',
    'shell_traywnd',
    'shell_secondarytraywnd',
    'tasklistthumbnailwnd',
    'multitaskingviewframe',
    'foregroundstaging',
    'windows.ui.core.corewindow',
  ]),
  processNames: Object.freeze(['explorer.exe']),
  titles: Object.freeze(['program manager', 'lumi']),
});

function toRect(value) {
  if (!value || typeof value !== 'object') return null;
  const x = Number(value.x);
  const y = Number(value.y);
  const width = Number(value.width);
  const height = Number(value.height);
  if (![x, y, width, height].every((v) => Number.isFinite(v))) return null;
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height, right: x + width, bottom: y + height };
}

function rectArea(rect) {
  const r = toRect(rect);
  return r ? r.width * r.height : 0;
}

function intersectRect(a, b) {
  const left = toRect(a);
  const right = toRect(b);
  if (!left || !right) return null;
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const right2 = Math.min(left.right, right.right);
  const bottom2 = Math.min(left.bottom, right.bottom);
  if (right2 <= x || bottom2 <= y) return null;
  return { x, y, width: right2 - x, height: bottom2 - y, right: right2, bottom: bottom2 };
}

/** 前台窗口覆盖某块参考区域（通常是 display.bounds）的比例，0~1。 */
function coverageRatio(windowRect, areaRect) {
  const area = rectArea(areaRect);
  if (!area) return 0;
  const overlap = intersectRect(windowRect, areaRect);
  if (!overlap) return 0;
  return Math.min(1, rectArea(overlap) / area);
}

function lowerSet(list) {
  return Array.isArray(list) ? list.map((item) => String(item || '').trim().toLowerCase()) : [];
}

/**
 * 判断前台窗口是否应该触发全屏抑制。
 *
 * @param {object} input
 *   - window: { x, y, width, height, className?, processName?, title?, id? }
 *   - display: { x, y, width, height }（显示器 bounds，不是 workArea）
 *   - self: { windowIds?: [], processName?: string, titles?: [] }
 *   - coverage / tolerance / minWidth / minHeight 覆盖默认阈值
 * @returns {{ fullscreen: boolean, skip: string, ratio: number }}
 *   skip 取值：'' | 'no-window' | 'self' | 'desktop' | 'taskbar' | 'too-small' | 'partial'
 */
function classifyForegroundWindow(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const thresholds = {
    coverage: Number.isFinite(config.coverage) ? config.coverage : FULLSCREEN_DEFAULTS.coverage,
    tolerance: Number.isFinite(config.tolerance) ? config.tolerance : FULLSCREEN_DEFAULTS.tolerance,
    minWidth: Number.isFinite(config.minWidth) ? config.minWidth : FULLSCREEN_DEFAULTS.minWidth,
    minHeight: Number.isFinite(config.minHeight) ? config.minHeight : FULLSCREEN_DEFAULTS.minHeight,
  };
  const win = toRect(config.window);
  const display = toRect(config.display);
  if (!win || !display) return { fullscreen: false, skip: 'no-window', ratio: 0 };

  const self = config.self && typeof config.self === 'object' ? config.self : {};
  const selfIds = new Set((Array.isArray(self.windowIds) ? self.windowIds : []).map((id) => String(id)));
  if (config.window && config.window.id !== undefined && selfIds.has(String(config.window.id))) {
    return { fullscreen: false, skip: 'self', ratio: 0 };
  }
  const className = String((config.window && config.window.className) || '').toLowerCase();
  const processName = String((config.window && config.window.processName) || '').toLowerCase();
  const title = String((config.window && config.window.title) || '').trim().toLowerCase();
  const selfProcess = String(self.processName || '').toLowerCase();
  const selfTitles = lowerSet(self.titles);

  if (selfProcess && processName && processName === selfProcess) {
    return { fullscreen: false, skip: 'self', ratio: 0 };
  }
  if (title && selfTitles.includes(title)) return { fullscreen: false, skip: 'self', ratio: 0 };

  if (SHELL_WINDOW_HINTS.classNames.includes(className) || SHELL_WINDOW_HINTS.titles.includes(title)) {
    const isTaskbar = className.includes('traywnd') || className === 'tasklistthumbnailwnd';
    return { fullscreen: false, skip: isTaskbar ? 'taskbar' : 'desktop', ratio: 0 };
  }
  if (SHELL_WINDOW_HINTS.processNames.includes(processName) && win.height <= thresholds.minHeight * 2) {
    // explorer.exe 既能是桌面也能是资源管理器窗口：只有扁长条才按任务栏处理。
    return { fullscreen: false, skip: 'taskbar', ratio: 0 };
  }

  if (win.width < thresholds.minWidth || win.height < thresholds.minHeight) {
    return { fullscreen: false, skip: 'too-small', ratio: 0 };
  }

  // 边界容差：先按容差外扩窗口矩形再算覆盖率，容忍 1~2px 的阴影偏差。
  const padded = {
    x: win.x - thresholds.tolerance,
    y: win.y - thresholds.tolerance,
    width: win.width + thresholds.tolerance * 2,
    height: win.height + thresholds.tolerance * 2,
  };
  const ratio = coverageRatio(padded, display);
  if (ratio >= thresholds.coverage) return { fullscreen: true, skip: '', ratio };

  // 单块显示器没盖满，但多屏拼起来正好盖满整个虚拟桌面时也算全屏（投屏场景）。
  return { fullscreen: false, skip: 'partial', ratio };
}

/**
 * 在「前台窗口 + 多显示器」组合上做完整判定：
 * 返回 { suppress, reason, displayIndex, ratio, skip }。
 */
function evaluateFullscreen(input = {}) {
  const config = input && typeof input === 'object' ? input : {};
  const displays = Array.isArray(config.displays) ? config.displays : [];
  const foreground = config.foreground;
  if (!foreground) return { suppress: false, reason: '', displayIndex: -1, ratio: 0, skip: 'no-window' };

  let best = { suppress: false, reason: '', displayIndex: -1, ratio: 0, skip: 'no-window' };
  for (let index = 0; index < displays.length; index += 1) {
    const result = classifyForegroundWindow({
      window: foreground,
      display: displays[index],
      self: config.self,
      coverage: config.coverage,
      tolerance: config.tolerance,
      minWidth: config.minWidth,
      minHeight: config.minHeight,
    });
    if (result.fullscreen) {
      return { suppress: true, reason: REASONS.FULLSCREEN, displayIndex: index, ratio: result.ratio, skip: '' };
    }
    // 记录覆盖率最高的一块屏，方便主进程打「近似全屏」的诊断日志。
    if (result.ratio > best.ratio) best = { ...result, displayIndex: index, suppress: false, reason: '' };
  }
  return { suppress: false, reason: '', displayIndex: best.displayIndex, ratio: best.ratio, skip: best.skip };
}

module.exports = {
  REASONS,
  REASON_LIST,
  REASON_LABELS,
  POWER_EVENTS,
  FULLSCREEN_DEFAULTS,
  SHELL_WINDOW_HINTS,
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
};