function createCoverDataUrl(cfg) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');

  const grad = ctx.createLinearGradient(0, 0, 512, 512);
  grad.addColorStop(0, cfg.c1);
  grad.addColorStop(0.55, cfg.c2);
  grad.addColorStop(1, cfg.bgDark);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  const rad = ctx.createRadialGradient(cfg.lx, cfg.ly, 24, cfg.lx, cfg.ly, 340);
  rad.addColorStop(0, cfg.c3);
  rad.addColorStop(0.45, cfg.c3 + '55');
  rad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = rad;
  ctx.fillRect(0, 0, 512, 512);

  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 2;
  if (cfg.motif === 'rings') {
    for (let r = 80; r <= 220; r += 36) {
      ctx.beginPath();
      ctx.arc(256, 240, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.beginPath();
    ctx.arc(256, 240, 62, 0, Math.PI * 2);
    ctx.fill();
  } else if (cfg.motif === 'horizon') {
    ctx.fillStyle = cfg.c3;
    ctx.beginPath();
    ctx.arc(256, 236, 98, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(14,10,12,0.52)';
    ctx.fillRect(0, 272, 512, 240);
    for (let y = 286; y < 440; y += 14) {
      ctx.fillStyle = 'rgba(255,255,255,0.16)';
      ctx.fillRect(110 + (y - 280) * 0.4, y, 292 - (y - 280) * 0.8, 3);
    }
  } else if (cfg.motif === 'prism') {
    ctx.translate(256, 235);
    ctx.rotate(-0.22);
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(-120, -120, 240, 240);
    ctx.strokeStyle = 'rgba(255,255,255,0.34)';
    ctx.strokeRect(-90, -90, 180, 180);
    ctx.rotate(0.44);
    ctx.strokeRect(-70, -70, 140, 140);
  } else {
    for (let i = 0; i < 9; i++) {
      ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.16)';
      ctx.fillRect(48 + i * 46, 96 + (i % 3) * 26, 26, 250);
    }
  }
  ctx.restore();

  ctx.fillStyle = 'rgba(255,255,255,0.88)';
  ctx.font = '700 22px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(cfg.stamp, 34, 446);
  ctx.fillStyle = 'rgba(255,255,255,0.56)';
  ctx.font = '500 14px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText(cfg.subStamp, 34, 472);

  return c.toDataURL('image/png');
}

const TRACKS = [
  {
    id: 't1', title: 'Midnight Express (Tokyo)', artist: 'Nujabes & Uyama Hiroto', album: 'Modal Soul',
    duration: 252, quality: 'FLAC · 24bit / 96kHz', liked: true, source: 'local',
    c1: '#0e3b38', c2: '#1f6b63', c3: '#e09a4a', bgDark: '#071c1b',
    lx: 370, ly: 145, motif: 'rings', stamp: 'MODAL SOUL', subStamp: 'TOKYO PRESSING · SIDE A',
    lyrics: ['午夜山手线掠过涉谷霓虹', '雨滴敲在玻璃窗的节拍里', '萨克斯穿过湿润的站台微风', '把城市的喧嚣折成一段慢板', '下一站灯火还在远处轻轻晃动']
  },
  {
    id: 't2', title: '夏至的最后一班电车', artist: '落日飞车 Sunset Rollercoaster', album: 'Jinji Kikko',
    duration: 238, quality: 'ALAC · 24bit / 48kHz', liked: true, source: 'local',
    c1: '#5c1d18', c2: '#9e3529', c3: '#f28b50', bgDark: '#260b0a',
    lx: 256, ly: 210, motif: 'horizon', stamp: 'SOLSTICE 88', subStamp: 'TAIPEI NIGHTS · STEREO',
    lyrics: ['橘红色的晚霞停在海平线边缘', '合成器像海风一样慢慢推开', '车厢里的灯亮得比黄昏更早', '我们沿着海岸听完这首慢歌', '夏天的尾声在副歌里重新亮起']
  },
  {
    id: 't3', title: 'Glacier Resonance', artist: 'Ólafur Arnalds', album: 're:member',
    duration: 214, quality: 'FLAC · 24bit / 192kHz', liked: false, source: 'local',
    c1: '#123142', c2: '#1f5e78', c3: '#6ad4eb', bgDark: '#081721',
    lx: 150, ly: 150, motif: 'prism', stamp: 'RE:MEMBER', subStamp: 'REYKJAVIK STUDIO · LIVE',
    lyrics: ['钢琴泛音在空旷木屋里缓缓扩散', '弦乐像冰面下流动的微光', '每一次呼吸都留下透明的回响', '寂静本身也成了旋律的一部分', '晨雾散去后只剩下清澈的和弦']
  },
  {
    id: 't4', title: 'Moss & Brass', artist: '坂本龙一 Ryuichi Sakamoto', album: 'Async Sessions',
    duration: 276, quality: 'DSD · Master', liked: true, source: 'local',
    c1: '#23331f', c2: '#46613b', c3: '#d8b25a', bgDark: '#10180e',
    lx: 350, ly: 170, motif: 'bars', stamp: 'ASYNC ROOM', subStamp: 'ANALOG TAPE · 1984/2026',
    lyrics: ['铜管与苔藓气息交织的午后房间', '木质地板记住了每一道低频震动', '时间在这里放慢到半拍的流速', '光影从百叶窗缝隙滑过琴键', '尾音落在安静而温热的空气中']
  },
  {
    id: 't5', title: 'Rain Over Shibuya', artist: 'Haruka Nakamura', album: 'Still Life',
    duration: 205, quality: 'FLAC · 16bit / 44.1kHz', liked: false, source: 'local',
    c1: '#15383e', c2: '#2d6870', c3: '#e39d6b', bgDark: '#0a1b1f',
    lx: 320, ly: 130, motif: 'rings', stamp: 'STILL LIFE', subStamp: 'ACOUSTIC SESSION',
    lyrics: ['细雨在巷口屋檐连成柔和的拍子', '吉他拨弦带着暖黄路灯的温度', '行人撑伞走过倒映星光的路面']
  },
  {
    id: 't6', title: '红霞海岸线', artist: '万能青年旅店', album: '冀西南林路行',
    duration: 312, quality: 'FLAC · 24bit / 48kHz', liked: true, source: 'local',
    c1: '#4d1924', c2: '#872f3d', c3: '#e8a268', bgDark: '#1e090e',
    lx: 230, ly: 190, motif: 'horizon', stamp: 'COASTLINE', subStamp: 'ANALOG MASTER',
    lyrics: ['小号在远方云层间划出一道亮线', '低音贝斯像潮汐一样稳稳推进', '傍晚的风把故事带向开阔的港口']
  },
  {
    id: 't7', title: 'Polaris Drift', artist: 'Tycho', album: 'Awake',
    duration: 244, quality: 'ALAC · Lossless', liked: false, source: 'online', onlineSrc: 'apple',
    c1: '#173852', c2: '#2f6c8a', c3: '#f0b86c', bgDark: '#091826',
    lx: 260, ly: 180, motif: 'prism', stamp: 'AWAKE', subStamp: 'APPLE MUSIC PREVIEW',
    lyrics: ['模拟合成器沿着地平线平稳滑行', '鼓点清脆地切开晨间薄雾', '阳光洒满空旷公路的尽头']
  },
  {
    id: 't8', title: 'Late Night Bossa', artist: 'Lamp', album: 'For Lovers',
    duration: 229, quality: 'MP3 · 320kbps', liked: false, source: 'online', onlineSrc: 'audius',
    c1: '#193b2e', c2: '#2e6b54', c3: '#e6c37a', bgDark: '#0b1c15',
    lx: 300, ly: 160, motif: 'bars', stamp: 'FOR LOVERS', subStamp: 'AUDIUS STREAM',
    lyrics: ['午夜咖啡馆里的轻快波萨诺瓦', '和声轻轻绕过窗前的绿植', '把疲惫都化成温和的摇摆节拍']
  }
];

TRACKS.forEach(t => { t.cover = createCoverDataUrl(t); });

const state = {
  plan: location.hash === '#plan-b' ? 'b' : 'a',
  aView: 'now',
  bView: 'now',
  aVisualMode: 'cover',
  bVisualMode: 'vinyl',
  aLibLayout: 'grid',
  aQueueOpen: false,
  aCompactSnap: false,
  bExpanded: false,
  bQueueOpen: false,
  immersiveOpen: false,
  petMode: false,
  onlineSource: 'apple',
  onlineQuery: '',
  index: 0,
  playing: true,
  elapsed: 84,
  cmdOpen: false,
  cmdIdx: 0
};

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));

