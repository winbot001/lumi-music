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
const materialTheme = window.LumiMaterialTheme || null;
const productForms = window.LumiProductForms || null;
let voiceCapture = null;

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
  materialTheme: materialTheme ? materialTheme.select(materialTheme.DEFAULT) : null,
  productForm: productForms ? productForms.initialize('now') : null,
  activeSkinIdx: 0,
  queueOpen: false,
  immersiveOpen: false,
  pinned: false,
  isMorphing: false,
  cmdOpen: false,
  cmdIdx: 0,
  onlineSource: 'domestic',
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
    patrolEnabled: false,
    sfxEnabled: true,
    // Phase 8：联网搜索默认开启，模型原生联网参数默认关闭。
    voiceEnabled: false,
    voiceInputEnabled: false,
    companionAiEnabled: false,
    webSearchEnabled: true,
    companionNativeSearch: false,
    // Phase 9：自动联网歌词与大模型兜底歌词默认开启，与默认设置保持一致。
    lyricsAutoFetch: true,
    lyricsAiGenerate: false,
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
let islandActive = false;
let lastIslandSample = -Infinity;

const islandSwitch = $('#islandSwitch');
function renderIslandStatus({ state: mode, visible }) {
  islandActive = mode === 'active';
  islandSwitch.disabled = mode === 'unavailable';
  islandSwitch.classList.toggle('on', visible);
  islandSwitch.setAttribute('aria-pressed', String(visible));
  $('#islandHint').textContent = ({
    unavailable: '未找到 Windows 组件，请确认 lumi-island.exe 与播放器在同一目录。',
    starting: '正在启动…',
    active: '在桌面查看实时频谱、歌词和专注计时，随时切歌。',
    paused: '锁屏或全屏期间暂时隐藏，返回桌面后恢复。',
    off: '开启后可在其他窗口上方控制播放、查看歌词和专注计时。',
    failed: '悬浮条已断开，点击重试。播放器仍可正常使用。',
  })[mode];
}

if (islandSwitch && window.lumi.islandStatus) {
  const disconnected = () => renderIslandStatus({ state: 'failed', visible: false });
  window.lumi.onIslandStatus(renderIslandStatus);
  window.lumi.islandStatus().then(renderIslandStatus, disconnected);
  islandSwitch.addEventListener('click', () => {
    const show = islandSwitch.getAttribute('aria-pressed') !== 'true';
    window.lumi.setIslandVisible(show).then(renderIslandStatus, disconnected);
  });
}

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
  if (islandActive && performance.now() - lastIslandSample >= 60) {
    lastIslandSample = performance.now();
    window.lumi.publishIslandLevels(window.LumiIslandLevels(freqData, ctx.sampleRate));
  }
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

let materialRequest = 0;
const materialFields = [
  { key: 'opacity', input: '#materialOpacity', output: '#materialOpacityValue', unit: '%' },
  { key: 'blur', input: '#materialBlur', output: '#materialBlurValue', unit: 'px' },
  { key: 'edge', input: '#materialEdge', output: '#materialEdgeValue', unit: '%' },
];

function syncMaterialControls() {
  if (!materialTheme) return;
  const value = state.materialTheme;
  const root = document.documentElement;
  root.dataset.material = value.mode;
  for (const [key, token] of Object.entries(materialTheme.tokens(value))) root.style.setProperty(key, token);
  for (const button of $$('[data-material-mode]')) {
    const selected = button.dataset.materialMode === value.mode;
    button.setAttribute('aria-pressed', String(selected));
  }
  for (const { key, input, output, unit } of materialFields) {
    if ($(input)) $(input).value = String(value[key]);
    if ($(output)) $(output).textContent = value[key] + unit;
  }
  if ($('#materialStatus')) {
    const native = root.dataset.nativeMaterial === 'acrylic' && value.mode === 'crystal';
    $('#materialStatus').textContent = materialTheme.PRESETS[value.mode].label
      + (value.mode === 'crystal' ? native ? ' · 已请求系统亚克力' : ' · 可读模拟材质' : '');
  }
}

async function chooseMaterial(mode, restore = false) {
  if (!materialTheme) return;
  const root = document.documentElement;
  const request = ++materialRequest;
  state.materialTheme = restore ? materialTheme.normalize(state.materialTheme) : materialTheme.select(mode);
  delete root.dataset.nativeMaterial;
  syncMaterialControls();
  if (!restore) persistSoon();
  if (typeof window.lumi.setWindowMaterial !== 'function') return;
  try {
    const result = await window.lumi.setWindowMaterial(state.materialTheme.mode);
    if (request !== materialRequest) return;
    if (state.materialTheme.mode === 'crystal' && result?.nativeRequested === true && result.material === 'acrylic') {
      root.dataset.nativeMaterial = 'acrylic';
    }
  } catch {
    if (request !== materialRequest) return;
    delete root.dataset.nativeMaterial;
  }
  syncMaterialControls();
}

function bindMaterialControls() {
  if (!materialTheme) return;
  for (const button of $$('[data-material-mode]')) {
    button.addEventListener('click', () => chooseMaterial(button.dataset.materialMode));
  }
  $('#resetMaterial')?.addEventListener('click', () => chooseMaterial(state.materialTheme.mode));
  for (const { key, input } of materialFields) {
    $(input)?.addEventListener('input', (event) => {
      state.materialTheme = materialTheme.normalize({ ...state.materialTheme, [key]: Number(event.target.value) });
      syncMaterialControls();
      persistSoon();
    });
  }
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
  // 歌词来源（local / network），空串表示无歌词。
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

// 歌词来源角标：低调小字，只在真的拿到歌词时出现。
const LYRICS_SOURCE_LABELS = Object.freeze({
  local: '本地歌词',
  network: '联网歌词',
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
  if (!trackId || !entry?.synced || !['local','network'].includes(entry.source)) return;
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
  if (token !== lyricsReqToken || !['local','network'].includes(source) ||
      (source === 'network' && state.systemSettings.lyricsAutoFetch === false)) return;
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
    window.LumiFocusLyrics?.line(box, nodes[activeIdx], lyricsState.trackId, activeIdx, state.playing && !audio.paused);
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

  const canNetwork = state.systemSettings.lyricsAutoFetch !== false
    && ((window.__lyricsSnapshotBridge && typeof window.__lyricsSnapshotBridge.fetch === 'function')
      || (window.lumi && typeof window.lumi.lyricsFetch === 'function'));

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

  if (token !== lyricsReqToken) return;
  // Read the matching local sidecar first, even if an old network lyric was cached.
  // Ignore retired model/negative entries and do not surface network cache while disabled.
  const cached = lyricsCache.get(tid);
  if (cached && !['local','network'].includes(cached.source)) lyricsCache.delete(tid);
  if (canNetwork && state.systemSettings.lyricsAutoFetch !== false && cached?.synced && cached.source === 'network') {
    lyricsState.synced = true;
    lyricsState.lines = cached.lines;
    lyricsState.activeIdx = 0;
    setLyricsSource('network');
    renderLyrics(audio.currentTime || 0, true);
    return;
  }

  // 2) 联网检索（LRCLIB 优先，lyrics.ovh 兜底），主进程负责缓存与出网开关。
  if (canNetwork && state.systemSettings.lyricsAutoFetch !== false) {
    try {
      const result = await fetchLyricsFromBridge({
        title: t.title || '',
        artist: t.artist || '',
        duration: Number(t.duration) || 0,
      });
      if (token !== lyricsReqToken) return;
      if (state.systemSettings.lyricsAutoFetch !== false && result?.ok && result.syncedLrc && ['lrclib','lyricsovh'].includes(result.source)) {
        const parsed = parseLrc(result.syncedLrc);
        if (parsed.length) {
          applySyncedLyrics(tid, parsed, 'network', token);
          return;
        }
      }
    } catch {}
  }

  // 3) 没有找到歌词：安静回退，不生成，也不永久缓存未命中。
  if (token === lyricsReqToken) {
    lyricsState.synced = false;
    lyricsState.lines = buildFallbackLyrics(t);
    lyricsState.activeIdx = 0;
    setLyricsSource('');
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
  const cols = productForms ? productForms.balancedGridColumns(gridW, GRID_MIN_CARD, GRID_GAP, total) : Math.max(1, Math.floor((gridW + GRID_GAP) / (GRID_MIN_CARD + GRID_GAP)));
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
  count.textContent = `${entry.count} 段`;
  count.title = '听歌统计记录，不是歌曲播放次数';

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
  if (id === state.current?.id) publish();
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
  const q = ($('#libSearch')?.value || '').trim();
  return q ? state.library.filter(playerUi.createTrackSearchPredicate(q)) : state.library.slice();
}

// --------------------------------------------------------------- playback

function playTrack(track, queue, autoplay = true, recovering = false, exact = false) {
  if (!track) return false;
  if (!playerUi.hasSource(track)) {
    toast('音源不可用，请移除失效条目或重新导入');
    return false;
  }
  if(!recovering) {
    failedPlaybackTracks.clear();
    if(autoplay) beginPlaybackRun(exact);
    else finishPlaybackRun(false);
  }
  playbackIntent=autoplay;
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
  const playback = autoplay ? play(true) : undefined;
  persistSoon();
  return playback;
}

let lastPlaybackFailure = { key: '', at: 0 };
let playRequest = 0;
let playPending = false;
let playStartupTimer=null,playbackIntent=false,mediaEpoch=0,failedMediaEpoch=-1;
const failedPlaybackTracks=new Set();
// One startup receipt spans the whole recovery chain, not a failed candidate.
let playbackRun = null;
function finishPlaybackRun(ok) {
  if (!playbackRun) return;
  const run=playbackRun;playbackRun=null;run.resolve(ok===true);
}
function beginPlaybackRun(exact=false) {
  finishPlaybackRun(false);
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  playbackRun={exact,promise,resolve};
  return playbackRun;
}

function setPlayPending(pending) {
  playPending = pending;
  if(!pending&&playStartupTimer!==null){clearTimeout(playStartupTimer);playStartupTimer=null;}
  for (const button of [$('#btnPlay'), $('#immPlay')]) {
    button.setAttribute('aria-busy', String(pending));
  }
}

function loadTrackSource(track) {
  ++playRequest;++mediaEpoch;failedMediaEpoch=-1;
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
  if (code === 2) return state.current?.kind==='local'?'本地音源读取失败':'网络连接异常，请检查网络后重试';
  if(error?.name==='PlaybackTimeoutError')return '本地音源加载超时';
  if (code === 3) return '音频文件已损坏，无法解码';
  if (code === 4) return '音频格式不受支持，或文件已经损坏';
  if (error?.name === 'NotAllowedError') return '播放被系统暂时拦截，请再点一次播放';
  if (/URL safety/i.test(error?.message || '')) return '这个在线音源被系统拦截了，请换一首';
  if (error?.name === 'NotSupportedError') return '这个音源格式暂时不受支持';
  return '音源加载失败，请检查链接或文件';
}

function stopForPlaybackFailure(error) {
  if (!audio.src || !state.current || failedMediaEpoch===mediaEpoch) return;
  failedMediaEpoch=mediaEpoch;
  const failedTrack=state.current;
  const shouldSkip=playbackIntent&&!playbackRun?.exact&&playerUi.isSkippablePlaybackFailure(error,audio.error,failedTrack);
  const request=++playRequest;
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
  if(shouldSkip){
    failedPlaybackTracks.add(failedTrack.id);
    const index=playerUi.nextPlayableCandidate(state.queue,state.index,failedTrack.id,failedPlaybackTracks,{shuffle:state.shuffle,repeat:state.repeat});
    if(index>=0){
      const candidate=state.queue[index];
      setPlayPending(true);toast(`《${title}》无法播放，已跳过`);
      // The error event and rejected play promise can race; consume a source
      // epoch once and check the intent/request again before advancing.
      queueMicrotask(()=>{if(request!==playRequest||!playbackIntent||state.current!==failedTrack)return;const nextIndex=state.queue.findIndex(t=>t.id===candidate.id);if(nextIndex<0||failedPlaybackTracks.has(candidate.id)||!playerUi.hasSource(candidate)){playbackIntent=false;setPlayPending(false);finishPlaybackRun(false);toast('没有可继续播放的歌曲');return;}void playTrack(candidate,null,true,true);});
      return;
    }
    playbackIntent=false;finishPlaybackRun(false);toast('剩余队列没有可播放的歌曲，已停止');return;
  }
  playbackIntent=false;finishPlaybackRun(false);
  if (lastPlaybackFailure.key === failureKey && now - lastPlaybackFailure.at < 1500) return;
  lastPlaybackFailure = { key: failureKey, at: now };
  toast(`《${title}》无法播放：${reason}`);
}

function play(continuing = false) {
  if (!state.current) return false;
  if (!state.current.stream) {toast('音源不可用，请移除失效条目或重新导入');return false;}
  if (!continuing || !playbackRun) beginPlaybackRun();
  const run=playbackRun;
  if(!continuing){failedPlaybackTracks.clear();if(audio.error||failedMediaEpoch===mediaEpoch)loadTrackSource(state.current);}
  playbackIntent=true;
  const request = ++playRequest;
  setPlayPending(false);
  setPlayPending(true);
  if(state.current.kind==='local')playStartupTimer=setTimeout(()=>{if(request===playRequest&&playPending&&playbackIntent)stopForPlaybackFailure({name:'PlaybackTimeoutError'});},12000);
  void (async()=>{
    try {
      ensureGraph();
      if (ctx && ctx.state === 'suspended') await ctx.resume();
      if (request !== playRequest) return;
      await audio.play();
      if (request===playRequest && state.playing && !audio.paused) {
        setPlayPending(false);finishPlaybackRun(true);
      }
    } catch (err) {
      if (request !== playRequest) return;
      if (err?.name === 'AbortError') {
        playbackIntent=false;setPlayPending(false);finishPlaybackRun(false);return;
      }
      console.warn('[play] blocked', err);
      stopForPlaybackFailure(err);
    }
  })();
  return run.promise;
}

function pause() {
  finishPlaybackRun(false);
  playbackIntent=false;failedPlaybackTracks.clear();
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
      return playTrack(tracks[0], tracks);
    } else {
      toast('先添加一些音乐吧');
      switchTab('library');
    }
    return;
  }
  if (playPending || !audio.paused) return pause();
  return play();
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
      playbackIntent=false;
      audio.pause();
      state.playing = false;
      renderPlayIcons();
      publish();
      return;
    }
    idx = 0;
  }
  return playTrack(state.queue[idx]);
}

