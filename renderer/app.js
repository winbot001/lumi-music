'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
const audio = new Audio();
audio.preload = 'metadata';
audio.crossOrigin = 'anonymous';

const textRepair = window.LumiTextRepair || null;
// Phase 9：歌词回退 / 同步滚动 / 常听曲目匹配的可测纯逻辑。
const playerUi = window.LumiPlayerUi || null;

const state = {
  library: [],
  queue: [],
  index: -1,
  current: null,
  playing: false,
  shuffle: false,
  repeat: 0, // 0 off, 1 all, 2 one
  volume: 0.85,
  muted: false,
  lastVolume: 0.85,
  liked: {},
  likedOnline: [],
  tab: 'now',
  prevTab: 'now',
  visualMode: 'cover', // 'cover' | 'vinyl'
  libLayout: 'grid', // 'grid' | 'list'
  skinMode: 'auto', // 'auto' | '0'..'7'
  activeSkinIdx: 0,
  queueOpen: false,
  immersiveOpen: false,
  pinned: false,
  isMorphing: false,
  cmdOpen: false,
  cmdIdx: 0,
  onlineSource: 'itunes',
  onlineItems: [],
  navDrawerWidth: 224,
  settingsDrawerWidth: 288,
  // Phase 4 桌面常驻与系统：默认值与 lib/system-shell.js 的 DEFAULT_SETTINGS 保持一致。
  systemSettings: {
    globalShortcutsEnabled: true,
    autoLaunch: false,
    dnd: false,
    notificationsEnabled: true,
    notifyTrack: false,
    notifyFocus: true,
    notifyLateNight: true,
    // 包 B：桌面漫步与轻拟声音效默认开启，与 lib/system-shell.js 的 DEFAULT_SETTINGS 一致。
    patrolEnabled: true,
    sfxEnabled: true,
    // Phase 8：联网搜索默认开启，模型原生联网参数默认关闭。
    voiceEnabled: false,
    companionAiEnabled: false,
    webSearchEnabled: true,
    companionNativeSearch: false,
    // Phase 9：自动联网歌词与大模型兜底歌词默认开启，与默认设置保持一致。
    lyricsAutoFetch: true,
    lyricsAiGenerate: true,
  },
  shortcutStatuses: [],
  systemStatus: null,
  // Phase 5 番茄钟：主进程每秒广播精简快照，渲染层只负责显示与控制。
  focus: null,
  focusConfig: {
    focusMinutes: 25,
    breakMinutes: 5,
    muteDuringFocus: false,
    notifyOnComplete: true,
  },
};

// --------------------------------------------------------------- audio graph & pet beat detector

let ctx = null;
let analyser = null;
let sourceNode = null;
let freqData = null;
let beatTimer = 0;
let pulseRafId = 0;
let vizRafId = 0;
let beatEnergy = 0;
let lastBeatAt = 0;
let discPulse = 0;

// Phase 2：近 8 拍滑动窗口，把原始节拍强度沉淀成稳定分档（chill/groove/hype）。
// 模块缺失时自动降级为旧负载 { at, strength }。
const BEAT_ENERGY = window.LumiBeatEnergy || null;
const beatWindow = BEAT_ENERGY ? BEAT_ENERGY.createEnergyTracker() : null;

function ensureGraph() {
  if (ctx) return;
  try {
    ctx = new AudioContext({ latencyHint: 'playback' });
    sourceNode = ctx.createMediaElementSource(audio);
    analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.78;
    analyser.minDecibels = -92;
    analyser.maxDecibels = -12;
    sourceNode.connect(analyser);
    analyser.connect(ctx.destination);
    freqData = new Uint8Array(analyser.frequencyBinCount);
    if (!audio.paused) startBeatDetector();
  } catch (err) {
    console.error('[audio] graph failed', err);
  }
}

function startPulseLoop() {
  if (pulseRafId || document.hidden || reduceMotion.matches) return;
  const tick = () => {
    if (document.hidden || discPulse < 0.004) {
      discPulse = 0;
      document.body.style.setProperty('--disc-pulse', '0');
      pulseRafId = 0;
      return;
    }
    discPulse *= 0.88;
    document.body.style.setProperty('--disc-pulse', discPulse.toFixed(3));
    pulseRafId = requestAnimationFrame(tick);
  };
  pulseRafId = requestAnimationFrame(tick);
}

// 独立节拍检测定时器：不依赖 requestAnimationFrame，主窗口隐藏进入桌宠模式时
// 仍能稳定推送 player:beat，保持桌宠随音乐起舞联动。
function sampleBeatTick() {
  if (!analyser || !freqData || audio.paused) {
    stopBeatDetector();
    return;
  }
  analyser.getByteFrequencyData(freqData);
  detectBeat();
}

function startBeatDetector() {
  if (beatTimer || !analyser || audio.paused) return;
  beatTimer = window.setInterval(sampleBeatTick, 33);
}

function stopBeatDetector() {
  if (!beatTimer) return;
  window.clearInterval(beatTimer);
  beatTimer = 0;
}

function detectBeat() {
  let bass = 0;
  for (let k = 1; k < 10; k++) bass += freqData[k];
  bass /= 9 * 255;
  const now = performance.now();
  const rising = bass > beatEnergy * 1.18 + 0.015;
  beatEnergy = beatEnergy * 0.86 + bass * 0.14;
  if (rising && now - lastBeatAt > 170) {
    lastBeatAt = now;
    const strength = Math.min(1, 0.4 + bass * 1.5);
    const energy = beatWindow ? beatWindow.push(strength) : null;
    const payload = { at: now, strength };
    if (energy) {
      payload.energyAvg = energy.energyAvg;
      payload.tier = energy.tier;
      payload.highStreak = energy.highStreak;
    }
    if (window.lumi && window.lumi.publishBeat) window.lumi.publishBeat(payload);
    document.body.style.setProperty('--beat', strength.toFixed(3));
    if (!document.hidden) {
      discPulse = Math.max(discPulse, strength);
      startPulseLoop();
    }
  }
}

// --------------------------------------------------------------- live spectrum visualizer

const SPEC_BARS = 44;
const RADIAL_SPOKES = 64;
const smoothSpec = new Float32Array(SPEC_BARS);
const smoothRadial = new Float32Array(RADIAL_SPOKES);
let rollingSpecPeak = 0.62;
let rollingSpecFloor = 0.18;
const specCanvas = $('#specCanvas');
const immSpecCanvas = $('#immSpecCanvas');
const radialCanvas = $('#radialCanvas');

function getAccentBrightCss() {
  return getComputedStyle(document.documentElement).getPropertyValue('--accent-bright').trim() || '#e09a4a';
}

function isVisualizerVisible() {
  return !document.hidden && !state.isMorphing && (state.tab === 'now' || state.immersiveOpen);
}

function drawSpectrumFrame(forceStatic = false) {
  if (!forceStatic && !isVisualizerVisible()) return;
  const accent = getAccentBrightCss();
  const playingNow = !forceStatic && state.playing && !audio.paused;

  if (playingNow && analyser && freqData) {
    analyser.getByteFrequencyData(freqData);
    const maxAvailBin = Math.min(freqData.length - 1, 320);
    const raw = new Float32Array(SPEC_BARS);
    let energySum = 0;
    let prevBin = 1;
    for (let i = 0; i < SPEC_BARS; i++) {
      const norm = i / SPEC_BARS;
      const nextNorm = (i + 1) / SPEC_BARS;
      const lo = Math.max(prevBin, Math.floor(2 + norm * 24 + Math.pow(norm, 2.05) * (maxAvailBin - 26)));
      const hi = Math.max(lo, Math.min(maxAvailBin, Math.floor(2 + nextNorm * 24 + Math.pow(nextNorm, 2.05) * (maxAvailBin - 26))));
      prevBin = Math.min(maxAvailBin, lo + 1);
      let sum = 0;
      let peak = 0;
      for (let b = lo; b <= hi; b++) {
        const v = freqData[b];
        sum += v;
        if (v > peak) peak = v;
      }
      const avg = sum / ((hi - lo + 1) * 255);
      const val = avg * 0.62 + (peak / 255) * 0.38;
      raw[i] = val;
      energySum += val;
    }
    const meanEnergy = energySum / SPEC_BARS;
    const sorted = Array.from(raw).sort((a, b) => a - b);
    const p18 = sorted[Math.floor(SPEC_BARS * 0.18)] || 0;
    const p95 = sorted[Math.floor(SPEC_BARS * 0.95)] || 0.2;
    rollingSpecFloor = rollingSpecFloor * 0.92 + p18 * 0.08;
    rollingSpecPeak = Math.max(rollingSpecFloor + 0.14, rollingSpecPeak * 0.92 + p95 * 0.08);
    const span = Math.max(0.14, rollingSpecPeak - rollingSpecFloor * 0.9);
    const energyGate = Math.min(1, Math.max(0, (meanEnergy - 0.025) / 0.16));
    const t = performance.now() * 0.001;

    for (let i = 0; i < SPEC_BARS; i++) {
      const norm = i / SPEC_BARS;
      const rel = Math.max(0, Math.min(1, (raw[i] - rollingSpecFloor * 0.9) / span));
      const fftContrast = Math.pow(rel, 1.75);
      const wave = Math.abs(Math.sin(t * (2.6 + norm * 3.1) + i * 0.42));
      const shaped = 0.06 + energyGate * (
        0.07
        + (0.34 * fftContrast + 0.56 * (0.35 + 0.65 * raw[i]) * wave) * (1 - norm * 0.38)
        + discPulse * (1 - norm * 0.65) * (0.14 + 0.22 * wave)
      );
      const clamped = Math.max(0.06, Math.min(1, shaped));
      smoothSpec[i] += (clamped - smoothSpec[i]) * 0.22;
    }
  } else {
    const t = 4.2;
    const beat = 0.35;
    for (let i = 0; i < SPEC_BARS; i++) {
      const norm = i / SPEC_BARS;
      const rest = forceStatic
        ? Math.min(1, 0.14 + 0.52 * Math.abs(Math.sin(t * (2.6 + norm * 3.1) + i * 0.42)) * (1 - norm * 0.45) + beat * (1 - norm) * 0.34)
        : 0.06;
      smoothSpec[i] += (rest - smoothSpec[i]) * (forceStatic ? 1 : 0.2);
    }
  }

  [
    state.tab === 'now' ? specCanvas : null,
    state.immersiveOpen ? immSpecCanvas : null,
  ].forEach((canvas) => {
    if (!canvas) return;
    const g = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    g.clearRect(0, 0, w, h);
    const gap = 4;
    const bw = (w - gap * (SPEC_BARS - 1)) / SPEC_BARS;
    for (let i = 0; i < SPEC_BARS; i++) {
      const bh = Math.max(4, smoothSpec[i] * (h - 4));
      g.fillStyle = i % 3 === 0 ? accent : 'rgba(255,255,255,0.68)';
      g.beginPath();
      g.roundRect(i * (bw + gap), h - bh, bw, bh, 3);
      g.fill();
    }
  });

  if (radialCanvas && state.visualMode === 'vinyl' && (forceStatic || state.tab === 'now')) {
    const g = radialCanvas.getContext('2d');
    const w = radialCanvas.width;
    const h = radialCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const baseR = 132;
    g.clearRect(0, 0, w, h);

    const activeAmp = playingNow || forceStatic;
    for (let i = 0; i < RADIAL_SPOKES; i++) {
      const val = smoothSpec[i % SPEC_BARS];
      smoothRadial[i] = val;
      const angle = (i / RADIAL_SPOKES) * Math.PI * 2 - Math.PI / 2;
      const len = activeAmp ? 5 + val * 22 : 4;
      g.strokeStyle = i % 2 === 0 ? accent : 'rgba(255,255,255,0.36)';
      g.lineWidth = 2.4;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(cx + Math.cos(angle) * baseR, cy + Math.sin(angle) * baseR);
      g.lineTo(cx + Math.cos(angle) * (baseR + len), cy + Math.sin(angle) * (baseR + len));
      g.stroke();
    }
  }
}

reduceMotion.addEventListener('change', () => {
  if (state.playing) startVisualizer();
});

function startVisualizer() {
  if (reduceMotion.matches) {
    drawSpectrumFrame(true);
    return;
  }
  if (vizRafId || !isVisualizerVisible()) return;
  const loop = () => {
    if (reduceMotion.matches || !isVisualizerVisible()) {
      vizRafId = 0;
      return;
    }
    drawSpectrumFrame(false);
    let maxBar = 0;
    for (let i = 0; i < SPEC_BARS; i++) if (smoothSpec[i] > maxBar) maxBar = smoothSpec[i];
    if ((!state.playing || audio.paused) && maxBar < 0.085) {
      vizRafId = 0;
      return;
    }
    vizRafId = requestAnimationFrame(loop);
  };
  vizRafId = requestAnimationFrame(loop);
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (discPulse >= 0.004) startPulseLoop();
    if (state.playing && !audio.paused) startVisualizer();
  }
});

// --------------------------------------------------------------- helpers & WCAG colors

function fmt(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

let toastTimer = 0;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

const CURATED_SKINS = [
  { id: 'modal-soul', name: '午夜松绿', c1: '#0e3b38', c2: '#1f6b63', c3: '#e09a4a', bgDark: '#071c1b', text: '#ffe1b5', lx: 370, ly: 145, motif: 'rings' },
  { id: 'solstice', name: '落日橘红', c1: '#5c1d18', c2: '#9e3529', c3: '#f28b50', bgDark: '#260b0a', text: '#ffd7be', lx: 256, ly: 210, motif: 'horizon' },
  { id: 'glacier', name: '冰川极光', c1: '#123142', c2: '#1f5e78', c3: '#6ad4eb', bgDark: '#081721', text: '#ccf4ff', lx: 150, ly: 150, motif: 'prism' },
  { id: 'moss-brass', name: '苔藓黄铜', c1: '#23331f', c2: '#46613b', c3: '#d8b25a', bgDark: '#10180e', text: '#f6e7bd', lx: 350, ly: 170, motif: 'bars' },
  { id: 'shibuya', name: '涩谷雨青', c1: '#15383e', c2: '#2d6870', c3: '#e39d6b', bgDark: '#0a1b1f', text: '#ffe0c7', lx: 320, ly: 130, motif: 'rings' },
  { id: 'coastline', name: '红霞海岸', c1: '#4d1924', c2: '#872f3d', c3: '#e8a268', bgDark: '#1e090e', text: '#ffe1c6', lx: 230, ly: 190, motif: 'horizon' },
  { id: 'polaris', name: '北极星蓝', c1: '#173852', c2: '#2f6c8a', c3: '#f0b86c', bgDark: '#091826', text: '#ffe6c2', lx: 260, ly: 180, motif: 'prism' },
  { id: 'bossa', name: '午夜森绿', c1: '#193b2e', c2: '#2e6b54', c3: '#e6c37a', bgDark: '#0b1c15', text: '#faeac4', lx: 300, ly: 160, motif: 'bars' },
];

const baseSkinCoverCache = new Array(CURATED_SKINS.length).fill('');
const customCoverCache = new Map();

function hashString(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return h >>> 0;
}

function getTrackSkinIndex(track) {
  if (!track) return state.activeSkinIdx || 0;
  const key = [track.title, track.artist, track.album, track.id].filter(Boolean).join('|');
  return hashString(key) % CURATED_SKINS.length;
}

function renderArtCoverDataUrl(skin, size = 320, stamp = '', subStamp = '') {
  const c = document.createElement('canvas');
  c.width = size; c.height = size;
  const g = c.getContext('2d');
  const k = size / 512;
  const grad = g.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, skin.c1); grad.addColorStop(0.55, skin.c2); grad.addColorStop(1, skin.bgDark);
  g.fillStyle = grad; g.fillRect(0, 0, size, size);
  const rad = g.createRadialGradient(skin.lx * k, skin.ly * k, 24 * k, skin.lx * k, skin.ly * k, 340 * k);
  rad.addColorStop(0, skin.c3); rad.addColorStop(0.45, skin.c3 + '55'); rad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = rad; g.fillRect(0, 0, size, size);
  g.save();
  g.strokeStyle = 'rgba(255,255,255,0.22)';
  g.lineWidth = Math.max(1.2, 2 * k);
  if (skin.motif === 'rings') {
    for (let r = 80; r <= 220; r += 36) { g.beginPath(); g.arc(256 * k, 240 * k, r * k, 0, Math.PI * 2); g.stroke(); }
    g.fillStyle = 'rgba(255,255,255,0.12)'; g.beginPath(); g.arc(256 * k, 240 * k, 62 * k, 0, Math.PI * 2); g.fill();
  } else if (skin.motif === 'horizon') {
    g.fillStyle = skin.c3; g.beginPath(); g.arc(256 * k, 236 * k, 98 * k, 0, Math.PI * 2); g.fill();
    g.fillStyle = 'rgba(14,10,12,0.52)'; g.fillRect(0, 272 * k, size, 240 * k);
    for (let y = 286; y < 440; y += 14) { g.fillStyle = 'rgba(255,255,255,0.16)'; g.fillRect((110 + (y - 280) * 0.4) * k, y * k, (292 - (y - 280) * 0.8) * k, 3 * k); }
  } else if (skin.motif === 'prism') {
    g.translate(256 * k, 235 * k); g.rotate(-0.22);
    g.fillStyle = 'rgba(255,255,255,0.14)'; g.fillRect(-120 * k, -120 * k, 240 * k, 240 * k);
    g.strokeStyle = 'rgba(255,255,255,0.34)'; g.strokeRect(-90 * k, -90 * k, 180 * k, 180 * k);
    g.rotate(0.44); g.strokeRect(-70 * k, -70 * k, 140 * k, 140 * k);
  } else {
    for (let i = 0; i < 9; i++) { g.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.16)'; g.fillRect((48 + i * 46) * k, (96 + (i % 3) * 26) * k, 26 * k, 250 * k); }
  }
  g.restore();
  if (stamp) {
    const trim = (s, n) => {
      const t = String(s || '').trim();
      return t.length > n ? t.slice(0, n - 1) + '…' : t;
    };
    g.fillStyle = 'rgba(255,255,255,0.9)';
    g.font = '700 ' + Math.round(22 * k) + 'px -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif';
    g.fillText(trim(stamp, 14), 32 * k, 444 * k, size - 64 * k);
    g.fillStyle = 'rgba(255,255,255,0.6)';
    g.font = '500 ' + Math.round(14 * k) + 'px -apple-system, BlinkMacSystemFont, "Microsoft YaHei", sans-serif';
    g.fillText(trim(subStamp || 'LUMI AUDIO · STEREO', 22), 32 * k, 470 * k, size - 64 * k);
  }
  return c.toDataURL('image/png');
}

const idleSkinCoverCache = new Array(CURATED_SKINS.length).fill('');

function getBaseSkinCover(idx) {
  const safe = ((idx % CURATED_SKINS.length) + CURATED_SKINS.length) % CURATED_SKINS.length;
  if (!baseSkinCoverCache[safe]) baseSkinCoverCache[safe] = renderArtCoverDataUrl(CURATED_SKINS[safe], 320);
  return baseSkinCoverCache[safe];
}

function getIdleArtCover(idx = state.activeSkinIdx) {
  const safe = ((Number(idx) || 0) % CURATED_SKINS.length + CURATED_SKINS.length) % CURATED_SKINS.length;
  if (!idleSkinCoverCache[safe]) {
    idleSkinCoverCache[safe] = renderArtCoverDataUrl(CURATED_SKINS[safe], 512, 'LUMI MUSIC', 'STUDIO AUDIO · STEREO');
  }
  return idleSkinCoverCache[safe];
}

function getTrackListCover(track) {
  if (!track) return '';
  return track.cover || getBaseSkinCover(getTrackSkinIndex(track));
}

function getNowPlayingCover(track) {
  if (!track) return '';
  if (track.cover) return track.cover;
  const skinIdx = state.skinMode !== 'auto' ? Number(state.skinMode) : getTrackSkinIndex(track);
  const cleanAlbum = track.album && track.album.length <= 16 ? track.album : '';
  const stamp = (track.title || cleanAlbum || 'LUMI MUSIC').toUpperCase();
  const sub = track.artist ? (track.artist + ' · LUMI STEREO') : 'LOCAL AUDIO · STEREO';
  const cacheKey = skinIdx + '|' + stamp + '|' + sub;
  if (customCoverCache.has(cacheKey)) return customCoverCache.get(cacheKey);
  const url = renderArtCoverDataUrl(CURATED_SKINS[skinIdx] || CURATED_SKINS[0], 512, stamp, sub);
  if (customCoverCache.size >= 24) customCoverCache.delete(customCoverCache.keys().next().value);
  customCoverCache.set(cacheKey, url);
  return url;
}

const colorCache = new Map();
const { deriveThemeFromPixels, toCssVars } = window.LumiColorUtils;

function applySkinPalette(idx) {
  const safe = ((idx % CURATED_SKINS.length) + CURATED_SKINS.length) % CURATED_SKINS.length;
  const skin = CURATED_SKINS[safe];
  state.activeSkinIdx = safe;
  const root = document.documentElement.style;
  root.setProperty('--c1', skin.c1);
  root.setProperty('--c2', skin.c2);
  root.setProperty('--c3', skin.bgDark);
  root.setProperty('--accent', skin.c2);
  root.setProperty('--accent-hover', skin.c3);
  root.setProperty('--accent-bright', skin.c3);
  root.setProperty('--accent-text', skin.text);
  syncSkinPickerUI();
}

function resetColors() {
  applySkinPalette(state.skinMode !== 'auto' ? (Number(state.skinMode) || 0) : (state.activeSkinIdx || 0));
}

function applyColors(palette) {
  const root = document.documentElement;
  for (const [prop, value] of Object.entries(palette)) root.style.setProperty(prop, value);
}

function sampleColors(url, fallbackSkinIdx = 0) {
  if (state.skinMode !== 'auto') { applySkinPalette(Number(state.skinMode) || 0); return null; }
  if (!url) { applySkinPalette(fallbackSkinIdx); return null; }
  if (colorCache.has(url)) { applyColors(colorCache.get(url)); return colorCache.get(url); }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      if (state.skinMode !== 'auto') return;
      const c = document.createElement('canvas'); c.width = 24; c.height = 24;
      const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 24, 24);
      const palette = toCssVars(deriveThemeFromPixels(g.getImageData(0, 0, 24, 24).data));
      if (colorCache.size >= 128) colorCache.delete(colorCache.keys().next().value);
      colorCache.set(url, palette);
      if (state.current && state.current.cover === url && state.skinMode === 'auto') applyColors(palette);
    } catch { if (state.current?.cover === url && state.skinMode === 'auto') applySkinPalette(fallbackSkinIdx); }
  };
  img.onerror = () => { if (state.current?.cover === url && state.skinMode === 'auto') applySkinPalette(fallbackSkinIdx); };
  img.src = url;
  return null;
}

function renderSkinSwatches() {
  [$('#skinSwatchGrid'), $('#settingsSkinGrid')].filter(Boolean).forEach((grid) => {
    grid.innerHTML = '';
    CURATED_SKINS.forEach((skin, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'skin-swatch'; btn.dataset.skinIdx = String(idx);
      btn.style.setProperty('--swatch-accent', skin.c3);
      const dot = document.createElement('span'); dot.className = 'skin-swatch-dot';
      dot.style.background = 'linear-gradient(135deg, ' + skin.c1 + ' 0%, ' + skin.c2 + ' 55%, ' + skin.c3 + ' 100%)';
      const name = document.createElement('span'); name.className = 'skin-swatch-name'; name.textContent = skin.name;
      btn.append(dot, name); btn.onclick = () => selectSkin(idx); grid.appendChild(btn);
    });
  });
  syncSkinPickerUI();
}

function syncSkinPickerUI() {
  const isAuto = state.skinMode === 'auto';
  const curSkin = CURATED_SKINS[state.activeSkinIdx] || CURATED_SKINS[0];
  const sub = $('#skinModeSub');
  if (sub) sub.textContent = isAuto ? ('自动换肤 · 当前「' + curSkin.name + '」') : ('已锁定皮肤「' + curSkin.name + '」');
  ['#btnSkinAuto', '#btnSettingsSkinAuto'].forEach((sel) => { const b = $(sel); if (b) markSelected(b, isAuto); });
  $$('.skin-swatch').forEach((btn) => {
    const idx = Number(btn.dataset.skinIdx);
    markSelected(btn, (!isAuto && Number(state.skinMode) === idx) || (isAuto && state.activeSkinIdx === idx));
  });
}

function selectSkin(mode) {
  if (mode === 'auto') {
    state.skinMode = 'auto';
    if (!state.current) applySkinPalette(state.activeSkinIdx || 0);
    renderNowPlaying();
    toast('已开启「跟随歌曲自动换肤」');
  } else {
    const idx = ((Number(mode) || 0) % CURATED_SKINS.length + CURATED_SKINS.length) % CURATED_SKINS.length;
    state.skinMode = String(idx);
    applySkinPalette(idx);
    if (!state.current || !state.current.cover) renderNowPlaying();
    else setAmbientCover(getNowPlayingCover(state.current));
    toast('已切换皮肤 · ' + CURATED_SKINS[idx].name);
  }
  syncSkinPickerUI();
  drawSpectrumFrame(!state.playing);
  persistSoon();
}

function setSkinPopoverOpen(open) {
  const pop = $('#skinPopover'); const btn = $('#btnSkinPicker');
  if (!pop) return;
  pop.classList.toggle('open', open); pop.setAttribute('aria-hidden', String(!open));
  if (btn) { btn.classList.toggle('active', open); btn.setAttribute('aria-expanded', String(open)); }
}

function triggerQuickSwitchTrackAndSkin() {
  const pool = state.queue.length ? state.queue : state.library;
  if (pool.length) {
    const nextSkin = (state.activeSkinIdx + 1) % CURATED_SKINS.length;
    state.skinMode = 'auto';
    if (state.current && pool.length > 1) {
      next(false);
      if (state.current && !state.current.cover && getTrackSkinIndex(state.current) === state.activeSkinIdx) {
        applySkinPalette(nextSkin);
        setAmbientCover(getBaseSkinCover(nextSkin));
      }
    } else {
      playTrack(pool[0], pool);
    }
    const skinName = (CURATED_SKINS[state.activeSkinIdx] || CURATED_SKINS[0]).name;
    toast('切歌换肤 · ' + (state.current ? state.current.title : '') + '（' + skinName + '）');
  } else {
    selectSkin((state.activeSkinIdx + 1) % CURATED_SKINS.length);
  }
}

// --------------------------------------------------------------- artwork & rendering

let lastRenderedTrackId = null;
const artworkRequests = new WeakMap();

function setArtwork(url, imgEl, emptyEl, prevEl = null) {
  if (!imgEl) return;
  url = url || '';
  if (imgEl.dataset.cover === url) return;
  imgEl.dataset.cover = url;
  const request = {};
  artworkRequests.set(imgEl, request);
  const isCurrent = () => artworkRequests.get(imgEl) === request;
  const clearPrevious = () => {
    if (!prevEl) return;
    prevEl.classList.remove('ready');
    prevEl.removeAttribute('src');
  };
  const prevSrc = imgEl.classList.contains('ready') ? imgEl.getAttribute('src') : '';
  if (prevEl && prevSrc) {
    prevEl.src = prevSrc;
    prevEl.classList.add('ready');
  }
  imgEl.classList.remove('ready');
  if (!url) {
    imgEl.removeAttribute('src');
    clearPrevious();
    if (emptyEl) emptyEl.classList.remove('hide');
    return;
  }
  if (emptyEl) emptyEl.classList.toggle('hide', !!prevEl?.classList.contains('ready'));
  imgEl.onload = () => {
    if (!isCurrent()) return;
    imgEl.classList.add('ready');
    if (emptyEl) emptyEl.classList.add('hide');
    if (prevEl) setTimeout(() => { if (isCurrent()) clearPrevious(); }, 300);
  };
  imgEl.onerror = () => {
    if (!isCurrent()) return;
    const fallback = getBaseSkinCover(state.activeSkinIdx);
    if (fallback && url !== fallback) {
      imgEl.dataset.cover = fallback;
      imgEl.src = fallback;
      return;
    }
    clearPrevious();
    if (emptyEl) emptyEl.classList.remove('hide');
  };
  imgEl.src = url;
}

