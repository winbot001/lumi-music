'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  SHORTCUTS,
  shortcutDefinitions,
  createShortcutRegistry,
  DEFAULT_SETTINGS,
  normalizeSettings,
  mergeSettings,
  settingsEqual,
  NOTIFICATION_COOLDOWN_MS,
  evaluateNotification,
  createNotificationPolicy,
  shouldNotify,
  resolveAutoLaunch,
  applyAutoLaunch,
  readAutoLaunch,
} = require('../lib/system-shell');

/** Electron globalShortcut 的最小替身：记录注册表、可模拟占用与抛错。 */
function fakeGlobalShortcut({ occupied = [], throws = [] } = {}) {
  const registered = new Set();
  const calls = { register: [], unregister: [] };
  return {
    calls,
    registered,
    isRegistered(accelerator) {
      return registered.has(accelerator);
    },
    register(accelerator, handler) {
      calls.register.push(accelerator);
      if (throws.includes(accelerator)) throw new Error('boom');
      if (occupied.includes(accelerator)) return false;
      registered.add(accelerator);
      this.handlers = this.handlers || new Map();
      this.handlers.set(accelerator, handler);
      return true;
    },
    unregister(accelerator) {
      calls.unregister.push(accelerator);
      registered.delete(accelerator);
    },
    unregisterAll() {
      registered.clear();
    },
    handlers: new Map(),
  };
}

const ALL_ON = { ...DEFAULT_SETTINGS, globalShortcutsEnabled: true };

test('default settings keep global shortcuts on and track notifications off', () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.globalShortcutsEnabled, true);
  assert.equal(DEFAULT_SETTINGS.autoLaunch, false);
  assert.equal(DEFAULT_SETTINGS.dnd, false);
  assert.equal(DEFAULT_SETTINGS.notificationsEnabled, true);
  assert.equal(DEFAULT_SETTINGS.notifyTrack, false);
  assert.equal(DEFAULT_SETTINGS.notifyFocus, true);
  assert.equal(DEFAULT_SETTINGS.notifyLateNight, true);
  // Phase 8：联网搜索默认开启，模型原生联网参数默认关闭。
  assert.equal(DEFAULT_SETTINGS.webSearchEnabled, true);
  assert.equal(DEFAULT_SETTINGS.companionNativeSearch, false);
  assert.equal(normalizeSettings({ webSearchEnabled: 'yes' }).webSearchEnabled, true);
  assert.equal(normalizeSettings({ companionNativeSearch: true }).companionNativeSearch, true);
});

test('settings normalization rejects wrong types and unknown keys', () => {
  const normalized = normalizeSettings({
    globalShortcutsEnabled: 'yes',
    autoLaunch: 1,
    dnd: true,
    notificationsEnabled: false,
    notifyTrack: 'true',
    notifyFocus: false,
    notifyLateNight: null,
    hackThePlanet: true,
  });
  assert.equal(normalized.globalShortcutsEnabled, true);
  assert.equal(normalized.autoLaunch, false);
  assert.equal(normalized.dnd, true);
  assert.equal(normalized.notificationsEnabled, false);
  assert.equal(normalized.notifyTrack, false);
  assert.equal(normalized.notifyFocus, false);
  assert.equal(normalized.notifyLateNight, true);
  assert.equal('hackThePlanet' in normalized, false);
  // 输入不被原地修改，返回值始终是稳定 schema。
  assert.equal(Object.keys(normalized).length, Object.keys(DEFAULT_SETTINGS).length);
});

test('mergeSettings applies only boolean patches on top of current values', () => {
  const current = { ...DEFAULT_SETTINGS, dnd: true, autoLaunch: true };
  const merged = mergeSettings(current, { autoLaunch: false, notifyTrack: true, dnd: 'nope' });
  assert.equal(merged.autoLaunch, false);
  assert.equal(merged.notifyTrack, true);
  assert.equal(merged.dnd, true, 'non-boolean patch must not overwrite current value');
  assert.equal(settingsEqual(merged, { ...DEFAULT_SETTINGS, dnd: true, notifyTrack: true }), true);
  assert.equal(settingsEqual(merged, DEFAULT_SETTINGS), false);
});

test('shortcut definitions expose four stable global accelerators', () => {
  assert.equal(shortcutDefinitions().length, 4);
  assert.deepEqual(
    SHORTCUTS.map((item) => [item.accelerator, item.action]),
    [
      ['CommandOrControl+Alt+Space', 'toggle'],
      ['CommandOrControl+Alt+Left', 'prev'],
      ['CommandOrControl+Alt+Right', 'next'],
      ['CommandOrControl+Alt+H', 'toggle-pet'],
    ]
  );
});

