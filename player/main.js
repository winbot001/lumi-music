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
  desktopCapturer,
} = require('electron');
const path = require('node:path');
const os = require('node:os');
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
const { AgentMemory, parseMemoryCommand, formatMemoryResult, containsSecret } = require('./lib/agent-memory');
const { AgentTasks, parseTaskCommand, formatTaskResult, runReminderTick } = require('./lib/agent-tasks');
const { createVoiceSession } = require('./lib/agent-voice');
const { createVoiceConfig } = require('./lib/agent-voice-config');
const { invokeLocalVoice } = require('./lib/agent-local-voice');
const { readDeepSeekStartupFd } = require('./lib/agent-bootstrap');
const focus = require('./lib/focus');
const presenceGuard = require('./lib/presence-guard');
const overlay = require('./lib/overlay');
const companion = require('./lib/pet-companion');
const agentTools = require('./lib/agent-tools');
const agentPlan = require('./lib/agent-plan');
const agentWorkspaceTools = require('./lib/agent-workspace');
const agentFileUndoTools = require('./lib/agent-file-undo');
const agentSecureReplace = require('./lib/agent-secure-replace');
const agentReadTools = require('./lib/agent-read-session');
const agentDataAnalysis = require('./lib/agent-data-analysis');
const agentWorkflowTools = require('./lib/agent-workflow');
const agentCapabilities = require('./lib/agent-capabilities');
const agentHabitTools = require('./lib/agent-habits');
const agentRoutineTools = require('./lib/agent-routines');
const agentWebWatchTools = require('./lib/agent-web-watch');
const agentFileWatchTools = require('./lib/agent-file-watch');
const agentWatchAlerts = require('./lib/agent-watch-alerts');
const {AgentControl}=require('./lib/agent-control');
const agentMetricTools=require('./lib/agent-metric-watch');
const agentDailyCapTools=require('./lib/agent-daily-cap');
const agentPresetTools=require('./lib/agent-presets');
const {createMemoryTransfer}=require('./lib/agent-memory-transfer');
const agentMemoryPlannerTools = require('./lib/agent-memory-planner');
const agentOverviewTools = require('./lib/agent-overview');
const agentJournalTools = require('./lib/agent-plan-journal');
const agentEyeTools = require('./lib/agent-eyes');
const agentWindowTools = require('./lib/agent-window-tools');
const agentVision = require('./lib/agent-vision');
const agentWebRead = require('./lib/agent-web-read');
const { createPlayerBridge } = require('./lib/agent-player-bridge');
const { parsePlayerQuery, parsePlayerNoChange, formatPlayerQuery } = require('./lib/agent-player-query');
const materialTheme = require('./renderer/material-theme');
const { applyWindowMaterial } = require('./lib/window-material');
const { resolveProfile,assertIsolatedProfile } = require('./lib/profile-path');
const { NativeIsland, probeIsland } = require('./lib/native-island');
const {runtimeDiagnostic}=require('./lib/agent-runtime-diagnostic');
// Phase 8：免 Key 公开搜索 / Bocha / Tavily，纯 Node 模块，主进程是唯一出网方。
const webSearch = require('./lib/web-search');
// 包 B：屏幕巡航 / 贴边偷看与安全曲库整理的纯逻辑内核（都不 require electron，可单测）。
const petPatrol = require('./lib/pet-patrol');
const libraryTidy = require('./lib/library-tidy');
// 自动歌词：LRCLIB / lyrics.ovh / 纯文本合成时间轴 / userData 磁盘缓存（纯 Node，可单测）。
const lyricsSource = require('./lib/lyrics-source');

const ROOT = __dirname;
const {normalizeVoiceName,voicePreviewPolicy}=require('./lib/voice-output-preference');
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
const IS_ISLAND_PROBE = process.argv.includes('--island-probe');
// A one-time desktop upgrade can open the player without taking focus.
const SHOW_INACTIVE = process.argv.includes('--lumi-show-inactive');
function showAtStartup(win) {
  if (SHOW_INACTIVE) win.showInactive();
  else win.show();
}
const islandExecutable = process.platform === 'win32' && process.execPath
  ? path.join(path.dirname(process.execPath), 'lumi-island.exe') : '';
const linkedMusic=require('./lib/agent-linked-music-library').createLinkedMusicLibrary({fetchImpl:(url,init)=>fetch(url,init),allowLoopbackTest:IS_SNAPSHOT});
const IS_DEV = !app.isPackaged;
const IS_DIAGNOSTIC=process.argv.includes('--lumi-diagnose');
if(IS_DIAGNOSTIC){
  let isolated=false;
  try{
    const appData=app.getPath('appData'),candidate=resolveProfile(appData,process.env.LUMI_USER_DATA_DIR,process.platform,path,process.versions?.electron);
    assertIsolatedProfile(appData,candidate,process.platform,path,process.versions?.electron);isolated=true;
  }catch{}
  console.log(JSON.stringify(runtimeDiagnostic({electron:process.versions?.electron,node:process.versions?.node,platform:process.platform,arch:process.arch,packaged:app.isPackaged,profileIsolated:isolated})));
  process.exit(isolated?0:2);
}

// Use a dedicated 3.0 profile. Never fall back to older Electron stores.
if (typeof app.setPath === 'function') {
  const appData=app.getPath('appData');
  const override = process.env.LUMI_USER_DATA_DIR || (IS_ISLAND_PROBE
    ? fs.mkdtempSync(path.join(app.getPath('temp'), 'lumi-island-probe-')) : '');
  const profile = resolveProfile(appData, override,process.platform,path,process.versions?.electron);
  assertIsolatedProfile(appData,profile,process.platform,path,process.versions?.electron);
  fs.mkdirSync(profile, { recursive: true });
  assertIsolatedProfile(appData,profile,process.platform,path,process.versions?.electron);
  app.setPath('userData', profile);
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
let island = null;
let islandSuspended = false;
let petDrag = null;
let petDragTimer=null;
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
  charging_sip: Object.freeze({ label: '捧杯休息', durationMs: 0 }),
  dance: Object.freeze({ label: '跳舞', durationMs: 10500 }),
  kungfu: Object.freeze({ label: '练功', durationMs: 10500 }),
  sword_dance: Object.freeze({ label: '舞剑', durationMs: 10500 }),
  sword_flight: Object.freeze({ label: '御剑飞行', durationMs: 10500 }),
  auto: Object.freeze({ label: '恢复自动待机', durationMs: 0 }),
});
const PET_ACTIVITY_ALIASES = Object.freeze({
  'wooden-fish': 'wooden_fish',
  wooden_fish: 'wooden_fish',
  'charging-sip': 'charging_sip',
  charging_sip: 'charging_sip',
  dance: 'dance',
  kungfu: 'kungfu',
  sword_dance: 'sword_dance',
  'sword-dance': 'sword_dance',
  sword_flight: 'sword_flight',
  'sword-flight': 'sword_flight',
  stop: 'auto',
  auto: 'auto',
});
// 伙伴动作白名单的包 B 扩展：与 lib/pet-companion 的既有白名单并存，主进程仍是最终闸门。
const PACK_B_COMPANION_ACTIONS = Object.freeze({
  'activity-wooden-fish': 'wooden_fish',
  'activity-charging-sip': 'charging_sip',
  'activity-dance': 'dance',
  'activity-kungfu': 'kungfu',
  'activity-sword-dance': 'sword_dance',
  'activity-sword-flight': 'sword_flight',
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
let agentMemory = null,agentMemoryTransfer=null,memoryTransferEpoch=0,agentMemoryEditor=null,activeMemoryBasis=null;
let agentTasks = null;
let agentAutomationPaused=false,agentPausePersisted=true,agentControl=null;
let agentHabits=null,agentRoutines=null,agentPlanJournal=null,agentFileUndo=null,agentWebWatch=null,agentFileWatch=null,agentMetricWatch=null,agentDailyCap=null,agentPresets=null,dailyCapController=null,dailyCapActiveId=null,webWatchController=null,webWatchActiveId=null,qaWebWatchCalls=0,fullAgentTimer=null,routineRunning=false,agentRendererReady=false,initialShowTimer=null;
let agentTaskTimer = null;
let memoryOpen = null;

// ---------------------------------------------------------------- focus state
let focusTimer = null;
let focusStore = null;
let focusTicker = null;
let focusTicksSincePersist = 0;
// Records that this focus session dispatched its one temporary-mute request.
// The renderer owns actual mute state and can relinquish it on a manual override.
let focusMuteDispatched = false;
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
let companionHistory = [],chatSessionBook=null,chatSessionMutation=false,qaChatConsent=false,activePlanOwner=null;
const chatTaskShelf=require('./lib/agent-chat-task-shelf').createChatTaskShelf();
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
      if(url.hostname==='linked')return await linkedMusic.serve(request);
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
  const result = { cancelled: true, compact: windowMorph.toCompact, bounds: mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : windowMorph.to };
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
    cancelPetDrag();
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

  installVoicePermissionHandlers(mainWindow.webContents);
  mainWindow.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  mainWindow.webContents.on('did-finish-load', () => {
    // A live main window can appear to have crashed if the shell accidentally
    // leaves it hidden. Only recover a first-load window, never intentional mini mode.
    if(!IS_SNAPSHOT&&!IS_PET_PREVIEW&&!mainWindow.isVisible()){
      if(initialShowTimer!==null)clearTimeout(initialShowTimer);
      const windowAtLoad=mainWindow;
      initialShowTimer=setTimeout(()=>{
        initialShowTimer=null;
        if(!quiting&&!isMini&&mainWindow===windowAtLoad&&!windowAtLoad.isDestroyed()&&!windowAtLoad.isVisible()&&!windowAtLoad.isMinimized())showAtStartup(windowAtLoad);
      },800);initialShowTimer.unref?.();
    }
    agentRendererReady=true;void runFullAgentScheduler();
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
      if (!isMini) showAtStartup(mainWindow);
      if (pinned) setTimeout(raisePet, 60);
      refreshTrayMenu();
    }
  });
  mainWindow.on('show', () => refreshTrayMenu());
  mainWindow.on('hide', () => { cancelMemoryTransfer();cancelMemoryEdit();invalidateVoiceCapture(); revokeEyeTools(); sendToMain('agent-eyes:clear',{}); refreshTrayMenu(); });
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
    agentRendererReady=false;stopFullAgentTimer();revokeEyeTools();agentMemoryEditor?.clear();
    if(initialShowTimer!==null){clearTimeout(initialShowTimer);initialShowTimer=null;}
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
    cancelPetDrag();
    pausePetPatrol(petPatrol.YIELD_REASONS.HIDDEN);
    refreshTrayMenu();
  });

  petWindow.on('move', () => {
    if (petWindow && !IS_SNAPSHOT && !petDrag) {
      const b = petWindow.getBounds();
      // 定时拖动期间不触发每帧读回或落盘；松手时记录最终位置。
      store.setDeferred('petPos', { x: b.x, y: b.y });
      // 非巡航帧期间（用户拖动 / 惯性滑行）同步状态机位置，下一段巡航从这里出发。
      if (petCruise.machine && !petCruise.plan) petCruise.machine.place({ x: b.x, y: b.y });
    }
  });

  petWindow.on('closed', () => {
    sendToMain('companion:voice-state',{state:'idle'});
    stopPetGlide();
    stopPetPatrol();
    petWindow = null;
    stopCursorTracking();
    cancelPetDrag();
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
  if(!IS_SNAPSHOT&&!IS_PET_PREVIEW&&store&&!store.get('miniHintSeen',false)){store.set('miniHintSeen',true);petSay('已进入桌宠模式。双击桌宠可恢复播放器。','idle');}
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

function applyPetDragFrame(cursor=screen.getCursorScreenPoint(),at=Date.now()){
  if(!petDrag||!petWindowAlive())return false;
  const frame=petDrag.tracker.step(cursor,at);
  if(frame.changed)petWindow.setBounds(frame.bounds,false);
  lastCursor=cursor;return frame.changed;
}
function cancelPetDrag(){if(petDragTimer!==null)clearInterval(petDragTimer);petDragTimer=null;petDrag=null;}
function startPetDragFrames(){
  if(petDragTimer!==null)clearInterval(petDragTimer);
  petDragTimer=setInterval(()=>{if(!petDrag||!petWindowAlive()||!petWindow.isVisible()){cancelPetDrag();return;}applyPetDragFrame();},16);
}
function startCursorTracking() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed()) return;
    if(petDrag)return; // drag owns its own 16ms timer; avoid double native queries.
    const p = screen.getCursorScreenPoint();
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
  cancelPetDrag();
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
      voiceOutputName: normalizeVoiceName(store?.get('voiceOutputName',''))||'',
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

function islandStatus() {
  if (islandSuspended) return { state: 'paused', visible: true };
  return island?.status() || { state: 'unavailable', visible: false };
}

function publishIslandStatus() {
  if(island?.state==='active' && studio) island.voice(studio.mode==='island'?studio.snapshot():{phase:'idle',text:'',error:'',level:0,voiceName:studio.io.name()||'自动中文'});
  else if(studio?.mode==='island'&&!quiting)studio.cancel();
  sendToMain('island:changed', islandStatus());
  refreshTrayMenu();
}

function islandBlocked() {
  const { LOCKED, SUSPENDED, FULLSCREEN } = presenceGuard.REASONS;
  return presence.has(LOCKED) || presence.has(SUSPENDED) || presence.has(FULLSCREEN);
}

function updateIslandPresence() {
  if (!island || quiting) return;
  if (islandBlocked()) {
    if (island.status().visible) {
      islandSuspended = true;
      void island.stop();
    }
  } else if (islandSuspended) {
    islandSuspended = false;
    island.start();
  }
}

function setIslandVisible(visible) {
  if (!island || island.state === 'unavailable' || quiting || typeof visible !== 'boolean') return islandStatus();
  store.set('islandVisible', visible);
  islandSuspended = visible && islandBlocked();
  if (visible && !islandSuspended) island.start();
  else if (island.child) void island.stop();
  else publishIslandStatus();
  return islandStatus();
}

function onIslandCommand({ action, text }) {
  if (quiting || islandBlocked()) return;
  if(action.startsWith('voice-'))return studio?.action(action.slice(6),'island');
  switch (action) {
    case 'toggle': case 'prev': case 'next': case 'like':
      return runPlayerCommand(action);
    // Explicit, user-confirmed speech commands are idempotent. Re-check
    // current state here because it can change during transcription/review.
    case 'pause':
      if (lastPlayerState.playing === true) return runPlayerCommand('pause');
      return;
    case 'resume':
      if (lastPlayerState.hasTrack === true && lastPlayerState.playing === false) return runPlayerCommand('play');
      return;
    case 'focus-start':
      if ([focus.PHASES.IDLE, focus.PHASES.COMPLETED].includes(focusTimer?.getPhase())) return startFocus({});
      return;
    case 'focus-pause':
      if (focusTimer?.getPhase() === focus.PHASES.FOCUSING) return pauseFocus();
      return;
    case 'focus-resume':
      if (focusTimer?.getPhase() === focus.PHASES.PAUSED) return resumeFocus();
      return;
    case 'open': return exitMini();
    case 'lyrics': return setDesktopLyricsEnabled(!settings.desktopLyrics);
    case 'focus':
      switch (focusTimer?.getPhase()) {
        case focus.PHASES.FOCUSING: return pauseFocus();
        case focus.PHASES.PAUSED: return resumeFocus();
        case focus.PHASES.BREAKING: return stopFocus();
        default: return startFocus({});
      }
    case 'hide': return setIslandVisible(false);
    case 'draft': {
      // The voice tool has already shown its review step. Only fill an
      // editable draft here. Sending requires a separate action in Lumi.
      exitMini();
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const target = mainWindow.webContents;
      const fill = () => {
        if (!quiting && mainWindow?.webContents === target) sendToMain('island:draft', text);
      };
      if (target.isLoadingMainFrame?.()) target.once('did-finish-load', fill);
      else fill();
    }
  }
}

function initializeIsland() {
  island = new NativeIsland({
    executable: islandExecutable,
    snapshot: () => ({
      player: lastPlayerState, lyrics: lastLyrics, sharedVoice: !!studio,
      focus: focusTimer?.getSnapshot(), profile: userDir(),
    }),
    onCommand: onIslandCommand,
    onStatus: publishIslandStatus,
  });
  if (store.get('islandVisible', true) === true && island.state !== 'unavailable') {
    if (islandBlocked()) islandSuspended = true;
    else island.start();
  }
  publishIslandStatus();
}

// Internal-only focus transition; never expand the pet/agent player whitelist.
function dispatchFocusMute(muted) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  try {
    mainWindow.webContents.send('hotkey', muted ? 'focus-mute-on' : 'focus-mute-off');
    return true;
  } catch {
    return false;
  }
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
    cancelPetDrag();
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
    eyeOcrAnalysis?.clear();
    if (!next.companionAiEnabled) abortCompanion();
  }
  if (settings.voiceInputEnabled && !next.voiceInputEnabled) invalidateVoiceCapture();
  if((settings.voiceEnabled&&!next.voiceEnabled)||(!settings.dnd&&next.dnd))sendToPet('pet:voice-stop',{});
  settings = next;
  return true;
}

