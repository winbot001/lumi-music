'use strict';

const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  protocol,
  net,
  screen,
  shell,
  Tray,
  Menu,
  nativeImage,
  globalShortcut,
  Notification,
  powerMonitor,
  safeStorage,
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { execFileSync, spawn } = require('node:child_process');

const { Store } = require('./lib/store');
const { readTrackMeta, readTrackMetaAsync } = require('./lib/metadata');
const { repairText, repairTrack } = require('./lib/text-repair');
const petPhysics = require('./lib/pet-physics');
const online = require('./lib/online');
const systemShell = require('./lib/system-shell');
const { PetMemory } = require('./lib/pet-memory');
const focus = require('./lib/focus');
const presenceGuard = require('./lib/presence-guard');
const overlay = require('./lib/overlay');
const companion = require('./lib/pet-companion');

const ROOT = __dirname;
const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.wma', '.aiff', '.aif']);
// lumi:// 允许对外暴露的扩展名：仅媒体与图片，避免变成任意本地文件读取通道。
const SERVED_EXT = new Set([...AUDIO_EXT, '.mp4', '.jpg', '.jpeg', '.png', '.webp', '.gif']);
const SERVED_IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const IS_SNAPSHOT = process.argv.includes('--snapshot');
const IS_PET_PREVIEW = process.argv.includes('--pet-preview');
const IS_DEV = !app.isPackaged;

const PLAYER_SIZE = { width: 1080, height: 700 };
const COMPACT_SIZE = { width: 440, height: 700 };
// The robot keeps its 117 x 160 scene; the extra room is for the HUD.
const PET_SIZE = { width: 260, height: 236 };
// --pet-preview 专用：下方留出状态库调试栏，正式窗口尺寸完全不变。
const PET_PREVIEW_SIZE = { width: 600, height: 520 };

let store;
let mainWindow = null;
let petWindow = null;
let tray = null;
let isMini = false;
let cursorTimer = null;
let lastCursor = { x: 0, y: 0 };
let lastPlayerState = { playing: false, title: '', artist: '', cover: '', beat: 0.6, hasTrack: false, muted: false };
let lastBeat = null;
let petDrag = null;
let petGlide = null;
// ---------------------------------------------------------------- system shell state
let settings = systemShell.normalizeSettings(null);
let shortcutRegistry = null;
let shortcutStatuses = [];
let autoLaunchState = systemShell.resolveAutoLaunch({ enabled: false, isPackaged: false });
let notificationPolicy = systemShell.createNotificationPolicy();
let trayMenuItems = [];
let lastTraySignature = '';
let lastTrackNotificationKey = '';
let quiting = false;
let doubleClickDelay = 500;
let windowResize = null;
let windowDrag = null;
let windowMorph = null;
let lastWideBounds = null;
// ---------------------------------------------------------------- Phase 6 memory
let petMemory = null;
let memoryOpen = null;

// ---------------------------------------------------------------- focus state
let focusTimer = null;
let focusStore = null;
let focusTicker = null;
let focusTicksSincePersist = 0;
let focusMuteApplied = false;
let focusRestoreInfo = { restored: false, expired: false, expiredPhase: '', noticed: false };

// ---------------------------------------------------------------- Phase 7 state
// 桌面歌词独立窗：位置落 state.json 的 lyricsPos，点击穿透由 settings.lyricsClickThrough 控制。
let lyricsWindow = null;
let lyricsFontScale = 1;
let lastLyrics = null;
// 在场守卫：锁屏 / 休眠 / 全屏 / 手动隐藏四类抑制原因。
const presence = presenceGuard.createPresenceGuard();
let fullscreenWatch = null;
let fullscreenSupported = false;
let fullscreenSample = null;
let fullscreenUserOverrideUntil = 0;
// 可选模型对话 + 语音：全部本地优先，模型默认关闭。
let companionRouter = null;
let companionConfig = { baseUrl: '', model: '', apiKey: '', apiKeyEnc: '' };
let companionHistory = [];
let companionLastRoute = '';
let listenMeter = null;
let companionShortcutRegistered = false;

function repairStoredTrackText() {
  const patch = {};
  for (const key of ['library', 'queue']) {
    const items = store.get(key);
    if (!Array.isArray(items)) continue;
    let changed = false;
    const repaired = items.map((track) => {
      const next = repairTrack(track);
      if (next !== track) changed = true;
      return next;
    });
    if (changed) patch[key] = repaired;
  }

  const current = repairTrack(store.get('current'));
  if (current !== store.get('current')) patch.current = current;
  if (Object.keys(patch).length) store.merge(patch);
}

// Windows 的双击间隔由系统设置决定。宠物需要同时支持单击播放和双击
// 打开播放器，因此单击动作必须等待完整系统窗口，避免较慢的双击误触。
function readWindowsDoubleClickDelay() {
  if (process.platform !== 'win32') return 500;
  try {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const output = execFileSync(path.join(systemRoot, 'System32', 'reg.exe'), [
      'query',
      'HKCU\\Control Panel\\Mouse',
      '/v',
      'DoubleClickSpeed',
    ], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 1500,
    });
    const match = output.match(/DoubleClickSpeed\s+REG_\w+\s+(\d+)/i);
    const value = match ? Number(match[1]) : NaN;
    return Number.isFinite(value) ? Math.max(220, Math.min(900, value)) : 500;
  } catch {
    return 500;
  }
}

// ---------------------------------------------------------------- storage

function userDir() {
  return path.join(app.getPath('userData'));
}

function coverDir() {
  const dir = path.join(userDir(), 'covers');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------------------------------------------------------------- protocol

// 自定义协议：媒体与封面统一走 lumi://，便于 WebAudio 分析（带 CORS 头）
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lumi',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true, corsEnabled: true },
  },
]);

function registerProtocol() {
  protocol.handle('lumi', async (request) => {
    try {
      const url = new URL(request.url);
      let filePath = '';
      if (url.hostname === 'file') {
        filePath = decodeURIComponent(url.pathname).replace(/^\//, '');
        // Windows 盘符路径：/F:/xxx
        if (/^[a-zA-Z]:/.test(filePath) === false && /^[A-Za-z]:/.test(decodeURIComponent(url.pathname).slice(1))) {
          filePath = decodeURIComponent(url.pathname).slice(1);
        }
        filePath = path.normalize(filePath);
        // 只允许播放媒体和封面，避免这个协议被当成任意本地文件读取通道。
        if (!path.isAbsolute(filePath) || !SERVED_EXT.has(path.extname(filePath).toLowerCase())) {
          return new Response('Forbidden', { status: 403 });
        }
      } else if (url.hostname === 'cover') {
        filePath = path.join(coverDir(), path.basename(url.pathname));
        if (!SERVED_IMAGE_EXT.has(path.extname(filePath).toLowerCase())) {
          return new Response('Forbidden', { status: 403 });
        }
      } else {
        return new Response('Not Found', { status: 404 });
      }

      const stat = await fsp.stat(filePath);
      if (!stat.isFile()) return new Response('Not Found', { status: 404 });

      const headers = {
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
      };

      // 音频播放需要 Range 支持，才能拖动进度条
      const range = request.headers.get('range');
      const type = mimeOf(filePath);
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? parseInt(m[1], 10) : 0;
        let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
        if (Number.isNaN(start)) start = 0;
        if (Number.isNaN(end) || end >= stat.size) end = stat.size - 1;
        if (start > end) start = 0;
        const stream = fs.createReadStream(filePath, { start, end });
        return new Response(streamToWeb(stream), {
          status: 206,
          headers: {
            ...headers,
            'Content-Type': type,
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Content-Length': String(end - start + 1),
          },
        });
      }

      const stream = fs.createReadStream(filePath);
      return new Response(streamToWeb(stream), {
        status: 200,
        headers: { ...headers, 'Content-Type': type, 'Content-Length': String(stat.size) },
      });
    } catch (err) {
      return new Response('Not Found: ' + err.message, { status: 404 });
    }
  });
}