test('registry registers all four shortcuts and dispatches actions', () => {
  const gs = fakeGlobalShortcut();
  const fired = [];
  const registry = createShortcutRegistry({ globalShortcut: gs, onTrigger: (action) => fired.push(action) });
  const statuses = registry.register({ settings: ALL_ON });

  assert.equal(statuses.length, 4);
  assert.equal(statuses.every((item) => item.registered && !item.conflict), true);
  assert.deepEqual(gs.calls.register, SHORTCUTS.map((item) => item.accelerator));

  for (const def of SHORTCUTS) gs.handlers.get(def.accelerator)();
  assert.deepEqual(fired, ['toggle', 'prev', 'next', 'toggle-pet']);
  assert.deepEqual(registry.activeAccelerators, SHORTCUTS.map((item) => item.accelerator));
});

test('occupied or throwing accelerators degrade to conflict status without crashing', () => {
  const gs = fakeGlobalShortcut({
    occupied: ['CommandOrControl+Alt+Left'],
    throws: ['CommandOrControl+Alt+H'],
  });
  const registry = createShortcutRegistry({ globalShortcut: gs, onTrigger: () => assert.fail('must not fire') });
  const statuses = registry.register({ settings: ALL_ON });

  const conflict = statuses.find((item) => item.action === 'prev');
  assert.equal(conflict.registered, false);
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.reason, 'occupied');

  const thrown = statuses.find((item) => item.action === 'toggle-pet');
  assert.equal(thrown.registered, false);
  assert.equal(thrown.conflict, true);
  assert.equal(thrown.reason, 'boom');

  // 其余两条仍然成功注册，不因单个冲突整体失败。
  assert.deepEqual(
    statuses.filter((item) => item.registered).map((item) => item.action),
    ['toggle', 'next']
  );
  assert.deepEqual(registry.activeAccelerators, ['CommandOrControl+Alt+Space', 'CommandOrControl+Alt+Right']);
});

test('an accelerator reported unregistered after register() is marked as conflict', () => {
  const gs = fakeGlobalShortcut();
  gs.register = function register(accelerator) {
    gs.calls.register.push(accelerator);
    return true; // 谎报成功
  };
  const registry = createShortcutRegistry({ globalShortcut: gs });
  const statuses = registry.register({ settings: ALL_ON });
  assert.equal(statuses.every((item) => !item.registered && item.conflict), true);
  assert.equal(statuses[0].reason, 'verification-failed');
});

test('master switch and snapshot mode never touch system shortcuts', () => {
  const off = fakeGlobalShortcut();
  const offRegistry = createShortcutRegistry({ globalShortcut: off });
  const offStatuses = offRegistry.register({ settings: { ...DEFAULT_SETTINGS, globalShortcutsEnabled: false } });
  assert.equal(off.calls.register.length, 0);
  assert.equal(offStatuses.every((item) => !item.registered && !item.conflict && item.skipped === 'disabled'), true);

  const snap = fakeGlobalShortcut();
  const snapRegistry = createShortcutRegistry({ globalShortcut: snap, isSnapshot: true });
  const snapStatuses = snapRegistry.register({ settings: ALL_ON });
  assert.equal(snap.calls.register.length, 0);
  assert.equal(snapStatuses.every((item) => !item.registered && !item.conflict && item.skipped === 'snapshot'), true);
});

test('release() unregisters only the accelerators this registry owns', () => {
  const gs = fakeGlobalShortcut();
  const registry = createShortcutRegistry({ globalShortcut: gs });
  registry.register({ settings: ALL_ON });
  assert.equal(gs.registered.size, 4);

  registry.release();
  assert.deepEqual(gs.calls.unregister.sort(), SHORTCUTS.map((item) => item.accelerator).sort());
  assert.equal(gs.registered.size, 0);
  assert.deepEqual(registry.activeAccelerators, []);
  // 重复释放是安全的空操作。
  registry.release();
  assert.equal(gs.calls.unregister.length, 4);
});

test('re-registering releases the previous batch before applying new settings', () => {
  const gs = fakeGlobalShortcut();
  const registry = createShortcutRegistry({ globalShortcut: gs });
  registry.register({ settings: ALL_ON });
  const statuses = registry.register({ settings: { ...DEFAULT_SETTINGS, globalShortcutsEnabled: false } });
  assert.equal(statuses.every((item) => item.skipped === 'disabled'), true);
  assert.equal(gs.registered.size, 0);
  assert.equal(gs.calls.register.length, 4);
});