function fmtTime(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

let toastTimer = null;
function showToast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2000);
}

function currentTrack() { return TRACKS[state.index]; }

function applyThemeFromTrack(track) {
  const root = document.documentElement.style;
  root.setProperty('--c1', track.c1);
  root.setProperty('--c2', track.c2);
  root.setProperty('--c3', track.c3);
  root.setProperty('--accent', track.c3);
  root.setProperty('--accent-soft', track.c3 + '38');
  $('#backdropImg').src = track.cover;
}

function renderTrackRow(t, idx, compact = false) {
  const isCur = idx === state.index;
  return `
    <div class="track-row ${compact ? 'compact-row' : ''} ${isCur ? 'playing' : ''}" data-play-id="${t.id}">
      ${compact ? '' : `<div class="row-idx">${isCur ? `<span class="eq-bars ${state.playing ? '' : 'paused'}"><i></i><i></i><i></i></span>` : (idx + 1)}</div>`}
      <div class="row-art"><img src="${t.cover}" alt="" /></div>
      <div class="row-info">
        <div class="row-title">${t.title}</div>
        <div class="row-artist">${t.artist}</div>
      </div>
      ${compact ? '' : `<div class="row-album">${t.album}</div>`}
      <button class="heart-mini ${t.liked ? 'liked' : ''}" data-toggle-like="${t.id}" title="喜欢">
        <svg class="ic ${t.liked ? 'ic-fill' : ''}" style="width:15px;height:15px"><use href="#i-heart" /></svg>
      </button>
      <div class="row-dur">${fmtTime(t.duration)}</div>
    </div>
  `;
}