function streamToWeb(nodeStream) {
  return new ReadableStream({
    start(controller) {
      nodeStream.on('data', (chunk) => controller.enqueue(new Uint8Array(chunk)));
      nodeStream.on('end', () => {
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
      nodeStream.on('error', (err) => {
        try {
          controller.error(err);
        } catch {
          /* ignore */
        }
      });
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}

function mimeOf(file) {
  const ext = path.extname(file).toLowerCase();
  return (
    {
      '.mp3': 'audio/mpeg',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.wav': 'audio/wav',
      '.ogg': 'audio/ogg',
      '.oga': 'audio/ogg',
      '.opus': 'audio/ogg',
      '.wma': 'audio/x-ms-wma',
      '.aiff': 'audio/aiff',
      '.aif': 'audio/aiff',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.gif': 'image/gif',
      '.svg': 'image/svg+xml',
      '.css': 'text/css',
      '.js': 'text/javascript',
      '.html': 'text/html',
    }[ext] || 'application/octet-stream'
  );
}

// ---------------------------------------------------------------- windows

const RESIZE_MIN = { width: 360, height: 540 };
const RESIZE_DIRECTIONS = new Set(['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);

function startWindowResize(direction) {
  if (!mainWindow || mainWindow.isDestroyed() || isMini) return;
  if (!RESIZE_DIRECTIONS.has(direction)) return;
  stopWindowMorph();
  stopWindowResize();

  if (mainWindow.isMaximized()) mainWindow.unmaximize();

  const startCursor = screen.getCursorScreenPoint();
  windowResize = {
    direction,
    startBounds: mainWindow.getBounds(),
    startCursor,
    lastCursor: { x: startCursor.x, y: startCursor.y },
    moved: false,
    area: screen.getDisplayMatching(mainWindow.getBounds()).workArea,
  };

  windowResize.timer = setInterval(applyWindowResize, 16);
}

function applyWindowResize() {
  if (!windowResize || !mainWindow || mainWindow.isDestroyed()) {
    stopWindowResize();
    return;
  }

  const { direction, startBounds, startCursor, lastCursor, area } = windowResize;
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x === lastCursor.x && cursor.y === lastCursor.y) return;
  const dx = cursor.x - startCursor.x;
  const dy = cursor.y - startCursor.y;
  // 只是按住边缘还没真正拖动时不要动窗口，避免高 DPI 下的一两像素抖动
  // 被当成缩放，出现"一按住窗口就变大"。
  if (!windowResize.moved && Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
  windowResize.moved = true;
  windowResize.lastCursor = { x: cursor.x, y: cursor.y };
  let left = startBounds.x;
  let top = startBounds.y;
  let right = startBounds.x + startBounds.width;
  let bottom = startBounds.y + startBounds.height;

  if (direction.includes('e')) right = startBounds.x + startBounds.width + dx;
  if (direction.includes('s')) bottom = startBounds.y + startBounds.height + dy;
  if (direction.includes('w')) left = startBounds.x + dx;
  if (direction.includes('n')) top = startBounds.y + dy;

  right = Math.min(area.x + area.width, Math.max(left + RESIZE_MIN.width, right));
  bottom = Math.min(area.y + area.height, Math.max(top + RESIZE_MIN.height, bottom));
  left = Math.max(area.x, Math.min(right - RESIZE_MIN.width, left));
  top = Math.max(area.y, Math.min(bottom - RESIZE_MIN.height, top));

  mainWindow.setBounds({
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  });
}

function stopWindowResize() {
  if (!windowResize) return;
  clearInterval(windowResize.timer);
  windowResize = null;
  if (mainWindow && !mainWindow.isDestroyed() && !isMini) {
    store.set('windowBounds', mainWindow.getBounds());
  }
}

// frameless 窗口在部分 Windows 缩放下会丢失原生拖动区域，这里改用屏幕
// 鼠标坐标驱动窗口移动，拖动时不会受渲染进程鼠标事件边界影响。
function startWindowDrag() {
  if (!mainWindow || mainWindow.isDestroyed() || isMini) return;
  stopWindowMorph();
  stopWindowDrag();
  if (mainWindow.isMaximized()) return;
  const startCursor = screen.getCursorScreenPoint();
  const startBounds = mainWindow.getBounds();
  windowDrag = {
    startBounds,
    startCursor,
    lastCursor: { x: startCursor.x, y: startCursor.y },
    moved: false,
    area: screen.getDisplayMatching(startBounds).workArea,
  };
  windowDrag.timer = setInterval(applyWindowDrag, 16);
}

function applyWindowDrag() {
  if (!windowDrag || !mainWindow || mainWindow.isDestroyed()) {
    stopWindowDrag();
    return;
  }
  const { startBounds, startCursor, lastCursor, area } = windowDrag;
  const cursor = screen.getCursorScreenPoint();
  // 鼠标没动时不触发窗口 API；否则 Windows 125%/150% DPI 下每帧重复调用会造成宽高漂移。
  if (cursor.x === lastCursor.x && cursor.y === lastCursor.y) return;
  if (!windowDrag.moved && Math.abs(cursor.x - startCursor.x) < 2 && Math.abs(cursor.y - startCursor.y) < 2) {
    return;
  }
  windowDrag.moved = true;
  windowDrag.lastCursor = { x: cursor.x, y: cursor.y };
  const minVisibleX = 110;
  const minVisibleY = 48;
  const x = Math.max(
    area.x - startBounds.width + minVisibleX,
    Math.min(area.x + area.width - minVisibleX, startBounds.x + cursor.x - startCursor.x)
  );
  const y = Math.max(
    area.y,
    Math.min(area.y + area.height - minVisibleY, startBounds.y + cursor.y - startCursor.y)
  );
  // 150% DPI 下 setPosition 会逐次把窗口撑大 +1px；改用锁定原始宽高的 setBounds 防止滚雪球膨胀。
  mainWindow.setBounds({
    x: Math.round(x),
    y: Math.round(y),
    width: startBounds.width,
    height: startBounds.height,
  });
}

function stopWindowDrag() {
  if (!windowDrag) return;
  clearInterval(windowDrag.timer);
  windowDrag = null;
  if (mainWindow && !mainWindow.isDestroyed() && !isMini) {
    store.set('windowBounds', mainWindow.getBounds());
  }
}

function easeSpringBezier(t) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  // Exact cubic-bezier(0.22, 1, 0.36, 1) matching CSS --ease-spring
  let u = t;
  for (let i = 0; i < 5; i++) {
    const inv = 1 - u;
    const x = 3 * inv * inv * u * 0.22 + 3 * inv * u * u * 0.36 + u * u * u;
    const dx = 3 * inv * inv * 0.22 + 6 * inv * u * 0.14 + 3 * u * u * 0.64;
    if (Math.abs(dx) < 1e-5) break;
    u = Math.max(0, Math.min(1, u - (x - t) / dx));
  }
  const inv = 1 - u;
  return 1 - inv * inv * inv;
}

function stopWindowMorph() {
  if (!windowMorph) return;
  clearInterval(windowMorph.timer);
  const done = windowMorph.resolve;
  const result = { compact: windowMorph.toCompact, bounds: mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : windowMorph.to };
  windowMorph = null;
  if (done) done(result);
}

function animateWindowBounds(from, to, toCompact, durationMs = 380) {
  stopWindowMorph();
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve({ compact: toCompact, bounds: to });
  const fromCx = from.x + from.width / 2;
  const toCx = to.x + to.width / 2;
  const startAt = Date.now();
  let lastKey = '';

  return new Promise((resolve) => {
    const step = () => {
      if (!mainWindow || mainWindow.isDestroyed() || isMini) {
        stopWindowMorph();
        return;
      }
      const raw = Math.min(1, (Date.now() - startAt) / durationMs);
      const e = easeSpringBezier(raw);
      const width = raw >= 1 ? to.width : Math.max(RESIZE_MIN.width, Math.round(from.width + (to.width - from.width) * e));
      const height = raw >= 1 ? to.height : Math.max(RESIZE_MIN.height, Math.round(from.height + (to.height - from.height) * e));
      const cx = fromCx + (toCx - fromCx) * e;
      const x = raw >= 1 ? to.x : Math.round(cx - width / 2);
      const y = raw >= 1 ? to.y : Math.round(from.y + (to.y - from.y) * e);
      const key = x + ',' + y + ',' + width + ',' + height;
      if (key !== lastKey) {
        lastKey = key;
        mainWindow.setBounds({ x, y, width, height }, false);
      }
      if (raw >= 1) {
        clearInterval(windowMorph.timer);
        windowMorph = null;
        store.setDeferred('windowBounds', to);
        resolve({ compact: toCompact, bounds: to });
      }
    };

    windowMorph = { to, toCompact, resolve, timer: setInterval(step, 12) };
    step();
  });
}

function hideMainToTray() {
  stopWindowMorph();
  stopWindowResize();
  stopWindowDrag();
  ensurePet();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide();
  if (petWindow && !petWindow.isDestroyed()) {
    petWindow.showInactive();
    raisePet();
  }
  startCursorTracking();
}

function clampBoundsToWorkArea(bounds) {
  const width = Math.max(RESIZE_MIN.width, Math.round(bounds.width || PLAYER_SIZE.width));
  const height = Math.max(RESIZE_MIN.height, Math.round(bounds.height || PLAYER_SIZE.height));
  const display = screen.getDisplayMatching({
    x: Math.round(bounds.x || 0),
    y: Math.round(bounds.y || 0),
    width,
    height,
  });
  const area = display.workArea;
  const x = Math.max(area.x, Math.min(area.x + area.width - width, Math.round(bounds.x || area.x)));
  const y = Math.max(area.y, Math.min(area.y + area.height - height, Math.round(bounds.y || area.y)));
  return { x, y, width: Math.min(width, area.width), height: Math.min(height, area.height) };
}

function createMainWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const targetWidth = Math.min(PLAYER_SIZE.width, Math.max(RESIZE_MIN.width, area.width - 40));
  const targetHeight = Math.min(PLAYER_SIZE.height, Math.max(RESIZE_MIN.height, area.height - 40));
  const startBounds = {
    width: targetWidth,
    height: targetHeight,
    x: Math.round(area.x + (area.width - targetWidth) / 2),
    y: Math.round(area.y + Math.max(0, (area.height - targetHeight) / 2)),
  };
  mainWindow = new BrowserWindow({
    ...startBounds,
    minWidth: RESIZE_MIN.width,
    minHeight: RESIZE_MIN.height,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: '#0d0c12',
    titleBarStyle: 'hidden',
    trafficLightPosition: { x: 16, y: 18 },
    resizable: true,
    maximizable: true,
    fullscreenable: false,
    icon: path.join(ROOT, 'assets', process.platform === 'win32' && fs.existsSync(path.join(ROOT, 'assets', 'icon.ico')) ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // 播放器窗口允许 Chromium 在隐藏时降频；桌宠窗口保持全速，
      // 否则睡眠/跳舞动画会卡顿。
    },
  });

  mainWindow.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  mainWindow.webContents.on('did-finish-load', () => {
    // 首次加载后把常驻状态推给设置页，避免渲染进程轮询。
    broadcastSystemStatus();
    broadcastPetSettings();
    broadcastMemoryState();
    broadcastFocusState('init');
    notifyFocusRestore();
  });
  mainWindow.once('ready-to-show', () => {
    if (!IS_SNAPSHOT && !IS_PET_PREVIEW) {
      const layoutVer = store.get('uiLayoutVersion');
      const bounds = store.get('windowBounds');
      if (layoutVer === 2 && Number.isFinite(bounds?.width) && bounds.width > 0) {
        mainWindow.setBounds(clampBoundsToWorkArea(bounds));
      } else {
        store.merge({ uiLayoutVersion: 2, windowBounds: startBounds });
      }
      const pinned = !!store.get('alwaysOnTop', false);
      if (pinned) mainWindow.setAlwaysOnTop(true, 'floating');
      mainWindow.show();
      if (pinned) setTimeout(raisePet, 60);
      refreshTrayMenu();
    }
  });
  mainWindow.on('show', () => refreshTrayMenu());
  mainWindow.on('hide', () => refreshTrayMenu());

  mainWindow.on('resize', () => {
    if (mainWindow && !isMini && !windowResize && !windowMorph) store.setDeferred('windowBounds', mainWindow.getBounds());
  });
  mainWindow.on('move', () => {
    // move 在高 DPI 拖动时会连续触发几十次，落盘必须防抖，否则每次都要同步写整份 JSON。
    if (mainWindow && !isMini && !windowDrag && !windowMorph) store.setDeferred('windowBounds', mainWindow.getBounds());
  });

  mainWindow.on('focus', () => {
    // 播放器每次获得焦点都重新抬升桌宠，避免被 Windows 重新排序后压到下面。
    setTimeout(raisePet, 30);
    refreshTrayMenu();
  });

  mainWindow.on('close', (evt) => {
    if (!quiting) {
      evt.preventDefault();
      enterMini();
      mainWindow.webContents.send('app:mode', 'mini');
    }
  });

  mainWindow.on('closed', () => {
    stopWindowMorph();
    stopWindowResize();
    mainWindow = null;
  });
}

function createPetWindow() {
  const petSize = IS_PET_PREVIEW ? PET_PREVIEW_SIZE : PET_SIZE;
  const petBounds = loadPetBounds(petSize);

  petWindow = new BrowserWindow({
    ...petBounds,
    width: petSize.width,
    height: petSize.height,
    x: petBounds.x,
    y: petBounds.y,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    acceptFirstMouse: true,
    roundedCorners: false,
    title: 'Lumi',
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });

  petWindow.setAlwaysOnTop(true, 'screen-saver');
  petWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (IS_PET_PREVIEW) {
    // 仅调试窗口带 ?preview=1；正式模式与 --snapshot 仍加载无参数页面，零调试 UI。
    petWindow.loadFile(path.join(ROOT, 'renderer', 'pet.html'), { query: { preview: '1' } });
  } else {
    petWindow.loadFile(path.join(ROOT, 'renderer', 'pet.html'));
  }
  petWindow.webContents.on('did-finish-load', () => {
    syncPet();
    broadcastPetSettings();
    // 记忆快照必须在桌宠脚本注册 onMemoryState 之后送达：load 完成事件满足该时序。
    broadcastMemoryState();
    // 桌宠可能比播放器晚加载：补发当前专注快照，恢复中的专注不会漏表演。
    broadcastFocusState('init');
    try {
      petWindow.setIgnoreMouseEvents(true, { forward: true });
    } catch {
      /* older electron */
    }
    // The desktop pet is part of the app shell: it lives for as long as the
    // app runs, regardless of whether the player window is open.
    if (!IS_SNAPSHOT) {
      petWindow.showInactive();
      startCursorTracking();
    }
  });

  petWindow.on('show', () => {
    startCursorTracking();
    syncPet();
    refreshTrayMenu();
  });
  petWindow.on('hide', () => {
    stopCursorTracking();
    stopPetGlide();
    petDrag = null;
    refreshTrayMenu();
  });

  petWindow.on('move', () => {
    if (petWindow && !IS_SNAPSHOT) {
      const b = petWindow.getBounds();
      // 拖动时 setPosition 约每 45ms 一次，这里只更新内存并延后落盘。
      store.setDeferred('petPos', { x: b.x, y: b.y });
    }
  });

  petWindow.on('closed', () => {
    stopPetGlide();
    petWindow = null;
    stopCursorTracking();
    petDrag = null;
  });
}

function syncPet() {
  if (!petWindow || petWindow.isDestroyed()) return;
  try {
    const b = petWindow.getBounds();
    const p = screen.getCursorScreenPoint();
    petWindow.webContents.send('player:state', lastPlayerState);
    if (lastBeat) petWindow.webContents.send('player:beat', lastBeat);
    petWindow.webContents.send('cursor:pos', { x: p.x - b.x, y: p.y - b.y, screenX: p.x, screenY: p.y });
  } catch {
    /* window may still be loading */
  }
}

function loadPetBounds(size = PET_SIZE) {
  const saved = store.get('petPos');
  const primary = screen.getPrimaryDisplay().workArea;
  if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) {
    // 用保存位置所在的显示器判断，否则放在副屏上的宠物重启后会被拽回主屏。
    const display = screen.getDisplayMatching({
      x: Math.round(saved.x),
      y: Math.round(saved.y),
      width: size.width,
      height: size.height,
    });
    const area = display.workArea;
    const visible =
      saved.x > area.x - size.width + 80 &&
      saved.y > area.y - size.height + 80 &&
      saved.x < area.x + area.width - 80 &&
      saved.y < area.y + area.height - 60;
    if (visible) {
      if (IS_PET_PREVIEW) {
        return {
          x: Math.max(area.x, Math.min(area.x + area.width - size.width, Math.round(saved.x))),
          y: Math.max(area.y, Math.min(area.y + area.height - size.height, Math.round(saved.y))),
        };
      }
      return { x: Math.round(saved.x), y: Math.round(saved.y) };
    }
  }
  return {
    x: primary.x + primary.width - size.width - 24,
    y: primary.y + primary.height - size.height - 12,
  };
}

function ensurePet() {
  if (!petWindow || petWindow.isDestroyed()) createPetWindow();
}

function raisePet() {
  if (!petWindow || petWindow.isDestroyed() || !petWindow.isVisible()) return;
  petWindow.setAlwaysOnTop(true, 'screen-saver');
  petWindow.moveTop();
}

function enterMini() {
  stopWindowResize();
  ensurePet();
  isMini = true;
  if (mainWindow) mainWindow.hide();
  if (petWindow) {
    petWindow.showInactive();
    raisePet();
    petWindow.webContents.send('app:mode', 'mini');
  }
  startCursorTracking();
}

function exitMini() {
  isMini = false;
  if (petWindow) {
    const b = petWindow.getBounds();
    store.set('petPos', { x: b.x, y: b.y });
    // Keep the pet visible while the player is open, and keep the pet above
    // the player window after it regains focus.
    petWindow.showInactive();
    raisePet();
    petWindow.webContents.send('app:mode', 'normal');
  }
  if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('app:mode', 'normal');
    // Windows 在播放器抢到焦点后可能重排 Z 序，抬升一次宠物保证它仍在最上层。
    setTimeout(raisePet, 60);
  }
  startCursorTracking();
}

// ---------------------------------------------------------------- cursor tracking

function startCursorTracking() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed()) return;
    const p = screen.getCursorScreenPoint();
    if (petDrag) {
      const nextX = Math.round(petDrag.winX + p.x - petDrag.startX);
      const nextY = Math.round(petDrag.winY + p.y - petDrag.startY);
      petWindow.setPosition(nextX, nextY);
      // 采样最近 ~80ms 的窗口位移，松手时换算成释放速度
      if (petDrag.sampler) petDrag.sampler.push(nextX, nextY, Date.now());
      lastCursor = p;
    }
    if (Math.abs(p.x - lastCursor.x) < 2 && Math.abs(p.y - lastCursor.y) < 2) return;
    lastCursor = p;
    try {
      const b = petWindow.getBounds();
      petWindow.webContents.send('cursor:pos', {
        x: p.x - b.x,
        y: p.y - b.y,
        screenX: p.x,
        screenY: p.y,
      });
    } catch {
      /* window may be closing */
    }
  }, 45);
}

