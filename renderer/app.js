'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const audio = new Audio();
audio.preload = 'metadata';
audio.crossOrigin = 'anonymous';

// 注意：主进程在导入与启动时已经用 lib/text-repair.js 清洗过曲目文本，
// 渲染层再挂一份只会重复判断。这里保留一个空实现，避免各处调用点报错。
const textRepair = window.LumiTextRepair || null;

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
  tab: 'now',
  onlineSource: 'itunes',
  onlineItems: [],
  navDrawerWidth: 148,
  settingsDrawerWidth: 148,
};

// --------------------------------------------------------------- audio graph

let ctx = null;
let analyser = null;
let sourceNode = null;
let freqData = null;
let timeData = null;
let rafId = 0;
let idleFrame = 0;
let beatEnergy = 0;
let lastBeatAt = 0;
let discPulse = 0;
const BASS_KEYS = [24, 26, 28, 31, 33, 35, 38, 40, 42]; // C 大调，柔和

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
    timeData = new Uint8Array(analyser.fftSize);
    loop();
  } catch (err) {
    console.error('[audio] graph failed', err);
  }
}

const spectrum = $('#spectrum');
const spCtx = spectrum && spectrum.getContext('2d');
const bars = new Float32Array(40);

function loop() {
  rafId = requestAnimationFrame(loop);
  // 窗口隐藏（最小化到托盘 / 进入迷你模式）时不要空转：
  // 频谱与节拍检测只在真正可见且有音频时才需要。
  if (document.hidden) return;
  discPulse *= 0.88;
  if (discPulse < 0.004) discPulse = 0;
  document.body.style.setProperty('--disc-pulse', discPulse.toFixed(3));
  const idle = !analyser || audio.paused;
  if (idle) {
    decayBars();
    // 没在播放时没必要 60fps 重绘频谱：约 15fps 足够把柱子收回去。
    if (++idleFrame % 4 !== 0) return;
  } else {
    analyser.getByteFrequencyData(freqData);
    analyser.getByteTimeDomainData(timeData);
    updateBars();
    detectBeat();
  }
  drawSpectrum();
}

function decayBars() {
  for (let i = 0; i < bars.length; i++) bars[i] *= 0.9;
}

function updateBars() {
  const n = bars.length;
  const bins = freqData.length;
  const usable = Math.floor(bins * 0.62);
  for (let i = 0; i < n; i++) {
    // 对数分布：低频更细腻，符合听感
    const lo = Math.floor(Math.pow(usable, i / n));
    const hi = Math.max(lo + 1, Math.floor(Math.pow(usable, (i + 1) / n)));
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += freqData[k];
    const v = sum / (hi - lo) / 255;
    const shaped = Math.pow(v, 0.82);
    bars[i] = bars[i] * 0.55 + shaped * 0.45;
  }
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
    discPulse = Math.max(discPulse, strength);
    if (window.lumi && window.lumi.publishBeat) window.lumi.publishBeat({ at: now, strength });
    document.body.style.setProperty('--beat', strength.toFixed(3));
  }
}

function drawSpectrum() {
  if (!spCtx || !spectrum) return;
  const w = spectrum.clientWidth || 360;
  const h = spectrum.clientHeight || 34;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (spectrum.width !== Math.round(w * dpr) || spectrum.height !== Math.round(h * dpr)) {
    spectrum.width = Math.round(w * dpr);
    spectrum.height = Math.round(h * dpr);
  }
  spCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  spCtx.clearRect(0, 0, w, h);

  const n = bars.length;
  const gap = 2.4;
  const bw = (w - gap * (n - 1)) / n;
  const grad = spCtx.createLinearGradient(0, h, 0, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0.22)');
  grad.addColorStop(0.55, 'rgba(255,255,255,0.62)');
  grad.addColorStop(1, '#ffffff');
  spCtx.fillStyle = grad;
  spCtx.lineCap = 'round';

  for (let i = 0; i < n; i++) {
    const amp = Math.max(0.035, Math.min(1, bars[i] * 1.55));
    const bh = Math.max(2.5, amp * h);
    const x = i * (bw + gap);
    spCtx.globalAlpha = 0.35 + amp * 0.65;
    roundRect(x, h - bh, bw, bh, bw / 2);
  }
  spCtx.globalAlpha = 1;
}

function roundRect(x, y, w, h, r) {
  spCtx.beginPath();
  if (spCtx.roundRect) spCtx.roundRect(x, y, w, h, r);
  else spCtx.rect(x, y, w, h);
  spCtx.fill();
}

// --------------------------------------------------------------- helpers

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