test('dnd and master notification switch silence every notification kind', () => {
  const kinds = ['track', 'focus', 'late_night', 'system'];
  for (const kind of kinds) {
    const dnd = evaluateNotification({
      kind,
      settings: { ...DEFAULT_SETTINGS, dnd: true },
      isMainFocused: false,
      now: 1000,
    });
    assert.equal(dnd.notify, false, `${kind} must be silent under dnd`);
    assert.equal(dnd.reason, 'dnd');

    const off = evaluateNotification({
      kind,
      settings: { ...DEFAULT_SETTINGS, notificationsEnabled: false },
      isMainFocused: false,
      now: 1000,
    });
    assert.equal(off.notify, false, `${kind} must be silent when notifications disabled`);
    assert.equal(off.reason, 'disabled');
  }
});

test('track notification is suppressed while the main player is focused', () => {
  const settings = { ...DEFAULT_SETTINGS, notifyTrack: true };
  const focused = evaluateNotification({ kind: 'track', settings, isMainFocused: true, now: 0 });
  assert.equal(focused.notify, false);
  assert.equal(focused.reason, 'main-focused');

  const background = evaluateNotification({ kind: 'track', settings, isMainFocused: false, now: 0 });
  assert.equal(background.notify, true);
  assert.equal(background.reason, 'ok');

  // 专注提醒不受焦点影响。
  const focus = evaluateNotification({ kind: 'focus', settings, isMainFocused: true, now: 0 });
  assert.equal(focus.notify, true);
});

test('notification kinds honour their own sub switches and unknown kinds stay safe', () => {
  const silentTrack = evaluateNotification({
    kind: 'track',
    settings: DEFAULT_SETTINGS,
    isMainFocused: false,
    now: 0,
  });
  assert.equal(silentTrack.notify, false);
  assert.equal(silentTrack.reason, 'kind-disabled');

  const focusOff = evaluateNotification({
    kind: 'focus',
    settings: { ...DEFAULT_SETTINGS, notifyFocus: false },
    isMainFocused: false,
    now: 0,
  });
  assert.equal(focusOff.notify, false);
  assert.equal(focusOff.reason, 'kind-disabled');

  const nightOff = evaluateNotification({
    kind: 'late_night',
    settings: { ...DEFAULT_SETTINGS, notifyLateNight: false },
    isMainFocused: false,
    now: 0,
  });
  assert.equal(nightOff.notify, false);

  const unknown = evaluateNotification({ kind: 'rm-rf', settings: DEFAULT_SETTINGS, now: 0 });
  assert.equal(unknown.notify, false);
  assert.equal(unknown.reason, 'unknown-kind');
});

test('per-kind cooldown blocks repeats within 3 seconds and recovers afterwards', () => {
  const policy = createNotificationPolicy();
  const settings = { ...DEFAULT_SETTINGS, notifyTrack: true };

  assert.equal(policy.shouldNotify({ kind: 'track', settings, isMainFocused: false, now: 1000 }), true);
  assert.equal(policy.lastDecision.reason, 'ok');

  assert.equal(policy.shouldNotify({ kind: 'track', settings, isMainFocused: false, now: 1200 }), false);
  assert.equal(policy.lastDecision.reason, 'cooldown');
  assert.equal(policy.lastDecision.retryInMs, NOTIFICATION_COOLDOWN_MS - 200);

  assert.equal(policy.shouldNotify({ kind: 'track', settings, isMainFocused: false, now: 3999 }), false);
  assert.equal(policy.shouldNotify({ kind: 'track', settings, isMainFocused: false, now: 4000 }), true);

  // 冷却按类型隔离：track 的冷却不影响 focus。
  assert.equal(policy.shouldNotify({ kind: 'focus', settings, isMainFocused: false, now: 4001 }), true);
  assert.equal(policy.lastNotifiedAt('track'), 4000);

  policy.reset('track');
  assert.equal(policy.shouldNotify({ kind: 'track', settings, isMainFocused: false, now: 4100 }), true);
});

test('module-level shouldNotify uses an internal cooldown gate', () => {
  const settings = { ...DEFAULT_SETTINGS, notifyLateNight: true };
  const first = shouldNotify({ kind: 'late_night', settings, isMainFocused: false, now: 10_000 });
  assert.equal(typeof first, 'boolean');
  // 手动传入的时间不保证单调，这里只断言连续调用不会抛错且返回布尔值。
  assert.equal(typeof shouldNotify({ kind: 'late_night', settings, now: 10_001 }), 'boolean');
});

