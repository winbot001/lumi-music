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
  clipboard,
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
// Phase 8：免 Key 公开搜索 / Bocha / Tavily，纯 Node 模块，主进程是唯一出网方。
const webSearch = require('./lib/web-search');
// 包 B：屏幕巡航 / 贴边偷看与安全曲库整理的纯逻辑内核（都不 require electron，可单测）。
const petPatrol = require('./lib/pet-patrol');
const libraryTidy = require('./lib/library-tidy');
// 自动歌词：LRCLIB / lyrics.ovh / 纯文本合成时间轴 / userData 磁盘缓存（纯 Node，可单测）。
const lyricsSource = require('./lib/lyrics-source');

const ROOT = __dirname;
const AUDIO_EXT = new Set(['.mp3', '.m4a', '.aac', '.flac', '.wav', '.ogg', '.oga', '.opus', '.wma', '.aiff', '.aif']);

// 主进程统一出口：优先 Electron net.fetch（跟随系统代理、可访问 localhost），
// 退化时再用 Node 内置 fetch。搜索与模型都走同一条路径。
function networkFetch(url, init) {
  try {
    if (net && typeof net.fetch === 'function') return net.fetch(url, init);
  } catch {
    /* 继续尝试 Node fetch */
  }
  return typeof fetch === 'function' ? fetch(url, init) : Promise.reject(new Error('fetch unavailable'));
}
// lumi:// 允许对外暴露的扩展名：仅媒体与图片，避免变成任意本地文件读取通道。
const SERVED_EXT = new Set([...AUDIO_EXT, '.mp4', '.jpg', '.jpeg', '.png', '.webp', '.gif']);
const SERVED_IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const IS_SNAPSHOT = process.argv.includes('--snapshot');
const IS_PET_PREVIEW = process.argv.includes('--pet-preview');
const IS_DEV = !app.isPackaged;

// 验收 / 自动化联调可用 LUMI_USER_DATA_DIR 把 userData 指向临时目录，
// 避免验证「整理曲库」时碰到真实用户数据；生产环境不设置即保持默认。
if (process.env.LUMI_USER_DATA_DIR) {
  try {
    app.setPath('userData', path.resolve(process.env.LUMI_USER_DATA_DIR));
  } catch {
    /* 路径非法时保持默认 userData，不影响启动 */
  }
}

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

// 包 B：屏幕巡航。walking / peeking 用一个 33ms 帧定时器，resting / paused
// 只有一个 setTimeout —— 休息期零高频定时器，守住低 CPU 红线。
const petCruise = {
  machine: null,
  timer: null,
  frameTimer: null,
  plan: null,
  index: 0,
  phase: petPatrol.PHASES.IDLE,
  reason: '',
  direction: '',
  side: '',
  heldByRenderer: new Set(),
};
// 包 B：生活化活动（敲木鱼 / 敲代码 / 扫地 / 捧杯）与轻拟声音效开关。
const PET_ACTIVITIES = Object.freeze({
  wooden_fish: Object.freeze({ label: '安静敲木鱼', durationMs: 0 }),
  typing_work: Object.freeze({ label: '敲代码工作', durationMs: 0 }),
  sweeping_tidy: Object.freeze({ label: '扫地整理', durationMs: 4200 }),
  charging_sip: Object.freeze({ label: '捧杯休息', durationMs: 0 }),
  auto: Object.freeze({ label: '恢复自动待机', durationMs: 0 }),
});
const PET_ACTIVITY_ALIASES = Object.freeze({
  'wooden-fish': 'wooden_fish',
  wooden_fish: 'wooden_fish',
  'typing-work': 'typing_work',
  typing_work: 'typing_work',
  'sweeping-tidy': 'sweeping_tidy',
  sweeping_tidy: 'sweeping_tidy',
  'charging-sip': 'charging_sip',
  charging_sip: 'charging_sip',
  stop: 'auto',
  auto: 'auto',
});
// 伙伴动作白名单的包 B 扩展：与 lib/pet-companion 的既有白名单并存，主进程仍是最终闸门。
const PACK_B_COMPANION_ACTIONS = Object.freeze({
  'activity-wooden-fish': 'wooden_fish',
  'activity-typing-work': 'typing_work',
  'activity-sweeping-tidy': 'sweeping_tidy',
  'activity-charging-sip': 'charging_sip',
  'activity-stop': 'auto',
});
const PACK_B_LIBRARY_TIDY_ACTION = 'library-tidy';
let petActivity = { activity: 'auto', since: 0, durationMs: 0 };
let petActivityTimer = null;
let lastPetCursorNear = false;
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
// 绿灯（最大化）用工作区 setBounds 精确铺满，而不是交给系统 maximize：
// maxedBounds 记住铺满前的原始 bounds（只存内存，不写 windowBounds），
// 非空同时表示「当前处于铺满态」，resize / move 落盘据此跳过。
let maxedBounds = null;
// 兜底锁：系统 unmaximize / 铺满切换瞬间的中间 bounds 也不落盘。
let suppressBoundsPersist = false;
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
let companionConfig = {
  baseUrl: '',
  model: '',
  apiKey: '',
  apiKeyEnc: '',
  preset: companion.DEFAULT_MODEL_PRESET,
  webSearchEngine: webSearch.ENGINES.FREE,
  webSearchKey: '',
  webSearchKeyEnc: '',
};
let companionHistory = [];
let companionLastRoute = '';
let companionRequestSeq = 0;
let companionBusyRequest = null;
let connectionTest = null;
let listenMeter = null;
let companionShortcutRegistered = false;
// 自动歌词磁盘缓存：首次取词时惰性打开 userData/lyrics-cache.json，避免每次播放都联网。
const LYRICS_CACHE_FILE = 'lyrics-cache.json';
let lyricsDiskCache = null;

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
  // 用户手动拉边即视为离开「铺满态」：别再拿旧的记忆尺寸覆盖这次调整。
  maxedBounds = null;
  suppressBoundsPersist = false;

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
  // 拖走铺满窗口后不再保留原来的记忆 bounds，避免下次绿灯还原到过时的位置。
  maxedBounds = null;
  suppressBoundsPersist = false;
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

function clampBoundsToWorkArea(bounds) {
  const width = Math.max(RESIZE_MIN.width, Math.round(Number.isFinite(bounds.width) ? bounds.width : PLAYER_SIZE.width));
  const height = Math.max(RESIZE_MIN.height, Math.round(Number.isFinite(bounds.height) ? bounds.height : PLAYER_SIZE.height));
  const left = Number.isFinite(bounds.x) ? Math.round(bounds.x) : 0;
  const top = Number.isFinite(bounds.y) ? Math.round(bounds.y) : 0;
  const display = screen.getDisplayMatching({
    x: left,
    y: top,
    width,
    height,
  });
  const area = display.workArea;
  const x = Math.max(area.x, Math.min(area.x + area.width - width, left));
  const y = Math.max(area.y, Math.min(area.y + area.height - height, top));
  return { x, y, width: Math.min(width, area.width), height: Math.min(height, area.height) };
}