// 从封面提取主色，做背景晕染
const colorCache = new Map();
function sampleColors(url) {
  if (!url) return null;
  if (colorCache.has(url)) return colorCache.get(url);
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    try {
      const c = document.createElement('canvas');
      c.width = 24;
      c.height = 24;
      const g = c.getContext('2d', { willReadFrequently: true });
      g.drawImage(img, 0, 0, 24, 24);
      const data = g.getImageData(0, 0, 24, 24).data;
      const buckets = [
        { w: 0, r: 0, g: 0, b: 0 },
        { w: 0, r: 0, g: 0, b: 0 },
        { w: 0, r: 0, g: 0, b: 0 },
      ];
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i],
          gg = data[i + 1],
          b = data[i + 2];
        const max = Math.max(r, gg, b);
        const min = Math.min(r, gg, b);
        const sat = max === 0 ? 0 : (max - min) / max;
        const lum = (0.299 * r + 0.587 * gg + 0.114 * b) / 255;
        const score = sat * 1.7 + (1 - Math.abs(lum - 0.5)) * 0.5;
        const idx = lum < 0.34 ? 2 : lum > 0.72 ? 1 : score > 0.7 ? 0 : 2;
        const bucket = buckets[idx];
        const weight = 0.35 + score;
        bucket.w += weight;
        bucket.r += r * weight;
        bucket.g += gg * weight;
        bucket.b += b * weight;
      }
      const pick = buckets
        .filter((b) => b.w > 0)
        .map((b) => [b.r / b.w, b.g / b.w, b.b / b.w])
        .sort((a, b) => b[0] + b[1] + b[2] - (a[0] + a[1] + a[2]));

      const rgb = (arr, boost) => {
        const [r, g, b] = arr;
        const f = (v) => Math.max(0, Math.min(255, Math.round(v * boost)));
        return `${f(r)}, ${f(g)}, ${f(b)}`;
      };
      const c1 = pick[0] ? rgb(pick[0], 0.86) : '109, 90, 168';
      const c2 = pick[1] ? rgb(pick[1], 0.72) : '165, 92, 134';
      const c3 = pick[2] ? rgb(pick[2], 0.52) : '42, 36, 64';
      const colors = { c1, c2, c3 };
      colorCache.set(url, colors);
      applyColors(colors);
    } catch {
      /* tainted canvas, ignore */
    }
  };
  img.src = url;
  return null;
}

function applyColors(colors) {
  const root = document.documentElement;
  root.style.setProperty('--c1', `rgb(${colors.c1})`);
  root.style.setProperty('--c2', `rgb(${colors.c2})`);
  root.style.setProperty('--c3', `rgb(${colors.c3})`);
  const [r1, g1, b1] = colors.c1.split(',').map((n) => Number(n.trim()));
  const [r2, g2, b2] = colors.c2.split(',').map((n) => Number(n.trim()));
  root.style.setProperty('--accent', `rgb(${mix(r1, r2, 0.2)}, ${mix(g1, g2, 0.2)}, ${mix(b1, b2, 0.2)})`);
  root.style.setProperty('--accent-2', `rgb(${r2}, ${g2}, ${b2})`);
}

function mix(a, b, t) {
  return Math.round(a + (b - a) * t);
}

// --------------------------------------------------------------- rendering

function setArtwork(url, imgEl, emptyEl) {
  if (!url) {
    imgEl.classList.remove('ready');
    imgEl.removeAttribute('src');
    if (emptyEl) emptyEl.classList.remove('hide');
    return;
  }
  if (emptyEl) emptyEl.classList.add('hide');
  imgEl.onload = () => imgEl.classList.add('ready');
  imgEl.onerror = () => {
    imgEl.classList.remove('ready');
    if (emptyEl) emptyEl.classList.remove('hide');
  };
  imgEl.src = url;
}

function renderNowPlaying() {
  const t = state.current;
  const art = $('#art');
  const empty = $('#artEmpty');
  const like = $('#btnLike');
  if (!t) {
    $('#npTitle').textContent = '还没有在播放';
    $('#npTitle').title = '还没有在播放';
    $('#npArtist').textContent = '从资料库挑一首，或去在线音乐找找';
    $('#npArtist').title = '从资料库挑一首，或去在线音乐找找';
    setArtwork('', art, empty);
    $('#artFrame').classList.remove('playing');
    like.classList.remove('on-like');
    like.disabled = true;
    return;
  }
  $('#npTitle').textContent = t.title;
  $('#npTitle').title = t.title;
  const sub = trackSubtitle(t);
  $('#npArtist').textContent = sub || '未知专辑';
  $('#npArtist').title = sub || '未知专辑';
  setArtwork(t.cover, art, empty);
  if (t.cover) sampleColors(t.cover);
  $('#artFrame').classList.toggle('playing', state.playing);

  const liked = !!state.liked[t.id];
  like.classList.toggle('on-like', liked);
  like.disabled = false;
}

function trackSubtitle(t) {
  return [t.artist, t.album || (t.kind === 'online' ? t.provider : '')].filter(Boolean).join(' · ');
}