const blurredAmbientCache = new Map();
let ambientReqId = 0;

function makePreblurredAmbient(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = 180;
        const h = 120;
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const g = c.getContext('2d');
        if (!g) { resolve(url); return; }
        g.fillStyle = '#0d0f13';
        g.fillRect(0, 0, w, h);
        g.filter = 'blur(16px) saturate(1.55) brightness(0.58)';
        const nw = img.naturalWidth || w;
        const nh = img.naturalHeight || h;
        const scale = Math.max(w / nw, h / nh) * 1.18;
        const dw = nw * scale;
        const dh = nh * scale;
        g.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
        resolve(c.toDataURL('image/jpeg', 0.72));
      } catch {
        resolve(url);
      }
    };
    img.onerror = () => resolve('');
    img.src = url;
  });
}

function setAmbientCover(url) {
  const el = $('#ambientCover');
  if (!el) return;
  if (!url) {
    ambientReqId++;
    el.dataset.cover = '';
    el.classList.remove('ready');
    el.removeAttribute('src');
    return;
  }
  if (el.dataset.cover === url && el.classList.contains('ready')) return;
  el.dataset.cover = url;
  const applyBlurred = (blurredUrl) => {
    if (!blurredUrl) { el.classList.remove('ready'); return; }
    el.onload = () => el.classList.add('ready');
    el.onerror = () => el.classList.remove('ready');
    el.src = blurredUrl;
    if (el.complete && el.naturalWidth > 0) el.classList.add('ready');
  };
  if (blurredAmbientCache.has(url)) {
    applyBlurred(blurredAmbientCache.get(url));
    return;
  }
  const reqId = ++ambientReqId;
  makePreblurredAmbient(url).then((blurredUrl) => {
    if (blurredUrl) {
      if (blurredAmbientCache.size >= 32) blurredAmbientCache.delete(blurredAmbientCache.keys().next().value);
      blurredAmbientCache.set(url, blurredUrl);
    }
    if (reqId !== ambientReqId) return;
    applyBlurred(blurredUrl);
  });
}

function triggerMetaSwap() {
  const meta = $('.stage-track-meta');
  if (!meta) return;
  meta.classList.remove('swapping');
  void meta.offsetWidth;
  meta.classList.add('swapping');
}

function trackSubtitle(t) {
  return [t.artist, t.album || (t.kind === 'online' ? t.provider : '')].filter(Boolean).join(' · ');
}

function updatePetFusionCard() {
  const card = $('#petStatusCard');
  const text = $('#petStatusText');
  if (!card || !text) return;
  const active = state.playing && !audio.paused;
  card.classList.toggle('syncing', active);
  if (active && state.current) {
    text.textContent = '正在伴舞 · 点击仅留桌宠';
  } else if (state.current) {
    text.textContent = '已就绪 · 点击仅留桌宠';
  } else {
    text.textContent = '待机伴随 · 点击仅留桌宠';
  }
}

function markSelected(button, selected) {
  button.classList.toggle('active', selected);
  button.setAttribute('aria-pressed', String(selected));
}

function syncVisualModeUI() {
  const isVinyl = state.visualMode === 'vinyl';
  $('#coverStage').classList.toggle('hidden', isVinyl);
  $('#vinylStage').classList.toggle('hidden', !isVinyl);
  $$('#visualModeSeg button, #settingsVisualSeg button').forEach((b) => markSelected(b, b.dataset.vmode === state.visualMode));
  if (isVinyl && state.tab === 'now') drawSpectrumFrame(false);
}

function formatAudioQuality(t) {
  if (!t) return 'Lumi Audio';
  if (t.quality) return t.quality;
  if (t.kind === 'online') return t.provider || 'Apple Music · 试听';
  const extMatch = String(t.path || '').toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch ? extMatch[1] : '';
  const map = {
    flac: 'FLAC · 本地无损',
    wav: 'WAV · 无损音频',
    alac: 'ALAC · 本地无损',
    aiff: 'AIFF · 无损音频',
    aif: 'AIFF · 无损音频',
    ape: 'APE · 本地无损',
    dsf: 'DSD · Master',
    dff: 'DSD · Master',
    mp3: 'MP3 · 本地音频',
    m4a: 'AAC · 本地音频',
    aac: 'AAC · 本地音频',
    ogg: 'OGG · 本地音频',
    opus: 'OPUS · 本地音频',
    wma: 'WMA · 本地音频',
  };
  return map[ext] || '本地音频';
}

const lyricsCache = new Map();
const lyricsState = {
  trackId: null,
  synced: false,
  lines: [],
  activeIdx: 0,
  // Phase 9：歌词来源（local / network / ai），驱动歌词区角标；空串表示无歌词。
  source: '',
  // Phase 7：最近一次真正渲染出来的高亮行，供桌面歌词窗推送使用。
  lastActiveIdx: 0,
  // Phase 9：同步歌词轨道当前已经滚到的行；行不变时不重算位移。
  syncedActiveIdx: -1,
  renderKey: '',
};
let lyricsReqToken = 0;

// 离屏快照验证钩子：为 null 时所有取词都走真实 IPC；仅 __snapshotLyrics 会注入替换实现。
window.__lyricsSnapshotBridge = null;

function fetchLyricsFromBridge(payload) {
  const bridge = window.__lyricsSnapshotBridge;
  if (bridge && typeof bridge.fetch === 'function') return bridge.fetch(payload);
  return window.lumi.lyricsFetch(payload);
}

function generateLyricsFromBridge(payload) {
  const bridge = window.__lyricsSnapshotBridge;
  if (bridge && typeof bridge.aiGenerate === 'function') return bridge.aiGenerate(payload);
  return window.lumi.lyricsAiGenerate(payload);
}

// 歌词来源角标：低调小字，只在真的拿到歌词时出现。
const LYRICS_SOURCE_LABELS = Object.freeze({
  local: '本地歌词',
  network: '联网歌词',
  ai: 'AI 生成（可能不完全准确）',
});

function setLyricsSource(kind) {
  lyricsState.source = kind || '';
  const label = LYRICS_SOURCE_LABELS[kind] || '';
  $$('.lyrics-source-badge').forEach((badge) => {
    if (label) {
      badge.textContent = label;
      badge.dataset.source = kind;
      badge.hidden = false;
    } else {
      badge.textContent = '';
      badge.hidden = true;
      delete badge.dataset.source;
    }
  });
}

function cacheLyricsEntry(trackId, entry) {
  if (!trackId) return;
  if (lyricsCache.size >= 64) lyricsCache.delete(lyricsCache.keys().next().value);
  lyricsCache.set(trackId, entry);
}

// 联网取词期间给两行低调解说：歌名 / 歌手已经由右列常驻块显示，歌词区不再重复。
function buildPendingLyrics(t) {
  if (!t) return buildFallbackLyrics(null);
  return [
    { time: null, text: '正在寻找歌词…', muted: true },
    { time: null, text: '联网检索中，找到后逐行滚动', muted: true },
  ];
}

function applySyncedLyrics(trackId, lines, source, token) {
  if (token !== lyricsReqToken) return;
  cacheLyricsEntry(trackId, { synced: true, lines, source });
  lyricsState.synced = true;
  lyricsState.lines = lines;
  lyricsState.activeIdx = 0;
  setLyricsSource(source);
  renderLyrics(audio.currentTime || 0, true);
}

// --------------------------------------------------------------- Phase 7 · 桌面歌词推送
// 歌词窗 / 桌宠只做展示：播放器在「行变化」与「播放态变化」时把归一化载荷推给主进程，
// 主进程再转发给独立歌词窗与桌宠窗，避免两处各写一套 LRC 解析。
let lyricsPushTimer = 0;
let lastLyricsPayloadKey = '';

function currentLyricsFrame() {
  const lines = Array.isArray(lyricsState.lines) ? lyricsState.lines : [];
  const index = Number.isFinite(lyricsState.lastActiveIdx) ? lyricsState.lastActiveIdx : 0;
  // 只有真实同步歌词才把「行」推给桌面歌词窗 / 桌宠；无 LRC 时歌词区只是占位，
  // 歌词窗自己会用 title / artist 走「无歌词优雅排版」，桌宠也不该跟唱占位句。
  const item = lyricsState.synced ? lines[index] || null : null;
  const nextItem = lyricsState.synced ? lines[index + 1] || null : null;
  const playing = !!state.playing && !audio.paused;
  return {
    line: item ? item.text || '' : '',
    nextLine: nextItem ? nextItem.text || '' : '',
    playing,
    title: state.current ? state.current.title || '' : '',
    artist: state.current ? state.current.artist || '' : '',
    index: item ? index : -1,
  };
}

function publishLyricsLine() {
  lyricsPushTimer = 0;
  if (!window.lumi || typeof window.lumi.publishLyrics !== 'function') return null;
  const frame = currentLyricsFrame();
  const key = JSON.stringify(frame);
  if (key === lastLyricsPayloadKey) return frame;
  lastLyricsPayloadKey = key;
  try {
    window.lumi.publishLyrics(frame);
  } catch {
    /* 桥接不可用时静默忽略，播放不受影响 */
  }
  return frame;
}

// 逐行高亮由 60fps 的 timeupdate 驱动，推送侧做 40ms 合并，避免每帧都打 IPC。
function queueLyricsPush() {
  if (lyricsPushTimer) return;
  lyricsPushTimer = window.setTimeout(publishLyricsLine, 40);
}

function parseLrc(raw) {
  if (!raw || typeof raw !== 'string') return [];
  let offsetMs = 0;
  const rows = [];
  const rawLines = raw.split(/\r?\n/);
  for (const rawLine of rawLines) {
    const offsetMatch = rawLine.match(/^\[offset:([+-]?\d+)\]/i);
    if (offsetMatch) {
      offsetMs = Number(offsetMatch[1]) || 0;
      continue;
    }
    const timeRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
    const stamps = [];
    let m;
    while ((m = timeRe.exec(rawLine)) !== null) {
      const min = Number(m[1]) || 0;
      const sec = Number(m[2]) || 0;
      const fracRaw = m[3] || '0';
      const frac = fracRaw.length === 3 ? Number(fracRaw) / 1000 : Number(fracRaw) / 100;
      stamps.push(min * 60 + sec + frac);
    }
    if (!stamps.length) continue;
    const text = rawLine.replace(timeRe, '').trim();
    if (!text) continue;
    for (const ts of stamps) {
      rows.push({ time: Math.max(0, ts + offsetMs / 1000), text });
    }
  }
  rows.sort((a, b) => a.time - b.time);
  return rows;
}

function buildFallbackLyrics(t) {
  if (playerUi && typeof playerUi.buildFallbackLyrics === 'function') {
    return playerUi.buildFallbackLyrics(t);
  }
  // 模块未加载时的最小兜底：歌名 / 歌手归右列常驻块，歌词区只给两行占位。
  if (!t) {
    return [
      { time: null, text: '选择一首歌曲开始聆听', muted: false },
      { time: null, text: '资料库 · 我喜欢的 · 在线音乐', muted: true },
    ];
  }
  if (Array.isArray(t.demoLyrics) && t.demoLyrics.length) {
    return t.demoLyrics.map((text) => ({ time: null, text, muted: false }));
  }
  return [
    { time: null, text: '暂时没有同步歌词', muted: true },
    { time: null, text: '可换一首歌，或稍后重放再试', muted: true },
  ];
}

function computeLyricsShift(metrics, viewportHeight, activeIdx) {
  if (playerUi && typeof playerUi.computeLyricsShift === 'function') {
    return playerUi.computeLyricsShift({ metrics, viewportHeight, activeIdx });
  }
  return 0;
}

function lyricLineNode(item) {
  const div = document.createElement('div');
  div.className = 'lyric-line'
    + (item.muted ? ' muted-note' : '')
    + (item.time !== null ? ' clickable' : '');
  div.textContent = item.text;
  if (item.time !== null) {
    div.title = `${fmt(item.time)} · ${item.text}`;
    div.setAttribute('role', 'button');
    div.onclick = () => seekTo(item.time);
  } else {
    div.title = item.text;
  }
  return div;
}

// 有真实 LRC 时：整条歌词放进一条轨道，只用 transform 平滑上移，
// 让当前演唱行柔和停在可视区焦点位；结构只在换歌/换行数时重建。
function renderSyncedLyrics(containers, lines, activeIdx, force) {
  const structuralKey = `${lyricsState.trackId || 'none'}:synced:${lines.length}`;
  const rebuild = force || lyricsState.renderKey !== structuralKey;
  // 行没变化就什么都不用动：避免 60fps 的 timeupdate 反复触发强制布局。
  const sameActive = !rebuild && lyricsState.syncedActiveIdx === activeIdx;
  lyricsState.renderKey = structuralKey;
  lyricsState.syncedActiveIdx = activeIdx;
  if (sameActive) return;
  const focusRatio = 0.42;

  containers.forEach((box) => {
    if (rebuild || !box.querySelector('.lyrics-track')) {
      box.classList.add('is-synced');
      box.innerHTML = '';
      const track = document.createElement('div');
      track.className = 'lyrics-track';
      lines.forEach((item) => track.appendChild(lyricLineNode(item)));
      box.appendChild(track);
    }
    const track = box.querySelector('.lyrics-track');
    if (!track) return;
    const nodes = Array.from(track.children);
    nodes.forEach((node, index) => node.classList.toggle('active', index === activeIdx));

    const viewportHeight = box.clientHeight || 0;
    if (viewportHeight > 0) {
      track.style.paddingBottom = Math.round(viewportHeight * (1 - focusRatio)) + 'px';
    }
    const metrics = nodes.map((node) => ({ top: node.offsetTop, height: node.offsetHeight }));
    const shift = computeLyricsShift(metrics, viewportHeight, activeIdx);
    track.style.transform = `translate3d(0, ${shift}px, 0)`;

    // 只让完整可见行进入焦点顺序，避免 Tab 将取景框滚到轨道外。
    nodes.forEach((node, index) => {
      const top = metrics[index].top + shift;
      const clipped = top < -0.5 || top + metrics[index].height > viewportHeight + 0.5;
      node.tabIndex = clipped ? -1 : 0;
      node.classList.toggle('is-offscreen', clipped);
    });
  });
}

function renderLyrics(currentTime = audio.currentTime || 0, force = false) {
  const containers = [$('#lyricsBox'), $('#immLyrics')].filter(Boolean);
  if (!containers.length) return;
  const lines = lyricsState.lines;
  if (!lines.length) {
    lyricsState.lastActiveIdx = 0;
    queueLyricsPush();
    if (force || lyricsState.renderKey !== 'empty') {
      lyricsState.renderKey = 'empty';
      containers.forEach((box) => {
        box.classList.remove('is-synced');
        box.innerHTML = '';
      });
    }
    return;
  }

  let activeIdx = 0;
  if (lyricsState.synced) {
    activeIdx = 0;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time !== null && lines[i].time <= currentTime + 0.15) activeIdx = i;
      else break;
    }
  } else {
    activeIdx = Math.min(lyricsState.activeIdx || 0, lines.length - 1);
  }
  // 桌面歌词窗要在 renderKey 未变化时也能拿到当前行，因此提前记录。
  lyricsState.lastActiveIdx = activeIdx;
  queueLyricsPush();

  if (lyricsState.synced) {
    renderSyncedLyrics(containers, lines, activeIdx, force);
    return;
  }

  const maxVisible = 5;
  let start = 0;
  if (lines.length > maxVisible) {
    start = Math.max(0, Math.min(activeIdx - 1, lines.length - maxVisible));
  }
  const end = Math.min(lines.length, start + maxVisible);
  const key = `${lyricsState.trackId || 'none'}:${lyricsState.synced ? 1 : 0}:${start}:${activeIdx}:${lines.length}`;
  if (!force && lyricsState.renderKey === key) return;
  lyricsState.renderKey = key;

  containers.forEach((box) => {
    box.classList.remove('is-synced');
    box.innerHTML = '';
    for (let i = start; i < end; i++) {
      const div = lyricLineNode(lines[i]);
      if (i === activeIdx) div.classList.add('active');
      box.appendChild(div);
    }
  });
}

async function loadTrackLyrics(t) {
  const token = ++lyricsReqToken;
  const tid = t ? t.id : null;
  lyricsState.trackId = tid;
  lyricsState.renderKey = '';
  setLyricsSource('');

  if (!t) {
    lyricsState.synced = false;
    lyricsState.lines = buildFallbackLyrics(null);
    lyricsState.activeIdx = 0;
    renderLyrics(0, true);
    return;
  }

  if (Array.isArray(t.demoLyrics) && t.demoLyrics.length) {
    lyricsState.synced = false;
    lyricsState.lines = buildFallbackLyrics(t);
    lyricsState.activeIdx = Number.isFinite(t.demoActiveLyric) ? t.demoActiveLyric : 0;
    renderLyrics(0, true);
    return;
  }

  if (lyricsCache.has(tid)) {
    const cached = lyricsCache.get(tid);
    lyricsState.synced = cached.synced;
    lyricsState.lines = cached.lines;
    lyricsState.activeIdx = 0;
    setLyricsSource(cached.source || '');
    renderLyrics(audio.currentTime || 0, true);
    return;
  }

  const canNetwork = state.systemSettings.lyricsAutoFetch !== false
    && ((window.__lyricsSnapshotBridge && typeof window.__lyricsSnapshotBridge.fetch === 'function')
      || (window.lumi && typeof window.lumi.lyricsFetch === 'function'));
  const canAi = canNetwork
    && state.systemSettings.lyricsAiGenerate !== false
    && ((window.__lyricsSnapshotBridge && typeof window.__lyricsSnapshotBridge.aiGenerate === 'function')
      || (window.lumi && typeof window.lumi.lyricsAiGenerate === 'function'));

  // 先画占位，避免切歌的瞬间歌词区空白；联网取词期间多一行「正在寻找歌词…」。
  lyricsState.synced = false;
  lyricsState.lines = canNetwork ? buildPendingLyrics(t) : buildFallbackLyrics(t);
  lyricsState.activeIdx = 0;
  renderLyrics(audio.currentTime || 0, true);

  // 1) 本地同名 .lrc：命中立即显示并打上「本地歌词」角标。
  if (t.kind === 'local' && t.path && window.lumi && typeof window.lumi.readLyrics === 'function') {
    try {
      const raw = await window.lumi.readLyrics(t.path);
      if (token !== lyricsReqToken) return;
      const parsed = parseLrc(raw);
      if (parsed.length) {
        applySyncedLyrics(tid, parsed, 'local', token);
        return;
      }
    } catch {}
  }

  // 2) 联网检索（LRCLIB 优先，lyrics.ovh 兜底），主进程负责缓存与出网开关。
  if (canNetwork) {
    try {
      const result = await fetchLyricsFromBridge({
        title: t.title || '',
        artist: t.artist || '',
        duration: Number(t.duration) || 0,
      });
      if (token !== lyricsReqToken) return;
      if (result && result.ok && result.syncedLrc) {
        const parsed = parseLrc(result.syncedLrc);
        if (parsed.length) {
          applySyncedLyrics(tid, parsed, result.source === 'ai' ? 'ai' : 'network', token);
          return;
        }
      }
    } catch {}
  }

  // 3) 大模型生成：仅在前两级都未命中、且用户开启「允许大模型生成歌词」时调用。
  if (canAi && token === lyricsReqToken) {
    try {
      const result = await generateLyricsFromBridge({
        title: t.title || '',
        artist: t.artist || '',
        duration: Number(t.duration) || 0,
      });
      if (token !== lyricsReqToken) return;
      if (result && result.ok && result.syncedLrc) {
        const parsed = parseLrc(result.syncedLrc);
        if (parsed.length) {
          applySyncedLyrics(tid, parsed, 'ai', token);
          return;
        }
      }
    } catch {}
  }

  // 4) 全部未命中：回到「歌名 + 歌手」，无角标、无报错。
  if (token === lyricsReqToken) {
    lyricsState.synced = false;
    lyricsState.lines = buildFallbackLyrics(t);
    lyricsState.activeIdx = 0;
    setLyricsSource('');
    cacheLyricsEntry(tid, { synced: false, lines: lyricsState.lines, source: '' });
    renderLyrics(audio.currentTime || 0, true);
  }
}

function renderNowPlaying() {
  const t = state.current;
  const like = $('#btnLike');
  $('#idleActions').hidden = !!t;
  $('#lyricsBox').hidden = !t;
  $('#btnShare').disabled = !t;
  like.setAttribute('aria-pressed', String(!!t && !!state.liked[t.id]));
  like.title = t && state.liked[t.id] ? '取消喜欢' : '喜欢';
  like.setAttribute('aria-label', like.title);
  const trackChanged = (t ? t.id : null) !== lastRenderedTrackId;
  lastRenderedTrackId = t ? t.id : null;

  if (!t) {
    if ($('#npTitle')) { $('#npTitle').textContent = '还没有在播放'; $('#npTitle').title = '还没有在播放'; }
    if ($('#npArtist')) { $('#npArtist').textContent = '从资料库挑一首，或去在线音乐找找'; $('#npArtist').title = '从资料库挑一首，或去在线音乐找找'; }
    $('#dockTitle').textContent = '还没有在播放';
    $('#dockArtist').textContent = '挑一首开始播放';
    $('#immTitle').textContent = '还没有在播放';
    $('#immArtist').textContent = '挑一首开始播放';
    $('#immBadge').textContent = 'Lumi Audio';
    for (const el of $$('#immTitle, #immArtist, #dockTitle, #dockArtist')) el.removeAttribute('title');

    resetColors();
    const idleCover = getIdleArtCover(state.activeSkinIdx);
    setArtwork(idleCover, $('#art'), $('#artEmpty'), $('#artPrev'));
    setArtwork(idleCover, $('#vinylArt'), $('#vinylArtEmpty'), $('#vinylArtPrev'));
    setArtwork(idleCover, $('#dockArt'), $('#dockArtEmpty'));
    setArtwork(idleCover, $('#immCoverImg'), $('#immCoverEmpty'));
    setAmbientCover(idleCover);

    $('#artFrame').classList.remove('playing');
    $('#vinylStage').classList.remove('playing');
    like.classList.remove('on-like');
    like.disabled = true;
    if (trackChanged || !lyricsState.lines.length) loadTrackLyrics(null);
    updatePetFusionCard();
    syncMediaSession();
    drawSpectrumFrame(false);
    return;
  }

  if (trackChanged) triggerMetaSwap();
  const sub = trackSubtitle(t) || '未知专辑';
  // 右列常驻信息块：歌名 + 歌手（专辑 / 来源仍在左侧播放栏与沉浸舞台展示）。
  const stageArtist = t.artist || '未知歌手';
  if ($('#npTitle')) { $('#npTitle').textContent = t.title; $('#npTitle').title = t.title; }
  if ($('#npArtist')) { $('#npArtist').textContent = stageArtist; $('#npArtist').title = stageArtist; }

  $('#dockTitle').textContent = t.title;
  $('#dockTitle').title = t.title;
  $('#dockArtist').textContent = sub;
  $('#dockArtist').title = sub;
  $('#immTitle').textContent = $('#immTitle').title = t.title;
  $('#immArtist').textContent = $('#immArtist').title = sub;
  $('#immBadge').textContent = formatAudioQuality(t);

  const displayCover = getNowPlayingCover(t);
  const trackSkinIdx = getTrackSkinIndex(t);
  setArtwork(displayCover, $('#art'), $('#artEmpty'), $('#artPrev'));
  setArtwork(displayCover, $('#vinylArt'), $('#vinylArtEmpty'), $('#vinylArtPrev'));
  setArtwork(displayCover, $('#dockArt'), $('#dockArtEmpty'));
  setArtwork(displayCover, $('#immCoverImg'), $('#immCoverEmpty'));
  setAmbientCover(displayCover);

  if (state.skinMode !== 'auto') applySkinPalette(Number(state.skinMode) || 0);
  else if (t.cover) sampleColors(t.cover, trackSkinIdx);
  else applySkinPalette(trackSkinIdx);

  $('#artFrame').classList.toggle('playing', state.playing);
  $('#vinylStage').classList.toggle('playing', state.playing);

  const liked = !!state.liked[t.id];
  like.classList.toggle('on-like', liked);
  like.disabled = false;
  if (trackChanged || lyricsState.trackId !== t.id) loadTrackLyrics(t);

  updatePetFusionCard();
  syncMediaSession();
}

function renderPlayIcons() {
  const use = state.playing ? '#i-pause' : '#i-play';
  $('#btnPlay').innerHTML = `<svg><use href="${use}"/></svg>`;
  for (const button of [$('#btnPlay'), $('#immPlay')]) {
    button.title = state.playing ? '暂停' : '播放';
    button.setAttribute('aria-label', button.title);
  }
  $('#immPlay').innerHTML = `<svg><use href="${use}"/></svg>`;
  $('#artFrame').classList.toggle('playing', state.playing);
  $('#vinylStage').classList.toggle('playing', state.playing);
  syncActiveRows();
  updatePetFusionCard();
  if (state.playing && !audio.paused) startVisualizer();
}
function activePlayMode() {
  if (state.shuffle) return 'shuffle';
  if (state.repeat === 2) return 'one';
  return 'sequence';
}

const PLAY_MODES = ['sequence', 'shuffle', 'one'];

function setPlayMode(mode) {
  state.shuffle = mode === 'shuffle';
  state.repeat = mode === 'one' ? 2 : 0;
}

function renderPlayMode() {
  const mode = activePlayMode();
  const view = {
    sequence: { icon: '#i-sequence', label: '顺序播放', hint: '顺序播放，播完停止' },
    shuffle: { icon: '#i-shuffle', label: '随机播放', hint: '随机打乱当前队列' },
    one: { icon: '#i-repeat1', label: '单曲循环', hint: '一直重复当前歌曲' },
  }[mode];
  const btn = $('#btnPlayMode');
  btn.dataset.mode = mode;
  btn.innerHTML = `<svg><use href="${view.icon}"/></svg><span class="mode-dot" aria-hidden="true"></span>`;
  btn.title = view.label + ' · ' + view.hint;
  btn.setAttribute('aria-label', `播放模式：${view.label}，点击切换`);
}

function renderToggles() {
  const mode = activePlayMode();
  const modeLabel = { sequence: '顺序播放', shuffle: '随机播放', one: '单曲循环' }[mode];
  const desc = $('#settingsPlayModeDesc');
  if (desc) desc.textContent = '当前：' + modeLabel;
  $$('#settingsPlayModeSeg button').forEach((b) => markSelected(b, b.dataset.pmode === mode));
  renderPlayMode();
}

// --------------------------------------------------------------- library, liked & queue views

const contentScroller = $('.content');

const VLIST_ROW_HEIGHT = 60;
const VLIST_ROW_GAP = 6;
const VLIST_STRIDE = VLIST_ROW_HEIGHT + VLIST_ROW_GAP;
const VLIST_OVERSCAN = 6;

// 1440 宽下 .page-inner 上限 920：floor((920 + 14) / (128 + 14)) = 6 列，
// 6 首歌刚好排满一行，不再剩一首孤行；440 宽时仍是 2 列。
const GRID_MIN_CARD = 128;
const GRID_GAP = 14;
const GRID_OVERSCAN_ROWS = 2;

const QUEUE_ROW_H = 50;
const QUEUE_GAP = 4;
const QUEUE_STRIDE = QUEUE_ROW_H + QUEUE_GAP;
const QUEUE_OVERSCAN = 6;

const libVirtual = {
  items: [],
  lastQuery: '',
  start: -1,
  end: -1,
  canvas: null,
};

const likedVirtual = { items: [], start: -1, end: -1, canvas: null };

const libGridVirtual = {
  cols: 0,
  cardW: 0,
  cardH: 0,
  startRow: -1,
  endRow: -1,
  canvas: null,
};

const queueVirtual = {
  start: -1,
  end: -1,
  raf: 0,
  canvas: null,
};

function getOffsetTopInScroller(el, scroller) {
  if (!el || !scroller) return 0;
  return el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
}