function stopCursorTracking() {
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = null;
}

// ---------------------------------------------------------------- system shell

// 设置项：全部落在 state.json 的 settings 字段下，由 lib/system-shell 统一收敛。
function currentTrackSummary(limit = 34) {
  if (!lastPlayerState || !lastPlayerState.hasTrack) return '尚未播放';
  const text = [lastPlayerState.title, lastPlayerState.artist].filter(Boolean).join(' — ') || '未知歌曲';
  return text.length > limit ? text.slice(0, Math.max(1, limit - 1)) + '…' : text;
}

function petWindowAlive() {
  return !!petWindow && !petWindow.isDestroyed();
}

// 桌宠窗口由 Phase 2 / Phase 3 负责消费；这里只广播静默开关，避免跨阶段改文件。
function broadcastPetSettings() {
  if (!petWindowAlive()) return;
  try {
    petWindow.webContents.send('pet:settings', {
      dnd: !!settings.dnd,
      notificationsEnabled: !!settings.notificationsEnabled,
      quiet: !!(settings.dnd || !settings.notificationsEnabled),
      // Phase 7：语音朗读开关与桌面歌词开关注入桌宠窗口，供气泡口型与跟唱使用。
      voiceEnabled: !!settings.voiceEnabled,
      desktopLyrics: !!settings.desktopLyrics,
    });
  } catch {
    /* 窗口可能正在加载 */
  }
}

// ---------------------------------------------------------------- Phase 6 · memory bridge

// 记忆只在本地：主进程是唯一读写方，渲染进程只通过 IPC 拿快照。
function memoryPayload() {
  if (!petMemory) return { data: null, open: null };
  return { data: petMemory.snapshot(), open: memoryOpen };
}

function broadcastMemoryState() {
  const payload = memoryPayload();
  for (const win of [mainWindow, petWindow]) {
    if (!win || win.isDestroyed()) continue;
    try {
      win.webContents.send('memory:state', payload);
    } catch {
      /* 窗口可能尚未 load 完成 */
    }
  }
}

// 跨午夜时桌宠/设置页也会调用 memory:get，这里顺手把“新的一天”结算掉。
// onAppOpen 是幂等的：同一天再次调用只刷新 Top5，不会重复增加 seenDays，
// 但会返回 isNewDay=false。因此必须把当天已经发生过的跨日标记保留下来，
// 否则桌宠的 memoryGet 兜底会把开机快照里的 next_day 上下文冲掉。
function refreshMemoryOpen() {
  if (!petMemory) return null;
  try {
    const previous = memoryOpen;
    const next = petMemory.onAppOpen();
    if (previous && previous.isNewDay && previous.today === next.today) next.isNewDay = true;
    memoryOpen = next;
  } catch (err) {
    console.error('[memory] open failed', err);
  }
  return memoryOpen;
}

function systemStatus() {
  return {
    settings,
    isDev: IS_DEV,
    isPackaged: app.isPackaged,
    isSnapshot: IS_SNAPSHOT,
    platform: process.platform,
    shortcuts: shortcutStatuses.map((item) => ({ ...item })),
    shortcutsEnabled: !!settings.globalShortcutsEnabled,
    autoLaunch: { ...autoLaunchState },
    notificationsSupported: typeof Notification !== 'undefined' && typeof Notification.isSupported === 'function'
      ? Notification.isSupported()
      : false,
    notificationKinds: Object.keys(systemShell.NOTIFICATION_KINDS),
    tray: { items: trayMenuItems.map((item) => ({ ...item })) },
    focus: focusStatus(),
    // Phase 7：桌面歌词窗 / 在场守卫 / 可选模型对话的真实状态。
    lyrics: lyricsPublicState(),
    presence: presencePublicState(),
    companion: companionPublicConfig(),
    companionShortcut: {
      accelerator: systemShell.COMPANION_SHORTCUT.accelerator,
      label: systemShell.COMPANION_SHORTCUT.label,
      registered: !!companionShortcutRegistered,
    },
  };
}

function broadcastSystemStatus() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.webContents.send('system:status', systemStatus());
  } catch {
    /* 主窗口可能尚未 load 完成 */
  }
}

// 主动播放器命令（全局快捷键 / 托盘 / 桌宠）走同一条白名单派发路径，
// 复用既有的 hotkey 通道，渲染进程无需区分命令来源。
const PLAYER_COMMANDS = new Set(['toggle', 'play', 'pause', 'next', 'prev', 'like', 'mute-toggle']);

function runPlayerCommand(action) {
  if (!PLAYER_COMMANDS.has(action)) return false;
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  try {
    mainWindow.webContents.send('hotkey', action);
  } catch {
    return false;
  }
  return true;
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    return true;
  }
  if (!isMini && mainWindow.isVisible()) {
    hideMainToTray();
    return false;
  }
  exitMini();
  return true;
}

function togglePetVisibility() {
  ensurePet();
  if (!petWindowAlive()) return false;
  const locked = presence.has(presenceGuard.REASONS.LOCKED) || presence.has(presenceGuard.REASONS.SUSPENDED);
  if (petWindow.isVisible() && !presence.isSuppressed()) {
    // 用户主动收起：记成 manual 抑制，托盘「恢复桌宠显示」还能一键叫回来。
    presence.suppress(presenceGuard.REASONS.MANUAL, { visible: true });
    petWindow.hide();
    stopCursorTracking();
    stopPetGlide();
    petDrag = null;
    refreshTrayMenu();
    broadcastSystemStatus();
    return false;
  }
  // 锁屏 / 休眠期间不把桌宠顶到锁屏界面上。
  if (locked) return false;
  presence.releaseAll();
  fullscreenUserOverrideUntil = Date.now() + 90 * 1000;
  petWindow.showInactive();
  raisePet();
  startCursorTracking();
  syncPet();
  broadcastPetSettings();
  refreshTrayMenu();
  broadcastSystemStatus();
  return true;
}

function refreshAutoLaunch() {
  // 开发态（!app.isPackaged）只持久化开关，不写 Windows 注册表 / macOS 登录项。
  autoLaunchState = systemShell.applyAutoLaunch({
    app,
    enabled: !!settings.autoLaunch,
    isPackaged: app.isPackaged,
    platform: process.platform,
  });
  return autoLaunchState;
}

function handleShortcutAction(action) {
  if (action === 'toggle-pet') togglePetVisibility();
  else runPlayerCommand(action);
}

function refreshShortcutStatuses() {
  if (!shortcutRegistry) {
    shortcutRegistry = systemShell.createShortcutRegistry({
      globalShortcut,
      isSnapshot: IS_SNAPSHOT,
      onTrigger: handleShortcutAction,
    });
  }
  shortcutStatuses = shortcutRegistry.register({ settings });
  return shortcutStatuses;
}

// 设置变化后统一重算：自启、快捷键、托盘勾选与桌宠静默状态。
function applySystemSettings() {
  refreshAutoLaunch();
  refreshShortcutStatuses();
  refreshCompanionShortcut();
  broadcastPetSettings();
  // Phase 7：桌面歌词窗、全屏抑制检测器都要跟着设置即时生效。
  syncDesktopLyrics();
  syncFullscreenWatcher();
  applyLyricsClickThrough();
  refreshTrayMenu();
}

function updateSettings(patch) {
  const next = systemShell.mergeSettings(settings, patch);
  if (systemShell.settingsEqual(next, settings)) return systemStatus();
  settings = next;
  if (store) store.set('settings', settings);
  applySystemSettings();
  broadcastSystemStatus();
  return systemStatus();
}

// 通知：按类型做免打扰 / 焦点抑制 / 3 秒冷却门控；任何失败都安静降级。
function presentNotification({ kind = 'system', title = 'Lumi Music', body = '' } = {}) {
  const isMainFocused = !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused());
  if (!notificationPolicy.shouldNotify({ kind, settings, isMainFocused })) {
    return { shown: false, kind, reason: notificationPolicy.lastDecision.reason };
  }
  if (typeof Notification === 'undefined' || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) {
    return { shown: false, kind, reason: 'unsupported' };
  }
  try {
    const notification = new Notification({
      title: String(title || 'Lumi Music'),
      body: String(body || ''),
      silent: !!(settings.dnd || !settings.notificationsEnabled),
    });
    notification.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
    notification.show();
    return { shown: true, kind, reason: 'ok' };
  } catch (err) {
    console.warn('[system] notification failed:', err && err.message ? err.message : err);
    return { shown: false, kind, reason: 'error' };
  }
}

function trackNotificationKey(state) {
  if (!state || !state.hasTrack) return '';
  return `${state.title || ''}\u0000${state.artist || ''}`;
}

// ---------------------------------------------------------------- focus / pomodoro

// Phase 5：主进程持有唯一计时器。只有 focusing / breaking 才存在 1s 定时器，
// idle / paused / completed 全部零空转，守住空闲 CPU 红线。
function formatFocusRemaining(ms) {
  const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ':' + String(seconds).padStart(2, '0');
}

function focusStatus() {
  if (!focusTimer) return null;
  const snapshot = focusTimer.getSnapshot();
  return {
    ...snapshot,
    timerActive: !!focusTicker,
    restored: !!focusRestoreInfo.restored,
    restoreExpired: !!focusRestoreInfo.expired,
    restorePhase: focusRestoreInfo.expiredPhase || '',
    // 与真实托盘共用同一份菜单构造，便于无托盘环境做验收。
    trayItems: focusTrayItems().map((item) => ({
      label: String(item.label || ''),
      enabled: item.enabled !== false,
    })),
  };
}