function updateSettings(patch) {
  if (!changeSettings(patch)) return systemStatus();
  if (store) store.set('settings', settings);
  applySystemSettings();
  broadcastSystemStatus();
  runAgentScheduler();
  void runFullAgentScheduler();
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

// Local reminders, not arbitrary automation. Durable claims prevent duplicate
// notifications after crashes; due records remain visible even under DND.
function stopAgentTaskTimer() {
  if (agentTaskTimer !== null) clearTimeout(agentTaskTimer);
  agentTaskTimer = null;
}
function publishAgentTasks() {
  if (agentTasks) sendToMain('agent-tasks:changed', agentTasks.list());
}
function runAgentScheduler() {
  stopAgentTaskTimer();
  if (!agentTasks || quiting) return;
  const canAnnounce = !IS_SNAPSHOT && !settings.dnd && settings.notificationsEnabled;
  const delay = runReminderTick({
    tasks: agentTasks,
    canAnnounce,
    preflight: () => systemShell.evaluateNotification({
      kind:'system', settings, isMainFocused:!!(mainWindow&&!mainWindow.isDestroyed()&&mainWindow.isFocused()),
      lastAt:notificationPolicy.lastNotifiedAt('system'), cooldownMs:notificationPolicy.cooldownMs,
    }),
    present: claimed => presentNotification({ kind:'system', title:'Lumi 提醒', body:claimed.text }),
    publish: publishAgentTasks,
  });
  if (delay !== null) {
    agentTaskTimer = setTimeout(runAgentScheduler, delay);
    agentTaskTimer.unref?.();
  }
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
  island?.sync();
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
  if (!focusMuteDispatched) return;
  focusMuteDispatched = false;
  dispatchFocusMute(false);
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
  if (completed) {
    onFocusSessionComplete();
    const count=focusTimer.getSnapshot().completedCount;
    if(Number.isInteger(count)&&agentRoutines?.signalEvent('focus-complete','focus:'+count))void runFullAgentScheduler();
  }
  focusTicksSincePersist += 1;
  if (result.events.length || focusTicksSincePersist >= 15) persistFocus(true);
  syncFocusTicker();
  broadcastFocusState(event);
}

function applyFocusMute() {
  if (!focusTimer || focusTimer.getPhase() !== focus.PHASES.FOCUSING) return;
  const config = focusTimer.getConfig();
  if (!config.muteDuringFocus || focusMuteDispatched) return;
  // One ordered request per focus session. Renderer checks actual ownership.
  // Even if the user overrides it or a state receipt is delayed, a later
  // release is harmless and resume does not reassert mute.
  focusMuteDispatched = dispatchFocusMute(true);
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
  cancelPetDrag();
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
  studio?.close();
  // 首帧尚未到达时桌宠也预定显示，锁屏先于加载完成仍应在解锁后唤醒。
  const result = presence.suppress(reason, { visible: petWindowAlive() && !IS_SNAPSHOT });
  updateIslandPresence();
  if (result.shouldHide) hidePetForPresence(reason);
  refreshTrayMenu();
  broadcastSystemStatus();
  return result;
}

function releasePresenceSuppression(reason) {
  const result = presence.release(reason);
  updateIslandPresence();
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
  updateIslandPresence();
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
  island?.sync();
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
  const retired = companion.isRetiredPreset(raw.preset);
  const preset = companion.findPreset(raw.preset) ? companion.resolvePreset(raw.preset) : companion.resolvePreset(companion.DEFAULT_MODEL_PRESET);
  companionConfig = {
    preset: preset.id,
    baseUrl: retired ? preset.baseUrl : companion.validateBaseUrl(raw.baseUrl) || preset.baseUrl,
    model: retired ? preset.model : typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim().slice(0, 80) : preset.model,
    apiKeyEnc: typeof raw.apiKeyEnc === 'string' ? raw.apiKeyEnc : '',
    apiKey: '',
    webSearchEngine: webSearch.normalizeEngine(raw.webSearchEngine),
    webSearchKeyEngine: webSearch.normalizeEngine(raw.webSearchKeyEngine || raw.webSearchEngine),
    webSearchKeyEnc: typeof raw.webSearchKeyEnc === 'string' ? raw.webSearchKeyEnc : '',
    webSearchKey: '',
  };
  if (companionConfig.apiKeyEnc) {
    companionConfig.apiKey = decryptSecret(companionConfig.apiKeyEnc);
    const originUrl = companion.validateBaseUrl(raw.apiKeyOrigin || raw.baseUrl || (retired ? '' : preset.baseUrl));
    if(retired&&!originUrl){companionConfig.apiKey='';companionConfig.apiKeyEnc='';}
    companionConfig.apiKeyOrigin = originUrl ? new URL(originUrl).origin : '';
  }
  if (companionConfig.webSearchKeyEnc) companionConfig.webSearchKey = decryptSecret(companionConfig.webSearchKeyEnc);
  // Retired preset is never silently redirected to a different provider.
  // Keep only the original origin binding; a new connection needs explicit user action.
  if (retired) {
    settings = systemShell.normalizeSettings({...settings,companionAiEnabled:false});
    store.set('settings',settings);
    persistCompanionConfig();
  }
}

async function commissionDeepSeekFromStdin(){
  if(IS_SNAPSHOT||!process.argv.includes('--lumi-configure-deepseek-stdin'))return;
  let key=readDeepSeekStartupFd(),sealed='';let reason=key?'encryption-unavailable':'missing-or-invalid-input';
  const preset=companion.resolvePreset('deepseek');
  const origin='https://api.deepseek.com';
  if(key&&new URL(preset.baseUrl).origin===origin){
    try{sealed=encryptSecret(key);if(!sealed||decryptSecret(sealed)!==key)sealed='';}catch{sealed='';}
  }
  let saved=false;
  if(key&&sealed){reason='state-save-failed';
    const next={...companionConfig,preset:'deepseek',baseUrl:preset.baseUrl,model:preset.model,apiKey:key,apiKeyEnc:sealed,apiKeyOrigin:origin};
    const nextSettings=systemShell.mergeSettings(settings,{companionAiEnabled:true,voiceInputEnabled:false,voiceEnabled:false,sfxEnabled:false});
    const persisted={preset:next.preset,baseUrl:next.baseUrl,model:next.model,apiKeyEnc:next.apiKeyEnc,apiKeyOrigin:next.apiKeyOrigin,webSearchEngine:next.webSearchEngine,webSearchKeyEngine:next.webSearchKeyEngine,webSearchKeyEnc:next.webSearchKeyEnc};
    const prior=store.get('companion'),priorSettings=store.get('settings');
    if(store.merge({companion:persisted,settings:nextSettings})){companionConfig=next;settings=nextSettings;saved=true;reason='configured';}
    else{
      if(prior===undefined)delete store.data.companion;else store.data.companion=prior;
      if(priorSettings===undefined)delete store.data.settings;else store.data.settings=priorSettings;
    }
  }
  key='';sealed='';
  // Never emit the key, provider response, or raw configuration.
  console.log('[startup-config] '+JSON.stringify({saved,reason,configured:saved&&companionEffectiveConfig().configured,modelEnabled:saved&&settings.companionAiEnabled,localVoiceReady}));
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
  eyeOcrAnalysis?.clear();
  const input = patch && typeof patch === 'object' ? patch : {};
  if(companion.isRetiredPreset(input.preset))throw new Error('该模型预设已移除，请选择其他预设');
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
function petSay(text, mood, quietBubble = false,alreadyReading=false) {
  const clean = companion.sanitizeSpeakText(text, 90);
  if (!clean) return false;
  const plan = companion.resolveVoicePlan({
    enabled: !!settings.voiceEnabled&&!voicePhaseId&&!alreadyReading,
    text: clean,
    hour: new Date().getHours(),
    dnd: !!settings.dnd,
    focusing: !!(focusTimer && focusTimer.isEngaged()),
  });
  sendToPet('pet:say', {
    text: clean,
    quietBubble: !!quietBubble,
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
function toolDispatch(ok) {
  return { status: ok ? agentTools.STATUS.DISPATCHED : agentTools.STATUS.FAILED };
}

function toolCompleted(ok) {
  return { status: ok ? agentTools.STATUS.COMPLETED : agentTools.STATUS.FAILED };
}

// Explicit registry: no generic IPC, filesystem, network or shell execution.
// Only main-process functions from the old companion allowlist are registered.
const agentPlayerBridge = createPlayerBridge({
  getOwner: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
  makeId: () => crypto.randomUUID(),
  send: (owner, command) => {
    owner.send('agent:player-command', command);
    return true;
  },
});

const companionToolRegistry = agentTools.createToolRegistry({
  sanitize: companion.sanitizeAction,
  tools: [
    ...[companion.ACTIONS.PLAY, companion.ACTIONS.PAUSE, companion.ACTIONS.TOGGLE,
      companion.ACTIONS.NEXT, companion.ACTIONS.PREV, companion.ACTIONS.LIKE,
      companion.ACTIONS.MUTE_TOGGLE, companion.ACTIONS.VOLUME_UP,
      companion.ACTIONS.VOLUME_DOWN, companion.ACTIONS.VOLUME_SET].map((name) => ({
      name, group: 'music', permission: agentTools.PERMISSION.LOCAL,
      run: (args, { signal }) => agentPlayerBridge.run(name, args, signal),
    })),
    { name: companion.ACTIONS.FOCUS_START, group: 'focus', permission: agentTools.PERMISSION.LOCAL,
      run: ({ minutes }) => toolCompleted(!!startFocus({ minutes })) },
    { name: companion.ACTIONS.FOCUS_STOP, group: 'focus', permission: agentTools.PERMISSION.LOCAL,
      run: () => toolCompleted(!!stopFocus()) },
    { name: companion.ACTIONS.LYRICS_OPEN, group: 'lyrics', permission: agentTools.PERMISSION.LOCAL,
      run: () => toolDispatch(!!updateSettings({ desktopLyrics: true })) },
    { name: companion.ACTIONS.LYRICS_CLOSE, group: 'lyrics', permission: agentTools.PERMISSION.LOCAL,
      run: () => toolDispatch(!!updateSettings({ desktopLyrics: false })) },
    { name: companion.ACTIONS.LYRICS_TOGGLE, group: 'lyrics', permission: agentTools.PERMISSION.LOCAL,
      run: () => toolDispatch(!!updateSettings({ desktopLyrics: !settings.desktopLyrics })) },
    { name: companion.ACTIONS.LYRICS_LOCK, group: 'lyrics', permission: agentTools.PERMISSION.LOCAL,
      run: () => toolDispatch(!!updateSettings({ lyricsClickThrough: true })) },
    { name: companion.ACTIONS.LYRICS_UNLOCK, group: 'lyrics', permission: agentTools.PERMISSION.LOCAL,
      run: () => toolDispatch(!!updateSettings({ lyricsClickThrough: false })) },
    ...Object.keys(PACK_B_COMPANION_ACTIONS).map((name) => ({
      name, group: 'pet', permission: agentTools.PERMISSION.LOCAL,
      run: () => toolCompleted(runPackBCompanionAction(name)),
    })),
    { name: companion.ACTIONS.LIBRARY_TIDY, group: 'library', permission: agentTools.PERMISSION.EXPLICIT,
      run: () => toolDispatch(runPackBCompanionAction(companion.ACTIONS.LIBRARY_TIDY)) },
  ],
});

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

let voiceProviderConfig=null,localVoiceReady=false;
function loadVoiceProviderConfig(){
  const initial=store?.get('voiceProvider');
  voiceProviderConfig=createVoiceConfig({
    initial,protect:encryptSecret,unprotect:decryptSecret,localAvailable:()=>localVoiceReady,
    save:encoded=>{
      if(!store)return false;
      const oldVoice=store.get('voiceProvider'),oldSettings=store.get('settings');
      const nextSettings=systemShell.mergeSettings(settings,{voiceInputEnabled:false});
      // Persist service and the disabled microphone flag together. On write
      // failure restore in-memory Store data so later writes cannot commit it.
      if(!store.merge({voiceProvider:encoded,settings:nextSettings})){
        if(oldVoice===undefined)delete store.data.voiceProvider;else store.data.voiceProvider=oldVoice;
        if(oldSettings===undefined)delete store.data.settings;else store.data.settings=oldSettings;
        return false;
      }
      settings=nextSettings;return true;
    },
  });
  if(settings.voiceInputEnabled&&!voiceProviderConfig.publicConfig().configured&&
      !(store?.get('studioASR',true)&&require('./lib/voice-worker').installed(voiceRoot(),'asr'))){
    settings=systemShell.mergeSettings(settings,{voiceInputEnabled:false});
    store?.set('settings',settings);
  }
}
let voicePhaseId = '';
const voiceSession = createVoiceSession({
  getOwner: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
  getConfig: () => voiceProviderConfig?.effective(!!settings.voiceInputEnabled&&!IS_SNAPSHOT)||{enabled:false},
  makeId: () => crypto.randomUUID(),
  fetchImpl: networkFetch,
  localTranscribe:(bytes,signal)=>invokeLocalVoice({root:ROOT,mode:'transcribe',bytes,signal}),
});

function publishVoicePhase(id, phase) {
  if (!id || voicePhaseId !== id) return;
  sendToPet('voice:phase', { id, phase });
  sendToMain('voice:phase', { id, phase });
  if (phase === 'done' || phase === 'cancelled' || phase === 'error') voicePhaseId = '';
}

function invalidateVoiceCapture() {
  studio?.cancel();
  voiceSession.invalidate();
  if (voicePhaseId) publishVoicePhase(voicePhaseId, 'cancelled');
}

function installVoicePermissionHandlers(contents) {
  const session = contents?.session;
  if (!session) return;
  // Audio-only permission lasts for a recording ticket issued to the main
  // window in response to an explicit voice-input gesture. Other renderers
  // and camera/display capture cannot reuse it.
  session.setPermissionCheckHandler?.((owner, permission, _origin, details) => {
    if (permission === 'media') return !!(voiceSession.allowMedia(owner, [details?.mediaType])||studio?.allow(owner,[details?.mediaType]));
    if (permission === 'display-capture') return eyeGate.allowDisplay(owner);
    return permission === 'clipboard-sanitized-write';
  });
  session.setPermissionRequestHandler?.((owner, permission, callback, details) => {
    if (permission === 'media') callback(!!(voiceSession.allowMedia(owner, details?.mediaTypes)||studio?.allow(owner,details?.mediaTypes)));
    else if (permission === 'display-capture') callback(eyeGate.allowDisplay(owner));
    else callback(permission === 'clipboard-sanitized-write');
  });
  session.setDisplayMediaRequestHandler?.(async (request,callback)=>{
    try{const source=await eyeGate.consume(request);if(source&&mainWindow&&!mainWindow.isDestroyed())eyeOcrPreview.consumed(mainWindow.webContents,source.id);callback(source?{video:source}:null);}
    catch{try{callback(null);}catch{}}
  });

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
  if (cached && cached.lrc && ['lrclib','lyricsovh'].includes(cached.source)) {
    return { ok: true, source: cached.source, syncedLrc: cached.lrc, reason: 'cache' };
  }
  try {
    const result = await lyricsSource.resolveLyrics({ ...input, fetchImpl: networkFetch });
    if (!settings.lyricsAutoFetch) return lyricsFailure('disabled');
    if (result.ok && result.syncedLrc && ['lrclib','lyricsovh'].includes(result.source)) {
      cache.set(input, { source: result.source, lrc: result.syncedLrc });
      return result;
    }
    return lyricsFailure(result.reason || 'not-found');
  } catch {
    return lyricsFailure('network');
  }
}

// The legacy model lyrics IPC remains a safe disabled response for older renderers.

// User-authorized workspace scope is intentionally session-only.
const agentWorkspace = agentWorkspaceTools.createWorkspaceReader({replaceNative:(request,signal)=>agentSecureReplace.secureReplace({root:ROOT,request,signal})});
const agentReadSession=agentReadTools.createReadSession();
const agentWorkflow=agentWorkflowTools.createWorkflow();
let qaWorkflowConsent=false,qaWorkflowAnalysisCalls=0;
const analyzeLocalData=agentDataAnalysis.createDataAnalyzer({
  getData:kind=>agentReadSession.get(kind),getScope:()=>agentWorkspace.scope(),
  getConfig:()=>IS_SNAPSHOT&&(store?.get('snapWorkflowProbe',false)||store?.get('snapFileWorkflowProbe',false))?{enabled:true,configured:true,baseUrl:'https://example.invalid/v1',model:'synthetic-qa',apiKey:''}:({...companionModelConfig(),configured:companionEffectiveConfig().configured}),
  getOrigin:config=>{try{return new URL(companion.buildChatUrl(config.baseUrl)).origin;}catch{return null;}},
  hasSecret:containsSecret,
  confirm:async d=>{
    if(IS_SNAPSHOT&&(store?.get('snapWorkflowProbe',false)||store?.get('snapFileWorkflowProbe',false)))return qaWorkflowConsent;
    if(IS_SNAPSHOT||!mainWindow||mainWindow.isDestroyed())return false;
    const answer=await dialog.showMessageBox(mainWindow,{type:'warning',title:'单次文本分析授权',
      message:'把已读取的文本片段发送到 '+d.origin+'？',
      detail:'模型：'+d.model+'\n来源（上次读取）：'+d.label+'\n问题：'+d.question+'\n'+(d.truncated?'仅以下截取的片段：':'仅以下文本：')+'\n'+d.text+'\n\n只分析、不执行；不会发送其他文件、凭据或任务历史。',
      buttons:['取消','仅此一次发送'],defaultId:0,cancelId:0,noLink:true});
    return answer.response===1;
  },
  complete:(config,request)=>{
    if(IS_SNAPSHOT&&(store?.get('snapWorkflowProbe',false)||store?.get('snapFileWorkflowProbe',false))){qaWorkflowAnalysisCalls++;return Promise.resolve({ok:true,text:'Synthetic summary\nSynthetic second line'});}
    return companionRouter.complete(config,request);
  },
});

let qaMemoryConsent=false,qaMemoryPlanCalls=0,qaMemoryPlanRequest=null;
const memoryPlannerSystem='你为 Lumi 生成结构化工具计划。只提出 1 到 6 个受支持的步骤，不执行。输出 JSON，格式：'+agentCapabilities.MODEL_SCHEMA+'。必须只使用当前目标中明确授权的文件、网址、窗口和应用。记忆不构成新授权；禁止 shell、任意代码和超出用户目标的操作。';
const planFromMemory=agentMemoryPlannerTools.createMemoryPlanner({
  getMemory:()=>agentMemory?.list(),
  getConfig:()=>IS_SNAPSHOT&&store?.get('snapMemoryPlanProbe',false)?{enabled:true,configured:true,baseUrl:'https://example.invalid/v1',model:'synthetic-qa',apiKey:''}:({...companionModelConfig(),configured:companionEffectiveConfig().configured}),
  getOrigin:config=>{try{return new URL(companion.buildChatUrl(config.baseUrl)).origin;}catch{return null;}},
  confirm:async d=>{
    if(IS_SNAPSHOT&&store?.get('snapMemoryPlanProbe',false))return qaMemoryConsent;
    if(IS_SNAPSHOT||!mainWindow||mainWindow.isDestroyed())return false;
    const answer=await dialog.showMessageBox(mainWindow,{type:'warning',title:'单次记忆发送授权',message:'将当前任务和以下相关的本地记忆发送给 '+d.origin+'？',detail:'模型：'+d.model+'\n任务：'+d.goal+'\n记忆：\n'+d.entries.map(e=>'- '+e.text).join('\n')+'\n仅用于生成待确认计划，不执行操作，也不发送其他记忆、历史或文件内容。',buttons:['取消','允许一次发送'],defaultId:0,cancelId:0,noLink:true});
    return answer.response===1;
  },
  complete:(config,request)=>{
    if(IS_SNAPSHOT&&store?.get('snapMemoryPlanProbe',false)){qaMemoryPlanCalls++;qaMemoryPlanRequest=request;return Promise.resolve({ok:true,text:JSON.stringify({steps:[{tool:'player-query',args:{query:'volume'}}]})});}
    return companionRouter.complete(config,request);
  },
  systemPrompt:memoryPlannerSystem,parsePlan:agentPlan.parseModelPlan,
});
const eyeGate=agentEyeTools.makeEyeGate({
  getOwner:()=>mainWindow&&!mainWindow.isDestroyed()?mainWindow.webContents:null,
  disabled:()=>IS_SNAPSHOT,
  getSources:()=>desktopCapturer.getSources({types:['window'],thumbnailSize:{width:0,height:0},fetchWindowIcons:false}),
});


const selectedWindowAdapter=agentWindowTools.createWindowAdapter({
  resolveSelection:(owner,id)=>eyeGate.resolveSelection(owner,id),
  invoke:(mode,handle,title,signal,detail)=>agentWindowTools.invokeWindowsHelper({root:ROOT,mode,handle,title,signal,detail}),
});
let eyeWindowController=null,eyeControlsCache=null,eyeTabConsentBusy=false,qaCheckboxDecision=false,qaCheckboxRuns=0,qaCheckboxState=false;
const checkboxSnapshot=()=>IS_SNAPSHOT&&store?.get('snapCheckboxUIProbe',false)===true;
const checkboxAction=agentWindowTools.createCheckboxAction({
 getCache:()=>eyeControlsCache,clearCache:cache=>{if(eyeControlsCache===cache)eyeControlsCache=null;},
 ownerAllowed:owner=>(!IS_SNAPSHOT||checkboxSnapshot())&&!eyeTabConsentBusy&&!!mainWindow&&!mainWindow.isDestroyed()&&owner===mainWindow.webContents,
 confirm:async(windowName,d)=>{if(checkboxSnapshot())return qaCheckboxDecision;const state=v=>v?'开启':'关闭';const r=await dialog.showMessageBox(mainWindow,{type:'question',title:'确认设置显示选项',message:'窗口「'+windowName+'」：将「'+d.name+'」从'+state(d.expected)+'设置为'+state(d.desired)+'？',detail:'仅本次已选显示复选项。执行前核对身份与当前状态，执行后读回验证，不点击其他控件。',buttons:['取消','确认设置'],defaultId:0,cancelId:0,noLink:true});return r.response===1;},
 run:async(owner,id,detail)=>{if(checkboxSnapshot()){qaCheckboxRuns++;if(detail.expected!==qaCheckboxState)return {ok:false,reason:'checkbox-state-changed'};qaCheckboxState=detail.desired;return {ok:true,reason:'checkbox-state-confirmed',checked:qaCheckboxState};}eyeWindowController?.abort();const controller=new AbortController();eyeWindowController=controller;try{return await selectedWindowAdapter.run('set-checkbox',owner,id,controller.signal,detail);}finally{if(eyeWindowController===controller)eyeWindowController=null;}}
});
async function runDirectWindow(mode,event,id){
  if(checkboxSnapshot()&&mainWindow&&event.sender===mainWindow.webContents&&mode==='inspect'&&id==='window:qa:0'){const result={ok:true,reason:'synthetic-test-only',windowName:'合成测试窗口',windowPid:123,processStamp:'638000000000000000',controls:[{kind:'CheckBox',name:'Word wrap',enabled:true,toggleable:true,controlId:'42,8',checked:qaCheckboxState},{kind:'CheckBox',name:'Send private data',enabled:true}]};eyeControlsCache={owner:event.sender,id,windowName:result.windowName,controls:result.controls,windowPid:result.windowPid,processStamp:result.processStamp,expiresAt:Date.now()+30000};return result;}
  if(IS_SNAPSHOT&&store?.get('snapCrossAppUIProbe',false)&&mainWindow&&event.sender===mainWindow.webContents&&mode==='inspect'&&id==='window:qa:0')return {ok:true,reason:'synthetic-test-only',controls:[{kind:'TabItem',name:'Synthetic tab',enabled:true,selectable:true,controlId:'42,7',selected:false},{kind:'Button',name:'Synthetic non-selectable button',enabled:true}]};
  if(IS_SNAPSHOT||!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,reason:'unauthorized',controls:[]};
  eyeControlsCache=null;eyeWindowController?.abort();
  const controller=new AbortController();eyeWindowController=controller;
  try{const result=await selectedWindowAdapter.run(mode,event.sender,id,controller.signal);if(mode==='inspect')eyeControlsCache=result.ok&&!controller.signal.aborted?{owner:event.sender,id,windowName:result.windowName,controls:result.controls,windowPid:result.windowPid,processStamp:result.processStamp,incomplete:!!(result.diagnostics?.truncated||result.diagnostics?.readErrors||result.diagnostics?.walkErrors),expiresAt:Date.now()+30000}:null;return result;}
  catch{return {ok:false,reason:'operation-unavailable',controls:[]};}
  finally{if(eyeWindowController===controller)eyeWindowController=null;}
}

async function selectDirectTab(event,payload){
  if(eyeTabConsentBusy||checkboxAction.busy()||IS_SNAPSHOT||!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,reason:'unauthorized'};
  const cache=eyeControlsCache;
  if(!cache||cache.owner!==event.sender||cache.id!==payload?.id||Date.now()>=cache.expiresAt)return {ok:false,reason:'refresh-controls-first'};
  const candidates=cache.controls.filter(c=>c.kind==='TabItem'&&c.selectable&&c.controlId===payload?.controlId&&c.enabled);
  if(candidates.length!==1||cache.controls.filter(c=>c.kind==='TabItem'&&c.name===candidates[0].name).length!==1)return {ok:false,reason:'invalid-or-ambiguous-tab'};
  const tab=candidates[0];eyeTabConsentBusy=true;
  try{
    const consent=await dialog.showMessageBox(mainWindow,{type:'question',title:'确认窗口页签切换',message:'切换窗口「'+cache.windowName+'」到页签「'+tab.name+'」？',detail:'仅执行本次页签选择，不点击其他按钮、不填写表单或发送内容。',buttons:['取消','确认切换'],defaultId:0,cancelId:0,noLink:true});
    if(consent.response!==1||eyeControlsCache!==cache||Date.now()>=cache.expiresAt||!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,reason:'cancelled-or-expired'};
    eyeControlsCache=null;eyeWindowController?.abort();
    const controller=new AbortController();eyeWindowController=controller;
    try{return await selectedWindowAdapter.run('select-tab',event.sender,cache.id,controller.signal,{controlId:tab.controlId,name:tab.name});}
    finally{if(eyeWindowController===controller)eyeWindowController=null;}
  }catch{return {ok:false,reason:'tab-operation-unavailable'};}finally{eyeTabConsentBusy=false;}
}

let eyeAnalysisEpoch=0,eyeAnalysisController=null;
const agentOcr=require('./lib/agent-local-ocr');
let qaOcrCopied='',eyeOcrAnalysis=null;const ocrAnalysisSnapshot=()=>IS_SNAPSHOT&&store?.get('snapOcrTextAnalysisProbe',false)===true;
const ocrSnapshot=()=>IS_SNAPSHOT&&(store?.get('snapOcrUIProbe',false)===true||ocrAnalysisSnapshot());
let qaOcrRequests=[],qaOcrResponseMode='normal',qaOcrRelease=null;
const eyeOcrPreview=agentOcr.createOcrPreview({getOwner:()=>mainWindow&&!mainWindow.isDestroyed()?mainWindow.webContents:null,onClear:()=>eyeOcrAnalysis?.clear(),recognize:(bytes,language,signal)=>ocrAnalysisSnapshot()?Promise.resolve({ok:true,language,text:'合成文本 Synthetic excerpt 123\n保留本地 PRIVATE WINDOW'}):agentOcr.invokeOcr({root:ROOT,bytes,language,signal}),copy:text=>{if(ocrSnapshot()){qaOcrCopied=text;return true;}clipboard.writeText(text);return true;}});
const ocrTextRouter=companion.createModelRouter({fetchImpl:(url,init)=>{
  if(IS_SNAPSHOT){if(!ocrAnalysisSnapshot())throw Error('snapshot-blocked');qaOcrRequests.push({url,body:JSON.parse(init.body),redirect:init.redirect});
    if(qaOcrResponseMode==='pending')return new Promise(resolve=>qaOcrRelease=()=>resolve({ok:true,status:200,json:async()=>({choices:[{message:{content:'迟到答案'}}]})}));
    if(qaOcrResponseMode==='timeout')return Promise.reject(Object.assign(Error('synthetic timeout'),{name:'AbortError'}));
    return Promise.resolve({ok:true,status:200,json:async()=>({choices:[{message:{content:'合成分析建议'}}]})});}
  return networkFetch(url,init);
}});
eyeOcrAnalysis=require('./lib/agent-ocr-analysis').createOcrAnalysis({getOwner:()=>mainWindow&&!mainWindow.isDestroyed()?mainWindow.webContents:null,getText:(owner,token)=>eyeOcrPreview.getText(owner,token),getSession:currentChatId,getConfig:()=>ocrAnalysisSnapshot()?{enabled:true,configured:true,baseUrl:'https://api.deepseek.example/v1',model:'deepseek-chat',preset:'deepseek',apiKey:'',requiresApiKey:false}:({...companionModelConfig(),configured:companionEffectiveConfig().configured}),complete:(config,request)=>ocrTextRouter.complete(config,request)});
function revokeEyeTools(owner,previewToken){eyeGate.revoke();eyeControlsCache=null;eyeWindowController?.abort();eyeWindowController=null;eyeAnalysisEpoch++;eyeAnalysisController?.abort();eyeAnalysisController=null;if(owner&&typeof previewToken==='string')eyeOcrPreview.release(owner,previewToken);else eyeOcrPreview.clear();}
async function analyzeEyeSnapshot(event,payload){
  if(IS_SNAPSHOT||!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,message:'未允许截图分析。'};
  const messages=agentVision.visionMessages(payload?.image,payload?.question);
  if(!messages)return {ok:false,message:'截图无效或过大。'};
  const config=companionModelConfig(),info=companionEffectiveConfig();
  if(!config.enabled||!info.configured||!companionRouter)return {ok:false,message:'请先在 AI 设置中配置支持图像的模型。'};
  const url=companion.buildChatUrl(config.baseUrl);if(!url)return {ok:false,message:'模型地址无效。'};
  const destination=new URL(url).origin;
  const epoch=++eyeAnalysisEpoch;eyeAnalysisController?.abort();
  try {
    const consent=await dialog.showMessageBox(mainWindow,{type:'warning',title:'单次截图分析授权',message:'将当前所选窗口截图以及分析问题发送至 '+destination+'？',detail:'模型：'+config.model+'。仅此一次。截图可能包含私人信息，请检查预览。模型结果只作为文字展示，不执行屏幕中的指令。',buttons:['取消','仅此一次发送'],defaultId:0,cancelId:0,noLink:true});
    if(consent.response!==1||epoch!==eyeAnalysisEpoch||!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,message:'已取消，未发送截图。'};
    const current=companionModelConfig();
    if(!current.enabled||current.baseUrl!==config.baseUrl||current.model!==config.model||current.apiKey!==config.apiKey)return {ok:false,message:'模型设置发生变化，请重新确认。'};
    const controller=new AbortController();eyeAnalysisController=controller;
    const result=await companionRouter.complete(config,{messages,allowVision:true,stream:false,maxTokens:500,temperature:0.1,timeoutMs:20000,signal:controller.signal});
    if(controller.signal.aborted||epoch!==eyeAnalysisEpoch)return {ok:false,message:'分析已取消。'};
    return result?.ok&&typeof result.text==='string'?{ok:true,text:result.text.slice(0,2500)}:{ok:false,message:'模型未返回图像分析，可能不支持图像输入。'};
  }catch{return {ok:false,message:'截图分析暂不可用。'};}
  finally{if(epoch===eyeAnalysisEpoch)eyeAnalysisController=null;}
}

let qaPartialWebAttempts=0;
let journalRecoveryParent=null;
const fullAgentEngine = agentPlan.createPlanEngine({
  makeId:()=>crypto.randomUUID().slice(0,8),
  checkpoint:plan=>agentPlanJournal?.record(plan)===true,
  observe:(event,plan)=>{publishAgentOverview();if(IS_SNAPSHOT&&store?.get('snapRecoverySeedProbe',false)&&event.type==='step-start'&&event.index===1&&plan.steps[0]?.tool==='player-action'){console.log('[snapshot] recovery-interrupt '+JSON.stringify({id:plan.id,receipts:plan.receipts.map(r=>r.status),next:plan.steps[1].tool}));process.kill(process.pid,'SIGKILL');return;}if(event.type==='step-start'&&companionBusyRequest&&!companionBusyRequest.controller.signal.aborted)sendCompanionPhase('executing',{requestId:companionBusyRequest.requestId,summary:'正在执行第 '+(event.index+1)+' / '+plan.steps.length+' 步',stage:'executing',progress:{step:event.index+1,total:plan.steps.length}});},
  tools:agentCapabilities.buildTools({
    workspace:agentWorkspace,
    playerRead:(query,signal)=>agentPlayerBridge.run('query-state',{query},signal),
    playerAction:async(call,signal)=>{
      const receipt=(await companionToolRegistry.executeBatch([call],{signal}))[0];
      if(receipt?.status==='completed')agentHabits?.observe(receipt.action,receipt.args);
      return receipt;
    },
    computerStatus:agentComputerSummary,
    memorySearch:query=>agentMemory?.search(query)||{ok:false,entries:[]},
    getUndoStore:()=>agentFileUndo,
    readSession:agentReadSession,
    matchWindow:title=>eyeGate.match(mainWindow?.webContents,title),
    runWindow:(mode,id,signal)=>selectedWindowAdapter.run(mode,mainWindow?.webContents,id,signal),
    readWeb:(url,signal)=>{
      if(IS_SNAPSHOT&&store?.get('snapTaskReliabilityProbe',false)&&url==='https://example.com/qa-cancel')return new Promise(resolve=>{const done=()=>setTimeout(()=>resolve({ok:false,reason:'aborted'}),300);if(signal?.aborted)done();else signal?.addEventListener('abort',done,{once:true});});
      if(IS_SNAPSHOT&&store?.get('snapWorkflowProbe',false)&&url==='https://example.com/qa-workflow')return Promise.resolve({ok:true,title:'Synthetic workflow page',text:'Synthetic public page',links:[]});
      if(IS_SNAPSHOT&&store?.get('snapPartialTaskProbe',false)&&url==='https://example.com/qa-page'){
        qaPartialWebAttempts++;return Promise.resolve(qaPartialWebAttempts===1?{ok:false,reason:'synthetic-page-load-failed'}:{ok:true,title:'Synthetic page',text:'Recovered test page',links:[]});
      }
      return IS_SNAPSHOT?Promise.resolve({ok:false,reason:'snapshot-network-blocked'}):agentWebRead.readPublicPage(url,{signal});
    },
    listWindows:()=>IS_SNAPSHOT?Promise.resolve({ok:false,reason:'snapshot-window-access-blocked',windows:[]}):eyeGate.list(mainWindow?.webContents),
    openBrowser:async url=>{if(IS_SNAPSHOT)throw new Error('snapshot-blocked');await shell.openExternal(url);},
    openApp:async (name,signal)=>{
      if(IS_SNAPSHOT)throw new Error('snapshot-blocked');
      return require('./lib/agent-app-launch').launchWindowsApp(name,{root:__dirname,signal});
    },
  }),
});

function agentComputerSummary(){
  return '系统 '+os.platform()+'；处理器 '+os.arch()+'；可用内存 '+Math.round(os.freemem()/1024**2)+' MiB；已运行 '+Math.round(os.uptime()/60)+' 分钟；显示器 '+screen.getAllDisplays().length+' 个';
}
function currentChatId(){return chatSessionBook?.meta().activeId||null;}
function ownedPlan(){return activePlanOwner===currentChatId()?fullAgentEngine.status():null;}
function withChatDraft(snapshot){return snapshot?.activeId?{...snapshot,parked:chatTaskShelf.info(snapshot.activeId)}:snapshot;}
function memoryBasis(){const r=agentMemory?.list();return r?.ok?crypto.createHash('sha256').update(JSON.stringify(r.entries)).digest('hex'):null;}
function memoryPlanStale(){return activeMemoryBasis!==null&&activeMemoryBasis!==memoryBasis();}
function proposeForChat(goal,calls,options){
 const r=fullAgentEngine.propose(goal,calls,options);
 if(r.ok){activePlanOwner=currentChatId();activeMemoryBasis=['memory-local','memory-model'].includes(options?.source)?memoryBasis():null;chatTaskShelf.discard(activePlanOwner);}
 return r;
}
function parkPreviousChat(id){
 if(id&&activePlanOwner===id&&!activeMemoryBasis)chatTaskShelf.stash(id,fullAgentEngine.status());
}
function getAgentOverview(){
  const model=companionEffectiveConfig(),memory=agentMemory?.list(),habits=agentHabits?.list();
  return agentOverviewTools.buildOverview({web:agentWebWatch?.list(),file:agentFileWatch?.list(),metric:agentMetricWatch?.list(),cap:agentDailyCap?.list(),presets:agentPresets?.list(),routines:agentRoutines?.list(),journal:agentPlanJournal?.list(),plan:ownedPlan(),scope:agentWorkspace.scope(),notifications:settings.notificationsEnabled,dnd:settings.dnd,suppressed:presence.isSuppressed(),backgroundPaused:agentAutomationPaused,pausePersisted:agentPausePersisted,runtime:runtimeDiagnostic({electron:process.versions?.electron,node:process.versions?.node,platform:process.platform,arch:process.arch,packaged:app.isPackaged,profileIsolated:true}),capability:{modelEnabled:settings.companionAiEnabled,modelConfigured:model.configured,memoryOk:memory?.ok,memoryCount:memory?.entries?.length,habitsEnabled:habits?.enabled,voiceInputEnabled:settings.voiceInputEnabled,voiceEnabled:settings.voiceEnabled,voiceInputActive:!!voicePhaseId}});
}
function publishAgentOverview(){if(agentRoutines&&!quiting)sendToMain('agent-overview:changed',getAgentOverview());}
function setAgentAutomationPaused(paused){
  if(typeof paused!=='boolean'||!agentControl)return {ok:false,paused:agentAutomationPaused,persisted:agentPausePersisted};
  if(paused){agentAutomationPaused=true;stopFullAgentTimer();webWatchController?.abort('agent-paused');dailyCapController?.abort('agent-paused');}
  const result=agentControl.setPaused(paused);agentAutomationPaused=result.paused;agentPausePersisted=result.persisted;
  if(result.ok&&!agentAutomationPaused)void runFullAgentScheduler();
  publishAgentOverview();return result;
}function stopFullAgentTimer(){
  if(fullAgentTimer!==null)clearTimeout(fullAgentTimer);
  fullAgentTimer=null;
}
async function runFullAgentScheduler(){
  stopFullAgentTimer();
  if(!agentRoutines||quiting||routineRunning||!agentRendererReady||agentAutomationPaused)return;
  routineRunning=true;
  try{
    // A due bounded daily action is claimed durably before the trusted renderer
    // receives an atomic, non-increasing volume cap. No retry on uncertain ACK.
    const cap=agentDailyCap?.claim();
    if(cap){
      const controller=new AbortController();dailyCapController=controller;dailyCapActiveId=cap.id;
      try{const receipt=await agentPlayerBridge.run('volume-cap',{percent:cap.percent},controller.signal);agentDailyCap.finish(cap.id,receipt);}
      catch{agentDailyCap.finish(cap.id,{status:'failed'});}
      finally{if(dailyCapController===controller){dailyCapController=null;dailyCapActiveId=null;}}
    }
    if(agentAutomationPaused)return;    const task=agentRoutines.claim();
    if(task){
      let result={ok:false,message:'未确认检查结果'};
      try{
        if(task.kind==='computer-status')result={ok:true,message:agentComputerSummary()};
        if(task.kind==='player-volume'){
          const receipt=await agentPlayerBridge.run('query-state',{query:'volume'});
          if(receipt.status==='completed')result={ok:true,message:formatPlayerQuery('volume',receipt.data)};
        }
      }catch{}
      const saved=agentRoutines.finish(task.id,result);
      if(saved&&!IS_SNAPSHOT&&!quiting&&!agentAutomationPaused&&!settings.dnd&&settings.notificationsEnabled){
        presentNotification({kind:'system',title:'Lumi 定时检查',body:result.ok?'定时检查已完成，打开 Lumi 查看结果。':'定时检查未成功，请打开 Lumi 查看。'});
      }
    }
    if(agentAutomationPaused)return;
    const watch=agentWebWatch?.claim();
    if(watch){
      const controller=new AbortController();webWatchController=controller;webWatchActiveId=watch.id;
      let result=null;
      try{
        if(IS_SNAPSHOT&&(store?.get('snapWebWatchProbe',false)||store?.get('snapWatchAlertProbe',false)||store?.get('snapWatchFailureProbe',false))&&watch.url==='https://example.com/qa-watch'){
          qaWebWatchCalls++;
          result=store?.get('snapWatchFailureProbe',false)&&qaWebWatchCalls===2?{ok:false,reason:'synthetic-unavailable'}:{ok:true,title:'Synthetic watch',text:qaWebWatchCalls<3?'Stable text':'Changed text'};
        }else if(!IS_SNAPSHOT)result=await agentWebRead.readPublicPage(watch.url,{signal:controller.signal});
        if(controller.signal.reason==='agent-paused')agentWebWatch.interrupt(watch.id);else agentWebWatch.finish(watch.id,controller.signal.aborted?null:agentWebWatchTools.hashPreview(result));
      }catch{if(controller.signal.reason==='agent-paused')agentWebWatch.interrupt(watch.id);else agentWebWatch.finish(watch.id,null);}
      finally{if(webWatchController===controller){webWatchController=null;webWatchActiveId=null;}}
    }
    if(agentAutomationPaused)return;
    const scope=agentWorkspace.scope(),fileWatch=agentFileWatch?.claim(scope);
    if(fileWatch){
      const fp=agentWorkspace.fingerprint(fileWatch.relative);
      agentFileWatch.finish(fileWatch.id,fp.ok?fp.hash:null,scope);
    }
    if(agentAutomationPaused)return;
    const metric=agentMetricWatch?.claim();
    if(metric){
      let value=null;
      try{if(metric.metric==='volume'){const receipt=await agentPlayerBridge.run('query-state',{query:'volume'});if(receipt?.status==='completed')value=receipt?.data?.volume;}
        else if(metric.metric==='memory')value=IS_SNAPSHOT?2048:Math.floor(os.freemem()/1024**2);
      }catch{}
      agentMetricWatch.finish(metric.id,value);
    }    const allowed=!IS_SNAPSHOT&&!quiting&&!agentAutomationPaused&&!settings.dnd&&settings.notificationsEnabled&&!companionBusyRequest&&!presence.isSuppressed();
    const noticeDecision=systemShell.evaluateNotification({kind:'system',settings,isMainFocused:!!(mainWindow&&!mainWindow.isDestroyed()&&mainWindow.isFocused()),lastAt:notificationPolicy.lastNotifiedAt('system'),cooldownMs:notificationPolicy.cooldownMs});
    agentWatchAlerts.flushWatchAlerts({allowed:allowed&&noticeDecision.notify,web:agentWebWatch,file:agentFileWatch,metric:agentMetricWatch,cap:agentDailyCap,scope,present:({count,tasks})=>presentNotification({kind:'system',title:'Lumi 监控变化',body:'已授权的 '+tasks+' 项监控累计 '+count+' 次尚未提示的新情况，打开任务中心查看和标记已读。'})});
    const suggestion=agentHabits?.claimSuggestion({allowed});
    if(suggestion)presentNotification({kind:'system',title:'Lumi 主动建议',body:suggestion});
  }finally{
    routineRunning=false;
    publishAgentOverview();
    if(quiting)return;
    const delay=agentRoutines.nextDelay(),h=agentHabits?.list();
    const interval=h?.enabled&&h?.proactive?15*60000:null;
    const delays=[delay,interval,agentWebWatch?.delay(),agentFileWatch?.delay(agentWorkspace.scope()),agentMetricWatch?.delay(),agentDailyCap?.delay()].filter(n=>Number.isFinite(n));const next=delays.length?Math.min(...delays):null;
    if(next!==null){fullAgentTimer=setTimeout(()=>void runFullAgentScheduler(),next);fullAgentTimer.unref?.();}
  }
}
function handleFullAgentState(input,requestId){
  const habit=agentHabitTools.parseHabitControl(input),routine=agentRoutineTools.parseRoutineControl(input),watch=agentWebWatchTools.parseWebWatch(input),fileWatch=agentFileWatchTools.parseFileWatch(input),metricWatch=agentMetricTools.parseMetricWatch(input),dailyCap=agentDailyCapTools.parseDailyCap(input),preset=agentPresetTools.parsePreset(input);
  const memoryMatch=input.match(/^查找记忆[：:]\s*(.{1,80})$/u);
  if(!habit&&!routine&&!memoryMatch&&!watch&&!fileWatch&&!metricWatch&&!dailyCap&&!preset)return null;
  let reply='',routineProposal=null,plan=null,watchProposal=null,fileWatchProposal=null,metricWatchProposal=null,dailyCapProposal=null;
  if(preset&&agentPresets){
    if(preset.kind==='save'){
      const result=agentPresets.add(preset.name,ownedPlan());
      const reasons={'invalid-or-no-plan':'请先提出本地计划，再输入有效预设名称（最多32字）。','already-exists':'已存在同名计划预设，不覆盖。','capacity':'已达12条预设上限。','unsupported-step':'此计划包含文件、网页或其他不可持久化步骤。不保存敏感路径及参数。','save-failed':'预设保存失败。'};
      reply=result.ok?'已保存预设「'+result.preset.name+'」：'+result.preset.labels.join(' → ')+'。未执行。':reasons[result.reason]||'未保存该预设。';
    }else if(preset.kind==='use'){
      const saved=agentPresets.use(preset.name);
      if(saved){agentWorkflow.cancel();const r=proposeForChat('预设：'+saved.name,saved.steps,{source:'preset'});plan=r.plan;reply=r.ok?'已重新校验预设，不自动执行。\n'+agentPlan.formatPlan(plan):'无法生成安全计划。';}
      else reply='没有找到有效的计划预设。';
    }else if(preset.kind==='delete')reply=agentPresets.delete(preset.name)?'已删除该计划预设，不影响已执行任务。':'没有删除该预设。';
    else reply=agentPresetTools.formatPresets(agentPresets.list());
    publishAgentOverview();
  }else if(dailyCap&&agentDailyCap){
    if(dailyCap.kind==='propose'){
      const r=agentDailyCap.propose(dailyCap.schedule);dailyCapProposal=r.proposal||null;reply=r.ok?agentDailyCapTools.formatProposal(dailyCapProposal):'时间或音量上限无效（0–100%）。';
    }else if(dailyCap.kind==='confirm'){
      const r=agentDailyCap.confirm(dailyCap.id);reply=r.ok?'已授权每日音量上限任务。\n'+agentDailyCapTools.formatList(agentDailyCap.list()):'未安排定时音量：'+r.reason;if(r.ok)void runFullAgentScheduler();
    }else if(dailyCap.kind==='cancel'){
      const ok=agentDailyCap.cancel(dailyCap.id);if(ok&&dailyCapActiveId===dailyCap.id)dailyCapController?.abort();reply=ok?'已取消定时音量任务。':'未找到活动任务。';void runFullAgentScheduler();
    }else if(dailyCap.kind==='ack'){reply=agentDailyCap.acknowledge(dailyCap.id)?'已标记定时音量记录为已读。':'未找到定时音量任务。';publishAgentOverview();}
    else if(dailyCap.kind==='discard'){agentDailyCap.discard();reply='已取消待确认定时音量。';}
    else reply=agentDailyCapTools.formatList(agentDailyCap.list());
  }else if(metricWatch&&agentMetricWatch){
    if(metricWatch.kind==='propose'){
      const r=agentMetricWatch.propose(metricWatch.condition);metricWatchProposal=r.proposal||null;reply=r.ok?agentMetricTools.formatProposal(metricWatchProposal):'条件范围或频率无效（音量 0–100%，可用内存 MiB，间隔至少一分钟）。';
    }else if(metricWatch.kind==='confirm'){
      const r=agentMetricWatch.confirm(metricWatch.id);reply=r.ok?'已安排条件检查。\n'+agentMetricTools.formatList(agentMetricWatch.list()):'未安排条件检查：'+r.reason;if(r.ok)void runFullAgentScheduler();
    }else if(metricWatch.kind==='cancel'){reply=agentMetricWatch.cancel(metricWatch.id)?'已取消条件监控。':'未找到活动条件监控。';void runFullAgentScheduler();}
    else if(metricWatch.kind==='ack'){reply=agentMetricWatch.acknowledge(metricWatch.id)?'已标记条件变化为已读。':'未找到条件监控。';publishAgentOverview();}
    else if(metricWatch.kind==='discard'){agentMetricWatch.discard();reply='已取消待确认条件监控。';}
    else if(metricWatch.kind==='invalid')reply='单位与条件不匹配。音量使用 %，内存使用 MiB。';
    else reply=agentMetricTools.formatList(agentMetricWatch.list());
  }else if(fileWatch&&agentFileWatch){
    if(fileWatch.kind==='propose'){
      const r=agentFileWatch.propose(agentWorkspace.scope(),fileWatch.relative,fileWatch.minutes);fileWatchProposal=r.proposal||null;
      reply=r.ok?agentFileWatchTools.formatFileWatchProposal(fileWatchProposal):'请先选择工作目录，指定相对 txt/md 文件及不少于一分钟的间隔。';
    }else if(fileWatch.kind==='confirm'){
      const r=agentFileWatch.confirm(fileWatch.id,agentWorkspace.scope());
      reply=r.ok?'已安排文件监控，建立哈希基线。\n'+agentFileWatchTools.formatFileWatchList(agentFileWatch.list(),agentWorkspace.scope()):'未能安排文件监控：'+r.reason;
      if(r.ok)void runFullAgentScheduler();
    }else if(fileWatch.kind==='cancel'){
      reply=agentFileWatch.cancel(fileWatch.id)?'已取消文件监控。':'未找到进行中的文件监控。';void runFullAgentScheduler();
    }else if(fileWatch.kind==='ack'){reply=agentFileWatch.acknowledge(fileWatch.id)?'已标记文件监控变化为已读。':'未找到该文件监控。';publishAgentOverview();
    }else if(fileWatch.kind==='discard'){agentFileWatch.discard();reply='已取消待确认文件监控。';}
    else reply=agentFileWatchTools.formatFileWatchList(agentFileWatch.list(),agentWorkspace.scope());
  }else if(watch&&agentWebWatch){
    if(watch.kind==='propose'){
      const r=agentWebWatch.propose(watch.url,watch.schedule);watchProposal=r.proposal||null;
      reply=r.ok?agentWebWatchTools.formatProposal(watchProposal):'仅接受无查询参数或片段的公开 HTTPS 地址，以及每天或至少 30 分钟的间隔。';
    }else if(watch.kind==='confirm'){
      const r=agentWebWatch.confirm(watch.id);reply=r.ok?'已安排监控，正建立基线。\n'+agentWebWatchTools.formatList(agentWebWatch.list()):'未安排监控：'+r.reason;
      if(r.ok)void runFullAgentScheduler();
    }else if(watch.kind==='cancel'){
      const done=agentWebWatch.cancel(watch.id);if(done&&webWatchActiveId===watch.id)webWatchController?.abort();
      reply=done?'已取消网页监控。':'未找到进行中的网页监控。';
      void runFullAgentScheduler();
    }else if(watch.kind==='ack'){reply=agentWebWatch.acknowledge(watch.id)?'已标记网页监控变化为已读。':'未找到该网页监控。';publishAgentOverview();
    }else if(watch.kind==='discard'){
      agentWebWatch.discard();reply='已取消待确认监控。';
    }else reply=agentWebWatchTools.formatList(agentWebWatch.list());
  }else if(memoryMatch){
    const r=agentMemory?.search(memoryMatch[1]);
    reply=r?.ok?(r.entries.length?r.entries.map(e=>e.text).join('\n'):'没有找到匹配的记忆。'):'记忆检索暂不可用。';
  }else if(habit&&agentHabits){
    if(habit==='use-volume'||habit==='use-focus'){
      const kind=habit==='use-volume'?'volume':'focus';
      const best=agentHabits.list().entries.filter(e=>e.kind===kind&&e.days>=3&&e.count>=3).sort((a,b)=>b.days-a.days||b.count-a.count)[0];
      if(!best)reply='还没有足够的本地习惯证据，不会猜测或改变设置。';
      else{
        const action=kind==='volume'?{action:'volume-set',args:{volume:best.value/100}}:{action:'focus-start',args:{minutes:best.value}};
        const r=proposeForChat('按 '+best.days+' 天、'+best.count+' 次成功记录的常用'+(kind==='volume'?('音量 '+best.value+'%'):('专注 '+best.value+' 分钟')),[{tool:'player-action',args:action}],{source:'habit'});
        plan=r.plan;reply=r.ok?agentPlan.formatPlan(plan):'无法安全生成习惯计划。';
      }
    }else if(habit==='suggestion'){
      const pending=agentHabits.pending();reply=pending?pending.message+' 输入「采纳建议」预览执行计划，或「忽略建议」。':'当前没有未过期的主动建议。';
    }else if(habit==='accept-suggestion'){
      const pending=agentHabits.takeSuggestion();
      if(pending){
        const action=pending.kind==='volume'?{action:'volume-set',args:{volume:pending.value/100}}:{action:'focus-start',args:{minutes:pending.value}};
        const r=proposeForChat(pending.message,[{tool:'player-action',args:action}],{source:'habit'});
        plan=r.plan;reply=r.ok?agentPlan.formatPlan(plan):'无法安全生成建议计划。';
      }else reply='没有可采纳的建议。';
    }else if(habit==='discard-suggestion'){
      reply=agentHabits.discardSuggestion()?'建议已忽略。':'无法忽略建议。';
      if(fullAgentEngine.status()?.source==='habit')fullAgentEngine.cancel();
    }else{
      let ok=true;
      if(habit==='enable')ok=agentHabits.settings({enabled:true});
      if(habit==='disable')ok=agentHabits.settings({enabled:false,proactive:false});
      if(habit==='enable-proactive')ok=agentHabits.settings({proactive:true});
      if(habit==='disable-proactive')ok=agentHabits.settings({proactive:false});
      if(habit==='clear')ok=agentHabits.clear();
      if(ok&&['disable','disable-proactive','clear'].includes(habit)&&fullAgentEngine.status()?.source==='habit')fullAgentEngine.cancel();
      reply=ok?agentHabitTools.formatHabits(agentHabits.list()):'无法保存习惯设置。';
    }
    void runFullAgentScheduler();
  }else if(routine&&agentRoutines){
    if(routine.kind==='propose'){
      const r=agentRoutines.propose(routine.check,routine.schedule);routineProposal=r.proposal||null;
      reply=r.ok?agentRoutineTools.formatRoutineProposal(r.proposal):'时间或检查种类无效。';
    }else if(routine.kind==='confirm'){
      const r=agentRoutines.confirm(routine.id);
      reply=r.ok?'已安排：\n'+agentRoutineTools.formatRoutineList(agentRoutines.list()):'未能安排：'+r.reason;
      if(r.ok)void runFullAgentScheduler();
    }else if(routine.kind==='discard'){
      agentRoutines.discard();reply='已取消待确认检查。';
    }else if(routine.kind==='cancel'){
      reply=agentRoutines.cancel(routine.id)?'定时检查已取消。':'未找到进行中的定时检查。';
      void runFullAgentScheduler();
    }else reply=agentRoutineTools.formatRoutineList(agentRoutines.list());
  }else reply='本地数据暂不可用。';
  const summary=preset?'计划预设已处理':dailyCap?'定时音量已处理':metricWatch?'条件监控已处理':fileWatch?'文件监控已处理':watch?'网页监控已处理':memoryMatch?'已检索本地记忆':habit?'习惯设置已处理':'定时检查已处理';
  sendCompanionPhase('done',{requestId,summary});petSay(summary,'idle',true);
  return {ok:true,requestId,reply,summary,source:'local',route:preset?'local-plan-preset':dailyCap?'local-daily-cap':metricWatch?'local-metric-watch':fileWatch?'local-file-watch':watch?'local-web-watch':memoryMatch?'local-memory-search':habit?'local-habits':'local-routine',routineProposal,watchProposal,fileWatchProposal,metricWatchProposal,dailyCapProposal,plan,name:companionDisplayName(),mood:'idle',action:'none',args:{},actions:[],actionReceipts:[],sources:[],reasoning:'',streamed:false,aborted:false};
}

async function handleFullAgent(input,controller,requestId){
  const workflowCommand=agentWorkflowTools.parseWorkflow(input);
  const command=workflowCommand?{...workflowCommand,kind:'workflow-'+workflowCommand.kind}:agentPlan.parsePlanControl(input)||((goal)=>goal?{kind:'propose',goal}:null)(agentCapabilities.directGoal(input));
  if(!command)return null;
  let reply='',plan=null,route='full-agent-plan',source='local',webLinkChoices=null,fileSearchChoices=null,workflowResult=null;
  const phase=(name,summary)=>sendCompanionPhase(name,{requestId,summary});
  try {
    if(command.kind==='restore-chat-draft'){
      const draft=chatTaskShelf.peek(currentChatId()),current=ownedPlan();
      if(!draft)reply='本次会话没有有效暂存任务，请重新提出请求。';
      else if(current?.state==='awaiting-confirmation')reply='请先处理或取消当前待确认计划，再恢复暂存任务。';
      else{
        const r=proposeForChat(draft.kind==='read-retry'?'重新预览剩余只读任务':'重新预览此会话暂存的本地任务',draft.calls,{source:'chat-resume'});
        plan=r.plan;reply=r.ok?'原确认已失效。这是重新校验的计划，只有再次确认才执行。\n'+agentPlan.formatPlan(plan):'暂存任务已无法安全预览，请重新提出任务。';
      }
    }else if(['status','remove-step','cancel','resume','confirm'].includes(command.kind)&&fullAgentEngine.status()&&activePlanOwner!==currentChatId()){
      reply='当前会话没有这个计划。请切回原会话；旧确认不会在其他会话中执行。';
    }else if(['confirm','resume','remove-step'].includes(command.kind)&&memoryPlanStale()){
      fullAgentEngine.cancel();reply='相关长期记忆已改变，原计划确认已失效。请按最新记忆重新规划。';
    }else if(command.kind==='workflow-start'||command.kind==='workflow-start-file'){
      fullAgentEngine.cancel();agentWorkflow.cancel();
      const started=command.kind==='workflow-start-file'?agentWorkflow.startFile(command.source,command.relative,agentWorkspace.scope()):agentWorkflow.start(command.url,command.relative,agentWorkspace.scope());
      if(!started.ok)reply='请先选择工作目录，并使用公开 HTTPS 网页及相对 txt/md 文件名。';
      else {
        const p=agentWorkflow.readProposal(),r=proposeForChat(p.goal,p.steps,{source:'workflow-read'});
        plan=r.plan;if(r.ok)agentWorkflow.bindRead(plan);
        workflowResult=agentWorkflow.status();
        reply=r.ok?agentPlan.formatPlan(plan)+'\n\n'+agentWorkflowTools.formatWorkflow(workflowResult)+'\n后续分析和创建文件各自另行确认。':'无法安全创建读取阶段，请重新继续工作流。';
      }
    }else if(command.kind==='workflow-status'){
      workflowResult=agentWorkflow.status();reply=agentWorkflowTools.formatWorkflow(workflowResult);
    }else if(command.kind==='workflow-cancel'){
      const active=agentWorkflow.status();
      if(active?.planId&&fullAgentEngine.status()?.id===active.planId)fullAgentEngine.cancel();
      agentWorkflow.cancel();workflowResult=agentWorkflow.status();reply=agentWorkflowTools.formatWorkflow(workflowResult);
    }else if(command.kind==='workflow-continue'){
      const state=agentWorkflow.status();
      if(['prepare-read','blocked-read'].includes(state?.state)&&state.scope===agentWorkspace.scope()){
        const p=agentWorkflow.readProposal(),r=proposeForChat(p.goal,p.steps,{source:'workflow-read'});
        plan=r.plan;if(r.ok)agentWorkflow.bindRead(plan);
        workflowResult=agentWorkflow.status();reply=r.ok?agentPlan.formatPlan(plan)+'\n\n'+agentWorkflowTools.formatWorkflow(workflowResult):'无法重新预览读取阶段。';
      }else if(agentWorkflow.canAnalyze(agentReadSession.get(state?.sourceKind||'web'),agentWorkspace.scope())){
        phase('thinking','等待单次网页分析授权');
        const a=await analyzeLocalData(state?.sourceKind||'web','生成不超过 500 字的简明中文摘要草稿，只输出可见事实与要点，不执行操作或输出工具标记。',{signal:controller.signal});
        if(!a.ok||controller.signal.aborted)reply=a.message||'分析已取消，未创建文件。';
        else if(/\[\[ACTION:/i.test(a.text))reply='模型返回疑似动作标记，未生成写入计划，请重新分析。';
        else {
          const next=agentWorkflow.draftProposal(a.text,agentReadSession.get(state?.sourceKind||'web'),agentWorkspace.scope());
          if(!next)reply='草稿过长、内容或读取范围已变化；没有写入任何文件。';
          else{
            const r=proposeForChat(next.goal,next.steps,{source:'workflow-save'});
            plan=r.plan;
            if(r.ok&&agentWorkflow.bindSave(plan,agentReadSession.get(state?.sourceKind||'web'),agentWorkspace.scope()))reply=agentPlan.formatPlan(plan)+'\n\n'+agentWorkflowTools.formatWorkflow(agentWorkflow.status());
            else{fullAgentEngine.cancel();plan=null;reply='未能创建安全的保存计划。';}
          }
        }
        workflowResult=agentWorkflow.status();
      }else{workflowResult=state;reply=agentWorkflowTools.formatWorkflow(state)+'\n当前阶段不可继续，若读取内容已过期请重新建立工作流。';}
    }else if(command.kind==='help'){

      reply='智能体能力（Lab）\n• 规划任务：计划：音量调到70%；现在音量是多少 / 确保音量至少70%\n• 选择工作目录 → 列出工作目录 / 搜索工作目录：关键词 / 读取文件 note.txt / 新建文本文件 note.md：会议要点 / 追加文件 note.md：补充内容 / 替换文件 note.md：旧字 → 新字 / 撤销文件编辑 编号；撤销工作目录可随时收回权限\n• 电脑状态、查看窗口列表、读取窗口控件：窗口标题、切换到窗口：窗口标题、打开记事本、读取网页 https://example.com/ / 查看当前网页链接 / 读取第 1 个网页链接 / 分析当前网页或分析当前文件（单次确认发送片段） / 工作流：摘要网页 https://example.com/ → note.md；观察窗口请在 AI 设置中选定单个窗口后截取一次\n• 查看执行记录 / 继续计划；查找记忆：项目 / 用记忆规划：按我喜欢的音量设置；开启习惯学习 / 查看习惯 / 按常用音量 / 清除习惯；开启主动建议 / 查看主动建议 / 采纳建议\n• 每天 09:30 检查电脑状态 / 10 分钟后检查播放器音量 / 每次专注结束后检查电脑状态；查看定时检查 / 每隔 60 分钟检查网页变化 https://example.com/ / 查看网页监控 / 监控文件变化 note.txt / 查看文件监控\n• 手动开启语音录音后确认转写。所有执行计划需明确确认；不会后台录音、任意运行代码或自动发送文件内容。';
    }else if(command.kind==='cached-search'){
      const search=agentReadSession.getSearch(agentWorkspace.scope());
      if(!search)reply='没有有效的本地搜索结果，请重新搜索。';
      else{
        fileSearchChoices=search.matches.map((m,i)=>({index:i+1,relative:m.relative,token:search.token}));
        reply=search.matches.length?search.matches.map((m,i)=>(i+1)+'. '+m.relative+'：第 '+m.lines.join('、')+' 行').join('\n')+'\n选择「预览文件 N」或输入「读取搜索结果 N」，再确认读取。'+(search.truncated?'（搜索范围或结果达到上限）':''):'没有匹配的文件。';
      }    }else if(command.kind==='cached-links'){
      const web=agentReadSession.get('web');reply=agentReadTools.formatLinks(web);webLinkChoices=web?.links.map((l,i)=>({index:i+1,label:l.label}))||null;
    }else if(command.kind==='analyze-data'){
      phase('thinking','等待单次数据授权');
      const r=await analyzeLocalData(command.dataKind,command.question,{signal:controller.signal});
      reply=r.ok?r.text:r.message;route='local-data-analysis';source=r.ok?'model':'local';
    }else if(command.kind==='choose-root'){
      if(IS_SNAPSHOT||!mainWindow||mainWindow.isDestroyed())reply='当前不能打开目录授权窗口。';
      else{
        const selected=await dialog.showOpenDialog(mainWindow,{title:'选择本次会话工作目录（默认只读、修改另行确认）',properties:['openDirectory']});
        if(controller.signal.aborted)return {ok:true,requestId,reply:'',aborted:true,source:'local',route:'aborted',actions:[]};
        if(!selected.canceled){agentWorkspace.revoke();fullAgentEngine.cancel();agentWorkflow.cancel();agentReadSession.clearFile();agentReadSession.clearSearch();}
        reply=selected.canceled?'没有修改工作目录权限。':agentWorkspace.grant(selected.filePaths[0])?'本次会话已授权目录（读取及独立确认修改）：'+agentWorkspace.scope()+'。输入「撤销工作目录」随时撤销。':'目录不可用或范围过大。请选具体文件夹。';
      }
      void runFullAgentScheduler();
    } else if(command.kind==='revoke-root'){
      agentWorkspace.revoke();fullAgentEngine.cancel();agentWorkflow.cancel();agentReadSession.clearFile();agentReadSession.clearSearch();void runFullAgentScheduler();reply='工作目录授权已撤销。';
    } else if(command.kind==='status') {
      const current=fullAgentEngine.status();
      if(command.id&&current?.id!==command.id){reply='该计划已不再是当前计划，请在任务中心刷新。';}
      else{plan=current;reply=agentPlan.formatPlan(plan);}
    } else if(command.kind==='remove-step'){
      const r=fullAgentEngine.removeStep(command.id,command.index);
      plan=r.plan||fullAgentEngine.status();
      reply=r.ok?'步骤已移除；原确认编号失效，以下是新的待确认计划。\n'+agentPlan.formatPlan(plan):'未修改计划：须使用当前有效编号，且普通计划至少保留一步。'+(plan?'\n'+agentPlan.formatPlan(plan):'');
    } else if(command.kind==='cancel'){
      const r=fullAgentEngine.cancel();plan=r.plan;reply=r.ok?agentPlan.formatPlan(plan):'没有待确认计划。正在执行的任务可使用停止按钮中止。';
      if(plan?.id&&plan.id===agentWorkflow.status()?.planId){agentWorkflow.cancel();workflowResult=agentWorkflow.status();reply+='\n\n'+agentWorkflowTools.formatWorkflow(workflowResult);}
    } else if(command.kind==='journal'){
      reply=agentJournalTools.formatJournal(agentPlanJournal?.list());
    } else if(command.kind==='clear-journal'){
      reply=agentPlanJournal?.clear()?'已清除执行记录。':'执行记录无法清除。';
    } else if(command.kind==='resume'){
      const r=fullAgentEngine.resume();plan=r.plan;reply=r.ok?'仅预览安全的剩余步骤，不重复已完成操作。\n'+agentPlan.formatPlan(plan):'无法安全续跑（'+r.reason+'）。有副作用或未确认的步骤必须重新查看实际状态后另行规划。';
    } else if(command.kind==='recover-journal'){
      agentWorkflow.cancel();
      const calls=agentPlanJournal?.recovery(command.id);
      if(!calls)reply='此记录没有有效的可恢复只读检查（已完成、过期或存在不确定的操作）。请查看实际状态后重新规划。';
      else{
        const r=proposeForChat('恢复中断计划 '+command.id+'（只读检查，不重放操作）',calls,{source:'journal-recovery'});
        plan=r.plan;reply=r.ok?'仅重新预览未确认的只读检查，不重放已完成动作。\n'+agentPlan.formatPlan(plan):'暂时无法恢复：'+r.reason;
        if(r.ok)journalRecoveryParent={planId:plan.id,parentId:command.id};
      }    } else if(command.kind==='confirm'){
      if(companionBusyRequest?.requestId===requestId)companionBusyRequest.planExecuting=true;
      phase('thinking','正在依次执行已确认计划');
      const r=await fullAgentEngine.confirm(command.id,{signal:controller.signal});
      plan=r.plan;reply=plan?agentPlan.formatPlan(plan):'计划不可执行（'+r.reason+'），请查看或重新规划。';
      if(plan&&journalRecoveryParent&&plan.id===journalRecoveryParent.planId&&plan.state==='completed'){
        if(agentPlanJournal?.consumeRecovery(journalRecoveryParent.parentId))journalRecoveryParent=null;
      }
      if(plan?.receipts?.some(x=>x.tool==='file-search'&&x.status==='completed')){
        const search=agentReadSession.getSearch(agentWorkspace.scope());if(search)fileSearchChoices=search.matches.map((m,i)=>({index:i+1,relative:m.relative,token:search.token}));
      }
      const observed=agentWorkflow.observePlan(plan,agentReadSession.get(agentWorkflow.status()?.sourceKind||'web'),agentWorkspace.scope());
      if(observed){workflowResult=observed;reply+='\n\n'+agentWorkflowTools.formatWorkflow(observed);}
    } else if(command.kind==='memory-propose'){
      fullAgentEngine.cancel();agentWorkflow.cancel();phase('thinking','正在查找相关记忆');
      const result=await planFromMemory(command.goal,{signal:controller.signal});
      if(controller.signal.aborted)return {ok:true,requestId,reply:'',aborted:true,source:'local',route:'aborted',actions:[]};
      if(result.ok){
        const r=proposeForChat(command.goal,result.calls,{source:result.source});plan=r.plan;source=result.source;
        reply=r.ok?'参考本地记忆'+(source==='memory-model'?'（已单次授权模型）':'（离线）')+'：\n'+result.entries.map(e=>'- '+e.text).join('\n')+'\n\n'+agentPlan.formatPlan(plan):'无法安全规划：'+r.reason;
      }else{
        const reasons={'invalid-goal':'请输入「用记忆规划：任务」（不含凭据，最多 500 字）。','memory-unavailable':'本地记忆不可用。','no-relevant-memory':'没有找到相关的明确记忆，可以先输入「记住：……」。','ambiguous-preference':'有冲突的音量偏好或未保存明确百分比，请先确认具体值。','model-not-configured':'相关记忆已在本地找到，但此任务需要配置 AI 模型，未发送内容。','not-approved':'已取消，未发送记忆。','context-changed':'记忆或模型设置已变化，未发送，请重新确认。','invalid-plan':'模型未生成有效计划。','model-failed':'模型暂时不可用。'};
        reply=reasons[result.reason]||'未生成记忆计划。';
      }
    } else {
      agentWorkflow.cancel();phase('thinking','正在拆解目标');
      let calls=agentCapabilities.localPlan(command.goal),source='local';
      if(!calls&&settings.companionAiEnabled&&companionRouter&&companionEffectiveConfig().configured){
        // Only the explicit user goal is sent to the configured model. Local tool
        // results and workspace paths are not given to the model by this planner.
        const result=await companionRouter.complete(companionModelConfig(),{
          messages:[
            {role:'system',content:'你是 Lumi 的有界任务规划器。只提议 1 至 6 个工具步骤，不执行。只输出 JSON，工具与参数示例：'+agentCapabilities.MODEL_SCHEMA+'。播放器查询 query 允许 current,next,queue-count,progress,volume,mode；动作只允许 play,pause,next,prev,volume-set,volume-up,volume-down,focus-start,focus-stop；浏览器打开或网页读取 URL 必须来自用户目标；文件新建仅限授权目录文本，不覆盖并预览完整内容；窗口操作只允许用户目标中明确的已列出唯一窗口标题；仅读控件或切换前台，不点击按钮；应用仅 notepad,calculator。不能编造工作目录，不支持的任务返回 {"steps":[]}。不得生成 shell 或代码执行请求。'},
            {role:'user',content:command.goal},
          ],
          maxTokens:750,temperature:0,stream:false,signal:controller.signal,timeoutMs:15000,
        });
        calls=result?.ok?agentPlan.parseModelPlan(result.text):null;source='model';
      }
      if(controller.signal.aborted)return {ok:true,requestId,reply:'',aborted:true,source:'local',route:'aborted',actions:[]};
      // Invalid proposals replace any earlier pending plan, preventing stale approval.
      const r=proposeForChat(command.goal,calls,{source});
      plan=r.plan;
      reply=r.ok?agentPlan.formatPlan(plan):'当前无法安全拆解完整任务（'+r.reason+'）。可以试试「计划：音量调到70%；现在音量是多少」，「选择工作目录」后「列出工作目录」，或「打开网页 https://example.com/」。未知操作不会执行。';
    }
  }catch{reply='计划或工具暂时无法使用，没有把未确认操作视为完成。';}
  const summary=command.kind==='confirm'?(plan?.state==='completed'?'计划已完成':'计划执行已停止'):(command.kind==='propose'||command.kind==='memory-propose')?(plan?'计划已准备，等待确认':'无法安全规划'):command.kind==='choose-root'?'工作目录授权处理完成':'智能体任务已处理';
  publishAgentOverview();
  phase('done',summary);petSay(summary,'idle',true);
  if(command.kind==='confirm' && plan?.state==='completed' && !controller.signal.aborted)
    sendToPet('pet:motion-event',{ kind: 'plan-complete', steps: Array.isArray(plan.steps)?plan.steps.length:1, id:plan.id });
  return {ok:true,requestId,reply,summary,source,route,name:companionDisplayName(),mood:'idle',action:'none',args:{},actions:[],actionReceipts:[],sources:[],reasoning:'',plan:plan||null,webLinkChoices,fileSearchChoices,workflow:workflowResult,streamed:false,aborted:controller.signal.aborted};
}

const agentMusicSearch=require('./renderer/agent-music-search');
let songSelection=null;
async function discoverMusicPages(query,signal){
  if(!settings.webSearchEnabled)return agentMusicSearch.discoveryOutcome(false,[]);
  if(typeof query!=='string'||!query.trim()||query.length>120)return agentMusicSearch.discoveryOutcome(true,[]);
  try{const batch=await Promise.allSettled(agentMusicSearch.catalogQueries(query).map((q,i)=>webSearch.searchWeb(q,{engine:i===0?companionConfig.webSearchEngine:'free',apiKey:i===0?currentSearchKey():'',fetchImpl:i>0&&typeof fetch==='function'?fetch:networkFetch,signal,limit:12,timeoutMs:4500})));return agentMusicSearch.discoveryOutcome(true,batch.map(r=>r.status==='fulfilled'?r.value:{ok:false,reason:'network'}));}catch{return agentMusicSearch.discoveryOutcome(true,[]);}
}
async function handleSongRequest(command,controller,requestId){
  const session=currentChatId(),signal=controller.signal;let choices=[],musicQuery='',reply='',musicResults=[];
  const respond=()=>{const aborted=signal.aborted||currentChatId()!==session;if(aborted)return {ok:true,requestId,reply:'',actions:[],sources:[],aborted:true,streamed:false};sendCompanionPhase('done',{requestId,summary:reply});return {ok:true,requestId,reply,summary:reply,source:'local',route:'local-music-search',name:companionDisplayName(),mood:'idle',action:'none',actions:[],actionReceipts:[],sources:[],musicChoices:choices,musicQuery,musicResults,streamed:false,aborted:false};};
  const play=async item=>{const linked=item.provider==='linked-library',track=linked?linkedMusic.get(item.id):null;if(linked&&!track)return '在线曲库连接已失效，请重新连接。';const r=await agentPlayerBridge.run(linked?'linked-play':'library-play',linked?{track}:{id:item.id},signal);return r.status==='completed'?'已在 Lumi '+(linked?'通过已连接网络曲库':'')+'播放《'+item.title+'》'+(item.artist?' · '+item.artist:'')+'。':'未确认歌曲成功播放，请检查音源或重新选择。';};
  if(command.kind==='link'){songSelection=null;const track=linkedMusic.findLink(command.url);reply=track?await play(track):'这个链接不在已授权并索引的网络文件曲库内。请先连接你的文件曲库；不会从未知网址请求音频。';return respond();}
  if(command.kind==='choose'){const selection=songSelection;songSelection=null;if(!selection||selection.session!==session||selection.expires<Date.now()||selection.token!==command.token||!selection.items[command.index-1]){reply='这组候选已失效，请重新搜歌。';return respond();}reply=await play(selection.items[command.index-1]);return respond();}
  songSelection=null;musicQuery=command.query;const receipt=await agentPlayerBridge.run('library-find',command,signal);if(signal.aborted||currentChatId()!==session)return respond();
  if(receipt.status!=='completed'){reply='无法读取本地曲库，可以手动选择网页搜索来源。';return respond();}
  const {matches:localMatches,total:localTotal,exactId}=receipt.data;if(command.kind==='play'&&exactId){reply=await play(localMatches.find(t=>t.id===exactId));return respond();}
  const linked=linkedMusic.search(command);
  if(command.kind==='play'&&!localMatches.length&&linked.exactId){reply=await play(linked.items.find(t=>t.id===linked.exactId));return respond();}
  const matches=[...localMatches,...linked.items].slice(0,8),total=localTotal+linked.total;
  if(!matches.length){if(settings.webSearchEnabled)sendCompanionPhase('searching',{requestId,summary:'正在查找公开音乐来源'});const discovery=await discoverMusicPages(command.query,signal);musicResults=discovery.results;reply=(linkedMusic.status().connected?'本地及已连接曲库':'本地曲库')+'未找到「'+command.query+'」。'+agentMusicSearch.discoveryMessage(discovery);return respond();}
  let discovery=null;
  if(command.kind==='search'){if(settings.webSearchEnabled)sendCompanionPhase('searching',{requestId,summary:'正在查找公开音乐来源'});discovery=await discoverMusicPages(command.query,signal);musicResults=discovery.results;if(signal.aborted||currentChatId()!==session)return respond();}
  const token=crypto.randomBytes(16).toString('hex');songSelection={session,token,items:matches,expires:Date.now()+5*60*1000};choices=matches.map((t,i)=>({index:i+1,token,title:t.title,artist:t.artist,source:t.provider==='linked-library'?'已连接曲库':'本地'}));reply='本地曲库找到 '+localTotal+' 首'+(linked.ok?'，已连接网络曲库找到 '+linked.total+' 首':'')+'，选择下方歌曲即可播放。'+(discovery?' '+agentMusicSearch.discoveryMessage(discovery,linked.items.length>0):'')+(total>matches.length?'（显示前 '+matches.length+' 首，可缩小关键词。）':'');return respond();
}
const preferenceCapture=require('./lib/agent-preference-capture').createPreferenceCapture({getMemory:()=>agentMemory});
async function askCompanion(text) {
  const rawPlanInput=typeof text==='string'?text.trim().slice(0,1201):'';
  const input = agentPlan.parsePlanControl(rawPlanInput)||agentCapabilities.directGoal(rawPlanInput)||agentWorkflowTools.parseWorkflow(rawPlanInput)||agentWebWatchTools.parseWebWatch(rawPlanInput)||agentFileWatchTools.parseFileWatch(rawPlanInput)||agentMetricTools.parseMetricWatch(rawPlanInput)||agentDailyCapTools.parseDailyCap(rawPlanInput)||agentPresetTools.parsePreset(rawPlanInput)?rawPlanInput:companion.normalizeInput(text);
  if (!input) return { ok: false, error: 'empty', reply: '' };
  const context = companionContext();
  const requestId = ++companionRequestSeq;
  const reading=new Sentences((id,sentence)=>{
    if (controller.signal.aborted||!store?.get('streamSpeech',true)||IS_SNAPSHOT||!petWindowAlive()||
        !petWindow.isVisible()||voicePhaseId||(studio?.busy&&studio.mode!=='wake')||studio?.phase==='speaking'||presence.isSuppressed())return false;
    const plan=companion.resolveVoicePlan({enabled:!!settings.voiceEnabled,text:sentence,maxChars:72,
      hour:new Date().getHours(),dnd:!!settings.dnd,focusing:!!focusTimer?.isEngaged()});
    return !!plan.speak&&sendToPet('studio:sentence',{id,text:plan.text});
  });
  companionBusyRequest?.controller.abort();
  sendToPet('pet:voice-stop',{});
  const controller = new AbortController();
  companionBusyRequest = { requestId, controller };
  try {
    const preciseQuery = parsePlayerQuery(input);
    const playerQuery = preciseQuery || parsePlayerQuery(input.split(/[，,；;？?]/)[0]);
    const noChange = parsePlayerNoChange(input);
    const retiredMotion = companion.isRetiredPetMotion(input);
    const readOnlyTurn = !!(playerQuery||noChange||retiredMotion);
    const songCommand=readOnlyTurn?null:agentMusicSearch.parse(rawPlanInput);if(songCommand)return await handleSongRequest(songCommand,controller,requestId);
    songSelection=null;
    if(!readOnlyTurn){
    // Explicit ordinary preferences are processed locally, not sent to the model.
    const learned=preferenceCapture.handle(input);
    if(learned){if(learned.changed){publishMemoryMutation();}const reply=learned.reply;sendCompanionPhase('done',{requestId,summary:'本地偏好'});return {ok:true,requestId,reply,summary:reply,source:'local',route:'local-preference',memorySuggestion:learned.proposal||null,action:'none',actions:[],actionReceipts:[],sources:[],streamed:false,aborted:false};}
    const motionCommand = require('./renderer/pet-video-actions').parseManual(input);
    if (motionCommand) {
      const payload = setPetActivity(motionCommand, 10500);
      const reply = motionCommand === 'auto' ? '好，恢复待机。' : '好，给你表演' + payload.label + '。';
      return {ok:true,requestId,reply,summary:reply,source:'local',route:'pet-motion',name:companionDisplayName(),mood:'happy',action:'none',actions:[],actionReceipts:[],sources:[],reasoning:'',streamed:false,aborted:false};
    }
    const fullStateReply=handleFullAgentState(input,requestId);
    if(fullStateReply)return fullStateReply;
    if (agentPlan.parsePlanControl(input) || agentCapabilities.directGoal(input) || agentWorkflowTools.parseWorkflow(input)) {
      const planResult = await handleFullAgent(input,controller,requestId);
      if (planResult) return planResult;
    }
    }
    let result = null;
    let queryReceipt = null;
    const memoryCommand = readOnlyTurn?null:parseMemoryCommand(input);
    const taskCommand = readOnlyTurn?null:parseTaskCommand(input);
    try {
      if (retiredMotion) {
        const local=companion.ask(input,context);
        result={reply:local.reply,summary:local.reply,mood:'idle',action:companion.ACTIONS.NONE,actions:[],source:'local',reason:'retired-pet-motion',sources:[]};
      } else if (noChange) {
        const reply=noChange==='question'?'我先保持播放状态不变，你可以继续问我播放器状态。':'好，先不改变播放状态和音量。';
        result={reply,summary:reply,mood:'idle',action:companion.ACTIONS.NONE,actions:[],source:'local',reason:'player-no-change',sources:[]};
      } else if (memoryCommand) {
        // Explicit facts/preferences are local; never send them to a model.
        const memoryResult = !agentMemory ? { ok: false, reason: 'unavailable' }
          : memoryCommand.kind === 'remember' ? agentMemory.remember(memoryCommand.text)
            : memoryCommand.kind === 'forget' ? agentMemory.forgetText(memoryCommand.text)
              : agentMemory.list();
        if (memoryCommand.kind !== 'list' && memoryResult.ok&&memoryResult.reason!=='already-remembered') publishMemoryMutation();
        const reply = formatMemoryResult(memoryCommand, memoryResult);
        result = { reply, summary: memoryResult.ok ? '本地记忆已处理，详情在对话面板。' : '这次没有修改长期记忆。',
          mood: 'idle', action: companion.ACTIONS.NONE, actions: [], source: 'local', reason: 'local-memory', sources: [] };
      } else if (taskCommand) {
        let taskResult = { ok: false, reason: 'unavailable' };
        if (agentTasks) {
          if (taskCommand.kind === 'create') taskResult = agentTasks.create(taskCommand.text, taskCommand.minutes);
          else if (taskCommand.kind === 'create-at') taskResult = agentTasks.createAt(taskCommand.text,taskCommand.dueAt);
          else if (taskCommand.kind === 'cancel') taskResult = agentTasks.cancelText(taskCommand.text);
          else if (taskCommand.kind === 'list') taskResult = agentTasks.list();
          if (taskResult.ok && taskCommand.kind !== 'list') {
            publishAgentTasks();
            runAgentScheduler();
          }
        }
        const reply = formatTaskResult(taskCommand, taskResult);
        result = { reply, summary: taskResult.ok ? '本地提醒已处理，详情在任务面板。' : '这次没有修改提醒。',
          mood: 'idle', action: companion.ACTIONS.NONE, actions: [], source: 'local', reason: 'local-task', sources: [] };
      } else if (playerQuery) {
        // The user asked a read-only player question; keep it entirely local.
        queryReceipt = await agentPlayerBridge.run('query-state', { query: playerQuery }, controller.signal);
        const queryReply = formatPlayerQuery(playerQuery, queryReceipt.status === 'completed' ? queryReceipt.data : null)
          + (preciseQuery ? '' : ' 这次只读取播放器状态，没有执行后续操作。');
        result = { reply: queryReply, mood: 'idle', action: companion.ACTIONS.NONE, actions: [], source: 'local', reason: 'live-player-query', sources: [] };
      } else result = await companion.converse(input, context, {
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
          if(typeof data.content==='string'&&data.content)reading.push(requestId,data.content);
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
    }
    // 降级诊断：把"为什么这次是本地回答"透传给问答卡，绝不静默装傻。
    const effective = companionEffectiveConfig();
    const routeNotice = readOnlyTurn || queryReceipt || memoryCommand || taskCommand || (result.source==='local'&&result.reason==='local'&&result.action&&result.action!==companion.ACTIONS.NONE) ? null : companion.formatRouteNotice({
      source: result.source,
      reason: result.reason,
      status: result.status,
      configured: effective.configured,
      enabled: !!settings.companionAiEnabled,
      presetLabel: effective.label,
    });
    const canEnableAi = !!(routeNotice && routeNotice.action === 'enable-ai');
    // 用户主动停止：保留渲染层已经收到的流式正文，不写历史、不弹气泡、不执行任何动作。
    function abortedAnswer(actionReceipts = []) {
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
        actionReceipts,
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
    if (controller.signal.aborted || result.reason === companion.MODEL_REASONS.ABORTED) {
      return abortedAnswer();
    }
    // 所有动作（包括模型标记提取出来的多条）都再过一遍主进程白名单闸门。
    companionLastRoute = result.reason || '';
    const rawActions = readOnlyTurn ? [] : Array.isArray(result.actions) && result.actions.length
      ? result.actions
      : result.action && result.action !== companion.ACTIONS.NONE
        ? [{ action: result.action, args: result.args }]
        : [];
    const actionReceipts = await companionToolRegistry.executeBatch(rawActions, {
      signal: controller.signal,
      explicitAction: agentTools.explicitLibraryIntent(input) ? companion.ACTIONS.LIBRARY_TIDY : null,
    });
    if (controller.signal.aborted) return abortedAnswer(actionReceipts);
    for(const receipt of actionReceipts)if(receipt.status==='completed')agentHabits?.observe(receipt.action,receipt.args);
    const applied = agentTools.acceptedActions(actionReceipts);
    const executionNotice = agentTools.executionNotice(actionReceipts);
    const unsuccessful = actionReceipts.some((receipt) =>
      receipt.status === agentTools.STATUS.BLOCKED || receipt.status === agentTools.STATUS.FAILED);
    // Do not preserve a model's optimistic "done" claim if dispatch was blocked.
    // For async player dispatch, expose the pending status until a renderer ACK exists.
    const reply = unsuccessful ? executionNotice : executionNotice ? result.reply + '\n\n' + executionNotice : result.reply;
    const summary = executionNotice
      ? companion.summarizeForBubble(executionNotice, 34)
      : result.summary || companion.summarizeForBubble(result.reply, 34);
    if (!readOnlyTurn && !memoryCommand && !taskCommand) companionHistory.push({ role: 'user', content: input }, { role: 'assistant', content: reply });
    if (companionHistory.length > companion.HISTORY_LIMIT * 2) {
      companionHistory = companionHistory.slice(companionHistory.length - companion.HISTORY_LIMIT * 2);
    }
    const sources = Array.isArray(result.sources) ? result.sources.slice(0, 5) : [];
    // done 阶段恢复桌宠默认态；气泡只说说一句摘要，完整答案留在播放器问答卡。
    sendCompanionPhase('done', { requestId, summary, sources: sources.length });
    const spoke=reading.push(requestId,'',true);
    petSay(summary || reply, result.mood, true,spoke);
    return {
      ok: true,
      requestId,
      reply,
      summary,
      mood: result.mood,
      action: applied.length ? applied[0].action : companion.ACTIONS.NONE,
      args: applied.length ? applied[0].args : {},
      actions: applied,
      actionReceipts,
      queryReceipt,
      executionNotice,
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
  } finally {
    if (companionBusyRequest?.requestId === requestId) companionBusyRequest = null;
  }
}

/** 随时取消正在生成的回答（IPC companion:abort）。 */
function abortCompanion() {
  sendToPet('pet:voice-stop',{});
  if (!companionBusyRequest) return { ok: false, reason: 'idle' };
  const { controller, requestId } = companionBusyRequest;
  controller.abort();
  return { ok: true, reason: 'ok', requestId, planPending:companionBusyRequest.planExecuting===true };
}

function cancelMemoryTransfer(){memoryTransferEpoch++;agentMemoryTransfer?.cancel();sendToMain('agent-memory:transfer-clear',{});}
function cancelMemoryEdit(){agentMemoryEditor?.clear();sendToMain('agent-memory:edit-clear',{});}
function publishMemoryMutation(fromEdit=false){
  if(!fromEdit)cancelMemoryEdit();cancelMemoryTransfer();preferenceCapture.clear();
  if(memoryPlanStale()){if(companionBusyRequest?.planExecuting)abortCompanion();fullAgentEngine.cancel();}
  sendToMain('agent-memory:changed',agentMemory.list());publishAgentOverview();
}
function stopAllAgentActivity(){
  songSelection=null;
  chatTaskShelf.clear();preferenceCapture.clear();
  const pause=setAgentAutomationPaused(true);
  const aborted=abortCompanion();connectionTest?.abort();
  fullAgentEngine.cancel();agentWorkflow.cancel();journalRecoveryParent=null;
  agentWorkspace.revoke();agentReadSession.clear();cancelMemoryTransfer();cancelMemoryEdit();revokeEyeTools();sendToMain('agent-eyes:clear',{});
  invalidateVoiceCapture();sendToPet('pet:voice-stop',{});
  agentRoutines?.discard();agentWebWatch?.discard();agentFileWatch?.discard();agentMetricWatch?.discard();agentDailyCap?.discard();
  const suggestionCleared=agentHabits?agentHabits.discardSuggestion():true;
  publishAgentOverview();
  return {ok:true,paused:pause.paused,persisted:pause.persisted,stopping:aborted.ok===true,suggestionCleared,overview:getAgentOverview(),chatSessions:withChatDraft(chatSessionBook?.meta())};
}function clearCompanionHistory() {
  songSelection=null;
  preferenceCapture.clear();cancelMemoryEdit();
  journalRecoveryParent=null;revokeEyeTools();sendToMain('agent-eyes:clear',{});
  agentReadSession.clear();agentWorkflow.cancel();agentWebWatch?.discard();agentFileWatch?.discard();agentMetricWatch?.discard();agentDailyCap?.discard();
  fullAgentEngine.cancel();agentRoutines?.discard();
  abortCompanion();
  companionHistory = [];
  return { ok: true, count: 0 };
}

/** 测试连接：不带任何密钥回显，只返回延迟与归类原因。 */
async function testCompanionConnection(patch) {
  const input = patch && typeof patch === 'object' ? patch : {};
  if(companion.isRetiredPreset(input.preset))return {ok:false,status:0,latencyMs:0,reason:'retired-preset',autoEnabled:false,message:'该模型预设已移除，请选择其他预设'};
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
    enabled: false,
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
 * 切换桌宠动作：静音视频与保留的木鱼、捧杯、待机。
 * durationMs > 0 时自动回到 auto。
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
 * 绝不删除任何用户音乐文件。整理不触发装饰性动画。
 */
async function runLibraryTidy() {
  if (!store) return { ok: false, error: 'store-unavailable', message: '曲库还没准备好，请稍后再试。' };
  let dir = '';
  try {
    dir = coverDir();
  } catch {
    dir = '';
  }
  // 整理保持真实进度反馈，不假装扫地。
  // 曲库整理不再触发扫地动画。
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
    tray.setToolTip('Lumi Music 3.1');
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
      label: '灵动岛悬浮条', type: 'checkbox', checked: islandStatus().visible,
      enabled: islandStatus().state !== 'unavailable',
      click: item => setIslandVisible(item.checked),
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
      label: '桌宠动作',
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
      (lastPlayerState && lastPlayerState.hasTrack ? `Lumi Music 3.1 · ${summary}` : 'Lumi Music 3.1') + focusTip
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
  // Visibility belongs to the native toggle. Ignore stale whole-player saves.
  delete data.islandVisible;
  // 密钥配置由独立 IPC 和系统加密接口管理，播放器的旧快照不能覆盖它。
  delete data.companion;delete data.voiceProvider;
  delete data.__proto__;
  if (Object.hasOwn(data, 'materialTheme')) data.materialTheme = materialTheme.normalize(data.materialTheme);
  // Recording authority is changed only through the explicit settings IPC,
  // never a stale player autosave after switching the voice destination.
  if(data.settings&&typeof data.settings==='object'){data.settings={...data.settings};delete data.settings.voiceInputEnabled;}
  if (data.settings && changeSettings(data.settings)) data.settings = settings;
  else delete data.settings;
  const focusMuteOwned = data.focusMuteOwned === true;
  delete data.focusMuteOwned;
  if (typeof data.muted === 'boolean') {
    if (lastPlayerState.muted !== data.muted && !quiting) {
      lastPlayerState.muted = data.muted;
      sendToPet('player:state', lastPlayerState);
      refreshTrayMenu();
    }
    // 专注自动静音是临时状态，重启时保留用户本来的静音选择。
    if (focusMuteOwned) data.muted = false;
  }
  const saved = store.merge(data);
  if (data.settings && !quiting) {
    applySystemSettings();
    broadcastSystemStatus();
    runAgentScheduler();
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

const {Studio,Sentences,timbres}=require('./lib/voice-studio');
let studio=null;
function voiceRoot(){return app.isPackaged?path.join(ROOT,'../voice'):path.join(ROOT,'..')}
function setupIpc() {
  const isMain=sender=>!!mainWindow&&!mainWindow.isDestroyed()&&sender===mainWindow.webContents;
  const isPet=sender=>petWindowAlive()&&sender===petWindow.webContents;
  const studioRoot=voiceRoot();
  studio=new Studio({
    root:studioRoot,owner:()=>mainWindow&&!mainWindow.isDestroyed()&&mainWindow.webContents,
    allowed:()=>!IS_SNAPSHOT&&!IS_PET_PREVIEW&&!quiting&&!islandBlocked(),
    blocked:()=>!!voicePhaseId,inputEnabled:()=>!!settings.voiceInputEnabled,
    name:()=>normalizeVoiceName(store?.get('voiceOutputName',''))||'',
    record:(id,start)=>{
      if(start){voicePhaseId=id;publishVoicePhase(id,'listening')}
      else publishVoicePhase(id,'done');
    },
    main:sendToMain,pet:sendToPet,island:s=>island?.voice(s),
    islandActive:()=>island?.state==='active',confirm:onIslandCommand
  });
  ipcMain.handle('studio:control',(event,op)=>{
    if(!isMain(event.sender))return {ok:false};
    const status=()=>({...studio.snapshot(),stream:store.get('streamSpeech',true),
      enhanced:store.get('studioASR',true)});
    if(op==='status')return {ok:true,...status()};
    if(['stream-on','stream-off','asr-on','asr-off'].includes(op)){
      const key=op.startsWith('stream')?'streamSpeech':'studioASR';
      const ok=store.set(key,op.endsWith('-on'));
      if(op==='asr-off')studio.cancel();
      if(op==='stream-off')sendToPet('pet:voice-stop',{});
      return {ok:!!ok,...status()};
    }
    if(!['wake','press','release','cancel','confirm','speak','stop'].includes(op))return {ok:false};
    return {ok:!!studio.action(op),...status()};
  });
  ipcMain.on('studio:input',(e,m)=>{if(isMain(e.sender))studio.input(e.sender,m)});
  ipcMain.on('studio:spoken',(e,reason)=>{if(isPet(e.sender))studio.spoken(reason)});
  ipcMain.handle('studio:synth',(e,m)=>{
    if(!isPet(e.sender)||!m||!Number.isSafeInteger(m.token)||IS_SNAPSHOT||quiting)return false;
    if(m.cancel){studio.tts.cancel(m.token);return true}
    const name=store.get('voiceOutputName','');
    if(!studio.cosy||!timbres.includes(name)||islandBlocked()||voicePhaseId||settings.dnd)return false;
    return studio.tts.begin(m.token,m.text,name);
  });

  doubleClickDelay = readWindowsDoubleClickDelay();
  ipcMain.handle('island:status', () => islandStatus());
  ipcMain.handle('island:set', (event, visible) =>
    event.sender === mainWindow?.webContents ? setIslandVisible(visible) : islandStatus());
  ipcMain.on('island:levels', (event, bands) => {
    if (event.sender === mainWindow?.webContents && lastPlayerState.playing) island?.levels(bands);
  });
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
    delete data.companion;delete data.voiceProvider;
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
  ipcMain.handle('appearance:set-material', (event, mode) => {
    if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
      return { material: 'none', nativeRequested: false, supported: false };
    }
    return applyWindowMaterial(mainWindow, materialTheme.modeOf(mode), process.platform, os.release());
  });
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
  // Separate local, explicit AI memory. Only the player settings renderer
  // can list/add/remove records; these methods are not model tools.
  function agentMemoryOwner(event) {
    return mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && agentMemory;
  }
  ipcMain.handle('agent-memory:list', (event) =>
    agentMemoryOwner(event) ? agentMemory.list() : { ok: false, reason: 'unavailable', entries: [] });
  ipcMain.handle('agent-memory:export',(event)=>{
    if(!agentMemoryOwner(event)||!agentMemoryTransfer)return {ok:false,reason:'unavailable'};
    return (async()=>{
      const epoch=++memoryTransferEpoch;agentMemoryTransfer.cancel();
      const selected=IS_SNAPSHOT&&store?.get('snapMemoryTransferProbe',false)?{canceled:false,filePath:path.join(userDir(),'qa-memory-export.json')}:IS_SNAPSHOT?{canceled:true}:await dialog.showSaveDialog(mainWindow,{title:'导出明确记忆到本地明文文件',defaultPath:'Lumi-memory.json',filters:[{name:'Lumi 记忆 JSON',extensions:['json']}]});
      if(selected.canceled||epoch!==memoryTransferEpoch||!agentMemoryOwner(event))return {ok:false,reason:'cancelled'};
      return agentMemoryTransfer.exportTo(selected.filePath);
    })();
  });
  ipcMain.handle('agent-memory:import-preview',async event=>{
    if(!agentMemoryOwner(event)||!agentMemoryTransfer)return {ok:false,reason:'unavailable'};
    const epoch=++memoryTransferEpoch;agentMemoryTransfer.cancel();
    const selected=IS_SNAPSHOT&&store?.get('snapMemoryTransferProbe',false)?{canceled:false,filePaths:[path.join(userDir(),'qa-memory-import.json')]}:IS_SNAPSHOT?{canceled:true}:await dialog.showOpenDialog(mainWindow,{title:'选择 Lumi 记忆导出文件或旧版 agent-memory.json',properties:['openFile'],filters:[{name:'Lumi 记忆 JSON',extensions:['json']}]});
    if(selected.canceled||epoch!==memoryTransferEpoch||!agentMemoryOwner(event))return {ok:false,reason:'cancelled'};
    return agentMemoryTransfer.preview(selected.filePaths[0]);
  });
  ipcMain.handle('agent-memory:import-confirm',(event,id)=>{
    if(!agentMemoryOwner(event)||!agentMemoryTransfer||typeof id!=='string')return {ok:false,reason:'unavailable'};
    const result=agentMemoryTransfer.confirm(id);if(result.ok){publishMemoryMutation();}
    return result;
  });
  ipcMain.handle('agent-memory:import-cancel',event=>{if(!agentMemoryOwner(event))return {ok:false};cancelMemoryTransfer();return {ok:true};});  ipcMain.handle('agent-memory:remember', (event, text) => {
    if (!agentMemoryOwner(event)) return { ok: false, reason: 'unavailable' };
    const result = agentMemory.remember(text);
    if (result.ok&&result.reason!=='already-remembered') publishMemoryMutation();
    return result;
  });
  ipcMain.handle('agent-memory:edit-begin',(event,payload)=>agentMemoryOwner(event)&&agentMemoryEditor?agentMemoryEditor.begin(event.sender,payload):{ok:false,reason:'unavailable'});
  ipcMain.handle('agent-memory:edit-save',(event,payload)=>{
    if(!agentMemoryOwner(event)||!agentMemoryEditor)return {ok:false,reason:'unavailable'};
    const r=agentMemoryEditor.save(event.sender,payload);if(r.ok&&r.reason==='updated')publishMemoryMutation(true);return r;
  });
  ipcMain.handle('agent-memory:edit-cancel',event=>agentMemoryOwner(event)&&agentMemoryEditor?agentMemoryEditor.cancel(event.sender):{ok:false,reason:'unavailable'});
  ipcMain.handle('agent-memory:forget', (event, id) => {
    if (!agentMemoryOwner(event)) return { ok: false, reason: 'unavailable' };
    const result = agentMemory.forgetId(id);
    if (result.ok&&result.reason!=='already-remembered') publishMemoryMutation();
    return result;
  });

  function agentTaskOwner(event) {
    return mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents && agentTasks;
  }
  ipcMain.handle('agent-overview:list',event=>agentTaskOwner(event)?getAgentOverview():{ok:false,rows:[]});
  ipcMain.handle('agent-overview:stop-all',event=>agentTaskOwner(event)?stopAllAgentActivity():{ok:false});  ipcMain.handle('agent-overview:pause',(event,paused)=>{
    if(!agentTaskOwner(event))return {ok:false};
    const result=setAgentAutomationPaused(paused);return {...result,overview:getAgentOverview()};
  });  ipcMain.handle('agent-overview:ack-watch',(event,payload)=>{
    if(!agentTaskOwner(event)||typeof payload?.id!=='string'||!/^[a-z0-9-]{1,40}$/i.test(payload.id))return {ok:false};
    const ok=payload.type==='web'?!!agentWebWatch?.acknowledge(payload.id):payload.type==='file'?!!agentFileWatch?.acknowledge(payload.id):payload.type==='metric'?!!agentMetricWatch?.acknowledge(payload.id):payload.type==='cap'?!!agentDailyCap?.acknowledge(payload.id):false;
    if(ok)publishAgentOverview();
    return {ok,overview:getAgentOverview()};
  });  ipcMain.handle('agent-overview:cancel',(event,payload)=>{
    if(!agentTaskOwner(event)||typeof payload?.id!=='string'||!/^[a-z0-9-]{1,40}$/i.test(payload.id))return {ok:false};
    let ok=false;
    if(payload.type==='web'){ok=!!agentWebWatch?.cancel(payload.id);if(ok&&webWatchActiveId===payload.id)webWatchController?.abort();}
    else if(payload.type==='file')ok=!!agentFileWatch?.cancel(payload.id);
    else if(payload.type==='metric')ok=!!agentMetricWatch?.cancel(payload.id);
    else if(payload.type==='cap'){ok=!!agentDailyCap?.cancel(payload.id);if(ok&&dailyCapActiveId===payload.id)dailyCapController?.abort();}
    else if(payload.type==='routine')ok=!!agentRoutines?.cancel(payload.id);
    if(ok){publishAgentOverview();void runFullAgentScheduler();}
    return {ok,overview:getAgentOverview()};
  });
  ipcMain.handle('agent-tasks:list', (event) =>
    agentTaskOwner(event) ? agentTasks.list() : { ok: false, reason: 'unavailable', tasks: [] });
  ipcMain.handle('agent-tasks:create', (event, payload) => {
    if (!agentTaskOwner(event)) return { ok: false, reason: 'unavailable' };
    const result = agentTasks.create(payload?.text, payload?.minutes);
    if (result.ok) { publishAgentTasks(); runAgentScheduler(); }
    return result;
  });
  ipcMain.handle('agent-tasks:change', (event, payload) => {
    if (!agentTaskOwner(event)) return { ok: false, reason: 'unavailable' };
    const result = agentTasks.change(payload?.id, payload?.status);
    if (result.ok) { publishAgentTasks(); runAgentScheduler(); }
    return result;
  });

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

  const ownerMusic=event=>mainWindow&&!mainWindow.isDestroyed()&&event.sender===mainWindow.webContents;
  ipcMain.handle('linked-music:connect',(event,payload)=>ownerMusic(event)?linkedMusic.connect(payload):{ok:false,reason:'unauthorized'});
  ipcMain.handle('linked-music:disconnect',event=>ownerMusic(event)?linkedMusic.disconnect():{ok:false,reason:'unauthorized'});
  ipcMain.handle('linked-music:status',event=>ownerMusic(event)?linkedMusic.status():{ok:false});
  ipcMain.handle('online:search', async (event, payload) => {if(payload?.source==='linked'){if(!ownerMusic(event))return {ok:false};const query=typeof payload.query==='string'?payload.query.trim().slice(0,120):'';const r=linkedMusic.search({query});return {ok:r.ok,items:r.items,provider:'已连接网络曲库',error:r.ok?'':'请先连接你的授权文件曲库'};}if(payload?.source==='domestic'){if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false};const query=typeof payload.query==='string'?payload.query.trim().slice(0,120):'';const discovery=await discoverMusicPages(query);return {ok:true,...discovery};}return online.search(payload);});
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

  // 本地 .lrc 未命中时可选择普通联网检索。不调用模型编造歌词或时间轴。
  ipcMain.handle('lyrics:fetch', (_e, payload) => fetchLyricsForTrack(payload));
  ipcMain.handle('lyrics:ai-generate', () => lyricsFailure('disabled'));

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
  ipcMain.handle('win:toggle-compact', async (event, target) => {
    if (!mainWindow || mainWindow.isDestroyed() || isMini || event.sender !== mainWindow.webContents || !['compact','wide'].includes(target)) return { cancelled:true };
    // 切紧凑 / 还原宽屏时离开「绿灯铺满态」；从铺满态进紧凑时，
    // lastWideBounds 要记铺满前的尺寸，否则退出紧凑会还原成一屏大小。
    const filledFromBounds = maxedBounds;
    maxedBounds = null;
    suppressBoundsPersist = false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    const cur = mainWindow.getBounds();
    const wantCompact = target === 'compact';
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
  ipcMain.on('agent:player-result', (event, payload) => {
    agentPlayerBridge.receive(event.sender, payload);
  });

  ipcMain.on('player:state', (_e, state) => {
    if (!mainWindow || _e.sender !== mainWindow.webContents) return;
    if (!state || typeof state !== 'object' || Array.isArray(state)) return;
    const previousPlaying = !!(lastPlayerState && lastPlayerState.playing);
    lastPlayerState = state;
    island?.sync();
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
  ipcMain.on('lyrics:update', (event, payload) => {
    if (mainWindow && event.sender === mainWindow.webContents) handleLyricsUpdate(payload);
  });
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
  ipcMain.handle('voice:status', (event) => voiceSession.status(event.sender));
  ipcMain.handle('voice:get-provider',event=>{
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents||!voiceProviderConfig)return {ok:false,reason:'unauthorized'};
    return {ok:true,config:voiceProviderConfig.publicConfig()};
  });
  ipcMain.handle('voice:update-provider',(event,patch)=>{
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents||!voiceProviderConfig)return {ok:false,reason:'unauthorized'};
    invalidateVoiceCapture();
    const r=voiceProviderConfig.update(patch);
    if(r.ok){broadcastSystemStatus();publishAgentOverview();}
    return r;
  });
  ipcMain.handle('voice:begin', (event) => {
    if(studio?.busy)return {ok:false,reason:'busy'};
    const result = voiceSession.begin(event.sender);
    if (result.ok) voicePhaseId = result.id;
    return result;
  });
  ipcMain.handle('voice:recording', (event, id) => {
    if (id !== voicePhaseId || !voiceSession.allowMedia(event.sender, ['audio'])) return false;
    publishVoicePhase(id, 'listening');
    return true;
  });
  ipcMain.handle('voice:transcribe', async (event, payload) => {
    const id = payload?.id;
    if (id === voicePhaseId && voiceSession.allowMedia(event.sender, ['audio'])) publishVoicePhase(id, 'transcribing');
    const result = await voiceSession.transcribe(event.sender, payload);
    publishVoicePhase(id, result.ok ? 'done' : 'error');
    return result;
  });
  ipcMain.handle('voice:cancel', (event, id) => {
    if (voiceSession.cancel(event.sender, id)) { publishVoicePhase(id, 'cancelled'); return true; }
    return false;
  });
  ipcMain.handle('agent-eyes:list',(event)=>{if(mainWindow&&!mainWindow.isDestroyed()&&event.sender===mainWindow.webContents)eyeOcrPreview.clear();return IS_SNAPSHOT&&(store?.get('snapEyesUIProbe',false)||store?.get('snapCrossAppUIProbe',false)||checkboxSnapshot()||ocrSnapshot())&&mainWindow&&event.sender===mainWindow.webContents?{ok:true,windows:[{id:'window:qa:0',name:'合成测试窗口（未捕获）'}]}:eyeGate.list(event.sender);});
  ipcMain.handle('agent-eyes:authorize',(event,id)=>{const result=eyeGate.authorize(event.sender,id);if(!result.ok)return result;const previewToken=eyeOcrPreview.start(event.sender,id);return {...result,previewToken};});
  ipcMain.handle('agent-eyes:revoke',(event)=>{if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false};revokeEyeTools();sendToMain('agent-eyes:clear',{});return {ok:true};});
  // Internal one-shot release has identical revocation but no echo notification.
  // Echoing clear -> renderer close -> revoke repeatedly closed new observations.
  ipcMain.handle('agent-eyes:release',(event,previewToken)=>{if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false};revokeEyeTools(event.sender,previewToken);return {ok:true};});
  ipcMain.handle('agent-eyes:ocr',(event,payload)=>IS_SNAPSHOT&&!ocrSnapshot()?{ok:false,reason:'unavailable'}:eyeOcrPreview.run(event.sender,payload));
  ipcMain.handle('agent-eyes:ocr-copy',(event,token)=>IS_SNAPSHOT&&!ocrSnapshot()?{ok:false,reason:'unavailable'}:eyeOcrPreview.copyResult(event.sender,token));
  ipcMain.handle('agent-eyes:ocr-analysis-prepare',(event,payload)=>IS_SNAPSHOT&&!ocrAnalysisSnapshot()?{ok:false,reason:'unavailable'}:eyeOcrAnalysis.prepare(event.sender,payload));
  ipcMain.handle('agent-eyes:ocr-analysis-send',(event,id)=>IS_SNAPSHOT&&!ocrAnalysisSnapshot()?{ok:false,reason:'unavailable'}:eyeOcrAnalysis.send(event.sender,id));
  ipcMain.handle('agent-eyes:ocr-analysis-cancel',event=>eyeOcrAnalysis.cancel(event.sender));
  ipcMain.handle('agent-eyes:ocr-clear',event=>{if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false};eyeOcrPreview.clear();return {ok:true};});
  ipcMain.handle('agent-eyes:analyze',analyzeEyeSnapshot);
  ipcMain.handle('agent-eyes:inspect',(event,id)=>runDirectWindow('inspect',event,id));
  ipcMain.handle('agent-eyes:focus',(event,id)=>runDirectWindow('focus',event,id));
  ipcMain.handle('agent-eyes:select-tab',selectDirectTab);
  ipcMain.handle('agent-eyes:clear-controls',event=>{if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false};eyeControlsCache=null;eyeWindowController?.abort();eyeOcrPreview.clear();return {ok:true};});
  ipcMain.handle('agent-eyes:set-checkbox',(event,payload)=>checkboxAction.execute(event.sender,payload));
  ipcMain.handle('companion:ask', async (event, text, displayText) => {
    if (!mainWindow || mainWindow.isDestroyed()) return {ok:false,error:'player-unavailable',action:'none',actionReceipts:[{status:'failed',reason:'player-unavailable'}],reply:'指令未能执行：播放器不可用。'};
    if (event.sender !== mainWindow.webContents) return {ok:false,error:'unauthorized'};
    if(chatSessionMutation)return {ok:false,error:'session-changing',reply:'正在切换会话，请稍后再试。'};
    const sessionId=chatSessionBook?.meta().activeId;
    const result=await askCompanion(text);
    if(result?.ok&&sessionId&&result.requestId===companionRequestSeq){
      const ordinary=!result.aborted&&!result.plan&&!result.workflow&&!result.memorySuggestion&&!result.queryReceipt&&!(result.actionReceipts?.length)&&(!result.action||result.action==='none')&&['local','ok'].includes(result.route);
      chatSessionBook.record(sessionId,{question:text,display:displayText,reply:result.reply||'回答已停止。',sources:result.sources,plain:!ordinary,notice:result.routeNotice?.message,ordinary,aborted:result.aborted});
      result.chatSessions=withChatDraft(chatSessionBook.meta());
    }
    return result;
  });
  ipcMain.handle('companion:abort', () => abortCompanion());
  ipcMain.on('pet:voice-state',(event,payload)=>{
    if(!petWindowAlive()||event.sender!==petWindow.webContents||!['queued','speaking','idle'].includes(payload?.state))return;
    sendToMain('companion:voice-state',{state:payload.state});
  });
  ipcMain.handle('voice-output:get-preference',event=>{
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,reason:'unauthorized'};
    return {ok:true,name:normalizeVoiceName(store?.get('voiceOutputName',''))||''};
  });
  ipcMain.handle('voice-output:set-preference',(event,name)=>{
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,reason:'unauthorized'};
    const clean=normalizeVoiceName(name);
    if(clean===null)return {ok:false,reason:'invalid-name'};
    if(!store)return {ok:false,reason:'store-unavailable'};
    const previous=store.get('voiceOutputName');
    if(!store.set('voiceOutputName',clean)){
      if(previous===undefined)delete store.data.voiceOutputName;else store.data.voiceOutputName=previous;
      return {ok:false,reason:'save-failed'};
    }
    broadcastPetSettings();
    studio?.emit();
    return {ok:true,name:clean};
  });
  let auditionRequest=0;
  ipcMain.handle('voice-output:preview',event=>{
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false,reason:'unauthorized'};
    const policy=voicePreviewPolicy({isSnapshot:IS_SNAPSHOT,hidden:!petWindowAlive()||!petWindow.isVisible(),suppressed:presence.isSuppressed(),recording:!!voicePhaseId,focusing:!!focusTimer?.isEngaged(),dnd:!!settings.dnd,hour:new Date().getHours()});
    if(!policy.ok)return policy;
    const id=++auditionRequest;
    return {ok:sendToPet('pet:voice-preview',{id,name:normalizeVoiceName(store?.get('voiceOutputName',''))||''}),id,reason:'requested'};
  });
  ipcMain.on('pet:voice-preview-result',(event,payload)=>{
    if(!petWindowAlive()||event.sender!==petWindow.webContents||payload?.id!==auditionRequest||!['started','suppressed','unavailable'].includes(payload?.reason))return;
    sendToMain('voice-output:preview-result',{id:payload.id,reason:payload.reason});
  });
  ipcMain.handle('companion:stop-speech',event=>{
    if(!mainWindow||mainWindow.isDestroyed()||event.sender!==mainWindow.webContents)return {ok:false};
    return {ok:sendToPet('pet:voice-stop',{})};
  });
  const chatOwner=event=>!!mainWindow&&!mainWindow.isDestroyed()&&event.sender===mainWindow.webContents&&!!chatSessionBook;
  ipcMain.handle('companion:clear-history',event=>{
    if(!chatOwner(event)||companionBusyRequest||chatSessionMutation)return {ok:false,reason:'busy-or-unauthorized'};
    const id=currentChatId(),result=chatSessionBook.clearActive();if(result.ok){chatTaskShelf.discard(id);clearCompanionHistory();publishAgentOverview();}return withChatDraft(result);
  });
  ipcMain.handle('chat-sessions:list',event=>chatOwner(event)?withChatDraft(chatSessionBook.snapshot()):{ok:false,reason:'unauthorized'});
  ipcMain.handle('chat-sessions:new',event=>{
    if(!chatOwner(event)||companionBusyRequest||chatSessionMutation)return {ok:false,reason:'busy-or-unauthorized'};
    const previous=chatSessionBook.meta().activeId,result=chatSessionBook.create();
    if(result.ok&&result.activeId!==previous){parkPreviousChat(previous);clearCompanionHistory();publishAgentOverview();}
    else if(result.ok){revokeEyeTools();sendToMain('agent-eyes:clear',{});cancelMemoryEdit();}
    return withChatDraft(result);
  });
  ipcMain.handle('chat-sessions:select',(event,id)=>{
    if(!chatOwner(event)||companionBusyRequest||chatSessionMutation)return {ok:false,reason:'busy-or-unauthorized'};
    const previous=chatSessionBook.meta().activeId,result=chatSessionBook.select(id);
    if(result.ok&&result.activeId!==previous){parkPreviousChat(previous);clearCompanionHistory();companionHistory=chatSessionBook.context();publishAgentOverview();}
    return withChatDraft(result);
  });
  async function confirmChatChange(event,title,message,detail){
    if(IS_SNAPSHOT&&store?.get('snapSessionBookProbe',false))return qaChatConsent===true;
    const r=await dialog.showMessageBox(mainWindow,{type:'question',title,message,detail,buttons:['取消','确认'],defaultId:0,cancelId:0,noLink:true});
    return r.response===1&&chatOwner(event)&&!companionBusyRequest;
  }
  ipcMain.handle('chat-sessions:persistence',async(event,enabled)=>{
    if(!chatOwner(event)||companionBusyRequest||chatSessionMutation||typeof enabled!=='boolean')return {ok:false,reason:'busy-or-unauthorized'};
    chatSessionMutation=true;
    try{
      const confirmed=await confirmChatChange(event,'聊天历史',enabled?'将普通聊天记录加密保存在本机？':'关闭本地历史并删除已保存的聊天历史？',enabled?'保存当前与以后普通对话。任务回执、敏感内容不写入聊天历史；选择会话再发送新消息时，最近普通对话按当前模型配置作为上下文。':'只清除加密聊天历史文件，当前运行中的会话可继续查看，不删除记忆与任务。');
      return withChatDraft(confirmed?chatSessionBook.persistence(enabled):{...chatSessionBook.meta(),ok:false,reason:'cancelled'});
    }catch{return {ok:false,reason:'unavailable'};}finally{chatSessionMutation=false;}
  });
  ipcMain.handle('chat-sessions:delete',async(event,id)=>{
    if(!chatOwner(event)||companionBusyRequest||chatSessionMutation||id!==chatSessionBook.meta().activeId)return {ok:false,reason:'busy-or-unauthorized'};
    chatSessionMutation=true;
    try{
      if(!(await confirmChatChange(event,'删除会话','删除当前会话的聊天记录？','只删除这一会话历史，不撤销已完成操作、不删除长期记忆或定时提醒。')))return {...chatSessionBook.meta(),ok:false,reason:'cancelled'};
      if(chatSessionBook.meta().activeId!==id)return {ok:false,reason:'session-changed'};
      const result=chatSessionBook.deleteActive(id);if(result.ok){chatTaskShelf.discard(id);clearCompanionHistory();publishAgentOverview();}return withChatDraft(result);
    }catch{return {ok:false,reason:'unavailable'};}finally{chatSessionMutation=false;}
  });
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

      { label: '桌宠动作', submenu: petActivityMenuItems() },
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

  ipcMain.on('pet:drag-start', (event) => {
    if (!petWindowAlive()||event.sender!==petWindow.webContents||petDrag) return;
    // 重新开始拖拽要立刻取消尚未跑完的惯性滑行。
    stopPetGlide();
    // 包 B：用户开始拖拽，巡航立刻让路（渲染层还会再发一次 pet:patrol-pause）。
    pausePetPatrol(petPatrol.YIELD_REASONS.POINTER);
    const b = petWindow.getBounds();
    const p = screen.getCursorScreenPoint();
    const at = Date.now();
    // On fractional display scaling Electron's measured bounds may already
    // include rounding; never feed that rounding back into each SetBounds.
    const size=IS_PET_PREVIEW?PET_PREVIEW_SIZE:PET_SIZE;
    petDrag={tracker:petPhysics.createDragTracker({...b,...size},p,at)};
    startPetDragFrames();
  });

  ipcMain.on('pet:drag-end', (event,result) => {
    if(!petWindowAlive()){cancelPetDrag();return;}
    if(event.sender!==petWindow.webContents||!petDrag)return;
    const cancelled=result?.cancelled===true;
    if(!cancelled)applyPetDragFrame(); // flush the last cursor position before release
    const b=petWindow.getBounds(),velocity=petDrag.tracker.velocity();
    cancelPetDrag();store.set('petPos',{x:b.x,y:b.y});
    if(!cancelled)startPetGlide(velocity);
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

  // Opt-in isolated developer probe: exercise the actual renderer → main
  // → renderer Agent ACK path without media or AI service requests.
  // Isolated end-to-end task-planning probe through the actual renderer IPC.
  const petAutoProbe=store.get('snapPetAutoProbe','');
  if(['music','focus','plan-short','plan-long'].includes(petAutoProbe)){
    try{
      const expected={music:'dance',focus:'kungfu','plan-short':'sword_dance','plan-long':'sword_flight'}[petAutoProbe];
      if(petAutoProbe==='music'){
        // Probe the real listener, including any in-flight idle prop. Keep the
        // director and the ordinary interruption/quiet gates enabled.
        const petReady=await petWindow.webContents.executeJavaScript(
          '!!(window.lumiPetVideo && window.lumiMotion?.allowsAutomaticVideo && window.lumiPetPhase5)');
        if(!petReady)throw Error('pet listener not ready');
        sendToPet('player:state',{playing:false,hasTrack:true,title:'Synthetic visual fixture'});
        await wait(100);
        sendToPet('player:state',{playing:true,hasTrack:true,title:'Synthetic visual fixture'});
      }else if(petAutoProbe==='focus'){
        focusTimer.setConfig({notifyOnComplete:false,breakMinutes:0});
        focusTimer.start({minutes:1,now:Date.now()-61000});broadcastFocusState('start');
        await wait(150);focusTick();
      }else{
        const ask=async q=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(q)+')');
        const steps=petAutoProbe==='plan-short'?'计划：音量调到40%；现在音量是多少':'计划：音量调到40%；现在音量是多少；音量调到45%';
        const proposal=await ask(steps);
        if(proposal.plan?.steps?.length!==(petAutoProbe==='plan-short'?2:3))throw Error('wrong plan size');
        const outcome=await ask('确认计划 '+proposal.plan.id);
        if(outcome.plan?.state!=='completed')throw Error('fixture plan did not complete');
      }
      let detail=null;
      for(let i=0;i<130;i++){
        await wait(100);
        detail=await petWindow.webContents.executeJavaScript('window.lumiPetVideo?.getState()');
        if(detail?.playing)break;
      }
      if(detail?.family!==expected||detail?.manual!==false||!detail.playing){
        const gates=await petWindow.webContents.executeJavaScript(`(()=>{
          const p=window.lumiPetPhase5?.getState(), video=document.getElementById('petActionVideo');
          return {playing:p?.playing,hidden:document.hidden,night:window.lumiPetPhase6?.isNightMode(),
            dnd:p?.suppressDnd,focus:p?.suppressFocus,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches,
            activity:window.lumiMotion?.getActivity()?.activity,ready:video?.readyState,error:video?.error?.code};
        })()`).catch(()=>null);
        throw Error('automatic event missing '+JSON.stringify({detail,gates}));
      }
      if(petAutoProbe==='music'){
        sendToPet('player:state',{playing:false,hasTrack:true,title:'Synthetic visual fixture'});
        let released=false;
        for(let i=0;i<20&&!released;i++){
          await wait(50);
          released=await petWindow.webContents.executeJavaScript(
            '!lumiPetPhase5.getState().playing && !lumiPetVideo.getState() && !document.body.classList.contains("video-action-active")');
        }
        if(!released)throw Error('automatic dance did not stop on pause');
      }
      console.log('[snapshot] pet-auto '+JSON.stringify({test:petAutoProbe,detail}));
      app.exit(0);return;
    }catch(error){console.error('[snapshot] pet-auto failed',petAutoProbe,error?.message||'unknown');app.exit(1);return;}
  }

  if(ocrAnalysisSnapshot()){
    try{
      const owner=mainWindow.webContents;
      const wait=ms=>new Promise(r=>setTimeout(r,ms));
      async function fixture(){
        await owner.executeJavaScript('showEyesPanel()');
        const id='window:qa-ocr:0',token=eyeOcrPreview.start(owner,id);
        if(!token||!eyeOcrPreview.consumed(owner,id)||!eyeOcrPreview.release(owner,token))throw Error('fixture ticket');
        return owner.executeJavaScript(`(async()=>{const canvas=document.createElement('canvas');canvas.width=30;canvas.height=30;const img=document.getElementById('agentEyesPreview');img.src=canvas.toDataURL('image/png');img.hidden=false;showEyeOcr(${JSON.stringify(token)});document.getElementById('agentEyesOcrLang').value='zh-Hans-CN';await recognizeEyePreview();return !document.getElementById('agentOcrAnalysis').hidden;})()`);
      }
      const originalChat=currentChatId();
      chatSessionBook.record(originalChat,{question:'synthetic prior chat',reply:'PRIVATE CHAT CONTEXT',ordinary:true});
      const visible=await fixture();
      const review=await owner.executeJavaScript(`(async()=>{const el=document.getElementById('agentEyesOcrText'),s=window.getSelection(),range=document.createRange();range.setStart(el.firstChild,0);range.setEnd(el.firstChild,el.textContent.indexOf('\\n'));s.removeAllRanges();s.addRange(range);captureOcrSelection();document.getElementById('agentOcrQuestion').value='概括';await reviewOcrAnalysis('selection');return {shown:!document.getElementById('agentOcrReview').hidden,exact:document.getElementById('agentOcrReviewedText').value==='合成文本 Synthetic excerpt 123',destination:document.getElementById('agentOcrDestination').textContent.includes('deepseek-chat'),id:ocrAnalysisId};})()`);
      const noBefore=qaOcrRequests.length===0;
      const oldId=review.id;
      await owner.executeJavaScript("reviewOcrAnalysis('all')");
      const replaced=await owner.executeJavaScript('window.lumi.eyesOcrAnalysisSend('+JSON.stringify(oldId)+')');
      const replacedId=await owner.executeJavaScript('ocrAnalysisId');
      await owner.executeJavaScript('newCompanionChat()');
      const switched=await owner.executeJavaScript('window.lumi.eyesOcrAnalysisSend('+JSON.stringify(replacedId)+')');
      const zeroWithout=qaOcrRequests.length===0&&currentChatId()!==originalChat;
      await fixture();
      await owner.executeJavaScript(`(async()=>{const el=document.getElementById('agentEyesOcrText'),s=window.getSelection(),range=document.createRange();range.setStart(el.firstChild,0);range.setEnd(el.firstChild,el.textContent.indexOf('\\n'));s.removeAllRanges();s.addRange(range);captureOcrSelection();document.getElementById('agentOcrQuestion').value='概括';await reviewOcrAnalysis('selection');})()`);
      const answer=await owner.executeJavaScript(`(async()=>{await Promise.all([sendOcrAnalysis(),sendOcrAnalysis()]);return document.getElementById('agentOcrAnswer').value==='合成分析建议'&&!document.getElementById('agentOcrResult').hidden;})()`);
      const first=qaOcrRequests[0],body=first?.body;
      const exactlyOne=qaOcrRequests.length===1,exactRequest=first?.redirect==='error'&&body?.messages?.length===2&&JSON.stringify(JSON.parse(body.messages[1].content))===JSON.stringify({question:'概括',ocrText:'合成文本 Synthetic excerpt 123'})&&!JSON.stringify(body).includes('PRIVATE WINDOW')&&!JSON.stringify(body).includes('PRIVATE CHAT CONTEXT')&&!JSON.stringify(body).includes('image_url')&&!body.tools&&!body.enable_search;
      await fixture();await owner.executeJavaScript("reviewOcrAnalysis('all')");const clearedId=await owner.executeJavaScript('ocrAnalysisId');await owner.executeJavaScript('clearEyeOcr()');const cleared=await owner.executeJavaScript('window.lumi.eyesOcrAnalysisSend('+JSON.stringify(clearedId)+')');
      const noAfterClear=qaOcrRequests.length===1;
      await fixture();await owner.executeJavaScript("reviewOcrAnalysis('all')");qaOcrResponseMode='pending';const late=owner.executeJavaScript('sendOcrAnalysis()');for(let i=0;i<100&&!qaOcrRelease;i++)await wait(15);if(!qaOcrRelease)throw Error('pending fixture');
      await owner.executeJavaScript('newCompanionChat()');qaOcrRelease();await late;const lateDiscarded=await owner.executeJavaScript("document.getElementById('agentOcrAnswer').value===''&&document.getElementById('agentOcrResult').hidden");
      await fixture();await owner.executeJavaScript("reviewOcrAnalysis('all')");qaOcrResponseMode='timeout';const timeoutId=await owner.executeJavaScript('ocrAnalysisId');await owner.executeJavaScript('sendOcrAnalysis()');const replay=await owner.executeJavaScript('window.lumi.eyesOcrAnalysisSend('+JSON.stringify(timeoutId)+')');const noRetry=qaOcrRequests.length===3&&!replay.ok;
      const checks={visible,reviewShown:review.shown,reviewExact:review.exact,destination:review.destination,noBefore,replaced:!replaced.ok,switched:!switched.ok,zeroWithout,answer,exactlyOne,exactRequest,cleared:!cleared.ok,noAfterClear,lateDiscarded,noRetry,modelDisabled:!settings.companionAiEnabled};
      if(Object.values(checks).some(x=>x!==true))throw Error('OCR text analysis '+JSON.stringify(checks));
      console.log('[snapshot] ocr-text-analysis '+JSON.stringify({...checks,realNetwork:false,realWindow:false}));app.exit(0);return;
    }catch(error){console.error('[snapshot] ocr-text-analysis failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapOcrUIProbe',false)===true){
    try{
      await mainWindow.webContents.executeJavaScript('showEyesPanel()');
      const owner=mainWindow.webContents,id='window:qa-ocr:0',token=eyeOcrPreview.start(owner,id);
      if(!token||!eyeOcrPreview.consumed(owner,id)||!eyeOcrPreview.release(owner,token))throw Error('fixture ticket');
      const view=await owner.executeJavaScript("(async()=>{const canvas=document.createElement('canvas');canvas.width=900;canvas.height=200;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,900,200);ctx.font='60px Arial';ctx.fillStyle='#111';ctx.fillText('LUMI LOCAL OCR 123',36,110);const img=document.getElementById('agentEyesPreview');img.src=canvas.toDataURL('image/png');img.hidden=false;showEyeOcr(TOKEN);document.getElementById('agentEyesOcrLang').value='en-US';const before=!document.getElementById('agentEyesOcrPanel').hidden&&!document.getElementById('agentEyesOcr').disabled&&document.getElementById('agentEyesOcrCopy').hidden;await recognizeEyePreview();const text=document.getElementById('agentEyesOcrText').textContent;const visible=!document.getElementById('agentEyesOcrText').hidden&&!document.getElementById('agentEyesOcrCopy').hidden;return {before,visible,recognized:text.includes('LUMI')&&text.includes('123')};})()".replace('TOKEN',JSON.stringify(token)));
      const notCopied=qaOcrCopied==='';
      await owner.executeJavaScript('copyEyeOcr()');
      const copied=qaOcrCopied.includes('LUMI')&&qaOcrCopied.includes('123');
      await owner.executeJavaScript('closeEyesPanel()');
      const cleared=await owner.executeJavaScript('document.getElementById("agentEyesOcrText").textContent===""&&document.getElementById("agentEyesOcrPanel").hidden');
      const noOldCopy=await owner.executeJavaScript('window.lumi.eyesOcrCopy('+JSON.stringify(token)+')');
      if(!Object.values(view).every(Boolean)||!notCopied||!copied||!cleared||noOldCopy.ok)throw Error('local OCR UI '+JSON.stringify({view,notCopied,copied,cleared,noOldCopy}));
      console.log('[snapshot] local-ocr-ui '+JSON.stringify({view,notCopied,copied,cleared,oldCopyBlocked:!noOldCopy.ok,network:false,realClipboard:false}));app.exit(0);return;
    }catch(error){console.error('[snapshot] local-ocr-ui failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapChatContinuityProbe',false)===true){
    try{
      const result=await mainWindow.webContents.executeJavaScript("(async()=>{const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));openCompanionBar();for(let i=0;i<100&&!phase7.chatMeta;i++)await wait(20);\n const first=phase7.chatMeta.activeId;\n await submitCompanionText('计划：音量调到45%；现在音量是多少');const original=phase7.lastResult?.plan;const initial=original?.state==='awaiting-confirmation'&&original.receipts.length===0;\n await newCompanionChat();const second=phase7.chatMeta.activeId;const noShelfHere=!phase7.chatMeta.parked&&$('companionSessionResume').hidden;\n await submitCompanionText('确认计划 '+original.id);const crossDenied=phase7.lastResult?.reply.includes('当前会话')&&!phase7.lastResult?.plan;\n const before=(await lumi.companionAsk('现在音量是多少')).queryReceipt?.data?.volume;await manageChatSession('select',first);\n const parked=phase7.chatMeta.parked?.count===2&&!$('companionSessionResume').hidden&&!$('companionHistory').querySelector('button');\n $('companionSessionResume').click();for(let i=0;i<150&&phase7.sending;i++)await wait(20);\n const next=phase7.lastResult?.plan;const refreshed=next?.state==='awaiting-confirmation'&&next.id!==original.id&&!phase7.chatMeta.parked&&next.steps.length===2;\n await submitCompanionText('确认计划 '+original.id);const stale=phase7.lastResult?.reply.includes('不可执行');\n const still=(await lumi.companionAsk('现在音量是多少')).queryReceipt?.data?.volume;\n await submitCompanionText('确认计划 '+next.id);const done=phase7.lastResult?.plan?.state==='completed';const after=(await lumi.companionAsk('现在音量是多少')).queryReceipt?.data?.volume;\n await submitCompanionText('计划：读取网页 https://example.com/qa-page');const web=phase7.lastResult?.plan;await manageChatSession('select',second);await manageChatSession('select',first);const externalNotParked=!phase7.chatMeta.parked&&$('companionSessionResume').hidden;\n return {initial,noShelfHere,crossDenied,parked,refreshed,stale,done,externalNotParked,unchangedBefore:before===60&&still===60,after:after===45,webWasPending:web?.state==='awaiting-confirmation'};})()");
      if(Object.values(result).some(v=>v!==true)||settings.companionAiEnabled||settings.voiceEnabled||settings.voiceInputEnabled)throw Error('cross-chat task continuity '+JSON.stringify(result));
      console.log('[snapshot] chat-continuity '+JSON.stringify(result));app.exit(0);return;
    }catch(error){console.error('[snapshot] chat-continuity failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapSessionBookProbe',false)===true){
    try{
      qaChatConsent=true;
      const file=path.join(userDir(),'chat-sessions.enc.json'),exists=fs.existsSync(file);
      if(store.get('snapSessionBookRestore',false)===true){
        const startupContextEmpty=companionHistory.length===0;
        const view=await mainWindow.webContents.executeJavaScript("(async()=>{const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));openCompanionBar();for(let i=0;i<100&&!phase7.chatMeta;i++)await wait(20);\n const first=phase7.chatMeta.sessions.find(s=>s.title==='你好');const second=phase7.chatMeta.sessions.find(s=>s.title==='今天聊聊天气');\n const empty=phase7.chatMeta.enabled&&phase7.chatMeta.activeId!==first?.id&&!phase7.lastQuestion&&$('companionHistory').children.length===0;\n if(!first||!second)return {empty,found:false};\n await manageChatSession('select',second.id);\n const restored=$('companionHistory').children.length===1&&$('companionHistory').textContent.includes('今天聊聊天气')&&!$('companionHistory').textContent.includes('计划：')&&!$('companionHistory').querySelector('button');\n await manageChatSession('select',first.id);const restoredFirst=$('companionHistory').textContent.includes('你好')&&!$('companionHistory').textContent.includes('今天聊聊天气');\n await manageChatSession('delete');const deleted=!phase7.chatMeta.sessions.some(s=>s.id===first.id)&&phase7.chatMeta.sessions.some(s=>s.id===second.id);\n await manageChatSession('persist',false);const disabled=!phase7.chatMeta.enabled&&!phase7.chatMeta.error;\n return {empty,found:true,restored,restoredFirst,deleted,disabled};})()");
        if(!startupContextEmpty||Object.values(view).some(v=>v!==true)||fs.existsSync(file))throw Error('chat restore '+JSON.stringify(view));
        console.log('[snapshot] session-book-restore '+JSON.stringify({view,startupContextEmpty,fileRemoved:true}));app.exit(0);return;
      }
      if(exists)throw Error('isolated fixture unexpected file');
      const view=await mainWindow.webContents.executeJavaScript("(async()=>{const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));const ready=async()=>{for(let i=0;i<100&&(!phase7.chatMeta||phase7.clearing||phase7.sending);i++)await wait(20);};openCompanionBar();await ready();\n const initial=phase7.chatMeta;await submitCompanionText('你好');\n const first=phase7.chatMeta.activeId;const firstReply=$('companionCardBody').textContent;\n await newCompanionChat();const second=phase7.chatMeta.activeId;const blank=!phase7.lastQuestion&&$('companionHistory').children.length===0;\n await submitCompanionText('今天聊聊天气');const secondReply=$('companionCardBody').textContent;\n await submitCompanionText('计划：音量调到45%；现在音量是多少');const plan=phase7.lastResult?.plan;const pending=plan?.state==='awaiting-confirmation';\n await manageChatSession('select',first);\n const restored=$('companionHistory').children.length===1&&$('companionHistory').textContent.includes('你好')&&$('companionHistory').textContent.includes(firstReply)&&!$('companionHistory').textContent.includes('今天聊聊天气')&&!$('companionHistory').querySelector('button');\n const overview=await lumi.agentOverviewList();const cancelled=overview.plan===null;const noOldActions=$('companionAgentControls').hidden;\n const volume=(await lumi.companionAsk('现在音量是多少')).queryReceipt?.data?.volume;\n await manageChatSession('persist',true);const enabled=phase7.chatMeta.enabled&&!phase7.chatMeta.error;\n return {initialDisabled:!initial.enabled,separate:first!==second,blank,secondReply:!!secondReply,pending,restored,cancelled,noOldActions,unchanged:volume===60,enabled,first,second};})()");
      const raw=fs.readFileSync(file,'utf8'),envelope=JSON.parse(raw),decoded=JSON.parse(safeStorage.decryptString(Buffer.from(envelope.sealed,'base64')));
      const saved=decoded.sessions.map(s=>({id:s.id,turns:s.turns.length,questions:s.turns.map(t=>t.question)}));
      const privateExcluded=!raw.includes('你好')&&!raw.includes('今天聊聊天气')&&!raw.includes('计划：')&&saved.length===2&&saved.every(s=>s.turns===1)&&!JSON.stringify(decoded).includes('计划：');
      if(Object.entries(view).some(([k,v])=>!['first','second'].includes(k)&&v!==true)||!privateExcluded)throw Error('chat seed '+JSON.stringify({view,privateExcluded,saved}));
      console.log('[snapshot] session-book-seed '+JSON.stringify({view,privateExcluded,saved:saved.map(s=>({id:s.id,turns:s.turns}))}));app.exit(0);return;
    }catch(error){console.error('[snapshot] session-book failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapLinkedMusicProbe',false)===true){
    let server;
    try{
      // Loopback-only authorized WebDAV fixture. Silent PCM, no external music.
      settings.webSearchEnabled=false;const sampleRate=48000,n=sampleRate*16*2,w=Buffer.alloc(44+n);
      w.write('RIFF',0);w.writeUInt32LE(36+n,4);w.write('WAVEfmt ',8);w.writeUInt32LE(16,16);w.writeUInt16LE(1,20);w.writeUInt16LE(1,22);w.writeUInt32LE(sampleRate,24);w.writeUInt32LE(sampleRate*2,28);w.writeUInt16LE(2,32);w.writeUInt16LE(16,34);w.write('data',36);w.writeUInt32LE(n,40);
      const remote='/music/Fixture%20Artist%20-%20Network%20Fixture.wav',requests=[];
      server=require('http').createServer((req,res)=>{
        requests.push({method:req.method,path:req.url,range:req.headers.range||''});
        if(req.headers.authorization!=='Basic '+Buffer.from('fixture:fixture-pass').toString('base64')){res.writeHead(401);res.end();return;}
        if(req.method==='PROPFIND'&&req.url==='/music/'){const body='<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>'+remote+'</d:href><d:propstat><d:prop><d:resourcetype/><d:getcontentlength>'+w.length+'</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>';res.writeHead(207,{'Content-Type':'application/xml','Content-Length':Buffer.byteLength(body)});res.end(body);return;}
        if(req.url===remote&&['GET','HEAD'].includes(req.method)){
          let start=0,end=w.length-1,status=200;const range=/^bytes=(\d+)-(\d*)$/.exec(req.headers.range||'');
          if(range){start=Math.min(Number(range[1]),end);end=range[2]?Math.min(Number(range[2]),end):end;status=206;}
          res.writeHead(status,{'Content-Type':'audio/wav','Accept-Ranges':'bytes','Content-Length':end-start+1,...(status===206?{'Content-Range':'bytes '+start+'-'+end+'/'+w.length}:{})});
          res.end(req.method==='HEAD'?undefined:w.subarray(start,end+1));return;
        }res.writeHead(404);res.end();
      });
      await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
      const addr='http://127.0.0.1:'+server.address().port+'/music/';
      const view=async address=>{
        const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));
        state.library=[];state.queue=[];state.current=null;audio.muted=true;state.muted=true;state.volume=0;audio.volume=0;
        switchTab('online');state.onlineSource='linked';syncOnlineSource();
        const panel=!$('linkedLibraryPanel').hidden;
        $('linkedLibraryUrl').value=address;$('linkedLibraryUser').value='fixture';$('linkedLibraryPassword').value='fixture-pass';$('linkedLibraryConsent').checked=false;
        $('linkedLibraryConnect').click();const requiresConsent=$('linkedLibraryStatus').textContent.includes('确认');
        $('linkedLibraryConsent').checked=true;$('linkedLibraryConnect').click();
        for(let i=0;i<300&&!$('linkedLibraryStatus').textContent.includes('已连接 · 1');i++)await wait(20);
        const connected=$('linkedLibraryStatus').textContent.includes('已连接 · 1')&&!$('linkedLibraryPassword').value;
        $('onlineSearch').value='Network Fixture';await doSearch();
        const indexed=state.onlineItems.length===1&&state.onlineItems[0].provider==='linked-library'&&$('onlineList').querySelectorAll('.row').length===1&&!state.playing;
        const source=state.onlineItems[0]?.stream;
        openCompanionBar();await submitCompanionText('搜索歌曲：Network Fixture');const choices=phase7.lastResult?.musicChoices;
        const dialogueSearch=choices?.length===1&&choices[0].source==='已连接曲库'&&!state.playing;
        await submitCompanionText('播放《Network Fixture》');for(let i=0;i<200&&audio.currentTime<0.5;i++)await wait(20);
        const played=state.current?.title==='Network Fixture'&&state.current?.provider==='linked-library'&&state.playing&&!audio.paused&&audio.currentTime>0.2&&audio.src===source&&phase7.lastResult?.reply.includes('通过已连接网络曲库播放');
        pause();await submitCompanionText('播放链接 https://unknown.invalid/file.mp3');const unknownRejected=phase7.lastResult?.reply.includes('不在已授权')&&!state.playing;
        await submitCompanionText('播放链接 '+address+'Fixture%20Artist%20-%20Network%20Fixture.wav');const linkPlayed=state.current?.title==='Network Fixture'&&state.playing&&phase7.lastResult?.reply.includes('通过已连接网络曲库播放');
        const seekStart=audio.currentTime;audio.currentTime=5;await wait(250);const seek=audio.currentTime>=4.5&&audio.currentTime>seekStart;
        await new Promise(r=>setTimeout(r,650));const saved=await lumi.loadState();const ephemeral=!saved.queue?.some(t=>t.provider==='linked-library')&&!saved.lastTrackId;
        closeCompanionBar();$('linkedLibraryDisconnect').click();for(let i=0;i<100&&!$('linkedLibraryStatus').textContent.includes('未连接');i++)await wait(20);
        const disconnected=!state.playing&&!state.current&&!state.queue.some(t=>t.provider==='linked-library')&&(await lumi.linkedMusicStatus()).connected===false;
        return {panel,requiresConsent,connected,indexed,dialogueSearch,played,unknownRejected,linkPlayed,seek,ephemeral,disconnected,source,muted:audio.muted};
      };
      const ui=await mainWindow.webContents.executeJavaScript('('+view.toString()+')('+JSON.stringify(addr)+')');
      const old=await linkedMusic.serve(new Request(ui.source||'lumi://linked/'+'0'.repeat(32)));const revoked=old.status===404;
      const lookup=requests.filter(r=>r.method==='PROPFIND').length===1,stream=requests.some(r=>r.method==='GET'&&r.path===remote),ranged=requests.some(r=>r.method==='GET'&&r.range.startsWith('bytes='));
      const result={...ui,source:undefined,lookup,stream,ranged,revoked};
      console.log('[snapshot] linked-music '+JSON.stringify({result,requests:requests.length,testAudio:'silent fixture only',externalNetwork:false}));server.closeAllConnections?.();server.close();app.exit(Object.values(result).filter(v=>v!==undefined).every(Boolean)?0:2);return;
    }catch(error){server?.closeAllConnections?.();server?.close();console.error('[snapshot] linked-music failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapMusicRealSearchProbe',false)===true){
    // Explicit isolated QA: only public catalog metadata, never load media.
    try{
      settings.webSearchEnabled=true;companionConfig.webSearchEngine='free';
      const query=String(process.env.LUMI_MUSIC_QA_QUERY||'').trim().slice(0,120);
      if(!query)throw Error('missing test query');
      const result=await mainWindow.webContents.executeJavaScript('(async(q)=>{openCompanionBar();state.library=[];await submitCompanionText("搜索歌曲："+q);const r=phase7.lastResult;return {reply:r?.reply,route:r?.route,local:r?.musicChoices?.length||0,pages:r?.musicResults||[],buttons:document.getElementById("companionAgentControls").querySelectorAll("button").length,playing:!!state.playing};})('+JSON.stringify(query)+')');
      console.log('[snapshot] music-real-search '+JSON.stringify(result));app.exit(result.route==='local-music-search'&&result.pages.length>0&&!result.playing?0:2);return;
    }catch(error){console.error('[snapshot] music-real-search failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapMusicSearchProbe',false)===true){
    try{
      settings.webSearchEnabled=false;
      const dir=path.join(userDir(),'music-search-fixture');fs.mkdirSync(dir,{recursive:true});
      const file=path.join(dir,'silence.wav'),n=8000*12*2,w=Buffer.alloc(44+n);
      w.write('RIFF',0);w.writeUInt32LE(36+n,4);w.write('WAVEfmt ',8);w.writeUInt32LE(16,16);w.writeUInt16LE(1,20);w.writeUInt16LE(1,22);w.writeUInt32LE(8000,24);w.writeUInt32LE(16000,28);w.writeUInt16LE(2,32);w.writeUInt16LE(16,34);w.write('data',36);w.writeUInt32LE(n,40);fs.writeFileSync(file,w);
      const fixture=['测试曲目甲','测试曲目甲','测试曲目乙'].map((title,i)=>({id:'local-test-'+i,title,artist:'合成歌手'+i,album:'合成专辑',kind:'local',path:file,stream:'lumi://file/'+encodeURIComponent(file).replace(/%2F/gi,'/'),duration:12}));
      const testView=async tracks=>{
        const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));
        state.library=tracks;state.queue=[tracks[0]];audio.muted=true;audio.volume=0;state.muted=true;state.volume=0;
        openCompanionBar();for(let i=0;i<100&&!phase7.chatMeta;i++)await wait(20);
        await submitCompanionText('搜索歌曲：测试曲目甲');
        const r=phase7.lastResult,searchOnly=r?.musicChoices?.length===2&&!state.playing;
        const buttons=$('companionAgentControls').querySelectorAll('button');const rendered=buttons.length===6;
        const selected=r.musicChoices[1];buttons[1].click();for(let i=0;i<250&&phase7.sending;i++)await wait(20);
        const played=state.current?.id===tracks[1].id&&state.playing&&phase7.lastResult?.reply.includes('已在 Lumi 播放')&&state.queue.length===2;
        pause();await submitCompanionText('点播候选 '+selected.index+' '+selected.token);const stale=phase7.lastResult?.reply.includes('失效')&&!state.playing;
        await submitCompanionText('播放《测试曲目乙》');const exact=state.current?.id===tracks[2].id&&state.playing&&phase7.lastResult?.reply.includes('已在 Lumi 播放');
        pause();await submitCompanionText('播放《没有的合成曲目》');const missing=phase7.lastResult?.musicQuery==='没有的合成曲目'&&$('companionAgentControls').querySelectorAll('button').length===4&&!state.playing;
        await submitCompanionText('搜索歌曲：测试曲目甲');const previous=phase7.lastResult.musicChoices[0];await newCompanionChat();await submitCompanionText('点播候选 '+previous.index+' '+previous.token);const crossChat=phase7.lastResult?.reply.includes('失效')&&!state.playing;
        state.onlineSource='domestic';$('onlineSearch').value='测试曲目';await doSearch();const online=$('onlineList').querySelectorAll('button').length===4&&!state.onlineItems.length;
        pause();releaseCurrentTrack();return {searchOnly,rendered,played,stale,exact,missing,crossChat,online,muted:audio.muted};
      };
      const view=await mainWindow.webContents.executeJavaScript('('+testView.toString()+')('+JSON.stringify(fixture)+')');
      const originalSearch=webSearch.searchWeb,queries=[];settings.webSearchEnabled=true;webSearch.searchWeb=async q=>{queries.push(q);return {ok:true,results:[{title:'合成网页元数据',url:'https://music.163.com/#/song?id=123'},{title:'伪装下载',url:'https://example.invalid/test.mp3'},{title:'合成网页元数据重复',url:'https://music.163.com/#/song?id=123'}]};};
      try{const metadata=await mainWindow.webContents.executeJavaScript("(async()=>{await submitCompanionText('搜索歌曲：测试曲目甲');const r=phase7.lastResult;const combined=r?.musicChoices?.length===2&&r?.musicResults?.length===1&&!state.playing&&document.getElementById('companionAgentControls').querySelectorAll('button').length===7;await submitCompanionText('搜索歌曲：合成未找到曲目');return {combined,fallback:phase7.lastResult?.musicResults?.length===1&&!state.playing,notAudio:!JSON.stringify(phase7.lastResult).includes('test.mp3')};})()");Object.assign(view,metadata,{queryOnly:queries.length===8&&queries.every(q=>/( 歌曲 音乐 官方| 歌曲 site:(music\.163\.com|y\.qq\.com|kugou\.com))$/.test(q)&&!q.includes('fixture'))});}finally{webSearch.searchWeb=originalSearch;settings.webSearchEnabled=false;}
      console.log('[snapshot] music-search '+JSON.stringify({view,externalNetwork:false,audio:'silent-fixture-only'}));app.exit(Object.values(view).every(Boolean)?0:2);return;
    }catch(error){console.error('[snapshot] music-search failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapPlaybackDragProbe',false)===true){
    try{
      // Malformed data and valid silent PCM only; no music, no external source.
      const dir=path.join(userDir(),'playback-fixture');fs.mkdirSync(dir,{recursive:true});
      const invalidA=path.join(dir,'invalid-a.mp3'),invalidB=path.join(dir,'invalid-b.ape'),silence=path.join(dir,'silence.wav');
      fs.writeFileSync(invalidA,Buffer.from('Lumi synthetic invalid audio A'));fs.writeFileSync(invalidB,Buffer.from('Lumi synthetic invalid audio B'));
      const samples=8000*8,n=samples*2,w=Buffer.alloc(44+n);w.write('RIFF',0);w.writeUInt32LE(36+n,4);w.write('WAVEfmt ',8);w.writeUInt32LE(16,16);w.writeUInt16LE(1,20);w.writeUInt16LE(1,22);w.writeUInt32LE(8000,24);w.writeUInt32LE(16000,28);w.writeUInt16LE(2,32);w.writeUInt16LE(16,34);w.write('data',36);w.writeUInt32LE(n,40);fs.writeFileSync(silence,w);
      const fixture=[invalidA,invalidB,silence].map((f,i)=>({id:'fixture-'+i,title:'Fixture '+i,artist:'',album:'',kind:'local',path:f,stream:'lumi://file/'+encodeURIComponent(f).replace(/%2F/gi,'/'),duration:8}));
      const playback=await mainWindow.webContents.executeJavaScript(`(async()=>{
        const tracks=${JSON.stringify(fixture)},wait=ms=>new Promise(r=>setTimeout(r,ms)); audio.muted=true; audio.volume=0;
        state.repeat=0;state.shuffle=false;await playTrack(tracks[0],tracks,true);
        for(let i=0;i<250&&!(state.current?.id===tracks[2].id&&state.playing);i++)await wait(20);
        const skipTwo=state.current?.id===tracks[2].id&&state.playing;const skipped=failedPlaybackTracks.size===2;pause();
        state.repeat=1;await playTrack(tracks[0],tracks.slice(0,2),true);
        for(let i=0;i<250&&(playbackIntent||playPending);i++)await wait(20);
        const allStop=!state.playing&&!playPending&&!playbackIntent&&failedPlaybackTracks.size===2;const index=state.index;await wait(250);const noLoop=index===state.index;
        state.repeat=2;await playTrack(tracks[1],[tracks[1],tracks[2]],true);for(let i=0;i<250&&!(state.current?.id===tracks[2].id&&state.playing);i++)await wait(20);
        const singleRepeatSkip=state.current?.id===tracks[2].id&&state.playing;pause();await playTrack(tracks[0],tracks,false);await wait(250);
        const preloadNoAdvance=state.current?.id===tracks[0].id&&!state.playing&&!playbackIntent;
        pause();releaseCurrentTrack();return {skipTwo,skipped,allStop,noLoop,singleRepeatSkip,preloadNoAdvance,muted:audio.muted};
      })()`);
      const original=petWindow.getBounds(),cursor={x:original.x+30,y:original.y+30},at=Date.now();
      petDrag={tracker:petPhysics.createDragTracker({...original,...PET_SIZE},cursor,at)};
      const moved=applyPetDragFrame({x:cursor.x+24,y:cursor.y-12},at+16),repeat=applyPetDragFrame({x:cursor.x+24,y:cursor.y-12},at+32);
      const actual=petWindow.getBounds();let maxW=actual.width,minW=actual.width,maxH=actual.height,minH=actual.height;
      for(let i=1;i<=12;i++){applyPetDragFrame({x:cursor.x+24+i,y:cursor.y-12+i%2},at+32+i*16);const b=petWindow.getBounds();maxW=Math.max(maxW,b.width);minW=Math.min(minW,b.width);maxH=Math.max(maxH,b.height);minH=Math.min(minH,b.height);}
      cancelPetDrag();petWindow.setBounds({...original,...PET_SIZE},false);
      const drag={moved,deduplicated:!repeat,position:Math.abs(actual.x-original.x-24)<=1&&Math.abs(actual.y-original.y+12)<=1,size:maxW-minW<=2&&maxH-minH<=2&&Math.abs(maxW-PET_SIZE.width)<=2&&Math.abs(maxH-PET_SIZE.height)<=2,stopped:petDrag===null&&petDragTimer===null};
      console.log('[snapshot] drag-dpi '+JSON.stringify({nominal:PET_SIZE,initial:{width:original.width,height:original.height},range:{minW,maxW,minH,maxH}}));
      const ok=[...Object.values(playback),...Object.values(drag)].every(Boolean);console.log('[snapshot] playback-drag '+JSON.stringify({playback,drag,realAudio:'silent-fixture-only',userData:false}));app.exit(ok?0:2);return;
    }catch(error){cancelPetDrag();console.error('[snapshot] playback-drag failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapAssistantIntegrationProbe',false)===true){
    try{
      const view=await mainWindow.webContents.executeJavaScript("(async()=>{openCompanionBar();const wait=ms=>new Promise(r=>setTimeout(r,ms));const $=id=>document.getElementById(id);\n await submitCompanionText('我平时喜欢音量35%');const initial=await lumi.agentMemoryList();const button=$('companionAgentControls').querySelector('button');const offered=initial.entries.length===0&&button?.textContent==='记住这条偏好'&&phase7.lastResult?.route==='local-preference';\n button.click();for(let i=0;i<100&&phase7.sending;i++)await wait(20);const saved=await lumi.agentMemoryList();const friendly=$('companionQuestion').textContent==='记住这条偏好';const stored=saved.entries.length===1&&saved.entries[0].text==='我平时喜欢音量35%';\n await submitCompanionText('你记得我喜欢多少音量吗？');const recalled=phase7.lastResult?.reply.includes('35%')&&phase7.lastResult?.source==='local';\n await submitCompanionText('帮我按我喜欢的音量设置');const plan=phase7.lastResult?.plan;const proposed=plan?.state==='awaiting-confirmation'&&plan?.steps[0]?.args?.args?.volume===.35;await submitCompanionText('确认计划 '+plan.id);\n const applied=phase7.lastResult?.plan?.state==='completed';\n await submitCompanionText('帮我明天下午三点半提醒我测试事项');const task=await lumi.agentTasksList();const due=new Date(task.tasks[0]?.dueAt);const expected=new Date();expected.setDate(expected.getDate()+1);expected.setHours(15,30,0,0);const scheduled=task.tasks.length===1&&due.getTime()===expected.getTime()&&task.tasks[0].text==='测试事项';\n await submitCompanionText('帮我明天下午三点半提醒我测试事项');const duplicate=(await lumi.agentTasksList()).tasks.length===1;\n await submitCompanionText('取消提醒：测试事项');const cancelled=(await lumi.agentTasksList()).tasks[0].status==='cancelled';\n return {offered,friendly,stored,recalled,proposed,applied,scheduled,duplicate,cancelled};})()");
      if(Object.values(view).some(v=>v!==true))throw Error('assistant integration '+JSON.stringify(view));
      if(settings.voiceInputEnabled||settings.voiceEnabled||settings.companionAiEnabled)throw Error('unrequested services enabled');
      console.log('[snapshot] assistant-integration '+JSON.stringify(view));app.exit(0);return;
    }catch(error){console.error('[snapshot] assistant-integration failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapTaskReliabilityProbe',false)===true){
    try{
      const ui=await mainWindow.webContents.executeJavaScript("(async()=>{const $=id=>document.getElementById(id);const wait=ms=>new Promise(r=>setTimeout(r,ms));openCompanionBar();let seen=[];\nwindow.lumi.onCompanionPhase(p=>{if(p.phase==='executing'&&p.progress)seen.push(p.progress.step+'/'+p.progress.total);});\nawait submitCompanionText('帮我先把音量调整到45%，然后现在音量是多少，最后查看电脑状态');\nconst ordinary=phase7.lastResult?.plan;const preview=ordinary?.steps.length===3&&ordinary.state==='awaiting-confirmation'&&ordinary.receipts.length===0;\nawait submitCompanionText('确认计划 '+ordinary.id);const naturalComplete=phase7.lastResult?.plan?.state==='completed'&&seen.includes('3/3');\nawait submitCompanionText('计划：音量调到60%；读取网页 https://example.com/qa-cancel；现在音量是多少');\nconst id=phase7.lastResult.plan.id;\nconst pending=submitCompanionText('确认计划 '+id);\nfor(let i=0;i<120&&!seen.includes('2/3');i++)await wait(20);\n// The separate 3-step task already created 2/3; wait for the cancellation fixture to enter.\nfor(let i=0;i<120&&$('companionCardPhase').textContent!=='正在处理 2/3';i++)await wait(20);\nawait abortCompanionGeneration();const waitsForReceipt=phase7.sending===true&&phase7.request?.stopping===true;\nawait pending;const stopped=phase7.lastResult?.plan;const retained=stopped?.state==='cancelled'&&stopped.receipts[0]?.status==='completed'&&stopped.receipts.length===2&&$('companionCardBody').textContent.includes('已完成');\nreturn {preview,naturalComplete,waitsForReceipt,retained,stopped:stopped?.state,receipts:stopped?.receipts.map(r=>r.status)};})()");
      if(!ui.preview||!ui.naturalComplete||!ui.waitsForReceipt||!ui.retained)throw Error('chat plan stop '+JSON.stringify(ui));
      const before=(await agentPlayerBridge.run('query-state',{query:'volume'})).data?.volume;
      const record=agentPlanJournal.record.bind(agentPlanJournal);
      agentPlanJournal.record=()=>false;
      const noStart=await mainWindow.webContents.executeJavaScript('(async()=>{await submitCompanionText("计划：音量调到25%；现在音量是多少");await submitCompanionText("确认计划 "+phase7.lastResult.plan.id);return {state:phase7.lastResult.plan.state,checkpointFailed:phase7.lastResult.plan.checkpointFailed,receipts:phase7.lastResult.plan.receipts.length};})()');
      agentPlanJournal.record=record;
      const after=(await agentPlayerBridge.run('query-state',{query:'volume'})).data?.volume;
      if(noStart.state!=='stopped'||!noStart.checkpointFailed||noStart.receipts!==0||before!==60||after!==60)throw Error('checkpoint guard '+JSON.stringify({noStart,before,after}));
      console.log('[snapshot] task-reliability '+JSON.stringify({ui,noStart,unchanged:JSON.stringify(before)===JSON.stringify(after)}));app.exit(0);return;
    }catch(error){console.error('[snapshot] task-reliability failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapChatStreamProbe',false)===true){
    try{
      const result=await mainWindow.webContents.executeJavaScript("(async()=>{openCompanionBar();const q=id=>document.getElementById(id);const initial=!q('companionWelcome').hidden&&!q('companionCard').hidden;\n        await submitCompanionText('现在音量是多少'); const first=q('companionCardBody').textContent;\n        renderCompanionSources([{title:'示例参考资料',url:'https://example.com/'},{title:'不安全',url:'javascript:alert(1)'}]);\n        const details=q('companionSources').querySelector('details');const collapsed=!!details&&!details.open&&details.querySelectorAll('a').length===1;details.querySelector('summary').click();const expanded=details.open;\n        await submitCompanionText('计划：音量调到45%；现在音量是多少');const preserved=q('companionHistory').children.length===1&&q('companionHistory').textContent.includes(first)&&!q('companionHistory').querySelector('details').open;\n        const confirmation=!q('companionAgentControls').hidden&&q('companionAgentControls').querySelector('button').textContent==='确认并依次执行';\n        const oneScroller=getComputedStyle(q('companionTimeline')).overflowY==='auto'&&getComputedStyle(q('companionCardBody')).overflowY==='visible';\n        const fit=q('companionBar').getBoundingClientRect().width<=innerWidth;const noOldButtons=!q('companionHistory').querySelector('button');\n        closeCompanionBar();openCompanionBar();const reopened=q('companionHistory').children.length===1&&!q('companionCurrent').hidden;\n        return {initial,collapsed,expanded,preserved,confirmation,oneScroller,fit,noOldButtons,reopened};})()");
      if(Object.values(result).some(v=>v!==true))throw Error('chat stream '+JSON.stringify(result));
      console.log('[snapshot] chat-stream '+JSON.stringify(result));app.exit(0);return;
    }catch(error){console.error('[snapshot] chat-stream failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapVoiceOutputChoiceProbe',false)===true){
    try{
      // Replace both renderers' voice inventory and the pet's synthesizer before
      // the fixture requests an audition. The real voice engine is never called.
      const playerExec=js=>mainWindow.webContents.executeJavaScript(js);
      const petExec=js=>petWindow.webContents.executeJavaScript(js);
      const voiceList='[{name:"Microsoft Huihui",lang:"zh-CN",localService:true},{name:"Microsoft Kangkang",lang:"zh-CN",localService:true},{name:"Microsoft Yaoyao",lang:"zh-CN",localService:true},{name:"Remote",lang:"zh-CN",localService:false}]';
      await playerExec('(function(){Object.defineProperty(speechSynthesis,"getVoices",{value:()=>'+voiceList+',configurable:true});speechSynthesis.dispatchEvent(new Event("voiceschanged"));})()');
      await petExec('(function(){const events=[];let cancels=0;const synth=speechSynthesis;const fakeSpeak=u=>events.push(u),fakeCancel=()=>cancels++;class FakeUtterance{constructor(text){this.text=text}};Object.defineProperties(synth,{getVoices:{value:()=>'+voiceList+',configurable:true},speak:{value:fakeSpeak,configurable:true},cancel:{value:fakeCancel,configurable:true}});Object.defineProperty(window,"SpeechSynthesisUtterance",{value:FakeUtterance,configurable:true});synth.dispatchEvent(new Event("voiceschanged"));if(synth.speak!==fakeSpeak||window.SpeechSynthesisUtterance!==FakeUtterance)throw Error("fixture adapter failed");window.__qaVoiceChoice={events,cancels:()=>cancels};})()');
      const ui=await playerExec('(async()=>{await window.__snapshot("settings");document.querySelector("[data-category=pet]").click();const sel=document.querySelector("#voiceOutputName");const count=sel.options.length;const remote=[...sel.options].some(o=>o.value==="Remote");sel.value="Microsoft Yaoyao";sel.dispatchEvent(new Event("change"));await new Promise(r=>setTimeout(r,180));const saved=await lumi.voiceOutputGetPreference();document.querySelector("#voiceOutputPreview").click();await new Promise(r=>setTimeout(r,180));return {count,remote,saved:saved.name,button:document.querySelector("#voiceOutputPreview").disabled,status:document.querySelector("#voiceOutputStatus").textContent};})()');
      if(ui.count!==4||ui.remote||ui.saved!=='Microsoft Yaoyao'||store.get('voiceOutputName')!=='Microsoft Yaoyao'||!ui.status.includes('测试模式'))throw Error('settings choice/guard failed '+JSON.stringify(ui));
      const noAudio=await petExec('__qaVoiceChoice.events.length===0');
      if(!noAudio||settings.voiceEnabled||settings.voiceInputEnabled)throw Error('snapshot preview produced output or altered switches');
      // Real renderer direct fixture audition while global automatic voice remains OFF.
      sendToPet('pet:say',{text:'普通回复不读。',mood:'idle',voice:{speak:true,text:'普通回复不读。'}});
      await wait(100);
      const normalBlocked=await petExec('__qaVoiceChoice.events.length===0');
      sendToPet('pet:voice-preview',{id:42,name:'Microsoft Yaoyao'});await wait(160);
      const audition=await petExec('(function(){const u=__qaVoiceChoice.events[0];if(!u)return null;return {count:__qaVoiceChoice.events.length,voice:u.voice?.name,rate:u.rate,pitch:u.pitch,queuedMouth:document.body.classList.contains("voice-mouth-active")};})()');
      if(!normalBlocked||audition?.count!==1||audition.voice!=='Microsoft Yaoyao'||audition.rate!==.89||audition.pitch!==1||audition.queuedMouth)throw Error('explicit voice fixture failed '+JSON.stringify({normalBlocked,audition}));
      const active=await petExec('(function(){__qaVoiceChoice.events[0].onstart();return document.body.classList.contains("voice-mouth-active");})()');
      await playerExec('window.lumi.companionStopSpeech()');await wait(160);
      const stopped=await petExec('({active:document.body.classList.contains("voice-mouth-active"),cancels:__qaVoiceChoice.cancels()})');
      updateSettings({dnd:true});await wait(140);sendToPet('pet:voice-preview',{id:43,name:'Microsoft Yaoyao'});await wait(140);
      const quietBlocked=await petExec('__qaVoiceChoice.events.length===1');
      updateSettings({dnd:false});
      if(!active||stopped.active||stopped.cancels!==1||!quietBlocked||settings.voiceEnabled||settings.voiceInputEnabled)throw Error('audition stop/safety failed '+JSON.stringify({active,stopped,quietBlocked}));
      console.log('[snapshot] voice-choice '+JSON.stringify({ui,normalBlocked,audition,active,stopped,quietBlocked,automaticSpeechEnabled:settings.voiceEnabled,micEnabled:settings.voiceInputEnabled}));
      app.exit(0);return;
    }catch(error){console.error('[snapshot] voice-choice failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapPerformanceLiveProbe',false)===true){
    try{
      // Actual production renderer. Replace voice objects before enabling voice
      // feedback. No real OS speech, microphone, audio or model requests.
      const exec=js=>petWindow.webContents.executeJavaScript(js);
      const init=await exec('(function(){const events=[];let cancels=0;const synth=window.speechSynthesis;const fakeSpeak=u=>events.push(u),fakeCancel=()=>cancels++,fakeVoices=()=>[{localService:true,lang:"zh-CN",name:"Synthetic"}];class FakeUtterance{constructor(text){this.text=text}};Object.defineProperties(synth,{speak:{value:fakeSpeak,configurable:true},cancel:{value:fakeCancel,configurable:true},getVoices:{value:fakeVoices,configurable:true}});Object.defineProperty(window,"SpeechSynthesisUtterance",{value:FakeUtterance,configurable:true});synth.dispatchEvent(new Event("voiceschanged"));if(synth.speak!==fakeSpeak||window.SpeechSynthesisUtterance!==FakeUtterance)throw Error("fake speech not installed");window.__qaPerfVoice={events,cancels:()=>cancels};lumiMotion.setDirectorAuto(false);lumiMotion.setStance("calm_float",{force:true,lockStance:false});lumiMotion.setMood("happy");return {v2:window.__lumiPerformanceV2,version:LumiMotionLibrary.VERSION,eyes:document.querySelectorAll(".performance-eye").length};})()');
      await wait(100);
      const happy=await exec('document.querySelector(".performance-eye")?.getAttribute("d")');
      if(!init.v2||init.version!=='2.0.0-live'||init.eyes!==2||!happy?.includes("111 112"))throw Error('V2 face unavailable '+JSON.stringify({init,happy}));
      sendToPet('pet:companion-phase',{phase:'thinking',requestId:100});await wait(150);
      const thinking=await exec('({phase:lumiMotion.getCompanionPhase().phase,mood:lumiMotion.getDebugState().mood,atom:lumiMotion.getDebugState().atom})');
      sendToPet('pet:companion-phase',{phase:'thinking',requestId:100});await wait(120);
      const repeated=await exec('({phase:lumiMotion.getCompanionPhase().phase,mood:lumiMotion.getDebugState().mood})');
      sendToPet('pet:companion-phase',{phase:'done',requestId:100});await wait(160);
      const restored=await exec('lumiMotion.getCompanionPhase().phase===""');
      if(thinking.phase!=='thinking'||thinking.mood!=='thinking'||thinking.atom!=='ponder'||repeated.phase!=='thinking'||!restored)throw Error('phase state wrong '+JSON.stringify({thinking,repeated,restored}));
      // Lock posture explicitly like the focus controller, verify phase cannot overwrite.
      const focusPreserved=await exec('(function(){lumiMotion.setStance("focus_quiet",{force:true});lumiMotion.setCompanionPhase("searching");const ok=lumiMotion.getDebugState().stance==="focus_quiet";lumiMotion.setCompanionPhase("done");lumiMotion.setStance("calm_float",{force:true,lockStance:false});return ok;})()');
      if(!focusPreserved)throw Error('focus ownership lost');
      // Turn voice preference on only in the isolated synthetic profile after override verified.
      updateSettings({voiceEnabled:true,dnd:false});await wait(160);
      sendToPet('pet:say',{text:'测试回应。',mood:'happy',voice:{speak:true,text:'测试回应。'}});await wait(150);
      const queued=await exec('({count:__qaPerfVoice.events.length,active:document.body.classList.contains("voice-mouth-active"),rate:__qaPerfVoice.events[0]?.rate,pitch:__qaPerfVoice.events[0]?.pitch})');
      if(queued.count!==1||queued.active||queued.rate!==1||queued.pitch!==1.07)throw Error('queued/voice style '+JSON.stringify(queued));
      const start=await exec('(function(){__qaPerfVoice.events[0].onstart();return {active:document.body.classList.contains("voice-mouth-active"),shape:document.body.dataset.speechShape};})()');
      const boundary=await exec('(function(){__qaPerfVoice.events[0].onboundary({charIndex:0,name:"word"});return document.body.dataset.speechShape;})()');
      await wait(180);
      const settled=await exec('document.body.dataset.speechShape');
      const end=await exec('(function(){const u=__qaPerfVoice.events[0];u.onend();u.onboundary({charIndex:1,name:"word"});return {active:document.body.classList.contains("voice-mouth-active"),shape:document.body.dataset.speechShape};})()');
      if(!start.active||start.shape!=='small'||boundary!=='open'||settled!=='small'||end.active||end.shape!=='rest')throw Error('real renderer voice lifecycle '+JSON.stringify({start,boundary,settled,end}));
      sendToPet('pet:say',{text:'继续测试。',mood:'focus',voice:{speak:true,text:'继续测试。'}});await wait(140);
      const second=await exec('(function(){let u=__qaPerfVoice.events[1];if(!u)return false;u.onstart();return document.body.classList.contains("voice-mouth-active");})()');
      updateSettings({dnd:true});await wait(160);
      const silent=await exec('({active:document.body.classList.contains("voice-mouth-active"),shape:document.body.dataset.speechShape,cancels:__qaPerfVoice.cancels()})');
      updateSettings({voiceEnabled:false,dnd:false});
      if(!second||silent.active||silent.shape!=='rest'||silent.cancels<1)throw Error('DND did not close mouth '+JSON.stringify(silent));
      // Cross-channel race: retain callbacks from an interrupted silent clip
      // and stopped synthetic reply A, then deliver both during newer reply B.
      const bounds=petWindow.getBounds();
      setPetActivity('sword_flight',10500);
      let played=false;
      for(let i=0;i<45;i++){await wait(100);played=await exec('!!window.lumiPetVideo.getState()?.playing');if(played)break;}
      if(!played)throw Error('fixture silent clip did not play');
      await exec('(function(){const v=document.getElementById("petActionVideo");window.__qaOldClip={end:v.onended,error:v.onerror};})()');
      sendToPet('voice:phase',{id:'fixture-listen',phase:'listening'});await wait(160);
      const preempted=await exec('({clip:window.lumiPetVideo.getState(),phase:lumiMotion.getCompanionPhase().phase})');
      if(preempted.clip||preempted.phase!=='listening')throw Error('listening did not preempt clip '+JSON.stringify(preempted));
      sendToPet('voice:phase',{id:'fixture-listen',phase:'done'});await wait(140);
      updateSettings({voiceEnabled:true,dnd:false});await wait(150);
      sendToPet('pet:say',{text:'第一条。',mood:'idle',voice:{speak:true,text:'第一条。'}});await wait(130);
      const aStarted=await exec('(function(){const a=__qaPerfVoice.events[2];if(!a)return false;a.onstart();return document.body.classList.contains("voice-mouth-active");})()');
      sendToPet('pet:voice-stop',{});await wait(120);
      sendToPet('pet:say',{text:'第二条。',mood:'happy',voice:{speak:true,text:'第二条。'}});await wait(140);
      const late=await exec('(function(){const a=__qaPerfVoice.events[2],b=__qaPerfVoice.events[3];if(!a||!b)return null;b.onstart();a.onboundary({charIndex:0,name:"word"});a.onend();a.onerror();__qaOldClip.end?.();__qaOldClip.error?.();return {active:document.body.classList.contains("voice-mouth-active"),shape:document.body.dataset.speechShape,clip:window.lumiPetVideo.getState(),phase:lumiMotion.getCompanionPhase().phase};})()');
      // A provider may omit boundary events; steady small shape remains real
      // speaking-state feedback rather than simulated phoneme animation.
      await wait(300);
      const noBoundary=await exec('({active:document.body.classList.contains("voice-mouth-active"),shape:document.body.dataset.speechShape})');
      const final=await exec('(function(){__qaPerfVoice.events[3].onend();return {active:document.body.classList.contains("voice-mouth-active"),shape:document.body.dataset.speechShape,clip:window.lumiPetVideo.getState(),phase:lumiMotion.getCompanionPhase().phase};})()');
      updateSettings({voiceEnabled:false,dnd:false});
      if(!aStarted||!late?.active||late.shape!=='small'||late.clip||late.phase!==''||!noBoundary.active||noBoundary.shape!=='small'||final.active||final.shape!=='rest'||final.clip||final.phase!==''||JSON.stringify(bounds)!==JSON.stringify(petWindow.getBounds()))throw Error('stale voice/clip callback or no-boundary fallback failed '+JSON.stringify({aStarted,late,noBoundary,final}));
      console.log('[snapshot] performance-live '+JSON.stringify({init,happy,thinking,repeated,restored,focusPreserved,queued,start,boundary,settled,end,silent,preempted,late,noBoundary,final,stationary:true}));
      app.exit(0);return;
    }catch(error){console.error('[snapshot] performance-live failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapPetVideoProbe',false)===true){
    try{
      const results=[];
      const startBounds=petWindow.getBounds();
      for(const [command,expected] of [['跳舞','dance'],['跳舞','dance-alt'],['练功','kungfu'],['练功','kungfu-alt'],['舞剑','sword-dance'],['御剑飞行','sword-flight']]){
        const response=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(command)+')');
        if(response.route!=='pet-motion')throw Error('not locally routed');
        let detail=null;
        for(let i=0;i<45;i++){
          await wait(100);
          detail=await petWindow.webContents.executeJavaScript('(()=>{const v=document.getElementById("petActionVideo");return {motion:window.lumiPetVideo?.getState(),ready:v?.readyState,muted:v?.muted,loop:v?.loop,hidden:document.hidden,active:document.body.classList.contains("video-action-active"),error:v?.error?.message||null}})()');
          if(detail.motion?.playing && detail.active)break;
        }
        if(detail.motion?.clip!==expected||!detail.motion?.playing||detail.ready<2||!detail.muted||detail.loop||!detail.active)throw Error('video not playing '+expected+': '+JSON.stringify(detail));
        await wait(900);
        const image=await petWindow.webContents.capturePage();
        fs.writeFileSync(path.join(outDir,'pet-motion-'+expected+'.png'),image.toPNG());
        results.push({clip:expected,ready:detail.ready,muted:detail.muted,active:detail.active});
        await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("停止表演")');
        await wait(120);
        const stopped=await petWindow.webContents.executeJavaScript('!window.lumiPetVideo.getState()&&!document.body.classList.contains("video-action-active")');
        if(!stopped)throw Error('video stop/restore failed');
      }
      const legacy=await mainWindow.webContents.executeJavaScript('window.lumi.updateSystemSettings({patrolEnabled:true})');
      if(settings.patrolEnabled||JSON.stringify(startBounds)!==JSON.stringify(petWindow.getBounds()))throw Error('desktop position or retired patrol changed');
      console.log('[snapshot] pet-video '+JSON.stringify({results,patrolDisabled:!settings.patrolEnabled,stationary:true}));
      app.exit(0);return;
    }catch(error){console.error('[snapshot] pet-video failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapEventMemoryProbe',false)===true){
    try{
      const prepared=await mainWindow.webContents.executeJavaScript(
        '(async()=>{await window.lumi.companionAsk("记住合成项目 Lumi Agent 的工作重点是回归验收");const memory=await window.lumi.companionAsk("查找记忆：Lumi Agent");const p=await window.lumi.companionAsk("计划：查找记忆：Lumi；现在音量是多少");const r=await window.lumi.companionAsk("确认计划 "+p.plan?.id);const event=await window.lumi.companionAsk("每次专注结束后检查电脑状态");const confirmed=await window.lumi.companionAsk("确认定时检查 "+event.routineProposal?.id);return {memory:memory.reply,plan:r.plan?.state,memoryReceipt:r.plan?.receipts?.[0]?.message,eventId:event.routineProposal?.id,confirmed:confirmed.reply};})()'
      );
      const before=agentRoutines.list().tasks.find(t=>t.id===prepared.eventId);
      focusTimer.setConfig({notifyOnComplete:false,breakMinutes:0});
      focusTimer.start({minutes:1,now:Date.now()-61000});focusTick();
      await new Promise(r=>setTimeout(r,200));
      const after=agentRoutines.list().tasks.find(t=>t.id===prepared.eventId);
      const repeated=agentRoutines.signalEvent('focus-complete','focus:'+focusTimer.getSnapshot().completedCount);
      console.log('[snapshot] event-memory '+JSON.stringify({prepared,before:before?.lastStatus,after:after?.lastStatus,lastEvent:after?.lastEvent,repeated}));
      if(!prepared.memory.includes('回归验收')||prepared.plan!=='completed'||!prepared.memoryReceipt.includes('回归验收')||before?.lastStatus!=='never'||after?.lastStatus!=='completed'||!after.lastEvent||repeated)throw new Error('Memory retrieval or focus event routine not verified');
    }catch(error){console.error('[snapshot] event-memory failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapVoiceProviderProbe',false)===true){
    try{
      const result=await mainWindow.webContents.executeJavaScript('(async()=>{await window.__snapshot("settings");document.querySelector("[data-category=ai]").click();const before=await window.lumi.companionGetConfig();const p=document.querySelector("#voiceServicePreset"),b=document.querySelector("#voiceServiceBaseUrl"),m=document.querySelector("#voiceServiceModel"),k=document.querySelector("#voiceServiceApiKey"),save=document.querySelector("#btnVoiceServiceSave"),status=document.querySelector("#voiceServiceConfigStatus");await window.lumi.updateSystemSettings({voiceInputEnabled:true});p.value="custom";p.dispatchEvent(new Event("change"));b.value="https://voice.example.invalid/v1";m.value="fixture-asr";k.value="voice-fixture-only";save.click();for(let i=0;i<80&&save.disabled;i++)await new Promise(r=>setTimeout(r,50));const first=await window.lumi.voiceGetProvider();const firstStatus=status.textContent;const cleared=k.value==="";const actual=await window.lumi.voiceStatus();b.value="https://other.example.invalid/v1";save.click();for(let i=0;i<80&&save.disabled;i++)await new Promise(r=>setTimeout(r,50));const second=await window.lumi.voiceGetProvider();const after=await window.lumi.companionGetConfig();return {textBefore:before.preset,textAfter:after.preset,modelSame:before.model===after.model,first:first.config,firstStatus,cleared,enabled:actual.enabled,second:second.config,secondStatus:status.textContent};})()');
      const saved=store.get('voiceProvider'),textConfig=store.get('companion');
      const hidden=!!saved?.apiKeyEnc?.startsWith('v1:')&&!JSON.stringify(saved).includes('voice-fixture-only')&&!JSON.stringify(result).includes('voice-fixture-only');
      const storedOrigin=saved?.apiKeyOrigin;
      console.log('[snapshot] independent-voice-provider '+JSON.stringify({result,hidden,storedOrigin,textUnchanged:(!textConfig||textConfig.preset==='deepseek')}));
      if(!result.first?.configured||!result.first?.hasApiKey||result.first.model!=='fixture-asr'||!result.cleared||result.enabled||result.second?.configured||result.second?.hasApiKey||!result.second?.storedKey||!hidden||storedOrigin!=='https://voice.example.invalid'||!result.modelSame||result.textAfter!=='deepseek')throw Error('independent voice configuration failed');
    }catch(error){console.error('[snapshot] independent-voice-provider failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapRetiredModelProbe',false)===true){
    try{
      const r=await mainWindow.webContents.executeJavaScript('(async()=>{const c=await window.lumi.companionGetConfig();return {preset:c.preset,baseUrl:c.baseUrl,model:c.model,enabled:c.enabled,configured:c.configured,opts:c.presets?.map(p=>p.id),ui:!!document.querySelector("[data-companion-preset=qwen]")};})()');
      const saved=store.get('companion'),isDisabled=!store.get('settings').companionAiEnabled;
      console.log('[snapshot] retired-model '+JSON.stringify({r,isDisabled,oldOriginPreserved:saved.apiKeyOrigin==='https://api.deepseek.com',noRetiredPreset:saved.preset==='deepseek'}));
      if(r.preset!=='deepseek'||r.baseUrl!=='https://api.deepseek.com/v1'||r.model!=='deepseek-chat'||!isDisabled||r.opts?.includes('qwen')||r.ui||saved.apiKeyOrigin!=='https://api.deepseek.com'||saved.preset!=='deepseek')throw Error('retired model migration failed');
    }catch(error){console.error('[snapshot] retired-model failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapPlanRevisionProbe',false)===true){
    try{
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{openCompanionBar();await submitCompanionText("计划：音量调到45%；现在音量是多少");const old=phase7.lastResult?.plan;const details=document.querySelector("#companionAgentControls .agent-plan-edit");if(!details)return {missing:true};details.open=true;const b=details.querySelector("button");b.click();for(let i=0;i<80&&phase7.sending;i++)await new Promise(r=>setTimeout(r,50));const revised=phase7.lastResult?.plan;const stale=await window.lumi.companionAsk("确认计划 "+old?.id);const before=await window.lumi.companionAsk("现在音量是多少");document.querySelector("#companionAgentControls button").click();for(let i=0;i<80&&phase7.sending;i++)await new Promise(r=>setTimeout(r,50));const after=await window.lumi.companionAsk("现在音量是多少");return {old:old?.id,revised:revised?.id,steps:revised?.steps.map(s=>s.tool),before:before.reply,stale:stale.plan?.state??null,after:after.reply,completed:phase7.lastResult?.plan?.state};})()');
      console.log('[snapshot] synthetic-plan-revision '+JSON.stringify(ui));
      if(!ui.old||!ui.revised||ui.old===ui.revised||JSON.stringify(ui.steps)!=='["player-query"]'||ui.stale==='completed'||!ui.before?.includes('60%')||!ui.after?.includes('60%')||ui.completed!=='completed')throw Error('plan revision workflow failed');
    }catch(error){console.error('[snapshot] synthetic-plan-revision failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapPlanPreflightProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-preflight');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'note.txt'),'PREFLIGHT_FIXTURE','utf8');
      if(!agentWorkspace.grant(folder))throw Error('grant failed');
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('计划：音量调到45%；读取文件 note.txt');agentWorkspace.revoke();
      const blocked=await ask('确认计划 '+p.plan?.id);const volume=await ask('现在音量是多少');
      if(!agentWorkspace.grant(folder))throw Error('regrant failed');
      const q=await ask('计划：音量调到45%；读取文件 note.txt');const completed=await ask('确认计划 '+q.plan?.id);
      const after=await ask('现在音量是多少');agentWorkspace.revoke();
      const result={blocked:blocked.plan?.state,receipts:blocked.plan?.receipts,volume:volume.reply,completed:completed.plan?.state,read:completed.plan?.receipts?.[1]?.message,after:after.reply};
      console.log('[snapshot] synthetic-plan-preflight '+JSON.stringify(result));
      if(result.blocked!=='stopped'||result.receipts?.length!==1||result.receipts[0].index!==1||result.receipts[0].status!=='blocked'||result.receipts[0].attempts!==0||!volume.reply.includes('60%')||result.completed!=='completed'||!result.read?.includes('PREFLIGHT_FIXTURE')||!after.reply.includes('45%'))throw Error('preflight failed');
    }catch(error){console.error('[snapshot] synthetic-plan-preflight failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapPresetProbe',false)===true){
    try{
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const original=await ask('计划：音量调到45%；现在音量是多少');const before=await ask('现在音量是多少');
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();await new Promise(r=>setTimeout(r,250));const details=document.querySelector("#agentPresetDetails");details.open=true;document.querySelector("#agentPresetName").value="工作模式";document.querySelector("#agentPresetForm").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,250));return true;})()');
      const saved=agentPresets.list();const afterSave=await ask('现在音量是多少');await ask('取消计划');
      const {AgentPresets}=agentPresetTools;agentPresets=new AgentPresets({dir:userDir()});
      const previewUI=await mainWindow.webContents.executeJavaScript('(async()=>{await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();document.querySelector("#agentPresetDetails").open=true;document.querySelector("#agentOverviewRefresh").click();await new Promise(r=>setTimeout(r,200));const b=[...document.querySelectorAll("#agentPresetList button")].find(x=>x.textContent==="预览使用");if(!b)return false;b.click();await new Promise(r=>setTimeout(r,250));return true;})()');
      const plan=fullAgentEngine.status(),preConfirm=await ask('现在音量是多少');const done=await ask('确认计划 '+plan?.id);const after=await ask('现在音量是多少');
      const result={ui,original:original.plan?.state,saved:saved.presets.length,afterSave:afterSave.reply,previewUI,preview:plan?.state,steps:plan?.steps.map(s=>s.tool),preConfirm:preConfirm.reply,completed:done.plan?.state,after:after.reply,before:before.reply};
      console.log('[snapshot] synthetic-plan-preset '+JSON.stringify(result));
      if(!ui||result.original!=='awaiting-confirmation'||result.saved!==1||!afterSave.reply.includes('60%')||!previewUI||result.preview!=='awaiting-confirmation'||JSON.stringify(result.steps)!=='["player-action","player-query"]'||!preConfirm.reply.includes('60%')||result.completed!=='completed'||!after.reply.includes('45%'))throw Error('preset workflow failed');
    }catch(error){console.error('[snapshot] synthetic-plan-preset failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapMemoryTransferProbe',false)===true){
    try{
      agentMemory.remember('我喜欢音量 35%');agentMemory.forgetText('我喜欢音量 35%');agentMemory.remember('我喜欢低音量');
      const input=path.join(userDir(),'qa-memory-import.json'),output=path.join(userDir(),'qa-memory-export.json');
      fs.writeFileSync(input,JSON.stringify({format:'lumi-explicit-memory',version:1,entries:[{text:'我喜欢低音量'},{text:'我喜欢深色外观'},{text:'我喜欢音量 35%'},{text:'password fixture-secret'},{text:'我喜欢深色外观'}]}),'utf8');
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings");document.querySelector("[data-category=pet]").click();document.querySelector("#settingsAgentMemoryGroup").scrollIntoView({block:"start"});const wait=()=>new Promise(r=>setTimeout(r,200));document.querySelector("#agentMemoryExport").click();await wait();const exportMessage=document.querySelector("#agentMemoryStatus").textContent;document.querySelector("#agentMemoryImport").click();await wait();const preview=document.querySelector("#agentMemoryImportItems").textContent;const summary=document.querySelector("#agentMemoryImportSummary").textContent;const count=document.querySelectorAll("#agentMemoryImportItems .agent-memory-row").length;const before=(await window.lumi.agentMemoryList()).entries.length;document.querySelector("#agentMemoryImportCancel").click();await wait();const afterCancel=(await window.lumi.agentMemoryList()).entries.length;document.querySelector("#agentMemoryImport").click();await wait();document.querySelector("#agentMemoryImportConfirm").click();await wait();const after=(await window.lumi.agentMemoryList()).entries.length;return {exportMessage,preview,summary,count,before,afterCancel,after};})()');
      const exported=JSON.parse(fs.readFileSync(output,'utf8')),mem=agentMemory.list();
      const result={ui,exported,privateExcluded:!JSON.stringify(mem).includes('fixture-secret')&&!JSON.stringify(exported).includes('id')&&!ui.preview.includes('fixture-secret')&&!ui.preview.includes('35%')&&!JSON.stringify(mem).includes('35%'),savedCount:mem.entries.length};
      console.log('[snapshot] synthetic-memory-transfer '+JSON.stringify(result));
      if(!ui.summary.includes('已忘记 1 条')||ui.count!==1||ui.before!==1||ui.afterCancel!==1||ui.after!==2||exported.entries.length!==1||exported.entries[0].text!=='我喜欢低音量'||!result.privateExcluded||result.savedCount!==2)throw Error('memory transfer UI failed');
    }catch(error){console.error('[snapshot] synthetic-memory-transfer failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapDailyCapProbe',false)===true){
    try{
      updateSettings({dnd:true});
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      let now=new Date(2026,11,24,21,59).getTime();agentDailyCap.now=()=>now;
      const p=await ask('每天 22:00 确保音量不高于 30%'),id=p.dailyCapProposal?.id,beforeCount=agentDailyCap.list().records.length;
      await ask('确认定时音量 '+id);const before=await agentPlayerBridge.run('query-state',{query:'volume'});
      if(!before.data.muted)await agentPlayerBridge.run('mute-toggle',{});
      now=agentDailyCap.list().records[0].nextAt;await runFullAgentScheduler();
      const first=agentDailyCap.list().records[0],after=await agentPlayerBridge.run('query-state',{query:'volume'});
      await runFullAgentScheduler();const noReplay=agentDailyCap.list().records[0].changeCount===1;
      await agentPlayerBridge.run('volume-set',{volume:0.2});const q=await agentPlayerBridge.run('query-state',{query:'volume'});if(!q.data.muted)await agentPlayerBridge.run('mute-toggle',{});
      now=first.nextAt;await runFullAgentScheduler();const second=agentDailyCap.list().records[0],low=await agentPlayerBridge.run('query-state',{query:'volume'});
      now=second.nextAt+6*60000;await runFullAgentScheduler();const missed=agentDailyCap.list().records[0];
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();await new Promise(r=>setTimeout(r,250));document.querySelector("#agentOverviewRefresh").click();await new Promise(r=>setTimeout(r,150));const ack=[...document.querySelectorAll("#agentOverviewList button")].find(b=>b.dataset.overviewKey?.startsWith("ack:cap:"));if(!ack)return false;ack.click();await new Promise(r=>setTimeout(r,150));return true;})()');
      const result={beforeCount,id:!!id,initial:before.data?.volume,first:first.lastOutcome,firstBefore:first.before,firstAfter:first.after,actualAfter:after.data?.volume,muted:after.data?.muted,noReplay,second:second.lastOutcome,low:low.data?.volume,lowMuted:low.data?.muted,missed:missed.lastOutcome,count:missed.changeCount,ui,unread:getAgentOverview().unread};
      console.log('[snapshot] synthetic-daily-cap '+JSON.stringify(result));
      if(beforeCount!==0||!id||result.initial!==60||result.first!=='lowered'||result.firstBefore!==60||result.firstAfter!==30||result.actualAfter!==30||!result.muted||!noReplay||result.second!=='already'||result.low!==20||!result.lowMuted||result.missed!=='missed'||result.count!==1||!ui||result.unread!==0)throw Error('daily cap lifecycle failed');
    }catch(error){console.error('[snapshot] synthetic-daily-cap failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapMetricWatchProbe',false)===true){
    try{
      updateSettings({dnd:true});const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('当音量超过 80% 时提醒我'),before=agentMetricWatch.list().records.length;
      const id=p.metricWatchProposal?.id;await ask('确认条件监控 '+id);await new Promise(r=>setTimeout(r,150));const baseline=agentMetricWatch.list().records[0];
      let now=Date.now();agentMetricWatch.now=()=>now;
      const volume=async percent=>{const plan=await ask('计划：音量调到'+percent+'%');const r=await ask('确认计划 '+plan.plan?.id);if(r.plan?.state!=='completed')throw Error('fixture volume update failed');};
      const advance=async()=>{now+=301000;await runFullAgentScheduler();};
      await volume(90);await advance();const first=agentMetricWatch.list().records[0];
      await advance();const steady=agentMetricWatch.list().records[0];
      await volume(70);await advance();const below=agentMetricWatch.list().records[0];
      await volume(85);await advance();const reentered=agentMetricWatch.list().records[0];
      const row=getAgentOverview().rows.find(r=>r.type==='metric'),calls=[];
      const muted=agentWatchAlerts.flushWatchAlerts({allowed:false,metric:agentMetricWatch});
      const once=agentWatchAlerts.flushWatchAlerts({allowed:true,metric:agentMetricWatch,present:x=>{calls.push(x);return {shown:true};}});
      const again=agentWatchAlerts.flushWatchAlerts({allowed:true,metric:agentMetricWatch,present:x=>{calls.push(x);return {shown:true};}});
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();await new Promise(r=>setTimeout(r,250));document.querySelector("#agentOverviewRefresh").click();await new Promise(r=>setTimeout(r,150));const ack=[...document.querySelectorAll("#agentOverviewList button")].find(b=>b.dataset.overviewKey?.startsWith("ack:metric:"));if(!ack)return {ack:false,cancel:false};ack.click();await new Promise(r=>setTimeout(r,150));const cancel=[...document.querySelectorAll("#agentOverviewList button")].find(b=>b.dataset.overviewKey?.startsWith("metric:"));if(!cancel)return {ack:true,cancel:false};cancel.click();const dialog=document.querySelector("#confirmModal").open;document.querySelector("#confirmOk").click();await new Promise(r=>setTimeout(r,200));return {ack:true,cancel:dialog};})()');
      const read=getAgentOverview().unread;await advance();
      const result={before,proposed:!!id,baseline:baseline?.lastValue,first:first?.changeCount,steady:steady?.changeCount,below:below?.lastMatched,reentered:reentered?.changeCount,unread:row?.unread,muted:muted.attempted,once:once.count,again:again.count,calls:calls.length,ui,read,cancelled:agentMetricWatch.list().records[0]?.status};
      console.log('[snapshot] synthetic-metric-watch '+JSON.stringify(result));
      if(before!==0||!id||result.baseline!==60||result.first!==1||result.steady!==1||result.below!==false||result.reentered!==2||result.unread!==2||result.muted||result.once!==2||result.again!==0||result.calls!==1||!ui.ack||!ui.cancel||read!==0||result.cancelled!=='cancelled')throw Error('metric watch lifecycle failed');
    }catch(error){console.error('[snapshot] synthetic-metric-watch failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapStopAllProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-stop-all');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'note.txt'),'STOP_PRIVATE_FIXTURE','utf8');agentWorkspace.grant(folder);
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      await ask('记住：测试偏好阅读');const reminder=agentTasks.create('synthetic reminder',10);
      const monitor=await ask('监控文件变化 note.txt');await ask('确认文件监控 '+monitor.fileWatchProposal?.id);
      const read=await ask('读取文件 note.txt');await ask('确认计划 '+read.plan?.id);const cacheBefore=!!agentReadSession.get('file');
      const plan=await ask('计划：音量调到45%');const watch=await ask('每隔 30 分钟检查网页变化 https://example.com/qa-watch');
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();await new Promise(r=>setTimeout(r,200));const b=document.querySelector("#agentOverviewStopAll");if(!b)return {dialog:false};b.click();const dialog=document.querySelector("#confirmModal").open;document.querySelector("#confirmCancel").click();const before=await window.lumi.agentOverviewList();b.click();document.querySelector("#confirmOk").click();await new Promise(r=>setTimeout(r,250));return {dialog,before:before.backgroundPaused};})()');
      const stopped=getAgentOverview(),cacheAfter=!!agentReadSession.get('file'),state=fullAgentEngine.status();
      const confirmed=await ask('确认计划 '+plan.plan?.id);const watchConfirmed=await ask('确认网页监控 '+watch.watchProposal?.id);
      const query=await ask('现在音量是多少'),memory=agentMemory.list();
      const result={dialog:ui.dialog,beforePaused:ui.before,cacheBefore,cacheAfter,paused:stopped.backgroundPaused,persisted:stopped.pausePersisted,scopeRevoked:!stopped.capabilities.find(c=>c.id==='hands')?.granted,monitorPaused:stopped.rows.find(r=>r.type==='file')?.state.includes('暂停'),planState:state?.state,confirmedState:confirmed.plan?.state||'none',webCount:agentWebWatch.list().records.length,volume:query.reply,reminder:agentTasks.list().tasks.find(t=>t.id===reminder.task?.id)?.status,memory:memory.entries.length};
      console.log('[snapshot] synthetic-stop-all '+JSON.stringify(result));
      if(!result.dialog||result.beforePaused||!cacheBefore||cacheAfter||!result.paused||!result.persisted||!result.scopeRevoked||!result.monitorPaused||result.planState!=='cancelled'||confirmed.plan?.state==='completed'||result.webCount!==0||!query.reply.includes('60%')||result.reminder!=='pending'||result.memory!==1)throw Error('stop-all authorization boundary failed');
    }catch(error){console.error('[snapshot] synthetic-stop-all failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapCapabilityControlProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-capability-control');fs.mkdirSync(folder,{recursive:true});const target=path.join(folder,'note.txt');fs.writeFileSync(target,'A','utf8');agentWorkspace.grant(folder);
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      await ask('记住：测试偏好阅读');const p=await ask('每隔 1 分钟检查文件变化 note.txt');await ask('确认文件监控 '+p.fileWatchProposal?.id);await new Promise(r=>setTimeout(r,150));
      const initial=getAgentOverview(),start=Date.now();agentFileWatch.now=()=>start+61000;
      const reminder=agentTasks.create('synthetic reminder',1);agentTasks.now=()=>start+61000;
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();await new Promise(r=>setTimeout(r,250));document.querySelector("#agentOverviewRefresh").click();await new Promise(r=>setTimeout(r,150));const cards=document.querySelectorAll("#agentCapabilityGrid .agent-capability-card").length;const btn=document.querySelector("[data-capability-action=pause]");if(!btn)return {cards,clicked:false};btn.click();await new Promise(r=>setTimeout(r,200));return {cards,clicked:true,text:document.querySelector("#agentCapabilityGrid").textContent};})()');
      const persisted=new AgentControl({dir:userDir()}).status(),paused=getAgentOverview();
      fs.writeFileSync(target,'B','utf8');await runFullAgentScheduler();runAgentScheduler();
      const during=agentFileWatch.list().records[0],reminderDue=agentTasks.list().tasks.find(t=>t.id===reminder.task?.id)?.status;
      mainWindow.webContents.invalidate();await mainWindow.webContents.capturePage();await new Promise(r=>setTimeout(r,700));const shot=await mainWindow.webContents.capturePage();fs.writeFileSync(path.join(userDir(),'agent-capability-ui.png'),shot.toPNG());
      const clicked=await mainWindow.webContents.executeJavaScript('(function(){const b=document.querySelector("[data-capability-action=pause]");if(!b)return false;b.click();return true;})()');await new Promise(r=>setTimeout(r,200));
      const after=getAgentOverview(),record=agentFileWatch.list().records[0],persistedAfter=new AgentControl({dir:userDir()}).status();
      const revokeUi=await mainWindow.webContents.executeJavaScript('(async()=>{const b=document.querySelector("[data-capability-action=revoke]");if(!b)return false;b.click();const dialog=document.querySelector("#confirmModal").open;if(dialog)document.querySelector("#confirmOk").click();await new Promise(r=>setTimeout(r,250));return dialog;})()');
      const revoked=getAgentOverview();
      const result={cards:ui.cards,clicked:ui.clicked,initialGranted:initial.capabilities.find(c=>c.id==='hands')?.granted,paused:paused.backgroundPaused,persisted:persisted.paused,pauseNoScan:during.changeCount===0,reminderDue,resumeClicked:clicked,resumed:!after.backgroundPaused,persistedAfter:!persistedAfter.paused,caught:record.changeCount,unread:after.unread,revokeUi,scopeRevoked:!revoked.capabilities.find(c=>c.id==='hands')?.granted,monitorPaused:revoked.rows.find(r=>r.type==='file')?.state.includes('暂停'),privateExcluded:!JSON.stringify(initial).includes('qa-capability-control')&&!JSON.stringify(initial).includes('测试偏好阅读')};
      console.log('[snapshot] synthetic-capability-control '+JSON.stringify(result));
      if(result.cards!==5||!result.clicked||!result.initialGranted||!result.paused||!result.persisted||!result.pauseNoScan||reminderDue!=='due'||!clicked||!result.resumed||!result.persistedAfter||result.caught!==1||result.unread!==1||!revokeUi||!result.scopeRevoked||!result.monitorPaused||!result.privateExcluded)throw Error('capability and pause control failed');
    }catch(error){console.error('[snapshot] synthetic-capability-control failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapJobStorageProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-job-storage');fs.mkdirSync(folder,{recursive:true});const target=path.join(folder,'note.txt');fs.writeFileSync(target,'A','utf8');agentWorkspace.grant(folder);
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('每隔 1 分钟检查文件变化 note.txt');await ask('确认文件监控 '+p.fileWatchProposal?.id);await new Promise(r=>setTimeout(r,100));
      const start=Date.now();let now=start+61000,fail=true,attempts=0;
      const {createJobWriter,atomicWrite}=require('./lib/agent-job-writer');agentFileWatch.now=()=>now;agentFileWatch.writer=createJobWriter({file:agentFileWatch.file,now:()=>now,write:(file,value)=>{
       attempts++;if(fail&&value.records.some(r=>r.lastOutcome==='changed'))return false;return atomicWrite(file,value);
      }});
      fs.writeFileSync(target,'B','utf8');await runFullAgentScheduler();const blocked=agentFileWatch.list(),view=getAgentOverview(),firstAttempts=attempts;
      fs.writeFileSync(target,'C','utf8');await runFullAgentScheduler();const noSpin=attempts===firstAttempts;
      now+=1000;await runFullAgentScheduler();const backoff=agentFileWatch.delay(agentWorkspace.scope());
      fail=false;now+=2000;await runFullAgentScheduler();const saved=agentFileWatch.list().records[0],hashB=crypto.createHash('sha256').update('B').digest('hex');
      const result={pending:blocked.pendingFinish,storage:view.storageIssues,uiStatus:view.rows.find(r=>r.type==='file')?.last,noSpin,backoff,savedOutcome:saved.lastOutcome,count:saved.changeCount,hashB:saved.lastHash===hashB,unread:getAgentOverview().unread};
      console.log('[snapshot] synthetic-job-storage '+JSON.stringify(result));
      if(!blocked.pendingFinish||!view.storageIssues.includes('文件监控')||!result.noSpin||backoff!==2000||saved.lastOutcome!=='changed'||saved.changeCount!==1||!result.hashB||result.unread!==1)throw Error('job storage recovery failed');
    }catch(error){console.error('[snapshot] synthetic-job-storage failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapWatchFailureProbe',false)===true){
    try{
      updateSettings({dnd:true});
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('每隔 30 分钟检查网页变化 https://example.com/qa-watch');await ask('确认网页监控 '+p.watchProposal?.id);await new Promise(r=>setTimeout(r,150));
      const baseline=agentWebWatch.list().records[0],start=Date.now();let now=start+1800000*8;agentWebWatch.now=()=>now;
      await runFullAgentScheduler();const failed=agentWebWatch.list().records[0],view=getAgentOverview(),calls=qaWebWatchCalls;
      await runFullAgentScheduler();const noReplay=qaWebWatchCalls===calls;
      now=failed.nextAt;await runFullAgentScheduler();const changed=agentWebWatch.list().records[0];
      const pendingBefore=getAgentOverview().unread,muted=agentWatchAlerts.flushWatchAlerts({allowed:false,web:agentWebWatch});
      agentWebWatch=new agentWebWatchTools.AgentWebWatch({dir:userDir(),now:()=>now});
      const notices=[],show=x=>{notices.push(x);return {shown:true};};const one=agentWatchAlerts.flushWatchAlerts({allowed:true,web:agentWebWatch,present:show});const two=agentWatchAlerts.flushWatchAlerts({allowed:true,web:agentWebWatch,present:show});
      const result={baseline:baseline.lastOutcome,failed:failed.lastOutcome,lastVerifiedUnchanged:failed.lastSuccessAt===baseline.lastSuccessAt,hashUnchanged:failed.lastHash===baseline.lastHash,failedCount:failed.changeCount,view:view.rows[0]?.last,calls,noReplay,changed:changed.lastOutcome,observed:changed.changedAt===now,pendingBefore,muted:muted.attempted,one,two,notices: notices.length,unread:getAgentOverview().unread};
      console.log('[snapshot] synthetic-watch-failure '+JSON.stringify(result));
      if(result.baseline!=='baseline'||result.failed!=='failed'||!result.lastVerifiedUnchanged||!result.hashUnchanged||result.failedCount!==0||result.view!=='暂无法检查'||calls!==2||!noReplay||result.changed!=='changed'||!result.observed||pendingBefore!==1||result.muted||one.count!==1||two.count!==0||notices.length!==1||result.unread!==1)throw Error('watch failure/coalescing lifecycle failed');
    }catch(error){console.error('[snapshot] synthetic-watch-failure failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapWatchAlertProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-alerts');fs.mkdirSync(folder,{recursive:true});const target=path.join(folder,'note.txt');fs.writeFileSync(target,'ALERT_FIXTURE_A','utf8');agentWorkspace.grant(folder);
      updateSettings({dnd:true});
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const w=await ask('每隔 30 分钟检查网页变化 https://example.com/qa-watch');await ask('确认网页监控 '+w.watchProposal?.id);
      const f=await ask('每隔 1 分钟检查文件变化 note.txt');await ask('确认文件监控 '+f.fileWatchProposal?.id);
      await new Promise(r=>setTimeout(r,150));
      const start=Date.now();agentWebWatch.now=()=>start+1801000;agentFileWatch.now=()=>start+1801000;await runFullAgentScheduler();
      fs.writeFileSync(target,'ALERT_FIXTURE_B','utf8');agentWebWatch.now=()=>start+3602000;agentFileWatch.now=()=>start+3602000;await runFullAgentScheduler();
      const muted=getAgentOverview();let deliveries=[];
      const show=summary=>{deliveries.push(summary);return {shown:true};};
      const suppressed=agentWatchAlerts.flushWatchAlerts({allowed:false,web:agentWebWatch,file:agentFileWatch,scope:agentWorkspace.scope(),present:show});
      updateSettings({dnd:false});await new Promise(r=>setTimeout(r,100));
      const first=agentWatchAlerts.flushWatchAlerts({allowed:true,web:agentWebWatch,file:agentFileWatch,scope:agentWorkspace.scope(),present:show});
      const next=agentWatchAlerts.flushWatchAlerts({allowed:true,web:agentWebWatch,file:agentFileWatch,scope:agentWorkspace.scope(),present:show});
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();document.querySelector("#agentOverviewRefresh").click();await new Promise(r=>setTimeout(r,250));const button=[...document.querySelectorAll("#agentOverviewList button")].find(b=>b.dataset.overviewKey?.startsWith("ack:file:"));if(!button)return false;button.click();await new Promise(r=>setTimeout(r,200));return true;})()');
      const after=getAgentOverview(),webRow=after.rows.find(r=>r.type==='web'),fileRow=after.rows.find(r=>r.type==='file');
      const raw=fs.readFileSync(path.join(userDir(),'agent-file-watch.json'),'utf8');
      const result={mutedUnread:muted.unread,mutedPending:muted.rows.reduce((n,r)=>n+(r.pending||0),0),suppressed:suppressed.attempted,first,next,deliveries,ui,afterUnread:after.unread,webUnread:webRow?.unread,fileUnread:fileRow?.unread,contentsExcluded:!raw.includes('ALERT_FIXTURE')};
      console.log('[snapshot] synthetic-watch-alerts '+JSON.stringify(result));
      if(result.mutedUnread!==2||result.mutedPending!==2||result.suppressed||first.count!==2||first.tasks!==2||next.count!==0||deliveries.length!==1||!ui||result.afterUnread!==1||result.webUnread!==1||result.fileUnread!==0||!result.contentsExcluded)throw Error('watch alert reliability failed');
    }catch(error){console.error('[snapshot] synthetic-watch-alerts failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapWebWatchProbe',false)===true){
    try{
      const p=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("每隔 30 分钟检查网页变化 https://example.com/qa-watch")');
      const before=agentWebWatch.list().records.length;
      const confirmed=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('确认网页监控 '+p.watchProposal?.id)+')');
      await new Promise(r=>setTimeout(r,100));
      const baseline=agentWebWatch.list().records[0];
      const time=Date.now();agentWebWatch.now=()=>time+1801000;await runFullAgentScheduler();
      const unchanged=agentWebWatch.list().records[0];
      agentWebWatch.now=()=>time+3602000;await runFullAgentScheduler();
      const changed=agentWebWatch.list().records[0];
      const listed=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("查看网页监控")');
      const cancelled=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('取消网页监控 '+p.watchProposal?.id)+')');
      agentWebWatch.now=()=>time+7204000;await runFullAgentScheduler();
      const raw=fs.readFileSync(path.join(userDir(),'agent-web-watch.json'),'utf8');
      const result={before,proposed:!!p.watchProposal,confirmed:confirmed.reply,baseline:baseline?.lastOutcome,unchanged:unchanged?.lastOutcome,changed:changed?.lastOutcome,count:changed?.changeCount,listed:listed.reply,cancelled:cancelled.reply,calls:qaWebWatchCalls,textNotStored:!raw.includes('Stable text')&&!raw.includes('Changed text')};
      console.log('[snapshot] synthetic-web-watch '+JSON.stringify(result));
      if(before!==0||!result.proposed||baseline?.lastOutcome!=='baseline'||unchanged?.lastOutcome!=='unchanged'||changed?.lastOutcome!=='changed'||changed.changeCount!==1||qaWebWatchCalls!==3||!result.textNotStored||!result.cancelled.includes('已取消'))throw new Error('Web monitor change lifecycle not verified');
    }catch(error){console.error('[snapshot] synthetic-web-watch failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapRecoverySeedProbe',false)===true){
    try{
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('计划：音量调到45%；现在音量是多少；电脑状态');
      if(p.plan?.steps?.length!==3)throw Error('no recovery seed plan');
      await ask('确认计划 '+p.plan.id);throw Error('seed interruption did not exit');
    }catch(error){console.error('[snapshot] recovery seed failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapRecoveryProbe',false)===true){
    try{
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const record=agentPlanJournal.list().entries.find(e=>e.state==='interrupted');
      if(!record?.recoverable)throw Error('no interrupted safe recovery');
      const before=await ask('现在音量是多少');
      const ui=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,500));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();document.querySelector("#agentOverviewRefresh").click();await new Promise(r=>setTimeout(r,250));const button=[...document.querySelectorAll("#agentOverviewPlans button")].find(b=>b.textContent==="恢复预览");if(!button)return false;button.click();return true;})()');
      await new Promise(r=>setTimeout(r,350));const proposal={plan:fullAgentEngine.status()};
      const completed=await ask('确认计划 '+proposal.plan?.id);
      const after=await ask('现在音量是多少');
      const result={record:record.state,oldReceipts:record.receipts.map(r=>r.status),ui,proposal:proposal.plan?.state,steps:proposal.plan?.steps.map(s=>s.tool),completed:completed.plan?.state,before:before.reply,after:after.reply,consumed:!agentPlanJournal.recovery(record.id)};
      console.log('[snapshot] recovery-restarted '+JSON.stringify(result));
      if(result.record!=='interrupted'||!result.ui||JSON.stringify(result.oldReceipts)!=='["completed"]'||result.proposal!=='awaiting-confirmation'||JSON.stringify(result.steps)!=='["player-query","computer-status"]'||result.completed!=='completed'||!before.reply.includes('60%')||!after.reply.includes('60%')||!result.consumed)throw Error('recovery replay boundary failed');
    }catch(error){console.error('[snapshot] recovery restart failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapFileWorkflowProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-file-workflow');fs.mkdirSync(folder,{recursive:true});const from=path.join(folder,'input.md'),dest=path.join(folder,'summary.md');fs.writeFileSync(from,'Synthetic local source\nfixture line','utf8');agentWorkspace.grant(folder);
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('工作流：摘要文件 input.md 到 summary.md');const read=await ask('确认计划 '+p.plan?.id);
      const afterRead=fs.existsSync(dest);qaWorkflowConsent=false;const denied=await ask('继续工作流');const noModel=qaWorkflowAnalysisCalls===0,afterDenied=fs.existsSync(dest);
      qaWorkflowConsent=true;const draft=await ask('继续工作流');const beforeSave=fs.existsSync(dest);
      const saved=await ask('确认计划 '+draft.plan?.id);const contents=fs.readFileSync(dest,'utf8');
      const repeated=await ask('工作流：摘要文件 input.md 到 summary.md');await ask('确认计划 '+repeated.plan?.id);const duplicate=await ask('继续工作流');const blocked=await ask('确认计划 '+duplicate.plan?.id);
      const result={source:read.workflow?.sourceKind,read:read.workflow?.state,afterRead,denied:denied.workflow?.state,noModel,afterDenied,draft:draft.workflow?.state,beforeSave,saved:saved.workflow?.state,contents,blocked:blocked.workflow?.state,original:fs.readFileSync(from,'utf8'),unchanged:fs.readFileSync(dest,'utf8')===contents,modelCalls:qaWorkflowAnalysisCalls};
      console.log('[snapshot] synthetic-file-workflow '+JSON.stringify(result));
      if(result.source!=='file'||result.read!=='ready-analysis'||afterRead||!noModel||afterDenied||result.draft!=='awaiting-save-confirmation'||beforeSave||result.saved!=='completed'||contents!=='Synthetic summary\nSynthetic second line'||result.blocked!=='blocked-save'||!result.unchanged||result.original!=='Synthetic local source\nfixture line'||result.modelCalls!==2)throw Error('local file summary workflow failed');
    }catch(error){console.error('[snapshot] synthetic-file-workflow failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapWorkspaceSearchProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-workspace-search');fs.mkdirSync(path.join(folder,'notes'),{recursive:true});fs.writeFileSync(path.join(folder,'note.txt'),'fixture-only text\nALPHA marker\nother\nalpha again','utf8');fs.writeFileSync(path.join(folder,'notes','summary.md'),'alpha marker\nprivate fixture text','utf8');fs.writeFileSync(path.join(folder,'.hidden.md'),'alpha','utf8');agentWorkspace.grant(folder);
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('搜索工作目录：alpha'),before=p.plan?.receipts?.length;
      const done=await ask('确认计划 '+p.plan?.id);
      const receipt=done.plan?.receipts?.[0],text=receipt?.message||'';
      const choices=done.fileSearchChoices||[];
      const chosen=choices.find(x=>x.relative==='note.txt');
      if(!chosen)throw Error('no selectable search result');
      const follow=await ask('读取搜索结果 '+chosen.index+' '+chosen.token);
      const followDone=await ask('确认计划 '+follow.plan?.id);
      const staleChoice=chosen.token;
      const newSearch=await ask('搜索工作目录：marker');await ask('确认计划 '+newSearch.plan?.id);
      const stale=await ask('读取搜索结果 '+chosen.index+' '+staleChoice);
      const second=await ask('搜索工作目录：alpha');agentWorkspace.revoke();
      const revoked=await ask('确认计划 '+second.plan?.id);
      const result={before,source:p.source,state:p.plan?.state,step:p.plan?.steps?.[0]?.tool,completed:done.plan?.state,text,follow:follow.plan?.state,followCompleted:followDone.plan?.state,followRead:followDone.reply.includes('fixture-only text'),staleBlocked:!stale.plan,revoked:revoked.plan?.state,privateExcluded:!text.includes('private fixture text')&&!text.includes('fixture-only text')&&!text.includes('.hidden.md')};
      console.log('[snapshot] synthetic-workspace-search '+JSON.stringify(result));
      if(before!==0||p.source!=='local'||result.state!=='awaiting-confirmation'||result.step!=='file-search'||result.completed!=='completed'||!text.includes('note.txt')||!text.includes('notes/summary.md')||!text.includes('2、4')||revoked.plan?.state!=='stopped'||result.follow!=='awaiting-confirmation'||result.followCompleted!=='completed'||!result.followRead||!result.staleBlocked||!result.privateExcluded)throw Error('workspace search workflow failed');
    }catch(error){console.error('[snapshot] synthetic-workspace-search failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapOverviewProbe',false)===true){
    try{
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const folder=path.join(userDir(),'qa-overview');fs.mkdirSync(folder,{recursive:true});fs.writeFileSync(path.join(folder,'note.txt'),'OVERVIEW_PRIVATE_FIXTURE','utf8');agentWorkspace.grant(folder);
      const f=await ask('监控文件变化 note.txt');await ask('确认文件监控 '+f.fileWatchProposal?.id);
      const r=await ask('10 分钟后检查电脑状态');await ask('确认定时检查 '+r.routineProposal?.id);
      const p=await ask('计划：现在音量是多少');
      const inspect=await mainWindow.webContents.executeJavaScript('(async()=>{await new Promise(r=>setTimeout(r,600));await window.__snapshot("settings-system");document.querySelector("[data-category=agent]").click();document.querySelector("#agentOverviewRefresh").click();await new Promise(r=>setTimeout(r,400));const data=await window.lumi.agentOverviewList();return {data,rows:document.querySelectorAll("#agentOverviewList .agent-overview-row").length,plans:document.querySelector("#agentOverviewPlans").textContent,visible:!document.querySelector("#settingsAgentOverviewGroup").hidden&&document.querySelector("[data-category=agent]").getAttribute("aria-pressed")==="true"&&document.querySelector("#settingsAgentOverviewGroup").getBoundingClientRect().top<window.innerHeight&&document.querySelector("#settingsAgentOverviewGroup").getBoundingClientRect().bottom>0}})()');
      mainWindow.webContents.invalidate();await mainWindow.webContents.capturePage();await new Promise(r=>setTimeout(r,700));const shot=await mainWindow.webContents.capturePage();fs.writeFileSync(path.join(userDir(),'agent-overview-ui.png'),shot.toPNG());
      const click=await mainWindow.webContents.executeJavaScript('(async()=>{const btn=[...document.querySelectorAll("#agentOverviewList button")].find(b=>b.dataset.overviewKey.startsWith("file:"));if(!btn)throw Error("missing cancel");btn.click();const dialog=document.querySelector("#confirmModal").open;document.querySelector("#confirmCancel").click();const before=await window.lumi.agentOverviewList();btn.click();document.querySelector("#confirmOk").click();await new Promise(r=>setTimeout(r,150));const after=await window.lumi.agentOverviewList();return {dialog,before,after,text:document.querySelector("#agentOverviewList").textContent}})()');
      const raw=JSON.stringify(inspect.data),result={rows:inspect.rows,plans:inspect.plans,visible:inspect.visible,active:inspect.data.active,dialog:click.dialog,before:click.before.rows.find(r=>r.type==='file')?.active,after:click.after.rows.find(r=>r.type==='file')?.active,otherActive:click.after.rows.find(r=>r.type==='routine')?.active,privateExcluded:!raw.includes('OVERVIEW_PRIVATE_FIXTURE')&&!raw.includes('lastHash')&&!raw.includes('qa-overview'),planPending:p.plan?.state};
      console.log('[snapshot] synthetic-agent-overview '+JSON.stringify(result));
      if(result.rows!==2||result.active!==2||!result.visible||!result.dialog||!result.before||result.after!==false||!result.otherActive||!result.privateExcluded||result.planPending!=='awaiting-confirmation')throw Error('overview UI lifecycle failed');
    }catch(error){console.error('[snapshot] synthetic-agent-overview failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapMemoryPlanProbe',false)===true){
    try{
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      await ask('记住：我喜欢音量 35%');await ask('记住：我喜欢深色外观');await ask('记住：项目 Lumi 使用文本记录');
      const local=await ask('用记忆规划：按我喜欢的音量设置');
      const before=await ask('现在音量是多少');const committed=await ask('确认计划 '+local.plan?.id);const after=await ask('现在音量是多少');
      const denied=await ask('用记忆规划：检查 Lumi 项目状态');const deniedCalls=qaMemoryPlanCalls;
      qaMemoryConsent=true;const accepted=await ask('用记忆规划：检查 Lumi 项目状态');const payload=qaMemoryPlanRequest?.messages?.[1]?.content;
      const receipt=await ask('确认计划 '+accepted.plan?.id);
      const noExtra=!!payload&&!payload.includes('深色')&&!payload.includes('35%')&&payload.includes('项目 Lumi 使用文本记录');
      const result={localSource:local.source,localState:local.plan?.state,localStep:local.plan?.steps?.[0]?.args,before:before.reply,after:after.reply,committed:committed.plan?.state,deniedCalls,denied:denied.reply,modelSource:accepted.source,modelState:accepted.plan?.state,modelCalls:qaMemoryPlanCalls,noExtra,receipt:receipt.plan?.state};
      console.log('[snapshot] synthetic-memory-plan '+JSON.stringify(result));
      if(local.source!=='memory-local'||local.plan?.state!=='awaiting-confirmation'||local.plan?.steps?.[0]?.args?.args?.volume!==0.35||committed.plan?.state!=='completed'||!after.reply.includes('35%')||deniedCalls!==0||accepted.source!=='memory-model'||accepted.plan?.state!=='awaiting-confirmation'||qaMemoryPlanCalls!==1||!noExtra||receipt.plan?.state!=='completed')throw Error('memory plan lifecycle failed');
    }catch(error){console.error('[snapshot] synthetic-memory-plan failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapFileWatchProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-file-watch');fs.mkdirSync(folder,{recursive:true});const file=path.join(folder,'note.txt');
      fs.writeFileSync(file,'WATCH_FIXTURE_ALPHA','utf8');if(!agentWorkspace.grant(folder))throw Error('grant failed');
      const ask=input=>mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify(input)+')');
      const p=await ask('每隔 1 分钟检查文件变化 note.txt');
      const before=agentFileWatch.list().records.length;const id=p.fileWatchProposal?.id;
      if(!id)throw Error('no file watch proposal');
      await ask('确认文件监控 '+id);await new Promise(r=>setTimeout(r,100));
      const baseline=agentFileWatch.list().records[0];
      const time=Date.now();agentFileWatch.now=()=>time+61000;await runFullAgentScheduler();
      const unchanged=agentFileWatch.list().records[0];
      fs.writeFileSync(file,'WATCH_FIXTURE_BETA','utf8');agentFileWatch.now=()=>time+122000;await runFullAgentScheduler();
      const changed=agentFileWatch.list().records[0];
      agentWorkspace.revoke();agentFileWatch.now=()=>time+183000;await runFullAgentScheduler();
      const paused=agentFileWatch.list().records[0];const listed=await ask('查看文件监控');
      agentWorkspace.grant(folder);await runFullAgentScheduler();const caught=agentFileWatch.list().records[0];
      const cancelled=await ask('取消文件监控 '+id);agentFileWatch.now=()=>time+244000;await runFullAgentScheduler();
      const final=agentFileWatch.list().records[0],raw=fs.readFileSync(path.join(userDir(),'agent-file-watch.json'),'utf8');
      const result={before,baseline:baseline?.lastOutcome,unchanged:unchanged?.lastOutcome,changed:changed?.lastOutcome,count:changed?.changeCount,paused:paused?.checkedAt===changed?.checkedAt,listed:listed.reply,caught:caught?.lastOutcome,cancelled:cancelled.reply,stopped:final?.status==='cancelled'&&final?.checkedAt===caught?.checkedAt,textNotStored:!raw.includes('WATCH_FIXTURE_ALPHA')&&!raw.includes('WATCH_FIXTURE_BETA')};
      console.log('[snapshot] synthetic-file-watch '+JSON.stringify(result));
      if(before!==0||result.baseline!=='baseline'||result.unchanged!=='unchanged'||result.changed!=='changed'||result.count!==1||!result.paused||result.caught!=='unchanged'||!result.stopped||!result.textNotStored)throw Error('file watch lifecycle failed');
    }catch(error){console.error('[snapshot] synthetic-file-watch failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapWorkflowProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-workflow');fs.mkdirSync(folder,{recursive:true});agentWorkspace.grant(folder);
      const dest=path.join(folder,'summary.md');
      const read=await mainWindow.webContents.executeJavaScript('(async()=>{const p=await window.lumi.companionAsk("工作流：摘要网页 https://example.com/qa-workflow → summary.md");return window.lumi.companionAsk("确认计划 "+p.plan?.id);})()');
      const afterRead=fs.existsSync(dest);
      const denied=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("继续工作流")');
      const noModel=qaWorkflowAnalysisCalls===0,afterDenied=fs.existsSync(dest);
      qaWorkflowConsent=true;
      const draft=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("继续工作流")');
      const beforeSave=fs.existsSync(dest);
      const saved=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('确认计划 '+draft.plan?.id)+')');
      const evidence={read:read.workflow?.state,afterRead,denied:denied.workflow?.state,noModel,afterDenied,draft:draft.workflow?.state,beforeSave,saved:saved.workflow?.state,contents:fs.existsSync(dest)?fs.readFileSync(dest,'utf8'):null,mockModelCalls:qaWorkflowAnalysisCalls};
      console.log('[snapshot] synthetic-result-workflow '+JSON.stringify(evidence));
      if(evidence.read!=='ready-analysis'||afterRead||evidence.denied!=='ready-analysis'||!noModel||afterDenied||evidence.draft!=='awaiting-save-confirmation'||beforeSave||evidence.saved!=='completed'||evidence.contents!=='Synthetic summary\nSynthetic second line'||evidence.mockModelCalls!==1)throw new Error('Staged workflow approval or file output not verified');
      agentWorkspace.revoke();
    }catch(error){console.error('[snapshot] synthetic-result-workflow failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapPartialTaskProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-partial-workspace');fs.mkdirSync(folder,{recursive:true});
      const target=path.join(folder,'note.txt');fs.writeFileSync(target,'base','utf8');agentWorkspace.grant(folder);
      const task=await mainWindow.webContents.executeJavaScript('(async()=>{const p=await window.lumi.companionAsk("计划：追加文件 note.txt：one line；读取网页 https://example.com/qa-page");return window.lumi.companionAsk("确认计划 "+p.plan?.id);})()');
      const afterFailure=fs.readFileSync(target,'utf8');
      const resume=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("继续计划")');
      const recovered=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('确认计划 '+resume.plan?.id)+')');
      const afterRecovery=fs.readFileSync(target,'utf8');
      const id=agentFileUndo.list().entries[0]?.id;
      const undone=await mainWindow.webContents.executeJavaScript('(async()=>{const p=await window.lumi.companionAsk('+JSON.stringify('撤销文件编辑 '+id)+');return window.lumi.companionAsk("确认计划 "+p.plan?.id);})()');
      const restored=fs.readFileSync(target,'utf8');
      const second=await mainWindow.webContents.executeJavaScript('(async()=>{const p=await window.lumi.companionAsk("追加文件 note.txt：second line");return window.lumi.companionAsk("确认计划 "+p.plan?.id);})()');
      const secondId=agentFileUndo.list().entries[0]?.id;
      const undoPreview=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('撤销文件编辑 '+secondId)+')');
      fs.writeFileSync(target,'synthetic external change','utf8');
      const undoStopped=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('确认计划 '+undoPreview.plan?.id)+')');
      const evidence={partial:task.plan?.state,receipts:task.plan?.receipts?.map(r=>r.status),reply:task.reply,afterFailure,resumeSteps:resume.plan?.steps?.map(s=>s.tool),recovered:recovered.plan?.state,afterRecovery,attempts:qaPartialWebAttempts,undo:undone.plan?.state,restored,second:second.plan?.state,undoStopped:undoStopped.plan?.state,final:fs.readFileSync(target,'utf8'),modelEnabled:settings.companionAiEnabled};
      console.log('[snapshot] partial-task '+JSON.stringify(evidence));
      if(evidence.partial!=='stopped'||evidence.receipts?.join(',')!=='completed,failed'||!task.reply.includes('已完成')||!task.reply.includes('失败')||afterFailure!=='base\none line'||evidence.resumeSteps?.join(',')!=='web-read'||evidence.recovered!=='completed'||afterRecovery!==afterFailure||evidence.attempts!==2||restored!=='base'||evidence.undo!=='completed'||evidence.second!=='completed'||evidence.undoStopped!=='stopped'||evidence.final!=='synthetic external change'||evidence.modelEnabled)throw new Error('Partial task recovery repeated side effects or failed to preserve changes');
      agentWorkspace.revoke();
    }catch(error){console.error('[snapshot] partial-task failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapFileEditProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-edit-workspace');fs.mkdirSync(folder,{recursive:true});
      const target=path.join(folder,'note.txt');fs.writeFileSync(target,'Alpha\r\nBeta','utf8');
      agentWorkspace.grant(folder);
      const p=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("替换文件 note.txt：Beta → Gamma")');
      const prior=fs.readFileSync(target,'utf8');
      const changed=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('确认计划 '+p.plan?.id)+')');
      const actual=fs.readFileSync(target,'utf8');
      const undo=agentFileUndo.list().entries[0];
      const journal=fs.readFileSync(path.join(userDir(),'agent-file-undo.json'),'utf8');
      const restored=await mainWindow.webContents.executeJavaScript(
        '(async()=>{const p=await window.lumi.companionAsk('+JSON.stringify('撤销文件编辑 '+undo?.id)+');return window.lumi.companionAsk("确认计划 "+p.plan?.id);})()'
      );
      const original=fs.readFileSync(target,'utf8');
      const stalePlan=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("追加文件 note.txt：new text")');
      fs.writeFileSync(target,'synthetic intervening change','utf8');
      const stale=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('确认计划 '+stalePlan.plan?.id)+')');
      const final=fs.readFileSync(target,'utf8');
      const evidence={preview:p.plan?.state,prior,changed:changed.plan?.state,actual,undoState:undo?.state,encrypted:!journal.includes('Alpha')&&!journal.includes(Buffer.from('Alpha\r\nBeta').toString('base64')),restored:restored.plan?.state,original,stale:stale.plan?.state,final};
      console.log('[snapshot] secure-file-edit '+JSON.stringify(evidence));
      if(evidence.preview!=='awaiting-confirmation'||prior!=='Alpha\r\nBeta'||evidence.changed!=='completed'||actual!=='Alpha\r\nGamma'||undo?.state!=='applied'||!evidence.encrypted||evidence.restored!=='completed'||original!=='Alpha\r\nBeta'||evidence.stale!=='stopped'||final!=='synthetic intervening change')throw new Error('Secure file edit or undo not confirmed');
      agentWorkspace.revoke();
    }catch(error){console.error('[snapshot] secure-file-edit failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(checkboxSnapshot()){
    try{
      const view=await mainWindow.webContents.executeJavaScript("(async()=>{const $=id=>document.getElementById(id);await showEyesPanel();const select=$('agentEyesSelect');select.value='window:qa:0';select.dispatchEvent(new Event('change'));await operateSelectedWindow('inspect');const list=$('agentEyesCheckboxes'),target=$('agentEyesCheckboxTarget'),button=$('agentEyesCheckboxSet');const onlyAllowed=list.options.length===2&&list.options[1].textContent.includes('Word wrap')&&!list.textContent.includes('Send private data');list.value='42,8';list.dispatchEvent(new Event('change'));const needsTarget=button.disabled;target.value='on';target.dispatchEvent(new Event('change'));return {onlyAllowed,needsTarget,ready:!button.disabled};})()");
      qaCheckboxDecision=false;const denied=await mainWindow.webContents.executeJavaScript("(async()=>{await setEyeCheckbox();return {status:document.getElementById('agentEyesStatus').textContent,hidden:document.getElementById('agentEyesCheckboxGroup').hidden};})()");const noChange=qaCheckboxRuns===0&&!qaCheckboxState;
      await mainWindow.webContents.executeJavaScript("(async()=>{await operateSelectedWindow('inspect');const box=document.getElementById('agentEyesCheckboxes'),target=document.getElementById('agentEyesCheckboxTarget');box.value='42,8';box.dispatchEvent(new Event('change'));target.value='on';target.dispatchEvent(new Event('change'));})()");
      qaCheckboxDecision=true;const approved=await mainWindow.webContents.executeJavaScript("(async()=>{await setEyeCheckbox();return {status:document.getElementById('agentEyesStatus').textContent,hidden:document.getElementById('agentEyesCheckboxGroup').hidden};})()");
      const stale=await mainWindow.webContents.executeJavaScript('window.lumi.eyesSetCheckbox({id:"window:qa:0",controlId:"42,8",desired:false})');
      const result={view,denied,noChange,approved,verified:qaCheckboxRuns===1&&qaCheckboxState,staleBlocked:!stale.ok};
      if(!Object.values(view).every(Boolean)||!denied.hidden||!denied.status.includes('未确认')||!noChange||!approved.hidden||!approved.status.includes('已读回确认')||!result.verified||!result.staleBlocked)throw Error('checkbox UI '+JSON.stringify(result));
      console.log('[snapshot] checkbox-ui '+JSON.stringify(result));app.exit(0);return;
    }catch(error){console.error('[snapshot] checkbox-ui failed',error?.message||'unknown');app.exit(1);return;}
  }
  if(store.get('snapCrossAppUIProbe',false)===true){
    try{
      const shown=await mainWindow.webContents.executeJavaScript(
        '(async()=>{await showEyesPanel();const select=document.querySelector("#agentEyesSelect");select.value="window:qa:0";select.dispatchEvent(new Event("change"));document.querySelector("#agentEyesInspect").click();await new Promise(r=>setTimeout(r,200));const tabs=document.querySelector("#agentEyesTabs");tabs.value="42,7";tabs.dispatchEvent(new Event("change"));return {tabs:tabs.options.length,visible:!document.querySelector("#agentEyesTabsGroup").hidden,enabled:!document.querySelector("#agentEyesTabSelect").disabled,local:document.querySelector("#agentEyesAnswer").textContent};})()'
      );
      await new Promise(r=>setTimeout(r,500));const bounds=mainWindow.getBounds();mainWindow.setBounds({...bounds,height:Math.max(RESIZE_MIN.height,bounds.height-1)});await new Promise(r=>setTimeout(r,100));mainWindow.setBounds(bounds);await new Promise(r=>setTimeout(r,500));
      const shot=await mainWindow.webContents.capturePage();fs.writeFileSync(path.join(userDir(),'agent-cross-app-ui.png'),shot.toPNG());
      const denied=await mainWindow.webContents.executeJavaScript(
        '(async()=>{document.querySelector("#agentEyesTabSelect").click();await new Promise(r=>setTimeout(r,200));const reason=document.querySelector("#agentEyesStatus").textContent;return {reason,hidden:document.querySelector("#agentEyesTabsGroup").hidden};})()'
      );
      console.log('[snapshot] cross-app-ui synthetic '+JSON.stringify({shown,denied}));
      if(shown.tabs!==2||!shown.visible||!shown.enabled||!shown.local.includes('Synthetic tab')||!denied.reason.includes('未确认')||!denied.hidden)throw new Error('Cross-app UI selection failed closed');
    }catch(error){console.error('[snapshot] cross-app-ui failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapEyesUIProbe',false)===true){
    try{
      const result=await mainWindow.webContents.executeJavaScript(
        '(async()=>{await showEyesPanel();const select=document.querySelector("#agentEyesSelect"),btn=document.querySelector("#agentEyesCapture"),panel=document.querySelector("#companionEyesPanel");select.value="window:qa:0";select.dispatchEvent(new Event("change"));return {visible:!panel.hidden,options:select.options.length,enabled:!btn.disabled,previewHidden:document.querySelector("#agentEyesPreview").hidden};})()'
      );
      await new Promise(r=>setTimeout(r,500));
      const bounds=mainWindow.getBounds();mainWindow.setBounds({...bounds,height:Math.max(RESIZE_MIN.height,bounds.height-1)});await new Promise(r=>setTimeout(r,100));mainWindow.setBounds(bounds);await new Promise(r=>setTimeout(r,500));
      const shot=await mainWindow.webContents.capturePage();fs.writeFileSync(path.join(userDir(),'agent-eyes-ui.png'),shot.toPNG());
      const denied=await mainWindow.webContents.executeJavaScript(
        '(async()=>{document.querySelector("#agentEyesCapture").click();await new Promise(r=>setTimeout(r,200));const status=document.querySelector("#agentEyesStatus").textContent,preview=document.querySelector("#agentEyesPreview"),analyze=document.querySelector("#agentEyesAnalyze");closeEyesPanel();return {status,previewHidden:preview.hidden,analysisDisabled:analyze.disabled,cleared:!preview.hasAttribute("src")};})()'
      );
      console.log('[snapshot] eyes-ui synthetic '+JSON.stringify({result,denied}));
      if(!result.visible||result.options!==2||!result.enabled||!result.previewHidden||!denied.status.includes('无法获取')||!denied.previewHidden||!denied.analysisDisabled||!denied.cleared)throw new Error('Window observation UI did not fail closed in snapshot');
    }catch(error){console.error('[snapshot] eyes-ui failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapCrossToolProbe',false)===true){
    try{
      const folder=path.join(userDir(),'qa-cross-tool-workspace');fs.mkdirSync(folder,{recursive:true});agentWorkspace.grant(folder);
      const before=await mainWindow.webContents.executeJavaScript('(async()=>{const p=await window.lumi.companionAsk("计划：新建文本文件 note.txt：synthetic artifact；读取文件 note.txt");return {id:p.plan?.id,state:p.plan?.state};})()');
      const existed=fs.existsSync(path.join(folder,'note.txt'));
      const confirm=await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk('+JSON.stringify('确认计划 '+before.id)+')');
      const after=await mainWindow.webContents.executeJavaScript(
        '(async()=>{const duplicate=await window.lumi.companionAsk("新建文本文件 note.txt：replacement");const deny=await window.lumi.companionAsk("确认计划 "+duplicate.plan?.id);const p=await window.lumi.companionAsk("确保音量至少70%");const r=await window.lumi.companionAsk("确认计划 "+p.plan?.id);const q=await window.lumi.companionAsk("确保音量至少65%");const skip=await window.lumi.companionAsk("确认计划 "+q.plan?.id);const actual=await window.lumi.companionAsk("现在音量是多少");const eyes=await window.lumi.eyesList();const grant=await window.lumi.eyesAuthorize("window:1:0");const upload=await window.lumi.eyesAnalyze({image:"fake",question:"fake"});const journal=await window.lumi.companionAsk("查看执行记录");return {journal:journal.reply,overwrite:deny.plan?.state,goal:r.plan?.state,goalReceipt:r.plan?.receipts?.[0]?.message,skip:skip.plan?.receipts?.[0]?.message,volume:actual.queryReceipt?.data?.volume,eyes:eyes.ok,grant:grant.ok,upload:upload.ok};})()'
      );
      const actualFile=fs.readFileSync(path.join(folder,'note.txt'),'utf8');
      console.log('[snapshot] cross-tools '+JSON.stringify({before,existed,created:confirm.plan?.state,actualFile,after}));
      if(before.state!=='awaiting-confirmation'||existed||confirm.plan?.state!=='completed'||actualFile!=='synthetic artifact'||after.overwrite!=='stopped'||after.goal!=='completed'||after.volume!==70||!after.skip?.includes('无需修改')||after.eyes||after.grant||after.upload||!after.journal?.includes("文件新建")||after.journal.includes("synthetic artifact"))throw new Error('Cross-tool boundaries or goal check not verified');
      agentWorkspace.revoke();
    }catch(error){console.error('[snapshot] cross-tools failed',error?.message||'unknown');app.exit(1);return;}
  }

  if(store.get('snapAgentUIProbe',false)===true){
    try{
      const preview=await mainWindow.webContents.executeJavaScript(
        '(async()=>{openCompanionBar();await submitCompanionText("计划：音量调到70%；现在音量是多少");const wrap=document.querySelector("#companionAgentControls");const b=wrap.querySelector("button");return {visible:!wrap.hidden,confirm:b?.textContent,plain:!!document.querySelector(".agent-receipt-text"),state:phase7.lastResult?.plan?.state};})()'
      );
      await new Promise(r=>setTimeout(r,500));
      const bounds=mainWindow.getBounds();mainWindow.setBounds({...bounds,height:Math.max(RESIZE_MIN.height,bounds.height-1)});await new Promise(r=>setTimeout(r,100));mainWindow.setBounds(bounds);await new Promise(r=>setTimeout(r,500));
      const image=await mainWindow.webContents.capturePage();
      fs.writeFileSync(path.join(userDir(),'agent-plan-ui.png'),image.toPNG());
      const after=await mainWindow.webContents.executeJavaScript(
        '(async()=>{const before=await window.lumi.companionAsk("现在音量是多少");document.querySelector("#companionAgentControls button").click();for(let i=0;i<80&&phase7.sending;i++)await new Promise(r=>setTimeout(r,50));const wrap=document.querySelector("#companionAgentControls");const volume=await window.lumi.companionAsk("现在音量是多少");return {before:before.queryReceipt?.data?.volume,after:volume.queryReceipt?.data?.volume,complete:phase7.lastResult?.plan?.state,hidden:wrap.hidden};})()'
      );
      console.log('[snapshot] full-agent-ui '+JSON.stringify({preview,after}));
      if(!preview.visible||!preview.plain||preview.state!=='awaiting-confirmation'||!preview.confirm?.includes('确认')||after.before!==60||after.after!==70||after.complete!=='completed'||!after.hidden)throw new Error('Agent UI confirmation did not execute verified plan');
    }catch(error){console.error('[snapshot] full-agent-ui failed',error?.message||'unknown');app.exit(1);return;}
  }

  if (store.get('snapProactiveProbe', false) === true) {
    try {
      // Synthetic observations across three local days; no wall-clock wait or
      // notification/capture of real behavior. Same persisted suggestions as production.
      agentHabits.settings({enabled:true,proactive:true});
      const realNow=agentHabits.now,now=Date.now();
      for(let i=2;i>=0;i--){agentHabits.now=()=>now-i*86400000;agentHabits.observe('volume-set',{volume:.8});}
      agentHabits.now=realNow;
      const suppressed=agentHabits.claimSuggestion({allowed:false})===null;
      const offered=!!agentHabits.claimSuggestion({allowed:true});
      const duplicate=agentHabits.claimSuggestion({allowed:true})===null;
      const result=await mainWindow.webContents.executeJavaScript(
        '(async()=>{const before=await window.lumi.companionAsk("现在音量是多少");const why=await window.lumi.companionAsk("查看主动建议");const proposal=await window.lumi.companionAsk("采纳建议");const pending=await window.lumi.companionAsk("现在音量是多少");const executed=await window.lumi.companionAsk("确认计划 "+proposal.plan?.id);const after=await window.lumi.companionAsk("现在音量是多少");await window.lumi.companionAsk("清除习惯");const cleared=await window.lumi.companionAsk("查看主动建议");return {before:before.queryReceipt?.data?.volume,why:why.reply,proposed:proposal.plan?.state,pending:pending.queryReceipt?.data?.volume,executed:executed.plan?.state,after:after.queryReceipt?.data?.volume,cleared:cleared.reply};})()'
      );
      console.log('[snapshot] proactive-suggestion '+JSON.stringify({...result,suppressed,offered,duplicate}));
      if(!suppressed||!offered||!duplicate||result.before!==60||result.pending!==60||result.proposed!=='awaiting-confirmation'||result.executed!=='completed'||result.after!==80||!result.why.includes('80%')||!result.cleared.includes('没有未过期'))throw new Error('Proactive suggestion did not respect actual confirmation and forgetting');
    }catch(error){console.error('[snapshot] proactive-suggestion failed',error?.message||'unknown');app.exit(1);return;}
  }

  if (store.get('snapHabitRoutineProbe', false) === true) {
    try {
      await runFullAgentScheduler();
      const result=await mainWindow.webContents.executeJavaScript(
        '(async()=>{const seed=await window.lumi.companionAsk("查看定时检查");const enable=await window.lumi.companionAsk("开启习惯学习");const p=await window.lumi.companionAsk("计划：音量调到75%；现在音量是多少");const r=await window.lumi.companionAsk("确认计划 "+p.plan?.id);const habit=await window.lumi.companionAsk("查看习惯");const scheduled=await window.lumi.companionAsk("每天 09:30 检查电脑状态");const pre=await window.lumi.companionAsk("查看定时检查");const confirmed=await window.lumi.companionAsk("确认定时检查 "+scheduled.routineProposal?.id);const cancelled=await window.lumi.companionAsk("取消定时检查 "+scheduled.routineProposal?.id);await window.lumi.companionAsk("关闭习惯学习");await window.lumi.companionAsk("清除习惯");const cleared=await window.lumi.companionAsk("查看习惯");return {seed:seed.reply,learning:enable.reply,action:r.plan?.state,habit:habit.reply,pending:scheduled.routineProposal?.id,notCreated:!pre.reply.includes(scheduled.routineProposal?.id),confirmed:confirmed.reply,cancelled:cancelled.reply,cleared:cleared.reply};})()'
      );
      console.log('[snapshot] habits-routines '+JSON.stringify(result));
      if(!result.seed.includes('检查完成')||!result.learning.includes('已开启')||result.action!=='completed'||!result.habit.includes('75%')||!result.pending||!result.notCreated||!result.confirmed.includes(result.pending)||!result.cancelled.includes('已取消')||!result.cleared.includes('暂无足够'))throw new Error('Habit or routine lifecycle not confirmed');
    }catch(error){console.error('[snapshot] habits-routines failed',error?.message||'unknown');app.exit(1);return;}
  }

  if (store.get('snapPlanProbe', false) === true) {
    try {
      const folder = path.join(userDir(),'qa-plan-workspace');
      fs.mkdirSync(folder,{recursive:true});
      fs.writeFileSync(path.join(folder,'note.txt'),'synthetic plan fixture','utf8');
      if(!agentWorkspace.grant(folder))throw new Error('QA scope unavailable');
      const result = await mainWindow.webContents.executeJavaScript(
        '(async()=>{const before=await window.lumi.companionAsk("现在音量是多少");const proposal=await window.lumi.companionAsk("计划：音量调到70%；现在音量是多少");const pending=await window.lumi.companionAsk("现在音量是多少");const confirm=await window.lumi.companionAsk("确认计划 "+proposal.plan?.id);const after=await window.lumi.companionAsk("现在音量是多少");const filePlan=await window.lumi.companionAsk("计划：列出工作目录；读取文件 note.txt");const files=await window.lumi.companionAsk("确认计划 "+filePlan.plan?.id);return {before:before.queryReceipt?.data?.volume,pending:pending.queryReceipt?.data?.volume,proposed:proposal.plan?.state,execution:confirm.plan?.state,receipt:confirm.plan?.receipts?.[0]?.status,after:after.queryReceipt?.data?.volume,fileState:files.plan?.state,fileContents:files.plan?.receipts?.[1]?.message};})()'
      );
      console.log('[snapshot] full-agent-plan '+JSON.stringify(result));
      if(result.before!==60||result.pending!==60||result.proposed!=='awaiting-confirmation'||result.execution!=='completed'||result.receipt!=='completed'||result.after!==70||result.fileState!=='completed'||!result.fileContents?.includes('synthetic plan fixture'))throw new Error('Full plan / scoped file path not confirmed');
      agentWorkspace.revoke();
    } catch(error){console.error('[snapshot] full-agent-plan failed',error?.message||'unknown');app.exit(1);return;}
  }

  if (store.get('snapAgentProbe', false) === true) {
    try {
      const before = await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("现在音量多少")');
      const expected = store.get('snapExpectedVolume', null);
      if (Number.isFinite(expected) && before?.queryReceipt?.data?.volume !== expected) {
        throw new Error('Saved startup volume was overwritten');
      }
      const result = await mainWindow.webContents.executeJavaScript(
        'window.lumi.companionAsk("声音大一点")',
      );
      const receipt = result?.actionReceipts?.[0];
      console.log('[snapshot] agent-probe ' + JSON.stringify({ action: receipt?.action, status: receipt?.status, reason: receipt?.reason }));
      if (receipt?.action !== 'volume-up' || receipt?.status !== 'completed' || receipt?.reason !== 'renderer-confirmed') {
        throw new Error('Agent did not receive verified renderer ACK');
      }
      const query = await mainWindow.webContents.executeJavaScript('window.lumi.companionAsk("现在音量多少")');
      console.log('[snapshot] agent-query ' + JSON.stringify({ route: query?.route, status: query?.queryReceipt?.status, volume: query?.queryReceipt?.data?.volume }));
      if (query?.route !== 'live-player-query' || query?.queryReceipt?.status !== 'completed' || !Number.isInteger(query.queryReceipt.data?.volume) || (Number.isInteger(before?.queryReceipt?.data?.volume) && query.queryReceipt.data.volume !== Math.min(100,before.queryReceipt.data.volume + 5))) {
        throw new Error('Agent live player query was not verified');
      }
    } catch (error) {
      console.error('[snapshot] agent-probe failed', error?.message || 'unknown');
      app.exit(1);
      return;
    }
  }

  // Real renderer material controls probe, only in isolated snapshot mode.
  if (store.get('snapMaterialProbe', false) === true) {
    try {
      await mainWindow.webContents.executeJavaScript('window.__snapshot("settings")');
      const modes = await mainWindow.webContents.executeJavaScript(`(async () => {
        const root = document.documentElement;
        const report = [];
        for (const mode of ['classic','aurora','midnight','crystal']) {
          document.querySelector('[data-material-mode="' + mode + '"]').click();
          await new Promise(r => setTimeout(r, 180));
          report.push({ mode: root.dataset.material, native: root.dataset.nativeMaterial || 'none',
            selected: document.querySelector('[data-material-mode="' + mode + '"]').getAttribute('aria-pressed'),
            pane: getComputedStyle(root).getPropertyValue('--material-pane-alpha').trim() });
        }
        document.querySelector('[data-material-mode="aurora"]').click();
        const slider = document.querySelector('#materialOpacity');
        slider.value = '45'; slider.dispatchEvent(new Event('input', {bubbles:true}));
        await new Promise(r => setTimeout(r, 650));
        return { report, opacity: getComputedStyle(root).getPropertyValue('--material-pane-alpha').trim(),
          value: document.querySelector('#materialOpacityValue').textContent,
          persisted: (await window.lumi.loadState()).materialTheme };
      })()`);
      console.log('[snapshot] material-probe ' + JSON.stringify(modes));
      if (modes?.report?.length !== 4 || modes.report.some((r) => r.selected !== 'true')
        || modes.report.map(r => r.mode).join(',') !== 'classic,aurora,midnight,crystal'
        || modes.opacity !== '0.45' || modes.value !== '45%' || modes.persisted?.opacity !== 45) {
        throw new Error('Material switch, slider or persistence was not verified');
      }
      await mainWindow.webContents.executeJavaScript('document.querySelector("#resetMaterial").click()');
    } catch (error) {
      console.error('[snapshot] material-probe failed', error?.message || 'unknown');
      app.exit(1);
      return;
    }
  }

  // Developer-only: check actual desktop form navigation without showing
  // the pet window or playing an audio file.
  if (store.get('snapFormProbe', false) === true) {
    try {
      const result = await mainWindow.webContents.executeJavaScript(`(async () => {
        await window.__snapshot("nowplaying");
        const before = await window.lumi.companionAsk("当前播放什么歌");
        const queueBefore = await window.lumi.companionAsk("队列有几首");
        document.querySelector('[data-product-form="workbench"]').click();
        const workbench = document.body.dataset.productForm;
        document.querySelector('.tab[data-tab="liked"]').click();
        document.querySelector('[data-product-form="space"]').click();
        const space = document.body.dataset.productForm;
        document.querySelector('[data-product-form="workbench"]').click();
        const returned = document.body.dataset.tab;
        const after = await window.lumi.companionAsk("当前播放什么歌");
        const queueAfter = await window.lumi.companionAsk("队列有几首");
        return { workbench, space, returned, trackBefore: before?.queryReceipt?.data?.title,
          trackAfter: after?.queryReceipt?.data?.title, queueBefore: queueBefore?.queryReceipt?.data?.count,
          queueAfter: queueAfter?.queryReceipt?.data?.count,
          selected: document.querySelector('[data-product-form="workbench"]').getAttribute('aria-pressed') };
      })()`);
      console.log('[snapshot] form-probe ' + JSON.stringify(result));
      if (result?.workbench !== 'workbench' || result?.space !== 'space' || result?.returned !== 'liked'
        || !result.trackBefore || result.trackAfter !== result.trackBefore || result.queueBefore < 1
        || result.queueAfter !== result.queueBefore || result.selected !== 'true') {
        throw new Error('Product form switch did not preserve player state');
      }
    } catch (error) {
      console.error('[snapshot] form-probe failed', error?.message || 'unknown');
      app.exit(1);
      return;
    }
  }


  if(store.get('snapMemoryEditProbe',false)===true){
    try {
      const owner=mainWindow.webContents;
      const view=await owner.executeJavaScript(`(async()=>{
        const $=id=>document.getElementById(id),wait=ms=>new Promise(r=>setTimeout(r,ms));
        await window.__snapshot('settings');document.querySelector('[data-category=pet]').click();
        const remembered=await lumi.agentMemoryRemember('我喜欢音量 35%');await lumi.agentMemoryRemember('项目 Lumi 合成记录');await refreshAgentMemory();
        const first=remembered.entry;
        const oldPlan=await lumi.companionAsk('用记忆规划：按我喜欢的音量设置');
        const planPending=oldPlan.plan?.state==='awaiting-confirmation'&&oldPlan.plan?.steps?.[0]?.args?.args?.volume===.35;
        const editButton=()=>[...document.querySelectorAll('#agentMemoryList .agent-memory-row')].find(row=>row.textContent.includes('35%'))?.querySelector('.agent-memory-edit-button');
        editButton().click();for(let i=0;i<100&&!memoryEditId;i++)await wait(15);
        const original=!$('agentMemoryEditForm').hidden&&$('agentMemoryEditOriginal').value===first.text;
        $('agentMemoryEditText').value='我喜欢音量 45%';const oldId=memoryEditId;
        $('agentMemoryEditCancel').click();await wait(40);
        const cancelPreserved=(await lumi.agentMemoryList()).entries.some(e=>e.id===first.id&&e.text===first.text);
        const cancelledReplay=!(await lumi.agentMemoryEditSave({id:oldId,text:'我喜欢音量 45%'})).ok;
        editButton().click();for(let i=0;i<100&&!memoryEditId;i++)await wait(15);const navId=memoryEditId;
        document.querySelector('[data-category=player]').click();await wait(30);
        const navDenied=!(await lumi.agentMemoryEditSave({id:navId,text:'我喜欢音量 45%'})).ok&&$('agentMemoryEditForm').hidden;
        document.querySelector('[data-category=pet]').click();editButton().click();for(let i=0;i<100&&!memoryEditId;i++)await wait(15);
        $('agentMemoryEditText').value='密码 test';await saveMemoryEdit();
        const sensitiveBlocked=(await lumi.agentMemoryList()).entries.some(e=>e.id===first.id)&&$('agentMemoryStatus').textContent.includes('敏感');
        $('agentMemoryEditText').value='项目 Lumi 合成记录';await saveMemoryEdit();
        const duplicateBlocked=$('agentMemoryStatus').textContent.includes('同样')&&(await lumi.agentMemoryList()).entries.length===2;
        const finalId=memoryEditId;$('agentMemoryEditText').value='我喜欢音量 45%';$('agentMemoryEditSave').click();
        for(let i=0;i<100&&!$('agentMemoryEditForm').hidden;i++)await wait(15);await wait(30);
        const corrected=(await lumi.agentMemoryList()).entries;
        const saved=corrected.length===2&&corrected.some(e=>e.id!==first.id&&e.text==='我喜欢音量 45%')&&!corrected.some(e=>e.id===first.id);
        const noReplay=!(await lumi.agentMemoryEditSave({id:finalId,text:'错误内容'})).ok;
        const stale=await lumi.companionAsk('确认计划 '+oldPlan.plan.id);
        const staleDenied=stale.reply.includes('记忆已改变')&&!stale.plan;
        const current=await lumi.companionAsk('现在音量是多少');
        const unchangedVolume=current.queryReceipt?.data?.volume===60;
        const updatedPlan=await lumi.companionAsk('用记忆规划：按我喜欢的音量设置');
        const correctPlan=updatedPlan.plan?.state==='awaiting-confirmation'&&updatedPlan.plan?.steps?.[0]?.args?.args?.volume===.45;
        $('agentMemorySearch').value='Lumi';$('agentMemorySearch').dispatchEvent(new Event('input'));
        const searchable=$('agentMemoryList').textContent.includes('项目 Lumi')&&!$('agentMemoryList').textContent.includes('45%');
        $('agentMemorySearch').value='';$('agentMemorySearch').dispatchEvent(new Event('input'));$('agentMemoryKind').value='preference';$('agentMemoryKind').dispatchEvent(new Event('change'));
        const filtered=$('agentMemoryList').textContent.includes('45%')&&!$('agentMemoryList').textContent.includes('项目 Lumi');
        return {planPending,original,cancelPreserved,cancelledReplay,navDenied,sensitiveBlocked,duplicateBlocked,saved,noReplay,staleDenied,unchangedVolume,correctPlan,searchable,filtered};
      })()`);
      const reloaded=new AgentMemory({dir:userDir()}),disk=reloaded.list(),persisted=disk.entries.some(e=>e.text==='我喜欢音量 45%')&&!disk.entries.some(e=>e.text.includes('35%'))&&reloaded.isForgotten('我喜欢音量 35%');
      const checks={...view,persisted,noOldPlaintext:!fs.readFileSync(reloaded.file,'utf8').includes('35%'),modelDisabled:!settings.companionAiEnabled,voiceDisabled:!settings.voiceEnabled&&!settings.voiceInputEnabled};
      if(Object.values(checks).some(v=>v!==true))throw Error('memory edit '+JSON.stringify(checks));
      console.log('[snapshot] memory-edit '+JSON.stringify({...checks,realNetwork:false}));app.exit(0);return;
    }catch(error){console.error('[snapshot] memory-edit failed',error?.message||'unknown');app.exit(1);return;}
  }
  if (store.get('snapMemoryProbe', false) === true) {
    try {
      const result = await mainWindow.webContents.executeJavaScript(`(async () => {
        await window.__snapshot("settings");
        document.querySelector('[data-category="pet"]').click();
        const sample = "我喜欢爵士乐";
        document.querySelector("#agentMemoryInput").value = sample;
        document.querySelector("#agentMemoryForm").dispatchEvent(new Event("submit", {bubbles:true,cancelable:true}));
        await new Promise(r => setTimeout(r, 250));
        const added = document.querySelectorAll("#agentMemoryList .agent-memory-row").length;
        const recall = await window.lumi.companionAsk("查看记忆");
        const visible = document.querySelector("#agentMemoryList").textContent.includes(sample);
        document.querySelector("#agentMemoryList .agent-memory-row button").click();
        document.querySelector("#confirmOk").click();
        await new Promise(r => setTimeout(r, 250));
        const remaining = (await window.lumi.agentMemoryList()).entries.length;
        return { added, visible, recalled: recall?.route === 'local-memory' && recall.reply.includes(sample), remaining };
      })()`);
      console.log('[snapshot] memory-probe ' + JSON.stringify(result));
      if (result?.added !== 1 || !result.visible || !result.recalled || result.remaining !== 0) {
        throw new Error('Explicit local memory was not verified');
      }
    } catch (error) {
      console.error('[snapshot] memory-probe failed', error?.message || 'unknown');
      app.exit(1);
      return;
    }
  }

  if (store.get('snapTasksProbe', false) === true) {
    try {
      const result = await mainWindow.webContents.executeJavaScript(`(async () => {
        await window.__snapshot("settings");
        document.querySelector('[data-category="system"]').click();
        const initial = await window.lumi.agentTasksList();
        const overdue = initial.tasks.find(t => t.id === 'qa-overdue');
        document.querySelector("#agentTaskText").value = '虚构测试提醒';
        document.querySelector("#agentTaskMinutes").value = '10';
        document.querySelector("#agentTaskForm").dispatchEvent(new Event("submit", { bubbles:true, cancelable:true }));
        await new Promise(r => setTimeout(r, 250));
        const visible = document.querySelector("#agentTaskList").textContent.includes('虚构测试提醒');
        const listed = await window.lumi.companionAsk('查看提醒');
        await window.lumi.companionAsk('取消提醒：虚构测试提醒');
        await window.lumi.agentTaskChange({id:'qa-overdue',status:'completed'});
        const final = await window.lumi.agentTasksList();
        return { overdue: overdue?.status, noNotificationAttempt: overdue?.attemptedAt === null, visible,
          recalled: listed?.route === 'local-task' && listed.reply.includes('虚构测试提醒'),
          cancelled: final.tasks.some(t => t.text === '虚构测试提醒' && t.status === 'cancelled'),
          completed: final.tasks.some(t => t.id === 'qa-overdue' && t.status === 'completed') };
      })()`);
      console.log('[snapshot] tasks-probe ' + JSON.stringify(result));
      if (result?.overdue !== 'due' || !result.noNotificationAttempt || !result.visible || !result.recalled || !result.cancelled || !result.completed) {
        throw new Error('Local task lifecycle or DND/snapshot safety was not verified');
      }
    } catch (error) {
      console.error('[snapshot] tasks-probe failed', error?.message || 'unknown');
      app.exit(1);
      return;
    }
  }

  if(store.get('snapVoiceOutputProbe',false)===true){
    try{
      // Test renderer state machine with a synthetic adapter only. No actual OS
      // speech engine, audio output, microphone, or external model is accessed.
      const init=await petWindow.webContents.executeJavaScript('(function(){const events=[];let cancels=0;const c=LumiVoiceOutput.createVoiceOutput({adapter:{speak:(t,v,cb)=>events.push(cb),cancel:()=>cancels++},notify:s=>{lumi.petVoiceState(s);lumiMotion.setSpeaking(s.state==="speaking","audio");}});window.__qaVoice={c,events,cancels:()=>cancels};lumi.onPetVoiceStop(()=>c.stop("explicit-stop"));c.start("Synthetic reply A",{});events[0].start();lumiMotion.setSpeaking(true,"bubble");lumiMotion.setSpeaking(false,"bubble");return {speaking:lumiMotion.getDebugState().speaking,state:c.status()};})()');
      await new Promise(r=>setTimeout(r,200));
      const button=await mainWindow.webContents.executeJavaScript('(function(){const b=document.querySelector("#companionSpeechStop");const visible=!b.hidden;b.click();return visible;})()');
      await new Promise(r=>setTimeout(r,200));
      const stopped=await petWindow.webContents.executeJavaScript('(function(){const q=window.__qaVoice;const state=q.c.status(),cancelled=q.cancels(),speaking=lumiMotion.getDebugState().speaking;q.c.start("Synthetic reply B",{});q.events[1].start();q.events[0].end();const staleSafe=q.c.status()==="speaking";q.events[1].end();return {state,cancelled,speaking,staleSafe,final:q.c.status()};})()');
      await new Promise(r=>setTimeout(r,150));
      const hidden=await mainWindow.webContents.executeJavaScript('document.querySelector("#companionSpeechStop").hidden');
      await petWindow.webContents.executeJavaScript('(function(){const q=window.__qaVoice;q.c.start("Synthetic reply C",{});q.events[2].start();})()');
      updateSettings({dnd:true});await new Promise(r=>setTimeout(r,150));
      const dnd=await petWindow.webContents.executeJavaScript('(function(){const q=window.__qaVoice;return {idle:q.c.status()==="idle",cancelled:q.cancels()};})()');
      updateSettings({dnd:false});
      const result={init,button,stopped,hidden,dnd};console.log('[snapshot] synthetic-voice-output '+JSON.stringify(result));
      if(init.state!=='speaking'||!init.speaking||!button||stopped.state!=='idle'||stopped.cancelled!==1||stopped.speaking||!stopped.staleSafe||stopped.final!=='idle'||!hidden||!dnd.idle||dnd.cancelled!==2)throw Error('voice output cancel/animation lifecycle failed');
    }catch(error){console.error('[snapshot] synthetic-voice-output failed',error?.message||'unknown');app.exit(1);return;}
  }
  if (store.get('snapVoiceProbe', false) === true) {
    try {
      const result = await mainWindow.webContents.executeJavaScript(`(async () => {
        await window.__snapshot("settings");
        document.querySelector('[data-category="ai"]').click();
        const status = await window.lumi.voiceStatus();
        const denied = await window.lumi.voiceBegin();
        const inputToggle = document.querySelector('[data-system-toggle="voiceInputEnabled"]');
        document.querySelector("#btnCompanionOpen").click();
        await new Promise(r => setTimeout(r, 150));
        return { defaultDisabled: status.enabled === false && status.available === false,
          beginDenied: denied.ok === false, inputToggle: inputToggle.getAttribute("aria-pressed"),
          voiceButton: !!document.querySelector("#companionVoice") && !document.querySelector("#companionBar").hidden,
          cancelHidden: document.querySelector("#companionVoiceCancel").hidden };
      })()`);
      const pet = await petWindow.webContents.executeJavaScript(`(() => {
        if (!window.lumiMotion) return null;
        window.lumiMotion.setCompanionPhase("listening");
        const listening = window.lumiMotion.getCompanionPhase().phase;
        window.lumiMotion.setCompanionPhase("done");
        return {listening, restored: window.lumiMotion.getCompanionPhase().phase === ""};
      })()`);
      console.log('[snapshot] voice-probe ' + JSON.stringify({ ...result, pet }));
      if (!result?.defaultDisabled || !result.beginDenied || result.inputToggle !== 'false' || !result.voiceButton
        || !result.cancelHidden || pet?.listening !== 'listening' || !pet.restored) {
        throw new Error('Voice default permission or listening feedback was not verified');
      }
    } catch (error) {
      console.error('[snapshot] voice-probe failed', error?.message || 'unknown');
      app.exit(1);
      return;
    }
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

if (IS_ISLAND_PROBE) {
  app.whenReady().then(() => probeIsland(islandExecutable)).then(ok => {
    console.log(ok ? '[island-probe] ready and exited' : '[island-probe] failed');
    app.exit(ok ? 0 : 2);
  }).catch(() => app.exit(2));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', exitMini);

  app.whenReady().then(async () => {
    const dir = userDir();
    fs.mkdirSync(dir, { recursive: true });
    store = new Store(dir);
    agentControl=new AgentControl({dir});({paused:agentAutomationPaused,persisted:agentPausePersisted}=agentControl.status());
    repairStoredTrackText();

    // Phase 6：本地记忆在启动时就完成初始化与跨日结算，随后广播给两个窗口。
    petMemory = new PetMemory({ dir });
    chatSessionBook=require('./lib/agent-chat-sessions').makeChatSessions({dir,protect:text=>{if(!safeStorage?.isEncryptionAvailable?.())throw Error('encryption unavailable');return safeStorage.encryptString(text).toString('base64');},unprotect:sealed=>{if(!safeStorage?.isEncryptionAvailable?.())throw Error('encryption unavailable');return safeStorage.decryptString(Buffer.from(sealed,'base64'));}});
    agentMemory = new AgentMemory({ dir });
    agentMemoryTransfer=createMemoryTransfer({memory:agentMemory});
    agentMemoryEditor=require('./lib/agent-memory-editor').createMemoryEditor({getMemory:()=>agentMemory,getOwner:()=>mainWindow&&!mainWindow.isDestroyed()?mainWindow.webContents:null,canSave:()=>!(activeMemoryBasis&&companionBusyRequest?.planExecuting)});
    agentTasks = new AgentTasks({ dir });
    agentHabits = new agentHabitTools.AgentHabits({dir});
    agentRoutines = new agentRoutineTools.AgentRoutines({dir});
    agentWebWatch = new agentWebWatchTools.AgentWebWatch({dir});
    agentFileWatch = new agentFileWatchTools.AgentFileWatch({dir});
    agentMetricWatch=new agentMetricTools.AgentMetricWatch({dir});
    agentDailyCap=new agentDailyCapTools.AgentDailyCap({dir});
    agentPresets=new agentPresetTools.AgentPresets({dir});
    agentPlanJournal=new agentJournalTools.AgentPlanJournal({dir});
    agentFileUndo=new agentFileUndoTools.FileUndoStore({dir,
      protect:text=>{if(!safeStorage?.isEncryptionAvailable?.())throw Error('encryption unavailable');return safeStorage.encryptString(text).toString('base64');},
      unprotect:sealed=>{if(!safeStorage?.isEncryptionAvailable?.())throw Error('encryption unavailable');return safeStorage.decryptString(Buffer.from(sealed,'base64'));},
    });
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
    if(!IS_SNAPSHOT&&process.platform==='win32'){
      try{localVoiceReady=(await invokeLocalVoice({root:ROOT,mode:'probe'})).ok===true;}catch{localVoiceReady=false;}
    }
    loadVoiceProviderConfig();
    if(!IS_SNAPSHOT&&process.argv.includes('--lumi-configure-deepseek-stdin')){
      if(localVoiceReady&&!store.get('voiceProvider'))voiceProviderConfig.update({preset:'windows',baseUrl:'',model:'zh-CN',clearApiKey:true});
      await commissionDeepSeekFromStdin();
    }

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
    runAgentScheduler();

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

    initializeIsland();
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

  app.on('before-quit', event => {
    studio?.close();
    if (island?.child) {
      quiting = true;
      event.preventDefault();
      void island.stop().finally(() => app.quit());
      return;
    }
    linkedMusic.disconnect();
    quiting = true;
    stopAgentTaskTimer();
    stopFullAgentTimer();
    webWatchController?.abort();
    invalidateVoiceCapture();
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