function ensureVirtualCanvas(list, model) {
  if (!model.canvas?.isConnected) {
    model.canvas = document.createElement('div');
    model.canvas.className = 'vlist-canvas';
    list.replaceChildren(model.canvas);
  }
  return model.canvas;
}

// 虚拟滚动重建节点后保留仍在视口内的键盘焦点。
function replaceVisibleRows(canvas, fragment) {
  const focused = document.activeElement;
  const owner = canvas.contains(focused) && focused.closest('[data-id]');
  canvas.replaceChildren(fragment);
  if (!owner) return;
  const row = Array.from(canvas.children).find((el) => el.dataset.id === owner.dataset.id);
  if (!row) return;
  const target = $$('[tabindex], button', row).find((el) => el.title === focused.title);
  (target || $('[tabindex]', row))?.focus({ preventScroll: true });
}

function ensureVirtualGridCanvas() {
  const grid = $('#libGrid');
  if (!libGridVirtual.canvas || !libGridVirtual.canvas.isConnected) {
    grid.innerHTML = '';
    const canvas = document.createElement('div');
    canvas.className = 'vgrid-canvas';
    grid.appendChild(canvas);
    libGridVirtual.canvas = canvas;
  }
  return libGridVirtual.canvas;
}

function ensureQueueCanvas() {
  const list = $('#queueList');
  if (!queueVirtual.canvas || !queueVirtual.canvas.isConnected) {
    list.innerHTML = '';
    const canvas = document.createElement('div');
    canvas.className = 'queue-vlist-canvas';
    list.appendChild(canvas);
    queueVirtual.canvas = canvas;
  }
  return queueVirtual.canvas;
}

function makeLikeButton(track) {
  const button = document.createElement('button');
  button.className = 'mini-btn';
  syncLikeButton(button, track.id);
  button.innerHTML = '<svg><use href="#i-heart"/></svg>';
  button.onclick = (event) => {
    event.stopPropagation();
    toggleTrackLike(track);
  };
  return button;
}

function makeQueueButton(track) {
  const button = document.createElement('button');
  button.className = 'mini-btn add-to-queue';
  button.title = '排到当前曲目之后';
  button.innerHTML = '<svg><use href="#i-queue"/></svg>';
  button.onclick = (event) => {
    event.stopPropagation();
    if (!track.stream) return toast('音源不可用，请重新导入');
    if (state.current?.id === track.id) return toast('这是当前曲目');
    state.queue = playerUi.queueNext(state.queue, state.current, track);
    persistSoon();
    state.index = state.current ? state.queue.findIndex((item) => item.id === state.current.id) : -1;
    renderQueuePanel();
    toast(state.current ? '已排到当前曲目之后' : '已放到队列首位');
  };
  return button;
}

function makeAlbumCard(t) {
  const isCur = !!(state.current && state.current.id === t.id);
  const card = document.createElement('div');
  card.className = 'album-card' + (isCur ? ' active' : '');
  card.dataset.id = t.id;
  const art = document.createElement('div');
  art.tabIndex = 0;
  art.setAttribute('role', 'button');
  art.setAttribute('aria-label', `${t.title} · ${t.artist || '未知歌手'}`);
  art.className = 'album-card-art';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = getTrackListCover(t);
  img.alt = '';
  img.onerror = () => { img.src = getBaseSkinCover(getTrackSkinIndex(t)); };
  art.appendChild(img);
  if (!t.cover) {
    const stamp = document.createElement('div');
    stamp.className = 'album-card-stamp';
    const b = document.createElement('b');
    b.textContent = (t.album || t.title || 'LUMI').slice(0, 18);
    const sm = document.createElement('small');
    sm.textContent = (t.artist || 'LOCAL STEREO').slice(0, 22);
    stamp.append(b, sm);
    art.appendChild(stamp);
  }
  const badge = document.createElement('span');
  badge.className = 'album-play-badge';
  badge.innerHTML = '<svg><use href="' + (isCur && state.playing ? '#i-pause' : '#i-play') + '"/></svg>';
  art.appendChild(badge);
  const title = document.createElement('div');
  title.className = 'album-card-title';
  title.textContent = t.title;
  title.title = t.title;
  const sub = document.createElement('div');
  sub.className = 'album-card-sub';
  sub.textContent = trackSubtitle(t) || '未知歌手';
  const tools = document.createElement('div');
  tools.className = 'row-tools album-tools';
  tools.append(makeLikeButton(t), makeQueueButton(t));
  card.append(art, title, sub, tools);
  card.onclick = () => playFromList(t, libVirtual.items);
  return card;
}

function paintVirtualLibrary(force = false) {
  const liked = state.tab === 'liked';
  if (!liked && (state.tab !== 'library' || state.libLayout !== 'list')) return;
  const list = $(liked ? '#likedList' : '#libList');
  const model = liked ? likedVirtual : libVirtual;
  const canvas = ensureVirtualCanvas(list, model);
  const total = model.items.length;
  const totalHeight = total ? total * VLIST_STRIDE - VLIST_ROW_GAP : 0;
  canvas.style.height = totalHeight + 'px';

  if (!total) {
    model.start = -1;
    model.end = -1;
    canvas.replaceChildren();
    return;
  }

  const viewportH = contentScroller ? (contentScroller.clientHeight || 560) : 560;
  const offsetTop = contentScroller ? getOffsetTopInScroller(list, contentScroller) : 0;
  const relScroll = contentScroller ? Math.max(0, contentScroller.scrollTop - offsetTop) : 0;

  const start = Math.max(0, Math.floor(relScroll / VLIST_STRIDE) - VLIST_OVERSCAN);
  const end = Math.min(total - 1, Math.ceil((relScroll + viewportH) / VLIST_STRIDE) + VLIST_OVERSCAN);
  if (!force && start === model.start && end === model.end) return;

  model.start = start;
  model.end = end;
  const frag = document.createDocumentFragment();
  for (let i = start; i <= end; i++) {
    const row = makeRow(model.items[i], state.tab);
    row.style.transform = `translate3d(0, ${i * VLIST_STRIDE}px, 0)`;
    frag.appendChild(row);
  }
  replaceVisibleRows(canvas, frag);
}

function paintVirtualGrid(force = false) {
  if (state.tab !== 'library' || state.libLayout !== 'grid') return;
  const grid = $('#libGrid');
  const canvas = ensureVirtualGridCanvas();
  const total = libVirtual.items.length;
  if (!total) {
    libGridVirtual.startRow = -1;
    libGridVirtual.endRow = -1;
    canvas.style.height = '0px';
    canvas.replaceChildren();
    return;
  }

  const fallbackW = contentScroller ? Math.max(300, Math.min(920, contentScroller.clientWidth - 52)) : 760;
  const gridW = grid.clientWidth || fallbackW;
  const cols = Math.max(1, Math.floor((gridW + GRID_GAP) / (GRID_MIN_CARD + GRID_GAP)));
  const cardW = (gridW - (cols - 1) * GRID_GAP) / cols;
  const cardH = Math.round(cardW + 52);
  const rowStride = cardH + GRID_GAP;
  const totalRows = Math.ceil(total / cols);
  const totalHeight = totalRows * rowStride - GRID_GAP;
  canvas.style.height = totalHeight + 'px';

  const viewportH = contentScroller ? (contentScroller.clientHeight || 560) : 560;
  const offsetTop = contentScroller ? getOffsetTopInScroller(grid, contentScroller) : 0;
  const relScroll = contentScroller ? Math.max(0, contentScroller.scrollTop - offsetTop) : 0;

  const startRow = Math.max(0, Math.floor(relScroll / rowStride) - GRID_OVERSCAN_ROWS);
  const endRow = Math.min(totalRows - 1, Math.ceil((relScroll + viewportH) / rowStride) + GRID_OVERSCAN_ROWS);

  if (
    !force &&
    startRow === libGridVirtual.startRow &&
    endRow === libGridVirtual.endRow &&
    cols === libGridVirtual.cols &&
    Math.abs(cardW - libGridVirtual.cardW) < 0.5
  ) {
    return;
  }

  libGridVirtual.cols = cols;
  libGridVirtual.cardW = cardW;
  libGridVirtual.cardH = cardH;
  libGridVirtual.startRow = startRow;
  libGridVirtual.endRow = endRow;

  const frag = document.createDocumentFragment();
  const startIdx = startRow * cols;
  const endIdx = Math.min(total - 1, (endRow + 1) * cols - 1);
  for (let i = startIdx; i <= endIdx; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const card = makeAlbumCard(libVirtual.items[i]);
    card.style.width = cardW.toFixed(1) + 'px';
    card.style.height = cardH + 'px';
    card.style.transform = `translate3d(${Math.round(c * (cardW + GRID_GAP))}px, ${r * rowStride}px, 0)`;
    frag.appendChild(card);
  }
  replaceVisibleRows(canvas, frag);
}

let libScrollRaf = 0;
function scheduleLibraryPaint(force = false) {
  if (libScrollRaf && !force) return;
  if (libScrollRaf) cancelAnimationFrame(libScrollRaf);
  libScrollRaf = requestAnimationFrame(() => {
    libScrollRaf = 0;
    if (state.tab === 'liked') return paintVirtualLibrary(force);
    if (state.tab !== 'library') return;
    if (state.libLayout === 'grid') paintVirtualGrid(force);
    else paintVirtualLibrary(force);
  });
}

if (contentScroller) {
  contentScroller.addEventListener('scroll', () => scheduleLibraryPaint(false), { passive: true });
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(() => { if (!state.isMorphing) scheduleLibraryPaint(true); }).observe(contentScroller);
  }
}

function getLikedTracks() {
  const seen = new Set();
  const res = [];
  const pushIfLiked = (t) => {
    if (!t || !state.liked[t.id] || seen.has(t.id)) return;
    seen.add(t.id);
    res.push(t);
  };
  state.library.forEach(pushIfLiked);
  state.likedOnline.forEach(pushIfLiked);
  state.queue.forEach(pushIfLiked);
  if (state.current) pushIfLiked(state.current);
  return res;
}

function updateNavBadges() {
  const libBadge = $('#navLibCount');
  const likedBadge = $('#navLikedCount');
  if (libBadge) libBadge.textContent = String(state.library.length);
  if (likedBadge) likedBadge.textContent = String(getLikedTracks().length);
}

function syncActiveRows() {
  const currentId = state.current ? state.current.id : null;
  $$('.list .row, .album-grid .album-card').forEach((el) => {
    const isCur = !!currentId && el.dataset.id === currentId;
    el.classList.toggle('active', isCur);
    const badge = $('.album-play-badge use', el);
    if (badge) badge.setAttribute('href', isCur && state.playing ? '#i-pause' : '#i-play');
  });
  if (state.queueOpen) {
    $$('#queueList .queue-item').forEach((el) => {
      el.classList.toggle('current', !!currentId && el.dataset.id === currentId);
    });
  }
}

function syncLibLayoutUI() {
  $$('#libViewSeg button').forEach((b) => markSelected(b, b.dataset.libLayout === state.libLayout));
  const isGrid = state.libLayout === 'grid';
  $('#libList').classList.toggle('hidden', isGrid);
  $('#libGrid').classList.toggle('hidden', !isGrid);
}

function renderLibrary() {
  const q = ($('#libSearch')?.value || '').trim().toLowerCase();
  const rows = filteredLibrary();
  $('#libCount').textContent = `${state.library.length} 首歌曲`;
  $('#libResultCount').textContent = q ? `${rows.length} / ${state.library.length}` : `${rows.length} 首`;
  $('#libEmpty').classList.toggle('show', !state.library.length);
  $('#libNoMatch').classList.toggle('show', !!state.library.length && !rows.length);
  $('#btnShuffleAll').disabled = !rows.length;
  updateNavBadges();
  syncLibLayoutUI();
  if (!rows.length) {
    $('#libGrid').classList.add('hidden');
    $('#libList').classList.add('hidden');
  }

  if (q !== libVirtual.lastQuery) {
    libVirtual.lastQuery = q;
    if (contentScroller && state.tab === 'library') contentScroller.scrollTop = 0;
  }
  libVirtual.items = rows;
  libVirtual.start = -1;
  libVirtual.end = -1;
  libGridVirtual.startRow = -1;
  libGridVirtual.endRow = -1;

  if (state.tab !== 'library') return;
  if (state.libLayout === 'grid') paintVirtualGrid(true);
  else paintVirtualLibrary(true);
}

// --------------------------------------------------------------- Phase 9 · 经常听的歌曲
// 数据源是主进程 pet-memory.json 的 topTracks（{name, artist, count}），
// 这里只负责「歌名 / 歌手 → 本地曲库」匹配，纯逻辑在 player-ui-logic.js 里可测。
let frequentTopTracks = [];

function getFrequentTracks() {
  if (!playerUi || typeof playerUi.matchFrequentTracks !== 'function') return [];
  return playerUi.matchFrequentTracks({
    topTracks: frequentTopTracks,
    library: state.library,
    liked: state.liked,
  });
}

function syncFrequentTopTracks(topTracks) {
  frequentTopTracks = Array.isArray(topTracks) ? topTracks.slice() : [];
  if (state.tab === 'liked') renderLiked();
}

function makeFrequentRow(entry) {
  const t = entry.track;
  const row = document.createElement('div');
  row.className = 'row frequent-row' + (state.current && state.current.id === t.id ? ' active' : '');
  row.dataset.id = t.id;

  const art = document.createElement('div');
  art.className = 'row-art has-img';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.src = getTrackListCover(t);
  img.alt = '';
  img.onerror = () => { img.src = getBaseSkinCover(getTrackSkinIndex(t)); };
  art.appendChild(img);

  const text = document.createElement('div');
  text.className = 'row-text';
  text.tabIndex = 0;
  text.setAttribute('role', 'button');
  text.title = `${t.title} · ${t.artist || '未知歌手'}`;
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = t.title;
  title.title = t.title;
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  const subtitle = t.artist || trackSubtitle(t) || '';
  sub.textContent = subtitle;
  sub.title = subtitle;
  text.append(title, sub);

  const count = document.createElement('span');
  count.className = 'frequent-count';
  count.textContent = `${entry.count} 次`;
  count.title = `已听 ${entry.count} 次`;

  const tools = document.createElement('div');
  tools.className = 'row-tools';
  const likeBtn = document.createElement('button');
  likeBtn.className = 'mini-btn' + (state.liked[t.id] ? ' liked' : '');
  likeBtn.title = state.liked[t.id] ? '取消喜欢' : '加入我喜欢';
  likeBtn.setAttribute('aria-label', likeBtn.title);
  likeBtn.innerHTML = '<svg><use href="#i-heart"/></svg>';
  likeBtn.onclick = (e) => { e.stopPropagation(); toggleTrackLike(t); };
  tools.appendChild(likeBtn);

  row.append(art, text, count, tools);
  row.onclick = () => playFromList(t, state.library);
  return row;
}

function renderFrequentTracks(entries, onlyFrequent) {
  const box = $('#likedFrequent');
  const list = $('#likedFrequentList');
  if (!box || !list) return;
  const has = entries.length > 0;
  box.hidden = !has;
  list.innerHTML = '';
  if (!has) return;
  const hint = $('#likedFrequentHint');
  if (hint) {
    hint.textContent = onlyFrequent
      ? '还没有红心收藏 · 点右侧红心即可永久收藏'
      : '按最近播放次数排序 · 点右侧红心即可永久收藏';
  }
  const frag = document.createDocumentFragment();
  entries.forEach((entry) => frag.appendChild(makeFrequentRow(entry)));
  list.appendChild(frag);
}

function renderLiked() {
  const items = getLikedTracks();
  const frequent = getFrequentTracks();
  $('#likedCount').textContent = `${items.length} 首歌曲`;
  // 红心为空但有常听记录时，用「经常听的歌曲」替代空空如也的占位图。
  $('#likedEmpty').classList.toggle('show', items.length === 0 && frequent.length === 0);
  updateNavBadges();
  $('#btnPlayLiked').disabled = !items.length;
  likedVirtual.items = items;
  paintVirtualLibrary(true);
  renderFrequentTracks(frequent, items.length === 0);
}

function makeQueueRow(t, idx) {
  const item = document.createElement('div');
  item.className = 'queue-item' + (state.current && state.current.id === t.id ? ' current' : '');
  item.dataset.id = t.id;
  item.style.transform = `translate3d(0, ${idx * QUEUE_STRIDE}px, 0)`;
  const art = document.createElement('div');
  art.className = 'queue-art';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.decoding = 'async';
  img.src = getTrackListCover(t);
  img.alt = '';
  img.onerror = () => { img.src = getBaseSkinCover(getTrackSkinIndex(t)); };
  art.appendChild(img);
  const text = document.createElement('div');
  text.className = 'row-text';
  text.tabIndex = 0;
  text.setAttribute('role', 'button');
  text.title = `${t.title} · ${t.artist || '未知歌手'}`;
  text.innerHTML = '<div class="row-title"></div><div class="row-sub"></div>';
  $('.row-title', text).textContent = t.title;
  $('.row-sub', text).textContent = t.artist || t.album || '';

  const actions = document.createElement('div');
  actions.className = 'queue-actions';
  if (idx > 0) {
    const up = document.createElement('button');
    up.className = 'mini-btn';
    up.title = '上移';
    up.innerHTML = '<svg><use href="#i-up"/></svg>';
    up.onclick = (e) => { e.stopPropagation(); moveQueueItem(idx, idx - 1); };
    actions.appendChild(up);
  }
  if (idx < state.queue.length - 1) {
    const down = document.createElement('button');
    down.className = 'mini-btn';
    down.title = '下移';
    down.innerHTML = '<svg><use href="#i-down"/></svg>';
    down.onclick = (e) => { e.stopPropagation(); moveQueueItem(idx, idx + 1); };
    actions.appendChild(down);
  }
  const rm = document.createElement('button');
  rm.className = 'mini-btn';
  rm.title = '移出队列';
  rm.innerHTML = '<svg><use href="#i-close"/></svg>';
  rm.onclick = (e) => { e.stopPropagation(); removeQueueItem(idx); };
  actions.appendChild(rm);

  item.append(art, text, actions);
  item.onclick = () => playFromList(t);
  return item;
}

function paintVirtualQueue(force = false) {
  const list = $('#queueList');
  const empty = $('#queueEmpty');
  const count = $('#queueCount');
  if (!list) return;
  const total = state.queue.length;
  $('#queueLocate').disabled = state.index < 0;
  if (count) count.textContent = `${total} 首`;
  if (empty) empty.classList.toggle('show', total === 0);

  if (!state.queueOpen) {
    queueVirtual.start = -1;
    queueVirtual.end = -1;
    return;
  }

  const canvas = ensureQueueCanvas();
  const totalHeight = total ? total * QUEUE_STRIDE - QUEUE_GAP : 0;
  canvas.style.height = totalHeight + 'px';

  if (!total) {
    queueVirtual.start = -1;
    queueVirtual.end = -1;
    canvas.replaceChildren();
    return;
  }

  const viewportH = list.clientHeight || 480;
  const maxScroll = Math.max(0, totalHeight - viewportH);
  if (list.scrollTop > maxScroll) list.scrollTop = maxScroll;
  const scrollTop = list.scrollTop;

  const start = Math.max(0, Math.floor(scrollTop / QUEUE_STRIDE) - QUEUE_OVERSCAN);
  const end = Math.min(total - 1, Math.ceil((scrollTop + viewportH) / QUEUE_STRIDE) + QUEUE_OVERSCAN);
  if (!force && start === queueVirtual.start && end === queueVirtual.end) return;

  queueVirtual.start = start;
  queueVirtual.end = end;
  const frag = document.createDocumentFragment();
  for (let i = start; i <= end; i++) {
    frag.appendChild(makeQueueRow(state.queue[i], i));
  }
  replaceVisibleRows(canvas, frag);
}

function renderQueuePanel() {
  paintVirtualQueue(true);
}

const queueListEl = $('#queueList');
if (queueListEl) {
  queueListEl.addEventListener('scroll', () => {
    if (queueVirtual.raf) return;
    queueVirtual.raf = requestAnimationFrame(() => {
      queueVirtual.raf = 0;
      paintVirtualQueue(false);
    });
  }, { passive: true });
}

function moveQueueItem(from, to) {
  if (to < 0 || to >= state.queue.length) return;
  const [moved] = state.queue.splice(from, 1);
  state.queue.splice(to, 0, moved);
  persistSoon();
  if (state.current) state.index = state.queue.findIndex((x) => x.id === state.current.id);
  renderQueuePanel();
  $('.queue-item:focus-within')?.scrollIntoView({ block: 'nearest' });
}

function removeQueueItem(idx) {
  const removed = state.queue[idx];
  const hadFocus = $('#queueList').contains(document.activeElement);
  if (!removed) return;
  state.queue.splice(idx, 1);
  if (state.current && state.current.id === removed.id) {
    const replacement = state.queue[Math.min(idx, state.queue.length - 1)];
    if (replacement?.stream) playTrack(replacement, null, !audio.paused);
    else {
      releaseCurrentTrack();
      renderNowPlaying();
      renderPlayIcons();
      paintSeek();
      publish();
    }
  } else if (state.current) {
    state.index = state.queue.findIndex((x) => x.id === state.current.id);
  }
  renderQueuePanel();
  if (hadFocus) {
    const row = $$('#queueList .queue-item')[Math.min(idx, state.queue.length - 1) - queueVirtual.start];
    (row?.querySelector('.row-text') || $('#btnQueueClose')).focus();
  }
  persistSoon();
}

function toggleTrackLike(track) {
  if (!track) return;
  const id = track.id;
  state.liked[id] = !state.liked[id];
  if (!state.liked[id]) delete state.liked[id];
  if (track.kind === 'online') {
    state.likedOnline = state.likedOnline.filter((item) => item.id !== id);
    if (state.liked[id]) state.likedOnline.push(track);
  }
  renderNowPlaying();
  updateNavBadges();
  if (state.tab === 'liked') renderLiked();
  for (const row of $$('.row, .album-card')) {
    if (row.dataset.id !== id) continue;
    const button = $('.row-tools button', row);
    if (button) syncLikeButton(button, id);
  }
  persistSoon();
}

function syncLikeButton(button, id) {
  const liked = !!state.liked[id];
  button.classList.toggle('liked', liked);
  button.title = liked ? '取消喜欢' : '喜欢';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-pressed', String(liked));
}

function makeRow(t, origin) {
  const row = document.createElement('div');
  row.className = 'row' + (state.current && state.current.id === t.id ? ' active' : '');
  row.dataset.id = t.id;
  row.dataset.origin = origin;

  const art = document.createElement('div');
  art.className = 'row-art has-img';
  const img = document.createElement('img');
  img.loading = 'lazy';
  img.src = getTrackListCover(t);
  img.alt = '';
  img.onerror = () => { img.src = getBaseSkinCover(getTrackSkinIndex(t)); };
  art.appendChild(img);

  const text = document.createElement('div');
  text.className = 'row-text';
  text.tabIndex = 0;
  text.setAttribute('role', 'button');
  text.title = `${t.title} · ${t.artist || '未知歌手'}`;
  const title = document.createElement('div');
  title.className = 'row-title';
  title.textContent = t.title;
  title.title = t.title;
  const sub = document.createElement('div');
  sub.className = 'row-sub';
  const subtitle = trackSubtitle(t);
  sub.textContent = subtitle;
  sub.title = subtitle;
  text.append(title, sub);
  row.append(art, text);

  if (t.kind === 'online') {
    const badge = document.createElement('span');
    badge.className = 'row-badge' + (t.provider && t.provider.includes('Apple') ? ' trial' : '');
    badge.textContent = t.provider && t.provider.includes('Apple') ? '试听' : '在线';
    row.appendChild(badge);
  } else if (t.duration) {
    const dur = document.createElement('span');
    dur.className = 'row-dur';
    dur.textContent = fmt(t.duration);
    row.appendChild(dur);
  }

  const tools = document.createElement('div');
  tools.className = 'row-tools';

  tools.append(makeLikeButton(t), makeQueueButton(t));

  if (t.kind === 'local') {
    const reveal = document.createElement('button');
    reveal.className = 'mini-btn';
    reveal.title = '在文件夹中显示';
    reveal.innerHTML = '<svg><use href="#i-folder"/></svg>';
    reveal.onclick = (e) => { e.stopPropagation(); window.lumi.revealFile(t.path); };
    tools.appendChild(reveal);
    if (origin === 'library') {
      const del = document.createElement('button');
      del.className = 'mini-btn';
      del.title = '从资料库移除';
      del.innerHTML = '<svg><use href="#i-trash"/></svg>';
      del.onclick = (e) => { e.stopPropagation(); removeFromLibrary(t.id); };
      tools.appendChild(del);
    }
  } else if (t.shareUrl) {
    const open = document.createElement('button');
    open.className = 'mini-btn';
    open.title = '在浏览器中查看';
    open.innerHTML = '<svg><use href="#i-share"/></svg>';
    open.onclick = (e) => { e.stopPropagation(); window.lumi.openExternal(t.shareUrl); };
    tools.appendChild(open);
  }
  row.appendChild(tools);

  row.onclick = () => {
    const list = origin === 'library' ? libVirtual.items : origin === 'liked' ? likedVirtual.items : state.onlineItems;
    playFromList(t, list);
  };
  return row;
}

function playFromList(track, list) {
  if (state.current?.id === track.id) toggle();
  else playTrack(track, list);
}

function filteredLibrary() {
  const q = ($('#libSearch')?.value || '').trim().toLowerCase();
  return q
    ? state.library.filter((t) =>
        t.title.toLowerCase().includes(q) ||
        (t.artist || '').toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q)
      )
    : state.library.slice();
}

// --------------------------------------------------------------- playback

function playTrack(track, queue, autoplay = true) {
  if (!track) return;
  if (!playerUi.hasSource(track)) {
    toast('音源不可用，请移除失效条目或重新导入');
    return;
  }
  if (queue && queue.length) {
    state.queue = queue.filter(playerUi.hasSource);
    state.index = state.queue.findIndex((x) => x.id === track.id);
  } else if (!state.queue.some((x) => x.id === track.id)) {
    state.queue = [track];
    state.index = 0;
  } else {
    state.index = state.queue.findIndex((x) => x.id === track.id);
  }
  state.current = track;
  loadTrackSource(track);
  state.playing = false;
  renderNowPlaying();
  renderPlayIcons();
  paintSeek();
  renderQueuePanel();
  publish();
  if (autoplay) play();
  persistSoon();
}

let lastPlaybackFailure = { key: '', at: 0 };
let playRequest = 0;
let playPending = false;

function setPlayPending(pending) {
  playPending = pending;
  for (const button of [$('#btnPlay'), $('#immPlay')]) {
    button.setAttribute('aria-busy', String(pending));
  }
}

function loadTrackSource(track) {
  ++playRequest;
  setPlayPending(false);
  stopBeatDetector();
  beatEnergy = 0;
  lastBeatAt = 0;
  if (beatWindow) beatWindow.reset();
  audio.src = track.stream;
}

function playbackFailureReason(error) {
  const code = error?.code || audio.error?.code;
  if (code === 1) return '播放被中断了';
  if (code === 2) return '网络连接异常，请检查网络后重试';
  if (code === 3) return '音频文件已损坏，无法解码';
  if (code === 4) return '音频格式不受支持，或文件已经损坏';
  if (error?.name === 'NotAllowedError') return '播放被系统暂时拦截，请再点一次播放';
  if (/URL safety/i.test(error?.message || '')) return '这个在线音源被系统拦截了，请换一首';
  if (error?.name === 'NotSupportedError') return '这个音源格式暂时不受支持';
  return '音源加载失败，请检查链接或文件';
}

function stopForPlaybackFailure(error) {
  if (!audio.src || !state.current) return;
  ++playRequest;
  setPlayPending(false);
  stopBeatDetector();
  const title = (state.current.title || '当前歌曲').slice(0, 36);
  const reason = playbackFailureReason(error);
  const failureKey = `${state.current?.id || audio.src}:${reason}`;
  const now = performance.now();
  audio.pause();
  state.playing = false;
  renderPlayIcons();
  paintSeek();
  publish();
  if (lastPlaybackFailure.key === failureKey && now - lastPlaybackFailure.at < 1500) return;
  lastPlaybackFailure = { key: failureKey, at: now };
  toast(`《${title}》无法播放：${reason}`);
}