function renderAlbumCard(t, idx) {
  const isCur = idx === state.index;
  return `
    <div class="album-card ${isCur ? 'playing' : ''}" data-play-id="${t.id}">
      <div class="album-card-art">
        <img src="${t.cover}" alt="${t.title}" />
        <span class="album-play-badge">
          <svg class="ic ic-fill" style="width:14px;height:14px"><use href="${isCur && state.playing ? '#i-pause' : '#i-play'}" /></svg>
        </span>
      </div>
      <div class="album-card-title">${t.title}</div>
      <div class="album-card-sub">${t.artist}</div>
    </div>
  `;
}

function renderQueueList(targetEl) {
  const order = [];
  for (let i = 0; i < TRACKS.length; i++) {
    const idx = (state.index + i) % TRACKS.length;
    order.push({ t: TRACKS[idx], isCur: i === 0 });
  }
  targetEl.innerHTML = order.map(({ t, isCur }) => `
    <div class="queue-item ${isCur ? 'current' : ''}" data-play-id="${t.id}">
      <img src="${t.cover}" alt="" />
      <div class="row-info">
        <div class="row-title">${t.title}</div>
        <div class="row-artist">${t.artist}</div>
      </div>
      <span class="row-dur">${isCur ? '播放中' : fmtTime(t.duration)}</span>
    </div>
  `).join('');
}

function renderLyrics() {
  const t = currentTrack();
  const lines = t.lyrics;
  const ratio = t.duration ? state.elapsed / t.duration : 0;
  const activeIdx = Math.min(lines.length - 1, Math.floor(ratio * lines.length));
  const html = lines.map((line, i) => `<div class="lyric-line ${i === activeIdx ? 'active' : ''}">${line}</div>`).join('');
  $('#aLyricsBox').innerHTML = html;
  $('#immLyrics').innerHTML = html;
  $('#bLyricLine').textContent = '♪ ' + lines[activeIdx];
}

