'use strict';

/**
 * LumiMusic 系统常驻能力内核（Phase 4）。
 *
 * 这一层刻意不 require('electron')：全局快捷键、通知门控、开机自启与设置
 * 规范化全部以“依赖注入 + 纯函数”实现。主进程负责把 Electron 的
 * globalShortcut / Notification / app 传进来，单元测试则传入假对象，
 * 因此这里的行为可以被 node --test 直接覆盖，不需要真的启动 Electron。
 */

// ---------------------------------------------------------------- 全局快捷键

/**
 * 默认的 4 组全局快捷键。
 * accelerator 使用 Electron 的 CommandOrControl 语义，Windows / macOS 共用一套定义。
 */
const SHORTCUTS = Object.freeze([
  Object.freeze({
    id: 'play-pause',
    accelerator: 'CommandOrControl+Alt+Space',
    action: 'toggle',
    label: '播放 / 暂停',
    description: '在任意应用中播放或暂停当前歌曲',
  }),
  Object.freeze({
    id: 'prev-track',
    accelerator: 'CommandOrControl+Alt+Left',
    action: 'prev',
    label: '上一首',
    description: '在任意应用中切到上一首',
  }),
  Object.freeze({
    id: 'next-track',
    accelerator: 'CommandOrControl+Alt+Right',
    action: 'next',
    label: '下一首',
    description: '在任意应用中切到下一首',
  }),
  Object.freeze({
    id: 'toggle-pet',
    accelerator: 'CommandOrControl+Alt+H',
    action: 'toggle-pet',
    label: '显示 / 隐藏桌面宠物',
    description: '随时把桌面宠物 Lumi 收起或叫回来',
  }),
]);

/**
 * Phase 7 的可选快捷键：只用于唤起「跟 Lumi 说一句」。
 * 它不在上面 4 个核心快捷键里，由主进程按 settings.globalShortcutsEnabled
 * 单独尝试注册，被占用时静默降级（不写进核心快捷键状态表）。
 */
const COMPANION_SHORTCUT = Object.freeze({
  id: 'companion-input',
  accelerator: 'CommandOrControl+Alt+L',
  label: '跟 Lumi 说一句',
});

/** 允许从快捷键派发的动作集合；主进程据此白名单转发，避免任意字符串穿透。 */
const SHORTCUT_ACTIONS = Object.freeze(SHORTCUTS.map((item) => item.action));

/** 快捷键注册结果里 skipped 的取值，渲染层据此显示不同徽章。 */
const SHORTCUT_SKIP_REASONS = Object.freeze({
  DISABLED: 'disabled',
  SNAPSHOT: 'snapshot',
  UNSUPPORTED: 'unsupported',
});

function copyShortcutDef(def) {
  return {
    id: def.id,
    accelerator: def.accelerator,
    action: def.action,
    label: def.label,
    description: def.description,
  };
}

function shortcutDefinitions() {
  return SHORTCUTS.map(copyShortcutDef);
}

function shortcutStatus(def, extra = {}) {
  return {
    ...copyShortcutDef(def),
    registered: false,
    conflict: false,
    skipped: '',
    reason: '',
    ...extra,
  };
}

/**
 * 创建可测试的全局快捷键注册器。
 *
 * @param {object} options
 * @param {object} options.globalShortcut Electron globalShortcut（或同形状替身）
 * @param {boolean} options.isSnapshot --snapshot 模式下不抢占系统快捷键
 * @param {(action: string, def: object) => void} options.onTrigger 命中回调
 */