function focusStatePayload(event) {
  const snapshot = focusStatus();
  if (!snapshot) return null;
  return { ...snapshot, event: event || '', now: Date.now() };
}

function sendFocusStateTo(win, event) {
  if (!win || win.isDestroyed()) return;
  const payload = focusStatePayload(event);
  if (!payload) return;
  try {
    win.webContents.send('focus:state', payload);
  } catch {
    /* 窗口可能仍在加载 */
  }
}

// 托盘 / 播放器 / 桌宠共用同一份精简快照；每次广播都顺带刷新托盘剩余分秒。
function broadcastFocusState(event) {
  sendFocusStateTo(mainWindow, event);
  sendFocusStateTo(petWindow, event);
  refreshTrayMenu();
  return focusStatePayload(event);
}

function persistFocus(force = false) {
  if (!focusStore || !focusTimer) return false;
  if (!force && focusTicksSincePersist < 15) return false;
  focusTicksSincePersist = 0;
  try {
    focusStore.save(focusTimer.serialize());
    return true;
  } catch (err) {
    console.warn('[focus] persist failed:', err && err.message ? err.message : err);
    return false;
  }
}

function syncFocusTicker() {
  const running = !!focusTimer && focusTimer.isRunning();
  if (running && !focusTicker) {
    focusTicker = setInterval(focusTick, 1000);
  } else if (!running && focusTicker) {
    clearInterval(focusTicker);
    focusTicker = null;
  }
}

function restoreFocusMute() {
  if (!focusMuteApplied) return;
  focusMuteApplied = false;
  if (lastPlayerState && lastPlayerState.muted) runPlayerCommand('mute-toggle');
}

function onFocusSessionComplete() {
  const snapshot = focusTimer ? focusTimer.getSnapshot() : null;
  if (!snapshot) return;
  // 专注期间自动静音过的话，结束时要恢复；用户自己解除静音则不再反向操作。
  restoreFocusMute();
  const config = focusTimer.getConfig();
  if (config.notifyOnComplete) {
    presentNotification({
      kind: 'focus',
      title: '番茄钟完成',
      body:
        '完成第 ' +
        snapshot.completedCount +
        ' 轮专注，' +
        (config.breakMinutes > 0 ? '休息 ' + config.breakMinutes + ' 分钟。' : '起来走两步。'),
    });
  }
}

function focusTick() {
  if (!focusTimer) return;
  const result = focusTimer.tick(Date.now());
  let event = '';
  let completed = false;
  for (const item of result.events) {
    if (!item || !item.type) continue;
    if (item.type === 'last5') event = 'last5';
    if (item.type === 'focus-complete') {
      event = 'complete';
      completed = true;
    }
    if (item.type === 'break-complete' && !event) event = 'break-complete';
  }
  if (completed) onFocusSessionComplete();
  focusTicksSincePersist += 1;
  if (result.events.length || focusTicksSincePersist >= 15) persistFocus(true);
  syncFocusTicker();
  broadcastFocusState(event);
}

function applyFocusMute() {
  if (!focusTimer) return;
  const config = focusTimer.getConfig();
  if (!config.muteDuringFocus || !lastPlayerState || lastPlayerState.muted || focusMuteApplied) return;
  focusMuteApplied = true;
  runPlayerCommand('mute-toggle');
}

function startFocus(payload) {
  if (!focusTimer) return null;
  const data = payload && typeof payload === 'object' ? payload : {};
  const now = Date.now();
  const isBreak = data.break === true || data.mode === 'break';
  const event = isBreak ? 'break-start' : 'start';
  if (isBreak) {
    // 专注中直接切到休息（rest_hint）也要把自动静音恢复掉。
    restoreFocusMute();
    focusTimer.startBreak({ minutes: data.minutes, durationMs: data.durationMs, now });
  } else {
    focusTimer.start({ minutes: data.minutes, durationMs: data.durationMs, now });
    focusRestoreInfo = { ...focusRestoreInfo, expired: false };
    applyFocusMute();
  }
  persistFocus(true);
  syncFocusTicker();
  return broadcastFocusState(event);
}

function pauseFocus() {
  if (!focusTimer) return null;
  focusTimer.pause(Date.now());
  persistFocus(true);
  syncFocusTicker();
  return broadcastFocusState('pause');
}

function resumeFocus() {
  if (!focusTimer) return null;
  focusTimer.resume(Date.now());
  applyFocusMute();
  persistFocus(true);
  syncFocusTicker();
  return broadcastFocusState('resume');
}

function stopFocus() {
  if (!focusTimer) return null;
  focusTimer.stop(Date.now());
  restoreFocusMute();
  persistFocus(true);
  syncFocusTicker();
  return broadcastFocusState('stop');
}

function updateFocusConfig(patch) {
  if (!focusTimer) return null;
  focusTimer.setConfig(patch && typeof patch === 'object' ? patch : {});
  persistFocus(true);
  return broadcastFocusState('config');
}

function notifyFocusRestore() {
  if (!focusTimer || !focusRestoreInfo.expired || focusRestoreInfo.noticed) return;
  focusRestoreInfo.noticed = true;
  if (!focusTimer.getConfig().notifyOnComplete) return;
  presentNotification({
    kind: 'focus',
    title: '上次专注已到期',
    body: '退出前的专注计时已经结束，已为你结算为完成一轮。',
  });
}

// 托盘插槽：Phase 4 预留的「开始 / 暂停 / 结束番茄钟」位置。
function focusTrayItems() {
  if (!focusTimer) return [];
  const snapshot = focusTimer.getSnapshot();
  const config = snapshot.config;
  let primary;
  if (snapshot.phase === focus.PHASES.FOCUSING) {
    primary = {
      label: `暂停专注 · 剩余 ${formatFocusRemaining(snapshot.remainingMs)}`,
      click: () => pauseFocus(),
    };
  } else if (snapshot.phase === focus.PHASES.PAUSED) {
    primary = {
      label: `继续专注 · 剩余 ${formatFocusRemaining(snapshot.remainingMs)}`,
      click: () => resumeFocus(),
    };
  } else if (snapshot.phase === focus.PHASES.BREAKING) {
    primary = {
      label: `休息中 · 剩余 ${formatFocusRemaining(snapshot.remainingMs)}`,
      enabled: false,
    };
  } else {
    primary = {
      label: `开始专注 (${config.focusMinutes}m)`,
      click: () => startFocus({ minutes: config.focusMinutes }),
    };
  }
  const items = [primary];
  if (focusTimer.isEngaged()) {
    items.push({
      label: snapshot.phase === focus.PHASES.BREAKING ? '结束休息' : '结束专注',
      click: () => stopFocus(),
    });
  }
  return items;
}

// ---------------------------------------------------------------- Phase 7 · presence guard

function petVisibleNow() {
  return petWindowAlive() && petWindow.isVisible();
}

function sendToPet(channel, payload) {
  if (!petWindowAlive()) return false;
  try {
    petWindow.webContents.send(channel, payload);
    return true;
  } catch {
    return false;
  }
}

function sendToMain(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  try {
    mainWindow.webContents.send(channel, payload);
    return true;
  } catch {
    return false;
  }
}

// 锁屏 / 休眠：桌宠立刻睡下并停掉光标轮询与惯性滑行，画面完全静止。
function hidePetForPresence(reason) {
  sendToPet('pet:presence', { mode: 'sleep', reason, label: presenceGuard.reasonLabel(reason) });
  if (!petWindowAlive()) return;
  stopPetGlide();
  petDrag = null;
  try {
    petWindow.hide();
  } catch {
    /* 正在关闭 */
  }
  stopCursorTracking();
}

// 解锁 / 唤醒：只有守卫判定「抑制前本来是可见的」才自动回来。
function showPetForPresence(reason) {
  ensurePet();
  if (!petWindowAlive()) return;
  try {
    petWindow.showInactive();
  } catch {
    return;
  }
  raisePet();
  startCursorTracking();
  syncPet();
  broadcastPetSettings();
  sendToPet('pet:presence', { mode: 'wake', reason, label: presenceGuard.reasonLabel(reason) });
}

function applyPresenceSuppression(reason) {
  const result = presence.suppress(reason, { visible: petVisibleNow() });
  if (result.shouldHide) hidePetForPresence(reason);
  refreshTrayMenu();
  broadcastSystemStatus();
  return result;
}

function releasePresenceSuppression(reason) {
  const result = presence.release(reason);
  if (result.shouldShow) showPetForPresence(reason);
  refreshTrayMenu();
  broadcastSystemStatus();
  return result;
}

/**
 * powerMonitor 事件入口：lock-screen / suspend -> 抑制，unlock-screen / resume -> 解除。
 * 映射表在 lib/presence-guard.js 里，未知事件直接忽略。
 */
function handlePowerEvent(type) {
  const mapped = presenceGuard.mapPowerEvent(type);
  if (mapped.action === 'suppress') return applyPresenceSuppression(mapped.reason);
  if (mapped.action === 'release') return releasePresenceSuppression(mapped.reason);
  return null;
}

/** 托盘「恢复桌宠显示」兜底：解除可能误判的全屏 / 手动抑制并强制显示。 */
function forceRestorePet() {
  const result = presence.forceRestore();
  fullscreenUserOverrideUntil = Date.now() + 90 * 1000;
  ensurePet();
  if (petWindowAlive()) {
    try {
      petWindow.showInactive();
    } catch {
      /* ignore */
    }
    raisePet();
    startCursorTracking();
    syncPet();
  }
  sendToPet('pet:presence', { mode: 'wake', reason: 'manual', label: '手动恢复' });
  refreshTrayMenu();
  broadcastSystemStatus();
  return result;
}

function presencePublicState() {
  const snapshot = presence.snapshot();
  return {
    ...snapshot,
    petVisible: petVisibleNow(),
    fullscreenSuppress: !!settings.fullscreenSuppress,
    fullscreenDetector: fullscreenWatch ? 'running' : fullscreenSupported ? 'idle' : 'unsupported',
    lastFullscreenSample: fullscreenSample
      ? { fullscreen: !!fullscreenSample.fullscreen, processName: fullscreenSample.processName || '', className: fullscreenSample.className || '' }
      : null,
  };
}

function setupPowerMonitor() {
  if (!powerMonitor || typeof powerMonitor.on !== 'function') return false;
  const events = ['lock-screen', 'unlock-screen', 'suspend', 'resume'];
  for (const type of events) {
    try {
      powerMonitor.on(type, () => {
        try {
          handlePowerEvent(type);
          // 唤醒后常驻的检测器可能已经退出，顺手重启一次；失败静默降级。
          if (type === 'resume' || type === 'unlock-screen') syncFullscreenWatcher();
        } catch (err) {
          console.warn('[presence] power event failed:', err && err.message ? err.message : err);
        }
      });
    } catch {
      /* 平台不支持该事件：忽略即可，锁屏深睡是增强能力不是必需路径 */
    }
  }
  return true;
}

// ---------------------------------------------------------------- Phase 7 · desktop lyrics window

function lyricsWindowAlive() {
  return !!lyricsWindow && !lyricsWindow.isDestroyed();
}

function lyricsSize() {
  return overlay.overlaySize(lyricsFontScale);
}

function lyricsBoundsFor(size) {
  return overlay.clampOverlayBounds(store ? store.get('lyricsPos') : null, {
    displays: screen.getAllDisplays(),
    primary: screen.getPrimaryDisplay(),
    size,
  });
}

function lyricsPublicState() {
  const alive = lyricsWindowAlive();
  return {
    open: alive && lyricsWindow.isVisible(),
    enabled: !!settings.desktopLyrics,
    locked: !!settings.lyricsClickThrough,
    fontScale: lyricsFontScale,
    line: lastLyrics ? lastLyrics.line : '',
    nextLine: lastLyrics ? lastLyrics.nextLine : '',
    index: lastLyrics ? lastLyrics.index : -1,
    playing: lastLyrics ? lastLyrics.playing : false,
    title: lastLyrics ? lastLyrics.title : '',
    artist: lastLyrics ? lastLyrics.artist : '',
    supported: !IS_SNAPSHOT,
  };
}