function renderPlayIcons() {
  const use = state.playing ? '#i-pause' : '#i-play';
  $('#btnPlay').innerHTML = `<svg><use href="${use}"/></svg>`;
  $('#btnPlay').title = state.playing ? '暂停' : '播放';
  $('#artFrame').classList.toggle('playing', state.playing);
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
  $('#btnShuffle').classList.toggle('on', mode === 'shuffle');
  const repeat = $('#btnRepeat');
  repeat.classList.toggle('on', mode !== 'sequence');
  const icon = $('.setting-icon svg', repeat);
  const label = $('.setting-value', repeat);
  const hint = $('small', repeat);
  if (icon) {
    const iconId = { sequence: '#i-sequence', shuffle: '#i-shuffle', one: '#i-repeat1' }[mode];
    icon.innerHTML = `<use href="${iconId}"/>`;
  }
  if (label) label.textContent = { sequence: '顺序', shuffle: '随机', one: '单曲' }[mode];
  if (hint) hint.textContent = `当前：${{ sequence: '顺序播放', shuffle: '随机播放', one: '单曲循环' }[mode]}`;
  repeat.title = { sequence: '顺序播放', shuffle: '随机播放', one: '单曲循环' }[mode];
  renderPlayMode();
}

function renderLibrary() {
  const q = $('#libSearch').value.trim().toLowerCase();
  const rows = state.library.filter((t) => {
    if (!q) return true;
    return (
      t.title.toLowerCase().includes(q) ||
      (t.artist || '').toLowerCase().includes(q) ||
      (t.album || '').toLowerCase().includes(q)
    );
  });
  $('#libCount').textContent = `${state.library.length} 首歌曲${q ? ` · 匹配 ${rows.length}` : ''}`;
  $('#libEmpty').classList.toggle('show', state.library.length === 0);

  const list = $('#libList');
  list.innerHTML = '';
  const frag = document.createDocumentFragment();
  rows.forEach((t) => frag.appendChild(makeRow(t, 'library')));
  list.appendChild(frag);
}

function makeRow(t, origin) {
  const row = document.createElement('div');
  row.className = 'row' + (state.current && state.current.id === t.id ? ' active' : '');
  row.dataset.id = t.id;
  row.dataset.origin = origin;

  const art = document.createElement('div');
  art.className = 'row-art' + (t.cover ? ' has-img' : '');
  art.innerHTML = '<svg><use href="#i-note"/></svg>';
  if (t.cover) {
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = t.cover;
    img.onerror = () => {
      img.remove();
      art.classList.remove('has-img');
    };
    art.appendChild(img);
  }

  const text = document.createElement('div');
  text.className = 'row-text';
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
  if (t.kind === 'local') {
    const reveal = document.createElement('button');
    reveal.className = 'mini-btn';
    reveal.title = '在文件夹中显示';
    reveal.innerHTML = '<svg><use href="#i-folder"/></svg>';
    reveal.onclick = (e) => {
      e.stopPropagation();
      window.lumi.revealFile(t.path);
    };
    const del = document.createElement('button');
    del.className = 'mini-btn';
    del.title = '从列表移除';
    del.innerHTML = '<svg><use href="#i-trash"/></svg>';
    del.onclick = (e) => {
      e.stopPropagation();
      removeFromLibrary(t.id);
    };
    tools.append(reveal, del);
  } else if (t.shareUrl) {
    const open = document.createElement('button');
    open.className = 'mini-btn';
    open.title = '在浏览器中查看';
    open.innerHTML = '<svg><use href="#i-share"/></svg>';
    open.onclick = (e) => {
      e.stopPropagation();
      window.lumi.openExternal(t.shareUrl);
    };
    tools.appendChild(open);
  }
  if (tools.childElementCount) row.appendChild(tools);

  row.onclick = () => {
    const list = origin === 'library' ? filteredLibrary() : state.onlineItems;
    playTrack(t, list);
  };
  return row;
}

function filteredLibrary() {
  const q = $('#libSearch').value.trim().toLowerCase();
  return q
    ? state.library.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          (t.artist || '').toLowerCase().includes(q) ||
          (t.album || '').toLowerCase().includes(q)
      )
    : state.library.slice();
}

// --------------------------------------------------------------- playback

function playTrack(track, queue) {
  if (!track) return;
  ensureGraph();
  if (queue && queue.length) {
    state.queue = queue.slice();
    state.index = state.queue.findIndex((x) => x.id === track.id);
  } else if (!state.queue.some((x) => x.id === track.id)) {
    state.queue = [track];
    state.index = 0;
  } else {
    state.index = state.queue.findIndex((x) => x.id === track.id);
  }
  state.current = track;
  audio.src = track.stream;
  audio.load();
  play();
  renderNowPlaying();
  renderLibrary();
  if (state.tab === 'online') renderOnline();
  persistSoon();
}

let lastPlaybackFailure = { key: '', at: 0 };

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
  if (!audio.src) return;
  const title = state.current?.title || '当前歌曲';
  const reason = playbackFailureReason(error);
  const failureKey = `${state.current?.id || audio.src}:${reason}`;
  const now = performance.now();

  audio.pause();
  state.playing = false;
  renderPlayIcons();
  paintSeek();
  publish();

  // 播放错误事件和 play() 拒绝经常同时发生，只提示一次。
  if (lastPlaybackFailure.key === failureKey && now - lastPlaybackFailure.at < 1500) return;
  lastPlaybackFailure = { key: failureKey, at: now };
  toast(`《${title}》无法播放：${reason}`);
}

