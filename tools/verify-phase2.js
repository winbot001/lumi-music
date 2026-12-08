#!/usr/bin/env node
'use strict';

/* ---------------------------------------------------------------
   LumiMusic · Phase 2 真机验收脚本

   在真实 Electron 里加载 renderer/pet.html：
   1. 5 套面罩微屏实拍（eq / wave / radar / ring / glyph-dizzy）
   2. --pet-preview 调试栏（含面罩 5 键切换区）
   3. --snapshot sleep / wake / dance 回归 + renderer console error 统计
   4. 眼条 / 高光几何校验 + 面罩模式联动校验

   运行：
     $env:ELECTRON_RUN_AS_NODE = $null
     node_modules/electron/dist/electron.exe tools/verify-phase2.js --no-sandbox
   图片与 report.json 输出到 .agent-progress/phase2-verify/
---------------------------------------------------------------*/

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// 高 DPI 截图：面罩细节按 2.5x 真实像素渲染，裁剪出来才够清晰。
app.commandLine.appendSwitch('force-device-scale-factor', '2.5');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, '.agent-progress', 'phase2-verify');
const PET_HTML = path.join(ROOT, 'renderer', 'pet.html');
const PREVIEW_SIZE = { width: 600, height: 520 };

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const issues = [];
const checks = [];
let win = null;
let commandCount = 0;
let dragStarts = 0;
let dragEnds = 0;

function recordIssue(entry) {
  issues.push(entry);
}

function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? null : detail });
  if (!ok) console.error('[phase2][FAIL] ' + name + (detail ? ' :: ' + JSON.stringify(detail) : ''));
  else console.log('[phase2][ok] ' + name);
}

function trackWindow(target) {
  target.webContents.on('console-message', (event, level, message) => {
    const lvl = typeof level === 'number' ? level : event && event.level;
    const text = typeof message === 'string' ? message : event && event.message;
    if (typeof lvl === 'number' && lvl >= 2) recordIssue({ kind: 'console', level: lvl, text: String(text) });
  });
  target.webContents.on('render-process-gone', (_event, details) => {
    recordIssue({ kind: 'render-process-gone', details });
  });
  target.webContents.on('preload-error', (_event, preloadPath, error) => {
    recordIssue({ kind: 'preload-error', preloadPath, message: String(error && error.message) });
  });
}

async function evaluate(code) {
  return win.webContents.executeJavaScript(code, true);
}

async function loadPet(query) {
  await win.loadFile(PET_HTML, query ? { query } : undefined);
  await wait(1100);
}

async function shot(name) {
  const image = await win.webContents.capturePage();
  fs.writeFileSync(path.join(OUT, name), image.toPNG());
  console.log('[phase2] captured ' + name);
}

// 面罩特写：裁剪 .matrix-screen（与 #visorClip 同尺寸）周边，保留头部与眼条上下文。
async function visorShot(name) {
  const info = await evaluate(`(() => {
    const el = document.querySelector('.matrix-screen');
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, iw: window.innerWidth, ih: window.innerHeight };
  })()`);
  const image = await win.webContents.capturePage();
  const size = image.getSize();
  const display = await evaluate('window.devicePixelRatio || 1');
  const scale = size.width / info.iw || display;
  const pad = 40;
  const rect = {
    x: Math.max(0, Math.round((info.x - pad) * scale)),
    y: Math.max(0, Math.round((info.y - pad) * scale)),
    width: Math.round((info.w + pad * 2) * scale),
    height: Math.round((info.h + pad * 2) * scale),
  };
  rect.width = Math.min(rect.width, size.width - rect.x);
  rect.height = Math.min(rect.height, size.height - rect.y);
  const cropped = image.crop(rect);
  fs.writeFileSync(path.join(OUT, name), cropped.toPNG());
  console.log('[phase2] captured ' + name + ' (' + rect.width + 'x' + rect.height + ')');
}

