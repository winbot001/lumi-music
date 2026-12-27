'use strict';

/**
 * LumiMusic 专注 / 番茄钟内核（Phase 5）。
 *
 * 这一层刻意不 require('electron')：状态机是纯逻辑，持久化只依赖 node:fs，
 * 因此可以直接用 node --test 覆盖，不需要启动 Electron。主进程持有唯一
 * 实例，负责每秒 tick、广播快照与把事件翻译成托盘 / 通知 / 桌宠联动。
 *
 * 设计要点：
 *  - 计时以绝对时间 startedAt / endAt 为准，remainingMs 只作为暂停与恢复的
 *    快照；因此进程被强杀后重启，只要 endAt 没到就能无缝续跑，不会丢进度。
 *  - 到期绝不产生负数时间：所有 remaining 都 clamp 到 >= 0。
 *  - “最后 5 分钟”在长时段就是真正的 5 分钟；为了能在 5~10 秒的实测闭环里
 *    验证，短时段自动收缩为时长的一半（只触发一次）。
 *  - 原子落盘：写 focus-state.json.tmp 再 rename，崩溃时不会留下半个 JSON。
 */

const fs = require('node:fs');
const path = require('node:path');

const MINUTE_MS = 60 * 1000;
const LAST5_MS = 5 * MINUTE_MS;

const PHASES = Object.freeze({
  IDLE: 'idle',
  FOCUSING: 'focusing',
  PAUSED: 'paused',
  BREAKING: 'breaking',
  COMPLETED: 'completed',
});

const PHASE_LIST = Object.freeze(Object.values(PHASES));

/** 计时器真正需要每秒推进的阶段；paused / idle / completed 都不空转定时器。 */
const RUNNING_PHASES = Object.freeze([PHASES.FOCUSING, PHASES.BREAKING]);

/** 用户视角“正处在专注流程里”（托盘显示结束项、播放器显示倒计时胶囊）。 */
const ENGAGED_PHASES = Object.freeze([PHASES.FOCUSING, PHASES.PAUSED, PHASES.BREAKING]);

const PRESET_MINUTES = Object.freeze([15, 25, 45, 60]);

const DEFAULT_CONFIG = Object.freeze({
  focusMinutes: 25,
  breakMinutes: 5,
  muteDuringFocus: false,
  notifyOnComplete: true,
});

const LIMITS = Object.freeze({
  focusMinutes: Object.freeze({ min: 1, max: 180 }),
  breakMinutes: Object.freeze({ min: 1, max: 60 }),
  durationMs: Object.freeze({ min: 1000, max: 24 * 60 * MINUTE_MS }),
});

const STATE_FILE = 'focus-state.json';

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

function asBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** 把任意来源（旧文件 / 渲染进程 patch）收敛成稳定的 4 项配置。 */
function normalizeConfig(raw) {
  const out = { ...DEFAULT_CONFIG };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  out.focusMinutes = clampNumber(
    raw.focusMinutes,
    LIMITS.focusMinutes.min,
    LIMITS.focusMinutes.max,
    DEFAULT_CONFIG.focusMinutes
  );
  out.breakMinutes = clampNumber(
    raw.breakMinutes,
    LIMITS.breakMinutes.min,
    LIMITS.breakMinutes.max,
    DEFAULT_CONFIG.breakMinutes
  );
  out.muteDuringFocus = asBoolean(raw.muteDuringFocus, DEFAULT_CONFIG.muteDuringFocus);
  out.notifyOnComplete = asBoolean(raw.notifyOnComplete, DEFAULT_CONFIG.notifyOnComplete);
  return out;
}