function broadcastLyricsState() {
  sendToMain('lyrics:state', lyricsPublicState());
}

// 点击穿透：锁定时连 forward 一起打开，鼠标事件直接落到桌面上。
function applyLyricsClickThrough() {
  if (!lyricsWindowAlive()) return;
  const locked = !!settings.lyricsClickThrough;
  try {
    lyricsWindow.setIgnoreMouseEvents(locked, { forward: true });
  } catch {
    /* 老版本 Electron 没有 forward 选项 */
  }
  try {
    lyricsWindow.webContents.send('lyrics:lock', { locked });
  } catch {
    /* 页面可能还没加载完 */
  }
}

function sendLyricsPayload() {
  const payload = lyricsPublicState();
  if (lyricsWindowAlive()) {
    try {
      lyricsWindow.webContents.send('lyrics:line', payload);
    } catch {
      /* ignore */
    }
  }
  // 桌宠跟唱律动只需要歌词与播放态，复用同一份载荷。
  sendToPet('lyrics:line', payload);
}

function createLyricsWindow() {
  if (lyricsWindowAlive()) return lyricsWindow;
  const size = lyricsSize();
  const bounds = lyricsBoundsFor(size);
  lyricsWindow = new BrowserWindow({
    ...bounds,
    width: size.width,
    height: size.height,
    x: bounds.x,
    y: bounds.y,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    acceptFirstMouse: true,
    roundedCorners: false,
    title: 'Lumi 桌面歌词',
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  try {
    lyricsWindow.setAlwaysOnTop(true, 'screen-saver');
    lyricsWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  } catch {
    /* ignore */
  }
  lyricsWindow.loadFile(path.join(ROOT, 'renderer', 'lyrics.html'));
  lyricsWindow.webContents.on('did-finish-load', () => {
    applyLyricsClickThrough();
    sendLyricsPayload();
    broadcastLyricsState();
  });
  lyricsWindow.on('move', () => {
    if (!lyricsWindowAlive() || IS_SNAPSHOT) return;
    const b = lyricsWindow.getBounds();
    store.setDeferred('lyricsPos', { x: b.x, y: b.y });
  });
  lyricsWindow.on('closed', () => {
    lyricsWindow = null;
    broadcastLyricsState();
    refreshTrayMenu();
  });
  lyricsWindow.on('show', () => refreshTrayMenu());
  lyricsWindow.on('hide', () => refreshTrayMenu());
  if (!IS_SNAPSHOT) lyricsWindow.showInactive();
  broadcastLyricsState();
  return lyricsWindow;
}

function destroyLyricsWindow() {
  if (!lyricsWindowAlive()) {
    lyricsWindow = null;
    return;
  }
  const win = lyricsWindow;
  lyricsWindow = null;
  try {
    win.destroy();
  } catch {
    /* ignore */
  }
  broadcastLyricsState();
  refreshTrayMenu();
}

function setDesktopLyricsEnabled(enabled) {
  const next = !!enabled;
  if (settings.desktopLyrics !== next) {
    // 统一走 settings 白名单，保证托盘勾选 / 设置页 / 快捷键口径一致。
    updateSettings({ desktopLyrics: next });
    return next;
  }
  if (next) {
    createLyricsWindow();
    sendLyricsPayload();
  } else {
    destroyLyricsWindow();
  }
  return next;
}

function syncDesktopLyrics() {
  if (IS_SNAPSHOT) return;
  if (settings.desktopLyrics) {
    createLyricsWindow();
    sendLyricsPayload();
  } else {
    destroyLyricsWindow();
  }
}

function setLyricsFontScale(delta) {
  const next = overlay.stepFontScale(lyricsFontScale, Number(delta) || 0);
  if (next === lyricsFontScale) return next;
  lyricsFontScale = next;
  if (store) store.set('lyricsFontScale', next);
  if (lyricsWindowAlive()) {
    const size = lyricsSize();
    try {
      const b = lyricsWindow.getBounds();
      const display = screen.getDisplayMatching(b);
      const clamped = overlay.clampOverlayBounds(
        { x: b.x + Math.round((b.width - size.width) / 2), y: b.y + (b.height - size.height) },
        { displays: [display], primary: display, size, minVisible: 40 }
      );
      lyricsWindow.setBounds({ ...clamped, width: size.width, height: size.height });
      store.setDeferred('lyricsPos', { x: clamped.x, y: clamped.y });
    } catch {
      /* ignore */
    }
  }
  broadcastLyricsState();
  return next;
}

/** 渲染进程推来的歌词快照：归一化、去重后转发给歌词窗与桌宠。 */
function handleLyricsUpdate(payload) {
  const next = overlay.normalizeLyricsUpdate(payload, lastLyrics);
  if (!next.changed) return lastLyrics;
  const previousLine = lastLyrics ? lastLyrics.line : '';
  lastLyrics = next;
  sendLyricsPayload();
  if (lyricsWindowAlive()) {
    try {
      lyricsWindow.webContents.send('lyrics:changed', {
        lineChanged: next.line !== previousLine,
        ...lyricsPublicState(),
      });
    } catch {
      /* ignore */
    }
  }
  return lastLyrics;
}

// ---------------------------------------------------------------- Phase 7 · fullscreen watcher

/**
 * 全屏检测：Windows 上用一个常驻的 PowerShell 小助手按 ~1.2s 低频采样前台窗口，
 * 通过 stdout 推 JSON 行回来。任何失败（无 PowerShell / 被策略禁用 / 无桌面）
 * 都静默降级为「不支持」，绝不抛错、不弹窗。
 */
const FULLSCREEN_SCRIPT = path.join(ROOT, 'tools', 'fullscreen-watch.ps1');

function stopFullscreenWatcher() {
  if (!fullscreenWatch) return;
  const current = fullscreenWatch;
  fullscreenWatch = null;
  try {
    current.child.kill();
  } catch {
    /* ignore */
  }
}

function handleFullscreenSample(sample) {
  if (!settings.fullscreenSuppress || !sample) return;
  fullscreenSample = sample;
  const displays = screen.getAllDisplays().map((display) => ({
    ...display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor,
  }));
  const verdict = presenceGuard.evaluateFullscreen({
    foreground: {
      x: sample.window ? sample.window.x : 0,
      y: sample.window ? sample.window.y : 0,
      width: sample.window ? sample.window.width : 0,
      height: sample.window ? sample.window.height : 0,
      className: sample.className,
      processName: sample.processName,
      title: sample.title,
    },
    // PowerShell 报的是物理像素，这里优先用同一坐标系下的显示器矩形。
    displays: sample.monitor
      ? [{ x: sample.monitor.x, y: sample.monitor.y, width: sample.monitor.width, height: sample.monitor.height }]
      : displays,
    self: { processName: selfProcessName(), titles: ['Lumi', 'Lumi Music', 'Lumi 桌面歌词'] },
  });
  const suppressed = verdict.suppress || !!sample.fullscreen;
  if (suppressed && Date.now() >= fullscreenUserOverrideUntil && !presence.has(presenceGuard.REASONS.FULLSCREEN)) {
    applyPresenceSuppression(presenceGuard.REASONS.FULLSCREEN);
  } else if (!suppressed && presence.has(presenceGuard.REASONS.FULLSCREEN)) {
    releasePresenceSuppression(presenceGuard.REASONS.FULLSCREEN);
  }
}

function selfProcessName() {
  try {
    return path.basename(process.execPath || '').toLowerCase();
  } catch {
    return '';
  }
}

function startFullscreenWatcher() {
  stopFullscreenWatcher();
  fullscreenSupported = process.platform === 'win32';
  if (!settings.fullscreenSuppress || IS_SNAPSHOT || IS_PET_PREVIEW || !fullscreenSupported) return false;
  if (!fs.existsSync(FULLSCREEN_SCRIPT)) {
    fullscreenSupported = false;
    return false;
  }
  try {
    const child = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-WindowStyle',
        'Hidden',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        FULLSCREEN_SCRIPT,
        '-ParentPid',
        String(process.pid),
      ],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
    );
    const state = { child, buffer: '' };
    fullscreenWatch = state;
    child.on('error', () => {
      // 没有 PowerShell / 被策略拦截：降级成「检测器不可用」，界面只显示说明。
      fullscreenSupported = false;
      if (fullscreenWatch === state) fullscreenWatch = null;
    });
    child.on('exit', () => {
      if (fullscreenWatch === state) fullscreenWatch = null;
    });
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        state.buffer += chunk;
        const lines = state.buffer.split(/\r?\n/);
        state.buffer = lines.pop() || '';
        if (state.buffer.length > 8192) state.buffer = '';
        for (const line of lines) {
          const text = line.trim();
          if (!text.startsWith('{')) continue;
          let sample = null;
          try {
            sample = JSON.parse(text);
          } catch {
            continue;
          }
          handleFullscreenSample(sample);
        }
      });
    }
    return true;
  } catch {
    fullscreenWatch = null;
    return false;
  }
}

function syncFullscreenWatcher() {
  if (!settings.fullscreenSuppress) {
    stopFullscreenWatcher();
    if (presence.has(presenceGuard.REASONS.FULLSCREEN)) releasePresenceSuppression(presenceGuard.REASONS.FULLSCREEN);
    return;
  }
  startFullscreenWatcher();
}

// ---------------------------------------------------------------- Phase 7 · companion

function companionDisplayName() {
  if (!petMemory) return 'Lumi';
  try {
    const summary = petMemory.summary();
    return summary.displayName || 'Lumi';
  } catch {
    return 'Lumi';
  }
}

function companionContext() {
  let memory = {};
  if (petMemory) {
    try {
      const summary = petMemory.summary();
      const snapshot = petMemory.snapshot();
      memory = {
        ...summary,
        topArtists: snapshot.topArtists,
        topTracks: snapshot.topTracks,
        todayListenSec: listenMeter ? listenMeter.todaySec() : 0,
      };
    } catch {
      memory = {};
    }
  }
  const snapshot = focusTimer ? focusTimer.getSnapshot() : null;
  return {
    player: {
      title: lastPlayerState.title,
      artist: lastPlayerState.artist,
      playing: !!lastPlayerState.playing,
      hasTrack: !!lastPlayerState.hasTrack,
      muted: !!lastPlayerState.muted,
      volume: Number.isFinite(lastPlayerState.volume) ? lastPlayerState.volume : 0.85,
    },
    focus: snapshot
      ? { phase: snapshot.phase, active: snapshot.active, remainingMs: snapshot.remainingMs }
      : { phase: 'idle', active: false, remainingMs: 0 },
    memory,
    settings: { dnd: !!settings.dnd, voiceEnabled: !!settings.voiceEnabled },
    now: Date.now(),
  };
}

function companionPublicConfig() {
  const info = companionRouter
    ? companionRouter.describe({
        enabled: !!settings.companionAiEnabled,
        baseUrl: companionConfig.baseUrl,
        model: companionConfig.model,
        apiKey: companionConfig.apiKey,
      })
    : { enabled: false, configured: false, baseUrl: '', model: '', hasApiKey: false };
  return {
    ...info,
    enabled: !!settings.companionAiEnabled,
    voiceEnabled: !!settings.voiceEnabled,
    encryptionAvailable: encryptionAvailable(),
    lastRoute: companionLastRoute,
    defaultModel: companion.MODEL_DEFAULTS.model,
  };
}

function encryptionAvailable() {
  try {
    return typeof safeStorage !== 'undefined' && typeof safeStorage.isEncryptionAvailable === 'function'
      ? !!safeStorage.isEncryptionAvailable()
      : false;
  } catch {
    return false;
  }
}

function encryptSecret(text) {
  if (!text) return '';
  try {
    if (encryptionAvailable()) {
      const buffer = safeStorage.encryptString(text);
      return 'v1:' + buffer.toString('base64');
    }
  } catch {
    /* 加密不可用时绝不落明文，直接丢弃 */
  }
  return '';
}

function decryptSecret(encoded) {
  const raw = typeof encoded === 'string' ? encoded : '';
  if (!raw.startsWith('v1:')) return '';
  try {
    if (!encryptionAvailable()) return '';
    const buffer = Buffer.from(raw.slice(3), 'base64');
    return safeStorage.decryptString(buffer) || '';
  } catch {
    return '';
  }
}