function renderAll() {
  const t = currentTrack();
  applyThemeFromTrack(t);

  const win = $('#macWindow');
  $('#planSeg').dataset.active = state.plan;
  $$('.plan-btn').forEach(b => b.classList.toggle('active', b.dataset.plan === state.plan));
  win.classList.toggle('mode-a', state.plan === 'a');
  win.classList.toggle('mode-b', state.plan === 'b');
  win.classList.toggle('compact-snap', state.plan === 'a' && state.aCompactSnap);
  win.classList.toggle('expanded', state.plan === 'b' && state.bExpanded);
  win.classList.toggle('pet-hidden', state.petMode);

  $('#shellA').classList.toggle('queue-open', state.aQueueOpen && !state.aCompactSnap);
  $('#aQueueBtn').classList.toggle('active', state.aQueueOpen);
  $('#aSnapBtn').classList.toggle('active', state.aCompactSnap);
  $('#bExpandBtn').classList.toggle('active', state.bExpanded);
  $('#bQueueSheet').classList.toggle('open', state.bQueueOpen);
  $('#demoPetBtn').classList.toggle('active', state.petMode);
  $('#petWidget').classList.toggle('active', state.petMode);
  $('#immersiveOverlay').classList.toggle('open', state.immersiveOpen);

  $$('#aNav .side-item').forEach(b => b.classList.toggle('active', b.dataset.aView === state.aView));
  $$('[data-a-panel]').forEach(p => p.classList.toggle('active', p.dataset.aPanel === state.aView));
  $$('#bNavSeg button').forEach(b => b.classList.toggle('active', b.dataset.bView === state.bView));
  $$('[data-b-panel]').forEach(p => p.classList.toggle('active', p.dataset.bPanel === state.bView));

  $('#aCoverWrap').classList.toggle('hidden', state.aVisualMode !== 'cover');
  $('#aVinylWrap').classList.toggle('hidden', state.aVisualMode !== 'vinyl');
  $$('#aVisualSwitch button').forEach(b => b.classList.toggle('active', b.dataset.vmode === state.aVisualMode));

  $('#bVinylWrap').classList.toggle('hidden', state.bVisualMode !== 'vinyl');
  $('#bCoverWrap').classList.toggle('hidden', state.bVisualMode !== 'cover');
  $$('#bVisualSwitch button').forEach(b => b.classList.toggle('active', b.dataset.bvmode === state.bVisualMode));

  ['#aVinylPlatter', '#bVinylPlatter', '#aTonearm', '#bTonearm'].forEach(sel => {
    $(sel).classList.toggle('paused', !state.playing);
  });

  ['#aCoverImg', '#aVinylImg', '#aDockImg', '#bVinylImg', '#bCoverImg', '#immCoverImg'].forEach(sel => {
    $(sel).src = t.cover;
  });
  $('#aTitle').textContent = t.title;
  $('#aArtist').textContent = t.artist;
  $('#aQualityBadge').textContent = t.quality;
  $('#aAlbumBadge').textContent = t.album;
  $('#aDockTitle').textContent = t.title;
  $('#aDockArtist').textContent = t.artist;
  $('#bTitle').textContent = t.title;
  $('#bArtist').textContent = t.artist;
  $('#immTitle').textContent = t.title;
  $('#immArtist').textContent = t.artist;
  $('#immQuality').textContent = t.quality;
  $('#petTrackTitle').textContent = `${t.title} · ${t.artist}`;
  $('#aPetStatus').textContent = state.playing ? '节拍引擎已就绪' : '待机休眠中';

  const playHref = state.playing ? '#i-pause' : '#i-play';
  ['#aPlayIcon', '#bPlayIcon', '#petPlayIcon'].forEach(sel => {
    $(sel).innerHTML = `<use href="${playHref}" />`;
  });

  $$('[data-act="like"]').forEach(btn => {
    btn.style.color = t.liked ? '#ff5c77' : '';
    btn.querySelector('svg').classList.toggle('ic-fill', t.liked);
  });

  const likedTracks = TRACKS.filter(x => x.liked);
  $('#aLibBadge').textContent = TRACKS.length;
  $('#aLikedBadge').textContent = likedTracks.length;

  $$('#aLibLayoutSeg button').forEach(b => b.classList.toggle('active', b.dataset.layout === state.aLibLayout));
  if (state.aLibLayout === 'grid') {
    $('#aLibContainer').innerHTML = `<div class="album-grid">${TRACKS.map((tr, i) => renderAlbumCard(tr, i)).join('')}</div>`;
  } else {
    $('#aLibContainer').innerHTML = `<div class="track-list">${TRACKS.map((tr, i) => renderTrackRow(tr, i, false)).join('')}</div>`;
  }

  $('#aLikedContainer').innerHTML = `<div class="track-list">${likedTracks.map(tr => renderTrackRow(tr, TRACKS.indexOf(tr), false)).join('')}</div>`;

  const q = state.onlineQuery.trim().toLowerCase();
  const onlinePool = TRACKS.filter(tr => (!q || tr.title.toLowerCase().includes(q) || tr.artist.toLowerCase().includes(q)));
  $('#aOnlineContainer').innerHTML = `<div class="track-list">${onlinePool.map(tr => renderTrackRow(tr, TRACKS.indexOf(tr), false)).join('')}</div>`;
  $('#bOnlineList').innerHTML = onlinePool.map(tr => renderTrackRow(tr, TRACKS.indexOf(tr), true)).join('');

  $('#bLibList').innerHTML = TRACKS.map((tr, i) => renderTrackRow(tr, i, true)).join('');
  $('#bLikedList').innerHTML = likedTracks.map(tr => renderTrackRow(tr, TRACKS.indexOf(tr), true)).join('');
  $('#bSplitList').innerHTML = TRACKS.map((tr, i) => renderTrackRow(tr, i, true)).join('');

  renderQueueList($('#aQueueList'));
  renderQueueList($('#bQueueList'));
  updateProgressUI();
  renderLyrics();
}