/** 增量合并：数字按范围收敛，布尔只接受布尔，脏字段一律忽略。 */
function mergeConfig(current, patch) {
  const base = normalizeConfig(current);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = { ...base };
  // patch 来自渲染进程：只接受真正的 number / boolean，字符串数字一律忽略。
  if (typeof patch.focusMinutes === 'number') {
    out.focusMinutes = clampNumber(
      patch.focusMinutes,
      LIMITS.focusMinutes.min,
      LIMITS.focusMinutes.max,
      base.focusMinutes
    );
  }
  if (typeof patch.breakMinutes === 'number') {
    out.breakMinutes = clampNumber(
      patch.breakMinutes,
      LIMITS.breakMinutes.min,
      LIMITS.breakMinutes.max,
      base.breakMinutes
    );
  }
  if (typeof patch.muteDuringFocus === 'boolean') out.muteDuringFocus = patch.muteDuringFocus;
  if (typeof patch.notifyOnComplete === 'boolean') out.notifyOnComplete = patch.notifyOnComplete;
  return out;
}

function configEqual(a, b) {
  const left = normalizeConfig(a);
  const right = normalizeConfig(b);
  return Object.keys(DEFAULT_CONFIG).every((key) => left[key] === right[key]);
}

/**
 * 最后 5 分钟提示的触发阈值。
 * 长时段（>= 10 分钟）就是 5 分钟；短时段收缩为一半，方便秒级实测闭环。
 */
function last5ThresholdMs(durationMs) {
  const duration = Number(durationMs);
  if (!Number.isFinite(duration) || duration <= 0) return LAST5_MS;
  return Math.min(LAST5_MS, Math.max(1, Math.floor(duration / 2)));
}

function emptyState(config) {
  const normalized = normalizeConfig(config);
  return {
    phase: PHASES.IDLE,
    startedAt: 0,
    endAt: 0,
    remainingMs: 0,
    durationMs: normalized.focusMinutes * MINUTE_MS,
    breakMs: normalized.breakMinutes * MINUTE_MS,
    completedCount: 0,
    last5Done: false,
    config: normalized,
  };
}

/** 读取磁盘状态时先做一次类型收敛，任何脏数据都不允许把计时器带进负数。 */
function normalizeState(raw) {
  const config = normalizeConfig(raw && raw.config);
  const base = emptyState(config);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return base;

  const phase = PHASE_LIST.includes(raw.phase) ? raw.phase : PHASES.IDLE;
  const durationMs = clampNumber(raw.durationMs, 0, LIMITS.durationMs.max, base.durationMs);
  const breakMs = clampNumber(raw.breakMs, 0, LIMITS.breakMinutes.max * MINUTE_MS, base.breakMs);
  const startedAt = clampNumber(raw.startedAt, 0, Number.MAX_SAFE_INTEGER, 0);
  const endAt = clampNumber(raw.endAt, 0, Number.MAX_SAFE_INTEGER, 0);
  const remainingMs = clampNumber(raw.remainingMs, 0, LIMITS.durationMs.max, 0);
  const completedCount = clampNumber(raw.completedCount, 0, 1000000, 0);

  if (phase === PHASES.FOCUSING || phase === PHASES.BREAKING) {
    // 没有 endAt 的“运行中”状态不可信，退回完成，避免空转。
    if (!endAt) {
      return {
        ...base,
        phase: PHASES.COMPLETED,
        durationMs,
        breakMs,
        startedAt,
        completedCount,
        last5Done: true,
      };
    }
    return {
      ...base,
      phase,
      durationMs,
      breakMs,
      startedAt,
      endAt,
      remainingMs,
      completedCount,
      last5Done: asBoolean(raw.last5Done, false),
    };
  }

  if (phase === PHASES.PAUSED) {
    if (remainingMs <= 0) {
      return { ...base, phase: PHASES.COMPLETED, durationMs, breakMs, startedAt, completedCount, last5Done: true };
    }
    return {
      ...base,
      phase,
      durationMs,
      breakMs,
      startedAt,
      endAt: 0,
      remainingMs,
      completedCount,
      last5Done: asBoolean(raw.last5Done, false),
    };
  }

  return {
    ...base,
    phase,
    durationMs,
    breakMs,
    completedCount,
    last5Done: asBoolean(raw.last5Done, false),
  };
}

