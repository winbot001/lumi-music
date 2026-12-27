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
async function boot(t, initial = {}, islandLaunch = null) {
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
    let prevented = false;
    app.emit('before-quit', { preventDefault: () => { prevented = true; } });
    if (!prevented) app.emit('will-quit');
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
  const dialog={showMessageBox:async()=>({response:0})};
  const publicWeb={calls:[],readPublicPage:async url=>{publicWeb.calls.push(url);return {ok:true,title:'Synthetic page',text:url.includes('next')?'Synthetic next text':'Synthetic first text',links:[{url:'https://example.net/next',label:'Next'}]};}};
  const desktopCapturer={getSources:async()=>[{id:'window:1234:0',name:'Synthetic editor'}]};
  const windowHelper={calls:[],invoke:async req=>{windowHelper.calls.push({mode:req.mode,handle:req.handle,detail:req.detail});return req.mode==='inspect'?{ok:true,reason:'controls-read',controls:[{kind:'TabItem',name:'Synthetic tab',enabled:true,selectable:true,controlId:'42,7',selected:false},{kind:'Button',name:'Do not invoke',enabled:true}]}:req.mode==='select-tab'?{ok:true,reason:'tab-selected-confirmed'}:{ok:true,reason:'foreground-confirmed'};}};
  const electron = {
    app, ipcMain, powerMonitor, screen, net, dialog, desktopCapturer, BrowserWindow: Window,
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
        if (name === './lib/native-island' && islandLaunch) {
          const native = localRequire(name);
          return { ...native, NativeIsland: class extends native.NativeIsland {
            constructor(options) { super({ ...options, executable: process.execPath, launch: islandLaunch }); }
          } };
        }
        if (name === './lib/agent-web-read') return publicWeb;
        if (name === './lib/agent-window-tools') return {...localRequire(name),invokeWindowsHelper:windowHelper.invoke};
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
  return { app, ipcMain, invoke, main, pet, powerMonitor, screen, display, tray, shortcuts, net, dialog, windowHelper, publicWeb, file, handlers };
}

function fakeIslandPeer() {
  const { PassThrough } = require('node:stream');
  const launched = [];
  function launch(_exe, args, options) {
    assert.deepEqual(args, ['--stdio']);
    assert.equal(options.shell, false);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null, frames: [],
    });
    child.command = (action, extra = {}) => child.stdout.write(JSON.stringify({ type: 'command', action, ...extra }) + '\n');
    child.stdin.on('data', data => child.frames.push(JSON.parse(data)));
    child.stdin.on('finish', () => child.emit('close', 0));
    launched.push(child);
    return child;
  }
  return { launched, launch };
}

test('island sends actual playback state and FFT, ignores untrusted IPC, restores after unlock and persists hide', async t => {
  const { launch, launched } = fakeIslandPeer();
  const { invoke, handlers, main, pet, ipcMain, powerMonitor, tray, file } = await boot(t, {}, launch);
  const child = launched[0];
  assert.equal(child.frames[0].type, 'state');
  child.command('ready');
  assert.deepEqual(await invoke('island:status'), { state: 'active', visible: true });
  const event = { sender: main.webContents };
  const fake = { sender: pet.webContents };
  const song = { title: '合成示例', artist: '测试', hasTrack: true, playing: true, duration: 220, position: 45, liked: true };
  ipcMain.emit('player:state', event, song);
  ipcMain.emit('lyrics:update', event, { ...song, line: '第一行', nextLine: '第二行' });
  const state = child.frames.at(-1);
  assert.equal(state.lyric, '第一行');
  assert.equal(state.nextLyric, '第二行');
  assert.equal(state.position, 45);
  assert.equal(state.duration, 220);
  assert.equal(state.liked, true);
  const bands = [0, 0.25, 0.5, 0.75, 1];
  ipcMain.emit('island:levels', event, bands);
  ipcMain.emit('player:state', fake, { playing: false });
  ipcMain.emit('lyrics:update', fake, { line: 'spoofed' });
  ipcMain.emit('island:levels', fake, [1, 1, 1, 1, 1]);
  assert.deepEqual(child.frames.at(-1), { type: 'levels', bands });
  assert.equal(handlers.get('island:set')(fake, false).visible, true);
  powerMonitor.emit('lock-screen');
  assert.equal((await invoke('island:status')).state, 'paused');
  assert.deepEqual(child.frames.at(-1), { type: 'shutdown' });
  powerMonitor.emit('unlock-screen');
  assert.equal(launched.length, 2);
  assert.equal(launched[1].frames[0].title, song.title);
  launched[1].command('ready');
  launched[1].command('hide');
  assert.equal((await invoke('island:status')).visible, false);
  await invoke('state:save', { islandVisible: true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).islandVisible, false);
  assert.equal(tray.items.find(i => i.label === '灵动岛悬浮条').checked, false);
});