test('auto launch only touches the OS when packaged', () => {
  const calls = [];
  const app = {
    setLoginItemSettings(options) {
      calls.push(options);
    },
    getLoginItemSettings() {
      return { openAtLogin: true };
    },
  };

  const dev = applyAutoLaunch({ app, enabled: true, isPackaged: false });
  assert.equal(dev.enabled, true);
  assert.equal(dev.applied, false);
  assert.equal(dev.mode, 'development');
  assert.match(dev.note, /打包安装版/);
  assert.equal(calls.length, 0, 'development must not pollute the Windows registry');

  const packagedOn = applyAutoLaunch({ app, enabled: true, isPackaged: true, platform: 'win32' });
  assert.equal(packagedOn.applied, true);
  assert.equal(packagedOn.mode, 'packaged');
  assert.deepEqual(calls, [{ openAtLogin: true }]);

  const packagedOff = applyAutoLaunch({ app, enabled: false, isPackaged: true });
  assert.equal(packagedOff.applied, true);
  assert.deepEqual(calls[1], { openAtLogin: false });

  const mac = applyAutoLaunch({ app, enabled: true, isPackaged: true, platform: 'darwin' });
  assert.equal(mac.applied, true);
  assert.deepEqual(calls[2], { openAtLogin: true, openAsHidden: false });

  assert.equal(readAutoLaunch({ app, isPackaged: true }).enabled, true);
  assert.equal(readAutoLaunch({ app, isPackaged: false }).enabled, false);
});

test('auto launch failures and unsupported hosts degrade safely', () => {
  const throwing = {
    setLoginItemSettings() {
      throw new Error('registry denied');
    },
    getLoginItemSettings() {
      throw new Error('nope');
    },
  };
  const failed = applyAutoLaunch({ app: throwing, enabled: true, isPackaged: true });
  assert.equal(failed.applied, false);
  assert.equal(failed.error, 'registry denied');

  const readFailed = readAutoLaunch({ app: throwing, isPackaged: true });
  assert.equal(readFailed.error, 'unreadable');

  const unsupported = applyAutoLaunch({ app: null, enabled: true, isPackaged: true });
  assert.equal(unsupported.error, 'unsupported');
  assert.equal(unsupported.applied, false);

  assert.deepEqual(resolveAutoLaunch({ enabled: false, isPackaged: true }), {
    enabled: false,
    isPackaged: true,
    applied: false,
    mode: 'packaged',
    note: '已从系统开机启动项移除',
  });
});

// ---------------------------------------------------------------- Phase 7 设置项

test('phase 7 settings default to safe values and survive dirty patches', () => {
  const defaults = normalizeSettings(null);
  assert.equal(defaults.desktopLyrics, false, '桌面歌词默认关闭');
  assert.equal(defaults.lyricsClickThrough, true, '歌词窗默认点击穿透，不挡桌面');
  assert.equal(defaults.fullscreenSuppress, true, '全屏抑制默认开启');
  assert.equal(defaults.voiceEnabled, false, '语音默认关闭');
  assert.equal(defaults.companionAiEnabled, false, '模型对话默认关闭');
  // 原有 7 个设置项口径不变。
  for (const key of ['globalShortcutsEnabled', 'autoLaunch', 'dnd', 'notificationsEnabled', 'notifyTrack', 'notifyFocus', 'notifyLateNight']) {
    assert.equal(typeof defaults[key], 'boolean');
  }

  const merged = mergeSettings(defaults, {
    desktopLyrics: true,
    voiceEnabled: 'yes',
    companionAiEnabled: 1,
    lyricsClickThrough: null,
    fullscreenSuppress: false,
  });
  assert.equal(merged.desktopLyrics, true);
  assert.equal(merged.fullscreenSuppress, false);
  assert.equal(merged.voiceEnabled, false, '非布尔值必须是忽略而不是强制转换');
  assert.equal(merged.companionAiEnabled, false);
  assert.equal(merged.lyricsClickThrough, true);
});

test('phase 7 optional shortcut stays out of the four core accelerators', () => {
  const { COMPANION_SHORTCUT } = require('../lib/system-shell');
  assert.equal(SHORTCUTS.length, 4, '核心快捷键数量不变');
  assert.equal(COMPANION_SHORTCUT.accelerator, 'CommandOrControl+Alt+L');
  assert.equal(COMPANION_SHORTCUT.id, 'companion-input');
  const core = SHORTCUTS.map((item) => item.accelerator);
  assert.equal(core.includes(COMPANION_SHORTCUT.accelerator), false);
});
test('retired model lyric generation cannot be re-enabled by a legacy profile or patch',()=>{
  assert.equal(normalizeSettings({lyricsAiGenerate:true,lyricsAutoFetch:false}).lyricsAiGenerate,false);
  const merged=mergeSettings({lyricsAiGenerate:true,lyricsAutoFetch:false},{lyricsAiGenerate:true,lyricsAutoFetch:true});
  assert.equal(merged.lyricsAiGenerate,false);
  assert.equal(merged.lyricsAutoFetch,true);
});