function createShortcutRegistry({ globalShortcut = null, isSnapshot = false, onTrigger = null } = {}) {
  const statuses = [];
  const active = new Set();
  const trigger = typeof onTrigger === 'function' ? onTrigger : () => {};

  function snapshotStatuses() {
    return statuses.map((item) => ({ ...item }));
  }

  /** 只注销本注册器自己成功注册的 accelerator，不误伤其他模块。 */
  function release() {
    if (!globalShortcut || typeof globalShortcut.unregister !== 'function') {
      active.clear();
      return;
    }
    for (const accelerator of active) {
      try {
        globalShortcut.unregister(accelerator);
      } catch {
        /* 注销失败不应影响退出流程 */
      }
    }
    active.clear();
  }

  function register({ settings } = {}) {
    release();
    statuses.length = 0;

    const normalized = normalizeSettings(settings);
    if (!globalShortcut || typeof globalShortcut.register !== 'function') {
      for (const def of SHORTCUTS) {
        statuses.push(shortcutStatus(def, { skipped: SHORTCUT_SKIP_REASONS.UNSUPPORTED }));
      }
      return snapshotStatuses();
    }

    const skip = isSnapshot
      ? SHORTCUT_SKIP_REASONS.SNAPSHOT
      : normalized.globalShortcutsEnabled
        ? ''
        : SHORTCUT_SKIP_REASONS.DISABLED;

    if (skip) {
      for (const def of SHORTCUTS) statuses.push(shortcutStatus(def, { skipped: skip }));
      return snapshotStatuses();
    }

    for (const def of SHORTCUTS) {
      let registered = false;
      let conflict = false;
      let reason = '';

      try {
        // Electron 在快捷键已被其他软件占用时返回 false，而不是抛错。
        const result = globalShortcut.register(def.accelerator, () => {
          try {
            trigger(def.action, copyShortcutDef(def));
          } catch (err) {
            // 回调里的异常绝不能冒泡到 Electron 的事件循环。
            console.warn('[system-shell] shortcut handler failed:', err && err.message ? err.message : err);
          }
        });
        registered = result !== false;
        if (!registered) {
          conflict = true;
          reason = 'occupied';
        }
      } catch (err) {
        registered = false;
        conflict = true;
        reason = err && err.message ? String(err.message) : 'register-error';
      }

      // 有些平台/版本 register 返回 true 但实际没有生效，二次确认一次。
      if (registered && typeof globalShortcut.isRegistered === 'function') {
        try {
          if (globalShortcut.isRegistered(def.accelerator) === false) {
            registered = false;
            conflict = true;
            reason = 'verification-failed';
          }
        } catch {
          /* 验证接口异常时以 register 结果为准 */
        }
      }

      if (!registered) {
        // 冲突时清掉可能残留的半注册状态，避免后续重试被自己占用。
        try {
          if (typeof globalShortcut.unregister === 'function') globalShortcut.unregister(def.accelerator);
        } catch {
          /* ignore */
        }
      } else {
        active.add(def.accelerator);
      }

      statuses.push(shortcutStatus(def, { registered, conflict, reason }));
    }

    return snapshotStatuses();
  }

  return {
    register,
    release,
    getStatuses: snapshotStatuses,
    get activeAccelerators() {
      return Array.from(active);
    },
  };
}

// ---------------------------------------------------------------- 设置项

/** 新增设置项的默认值；false/true 均为产品默认，与设置页初始勾选一致。 */
const DEFAULT_SETTINGS = Object.freeze({
  globalShortcutsEnabled: true,
  autoLaunch: false,
  dnd: false,
  notificationsEnabled: true,
  // 切歌通知默认关闭：听歌时最容易被系统弹窗打扰。
  notifyTrack: false,
  notifyFocus: true,
  notifyLateNight: true,
  // Phase 7：桌面歌词独立窗、穿透锁定、全屏抑制、语音朗读与可选的模型对话。
  desktopLyrics: false,
  lyricsClickThrough: true,
  fullscreenSuppress: true,
  voiceEnabled: false,
  voiceInputEnabled: false,
  companionAiEnabled: false,
  // Prefer a supplied .lrc; ordinary network lookup remains optional.
  // The legacy model reconstruction option is retired, including old saved true values.
  lyricsAutoFetch: true,
  lyricsAiGenerate: false,
  // Phase 8：联网搜索默认开启（免 Key 公开检索），模型原生联网参数默认关闭。
  webSearchEnabled: true,
  companionNativeSearch: false,
  // 包 B：桌面漫步（屏幕底部来回穿梭）与机器人轻拟声音效，默认都开着。
  // 深夜 / 免打扰 / 专注 / 全屏抑制仍会各自静默，开关只代表用户意愿。
  patrolEnabled: false,
  sfxEnabled: true,
});

const SETTINGS_KEYS = Object.freeze(Object.keys(DEFAULT_SETTINGS));