test('island commands recheck player and focus state and route speech drafts only to editable input', async t => {
  const { launch, launched } = fakeIslandPeer();
  const { invoke, main, ipcMain, app, tray, shortcuts } = await boot(t, { islandVisible: false }, launch);
  assert.equal(launched.length, 0);
  tray.items.find(i => i.label === '灵动岛悬浮条').click({ checked: true });
  const child = launched[0];
  child.command('ready');
  const actions = () => main.events.filter(e => e[0] === 'hotkey').map(e => e[1]);
  child.command('pause');
  child.command('resume');
  child.command('draft', { text: '下一首' });
  assert.deepEqual(actions(), []);
  assert.deepEqual(main.events.filter(e => e[0] === 'island:draft'), [['island:draft', '下一首']]);
  const play = playing => ipcMain.emit('player:state', { sender: main.webContents }, { hasTrack: true, playing });
  play(true);
  child.command('resume');
  child.command('pause');
  play(false);
  child.command('pause');
  child.command('resume');
  for (const action of ['toggle', 'next', 'prev', 'like']) child.command(action);
  assert.deepEqual(actions(), ['pause', 'play', 'toggle', 'next', 'prev', 'like']);
  const phase = () => child.frames.at(-1).focusPhase;
  child.command('focus-resume');
  child.command('focus-pause');
  assert.equal(phase(), 'idle');
  child.command('focus-start');
  assert.equal(phase(), 'focusing');
  child.command('focus-pause');
  child.command('focus-start');
  assert.equal(phase(), 'paused');
  child.command('focus-resume');
  assert.equal(phase(), 'focusing');
  child.command('focus');
  assert.equal(phase(), 'paused');
  await invoke('focus:start', { break: true });
  for (const action of ['focus-start', 'focus-resume', 'focus-pause']) child.command(action);
  assert.equal(phase(), 'breaking');
  child.command('focus');
  assert.equal(phase(), 'idle');
  app.quit();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(child.frames.at(-1), { type: 'shutdown' });
  assert.equal(shortcuts.size, 0);
});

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
  ipcMain.emit('player:state', { sender: main.webContents }, { playing: true, title: '样本' });
  assert.equal(main.throttled, false);
  assert.ok(pet.events.some(([event, data]) => event === 'player:state' && data.playing));
  app.emit('activate');
  assert.equal(main.visible, true);
  assert.equal(tray.items[0].label, '隐藏主播放器');
  ipcMain.emit('player:state', { sender: main.webContents }, { playing: false });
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
  const commands = () => main.events.filter(([name, cmd]) => name === 'hotkey' && cmd.startsWith('focus-mute-')).map(([,cmd])=>cmd);
  await invoke('focus:update-config', { muteDuringFocus: true });
  await invoke('focus:resume');
  assert.deepEqual(commands(), []);
  await invoke('focus:start', { minutes: 5 });
  await invoke('focus:stop');
  ipcMain.emit('player:state', { sender: main.webContents }, { muted: true });
  assert.deepEqual(commands(), ['focus-mute-on','focus-mute-off']);
});

test('专注期间临时静音不覆盖用户设置，用户自行解除后停止不会反向切换', async (t) => {
  const { invoke, main, file } = await boot(t);
  await invoke('focus:update-config', { muteDuringFocus: true });
  await invoke('focus:start', { minutes: 5 });
  await invoke('state:save', { muted: true, focusMuteOwned:true });
  assert.equal(JSON.parse(fs.readFileSync(file)).muted, false);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(file)),'focusMuteOwned'),false);
  await invoke('state:save', { muted: false, focusMuteOwned:false });
  await invoke('focus:stop');
  // The internal release is idempotent and does not toggle a user override.
  assert.deepEqual(main.events.filter(([name,cmd])=>name==='hotkey'&&cmd.startsWith('focus-mute-')).map(([,cmd])=>cmd),['focus-mute-on','focus-mute-off']);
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
  const deferred = await invoke('library:tidy');
  assert.deepEqual(deferred.removedIds, []);
  assert.equal(deferred.deferredTracks, 1);
  const before = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(before.library, [item]);
  assert.equal(before.current.id, item.id);
  assert.equal(before.lastTrackId, item.id);
  assert.equal(before.liked.missing, true);
  const sibling = { id: 'present', path: path.join(path.dirname(file), 'existing-test.wav') };
  fs.writeFileSync(sibling.path, Buffer.alloc(0));
  await invoke('state:save', { library: [sibling, item], current: item, lastTrackId: item.id });
  const result = await invoke('library:tidy');
  assert.deepEqual(result.removedIds, ['missing']);
  const saved = JSON.parse(fs.readFileSync(file));
  assert.deepEqual(saved.library, [sibling]);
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
  const dialog={showMessageBox:async()=>({response:0})};
  const desktopCapturer={getSources:async()=>[{id:'window:1234:0',name:'Synthetic editor'}]};
  const windowHelper={calls:[],invoke:async req=>{windowHelper.calls.push({mode:req.mode,handle:req.handle,detail:req.detail});return req.mode==='inspect'?{ok:true,reason:'controls-read',controls:[{kind:'TabItem',name:'Synthetic tab',enabled:true,selectable:true,controlId:'42,7',selected:false},{kind:'Button',name:'Do not invoke',enabled:true}]}:req.mode==='select-tab'?{ok:true,reason:'tab-selected-confirmed'}:{ok:true,reason:'foreground-confirmed'};}};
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
  const dialog={showMessageBox:async()=>({response:0})};
  const desktopCapturer={getSources:async()=>[{id:'window:1234:0',name:'Synthetic editor'}]};
  const windowHelper={calls:[],invoke:async req=>{windowHelper.calls.push({mode:req.mode,handle:req.handle,detail:req.detail});return req.mode==='inspect'?{ok:true,reason:'controls-read',controls:[{kind:'TabItem',name:'Synthetic tab',enabled:true,selectable:true,controlId:'42,7',selected:false},{kind:'Button',name:'Do not invoke',enabled:true}]}:req.mode==='select-tab'?{ok:true,reason:'tab-selected-confirmed'}:{ok:true,reason:'foreground-confirmed'};}};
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
    ['window', 'state', 'setTimeout', 'clearTimeout', 'toast', 'focusMuteOwned']);
  const persist = mount(window, state, (fn) => {
    const timer = Symbol();
    timers.set(timer, fn);
    return timer;
  }, (timer) => timers.delete(timer), assert.fail, false);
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