async function play() {
  ensureGraph();
  const attemptedSrc = audio.src;
  try {
    if (ctx && ctx.state === 'suspended') await ctx.resume();
    await audio.play();
    if (audio.src !== attemptedSrc) return;
    state.playing = true;
  } catch (err) {
    // 快速切歌时，旧音源的 play() 会被取消；不要误伤新歌曲。
    if (audio.src !== attemptedSrc || err?.name === 'AbortError') return;
    state.playing = false;
    console.warn('[play] blocked', err);
    stopForPlaybackFailure(err);
    return;
  }
  renderPlayIcons();
  publish();
}

function pause() {
  audio.pause();
  state.playing = false;
  renderPlayIcons();
  publish();
}

function toggle() {
  if (!state.current) {
    if (state.library.length) {
      playTrack(state.library[0], state.library);
    } else {
      toast('先添加一些音乐吧');
      switchTab('library');
    }
    return;
  }
  if (audio.paused) play();
  else pause();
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
    else {
      do {
        idx = Math.floor(Math.random() * state.queue.length);
      } while (idx === state.index);
    }
  } else {
    idx = state.index + 1;
  }
  if (idx >= state.queue.length) {
    if (auto && state.repeat === 0) {
      // 播完最后一首：停在结尾
      audio.pause();
      state.playing = false;
      renderPlayIcons();
      publish();
      return;
    }
    idx = 0;
  }
  state.index = idx;
  const t = state.queue[idx];
  state.current = t;
  audio.src = t.stream;
  play();
  renderNowPlaying();
  renderLibrary();
  if (state.tab === 'online') renderOnline();
  persistSoon();
}

function prev() {
  if (!state.queue.length) return;
  if (audio.currentTime > 4) {
    audio.currentTime = 0;
    return;
  }
  let idx = state.index - 1;
  if (idx < 0) idx = state.queue.length - 1;
  state.index = idx;
  const t = state.queue[idx];
  state.current = t;
  audio.src = t.stream;
  play();
  renderNowPlaying();
  renderLibrary();
  if (state.tab === 'online') renderOnline();
  persistSoon();
}

// --------------------------------------------------------------- progress

const seekTrack = $('#seekTrack');
const seekFill = $('#seekFill');
const seekBuffer = $('#seekBuffer');
const seekKnob = $('#seekKnob');

function paintSeek() {
  const hasTrack = !!state.current;
  const d = hasTrack ? audio.duration || 0 : 0;
  const currentTime = hasTrack ? audio.currentTime || 0 : 0;
  const pct = d ? (currentTime / d) * 100 : 0;
  seekFill.style.width = pct + '%';
  seekKnob.style.left = pct + '%';
  const b = audio.buffered;
  const buffered = hasTrack && b.length && d ? (b.end(b.length - 1) / d) * 100 : 0;
  seekBuffer.style.width = buffered + '%';
  $('#timeNow').textContent = fmt(currentTime);
  $('#timeTotal').textContent = fmt(d);
  document.title = state.current ? `${state.current.title} — Lumi Music` : 'Lumi Music';
}

audio.addEventListener('timeupdate', paintSeek);
// 首次加载只设了 src 时不会触发 timeupdate，需要靠元数据事件把时长画出来。
audio.addEventListener('loadedmetadata', paintSeek);
audio.addEventListener('durationchange', paintSeek);
audio.addEventListener('emptied', paintSeek);
audio.addEventListener('ended', () => next(true));
audio.addEventListener('play', () => {
  state.playing = true;
  renderPlayIcons();
  publish();
});
audio.addEventListener('pause', () => {
  if (!audio.ended) {
    state.playing = false;
    renderPlayIcons();
    publish();
  }
});
audio.addEventListener('error', () => {
  stopForPlaybackFailure(audio.error);
});

function seekFromEvent(e) {
  const rect = seekTrack.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  if (audio.duration) audio.currentTime = ratio * audio.duration;
  paintSeek();
}