async function play() {
  if (!state.current) return;
  if (!state.current.stream) return toast('音源不可用，请移除失效条目或重新导入');
  const request = ++playRequest;
  setPlayPending(true);
  ensureGraph();
  try {
    if (ctx && ctx.state === 'suspended') await ctx.resume();
    if (request !== playRequest) return;
    await audio.play();
  } catch (err) {
    if (request !== playRequest || err?.name === 'AbortError') return;
    console.warn('[play] blocked', err);
    stopForPlaybackFailure(err);
  } finally {
    if (request === playRequest) setPlayPending(false);
  }
}

function pause() {
  ++playRequest;
  setPlayPending(false);
  audio.pause();
  stopBeatDetector();
  state.playing = false;
  renderPlayIcons();
  publish();
}

function toggle() {
  if (!state.current) {
    const tracks = state.queue.length ? state.queue : state.library.filter(playerUi.hasSource);
    if (tracks.length) {
      playTrack(tracks[0], tracks);
    } else {
      toast('先添加一些音乐吧');
      switchTab('library');
    }
    return;
  }
  if (playPending || !audio.paused) return pause();
  if (audio.error) loadTrackSource(state.current);
  play();
}

function next(auto = false) {
  if (!state.queue.length) return;
  if (auto && state.repeat === 2) {
    audio.currentTime = 0;
    play();
    return;
  }
  let idx = state.index;
  if (state.shuffle) {
    if (state.queue.length === 1) idx = 0;
    else { do { idx = Math.floor(Math.random() * state.queue.length); } while (idx === state.index); }
  } else {
    idx = state.index + 1;
  }
  if (idx >= state.queue.length) {
    if (auto && state.repeat === 0) {
      audio.pause();
      state.playing = false;
      renderPlayIcons();
      publish();
      return;
    }
    idx = 0;
  }
  playTrack(state.queue[idx]);
}

function prev() {
  if (!state.queue.length) return;
  if (audio.currentTime > 4) { audio.currentTime = 0; return; }
  let idx = state.index - 1;
  if (idx < 0) idx = state.queue.length - 1;
  playTrack(state.queue[idx]);
}

// --------------------------------------------------------------- progress & volume

const seekTrack = $('#seekTrack');
const seekFill = $('#seekFill');
const seekBuffer = $('#seekBuffer');
const seekKnob = $('#seekKnob');

function paintSeek() {
  const hasTrack = !!state.current;
  const d = hasTrack && Number.isFinite(audio.duration) ? audio.duration : 0;
  const currentTime = hasTrack ? audio.currentTime || 0 : 0;
  const pct = d ? playerUi.clamp((currentTime / d) * 100, 0, 100) : 0;
  seekTrack.setAttribute('aria-disabled', String(!d));
  seekFill.style.width = pct + '%';
  seekKnob.style.left = pct + '%';
  const b = audio.buffered;
  const buffered = hasTrack && b.length && d ? (b.end(b.length - 1) / d) * 100 : 0;
  seekBuffer.style.width = playerUi.clamp(buffered, 0, 100) + '%';
  $('#timeNow').textContent = fmt(currentTime);
  $('#timeTotal').textContent = fmt(d);
  seekTrack.setAttribute('aria-valuenow', String(Math.round(pct)));
  seekTrack.setAttribute('aria-valuetext', `${fmt(currentTime)} / ${fmt(d)}`);
  if (lyricsState.synced) renderLyrics(currentTime);
  document.title = state.current ? `${state.current.title} — Lumi Music` : 'Lumi Music';
}

audio.addEventListener('timeupdate', paintSeek);
audio.addEventListener('loadedmetadata', () => { paintSeek(); syncMediaSessionPosition(); });
audio.addEventListener('seeked', () => { syncMediaSessionPosition(); if (lyricsState.synced) renderLyrics(audio.currentTime || 0); });
audio.addEventListener('durationchange', paintSeek);
audio.addEventListener('emptied', () => { paintSeek(); syncMediaSessionPosition(); });
audio.addEventListener('ended', () => {
  if (!audio.ended || !state.current) return;
  stopBeatDetector();
  next(true);
});
audio.addEventListener('playing', () => {
  if (audio.paused) return;
  setPlayPending(false);
  state.playing = true;
  startBeatDetector();
  startVisualizer();
  renderPlayIcons();
  publish();
});
audio.addEventListener('pause', () => {
  if (!audio.paused) return;
  stopBeatDetector();
  if (!audio.ended) {
    state.playing = false;
    renderPlayIcons();
    publish();
  }
});
audio.addEventListener('error', () => { if (audio.error) stopForPlaybackFailure(audio.error); });

function seekBy(deltaSeconds) {
  if (!state.current || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  audio.currentTime = Math.max(0, Math.min(audio.duration, (audio.currentTime || 0) + deltaSeconds));
  paintSeek();
}
function seekTo(seconds) {
  if (!state.current || !Number.isFinite(seconds) || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  audio.currentTime = Math.max(0, Math.min(audio.duration, seconds));
  paintSeek();
}
function seekFromEvent(e) {
  const rect = seekTrack.getBoundingClientRect();
  if (rect.width > 0) seekTo(((e.clientX - rect.left) / rect.width) * audio.duration);
}

seekTrack.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  seekTrack.classList.add('dragging');
  seekTrack.setPointerCapture(e.pointerId);
  seekFromEvent(e);
});
seekTrack.addEventListener('lostpointercapture', () => seekTrack.classList.remove('dragging'));
seekTrack.addEventListener('pointermove', (e) => { if (seekTrack.classList.contains('dragging')) seekFromEvent(e); });
seekTrack.addEventListener('pointerup', (e) => {
  seekTrack.classList.remove('dragging');
  try { seekTrack.releasePointerCapture(e.pointerId); } catch {}
});
seekTrack.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const step = e.shiftKey ? 15 : 5;
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); seekBy(step); }
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); seekBy(-step); }
  else if (e.key === 'PageUp') { e.preventDefault(); seekBy(30); }
  else if (e.key === 'PageDown') { e.preventDefault(); seekBy(-30); }
  else if (e.key === 'Home') { e.preventDefault(); seekTo(0); }
  else if (e.key === 'End' && Number.isFinite(audio.duration)) { e.preventDefault(); seekTo(audio.duration); }
});

const volTrack = $('#volTrack');
const volFill = $('#volFill');
const volKnob = $('#volKnob');
const volBtn = $('#volBtn');
const volVal = $('#volVal');
const volPopover = $('#volPopover');
const volPopMute = $('#volPopMute');
const volumeControl = $('#volumeControl');

let lastPublishedVolume = '';
function paintVolume() {
  const percentage = state.muted ? 0 : Math.round(state.volume * 100);
  const icon = state.muted ? 'i-volume-off' : 'i-volume';
  volFill.style.width = percentage + '%';
  volKnob.style.left = percentage + '%';
  audio.volume = state.volume;
  audio.muted = state.muted;
  // 窄屏紧凑按钮：静音态图标切换 + 音量微显（数字由 .vol-btn-val 承载）。
  volBtn.innerHTML = `<svg class="vol-ico"><use href="#${icon}"/></svg><span class="vol-btn-val" aria-hidden="true">${percentage}</span>`;
  volBtn.title = isWideLayout() ? (state.muted ? '取消静音' : '静音') : `调节音量 · ${percentage}%`;
  volBtn.setAttribute('aria-label', volBtn.title);
  volBtn.setAttribute('aria-pressed', String(state.muted));
  if (volPopMute) {
    volPopMute.innerHTML = `<svg class="vol-ico"><use href="#${icon}"/></svg>`;
    volPopMute.title = state.muted ? '取消静音' : '静音';
    volPopMute.setAttribute('aria-label', state.muted ? '取消静音' : '静音');
    volPopMute.setAttribute('aria-pressed', String(state.muted));
  }
  volumeControl.classList.toggle('muted', state.muted);
  volVal.textContent = `${percentage}%`;
  volTrack.setAttribute('aria-valuenow', String(percentage));
  volTrack.setAttribute('aria-valuetext', state.muted ? '已静音' : `音量 ${percentage}%`);
  const volumeKey = `${state.muted}:${state.volume}`;
  if (playerStateReady && lastPublishedVolume !== volumeKey) {
    lastPublishedVolume = volumeKey;
    publish();
  }
}

function volFromEvent(e) {
  const rect = volTrack.getBoundingClientRect();
  if (!rect.width) return;
  state.muted = false;
  state.volume = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  if (state.volume > 0) state.lastVolume = state.volume;
  paintVolume();
  persistSoon();
}
function toggleMute() {
  if (state.muted) {
    state.muted = false;
    if (state.volume <= 0) state.volume = state.lastVolume;
  } else {
    if (state.volume > 0) state.lastVolume = state.volume;
    state.muted = true;
  }
  paintVolume();
  persistSoon();
}
function setVolumePopoverOpen(open) {
  if (!volumeControl) return;
  const nextOpen = !!open && !isWideLayout();
  volumeControl.classList.toggle('popover-open', nextOpen);
  volBtn.setAttribute('aria-expanded', String(nextOpen));
  volPopover.setAttribute('aria-hidden', String(!isWideLayout() && !nextOpen));
  if (!nextOpen && !isWideLayout() && volPopover.contains(document.activeElement)) volBtn.focus();
}

function isVolumePopoverOpen() {
  return !!volumeControl && volumeControl.classList.contains('popover-open');
}

function nudgeVolume(delta) {
  state.muted = false;
  state.volume = Math.max(0, Math.min(1, state.volume + delta));
  if (state.volume > 0) state.lastVolume = state.volume;
  paintVolume();
  persistSoon();
}

// 宽屏：图标就是静音键；窄屏：图标打开悬浮音量条，静音交给 popover 里的图标。
volBtn.addEventListener('click', () => {
  if (isWideLayout()) {
    toggleMute();
    return;
  }
  setVolumePopoverOpen(!isVolumePopoverOpen());
  if (isVolumePopoverOpen()) volTrack.focus({ preventScroll: true });
});
// 在音量按钮上滚轮直接调音，不滚动页面。
volBtn.addEventListener('wheel', (e) => {
  if (isWideLayout() || !e.deltaY) return;
  e.preventDefault();
  nudgeVolume(e.deltaY > 0 ? -0.05 : 0.05);
}, { passive: false });
if (volPopMute) {
  volPopMute.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMute();
  });
}
// 点击空白处 / 按 ESC 自动收起窄屏悬浮音量条。
document.addEventListener('pointerdown', (e) => {
  if (!isVolumePopoverOpen()) return;
  if (volumeControl.contains(e.target)) return;
  setVolumePopoverOpen(false);
}, true);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !isVolumePopoverOpen()) return;
  setVolumePopoverOpen(false);
  e.stopPropagation();
});
audio.addEventListener('volumechange', () => {
  state.muted = audio.muted;
  state.volume = audio.volume;
  if (!audio.muted && audio.volume > 0) state.lastVolume = audio.volume;
  paintVolume();
});
volTrack.addEventListener('keydown', (e) => {
  const steps = { ArrowLeft: -0.05, ArrowDown: -0.05, ArrowRight: 0.05, ArrowUp: 0.05 };
  if (e.key in steps) {
    e.preventDefault();
    state.muted = false;
    state.volume = Math.max(0, Math.min(1, state.volume + steps[e.key]));
    if (state.volume > 0) state.lastVolume = state.volume;
    paintVolume();
    persistSoon();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    state.muted = false;
    state.volume = e.key === 'Home' ? 0 : 1;
    if (state.volume > 0) state.lastVolume = state.volume;
    paintVolume();
    persistSoon();
  }
});
volTrack.addEventListener('lostpointercapture', () => volTrack.classList.remove('dragging'));
volTrack.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  volTrack.classList.add('dragging');
  volTrack.setPointerCapture(e.pointerId);
  volFromEvent(e);
});
volTrack.addEventListener('pointermove', (e) => { if (volTrack.classList.contains('dragging')) volFromEvent(e); });
volTrack.addEventListener('pointerup', (e) => {
  volTrack.classList.remove('dragging');
  try { volTrack.releasePointerCapture(e.pointerId); } catch {}
});
// --------------------------------------------------------------- layout, tabs, overlays & compact coordinator

const WIDE_BREAKPOINT = 760;
const NAV_WIDTH_RANGE = { min: 196, max: 300, def: 224 };
const SETTINGS_WIDTH_RANGE = { min: 260, max: 360, def: 288 };

function isWideLayout() { return window.innerWidth >= WIDE_BREAKPOINT; }

function syncScrim() {
  const navOpen = !isWideLayout() && $('#navMenu').classList.contains('open');
  $('#menuScrim').classList.toggle('show', navOpen || state.queueOpen);
}

function syncLayoutTier() {
  const wide = isWideLayout();
  const nav = $('#navMenu');
  const compactBtn = $('#btnCompact');
  if (compactBtn) {
    compactBtn.classList.toggle('active', !wide);
    compactBtn.title = wide ? '切换到紧凑迷你窗' : '切换回宽屏窗口';
  }
  const compactVal = $('#settingsCompactVal');
  if (compactVal) compactVal.textContent = wide ? '切到迷你窗' : '切到宽屏';
  if (wide) {
    nav.classList.remove('open');
    nav.setAttribute('aria-hidden', 'false');
    nav.setAttribute('role', 'navigation');
    nav.removeAttribute('aria-modal');
    $('#menuBtn').setAttribute('aria-expanded', 'false');
  } else {
    nav.setAttribute('role', 'dialog');
    nav.setAttribute('aria-modal', 'true');
    nav.setAttribute('aria-hidden', String(!nav.classList.contains('open')));
  }
  // 布局切回宽屏时收起窄屏音量弹层，避免残留的浮层状态。
  nav.inert = !wide && !nav.classList.contains('open');
  if (wide || !isVolumePopoverOpen()) setVolumePopoverOpen(false);
  if (wide && activePanel === nav) finishPanel();
  paintVolume();
  syncScrim();
}

let resizeRaf = 0;
window.addEventListener('resize', () => {
  if (resizeRaf) return;
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    syncLayoutTier();
    if (!state.isMorphing && state.tab === 'library') scheduleLibraryPaint(true);
    if (!state.isMorphing && state.queueOpen) paintVirtualQueue(true);
    // 宽窄切换会改变歌词取景框高度：只重新量几何，不重建 DOM。
    if (lyricsState.synced) {
      lyricsState.syncedActiveIdx = -1;
      renderLyrics(audio.currentTime || 0, false);
    }
  });
});

let activePanel = null;
let panelOpener = null;

function focusPanel(panel, target, fallback) {
  if (activePanel !== panel) {
    panelOpener = document.activeElement === document.body ? fallback : document.activeElement;
    activePanel = panel;
  }
  target.focus({ preventScroll: true });
}

function finishPanel(fallback) {
  const opener = panelOpener;
  activePanel = null;
  panelOpener = null;
  const canRestore = opener?.getClientRects().length && !opener.closest('[aria-hidden="true"], [inert]');
  (canRestore ? opener : fallback)?.focus({ preventScroll: true });
}