function resolveDurationMs(value, fallbackMs) {
  const number = Number(value);
  if (Number.isFinite(number) && number >= LIMITS.durationMs.min) {
    return Math.round(Math.min(LIMITS.durationMs.max, number));
  }
  return Math.round(fallbackMs);
}

function resolveMinutesMs(minutes, fallbackMinutes, limits) {
  const number = Number(minutes);
  if (Number.isFinite(number) && number > 0) {
    const clamped = Math.min(limits.max, Math.max(limits.min, number));
    return Math.round(clamped * MINUTE_MS);
  }
  return Math.round(fallbackMinutes * MINUTE_MS);
}

function clampRemaining(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return number;
}

/**
 * 创建计时器。所有方法都接受可选 now（epoch ms），默认用注入时钟；
 * 单元测试直接传固定时间即可完全确定性地验证。
 */
function createFocusTimer(options = {}) {
  const configIn = options && typeof options === 'object' ? options : {};
  const clock =
    typeof configIn.now === 'function'
      ? configIn.now
      : typeof configIn.clock === 'function'
        ? configIn.clock
        : () => Date.now();

  let config = normalizeConfig(configIn.config);
  let state = emptyState(config);

  function timeOf(now) {
    const value = Number(typeof now === 'function' ? now() : now);
    return Number.isFinite(value) ? value : Number(clock());
  }

  function focusRemainingMs(time) {
    if (state.phase !== PHASES.FOCUSING && state.phase !== PHASES.BREAKING) {
      return clampRemaining(state.remainingMs);
    }
    return clampRemaining(state.endAt - time);
  }

  function getSnapshot(now) {
    const time = timeOf(now);
    const remainingMs = focusRemainingMs(time);
    const totalMs = state.phase === PHASES.BREAKING ? state.breakMs : state.durationMs;
    return {
      phase: state.phase,
      startedAt: state.startedAt,
      endAt: state.endAt,
      remainingMs,
      durationMs: state.durationMs,
      breakMs: state.breakMs,
      completedCount: state.completedCount,
      last5Done: !!state.last5Done,
      config: { ...config },
      totalMs,
      active: ENGAGED_PHASES.includes(state.phase),
      running: RUNNING_PHASES.includes(state.phase),
      progress:
        state.phase === PHASES.IDLE
          ? 0
          : totalMs > 0
            ? Math.min(1, Math.max(0, (totalMs - Math.min(remainingMs, totalMs)) / totalMs))
            : 0,
    };
  }

  function start(startOptions = {}) {
    const now = timeOf(startOptions.now);
    const durationMs = resolveDurationMs(
      startOptions.durationMs,
      resolveMinutesMs(startOptions.minutes, config.focusMinutes, LIMITS.focusMinutes)
    );
    state = {
      phase: PHASES.FOCUSING,
      startedAt: now,
      endAt: now + durationMs,
      remainingMs: durationMs,
      durationMs,
      breakMs: config.breakMinutes * MINUTE_MS,
      completedCount: state.completedCount,
      last5Done: false,
      config,
    };
    return getSnapshot(now);
  }

  function startBreak(breakOptions = {}) {
    const now = timeOf(breakOptions.now);
    const breakMs = resolveDurationMs(
      breakOptions.durationMs,
      resolveMinutesMs(breakOptions.minutes, config.breakMinutes, LIMITS.breakMinutes)
    );
    state = {
      // 单独发起的休息（长听提醒里的 rest_hint）没有专注时长，就把 durationMs 记为休息长度。
      phase: PHASES.BREAKING,
      startedAt: now,
      endAt: now + breakMs,
      remainingMs: breakMs,
      durationMs: state.durationMs || breakMs,
      breakMs,
      completedCount: state.completedCount,
      last5Done: false,
      config,
    };
    return getSnapshot(now);
  }

  function pause(now) {
    const time = timeOf(now);
    if (state.phase !== PHASES.FOCUSING) return getSnapshot(time);
    // 先按绝对时间算出剩余，再切阶段；否则 focusRemainingMs 会读到暂停后的旧值。
    const remainingMs = clampRemaining(state.endAt - time);
    state.phase = PHASES.PAUSED;
    state.remainingMs = remainingMs;
    state.endAt = 0;
    if (state.remainingMs <= 0) {
      // 已到期再按暂停：直接结算为完成，避免 0 时长暂停。
      state.phase = PHASES.COMPLETED;
      state.last5Done = true;
      state.completedCount += 1;
    }
    return getSnapshot(time);
  }

  function resume(now) {
    const time = timeOf(now);
    if (state.phase !== PHASES.PAUSED || state.remainingMs <= 0) return getSnapshot(time);
    state.phase = PHASES.FOCUSING;
    state.startedAt = time;
    state.endAt = time + state.remainingMs;
    return getSnapshot(time);
  }

  function stop(now) {
    const time = timeOf(now);
    state = {
      ...emptyState(config),
      completedCount: state.completedCount,
      config,
    };
    return getSnapshot(time);
  }

  /**
   * 推进一秒。返回本次产生的事件，主进程据此触发通知 / 桌宠表演。
   * idle / paused / completed 不改变任何时间，也不会产生事件。
   */
  function tick(now) {
    const time = timeOf(now);
    const events = [];

    if (state.phase === PHASES.FOCUSING) {
      const remainingMs = focusRemainingMs(time);
      state.remainingMs = remainingMs;
      const threshold = last5ThresholdMs(state.durationMs);
      if (!state.last5Done && remainingMs > 0 && remainingMs <= threshold) {
        state.last5Done = true;
        events.push({ type: 'last5', remainingMs, thresholdMs: threshold });
      }
      if (remainingMs <= 0) {
        state.completedCount += 1;
        state.remainingMs = 0;
        state.last5Done = true;
        events.push({ type: 'focus-complete', completedCount: state.completedCount });
        if (state.breakMs > 0) {
          state.phase = PHASES.BREAKING;
          state.startedAt = time;
          state.endAt = time + state.breakMs;
          state.remainingMs = state.breakMs;
          events.push({ type: 'break-start', breakMs: state.breakMs });
        } else {
          state.phase = PHASES.COMPLETED;
          state.startedAt = 0;
          state.endAt = 0;
        }
      }
    } else if (state.phase === PHASES.BREAKING) {
      const remainingMs = focusRemainingMs(time);
      state.remainingMs = remainingMs;
      if (remainingMs <= 0) {
        state.phase = PHASES.COMPLETED;
        state.remainingMs = 0;
        state.startedAt = 0;
        state.endAt = 0;
        events.push({ type: 'break-complete' });
      }
    }

    return {
      changed: events.length > 0,
      events,
      snapshot: getSnapshot(time),
    };
  }

  /**
   * 断电 / 重启恢复。
   *  - focusing / breaking 未到期：保留 endAt 无缝续跑；
   *  - 已到期：结算为 completed，专注场次 completedCount +1，绝不出现负数；
   *  - paused：保留剩余时间，等待用户继续。
   */
  function restore(raw, now) {
    const time = timeOf(now);
    const restored = normalizeState(raw);
    config = restored.config;

    if (restored.phase === PHASES.FOCUSING || restored.phase === PHASES.BREAKING) {
      const remainingMs = clampRemaining(restored.endAt - time);
      if (remainingMs <= 0) {
        const expiredPhase = restored.phase;
        state = {
          ...emptyState(config),
          phase: PHASES.COMPLETED,
          durationMs: restored.durationMs,
          breakMs: restored.breakMs,
          startedAt: 0,
          endAt: 0,
          remainingMs: 0,
          completedCount:
            restored.completedCount + (expiredPhase === PHASES.FOCUSING ? 1 : 0),
          last5Done: true,
          config,
        };
        return {
          restored: true,
          expired: true,
          expiredPhase,
          recovered: 'completed',
          events: [{ type: 'expired', phase: expiredPhase }],
          snapshot: getSnapshot(time),
        };
      }
      state = {
        ...restored,
        phase: restored.phase,
        remainingMs,
        config,
      };
      return {
        restored: true,
        expired: false,
        expiredPhase: '',
        recovered: restored.phase,
        events: [{ type: 'resumed', phase: restored.phase }],
        snapshot: getSnapshot(time),
      };
    }

    state = { ...restored, config };
    return {
      restored: true,
      expired: false,
      expiredPhase: '',
      recovered: restored.phase,
      events: [],
      snapshot: getSnapshot(time),
    };
  }

  function setConfig(patch) {
    config = mergeConfig(config, patch);
    state.config = config;
    if (state.phase === PHASES.IDLE || state.phase === PHASES.COMPLETED) {
      state.durationMs = config.focusMinutes * MINUTE_MS;
      state.breakMs = config.breakMinutes * MINUTE_MS;
    } else if (state.phase === PHASES.FOCUSING || state.phase === PHASES.PAUSED) {
      // 进行中的专注不改时长；只让接下来的休息使用新设置。
      state.breakMs = config.breakMinutes * MINUTE_MS;
    }
    return { ...config };
  }

  function getConfig() {
    return { ...config };
  }

  function getPhase() {
    return state.phase;
  }

  function serialize(now) {
    const snapshot = getSnapshot(now);
    return {
      phase: snapshot.phase,
      startedAt: snapshot.startedAt,
      endAt: snapshot.endAt,
      remainingMs: snapshot.remainingMs,
      durationMs: snapshot.durationMs,
      breakMs: snapshot.breakMs,
      completedCount: snapshot.completedCount,
      last5Done: snapshot.last5Done,
      config: { ...config },
      savedAt: timeOf(now),
    };
  }

  return {
    start,
    startBreak,
    pause,
    resume,
    stop,
    tick,
    restore,
    setConfig,
    getConfig,
    getPhase,
    getSnapshot,
    serialize,
    isRunning: () => RUNNING_PHASES.includes(state.phase),
    isEngaged: () => ENGAGED_PHASES.includes(state.phase),
  };
}