// 密钥只以 safeStorage 密文形式落在 state.json，内存里也不参与任何日志 / 导出。
function loadCompanionConfig() {
  const saved = store ? store.get('companion') : null;
  const raw = saved && typeof saved === 'object' ? saved : {};
  companionConfig = {
    baseUrl: companion.validateBaseUrl(raw.baseUrl),
    model: typeof raw.model === 'string' ? raw.model.slice(0, 80) : '',
    apiKeyEnc: typeof raw.apiKeyEnc === 'string' ? raw.apiKeyEnc : '',
    apiKey: '',
  };
  if (companionConfig.apiKeyEnc) companionConfig.apiKey = decryptSecret(companionConfig.apiKeyEnc);
}

function persistCompanionConfig() {
  if (!store) return;
  store.set('companion', {
    baseUrl: companionConfig.baseUrl,
    model: companionConfig.model,
    apiKeyEnc: companionConfig.apiKeyEnc,
  });
}

function updateCompanionConfig(patch) {
  const input = patch && typeof patch === 'object' ? patch : {};
  if (Object.prototype.hasOwnProperty.call(input, 'baseUrl')) {
    companionConfig.baseUrl = companion.validateBaseUrl(input.baseUrl);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'model')) {
    companionConfig.model = typeof input.model === 'string' ? input.model.trim().slice(0, 80) : '';
  }
  if (Object.prototype.hasOwnProperty.call(input, 'apiKey')) {
    const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (key) {
      companionConfig.apiKey = key;
      companionConfig.apiKeyEnc = encryptSecret(key);
      companionLastRoute = '';
    } else {
      companionConfig.apiKey = '';
      companionConfig.apiKeyEnc = '';
    }
  }
  persistCompanionConfig();
  broadcastSystemStatus();
  return companionPublicConfig();
}

/** 桌宠气泡 + 灯光口型：语音门控在主进程算好，渲染层只负责真正朗读。 */
function petSay(text, mood) {
  const clean = companion.sanitizeSpeakText(text, 90);
  if (!clean) return false;
  const plan = companion.resolveVoicePlan({
    enabled: !!settings.voiceEnabled,
    text: clean,
    hour: new Date().getHours(),
    dnd: !!settings.dnd,
    focusing: !!(focusTimer && focusTimer.isEngaged()),
  });
  sendToPet('pet:say', {
    text: clean,
    mood: mood === 'focus' ? 'focus' : mood === 'happy' ? 'happy' : 'idle',
    at: Date.now(),
    voice: { speak: plan.speak, reason: plan.reason, text: plan.text, enabled: !!settings.voiceEnabled },
  });
  return true;
}

function sendVolumeStep(delta) {
  const step = Number(delta);
  if (!Number.isFinite(step) || step === 0) return false;
  return sendToMain('player:volume-step', { delta: step });
}

/** 伙伴动作只走白名单：main 是最终的执行闸门。 */
function performCompanionAction(action) {
  const safe = companion.sanitizeAction(action && action.action, action && action.args);
  const name = safe.action;
  if (name === companion.ACTIONS.NONE) return safe;
  if (companion.PLAYER_ACTIONS.has(name)) {
    runPlayerCommand(name);
    return safe;
  }
  switch (name) {
    case companion.ACTIONS.VOLUME_SET:
      sendToMain('player:set-volume', { volume: safe.args.volume });
      break;
    case companion.ACTIONS.FOCUS_START:
      startFocus({ minutes: safe.args.minutes });
      break;
    case companion.ACTIONS.FOCUS_STOP:
      stopFocus();
      break;
    case companion.ACTIONS.LYRICS_OPEN:
      updateSettings({ desktopLyrics: true });
      break;
    case companion.ACTIONS.LYRICS_CLOSE:
      updateSettings({ desktopLyrics: false });
      break;
    case companion.ACTIONS.LYRICS_TOGGLE:
      updateSettings({ desktopLyrics: !settings.desktopLyrics });
      break;
    case companion.ACTIONS.LYRICS_LOCK:
      updateSettings({ lyricsClickThrough: true });
      break;
    case companion.ACTIONS.LYRICS_UNLOCK:
      updateSettings({ lyricsClickThrough: false });
      break;
    default:
      break;
  }
  return safe;
}

async function askCompanion(text) {
  const input = companion.normalizeInput(text);
  if (!input) return { ok: false, error: 'empty', reply: '' };
  const context = companionContext();
  let result = null;
  try {
    result = await companion.converse(input, context, {
      router: settings.companionAiEnabled ? companionRouter : null,
      modelConfig: {
        enabled: !!settings.companionAiEnabled,
        baseUrl: companionConfig.baseUrl,
        model: companionConfig.model,
        apiKey: companionConfig.apiKey,
      },
      history: companionHistory.slice(-4),
    });
  } catch {
    // 本地大脑理论上不会抛错；真抛了也退回一句安全回复，绝不把异常抛给界面。
    result = { reply: '刚才走神了一下，再说一遍？', mood: 'idle', action: 'none', args: {}, source: 'local', reason: 'error' };
  }
  companionLastRoute = result.reason || '';
  const applied = performCompanionAction(result);
  companionHistory.push({ role: 'user', content: input }, { role: 'assistant', content: result.reply });
  if (companionHistory.length > 8) companionHistory = companionHistory.slice(companionHistory.length - 8);
  petSay(result.reply, result.mood);
  return {
    ok: true,
    reply: result.reply,
    mood: result.mood,
    action: applied.action,
    args: applied.args,
    source: result.source,
    route: companionLastRoute,
    name: companionDisplayName(),
  };
}

function openCompanionInput() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    setTimeout(() => sendToMain('companion:open-input', {}), 900);
    return true;
  }
  if (isMini || !mainWindow.isVisible()) exitMini();
  mainWindow.show();
  mainWindow.focus();
  return sendToMain('companion:open-input', {});
}

function refreshCompanionShortcut() {
  try {
    if (companionShortcutRegistered) {
      globalShortcut.unregister(systemShell.COMPANION_SHORTCUT.accelerator);
      companionShortcutRegistered = false;
    }
    // 仅在启用全局快捷键时可选注册；被占用时静默跳过，不占用核心快捷键状态表。
    if (!settings.globalShortcutsEnabled || IS_SNAPSHOT) return false;
    companionShortcutRegistered = globalShortcut.register(systemShell.COMPANION_SHORTCUT.accelerator, () => {
      openCompanionInput();
    });
  } catch {
    companionShortcutRegistered = false;
  }
  return companionShortcutRegistered;
}

// ---------------------------------------------------------------- pet glide

function stopPetGlide() {
  if (!petGlide) return;
  clearInterval(petGlide.timer);
  petGlide = null;
}

// 松手后的阻尼惯性滑行：总时长 <=220ms、16ms 步进，边缘轻弹且严格钳制在工作区内。
function startPetGlide(velocity) {
  stopPetGlide();
  if (!petWindow || petWindow.isDestroyed() || IS_SNAPSHOT) return;
  const vx = Number(velocity && velocity.vx) || 0;
  const vy = Number(velocity && velocity.vy) || 0;
  const speed = Math.hypot(vx, vy);
  if (speed < 0.05) return;

  const bounds = petWindow.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const plan = petPhysics.createGlide({
    x: bounds.x,
    y: bounds.y,
    vx,
    vy,
    width: bounds.width,
    height: bounds.height,
    area,
  });
  if (!plan.frames.length) return;

  // 甩动速度超过阈值：通知渲染层晕眩 2000ms。
  if (petPhysics.isDizzyRelease(vx, vy)) {
    try {
      petWindow.webContents.send('pet:dizzy', { vx, vy, speed });
    } catch {
      /* renderer may be reloading */
    }
  }

  petGlide = {
    plan,
    index: 0,
    width: bounds.width,
    height: bounds.height,
    timer: setInterval(() => {
      if (!petGlide || !petWindow || petWindow.isDestroyed()) {
        stopPetGlide();
        return;
      }
      const frame = petGlide.plan.frames[petGlide.index];
      if (!frame) {
        stopPetGlide();
        return;
      }
      petGlide.index += 1;
      // 不拖拽时窗口不能改变宽高：固定使用松手时的尺寸，避免高 DPI 下越滑越大。
      petWindow.setBounds({
        x: frame.x,
        y: frame.y,
        width: petGlide.width,
        height: petGlide.height,
      });
      if (petGlide.index >= petGlide.plan.frames.length) {
        store.set('petPos', { x: frame.x, y: frame.y });
        stopPetGlide();
      }
    }, petPhysics.GLIDE.stepMs),
  };
}

// ---------------------------------------------------------------- tray

function buildTray() {
  try {
    const icoPath = path.join(ROOT, 'assets', 'icon.ico');
    const trayPng = path.join(ROOT, 'assets', 'tray.png');
    const iconPath = process.platform === 'win32' && fs.existsSync(icoPath) ? icoPath : trayPng;
    let img = nativeImage.createFromPath(iconPath);
    if (img.isEmpty()) {
      img = nativeImage.createFromPath(path.join(ROOT, 'assets', 'icon.png')).resize({ width: 16, height: 16 });
    }
    tray = new Tray(img);
    tray.setToolTip('Lumi Music');
    refreshTrayMenu();
    tray.on('click', () => {
      toggleMainWindow();
    });
  } catch (err) {
    // 无桌面托盘环境（远程会话 / 无 shell）下也不让启动失败。
    console.warn('[tray] unavailable:', err && err.message ? err.message : err);
    tray = null;
  }
}

// 托盘菜单覆盖高频操作，并实时反映勾选状态。菜单项变化才重建，避免状态广播把托盘刷爆。
function refreshTrayMenu() {
  if (!tray) return;
  const mainVisible = !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !isMini);
  const petVisible = petWindowAlive() && petWindow.isVisible();
  const summary = currentTrackSummary();
  const template = [
    {
      label: mainVisible ? '隐藏主播放器' : '打开主播放器',
      click: () => {
        if (mainVisible) hideMainToTray();
        else exitMini();
      },
    },
    {
      label: `播放 / 暂停 · ${summary}`,
      click: () => runPlayerCommand('toggle'),
    },
    { label: '上一首', click: () => runPlayerCommand('prev') },
    { label: '下一首', click: () => runPlayerCommand('next') },
    {
      label: lastPlayerState && lastPlayerState.muted ? '取消静音' : '静音',
      click: () => runPlayerCommand('mute-toggle'),
    },
    { type: 'separator' },
    {
      label: petVisible ? '隐藏桌面宠物' : '显示桌面宠物',
      click: () => togglePetVisibility(),
    },
    // 误判全屏 / 手动收起后的兜底入口：一键把桌宠叫回来。
    {
      label: '恢复桌宠显示',
      enabled: presence.isSuppressed() || !petVisible,
      click: () => forceRestorePet(),
    },
    { type: 'separator' },
    {
      label: '跟 Lumi 说一句',
      click: () => openCompanionInput(),
    },
    {
      label: '桌面歌词',
      type: 'checkbox',
      checked: !!settings.desktopLyrics,
      click: (item) => updateSettings({ desktopLyrics: !!item.checked }),
    },
    {
      label: '歌词窗点击穿透（不挡桌面操作）',
      type: 'checkbox',
      enabled: !!settings.desktopLyrics,
      checked: !!settings.lyricsClickThrough,
      click: (item) => updateSettings({ lyricsClickThrough: !!item.checked }),
    },
    {
      label: '全屏应用时自动隐藏桌宠',
      type: 'checkbox',
      checked: !!settings.fullscreenSuppress,
      click: (item) => updateSettings({ fullscreenSuppress: !!item.checked }),
    },
    {
      label: '语音朗读桌宠台词（可选）',
      type: 'checkbox',
      checked: !!settings.voiceEnabled,
      click: (item) => updateSettings({ voiceEnabled: !!item.checked }),
    },
    { type: 'separator' },
    {
      label: '免打扰模式',
      type: 'checkbox',
      checked: !!settings.dnd,
      click: (item) => updateSettings({ dnd: !!item.checked }),
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: !!settings.autoLaunch,
      click: (item) => updateSettings({ autoLaunch: !!item.checked }),
    },
    { type: 'separator' },
    // Phase 5 番茄钟：复用 Phase 4 预留插槽，专注中显示剩余分秒。
    ...focusTrayItems(),
    { type: 'separator' },
    {
      label: '退出 Lumi Music',
      click: () => {
        quiting = true;
        app.quit();
      },
    },
  ];

  trayMenuItems = template
    .filter((item) => item.type !== 'separator')
    .map((item) => ({ label: String(item.label || ''), type: item.type || 'normal', checked: !!item.checked }));

  const signature = JSON.stringify(trayMenuItems);
  if (signature === lastTraySignature) return;
  lastTraySignature = signature;
  try {
    tray.setContextMenu(Menu.buildFromTemplate(template));
    const focusTip =
      focusTimer && focusTimer.isRunning()
        ? ` · 专注剩余 ${formatFocusRemaining(focusTimer.getSnapshot().remainingMs)}`
        : '';
    tray.setToolTip(
      (lastPlayerState && lastPlayerState.hasTrack ? `Lumi Music · ${summary}` : 'Lumi Music') + focusTip
    );
  } catch (err) {
    // 托盘在部分远程/无 shell 会话中不可用；记录后继续，不影响快捷键与播放。
    console.warn('[tray] menu update failed:', err && err.message ? err.message : err);
  }
}