function containPanelFocus(event) {
  const controls = $$('button:enabled, input:enabled, a[href], [tabindex="0"]', activePanel)
    .filter((el) => el.tabIndex >= 0 && el.checkVisibility({ visibilityProperty: true }));
  const first = controls[0];
  const last = controls.at(-1);
  if (!first) return;
  const focused = document.activeElement;
  if (!activePanel.contains(focused) || focused === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

function closeOverlays(except = null) {
  if (phase7.barOpen) closeCompanionBar();
  if (except !== 'queue' && state.queueOpen) {
    state.queueOpen = false;
    $('#queuePanel').classList.remove('open');
    $('#queuePanel').setAttribute('aria-hidden', 'true');
    $('#btnQueue').classList.remove('active');
    $('#btnQueue').setAttribute('aria-expanded', 'false');
  }
  if (except !== 'nav') {
    const nav = $('#navMenu');
    nav.classList.remove('open');
    $('#menuBtn').setAttribute('aria-expanded', 'false');
    if (!isWideLayout()) {
      nav.setAttribute('aria-hidden', 'true');
      nav.inert = true;
    }
  }
  if (except !== 'immersive' && state.immersiveOpen) {
    state.immersiveOpen = false;
    document.body.classList.remove('immersive-open');
    $('#immersiveOverlay').classList.remove('open');
    $('#immersiveOverlay').setAttribute('aria-hidden', 'true');
    syncImmersiveButton();
  }
  if (except !== 'cmd' && state.cmdOpen) {
    closeCmdPalette();
  }
  if (activePanel?.getAttribute('aria-hidden') === 'true') finishPanel();
  // 任何浮层动作（开抽屉 / 切页 / 开队列）都顺手收起窄屏音量弹层。
  setVolumePopoverOpen(false);
  syncScrim();
}

function setNavDrawerOpen(open) {
  if (isWideLayout()) return;
  const nextOpen = !!open;
  if (nextOpen) closeOverlays('nav');
  const nav = $('#navMenu');
  nav.classList.toggle('open', nextOpen);
  nav.setAttribute('aria-hidden', String(!nextOpen));
  $('#menuBtn').setAttribute('aria-expanded', String(nextOpen));
  nav.inert = !nextOpen;
  if (nextOpen) focusPanel(nav, $('[data-close-menu]'), $('#menuBtn'));
  else if (activePanel === nav) finishPanel();
  syncScrim();
}

function setQueueOpen(open) {
  const nextOpen = !!open;
  if (nextOpen) closeOverlays('queue');
  state.queueOpen = nextOpen;
  const panel = $('#queuePanel');
  panel.classList.toggle('open', nextOpen);
  panel.setAttribute('aria-hidden', String(!nextOpen));
  $('#btnQueue').classList.toggle('active', nextOpen);
  $('#btnQueue').setAttribute('aria-expanded', String(nextOpen));
  syncScrim();
  if (nextOpen) {
    locateCurrentTrack();
    focusPanel(panel, $('#btnQueueClose'), $('#btnQueue'));
  } else if (activePanel === panel) finishPanel();
}

function locateCurrentTrack() {
  // 首次打开时先建立真实滚动高度，否则 scrollTop 会被浏览器截为 0。
  paintVirtualQueue(true);
  queueListEl.scrollTop = Math.max(0, state.index * QUEUE_STRIDE - 120);
  paintVirtualQueue();
}

$('#queueLocate').onclick = locateCurrentTrack;

function syncImmersiveButton() {
  const btn = $('#btnImmersive');
  if (!btn) return;
  const open = !!state.immersiveOpen;
  btn.classList.toggle('active', open);
  btn.setAttribute('aria-expanded', String(open));
  btn.title = open ? '退出沉浸舞台' : '沉浸舞台';
  btn.setAttribute('aria-label', btn.title);
}

function setImmersiveOpen(open) {
  const nextOpen = !!open;
  if (nextOpen) closeOverlays('immersive');
  state.immersiveOpen = nextOpen;
  document.body.classList.toggle('immersive-open', nextOpen);
  $('#immersiveOverlay').classList.toggle('open', nextOpen);
  $('#immersiveOverlay').setAttribute('aria-hidden', String(!nextOpen));
  syncImmersiveButton();
  if (!nextOpen && activePanel === $('#immersiveOverlay')) finishPanel();
  if (nextOpen) {
    focusPanel($('#immersiveOverlay'), $('#btnImmersiveClose'), $('#btnImmersive'));
    drawSpectrumFrame(!state.playing || audio.paused);
    if (state.playing && !audio.paused) startVisualizer();
    // 沉浸层刚变可见，重新量一次几何让同步歌词立即滚到正确位置。
    if (lyricsState.synced) renderLyrics(audio.currentTime || 0, true);
  }
}

function syncPinUI() {
  const btn = $('#btnPin');
  if (btn) {
    btn.classList.toggle('active', state.pinned);
    btn.setAttribute('aria-pressed', String(state.pinned));
    btn.title = state.pinned ? '取消窗口置顶' : '窗口置顶';
    btn.setAttribute('aria-label', btn.title);
  }
  const val = $('#settingsPinVal');
  if (val) val.textContent = state.pinned ? '已开启' : '已关闭';
}

// --------------------------------------------------------------- 桌面常驻与系统（Phase 4）

const SHORTCUT_PREVIEW = [
  { id: 'play-pause', action: 'toggle', label: '播放 / 暂停', accelerator: 'CommandOrControl+Alt+Space' },
  { id: 'prev-track', action: 'prev', label: '上一首', accelerator: 'CommandOrControl+Alt+Left' },
  { id: 'next-track', action: 'next', label: '下一首', accelerator: 'CommandOrControl+Alt+Right' },
  { id: 'toggle-pet', action: 'toggle-pet', label: '显示 / 隐藏桌面宠物', accelerator: 'CommandOrControl+Alt+H' },
];

function acceleratorLabel(accelerator) {
  if (!accelerator) return '';
  const mac = /Mac/i.test(navigator.userAgent || '');
  return String(accelerator).replace(/CommandOrControl/gi, mac ? 'Cmd' : 'Ctrl');
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortcutBadge(item) {
  if (item.registered) return { label: '生效', className: 'is-on' };
  if (item.conflict) return { label: '冲突', className: 'is-conflict' };
  if (item.skipped === 'disabled') return { label: '总开关关闭', className: 'is-off' };
  if (item.skipped === 'snapshot') return { label: '快照未占用', className: 'is-off' };
  if (item.skipped === 'unsupported') return { label: '平台不支持', className: 'is-off' };
  return { label: '待检测', className: 'is-off' };
}

function renderShortcutStatuses() {
  const host = $('#shortcutStatusList');
  if (!host) return;
  const statuses = state.shortcutStatuses.length
    ? state.shortcutStatuses
    : SHORTCUT_PREVIEW.map((item) => ({ ...item, registered: false, conflict: false, skipped: '' }));
  host.innerHTML = statuses.map((item) => {
    const badge = shortcutBadge(item);
    const reason = item.reason ? ` title="${escapeHtml(item.reason)}"` : '';
    return `<div class="shortcut-status-row${item.conflict ? ' is-conflict' : ''}">
      <span class="shortcut-status-name">${escapeHtml(item.label || item.action)}</span>
      <kbd class="shortcut-status-keys">${escapeHtml(acceleratorLabel(item.accelerator))}</kbd>
      <span class="shortcut-badge ${badge.className}"${reason}>${badge.label}</span>
    </div>`;
  }).join('');
}

function renderSystemEnvChip() {
  const chip = $('#systemEnvChip');
  const status = state.systemStatus;
  if (chip) chip.textContent = status && status.isPackaged ? '安装版' : '开发模式';
  const auto = (status && status.autoLaunch) || {};
  const note = $('#autoLaunchHint');
  if (note) {
    if (status && status.isPackaged) {
      note.textContent = auto.enabled ? '安装版：已写入系统开机启动项。' : '安装版：未加入系统开机启动项。';
    } else {
      note.textContent = auto.note || '开发模式：开关仅保存到 state.json，打包安装版将写入系统开机启动项。';
    }
  }
  const hint = $('#notificationSupportHint');
  if (hint) {
    hint.textContent = status && status.notificationsSupported === false
      ? '当前系统不支持 Electron 通知，按钮只做一次门控判定'
      : '发送一条系统通知，确认权限与免打扰门控是否生效';
  }
}

// 只有这三个子项受「系统通知」总开关联动；其它系统开关保持独立。
const NOTIFICATION_SUB_TOGGLES = new Set(['notifyTrack', 'notifyFocus', 'notifyLateNight']);

function syncSystemSettingsUI() {
  const s = state.systemSettings || {};
  $$('[data-system-toggle]').forEach((btn) => {
    const key = btn.dataset.systemToggle;
    const on = !!s[key];
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
    // 通知总开关只联动三个通知子项；巡航 / 音效 / 快捷键等互不影响。
    if (NOTIFICATION_SUB_TOGGLES.has(key)) btn.classList.toggle('is-disabled', s.notificationsEnabled === false);
    else btn.classList.remove('is-disabled');
  });
  renderShortcutStatuses();
  renderSystemEnvChip();
}

function applySystemStatus(status) {
  if (!status || typeof status !== 'object') return;
  state.systemStatus = status;
  if (status.settings) state.systemSettings = { ...state.systemSettings, ...status.settings };
  if (Array.isArray(status.shortcuts)) state.shortcutStatuses = status.shortcuts;
  // Phase 7：歌词窗 / 在场守卫 / 可选模型对话的真实状态都在同一份 status 里。
  if (status.lyrics) applyLyricsState(status.lyrics);
  if (status.presence) renderPresenceStatus(status.presence);
  if (status.companion) renderCompanionStatus(status.companion);
  syncSystemSettingsUI();
}

async function refreshSystemStatus() {
  if (!window.lumi || !window.lumi.getSystemStatus) return;
  try {
    applySystemStatus(await window.lumi.getSystemStatus());
  } catch {
    /* 保持占位 UI，不阻断播放器启动 */
  }
}

async function toggleSystemSetting(key) {
  if (!(key in state.systemSettings)) return;
  state.systemSettings = { ...state.systemSettings, [key]: !state.systemSettings[key] };
  syncSystemSettingsUI();
  try {
    // 配置统一走 state:save 持久化；主进程收到 settings patch 后即时重算快捷键 / 托盘 / 自启。
    await window.lumi.saveState({ settings: { [key]: state.systemSettings[key] } });
    await refreshSystemStatus();
  } catch {
    toast('设置保存失败，请重试');
    await refreshSystemStatus();
    return;
  }
  const messages = {
    globalShortcutsEnabled: state.systemSettings.globalShortcutsEnabled ? '已开启全局快捷键' : '已关闭全局快捷键',
    autoLaunch: state.systemSettings.autoLaunch ? '已开启开机自动启动' : '已关闭开机自动启动',
    dnd: state.systemSettings.dnd ? '已开启免打扰模式' : '已关闭免打扰模式',
    notificationsEnabled: state.systemSettings.notificationsEnabled ? '已开启系统通知' : '已关闭系统通知',
    notifyTrack: state.systemSettings.notifyTrack ? '已开启切歌通知' : '已关闭切歌通知',
    notifyFocus: state.systemSettings.notifyFocus ? '已开启专注提醒' : '已关闭专注提醒',
    notifyLateNight: state.systemSettings.notifyLateNight ? '已开启深夜提醒' : '已关闭深夜提醒',
    desktopLyrics: state.systemSettings.desktopLyrics ? '桌面歌词已打开' : '桌面歌词已关闭',
    lyricsClickThrough: state.systemSettings.lyricsClickThrough ? '歌词窗已锁定（点击穿透）' : '歌词窗已解锁（可拖动）',
    fullscreenSuppress: state.systemSettings.fullscreenSuppress ? '已开启全屏自动隐藏' : '已关闭全屏自动隐藏',
    voiceEnabled: state.systemSettings.voiceEnabled ? '已开启语音朗读' : '已关闭语音朗读',
    companionAiEnabled: state.systemSettings.companionAiEnabled ? '已开启模型陪聊' : '已回到本地大脑',
    patrolEnabled: state.systemSettings.patrolEnabled ? '已开启桌面漫步' : '已关闭桌面漫步',
    sfxEnabled: state.systemSettings.sfxEnabled ? '已开启轻拟声音效' : '已关闭轻拟声音效',
    lyricsAutoFetch: state.systemSettings.lyricsAutoFetch ? '已开启自动联网歌词' : '已关闭自动联网歌词',
    lyricsAiGenerate: state.systemSettings.lyricsAiGenerate ? '已允许大模型生成歌词' : '已关闭大模型生成歌词',
  };
  toast(messages[key] || '设置已更新');
}

async function sendTestNotification() {
  if (!window.lumi || !window.lumi.notify) return;
  let result = null;
  try {
    result = await window.lumi.notify({
      kind: 'system',
      title: 'Lumi Music 通知测试',
      body: '如果你看到这条消息，说明系统通知通道已就绪。',
    });
  } catch {
    result = null;
  }
  const reasonText = {
    unsupported: '当前系统不支持系统通知',
    dnd: '免打扰模式已开启，通知被静默',
    disabled: '系统通知总开关已关闭',
    cooldown: '通知太频繁，请几秒后再试',
    error: '通知发送失败，已安全降级',
  };
  if (result && result.shown) toast('测试通知已发送');
  else toast((result && reasonText[result.reason]) || '通知发送失败，已安全降级');
}

$$('[data-system-toggle]').forEach((btn) => {
  btn.addEventListener('click', () => toggleSystemSetting(btn.dataset.systemToggle));
});
$('#btnTestNotification')?.addEventListener('click', sendTestNotification);
if (window.lumi.onSystemStatus) window.lumi.onSystemStatus((status) => applySystemStatus(status));
syncSystemSettingsUI();

// --------------------------------------------------------------- Phase 7 · 桌面歌词 / 在场 / 对话

const phase7 = {
  lyrics: { open: false, enabled: false, locked: true, fontScale: 1, supported: true },
  presence: null,
  companion: null,
  barOpen: false,
  cardOpen: false,
  sending: false,
  request: null,
  lastRequestId: 0,
  composing: false,
  clearing: false,
  streamRaw: '',
  streamReasoning: '',
  streamFrame: 0,
  lastResult: null,
  lastQuestion: '',
  testRunning: false,
  // 问答卡顶部的降级诊断（未开启 / 401 / 402 / 429 / 超时 / 网络）。
  cardNotice: null,
};

function applyLyricsState(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  phase7.lyrics = {
    open: !!snapshot.open,
    enabled: !!snapshot.enabled,
    locked: snapshot.locked !== false,
    fontScale: Number.isFinite(snapshot.fontScale) ? snapshot.fontScale : 1,
    supported: snapshot.supported !== false,
  };
  // 「桌面歌词 / 锁定」胶囊已从正在播放页移除，功能入口统一在设置页与托盘；
  // 这里只刷新设置页的可见状态，缺元素时静默跳过。
  const chip = $('#lyricsEnvChip');
  if (chip) {
    chip.textContent = !phase7.lyrics.supported ? '不可用' : phase7.lyrics.open ? '已开启' : '已关闭';
  }
}

function renderPresenceStatus(snapshot) {
  if (snapshot && typeof snapshot === 'object') phase7.presence = snapshot;
  const hint = $('#presenceStatusHint');
  if (!hint) return;
  const state = phase7.presence || {};
  const reasons = Array.isArray(state.reasons) ? state.reasons : [];
  const labels = { locked: '锁屏', suspended: '系统休眠', fullscreen: '全屏应用', manual: '手动隐藏' };
  const detector = state.fullscreenDetector === 'running'
    ? '检测器运行中'
    : state.fullscreenDetector === 'unsupported'
      ? '检测器不可用（已降级为手动）'
      : '检测器待命';
  if (!reasons.length) {
    hint.textContent = state.petVisible === false
      ? `桌宠当前不可见 · ${detector}`
      : `桌宠可见，没有抑制原因 · ${detector}`;
    return;
  }
  hint.textContent = `正在抑制：${reasons.map((r) => labels[r] || r).join(' / ')} · ${detector}`;
}

const COMPANION_FALLBACK_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', altModels: ['deepseek-chat', 'deepseek-reasoner'], requiresApiKey: true },
  { id: 'qwen', label: '通义千问', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', altModels: ['qwen-plus', 'qwen-turbo', 'qwen-max'], requiresApiKey: true },
  { id: 'kimi', label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', altModels: ['moonshot-v1-8k', 'moonshot-v1-32k'], requiresApiKey: true },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', altModels: ['gpt-4o-mini', 'gpt-4o'], requiresApiKey: true },
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b', altModels: ['qwen2.5:7b', 'llama3.1:8b'], requiresApiKey: false },
  { id: 'custom', label: '自定义', baseUrl: '', model: '', altModels: [], requiresApiKey: true },
];

function companionPresetCatalog() {
  const list = phase7.companion && Array.isArray(phase7.companion.presets) && phase7.companion.presets.length
    ? phase7.companion.presets
    : COMPANION_FALLBACK_PRESETS;
  return list;
}

function activeCompanionPreset() {
  const state = phase7.companion || {};
  const list = companionPresetCatalog();
  return list.find((item) => item.id === state.preset)
    || list.find((item) => state.baseUrl && item.baseUrl && state.baseUrl.replace(/\/+$/, '') === item.baseUrl.replace(/\/+$/, ''))
    || list[0];
}

function companionModelLabel() {
  const preset = activeCompanionPreset();
  const configured = phase7.companion && phase7.companion.model;
  if (preset && preset.id !== 'custom') return preset.label;
  if (configured) return configured;
  return preset ? preset.label : 'DeepSeek';
}

function renderCompanionPresetUI(state) {
  const current = activeCompanionPreset();
  $$('[data-companion-preset]').forEach((btn) => {
    const on = !!current && btn.dataset.companionPreset === current.id;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-pressed', String(on));
  });
  const modelChips = $('#companionModelChips');
  const preset = current || companionPresetCatalog()[0];
  const altModels = preset && Array.isArray(preset.altModels) ? preset.altModels : [];
  if (modelChips) {
    modelChips.hidden = !altModels.length;
    const label = modelChips.querySelector('.companion-model-chips-label');
    if (label) label.textContent = preset ? preset.label + ' 快捷切换' : '模型快捷切换';
    $$('[data-companion-model]').forEach((chip) => {
      const on = !!state && state.model === chip.dataset.companionModel;
      chip.classList.toggle('is-active', on);
    });
  }
  const engine = $('#companionWebEngine');
  if (engine && state && state.webSearchEnabled !== undefined) {
    const value = state.webSearchEngine || 'free';
    if (Array.from(engine.options).some((option) => option.value === value)) engine.value = value;
  }
  const webKeyInput = $('#companionWebKey');
  if (webKeyInput && state) {
    webKeyInput.placeholder = state.hasWebSearchKey ? '已保存搜索 Key；留空表示不修改' : '免 Key 公开搜索可留空';
  }
  updateCompanionWebPill();
}

function renderCompanionStatus(config) {
  if (config && typeof config === 'object') phase7.companion = config;
  const chip = $('#companionRouteChip');
  const hint = $('#companionConfigHint');
  const voiceHint = $('#companionVoiceHint');
  const state = phase7.companion || {};
  const enabled = !!state.enabled;
  const configured = !!state.configured;
  if (chip) chip.textContent = enabled && configured ? '模型陪聊' : '本地大脑';
  if (hint) {
    if (!enabled) hint.textContent = '模型对话已关闭，当前使用本地回复';
    else if (!configured) hint.textContent = '已开启但还没配好 baseUrl / apiKey：自动退回本地大脑';
    else if (state.lastRoute && state.lastRoute !== 'ok' && state.lastRoute !== 'local') {
      hint.textContent = `上次路由失败（${state.lastRoute}），已无缝降级到本地大脑`;
    } else hint.textContent = `${state.model || state.defaultModel || '模型'} · ${state.hasApiKey ? '密钥已加密保存' : '缺少密钥'}`;
  }
  if (voiceHint) {
    voiceHint.textContent = state.voiceEnabled
      ? '语音已开启：仅在桌宠说话时朗读短句，免打扰 / 专注 / 深夜自动静默。'
      : '语音朗读已关闭。可在桌宠设置中开启。';
  }
  const baseInput = $('#companionBaseUrl');
  const modelInput = $('#companionModel');
  if (baseInput && !baseInput.dataset.dirty) baseInput.value = state.baseUrl || '';
  if (modelInput && !modelInput.dataset.dirty) modelInput.value = state.model || '';
  const encryption = state.encryptionAvailable === false ? '（系统加密不可用，密钥不会被写入磁盘）' : '';
  const keyInput = $('#companionApiKey');
  if (keyInput) {
    keyInput.placeholder = state.hasApiKey
      ? `已保存密钥${encryption}；留空表示不修改`
      : `未保存密钥${encryption}；填写后点保存即加密落盘`;
  }
  renderCompanionPresetUI(state);
}

async function refreshLyricsState() {
  if (!window.lumi || typeof window.lumi.lyricsGetState !== 'function') return;
  try {
    applyLyricsState(await window.lumi.lyricsGetState());
  } catch {
    /* 桥接不可用时保持占位 */
  }
}

async function refreshCompanionConfig() {
  if (!window.lumi || typeof window.lumi.companionGetConfig !== 'function') return;
  const previous = phase7.companion;
  try {
    const config = await window.lumi.companionGetConfig();
    if (previous === phase7.companion) renderCompanionStatus(config);
  } catch {
    /* ignore */
  }
}

$('#btnForceRestorePet')?.addEventListener('click', async () => {
  try {
    await window.lumi.presenceForceRestore?.();
    toast('已把桌宠叫回来');
  } catch {
    toast('恢复失败，可用托盘菜单再试一次');
  }
});

if (typeof window.lumi.onLyricsState === 'function') {
  window.lumi.onLyricsState((snapshot) => applyLyricsState(snapshot));
}

// --------------------------------------------------------------- Phase 8 · 可展开流式问答卡

async function openCompanionLink(href) {
  try {
    await window.lumi.openExternal(href);
  } catch {
    toast('打开链接失败，请重试');
  }
}

function companionSafeUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.href;
  } catch {
    return '';
  }
}

function companionDomain(raw) {
  const safe = companionSafeUrl(raw);
  if (!safe) return '';
  try {
    return new URL(safe).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

/** 流式渲染时实时剥离 [[ACTION:...]] 标记，未闭合的半个标记也不露出原始括号。 */
function stripCompanionMarkers(raw) {
  let text = String(raw || '');
  text = text.replace(/\[\[ACTION:[\s\S]*?\]\]/g, '');
  const partial = text.lastIndexOf('[[ACTION:');
  if (partial >= 0 && !text.slice(partial).includes(']]')) text = text.slice(0, partial);
  const suffix = text.lastIndexOf('[[');
  if (suffix >= 0 && '[[ACTION:'.startsWith(text.slice(suffix))) text = text.slice(0, suffix);
  return text.replace(/\n{3,}/g, '\n\n');
}

/**
 * 纯 DOM 安全 Markdown 渲染：段落 / 加粗 / 行内代码 / 代码块 / 列表 / 安全外链。
 * 全程 textContent，绝不拼 innerHTML，也不会把 http(s) 之外的链接变成可点击元素。
 */
function appendCompanionInline(parent, raw) {
  const source = String(raw || '');
  const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s<>()]+)/g;
  let last = 0;
  let match;
  while ((match = tokenRe.exec(source))) {
    if (match.index > last) parent.appendChild(document.createTextNode(source.slice(last, match.index)));
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      const href = linkMatch ? companionSafeUrl(linkMatch[2]) : '';
      if (linkMatch && href) {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = linkMatch[1];
        link.dataset.external = href;
        parent.appendChild(link);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    } else {
      const href = companionSafeUrl(token);
      if (href) {
        const link = document.createElement('a');
        link.href = href;
        link.textContent = token;
        link.dataset.external = href;
        parent.appendChild(link);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
    }
    last = tokenRe.lastIndex;
  }
  if (last < source.length) parent.appendChild(document.createTextNode(source.slice(last)));
}

function buildCompanionMarkdown(raw) {
  const fragment = document.createDocumentFragment();
  const lines = String(raw || '').split(/\r?\n/);
  let paragraph = [];
  let index = 0;
  const flushParagraph = () => {
    if (!paragraph.length) return;
    const node = document.createElement('p');
    appendCompanionInline(node, paragraph.join(' '));
    fragment.appendChild(node);
    paragraph = [];
  };
  while (index < lines.length) {
    const line = lines[index];
    const fence = /^\s*```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      flushParagraph();
      const codeLines = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        codeLines.push(lines[index]);
        index += 1;
      }
      index += 1;
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = codeLines.join('\n');
      pre.appendChild(code);
      fragment.appendChild(pre);
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      index += 1;
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      const node = document.createElement('h4');
      appendCompanionInline(node, heading[1]);
      fragment.appendChild(node);
      index += 1;
      continue;
    }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      flushParagraph();
      const list = document.createElement('ul');
      while (index < lines.length) {
        const item = /^\s*[-*+]\s+(.*)$/.exec(lines[index]);
        if (!item) break;
        const li = document.createElement('li');
        appendCompanionInline(li, item[1]);
        list.appendChild(li);
        index += 1;
      }
      fragment.appendChild(list);
      continue;
    }
    const ordered = /^\s*\d+[.、)]\s+(.*)$/.exec(line);
    if (ordered) {
      flushParagraph();
      const list = document.createElement('ol');
      while (index < lines.length) {
        const item = /^\s*\d+[.、)]\s+(.*)$/.exec(lines[index]);
        if (!item) break;
        const li = document.createElement('li');
        appendCompanionInline(li, item[1]);
        list.appendChild(li);
        index += 1;
      }
      fragment.appendChild(list);
      continue;
    }
    paragraph.push(line.trim());
    index += 1;
  }
  flushParagraph();
  return fragment;
}

function atCompanionEnd(body) {
  return body.scrollHeight - body.scrollTop - body.clientHeight <= 12;
}

function updateCompanionLatest() {
  const body = $('#companionCardBody');
  if (phase7.cardOpen) $('#companionLatest').hidden = atCompanionEnd(body);
}

function renderCompanionBody(raw, follow = false) {
  const body = $('#companionCardBody');
  const top = body.scrollTop;
  const clean = stripCompanionMarkers(raw);
  if (clean.trim()) {
    body.replaceChildren(buildCompanionMarkdown(clean));
  } else {
    const empty = document.createElement('p');
    empty.className = 'companion-empty';
    empty.textContent = phase7.sending ? '正在组织答案…' : '还没有回答';
    body.replaceChildren(empty);
  }
  body.scrollTop = follow ? body.scrollHeight : top;
  updateCompanionLatest();
}

function renderCompanionSources(sources) {
  const wrap = $('#companionSources');
  if (!wrap) return 0;
  const list = Array.isArray(sources) ? sources.filter((item) => item && companionSafeUrl(item.url)) : [];
  wrap.textContent = '';
  if (!list.length) {
    wrap.hidden = true;
    return 0;
  }
  const title = document.createElement('span');
  title.className = 'companion-sources-title';
  title.textContent = `参考来源 · ${list.length} 条（在浏览器打开）`;
  const chips = document.createElement('div');
  chips.className = 'companion-source-chips';
  for (const item of list) {
    const href = companionSafeUrl(item.url);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'companion-source-chip';
    button.title = String(item.title || '').slice(0, 120) + '\n' + href;
    const name = document.createElement('b');
    name.textContent = String(item.title || companionDomain(href) || '网页').slice(0, 60);
    const domain = document.createElement('small');
    domain.textContent = companionDomain(href);
    button.appendChild(name);
    button.appendChild(domain);
    button.addEventListener('click', () => openCompanionLink(href));
    chips.appendChild(button);
  }
  wrap.appendChild(title);
  wrap.appendChild(chips);
  wrap.hidden = false;
  wrap.scrollTop = 0;
  return list.length;
}

function setCompanionCardState(options) {
  const config = options && typeof options === 'object' ? options : {};
  const badge = $('#companionCardBadge');
  const phase = $('#companionCardPhase');
  if (badge && typeof config.badge === 'string') badge.textContent = badge.title = config.badge;
  if (phase) {
    phase.textContent = typeof config.phase === 'string' ? config.phase : '';
    phase.classList.toggle('is-live', !!config.phaseLive);
  }
}

function openCompanionCard() {
  const card = $('#companionCard');
  if (!card) return;
  card.hidden = false;
  phase7.cardOpen = true;
  $('#companionExpand').hidden = true;
  updateCompanionLatest();
}

function collapseCompanionCard() {
  const card = $('#companionCard');
  if (!card) return;
  card.hidden = true;
  phase7.cardOpen = false;
  $('#companionExpand').hidden = !phase7.lastQuestion;
  if (phase7.barOpen) $('#companionInput').focus();
}

function setCompanionSending(sending) {
  phase7.sending = !!sending;
  $('#companionNewChat').disabled = sending || phase7.clearing;
  $('#companionCardBody').setAttribute('aria-busy', String(sending));
  const button = $('#companionSend');
  if (button) {
    button.disabled = phase7.clearing;
    button.textContent = sending ? '停止' : '发送';
    button.classList.toggle('is-stop', !!sending);
    button.title = sending ? '停止生成（Esc 收起）' : '发送（Enter）';
    button.setAttribute('aria-label', sending ? '停止生成' : '发送');
  }
}

function updateCompanionWebPill() {
  const button = $('#companionWebToggle');
  if (!button) return;
  const on = !!phase7.companion?.webSearchEnabled;
  button.classList.toggle('is-on', on);
  button.setAttribute('aria-pressed', String(on));
  const ready = phase7.companion?.enabled && phase7.companion.configured;
  button.title = on ? '关闭联网搜索' : '开启联网搜索';
  button.setAttribute('aria-label', button.title);
  const input = $('#companionInput');
  input.placeholder = ready || !phase7.companion ? '跟 Lumi 说一句…' : '本地模式 · 跟 Lumi 说一句…';
}

// 主进程按递增 requestId 推送阶段和增量。已结束的流不能写入下一次问答。
function acceptsCompanionEvent(payload) {
  const request = phase7.request;
  if (!request || !payload || typeof payload !== 'object') return false;
  const id = payload.requestId;
  if (!Number.isSafeInteger(id) || id <= phase7.lastRequestId) return false;
  if (!request.id) request.id = id;
  return id === request.id;
}

function scheduleCompanionRender() {
  if (phase7.streamFrame || !phase7.cardOpen) return;
  phase7.streamFrame = window.requestAnimationFrame(() => {
    phase7.streamFrame = 0;
    if (!phase7.cardOpen) return;
    const body = $('#companionCardBody');
    renderCompanionBody(phase7.streamRaw, atCompanionEnd(body));
  });
}

function openCompanionBar(prefill) {
  const bar = $('#companionBar');
  const input = $('#companionInput');
  if (!phase7.barOpen) {
    closeOverlays();
    bar.hidden = false;
    bar.classList.add('is-entering');
    window.requestAnimationFrame(() => bar.classList.remove('is-entering'));
    phase7.barOpen = true;
  }
  if (phase7.lastQuestion) {
    openCompanionCard();
    if (phase7.sending) scheduleCompanionRender();
  }
  if (typeof prefill === 'string') input.value = prefill;
  focusPanel(bar, input, isWideLayout() ? $('#btnCompanionOpen') : $('#menuBtn'));
  updateCompanionWebPill();
  refreshCompanionConfig().then(updateCompanionWebPill);
}

function closeCompanionBar() {
  if (!phase7.barOpen) return;
  phase7.barOpen = false;
  phase7.composing = false;
  if (phase7.sending) abortCompanionGeneration();
  const bar = $('#companionBar');
  bar.hidden = true;
  collapseCompanionCard();
  if (activePanel === bar) finishPanel(isWideLayout() ? $('#btnCompanionOpen') : $('#menuBtn'));
}

function finishCompanionRequest(request, result) {
  if (request !== phase7.request) return;
  if (request.id && result?.requestId && request.id !== result.requestId) result = null;
  const body = $('#companionCardBody');
  const follow = phase7.cardOpen && !!phase7.streamRaw && atCompanionEnd(body);
  window.cancelAnimationFrame(phase7.streamFrame);
  phase7.streamFrame = 0;
  phase7.lastRequestId = Math.max(phase7.lastRequestId, request.id, result?.requestId || 0);
  phase7.request = null;
  setCompanionSending(false);
  if (result?.aborted) {
    setCompanionCardState({ badge: '已停止生成' });
    renderCompanionBody(phase7.streamRaw || '已停止，随时可以重新提问。', follow);
    renderCompanionNotice(null);
    return;
  }
  const reply = typeof result?.reply === 'string' ? result.reply : '';
  if (!result?.ok || !(reply || phase7.streamRaw).trim()) {
    setCompanionCardState({ badge: '回答中断' });
    renderCompanionNotice({ tone: 'warn', message: '未收到完整回答，请重试。', action: 'retry' });
    renderCompanionBody(phase7.streamRaw, follow);
    return;
  }
  phase7.lastResult = result;
  phase7.streamRaw = reply || phase7.streamRaw;
  const count = renderCompanionSources(result.sources);
  renderCompanionNotice(result.routeNotice);
  const model = result.source === 'model' ? companionModelLabel() : '本地回答';
  setCompanionCardState({ badge: count ? model + ' · 已联网' : model });
  renderCompanionBody(phase7.streamRaw, follow);
}

async function abortCompanionGeneration() {
  const request = phase7.request;
  if (!request || request.stopping) return;
  request.stopping = true;
  if (phase7.barOpen && document.activeElement === $('#companionSend')) $('#companionInput').focus();
  $('#companionSend').disabled = true;
  setCompanionCardState({ phase: '正在停止…' });
  try {
    const result = await window.lumi.companionAbort();
    if (result?.ok) {
      finishCompanionRequest(request, { aborted: true, requestId: result.requestId });
      return;
    }
  } catch {
    // 搜索阶段可能还没有可取消的模型请求。
  }
  if (request !== phase7.request) return;
  request.stopping = false;
  $('#companionSend').disabled = false;
  setCompanionCardState({ phase: '仍在等待回答' });
  renderCompanionNotice({ tone: 'warn', message: '暂时无法停止，请稍后重试。' });
}

const COMPANION_NOTICE_LABELS = { 'enable-ai': '立即开启', 'open-settings': '去设置', retry: '重试' };

/**
 * 问答卡顶部诊断条：只在发生「未开启大模型 / 调用失败降级」时显示，
 * 用一句话说清原因，并给一个一键修复按钮。
 */
function renderCompanionNotice(notice) {
  const wrap = $('#companionCardNotice');
  const text = $('#companionCardNoticeText');
  const action = $('#companionCardNoticeAction');
  if (!wrap || !text || !action) return;
  const info = notice && typeof notice === 'object' && notice.message ? notice : null;
  phase7.cardNotice = info;
  if (!info) {
    wrap.hidden = true;
    text.textContent = '';
    action.hidden = true;
    action.dataset.noticeAction = '';
    return;
  }
  wrap.hidden = false;
  wrap.dataset.tone = info.tone || 'info';
  text.textContent = String(info.message);
  const actionKey = typeof info.action === 'string' ? info.action : '';
  const label = info.actionLabel || COMPANION_NOTICE_LABELS[actionKey] || '';
  action.hidden = !label;
  action.textContent = label;
  action.dataset.noticeAction = label ? actionKey : '';
}

/** 「去设置」：直接跳到设置页的对话与联网区。 */
function openCompanionSettings() {
  closeCompanionBar();
  switchTab('settings');
  selectSettingsCategory('ai');
  $('[data-category="ai"]').focus();
}

/** 「重试」：原样重发刚才那条问题。 */
function retryLastCompanionQuestion() {
  const question = phase7.lastQuestion;
  if (!question) {
    toast('还没有可以重试的问题');
    return;
  }
  submitCompanionText(question);
}

/** 「立即开启」：直接打开大模型对话，顺手把刚才那条问题重发一遍。 */
async function enableCompanionFromCard() {
  const action = $('#companionCardNoticeAction');
  const notice = phase7.cardNotice;
  if (action.disabled) return;
  action.disabled = true;
  try {
    if (window.lumi && typeof window.lumi.updateSystemSettings === 'function') {
      await window.lumi.updateSystemSettings({ companionAiEnabled: true });
    } else if (window.lumi && typeof window.lumi.saveState === 'function') {
      await window.lumi.saveState({ settings: { companionAiEnabled: true } });
    }
    state.systemSettings.companionAiEnabled = true;
    syncSystemSettingsUI();
    await refreshCompanionConfig();
    await refreshSystemStatus();
    if (!phase7.barOpen || notice !== phase7.cardNotice) return;
    renderCompanionNotice(null);
    toast(`已开启 ${companionModelLabel()} 对话`);
    if (phase7.lastQuestion) await submitCompanionText(phase7.lastQuestion);
  } catch {
    toast('开启失败，请在设置页手动打开「启用大模型对话」');
  } finally {
    action.disabled = false;
  }
}

async function submitCompanionText(rawText) {
  const text = String(rawText || '').trim();
  if (!text || !phase7.barOpen || phase7.sending || phase7.clearing) return;
  const request = { id: 0, stopping: false };
  phase7.request = request;
  phase7.lastQuestion = text;
  phase7.streamRaw = '';
  phase7.streamReasoning = '';
  phase7.lastResult = null;
  const question = $('#companionQuestion');
  question.title = question.textContent = text;
  openCompanionCard();
  setCompanionSending(true);
  renderCompanionSources([]);
  renderCompanionNotice(null);
  renderCompanionBody('');
  const ready = phase7.companion?.enabled && phase7.companion.configured;
  setCompanionCardState({ badge: ready ? companionModelLabel() : '本地回答', phase: '正在理解…' });
  $('#companionInput').focus();
  let result;
  try {
    result = await window.lumi.companionAsk(text);
  } catch {
    result = null;
  }
  finishCompanionRequest(request, result);
}

function sendCompanionMessage() {
  const input = $('#companionInput');
  if (!phase7.barOpen || phase7.sending || phase7.clearing || phase7.composing || !input.value.trim()) return;
  const text = input.value;
  input.value = '';
  submitCompanionText(text);
}

async function newCompanionChat() {
  if (phase7.sending || phase7.clearing) return;
  phase7.clearing = true;
  setCompanionSending(false);
  try {
    const result = await window.lumi.companionClearHistory();
    if (!result?.ok) throw new Error('clear failed');
    phase7.lastQuestion = '';
    phase7.streamRaw = '';
    phase7.streamReasoning = '';
    phase7.lastResult = null;
    $('#companionQuestion').textContent = $('#companionQuestion').title = '';
    renderCompanionBody('');
    renderCompanionSources([]);
    renderCompanionNotice(null);
    collapseCompanionCard();
  } catch {
    toast('清空对话失败，请重试');
  } finally {
    phase7.clearing = false;
    setCompanionSending(false);
  }
}

async function copyCompanionAnswer() {
  const result = phase7.lastResult;
  const text = stripCompanionMarkers(result?.reply || phase7.streamRaw);
  if (!text.trim()) {
    toast('还没有可以复制的内容');
    return;
  }
  try {
    const copied = await window.lumi?.companionCopy?.(text);
    toast(copied && copied.ok ? '完整回答已复制' : '复制失败，请重试');
  } catch {
    toast('复制失败，请重试');
  }
}

async function toggleCompanionWeb() {
  const current = !!phase7.companion?.webSearchEnabled;
  const button = $('#companionWebToggle');
  if (button.disabled || !window.lumi?.updateSystemSettings) return;
  button.disabled = true;
  try {
    await window.lumi.updateSystemSettings({ webSearchEnabled: !current });
    if (phase7.companion) phase7.companion.webSearchEnabled = !current;
    updateCompanionWebPill();
    toast(!current ? '联网搜索已开启' : '联网搜索已关闭');
  } catch {
    toast('联网开关切换失败，请重试');
  } finally {
    button.disabled = false;
  }
}

// --------------------------------------------------------------- Phase 8 · 设置页预设 / 测试连接

function applyCompanionPresetToForm(preset) {
  const baseInput = $('#companionBaseUrl');
  const modelInput = $('#companionModel');
  if (baseInput) {
    baseInput.value = preset.baseUrl || '';
    baseInput.dataset.dirty = '';
  }
  if (modelInput) {
    modelInput.value = preset.model || '';
    modelInput.dataset.dirty = '';
  }
}

async function selectCompanionPreset(id) {
  if (!window.lumi || typeof window.lumi.companionUpdateConfig !== 'function') return;
  const preset = companionPresetCatalog().find((item) => item.id === id);
  if (!preset) return;
  applyCompanionPresetToForm(preset);
  try {
    const next = await window.lumi.companionUpdateConfig({
      preset: preset.id,
      baseUrl: preset.baseUrl,
      model: preset.model,
    });
    renderCompanionStatus(next);
    toast(`已填入 ${preset.label} 预设${preset.requiresApiKey ? '，填好 apiKey 后点「测试连接」' : '（本地免 Key），点「测试连接」即可启用'}`);
  } catch {
    toast('预设保存失败，请重试');
  }
}

async function selectCompanionModel(model) {
  if (!model) return;
  const modelInput = $('#companionModel');
  if (modelInput) {
    modelInput.value = model;
    modelInput.dataset.dirty = '';
  }
  try {
    const next = await window.lumi.companionUpdateConfig({ model });
    renderCompanionStatus(next);
  } catch {
    toast('模型切换失败，请重试');
  }
}

async function saveCompanionConfig() {
  if (!window.lumi || typeof window.lumi.companionUpdateConfig !== 'function') return;
  const baseUrl = $('#companionBaseUrl')?.value.trim() || '';
  const model = $('#companionModel')?.value.trim() || '';
  const webSearchEngine = $('#companionWebEngine')?.value || 'free';
  const preset = activeCompanionPreset();
  const edit = connectionEdit;
  const patch = {
    baseUrl,
    model,
    webSearchEngine,
  };
  // 只有拿到已加载的预设状态才回传 preset，避免启动竞态把用户预设重置成默认值。
  if (preset && phase7.companion && phase7.companion.preset) patch.preset = preset.id;
  // 空输入不覆盖已保存密钥：只有用户真正输入了才把明文交给主进程加密。
  const apiKey = $('#companionApiKey')?.value.trim() || '';
  if (apiKey) patch.apiKey = apiKey;
  const webSearchKey = $('#companionWebKey')?.value.trim() || '';
  if (webSearchKey) patch.webSearchKey = webSearchKey;
  try {
    const next = await window.lumi.companionUpdateConfig(patch);
    if (edit !== connectionEdit) {
      renderCompanionStatus(next);
      toast('已保存提交的配置，新修改尚未保存');
      return;
    }
    $('#companionBaseUrl').dataset.dirty = '';
    $('#companionModel').dataset.dirty = '';
    const keyInput = $('#companionApiKey');
    if (keyInput) keyInput.value = '';
    const webKeyInput = $('#companionWebKey');
    if (webKeyInput?.value.trim() === webSearchKey) webKeyInput.value = '';
    renderCompanionStatus(next);
    if (next && next.autoEnabled) {
      // 主进程已把 companionAiEnabled 写进 state.json，这里同步开关 UI 与系统状态。
      state.systemSettings.companionAiEnabled = true;
      syncSystemSettingsUI();
      await refreshSystemStatus();
      toast(`已保存并自动启用 ${companionModelLabel()} 对话`);
    } else if (next && next.enabled) {
      toast('对话与联网配置已保存');
    } else {
      // 保存只落盘，不再盲目打开总开关；让用户先测一次连接，通了才自动启用。
      toast('配置已保存，点击「测试连接」验证通过后将自动启用大模型对话');
    }
  } catch {
    toast('对话配置保存失败，请重试');
  }
}

let connectionEdit = 0;
function clearConnectionResult() {
  const result = $('#companionTestResult');
  result.textContent = '';
  result.classList.remove('is-error');
  $('#companionBaseUrl').removeAttribute('aria-invalid');
}

function validCompanionAddress() {
  const input = $('#companionBaseUrl');
  const url = input.value.trim();
  if (!url || (URL.canParse(url) && ['http:', 'https:'].includes(new URL(url).protocol))) return true;
  const result = $('#companionTestResult');
  result.textContent = '请填写完整的 http 或 https 服务地址';
  result.classList.add('is-error');
  input.setAttribute('aria-invalid', 'true');
  input.focus();
  return false;
}

// 主进程在测试成功时会保存并启用本次配置。串行提交，允许继续编辑下一版。
async function runConnectionAction(action) {
  if (phase7.testRunning) return;
  clearConnectionResult();
  if ((action === testCompanionConnection || action === saveCompanionConfig) && !validCompanionAddress()) return;
  const controls = $$('#btnCompanionSave, #btnCompanionTest, #btnCompanionClearKey, [data-companion-preset], [data-companion-model]');
  phase7.testRunning = true;
  const trigger = document.activeElement;
  controls.forEach((control) => { control.disabled = true; });
  try {
    await action();
  } finally {
    phase7.testRunning = false;
    controls.forEach((control) => { control.disabled = false; });
    if (document.activeElement === document.body && controls.includes(trigger)) trigger.focus({ preventScroll: true });
  }
}

async function testCompanionConnection() {
  const edit = connectionEdit;
  const output = $('#companionTestResult');
  const button = $('#btnCompanionTest');
  if (typeof window.lumi.companionTest !== 'function') {
    output.classList.add('is-error');
    output.textContent = '连接测试服务不可用，请重新打开播放器';
    return;
  }
  if (button) {
    button.textContent = '测试中…';
  }
  if (output) {
    output.textContent = '正在连接，最多等 20 秒…';
    output.classList.remove('is-error');
  }
  const patch = {
    baseUrl: $('#companionBaseUrl')?.value.trim() || '',
    model: $('#companionModel')?.value.trim() || '',
  };
  const apiKey = $('#companionApiKey')?.value.trim() || '';
  if (apiKey) patch.apiKey = apiKey;
  try {
    const result = await window.lumi.companionTest(patch);
    if (result?.reason === 'aborted') {
      output.textContent = '测试已取消';
      return;
    }
    if (edit !== connectionEdit) {
      if (result?.config) renderCompanionStatus(result.config);
      if (result?.autoEnabled) await refreshSystemStatus();
      output.textContent = result?.ok ? '上次提交的配置已通过，当前修改还需测试' : '配置已修改，请重新测试';
      return;
    }
    const ok = !!(result && result.ok);
    if (output) {
      output.textContent = ok
        ? result.message || `连接正常 · ${result.latencyMs}ms`
        : `连接失败：${(result && result.message) || '未知原因'}`;
      output.classList.toggle('is-error', !ok);
    }
    if (!ok) return;
    $('#companionBaseUrl').dataset.dirty = '';
    $('#companionModel').dataset.dirty = '';
    $('#companionApiKey').value = '';
    // 测试通过：主进程可能已自动开启总开关，这里同步刷新设置页开关与配置展示。
    if (result.config) renderCompanionStatus(result.config);
    else await refreshCompanionConfig();
    if (result.autoEnabled) state.systemSettings.companionAiEnabled = true;
    syncSystemSettingsUI();
    await refreshSystemStatus();
    if (result.autoEnabled) {
      toast(`测试通过，已自动启用 ${companionModelLabel()} 对话`);
    }
  } catch {
    if (output && edit === connectionEdit) {
      output.textContent = '连接测试失败，请检查地址与网络';
      output.classList.add('is-error');
    }
  } finally {
    button.textContent = '测试连接';
  }
}

// --------------------------------------------------------------- Phase 8 · 事件接线

$('#btnCompanionOpen')?.addEventListener('click', () => openCompanionBar());
$('#btnCompanionAsk')?.addEventListener('click', () => openCompanionBar());
$('#companionSend')?.addEventListener('click', (event) => {
  if (event.detail > 1) return;
  if (phase7.sending) abortCompanionGeneration();
  else sendCompanionMessage();
});
$('#companionExpand')?.addEventListener('click', () => {
  openCompanionCard();
  if (phase7.sending) renderCompanionBody(phase7.streamRaw, true);
  $('#companionInput').focus();
});
$('#companionLatest')?.addEventListener('click', () => {
  const body = $('#companionCardBody');
  body.scrollTop = body.scrollHeight;
  body.focus({ preventScroll: true });
});
$('#companionCardBody')?.addEventListener('scroll', updateCompanionLatest);
window.addEventListener('resize', updateCompanionLatest);
$('#companionClose')?.addEventListener('click', closeCompanionBar);
$('#companionWebToggle')?.addEventListener('click', toggleCompanionWeb);
$('#companionCopy')?.addEventListener('click', copyCompanionAnswer);
$('#companionNewChat')?.addEventListener('click', newCompanionChat);
$('#companionCollapse')?.addEventListener('click', collapseCompanionCard);
$('#companionCardBody')?.addEventListener('click', (event) => {
  const link = event.target && event.target.closest ? event.target.closest('a[data-external]') : null;
  if (!link) return;
  event.preventDefault();
  const href = companionSafeUrl(link.dataset.external);
  if (href) openCompanionLink(href);
});
$('#companionCardNoticeAction')?.addEventListener('click', () => {
  const notice = phase7.cardNotice;
  if (!notice || !notice.action) return;
  if (notice.action === 'enable-ai') enableCompanionFromCard();
  else if (notice.action === 'open-settings') openCompanionSettings();
  else if (notice.action === 'retry') retryLastCompanionQuestion();
});
$('#companionInput')?.addEventListener('compositionstart', () => { phase7.composing = true; });
$('#companionInput')?.addEventListener('compositionend', () => { phase7.composing = false; });
$('#companionBar')?.addEventListener('keydown', (event) => {
  // 卡片内滚动、选字与快捷键由对话处理，避免穿透到播放器。
  event.stopPropagation();
  if (event.isComposing || phase7.composing || event.keyCode === 229) return;
  if (event.key === 'Enter' && event.target === $('#companionInput')) {
    event.preventDefault();
    if (!event.repeat) sendCompanionMessage();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    if (event.repeat) return;
    if (phase7.cardOpen) collapseCompanionCard();
    else closeCompanionBar();
  } else if (event.key === 'Tab') {
    const items = $$('button:enabled, input, a[href], [tabindex="0"]', event.currentTarget)
      .filter((item) => item.getClientRects().length);
    const first = items[0];
    const last = items.at(-1);
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }
});
if (typeof window.lumi.onCompanionOpenInput === 'function') {
  window.lumi.onCompanionOpenInput(() => openCompanionBar());
}
if (typeof window.lumi.onCompanionDelta === 'function') {
  window.lumi.onCompanionDelta((payload) => {
    if (!acceptsCompanionEvent(payload) || phase7.request.stopping) return;
    if (payload.content) {
      if (!phase7.streamRaw) setCompanionCardState({ phase: '正在回答…' });
      phase7.streamRaw += String(payload.content);
      scheduleCompanionRender();
    }
    if (payload.reasoning) {
      phase7.streamReasoning += String(payload.reasoning);
      setCompanionCardState({ phase: '深度思考中…', phaseLive: true });
    }
  });
}
if (typeof window.lumi.onCompanionPhase === 'function') {
  window.lumi.onCompanionPhase((payload) => {
    if (!acceptsCompanionEvent(payload) || phase7.request.stopping) return;
    if (payload.phase === 'searching') setCompanionCardState({ phase: '正在联网搜索…', phaseLive: true });
    else if (payload.phase === 'thinking') {
      setCompanionCardState({ phase: phase7.streamReasoning ? '深度思考中…' : '思考中…', phaseLive: true });
    } else if (payload.phase === 'done') setCompanionCardState({ phase: '', phaseLive: false });
  });
}

// 配置文件只带 baseUrl / model / 密钥（密钥由主进程用 safeStorage 加密落盘）。
$$('#companionBaseUrl, #companionModel, #companionApiKey').forEach((input) => {
  input.addEventListener('input', () => {
    connectionEdit++;
    clearConnectionResult();
  });
});
$('#companionBaseUrl')?.addEventListener('input', (event) => {
  event.target.dataset.dirty = '1';
});
$('#companionModel')?.addEventListener('input', (event) => {
  event.target.dataset.dirty = '1';
});
$$('[data-companion-preset]').forEach((button) => {
  button.addEventListener('click', () => runConnectionAction(() => selectCompanionPreset(button.dataset.companionPreset)));
});
$$('[data-companion-model]').forEach((button) => {
  button.addEventListener('click', () => runConnectionAction(() => selectCompanionModel(button.dataset.companionModel)));
});
$('#companionWebEngine')?.addEventListener('change', async (event) => {
  try {
    const next = await window.lumi.companionUpdateConfig({ webSearchEngine: event.target.value });
    renderCompanionStatus(next);
    toast('联网搜索引擎已更新');
  } catch {
    toast('搜索引擎保存失败，请重试');
  }
});
$('#companionWebKey')?.addEventListener('change', async (event) => {
  const value = event.target.value.trim();
  if (!value) return;
  try {
    const next = await window.lumi.companionUpdateConfig({ webSearchKey: value });
    if (event.target.value.trim() === value) event.target.value = '';
    renderCompanionStatus(next);
    toast('搜索 Key 已加密保存');
  } catch {
    toast('搜索 Key 保存失败，请重试');
  }
});
$('#btnCompanionSave')?.addEventListener('click', () => runConnectionAction(saveCompanionConfig));
$('#btnCompanionTest')?.addEventListener('click', () => runConnectionAction(testCompanionConnection));
$('#btnCompanionClearKey')?.addEventListener('click', () => runConnectionAction(async () => {
  const edit = connectionEdit;
  try {
    const next = await window.lumi.companionUpdateConfig({ apiKey: '' });
    if (edit === connectionEdit) $('#companionApiKey').value = '';
    renderCompanionStatus(next);
    toast('已清空模型密钥，回答全部回到本地生成');
  } catch {
    toast('清空密钥失败，请重试');
  }
}));

// --------------------------------------------------------------- Phase 8 · 验收预览扶手（不产出常驻 UI）

window.__companionPreview = (mode) => {
  const demoAnswer = [
    '**今晚杭州有阵雨**，20:00 前后雨势最明显，出门记得带伞。',
    '',
    '- 降水概率：约 **70%**',
    '- 体感温度：19℃，湿度 86%',
    '- 风力：东南风 3 级，夜里转弱',
    '',
    '```js',
    "const tip = '把折叠伞放进包里';",
    '```',
    '',
    '想要更细的分钟级预报，可以看 [中国天气网](https://www.weather.com.cn/) 的实时雷达。',
  ].join('\n');
  const demoSources = [
    { title: '杭州天气预报 - 中国天气网', url: 'https://www.weather.com.cn/weather/101210101.shtml', source: '中国天气网' },
    { title: '杭州 - 维基百科', url: 'https://zh.wikipedia.org/wiki/%E6%9D%AD%E5%B7%9E', source: 'Wikipedia' },
    { title: 'Weather radar - Wikipedia', url: 'https://en.wikipedia.org/wiki/Weather_radar', source: 'Wikipedia' },
  ];
  phase7.lastQuestion = '今晚杭州会下雨吗？';
  $('#companionQuestion').textContent = phase7.lastQuestion;
  phase7.streamRaw = demoAnswer;
  phase7.lastResult = { ok: true, reply: demoAnswer, sources: demoSources, source: 'model' };
  openCompanionBar(phase7.lastQuestion);
  openCompanionCard();
  renderCompanionBody(demoAnswer);
  renderCompanionSources(demoSources);
  setCompanionCardState({
    badge: 'DeepSeek · 已联网 (3 条来源)',
    phase: mode === 'done' ? '' : '思考中…',
    phaseLive: mode !== 'done',
  });
  const phase = $('#companionCardPhase');
  if (phase) phase.classList.toggle('is-live', mode !== 'done');
  return true;
};

// --------------------------------------------------------------- Phase 5 · 专注 / 番茄钟

const FOCUS_PRESETS = [15, 25, 45, 60];
const FOCUS_LAST5_MS = 5 * 60 * 1000;
let focusRestoreToastShown = false;

function focusFormatClock(ms) {
  const total = Math.max(0, Math.ceil((Number(ms) || 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes + ':' + String(seconds).padStart(2, '0');
}

function focusEngaged(snapshot) {
  const phase = snapshot && snapshot.phase;
  return phase === 'focusing' || phase === 'paused' || phase === 'breaking';
}

function maybeFocusRestoreToast(snapshot) {
  if (!snapshot || !snapshot.restoreExpired || focusRestoreToastShown) return;
  focusRestoreToastShown = true;
  toast('上次的专注计时已到期，已为你结算完成');
}

function applyFocusState(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return;
  state.focus = snapshot;
  if (snapshot.config) state.focusConfig = { ...state.focusConfig, ...snapshot.config };
  renderFocusUI();
  maybeFocusRestoreToast(snapshot);
  if (snapshot.event === 'complete') {
    toast('专注完成 · 已完成 ' + (snapshot.completedCount || 0) + ' 轮');
  } else if (snapshot.event === 'break-complete') {
    toast('休息结束，随时可以开始下一轮');
  }
}

function renderFocusUI() {
  const snapshot = state.focus;
  const config = state.focusConfig;
  const phase = (snapshot && snapshot.phase) || 'idle';
  const remaining = Number.isFinite(snapshot && snapshot.remainingMs) ? snapshot.remainingMs : 0;
  const clock = phase === 'idle' ? config.focusMinutes + ':00' : focusFormatClock(remaining);
  const engaged = focusEngaged(snapshot);
  const last5 =
    phase === 'focusing' &&
    (!!(snapshot && snapshot.last5Done) || remaining <= FOCUS_LAST5_MS);
  const completedCount = Number.isFinite(snapshot && snapshot.completedCount) ? snapshot.completedCount : 0;

  document.body.classList.toggle('focus-active', phase === 'focusing' || phase === 'paused');
  document.body.classList.toggle('focus-break', phase === 'breaking');
  document.body.classList.toggle('focus-paused', phase === 'paused');
  document.body.classList.toggle('focus-last5', last5);

  const title = $('#focusCapsuleTitle');
  const sub = $('#focusCapsuleSub');
  const clockEl = $('#focusCapsuleClock');
  if (title) {
    title.textContent =
      phase === 'focusing'
        ? '专注中'
        : phase === 'paused'
          ? '已暂停'
          : phase === 'breaking'
            ? '休息中'
            : phase === 'completed'
              ? '本轮完成'
              : '开始专注';
  }
  if (sub) {
    sub.textContent =
      phase === 'focusing'
        ? '请勿打扰'
        : phase === 'paused'
          ? '接着计时'
          : phase === 'breaking'
            ? '放松一下'
            : phase === 'completed'
              ? '累计 ' + completedCount + ' 轮'
              : config.focusMinutes + ' 分钟番茄钟';
  }
  if (clockEl) clockEl.textContent = phase === 'completed' ? '完成' : clock;
  const stopBtn = $('#btnFocusStop');
  if (stopBtn) stopBtn.hidden = !engaged;

  const chip = $('#focusTodayChip');
  if (chip) chip.textContent = '已完成 ' + completedCount + ' 轮';

  const durationHint = $('#focusDurationHint');
  if (durationHint) {
    durationHint.textContent = config.focusMinutes + ' 分钟专注 · ' + config.breakMinutes + ' 分钟休息';
  }

  const minutesInput = $('#focusMinutesInput');
  const breakInput = $('#focusBreakInput');
  if (minutesInput && document.activeElement !== minutesInput) minutesInput.value = String(config.focusMinutes);
  if (breakInput && document.activeElement !== breakInput) breakInput.value = String(config.breakMinutes);

  $$('#focusPresetSeg button').forEach((btn) => {
    const active = Number(btn.dataset.focusMinutes) === config.focusMinutes;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });

  $$('[data-focus-toggle]').forEach((btn) => {
    const on = !!config[btn.dataset.focusToggle];
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-pressed', String(on));
  });

  const cardStart = $('#btnFocusCardStart');
  if (cardStart) {
    cardStart.textContent =
      phase === 'focusing'
        ? '暂停'
        : phase === 'paused'
          ? '继续'
          : phase === 'breaking'
            ? '跳过休息'
            : '开始专注';
    cardStart.dataset.mode = phase;
  }
  const cardStop = $('#btnFocusCardStop');
  if (cardStop) cardStop.hidden = !engaged;

  const status = $('#focusCardStatus');
  if (status) {
    status.classList.toggle('is-breaking', phase === 'breaking');
    if (phase === 'focusing') status.innerHTML = '进行中 · 剩余 <strong>' + clock + '</strong>';
    else if (phase === 'paused') status.innerHTML = '已暂停 · 剩余 <strong>' + clock + '</strong>';
    else if (phase === 'breaking') status.innerHTML = '休息中 · 剩余 <strong>' + clock + '</strong>';
    else if (phase === 'completed') status.innerHTML = '本轮完成 · 累计 <strong>' + completedCount + '</strong> 轮';
    else status.textContent = '未开始 · 准备好就按下';
  }
}

async function refreshFocusState() {
  if (!window.lumi || !window.lumi.focusGet) return;
  try {
    const snapshot = await window.lumi.focusGet();
    if (snapshot) {
      state.focus = snapshot;
      if (snapshot.config) state.focusConfig = { ...state.focusConfig, ...snapshot.config };
      renderFocusUI();
      maybeFocusRestoreToast(snapshot);
    }
  } catch {
    /* 保持占位 UI，不阻断播放器启动 */
  }
}

async function runFocusCommand(invoke, successMessage) {
  let snapshot = null;
  try {
    snapshot = await invoke();
  } catch {
    toast('专注操作失败，请重试');
    return null;
  }
  if (snapshot) applyFocusState(snapshot);
  if (successMessage) toast(successMessage);
  return snapshot;
}

async function focusToggleFromUI() {
  if (!window.lumi || !window.lumi.focusStart) return;
  const phase = (state.focus && state.focus.phase) || 'idle';
  if (phase === 'focusing') {
    await runFocusCommand(() => window.lumi.focusPause(), '专注已暂停');
  } else if (phase === 'paused') {
    await runFocusCommand(() => window.lumi.focusResume(), '继续专注');
  } else if (phase === 'breaking') {
    await runFocusCommand(() => window.lumi.focusStop(), '已结束休息');
  } else {
    const minutes = state.focusConfig.focusMinutes;
    await runFocusCommand(() => window.lumi.focusStart({ minutes }), '开始专注 ' + minutes + ' 分钟');
  }
}

async function focusStopFromUI() {
  if (!window.lumi || !window.lumi.focusStop) return;
  await runFocusCommand(() => window.lumi.focusStop(), '已结束本轮专注');
}

async function focusUpdateConfig(patch, message) {
  if (!window.lumi || !window.lumi.focusUpdateConfig) return;
  // 先乐观更新输入态，主进程返回后以权威快照为准。
  state.focusConfig = { ...state.focusConfig, ...patch };
  renderFocusUI();
  await runFocusCommand(() => window.lumi.focusUpdateConfig(patch), message || '');
}

$('#btnFocusCapsule')?.addEventListener('click', focusToggleFromUI);
$('#btnFocusStop')?.addEventListener('click', focusStopFromUI);
$('#btnFocusCardStart')?.addEventListener('click', focusToggleFromUI);
$('#btnFocusCardStop')?.addEventListener('click', focusStopFromUI);

$$('#focusPresetSeg button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const minutes = Number(btn.dataset.focusMinutes);
    if (!FOCUS_PRESETS.includes(minutes)) return;
    focusUpdateConfig({ focusMinutes: minutes }, '专注时长：' + minutes + ' 分钟');
  });
});

function bindFocusNumberInput(input, key, min, max, label) {
  if (!input) return;
  input.addEventListener('change', () => {
    const raw = Number(input.value);
    const value = Number.isFinite(raw) ? Math.min(max, Math.max(min, Math.round(raw))) : state.focusConfig[key];
    input.value = String(value);
    focusUpdateConfig({ [key]: value }, label + '：' + value + ' 分钟');
  });
}
bindFocusNumberInput($('#focusMinutesInput'), 'focusMinutes', 1, 180, '专注时长');
bindFocusNumberInput($('#focusBreakInput'), 'breakMinutes', 1, 60, '休息时长');

$$('[data-focus-toggle]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.focusToggle;
    const next = !state.focusConfig[key];
    const messages = {
      muteDuringFocus: next ? '已开启专注自动静音' : '已关闭专注自动静音',
      notifyOnComplete: next ? '已开启结束通知' : '已关闭结束通知',
    };
    focusUpdateConfig({ [key]: next }, messages[key] || '设置已更新');
  });
});