seekTrack.addEventListener('pointerdown', (e) => {
  seekTrack.classList.add('dragging');
  seekTrack.setPointerCapture(e.pointerId);
  seekFromEvent(e);
});
seekTrack.addEventListener('pointermove', (e) => {
  if (seekTrack.classList.contains('dragging')) seekFromEvent(e);
});
seekTrack.addEventListener('pointerup', (e) => {
  seekTrack.classList.remove('dragging');
  try {
    seekTrack.releasePointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
});

// 音量
const volTrack = $('#volTrack');
const volFill = $('#volFill');
const volKnob = $('#volKnob');
const volBtn = $('#volBtn');
const volVal = $('#volVal');
const volumeControl = $('#volumeControl');

function paintVolume() {
  const percentage = state.muted ? 0 : Math.round(state.volume * 100);
  volFill.style.width = percentage + '%';
  volKnob.style.left = percentage + '%';
  audio.volume = state.volume;
  audio.muted = state.muted;
  volBtn.innerHTML = `<svg class="vol-ico"><use href="#${state.muted ? 'i-volume-off' : 'i-volume'}"/></svg>`;
  volBtn.title = state.muted ? '取消静音' : '静音';
  volBtn.setAttribute('aria-label', state.muted ? '取消静音' : '静音');
  volBtn.setAttribute('aria-pressed', String(state.muted));
  volumeControl.classList.toggle('muted', state.muted);
  volVal.textContent = `${percentage}%`;
  volTrack.setAttribute('aria-valuenow', String(percentage));
  volTrack.setAttribute('aria-valuetext', state.muted ? '已静音' : `音量 ${percentage}%`);
}

function volFromEvent(e) {
  const rect = volTrack.getBoundingClientRect();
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

volBtn.addEventListener('click', toggleMute);

audio.addEventListener('volumechange', () => {
  state.muted = audio.muted;
  state.volume = audio.volume;
  if (!audio.muted && audio.volume > 0) state.lastVolume = audio.volume;
  paintVolume();
});

volTrack.addEventListener('keydown', (e) => {
  const steps = {
    ArrowLeft: -0.05,
    ArrowDown: -0.05,
    ArrowRight: 0.05,
    ArrowUp: 0.05,
  };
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

volTrack.addEventListener('pointerdown', (e) => {
  volTrack.classList.add('dragging');
  volTrack.setPointerCapture(e.pointerId);
  volFromEvent(e);
});
volTrack.addEventListener('pointermove', (e) => {
  if (volTrack.classList.contains('dragging')) volFromEvent(e);
});
volTrack.addEventListener('pointerup', (e) => {
  volTrack.classList.remove('dragging');
  try {
    volTrack.releasePointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
});

// --------------------------------------------------------------- tabs

function setDrawer(which) {
  const nav = $('#navMenu');
  const settings = $('#settingsMenu');
  const navOpen = which === 'nav';
  const settingsOpen = which === 'settings';

  nav.classList.toggle('open', navOpen);
  settings.classList.toggle('open', settingsOpen);
  $('#menuBtn').setAttribute('aria-expanded', String(navOpen));
  $('#settingsBtn').setAttribute('aria-expanded', String(settingsOpen));
  nav.setAttribute('aria-hidden', String(!navOpen));
  settings.setAttribute('aria-hidden', String(!settingsOpen));
  $('#menuScrim').classList.toggle('show', navOpen || settingsOpen);
}

function closeMenus() {
  setDrawer(null);
}

// --------------------------------------------------------------- side drawers

function applyDrawerWidths() {
  document.documentElement.style.setProperty('--nav-width', `${state.navDrawerWidth}px`);
  document.documentElement.style.setProperty('--settings-width', `${state.settingsDrawerWidth}px`);
}

$$('[data-resize-drawer]').forEach((handle) => {
  handle.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    const which = handle.dataset.resizeDrawer;
    const drawer = which === 'nav' ? $('#navMenu') : $('#settingsMenu');
    if (!drawer) return;
    const startX = event.clientX;
    const startWidth = drawer.getBoundingClientRect().width;
    const maxWidth = Math.min(320, window.innerWidth - 48);
    handle.classList.add('dragging');
    handle.setPointerCapture(event.pointerId);

    const onMove = (moveEvent) => {
      const delta = which === 'nav' ? moveEvent.clientX - startX : startX - moveEvent.clientX;
      const next = Math.round(Math.max(124, Math.min(maxWidth, startWidth + delta)));
      if (which === 'nav') state.navDrawerWidth = next;
      else state.settingsDrawerWidth = next;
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

// --------------------------------------------------------------- window resize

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

function switchTab(name) {
  if (!['now', 'library', 'online'].includes(name)) name = 'now';
  state.tab = name;
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.view').forEach((v) => v.classList.toggle('active', v.dataset.view === name));
  if (name === 'library') renderLibrary();
  if (name === 'online') renderOnline();
  closeMenus();
}

$$('.tab').forEach((b) => {
  b.onclick = () => switchTab(b.dataset.tab);
});
$('#menuBtn').onclick = () => setDrawer($('#navMenu').classList.contains('open') ? null : 'nav');
$('#settingsBtn').onclick = () =>
  setDrawer($('#settingsMenu').classList.contains('open') ? null : 'settings');
$('#menuScrim').onclick = closeMenus;
$$('[data-close-menu]').forEach((button) => {
  button.onclick = closeMenus;
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeMenus();
});

// --------------------------------------------------------------- library import

let libIndex = null;

async function addFiles() {
  const files = await window.lumi.pickFiles();
  if (files && files.length) await importPaths(files);
}

async function addFolder() {
  const res = await window.lumi.pickFolder();
  if (res && res.files && res.files.length) {
    await importPaths(res.files);
    toast(`从「${res.folder.split(/[\\/]/).pop()}」导入 ${res.files.length} 个文件`);
  } else if (res && res.folder) {
    toast('这个文件夹里没有找到音频');
  }
}

async function importPaths(paths) {
  const existing = new Set(state.library.map((t) => t.path));
  const fresh = paths.filter((p) => !existing.has(p));
  if (!fresh.length) {
    toast('这些歌都已经在资料库里了');
    return;
  }
  toast(`正在读取 ${fresh.length} 个文件…`);
  const meta = textRepair ? textRepair.repairTracks(await window.lumi.readMeta(fresh)) : await window.lumi.readMeta(fresh);
  // 保持文件名顺序稳定
  const withIndex = meta.map((m) => {
    const base = m.path.split(/[\\/]/).pop() || '';
    const num = /^(\d{1,3})/.exec(base);
    return { ...m, _n: num ? parseInt(num[1], 10) : 9999 };
  });
  withIndex.sort((a, b) => a._n - b._n || a.title.localeCompare(b.title, 'zh-CN'));
  withIndex.forEach((m) => delete m._n);

  state.library.push(...withIndex);
  state.library.sort((a, b) =>
    (a.artist || '').localeCompare(b.artist || '', 'zh-CN') || a.title.localeCompare(b.title, 'zh-CN')
  );
  libIndex = null;
  renderLibrary();
  persistSoon();
  toast(`已导入 ${withIndex.length} 首`);
  if (!state.current && state.library.length) {
    state.queue = state.library.slice();
  }
}

function releaseCurrentTrack() {
  state.playing = false;
  state.current = null;
  state.index = -1;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

function removeFromLibrary(id) {
  const removingCurrent = state.current && state.current.id === id;
  state.library = state.library.filter((t) => t.id !== id);
  state.queue = state.queue.filter((t) => t.id !== id);
  if (removingCurrent) {
    releaseCurrentTrack();
  } else if (state.current) {
    state.index = state.queue.findIndex((t) => t.id === state.current.id);
  }
  renderNowPlaying();
  renderLibrary();
  renderPlayIcons();
  paintSeek();
  publish();
  persistSoon();
}

$('#btnAddFiles').onclick = addFiles;
$('#btnAddFolder').onclick = addFolder;
$('#btnShuffleAll').onclick = () => {
  if (!state.library.length) return toast('资料库还是空的');
  const pick = state.library[Math.floor(Math.random() * state.library.length)];
  state.shuffle = true;
  renderToggles();
  playTrack(pick, state.library);
};
$('#btnClearLib').onclick = () => {
  if (!state.library.length) return;
  const clearingCurrent = state.current && state.library.some((t) => t.id === state.current.id);
  state.library = [];
  state.queue = state.queue.filter((t) => t.kind !== 'local');
  if (clearingCurrent) {
    releaseCurrentTrack();
  } else if (state.current) {
    state.index = state.queue.findIndex((t) => t.id === state.current.id);
  }
  renderLibrary();
  renderNowPlaying();
  renderPlayIcons();
  paintSeek();
  publish();
  persistSoon();
};
$('#libSearch').oninput = renderLibrary;

// --------------------------------------------------------------- online

let onlineTimer = 0;
let searchSeq = 0;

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
  if (!state.onlineItems.length) {
    list.innerHTML = '';
    return;
  }
  list.innerHTML = '';
  const frag = document.createDocumentFragment();
  state.onlineItems.forEach((t) => frag.appendChild(makeRow(t, 'online')));
  list.appendChild(frag);
}

async function doSearch() {
  const q = $('#onlineSearch').value.trim();
  if (!q) return;
  const seq = ++searchSeq;
  ensureGraph();
  renderSkeletons();
  $('#onlineHint').className = 'online-hint';
  $('#onlineHint').textContent = '正在搜索…';
  let res;
  try {
    res = await window.lumi.searchOnline({ query: q, source: state.onlineSource });
  } catch (err) {
    if (seq !== searchSeq) return;
    $('#onlineList').innerHTML = '';
    $('#onlineHint').className = 'online-hint error';
    $('#onlineHint').textContent = '搜索失败，请检查网络后重试。本地音乐不受影响。';
    return;
  }
  // 快速连续搜索时丢弃过期响应，避免旧结果覆盖新结果。
  if (seq !== searchSeq) return;
  if (!res.ok) {
    $('#onlineList').innerHTML = '';
    $('#onlineHint').className = 'online-hint error';
    $('#onlineHint').textContent = `搜索失败（${res.error}）。检查网络后重试，本地音乐不受影响。`;
    return;
  }
  state.onlineItems = res.items;
  $('#onlineHint').textContent = `${res.provider} · 共 ${res.items.length} 条结果${
    state.onlineSource === 'itunes' ? '，点击即播放 30 秒试听' : ''
  }`;
  renderOnline();
  if (!res.items.length) $('#onlineHint').textContent = '没有找到结果，换个关键词试试';
}

$('#onlineSearch').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') doSearch();
});
$$('#sourceSeg button').forEach((b) => {
  b.onclick = () => {
    state.onlineSource = b.dataset.src;
    $$('#sourceSeg button').forEach((x) => x.classList.toggle('active', x === b));
    if ($('#onlineSearch').value.trim()) doSearch();
  };
});

// --------------------------------------------------------------- controls

$('#btnPlay').onclick = toggle;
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
$('#btnShuffle').onclick = () => {
  setPlayMode(activePlayMode() === 'shuffle' ? 'sequence' : 'shuffle');
  renderToggles();
  persistSoon();
};
$('#btnRepeat').onclick = () => {
  const nextMode = PLAY_MODES[(PLAY_MODES.indexOf(activePlayMode()) + 1) % PLAY_MODES.length];
  setPlayMode(nextMode);
  renderToggles();
  persistSoon();
};
$('#btnLike').onclick = () => {
  if (!state.current) return;
  const id = state.current.id;
  state.liked[id] = !state.liked[id];
  if (!state.liked[id]) delete state.liked[id];
  renderNowPlaying();
  persistSoon();
};
$('#btnShare').onclick = () => {
  const t = state.current;
  if (!t) return;
  if (t.shareUrl) window.lumi.openExternal(t.shareUrl);
  else if (t.path) window.lumi.revealFile(t.path);
};

$$('[data-act]').forEach((btn) => {
  btn.onclick = () => {
    const act = btn.dataset.act;
    if (act === 'close') window.lumi.close();
    else if (act === 'min') window.lumi.minimize();
    else if (act === 'mini') window.lumi.enterMini();
  };
});

// ------------------------------------------------------- window title drag

const titlebar = $('.titlebar');
let titleDragPointer = null;

titlebar.addEventListener('pointerdown', (e) => {
  if (e.button !== 0 || titleDragPointer !== null) return;
  if (e.target.closest('button, input, a, [role="slider"], .title-actions, .traffic')) return;
  e.preventDefault();
  titleDragPointer = e.pointerId;
  try {
    titlebar.setPointerCapture(e.pointerId);
  } catch {
    /* pointer may already be released */
  }
  window.lumi.dragStart();
});

function endTitleDrag(e) {
  if (titleDragPointer === null) return;
  if (e && e.pointerId !== undefined && e.pointerId !== titleDragPointer) return;
  titleDragPointer = null;
  window.lumi.dragEnd();
}

titlebar.addEventListener('pointerup', endTitleDrag);
titlebar.addEventListener('pointercancel', endTitleDrag);
titlebar.addEventListener('lostpointercapture', endTitleDrag);
document.addEventListener('mouseup', endTitleDrag);
titlebar.addEventListener('pointermove', (e) => {
  if (titleDragPointer !== null && e.pointerId === titleDragPointer && e.buttons === 0) {
    endTitleDrag(e);
  }
});
window.addEventListener('blur', () => endTitleDrag());

window.lumi.onHotkey((cmd) => {
  if (cmd === 'toggle') toggle();
  else if (cmd === 'next') next(false);
  else if (cmd === 'prev') prev();
  else if (cmd === 'like') $('#btnLike').click();
});

// --------------------------------------------------------------- drag & drop

const veil = document.createElement('div');
veil.className = 'drag-veil';
veil.textContent = '松手添加到资料库';
document.body.appendChild(veil);

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  veil.classList.add('show');
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) veil.classList.remove('show');
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  veil.classList.remove('show');
  const paths = [];
  for (const f of Array.from(e.dataTransfer.files || [])) {
    // Electron 37 已移除 File.path，必须通过 preload 的 webUtils 拿真实路径。
    const p = window.lumi.pathForFile ? window.lumi.pathForFile(f) : '';
    if (p) paths.push(p);
  }
  if (!paths.length) return;
  const expanded = await window.lumi.scan(paths);
  await importPaths(expanded);
});

// --------------------------------------------------------------- persistence & sync

let persistTimer = 0;
function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    window.lumi.saveState({
      library: state.library,
      volume: state.volume,
      muted: state.muted,
      lastVolume: state.lastVolume,
      shuffle: state.shuffle,
      repeat: state.repeat,
      liked: state.liked,
      tab: state.tab,
      onlineSource: state.onlineSource,
      navDrawerWidth: state.navDrawerWidth,
      settingsDrawerWidth: state.settingsDrawerWidth,
      lastTrackId: state.current ? state.current.id : null,
    });
  }, 500);
}