function bindAgentRenderer(main, ipcMain) {
  // Exercise the real renderer action verifier with an isolated fake audio state.
  const { createExecutor } = require('../renderer/agent-player-actions');
  const state = { volume: 0.6, audioVolume: 0.6, muted: false, audioMuted: false };
  const executor = createExecutor({
    snapshot: () => ({ ...state }),
    readQuery: (query) => query === 'volume' ? { volume: state.audioVolume, muted: state.audioMuted } : query === 'next' ? { kind: 'known', title: 'Next Track', artist: 'Test Artist', path: 'private' } : query === 'queue-count' ? { count: 2 } : null,
    operations: {
      'volume-up': (delta) => { state.volume = state.audioVolume = Number((state.volume + delta).toFixed(2)); },
      'volume-down': (delta) => { state.volume = state.audioVolume = Number((state.volume + delta).toFixed(2)); },
      'volume-set': (value) => { state.volume = state.audioVolume = value; },
    },
  });
  const send = main.webContents.send;
  main.webContents.send = (channel, payload) => {
    send(channel, payload);
    if (channel === 'agent:player-command') {
      executor.execute(payload).then((ack) => ipcMain.emit('agent:player-result', { sender: main.webContents }, ack));
    }
  };
  return state;
}

test('AI 伴侣的相对音量命令确实送往播放器并校验真实回执', async (t) => {
  const { invoke, main, ipcMain } = await boot(t);
  const state = bindAgentRenderer(main, ipcMain);
  ipcMain.emit('player:state', { sender: main.webContents }, { playing: true, hasTrack: true, title: '样本', volume: 0.6 });
  const louder = await invoke('companion:ask', '声音大一点');
  assert.equal(louder.action, 'volume-up');
  assert.equal(louder.actionReceipts[0].status, 'completed');
  assert.equal(louder.actionReceipts[0].reason, 'renderer-confirmed');
  assert.equal(state.audioVolume, 0.65);
  assert.ok(main.events.some(([channel, data]) => channel === 'agent:player-command' && data.action === 'volume-up' && data.args.delta === 0.05));
  const quieter = await invoke('companion:ask', '太吵了，调小点');
  assert.equal(quieter.action, 'volume-down');
  assert.equal(quieter.actionReceipts[0].status, 'completed');
  assert.equal(state.audioVolume, 0.6);
});

test('Agent 只在播放器回执后确认，播放器不可用时不报告已执行', async (t) => {
  const { invoke, main, ipcMain } = await boot(t);
  bindAgentRenderer(main, ipcMain);
  const accepted = await invoke('companion:ask', '声音大一点');
  assert.equal(accepted.actionReceipts[0].status, 'completed');
  main.isDestroyed = () => true;
  const failed = await invoke('companion:ask', '声音大一点');
  assert.equal(failed.action, 'none');
  assert.equal(failed.actionReceipts[0].status, 'failed');
  assert.match(failed.reply, /未能执行/);
});

test('Agent 播放器指令等待期间允许取消，迟到/伪造回执不能完成请求', async (t) => {
  const { invoke, main, ipcMain } = await boot(t);
  const request = invoke('companion:ask', '声音大一点');
  await new Promise(setImmediate);
  const command = main.events.find(([channel]) => channel === 'agent:player-command')[1];
  ipcMain.emit('agent:player-result', { sender: {} }, { id: command.id, ok: true });
  const cancelled = await invoke('companion:abort');
  assert.equal(cancelled.ok, true);
  const response = await request;
  assert.equal(response.aborted, true);
  assert.equal(response.actionReceipts[0].status, 'cancelled');
  ipcMain.emit('agent:player-result', { sender: main.webContents }, { id: command.id, ok: true });
  assert.equal((await invoke('companion:abort')).ok, false);
});

test('Agent 拒绝带否定语气的高影响曲库整理，只接受明确用户命令', async (t) => {
  const { invoke, main } = await boot(t);
  const denied = await invoke('companion:ask', '不要整理曲库');
  assert.equal(denied.action, 'none');
  assert.equal(denied.actionReceipts[0].reason, 'explicit-user-intent-required');
  assert.match(denied.reply, /未执行/);
  assert.equal(main.events.some(([event]) => event === 'library:tidied'), false);
  const allowed = await invoke('companion:ask', '整理曲库');
  assert.equal(allowed.action, 'library-tidy');
  assert.equal(allowed.actionReceipts[0].status, 'dispatched');
  assert.ok(main.events.some(([event]) => event === 'library:tidied'));
});

test('模型自己提出整理曲库不能代表用户授权', async (t) => {
  const { invoke, main, net } = await boot(t);
  await invoke('companion:update-config', { preset: 'ollama', forceEnable: true });
  net.fetch = async () => Response.json({ choices: [{ message: { content: '我来整理。 [[ACTION:{"action":"library-tidy"}]]' } }] });
  const result = await invoke('companion:ask', '解释一下天空为什么是蓝色');
  assert.equal(result.action, 'none');
  assert.ok(result.actionReceipts.some((receipt) => receipt.reason === 'explicit-user-intent-required'));
  assert.equal(main.events.some(([event]) => event === 'library:tidied'), false);
});

test('真实播放器查询绕开模型且不会把下一首问题当成切歌', async (t) => {
  const { invoke, main, ipcMain, net } = await boot(t);
  bindAgentRenderer(main, ipcMain);
  await invoke('companion:update-config', { preset: 'ollama', forceEnable: true });
  let calls = 0;
  net.fetch = async () => { calls++; throw new Error('should not fetch'); };
  const next = await invoke('companion:ask', '下一首是什么歌？');
  assert.equal(next.route, 'live-player-query');
  assert.equal(next.queryReceipt.status, 'completed');
  assert.deepEqual(next.queryReceipt.data, { kind: 'known', title: 'Next Track', artist: 'Test Artist' });
  assert.match(next.reply, /Next Track/);
  assert.deepEqual(next.actions, []);
  assert.equal(main.events.some(([name, payload]) => name === 'agent:player-command' && payload.action === 'next'), false);
  const volume = await invoke('companion:ask', '现在音量多少');
  assert.match(volume.reply, /60%/);
  const queue = await invoke('companion:ask', '队列有几首');
  assert.match(queue.reply, /2 首/);
  assert.equal(calls, 0);
});