async function visorState() {
  return evaluate(`(() => {
    const display = document.querySelector('.visor-display');
    const body = document.body;
    return {
      mode: display ? display.dataset.mode : null,
      bodyClass: body.className,
      visorMode: window.lumiMotion ? window.lumiMotion.getDebugState().visorMode : null,
      visorOverride: window.lumiMotion ? window.lumiMotion.getDebugState().visorOverride : null,
      speaking: body.classList.contains('speaking'),
      charging: body.classList.contains('core-charging'),
    };
  })()`);
}

// 眼条 / 高光几何：每次截图前都确认白色高光仍完整落在青色眼条内。
async function eyeGeometry(label) {
  const data = await evaluate(`(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; };
    const cores = [...document.querySelectorAll('.eye-core')].map(rect);
    const bars = [...document.querySelectorAll('.eye-cyan')].map(rect);
    const svg = document.getElementById('petSvg').getBoundingClientRect();
    return { cores, bars, svg: { x: svg.x, y: svg.y, w: svg.width, h: svg.height } };
  })()`);
  const tolerance = 0.8;
  const nested =
    data.cores.length === 2 &&
    data.bars.length === 2 &&
    data.cores.every(
      (core, i) =>
        core.x >= data.bars[i].x - tolerance &&
        core.y >= data.bars[i].y - tolerance &&
        core.x + core.w <= data.bars[i].x + data.bars[i].w + tolerance &&
        core.y + core.h <= data.bars[i].y + data.bars[i].h + tolerance
    );
  check(`eye-core stays inside eye-bar · ${label}`, nested, data);
  return data;
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  // pet.js 会通过 preload 读取双击间隔；验收窗口补一个最小实现，避免噪音报错。
  ipcMain.handle('app:info', () => ({ version: 'phase2-verify', doubleClickDelay: 500, isDev: true }));
  ipcMain.handle('state:load', () => ({}));
  ipcMain.handle('state:save', () => true);
  ipcMain.on('pet:interactive', () => {});
  ipcMain.on('pet:command', () => {
    commandCount += 1;
  });
  ipcMain.on('pet:open-player', () => {});
  ipcMain.on('pet:quit', () => {});
  ipcMain.on('pet:context-menu', () => {});
  ipcMain.on('pet:drag-start', () => {
    dragStarts += 1;
  });
  ipcMain.on('pet:drag-end', () => {
    dragEnds += 1;
  });

  win = new BrowserWindow({
    ...PREVIEW_SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
    },
  });
  trackWindow(win);
  win.setAlwaysOnTop(true, 'screen-saver');

  // ---------------------------------------------------------------- preview + panel
  await loadPet({ preview: '1' });
  win.showInactive();
  await wait(900);

  const panel = await evaluate(`(() => {
    const panel = document.getElementById('debugPanel');
    return {
      exists: !!panel,
      visorButtons: [...document.querySelectorAll('[data-visor]')].map((b) => b.dataset.visor),
      visorLive: !!(document.getElementById('dbgVisor')),
      preview: !!window.LUMI_PET_PREVIEW,
    };
  })()`);
  check('preview debug panel exists', panel.exists, panel);
  check(
    'preview panel has 5 visor keys (+auto)',
    panel.visorButtons.length === 6 &&
      ['eq', 'wave', 'radar', 'ring', 'glyph'].every((id) => panel.visorButtons.includes(id)),
    panel.visorButtons
  );
  check('preview panel shows visor live state', panel.visorLive, panel);
  // 让调试栏截图同时展示面罩 eq 生效状态
  await evaluate(`(() => {
    window.lumiMotion.play();
    window.lumiMotion.setDirectorAuto(false);
    window.lumiMotion.setVisorMode('eq');
    window.lumiMotion.pulseVisor(0.8);
  })()`);
  await wait(450);
  await shot('pet-preview-panel.png');

  // ---------------------------------------------------------------- visor modes
  // 面罩特写用无调试 UI 的正式页面，并把场景整体放大，得到清晰实拍。
  await win.loadFile(PET_HTML);
  await wait(1000);
  await evaluate(`(() => {
    const scene = document.querySelector('.scene');
    scene.style.zoom = '3.2';
    scene.style.top = '8px';
    const hint = document.getElementById('hint');
    if (hint) hint.style.display = 'none';
  })()`);
  await wait(300);

  // 1) eq：真实听歌态 + 连续节拍驱动柱子
  await evaluate(`(() => {
    window.lumiMotion.play();
    window.lumiMotion.setDirectorAuto(false);
    window.lumiMotion.setVisorMode('eq');
    window.lumiMotion.setMood('listen');
    if (!window.__phase2BeatLoop) {
      window.__phase2BeatLoop = setInterval(() => {
        window.lumiMotion.pulseVisor(0.55 + Math.random() * 0.4);
      }, 90);
    }
  })()`);
  await wait(700);
  let state = await visorState();
  check('visor mode = eq', state.mode === 'eq', state);
  const eqBars = await evaluate(
    `[...document.querySelectorAll('[data-eq-bar]')].map((b) => Number(b.style.getPropertyValue('--eq-k')) || 0)`
  );
  check('beat strength drives eq bar scaleY', Math.max(...eqBars) > 0.6, eqBars);
  await eyeGeometry('eq');
  await visorShot('visor-eq.png');
  await evaluate(`clearInterval(window.__phase2BeatLoop); window.__phase2BeatLoop = 0; true`);

  // 2) wave：Phase 3 说话钩子 setSpeaking(true)
  await evaluate(`(() => {
    window.lumiMotion.setVisorMode('auto');
    window.lumiMotion.setSpeaking(true);
  })()`);
  await wait(700);
  state = await visorState();
  check('setSpeaking(true) switches visor to wave', state.mode === 'wave' && state.speaking, state);
  await eyeGeometry('wave');
  await visorShot('visor-wave.png');

  // 3) radar
  await evaluate(`(() => {
    window.lumiMotion.setSpeaking(false);
    window.lumiMotion.setVisorMode('radar');
  })()`);
  await wait(800);
  state = await visorState();
  check('visor mode = radar', state.mode === 'radar', state);
  await eyeGeometry('radar');
  await visorShot('visor-radar.png');

  // 4) ring：走真实 partHold('core') 充能路径
  await evaluate(`(() => {
    window.lumiMotion.setVisorMode('auto');
    window.lumiMotion.partHold('core', true);
  })()`);
  await wait(700);
  state = await visorState();
  check('core hold auto-switches visor to ring', state.mode === 'ring' && state.charging, state);
  await eyeGeometry('ring');
  await visorShot('visor-ring.png');
  await evaluate(`window.lumiMotion.partHold('core', false); true`);

  // 5) glyph + mood-dizzy（甩晕 2000ms 的表现）
  await evaluate(`(() => {
    window.lumiMotion.setVisorMode('glyph');
    window.lumiMotion.setMood('dizzy', 9000);
  })()`);
  await wait(800);
  state = await visorState();
  check('glyph mode with mood-dizzy', state.mode === 'glyph' && /mood-dizzy/.test(state.bodyClass), state);
  await eyeGeometry('glyph-dizzy');
  await visorShot('visor-glyph-dizzy.png');

  // 自动模式映射：curious_scan -> radar，focus_quiet -> ring
  await evaluate(`(() => {
    window.lumiMotion.setVisorMode('auto');
    window.lumiMotion.setMood('idle');
    window.lumiMotion.setDirectorAuto(false);
    window.lumiMotion.setStance('curious_scan', { force: true, lockStance: false });
  })()`);
  await wait(400);
  state = await visorState();
  check('auto: curious_scan lights radar', state.mode === 'radar', state);
  await evaluate(`window.lumiMotion.setStance('focus_quiet', { force: true, lockStance: false }); true`);
  await wait(400);
  state = await visorState();
  check('auto: focus_quiet lights ring', state.mode === 'ring', state);

  // ---------------------------------------------------------------- interaction wiring
  // 重新加载一次，清掉特写用的场景 zoom，回到真实 1:1 场景。
  await win.loadFile(PET_HTML);
  await wait(1000);
  await evaluate(`(() => {
    window.__phase2Events = [];
    window.addEventListener('lumi:pet-event', (e) => window.__phase2Events.push(e.detail));
  })()`);
  const cursorPoints = await evaluate(`(() => {
    const scene = document.getElementById('scene').getBoundingClientRect();
    const Z = window.LumiPetHitZones;
    const toWin = (svg) => {
      const local = Z.svgToLocal(svg);
      return { x: scene.left + local.x * (4 / 3), y: scene.top + local.y * (4 / 3) };
    };
    return {
      antenna: toWin({ x: 140, y: 30 }),
      head: toWin({ x: 140, y: 65 }),
      arm: toWin({ x: 79, y: 214 }),
      core: toWin({ x: 140, y: 196 }),
      body: toWin({ x: 115, y: 225 }),
      centre: toWin({ x: 140, y: 186 }),
    };
  })()`);

  const sendCursor = (point) =>
    win.webContents.send('cursor:pos', { x: point.x, y: point.y, screenX: point.x, screenY: point.y });
  const readEvents = () => evaluate('window.__phase2Events.slice()');
  const clearEvents = () => evaluate('window.__phase2Events.length = 0');

  const pointer = (type, point, extra = {}) =>
    evaluate(
      `document.getElementById('petWrap').dispatchEvent(new PointerEvent('${type}', Object.assign({
        bubbles: true, cancelable: true, composed: true, pointerId: 7, pointerType: 'mouse', isPrimary: true,
        button: 0, buttons: ${type === 'pointerup' ? 0 : 1}, clientX: ${point.x}, clientY: ${point.y},
        screenX: ${point.x}, screenY: ${point.y}
      }, ${JSON.stringify(extra)})))`
    );

  sendCursor(cursorPoints.antenna);
  await wait(450);
  let events = await readEvents();
  check(
    'antenna hover emits part_poke',
    events.some((e) => e.type === 'part_poke' && e.part === 'antenna'),
    events
  );

  await clearEvents();
  sendCursor(cursorPoints.head);
  await wait(450);
  events = await readEvents();
  check(
    'head hover emits part_pet',
    events.some((e) => e.type === 'part_pet' && e.part === 'head'),
    events
  );

  await clearEvents();
  sendCursor(cursorPoints.arm);
  await wait(450);
  events = await readEvents();
  check(
    'arm hover emits part_touch with side',
    events.some((e) => e.type === 'part_touch' && e.part === 'arm' && e.side === 'L'),
    events
  );

  // 按住胸口核心：part_hold + 面罩 ring
  await clearEvents();
  await pointer('pointerdown', cursorPoints.core);
  await wait(300);
  events = await readEvents();
  let ringState = await visorState();
  check(
    'core press emits part_hold and lights ring',
    events.some((e) => e.type === 'part_hold' && e.part === 'core') && ringState.mode === 'ring',
    { events, ringState }
  );
  await pointer('pointerup', cursorPoints.core);
  // 单击核心会正常走 210ms 播放/暂停延迟；这里先等它落地再清零计数，避免干扰长按断言。
  await wait(450);
  commandCount = 0;
  dragStarts = 0;
  dragEnds = 0;

  // 长按（>550ms，位移 0）：longpress_start / longpress_end，且不触发单击播放
  await clearEvents();
  await pointer('pointerdown', cursorPoints.body);
  await wait(800);
  events = await readEvents();
  const started = events.some((e) => e.type === 'longpress_start' && e.part === 'body');
  await pointer('pointerup', cursorPoints.body);
  await wait(500);
  events = await readEvents();
  const ended = events.some((e) => e.type === 'longpress_end' && e.part === 'body');
  check('long press emits start/end on body', started && ended, events);
  check('long press does not toggle playback', commandCount === 0, { commandCount, events });

  // 拖拽：>5px 位移后进入拖拽，主进程收到 drag-start/end；不误触单击
  await clearEvents();
  await pointer('pointerdown', cursorPoints.head);
  await pointer('pointermove', cursorPoints.head, { screenX: cursorPoints.head.x + 24, clientX: cursorPoints.head.x + 24 });
  await wait(120);
  await pointer('pointerup', cursorPoints.head);
  await wait(500);
  check('drag sends drag-start/end', dragStarts === 1 && dragEnds === 1, { dragStarts, dragEnds });
  check('drag does not toggle playback', commandCount === 0, { commandCount });

  // 甩晕 IPC：mood-dizzy + glyph 晕眩环 + 广播
  await clearEvents();
  win.webContents.send('pet:dizzy', { vx: 1.9, vy: 0.3, speed: 1.92 });
  await wait(350);
  const dizzyState = await evaluate(`({
    dizzy: /mood-dizzy/.test(document.body.className),
    visor: document.querySelector('.visor-display').dataset.mode,
  })`);
  events = await readEvents();
  check(
    'pet:dizzy -> mood-dizzy + glyph visor + event',
    dizzyState.dizzy && dizzyState.visor === 'glyph' && events.some((e) => e.type === 'dizzy'),
    { dizzyState, events }
  );

  // 凝视回避：贴近且 5s 不动 -> caught_staring + stare_avoid（45s 冷却）
  await clearEvents();
  sendCursor(cursorPoints.centre);
  await wait(250);
  sendCursor(cursorPoints.centre);
  await wait(5400);
  sendCursor(cursorPoints.centre);
  await wait(400);
  events = await readEvents();
  check(
    'staring 5s emits stare_avoid',
    events.some((e) => e.type === 'stare_avoid'),
    events.map((e) => e.type)
  );

  // ---------------------------------------------------------------- snapshot regression
  await win.loadFile(PET_HTML);
  await wait(1000);
  for (const name of ['sleep', 'wake', 'dance']) {
    await win.loadFile(PET_HTML);
    await wait(700);
    const ok = await evaluate(`window.__snapshot && window.__snapshot(${JSON.stringify(name)})`);
    await wait(1100);
    check(`snapshot(${name}) returns true`, ok === true, ok);
    await eyeGeometry('snapshot-' + name);
    await shot('snapshot-pet-' + name + '.png');
    if (name === 'dance') {
      const danceState = await visorState();
      check('dance snapshot shows eq visor', danceState.mode === 'eq', danceState);
    }
  }
  const snapshotIssues = issues.filter((entry) => entry.kind !== 'console');
  check('no renderer crash / preload error', snapshotIssues.length === 0, snapshotIssues);

  const hardErrors = issues.filter((entry) => entry.kind === 'console' && entry.level >= 3);
  check('0 renderer console errors', hardErrors.length === 0, hardErrors);

  const report = {
    generatedAt: new Date().toISOString(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    windowSize: PREVIEW_SIZE,
    checks,
    issues,
    failed: checks.filter((item) => !item.ok).map((item) => item.name),
  };
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(report, null, 2));
  console.log('[phase2] report -> ' + path.join(OUT, 'report.json'));

  const failed = report.failed.length > 0;
  app.exit(failed ? 1 : 0);
}

app.whenReady().then(() =>
  main().catch((error) => {
    console.error('[phase2] verify crashed', error);
    try {
      fs.writeFileSync(
        path.join(OUT, 'report.json'),
        JSON.stringify({ crashed: String(error && error.stack), issues }, null, 2)
      );
    } catch {
      /* ignore */
    }
    app.exit(1);
  })
);