function updateProgressUI() {
  const t = currentTrack();
  const pct = Math.max(0, Math.min(100, (state.elapsed / t.duration) * 100));
  $$('[data-time-now]').forEach(el => el.textContent = fmtTime(state.elapsed));
  $$('[data-time-total]').forEach(el => el.textContent = fmtTime(t.duration));
  $$('[data-scrub-fill]').forEach(el => el.style.width = `${pct}%`);
}

function selectTrack(idx) {
  state.index = (idx + TRACKS.length) % TRACKS.length;
  state.elapsed = 12;
  state.playing = true;
  renderAll();
}

function togglePlay() { state.playing = !state.playing; renderAll(); }

function toggleLike(id) {
  const target = id ? TRACKS.find(t => t.id === id) : currentTrack();
  if (!target) return;
  target.liked = !target.liked;
  showToast(target.liked ? `已加入「我喜欢的」· ${target.title}` : `已取消喜欢 · ${target.title}`);
  renderAll();
}

function bind3DTilt(wrapSel, cardSel) {
  const wrap = $(wrapSel);
  const card = $(cardSel);
  if (!wrap || !card) return;
  wrap.addEventListener('pointermove', (e) => {
    const rect = wrap.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width - 0.5;
    const y = (e.clientY - rect.top) / rect.height - 0.5;
    card.style.transform = `rotateY(${x * 16}deg) rotateX(${-y * 16}deg) scale(1.02)`;
  });
  wrap.addEventListener('pointerleave', () => {
    card.style.transform = 'rotateY(0deg) rotateX(0deg) scale(1)';
  });
}
bind3DTilt('#aCoverWrap', '#aCoverCard');
bind3DTilt('#bCoverWrap', '#bCoverCard');