test('明确记住/查看/忘记走本地记忆，不发送模型或写入模型历史', async (t) => {
  const { invoke, net, file } = await boot(t);
  await invoke('companion:update-config', { preset: 'ollama', forceEnable: true });
  let calls = 0;
  net.fetch = async () => { calls++; throw new Error('unexpected model call'); };
  let answer = await invoke('companion:ask', '记住我喜欢爵士乐');
  assert.equal(answer.route,'local-memory');
  assert.match(answer.reply,/已经在本地记下/);
  const records = await invoke('agent-memory:list');
  assert.equal(records.entries.length,1);
  assert.equal(records.entries[0].text,'我喜欢爵士乐');
  answer = await invoke('companion:ask', '查看记忆');
  assert.match(answer.reply,/我喜欢爵士乐/);
  answer = await invoke('companion:ask', '记住我的密码是测试');
  assert.match(answer.reply,/不会/);
  assert.equal((await invoke('agent-memory:list')).entries.length,1);
  answer = await invoke('companion:ask', '忘记：我喜欢爵士乐');
  assert.match(answer.reply,/已从本地/);
  assert.equal((await invoke('agent-memory:list')).entries.length,0);
  const persisted = JSON.parse(fs.readFileSync(path.join(path.dirname(file),'agent-memory.json'),'utf8'));
  assert.deepEqual(persisted.entries,[]);
  assert.equal(calls,0);
});

test('明确本地提醒创建和取消不调用模型，不触发任意系统操作', async (t) => {
  const { invoke, net, file } = await boot(t);
  await invoke('companion:update-config', { preset: 'ollama', forceEnable: true });
  let fetchCalls = 0;
  net.fetch = async () => { fetchCalls++; throw new Error('unexpected model call'); };
  const created = await invoke('companion:ask', '10分钟后提醒我喝水');
  assert.equal(created.route,'local-task');
  assert.match(created.reply,/已安排本地提醒/);
  const tasks = await invoke('agent-tasks:list');
  assert.equal(tasks.tasks.length,1);
  assert.equal(tasks.tasks[0].status,'pending');
  assert.equal(tasks.tasks[0].text,'喝水');
  const listed = await invoke('companion:ask', '查看提醒');
  assert.match(listed.reply,/喝水/);
  const cancelled = await invoke('companion:ask', '取消提醒：喝水');
  assert.match(cancelled.reply,/已取消/);
  const persisted = JSON.parse(fs.readFileSync(path.join(path.dirname(file),'agent-tasks.json'),'utf8'));
  assert.equal(persisted.tasks[0].status,'cancelled');
  assert.equal(fetchCalls,0);
});

test('voice input default denies recording; enabled custom service returns a draft only', async (t) => {
  const {invoke, net, main}=await boot(t);
  assert.equal((await invoke('voice:status')).enabled,false);
  assert.equal((await invoke('voice:begin')).ok,false);
  await invoke('companion:update-config',{preset:'ollama',baseUrl:'http://127.0.0.1:11434/v1',model:'text-only-fixture'});
  await invoke('system:update-settings',{voiceInputEnabled:true});
  assert.equal((await invoke('voice:status')).available,false);
  const config=await invoke('voice:update-provider',{preset:'custom',baseUrl:'http://127.0.0.1:8000/v1',model:'fixture-whisper'});
  assert.equal(config.ok,true);assert.equal(config.config.configured,true);
  assert.equal((await invoke('voice:status')).enabled,false);
  await invoke('state:save',{settings:{voiceInputEnabled:true}});
  assert.equal((await invoke('voice:status')).enabled,false);
  assert.equal((await invoke('companion:get-config')).model,'text-only-fixture');
  assert.equal((await invoke('state:load')).voiceProvider,undefined);
  await invoke('state:save',{voiceProvider:{preset:'custom',baseUrl:'https://bad.invalid',apiKey:'never-save'}});
  assert.equal((await invoke('voice:get-provider')).config.baseUrl,'http://127.0.0.1:8000/v1');
  await invoke('system:update-settings',{voiceInputEnabled:true});
  const status=await invoke('voice:status');
  assert.equal(status.enabled,true);
  assert.equal(status.available,true);
  assert.equal(status.origin,'http://127.0.0.1:8000');
  const ticket=await invoke('voice:begin');
  assert.equal(ticket.ok,true);
  assert.equal(await invoke('voice:recording',ticket.id),true);
  // Changing the text model does not cancel an independently bound recording.
  await invoke('companion:update-config',{preset:'ollama',model:'different-text-only-fixture'});
  assert.equal((await invoke('voice:status')).origin,'http://127.0.0.1:8000');
  let calls=0;
  net.fetch=async(url,req)=>{
    calls++;
    assert.equal(url,'http://127.0.0.1:8000/v1/audio/transcriptions');
    assert.equal(req.body.get('model'),'fixture-whisper');
    return Response.json({text:'下一首'});
  };
  assert.equal(calls,0);
  const result=await invoke('voice:transcribe',{id:ticket.id,mime:'audio/webm',audio:new Uint8Array([1,2,3])});
  assert.equal(result.ok,true);
  assert.equal(result.text,'下一首');
  assert.equal(calls,1);
  assert.equal(main.events.some(([event])=>event==='agent:player-command'),false);
  assert.equal((await invoke('voice:transcribe',{id:ticket.id,mime:'audio/webm',audio:new Uint8Array([1])})).ok,false);
  assert.equal(calls,1);
});