if (window.lumi.onFocusState) window.lumi.onFocusState((snapshot) => applyFocusState(snapshot));
renderFocusUI();

async function togglePinWindow(force) {
  if (!window.lumi.togglePin) return;
  state.pinned = !!(await window.lumi.togglePin(force));
  syncPinUI();
  toast(state.pinned ? '已开启窗口置顶' : '已取消窗口置顶');
}

let morphSeq = 0;
async function toggleCompactMode() {
  const seq = ++morphSeq;
  const goingCompact = isWideLayout();
  closeOverlays();
  state.isMorphing = true;
  document.body.classList.remove('morph-to-compact', 'morph-to-wide');
  document.body.classList.add(goingCompact ? 'morph-to-compact' : 'morph-to-wide');
  try {
    if (window.lumi.toggleCompact) await window.lumi.toggleCompact();
  } finally {
    if (seq !== morphSeq) return;
    state.isMorphing = false;
    document.body.classList.remove('morph-to-compact', 'morph-to-wide');
    syncLayoutTier();
    requestAnimationFrame(() => {
      syncLayoutTier();
      if (state.tab === 'library') scheduleLibraryPaint(true);
      if (isVisualizerVisible()) {
        drawSpectrumFrame(!state.playing || audio.paused);
        if (state.playing && !audio.paused) startVisualizer();
      }
    });
  }
}

function closeMenus() {
  closeOverlays();
}

function applyDrawerWidths() {
  document.documentElement.style.setProperty('--nav-width', `${state.navDrawerWidth}px`);
  document.documentElement.style.setProperty('--settings-width', `${state.settingsDrawerWidth}px`);
}

$$('[data-resize-drawer]').forEach((handle) => {
  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    const which = handle.dataset.resizeDrawer;
    if (which !== 'nav') return;
    const drawer = $('#navMenu');
    if (!drawer) return;
    const startX = event.clientX;
    const startWidth = drawer.getBoundingClientRect().width;
    const maxWidth = Math.min(NAV_WIDTH_RANGE.max, window.innerWidth - 36);
    const minWidth = Math.min(NAV_WIDTH_RANGE.min, maxWidth);
    handle.classList.add('dragging');
    handle.setPointerCapture(event.pointerId);
    const onMove = (moveEvent) => {
      const next = Math.round(Math.max(minWidth, Math.min(maxWidth, startWidth + (moveEvent.clientX - startX))));
      state.navDrawerWidth = next;
      applyDrawerWidths();
    };
    const onUp = () => {
      handle.classList.remove('dragging');
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onUp);
      handle.removeEventListener('pointercancel', onUp);
      persistSoon();
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onUp);
    handle.addEventListener('pointercancel', onUp);
  });
});

$$('[data-resize]').forEach((handle) => {
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing-window');
    if (window.lumi.resizeStart) window.lumi.resizeStart(handle.dataset.resize);
    const finish = () => {
      document.body.classList.remove('resizing-window');
      if (window.lumi.resizeEnd) window.lumi.resizeEnd();
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      window.removeEventListener('blur', finish);
    };
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    window.addEventListener('blur', finish);
  });
});

function selectSettingsCategory(category) {
  $$('[data-category]').forEach((button) => markSelected(button, button.dataset.category === category));
  $$('[data-section]').forEach((section) => { section.hidden = section.dataset.section !== category; });
  setMemoryConfirm(false);
  contentScroller.scrollTop = 0;
  if (category === 'ai') refreshCompanionConfig();
}

$$('[data-category]').forEach((button) => {
  button.onclick = () => selectSettingsCategory(button.dataset.category);
});
$$('[data-go]').forEach((button) => { button.onclick = () => switchTab(button.dataset.go); });

const scrollPositions = new Map();

function switchTab(name) {
  if (!['now', 'library', 'liked', 'online', 'settings'].includes(name)) name = 'now';
  if (name === 'settings' && state.tab !== 'settings') state.prevTab = state.tab || 'now';
  const previous = state.tab;
  if (name !== previous) {
    scrollPositions.set(previous, contentScroller.scrollTop);
    if (previous === 'settings') setMemoryConfirm(false);
  }
  state.tab = name;
  document.body.dataset.tab = name;
  $$('.tab').forEach((b) => {
    const active = b.dataset.tab === name;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  const onSettings = name === 'settings';
  $$('[data-act="settings"]').forEach((btn) => {
    btn.classList.toggle('active', onSettings);
    btn.setAttribute('aria-expanded', String(onSettings));
    btn.setAttribute('aria-label', onSettings ? '退出设置页' : '打开设置页');
    btn.title = onSettings ? '退出设置页' : '打开设置页';
  });
  $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === name));
  closeOverlays();
  if (name === 'now') {
    drawSpectrumFrame(!state.playing || audio.paused);
    if (state.playing && !audio.paused) startVisualizer();
    // 页面切回可见时重新量一次歌词几何：隐藏态下 clientHeight 为 0，位移会算成 0。
    if (lyricsState.synced) renderLyrics(audio.currentTime || 0, true);
  } else if (name === 'library') {
    renderLibrary();
    requestAnimationFrame(() => scheduleLibraryPaint(true));
  } else if (name === 'liked') {
    renderLiked();
  } else if (name === 'online') {
    renderOnline();
  } else if (name === 'settings') {
    syncSkinPickerUI();
    renderToggles();
    syncVisualModeUI();
    syncLayoutTier();
    syncSystemSettingsUI();
    renderFocusUI();
    if ($('#libCount')) $('#libCount').textContent = `${state.library.length} 首歌曲`;
  }
  if (previous !== name) {
    contentScroller.scrollTop = scrollPositions.get(name) || 0;
    if (name === 'liked') paintVirtualLibrary();
    if (previous === 'settings') $('#btnSettings').focus({ preventScroll: true });
    persistSoon();
  }
}