function buildCommands(query) {
  const q = query.trim().toLowerCase();
  const actions = [
    { label: '切换到方案 A（宽屏沉浸桌面）', hint: '布局', run: () => { state.plan = 'a'; state.petMode = false; renderAll(); } },
    { label: '切换到方案 B（精致黑胶紧凑）', hint: '布局', run: () => { state.plan = 'b'; state.petMode = false; renderAll(); } },
    { label: state.playing ? '暂停当前播放' : '继续播放音乐', hint: '播控', run: () => togglePlay() },
    { label: '召唤 / 隐藏桌面宠物 Lumi', hint: '桌宠', run: () => { state.petMode = !state.petMode; renderAll(); } },
    { label: '展开 / 退出沉浸全屏舞台', hint: '舞台', run: () => { state.immersiveOpen = !state.immersiveOpen; renderAll(); } },
    { label: '打开 / 收起待播队列', hint: '队列', run: () => {
      if (state.plan === 'a') state.aQueueOpen = !state.aQueueOpen;
      else state.bQueueOpen = !state.bQueueOpen;
      renderAll();
    }}
  ];
  const songCmds = TRACKS.map((t, i) => ({ label: `播放：${t.title} — ${t.artist}`, hint: t.album, run: () => selectTrack(i) }));
  const all = [...songCmds, ...actions];
  return q ? all.filter(c => c.label.toLowerCase().includes(q) || c.hint.toLowerCase().includes(q)) : all.slice(0, 9);
}

let currentCmds = [];
function openCmdPalette() {
  state.cmdOpen = true; state.cmdIdx = 0;
  $('#cmdBackdrop').classList.add('open');
  $('#cmdInput').value = '';
  renderCmdList();
  setTimeout(() => $('#cmdInput').focus(), 20);
}
function closeCmdPalette() { state.cmdOpen = false; $('#cmdBackdrop').classList.remove('open'); }
function renderCmdList() {
  currentCmds = buildCommands($('#cmdInput').value);
  if (state.cmdIdx >= currentCmds.length) state.cmdIdx = 0;
  $('#cmdList').innerHTML = currentCmds.map((c, i) => `
    <button class="cmd-item ${i === state.cmdIdx ? 'selected' : ''}" data-cmd-i="${i}">
      <span>${c.label}</span><small>${c.hint}</small>
    </button>
  `).join('') || `<div class="cmd-item">未找到匹配歌曲或命令</div>`;
}

$$('.plan-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.plan = btn.dataset.plan; state.petMode = false; state.immersiveOpen = false;
    location.hash = state.plan === 'b' ? '#plan-b' : '#plan-a';
    renderAll();
  });
});

$('#demoNextTrack').addEventListener('click', () => { selectTrack(state.index + 1); showToast(`已切换：${currentTrack().title}`); });
$('#demoCmdBtn').addEventListener('click', openCmdPalette);
$('#aSearchTrigger').addEventListener('click', openCmdPalette);
$('#bCmdTrigger').addEventListener('click', openCmdPalette);
$('#bSplitSearch').addEventListener('click', openCmdPalette);
$('#demoPetBtn').addEventListener('click', () => { state.petMode = !state.petMode; renderAll(); });
$('#petReturnBtn').addEventListener('click', () => { state.petMode = false; renderAll(); });

let petClickTimer = null;
$('#petBotClick').addEventListener('click', () => {
  if (petClickTimer) { clearTimeout(petClickTimer); petClickTimer = null; state.petMode = false; renderAll(); }
  else { petClickTimer = setTimeout(() => { petClickTimer = null; togglePlay(); }, 210); }
});

$$('#aNav .side-item').forEach(btn => btn.addEventListener('click', () => { state.aView = btn.dataset.aView; renderAll(); }));
$$('#bNavSeg button').forEach(btn => btn.addEventListener('click', () => { state.bView = btn.dataset.bView; state.bQueueOpen = false; renderAll(); }));
$$('#aVisualSwitch button').forEach(btn => btn.addEventListener('click', () => { state.aVisualMode = btn.dataset.vmode; renderAll(); }));
$$('#bVisualSwitch button').forEach(btn => btn.addEventListener('click', () => { state.bVisualMode = btn.dataset.bvmode; renderAll(); }));
$$('#aLibLayoutSeg button').forEach(btn => btn.addEventListener('click', () => { state.aLibLayout = btn.dataset.layout; renderAll(); }));
$$('#aSourceSeg button').forEach(btn => btn.addEventListener('click', () => {
  state.onlineSource = btn.dataset.src;
  $$('#aSourceSeg button').forEach(x => x.classList.toggle('active', x === btn));
  showToast(`音源：${btn.textContent}`);
}));