function publish() {
  if (!window.lumi || !window.lumi.publishState) return;
  window.lumi.publishState({
    playing: state.playing && !audio.paused,
    title: state.current ? state.current.title : '',
    artist: state.current ? state.current.artist : '',
    cover: state.current ? state.current.cover : '',
    beat: Number(getComputedStyle(document.body).getPropertyValue('--beat') || 0.6),
    hasTrack: !!state.current,
  });
}

setInterval(() => {
  if (state.current && !audio.paused) publish();
}, 1400);

// --------------------------------------------------------------- snapshot hook

window.__snapshot = async (name) => {
  const style = document.createElement('style');
  style.textContent = `
    *, *::before, *::after {
      animation-duration: 0s !important;
      animation-delay: 0s !important;
      transition-duration: 0s !important;
      transition-delay: 0s !important;
    }
  `;
  document.head.appendChild(style);

  if (name === 'home') {
    switchTab('now');
  } else if (name === 'nowplaying') {
    const track = demoLibrary()[0];
    state.current = track;
    state.playing = true;
    switchTab('now');
    renderNowPlaying();
    renderPlayIcons();
    seekFill.style.width = '37%';
    seekKnob.style.left = '37%';
    $('#timeNow').textContent = '1:27';
    $('#timeTotal').textContent = '3:56';
  } else if (name === 'search') {
    switchTab('online');
    $('#onlineSearch').value = 'Aurora';
    state.onlineItems = demoOnline();
    $('#onlineHint').textContent = 'Apple Music（30 秒试听） · 共 8 条结果，点击即播放 30 秒试听';
    renderOnline();
  } else if (name === 'library') {
    switchTab('library');
    state.library = demoLibrary();
    renderLibrary();
  }

  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  document.getAnimations().forEach((a) => {
    try {
      a.finish();
    } catch {
      /* infinite animations cannot finish */
    }
  });
  return true;
};