// ---------------------------------------------------------------- ipc

function setupIpc() {
  doubleClickDelay = readWindowsDoubleClickDelay();
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    userData: userDir(),
    isDev: IS_DEV,
    doubleClickDelay,
  }));

  ipcMain.handle('state:load', () => store.data);
  ipcMain.handle('state:save', (_e, patch) => {
    if (!patch || typeof patch !== 'object') return true;
    if (patch.settings && typeof patch.settings === 'object') {
      // 设置项必须经过白名单合并，脏字段不能落盘；合并后立即重算常驻能力。
      settings = systemShell.mergeSettings(settings, patch.settings);
      store.merge({ ...patch, settings });
      applySystemSettings();
      broadcastSystemStatus();
      return true;
    }
    store.merge(patch);
    return true;
  });

  // 系统常驻状态：设置页与自动化验证都通过它读取快捷键/自启/托盘的真实状态。
  ipcMain.handle('system:get-status', () => systemStatus());
  ipcMain.handle('system:update-settings', (_e, patch) => updateSettings(patch));
  ipcMain.handle('system:notify', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    return presentNotification({
      kind: Object.prototype.hasOwnProperty.call(systemShell.NOTIFICATION_KINDS, data.kind) ? data.kind : 'system',
      title: data.title,
      body: data.body,
    });
  });

  // -------------------------------------------------------------- Phase 6 · memory IPC
  ipcMain.handle('memory:get', () => {
    refreshMemoryOpen();
    return memoryPayload();
  });

  ipcMain.handle('memory:record', (_e, payload) => {
    if (!petMemory) return null;
    const data = payload && typeof payload === 'object' ? payload : {};
    const kind = String(data.kind || '').trim().toLowerCase();
    refreshMemoryOpen();
    if (kind === 'listen') {
      const before = petMemory.snapshot().totalListenSec;
      petMemory.recordListen({
        seconds: data.seconds,
        title: data.title,
        artist: data.artist,
      });
      const after = petMemory.snapshot().totalListenSec;
      // 每累计 30 分钟听歌，关系度温和 +1；不会因为暂停/关机而扣分。
      if (Math.floor(after / 1800) > Math.floor(before / 1800)) {
        petMemory.recordInteraction({ kind: 'listen' });
      }
    } else {
      petMemory.recordInteraction({ kind });
    }
    // 保留开机时的 isNewDay（跨午夜在 refreshMemoryOpen 里已结算），只刷新 Top5 等字段。
    memoryOpen = petMemory.openResult(!!(memoryOpen && memoryOpen.isNewDay));
    broadcastMemoryState();
    const summary = petMemory.summary();
    return {
      ...memoryPayload(),
      affinity: summary.affinity,
      tier: summary.tier,
      totalListenSec: summary.totalListenSec,
    };
  });

  ipcMain.handle('memory:export', async () => {
    if (!petMemory) return { saved: false, reason: 'unavailable' };
    const exported = petMemory.exportJson();
    const stamp = new Date().toISOString().slice(0, 10);
    const options = {
      title: '导出 Lumi 记忆',
      defaultPath: path.join(app.getPath('documents'), `lumi-memory-${stamp}.json`),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    };
    const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
    const result = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { saved: false, reason: 'canceled' };
    try {
      await fsp.writeFile(result.filePath, JSON.stringify(exported, null, 2), 'utf8');
      return { saved: true, path: result.filePath, summary: exported.summary };
    } catch (err) {
      console.error('[memory] export failed', err);
      return { saved: false, reason: 'write_failed' };
    }
  });

  ipcMain.handle('memory:clear', () => {
    if (!petMemory) return { data: null, open: null };
    petMemory.clear();
    memoryOpen = petMemory.onAppOpen();
    broadcastMemoryState();
    return memoryPayload();
  });

  // ---------------------------------------------------------------- focus IPC
  ipcMain.handle('focus:get', () => focusStatus());
  ipcMain.handle('focus:start', (_e, payload) => startFocus(payload));
  ipcMain.handle('focus:pause', () => pauseFocus());
  ipcMain.handle('focus:resume', () => resumeFocus());
  ipcMain.handle('focus:stop', () => stopFocus());
  ipcMain.handle('focus:update-config', (_e, patch) => updateFocusConfig(patch));

  ipcMain.handle('library:pick-files', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '添加音乐',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '音频文件', extensions: ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'wma', 'aiff'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled) return [];
    return res.filePaths;
  });

  ipcMain.handle('library:pick-folder', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '添加音乐文件夹',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths[0]) return { folder: '', files: [] };
    const folder = res.filePaths[0];
    const files = await scanFolder(folder, 3);
    return { folder, files };
  });

  ipcMain.handle('library:scan', async (_e, paths) => {
    const list = Array.isArray(paths) ? paths : [];
    const out = [];
    for (const p of list) {
      try {
        const stat = await fsp.stat(p);
        if (stat.isDirectory()) {
          out.push(...(await scanFolder(p, 3)));
        } else if (AUDIO_EXT.has(path.extname(p).toLowerCase())) {
          out.push(p);
        }
      } catch {
        /* skip unreadable */
      }
    }
    return out;
  });

  ipcMain.handle('library:read-meta', async (_e, files) => {
    const arr = Array.isArray(files) ? files : [];
    const results = [];
    for (const f of arr) {
      try {
        // 异步读取：上千首的批量导入不再阻塞主进程（桌宠动画不会因此卡住）。
        const meta = await readTrackMetaAsync(f);
        let coverUrl = '';
        if (meta.picture && meta.picture.data) {
          const hash = crypto
            .createHash('sha1')
            .update(f)
            .update(String(meta.picture.data.length))
            .digest('hex')
            .slice(0, 16);
          const ext = meta.picture.mime && meta.picture.mime.includes('png') ? 'png' : 'jpg';
          const name = `cover-${hash}.${ext}`;
          const dest = path.join(coverDir(), name);
          if (!fs.existsSync(dest)) await fsp.writeFile(dest, meta.picture.data);
          coverUrl = 'lumi://cover/' + name;
        }
        results.push({
          id: 'local-' + crypto.createHash('sha1').update(f).digest('hex').slice(0, 12),
          kind: 'local',
          path: f,
          stream: 'lumi://file/' + encodeURIComponent(f).replace(/%2F/gi, '/'),
          title: repairText(meta.title),
          artist: repairText(meta.artist),
          album: repairText(meta.album),
          year: meta.year,
          cover: coverUrl,
          tagSource: meta.source,
          size: meta.size || (await fsp.stat(f).then((s) => s.size).catch(() => 0)),
        });
      } catch {
        /* skip */
      }
    }
    return results;
  });

  ipcMain.handle('online:search', async (_e, payload) => online.search(payload));
  ipcMain.handle('online:probe', async () => online.probe());

  ipcMain.handle('shell:open', (_e, url) => {
    if (/^https?:\/\//i.test(String(url))) shell.openExternal(url);
  });
  ipcMain.handle('shell:reveal', (_e, p) => {
    if (typeof p === 'string' && p) shell.showItemInFolder(p);
  });
  ipcMain.handle('lyrics:read', async (_e, audioPath) => {
    if (typeof audioPath !== 'string' || !audioPath) return '';
    try {
      const parsed = path.parse(audioPath);
      const lrcPath = path.join(parsed.dir, parsed.name + '.lrc');
      const stat = await fsp.stat(lrcPath);
      if (!stat.isFile() || stat.size > 512 * 1024) return '';
      const buf = await fsp.readFile(lrcPath);
      const utf8 = buf.toString('utf8');
      return utf8.includes('\uFFFD') ? new TextDecoder('gbk').decode(buf) : utf8;
    } catch {
      return '';
    }
  });

  ipcMain.handle('win:minimize', () => hideMainToTray());
  ipcMain.handle('win:close', () => mainWindow && mainWindow.close());
  ipcMain.handle('win:enter-mini', () => enterMini());
  ipcMain.handle('win:exit-mini', () => exitMini());
  ipcMain.handle('win:toggle-max', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  });
  ipcMain.handle('win:get-pin', () => !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isAlwaysOnTop()));
  ipcMain.handle('win:toggle-pin', (_e, force) => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const next = typeof force === 'boolean' ? force : !mainWindow.isAlwaysOnTop();
    mainWindow.setAlwaysOnTop(next, 'floating');
    store.setDeferred('alwaysOnTop', next);
    setTimeout(raisePet, 40);
    return next;
  });
  ipcMain.handle('win:toggle-compact', async () => {
    if (!mainWindow || mainWindow.isDestroyed() || isMini) return { compact: false };
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    const cur = mainWindow.getBounds();
    const wantCompact = windowMorph ? !windowMorph.toCompact : cur.width >= 720;
    if (wantCompact) {
      if (!windowMorph && cur.width >= 720) lastWideBounds = cur;
      const next = clampBoundsToWorkArea({
        x: cur.x + Math.round((cur.width - COMPACT_SIZE.width) / 2),
        y: cur.y,
        width: COMPACT_SIZE.width,
        height: Math.max(RESIZE_MIN.height, Math.min(cur.height, COMPACT_SIZE.height)),
      });
      return animateWindowBounds(cur, next, true, 380);
    }
    const targetW = lastWideBounds ? Math.max(820, lastWideBounds.width) : PLAYER_SIZE.width;
    const targetH = lastWideBounds ? Math.max(620, lastWideBounds.height) : PLAYER_SIZE.height;
    const next = clampBoundsToWorkArea({
      x: lastWideBounds ? lastWideBounds.x : cur.x - Math.round((targetW - cur.width) / 2),
      y: lastWideBounds ? lastWideBounds.y : cur.y,
      width: targetW,
      height: targetH,
    });
    return animateWindowBounds(cur, next, false, 380);
  });
  ipcMain.on('win:resize-start', (_e, direction) => startWindowResize(direction));
  ipcMain.on('win:resize-end', () => stopWindowResize());
  ipcMain.on('win:drag-start', () => startWindowDrag());
  ipcMain.on('win:drag-end', () => stopWindowDrag());

  // 播放器状态 -> 宠物（通过主进程做中转，宠物窗口始终同步）
  ipcMain.on('player:state', (_e, state) => {
    const previousPlaying = !!(lastPlayerState && lastPlayerState.playing);
    lastPlayerState = state || lastPlayerState;
    // Phase 7：今日听歌时长由主进程按播放态累计，供「我今天听了多久」回答。
    if (listenMeter) {
      try {
        listenMeter.tick(!!lastPlayerState.playing, Date.now());
      } catch {
        /* ignore */
      }
    }
    if (previousPlaying !== !!lastPlayerState.playing) broadcastSystemStatus();
    // 播放中即使主窗口隐藏（迷你桌宠模式），也要保持节拍定时器不降频；
    // 暂停/空闲时恢复后台节流以节省电量与 CPU。
    if (mainWindow && !mainWindow.isDestroyed()) {
      try {
        mainWindow.webContents.setBackgroundThrottling(!(state && state.playing));
      } catch {
        /* ignore */
      }
    }
    if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send('player:state', state);

    // 切歌通知由通知策略器统一门控（免打扰 / 总开关 / 焦点抑制 / 冷却）。
    const key = trackNotificationKey(lastPlayerState);
    if (key && key !== lastTrackNotificationKey) {
      lastTrackNotificationKey = key;
      if (lastPlayerState.playing) {
        presentNotification({
          kind: 'track',
          title: lastPlayerState.title || '正在播放',
          body: lastPlayerState.artist || '',
        });
      }
    }
    refreshTrayMenu();
  });

  ipcMain.on('player:beat', (_e, beat) => {
    lastBeat = beat;
    if (petWindow && !petWindow.isDestroyed()) petWindow.webContents.send('player:beat', beat);
  });

  ipcMain.on('pet:command', (_e, cmd) => {
    // 桌宠发来的命令与全局快捷键 / 托盘共用同一条白名单派发路径。
    const name = typeof cmd === 'string' ? cmd : '';
    if (name === 'volume-up' || name === 'volume-down') {
      sendVolumeStep(name === 'volume-up' ? overlay.VOLUME.step : -overlay.VOLUME.step);
      return;
    }
    runPlayerCommand(name);
  });

  // Phase 7：桌宠悬停滚轮调音量。delta 由渲染层做防抖后给出，这里只做二次钳制。
  ipcMain.on('pet:volume-step', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    const delta = Number(data.delta);
    if (!Number.isFinite(delta) || delta === 0) return;
    const clamped = Math.max(-overlay.VOLUME.step * 4, Math.min(overlay.VOLUME.step * 4, delta));
    sendVolumeStep(clamped);
  });

  // ---- Phase 7：桌面歌词窗 ----
  ipcMain.on('lyrics:update', (_e, payload) => handleLyricsUpdate(payload));
  ipcMain.handle('lyrics:get-state', () => lyricsPublicState());
  ipcMain.handle('lyrics:toggle', (_e, force) =>
    setDesktopLyricsEnabled(typeof force === 'boolean' ? force : !settings.desktopLyrics)
  );
  ipcMain.handle('lyrics:set-lock', (_e, locked) => {
    updateSettings({ lyricsClickThrough: typeof locked === 'boolean' ? locked : true });
    return lyricsPublicState();
  });
  ipcMain.handle('lyrics:font', (_e, delta) => {
    setLyricsFontScale(delta);
    return lyricsPublicState();
  });
  ipcMain.handle('lyrics:close', () => {
    updateSettings({ desktopLyrics: false });
    return lyricsPublicState();
  });
  // 歌词窗自己拖动后回报位置（原生 -webkit-app-region: drag 之外的兜底路径）。
  ipcMain.on('lyrics:move', (_e, pos) => {
    if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) return;
    if (store) store.setDeferred('lyricsPos', { x: Math.round(pos.x), y: Math.round(pos.y) });
  });

  // ---- Phase 7：在场守卫 ----
  ipcMain.handle('presence:get-state', () => presencePublicState());
  ipcMain.handle('presence:force-restore', () => forceRestorePet());

  // ---- Phase 7：本地对话伙伴（可选模型 / 可选语音）----
  ipcMain.handle('companion:ask', (_e, text) => askCompanion(text));
  ipcMain.handle('companion:get-config', () => companionPublicConfig());
  ipcMain.handle('companion:update-config', (_e, patch) => updateCompanionConfig(patch));
  ipcMain.handle('companion:open-input', () => openCompanionInput());

  ipcMain.on('pet:open-player', () => exitMini());
  ipcMain.on('pet:quit', () => {
    quiting = true;
    app.quit();
  });
  ipcMain.on('pet:context-menu', () => {
    if (!petWindow) return;
    Menu.buildFromTemplate([
      { label: '打开播放器', click: () => exitMini() },
      { label: '播放 / 暂停', click: () => mainWindow && mainWindow.webContents.send('hotkey', 'toggle') },
      { label: '上一首', click: () => mainWindow && mainWindow.webContents.send('hotkey', 'prev') },
      { label: '下一首', click: () => mainWindow && mainWindow.webContents.send('hotkey', 'next') },
      { type: 'separator' },
      // Phase 7：桌宠右键就是最轻的对话入口。
      { label: '跟 Lumi 说一句', click: () => openCompanionInput() },
      {
        label: settings.desktopLyrics ? '关闭桌面歌词' : '打开桌面歌词',
        click: () => updateSettings({ desktopLyrics: !settings.desktopLyrics }),
      },
      {
        label: settings.lyricsClickThrough ? '解锁歌词窗（可拖动定位）' : '锁定歌词窗（点击穿透）',
        enabled: !!settings.desktopLyrics,
        click: () => updateSettings({ lyricsClickThrough: !settings.lyricsClickThrough }),
      },
      { label: '恢复桌宠显示', click: () => forceRestorePet() },
      { type: 'separator' },
      { label: '退出', click: () => { quiting = true; app.quit(); } },
    ]).popup({ window: petWindow });
  });

  // 只有鼠标贴近角色时才接收点击，其余区域让给桌面
  ipcMain.on('pet:interactive', (_e, on) => {
    if (!petWindow || petWindow.isDestroyed()) return;
    try {
      petWindow.setIgnoreMouseEvents(!on, { forward: true });
    } catch {
      /* ignore */
    }
  });

  ipcMain.on('pet:drag-start', (_e, start) => {
    if (!petWindow || petWindow.isDestroyed()) return;
    // 重新开始拖拽要立刻取消尚未跑完的惯性滑行。
    stopPetGlide();
    const b = petWindow.getBounds();
    const p = screen.getCursorScreenPoint();
    const at = Date.now();
    petDrag = {
      startX: Number(start && start.x) || p.x,
      startY: Number(start && start.y) || p.y,
      winX: b.x,
      winY: b.y,
      at,
      sampler: petPhysics.createVelocitySampler({ windowMs: petPhysics.GLIDE.velocityWindowMs }),
    };
    petDrag.sampler.push(b.x, b.y, at);
  });

  ipcMain.on('pet:drag-end', () => {
    if (!petWindow || petWindow.isDestroyed()) {
      petDrag = null;
      return;
    }
    const b = petWindow.getBounds();
    const velocity = petDrag && petDrag.sampler ? petDrag.sampler.velocity() : { vx: 0, vy: 0, speed: 0 };
    store.set('petPos', { x: b.x, y: b.y });
    petDrag = null;
    startPetGlide(velocity);
  });
}