test('model proposed plan is validated and waits for explicit local approval',async t=>{
 const {invoke,net,main,ipcMain}=await boot(t);bindAgentRenderer(main,ipcMain);
 await invoke('companion:update-config',{preset:'ollama',forceEnable:true});
 const before=(await invoke('companion:ask','现在音量是多少')).queryReceipt.data.volume;
 let seen=0;net.fetch=async()=>{seen++;return Response.json({choices:[{message:{content:JSON.stringify({steps:[{tool:'player-action',args:{action:'volume-set',args:{volume:.7}}},{tool:'player-query',args:{query:'volume'}}]})}}]});};
 const p=await invoke('companion:ask','规划任务：改善音量的体验');
 assert.equal(p.plan.state,'awaiting-confirmation');assert.equal(p.plan.source,'model');assert.equal(seen,1);
 assert.equal((await invoke('companion:ask','现在音量是多少')).queryReceipt.data.volume,before);
 const r=await invoke('companion:ask','确认计划 '+p.plan.id);assert.equal(r.plan.state,'completed');
 assert.equal((await invoke('companion:ask','现在音量是多少')).queryReceipt.data.volume,70);
 net.fetch=async()=>Response.json({choices:[{message:{content:'{"steps":[{"tool":"shell","args":{"command":"whoami"}}]}'}}]});
 const blocked=await invoke('companion:ask','规划任务：处理复杂操作');assert.equal(blocked.plan,null);
 assert.match(blocked.reply,/unknown-tool/);
});
test('vision analysis sends screenshot only after native consent and does not execute returned action markers',async t=>{
 const {invoke,net,dialog,main}=await boot(t);
 await invoke('companion:update-config',{preset:'ollama',forceEnable:true});
 const png=Buffer.alloc(33);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.writeUInt32BE(13,8);png.write('IHDR',12);png.writeUInt32BE(10,16);png.writeUInt32BE(10,20);
 const image='data:image/png;base64,'+png.toString('base64');let calls=0;
 net.fetch=async(_url,req)=>{calls++;const body=JSON.parse(req.body);assert.equal(body.messages[1].content[1].image_url.url,image);return Response.json({choices:[{message:{content:'观察结果 [[ACTION:{"action":"next"}]]'}}]});};
 const rejected=await invoke('agent-eyes:analyze',{image,question:'describe'});assert.equal(rejected.ok,false);assert.equal(calls,0);
 dialog.showMessageBox=async(_owner,opts)=>{assert.match(opts.message,/截图/);assert.match(opts.message,/127\.0\.0\.1|localhost/);assert.equal(opts.defaultId,0);return {response:1};};
 const eventCount=main.events.filter(([c])=>c==='agent:player-command').length;
 const accepted=await invoke('agent-eyes:analyze',{image,question:'describe'});
 assert.equal(accepted.ok,true);assert.equal(calls,1);assert.match(accepted.text,/观察结果/);
 assert.equal(main.events.filter(([c])=>c==='agent:player-command').length,eventCount);
});

test('startup visibility fallback restores only unintended hidden player and tray reopen preserves state',async t=>{
 const {invoke,main,app}=await boot(t,{volume:.6});
 main.hide();main.webContents.emit('did-finish-load');
 await new Promise(r=>setTimeout(r,850));
 assert.equal(main.isVisible(),true);
 await invoke('win:enter-mini');main.webContents.emit('did-finish-load');
 await new Promise(r=>setTimeout(r,850));
 assert.equal(main.isVisible(),false);
 app.emit('second-instance');assert.equal(main.isVisible(),true);
 const saved=await invoke('state:load');assert.equal(saved.volume,.6);
});

test('cross-app tab navigation uses fresh selected window and native confirmation, one-time',async t=>{
 const {invoke,dialog,windowHelper}=await boot(t);
 const listed=await invoke('agent-eyes:list');assert.equal(listed.ok,true);assert.equal(listed.windows[0].id,'window:1234:0');
 const controls=await invoke('agent-eyes:inspect','window:1234:0');assert.equal(controls.ok,true);assert.equal(controls.controls[0].kind,'TabItem');assert.equal(windowHelper.calls.length,1);
 const denied=await invoke('agent-eyes:select-tab',{id:'window:1234:0',controlId:'button-id'});assert.equal(denied.ok,false);assert.equal(windowHelper.calls.length,1);
 const cancelled=await invoke('agent-eyes:select-tab',{id:'window:1234:0',controlId:'42,7'});assert.equal(cancelled.ok,false);assert.equal(windowHelper.calls.length,1);
 dialog.showMessageBox=async(_win,opts)=>{assert.match(opts.message,/Synthetic editor/);assert.match(opts.message,/Synthetic tab/);assert.equal(opts.defaultId,0);return {response:1};};
 const accepted=await invoke('agent-eyes:select-tab',{id:'window:1234:0',controlId:'42,7'});assert.equal(accepted.ok,true);
 assert.equal(windowHelper.calls.length,2);assert.equal(windowHelper.calls[1].mode,'select-tab');assert.deepEqual(windowHelper.calls[1].detail,{controlId:'42,7',name:'Synthetic tab'});
 const replay=await invoke('agent-eyes:select-tab',{id:'window:1234:0',controlId:'42,7'});assert.equal(replay.ok,false);
});