function asBooleanOr(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/** 把任意来源（旧 state.json、渲染进程 patch）的配置收敛成稳定的布尔字段。 */
function normalizeSettings(raw) {
  const out = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of SETTINGS_KEYS) {
    out[key] = ['patrolEnabled','lyricsAiGenerate'].includes(key) ? false : asBooleanOr(raw[key], DEFAULT_SETTINGS[key]);
  }
  return out;
}

/** 增量合并：只接受布尔值，非布尔字段一律忽略，避免脏数据覆盖默认值。 */
function mergeSettings(current, patch) {
  const base = normalizeSettings(current);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = { ...base };
  for (const key of SETTINGS_KEYS) {
    if (!['patrolEnabled','lyricsAiGenerate'].includes(key) && typeof patch[key] === 'boolean') out[key] = patch[key];
  }
  return out;
}

/** 两个设置对象在规范化后是否完全一致（用于避免无意义的托盘重建 / 快捷键重注册）。 */
function settingsEqual(a, b) {
  const left = normalizeSettings(a);
  const right = normalizeSettings(b);
  return SETTINGS_KEYS.every((key) => left[key] === right[key]);
}

// ---------------------------------------------------------------- 通知门控

const NOTIFICATION_KINDS = Object.freeze({
  track: Object.freeze({ label: '切歌通知', settingKey: 'notifyTrack', focusSuppressed: true }),
  focus: Object.freeze({ label: '专注提醒', settingKey: 'notifyFocus', focusSuppressed: false }),
  late_night: Object.freeze({ label: '深夜提醒', settingKey: 'notifyLateNight', focusSuppressed: false }),
  system: Object.freeze({ label: '状态提示', settingKey: '', focusSuppressed: false }),
});

/** 同一类型通知的最短间隔：3 秒内不重复弹窗。 */
const NOTIFICATION_COOLDOWN_MS = 3000;

const NOTIFICATION_REASONS = Object.freeze({
  OK: 'ok',
  UNKNOWN_KIND: 'unknown-kind',
  DISABLED: 'disabled',
  DND: 'dnd',
  KIND_DISABLED: 'kind-disabled',
  MAIN_FOCUSED: 'main-focused',
  COOLDOWN: 'cooldown',
});

/**
 * 纯函数版通知决策：不持有状态，冷却时间由调用方传入（lastAt）。
 * 返回结构化的 decision，便于 UI 反馈“为什么没弹”。
 */
function evaluateNotification({
  kind,
  settings,
  isMainFocused = false,
  now = Date.now(),
  lastAt = null,
  cooldownMs = NOTIFICATION_COOLDOWN_MS,
} = {}) {
  const meta = NOTIFICATION_KINDS[kind];
  const normalized = normalizeSettings(settings);
  if (!meta) return { notify: false, kind: String(kind), reason: NOTIFICATION_REASONS.UNKNOWN_KIND };
  if (!normalized.notificationsEnabled) return { notify: false, kind, reason: NOTIFICATION_REASONS.DISABLED };
  if (normalized.dnd) return { notify: false, kind, reason: NOTIFICATION_REASONS.DND };
  if (meta.settingKey && normalized[meta.settingKey] !== true) {
    return { notify: false, kind, reason: NOTIFICATION_REASONS.KIND_DISABLED };
  }
  // 切歌通知：主播放器正被用户盯着看时再弹窗纯属噪音。
  if (meta.focusSuppressed && isMainFocused) {
    return { notify: false, kind, reason: NOTIFICATION_REASONS.MAIN_FOCUSED };
  }
  if (Number.isFinite(lastAt) && Number.isFinite(now)) {
    const elapsed = now - lastAt;
    if (elapsed >= 0 && elapsed < cooldownMs) {
      return {
        notify: false,
        kind,
        reason: NOTIFICATION_REASONS.COOLDOWN,
        retryInMs: Math.max(0, cooldownMs - elapsed),
      };
    }
  }
  return { notify: true, kind, reason: NOTIFICATION_REASONS.OK };
}

/**
 * 有状态的策略器：内部按通知类型记录上次弹出时间，实现“同类型 ≥ 3s”冷却。
 * 主进程持有一个实例；测试可以独立创建，互不影响。
 */