function demoLibrary() {
  const covers = Array.from({ length: 6 }, (_, i) => new URL(`../assets/covers/demo-${i + 1}.svg`, location.href).href);
  return [
    { id: 'd1', kind: 'local', path: '', stream: '', title: 'Midnight City Lights', artist: 'Lumi Trio', album: 'Neon Hours', duration: 236 },
    { id: 'd2', kind: 'local', path: '', stream: '', title: '雨后的天台', artist: '林间回响', album: '夏日切片', duration: 198 },
    { id: 'd3', kind: 'local', path: '', stream: '', title: 'Paper Planes', artist: 'Soft Static', album: 'Slow Motion', duration: 214 },
    { id: 'd4', kind: 'local', path: '', stream: '', title: '晨光里的咖啡馆', artist: '午后电台', album: 'City Folk', duration: 246 },
    { id: 'd5', kind: 'local', path: '', stream: '', title: 'Velvet Hours', artist: 'Lumi Trio', album: 'Neon Hours', duration: 189 },
    { id: 'd6', kind: 'local', path: '', stream: '', title: 'Falling Slowly', artist: 'Mira Vale', album: 'Paper Rooms', duration: 262 },
  ].map((t, i) => ({ ...t, cover: covers[i % covers.length] }));
}

function demoOnline() {
  const covers = Array.from({ length: 8 }, (_, i) => new URL(`../assets/covers/demo-${i + 1}.svg`, location.href).href);
  return Array.from({ length: 8 }).map((_, i) => ({
    id: 'demo-' + i,
    kind: 'online',
    provider: 'Apple Music 试听',
    title: ['Aurora', 'Golden Hour', 'Night Drive', 'Paper Moon', 'Blue Monday', 'Coastline', 'Satellite', 'Endless Summer'][i],
    artist: ['Nova Lane', 'Elias Park', 'Mira Vale', 'The Soft Hours', 'Juno Ray', 'Kai Mori', 'Lumi Trio', 'Aster'][i],
    album: 'Demo Session',
    duration: 30,
    cover: covers[i],
    stream: '',
  }));
}