test('public web chain plus explicit excerpt analysis uses real IPC and does not execute model markers',async t=>{
 const {invoke,net,main,dialog,publicWeb}=await boot(t);
 const p=await invoke('companion:ask','读取网页 https://example.com/');assert.equal(p.plan.state,'awaiting-confirmation');assert.equal(publicWeb.calls.length,0);
 const read=await invoke('companion:ask','确认计划 '+p.plan.id);assert.equal(read.plan.state,'completed');assert.deepEqual(publicWeb.calls,['https://example.com/']);
 const listed=await invoke('companion:ask','查看当前网页链接');assert.match(listed.reply,/https:\/\/example.net\/next/);
 const follow=await invoke('companion:ask','读取第 1 个网页链接');assert.equal(follow.plan.state,'awaiting-confirmation');assert.equal(publicWeb.calls.length,1);
 const next=await invoke('companion:ask','确认计划 '+follow.plan.id);assert.equal(next.plan.state,'completed');assert.deepEqual(publicWeb.calls,['https://example.com/','https://example.net/next']);
 await invoke('companion:update-config',{preset:'ollama',forceEnable:true});let calls=0;
 net.fetch=async(_url,req)=>{calls++;const body=JSON.parse(req.body);assert.match(body.messages[1].content,/Synthetic next text/);assert.doesNotMatch(body.messages[1].content,/https:\/\/example.net/);return Response.json({choices:[{message:{content:'分析结果 [[ACTION:{"action":"next"}]]'}}]});};
 const rejected=await invoke('companion:ask','分析当前网页：总结');assert.match(rejected.reply,/未发送/);assert.equal(calls,0);
 dialog.showMessageBox=async(_win,opts)=>{assert.match(opts.message,/127\.0\.0\.1|localhost/);assert.match(opts.detail,/Synthetic next text/);return {response:1};};
 const actionsBefore=main.events.filter(([c])=>c==='agent:player-command').length;
 const analyzed=await invoke('companion:ask','分析当前网页：总结');assert.equal(analyzed.route,'local-data-analysis');assert.match(analyzed.reply,/分析结果/);assert.equal(calls,1);
 assert.equal(main.events.filter(([c])=>c==='agent:player-command').length,actionsBefore);
});

test('result-driven webpage-to-draft workflow uses separate read, model consent, and actual file confirmation',async t=>{
 const {invoke,net,dialog,publicWeb,file}=await boot(t);
 const workspace=path.join(path.dirname(file),'qa-workspace');fs.mkdirSync(workspace);
 dialog.showOpenDialog=async()=>({canceled:false,filePaths:[workspace]});
 await invoke('companion:ask','选择工作目录');await invoke('companion:update-config',{preset:'ollama',forceEnable:true});
 const p=await invoke('companion:ask','工作流：摘要网页 https://example.com/ → note.md');
 assert.equal(p.workflow.state,'awaiting-read-confirmation');assert.equal(publicWeb.calls.length,0);assert.equal(fs.existsSync(path.join(workspace,'note.md')),false);
 const read=await invoke('companion:ask','确认计划 '+p.plan.id);assert.equal(read.workflow.state,'ready-analysis');assert.equal(publicWeb.calls.length,1);assert.equal(fs.existsSync(path.join(workspace,'note.md')),false);
 let calls=0;net.fetch=async(_url,req)=>{calls++;const body=JSON.parse(req.body);assert.match(body.messages[1].content,/Synthetic first text/);return Response.json({choices:[{message:{content:'摘要第一行\n摘要第二行'}}]});};
 const denied=await invoke('companion:ask','继续工作流');assert.equal(denied.workflow.state,'ready-analysis');assert.equal(calls,0);assert.equal(fs.existsSync(path.join(workspace,'note.md')),false);
 dialog.showMessageBox=async()=>({response:1});
 const draft=await invoke('companion:ask','继续工作流');assert.equal(draft.workflow.state,'awaiting-save-confirmation');assert.equal(draft.plan.steps[0].tool,'file-create');assert.equal(calls,1);assert.equal(fs.existsSync(path.join(workspace,'note.md')),false);
 assert.match(draft.plan.steps[0].label,/摘要第一行\\n摘要第二行/);
 const saved=await invoke('companion:ask','确认计划 '+draft.plan.id);assert.equal(saved.workflow.state,'completed');assert.equal(fs.readFileSync(path.join(workspace,'note.md'),'utf8'),'摘要第一行\n摘要第二行');
 const p2=await invoke('companion:ask','工作流：摘要网页 https://example.com/ → cancelled.md');
 await invoke('companion:ask','确认计划 '+p2.plan.id);const d2=await invoke('companion:ask','继续工作流');
 const cancelled=await invoke('companion:ask','取消工作流');assert.equal(cancelled.workflow.state,'cancelled');
 await invoke('companion:ask','确认计划 '+d2.plan.id);assert.equal(fs.existsSync(path.join(workspace,'cancelled.md')),false);
});