function prev() {
  if (!state.queue.length) return;
  if (audio.currentTime > 4) { audio.currentTime = 0; return; }
  let idx = state.index - 1;
  if (idx < 0) idx = state.queue.length - 1;
  return playTrack(state.queue[idx]);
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
audio.addEventListener('seeked', () => { if (lyricsState.synced) renderLyrics(audio.currentTime || 0); publish(); });
audio.addEventListener('durationchange', paintSeek);
audio.addEventListener('emptied', () => { paintSeek(); syncMediaSessionPosition(); });
audio.addEventListener('ended', () => {
  if (!audio.ended || !state.current) return;
  stopBeatDetector();
  next(true);
});
audio.addEventListener('playing', () => {
  if (audio.paused || !playbackIntent) return;
  setPlayPending(false);
  state.playing = true;
  finishPlaybackRun(true);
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
let focusMuteOwned = false;
function paintVolume() {
  // Any real unmute (button, slider, explicit volume command) relinquishes focus ownership.
  if (!state.muted) focusMuteOwned = false;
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
// Internal focus commands never touch volume or lastVolume and only release
// the temporary flag they actually acquired, not a manual/pre-existing mute.
function setFocusMute(muted) {
  if (muted) {
    if (state.muted) return;
    focusMuteOwned = true;
    state.muted = true;
  } else {
    if (!focusMuteOwned) return;
    focusMuteOwned = false;
    state.muted = false;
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

let compactIntent = null;
let expandedNarrowWidth = null;
function compactActionTarget() {
  if (compactIntent) return compactIntent === 'compact' ? 'wide' : 'compact';
  if (expandedNarrowWidth !== null && window.innerWidth !== expandedNarrowWidth) expandedNarrowWidth = null;
  return isWideLayout() || expandedNarrowWidth !== null ? 'compact' : 'wide';
}
function syncCompactToggle() {
  const target = compactActionTarget();
  const compactBtn = $('#btnCompact');
  if (compactBtn) {
    compactBtn.classList.toggle('active', target === 'wide');
    compactBtn.title = target === 'compact' ? '切换到紧凑迷你窗' : '切换回宽屏窗口';
  }
  const compactVal = $('#settingsCompactVal');
  if (compactVal) compactVal.textContent = target === 'compact' ? '切到迷你窗' : '切到宽屏';
}

function syncScrim() {
  const navOpen = !isWideLayout() && $('#navMenu').classList.contains('open');
  $('#menuScrim').classList.toggle('show', navOpen || state.queueOpen);
}

function syncLayoutTier() {
  const wide = isWideLayout();
  const nav = $('#navMenu');
  syncCompactToggle();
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
  const previousLyricsFetch = state.systemSettings.lyricsAutoFetch;
  if (status.settings) state.systemSettings = { ...state.systemSettings, ...status.settings, lyricsAiGenerate:false };
  if (previousLyricsFetch !== state.systemSettings.lyricsAutoFetch && state.current) void loadTrackLyrics(state.current);
  if (!state.systemSettings.voiceInputEnabled) voiceCapture?.cancel('disabled');
  if (Array.isArray(status.shortcuts)) state.shortcutStatuses = status.shortcuts;
  // Phase 7：歌词窗 / 在场守卫 / 可选模型对话的真实状态都在同一份 status 里。
  if (status.lyrics) applyLyricsState(status.lyrics);
  if (status.presence) renderPresenceStatus(status.presence);
  if (status.companion) renderCompanionStatus(status.companion);
  refreshVoiceProvider();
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
  if (!(key in state.systemSettings) || key === 'lyricsAiGenerate') return;
  state.systemSettings = { ...state.systemSettings, [key]: !state.systemSettings[key] };
  if (key==='lyricsAutoFetch' && !state.systemSettings[key] && state.current) void loadTrackLyrics(state.current);
  syncSystemSettingsUI();
  try {
    // 配置统一走 state:save 持久化；主进程收到 settings patch 后即时重算快捷键 / 托盘 / 自启。
    await window.lumi.saveState({ settings: { [key]: state.systemSettings[key] } });
    await refreshSystemStatus();
    if (key==='lyricsAutoFetch' && state.systemSettings[key] && state.current) void loadTrackLyrics(state.current);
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
    sfxEnabled: state.systemSettings.sfxEnabled ? '已开启轻拟声音效' : '已关闭轻拟声音效',
    lyricsAutoFetch: state.systemSettings.lyricsAutoFetch ? '已开启自动联网歌词' : '已关闭自动联网歌词',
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
  lastQuestionDisplay: '',
  chatMeta:null,
  chatLoading:false,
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
  { id: 'kimi', label: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', altModels: ['moonshot-v1-8k', 'moonshot-v1-32k'], requiresApiKey: true },
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', altModels: ['gpt-4o-mini', 'gpt-4o'], requiresApiKey: true },
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3.1:8b', altModels: ['llama3.1:8b'], requiresApiKey: false },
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
      ? '语音朗读已开启。免打扰、专注或深夜时保持静默。'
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
  const body = $('#companionTimeline');
  if (phase7.cardOpen) $('#companionLatest').hidden = atCompanionEnd(body);
}

let eyePanelEpoch=0,eyeOcrEpoch=0,eyeOcrToken=null,eyeOcrExpiry=0,eyeOcrTimer=null;
const eyeCapture=window.LumiEyes?window.LumiEyes.createOneShot({
  authorize:id=>window.lumi.eyesAuthorize(id),
  getDisplayMedia:constraints=>navigator.mediaDevices.getDisplayMedia(constraints),
  frame:window.LumiEyes.captureFrame,
  revoke:token=>window.lumi.eyesRelease(token),
}):null;
let ocrAnalysisEpoch=0,ocrAnalysisId=null,ocrAnalysisBusy=false,ocrSelectedText='';
function resetOcrAnalysis(hide=false){
  ocrAnalysisEpoch++;ocrAnalysisId=null;ocrAnalysisBusy=false;
  $('#agentOcrReview').hidden=true;$('#agentOcrResult').hidden=true;$('#agentOcrReviewedText').value='';$('#agentOcrReviewedQuestion').value='';$('#agentOcrDestination').textContent='';$('#agentOcrAnswer').value='';$('#agentOcrAnalysisStatus').textContent='';$('#agentOcrSend').disabled=false;
  if(hide){$('#agentOcrAnalysis').hidden=true;$('#agentOcrQuestion').value='';ocrSelectedText='';}
  try{void window.lumi.eyesOcrAnalysisCancel?.().catch(()=>{});}catch{}
}
function captureOcrSelection(){const selection=window.getSelection(),node=$('#agentEyesOcrText');ocrSelectedText=selection&&node.contains(selection.anchorNode)&&node.contains(selection.focusNode)?selection.toString():'';}
async function reviewOcrAnalysis(mode){
  if(!eyeOcrToken||Date.now()>=eyeOcrExpiry||$('#agentOcrAnalysis').hidden)return;
  const selection=ocrSelectedText;resetOcrAnalysis();const epoch=ocrAnalysisEpoch;
  if(mode==='selection'&&!selection.trim()){$('#agentOcrAnalysisStatus').textContent='请先在识别结果中选中文字，或选择分析全部。';return;}
  try{const r=await window.lumi.eyesOcrAnalysisPrepare({token:eyeOcrToken,mode,text:selection,question:$('#agentOcrQuestion').value});if(epoch!==ocrAnalysisEpoch)return;
    if(!r?.ok){$('#agentOcrAnalysisStatus').textContent=r?.reason==='sensitive'?'可能含私人信息或凭据，请选择不含敏感信息的文字和问题。':r?.reason==='unconfigured'?'请先配置可用的 HTTPS 文字模型。':'文字预览失效，请重新选择或截图。';return;}
    ocrAnalysisId=r.id;$('#agentOcrDestination').textContent='发送至 '+r.origin+' · '+r.model+'。仅发送以下文字和问题；不发送截图、窗口标题、聊天历史或其它上下文。有效期 60 秒，请核查私人信息。';
    $('#agentOcrReviewedText').value=r.text;$('#agentOcrReviewedQuestion').value=r.question;$('#agentOcrReview').hidden=false;
  }catch{if(epoch===ocrAnalysisEpoch)$('#agentOcrAnalysisStatus').textContent='无法生成发送预览。';}
}
async function sendOcrAnalysis(){
  if(!ocrAnalysisId||ocrAnalysisBusy||$('#agentOcrReview').hidden)return;
  const id=ocrAnalysisId,epoch=ocrAnalysisEpoch;ocrAnalysisId=null;ocrAnalysisBusy=true;$('#agentOcrSend').disabled=true;$('#agentOcrAnalysisStatus').textContent='正在分析本次授权的文字…';
  try{const r=await window.lumi.eyesOcrAnalysisSend(id);if(epoch!==ocrAnalysisEpoch)return;
    $('#agentOcrReview').hidden=true;$('#agentOcrReviewedText').value='';$('#agentOcrReviewedQuestion').value='';$('#agentOcrDestination').textContent='';
    if(r?.ok){$('#agentOcrAnswer').value=r.text;$('#agentOcrResult').hidden=false;$('#agentOcrAnalysisStatus').textContent='分析完成。建议不会自动执行或保存。';}
    else $('#agentOcrAnalysisStatus').textContent='分析未完成或预览已失效，不会自动重试。';
  }catch{if(epoch===ocrAnalysisEpoch)$('#agentOcrAnalysisStatus').textContent='分析未完成，不会自动重试。';}
  finally{if(epoch===ocrAnalysisEpoch){ocrAnalysisBusy=false;$('#agentOcrSend').disabled=false;$('#agentOcrReview').hidden=true;$('#agentOcrReviewedText').value='';$('#agentOcrReviewedQuestion').value='';$('#agentOcrDestination').textContent='';}}
}
function clearEyeOcr(){
  resetOcrAnalysis(true);
  eyeOcrEpoch++;eyeOcrToken=null;eyeOcrExpiry=0;clearTimeout(eyeOcrTimer);eyeOcrTimer=null;
  window.LumiAgentMotion?.scan(false);
  const panel=$('#agentEyesOcrPanel'),text=$('#agentEyesOcrText'),status=$('#agentEyesOcrStatus'),btn=$('#agentEyesOcr');
  if(panel)panel.hidden=true;if(text){text.textContent='';text.hidden=true;}if(status)status.textContent='仅本机识别当前预览，不上传或存入聊天。每张截图识别一次；换语言请重新截取。';if(btn)btn.disabled=true;
  const copy=$('#agentEyesOcrCopy'),clear=$('#agentEyesOcrClear');if(copy)copy.hidden=true;if(clear)clear.hidden=true;
  try{void window.lumi.eyesOcrClear?.().catch(()=>{});}catch{}
}
function showEyeOcr(token){
  if(typeof token!=='string'||!token||!window.lumi.eyesOcr)return;
  eyeOcrToken=token;eyeOcrExpiry=Date.now()+120000;$('#agentEyesOcrPanel').hidden=false;$('#agentEyesOcr').disabled=false;
  const epoch=eyeOcrEpoch;eyeOcrTimer=window.setTimeout(()=>{if(eyeOcrEpoch===epoch)clearEyeOcr();},120000);
}
async function recognizeEyePreview(){
  const img=$('#agentEyesPreview'),button=$('#agentEyesOcr'),status=$('#agentEyesOcrStatus'),text=$('#agentEyesOcrText');
  if(img.hidden||button.disabled||!eyeOcrToken||Date.now()>=eyeOcrExpiry){clearEyeOcr();return;}
  const token=eyeOcrToken,epoch=eyeOcrEpoch;button.disabled=true;$('#agentEyesOcrLang').disabled=true;status.textContent='正在本机识别文字…';text.hidden=true;text.textContent='';
  window.LumiAgentMotion?.scan(true);
  try{const result=await window.lumi.eyesOcr({token,image:img.src,language:$('#agentEyesOcrLang').value});if(epoch!==eyeOcrEpoch||token!==eyeOcrToken)return;
    if(result?.ok){text.textContent=result.text||'';text.hidden=!result.text?.trim();status.textContent=result.text?.trim()?'本机文字识别完成'+(result.truncated?'（结果已截取）':'')+'。请核对文字；没有执行或上传。':'未识别到文字。';$('#agentEyesOcrCopy').hidden=!result.text?.trim();$('#agentEyesOcrClear').hidden=false;$('#agentOcrAnalysis').hidden=!result.text?.trim();}
    else{status.textContent=result?.reason==='language-unavailable'?'此语言的本机识别引擎不可用。':'本地识别未完成，请重新截取窗口后再试。';$('#agentEyesOcrClear').hidden=false;}
  }catch{if(epoch===eyeOcrEpoch)status.textContent='本地识别未完成，请重新截取后再试。';}
  finally{if(epoch===eyeOcrEpoch){$('#agentEyesOcrLang').disabled=false;window.LumiAgentMotion?.scan(false);}}
}
async function copyEyeOcr(){if(!eyeOcrToken||Date.now()>=eyeOcrExpiry)return;const epoch=eyeOcrEpoch;try{const r=await window.lumi.eyesOcrCopy(eyeOcrToken);if(epoch===eyeOcrEpoch)$('#agentEyesOcrStatus').textContent=r?.ok?'已复制到本机剪贴板。':'未复制：结果已过期或不可用。';}catch{if(epoch===eyeOcrEpoch)$('#agentEyesOcrStatus').textContent='复制未完成。';}}
function closeEyesPanel(){
  clearEyeOcr();
  eyePanelEpoch++;eyeCapture?.cancel();renderEyeTabs();
  const panel=$('#companionEyesPanel'),img=$('#agentEyesPreview');
  if(panel)panel.hidden=true;if(img){img.hidden=true;img.removeAttribute('src');}
  const analyze=$('#agentEyesAnalyze'),answer=$('#agentEyesAnswer'),question=$('#agentEyesQuestion');
  if(analyze)analyze.disabled=true;if(answer)answer.textContent='';if(question)question.value='';
  const body=$('#companionCardBody'),copy=$('#companionCopy');if(body)body.hidden=false;if(copy)copy.disabled=false; if(phase7.lastQuestion){$('#companionQuestion').textContent=phase7.lastQuestionDisplay||phase7.lastQuestion;}else{syncCompanionVisibility();}
}
async function showEyesPanel(){
  if(phase7.sending||!eyeCapture)return;
  closeEyesPanel();openCompanionBar();openCompanionCard();renderAgentControls(null);
  setCompanionCardState({badge:'本地窗口观察',phase:''});
  $('#companionWelcome').hidden=true; $('#companionCurrent').hidden=false; $('#companionQuestion').textContent='选择一个窗口后截取一帧';
  $('#companionCardBody').hidden=true;$('#companionCopy').disabled=true;
  const panel=$('#companionEyesPanel'),status=$('#agentEyesStatus'),select=$('#agentEyesSelect'),capture=$('#agentEyesCapture');
  const epoch=++eyePanelEpoch;
  panel.hidden=false;select.disabled=false;status.textContent='正在列出可观察的窗口标题…';select.replaceChildren();capture.disabled=true;
  $('#agentEyesInspect').disabled=true;$('#agentEyesFocus').disabled=true;
  try{
    const result=await window.lumi.eyesList();if(epoch!==eyePanelEpoch)return;
    if(!result?.ok)throw new Error('unavailable');
    const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='请选择一个窗口';select.append(placeholder);
    for(const item of result.windows){const option=document.createElement('option');option.value=item.id;option.textContent=item.name;select.append(option);}
    status.textContent=result.windows.length?'只截取所选窗口的一帧；不录音、不持续录屏。':'没有可观察窗口。';
  }catch{if(epoch===eyePanelEpoch)status.textContent='无法列出窗口，请检查系统权限后重试。';}
}
async function captureSelectedWindow(){
  const select=$('#agentEyesSelect'),button=$('#agentEyesCapture'),status=$('#agentEyesStatus'),img=$('#agentEyesPreview'),analyze=$('#agentEyesAnalyze');
  if(!eyeCapture||button.disabled||!select.value)return;
  clearEyeOcr();$('#agentEyesOcrLang').disabled=false;
  const epoch=eyePanelEpoch;button.disabled=true;analyze.disabled=true;select.disabled=true;renderEyeTabs();
  status.textContent='正在截取所选窗口的一帧…';
  const result=await eyeCapture.capture(select.value);if(epoch!==eyePanelEpoch)return;select.disabled=false;
  if(!result.ok){status.textContent='无法获取窗口画面。请重新选择并确认系统允许捕获。';return;}
  img.src=result.preview;img.alt='所选窗口的一次性本地截图';img.hidden=false;analyze.disabled=false;showEyeOcr(result.previewToken);
  status.textContent='已截取一帧，采集停止。仅本地预览，未保存或上传。';
}
function renderEyeCheckboxes(controls=[]){
  const group=$('#agentEyesCheckboxGroup'),select=$('#agentEyesCheckboxes'),target=$('#agentEyesCheckboxTarget'),button=$('#agentEyesCheckboxSet');if(!group||!select||!target||!button)return;
  select.replaceChildren();select.disabled=false;target.disabled=false;target.value='';button.disabled=true;
  const valid=controls.filter(c=>c.kind==='CheckBox'&&c.toggleable===true&&c.enabled&&typeof c.controlId==='string'&&typeof c.checked==='boolean'&&controls.filter(x=>x.kind==='CheckBox'&&String(x.name).toLowerCase()===String(c.name).toLowerCase()).length===1);
  group.hidden=!valid.length;if(!valid.length)return;
  const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='选择显示选项';select.append(placeholder);
  for(const c of valid){const opt=document.createElement('option');opt.value=c.controlId;opt.textContent=c.name+(c.checked?'（已开启）':'（已关闭）');select.append(opt);}
}
function updateEyeCheckboxButton(){const target=$('#agentEyesCheckboxTarget').value;$('#agentEyesCheckboxSet').disabled=!$('#agentEyesCheckboxes').value||!['on','off'].includes(target);}
async function setEyeCheckbox(){
  const select=$('#agentEyesSelect'),box=$('#agentEyesCheckboxes'),target=$('#agentEyesCheckboxTarget'),button=$('#agentEyesCheckboxSet'),status=$('#agentEyesStatus');
  if(button.disabled||!select.value||!box.value||!['on','off'].includes(target.value))return;
  const epoch=eyePanelEpoch,desired=target.value==='on';button.disabled=true;select.disabled=true;box.disabled=true;target.disabled=true;
  status.textContent='等待确认显示选项的目标状态…';
  try{const r=await window.lumi.eyesSetCheckbox({id:select.value,controlId:box.value,desired});if(epoch!==eyePanelEpoch)return;
    status.textContent=r?.ok===true&&r.checked===desired?'已读回确认：显示选项'+(desired?'开启':'关闭')+'。请刷新观察。':'未确认选项状态，请重新读取；未自动重试。';
    clearEyeOcr();$('#agentEyesPreview').hidden=true;$('#agentEyesPreview').removeAttribute('src');$('#agentEyesAnalyze').disabled=true;
  }catch{if(epoch===eyePanelEpoch)status.textContent='未确认选项状态，请重新读取。';}
  finally{if(epoch===eyePanelEpoch){select.disabled=false;box.disabled=false;target.disabled=false;renderEyeTabs();}}
}
function renderEyeTabs(controls=[]){
  renderEyeCheckboxes(controls);
  const group=$('#agentEyesTabsGroup'),select=$('#agentEyesTabs'),button=$('#agentEyesTabSelect');
  if(!group||!select||!button)return;
  select.replaceChildren();button.disabled=true;
  const valid=controls.filter(c=>c.kind==='TabItem'&&c.selectable&&c.enabled&&typeof c.controlId==='string');
  group.hidden=!valid.length;
  if(!valid.length)return;
  const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='选择可切换的页签';select.append(placeholder);
  for(const tab of valid){const opt=document.createElement('option');opt.value=tab.controlId;opt.textContent=tab.name+(tab.selected?'（当前）':'');select.append(opt);}
}
async function selectEyeTab(){
  const id=$('#agentEyesSelect').value,controlId=$('#agentEyesTabs').value,button=$('#agentEyesTabSelect'),status=$('#agentEyesStatus');
  if(!id||!controlId||button.disabled)return;
  const epoch=eyePanelEpoch;button.disabled=true;
  status.textContent='等待你确认切换所选页签…';
  try{
    const r=await window.lumi.eyesSelectTab({id,controlId});if(epoch!==eyePanelEpoch)return;
    status.textContent=r?.ok?'已核对该页签确实选中，请重新选择窗口刷新观察。':'未确认页签切换，请重新读取控件。';
    clearEyeOcr();$('#agentEyesPreview').hidden=true;$('#agentEyesPreview').removeAttribute('src');$('#agentEyesAnalyze').disabled=true;
  }catch{if(epoch===eyePanelEpoch)status.textContent='页签切换不可用。';}
  finally{if(epoch===eyePanelEpoch)renderEyeTabs();}
}

async function operateSelectedWindow(mode){
  const select=$('#agentEyesSelect'),status=$('#agentEyesStatus'),answer=$('#agentEyesAnswer');
  const button=mode==='focus'?$('#agentEyesFocus'):$('#agentEyesInspect');
  if(!select.value||button.disabled)return;
  const epoch=eyePanelEpoch;button.disabled=true;select.disabled=true;renderEyeTabs();
  status.textContent=mode==='focus'?'正在核对并切换所选窗口…':'正在读取所选窗口的控件标题（仅本地）…';
  try{
    const r=await (mode==='focus'?window.lumi.eyesFocus(select.value):window.lumi.eyesInspect(select.value));
    if(epoch!==eyePanelEpoch)return;
    if(r?.ok){
      status.textContent=mode==='focus'?'已核对所选窗口位于前台。':r.reason==='no-supported-controls'?'所选窗口未暴露支持的控件标题，未执行任何控件动作。':r.diagnostics?.truncated||r.diagnostics?.readErrors||r.diagnostics?.walkErrors?'已读取部分控件标题；受限或达到扫描上限。':'已读取有限控件标题，不包含输入文字或密码。';
      if(mode==='inspect')answer.textContent=r.controls.map(c=>c.kind+'：'+c.name+(c.enabled?'':'（不可用）')).join('\n')||'所选应用没有暴露可读取的控件标题。';
      if(mode==='inspect')renderEyeTabs(r.controls);
    }else status.textContent='未确认窗口操作完成，请重新选择窗口或检查系统权限。';
  }catch{if(epoch===eyePanelEpoch)status.textContent='窗口操作不可用。';}
  finally{if(epoch===eyePanelEpoch){button.disabled=false;select.disabled=false;}}
}

async function analyzeSelectedWindow(){
  const img=$('#agentEyesPreview'),button=$('#agentEyesAnalyze'),status=$('#agentEyesStatus'),answer=$('#agentEyesAnswer');
  if(img.hidden||button.disabled||typeof window.lumi.eyesAnalyze!=='function')return;
  const epoch=eyePanelEpoch;button.disabled=true;status.textContent='等待你确认截图发送目的地…';answer.textContent='';
  try{
    const result=await window.lumi.eyesAnalyze({image:img.src,question:$('#agentEyesQuestion').value});
    if(epoch!==eyePanelEpoch)return;
    answer.textContent=result?.ok?result.text:'未分析截图：'+(result?.message||'服务不可用');
    status.textContent=result?.ok?'已返回分析；未执行任何操作。':'未得到分析结果。';
  }catch{if(epoch===eyePanelEpoch)status.textContent='分析暂不可用。';}
  finally{if(epoch===eyePanelEpoch)button.disabled=false;}
}

function renderAgentControls(result) {
  const wrap=$('#companionAgentControls');
  if(!wrap)return;
  wrap.replaceChildren();
  const plan=result?.plan, routine=result?.routineProposal, watch=result?.watchProposal, fileWatch=result?.fileWatchProposal,metricWatch=result?.metricWatchProposal,dailyCap=result?.dailyCapProposal;
  const id=plan?.state==='awaiting-confirmation'?plan.id:routine?.id||watch?.id||fileWatch?.id||metricWatch?.id||dailyCap?.id;
  const button=(label,command,primary=false)=>{
    const b=document.createElement('button');b.type='button';b.className='companion-card-action agent-confirm-action'+(primary?' agent-confirm-primary':'');
    b.textContent=label;b.addEventListener('click',()=>{if(!phase7.sending)submitCompanionText(command,label);});
    return b;
  };
  if(result?.route==='local-music-search'){
    for(const item of (result.musicChoices||[]).slice(0,8)){if(Number.isInteger(item.index)&&/^[a-f0-9]{32}$/.test(item.token))wrap.append(button('播放 '+item.index+' · '+item.title+(item.artist?' / '+item.artist:'')+(item.source==='已连接曲库'?'（网络曲库）':''),'点播候选 '+item.index+' '+item.token));}
    for(const row of window.LumiMusicSearch.pageResults(result.musicResults)){const b=document.createElement('button');b.type='button';b.className='companion-card-action music-source-result';b.textContent=row.source+' · '+row.title;b.title='打开公开曲目网页（非 Lumi 音源）';b.onclick=()=>window.lumi.openExternal(row.url);wrap.append(b);}
    for(const link of window.LumiMusicSearch.links(result.musicQuery)){const b=document.createElement('button');b.type='button';b.className='companion-card-action';b.textContent='前往 '+link.label;b.title='在外部网页搜索（不直接播放）';b.onclick=()=>window.lumi.openExternal(link.url);wrap.append(b);}
    wrap.hidden=wrap.children.length===0;return;
  }
  if(typeof id==='string'&&/^[a-z0-9-]{1,40}$/i.test(id)){
    wrap.hidden=false;
    const isPlan=plan?.state==='awaiting-confirmation';
    wrap.append(button(isPlan?'确认并依次执行':dailyCap?'授权每日音量上限':metricWatch?'确认条件监控':fileWatch?'确认文件监控':watch?'确认网页监控':'确认定时检查',(isPlan?'确认计划 ':dailyCap?'确认定时音量 ':metricWatch?'确认条件监控 ':fileWatch?'确认文件监控 ':watch?'确认网页监控 ':'确认定时检查 ')+id,true),button('取消',isPlan?'取消计划':dailyCap?'取消待确认定时音量':metricWatch?'取消待确认条件监控':fileWatch?'取消待确认文件监控':watch?'取消待确认监控':'取消待确认检查'));
    if(isPlan&&plan.canRemoveStep===true&&Array.isArray(plan.steps)){
      const details=document.createElement('details');details.className='agent-plan-edit';
      const summary=document.createElement('summary');summary.textContent='调整步骤（重新确认）';details.append(summary);
      for(const [i,step] of plan.steps.entries()){
        const remove=button('移除第 '+(i+1)+' 步','移除计划 '+id+' 第 '+(i+1)+' 步');
        remove.title=step.label;remove.setAttribute('aria-label','移除第 '+(i+1)+' 步：'+step.label);details.append(remove);
      }
      wrap.append(details);
    }
    return;
  }
  if(typeof result?.memorySuggestion?.id==='string'&&/^[a-z0-9-]{1,40}$/i.test(result.memorySuggestion.id)){const save=button('记住这条偏好','确认偏好 '+result.memorySuggestion.id);save.title='仅本地保存：'+String(result.memorySuggestion.text||'');wrap.append(save);}
  if(plan?.canResume===true)wrap.append(button('继续剩余步骤','继续计划',true));
  if(result?.workflow?.state==='ready-analysis')wrap.append(button('继续工作流（分析需授权）','继续工作流',true),button('取消工作流','取消工作流'));
  if(result?.workflow?.state==='blocked-read')wrap.append(button('重新预览读取阶段','继续工作流',true),button('取消工作流','取消工作流'));
  const completed=plan?.state==='completed'?(plan.receipts||[]).filter(r=>r.status==='completed').map(r=>r.tool):[];
  if(completed.some(x=>['file-read','file-follow'].includes(x)))wrap.append(button('分析已读文件（需确认发送）','分析当前文件'));
  if(completed.some(x=>['web-read','web-follow','web-links'].includes(x)))wrap.append(button('查看网页链接','查看当前网页链接'),button('分析已读网页（需确认发送）','分析当前网页'));
  if(completed.some(x=>['file-edit','file-undo'].includes(x)))wrap.append(button('查看撤销记录','查看文件撤销记录'));
  if(completed.includes('file-search')&&!result?.fileSearchChoices?.length)wrap.append(button('查看搜索结果','查看搜索结果'));
  if(result?.fileSearchChoices?.length>4)wrap.append(button('查看全部搜索结果','查看搜索结果'));
  for(const item of (Array.isArray(result?.fileSearchChoices)?result.fileSearchChoices:[]).slice(0,4)){
    if(Number.isInteger(item.index)&&item.index>=1&&item.index<=10&&/^[a-z0-9-]{1,80}$/i.test(item.token))wrap.append(button('预览文件 '+item.index,'读取搜索结果 '+item.index+' '+item.token));
  }  for(const link of (Array.isArray(result?.webLinkChoices)?result.webLinkChoices:[]).slice(0,4)){
    if(Number.isInteger(link.index)&&link.index>=1&&link.index<=12)wrap.append(button('预览链接 '+link.index,'读取第 '+link.index+' 个网页链接'));
  }
  // Keep optional next steps and search shortcuts out of the default message flow.
  if(wrap.children.length>1 && !result?.workflow){const detail=document.createElement('details');detail.className='companion-source-details';const summary=document.createElement('summary');summary.className='companion-sources-title';summary.textContent=result?.fileSearchChoices?.length||result?.webLinkChoices?.length?'搜索结果操作':'更多操作';detail.append(summary,...Array.from(wrap.children));wrap.append(detail);}
  wrap.hidden=wrap.children.length===0;
}
function renderCompanionBody(raw, follow = false) {
  const answer = $('#companionCardBody');
  const body = $('#companionTimeline');
  const top = body.scrollTop;
  const clean = stripCompanionMarkers(raw);
  if (['full-agent-plan','local-habits','local-routine','local-memory-search','local-data-analysis','local-web-watch','local-file-watch','local-metric-watch','local-daily-cap','local-plan-preset'].includes(phase7.lastResult?.route)) {
    const plain=document.createElement('div');plain.className='agent-receipt-text';plain.textContent=String(raw||'');answer.replaceChildren(plain);
  } else if (clean.trim()) {
    answer.replaceChildren(buildCompanionMarkdown(clean));
  } else {
    const empty = document.createElement('p');
    empty.className = 'companion-empty';
    empty.textContent = phase7.sending ? '' : '还没有回答';
    answer.replaceChildren(empty);
  }
  body.scrollTop = follow ? body.scrollHeight : top;
  updateCompanionLatest();
}

function renderCompanionSources(sources, wrap = $('#companionSources')) {
  if (!wrap) return 0;
  const list = Array.isArray(sources) ? sources.filter((item) => item && companionSafeUrl(item.url)) : [];
  wrap.textContent = '';
  if (!list.length) {
    wrap.hidden = true;
    return 0;
  }
  const details = document.createElement('details'); details.className = 'companion-source-details';
  const title = document.createElement('summary'); title.className = 'companion-sources-title';
  title.textContent = `来源 · ${list.length} 条`;
  const chips = document.createElement('div');
  chips.className = 'companion-source-chips';
  for (const item of list) {
    const href = companionSafeUrl(item.url);
    const button = document.createElement('a'); button.href = href; button.dataset.external = href; button.className = 'companion-source-chip';
    button.title = String(item.title || '').slice(0, 120) + '\n' + href;
    const name = document.createElement('b');
    name.textContent = String(item.title || companionDomain(href) || '网页').slice(0, 60);
    const domain = document.createElement('small');
    domain.textContent = companionDomain(href);
    button.appendChild(name);
    button.appendChild(domain);

    chips.appendChild(button);
  }
  details.appendChild(title);
  details.appendChild(chips); wrap.appendChild(details);
  wrap.hidden = false;
  wrap.scrollTop = 0;
  return list.length;
}

function setCompanionCardState(options) {
  const config = options && typeof options === 'object' ? options : {};
  window.LumiAgentMotion?.phase(config.motion, config.progress);
  const badge = $('#companionCardBadge');
  const phase = $('#companionCardPhase');
  if (badge && typeof config.badge === 'string') badge.textContent = badge.title = config.badge;
  if (phase) {
    phase.textContent = typeof config.phase === 'string' ? config.phase : '';
    phase.classList.toggle('is-live', !!config.phaseLive);
  }
}

function archiveCompanionTurn() {
  if (!phase7.lastQuestion) return;
  const history = $('#companionHistory');
  const turn = document.createElement('article'); turn.className = 'companion-turn';
  const question = document.createElement('div'); question.className = 'companion-question';
  const text = document.createElement('span'); text.textContent = phase7.lastQuestionDisplay || phase7.lastQuestion;
  question.append(text); turn.append(question);
  const answer = $('#companionCardBody').cloneNode(true); answer.removeAttribute('id'); answer.removeAttribute('tabindex'); answer.removeAttribute('aria-busy'); answer.hidden = false; turn.append(answer);
  const sources = $('#companionSources').cloneNode(true); sources.removeAttribute('id'); sources.querySelectorAll('details').forEach(d=>d.open=false); turn.append(sources);
  if (phase7.cardNotice?.message) {
    const note = document.createElement('p'); note.className = 'companion-archived-note'; note.textContent = phase7.cardNotice.message; turn.append(note);
  }
  // Never archive executable approval or search-choice buttons.
  history.append(turn);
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

function updateChatSessionControls(){const blocked=phase7.sending||phase7.clearing||!!voiceCapture?.busy();for(const id of ['#companionSessionSelect','#companionSessionSave','#companionSessionDelete','#companionSessionResume']){const el=$(id);if(el)el.disabled=blocked||!phase7.chatMeta;}}
function setCompanionSending(sending) {
  phase7.sending = !!sending;
  $('#companionNewChat').disabled = sending || phase7.clearing;updateChatSessionControls();
  $('#companionCardBody').setAttribute('aria-busy', String(sending));
  const button = $('#companionSend');
  if (button) {
    button.disabled = phase7.clearing || !!voiceCapture?.busy();
    button.textContent = sending ? '停止' : '发送';
    button.classList.toggle('is-stop', !!sending);
    button.title = sending ? '停止生成（Esc 关闭对话视图）' : '发送（Enter）';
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
    const body = $('#companionTimeline');
    renderCompanionBody(phase7.streamRaw, atCompanionEnd(body));
  });
}

function syncCompanionVisibility(){const current=!!phase7.lastQuestion;$('#companionWelcome').hidden=current||$('#companionHistory').children.length>0;$('#companionCurrent').hidden=!current;}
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
  openCompanionCard();
  if (phase7.sending) scheduleCompanionRender();
  syncCompanionVisibility();if(!phase7.chatMeta&&!phase7.chatLoading)void initChatSessions();if (typeof prefill === 'string') input.value = prefill;
  focusPanel(bar, input, isWideLayout() ? $('#btnCompanionOpen') : $('#menuBtn'));
  updateCompanionWebPill();
  refreshCompanionConfig().then(updateCompanionWebPill);
  refreshVoiceProvider();
}

function closeCompanionBar() {
  closeEyesPanel();
  if (!phase7.barOpen) return;
  voiceCapture?.cancel();
  phase7.barOpen = false;
  phase7.composing = false;
  // Closing the view is not cancelling the conversation.
  const bar = $('#companionBar');
  bar.hidden = true;
  collapseCompanionCard();
  if (activePanel === bar) finishPanel(isWideLayout() ? $('#btnCompanionOpen') : $('#menuBtn'));
}

function finishCompanionRequest(request, result) {
  if (request !== phase7.request) return;
  if (request.id && result?.requestId && request.id !== result.requestId) result = null;
  const body = $('#companionTimeline');
  const follow = phase7.cardOpen && atCompanionEnd(body);
  window.cancelAnimationFrame(phase7.streamFrame);
  phase7.streamFrame = 0;
  phase7.lastRequestId = Math.max(phase7.lastRequestId, request.id, result?.requestId || 0);
  phase7.request = null;
  setCompanionSending(false); $('#companionCopy').hidden = false;if(result?.chatSessions)renderChatSessionHeader(result.chatSessions);
  if (result?.aborted && result.plan && typeof result.reply==='string' && result.reply.trim()) {
    phase7.lastResult=result;phase7.streamRaw=result.reply;renderAgentControls(result);renderCompanionSources(result.sources);renderCompanionNotice(null);setCompanionCardState({badge:'已停止'});renderCompanionBody(result.reply,follow);return;
  }
  if (result?.aborted) {
    phase7.streamRaw = phase7.streamRaw || '已停止，随时可以重新提问。';
    setCompanionCardState({ badge: '已停止生成' });
    renderCompanionBody(phase7.streamRaw || '已停止，随时可以重新提问。', follow);
    renderCompanionNotice(null);
    return;
  }
  const reply = typeof result?.reply === 'string' ? result.reply : '';
  if (!result?.ok || !(reply || phase7.streamRaw).trim()) {
    setCompanionCardState({ badge: '回答中断', motion: 'failed' });
    renderCompanionNotice({ tone: 'warn', message: '未收到完整回答，请重试。', action: 'retry' });
    renderCompanionBody(phase7.streamRaw, follow);
    return;
  }
  phase7.lastResult = result;
  renderAgentControls(result);
  phase7.streamRaw = reply || phase7.streamRaw;
  const count = renderCompanionSources(result.sources);
  renderCompanionNotice(result.routeNotice);
  const model = (result.source === 'model'||result.source === 'memory-model') ? companionModelLabel() : '本地回答';
  setCompanionCardState({ badge: count ? model + ' · 已联网' : model,
    motion: window.LumiAgentMotion?.outcome(result, request.executing) });
  renderCompanionBody(phase7.streamRaw, follow);
  $('#companionCopy').hidden = !phase7.streamRaw.trim();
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
      // A tool may still be finishing or acknowledging an action. Wait for the real receipt.
      if(result.planPending===true)return;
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
  submitCompanionText(question,phase7.lastQuestionDisplay);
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

async function submitCompanionText(rawText, displayText) {
  const text = String(rawText || '').trim();
  if (!text || !phase7.barOpen || phase7.sending || phase7.clearing || voiceCapture?.busy()) return;
  if(typeof closeEyesPanel==='function')closeEyesPanel();
  const request = { id: 0, stopping: false };
  archiveCompanionTurn(); phase7.request = request; $('#companionWelcome').hidden = true; $('#companionCurrent').hidden = false; $('#companionCopy').hidden = true;
  phase7.lastQuestion = text; phase7.lastQuestionDisplay=typeof displayText==='string'&&displayText.trim()?displayText.trim():text;
  phase7.streamRaw = '';
  phase7.streamReasoning = '';
  phase7.lastResult = null;
  renderAgentControls(null);
  const question = $('#companionQuestion');
  question.title = question.textContent = phase7.lastQuestionDisplay;
  openCompanionCard();
  setCompanionSending(true);
  renderCompanionSources([]);
  renderCompanionNotice(null);
  renderCompanionBody('', true);
  const ready = phase7.companion?.enabled && phase7.companion.configured;
  setCompanionCardState({ badge: ready ? companionModelLabel() : '本地回答', phase: '正在理解…', motion: 'thinking' });
  $('#companionInput').focus();
  let result;
  try {
    result = await window.lumi.companionAsk(text,phase7.lastQuestionDisplay);
  } catch {
    result = null;
  }
  finishCompanionRequest(request, result);
}

function renderVoiceServiceConfig(config){
  if(!config)return;
  const preset=$('#voiceServicePreset'),base=$('#voiceServiceBaseUrl'),model=$('#voiceServiceModel'),key=$('#voiceServiceApiKey'),status=$('#voiceServiceConfigStatus');
  if(preset)preset.value=config.preset;
  if(base)base.value=config.baseUrl||'';
  if(model)model.value=config.model||'';
  if(key){key.value='';key.placeholder=config.preset==='windows'?'本机语音无需密钥':config.hasApiKey?'当前地址的密钥已加密保存；留空不修改':config.storedKey?'旧语音密钥无法用于当前地址；请重新输入本服务密钥':'单独保存；本地服务可留空';}
  const local=config.preset==='windows';if(base)base.disabled=local;if(model)model.disabled=local;if(key)key.disabled=local;
  if(status)status.textContent=config.preset==='windows'?(config.localReady?'已发现本机中文识别引擎；离线，无需密钥。实际录音待手动验证。':'本机中文识别引擎不可用；不录音。'):config.configured?'配置就绪（尚未实际连接测试）：'+config.origin+' · '+config.model+'。启用语音输入后手动录音。':'语音服务尚未配置完整，文字模型不受影响。';
}
function bindVoiceServiceConfig(){
  const preset=$('#voiceServicePreset'),base=$('#voiceServiceBaseUrl'),model=$('#voiceServiceModel'),key=$('#voiceServiceApiKey'),status=$('#voiceServiceConfigStatus'),save=$('#btnVoiceServiceSave'),clear=$('#btnVoiceServiceClear');
  if(!preset||!window.lumi.voiceGetProvider||!window.lumi.voiceUpdateProvider)return;
  const defaults={windows:{baseUrl:'',model:'zh-CN'},openai:{baseUrl:'https://api.openai.com/v1',model:'gpt-transcribe'},custom:{baseUrl:'',model:'whisper-1'}};
  const errors={'invalid-preset':'请选择受支持的语音服务。','invalid-address':'请选择 HTTPS 服务或 HTTP 本机回环地址。','invalid-model':'语音模型名称不正确。','invalid-key':'请输入当前语音服务的有效密钥。','encryption-unavailable':'本机加密不可用，密钥未保存。','save-failed':'保存失败，原配置仍生效。'};
  let busy=false;
  async function update(patch){
    if(busy)return;busy=true;[preset,base,model,key,save,clear].forEach(el=>{if(el)el.disabled=true;});
    try{
      const r=await window.lumi.voiceUpdateProvider(patch);
      if(!r?.ok){status.textContent=errors[r?.reason]||'保存失败，未改变文字模型。';return;}
      renderVoiceServiceConfig(r.config);status.textContent+=' 已保存；录音已关闭，需手动启用。不发送网络请求。';
      await refreshVoiceProvider();
    }catch{status.textContent='无法保存语音设置。';}
    finally{busy=false;[preset,save,clear].forEach(el=>{if(el)el.disabled=false;});[base,model,key].forEach(el=>{if(el)el.disabled=preset.value==='windows';});}
  }
  preset.addEventListener('change',()=>{const d=defaults[preset.value];if(d){base.value=d.baseUrl;model.value=d.model;key.value='';[base,model,key].forEach(el=>{el.disabled=preset.value==='windows';});status.textContent='未保存的语音配置，请核对后保存。';}});
  save?.addEventListener('click',()=>{const patch={preset:preset.value,baseUrl:base.value,model:model.value};if(key.value.trim())patch.apiKey=key.value.trim();void update(patch);});
  clear?.addEventListener('click',()=>openConfirm({title:'清空语音密钥？',desc:'仅清空独立语音密钥，不影响文字模型密钥；录音将关闭。',okText:'清空',onConfirm:()=>update({clearApiKey:true})}));
  void window.lumi.voiceGetProvider().then(r=>{if(r?.ok)renderVoiceServiceConfig(r.config);}).catch(()=>{status.textContent='无法读取语音配置。';});
}
async function refreshVoiceProvider() {
  if (typeof window.lumi.voiceStatus !== 'function') return;
  try {
    const result = await window.lumi.voiceStatus();
    const note = $('#voiceProviderStatus');
    if(window.LumiStudio?.enhanced&&window.LumiStudio?.asr){
      const active=!!state.systemSettings.voiceInputEnabled;
      if(note)note.textContent=active?'主窗口与灵动岛使用 SenseVoice，本机处理。点击确认后才能执行口令或填入草稿。':'请开启语音输入，再用主窗口录音或启用唤醒词。灵动岛支持手动按住说话。';
      const b=$('#companionVoice');if(b)b.title=active?'本地识别 · 说完自动断句':'请先开启语音输入';
      return;
    }
    if (note) note.textContent = !result.enabled ? '语音输入默认关闭。开启后还需手动录音及确认转写。'
      : result.available ? '转写目的地：' + result.origin + ' · 模型：' + result.model + '。录音不自动发送。'
      : '请先保存独立转写服务配置；文字模型仍可正常使用。';
    const btn = $('#companionVoice');
    if (btn && !voiceCapture?.busy()) {
      btn.title = result.available ? '录音，确认转写时将发送至 ' + result.origin : '语音输入未启用或未配置';
    }
  } catch { /* no service request is made */ }
}

function bindVoiceInput() {
  if (!window.LumiVoiceInput || typeof window.lumi.voiceBegin !== 'function') return;
  const button = $('#companionVoice'), cancel = $('#companionVoiceCancel');
  const send = $('#companionSend'), card = $('.companion-bar-card');
  const reasonText = {
    'disabled-or-unconfigured': '请先在 AI 设置中启用语音输入并选择支持转写的服务。',
    'microphone-unavailable': '无法获得麦克风，请检查设备及系统权限。',
    'recording-limit': '已达 30 秒录音上限，录音已丢弃。请重新录制。',
    'too-large': '录音过大，未发送。',
    'transcription-failed': '转写失败，请检查服务配置。',
    'local-transcription-unavailable': '本机中文识别不可用，录音未联网发送。',
    'local-conversion-failed': '无法转换本机录音格式，录音未发送。',
    'http-error': '语音服务返回错误，请检查模型与账号。',
    'empty-transcript': '没有识别到可用文字。',
    'expired-or-changed': '语音配置已变化，请重新录音。',
    'cancelled-or-timeout': '转写已取消或超时。',
    'permission-lost': '录音权限已失效。',
    'transcribed': '转写完成，请检查文字后再发送。',
  };
  voiceCapture = window.LumiVoiceInput.createCapture({
    api: {
      begin: () => window.lumi.voiceBegin(),
      recording: id => window.lumi.voiceRecording(id),
      cancel: id => window.lumi.voiceCancel(id),
      transcribe: payload => window.lumi.voiceTranscribe(payload),
    },
    getMedia: () => navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false}),
    makeRecorder: stream => {
      const mime = ['audio/webm;codecs=opus','audio/webm','audio/ogg;codecs=opus'].find(type => MediaRecorder.isTypeSupported(type));
      return new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    },
    onState: ({phase,reason,origin}) => {
      const active = phase !== 'idle';
      card?.classList.toggle('is-voice-active', active);
      button.textContent = phase === 'recording' ? '转写' : phase === 'transcribing' ? '转写中' : phase === 'requesting' ? '麦克风' : '语音';
      window.LumiAgentMotion?.voice(phase);
      button.setAttribute('aria-pressed', String(active));
      button.disabled = phase === 'requesting' || phase === 'transcribing';
      cancel.hidden = !active;
      send.disabled = active || phase7.clearing;
      if(phase === 'recording') toast('正在录音，再点转写才处理至 ' + origin);
      else if(reasonText[reason]) toast(reasonText[reason]);
    },
    onTranscript: (text,truncated) => {
      $('#companionInput').value = text;
      $('#companionInput').focus();
      if(truncated)toast('转写内容过长，已截取为可编辑草稿。');
    },
  });
  button?.addEventListener('click', async () => {
    if (phase7.sending || phase7.clearing) return;
    if(window.LumiStudio?.asr&&window.LumiStudio.enhanced&&!voiceCapture.busy()){
      const v=window.LumiStudio;
      if(v.mode==='main'&&v.phase==='listening')await v.request('release');
      else if(v.phase==='idle'||v.mode==='wake')await v.request('press');
      else toast('请先完成本轮语音确认');
      return;
    }
    if (voiceCapture.phase() === 'recording') await voiceCapture.submit();
    else if (!voiceCapture.busy()) await voiceCapture.start();
    refreshVoiceProvider();
  });
  cancel?.addEventListener('click', () => voiceCapture.cancel());
  window.lumi.onVoicePhase?.(payload => {
    if(payload?.phase==='cancelled' && payload.id===voiceCapture.id()) voiceCapture.cancel();
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)voiceCapture.cancel();});
  window.addEventListener('beforeunload',()=>voiceCapture.cancel());
  refreshVoiceProvider();
}
bindVoiceInput();bindVoiceServiceConfig();
window.lumiLegacyMicActive=()=>!!voiceCapture?.busy();

function sendCompanionMessage() {
  const input = $('#companionInput');
  if (!phase7.barOpen || phase7.sending || phase7.clearing || phase7.composing || voiceCapture?.busy() || !input.value.trim()) return;
  const text = input.value;
  input.value = '';
  submitCompanionText(text);
}

function renderChatSessionHeader(snapshot){
  if(!snapshot||!Array.isArray(snapshot.sessions)||typeof snapshot.activeId!=='string')return;
  phase7.chatMeta={activeId:snapshot.activeId,enabled:!!snapshot.enabled,error:snapshot.error||'',sessions:snapshot.sessions,limit:snapshot.limit,parked:snapshot.parked||null};
  const select=$('#companionSessionSelect'),save=$('#companionSessionSave'),status=$('#companionSessionStatus');if(!select||!save||!status)return;
  select.replaceChildren();for(const session of snapshot.sessions){const option=document.createElement('option');option.value=session.id;option.textContent=session.title+(session.count?' · '+session.count+'轮':'');select.append(option);}select.value=snapshot.activeId;
  const resume=$('#companionSessionResume');if(resume){resume.hidden=!snapshot.parked;resume.textContent=snapshot.parked?'预览暂存任务 · '+snapshot.parked.count+'步':'预览暂存任务';resume.title='本次运行临时暂存，重新校验并确认才执行；不复用旧确认。';}
  save.textContent=snapshot.error==='save-failed'?'重试保存':snapshot.enabled?'关闭并删除本地历史':'开启本地历史';
  status.textContent=snapshot.error==='unreadable'?'旧加密记录无法读取，未覆盖；可关闭并删除。':snapshot.error==='save-failed'?'未能保存最新记录，仍可在本次运行中使用；请重试。':snapshot.enabled?'普通聊天已加密保存在本机；任务和敏感内容不保存。选中会话再提问时，会按当前模型设置使用最近普通对话。':'默认仅本次运行。切换会话撤销旧确认；可暂存安全本地计划，已完成及定时任务不受影响。';
  updateChatSessionControls();
}
function restoreChatSession(snapshot){
  const history=$('#companionHistory');history.replaceChildren();
  for(const item of (Array.isArray(snapshot.turns)?snapshot.turns:[])){
    const turn=document.createElement('article');turn.className='companion-turn';
    const question=document.createElement('div');question.className='companion-question';const q=document.createElement('span');q.textContent=item.display||item.question;question.append(q);turn.append(question);
    const body=document.createElement('div');body.className='companion-card-body';if(item.plain){const plain=document.createElement('div');plain.className='agent-receipt-text';plain.textContent=item.reply;body.append(plain);}else body.append(buildCompanionMarkdown(item.reply));turn.append(body);
    const source=document.createElement('div');source.className='companion-sources';renderCompanionSources(item.sources,source);turn.append(source);
    if(item.notice){const n=document.createElement('p');n.className='companion-archived-note';n.textContent=item.notice;turn.append(n);}
    history.append(turn);
  }
  phase7.lastQuestion='';phase7.lastQuestionDisplay='';phase7.streamRaw='';phase7.streamReasoning='';phase7.lastResult=null;phase7.cardNotice=null;
  $('#companionQuestion').textContent=$('#companionQuestion').title='';$('#companionCopy').hidden=true;
  renderAgentControls(null);renderCompanionBody('');renderCompanionSources([]);renderCompanionNotice(null);
  setCompanionCardState({badge:'',phase:'',phaseLive:false});syncCompanionVisibility();
  const timeline=$('#companionTimeline');timeline.scrollTop=timeline.scrollHeight;updateCompanionLatest();
}
async function initChatSessions(){
  if(phase7.chatLoading||!window.lumi.companionSessions)return;phase7.chatLoading=true;
  try{const result=await window.lumi.companionSessions();if(result?.ok){renderChatSessionHeader(result);if(!phase7.lastQuestion&&!phase7.sending&&!phase7.clearing)restoreChatSession(result);}}catch{}finally{phase7.chatLoading=false;}
}
async function manageChatSession(action,value){
  if(phase7.sending||phase7.clearing||voiceCapture?.busy())return;
  phase7.clearing=true;setCompanionSending(false);
  try{
    let result;const old=phase7.chatMeta?.activeId;
    if(action==='new')result=await window.lumi.companionSessionNew();
    else if(action==='select')result=await window.lumi.companionSessionSelect(value);
    else if(action==='delete')result=await window.lumi.companionSessionDelete(old);
    else if(action==='persist')result=await window.lumi.companionSessionPersistence(value);
    if(result?.sessions)renderChatSessionHeader(result);
    if(!result?.ok){const status=$('#companionSessionStatus');if(result?.reason!=='cancelled')status.textContent=result?.reason==='capacity'?'会话已达上限，请删除一个不需要的会话。':'会话操作未完成，请检查本地历史状态后重试。';return;}
    if(action==='new')closeEyesPanel();
    if(action!=='persist'&&(result.activeId!==old||action==='delete')){if(action!=='new')closeEyesPanel();restoreChatSession(result);$('#companionInput').value='';openCompanionCard();$('#companionInput').focus({preventScroll:true});}
  }catch{$('#companionSessionStatus').textContent='会话操作未完成，请重试。';}
  finally{phase7.clearing=false;setCompanionSending(false);}
}
async function newCompanionChat() {
  if(window.lumi.companionSessionNew)return manageChatSession('new');
  closeEyesPanel();
  if (phase7.sending || phase7.clearing) return;
  phase7.clearing = true;
  setCompanionSending(false);
  try {
    const result = await window.lumi.companionClearHistory();
    if (!result?.ok) throw new Error('clear failed');
    phase7.lastQuestion = ''; phase7.lastQuestionDisplay=''; $('#companionHistory').replaceChildren(); $('#companionWelcome').hidden = false; $('#companionCurrent').hidden = true; $('#companionCopy').hidden = true;
    phase7.streamRaw = '';
    phase7.streamReasoning = '';
    phase7.lastResult = null;
  renderAgentControls(null);
    $('#companionQuestion').textContent = $('#companionQuestion').title = '';
    renderCompanionBody('');
    renderCompanionSources([]);
    renderCompanionNotice(null);
    openCompanionCard();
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
    const copy=$('#companionCopy'); copy.textContent=copied?.ok?'已复制':'复制失败'; window.setTimeout(()=>{copy.textContent='复制回答';},1800);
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
    // Direct toggle state provides feedback.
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
$('#btnAgentGuide')?.addEventListener('click',()=>{openCompanionBar();submitCompanionText('智能体能力');});
$('#btnAgentEyes')?.addEventListener('click',showEyesPanel);
$('#agentEyesRefresh')?.addEventListener('click',showEyesPanel);
$('#agentEyesClose')?.addEventListener('click',closeEyesPanel);
$('#agentEyesSelect')?.addEventListener('change',()=>{clearEyeOcr();window.lumi.eyesClearControls?.();renderEyeTabs();$('#agentEyesPreview').hidden=true;$('#agentEyesPreview').removeAttribute('src');$('#agentEyesAnalyze').disabled=true;$('#agentEyesAnswer').textContent='';const disabled=!$('#agentEyesSelect').value;$('#agentEyesCapture').disabled=disabled;$('#agentEyesInspect').disabled=disabled;$('#agentEyesFocus').disabled=disabled;});
$('#agentEyesTabs')?.addEventListener('change',()=>{$('#agentEyesTabSelect').disabled=!$('#agentEyesTabs').value;});
$('#agentEyesTabSelect')?.addEventListener('click',selectEyeTab);
$('#agentEyesCheckboxes')?.addEventListener('change',()=>{$('#agentEyesCheckboxTarget').value='';updateEyeCheckboxButton();});
$('#agentEyesCheckboxTarget')?.addEventListener('change',updateEyeCheckboxButton);
$('#agentEyesCheckboxSet')?.addEventListener('click',setEyeCheckbox);
$('#agentEyesInspect')?.addEventListener('click',()=>operateSelectedWindow('inspect'));
$('#agentEyesFocus')?.addEventListener('click',()=>operateSelectedWindow('focus'));
$('#agentEyesCapture')?.addEventListener('click',captureSelectedWindow);
$('#agentEyesAnalyze')?.addEventListener('click',analyzeSelectedWindow);
$('#agentEyesOcr')?.addEventListener('click',recognizeEyePreview);
$('#agentEyesOcrCopy')?.addEventListener('click',copyEyeOcr);
$('#agentEyesOcrClear')?.addEventListener('click',clearEyeOcr);
$('#agentEyesOcrText')?.addEventListener('pointerup',captureOcrSelection);
$('#agentEyesOcrText')?.addEventListener('keyup',captureOcrSelection);
$('#agentOcrReviewSelection')?.addEventListener('pointerdown',captureOcrSelection);
$('#agentOcrReviewSelection')?.addEventListener('click',()=>reviewOcrAnalysis('selection'));
$('#agentOcrReviewAll')?.addEventListener('click',()=>reviewOcrAnalysis('all'));
$('#agentOcrQuestion')?.addEventListener('input',()=>resetOcrAnalysis());
$('#agentOcrSend')?.addEventListener('click',sendOcrAnalysis);
$('#agentOcrCancel')?.addEventListener('click',()=>resetOcrAnalysis());
$('#agentOcrAnswerCopy')?.addEventListener('click',async()=>{const text=$('#agentOcrAnswer').value;if(text&&eyeOcrToken)await window.lumi.companionCopy(text.slice(0,3000));});
window.lumi.onEyesClear?.(closeEyesPanel);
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
  const body = $('#companionTimeline');
  body.scrollTop = body.scrollHeight;
  body.focus({ preventScroll: true });
});
$('#companionTimeline')?.addEventListener('scroll', updateCompanionLatest);
window.addEventListener('resize', updateCompanionLatest);
$('#companionClose')?.addEventListener('click', closeCompanionBar);
$('#companionWebToggle')?.addEventListener('click', toggleCompanionWeb);
$('#companionCopy')?.addEventListener('click', copyCompanionAnswer);
/* Output-only local voice preference and explicit, one-off audition. */
let outputVoicePreference='',outputVoiceList=[],outputVoiceBusy=false,outputVoiceRequest=null;
const outputVoiceStatus=(message)=>{const el=$('#voiceOutputStatus');if(el)el.textContent=message;};
function renderOutputVoiceChoices(){
  const select=$('#voiceOutputName'),preview=$('#voiceOutputPreview');
  if(!select||!preview)return;
  let raw=[];try{raw=window.speechSynthesis?.getVoices?.()||[];}catch{}
  outputVoiceList=window.LumiVoiceOutput?.localChineseVoices(raw)||[];
  const unique=new Map(outputVoiceList.map(v=>[v.name,v]));
  const automatic=window.LumiVoiceOutput?.selectLocalChineseVoice(outputVoiceList)?.name;
  if(window.LumiStudio?.cosy)for(const name of ['CosyVoice · 中文女','CosyVoice · 中文男'])unique.set(name,{name});
  select.replaceChildren(new Option(automatic?'自动推荐 · '+automatic.replace(/ - Chinese.*$/i,''):'自动推荐',''));
  for(const [name] of unique)select.append(new Option(name.replace(/ - Chinese.*$/i,''),name));
  if(outputVoicePreference&&!unique.has(outputVoicePreference))select.append(new Option('暂不可用 · '+outputVoicePreference,outputVoicePreference));
  select.value=outputVoicePreference;
  preview.disabled=outputVoiceBusy||!unique.size||(!!outputVoicePreference&&!unique.has(outputVoicePreference));
  if(!outputVoiceBusy)outputVoiceStatus(unique.size?'可用 '+unique.size+' 种本地中文音色，灵动岛与桌宠共用。':'暂无可用本机中文声音。');
}
async function initOutputVoiceChoices(){
  try{const result=await window.lumi.voiceOutputGetPreference?.();if(result?.ok)outputVoicePreference=String(result.name||'');}catch{}
  renderOutputVoiceChoices();
}
window.speechSynthesis?.addEventListener?.('voiceschanged',renderOutputVoiceChoices);
$('#voiceOutputName')?.addEventListener('change',async(event)=>{
  const value=event.target.value;event.target.disabled=true;
  try{const result=await window.lumi.voiceOutputSetPreference?.(value);if(!result?.ok){outputVoiceStatus('没能保存音色选择。');return;}outputVoicePreference=result.name;renderOutputVoiceChoices();outputVoiceStatus('已同步灵动岛与桌宠的本地音色。');}
  catch{outputVoiceStatus('暂时无法保存。');}
  finally{event.target.disabled=false;event.target.value=outputVoicePreference;}
});
$('#voiceOutputPreview')?.addEventListener('click',async()=>{
  if(outputVoiceBusy)return;outputVoiceBusy=true;outputVoiceRequest=null;renderOutputVoiceChoices();
  outputVoiceStatus('正在请求单次试听…');
  try{
    const result=await window.lumi.voiceOutputPreview?.();
    if(!result?.ok){
      outputVoiceBusy=false;renderOutputVoiceChoices();
      const reason={'quiet-state':'免打扰、专注或录音中，暂不试听。','late-night':'深夜自动静默，白天再试听。','pet-hidden':'桌宠未显示，请先恢复桌宠。','snapshot-disabled':'预演或测试模式不播放语音。'}[result?.reason];
      outputVoiceStatus(reason||'暂时无法试听。');return;
    }
    outputVoiceRequest=result.id;
    window.setTimeout(()=>{if(outputVoiceBusy&&outputVoiceRequest===result.id){outputVoiceBusy=false;renderOutputVoiceChoices();outputVoiceStatus('试听已结束或超时。');}},36000);
  }catch{outputVoiceBusy=false;renderOutputVoiceChoices();outputVoiceStatus('暂时无法试听。');}
});
window.lumi.onVoiceOutputPreviewResult?.(result=>{
  if(!outputVoiceBusy||!result||outputVoiceRequest!==null&&result.id!==outputVoiceRequest)return;
  outputVoiceRequest=result.id;
  if(result.reason==='started'){outputVoiceStatus('已请求单次朗读，仍保持自动朗读设置。');return;}
  outputVoiceBusy=false;renderOutputVoiceChoices();
  outputVoiceStatus(result.reason==='unavailable'?'所选本地音色不可用。':'当前状态不允许朗读。');
});
$('#voiceOutputStop')?.addEventListener('click',async()=>{
  try{await window.lumi.companionStopSpeech();}catch{}
});
initOutputVoiceChoices();
window.lumi.onCompanionVoiceState?.(status=>{
  const auditionStop=$('#voiceOutputStop');
  const speaking=['queued','speaking'].includes(status?.state);
  if(auditionStop)auditionStop.hidden=!speaking;
  if(outputVoiceBusy&&status?.state==='speaking')outputVoiceStatus('正在试听本地音色…');
  if(outputVoiceBusy&&status?.state==='idle'&&outputVoiceRequest!==null){outputVoiceBusy=false;renderOutputVoiceChoices();outputVoiceStatus('试听结束。');}
  const stop=$('#companionSpeechStop');if(!stop)return;
  stop.hidden=!['queued','speaking'].includes(status?.state);stop.disabled=false;
});
$('#companionSpeechStop')?.addEventListener('click',async()=>{
  const btn=$('#companionSpeechStop');btn.disabled=true;
  try{const r=await window.lumi.companionStopSpeech();if(!r?.ok){toast('朗读窗口不可用。');btn.hidden=true;}else{toast('已请求停止朗读。');}}
  catch{toast('暂时无法停止朗读。');}finally{btn.disabled=false;}
});
$('#companionNewChat')?.addEventListener('click', newCompanionChat);
$('#companionSessionSelect')?.addEventListener('change',e=>manageChatSession('select',e.target.value));
$('#companionSessionSave')?.addEventListener('click',()=>manageChatSession('persist',!phase7.chatMeta?.enabled||phase7.chatMeta?.error==='save-failed'));
$('#companionSessionDelete')?.addEventListener('click',()=>manageChatSession('delete'));
$('#companionSessionResume')?.addEventListener('click',()=>{if(!phase7.sending&&!phase7.clearing&&!voiceCapture?.busy())submitCompanionText('重新预览暂存任务','预览暂存任务');});
initChatSessions();
$('#companionCollapse')?.addEventListener('click', collapseCompanionCard);
$('#companionTimeline')?.addEventListener('click', (event) => {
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
    closeCompanionBar();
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

// The native voice panel only supplies reviewed text. Preserve any unsent
// input and keep the ordinary Send/Enter action as the sole user submission.
window.lumi.onIslandDraft?.(text => {
  if (typeof text !== 'string' || !text.trim()) return;
  openCompanionBar();
  const input = $('#companionInput');
  const draft = input.value ? input.value + ' ' + text : text;
  if (draft.length > input.maxLength) {
    toast('输入框空间不足，已保留原草稿。请先整理文字再导入。');
    return;
  }
  input.value = draft;
  input.focus();
  toast('语音已填入草稿，确认后按发送。');
});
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
      setCompanionCardState({ phase: '思考中…', phaseLive: true, motion: 'thinking' });
    }
  });
}
if (typeof window.lumi.onCompanionPhase === 'function') {
  window.lumi.onCompanionPhase((payload) => {
    if (!acceptsCompanionEvent(payload) || phase7.request.stopping) return;
    if (payload.phase === 'searching') setCompanionCardState({ phase: '正在联网搜索…', phaseLive: true, motion: 'searching' });
    else if (payload.phase === 'executing') {
      const { step, total } = payload.progress || {};
      const valid = Number.isInteger(step) && Number.isInteger(total) && step > 0 && total >= step && total <= 6;
      phase7.request.executing = true;
      setCompanionCardState({phase:valid?'正在处理 '+step+'/'+total:'正在处理…',phaseLive:true,
        motion: 'executing', progress: valid ? { step, total } : null});
    }
    else if (payload.phase === 'thinking') {
      setCompanionCardState({ phase: '思考中…', phaseLive: true, motion: 'thinking' });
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
  phase7.lastQuestion = '今晚杭州会下雨吗？'; phase7.lastQuestionDisplay=phase7.lastQuestion;
  $('#companionQuestion').textContent = phase7.lastQuestion;
  phase7.streamRaw = demoAnswer;
  phase7.lastResult = { ok: true, reply: demoAnswer, sources: demoSources, source: 'model' };
  openCompanionBar(); $('#companionCopy').hidden=false;
  openCompanionCard();
  renderCompanionBody(demoAnswer);
  renderCompanionSources(demoSources);
  setCompanionCardState({
    badge: 'DeepSeek · 已联网 (3 条来源)',
    phase: mode === 'done' ? '' : '思考中…',
    motion: mode === 'done' ? 'idle' : 'thinking',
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
  window.LumiFocusLyrics?.focus(snapshot);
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
  const target = compactActionTarget();
  const goingCompact = target === 'compact';
  compactIntent = target;
  expandedNarrowWidth = null;
  syncCompactToggle();
  closeOverlays();
  state.isMorphing = true;
  document.body.classList.remove('morph-to-compact', 'morph-to-wide');
  document.body.classList.add(goingCompact ? 'morph-to-compact' : 'morph-to-wide');
  let result;
  try {
    if (window.lumi.toggleCompact) result = await window.lumi.toggleCompact(target);
  } finally {
    if (seq !== morphSeq) return;
    compactIntent = null;
    if (target === 'wide' && result?.compact === false && !result.cancelled && !isWideLayout()) expandedNarrowWidth = window.innerWidth;
    state.isMorphing = false;
    document.body.classList.remove('morph-to-compact', 'morph-to-wide');
    syncLayoutTier();
    requestAnimationFrame(() => {
      if (seq !== morphSeq) return;
      if (target === 'wide' && result?.compact === false && !result.cancelled && !isWideLayout()) expandedNarrowWidth = window.innerWidth;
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
  if(category!=='pet'&&(memoryEditOpening||memoryEditId))clearMemoryEdit();
  $$('[data-category]').forEach((button) => markSelected(button, button.dataset.category === category));
  $$('[data-section]').forEach((section) => { section.hidden = section.dataset.section !== category; });
  setMemoryConfirm(false);
  contentScroller.scrollTop = 0;
  if(category==='agent')void refreshAgentOverview();
  if (category === 'ai') refreshCompanionConfig();
}

$$('[data-category]').forEach((button) => {
  button.onclick = () => selectSettingsCategory(button.dataset.category);
});
$$('[data-go]').forEach((button) => { button.onclick = () => switchTab(button.dataset.go); });

const scrollPositions = new Map();

function syncProductForm() {
  if (!productForms) return;
  const form = productForms.active(state.productForm);
  document.body.dataset.productForm = form;
  const labels = { space: '音乐空间', workbench: '音乐工作台', companion: 'AI 桌面伴侣' };
  if ($('#productFormLabel')) $('#productFormLabel').textContent = labels[form];
  $$('[data-product-form]').forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.productForm === form));
  });
}

async function chooseProductForm(form) {
  if (!productForms) return;
  const destination = productForms.destination(state.productForm, form);
  if (!destination) return;
  if (destination.type === 'window') {
    closeOverlays();
    // Main process hides/shows the same audio window; app:mode confirms form.
    await window.lumi.enterMini();
    return;
  }
  switchTab(destination.tab);
}

if (productForms) {
  $$('[data-product-form]').forEach((button) => {
    button.addEventListener('click', () => chooseProductForm(button.dataset.productForm).catch(() => toast('切换形态失败，请重试')));
  });
  window.lumi.onMode?.((mode) => {
    state.productForm = productForms.onWindowMode(state.productForm, mode);
    syncProductForm();
  });
}

function switchTab(name) {
  if (!['now', 'library', 'liked', 'online', 'settings'].includes(name)) name = 'now';
  if (name === 'settings' && state.tab !== 'settings') state.prevTab = state.tab || 'now';
  const previous = state.tab;
  if (name !== previous) {
    scrollPositions.set(previous, contentScroller.scrollTop);
    if (previous === 'settings'){setMemoryConfirm(false);if(memoryEditOpening||memoryEditId)clearMemoryEdit();}
  }
  state.tab = name;
  document.body.dataset.tab = name;
  if (productForms) state.productForm = productForms.onTab(state.productForm, name);
  syncProductForm();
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
    { label: '音乐空间 · 沉浸播放', hint: '形态', run: () => chooseProductForm('space') },
    { label: '音乐工作台 · 曲库管理', hint: '形态', run: () => chooseProductForm('workbench') },
    { label: 'AI 桌面伴侣 · 独立桌宠', hint: '形态', run: () => chooseProductForm('companion') },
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
    .filter(playerUi.createTrackSearchPredicate(q))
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

function applyVolumeCap(percent){
  if(!Number.isInteger(percent)||percent<0||percent>100)return false;
  const cap=percent/100;
  if(!Number.isFinite(audio.volume)||state.muted!==audio.muted)return false;
  if(state.volume<=cap&&audio.volume<=cap)return true;
  state.volume=Math.min(state.volume,audio.volume,cap);if(state.volume>0)state.lastVolume=state.volume;
  // Keep mute and playback unchanged. Never increase the current value.
  paintVolume();persistSoon();return true;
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
  finishPlaybackRun(false);
  playbackIntent=false;failedPlaybackTracks.clear();++mediaEpoch;failedMediaEpoch=-1;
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
  if($('#linkedLibraryPanel'))$('#linkedLibraryPanel').hidden=state.onlineSource!=='linked';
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
  if(state.onlineSource==='domestic'){
    const seq=searchSeq;$('#onlineHint').textContent='正在检索公开音乐来源…';
    for(const link of window.LumiMusicSearch.links(q)){const b=document.createElement('button');b.type='button';b.className='companion-card-action';b.textContent='前往 '+link.label;b.onclick=()=>window.lumi.openExternal(link.url);$('#onlineList').append(b);}
    try{const result=await window.lumi.searchOnline({source:'domestic',query:q});if(seq!==searchSeq)return;const rows=window.LumiMusicSearch.pageResults(result?.results);for(const row of rows){const b=document.createElement('button');b.type='button';b.className='companion-card-action music-source-result';b.textContent=row.source+' · '+row.title;b.title='打开曲目网页（非 Lumi 音源）';b.onclick=()=>window.lumi.openExternal(row.url);$('#onlineList').append(b);}$('#onlineHint').textContent=window.LumiMusicSearch.discoveryMessage({...result,results:rows});}catch{if(seq===searchSeq)$('#onlineHint').textContent='搜索暂不可用，请选择来源。';}
    return;
  }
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

function isLinkedTrack(t){return t?.provider==='linked-library'||String(t?.stream||'').startsWith('lumi://linked/');}
function clearLinkedTracks(){
  if(isLinkedTrack(state.current)){pause();releaseCurrentTrack();state.current=null;renderNowPlaying();renderPlayIcons();paintSeek();}
  state.queue=state.queue.filter(t=>!isLinkedTrack(t));
  state.index=state.current?state.queue.findIndex(t=>t.id===state.current.id):-1;
  state.likedOnline=state.likedOnline.filter(t=>!isLinkedTrack(t));
  resetSearch();renderQueuePanel();persistSoon();
}
async function refreshLinkedStatus(){
  const r=await window.lumi.linkedMusicStatus().catch(()=>null);
  if($('#linkedLibraryStatus'))$('#linkedLibraryStatus').textContent=r?.connected?'已连接 · '+r.count+' 个音频'+(r.partial?'（部分索引）':''):'未连接';
}
let linkedConnecting=false;
$('#linkedLibraryConnect').onclick=async()=>{
  if(linkedConnecting)return;
  if(!$('#linkedLibraryConsent').checked){$('#linkedLibraryStatus').textContent='请先确认你有权访问该文件库。';return;}
  const payload={url:$('#linkedLibraryUrl').value.trim(),username:$('#linkedLibraryUser').value,password:$('#linkedLibraryPassword').value,authorized:true};
  linkedConnecting=true;$('#linkedLibraryConnect').disabled=true;$('#linkedLibraryStatus').textContent='正在连接和索引…';
  try{clearLinkedTracks();const r=await window.lumi.linkedMusicConnect(payload);$('#linkedLibraryPassword').value='';
    const errors={'authorization-required':'需要确认访问授权','invalid-address':'仅支持 HTTPS WebDAV 文件夹地址','invalid-credentials':'凭据格式无效','authentication-failed':'账号或权限不正确','not-webdav':'该地址不是可读取的 WebDAV 文件夹','connection-failed':'连接失败，请检查地址和服务端','cancelled':'已取消连接','invalid-listing':'服务端曲库索引格式无效'};
    $('#linkedLibraryStatus').textContent=r?.connected?'已连接 · '+r.count+' 个音频'+(r.partial?'（部分索引）':''):(errors[r?.reason]||'未连接');
    if(r?.connected&&state.onlineSource==='linked'&&$('#onlineSearch').value.trim())void doSearch();
  }catch{$('#linkedLibraryPassword').value='';$('#linkedLibraryStatus').textContent='连接失败';}
  finally{linkedConnecting=false;$('#linkedLibraryConnect').disabled=false;}
};
$('#linkedLibraryDisconnect').onclick=async()=>{await window.lumi.linkedMusicDisconnect().catch(()=>{});clearLinkedTracks();$('#linkedLibraryPassword').value='';$('#linkedLibraryConsent').checked=false;await refreshLinkedStatus();};
$('#onlineSubmit').onclick = doSearch;
$('#onlineSearch').addEventListener('input', resetSearch);
$('#onlineSearch').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) doSearch();
});
$$('#sourceSeg button').forEach((button) => {
  button.onclick = () => {
    state.onlineSource = button.dataset.src;
    syncOnlineSource();
    if(state.onlineSource==='linked')void refreshLinkedStatus();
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
    else if (act === 'mini') { if (productForms) chooseProductForm('companion').catch(() => toast('切换形态失败')); else { closeOverlays(); window.lumi.enterMini(); } }
  };
});

// 窗口拖动改用原生 CSS -webkit-app-region: drag（.titlebar 与 .sidebar-head），
// 彻底规避 Windows 125%/150% DPI 下 JS 轮询 setPosition 引发的窗口持续放大问题。
$('#btnSettingsSkinAuto')?.addEventListener('click', () => selectSkin('auto'));

// Agent commands wait for observed player state. Existing manual controls and
// desktop pet shortcuts still use their original paths.
if (window.LumiAgentPlayer && typeof window.lumi.onAgentPlayerCommand === 'function') {
  const executor = window.LumiAgentPlayer.createExecutor({
    snapshot: () => ({
      trackId: state.current?.id || '', queueLength: state.queue.length,
      time: audio.currentTime || 0, pending: playPending,
      paused: audio.paused, playing: !!state.playing && !audio.paused,
      volume: state.volume, audioVolume: audio.volume,
      muted: !!state.muted, audioMuted: !!audio.muted,
      liked: !!state.liked[state.current?.id],
    }),
    readQuery: (query) => {
      if (query === 'current') return {
        hasTrack: !!state.current, title: state.current?.title || '', artist: state.current?.artist || '',
        playing: !!state.playing && !audio.paused,
      };
      if (query === 'next') {
        const make = (kind, track) => ({ kind, title: track?.title || '', artist: track?.artist || '' });
        if (!state.queue.length) return make('empty');
        if (state.repeat === 2 && state.current) return make('repeat', state.current);
        if (state.shuffle && state.queue.length > 1) return make('shuffle');
        const upcoming = state.queue[state.index + 1];
        if (upcoming) return make('known', upcoming);
        if (state.repeat === 1 || state.shuffle) return make('known', state.queue[0]);
        return make('end');
      }
      if (query === 'queue-count') return { count: state.queue.length };
      if (query === 'progress') return {
        hasTrack: !!state.current,
        position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
        duration: Number.isFinite(audio.duration) ? audio.duration : null,
      };
      if (query === 'volume') return { volume: audio.volume, muted: audio.muted };
      if (query === 'mode') return { mode: state.shuffle ? 'shuffle' : state.repeat === 2 ? 'single' : state.repeat === 1 ? 'loop' : 'order' };
      return null;
    },
    operations: {
      'linked-play':async t=>{if(!isLinkedTrack(t)||t.stream!=='lumi://linked/'+t.id.slice(7))return false;const queue=state.queue.some(x=>x.id===t.id)?null:[...state.queue,t];return (await playTrack(t,queue,true,false,true))===true;},
      'library-find': request=>window.LumiMusicSearch.find(state.library,request),
      'library-play': async id=>{const track=state.library.find(t=>t.id===id&&window.LumiMusicSearch.isLocal(t));if(!track)return false;const queue=state.queue.some(t=>t.id===id)?null:[...state.queue,track];return (await playTrack(track,queue,true,false,true))===true;},
      play, pause, toggle, next: () => next(false), prev,
      like: () => toggleTrackLike(state.current),
      'mute-toggle': toggleMute,
      'volume-up': (delta) => applyVolumeDelta(delta, true),
      'volume-down': (delta) => applyVolumeDelta(delta, true),
      'volume-set': applyVolumeSet,
      'volume-cap': applyVolumeCap,
    },
  });
  window.lumi.onAgentPlayerCommand(async (command) => {
    const receipt = await executor.execute(command);
    window.lumi.ackAgentPlayerCommand(receipt);
  });
}

window.lumi.onHotkey((cmd) => {
  if (cmd === 'focus-mute-on') setFocusMute(true);
  else if (cmd === 'focus-mute-off') setFocusMute(false);
  else if (cmd === 'toggle') toggle();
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
  const persistableTrack=t=>t?.provider!=='linked-library'&&!String(t?.stream||'').startsWith('lumi://linked/');
  const result = window.lumi.saveState({
    library: state.library,
    queue: state.queue.filter(persistableTrack),
    volume: state.volume,
    muted: state.muted,
    focusMuteOwned,
    lastVolume: state.lastVolume,
    shuffle: state.shuffle,
    repeat: state.repeat,
    liked: state.liked,
    likedOnline: Array.isArray(state.likedOnline)?state.likedOnline.filter(persistableTrack):state.likedOnline,
    tab: state.tab,
    visualMode: state.visualMode,
    libLayout: state.libLayout,
    skinMode: state.skinMode,
    materialTheme: state.materialTheme,
    workbenchTab: state.productForm?.workbenchTab,
    onlineSource: state.onlineSource,
    domesticSearchReady: true,
    navDrawerWidth: state.navDrawerWidth,
    settingsDrawerWidth: state.settingsDrawerWidth,
    lastTrackId: state.current&&persistableTrack(state.current) ? state.current.id : null,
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
    position: Number.isFinite(audio.currentTime) ? audio.currentTime : 0,
    duration: Number.isFinite(audio.duration) ? audio.duration : 0,
    liked: !!state.liked[state.current?.id],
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
    count: String(item.count) + ' 段',
  }));
  renderMemoryTopList('#memoryTopTracks', data.topTracks, (item) => ({
    name: item.name,
    title: item.artist ? item.name + ' · ' + item.artist : item.name,
    count: String(item.count) + ' 段',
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
    memoryListenProgress.clear();
    const result = await window.lumi.memoryClear();
    memoryListenProgress.clear();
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

// Only credit a complete 30-second unit of observed playback for one track.
// The first sample after any discontinuity establishes a new baseline.
const memoryListenProgress = playerUi.createListenProgress();
let memoryListenBound = false;
function reportMemoryListenSlice() {
  if (!window.lumi || typeof window.lumi.memoryRecord !== 'function') return;
  const payload = memoryListenProgress.sample({
    track:state.current, epoch:mediaEpoch, now:performance.now(),
    position:audio.currentTime, rate:audio.playbackRate,
    active:state.playing&&!audio.paused&&!audio.seeking&&!audio.ended&&!audio.error&&audio.readyState>=2,
  });
  if (!payload) return;
  try {
    Promise.resolve(window.lumi.memoryRecord(payload)).catch(() => {});
  } catch {
    /* 记忆写入失败不能影响播放 */
  }
}

function startMemoryListenReporting() {
  if (memoryListenBound) return;
  memoryListenBound = true;
  for (const event of ['seeking','seeked','pause','ended','waiting','stalled','emptied','error','ratechange']) {
    audio.addEventListener(event, memoryListenProgress.resetBaseline);
  }
  audio.addEventListener('playing', reportMemoryListenSlice);
  audio.addEventListener('seeked', reportMemoryListenSlice);
  audio.addEventListener('timeupdate', reportMemoryListenSlice);
}

bindMemoryPanel();

function agentMemoryStatus(message) {
  const el = $('#agentMemoryStatus');
  if (el) el.textContent = message;
}
var memoryEditId=null,memoryEditEntry=null,memoryEditEpoch=0,memoryEditOpening=false,memoryEditSaving=false,memoryEditTimer=null,agentMemorySnapshot=null;
function clearMemoryEdit(notify=true){
  memoryEditEpoch++;memoryEditId=null;memoryEditEntry=null;memoryEditOpening=false;memoryEditSaving=false;clearTimeout(memoryEditTimer);memoryEditTimer=null;
  const form=$('#agentMemoryEditForm');if(form)form.hidden=true;if($('#agentMemoryEditOriginal'))$('#agentMemoryEditOriginal').value='';if($('#agentMemoryEditText'))$('#agentMemoryEditText').value='';if($('#agentMemoryEditSave'))$('#agentMemoryEditSave').disabled=false;
  if(notify)try{void window.lumi.agentMemoryEditCancel?.().catch(()=>{});}catch{}
}
async function beginMemoryEdit(entry){
  clearMemoryEdit();const epoch=memoryEditEpoch;memoryEditOpening=true;
  try{
    const result=await window.lumi.agentMemoryEditBegin({id:entry.id,expectedText:entry.text});if(epoch!==memoryEditEpoch)return;
    if(!result?.ok){agentMemoryStatus('记忆已变化，请刷新后重新选择。');await refreshAgentMemory();return;}
    memoryEditId=result.id;memoryEditEntry=result.entry;$('#agentMemoryEditOriginal').value=result.entry.text;$('#agentMemoryEditText').value=result.entry.text;$('#agentMemoryEditForm').hidden=false;
    $('#agentMemoryEditText').focus({preventScroll:true});$('#agentMemoryEditForm').scrollIntoView({block:'nearest'});agentMemoryStatus('核对原文并编辑，保存前不会修改。');
    memoryEditTimer=setTimeout(()=>{if(epoch===memoryEditEpoch){clearMemoryEdit();agentMemoryStatus('更正预览已过期，请重新选择。');}},Math.max(0,result.expiresAt-Date.now()));
  }catch{if(epoch===memoryEditEpoch)agentMemoryStatus('无法打开记忆更正，请重试。');}
  finally{if(epoch===memoryEditEpoch)memoryEditOpening=false;}
}
async function saveMemoryEdit(event){
  event?.preventDefault();if(!memoryEditId||memoryEditSaving)return;
  const id=memoryEditId,epoch=memoryEditEpoch;memoryEditSaving=true;$('#agentMemoryEditSave').disabled=true;
  try{
    const r=await window.lumi.agentMemoryEditSave({id,text:$('#agentMemoryEditText').value});
    if(epoch!==memoryEditEpoch)return;
    if(r?.ok){clearMemoryEdit(false);agentMemoryStatus(r.reason==='unchanged'?'内容未改变。':'记忆已在本机更正，旧的相关计划授权已失效。');await refreshAgentMemory();}
    else{
      const messages={'sensitive':'不保存密码、密钥或其他敏感内容。','invalid-length':'请填写不超过 160 字的内容。','duplicate':'已有同样的记忆，请检查后修改。','memory-changed':'原记忆已变化，请重新选择。','expired':'更正预览已过期，请重新选择。','busy':'相关计划正在执行，请稍后再更正。','save-failed':'更正未保存，原记忆保持不变。'};
      agentMemoryStatus(messages[r?.reason]||'未能更正，原记忆保持不变。');
      if(['memory-changed','expired','unreadable','unavailable'].includes(r?.reason)){clearMemoryEdit(false);await refreshAgentMemory();}
    }
  }catch{if(epoch===memoryEditEpoch)agentMemoryStatus('未能确认保存状态，请刷新查看。');}
  finally{if(epoch===memoryEditEpoch){memoryEditSaving=false;$('#agentMemoryEditSave').disabled=false;}}
}
function renderAgentMemory(data) {
  agentMemorySnapshot=data;
  if(memoryEditEntry&&!memoryEditSaving&&!data?.entries?.some(e=>e.id===memoryEditEntry.id&&e.text===memoryEditEntry.text))clearMemoryEdit();
  const list = $('#agentMemoryList');
  const count = $('#agentMemoryCount');
  if (!list || !count) return;
  const entries = Array.isArray(data?.entries) ? data.entries : [];
  const query=($('#agentMemorySearch')?.value||'').normalize('NFKC').trim().toLowerCase(),kind=$('#agentMemoryKind')?.value||'all';
  const shown=entries.filter(e=>(kind==='all'||e.kind===kind)&&(!query||e.text.toLowerCase().includes(query)));
  count.textContent=data?.ok?(shown.length===entries.length?entries.length+' 条':shown.length+' / '+entries.length+' 条'):'不可用';
  list.replaceChildren();
  if (!data?.ok || !entries.length) {
    const empty = document.createElement('p');
    empty.className = 'settings-note';
    empty.textContent = data?.ok ? '还没有长期记忆。' : '长期记忆暂不可读取，原文件不会被覆盖。';
    list.appendChild(empty);
    return;
  }
  if(!shown.length){const p=document.createElement('p');p.className='settings-note';p.textContent='没有符合筛选条件的记忆。';list.append(p);return;}
  for (const entry of shown) {
    const row = document.createElement('div');
    row.className = 'agent-memory-row';
    const left = document.createElement('div');
    const label = document.createElement('small');
    label.textContent = entry.kind === 'preference' ? '偏好' : '事实';
    const content = document.createElement('p');
    content.textContent = entry.text;
    left.append(label, content);
    const remove = document.createElement('button');
    remove.className = 'skin-auto-btn memory-danger-btn';
    remove.type = 'button';
    remove.textContent = '删除';
    remove.setAttribute('aria-label', '删除这条长期记忆');
    remove.onclick = () => openConfirm({
      title: '删除这条长期记忆？', desc: entry.text, okText: '确认删除',
      onConfirm: async () => {
        try {
          const result = await window.lumi.agentMemoryForget(entry.id);
          agentMemoryStatus(result?.ok ? '已删除这条记忆。' : '删除失败，请重试。');
          await refreshAgentMemory();
        } catch { agentMemoryStatus('删除失败，请重试。'); }
      },
    });
    const edit=document.createElement('button');edit.className='skin-auto-btn agent-memory-edit-button';edit.type='button';edit.textContent='编辑';edit.setAttribute('aria-label','编辑这条长期记忆');edit.onclick=()=>beginMemoryEdit(entry);
    const actions=document.createElement('div');actions.className='agent-memory-actions';actions.append(remove,edit);row.append(left,actions);
    list.appendChild(row);
  }
}

async function refreshAgentMemory() {
  if (typeof window.lumi.agentMemoryList !== 'function') return;
  try { renderAgentMemory(await window.lumi.agentMemoryList()); }
  catch { renderAgentMemory({ ok: false, entries: [] }); }
}

function bindAgentMemoryPanel() {
  const form = $('#agentMemoryForm');
  if (!form || typeof window.lumi.agentMemoryRemember !== 'function') return;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#agentMemoryInput');
    const value = input.value.trim();
    if (!value) return;
    try {
      const result = await window.lumi.agentMemoryRemember(value);
      if (result?.ok) {
        input.value = '';
        agentMemoryStatus('已在本机保存记忆。');
        await refreshAgentMemory();
      } else {
        agentMemoryStatus(result?.reason === 'sensitive' ? '不保存密码、密钥或其他敏感信息。' :
          result?.reason === 'capacity' ? '记忆已满，请删除不需要的记录。' : '未能保存，请重试。');
      }
    } catch { agentMemoryStatus('未能保存，请重试。'); }
  });
  $('#agentMemorySearch')?.addEventListener('input',()=>{if(agentMemorySnapshot)renderAgentMemory(agentMemorySnapshot);});
  $('#agentMemoryKind')?.addEventListener('change',()=>{if(agentMemorySnapshot)renderAgentMemory(agentMemorySnapshot);});
  $('#agentMemoryEditForm')?.addEventListener('submit',saveMemoryEdit);
  $('#agentMemoryEditCancel')?.addEventListener('click',()=>{clearMemoryEdit();agentMemoryStatus('已取消更正，原记忆保持不变。');});
  window.lumi.onAgentMemoryEditClear?.(()=>clearMemoryEdit(false));
  window.lumi.onAgentMemoryChanged?.(renderAgentMemory);
  refreshAgentMemory();
}

bindAgentMemoryPanel();
let memoryImportId=null;
function clearMemoryImportPreview(){
  memoryImportId=null;const panel=$('#agentMemoryImportPreview');if(panel)panel.hidden=true;$('#agentMemoryImportItems')?.replaceChildren();
}
function bindMemoryTransfer(){
  const exportButton=$('#agentMemoryExport'),importButton=$('#agentMemoryImport'),confirmButton=$('#agentMemoryImportConfirm'),cancelButton=$('#agentMemoryImportCancel');
  exportButton?.addEventListener('click',async()=>{
    exportButton.disabled=true;clearMemoryImportPreview();
    try{const r=await window.lumi.agentMemoryExport();agentMemoryStatus(r?.ok?'已导出 '+r.count+' 条明确记忆，请妥善保管明文文件。':r?.reason==='cancelled'?'已取消导出。':r?.reason==='already-exists'?'目标文件已存在，不覆盖；请选择新的文件名。':r?.reason==='partial-export'?'写入中断，可能留有未完成的导出文件；请选择新文件名重试。':'导出失败，请重试。');}
    catch{agentMemoryStatus('导出失败，请重试。');}finally{exportButton.disabled=false;}
  });
  importButton?.addEventListener('click',async()=>{
    importButton.disabled=true;clearMemoryImportPreview();
    try{
      const r=await window.lumi.agentMemoryImportPreview();
      if(!r?.ok){agentMemoryStatus(r?.reason==='cancelled'?'已取消导入。':r?.reason==='capacity'?'可添加记忆超过容量，请先删除不需要的记忆再重试。':r?.reason==='forgotten-history-full'?'删除保护记录已达上限，为避免旧备份恢复已忘记的内容，批量导入已暂停。可逐条明确记住。':'不是可读取的 Lumi 导出文件或旧版明确记忆文件，或文件异常。');return;}
      const summary='新增 '+r.count+' 条 · 重复 '+r.duplicates+' 条 · 跳过不合规 '+r.skipped+' 条 · 已忘记 '+(r.forgotten||0)+' 条（不恢复）';
      agentMemoryStatus(summary+(r.proposal?'。未写入，只有确认后才合并。':'。没有需要新增的记忆。'));
      if(!r.proposal)return;
      memoryImportId=r.proposal.id;$('#agentMemoryImportSummary').textContent=summary;
      for(const text of r.proposal.texts){const row=document.createElement('div');row.className='agent-memory-row';const p=document.createElement('p');p.textContent=text;row.append(p);$('#agentMemoryImportItems').append(row);}
      $('#agentMemoryImportPreview').hidden=false;
    }catch{agentMemoryStatus('无法预览导入文件。');}finally{importButton.disabled=false;}
  });
  confirmButton?.addEventListener('click',async()=>{
    if(!memoryImportId)return;const id=memoryImportId;confirmButton.disabled=true;
    try{const r=await window.lumi.agentMemoryImportConfirm(id);agentMemoryStatus(r?.ok?'已合并 '+r.count+' 条新记忆。':r?.reason==='memory-changed'?'本地记忆已改变，请重新预览。':'未能导入，请重新预览。');clearMemoryImportPreview();await refreshAgentMemory();}
    catch{agentMemoryStatus('未能导入，请重新预览。');clearMemoryImportPreview();}finally{confirmButton.disabled=false;}
  });
  cancelButton?.addEventListener('click',async()=>{try{await window.lumi.agentMemoryImportCancel();agentMemoryStatus('已取消，原有记忆不变。');}catch{agentMemoryStatus('取消未确认，请重新选择导入文件。');}finally{clearMemoryImportPreview();}});
  window.lumi.onAgentMemoryTransferClear?.(clearMemoryImportPreview);
}
bindMemoryTransfer();

function agentTaskStatus(message) {
  if ($('#agentTaskStatus')) $('#agentTaskStatus').textContent = message;
}

function renderAgentTasks(data) {
  const list = $('#agentTaskList'), count = $('#agentTaskCount');
  if (!list || !count) return;
  const tasks = Array.isArray(data?.tasks) ? data.tasks : [];
  const active = tasks.filter(task => ['pending','due'].includes(task.status));
  count.textContent = data?.ok ? active.length + ' 条待处理' : '不可用';
  list.replaceChildren();
  if (!data?.ok || !tasks.length) {
    const p = document.createElement('p'); p.className = 'settings-note';
    p.textContent = data?.ok ? '还没有创建提醒。' : '本地提醒暂不可读取，原文件不会被覆盖。';
    list.append(p); return;
  }
  for (const task of [...active,...tasks.filter(task => !['pending','due'].includes(task.status)).slice(-8)]) {
    const row=document.createElement('div');row.className='agent-memory-row agent-task-row';
    const left=document.createElement('div');const label=document.createElement('small');
    const labels={pending:'待提醒',due:'已到期',completed:'已完成',cancelled:'已取消'};
    label.textContent = (labels[task.status] || '未知') + ' · ' + new Date(task.dueAt).toLocaleString('zh-CN');
    if(task.status==='due' && task.delivery==='unavailable') label.textContent+=' · 系统通知不可用';
    const content=document.createElement('p');content.textContent=task.text;left.append(label,content);row.append(left);
    if (task.status==='pending'||task.status==='due') {
      const buttons=document.createElement('div');buttons.className='agent-task-actions';
      const complete=document.createElement('button');complete.type='button';complete.className='skin-auto-btn';complete.textContent='完成';
      const cancel=document.createElement('button');cancel.type='button';cancel.className='skin-auto-btn memory-danger-btn';cancel.textContent='取消';
      complete.onclick=()=>changeAgentTask(task.id,'completed');
      cancel.onclick=()=>openConfirm({title:'取消这条提醒？',desc:task.text,okText:'取消提醒',onConfirm:()=>changeAgentTask(task.id,'cancelled')});
      buttons.append(complete,cancel);row.append(buttons);
    }
    list.append(row);
  }
}

async function refreshAgentTasks() {
  if (typeof window.lumi.agentTasksList !== 'function') return;
  try {renderAgentTasks(await window.lumi.agentTasksList());} catch {renderAgentTasks({ok:false,tasks:[]});}
}

async function changeAgentTask(id,status) {
  try {
    const result=await window.lumi.agentTaskChange({id,status});
    agentTaskStatus(result?.ok?'提醒状态已更新。':'未能更新任务，请重试。');
    await refreshAgentTasks();
  } catch {agentTaskStatus('未能更新任务，请重试。');}
}

function bindAgentTaskPanel() {
  const form=$('#agentTaskForm'); if(!form||typeof window.lumi.agentTaskCreate!=='function')return;
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const input=$('#agentTaskText'), minutes=Number($('#agentTaskMinutes').value);
    try {
      const result=await window.lumi.agentTaskCreate({text:input.value.trim(),minutes});
      if(result?.ok){input.value='';agentTaskStatus('已创建本地提醒。');await refreshAgentTasks();}
      else agentTaskStatus('未创建提醒。请填写普通内容及 1 到 10080 分钟。');
    } catch {agentTaskStatus('未能创建任务，请重试。');}
  });
  window.lumi.onAgentTasksChanged?.(renderAgentTasks);
  refreshAgentTasks();
}
bindAgentTaskPanel();
let agentOverviewSignature='';
function renderAgentCapabilities(data){
  const grid=$('#agentCapabilityGrid');if(!grid)return;const activeAction=document.activeElement?.dataset?.capabilityAction;grid.replaceChildren();
  if(!data?.ok||!Array.isArray(data.capabilities))return;
  const command=text=>{if(!phase7.sending&&!phase7.clearing&&!voiceCapture?.busy()){openCompanionBar();submitCompanionText(text);}};
  const action=(label,fn,id='')=>{const b=document.createElement('button');b.type='button';b.className='skin-auto-btn agent-capability-action';b.textContent=label;if(id)b.dataset.capabilityAction=id;b.addEventListener('click',fn);return b;};
  for(const cap of data.capabilities){
    const card=document.createElement('div');card.className='agent-capability-card';card.dataset.capabilityId=cap.id;
    const title=document.createElement('strong'),state=document.createElement('span'),desc=document.createElement('p'),actions=document.createElement('div');
    title.textContent=cap.title;state.className='agent-capability-state';state.textContent=cap.state;desc.className='settings-note';desc.textContent=cap.detail;actions.className='agent-capability-actions';
    if(cap.id==='brain')actions.append(action('模型设置',()=>selectSettingsCategory('ai'),'model'));
    if(cap.id==='hands'){
      actions.append(action('选择目录',()=>command('选择工作目录'),'grant'));
      if(cap.granted)actions.append(action('撤销目录',()=>openConfirm({title:'撤销工作目录授权？',desc:'当前文件计划将取消，文件监控暂停，文件内容不删除。',okText:'撤销授权',onConfirm:()=>command('撤销工作目录')}),'revoke'));
      actions.append(action('撤销窗口许可',async()=>{try{await window.lumi.eyesRevoke();$('#agentOverviewStatus').textContent='已撤销窗口观察许可。';}catch{$('#agentOverviewStatus').textContent='无法撤销窗口许可。';}},'revoke-eyes'));
    }
    if(cap.id==='memory')actions.append(action('记忆管理',()=>{selectSettingsCategory('pet');$('#settingsAgentMemoryGroup')?.scrollIntoView({block:'start'});},'memory'));
    if(cap.id==='proactive'){
      actions.append(action('查看任务',()=>$('#agentOverviewList')?.scrollIntoView({block:'start'}),'tasks'));
    }
    if(cap.id==='voice')actions.append(action('语音设置',()=>selectSettingsCategory('ai'),'voice'));
    card.append(title,state,desc,actions);grid.append(card);
  }
  if(activeAction){for(const b of grid.querySelectorAll('button[data-capability-action]'))if(b.dataset.capabilityAction===activeAction){b.focus();break;}}
}function sendPresetCommand(text){
  if(phase7.sending||phase7.clearing||voiceCapture?.busy()){$('#agentOverviewStatus').textContent='当前对话忙，请稍后再试。';return false;}
  openCompanionBar();submitCompanionText(text);return true;
}
function renderAgentPresets(data){
  const list=$('#agentPresetList'),count=$('#agentPresetCount');if(!list||!count)return;list.replaceChildren();
  const rows=Array.isArray(data?.presets)?data.presets:[];
  count.textContent=data?.presetsAvailable===false?'不可用':rows.length+' 条';
  if(!rows.length){const p=document.createElement('p');p.className='settings-note';p.textContent=data?.presetsAvailable===false?'预设文件不可读取，未覆盖原文件。':'暂无预设，先在对话中提出计划。';list.append(p);return;}
  for(const item of rows){const row=document.createElement('div');row.className='agent-memory-row agent-overview-row';const body=document.createElement('div'),title=document.createElement('strong'),details=document.createElement('small');
    title.textContent=item.name;details.textContent=item.labels.join(' → ');body.append(title,details);row.append(body);
    const use=document.createElement('button');use.type='button';use.className='skin-auto-btn agent-overview-cancel';use.textContent='预览使用';use.setAttribute('aria-label','预览预设 '+item.name);use.onclick=()=>sendPresetCommand('使用计划预设：'+item.name);
    const remove=document.createElement('button');remove.type='button';remove.className='skin-auto-btn memory-danger-btn agent-overview-cancel';remove.textContent='删除';remove.setAttribute('aria-label','删除预设 '+item.name);remove.onclick=()=>openConfirm({title:'删除计划预设？',desc:item.name,okText:'删除预设',onConfirm:()=>sendPresetCommand('删除计划预设：'+item.name)});
    row.append(use,remove);list.append(row);
  }
}function renderAgentOverview(data){
  const list=$('#agentOverviewList'),plans=$('#agentOverviewPlans'),count=$('#agentOverviewCount');
  if(!list||!plans||!count)return;
  const signature=JSON.stringify(data);if(signature===agentOverviewSignature)return;agentOverviewSignature=signature;
  renderAgentCapabilities(data);renderAgentPresets(data);
  const focus=document.activeElement?.dataset?.overviewKey;
  list.replaceChildren();plans.replaceChildren();
  count.textContent=data?.ok?data.active+' 项已安排'+(data.unread?' · '+data.unread+' 次未读变化':''):'不可用';
  $('#agentOverviewNotifications').textContent=data?.ok?(data.backgroundPaused?'后台检查已暂停 · ':'后台检查允许执行 · ')+data.notifications+(data.pausePersisted?'':' · 暂停状态未保存'):'状态不可用';
  const runtime=data?.runtime,info=$('#agentRuntimeStatus');
  if(info)info.textContent=runtime?'Electron '+runtime.runtime+' · '+(runtime.flavor==='electron37-local-lab'?'本机短期实验（旧运行时）':runtime.flavor==='electron45-eval'?'新版运行时兼容候选':'未验证运行时')+' · '+(runtime.profileIsolated?'独立资料目录已检查':'资料目录检查未通过'):'运行时状态未读取';  const pauseButton=$('#agentOverviewPause');
  if(pauseButton){
    pauseButton.disabled=!data?.ok;pauseButton.textContent=data?.backgroundPaused?'恢复后台检查':'暂停后台检查';pauseButton.setAttribute('aria-pressed',String(!!data?.backgroundPaused));
    pauseButton.onclick=async()=>{
      pauseButton.disabled=true;
      try{const r=await window.lumi.agentOverviewPause(!data.backgroundPaused);
        $('#agentOverviewStatus').textContent=r?.ok?(r.paused?(r.persisted?'已暂停并保存。':'本次会话已暂停，保存失败；重启后状态可能恢复。'):'已恢复后台检查。'):'未能保存恢复设置，仍保持暂停。';
        if(r?.overview)renderAgentOverview(r.overview);else await refreshAgentOverview();
      }catch{$('#agentOverviewStatus').textContent='无法切换后台检查，请刷新重试。';}finally{if(!pauseButton.hidden)pauseButton.disabled=false;}
    };
  }
  const note=(parent,text)=>{const p=document.createElement('p');p.className='settings-note';p.textContent=text;parent.append(p);};
  if(!data?.ok){note(list,'无法读取任务状态，请稍后刷新。');return;}
  const labels={web:'网页监控',file:'文件监控',metric:'条件监控',cap:'定时音量',routine:'定时检查'};
  const status={running:'执行中',completed:'已完成',stopped:'已停止',cancelled:'已取消',interrupted:'上次中断',expired:'已过期','awaiting-confirmation':'等待你确认'};
  const when=n=>new Date(n).toLocaleString('zh-CN');
  if(data.storageIssues?.length)note(list,'部分记录暂时无法保存：'+data.storageIssues.join('、')+'。正在退避重试，不会重复执行。');
  if(data.unavailable?.length)note(list,'部分数据不可读取：'+data.unavailable.join('、')+'。未覆盖原有记录。');
  if(!data.rows.length)note(list,'还没有监控或定时检查。');
  for(const task of data.rows){
    const row=document.createElement('div');row.className='agent-memory-row agent-overview-row';
    const body=document.createElement('div'),title=document.createElement('strong'),detail=document.createElement('small');
    title.textContent=labels[task.type]+' · '+task.target;
    detail.textContent=task.state+' · '+task.last+(task.count!==undefined?' · '+(task.type==='metric'?'进入条件':task.type==='cap'?'实际降低':'变化')+' '+task.count+' 次':'')+(task.unread?' · 未读 '+task.unread+' 次':'')+(task.pending?' · 尚未提醒 '+task.pending+' 次':'')+(task.failureCount?' · 连续失败 '+task.failureCount+' 次':'')+(task.lastVerified?' · 最近成功核验 '+when(task.lastVerified):task.lastAttempt?' · 尚无成功核验记录':'')+(task.observedChange?' · 最近发现变化 '+when(task.observedChange):'')+(task.next?' · 下次 '+when(task.next):task.event?' · '+task.event:'');
    body.append(title,detail);
    if(task.result){const p=document.createElement('p');p.textContent=task.result;body.append(p);}
    row.append(body);
    if(task.unread&&['web','file','metric','cap'].includes(task.type)){
      const ack=document.createElement('button');ack.type='button';ack.className='skin-auto-btn agent-overview-cancel';ack.textContent='标为已读';ack.setAttribute('aria-label','标记 '+task.target+' 的记录为已读');ack.dataset.overviewKey='ack:'+task.type+':'+task.id;
      ack.onclick=async()=>{
        ack.disabled=true;
        try{const r=await window.lumi.agentOverviewAckWatch({type:task.type,id:task.id});$('#agentOverviewStatus').textContent=r?.ok?'已标记为已读。':'未能标记为已读，请刷新重试。';if(r?.overview)renderAgentOverview(r.overview);else await refreshAgentOverview();}
        catch{$('#agentOverviewStatus').textContent='标记已读失败，请重试。';}finally{ack.disabled=false;}
      };
      row.append(ack);
    }
    if(task.active){
      const button=document.createElement('button');button.type='button';button.className='skin-auto-btn memory-danger-btn agent-overview-cancel';button.textContent='取消';button.dataset.overviewKey=task.type+':'+task.id;button.setAttribute('aria-label','取消'+labels[task.type]+' '+task.target);
      button.onclick=()=>openConfirm({title:'取消'+labels[task.type]+'？',desc:task.target,okText:'取消任务',onConfirm:async()=>{
        button.disabled=true;
        try{const r=await window.lumi.agentOverviewCancel({type:task.type,id:task.id});$('#agentOverviewStatus').textContent=r?.ok?'已取消任务。':'任务没有取消，请刷新后重试。';if(r?.overview)renderAgentOverview(r.overview);else await refreshAgentOverview();}
        catch{$('#agentOverviewStatus').textContent='取消失败，请重试。';}finally{button.disabled=false;}
      }});
      row.append(button);
    }
    list.append(row);
  }
  const items=data.plan?[data.plan,...data.history.filter(p=>p.id!==data.plan.id)]:data.history;
  if(!items.length)note(plans,'还没有执行记录。');
  for(const plan of items){
    const row=document.createElement('div');row.className='agent-memory-row agent-overview-row';
    const body=document.createElement('div'),title=document.createElement('strong'),detail=document.createElement('small');
    title.textContent='计划 '+plan.id+' · '+(status[plan.state]||'未确认');
    detail.textContent='已完成 '+plan.finished+' / '+plan.total+' 步'+(plan.updatedAt?' · '+when(plan.updatedAt):'')+(plan.state==='awaiting-confirmation'?' · 返回对话预览并确认':'');
    body.append(title,detail);row.append(body);
    if(data.plan?.id===plan.id&&['awaiting-confirmation','stopped','completed','cancelled','expired'].includes(plan.state)&&/^[a-z0-9-]{1,40}$/i.test(plan.id)){
      const view=document.createElement('button');view.type='button';view.className='skin-auto-btn agent-overview-cancel';view.textContent='查看计划';view.setAttribute('aria-label','查看计划 '+plan.id);view.onclick=()=>{if(!phase7.sending&&!phase7.clearing&&!voiceCapture?.busy()){openCompanionBar();submitCompanionText('查看计划 '+plan.id,'查看计划');}};row.append(view);
    }
    if(plan.recoverable&&/^[a-z0-9-]{1,40}$/i.test(plan.id)){
      const restore=document.createElement('button');restore.type='button';restore.className='skin-auto-btn agent-overview-cancel';restore.textContent='恢复预览';restore.setAttribute('aria-label','恢复中断计划 '+plan.id+' 的只读检查');
      restore.onclick=()=>{if(!phase7.sending&&!phase7.clearing&&!voiceCapture?.busy()){openCompanionBar();submitCompanionText('恢复中断计划 '+plan.id);}};row.append(restore);
    }
    plans.append(row);
  }
  if(focus){for(const button of list.querySelectorAll('button[data-overview-key]'))if(button.dataset.overviewKey===focus){button.focus();break;}}
}
async function refreshAgentOverview(){
  if(typeof window.lumi.agentOverviewList!=='function')return;
  try{const data=await window.lumi.agentOverviewList();renderAgentOverview(data);return !!data?.ok;}catch{renderAgentOverview({ok:false,rows:[]});return false;}
}
function requestStopAllAgent(){
  openConfirm({title:'停止智能体工作并收回授权？',desc:'暂停后台检查，尽快中断当前任务，撤销文件、窗口和录音许可，取消待确认计划。已经完成的操作不会被撤销，不删除记忆、曲库、提醒或已建立的监控记录。',okText:'停止智能体',onConfirm:async()=>{
    const button=$('#agentOverviewStopAll');button.disabled=true;
    try{const r=await window.lumi.agentOverviewStopAll();
      $('#agentOverviewStatus').textContent=r?.ok?('后台已暂停，临时授权已收回。'+(r.stopping?'当前任务已请求中断。':'')+(r.persisted?'':'暂停状态未保存，请重试。')+(r.suggestionCleared?'':'旧建议暂未清除。')):'无法停止智能体，请重试。';
      if(r?.overview)renderAgentOverview(r.overview);else await refreshAgentOverview();if(r?.chatSessions)renderChatSessionHeader(r.chatSessions);
    }catch{$('#agentOverviewStatus').textContent='无法停止智能体，请重试。';}finally{button.disabled=false;}
  }});
}
function bindAgentOverview(){
  $('#agentPresetForm')?.addEventListener('submit',event=>{event.preventDefault();const input=$('#agentPresetName'),name=input?.value.trim();if(name&&sendPresetCommand('保存当前计划：'+name))input.value='';});
  $('#agentOverviewStopAll')?.addEventListener('click',requestStopAllAgent);
  $('#agentOverviewRefresh')?.addEventListener('click',async()=>{await refreshAgentOverview();$('#agentOverviewStatus').textContent='已刷新任务状态。';});
  window.lumi.onAgentOverviewChanged?.(renderAgentOverview);
  refreshAgentOverview();
}
bindAgentOverview();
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
    // A saved zero stays zero even under mute. Only explicit Unmute restores lastVolume.
    state.shuffle = !!saved.shuffle;
    state.repeat = Number(saved.repeat) === 2 ? 2 : 0;
    state.liked = saved.liked || {};
    state.likedOnline = playerUi.validTracks(saved.likedOnline).filter((t) => t.kind === 'online' && state.liked[t.id]);
    state.onlineSource = saved.domesticSearchReady && ['domestic','itunes','audius','linked'].includes(saved.onlineSource) ? saved.onlineSource : 'domestic';
    state.visualMode = saved.visualMode === 'vinyl' ? 'vinyl' : 'cover';
    state.libLayout = saved.libLayout === 'list' ? 'list' : 'grid';
    state.skinMode = saved.skinMode !== undefined && saved.skinMode !== null ? String(saved.skinMode) : 'auto';
    if (materialTheme) state.materialTheme = materialTheme.normalize(saved.materialTheme);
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
    if (productForms) state.productForm = productForms.initialize(state.tab, saved.workbenchTab);
  }

  state.queue = playerUi.restoreQueue(state.library, saved?.queue);
  state.index = state.queue.findIndex((track) => track.id === saved?.lastTrackId);
  state.current = state.queue[state.index] || null;
  if (state.current) loadTrackSource(state.current);
  // Apply restored audio state before any async material/window initialization;
  // otherwise an old queued volumechange event can replace the saved volume.
  audio.volume = state.volume;
  audio.muted = state.muted;
  playerStateReady = true;
  renderSkinSwatches();
  bindMaterialControls();
  if (materialTheme) await chooseMaterial(state.materialTheme.mode, true);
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
  window.LumiAgentMotion?.start();
})();