$$('.tab').forEach((b) => { b.onclick = () => switchTab(b.dataset.tab); });
$('#menuBtn').onclick = () => setNavDrawerOpen(!$('#navMenu').classList.contains('open'));
$('#btnSettingsBack')?.addEventListener('click', () => switchTab(state.prevTab || 'now'));
$('#menuScrim').onclick = () => closeOverlays();
$$('[data-close-menu]').forEach((button) => { button.onclick = () => closeOverlays(); });
$('#btnQueue').onclick = () => setQueueOpen(!state.queueOpen);
$('#btnQueueClose').onclick = () => setQueueOpen(false);
$('#btnImmersive').onclick = () => setImmersiveOpen(!state.immersiveOpen);
$('#btnImmersiveClose').onclick = () => setImmersiveOpen(false);
$('#immPrev').onclick = prev;
$('#immPlay').onclick = toggle;
$('#immNext').onclick = () => next(false);

$$('#visualModeSeg button, #settingsVisualSeg button').forEach((btn) => {
  btn.onclick = () => {
    state.visualMode = btn.dataset.vmode === 'vinyl' ? 'vinyl' : 'cover';
    syncVisualModeUI();
    persistSoon();
  };
});

$$('#settingsPlayModeSeg button').forEach((btn) => {
  btn.onclick = () => {
    const mode = btn.dataset.pmode;
    if (!PLAY_MODES.includes(mode)) return;
    setPlayMode(mode);
    renderToggles();
    persistSoon();
    toast({ sequence: '顺序播放', shuffle: '随机播放', one: '单曲循环' }[mode]);
  };
});

$$('#libViewSeg button').forEach((btn) => {
  btn.onclick = () => {
    contentScroller.scrollTop = 0;
    state.libLayout = btn.dataset.libLayout === 'grid' ? 'grid' : 'list';
    renderLibrary();
    persistSoon();
  };
});

function bind3DTilt(wrap, card) {
  if (!wrap || !card) return;
  wrap.addEventListener('pointermove', (e) => {
    const rect = wrap.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    card.style.transform = `rotateY(${(x * 14).toFixed(2)}deg) rotateX(${(-y * 14).toFixed(2)}deg) scale(1.015)`;
  });
  wrap.addEventListener('pointerleave', () => { card.style.transform = 'rotateY(0deg) rotateX(0deg) scale(1)'; });
}
bind3DTilt($('#coverStage'), $('#art3dCard'));
bind3DTilt($('.imm-cover-wrap'), $('#immCoverCard'));

// --------------------------------------------------------------- Spotlight Command Palette (Ctrl+K)

let currentCmds = [];
function buildCommands(query) {
  const q = query.trim().toLowerCase();
  const skinCmds = [
    { label: '切歌换肤（下一首 + 切换流光主题）', hint: '皮肤', run: () => triggerQuickSwitchTrackAndSkin() },
    { label: '开启：跟随歌曲自动换肤', hint: '皮肤', run: () => selectSkin('auto') },
    ...CURATED_SKINS.map((s, idx) => ({ label: '切换皮肤：' + s.name, hint: '8色主题', run: () => selectSkin(idx) })),
  ];
  const navCmds = [
    { label: state.playing ? '暂停播放' : '继续播放', hint: '播控', run: () => toggle() },
    { label: '下一首', hint: '播控', run: () => next(false) },
    { label: '进入桌面宠物 Lumi 模式', hint: '桌宠', run: () => window.lumi.enterMini() },
    { label: '切换 3D 封面 / 黑胶唱盘', hint: '视觉', run: () => { state.visualMode = state.visualMode === 'cover' ? 'vinyl' : 'cover'; syncVisualModeUI(); persistSoon(); } },
    { label: state.immersiveOpen ? '退出沉浸式全屏舞台' : '展开沉浸式全屏舞台', hint: '舞台', run: () => setImmersiveOpen(!state.immersiveOpen) },
    { label: state.queueOpen ? '收起待播队列' : '打开待播队列', hint: '队列', run: () => setQueueOpen(!state.queueOpen) },
    { label: state.pinned ? '取消窗口置顶' : '开启窗口置顶', hint: '窗口', run: () => togglePinWindow() },
    { label: '切换宽屏 / 紧凑迷你窗', hint: '窗口', run: () => toggleCompactMode() },
    { label: '前往：正在播放', hint: '视图', run: () => switchTab('now') },
    { label: '前往：资料库', hint: '视图', run: () => switchTab('library') },
    { label: '前往：我喜欢的', hint: '视图', run: () => switchTab('liked') },
    { label: '前往：在线音乐', hint: '视图', run: () => switchTab('online') },
    { label: '前往：设置（皮肤 / 曲库 / 播控）', hint: '视图', run: () => switchTab('settings') },
    { label: '添加音乐文件夹到资料库', hint: '导入', run: () => addFolder() },
    { label: '添加音乐文件', hint: '导入', run: () => addFiles() },
    ...skinCmds,
  ];
  const songPool = state.library.concat(state.onlineItems);
  const matchedSongs = songPool
    .filter((t) => !q || t.title.toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q) || (t.album || '').toLowerCase().includes(q))
    .slice(0, q ? 12 : 4)
    .map((t) => ({
      label: `播放：${t.title}${t.artist ? ' — ' + t.artist : ''}`,
      hint: t.kind === 'online' ? '在线' : '曲库',
      run: () => playTrack(t, t.kind === 'online' ? state.onlineItems : state.library),
    }));
  const matchedNav = q ? navCmds.filter((c) => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q)) : navCmds;
  const commands = [...matchedSongs, ...matchedNav];
  if (q) commands.push({
    label: `在线搜索「${query.trim()}」`, hint: '在线',
    run: () => {
      switchTab('online');
      $('#onlineSearch').value = query.trim();
      doSearch();
    },
  });
  return commands;
}

function renderCmdList() {
  currentCmds = buildCommands($('#cmdInput').value);
  if (state.cmdIdx >= currentCmds.length) state.cmdIdx = 0;
  const list = $('#cmdList');
  list.innerHTML = '';
  if (!currentCmds.length) {
    const empty = document.createElement('div');
    empty.className = 'cmd-item';
    empty.textContent = '没有找到匹配的歌曲或命令';
    list.appendChild(empty);
    return;
  }
  currentCmds.forEach((cmd, idx) => {
    const btn = document.createElement('button');
    btn.className = 'cmd-item' + (idx === state.cmdIdx ? ' selected' : '');
    btn.type = 'button';
    const label = document.createElement('span');
    label.textContent = cmd.label;
    label.title = cmd.label;
    const hint = document.createElement('small');
    hint.textContent = cmd.hint;
    btn.append(label, hint);
    btn.onclick = () => { closeCmdPalette(); cmd.run(); };
    list.appendChild(btn);
  });
  $('.cmd-item.selected', list)?.scrollIntoView({ block: 'nearest' });
}

function openCmdPalette() {
  closeOverlays('cmd');
  state.cmdOpen = true; state.cmdIdx = 0;
  $('#cmdBackdrop').classList.add('open');
  $('#cmdBackdrop').setAttribute('aria-hidden', 'false');
  $('#cmdInput').value = '';
  renderCmdList();
  focusPanel($('#cmdBackdrop'), $('#cmdInput'), $('#cmdTrigger'));
}
function closeCmdPalette() {
  state.cmdOpen = false;
  if (activePanel === $('#cmdBackdrop')) finishPanel();
  $('#cmdBackdrop').classList.remove('open');
  $('#cmdBackdrop').setAttribute('aria-hidden', 'true');
}
$('#cmdTrigger').onclick = openCmdPalette;
$('#cmdBackdrop').onclick = (e) => { if (e.target === $('#cmdBackdrop')) closeCmdPalette(); };
$('#cmdInput').oninput = () => { state.cmdIdx = 0; renderCmdList(); };
// --------------------------------------------------------------- keyboard shortcuts & confirm modal

function isEditableTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function stepVolume(delta) {
  state.muted = false;
  state.volume = Math.max(0, Math.min(1, Number((state.volume + delta).toFixed(2))));
  if (state.volume > 0) state.lastVolume = state.volume;
  paintVolume();
  persistSoon();
  toast(`音量 ${Math.round(state.volume * 100)}%`);
}

/**
 * Phase 7：桌宠滚轮 / 伙伴指令调音量走这里。
 * 静默模式不弹 toast —— 桌宠胸口已经有弧形音量条与百分比微标签了。
 */
function applyVolumeDelta(delta, silent = false) {
  const step = Number(delta);
  if (!Number.isFinite(step) || step === 0) return Math.round(state.volume * 100);
  const next = Math.max(0, Math.min(1, Number((state.volume + step).toFixed(2))));
  if (next > 0) {
    state.muted = false;
    state.lastVolume = next;
  }
  const changed = next !== state.volume || (next > 0 && state.muted);
  state.volume = next;
  paintVolume();
  persistSoon();
  if (!silent && changed) toast(`音量 ${Math.round(state.volume * 100)}%`);
  return Math.round(state.volume * 100);
}

function applyVolumeSet(volume) {
  const next = Math.max(0, Math.min(1, Number(Number(volume).toFixed(2))));
  if (!Number.isFinite(next)) return Math.round(state.volume * 100);
  state.volume = next;
  state.muted = next <= 0 ? state.muted : false;
  if (next > 0) state.lastVolume = next;
  paintVolume();
  persistSoon();
  return Math.round(state.volume * 100);
}

let confirmCallback = null;
const confirmModal = $('#confirmModal');
function openConfirm({ title, desc, okText = '确认', onConfirm }) {
  if (confirmModal.open) return;
  confirmCallback = onConfirm;
  $('#confirmTitle').textContent = title;
  $('#confirmDesc').textContent = desc;
  $('#confirmOk').textContent = okText;
  confirmModal.showModal();
}
function closeConfirm() { confirmCallback = null; confirmModal.close(); }
$('#confirmCancel').onclick = closeConfirm;
$('#confirmOk').onclick = () => { const fn = confirmCallback; closeConfirm(); if (fn) fn(); };
confirmModal.addEventListener('cancel', (e) => { e.preventDefault(); closeConfirm(); });

window.addEventListener('keydown', (event) => {
  if (confirmModal.open || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;

  if (phase7.barOpen) {
    // 卡片内部事件已停止冒泡；点击外部控件后仍能通过 Esc 关闭。
    if (event.key === 'Escape' && !event.repeat && !isEditableTarget(event.target)) closeCompanionBar();
    return;
  }
  if (activePanel && event.key === 'Tab') {
    containPanelFocus(event);
    return;
  }
  if (event.target.matches?.('[role="button"]') && ['Enter', ' '].includes(event.key)) {
    event.preventDefault();
    if (!event.repeat) event.target.click();
    return;
  }
  const ctrlOrMeta = event.ctrlKey || event.metaKey;
  if (ctrlOrMeta && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    state.cmdOpen ? closeCmdPalette() : openCmdPalette();
    return;
  }

  if (state.cmdOpen) {
    if (event.target !== $('#cmdInput') && event.key !== 'Escape') return;
    if (event.key === 'Escape') { event.preventDefault(); closeCmdPalette(); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); state.cmdIdx = (state.cmdIdx + 1) % Math.max(1, currentCmds.length); renderCmdList(); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); state.cmdIdx = (state.cmdIdx - 1 + Math.max(1, currentCmds.length)) % Math.max(1, currentCmds.length); renderCmdList(); }
    else if (event.key === 'Enter' && currentCmds[state.cmdIdx]) { event.preventDefault(); const fn = currentCmds[state.cmdIdx].run; closeCmdPalette(); fn(); }
    return;
  }

  if (event.key === 'Escape') {
    if (state.immersiveOpen) { setImmersiveOpen(false); return; }
    if (activePanel) closeMenus();
    else if (isEditableTarget(event.target)) {
      if (event.target.type === 'search' && event.target.value) return;
      event.target.blur();
    } else if (memoryPanel.confirming) {
      setMemoryConfirm(false);
      $('#btnMemoryClear').focus();
    } else if (state.tab === 'settings') switchTab(state.prevTab || 'now');
    return;
  }

  if (ctrlOrMeta && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    if (state.tab === 'online' || state.tab === 'library') {
      closeOverlays();
      const field = $(state.tab === 'library' ? '#libSearch' : '#onlineSearch');
      field.focus();
      field.select();
    } else openCmdPalette();
    return;
  }

  if (isEditableTarget(event.target) || event.target.tagName === 'A') return;

  if (event.key === '/' && !ctrlOrMeta && !event.altKey) {
    event.preventDefault();
    if (state.tab === 'online' || state.tab === 'library') {
      closeOverlays();
      $(state.tab === 'library' ? '#libSearch' : '#onlineSearch').focus();
    }
    else openCmdPalette();
    return;
  }

  if (event.code === 'Space' && !ctrlOrMeta && !event.altKey) {
    if (event.target && event.target.tagName === 'BUTTON') return;
    event.preventDefault();
    if (!event.repeat) toggle();
    return;
  }

  if (event.key === 'ArrowRight' && (ctrlOrMeta || event.altKey)) { event.preventDefault(); next(false); return; }
  if (event.key === 'ArrowLeft' && (ctrlOrMeta || event.altKey)) { event.preventDefault(); prev(); return; }

  const onSlider = event.target === seekTrack || event.target === volTrack;
  if (!onSlider && !ctrlOrMeta && !event.altKey) {
    if (event.key === 'ArrowRight') { event.preventDefault(); seekBy(event.shiftKey ? 15 : 5); return; }
    if (event.key === 'ArrowLeft') { event.preventDefault(); seekBy(event.shiftKey ? -15 : -5); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); stepVolume(0.05); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); stepVolume(-0.05); return; }
  }

  if (ctrlOrMeta || event.altKey || event.repeat) return;
  const key = event.key.toLowerCase();
  if (key === 'm') { event.preventDefault(); toggleMute(); toast(state.muted ? '已静音' : `音量 ${Math.round(state.volume * 100)}%`); }
  else if (key === 'l' && state.current) { event.preventDefault(); toggleTrackLike(state.current); }
  else if (key === 's') { event.preventDefault(); cyclePlayMode(); }
  else if (key === 'n') { event.preventDefault(); next(false); }
  else if (key === 'p') { event.preventDefault(); prev(); }
  else if (key === 'q') { event.preventDefault(); setQueueOpen(!state.queueOpen); }
  else if (key === '1') switchTab('now');
  else if (key === '2') switchTab('library');
  else if (key === '3') switchTab('liked');
  else if (key === '4') switchTab('online');
  else if (key === '5') switchTab('settings');
});

// --------------------------------------------------------------- library import & actions

let importing = false;
async function importFrom(pick) {
  if (importing) return toast('正在导入，请稍候');
  importing = true;
  const buttons = $$('#addFiles, #addFolder, #btnAddFolder');
  buttons.forEach((button) => { button.disabled = true; });
  try {
    const files = await pick();
    if (files?.length) await importPaths(files);
  } catch {
    toast('导入失败，请检查文件是否可读后重试');
  } finally {
    importing = false;
    buttons.forEach((button) => { button.disabled = false; });
  }
}

function addFiles() {
  return importFrom(() => window.lumi.pickFiles());
}

function addFolder() {
  return importFrom(async () => {
    const res = await window.lumi.pickFolder();
    if (res?.folder && !res.files?.length) toast('这个文件夹里没有找到音频');
    return res?.files;
  });
}

$('#addFiles').onclick = addFiles;
$('#addFolder').onclick = addFolder;
$('#libSearch').oninput = renderLibrary;
$('#libSearch').onkeydown = (event) => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && libVirtual.items.length) {
    event.preventDefault();
    playTrack(libVirtual.items[0], libVirtual.items);
  }
};
$('#clearFilter').onclick = () => {
  $('#libSearch').value = '';
  renderLibrary();
  $('#libSearch').focus();
};

async function importPaths(paths) {
  const existing = new Set(state.library.map((t) => playerUi.localPathKey(t.path)));
  const fresh = paths.filter((path) => {
    const key = playerUi.localPathKey(path);
    if (!key || existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  if (!fresh.length) { toast('这些歌都已经在资料库里了'); return; }
  toast(`正在读取 ${fresh.length} 个文件…`);
  const result = playerUi.validTracks(await window.lumi.readMeta(fresh)).filter((t) => t.path && t.stream);
  const meta = textRepair ? textRepair.repairTracks(result) : result;
  const withIndex = meta.map((m) => {
    const base = m.path.split(/[\\/]/).pop() || '';
    const num = /^(\d{1,3})/.exec(base);
    return { ...m, _n: num ? parseInt(num[1], 10) : 9999 };
  });
  withIndex.sort((a, b) => a._n - b._n || a.title.localeCompare(b.title, 'zh-CN'));
  withIndex.forEach((m) => delete m._n);

  // readMeta 期间曲库可能已由另一批导入更新，以提交时的 id 和路径重新判重。
  const additions = playerUi.newLocalTracks(state.library, withIndex);
  if (!additions.length) return toast('没有可新增的曲目，请检查文件或重复项');
  state.library = state.library.concat(additions);
  $('#libSearch').value = '';
  renderLibrary();
  persistSoon();
  const skipped = paths.length - additions.length;
  toast(`已导入 ${additions.length} 首` + (skipped ? `，跳过 ${skipped} 个重复或不可用文件` : ''));
  if (!state.current && !state.queue.length) {
    state.queue = playerUi.restoreQueue(state.library);
  } else if (!state.current) {
    state.queue.push(...additions);
  }
  if (!state.current) renderQueuePanel();
}

function releaseCurrentTrack() {
  ++playRequest;
  setPlayPending(false);
  stopBeatDetector();
  state.playing = false;
  state.current = null;
  state.index = -1;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

function removeFromLibrary(id) {
  const removingCurrent = state.current && state.current.id === id;
  delete state.liked[id];
  state.library = state.library.filter((t) => t.id !== id);
  state.queue = state.queue.filter((t) => t.id !== id);
  if (removingCurrent) releaseCurrentTrack();
  else if (state.current) state.index = state.queue.findIndex((t) => t.id === state.current.id);
  renderNowPlaying();
  renderLibrary();
  if (state.tab === 'liked') renderLiked();
  renderQueuePanel();
  renderPlayIcons();
  paintSeek();
  publish();
  persistSoon();
}

$('#btnAddFolder')?.addEventListener('click', () => { closeMenus(); addFolder(); });
$('#btnShuffleAll').onclick = () => {
  const tracks = libVirtual.items;
  if (!tracks.length) return;
  setPlayMode('shuffle');
  renderToggles();
  playTrack(tracks[Math.floor(Math.random() * tracks.length)], tracks);
};
$('#btnPlayLiked').onclick = () => {
  const items = getLikedTracks();
  if (!items.length) return toast('还没有喜欢的歌曲');
  playTrack(items[0], items);
};

function clearLibraryNow() {
  if (!state.library.length) return;
  const clearingCurrent = state.current && state.library.some((t) => t.id === state.current.id);
  for (const track of state.library) delete state.liked[track.id];
  state.library = [];
  // 旧曲库条目可能没有 kind，清空后只保留独立的在线项。
  state.queue = state.queue.filter((t) => t.kind === 'online');
  if (clearingCurrent) releaseCurrentTrack();
  else if (state.current) state.index = state.queue.findIndex((t) => t.id === state.current.id);
  renderLibrary();
  if (state.tab === 'liked') renderLiked();
  renderQueuePanel();
  renderNowPlaying();
  renderPlayIcons();
  paintSeek();
  publish();
  persistSoon();
  toast('资料库已清空');
}

$('#btnClearLib')?.addEventListener('click', () => {
  if (!state.library.length) return toast('资料库已经是空的');
  closeMenus();
  openConfirm({
    title: '清空资料库？',
    desc: `将从列表移除全部 ${state.library.length} 首本地歌曲（不会删除硬盘上的音频文件）。`,
    okText: '确认清空',
    onConfirm: clearLibraryNow,
  });
});

// --------------------------------------------------------------- 包 B · 整理失效曲目与缓存

/**
 * 把主进程的整理结果同步回渲染层：只移除失效条目，在线曲目与有效曲目原样保留。
 * 主进程已经落盘，这里只做 UI 状态对齐（随后 persistSoon 兜底一次）。
 */
function applyTidyResult(result) {
  if (!result || typeof result !== 'object') return;
  const removedIds = new Set(Array.isArray(result.removedIds) ? result.removedIds : []);
  const removedPaths = new Set(Array.isArray(result.removedPaths) ? result.removedPaths : []);
  const isRemoved = (track) =>
    !!track && (removedIds.has(track.id) || (!!track.path && removedPaths.has(track.path)));
  if (removedIds.size || removedPaths.size) {
    const currentRemoved = isRemoved(state.current);
    // 整理由主进程保留收藏标记，同一文件重新导入后仍可恢复红心。
    state.library = state.library.filter((track) => !isRemoved(track));
    state.queue = state.queue.filter((track) => !isRemoved(track));
    if (currentRemoved) releaseCurrentTrack();
    else if (state.current) state.index = state.queue.findIndex((track) => track.id === state.current.id);
    renderLibrary();
    if (state.tab === 'liked') renderLiked();
    renderQueuePanel();
    renderNowPlaying();
    renderPlayIcons();
    paintSeek();
    updateNavBadges();
    publish();
    persistSoon();
  }
  const hint = $('#tidyResultHint');
  if (hint && result.message) hint.textContent = result.message;
}

let tidyBusy = false;
async function tidyLibraryNow() {
  if (tidyBusy) return;
  if (!window.lumi || typeof window.lumi.libraryTidy !== 'function') {
    toast('当前版本不支持曲库整理');
    return;
  }
  tidyBusy = true;
  const button = $('#btnTidyLibrary');
  const value = $('#tidyLibraryValue');
  if (button) button.classList.add('is-busy');
  if (value) value.textContent = '整理中…';
  try {
    const result = await window.lumi.libraryTidy();
    applyTidyResult(result);
    toast((result && result.message) || '整理完成');
  } catch {
    toast('整理失败，曲库与缓存都保持原样');
  } finally {
    tidyBusy = false;
    if (button) button.classList.remove('is-busy');
    if (value) value.textContent = '整理';
  }
}

$('#btnTidyLibrary')?.addEventListener('click', () => {
  closeMenus();
  tidyLibraryNow();
});

// 托盘 / 桌宠右键也能触发整理：主进程广播结果，这里统一对齐 UI。
if (window.lumi.onLibraryTidied) {
  window.lumi.onLibraryTidied((result) => {
    applyTidyResult(result);
    if (result && result.message) toast(result.message);
  });
}

// --------------------------------------------------------------- online search

let searchSeq = 0;

function syncOnlineSource() {
  $$('#sourceSeg button').forEach((button) => markSelected(button, button.dataset.src === state.onlineSource));
}

function resetSearch() {
  ++searchSeq;
  state.onlineItems = [];
  $('#onlineList').setAttribute('aria-busy', 'false');
  $('#onlineList').replaceChildren();
  $('#onlineHint').className = 'online-hint';
  $('#onlineHint').textContent = '输入歌曲或歌手，按回车搜索';
}

function renderSkeletons() {
  const list = $('#onlineList');
  list.innerHTML = '';
  for (let i = 0; i < 5; i++) {
    const sk = document.createElement('div');
    sk.className = 'skeleton';
    sk.innerHTML = '<div class="sk-art"></div><div class="sk-lines"><div class="sk-line"></div><div class="sk-line short"></div></div>';
    list.appendChild(sk);
  }
}

function renderOnline() {
  const list = $('#onlineList');
  if (list.getAttribute('aria-busy') === 'true') return;
  if (!state.onlineItems.length) { list.innerHTML = ''; return; }
  list.innerHTML = '';
  const frag = document.createDocumentFragment();
  state.onlineItems.forEach((t) => frag.appendChild(makeRow(t, 'online')));
  list.appendChild(frag);
}

async function doSearch() {
  const q = $('#onlineSearch').value.trim();
  resetSearch();
  if (!q) return;
  const seq = searchSeq;
  const list = $('#onlineList');
  const hint = $('#onlineHint');
  list.setAttribute('aria-busy', 'true');
  renderSkeletons();
  hint.textContent = '正在搜索…';
  try {
    const result = await window.lumi.searchOnline({ query: q, source: state.onlineSource });
    if (seq !== searchSeq) return;
    if (!result?.ok || !Array.isArray(result.items)) {
      hint.classList.add('error');
      hint.textContent = result?.error ? `搜索失败 · ${result.error}` : '搜索失败，请重试';
      return;
    }
    state.onlineItems = playerUi.validTracks(result.items);
    const count = state.onlineItems.length;
    hint.textContent = count
      ? `${result.provider || '在线音乐'} · ${count} 条结果${state.onlineSource === 'itunes' ? ' · 30 秒试听' : ''}`
      : '没有找到结果，换个关键词试试';
  } catch {
    if (seq !== searchSeq) return;
    hint.classList.add('error');
    hint.textContent = '搜索失败，请检查网络后重试';
  } finally {
    if (seq === searchSeq) {
      list.setAttribute('aria-busy', 'false');
      renderOnline();
    }
  }
}

$('#onlineSubmit').onclick = doSearch;
$('#onlineSearch').addEventListener('input', resetSearch);
$('#onlineSearch').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) doSearch();
});
$$('#sourceSeg button').forEach((button) => {
  button.onclick = () => {
    state.onlineSource = button.dataset.src;
    syncOnlineSource();
    persistSoon();
    doSearch();
  };
});

// --------------------------------------------------------------- controls, titlebar drag & IPC

$('#btnPlay').onclick = toggle;
$('#dockTrackBtn').onclick = () => {
  if (state.tab === 'now' && state.current) setImmersiveOpen(true);
  else switchTab('now');
};
$('#btnNext').onclick = () => next(false);
$('#btnPrev').onclick = prev;

function cyclePlayMode() {
  const mode = PLAY_MODES[(PLAY_MODES.indexOf(activePlayMode()) + 1) % PLAY_MODES.length];
  setPlayMode(mode);
  renderToggles();
  persistSoon();
  toast({ sequence: '顺序播放', shuffle: '随机播放', one: '单曲循环' }[mode]);
}

$('#btnPlayMode').onclick = cyclePlayMode;
$('#btnLike').onclick = () => toggleTrackLike(state.current);

function shareCurrentTrack() {
  const t = state.current;
  if (!t) { toast('当前还没有在播放的歌曲'); return; }
  if (t.shareUrl) window.lumi.openExternal(t.shareUrl);
  else if (t.path) window.lumi.revealFile(t.path);
  else toast('该曲目为演示或内存音频，暂无本地路径');
}
$('#btnShare').onclick = shareCurrentTrack;

$$('[data-act]').forEach((btn) => {
  btn.onclick = () => {
    const act = btn.dataset.act;
    if (act === 'close') window.lumi.close();
    else if (act === 'min') window.lumi.minimize();
    else if (act === 'settings') switchTab(state.tab === 'settings' ? (state.prevTab || 'now') : 'settings');
    else if (act === 'max') window.lumi.toggleMax && window.lumi.toggleMax();
    else if (act === 'pin') { togglePinWindow(); }
    else if (act === 'compact') { toggleCompactMode(); }
    else if (act === 'mini') { closeOverlays(); window.lumi.enterMini(); }
  };
});

// 窗口拖动改用原生 CSS -webkit-app-region: drag（.titlebar 与 .sidebar-head），
// 彻底规避 Windows 125%/150% DPI 下 JS 轮询 setPosition 引发的窗口持续放大问题。
$('#btnSettingsSkinAuto')?.addEventListener('click', () => selectSkin('auto'));

window.lumi.onHotkey((cmd) => {
  if (cmd === 'toggle') toggle();
  else if (cmd === 'play') play();
  else if (cmd === 'pause') pause();
  else if (cmd === 'next') next(false);
  else if (cmd === 'prev') prev();
  else if (cmd === 'like') toggleTrackLike(state.current);
  else if (cmd === 'volume-up') applyVolumeDelta(0.05);
  else if (cmd === 'volume-down') applyVolumeDelta(-0.05);
  else if (cmd === 'mute-toggle') {
    // 托盘 / 桌宠 / 全局命令统一走这里，和窗口内 M 键行为一致。
    toggleMute();
    toast(state.muted ? '已静音' : `音量 ${Math.round(state.volume * 100)}%`);
  }
});

// Phase 7：桌宠滚轮调音量的回传通道。桌宠侧做 45ms 防抖，这里只负责改真实音量，
// 改完立即 publish()，让弧形音量条拿到的是"真实音量"而不是本地自增的猜测值。
if (typeof window.lumi.onVolumeStep === 'function') {
  window.lumi.onVolumeStep((payload) => {
    const delta = payload && Number(payload.delta);
    if (!Number.isFinite(delta) || delta === 0) return;
    applyVolumeDelta(delta, true);
  });
}
if (typeof window.lumi.onSetVolume === 'function') {
  window.lumi.onSetVolume((payload) => {
    if (payload && Number.isFinite(Number(payload.volume))) applyVolumeSet(payload.volume);
  });
}

const veil = document.createElement('div');
veil.className = 'drag-veil';
veil.textContent = '松手添加到资料库';
document.body.appendChild(veil);

let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; veil.classList.add('show'); });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => { e.preventDefault(); dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) veil.classList.remove('show'); });
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  veil.classList.remove('show');
  const paths = [];
  for (const f of Array.from(e.dataTransfer.files || [])) {
    const p = window.lumi.pathForFile ? window.lumi.pathForFile(f) : '';
    if (p) paths.push(p);
  }
  if (!paths.length) return;
  await importFrom(async () => {
    const files = await window.lumi.scan(paths);
    if (!files?.length) toast('没有找到可导入的音频');
    return files;
  });
});