test('compact resize follows the explicit labelled direction rather than outer-window thresholds', async t=>{
  const {invoke,main,display}=await boot(t);
  for(const width of [719,720,759,760]){
    main.setBounds({x:40,y:40,width,height:620});
    const target=width>=760?'compact':'wide';
    const result=await invoke('win:toggle-compact',target);
    assert.equal(result.compact,target==='compact');
    assert.equal(result.bounds.width,target==='compact'?440:1080);
  }
  main.setBounds({x:50,y:40,width:1080,height:700});
  const towardCompact=invoke('win:toggle-compact','compact');
  const towardWide=invoke('win:toggle-compact','wide');
  assert.equal((await towardCompact).cancelled,true);
  assert.equal((await towardWide).bounds.width,1080);
  const before=main.getBounds();
  assert.equal((await invoke('win:toggle-compact','bad')).cancelled,true);
  assert.deepEqual(main.getBounds(),before);
  display.workArea={x:0,y:0,width:700,height:600};
  main.setBounds({x:0,y:0,width:440,height:550});
  const small=await invoke('win:toggle-compact','wide');
  assert.equal(small.compact,false);
  assert.equal(small.bounds.width,700);
  assert.equal((await invoke('win:toggle-compact','compact')).bounds.width,440);
});
test('real chat dispatch leaves playback and volume untouched for queries and explicit negation, even with a model configured',async t=>{
 const {invoke,main,ipcMain,net}=await boot(t);
 const {createExecutor}=require('../renderer/agent-player-actions');
 const state={trackId:'local-a',queueLength:2,playing:true,paused:false,volume:.6,audioVolume:.6,muted:false,audioMuted:false};
 const executor=createExecutor({snapshot:()=>({...state}),readQuery:q=>q==='next'?{kind:'known',title:state.trackId==='local-a'?'B':'A',artist:'Fixture'}:null,operations:{
  next:()=>{state.trackId=state.trackId==='local-a'?'local-b':'local-a';},
  pause:()=>{state.playing=false;state.paused=true;},
  'volume-up':delta=>{state.volume=state.audioVolume+=delta;}
 }});
 const sent=main.webContents.send;main.webContents.send=(channel,payload)=>{sent(channel,payload);if(channel==='agent:player-command')executor.execute(payload).then(ack=>ipcMain.emit('agent:player-result',{sender:main.webContents},ack));};
 let modelCalls=0;net.fetch=async()=>{modelCalls++;return Response.json({choices:[{message:{content:'误导 [[ACTION:{"action":"next"}]]'}}]});};
 const queries=['下一首歌是什么？','下一首呢？','下一首是谁唱的？'];
 const holds=['不要切歌','别换下一首','不用暂停一下','先别调大音量','先别把音量调大'];
 const commands=()=>main.events.filter(([event,payload])=>event==='agent:player-command'&&payload.action!=='query-state').length;
 const before={...state};const initial=commands();
 for(const enabled of [false,true]){
  if(enabled)await invoke('companion:update-config',{preset:'ollama',forceEnable:true});
  for(const x of queries){const result=await invoke('companion:ask',x);assert.equal(result.route,'live-player-query',x);assert.match(result.reply,/《B》/);assert.deepEqual(result.actions,[]);}
  for(const x of holds){const result=await invoke('companion:ask',x);assert.equal(result.route,'player-no-change',x);assert.deepEqual(result.actions,[]);assert.match(result.reply,/不改变/);}
  assert.equal(commands(),initial);assert.deepEqual(state,before);assert.equal(modelCalls,0);
 }
 for(const x of ['下一首','帮我换下一首','能不能切到下一首？']){
  const old=state.trackId,count=commands();const result=await invoke('companion:ask',x);
  assert.equal(result.action,'next',x);assert.equal(result.actionReceipts[0].status,'completed');assert.notEqual(state.trackId,old);assert.equal(commands(),count+1);
 }
 assert.equal(modelCalls,0);
});
test('retired performances are acknowledged locally without executing any pet action',async t=>{
 const {invoke,pet,net}=await boot(t);
 let modelCalls=0;net.fetch=async()=>{modelCalls++;return Response.json({choices:[{message:{content:'编程帮助正常。'}}]});};
 await invoke('companion:update-config',{preset:'ollama',forceEnable:true});
 const counts=()=>pet.events.filter(([channel])=>channel==='pet:activity').length;
 const before=counts();
 for(const x of ['扫地','你扫一下桌面','敲键盘','假装敲代码','桌面漫游']){
  const result=await invoke('companion:ask',x);
  assert.equal(result.route,'retired-pet-motion',x);
  assert.match(result.reply,/已取消/);
  assert.deepEqual(result.actions,[]);
  assert.deepEqual(result.actionReceipts,[]);
  assert.equal(result.routeNotice,null);
 }
 assert.equal(counts(),before);assert.equal(modelCalls,0);
 for(const x of ['舞剑','御剑飞行']){
  const result=await invoke('companion:ask',x);
  assert.equal(result.route,'pet-motion',x);
 }
 const fish=await invoke('companion:ask','敲木鱼');
 assert.equal(fish.action,'activity-wooden-fish');
 assert.equal(modelCalls,0);
 await invoke('companion:ask','帮我写代码实现一个排序函数');
 assert.equal(modelCalls,1);
});