function fitWindowsToDisplays() {
  if (quiting || IS_SNAPSHOT || IS_PET_PREVIEW) return;
  stopWindowMorph();
  stopWindowResize();
  stopWindowDrag();
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isMaximized() && !mainWindow.isMinimized()) {
    const current = mainWindow.getBounds();
    const bounds = maxedBounds ? screen.getDisplayMatching(current).workArea : clampBoundsToWorkArea(current);
    mainWindow.setBounds(bounds);
    if (!maxedBounds) store.setDeferred('windowBounds', bounds);
  }
  if (petWindowAlive()) {
    stopPetGlide();
    petDrag = null;
    clearPatrolTimer();
    clearPatrolFrameTimer();
    petCruise.plan = null;
    petCruise.phase = petPatrol.PHASES.IDLE;
    const bounds = currentPetBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const point = petPhysics.clampWindow(bounds.x, bounds.y, PET_SIZE.width, PET_SIZE.height, area);
    if (petCruise.machine) {
      petCruise.machine.setDisplays(patrolDisplays());
      petCruise.machine.place(point);
    }
    applyPetBounds(point);
    syncPetPatrol();
  }
  if (lyricsWindowAlive()) lyricsWindow.setBounds(lyricsBoundsFor(lyricsSize()));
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
      if (!isMini) mainWindow.show();
      if (pinned) setTimeout(raisePet, 60);
      refreshTrayMenu();
    }
  });
  mainWindow.on('show', () => refreshTrayMenu());
  mainWindow.on('hide', () => refreshTrayMenu());
  mainWindow.on('minimize', () => refreshTrayMenu());
  mainWindow.on('restore', () => refreshTrayMenu());

  mainWindow.on('resize', rememberBounds);
  mainWindow.on('move', rememberBounds);

  function rememberBounds() {
    if (!mainWindow || isMini || windowResize || windowDrag || windowMorph) return;
    if (!maxedBounds && !suppressBoundsPersist && !mainWindow.isMaximized() && !mainWindow.isMinimized()) {
      store.setDeferred('windowBounds', mainWindow.getBounds());
    }
  }

  mainWindow.on('focus', () => {
    // 播放器每次获得焦点都重新抬升桌宠，避免被 Windows 重新排序后压到下面。
    setTimeout(raisePet, 30);
    refreshTrayMenu();
  });

  mainWindow.on('close', (evt) => {
    if (!quiting) {
      evt.preventDefault();
      enterMini();
    }
  });

  mainWindow.on('closed', () => {
    stopWindowMorph();
    stopWindowResize();
    stopWindowDrag();
    abortCompanion();
    connectionTest?.abort();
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
    // 包 B：Windows 的 WS_THICKFRAME 会在 150% DPI 下让 260 宽报成 261，
    // 关掉不可见的调整边框，保证巡航时窗口严格是 260×236、永不滚雪球放大。
    thickFrame: false,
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
    // 包 B：桌宠加载完成后再补发当前活动态。
    broadcastPetActivityState();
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
    if (!IS_SNAPSHOT && !presence.isSuppressed()) {
      petWindow.showInactive();
      startCursorTracking();
      // 窗口真正可见之后再评估巡航，避免把「刚加载」误判成隐藏。
      syncPetPatrol();
    }
    // Windows 150% DPI 会把构造时的 260 宽取整成 262/263；这里立刻用
    // setBounds 归一化一次，保证静止时也是 260×236。
    if (!IS_PET_PREVIEW) {
      const initial = petWindow.getBounds();
      applyPetBounds({ x: initial.x, y: initial.y });
      if (!IS_SNAPSHOT) broadcastPetPatrolState();
    }
  });

  petWindow.on('show', () => {
    startCursorTracking();
    syncPet();
    syncPetPatrol();
    refreshTrayMenu();
  });
  petWindow.on('hide', () => {
    stopCursorTracking();
    stopPetGlide();
    petDrag = null;
    pausePetPatrol(petPatrol.YIELD_REASONS.HIDDEN);
    refreshTrayMenu();
  });

  petWindow.on('move', () => {
    if (petWindow && !IS_SNAPSHOT) {
      const b = petWindow.getBounds();
      // 拖动约每 45ms 一次，这里只更新内存并延后落盘。
      store.setDeferred('petPos', { x: b.x, y: b.y });
      // 非巡航帧期间（用户拖动 / 惯性滑行）同步状态机位置，下一段巡航从这里出发。
      if (petCruise.machine && !petCruise.plan) petCruise.machine.place({ x: b.x, y: b.y });
    }
  });

  petWindow.on('closed', () => {
    stopPetGlide();
    stopPetPatrol();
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
  stopWindowMorph();
  stopWindowResize();
  stopWindowDrag();
  ensurePet();
  isMini = true;
  if (mainWindow) mainWindow.hide();
  if (!presence.isSuppressed()) {
    petWindow.showInactive();
    raisePet();
  }
  sendToPet('app:mode', 'mini');
  sendToMain('app:mode', 'mini');
  refreshTrayMenu();
}

function exitMini() {
  isMini = false;
  sendToPet('app:mode', 'normal');
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (store && !quiting) createMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  sendToMain('app:mode', 'normal');
  refreshTrayMenu();
  setTimeout(raisePet, 60);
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
      const size = IS_PET_PREVIEW ? PET_PREVIEW_SIZE : PET_SIZE;
      petWindow.setBounds({ x: nextX, y: nextY, ...size });
      // 采样最近 ~80ms 的窗口位移，松手时换算成释放速度
      if (petDrag.sampler) petDrag.sampler.push(nextX, nextY, Date.now());
      lastCursor = p;
    }
    let bounds = null;
    try {
      bounds = petWindow.getBounds();
    } catch {
      bounds = null;
    }
    // 包 B：指针靠近 / 离开桌宠时立刻礼让停步或恢复（窗口自己走过来也算）。
    if (!IS_SNAPSHOT && !IS_PET_PREVIEW && bounds) {
      const near = cursorNearBounds(p, bounds);
      if (near !== lastPetCursorNear) {
        lastPetCursorNear = near;
        syncPetPatrol();
      }
    }
    if (Math.abs(p.x - lastCursor.x) < 2 && Math.abs(p.y - lastCursor.y) < 2) return;
    lastCursor = p;
    if (!bounds) return;
    try {
      petWindow.webContents.send('cursor:pos', {
        x: p.x - bounds.x,
        y: p.y - bounds.y,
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
      // 包 B：轻拟声音效与「桌面漫步」都透传给桌宠窗口，渲染层不再读主进程配置。
      sfxEnabled: !!settings.sfxEnabled,
      patrolEnabled: !!settings.patrolEnabled,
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

function mainVisibleNow() {
  return !!(mainWindow && !mainWindow.isDestroyed() && !isMini && mainWindow.isVisible() && !mainWindow.isMinimized());
}

function toggleMainWindow() {
  if (mainVisibleNow()) {
    enterMini();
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
    // 包 B：用户收起桌宠时立刻停止巡航，叫回来后再重新评估。
    pausePetPatrol(petPatrol.YIELD_REASONS.HIDDEN);
    refreshTrayMenu();
    broadcastSystemStatus();
    return false;
  }
  // 锁屏 / 休眠期间不把桌宠顶到锁屏界面上。
  if (locked) return false;
  return forceRestorePet().shouldShow;
}

function refreshAutoLaunch() {
  // 打包后的离屏验收也不能修改用户的系统登录项。
  if (IS_SNAPSHOT) return autoLaunchState;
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
  // 包 B：桌面漫步开关即时生效（关闭立刻收步，打开先短歇再走）。
  syncPetPatrol();
  // Phase 7：桌面歌词窗、全屏抑制检测器都要跟着设置即时生效。
  syncDesktopLyrics();
  syncFullscreenWatcher();
  applyLyricsClickThrough();
  refreshTrayMenu();
}

function changeSettings(patch) {
  const next = systemShell.mergeSettings(settings, patch);
  if (systemShell.settingsEqual(next, settings)) return false;
  if (next.companionAiEnabled !== settings.companionAiEnabled) {
    connectionTest?.abort();
    if (!next.companionAiEnabled) abortCompanion();
  }
  settings = next;
  return true;
}

function updateSettings(patch) {
  if (!changeSettings(patch)) return systemStatus();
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
    notification.on('click', exitMini);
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
  // 包 B：专注开始 / 暂停 / 结束都即时改变巡航礼让状态。
  syncPetPatrol();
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
  if (runPlayerCommand('mute-toggle')) lastPlayerState.muted = false;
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
  if (!focusTimer || focusTimer.getPhase() !== focus.PHASES.FOCUSING) return;
  const config = focusTimer.getConfig();
  if (!config.muteDuringFocus || !lastPlayerState || lastPlayerState.muted || focusMuteApplied) return;
  // IPC 保序，停止可先于下一次 player:state 回执；只撤销本次实际派发的静音。
  focusMuteApplied = runPlayerCommand('mute-toggle');
  if (focusMuteApplied) lastPlayerState.muted = true;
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
  if (focusTimer.getPhase() !== focus.PHASES.FOCUSING) return focusStatus();
  const now = Date.now();
  if (focusTimer.getSnapshot(now).remainingMs === 0) {
    focusTick();
    return focusStatus();
  }
  focusTimer.pause(now);
  persistFocus(true);
  syncFocusTicker();
  return broadcastFocusState('pause');
}

function resumeFocus() {
  if (!focusTimer) return null;
  if (focusTimer.getPhase() !== focus.PHASES.PAUSED) return focusStatus();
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
  // 首帧尚未到达时桌宠也预定显示，锁屏先于加载完成仍应在解锁后唤醒。
  const result = presence.suppress(reason, { visible: petWindowAlive() && !IS_SNAPSHOT });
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
  if (result.shouldShow) showPetForPresence(presenceGuard.REASONS.MANUAL);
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
    const disconnected = () => {
      if (fullscreenWatch !== state) return;
      fullscreenWatch = null;
      fullscreenSupported = false;
      if (presence.has(presenceGuard.REASONS.FULLSCREEN)) releasePresenceSuppression(presenceGuard.REASONS.FULLSCREEN);
    };
    child.on('error', disconnected);
    child.on('exit', disconnected);
    if (child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        if (fullscreenWatch !== state) return;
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
  if (!fullscreenWatch) startFullscreenWatcher();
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
  const preset = companion.resolvePreset(companionConfig.preset);
  const baseUrl = companionConfig.baseUrl || preset.baseUrl;
  const model = companionConfig.model || preset.model;
  const info = companionRouter
    ? companionRouter.describe({
        enabled: !!settings.companionAiEnabled,
        baseUrl,
        model,
        apiKey: modelKeyFor(baseUrl),
        preset: preset.id,
        requiresApiKey: preset.requiresApiKey,
      })
    : { enabled: false, configured: false, baseUrl: '', model: '', hasApiKey: false, requiresApiKey: true };
  return {
    ...info,
    displayName: companionDisplayName(),
    enabled: !!settings.companionAiEnabled,
    voiceEnabled: !!settings.voiceEnabled,
    encryptionAvailable: encryptionAvailable(),
    lastRoute: companionLastRoute,
    defaultModel: companion.MODEL_DEFAULTS.model,
    // 模型预设目录：设置页一键填充 baseUrl / model，渲染层不再硬编码地址。
    preset: preset.id,
    presets: companion.MODEL_PRESETS.map((entry) => companion.resolvePreset(entry.id)),
    defaultPreset: companion.DEFAULT_MODEL_PRESET,
    // 联网搜索：开关走 system settings，引擎与 Key 走加密 companion 配置。
    webSearchEnabled: !!settings.webSearchEnabled,
    webSearchEngine: companionConfig.webSearchEngine,
    webSearchEngines: webSearch.ENGINE_LIST.map((entry) => ({ ...entry })),
    hasWebSearchKey: !!currentSearchKey(),
    nativeSearch: !!settings.companionNativeSearch,
    streaming: true,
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
// 保留旧配置，但切换服务商或自定义地址时不向其他来源发送旧凭据。
function modelKeyFor(baseUrl) {
  if (!baseUrl || !companionConfig.apiKey) return '';
  return new URL(baseUrl).origin === companionConfig.apiKeyOrigin ? companionConfig.apiKey : '';
}

function currentSearchKey() {
  return companionConfig.webSearchKeyEngine === companionConfig.webSearchEngine ? companionConfig.webSearchKey : '';
}

function loadCompanionConfig() {
  const saved = store ? store.get('companion') : null;
  const raw = saved && typeof saved === 'object' ? saved : {};
  const preset = companion.findPreset(raw.preset) ? companion.resolvePreset(raw.preset) : companion.resolvePreset(companion.DEFAULT_MODEL_PRESET);
  companionConfig = {
    preset: preset.id,
    baseUrl: companion.validateBaseUrl(raw.baseUrl) || preset.baseUrl,
    model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim().slice(0, 80) : preset.model,
    apiKeyEnc: typeof raw.apiKeyEnc === 'string' ? raw.apiKeyEnc : '',
    apiKey: '',
    webSearchEngine: webSearch.normalizeEngine(raw.webSearchEngine),
    webSearchKeyEngine: webSearch.normalizeEngine(raw.webSearchKeyEngine || raw.webSearchEngine),
    webSearchKeyEnc: typeof raw.webSearchKeyEnc === 'string' ? raw.webSearchKeyEnc : '',
    webSearchKey: '',
  };
  if (companionConfig.apiKeyEnc) {
    companionConfig.apiKey = decryptSecret(companionConfig.apiKeyEnc);
    const originUrl = companion.validateBaseUrl(raw.apiKeyOrigin || raw.baseUrl || preset.baseUrl);
    companionConfig.apiKeyOrigin = originUrl ? new URL(originUrl).origin : '';
  }
  if (companionConfig.webSearchKeyEnc) companionConfig.webSearchKey = decryptSecret(companionConfig.webSearchKeyEnc);
}

function persistCompanionConfig() {
  if (!store) return;
  // 只落密文：apiKeyEnc / webSearchKeyEnc 之外的任何明文字段都不写入。
  store.set('companion', {
    preset: companionConfig.preset,
    baseUrl: companionConfig.baseUrl,
    model: companionConfig.model,
    apiKeyEnc: companionConfig.apiKeyEnc,
    apiKeyOrigin: companionConfig.apiKeyOrigin,
    webSearchEngine: companionConfig.webSearchEngine,
    webSearchKeyEngine: companionConfig.webSearchKeyEngine,
    webSearchKeyEnc: companionConfig.webSearchKeyEnc,
  });
}

function updateCompanionConfig(patch) {
  const input = patch && typeof patch === 'object' ? patch : {};
  if (typeof input.baseUrl === 'string' && input.baseUrl.trim() && !companion.validateBaseUrl(input.baseUrl)) {
    throw new Error('模型地址格式不正确');
  }
  connectionTest?.abort();
  if (Object.prototype.hasOwnProperty.call(input, 'preset')) {
    const preset = companion.findPreset(input.preset);
    if (preset) {
      const resolved = companion.resolvePreset(preset.id);
      companionConfig.preset = resolved.id;
      // 切换预设时，只有用户没有同时传 baseUrl / model 才自动填默认值。
      if (!Object.prototype.hasOwnProperty.call(input, 'baseUrl')) companionConfig.baseUrl = resolved.baseUrl;
      if (!Object.prototype.hasOwnProperty.call(input, 'model')) companionConfig.model = resolved.model;
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'baseUrl')) {
    companionConfig.baseUrl = companion.validateBaseUrl(input.baseUrl);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'model')) {
    companionConfig.model = typeof input.model === 'string' ? input.model.trim().slice(0, 80) : '';
  }
  if (Object.prototype.hasOwnProperty.call(input, 'apiKey')) {
    const key = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    if (key) {
      const target = companionConfig.baseUrl || companion.resolvePreset(companionConfig.preset).baseUrl;
      companionConfig.apiKeyOrigin = target ? new URL(target).origin : '';
      companionConfig.apiKey = key;
      companionConfig.apiKeyEnc = encryptSecret(key);
      companionLastRoute = '';
    } else {
      companionConfig.apiKey = '';
      companionConfig.apiKeyEnc = '';
      companionConfig.apiKeyOrigin = '';
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, 'webSearchEngine')) {
    companionConfig.webSearchEngine = webSearch.normalizeEngine(input.webSearchEngine);
  }
  if (input.clearWebSearchKey === true) {
    companionConfig.webSearchKey = '';
    companionConfig.webSearchKeyEnc = '';
  } else if (Object.prototype.hasOwnProperty.call(input, 'webSearchKey')) {
    const key = typeof input.webSearchKey === 'string' ? input.webSearchKey.trim() : '';
    if (key) {
      companionConfig.webSearchKeyEngine = companionConfig.webSearchEngine;
      companionConfig.webSearchKey = key;
      companionConfig.webSearchKeyEnc = encryptSecret(key);
    } else {
      companionConfig.webSearchKey = '';
      companionConfig.webSearchKeyEnc = '';
    }
  }
  persistCompanionConfig();
  // 单点「保存配置」只落盘，不再自动开启大模型对话：填错 Key 时保存即开启会误导用户。
  // 总开关交给「测试连接」通过后自动打开；forceEnable 仅留给问答卡「立即开启」。
  const info = companionEffectiveConfig();
  const autoEnabled = companion.shouldAutoEnableCompanion({
    configured: info.configured,
    enabled: !!settings.companionAiEnabled,
    force: input.forceEnable === true,
  });
  if (autoEnabled) {
    // updateSettings 会持久化 state.json 的 settings，并刷新托盘 / 快捷键 / 系统状态。
    updateSettings({ companionAiEnabled: true });
  } else {
    broadcastSystemStatus();
  }
  return { ...companionPublicConfig(), autoEnabled };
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
  // 任何来源（本地 / 模型标记 / IPC）先过同一个白名单与参数钳制。
  const safe = companion.sanitizeAction(action && action.action, action && action.args);
  const name = safe.action;
  if (name === companion.ACTIONS.NONE) return safe;
  // 包 B：生活化活动与曲库整理属于白名单里的桌宠动作，交给渲染层执行。
  if (runPackBCompanionAction(name)) return safe;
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

/** 桌宠阶段广播：searching / thinking / done，渲染层据此切换姿态与面罩。 */
function sendCompanionPhase(phase, extra = {}) {
  const payload = {
    phase: typeof phase === 'string' ? phase : '',
    at: Date.now(),
    ...(extra && typeof extra === 'object' ? extra : {}),
  };
  sendToPet('pet:companion-phase', payload);
  // 播放器问答卡也收到同一份阶段，用于显示“正在联网搜索… / 思考中…”。
  sendToMain('companion:phase', payload);
  return payload;
}

/**
 * 当前预设的"生效"配置：本地端点（Ollama / LM Studio）自动免 Key，
 * 与 companionRouter.describe 的 configured 判定保持一致，供自动启用与降级诊断复用。
 */
function companionEffectiveConfig() {
  const preset = companion.resolvePreset(companionConfig.preset);
  const baseUrl = companionConfig.baseUrl || preset.baseUrl;
  const local = companion.isLocalBaseUrl(baseUrl);
  const requiresApiKey = preset.requiresApiKey !== false && !local;
  const apiKey = modelKeyFor(baseUrl);
  return {
    preset,
    label: preset.label,
    baseUrl,
    model: companionConfig.model || preset.model,
    apiKey,
    requiresApiKey,
    configured: !!(baseUrl && (apiKey || !requiresApiKey)),
  };
}

function companionModelConfig() {
  const info = companionEffectiveConfig();
  return {
    enabled: !!settings.companionAiEnabled,
    baseUrl: info.baseUrl,
    model: info.model,
    apiKey: info.apiKey,
    preset: info.preset.id,
    requiresApiKey: info.requiresApiKey,
  };
}

// ---------------------------------------------------------------- Phase 9 · 自动歌词
// 链路：本地同名 .lrc（渲染层直接读）→ LRCLIB → lyrics.ovh → 大模型 → 歌名+歌手兜底。
// 主进程是唯一出网方；缓存落 userData/lyrics-cache.json，命中就不再重复联网。

function ensureLyricsDiskCache() {
  if (lyricsDiskCache) return lyricsDiskCache;
  try {
    lyricsDiskCache = new lyricsSource.LyricsCache({
      filePath: path.join(userDir(), LYRICS_CACHE_FILE),
      maxEntries: lyricsSource.CACHE_MAX_ENTRIES,
    });
  } catch {
    // 磁盘不可写时退化为纯内存缓存，取词链路仍然可用。
    lyricsDiskCache = new lyricsSource.LyricsCache({});
  }
  return lyricsDiskCache;
}

function normalizeLyricsQuery(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const title = typeof data.title === 'string' ? data.title.trim().slice(0, 200) : '';
  const artist = typeof data.artist === 'string' ? data.artist.trim().slice(0, 200) : '';
  const seconds = Number(data.duration);
  const duration = Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0;
  if (!title) return null;
  return { title, artist, duration };
}

function lyricsFailure(reason) {
  return { ok: false, source: 'none', syncedLrc: '', reason };
}

/** `lyrics:fetch`：只走 LRCLIB / lyrics.ovh，全部失败也返回结构化结果。 */
async function fetchLyricsForTrack(payload) {
  const input = normalizeLyricsQuery(payload);
  if (!input) return lyricsFailure('invalid');
  // 用户关闭「自动联网获取歌词」时完全不出网。
  if (!settings.lyricsAutoFetch) return lyricsFailure('disabled');

  const cache = ensureLyricsDiskCache();
  const cached = cache.get(input);
  if (cached && cached.lrc) {
    return { ok: true, source: cached.source, syncedLrc: cached.lrc, reason: 'cache' };
  }
  try {
    const result = await lyricsSource.resolveLyrics({ ...input, fetchImpl: networkFetch });
    if (result.ok && result.syncedLrc) {
      cache.set(input, { source: result.source, lrc: result.syncedLrc });
      return result;
    }
    return lyricsFailure(result.reason || 'not-found');
  } catch {
    return lyricsFailure('network');
  }
}

function buildLyricsPrompt(input) {
  const duration = input.duration || 240;
  const lineCount = Math.max(8, Math.min(80, Math.round(duration / 6)));
  return [
    `请为歌曲《${input.title}》${input.artist ? `（${input.artist}）` : ''}生成逐行歌词。`,
    `歌曲时长约 ${duration} 秒，请输出约 ${lineCount} 行，时间戳从 [00:00.00] 开始并覆盖全曲。`,
    '只输出 LRC 格式逐行歌词，形如 [mm:ss.xx] 歌词，不要解释，不要 Markdown 代码块，不要输出任何额外说明。',
    '如果不确定歌词内容，宁可少写几行，也不要编造与这首歌无关的内容。',
  ].join('\n');
}

/** `lyrics:ai-generate`：仅在前两级未命中时由渲染层调用；无 Key 时安静返回 unconfigured。 */
async function generateLyricsWithAi(payload) {
  const input = normalizeLyricsQuery(payload);
  if (!input) return lyricsFailure('unconfigured');
  if (!settings.lyricsAutoFetch || !settings.lyricsAiGenerate) return lyricsFailure('disabled');
  if (!settings.companionAiEnabled || !companionRouter) return lyricsFailure('unconfigured');
  const info = companionEffectiveConfig();
  if (!info.configured) return lyricsFailure('unconfigured');

  const cache = ensureLyricsDiskCache();
  const cached = cache.get(input);
  if (cached && cached.lrc) {
    return { ok: true, source: cached.source, syncedLrc: cached.lrc, reason: 'cache' };
  }

  try {
    const result = await companionRouter.complete(companionModelConfig(), {
      messages: [
        { role: 'system', content: '你是严格的 LRC 歌词整理助手，只输出 LRC 文本。' },
        { role: 'user', content: buildLyricsPrompt(input) },
      ],
      maxTokens: 1800,
      temperature: 0.2,
      stream: false,
      timeoutMs: 20000,
    });
    if (!result || !result.ok) {
      // 需求约定的失败原因只有 unconfigured / timeout / http，其余一律归入 http。
      const raw = result && result.reason;
      const reason = raw === 'timeout'
        ? 'timeout'
        : raw === 'unconfigured' || raw === 'bad-url' || raw === 'disabled'
          ? 'unconfigured'
          : 'http';
      return lyricsFailure(reason);
    }
    const lrc = lyricsSource.extractLrc(result.text);
    if (!lrc) return lyricsFailure('http');
    cache.set(input, { source: 'ai', lrc });
    return { ok: true, source: 'ai', syncedLrc: lrc, reason: 'ok' };
  } catch {
    return lyricsFailure('http');
  }
}

async function askCompanion(text) {
  const input = companion.normalizeInput(text);
  if (!input) return { ok: false, error: 'empty', reply: '' };
  const context = companionContext();
  const requestId = ++companionRequestSeq;
  companionBusyRequest?.controller.abort();
  const controller = new AbortController();
  companionBusyRequest = { requestId, controller };
  let result = null;
  try {
    result = await companion.converse(input, context, {
      signal: controller.signal,
      router: settings.companionAiEnabled ? companionRouter : null,
      modelConfig: companionModelConfig(),
      // 最近 8 轮：扁平 role/content 最多 16 条。
      history: companionHistory.slice(-companion.HISTORY_LIMIT * 2),
      search: {
        enabled: !!settings.webSearchEnabled,
        engine: companionConfig.webSearchEngine,
        apiKey: currentSearchKey(),
        fetchImpl: networkFetch,
      },
      nativeSearch: !!settings.companionNativeSearch,
      onPhase: (phase, payload) => {
        if (!controller.signal.aborted) sendCompanionPhase(phase, { ...(payload || {}), requestId });
      },
      onDelta: (delta) => {
        if (controller.signal.aborted) return;
        const data = delta && typeof delta === 'object' ? delta : {};
        sendToMain('companion:delta', {
          requestId,
          content: typeof data.content === 'string' ? data.content : '',
          reasoning: typeof data.reasoning === 'string' ? data.reasoning : '',
          done: !!data.done,
        });
      },
    });
  } catch {
    // 本地大脑理论上不会抛错；真抛了也退回一句安全回复，绝不把异常抛给界面。
    result = {
      reply: '刚才走神了一下，再说一遍？',
      summary: '刚才走神了一下，再说一遍？',
      mood: 'idle',
      action: 'none',
      args: {},
      actions: [],
      source: 'local',
      reason: 'error',
      status: 0,
      sources: [],
      reasoning: '',
    };
  } finally {
    if (companionBusyRequest?.requestId === requestId) companionBusyRequest = null;
  }
  // 降级诊断：把"为什么这次是本地回答"透传给问答卡，绝不静默装傻。
  const effective = companionEffectiveConfig();
  const routeNotice = companion.formatRouteNotice({
    source: result.source,
    reason: result.reason,
    status: result.status,
    configured: effective.configured,
    enabled: !!settings.companionAiEnabled,
    presetLabel: effective.label,
  });
  const canEnableAi = !!(routeNotice && routeNotice.action === 'enable-ai');
  // 用户主动停止：保留渲染层已经收到的流式正文，不写历史、不弹气泡、不执行任何动作。
  if (controller.signal.aborted || result.reason === companion.MODEL_REASONS.ABORTED) {
    if (requestId === companionRequestSeq && !quiting) {
      sendCompanionPhase('done', { requestId, summary: '', sources: 0, aborted: true });
    }
    return {
      ok: true,
      requestId,
      reply: '',
      summary: '',
      mood: 'idle',
      action: companion.ACTIONS.NONE,
      args: {},
      actions: [],
      sources: [],
      reasoning: result.reasoning || '',
      streamed: true,
      aborted: true,
      source: 'model',
      route: 'aborted',
      name: companionDisplayName(),
      status: 0,
      routeNotice: null,
      canEnableAi: false,
    };
  }
  // 所有动作（包括模型标记提取出来的多条）都再过一遍主进程白名单闸门。
  companionLastRoute = result.reason || '';
  const rawActions = Array.isArray(result.actions) && result.actions.length
    ? result.actions
    : result.action && result.action !== companion.ACTIONS.NONE
      ? [{ action: result.action, args: result.args }]
      : [];
  const applied = rawActions.map((action) => performCompanionAction(action)).filter((item) => item.action !== companion.ACTIONS.NONE);
  const summary = result.summary || companion.summarizeForBubble(result.reply, 34);
  companionHistory.push({ role: 'user', content: input }, { role: 'assistant', content: result.reply });
  if (companionHistory.length > companion.HISTORY_LIMIT * 2) {
    companionHistory = companionHistory.slice(companionHistory.length - companion.HISTORY_LIMIT * 2);
  }
  const sources = Array.isArray(result.sources) ? result.sources.slice(0, 5) : [];
  // done 阶段恢复桌宠默认态；气泡只说说一句摘要，完整答案留在播放器问答卡。
  sendCompanionPhase('done', { requestId, summary, sources: sources.length });
  petSay(summary || result.reply, result.mood);
  return {
    ok: true,
    requestId,
    reply: result.reply,
    summary,
    mood: result.mood,
    action: applied.length ? applied[0].action : companion.ACTIONS.NONE,
    args: applied.length ? applied[0].args : {},
    actions: applied,
    sources,
    reasoning: result.reasoning || '',
    streamed: !!result.streamed,
    aborted: result.reason === companion.MODEL_REASONS.ABORTED,
    source: result.source,
    route: companionLastRoute,
    name: companionDisplayName(),
    // 真实 HTTP 状态码与可读诊断：渲染层据此显示「立即开启 / 去设置 / 重试」。
    status: Number(result.status) > 0 ? Number(result.status) : 0,
    routeNotice,
    canEnableAi,
  };
}

/** 随时取消正在生成的回答（IPC companion:abort）。 */
function abortCompanion() {
  if (!companionBusyRequest) return { ok: false, reason: 'idle' };
  const { controller, requestId } = companionBusyRequest;
  controller.abort();
  return { ok: true, reason: 'ok', requestId };
}

function clearCompanionHistory() {
  abortCompanion();
  companionHistory = [];
  return { ok: true, count: 0 };
}

/** 测试连接：不带任何密钥回显，只返回延迟与归类原因。 */
async function testCompanionConnection(patch) {
  const input = patch && typeof patch === 'object' ? patch : {};
  connectionTest?.abort();
  const preset = companion.resolvePreset(input.preset || companionConfig.preset);
  const changedPreset = preset.id !== companionConfig.preset;
  const model = (typeof input.model === 'string' && input.model.trim()) || (!changedPreset && companionConfig.model) || preset.model;
  const address = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : '';
  const baseUrl = address ? companion.validateBaseUrl(address) : (!changedPreset && companionConfig.baseUrl) || preset.baseUrl;
  if (!baseUrl) {
    return { ok: false, status: 0, latencyMs: 0, reason: 'bad-url', autoEnabled: false, message: '模型地址格式不正确', model };
  }
  const apiKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : modelKeyFor(baseUrl);
  const started = Date.now();
  if (!companionRouter) {
    return { ok: false, status: 0, latencyMs: 0, reason: 'unavailable', autoEnabled: false, message: '模型路由尚未初始化', model };
  }
  const controller = new AbortController();
  connectionTest = controller;
  const result = await companionRouter.complete(
    {
      enabled: true,
      baseUrl,
      model,
      apiKey,
      preset: preset.id,
      requiresApiKey: preset.requiresApiKey,
    },
    {
      messages: [
        { role: 'system', content: '你是连接测试助手，只回复「ok」。' },
        { role: 'user', content: '连接测试，请回复 ok' },
      ],
      signal: controller.signal,
      maxTokens: 24,
      temperature: 0,
      stream: false,
      timeoutMs: 20000,
    }
  );
  if (connectionTest === controller) connectionTest = null;
  const latencyMs = Date.now() - started;
  if (controller.signal.aborted) {
    return { ok: false, latencyMs, status: 0, reason: 'aborted', autoEnabled: false, message: '测试已取消', model };
  }
  const reasons = {
    unconfigured: '还没填 API Key',
    'bad-url': 'baseUrl 格式不正确',
    timeout: '连接超时，检查网络或中转地址',
    network: '网络不可达，已保持本地大脑可用',
    http: '服务端返回错误状态码',
    parse: '服务端返回内容无法解析',
    aborted: '测试已取消',
    disabled: '模型陪聊未开启',
  };
  const status = Number(result.status) > 0 ? Math.round(Number(result.status)) : 0;
  if (!result.ok) {
    // 失败时透传真实状态码（401 密钥无效 / 402 余额不足 / 429 限流等），
    // 复用 formatRouteNotice 的可读诊断；这里绝不自动开启总开关。
    const requiresKey = preset.requiresApiKey !== false && !companion.isLocalBaseUrl(baseUrl);
    const notice = companion.formatRouteNotice({
      source: 'local',
      reason: result.reason,
      status,
      configured: !!(baseUrl && (apiKey || !requiresKey)),
      enabled: true,
      presetLabel: preset.label,
    });
    const detail = notice && notice.message
      ? notice.message.replace(/[，,]?（?以下为本地兜底）?/g, '')
      : '';
    return {
      ok: false,
      latencyMs,
      status,
      reason: result.reason,
      model,
      autoEnabled: false,
      message: detail || reasons[result.reason] || '连接失败',
    };
  }
  // 测试通过：把这次新填的 baseUrl / model / apiKey 一并安全加密落盘，
  // 免得用户先点测试、忘了再点保存，导致刚填的 Key 只存在于一次请求里。
  const savePatch = {};
  if (changedPreset) savePatch.preset = preset.id;
  if (typeof input.baseUrl === 'string' && companion.validateBaseUrl(input.baseUrl)) savePatch.baseUrl = input.baseUrl.trim();
  if (typeof input.model === 'string' && input.model.trim()) savePatch.model = input.model.trim();
  if (typeof input.apiKey === 'string' && input.apiKey.trim()) savePatch.apiKey = input.apiKey.trim();
  if (Object.keys(savePatch).length) updateCompanionConfig(savePatch);
  // 只有测试通过才自动打开「启用大模型对话」；原本已开则不重复触发。
  const info = companionEffectiveConfig();
  const autoEnabled = companion.shouldAutoEnableCompanion({
    configured: info.configured,
    enabled: !!settings.companionAiEnabled,
    testOk: true,
  });
  if (autoEnabled) updateSettings({ companionAiEnabled: true });
  const verdict = `连接正常 · ${model} · ${latencyMs}ms`;
  return {
    ok: true,
    latencyMs,
    status: status || 200,
    reason: result.reason || 'ok',
    model,
    autoEnabled,
    message: autoEnabled ? verdict + ' · 已自动启用大模型对话' : verdict,
    config: companionPublicConfig(),
  };
}

function openCompanionInput() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    setTimeout(() => sendToMain('companion:open-input', {}), 900);
    return true;
  }
  exitMini();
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

// ================================================================ Pack B
// 屏幕来回穿梭（桌面巡航 + 贴边偷看） / 生活化活动 / 安全曲库整理

/**
 * 当前小时：允许用 LUMI_PATROL_HOUR=0~23 覆盖，仅用于验收「深夜不巡航」，
 * 生产环境不设置该变量时永远读系统时钟。
 */
function patrolHour() {
  const forced = Number(process.env.LUMI_PATROL_HOUR);
  if (Number.isInteger(forced) && forced >= 0 && forced <= 23) return forced;
  return new Date().getHours();
}

/** 验收/联调可选：让每段巡航固定去左缘 / 右缘 / 中间（生产不设置即随机）。 */
function patrolTargetHint() {
  const hint = String(process.env.LUMI_PATROL_TARGET || '').toLowerCase();
  return hint === 'left' || hint === 'right' || hint === 'center' ? hint : '';
}

function patrolDisplays() {
  try {
    return screen.getAllDisplays().map((display) => ({ id: display.id, workArea: { ...display.workArea } }));
  } catch {
    return [];
  }
}

function currentPetBounds() {
  if (!petWindowAlive()) return null;
  try {
    const bounds = petWindow.getBounds();
    return { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  } catch {
    return null;
  }
}

/** 指针是否就在桌宠附近（礼让停步的第一层判断，渲染层的 hover 是第二层）。 */
function cursorNearBounds(point, bounds, margin = 48) {
  if (!point || !bounds) return false;
  return (
    point.x >= bounds.x - margin &&
    point.x <= bounds.x + bounds.width + margin &&
    point.y >= bounds.y - margin &&
    point.y <= bounds.y + bounds.height + margin
  );
}

function ensurePatrolMachine() {
  if (petCruise.machine) return petCruise.machine;
  petCruise.machine = petPatrol.createPatrolMachine({
    displays: patrolDisplays(),
    size: PET_SIZE,
    now: () => Date.now(),
    targetHint: patrolTargetHint(),
  });
  const bounds = currentPetBounds();
  if (bounds) petCruise.machine.place(bounds);
  return petCruise.machine;
}

function petPatrolYieldReason() {
  let focusing = false;
  try {
    const snapshot = focusTimer ? focusTimer.getSnapshot() : null;
    focusing = !!(snapshot && snapshot.phase === focus.PHASES.FOCUSING);
  } catch {
    focusing = false;
  }
  let cursorNear = false;
  try {
    cursorNear = cursorNearBounds(screen.getCursorScreenPoint(), currentPetBounds());
  } catch {
    cursorNear = false;
  }
  return petPatrol.resolveYield({
    enabled: settings.patrolEnabled !== false,
    pointerHold: petCruise.heldByRenderer.size > 0,
    cursorNear,
    focusing,
    presenceSuppressed: presence.isSuppressed(),
    hidden: !petVisibleNow(),
    hour: patrolHour(),
    isSnapshot: IS_SNAPSHOT,
    isPetPreview: IS_PET_PREVIEW,
  });
}

// 固定宽高：这是 Windows 125% / 150% DPI 下不滚雪球放大的根本保障。
// 坐标每帧都按当前显示器 workArea 再钳制一次，拔插副屏 / 任务栏变化也跑不丢。
function applyPetBounds(frame) {
  if (!frame || !petWindowAlive()) return false;
  let x = Math.round(frame.x);
  let y = Math.round(frame.y);
  if (petCruise.machine) {
    const area = petCruise.machine.getArea();
    if (area) {
      const point = petPatrol.clampPoint({ x, y }, area, PET_SIZE);
      x = point.x;
      y = point.y;
    }
  }
  try {
    petWindow.setBounds({ x, y, width: PET_SIZE.width, height: PET_SIZE.height });
    return true;
  } catch {
    return false;
  }
}

function persistPetPosition() {
  const bounds = currentPetBounds();
  if (bounds && store) store.set('petPos', { x: bounds.x, y: bounds.y });
}

function broadcastPetPatrolState(extra = {}) {
  if (!petWindowAlive()) return;
  const bounds = currentPetBounds();
  const payload = {
    mode: petCruise.phase,
    phase: petCruise.phase,
    paused: petCruise.phase === petPatrol.PHASES.PAUSED,
    reason: petCruise.reason || '',
    direction: petCruise.direction || '',
    side: petCruise.side || '',
    x: bounds ? bounds.x : 0,
    y: bounds ? bounds.y : 0,
    width: bounds ? bounds.width : PET_SIZE.width,
    height: bounds ? bounds.height : PET_SIZE.height,
    hour: patrolHour(),
    at: Date.now(),
    ...extra,
  };
  try {
    petWindow.webContents.send('pet:patrol-state', payload);
  } catch {
    /* 窗口可能正在重载 */
  }
}

function clearPatrolTimer() {
  if (petCruise.timer) clearTimeout(petCruise.timer);
  petCruise.timer = null;
}

function clearPatrolFrameTimer() {
  if (petCruise.frameTimer) clearInterval(petCruise.frameTimer);
  petCruise.frameTimer = null;
}

/** 深夜挂起后，下一个 06:00 自动重新评估；其它礼让原因都由事件驱动恢复。 */
function schedulePatrolMorningWake(reason) {
  clearPatrolTimer();
  if (reason !== petPatrol.YIELD_REASONS.LATE_NIGHT) return;
  const now = new Date();
  const next = new Date(now);
  next.setHours(6, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  const delay = Math.max(60000, next.getTime() - now.getTime());
  petCruise.timer = setTimeout(() => {
    petCruise.timer = null;
    syncPetPatrol();
  }, delay);
}

/**
 * 立刻平滑停步并挂起巡航：先广播暂停让渲染层回正，再用 ≤5 帧 / 44px
 * 的缓刹车把窗口收住，肉眼看不到急停。
 */
function pausePetPatrol(reason, options = {}) {
  const nextReason = reason || 'manual';
  const wasWalking = petCruise.phase === petPatrol.PHASES.WALKING;
  const plan = petCruise.plan;
  clearPatrolTimer();
  clearPatrolFrameTimer();
  petCruise.plan = null;
  petCruise.index = 0;
  petCruise.phase = petPatrol.PHASES.PAUSED;
  petCruise.reason = nextReason;
  petCruise.direction = '';
  petCruise.side = '';
  if (petCruise.machine) petCruise.machine.pause(nextReason);
  broadcastPetPatrolState();

  const finish = () => {
    clearPatrolFrameTimer();
    const bounds = currentPetBounds();
    if (bounds && petCruise.machine) petCruise.machine.place(bounds);
    if (bounds) persistPetPosition();
    broadcastPetPatrolState();
    schedulePatrolMorningWake(nextReason);
  };

  if (!wasWalking || !plan || options.brake === false || !petWindowAlive()) {
    finish();
    return;
  }
  const bounds = currentPetBounds();
  if (!bounds) {
    finish();
    return;
  }
  const brake = petPatrol.buildBrakePlan({
    area: petCruise.machine ? petCruise.machine.getArea() : null,
    size: PET_SIZE,
    fromX: bounds.x,
    y: bounds.y,
    direction: plan.direction,
    pxPerStep: Math.abs(plan.targetX - plan.fromX) / Math.max(1, plan.frames.length),
  });
  if (!brake.frames.length) {
    finish();
    return;
  }
  let index = 0;
  petCruise.frameTimer = setInterval(() => {
    const frame = brake.frames[index];
    index += 1;
    if (!frame) {
      finish();
      return;
    }
    applyPetBounds(frame);
  }, petPatrol.PATROL.stepMs);
}

/** 满足礼让条件后恢复：先短歇 5~9 秒，再继续 3~6 秒的巡航。 */
function resumePetPatrol() {
  const machine = ensurePatrolMachine();
  const bounds = currentPetBounds();
  if (!bounds) return;
  machine.setDisplays(patrolDisplays());
  machine.place(bounds);
  const resumed = machine.resume(Date.now());
  clearPatrolTimer();
  clearPatrolFrameTimer();
  petCruise.plan = null;
  petCruise.index = 0;
  petCruise.phase = petPatrol.PHASES.RESTING;
  petCruise.reason = '';
  petCruise.direction = '';
  petCruise.side = '';
  petCruise.timer = setTimeout(runPetPatrolStep, Math.max(1000, resumed.delayMs));
  broadcastPetPatrolState();
}

/** 统一入口：任何设置 / 在场 / 焦点 / 指针变化后都可以安全地重算一次。 */
function syncPetPatrol() {
  if (!petWindowAlive() || IS_SNAPSHOT || IS_PET_PREVIEW) return;
  const reason = petPatrolYieldReason();
  if (reason) {
    if (petCruise.phase !== petPatrol.PHASES.PAUSED || petCruise.reason !== reason) pausePetPatrol(reason);
    return;
  }
  if (petCruise.phase === petPatrol.PHASES.PAUSED || petCruise.phase === petPatrol.PHASES.IDLE) {
    resumePetPatrol();
  }
}

/** 一段巡航开始：多屏重新采样，选安全停靠点，33ms 平滑滑行。 */
function runPetPatrolStep() {
  petCruise.timer = null;
  if (!petWindowAlive() || IS_SNAPSHOT || IS_PET_PREVIEW) return;
  const reason = petPatrolYieldReason();
  if (reason) {
    pausePetPatrol(reason);
    return;
  }
  const machine = ensurePatrolMachine();
  const bounds = currentPetBounds();
  if (!bounds) {
    pausePetPatrol(petPatrol.YIELD_REASONS.HIDDEN);
    return;
  }
  machine.setDisplays(patrolDisplays());
  machine.place(bounds);
  const step = machine.begin(Date.now());
  if (!step || step.type !== 'walk') {
    pausePetPatrol(petCruise.reason || 'manual');
    return;
  }
  petCruise.plan = step.plan;
  petCruise.index = 0;
  petCruise.phase = petPatrol.PHASES.WALKING;
  petCruise.direction = step.plan.direction;
  petCruise.side = '';
  petCruise.reason = '';
  broadcastPetPatrolState({ durationMs: step.plan.durationMs });
  clearPatrolFrameTimer();
  petCruise.frameTimer = setInterval(petPatrolFrameTick, step.plan.stepMs);
}

function petPatrolFrameTick() {
  if (!petWindowAlive() || !petCruise.plan) {
    clearPatrolFrameTimer();
    return;
  }
  // 每帧复检礼让：指针突然靠近、专注开始、锁屏都能在 33ms 内收步。
  const reason = petPatrolYieldReason();
  if (reason) {
    pausePetPatrol(reason);
    return;
  }
  const frame = petCruise.plan.frames[petCruise.index];
  if (!frame) {
    finishPatrolWalk();
    return;
  }
  // 每 10 帧重新采样一次多屏布局：副屏被拔掉时立刻把巡航收进现存工作区。
  if (petCruise.index > 0 && petCruise.index % 10 === 0 && petCruise.machine) {
    petCruise.machine.setDisplays(patrolDisplays());
  }
  applyPetBounds(frame);
  petCruise.index += 1;
  // 位置广播约 5Hz：足够验收，不会把 IPC 刷爆。
  if (petCruise.index === 1 || petCruise.index % 6 === 0) broadcastPetPatrolState();
  if (petCruise.index >= petCruise.plan.frames.length) finishPatrolWalk();
}

function finishPatrolWalk() {
  clearPatrolFrameTimer();
  const plan = petCruise.plan;
  const last = plan && plan.frames.length ? plan.frames[plan.frames.length - 1] : null;
  if (last) applyPetBounds(last);
  petCruise.plan = null;
  petCruise.index = 0;
  petCruise.direction = '';
  petCruise.side = '';
  // 每段巡航结束持久化最新位置，重启后接着在同一个角落待命。
  persistPetPosition();
  const machine = petCruise.machine;
  if (!machine) {
    enterPatrolRest(petPatrol.randomBetween(Math.random, petPatrol.PATROL.restMinMs, petPatrol.PATROL.restMaxMs));
    return;
  }
  const result = machine.finishWalk(Date.now());
  if (result.type === 'peek') {
    petCruise.phase = petPatrol.PHASES.PEEKING;
    petCruise.side = result.side;
    broadcastPetPatrolState({ holdMs: result.holdMs });
    clearPatrolTimer();
    petCruise.timer = setTimeout(() => {
      petCruise.timer = null;
      if (!petWindowAlive() || IS_SNAPSHOT || IS_PET_PREVIEW) return;
      const rest = machine.finishPeek(Date.now());
      petCruise.side = '';
      const reason = petPatrolYieldReason();
      if (reason) {
        pausePetPatrol(reason);
        return;
      }
      enterPatrolRest(rest.delayMs);
    }, result.holdMs);
    return;
  }
  enterPatrolRest(result.delayMs);
}

/** 巡航之间的休息：只挂一个 setTimeout，休息期零高频定时器。 */
function enterPatrolRest(delayMs) {
  clearPatrolFrameTimer();
  clearPatrolTimer();
  petCruise.plan = null;
  petCruise.index = 0;
  petCruise.phase = petPatrol.PHASES.RESTING;
  petCruise.reason = '';
  petCruise.direction = '';
  petCruise.side = '';
  broadcastPetPatrolState();
  petCruise.timer = setTimeout(runPetPatrolStep, Math.max(1000, Math.round(Number(delayMs) || 30000)));
}

/** 退出 / 桌宠窗口销毁：清空所有巡航定时器。 */
function stopPetPatrol() {
  clearPatrolTimer();
  clearPatrolFrameTimer();
  petCruise.plan = null;
  petCruise.index = 0;
  petCruise.phase = petPatrol.PHASES.IDLE;
  petCruise.reason = '';
  petCruise.direction = '';
  petCruise.side = '';
  petCruise.heldByRenderer.clear();
  lastPetCursorNear = false;
  if (petCruise.machine) petCruise.machine.pause('off');
}

// ---------------------------------------------------------------- 生活化活动

function normalizePetActivity(value) {
  const key = String(value || '').trim().toLowerCase();
  return PET_ACTIVITY_ALIASES[key] || 'auto';
}

function currentPetActivityPayload() {
  return {
    activity: petActivity.activity,
    durationMs: petActivity.durationMs,
    since: petActivity.since,
    label: (PET_ACTIVITIES[petActivity.activity] || PET_ACTIVITIES.auto).label,
  };
}

function broadcastPetActivityState() {
  return sendToPet('pet:activity', currentPetActivityPayload());
}

/**
 * 切换生活化活动：wooden_fish / typing_work / sweeping_tidy / charging_sip / auto。
 * durationMs > 0 时自动回到 auto（例如整理曲库的 4200ms 扫地）。
 */
function setPetActivity(value, durationMs, options = {}) {
  const name = normalizePetActivity(value);
  const meta = PET_ACTIVITIES[name] || PET_ACTIVITIES.auto;
  const rawDuration = Number(durationMs);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0
    ? Math.min(60000, Math.round(rawDuration))
    : meta.durationMs;
  petActivity = { activity: name, since: Date.now(), durationMs: duration };
  if (petActivityTimer) {
    clearTimeout(petActivityTimer);
    petActivityTimer = null;
  }
  broadcastPetActivityState();
  if (duration > 0 && name !== 'auto') {
    petActivityTimer = setTimeout(() => {
      petActivityTimer = null;
      if (options.resetToAuto === false) return;
      setPetActivity('auto', 0, { resetToAuto: false });
    }, duration);
  }
  refreshTrayMenu();
  return currentPetActivityPayload();
}

function petActivityMenuItems() {
  return Object.keys(PET_ACTIVITIES).map((id) => ({
    label: PET_ACTIVITIES[id].label,
    type: 'radio',
    checked: petActivity.activity === id,
    click: () => setPetActivity(id, PET_ACTIVITIES[id].durationMs),
  }));
}

// ---------------------------------------------------------------- 安全曲库整理

/**
 * 整理失效曲目与孤立封面缓存：只动 state.json 元数据与本程序生成的 covers，
 * 绝不删除任何用户音乐文件。整理期间广播 4200ms 扫地演出。
 */
async function runLibraryTidy() {
  if (!store) return { ok: false, error: 'store-unavailable', message: '曲库还没准备好，请稍后再试。' };
  let dir = '';
  try {
    dir = coverDir();
  } catch {
    dir = '';
  }
  // 先广播扫地：用户点了按钮就能看到桌宠动起来，不必等扫描结束。
  setPetActivity('sweeping_tidy', 4200, { resetToAuto: false });
  const startedAt = Date.now();
  let result;
  try {
    result = libraryTidy.tidyLibrary({ data: store.data, coverDir: dir });
  } catch (err) {
    result = {
      ok: false,
      error: (err && err.message) || 'tidy-failed',
      message: '整理失败了，曲库与缓存都保持原样。',
    };
  }
  if (result && result.ok && result.changed) {
    const patch = { library: result.library };
    if (Array.isArray(store.get('queue'))) patch.queue = result.queue;
    if (result.removedIds.includes(store.get('lastTrackId'))) patch.lastTrackId = null;
    const current = store.get('current');
    if (current && (result.removedIds.includes(current.id) || result.removedPaths.includes(current.path))) {
      patch.current = null;
    }
    if (!store.merge(patch)) {
      result.ok = false;
      result.error = 'save-failed';
      result.message = '整理结果暂未写入磁盘，退出时会重试。';
    }
  }
  result.elapsedMs = Date.now() - startedAt;
  result.at = Date.now();
  sendToMain('library:tidied', result);
  return result;
}

/** 包 B 扩展的伙伴动作（白名单内）统一在这里执行，返回是否已处理。 */
function runPackBCompanionAction(action) {
  const name = typeof action === 'string' ? action.trim().toLowerCase() : '';
  if (!name) return false;
  if (name === PACK_B_LIBRARY_TIDY_ACTION) {
    runLibraryTidy().catch((err) => {
      console.warn('[library-tidy] failed:', err && err.message ? err.message : err);
    });
    return true;
  }
  if (PACK_B_COMPANION_ACTIONS[name]) {
    setPetActivity(PACK_B_COMPANION_ACTIONS[name], PET_ACTIVITIES[PACK_B_COMPANION_ACTIONS[name]].durationMs);
    return true;
  }
  return false;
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
  const mainVisible = mainVisibleNow();
  const petVisible = petWindowAlive() && petWindow.isVisible();
  const summary = currentTrackSummary();
  const template = [
    {
      label: mainVisible ? '隐藏主播放器' : '打开主播放器',
      click: toggleMainWindow,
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
    // 包 B：桌面漫步、小日子活动与曲库整理都进托盘，随时可达。
    {
      label: '桌面漫步（屏幕穿梭）',
      type: 'checkbox',
      checked: settings.patrolEnabled !== false,
      click: (item) => updateSettings({ patrolEnabled: !!item.checked }),
    },
    {
      label: '小日子活动',
      submenu: petActivityMenuItems(),
    },
    {
      label: '机器人轻拟声音效',
      type: 'checkbox',
      checked: settings.sfxEnabled !== false,
      click: (item) => updateSettings({ sfxEnabled: !!item.checked }),
    },
    {
      label: '整理失效曲目与缓存',
      click: () => {
        runLibraryTidy().catch((err) => {
          console.warn('[library-tidy] failed:', err && err.message ? err.message : err);
        });
      },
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

  const signature =
    JSON.stringify(trayMenuItems) +
    '|activity:' +
    petActivity.activity +
    '|sfx:' +
    (settings.sfxEnabled === false ? '0' : '1');
  if (signature === lastTraySignature) return;
  try {
    tray.setContextMenu(Menu.buildFromTemplate(template));
    const focusTip =
      focusTimer && focusTimer.isRunning()
        ? ` · 专注剩余 ${formatFocusRemaining(focusTimer.getSnapshot().remainingMs)}`
        : '';
    tray.setToolTip(
      (lastPlayerState && lastPlayerState.hasTrack ? `Lumi Music · ${summary}` : 'Lumi Music') + focusTip
    );
    lastTraySignature = signature;
  } catch (err) {
    // 托盘在部分远程/无 shell 会话中不可用；记录后继续，不影响快捷键与播放。
    console.warn('[tray] menu update failed:', err && err.message ? err.message : err);
  }
}

// ---------------------------------------------------------------- ipc

function savePlayerState(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
  const data = { ...patch };
  // 密钥配置由独立 IPC 和系统加密接口管理，播放器的旧快照不能覆盖它。
  delete data.companion;
  delete data.__proto__;
  if (data.settings && changeSettings(data.settings)) data.settings = settings;
  else delete data.settings;
  if (typeof data.muted === 'boolean') {
    if (!data.muted) focusMuteApplied = false;
    if (lastPlayerState.muted !== data.muted && !quiting) {
      lastPlayerState.muted = data.muted;
      sendToPet('player:state', lastPlayerState);
      refreshTrayMenu();
    }
    // 专注自动静音是临时状态，重启时保留用户本来的静音选择。
    if (focusMuteApplied) data.muted = false;
  }
  const saved = store.merge(data);
  if (data.settings && !quiting) {
    applySystemSettings();
    broadcastSystemStatus();
  }
  return saved;
}

function localPathKey(file) {
  const normalized = path.normalize(file);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function uniqueAudioFiles(files) {
  const seen = new Set();
  return files.filter((file) => {
    if (typeof file !== 'string' || !AUDIO_EXT.has(path.extname(file).toLowerCase())) return false;
    const key = localPathKey(file);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function setupIpc() {
  doubleClickDelay = readWindowsDoubleClickDelay();
  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    userData: userDir(),
    isDev: IS_DEV,
    doubleClickDelay,
  }));

  // 同步退出和普通保存使用不同 IPC 通道。仅接收该窗口本次加载后的较新快照。
  const snapshots = new WeakMap();
  ipcMain.handle('state:load', (event, options) => {
    const data = { ...store.data };
    delete data.companion;
    if (!options?.versioned) return data;
    const session = (snapshots.get(event.sender)?.session || 0) + 1;
    snapshots.set(event.sender, { session, sequence: 0 });
    return { data, snapshotSession: session };
  });
  function saveSnapshot(event, patch, version) {
    if (version) {
      const current = snapshots.get(event.sender);
      if (!current || current.session !== version.session || version.sequence <= current.sequence) return true;
      current.sequence = version.sequence;
    }
    return savePlayerState(patch);
  }
  ipcMain.handle('state:save', saveSnapshot);
  ipcMain.on('state:save-sync', (event, patch, version) => {
    event.returnValue = saveSnapshot(event, patch, version);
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
    return uniqueAudioFiles(out);
  });

  ipcMain.handle('library:read-meta', async (_e, files) => {
    const arr = uniqueAudioFiles(Array.isArray(files) ? files : []);
    const known = new Map();
    const library = store.get('library');
    if (Array.isArray(library)) {
      for (const track of library) {
        if (track?.id && typeof track.path === 'string') known.set(localPathKey(track.path), track.id);
      }
    }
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
          id: known.get(localPathKey(f)) || 'local-' + crypto.createHash('sha1').update(f).digest('hex').slice(0, 12),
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

  // 自动歌词：本地 .lrc 未命中时由渲染层按「联网 → 大模型」顺序调用。
  ipcMain.handle('lyrics:fetch', (_e, payload) => fetchLyricsForTrack(payload));
  ipcMain.handle('lyrics:ai-generate', (_e, payload) => generateLyricsWithAi(payload));

  ipcMain.handle('win:minimize', () => enterMini());
  ipcMain.handle('win:close', () => mainWindow && mainWindow.close());
  ipcMain.handle('win:enter-mini', () => enterMini());
  ipcMain.handle('win:exit-mini', () => exitMini());
  ipcMain.handle('win:toggle-max', () => {
    if (!mainWindow || mainWindow.isDestroyed() || isMini) return;
    stopWindowMorph();
    stopWindowResize();
    stopWindowDrag();

    // 1) 系统原生最大化（例如 Win+↑）：点击绿灯必须还原，不能自相矛盾。
    //    交给系统 unmaximize 回到它记住的位置，期间跳过 windowBounds 落盘。
    if (mainWindow.isMaximized()) {
      maxedBounds = null;
      suppressBoundsPersist = true;
      mainWindow.unmaximize();
      setTimeout(() => {
        suppressBoundsPersist = false;
      }, 250);
      return;
    }

    // 2) 已是本函数的「铺满态」：还原到铺满前记忆的 bounds，并 clamp 防越界。
    if (maxedBounds) {
      const target = clampBoundsToWorkArea(maxedBounds);
      maxedBounds = null;
      suppressBoundsPersist = true;
      mainWindow.setBounds(target);
      store.setDeferred('windowBounds', target);
      setTimeout(() => {
        suppressBoundsPersist = false;
      }, 250);
      return;
    }

    // 3) 确定性地铺满当前显示器工作区：按窗口所在显示器取 workArea，
    //    不覆盖任务栏，多屏 / 混合 DPI 下也不会跑到别的屏幕。
    //    原始 bounds 只存内存，windowBounds 继续保留铺满前的尺寸。
    const cur = mainWindow.getBounds();
    maxedBounds = cur;
    const area = screen.getDisplayMatching(cur).workArea;
    suppressBoundsPersist = true;
    mainWindow.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
    setTimeout(() => {
      suppressBoundsPersist = false;
    }, 250);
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
    // 切紧凑 / 还原宽屏时离开「绿灯铺满态」；从铺满态进紧凑时，
    // lastWideBounds 要记铺满前的尺寸，否则退出紧凑会还原成一屏大小。
    const filledFromBounds = maxedBounds;
    maxedBounds = null;
    suppressBoundsPersist = false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    const cur = mainWindow.getBounds();
    const wantCompact = windowMorph ? !windowMorph.toCompact : cur.width >= 720;
    if (wantCompact) {
      if (!windowMorph && cur.width >= 720) lastWideBounds = filledFromBounds || cur;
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
    if (!state || typeof state !== 'object' || Array.isArray(state)) return;
    const previousPlaying = !!(lastPlayerState && lastPlayerState.playing);
    lastPlayerState = state;
    if (state.muted === false) focusMuteApplied = false;
    if (focusRestoreInfo.pendingMute) {
      focusRestoreInfo.pendingMute = false;
      applyFocusMute();
    }
    if (!lastPlayerState.playing) lastBeat = null;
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
    sendToPet('player:state', state);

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
    if (!lastPlayerState.playing) return;
    lastBeat = beat;
    sendToPet('player:beat', beat);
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
  ipcMain.handle('companion:abort', () => abortCompanion());
  ipcMain.handle('companion:clear-history', () => clearCompanionHistory());
  ipcMain.handle('companion:test', (_e, patch) => testCompanionConnection(patch));
  ipcMain.handle('companion:get-config', () => companionPublicConfig());
  ipcMain.handle('companion:update-config', (_e, patch) => updateCompanionConfig(patch));
  ipcMain.handle('companion:open-input', () => openCompanionInput());
  // 复制完整回答：走主进程 clipboard，渲染层不需要额外权限。
  ipcMain.handle('companion:copy', (_e, text) => {
    try {
      clipboard.writeText(String(text || '').slice(0, 20000));
      return { ok: true };
    } catch {
      return { ok: false, reason: 'clipboard' };
    }
  });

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
      // 包 B：桌宠右键就能切「桌面漫步」与小日子活动。
      {
        label: '桌面漫步（屏幕穿梭）',
        type: 'checkbox',
        checked: settings.patrolEnabled !== false,
        click: (item) => updateSettings({ patrolEnabled: !!item.checked }),
      },
      { label: '小日子活动', submenu: petActivityMenuItems() },
      {
        label: settings.sfxEnabled !== false ? '关闭机器人轻拟声音效' : '开启机器人轻拟声音效',
        click: () => updateSettings({ sfxEnabled: !settings.sfxEnabled }),
      },
      {
        label: '整理失效曲目与缓存',
        click: () => {
          runLibraryTidy().catch((err) => {
            console.warn('[library-tidy] failed:', err && err.message ? err.message : err);
          });
        },
      },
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
    // 包 B：用户开始拖拽，巡航立刻让路（渲染层还会再发一次 pet:patrol-pause）。
    pausePetPatrol(petPatrol.YIELD_REASONS.POINTER);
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
    // 松手后若惯性滑行，位置由 move 事件同步；这里稍后重算一次礼让状态。
    setTimeout(() => {
      if (petCruise.machine) petCruise.machine.place(currentPetBounds() || { x: b.x, y: b.y });
      syncPetPatrol();
    }, 260);
  });

  // ---- 包 B：桌面漫步礼让（渲染层悬停 / 拖拽 / 长按 / 睡眠时发上来）----
  ipcMain.on('pet:patrol-pause', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : {};
    const allowed = new Set(['hover', 'drag', 'press', 'long-press', 'sleeping', 'pointer']);
    const reason = allowed.has(String(data.reason)) ? String(data.reason) : 'pointer';
    if (data.active === false) petCruise.heldByRenderer.delete(reason);
    else petCruise.heldByRenderer.add(reason);
    syncPetPatrol();
  });

  ipcMain.handle('pet:get-activity', () => currentPetActivityPayload());
  ipcMain.handle('pet:set-activity', (_e, payload) => {
    const data = payload && typeof payload === 'object' ? payload : { activity: payload };
    return setPetActivity(data.activity, data.durationMs);
  });

  // ---- 包 B：安全的曲库整理（只清元数据与自身缓存，绝不删音乐文件）----
  ipcMain.handle('library:tidy', () => runLibraryTidy());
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

  // snapSizes 默认 null：完全沿用旧行为（PLAYER_SIZE + player-<name>.png）。
  // 传数组时逐项改窗口尺寸并重绘，输出 player-<name>@<w>x<h>.png，
  // 用离屏渲染验证宽屏铺满 / 窄屏贴底等布局，全程不 show 主窗口。
  const rawSizes = store.get('snapSizes', null);
  const snapSizes = Array.isArray(rawSizes)
    ? rawSizes
        .map((s) => ({ w: Math.round(Number(s && s.w)), h: Math.round(Number(s && s.h)) }))
        .filter((s) => Number.isFinite(s.w) && Number.isFinite(s.h) && s.w > 0 && s.h > 0)
    : [];

  const applySize = (w, h) => {
    const cur = mainWindow.getBounds();
    mainWindow.setBounds({ x: cur.x, y: cur.y, width: w, height: h });
  };

  if (snapSizes.length) applySize(snapSizes[0].w, snapSizes[0].h);
  else mainWindow.setSize(PLAYER_SIZE.width, PLAYER_SIZE.height);
  await wait(1800);

  // 快照入口在 window 创建后立刻触发，首张图必须等渲染进程真正挂上 __snapshot
  // 且 app.js 的 boot（异步 loadState + 首次渲染）跑完，否则会抓到空状态。
  for (let i = 0; i < 60; i++) {
    const ready = await mainWindow.webContents
      .executeJavaScript('window.__appReady === true && typeof window.__snapshot === "function"')
      .catch(() => false);
    if (ready) break;
    await wait(150);
  }
  await wait(300);

  // 自动歌词离屏验证：state.json 里给一段固定 LRC，渲染层会 stub 联网桥接并按
  // 真实「联网歌词」链路渲染；这样快照不触碰外网，也不弹出任何窗口。
  const snapLyrics = store.get('snapLyrics', null);
  const hasSnapLyrics = !!(snapLyrics && typeof snapLyrics === 'object'
    && typeof snapLyrics.lrc === 'string' && snapLyrics.lrc.trim());
  if (hasSnapLyrics) {
    const payload = {
      lrc: snapLyrics.lrc,
      title: snapLyrics.title || '晴天',
      artist: snapLyrics.artist || '周杰伦',
      duration: Number(snapLyrics.duration) || 269,
    };
    await mainWindow.webContents
      .executeJavaScript(`window.__snapshotLyrics && window.__snapshotLyrics(${JSON.stringify(payload)})`)
      .catch(() => false);
  }

  const shots = store.get('snapShots', ['home', 'nowplaying', 'search', 'library']);

  const capturePlayer = async (name, suffix) => {
    await mainWindow.webContents.executeJavaScript(`window.__snapshot && window.__snapshot(${JSON.stringify(name)})`);
    // 隐藏窗口在尺寸没变化时不会重新合成，会抓到 __snapshot 之前的旧帧；
    // 用 1px 高度抖动强制一次 resize 重绘，再恢复目标尺寸后抓图。
    const bounds = mainWindow.getBounds();
    mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: Math.max(RESIZE_MIN.height, bounds.height - 1) });
    await wait(120);
    mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
    await wait(900);
    const img = await mainWindow.webContents.capturePage();
    fs.writeFileSync(path.join(outDir, `player-${name}${suffix}.png`), img.toPNG());
    console.log('[snapshot] player-' + name + suffix);
  };

  if (!snapSizes.length) {
    for (const name of shots) await capturePlayer(name, '');
  } else {
    for (const size of snapSizes) {
      applySize(size.w, size.h);
      // 改尺寸后强制一次同步重排，让媒体查询与舞台网格立刻按新视口生效。
      await mainWindow.webContents.executeJavaScript(
        'window.dispatchEvent(new Event("resize")); void document.documentElement.offsetHeight;'
      );
      await wait(600);
      for (const name of shots) await capturePlayer(name, `@${size.w}x${size.h}`);
    }
  }

  // 歌词验证结论直接落到控制台：同步状态、行数、来源角标、不同时间下的高亮行与位移。
  if (hasSnapLyrics) {
    const probe = await mainWindow.webContents
      .executeJavaScript('window.__lyricsProbe ? window.__lyricsProbe() : null')
      .catch((err) => ({ error: err && err.message ? err.message : String(err) }));
    console.log('[snapshot] lyrics-probe ' + JSON.stringify(probe));
  }

  ensurePet();
  petWindow.setSize(PET_SIZE.width, PET_SIZE.height);
  await wait(1200);
  const petStates = store.get('petShots', ['sleep', 'wake', 'dance']);
  // 没有桌宠快照任务时绝不把透明窗口弹到桌面上：快照是后台校验，
  // 不能抢占用户正在使用的桌面焦点。
  if (petStates.length) petWindow.showInactive();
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
  app.on('second-instance', exitMini);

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
      fetchImpl: typeof fetch === 'function' || (net && typeof net.fetch === 'function') ? networkFetch : null,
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
        pendingMute: focusTimer.getPhase() === focus.PHASES.FOCUSING,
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
    screen.on('display-removed', fitWindowsToDisplays);
    screen.on('display-metrics-changed', fitWindowsToDisplays);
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

    app.on('activate', exitMini);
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
    abortCompanion();
    connectionTest?.abort();
    screen.removeListener('display-removed', fitWindowsToDisplays);
    screen.removeListener('display-metrics-changed', fitWindowsToDisplays);
    stopWindowMorph();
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
    stopPetPatrol();
    if (petActivityTimer) {
      clearTimeout(petActivityTimer);
      petActivityTimer = null;
    }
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