async function scanFolder(folder, depth) {
  const out = [];
  let entries = [];
  try {
    entries = await fsp.readdir(folder, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0) out.push(...(await scanFolder(full, depth - 1)));
    } else if (AUDIO_EXT.has(path.extname(entry.name).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

// ---------------------------------------------------------------- snapshot (dev only)

async function runSnapshot() {
  const outDir = path.join(ROOT, 'assets', 'preview');
  fs.mkdirSync(outDir, { recursive: true });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  mainWindow.setSize(PLAYER_SIZE.width, PLAYER_SIZE.height);
  await wait(1800);
  const shots = store.get('snapShots', ['home', 'nowplaying', 'search', 'library']);
  for (const name of shots) {
    await mainWindow.webContents.executeJavaScript(`window.__snapshot && window.__snapshot(${JSON.stringify(name)})`);
    await wait(900);
    const img = await mainWindow.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `player-${name}.png`), img.toPNG());
    console.log('[snapshot] player-' + name);
  }

  ensurePet();
  petWindow.setSize(PET_SIZE.width, PET_SIZE.height);
  await wait(1200);
  petWindow.showInactive();
  const petStates = store.get('petShots', ['sleep', 'wake', 'dance']);
  for (const name of petStates) {
    // Reload before every shot: the transparent window otherwise keeps stale
    // pixels from the previous pose, which shows up as ghosting in PNGs.
    await petWindow.loadFile(path.join(ROOT, 'renderer', 'pet.html'));
    await wait(500);
    await petWindow.webContents.executeJavaScript(`window.__snapshot && window.__snapshot(${JSON.stringify(name)})`);
    await wait(1100);
    const img = await petWindow.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `pet-${name}.png`), img.toPNG());
    console.log('[snapshot] pet-' + name);
  }
  await wait(300);
  app.exit(0);
}

// ---------------------------------------------------------------- lifecycle

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (isMini) exitMini();
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const dir = userDir();
    fs.mkdirSync(dir, { recursive: true });
    store = new Store(dir);
    repairStoredTrackText();

    // Phase 6：本地记忆在启动时就完成初始化与跨日结算，随后广播给两个窗口。
    petMemory = new PetMemory({ dir });
    memoryOpen = petMemory.onAppOpen();

    // 常驻能力设置：首次启动补齐默认值，之后每次启动只做白名单收敛。
    settings = systemShell.normalizeSettings(store.get('settings'));
    if (!systemShell.settingsEqual(store.get('settings'), settings)) store.set('settings', settings);

    // Phase 7：歌词窗字号 / 可选模型配置都在启动时读回，密钥只在此解密到内存。
    const savedFontScale = Number(store.get('lyricsFontScale'));
    lyricsFontScale = Number.isFinite(savedFontScale)
      ? overlay.stepFontScale(savedFontScale, 0)
      : overlay.FONT_SCALE.initial;
    lastLyrics = overlay.normalizeLyricsUpdate({
      line: '',
      nextLine: '',
      playing: false,
      title: '',
      artist: '',
      index: -1,
    });
    listenMeter = companion.createListenMeter();
    companionRouter = companion.createModelRouter({
      fetchImpl: typeof fetch === 'function' ? fetch : null,
      logger: console,
    });
    loadCompanionConfig();

    // Phase 5：番茄钟状态独立落在 userData/focus-state.json；断电后在这里续跑或结算。
    focusStore = new focus.FocusStore(dir);
    focusTimer = focus.createFocusTimer();
    const persistedFocus = focusStore.read();
    if (persistedFocus) {
      const restored = focusTimer.restore(persistedFocus, Date.now());
      focusRestoreInfo = {
        restored: true,
        expired: !!restored.expired,
        expiredPhase: restored.expiredPhase || '',
        noticed: false,
      };
    }
    focusStore.save(focusTimer.serialize());
    syncFocusTicker();

    registerProtocol();
    setupIpc();
    setupPowerMonitor();
    createMainWindow();
    ensurePet();

    // 快照模式同样走一遍（isSnapshot 的快捷键注册器只记录 skipped 状态，不占系统键）；
    // 托盘在快照模式下不会创建，refreshTrayMenu 内部自动跳过。
    applySystemSettings();

    if (IS_SNAPSHOT) {
      await runSnapshot();
      return;
    }

    if (IS_PET_PREVIEW) {
      isMini = true;
      petWindow.showInactive();
      startCursorTracking();
      return;
    }

    buildTray();
    refreshTrayMenu();
    broadcastSystemStatus();

    app.on('activate', () => {
      if (mainWindow) mainWindow.show();
    });
  });

  app.on('will-quit', () => {
    // 干净释放全局快捷键：先注销本注册器占用的，再兜底 unregisterAll。
    try {
      if (shortcutRegistry) shortcutRegistry.release();
    } catch {
      /* ignore */
    }
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
  });

  app.on('before-quit', () => {
    quiting = true;
    // 记录本次收工小时，供第二天的 next_day 引语使用。
    if (petMemory) {
      try {
        petMemory.onAppClose();
      } catch (err) {
        console.error('[memory] close failed', err);
      }
    }
    stopWindowResize();
    stopWindowDrag();
    stopCursorTracking();
    stopPetGlide();
    stopFullscreenWatcher();
    if (focusTicker) {
      clearInterval(focusTicker);
      focusTicker = null;
    }
    // 退出前补写一次专注快照，重启后按 endAt 无缝续跑或结算完成。
    if (focusStore && focusTimer) {
      try {
        focusStore.save(focusTimer.serialize());
      } catch {
        /* 退出路径不能因为持久化失败而卡住 */
      }
    }
    // 位置类改动是防抖落盘的，退出前补写一次，避免丢掉最后一次拖动。
    if (store) store.flushNow();
  });

  app.on('window-all-closed', () => {
    // 常驻托盘
  });
}