test('temporary focus mute releases only its own flag and never raises a later zero cap or restores manual volume',async t=>{
  const {invoke,main,ipcMain,file}=await boot(t);
  const vm=require('node:vm'),source=fs.readFileSync(path.join(root,'renderer/app.js'),'utf8');
  const slice=(start,end)=>{const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert.ok(a>=0&&b>a,start);return source.slice(a,b);};
  const makeNode=()=>({style:{},classList:{toggle(){}},setAttribute(){}});
  const state={muted:false,volume:.8,lastVolume:.8,playing:false};
  const audio={muted:false,volume:.8,paused:true};
  const queued=[],publicStates=[];let onHotkey;
  const ctx=vm.createContext({state,audio,playerStateReady:true,
    volFill:makeNode(),volKnob:makeNode(),volBtn:makeNode(),volPopMute:null,
    volumeControl:makeNode(),volVal:makeNode(),volTrack:makeNode(),isWideLayout:()=>true,
    publish:()=>{const snap={playing:false,muted:state.muted,volume:state.volume};publicStates.push(snap);ipcMain.emit('player:state',{sender:main.webContents},snap);},
    persistSoon(){},toast(){},window:{lumi:{onHotkey:fn=>{onHotkey=fn;}}}});
  vm.runInContext(slice("let lastPublishedVolume = '';",'function setVolumePopoverOpen(')+
    slice('function applyVolumeCap(percent)','let confirmCallback = null;')+
    slice('window.lumi.onHotkey((cmd) => {','// Phase 7：桌宠滚轮调音量的回传通道'),ctx);
  const run=code=>vm.runInContext(code,ctx);
  const send=main.webContents.send;main.webContents.send=(channel,value)=>{send(channel,value);if(channel==='hotkey')queued.push(value);};
  const flush=()=>{while(queued.length)onHotkey(queued.shift());};
  const actual=(volume,muted)=>{assert.equal(audio.volume,volume);assert.equal(audio.muted,muted);assert.equal(state.volume,volume);assert.equal(state.muted,muted);assert.equal(publicStates.at(-1).volume,volume);assert.equal(publicStates.at(-1).muted,muted);};
  const save=async()=>{await invoke('state:save',{volume:state.volume,muted:state.muted,lastVolume:state.lastVolume,focusMuteOwned:run('focusMuteOwned')});return JSON.parse(fs.readFileSync(file));};
  await invoke('focus:update-config',{muteDuringFocus:true});
  run('paintVolume()');actual(.8,false);
  // Start and stop without a state receipt still deliver in order.
  await invoke('focus:start',{minutes:5});await invoke('focus:stop');
  assert.deepEqual(queued,['focus-mute-on','focus-mute-off']);flush();actual(.8,false);
  // A later cap remains in force when focus releases its mute.
  await invoke('focus:start',{minutes:5});flush();actual(.8,true);
  assert.equal((await save()).muted,false);
  run('applyVolumeCap(0)');actual(0,true);assert.equal(state.lastVolume,.8);
  await invoke('focus:stop');flush();actual(0,false);assert.equal(state.lastVolume,.8);
  assert.equal((await save()).volume,0);
  // Starting at zero with a saved positive volume is also safe.
  await invoke('focus:start',{minutes:5});flush();actual(0,true);
  await invoke('focus:start',{mode:'break',minutes:3});flush();actual(0,false);
  // General user unmute still deliberately restores last positive volume.
  onHotkey('mute-toggle');actual(0,true);onHotkey('mute-toggle');actual(.8,false);
  await invoke('focus:start',{minutes:5});flush();run('applyVolumeCap(30)');actual(.3,true);
  await invoke('focus:stop');flush();actual(.3,false);
  // Starting with user-owned mute, even a delayed main view, never acquires it.
  onHotkey('mute-toggle');actual(.3,true);
  await invoke('focus:start',{minutes:5});flush();assert.equal(run('focusMuteOwned'),false);
  assert.equal((await save()).muted,true);
  await invoke('focus:stop');flush();actual(.3,true);
  onHotkey('mute-toggle');actual(.3,false);
  // User overrides the temporary mute; pause/resume must not reassert it.
  await invoke('focus:start',{minutes:5});flush();actual(.3,true);
  onHotkey('mute-toggle');actual(.3,false);assert.equal(run('focusMuteOwned'),false);
  await invoke('focus:pause');await invoke('focus:resume');assert.equal(queued.length,0);
  // Remuting explicitly remains user-owned even if release follows.
  onHotkey('mute-toggle');actual(.3,true);
  await invoke('focus:stop');flush();actual(.3,true);assert.equal((await save()).muted,true);
  // Internal commands are not public pet commands.
  ipcMain.emit('pet:command',{},'focus-mute-off');assert.equal(queued.length,0);
});

test('lyrics IPC declines retired AI reconstruction and skips legacy cache without a model call',async t=>{
  const {invoke,net,file}=await boot(t,{settings:{lyricsAutoFetch:true,lyricsAiGenerate:true,companionAiEnabled:true}});
  const {cacheKey}=require('../lib/lyrics-source');
  const query={title:'Fixture A',artist:'Fixture Artist',duration:30};
  const other={title:'Fixture B',artist:'Fixture Artist',duration:30};
  const cacheFile=path.join(path.dirname(file),'lyrics-cache.json');
  const marker={
    [cacheKey(query)]:{source:'ai',lrc:'[00:01.00] legacy synthetic marker',at:1},
    [cacheKey(other)]:{source:'lrclib',lrc:'[00:02.00] other synthetic marker',at:2}
  };
  fs.writeFileSync(cacheFile,JSON.stringify(marker));
  let calls=0;
  net.fetch=async url=>{
    calls++;assert.match(String(url),/^https:\/\/lrclib\.net\/api\/get\?/);
    return Response.json({trackName:query.title,artistName:query.artist,duration:30,syncedLyrics:'[00:03.00] synthetic sourced marker'});
  };
  assert.equal((await invoke('system:get-status')).settings.lyricsAiGenerate,false);
  assert.equal((await invoke('lyrics:ai-generate',query)).reason,'disabled');
  assert.deepEqual(JSON.parse(fs.readFileSync(cacheFile,'utf8')),marker);
  assert.equal(calls,0);
  const actual=await invoke('lyrics:fetch',query);
  assert.equal(actual.ok,true);assert.equal(actual.source,'lrclib');assert.match(actual.syncedLrc,/sourced marker/);assert.equal(calls,1);
  assert.equal((await invoke('lyrics:fetch',query)).reason,'cache');assert.equal(calls,1);
  assert.equal((await invoke('lyrics:fetch',other)).reason,'cache');assert.equal(calls,1);
  await invoke('state:save',{settings:{lyricsAiGenerate:true,lyricsAutoFetch:false}});
  assert.equal((await invoke('system:get-status')).settings.lyricsAiGenerate,false);
  assert.equal((await invoke('lyrics:fetch',query)).reason,'disabled');assert.equal(calls,1);
  const audioPath=path.join(path.dirname(file),'fixture.wav');
  fs.writeFileSync(path.join(path.dirname(file),'fixture.lrc'),'[00:01.00] local sidecar marker');
  assert.equal(await invoke('lyrics:read',audioPath),'[00:01.00] local sidecar marker');
});