$('#aQueueBtn').addEventListener('click', () => { if (state.aCompactSnap) state.aCompactSnap = false; state.aQueueOpen = !state.aQueueOpen; renderAll(); });
$('#aQueueClose').addEventListener('click', () => { state.aQueueOpen = false; renderAll(); });
$('#bQueueBtn').addEventListener('click', () => { state.bQueueOpen = !state.bQueueOpen; renderAll(); });
$('#bQueueClose').addEventListener('click', () => { state.bQueueOpen = false; renderAll(); });
$('#aImmersiveBtn').addEventListener('click', () => { state.immersiveOpen = true; renderAll(); });
$('#aDockExpand').addEventListener('click', () => { state.immersiveOpen = true; renderAll(); });
$('#immersiveClose').addEventListener('click', () => { state.immersiveOpen = false; renderAll(); });
$('#aShuffleBtn').addEventListener('click', () => { selectTrack(Math.floor(Math.random() * TRACKS.length)); showToast('已随机播放资料库'); });
$('#aPlayLikedBtn').addEventListener('click', () => { const idx = TRACKS.findIndex(t => t.liked); if (idx >= 0) selectTrack(idx); });
$('#aOnlineInput').addEventListener('input', (e) => { state.onlineQuery = e.target.value; renderAll(); });
$('#bOnlineInput').addEventListener('input', (e) => { state.onlineQuery = e.target.value; renderAll(); });

document.addEventListener('click', (e) => {
  const likeEl = e.target.closest('[data-toggle-like]');
  if (likeEl) { e.stopPropagation(); toggleLike(likeEl.dataset.toggleLike); return; }
  const playEl = e.target.closest('[data-play-id]');
  if (playEl) { const idx = TRACKS.findIndex(t => t.id === playEl.dataset.playId); if (idx >= 0) selectTrack(idx); return; }
  const actEl = e.target.closest('[data-act]');
  if (actEl) {
    const a = actEl.dataset.act;
    if (a === 'play') togglePlay();
    else if (a === 'prev') selectTrack(state.index - 1);
    else if (a === 'next') selectTrack(state.index + 1);
    else if (a === 'like') toggleLike();
    else if (a === 'shuffle') { selectTrack(Math.floor(Math.random() * TRACKS.length)); showToast('随机切歌'); }
    return;
  }
  const winEl = e.target.closest('[data-win-act]');
  if (winEl) {
    const w = winEl.dataset.winAct;
    if (w === 'pet') { state.petMode = !state.petMode; renderAll(); }
    else if (w === 'snap-a') { state.aCompactSnap = !state.aCompactSnap; renderAll(); }
    else if (w === 'expand-b') { state.bExpanded = !state.bExpanded; renderAll(); }
    else if (w === 'close') { showToast('演示模式：可切换方案 A / B 或体验桌宠'); }
    return;
  }
  const cmdItem = e.target.closest('[data-cmd-i]');
  if (cmdItem) { const c = currentCmds[Number(cmdItem.dataset.cmdI)]; closeCmdPalette(); if (c) c.run(); }
});

$$('[data-scrub]').forEach(track => {
  track.addEventListener('pointerdown', (e) => {
    const rect = track.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    state.elapsed = ratio * currentTrack().duration;
    updateProgressUI(); renderLyrics();
  });
});

$('#cmdBackdrop').addEventListener('click', (e) => { if (e.target === $('#cmdBackdrop')) closeCmdPalette(); });
$('#cmdInput').addEventListener('input', () => { state.cmdIdx = 0; renderCmdList(); });

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); state.cmdOpen ? closeCmdPalette() : openCmdPalette(); return; }
  if (state.cmdOpen) {
    if (e.key === 'Escape') closeCmdPalette();
    else if (e.key === 'ArrowDown') { e.preventDefault(); state.cmdIdx = (state.cmdIdx + 1) % Math.max(1, currentCmds.length); renderCmdList(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); state.cmdIdx = (state.cmdIdx - 1 + Math.max(1, currentCmds.length)) % Math.max(1, currentCmds.length); renderCmdList(); }
    else if (e.key === 'Enter' && currentCmds[state.cmdIdx]) { const c = currentCmds[state.cmdIdx]; closeCmdPalette(); c.run(); }
    return;
  }
  if (e.key === 'Escape' && state.immersiveOpen) { state.immersiveOpen = false; renderAll(); }
  else if (e.code === 'Space' && document.activeElement.tagName !== 'INPUT') { e.preventDefault(); togglePlay(); }
});

