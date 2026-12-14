'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { compileFunction } = require('node:vm');

const root = path.resolve(__dirname, '..');

// 在 Node 中运行真实入口和 IPC 注册，隔离 Electron、网络、子进程及用户目录。
async function boot(t, initial = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumi-main-'));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({
    ...initial,
    settings: { patrolEnabled: false, fullscreenSuppress: false, webSearchEnabled: false, ...initial.settings },
  }));
  const windows = [];
  const handlers = new Map();
  const shortcuts = new Map();
  const ipcMain = new EventEmitter();
  ipcMain.handle = (name, fn) => handlers.set(name, fn);
  const powerMonitor = new EventEmitter();
  const screen = new EventEmitter();
  const display = { id: 1, workArea: { x: 0, y: 0, width: 1440, height: 900 } };
  screen.getAllDisplays = () => [display];
  screen.getPrimaryDisplay = screen.getDisplayMatching = () => display;
  screen.getCursorScreenPoint = () => ({ x: 10, y: 10 });
  const app = new EventEmitter();
  let ready;
  app.whenReady = () => ({ then: (fn) => { ready = fn(); } });
  app.requestSingleInstanceLock = () => true;
  app.getPath = () => dir;
  app.quit = () => {
    app.emit('before-quit');
    app.emit('will-quit');
  };
  const tray = new EventEmitter();
  tray.setToolTip = () => {};
  tray.setContextMenu = (items) => { tray.items = items; };
  const net = { fetch: async () => { throw new Error('offline'); } };
  class Window extends EventEmitter {
    constructor({ x, y, width, height }) {
      super();
      this.bounds = { x, y, width, height };
      this.visible = false;
      this.events = [];
      this.webContents = new EventEmitter();
      this.webContents.send = (channel, value) => this.events.push([channel, value]);
      this.webContents.setBackgroundThrottling = (value) => { this.throttled = value; };
      windows.push(this);
    }
    loadFile() {}
    moveTop() {}
    focus() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setIgnoreMouseEvents() {}
    isFocused() { return false; }
    isMaximized() { return false; }
    isMinimized() { return !!this.minimized; }
    restore() { this.minimized = false; }
    isDestroyed() { return false; }
    isVisible() { return this.visible; }
    getBounds() { return { ...this.bounds }; }
    setBounds(bounds) { this.bounds = { ...bounds }; }
    showInactive() { this.show(); }
    show() {
      if (this.visible) return;
      this.visible = true;
      this.emit('show');
    }
    hide() {
      if (!this.visible) return;
      this.visible = false;
      this.emit('hide');
    }
  }
  const electron = {
    app, ipcMain, powerMonitor, screen, net, BrowserWindow: Window,
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    Tray: class { constructor() { return tray; } },
    Menu: { buildFromTemplate: (items) => items },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    globalShortcut: {
      register(key, fn) { shortcuts.set(key, fn); return true; },
      unregister: (key) => shortcuts.delete(key),
      unregisterAll: () => shortcuts.clear(),
    },
  };
  function load(filename) {
    const localRequire = createRequire(filename);
    const module = { exports: {} };
    const mocks = {
      require(name) {
        if (name === 'electron') return electron;
        if (name === 'node:child_process') return {};
        if (name === './lib/online') return load(localRequire.resolve(name));
        if (name === './lib/metadata') return { readTrackMetaAsync: async () => ({ title: '样本', size: 1 }) };
        return localRequire(name);
      },
      module,
      __dirname: path.dirname(filename),
      process: { argv: [], env: {}, platform: process.platform },
      fetch: net.fetch,
    };
    compileFunction(fs.readFileSync(filename, 'utf8'), Object.keys(mocks), { filename })(...Object.values(mocks));
    return module.exports;
  }
  t.after(() => {
    app.quit();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  load(path.join(root, 'main.js'));
  await ready;
  const [main, pet] = windows;
  main.emit('ready-to-show');
  for (const win of windows) win.webContents.emit('did-finish-load');
  const invoke = (name, ...args) => handlers.get(name)({ sender: main.webContents }, ...args);
  return { app, ipcMain, invoke, main, pet, powerMonitor, screen, display, tray, shortcuts, net, file };
}

test('快捷键收起桌宠后，最小化、恢复、重载及锁屏期间都遵守可见性守卫', async (t) => {
  const { invoke, pet, shortcuts, powerMonitor } = await boot(t);
  shortcuts.get('CommandOrControl+Alt+H')();
  assert.equal(pet.visible, false);
  await invoke('win:minimize');
  await invoke('win:exit-mini');
  pet.webContents.emit('did-finish-load');
  assert.equal(pet.visible, false);
  powerMonitor.emit('lock-screen');
  assert.equal((await invoke('presence:force-restore')).shouldShow, false);
  assert.equal(pet.visible, false);
  powerMonitor.emit('unlock-screen');
  assert.equal(pet.visible, true);
});

test('激活和托盘恢复同步退出迷你模式，保留隐藏时播放联动，退出释放快捷键', async (t) => {
  const { invoke, app, ipcMain, main, pet, tray, shortcuts } = await boot(t);
  await invoke('win:enter-mini');
  ipcMain.emit('player:state', {}, { playing: true, title: '样本' });
  assert.equal(main.throttled, false);
  assert.ok(pet.events.some(([event, data]) => event === 'player:state' && data.playing));
  app.emit('activate');
  assert.equal(main.visible, true);
  assert.equal(tray.items[0].label, '隐藏主播放器');
  ipcMain.emit('player:state', {}, { playing: false });
  assert.equal(main.throttled, true);
  main.minimized = true;
  tray.emit('click');
  assert.equal(main.minimized, false);
  assert.equal(main.visible, true);
  tray.items.find((item) => item.label === '退出 Lumi Music').click();
  assert.equal(shortcuts.size, 0);
});

test('拔掉副屏后重算主窗、桌宠边界，窄窗在负坐标显示器保留零坐标', async (t) => {
  const { screen, main, pet, display } = await boot(t);
  main.setBounds({ x: 1800, y: 300, width: 1080, height: 700 });
  pet.setBounds({ x: 2100, y: 660, width: 260, height: 236 });
  screen.emit('display-removed');
  for (const win of [main, pet]) {
    const { x, y, width, height } = win.getBounds();
    assert.ok(x >= 0 && y >= 0 && x + width <= 1440 && y + height <= 900);
  }
  display.workArea = { x: -300, y: -200, width: 1100, height: 900 };
  main.setBounds({ x: 0, y: 0, width: 440, height: 700 });
  screen.emit('display-metrics-changed');
  assert.deepEqual(main.getBounds(), { x: 0, y: 0, width: 440, height: 700 });
});

test('系统最大化、原生最小化与绿灯铺满的中间尺寸均不覆盖原窗口', async (t) => {
  const { invoke, main } = await boot(t);
  const original = main.getBounds();
  main.isMaximized = () => true;
  main.setBounds({ x: 0, y: 0, width: 1440, height: 900 });
  main.emit('resize');
  main.isMaximized = () => false;
  main.minimized = true;
  main.emit('move');
  assert.deepEqual((await invoke('state:load')).windowBounds, original);
  main.minimized = false;
  main.setBounds(original);
  await invoke('win:toggle-max');
  main.emit('resize');
  main.emit('move');
  assert.deepEqual((await invoke('state:load')).windowBounds, original);
  await invoke('win:toggle-max');
  assert.deepEqual(main.getBounds(), original);
});

test('专注结束在静音回执之前到达也能恢复，空闲 resume 不触发静音', async (t) => {
  const { invoke, main, ipcMain } = await boot(t);
  const toggles = () => main.events.filter(([name, cmd]) => name === 'hotkey' && cmd === 'mute-toggle').length;
  await invoke('focus:update-config', { muteDuringFocus: true });
  await invoke('focus:resume');
  assert.equal(toggles(), 0);
  await invoke('focus:start', { minutes: 5 });
  await invoke('focus:stop');
  ipcMain.emit('player:state', {}, { muted: true });
  assert.equal(toggles(), 2);
});

test('专注期间临时静音不覆盖用户设置，用户自行解除后停止不会反向切换', async (t) => {
  const { invoke, main, file } = await boot(t);
  await invoke('focus:update-config', { muteDuringFocus: true });
  await invoke('focus:start', { minutes: 5 });
  await invoke('state:save', { muted: true });
  assert.equal(JSON.parse(fs.readFileSync(file)).muted, false);
  await invoke('state:save', { muted: false });
  await invoke('focus:stop');
  assert.equal(main.events.filter(([name, cmd]) => name === 'hotkey' && cmd === 'mute-toggle').length, 1);
});

test('测试连接拒绝非法地址，迟到的成功响应不能覆盖新配置或自动启用', async (t) => {
  const { invoke, net } = await boot(t);
  await invoke('companion:update-config', { preset: 'ollama' });
  let calls = 0;
  net.fetch = async () => {
    calls++;
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  };
  const bad = await invoke('companion:test', { baseUrl: 'invalid' });
  assert.equal(bad.reason, 'bad-url');
  assert.equal(calls, 0);
  const pending = invoke('companion:test', { model: 'first' });
  await invoke('companion:update-config', { model: 'second' });
  assert.equal((await pending).ok, false);
  const current = await invoke('companion:get-config');
  assert.equal(current.model, 'second');
  assert.equal(current.enabled, false);
});

test('切换模型地址时不向新来源发送原凭据，也不允许通用状态接口覆盖配置', async (t) => {
  const { invoke, net, file } = await boot(t);
  await invoke('companion:update-config', { baseUrl: 'https://a.invalid/v1', apiKey: 'placeholder' });
  await invoke('state:save', { companion: { apiKey: 'plaintext' }, tab: 'now' });
  assert.equal((await invoke('state:load')).companion, undefined);
  const saved = JSON.parse(fs.readFileSync(file));
  assert.equal(saved.companion.apiKey, undefined);
  assert.equal(saved.companion.baseUrl, 'https://a.invalid/v1');
  let sentAuth;
  net.fetch = async (_url, init) => {
    sentAuth = !!init.headers.authorization;
    return Response.json({ choices: [{ message: { content: 'ok' } }] });
  };
  const check = await invoke('companion:test', { preset: 'ollama' });
  assert.equal(check.ok, true);
  assert.equal(check.autoEnabled, true);
  assert.equal(sentAuth, false);
  assert.equal(check.config.hasApiKey, false);
  assert.equal(check.config.preset, 'ollama');
  const original = await invoke('companion:update-config', { baseUrl: 'https://a.invalid/v1' });
  assert.equal(original.hasApiKey, true);
  const search = await invoke('companion:update-config', { webSearchEngine: 'bocha', webSearchKey: 'placeholder' });
  assert.equal(search.hasWebSearchKey, true);
  const switched = await invoke('companion:update-config', { webSearchEngine: 'tavily' });
  assert.equal(switched.hasWebSearchKey, false);
});

test('取消问答只中止自己的请求，迟到正文和动作不能进入下一轮', async (t) => {
  const { invoke, net, main } = await boot(t);
  await invoke('companion:update-config', { preset: 'ollama', forceEnable: true });
  const pending = [];
  net.fetch = (_url, { signal }) => new Promise((resolve) => pending.push({ signal, resolve }));
  const question = invoke('companion:ask', '解释一下天空为什么是蓝色');
  const check = invoke('companion:test', {});
  const cancel = await invoke('companion:abort');
  const signals = pending.map((req) => req.signal.aborted);
  pending[0].resolve(Response.json({ choices: [{ message: { content: '过期 [[ACTION:{"action":"next"}]]' } }] }));
  pending[1].resolve(Response.json({ choices: [{ message: { content: 'ok' } }] }));
  const answer = await question;
  assert.equal((await check).ok, true);
  assert.equal(cancel.ok, true);
  assert.deepEqual(signals, [true, false]);
  assert.equal(answer.aborted, true);
  assert.equal(main.events.some(([name, value]) => name === 'hotkey' && value === 'next'), false);
});

test('后发问答抢先完成，旧请求没有追加正文、结束事件和动作', async (t) => {
  const { invoke, net, main, pet } = await boot(t);
  await invoke('companion:update-config', { preset: 'ollama', forceEnable: true });
  let resolveOld;
  net.fetch = () => new Promise((resolve) => { resolveOld = resolve; });
  const previous = invoke('companion:ask', '解释一下天空为什么是蓝色');
  net.fetch = async () => Response.json({ choices: [{ message: { content: '独立答复' } }] });
  const current = await invoke('companion:ask', '解释一下彩虹的成因');
  assert.equal(current.reply, '独立答复');
  const counts = [main.events.length, pet.events.length];
  resolveOld(Response.json({ choices: [{ message: { content: '过期 [[ACTION:{"action":"next"}]]' } }] }));
  assert.equal((await previous).aborted, true);
  assert.deepEqual([main.events.length, pet.events.length], counts);
});

test('网络完全不可用时返回失败，不伪装成空结果', async (t) => {
  const { invoke } = await boot(t);
  const result = await invoke('online:search', { query: '测试占位' });
  assert.equal(result.ok, false);
});

test('整理后清理过期播放指针，保留没有队列字段的旧状态及收藏标记', async (t) => {
  const { invoke, file } = await boot(t);
  const item = { id: 'missing', path: path.join(path.dirname(file), 'placeholder.mp3') };
  await invoke('state:save', { library: [item], current: item, lastTrackId: item.id, liked: { missing: true } });
  const result = await invoke('library:tidy');
  assert.deepEqual(result.removedIds, ['missing']);
  const saved = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(saved.library, []);
  assert.equal(saved.current, null);
  assert.equal(saved.lastTrackId, null);
  assert.equal(saved.queue, undefined);
  assert.equal(saved.liked.missing, true);
});

test('导入去重沿用已收藏曲目的旧 id，preload 仅在退出前同步刷盘', async (t) => {
  const { invoke, app, ipcMain, file } = await boot(t);
  const window = new EventTarget();
  let bridge;
  let syncWrites = 0;
  const electron = {
    contextBridge: { exposeInMainWorld(_name, api) { bridge = api; } },
    ipcRenderer: {
      invoke,
      sendSync(name, patch) {
        syncWrites++;
        const event = {};
        ipcMain.emit(name, event, patch);
        return event.returnValue;
      },
    },
  };
  const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  compileFunction(preload, ['window', 'require'])(window, () => electron);
  const sample = path.join(path.dirname(file), 'sample.mp3');
  const item = { id: 'legacy', path: sample, title: '样本' };
  await bridge.saveState({ library: [item], liked: { legacy: true } });
  assert.equal(syncWrites, 0);
  const meta = await invoke('library:read-meta', [sample, sample.replaceAll('\\', '/')]);
  assert.deepEqual(meta.map((entry) => entry.id), ['legacy']);
  app.emit('before-quit');
  window.dispatchEvent(new Event('beforeunload'));
  const result = bridge.saveState({ queue: [item], lastTrackId: item.id });
  assert.equal(syncWrites, 1);
  assert.equal(await result, true);
  const saved = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(saved.queue, [item]);
  assert.equal(saved.liked.legacy, true);
});

test('播放器退出快照立即写盘，迟到的普通保存不能恢复已清空的队列', async (t) => {
  const { main, invoke, ipcMain, file } = await boot(t);
  const window = new EventTarget();
  let delayedWrite;
  let delay = false;
  const electron = {
    contextBridge: { exposeInMainWorld(name, api) { window[name] = api; } },
    ipcRenderer: {
      invoke(name, ...args) {
        const copy = structuredClone(args);
        if (!delay || name !== 'state:save') return invoke(name, ...copy);
        return new Promise((resolve) => { delayedWrite = () => resolve(invoke(name, ...copy)); });
      },
      sendSync(name, ...args) {
        const event = { sender: main.webContents };
        ipcMain.emit(name, event, ...structuredClone(args));
        return event.returnValue;
      },
    },
  };
  const preload = fs.readFileSync(path.join(root, 'preload.js'), 'utf8');
  compileFunction(preload, ['window', 'require'])(window, () => electron);
  const source = fs.readFileSync(path.join(root, 'renderer/app.js'), 'utf8');
  const persistence = source.slice(source.indexOf('let persistTimer ='), source.indexOf('let mediaSessionTrack;'));
  const timers = new Map();
  const state = { ...await window.lumi.loadState(), tab: 'library', volume: 0.65 };
  const mount = compileFunction(persistence + '\nplayerStateReady = true; return persistSoon;',
    ['window', 'state', 'setTimeout', 'clearTimeout', 'toast']);
  const persist = mount(window, state, (fn) => {
    const timer = Symbol();
    timers.set(timer, fn);
    return timer;
  }, (timer) => timers.delete(timer), assert.fail);
  function flushTimer() {
    assert.equal(timers.size, 1);
    const [run] = timers.values();
    timers.clear();
    run();
  }
  const read = () => JSON.parse(fs.readFileSync(file));
  const item = { id: 'one', stream: 'mock:one', title: '占位' };
  Object.assign(state, { library: [item], queue: [item], current: item, muted: false });
  persist();
  flushTimer();
  assert.deepEqual(read().queue, [item]);
  delay = true;
  persist();
  flushTimer();
  const earlierWrite = delayedWrite;
  persist();
  flushTimer();
  Object.assign(state, { library: [], queue: [], current: null, muted: true });
  persist();
  window.dispatchEvent(new Event('beforeunload'));
  assert.equal(timers.size, 0);
  assert.deepEqual(read().queue, []);
  assert.equal(read().lastTrackId, null);
  assert.equal(read().muted, true);
  assert.equal(read().volume, 0.65);
  delayedWrite();
  assert.deepEqual(read().queue, []);
  // 重载后新会话不能接收旧会话中尚未送达的另一条消息。
  const restored = await window.lumi.loadState();
  assert.deepEqual(restored.queue, []);
  earlierWrite();
  assert.deepEqual(read().library, []);
  assert.equal(read().muted, true);
});