// --------------------------------------------------------------- boot

(async function boot() {
  const saved = await window.lumi.loadState();
  if (saved) {
    state.library = textRepair ? textRepair.repairTracks(saved.library) : Array.isArray(saved.library) ? saved.library : [];
    state.volume = typeof saved.volume === 'number' ? saved.volume : 0.85;
    state.muted = !!saved.muted;
    state.lastVolume = typeof saved.lastVolume === 'number' ? saved.lastVolume : state.volume || 0.85;
    if (state.lastVolume <= 0) state.lastVolume = 0.85;
    if (state.muted && state.volume <= 0) state.volume = state.lastVolume;
    state.shuffle = !!saved.shuffle;
    state.repeat = Number(saved.repeat) === 2 ? 2 : 0;
    state.liked = saved.liked || {};
    state.onlineSource = saved.onlineSource || 'itunes';
    if (Number.isFinite(saved.navDrawerWidth)) {
      state.navDrawerWidth = Math.max(124, Math.min(320, Math.round(saved.navDrawerWidth)));
    }
    if (Number.isFinite(saved.settingsDrawerWidth)) {
      state.settingsDrawerWidth = Math.max(124, Math.min(320, Math.round(saved.settingsDrawerWidth)));
    }
    if (['now', 'library', 'online'].includes(saved.tab)) state.tab = saved.tab;
  }

  applyDrawerWidths();
  paintVolume();
  renderToggles();
  renderLibrary();
  renderNowPlaying();
  renderPlayIcons();
  switchTab(state.tab || 'now');

  if (state.library.length) {
    state.queue = state.library.slice();
    const last = saved && saved.lastTrackId ? state.library.find((t) => t.id === saved.lastTrackId) : null;
    if (last) {
      state.current = last;
      state.index = state.queue.findIndex((t) => t.id === last.id);
      audio.src = last.stream;
      renderNowPlaying();
      // 恢复的曲目不会立刻触发 timeupdate，这里主动画一次进度与总时长。
      paintSeek();
    }
  }
  publish();
  persistSoon();
})();