const aSpecCtx = $('#aSpecCanvas').getContext('2d');
const immSpecCtx = $('#immSpecCanvas').getContext('2d');
const aRadialCtx = $('#aRadialCanvas').getContext('2d');
const bRadialCtx = $('#bRadialCanvas').getContext('2d');
const barCount = 44;
const smoothBars = new Float32Array(barCount);

let lastTs = performance.now();
function tick(now) {
  const dt = Math.min(0.08, (now - lastTs) / 1000);
  lastTs = now;

  if (state.playing) {
    state.elapsed += dt;
    if (state.elapsed >= currentTrack().duration) selectTrack(state.index + 1);
    else if (Math.floor(state.elapsed) !== Math.floor(state.elapsed - dt)) { updateProgressUI(); renderLyrics(); }
  }

  const t = now * 0.001;
  const beat = state.playing ? Math.pow(Math.max(0, Math.sin(t * 6.2)), 4) : 0;

  for (let i = 0; i < barCount; i++) {
    const norm = i / barCount;
    const target = state.playing
      ? (0.14 + 0.52 * Math.abs(Math.sin(t * (2.6 + norm * 3.1) + i * 0.42)) * (1 - norm * 0.45) + beat * (1 - norm) * 0.34)
      : 0.06;
    smoothBars[i] += (target - smoothBars[i]) * 0.2;
  }

  const accent = currentTrack().c3;
  [aSpecCtx, immSpecCtx].forEach(ctx => {
    const w = ctx.canvas.width, h = ctx.canvas.height;
    ctx.clearRect(0, 0, w, h);
    const gap = 4, bw = (w - gap * (barCount - 1)) / barCount;
    for (let i = 0; i < barCount; i++) {
      const bh = Math.max(4, smoothBars[i] * (h - 4));
      ctx.fillStyle = i % 3 === 0 ? accent : 'rgba(255,255,255,0.68)';
      ctx.beginPath();
      ctx.roundRect(i * (bw + gap), h - bh, bw, bh, 3);
      ctx.fill();
    }
  });

  [aRadialCtx, bRadialCtx].forEach(ctx => {
    const w = ctx.canvas.width, h = ctx.canvas.height, cx = w / 2, cy = h / 2, baseR = 132;
    ctx.clearRect(0, 0, w, h);
    const spokes = 64;
    for (let i = 0; i < spokes; i++) {
      const angle = (i / spokes) * Math.PI * 2 - Math.PI / 2;
      const val = smoothBars[i % barCount];
      const len = state.playing ? 5 + val * 22 : 4;
      ctx.strokeStyle = i % 2 === 0 ? accent : 'rgba(255,255,255,0.36)';
      ctx.lineWidth = 2.4; ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * baseR, cy + Math.sin(angle) * baseR);
      ctx.lineTo(cx + Math.cos(angle) * (baseR + len), cy + Math.sin(angle) * (baseR + len));
      ctx.stroke();
    }
  });

  if (state.petMode) {
    const bobY = state.playing ? -beat * 7 - Math.sin(t * 3.2) * 2.5 : 0;
    const tilt = state.playing ? Math.sin(t * 3.1) * 5.5 : 0;
    $('#petBotBody').style.transform = `translateY(${bobY.toFixed(1)}px) rotate(${tilt.toFixed(1)}deg)`;
    const blink = Math.sin(t * 1.3) > 0.985;
    const eyeH = blink ? '3px' : (state.playing ? `${12 + beat * 4}px` : '8px');
    $('#petEyeL').style.height = eyeH;
    $('#petEyeR').style.height = eyeH;
  }

  requestAnimationFrame(tick);
}

renderAll();
requestAnimationFrame(tick);