// ---------------------------------------------------------------- persistence

function focusStatePath(dir) {
  const target = String(dir || '');
  if (/focus-state\.json$/i.test(target)) return target;
  return path.join(target, STATE_FILE);
}

/** 原子写入：先写临时文件，再 rename 覆盖目标文件。 */
function writeFocusState(file, data) {
  const target = focusStatePath(file);
  const dir = path.dirname(target);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = target + '.tmp';
  const json = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmp, json, 'utf8');
  fs.renameSync(tmp, target);
  return target;
}

/** 读取失败 / 文件损坏时返回 null，由调用方按全新状态处理。 */
function readFocusState(file) {
  const target = focusStatePath(file);
  try {
    const raw = fs.readFileSync(target, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

class FocusStore {
  constructor(dir) {
    this.file = focusStatePath(dir);
  }

  read() {
    return readFocusState(this.file);
  }

  save(timerOrState) {
    const data =
      timerOrState && typeof timerOrState.serialize === 'function'
        ? timerOrState.serialize()
        : timerOrState;
    return writeFocusState(this.file, data);
  }

  exists() {
    try {
      return fs.statSync(this.file).isFile();
    } catch {
      return false;
    }
  }
}

module.exports = {
  MINUTE_MS,
  LAST5_MS,
  PHASES,
  PHASE_LIST,
  RUNNING_PHASES,
  ENGAGED_PHASES,
  PRESET_MINUTES,
  DEFAULT_CONFIG,
  LIMITS,
  STATE_FILE,
  normalizeConfig,
  mergeConfig,
  configEqual,
  last5ThresholdMs,
  normalizeState,
  createFocusTimer,
  focusStatePath,
  writeFocusState,
  readFocusState,
  FocusStore,
};