// --------------------------------------------------------------- persistence, Media Session, Pet sync & boot

let persistTimer = 0;
let playerStateReady = false;

function savePlayerState() {
  if (!playerStateReady) return;
  clearTimeout(persistTimer);
  const result = window.lumi.saveState({
    library: state.library,
    queue: state.queue,
    volume: state.volume,
    muted: state.muted,
    lastVolume: state.lastVolume,
    shuffle: state.shuffle,
    repeat: state.repeat,
    liked: state.liked,
    likedOnline: state.likedOnline,
    tab: state.tab,
    visualMode: state.visualMode,
    libLayout: state.libLayout,
    skinMode: state.skinMode,
    onlineSource: state.onlineSource,
    navDrawerWidth: state.navDrawerWidth,
    settingsDrawerWidth: state.settingsDrawerWidth,
    lastTrackId: state.current ? state.current.id : null,
  });
  Promise.resolve(result).then((saved) => {
    if (saved === false) toast('播放器状态保存失败');
  }).catch(() => toast('播放器状态保存失败'));
}

function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(savePlayerState, 500);
}

// preload 在 beforeunload 内切换到同步 IPC，必须在本轮事件里直接提交最终快照。
window.addEventListener('beforeunload', savePlayerState);

let mediaSessionTrack;
function syncMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const session = navigator.mediaSession;
  const t = state.current;
  session.playbackState = t ? (state.playing && !audio.paused ? 'playing' : 'paused') : 'none';
  try {
    if (mediaSessionTrack !== t) {
      mediaSessionTrack = t;
      session.metadata = t ? new MediaMetadata({
        title: t.title || 'Lumi Music',
        artist: t.artist || '',
        album: t.album || '',
        artwork: t.cover ? [{ src: t.cover }] : [],
      }) : null;
    }
  } catch { session.metadata = null; }
  syncMediaSessionPosition();
}

function syncMediaSessionPosition() {
  if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
  const d = audio.duration;
  const pos = audio.currentTime || 0;
  try {
    if (!state.current || !Number.isFinite(d) || d <= 0) { navigator.mediaSession.setPositionState(); return; }
    navigator.mediaSession.setPositionState({ duration: d, playbackRate: audio.playbackRate || 1, position: Math.max(0, Math.min(d, pos)) });
  } catch {}
}

function setupMediaSession() {
  if (!('mediaSession' in navigator)) return;
  const bind = (action, handler) => { try { navigator.mediaSession.setActionHandler(action, handler); } catch {} };
  bind('play', () => play());
  bind('pause', () => pause());
  bind('previoustrack', () => prev());
  bind('nexttrack', () => next(false));
  bind('seekbackward', (details) => seekBy(-(details && details.seekOffset ? details.seekOffset : 10)));
  bind('seekforward', (details) => seekBy(details && details.seekOffset ? details.seekOffset : 10));
  bind('seekto', (details) => { if (details && Number.isFinite(details.seekTime)) seekTo(details.seekTime); });
  bind('stop', () => { pause(); seekTo(0); });
}
setupMediaSession();

function publish() {
  syncMediaSession();
  updatePetFusionCard();
  publishLyricsLine();
  if (!window.lumi || !window.lumi.publishState) return;
  window.lumi.publishState({
    playing: state.playing && !audio.paused,
    title: state.current ? state.current.title : '',
    artist: state.current ? state.current.artist : '',
    cover: state.current ? state.current.cover : '',
    beat: Number(getComputedStyle(document.body).getPropertyValue('--beat') || 0.6),
    hasTrack: !!state.current,
    muted: !!state.muted,
    // Phase 7：桌宠胸口的弧形音量条需要真实音量（含滚轮调音后的回传）。
    volume: Number(state.volume.toFixed(2)),
  });
}

setInterval(() => { if (state.current && !audio.paused) publish(); }, 1400);

// 离屏快照验证专用：注入固定 LRC 并 stub 联网桥接，让 nowplaying 快照走完整的
// 「联网歌词 → parseLrc → 同步滚动 → 来源角标」链路，不产生任何真实外网请求。
window.__lyricsSnapshot = null;

window.__snapshotLyrics = (payload) => {
  const data = payload && typeof payload === 'object' ? payload : {};
  window.__lyricsSnapshot = {
    lrc: typeof data.lrc === 'string' ? data.lrc : '',
    title: data.title || '晴天',
    artist: data.artist || '周杰伦',
    duration: Number(data.duration) || 269,
  };
  // contextBridge 暴露的 window.lumi 是只读的，覆盖方法会静默失败；
  // 这里用页面侧桥接钩子替换取词实现，快照因此完全不出网。
  window.__lyricsSnapshotBridge = {
    fetch: async (query) => ({
      ok: true,
      source: 'lrclib',
      syncedLrc: window.__lyricsSnapshot.lrc,
      reason: 'snapshot',
      query,
    }),
    aiGenerate: async () => ({
      ok: false,
      source: 'none',
      syncedLrc: '',
      reason: 'unconfigured',
    }),
  };
  state.systemSettings.lyricsAutoFetch = true;
  state.systemSettings.lyricsAiGenerate = false;
  return true;
};

// 快照探针：报告同步状态、行数、角标与「不同播放时间下的高亮行 / 轨道位移」。
window.__lyricsProbe = () => {
  const box = $('#lyricsBox');
  if (!box) return null;
  const readState = () => {
    const nodes = Array.from(box.querySelectorAll('.lyric-line'));
    const track = box.querySelector('.lyrics-track');
    const activeIdx = nodes.findIndex((node) => node.classList.contains('active'));
    return {
      activeIdx,
      activeText: activeIdx >= 0 ? nodes[activeIdx].textContent : '',
      transform: track ? track.style.transform : '',
      lineCount: nodes.length,
    };
  };
  renderLyrics(0, true);
  const atStart = readState();
  renderLyrics(90, true);
  const atNinety = readState();
  const badge = $('.lyrics-source-badge');
  // 右列常驻歌名 / 歌手 + 三段几何顺序：验证「歌名 → 歌词 → 频谱」不会因歌词出现而塌掉。
  const rect = (el) => {
    const box = el && el.getBoundingClientRect();
    return box ? { top: Math.round(box.top), height: Math.round(box.height) } : null;
  };
  const stageTitle = $('#npTitle');
  const stageArtist = $('#npArtist');
  return {
    synced: lyricsState.synced,
    source: lyricsState.source,
    lineCount: atStart.lineCount,
    activeAtStart: atStart.activeIdx,
    activeAtNinety: atNinety.activeIdx,
    activeTextAtNinety: atNinety.activeText,
    transformAtStart: atStart.transform,
    transformAtNinety: atNinety.transform,
    scrolled: atStart.transform !== atNinety.transform,
    badgeVisible: !!(badge && !badge.hidden),
    badgeText: badge ? badge.textContent : '',
    stageTitleText: stageTitle ? stageTitle.textContent : '',
    stageArtistText: stageArtist ? stageArtist.textContent : '',
    stageTitleVisible: !!(stageTitle && stageTitle.offsetHeight > 0 && stageTitle.textContent.trim()),
    stageTitleAlign: stageTitle ? getComputedStyle(stageTitle).textAlign : '',
    layout: {
      title: rect(stageTitle),
      artist: rect(stageArtist),
      lyrics: rect(box),
      spectrum: rect($('.stage-meta-panel .spectrum-card')),
    },
  };
};

window.__snapshot = async (name) => {
  const style = document.createElement('style');
  style.textContent = `*, *::before, *::after { animation-duration: 0s !important; animation-delay: 0s !important; transition-duration: 0s !important; transition-delay: 0s !important; }`;
  document.head.appendChild(style);
  setImmersiveOpen(false);
  closeCmdPalette();

  if (name === 'home') {
    setQueueOpen(false);
    switchTab('now');
    drawSpectrumFrame(false);
  } else if (name === 'nowplaying') {
    const lib = demoLibrary();
    state.library = lib;
    state.queue = lib.slice();
    state.liked = { d1: true, d2: true, d4: true, d6: true };
    const injected = window.__lyricsSnapshot;
    state.current = injected && injected.lrc
      ? {
          ...lib[3],
          id: 'snap-lyrics',
          title: injected.title,
          artist: injected.artist,
          duration: injected.duration,
          demoLyrics: undefined,
        }
      : lib[3];
    state.index = 3;
    state.playing = true;
    state.visualMode = 'vinyl';
    syncVisualModeUI();
    setQueueOpen(false);
    switchTab('now');
    renderNowPlaying();
    renderPlayIcons();
    renderQueuePanel();
    updateNavBadges();
    seekFill.style.width = '28%';
    seekKnob.style.left = '28%';
    $('#timeNow').textContent = '1:18';
    $('#timeTotal').textContent = '4:36';
    drawSpectrumFrame(true);
  } else if (name === 'search') {
    setQueueOpen(false);
    switchTab('online');
    $('#onlineSearch').value = 'Aurora';
    state.onlineItems = demoOnline();
    $('#onlineHint').textContent = 'Apple Music（30 秒试听） · 共 8 条结果，点击即播放 30 秒试听';
    renderOnline();
  } else if (name === 'library') {
    setQueueOpen(false);
    state.library = demoLibrary();
    state.libLayout = 'grid';
    switchTab('library');
    renderLibrary();
  } else if (name === 'settings') {
    setQueueOpen(false);
    state.library = demoLibrary();
    switchTab('settings');
    selectSettingsCategory('player');
  } else if (name === 'settings-system') {
    // Phase 4 验收用：滚动到「桌面常驻与系统」组，并用示例状态展示生效 / 冲突徽章。
    setQueueOpen(false);
    state.library = demoLibrary();
    switchTab('settings');
    selectSettingsCategory('system');
    applySystemStatus({
      isPackaged: false,
      isDev: true,
      notificationsSupported: true,
      settings: { ...state.systemSettings },
      shortcuts: [
        { ...SHORTCUT_PREVIEW[0], registered: true, conflict: false },
        { ...SHORTCUT_PREVIEW[1], registered: false, conflict: true, reason: 'occupied' },
        { ...SHORTCUT_PREVIEW[2], registered: true, conflict: false },
        { ...SHORTCUT_PREVIEW[3], registered: true, conflict: false },
      ],
      autoLaunch: { enabled: false, mode: 'development' },
    });
    const group = $('#settingsSystemGroup');
    if (group) {
      const content = group.closest('.content');
      if (content) {
        const delta = group.getBoundingClientRect().top - content.getBoundingClientRect().top;
        content.scrollTop = Math.max(0, content.scrollTop + delta - 120);
      } else {
        group.scrollIntoView({ block: 'start' });
      }
    }
  } else if (name === 'queue') {
    const lib = demoLibrary();
    state.library = lib;
    state.queue = lib.slice();
    state.current = lib[3];
    state.index = 3;
    state.playing = true;
    switchTab('now');
    renderNowPlaying();
    renderPlayIcons();
    setQueueOpen(true);
    drawSpectrumFrame(true);
  }

  await new Promise((r) => setTimeout(r, 60));
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  document.getAnimations().forEach((a) => { try { a.finish(); } catch {} });
  return true;
};

function demoLibrary() {
  return [
    {
      id: 'd1', kind: 'local', path: '', stream: '', title: 'Midnight Express (Tokyo)', artist: 'Nujabes & Uyama Hiroto', album: 'Modal Soul', duration: 252, cover: '', quality: 'FLAC · 24bit / 96kHz',
      demoLyrics: ['午夜山手线掠过涉谷霓虹', '雨滴敲在玻璃窗的节拍里', '萨克斯穿过湿润的站台微风', '把城市的喧嚣折成一段慢板', '下一站灯火还在远处轻轻晃动'],
    },
    {
      id: 'd2', kind: 'local', path: '', stream: '', title: '夏至的最后一班电车', artist: '落日飞车 Sunset Rollercoaster', album: 'Jinji Kikko', duration: 238, cover: '', quality: 'ALAC · 24bit / 48kHz',
      demoLyrics: ['橘红色的晚霞停在海平线边缘', '合成器像海风一样慢慢推开', '车厢里的灯亮得比黄昏更早', '我们沿着海岸听完这首慢歌', '夏天的尾声在副歌里重新亮起'],
    },
    {
      id: 'd3', kind: 'local', path: '', stream: '', title: 'Glacier Resonance', artist: 'Ólafur Arnalds', album: 're:member', duration: 214, cover: '', quality: 'FLAC · 24bit / 192kHz',
      demoLyrics: ['钢琴泛音在空旷木屋里缓缓扩散', '弦乐像冰面下流动的微光', '每一次呼吸都留下透明的回响', '寂静本身也成了旋律的一部分', '晨雾散去后只剩下清澈的和弦'],
    },
    {
      id: 'd4', kind: 'local', path: '', stream: '', title: 'Moss & Brass', artist: '坂本龙一 Ryuichi Sakamoto', album: 'Async Sessions', duration: 276, cover: '', quality: 'DSD · Master',
      demoLyrics: ['铜管与苔藓气息交织的午后房间', '木质地板记住了每一道低频震动', '时间在这里放慢到半拍的流速', '光影从百叶窗缝隙滑过琴键', '尾音落在安静而温热的空气中'],
    },
    {
      id: 'd5', kind: 'local', path: '', stream: '', title: 'Rain Over Shibuya', artist: 'Haruka Nakamura', album: 'Still Life', duration: 205, cover: '', quality: 'FLAC · 16bit / 44.1kHz',
      demoLyrics: ['细雨在巷口屋檐连成柔和的拍子', '吉他拨弦带着暖黄路灯的温度', '行人撑伞走过倒映星光的路面'],
    },
    {
      id: 'd6', kind: 'local', path: '', stream: '', title: '红霞海岸线', artist: '万能青年旅店', album: '冀西南林路行', duration: 312, cover: '', quality: 'FLAC · 24bit / 48kHz',
      demoLyrics: ['小号在远方云层间划出一道亮线', '低音贝斯像潮汐一样稳稳推进', '傍晚的风把故事带向开阔的港口'],
    },
  ];
}

function demoOnline() {
  const covers = Array.from({ length: 8 }, (_, i) => new URL(`../assets/covers/demo-${i + 1}.svg`, location.href).href);
  return Array.from({ length: 8 }).map((_, i) => ({
    id: 'demo-' + i, kind: 'online', provider: 'Apple Music 试听',
    title: ['Aurora', 'Golden Hour', 'Night Drive', 'Paper Moon', 'Blue Monday', 'Coastline', 'Satellite', 'Endless Summer'][i],
    artist: ['Nova Lane', 'Elias Park', 'Mira Vale', 'The Soft Hours', 'Juno Ray', 'Kai Mori', 'Lumi Trio', 'Aster'][i],
    album: 'Demo Session', duration: 30, cover: covers[i], stream: '',
  }));
}

// --------------------------------------------------------------- Phase 6 · 记忆与隐私
// 设置页最底部的独立分组：展示 Lumi 记住了什么，并提供导出 / 清空。
// 数据只在主进程 userData/pet-memory.json，渲染进程不直接碰文件系统。

const MEMORY_TIER_COPY = {
  newcomer: { label: '初见', hint: '初见 · 还在一点点熟悉，Lumi 说话会克制些' },
  familiar: { label: '熟络', hint: '熟络 · 已经能自然聊天，偶尔会主动搭话' },
  close: { label: '亲近', hint: '亲近 · 很熟了，Lumi 会更松弛地陪你' },
};

const memoryPanel = {
  data: null,
  open: null,
  confirming: false,
};

function memoryTierOf(affinity) {
  const value = Number(affinity);
  if (!Number.isFinite(value) || value < 35) return 'newcomer';
  if (value < 70) return 'familiar';
  return 'close';
}

function formatMemoryDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (total <= 0) return '还没有开始';
  if (total < 60) return total + ' 秒';
  const minutes = Math.round(total / 60);
  if (minutes < 60) return minutes + ' 分钟';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? hours + ' 小时 ' + rest + ' 分' : hours + ' 小时';
}

function formatMemoryHour(hour) {
  const value = Number(hour);
  if (!Number.isInteger(value) || value < 0 || value > 23) return '暂无记录';
  return String(value).padStart(2, '0') + ':00';
}

function renderMemoryTopList(selector, items, describe) {
  const root = $(selector);
  if (!root) return;
  root.innerHTML = '';
  const list = Array.isArray(items) ? items.slice(0, 5) : [];
  if (!list.length) {
    const empty = document.createElement('li');
    empty.className = 'is-empty';
    empty.textContent = '还没有听歌记录';
    root.append(empty);
    return;
  }
  list.forEach((item, index) => {
    const row = document.createElement('li');
    const rank = document.createElement('span');
    rank.className = 'memory-rank';
    rank.textContent = String(index + 1).padStart(2, '0');
    const name = document.createElement('span');
    name.className = 'memory-name';
    name.textContent = describe(item).name;
    name.title = describe(item).title || describe(item).name;
    const count = document.createElement('span');
    count.className = 'memory-count';
    count.textContent = describe(item).count;
    row.append(rank, name, count);
    root.append(row);
  });
}

function renderMemoryPanel() {
  const data = memoryPanel.data;
  if (!data) return;
  const tier = MEMORY_TIER_COPY[memoryTierOf(data.affinity)] || MEMORY_TIER_COPY.newcomer;
  const setText = (selector, text) => {
    const node = $(selector);
    if (node) node.textContent = text;
  };
  setText('#memorySeenDays', String(data.seenDays || 1) + ' 天');
  setText('#memoryFirstSeen', '第一次见面：' + (data.firstSeenDate || '—'));
  setText('#memoryListenTotal', formatMemoryDuration(data.totalListenSec));
  setText('#memoryAffinity', String(data.affinity) + ' / 100');
  setText('#memoryAffinityTier', tier.hint);
  setText('#memoryCloseHour', formatMemoryHour(data.previousCloseHour));
  if (!data.previousCloseHour && Number.isInteger(data.lastCloseHour)) {
    setText('#memoryCloseHour', formatMemoryHour(data.lastCloseHour) + '（本次）');
  }

  renderMemoryTopList('#memoryTopArtists', data.topArtists, (item) => ({
    name: item.name,
    title: item.name,
    count: String(item.count),
  }));
  renderMemoryTopList('#memoryTopTracks', data.topTracks, (item) => ({
    name: item.name,
    title: item.artist ? item.name + ' · ' + item.artist : item.name,
    count: String(item.count),
  }));

  const hint = $('#memoryFileHint');
  if (hint) {
    hint.textContent =
      '记忆文件：userData/pet-memory.json（全本地存储，不上传任何服务器）· 当前关系度 ' +
      data.affinity +
      ' / 100';
  }
}

function applyMemoryPayload(payload) {
  if (!payload || typeof payload !== 'object') return;
  if (payload.data && typeof payload.data === 'object') memoryPanel.data = payload.data;
  if (payload.open && typeof payload.open === 'object') memoryPanel.open = payload.open;
  renderMemoryPanel();
  // 常听 Top 列表同样来自这份快照：同步到「我喜欢的」里的「经常听的歌曲」分区。
  if (memoryPanel.data) syncFrequentTopTracks(memoryPanel.data.topTracks);
}

async function refreshMemoryPanel() {
  if (!window.lumi || typeof window.lumi.memoryGet !== 'function') return;
  try {
    applyMemoryPayload(await window.lumi.memoryGet());
  } catch {
    /* 记忆面板失败不能阻断播放器 */
  }
}

function setMemoryConfirm(open) {
  memoryPanel.confirming = !!open;
  const box = $('#memoryClearConfirm');
  if (box) box.hidden = !memoryPanel.confirming;
  const clearBtn = $('#btnMemoryClear');
  if (clearBtn) clearBtn.setAttribute('aria-expanded', String(memoryPanel.confirming));
}

async function exportMemory() {
  if (!window.lumi || typeof window.lumi.memoryExport !== 'function') return;
  try {
    const result = await window.lumi.memoryExport();
    if (result && result.saved) toast('记忆已导出：' + result.path);
    else if (result && result.reason === 'canceled') toast('已取消导出');
    else toast('导出失败，请重试');
  } catch {
    toast('导出失败，请重试');
  }
}

async function clearMemory() {
  if (!window.lumi || typeof window.lumi.memoryClear !== 'function') return;
  try {
    const result = await window.lumi.memoryClear();
    applyMemoryPayload(result);
    setMemoryConfirm(false);
    toast('记忆已清空，关系和听歌记录都回到初始状态');
  } catch {
    toast('清空失败，请重试');
  }
}

function bindMemoryPanel() {
  $('#btnMemoryExport')?.addEventListener('click', exportMemory);
  $('#btnMemoryClear')?.addEventListener('click', () => setMemoryConfirm(!memoryPanel.confirming));
  $('#btnMemoryClearCancel')?.addEventListener('click', () => setMemoryConfirm(false));
  $('#btnMemoryClearConfirm')?.addEventListener('click', clearMemory);
  // 进入设置页时刷新一次（不修改 switchTab，避免与并行阶段冲突）。
  document.addEventListener(
    'click',
    (event) => {
      const trigger = event.target && event.target.closest ? event.target.closest('[data-act="settings"]') : null;
      if (trigger) window.setTimeout(refreshMemoryPanel, 80);
    },
    true
  );
  if (window.lumi && typeof window.lumi.onMemoryState === 'function') {
    window.lumi.onMemoryState(applyMemoryPayload);
  }
  refreshMemoryPanel();
}

// 播放中每 30 秒增量上报：副歌听歌时长 + 当前歌手 / 曲目进入 Top5。
let memoryListenTicker = 0;
function reportMemoryListenSlice() {
  if (!window.lumi || typeof window.lumi.memoryRecord !== 'function') return;
  if (!state.current || audio.paused || !state.playing) return;
  try {
    Promise.resolve(
      window.lumi.memoryRecord({
        kind: 'listen',
        seconds: 30,
        title: state.current.title,
        artist: state.current.artist,
      })
    ).catch(() => {});
  } catch {
    /* 记忆写入失败不能影响播放 */
  }
}

function startMemoryListenReporting() {
  window.clearInterval(memoryListenTicker);
  memoryListenTicker = window.setInterval(reportMemoryListenSlice, 30000);
}

bindMemoryPanel();
startMemoryListenReporting();

(async function boot() {
  const saved = await window.lumi.loadState();
  if (saved) {
    const library = playerUi.validTracks(saved.library);
    state.library = textRepair ? textRepair.repairTracks(library) : library;
    state.volume = Number.isFinite(saved.volume) ? playerUi.clamp(saved.volume, 0, 1) : 0.85;
    state.muted = !!saved.muted;
    state.lastVolume = Number.isFinite(saved.lastVolume) ? playerUi.clamp(saved.lastVolume, 0, 1) : state.volume || 0.85;
    if (state.lastVolume <= 0) state.lastVolume = 0.85;
    if (state.muted && state.volume <= 0) state.volume = state.lastVolume;
    state.shuffle = !!saved.shuffle;
    state.repeat = Number(saved.repeat) === 2 ? 2 : 0;
    state.liked = saved.liked || {};
    state.likedOnline = playerUi.validTracks(saved.likedOnline).filter((t) => t.kind === 'online' && state.liked[t.id]);
    state.onlineSource = saved.onlineSource === 'audius' ? 'audius' : 'itunes';
    state.visualMode = saved.visualMode === 'vinyl' ? 'vinyl' : 'cover';
    state.libLayout = saved.libLayout === 'list' ? 'list' : 'grid';
    state.skinMode = saved.skinMode !== undefined && saved.skinMode !== null ? String(saved.skinMode) : 'auto';
    if (Number.isFinite(saved.navDrawerWidth) && saved.navDrawerWidth >= NAV_WIDTH_RANGE.min) {
      state.navDrawerWidth = Math.max(NAV_WIDTH_RANGE.min, Math.min(NAV_WIDTH_RANGE.max, Math.round(saved.navDrawerWidth)));
    } else {
      state.navDrawerWidth = NAV_WIDTH_RANGE.def;
    }
    if (Number.isFinite(saved.settingsDrawerWidth) && saved.settingsDrawerWidth >= SETTINGS_WIDTH_RANGE.min) {
      state.settingsDrawerWidth = Math.max(SETTINGS_WIDTH_RANGE.min, Math.min(SETTINGS_WIDTH_RANGE.max, Math.round(saved.settingsDrawerWidth)));
    } else {
      state.settingsDrawerWidth = SETTINGS_WIDTH_RANGE.def;
    }
    if (['now', 'library', 'liked', 'online', 'settings'].includes(saved.tab)) state.tab = saved.tab;
  }

  state.queue = playerUi.restoreQueue(state.library, saved?.queue);
  state.index = state.queue.findIndex((track) => track.id === saved?.lastTrackId);
  state.current = state.queue[state.index] || null;
  if (state.current) audio.src = state.current.stream;
  playerStateReady = true;
  renderSkinSwatches();
  syncOnlineSource();
  selectSettingsCategory('player');
  if (state.skinMode !== 'auto') applySkinPalette(Number(state.skinMode) || 0);
  else applySkinPalette(0);
  applyDrawerWidths();
  syncLayoutTier();
  if (window.lumi.getPinned) {
    try { state.pinned = !!(await window.lumi.getPinned()); } catch { state.pinned = false; }
  }
  syncPinUI();
  syncVisualModeUI();
  paintVolume();
  renderToggles();
  renderLibrary();
  await refreshSystemStatus();
  renderNowPlaying();
  renderPlayIcons();
  switchTab(state.tab || 'now');
  await refreshFocusState();

  syncActiveRows();
  paintSeek();
  drawSpectrumFrame(false);
  publish();
  persistSoon();
  // 离屏快照的就绪信标：boot 完成后主进程才调用 __snapshot，
  // 否则 loadState 的异步回填会把示例数据覆盖回空状态。
  window.__appReady = true;
})();