function createNotificationPolicy({ cooldownMs = NOTIFICATION_COOLDOWN_MS } = {}) {
  const lastAtByKind = new Map();
  const policy = {
    cooldownMs,
    lastDecision: { notify: false, kind: '', reason: 'idle' },
    shouldNotify(args = {}) {
      const kind = typeof args.kind === 'string' ? args.kind : '';
      const now = Number.isFinite(args.now) ? args.now : Date.now();
      const decision = evaluateNotification({
        kind,
        settings: args.settings,
        isMainFocused: !!args.isMainFocused,
        now,
        lastAt: lastAtByKind.has(kind) ? lastAtByKind.get(kind) : null,
        cooldownMs,
      });
      if (decision.notify) lastAtByKind.set(kind, now);
      policy.lastDecision = decision;
      return decision.notify;
    },
    /** 清掉冷却记录；传入 kind 只清一类。 */
    reset(kind) {
      if (typeof kind === 'string') lastAtByKind.delete(kind);
      else lastAtByKind.clear();
    },
    lastNotifiedAt(kind) {
      return lastAtByKind.has(kind) ? lastAtByKind.get(kind) : null;
    },
  };
  return policy;
}

/** 模块级默认策略器，供只需要“一次判定”的调用方使用。 */
const defaultNotificationPolicy = createNotificationPolicy();

function shouldNotify(args = {}) {
  return defaultNotificationPolicy.shouldNotify(args);
}

// ---------------------------------------------------------------- 开机自启

/**
 * 计算自启计划：开发态只持久化开关，不碰 Windows 注册表 / macOS 登录项。
 */
function resolveAutoLaunch({ enabled = false, isPackaged = false } = {}) {
  const desired = enabled === true;
  const packaged = isPackaged === true;
  return {
    enabled: desired,
    isPackaged: packaged,
    applied: false,
    mode: packaged ? 'packaged' : 'development',
    note: packaged
      ? desired
        ? '已写入系统开机启动项'
        : '已从系统开机启动项移除'
      : '开发态仅保存开关；打包安装版将写入系统开机启动项',
  };
}

/**
 * 应用自启设置。仅在 app.isPackaged === true 时调用系统 API；
 * 任何系统级异常都被吞掉并记录在返回值里，绝不影响启动流程。
 */
function applyAutoLaunch({ app = null, enabled = false, isPackaged = false, platform = process.platform } = {}) {
  const plan = resolveAutoLaunch({ enabled, isPackaged });
  if (!plan.isPackaged) return plan;
  if (!app || typeof app.setLoginItemSettings !== 'function') {
    return { ...plan, error: 'unsupported' };
  }
  try {
    const options = { openAtLogin: plan.enabled };
    if (platform === 'darwin') options.openAsHidden = false;
    app.setLoginItemSettings(options);
    plan.applied = true;
    return plan;
  } catch (err) {
    return { ...plan, error: err && err.message ? String(err.message) : 'set-login-item-failed' };
  }
}

/** 读取系统真实自启状态；开发态直接返回计划值，不查询系统。 */
function readAutoLaunch({ app = null, isPackaged = false } = {}) {
  const plan = resolveAutoLaunch({ enabled: false, isPackaged });
  if (!plan.isPackaged) return plan;
  if (!app || typeof app.getLoginItemSettings !== 'function') {
    return { ...plan, error: 'unsupported' };
  }
  try {
    const info = app.getLoginItemSettings();
    return { ...plan, enabled: !!(info && info.openAtLogin), applied: true };
  } catch {
    return { ...plan, error: 'unreadable' };
  }
}

module.exports = {
  SHORTCUTS,
  SHORTCUT_ACTIONS,
  SHORTCUT_SKIP_REASONS,
  COMPANION_SHORTCUT,
  shortcutDefinitions,
  createShortcutRegistry,
  DEFAULT_SETTINGS,
  SETTINGS_KEYS,
  normalizeSettings,
  mergeSettings,
  settingsEqual,
  NOTIFICATION_KINDS,
  NOTIFICATION_COOLDOWN_MS,
  NOTIFICATION_REASONS,
  evaluateNotification,
  createNotificationPolicy,
  shouldNotify,
  resolveAutoLaunch,
  applyAutoLaunch,
  readAutoLaunch,
};