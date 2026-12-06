'use strict';

/* ---------------------------------------------------------------
   Lumi · desktop pet controller

   States
     sleeping  – nothing playing, cursor far away
     awake     – cursor nearby, head tracks it
     dancing   – music is playing
     react     – short one-shot reaction after waking / clicking
----------------------------------------------------------------*/

(() => {
  const body = document.body;
  const petWrap = document.getElementById('petWrap');
  const petSvg = document.getElementById('petSvg');
  const particles = document.getElementById('particles');
  const scene = document.getElementById('scene');
  const hud = document.getElementById('hud');
  const bubble = document.getElementById('bubble');
  const statusText = document.getElementById('statusText');
  const playBtn = document.getElementById('playBtn');
  const playIcon = playBtn ? playBtn.querySelector('use') : null;
  const openBtn = document.getElementById('openBtn');

  // Character centre inside the original 88 × 120 layout. The window scene
  // is scaled by 4/3, so screen-space cursor coordinates are normalized back
  // into this layout before hit-testing.
  const SCENE_SCALE = 4 / 3;
  const CX = 44;
  const CY = 87;

  // Hysteresis for waking / falling asleep again
  const NEAR = 56;
  const FAR = 71;
  // Lumi only dozes off after two full minutes of being ignored. Leaving the
  // cursor, or pausing a song, should not put it to sleep right away.
  const SLEEP_DELAY = 120000;
  const CLICK_ACTION_DELAY = 210;
  let systemDoubleClickDelay = 500;

  const reduceMotion =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const state = {
    playing: false,
    hasTrack: false,
    title: '',
    artist: '',
    awake: false,
    dancing: false,
    hovering: false,
    hudHovered: false,
    hudDismissed: false,
    dragging: false,
    wild: false,
    snapLock: false,
    cursorWindow: { x: 0, y: 0 },
    // Start with the pointer assumed far away so the two-minute idle timer
    // can run before the first real cursor sample arrives.
    cursorLocal: { x: CX, y: CY - 400 },
    lastBeatAt: 0,
  };

  let interactive = false;
  let wantInteractive = false;
  let sleepTimer = 0;
  let blinkTimer = 0;
  let noteTimer = 0;
  let press = null;
  let suppressClick = false;
  let clickTimer = 0;
  let lastClickToggle = null;
  let lastParticleAt = 0;
  let hintTimer = 0;
  let hoverCopyIndex = 0;
  const transientTimers = new Set();

  // ------------------------------------------------------------- helpers

  const now = () => performance.now();
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

  function motion(command, ...args) {
    try {
      window.lumiMotion?.[command]?.(...args);
    } catch {
      /* expressive motion must never interrupt playback controls */
    }
  }

  function setClass(name, on) {
    body.classList.toggle(name, !!on);
  }

  function pulseClass(name, ms) {
    body.classList.remove(name);
    // force style invalidation so the animation can restart
    void body.offsetWidth;
    body.classList.add(name);
    schedule(() => body.classList.remove(name), ms);
  }

  function schedule(fn, ms) {
    const id = window.setTimeout(() => {
      transientTimers.delete(id);
      fn();
    }, ms);
    transientTimers.add(id);
    return id;
  }

  function clearTransientTimers() {
    transientTimers.forEach((id) => window.clearTimeout(id));
    transientTimers.clear();
  }

  function setInteractive(on) {
    if (interactive === on) return;
    interactive = on;
    try {
      window.lumi.petInteractive(on);
    } catch {
      /* preload missing */
    }
  }

  // The window must stay click-through for the desktop, so hit-testing is
  // limited to the character body and the floating HUD.
  function applyHitTest() {
    const p = state.cursorLocal;
    const overBody = insideBody(p) || insideBody({ x: p.x, y: p.y + 9 });
    const overHud = body.classList.contains('hud-on') && nearHud(state.cursorWindow);
    wantInteractive = state.dragging || overBody || overHud;
    setInteractive(wantInteractive);
  }

  function updateHudVisibility() {
    const overBody = insideBody(state.cursorLocal) || insideBody({ x: state.cursorLocal.x, y: state.cursorLocal.y + 9 });
    const show =
      state.awake &&
      (!state.playing ||
        state.hudHovered ||
        overBody ||
        (!state.hudDismissed && nearHud(state.cursorWindow)));
    setClass('hud-on', show);
    setClass('hud-hidden', state.awake && state.playing && !show);
  }

  // ------------------------------------------------------------- particles

  const PARTICLE_MAX = 24;

  function spawnParticle(kind, force = false) {
    if (!particles || particles.childElementCount >= PARTICLE_MAX) return;
    if (document.hidden) return;
    if (!force && (state.snapLock || !state.dancing)) return;
    const cfg = {
      note: {
        sym: 'p-note',
        size: [10, 14],
        dur: [2.5, 3.4],
        rise: [-32, -40],
        dx: [-10, -2],
        x: [50, 68],
        y: [40, 52],
      },
      spark: { sym: 'p-star', size: [2.5, 4], dur: [1.5, 2.1], rise: [-16, -27], x: [31, 57], y: [76, 94] },
      star: { sym: 'p-star', size: [2.5, 4], dur: [1.6, 2.2], rise: [-18, -30], x: [56, 76], y: [34, 58] },
    }[kind];
    if (!cfg) return;

    const [smin, smax] = cfg.size;
    const [dmin, dmax] = cfg.dur;
    const [rmin, rmax] = cfg.rise;

    const el = document.createElement('span');
    el.className = 'particle ' + kind + (Math.random() < 0.45 ? ' alt' : '');
    const x = cfg.x[0] + Math.random() * (cfg.x[1] - cfg.x[0]);
    const y = cfg.y[0] + Math.random() * (cfg.y[1] - cfg.y[0]);
    el.style.setProperty('--l', x.toFixed(1) + 'px');
    el.style.setProperty('--t', y.toFixed(1) + 'px');
    el.style.setProperty('--s', (smin + Math.random() * (smax - smin)).toFixed(1) + 'px');
    const [xmin, xmax] = cfg.dx || [2, 13];
    el.style.setProperty('--dx', (xmin + Math.random() * (xmax - xmin)).toFixed(1) + 'px');
    el.style.setProperty('--dy', (rmin + Math.random() * (rmax - rmin)).toFixed(1) + 'px');
    el.style.setProperty('--dur', (dmin + Math.random() * (dmax - dmin)).toFixed(2) + 's');
    el.style.setProperty('--delay', (Math.random() * 0.18).toFixed(2) + 's');
    el.style.setProperty('--rot', ((Math.random() - 0.5) * 70).toFixed(0) + 'deg');
    el.style.setProperty('--sc', (0.75 + Math.random() * 0.45).toFixed(2));
    el.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><use href="#' + cfg.sym + '"/></svg>';
    particles.appendChild(el);
    const cleanup = () => el.remove();
    el.addEventListener('animationend', cleanup, { once: true });
    el.addEventListener('animationcancel', cleanup, { once: true });
  }

  function clearParticles() {
    if (particles) particles.replaceChildren();
  }

  function burst(kind, count) {
    if (reduceMotion) count = Math.min(count, 2);
    for (let i = 0; i < count; i += 1) {
      schedule(() => spawnParticle(kind, true), i * 90);
    }
  }

  // ------------------------------------------------------------- face / pose

  function updateEyes(x, y) {
    // 指针的轻微抖动不要放大成头部晃动：中心留一小块死区。
    const rawDx = clamp((x - CX) / 30, -1, 1);
    const rawDy = clamp((y - 83) / 26, -1, 1);
    const dx = Math.abs(rawDx) < 0.1 ? 0 : rawDx;
    const dy = Math.abs(rawDy) < 0.1 ? 0 : rawDy;
    const distance = Math.hypot(x - CX, y - CY);
    const responsive = state.awake && !state.snapLock && !document.hidden && !reduceMotion;
    // Fade the tracking out when the cursor drifts away or Lumi is asleep,
    // so the head and eyes glide back to centre instead of snapping.
    const locked = insideBody({ x, y });
    const focus = responsive ? (locked ? 1 : clamp(1 - (distance - NEAR) / (NEAR * 1.5), 0, 1)) : 0;
    // While the cursor rests on Lumi, the head itself turns toward the cursor
    // instead of doing its own idle nodding.
    setClass('tracking', locked && state.awake);

    document.documentElement.style.setProperty('--eye-x', (dx * 5.2 * focus).toFixed(2) + 'px');
    document.documentElement.style.setProperty('--eye-y', (dy * 2.6 * focus).toFixed(2) + 'px');
    document.documentElement.style.setProperty('--lean', (dx * -1.2 * focus).toFixed(2) + 'deg');
    document.documentElement.style.setProperty('--head-tilt', (dx * 1.6 * focus).toFixed(2) + 'deg');
    document.documentElement.style.setProperty('--look-turn', (dx * (locked ? 15 : 11) * focus).toFixed(2) + 'deg');
    document.documentElement.style.setProperty('--antenna-tilt', (dx * -3.2 * focus).toFixed(2) + 'deg');
    document.documentElement.style.setProperty(
      '--head-rise',
      (clamp(dy, 0, 1) * 1.4 * focus).toFixed(2) + 'px'
    );
  }

  function startBlinking() {
    window.clearTimeout(blinkTimer);
    if (!canBlink()) return;
    blinkTimer = window.setTimeout(() => {
      const extraBlinks = Math.random() < 0.24 ? 1 + (Math.random() < 0.34 ? 1 : 0) : 0;
      blinkOnce(extraBlinks);
    }, 2600 + Math.random() * 3900);
  }

  function canBlink() {
    return state.awake && !state.snapLock && !document.hidden && !reduceMotion;
  }

  function blinkOnce(extraBlinks = 0) {
    window.clearTimeout(blinkTimer);
    if (!canBlink()) {
      stopBlinking();
      return;
    }

    body.classList.remove('blink');
    void body.offsetWidth;
    body.classList.add('blink');
    blinkTimer = window.setTimeout(() => {
      body.classList.remove('blink');
      if (!canBlink()) return;
      if (extraBlinks > 0) {
        blinkTimer = window.setTimeout(() => blinkOnce(extraBlinks - 1), 70 + Math.random() * 75);
      } else {
        startBlinking();
      }
    }, 110 + Math.random() * 30);
  }

  function stopBlinking() {
    window.clearTimeout(blinkTimer);
    blinkTimer = 0;
    body.classList.remove('blink');
  }

  function startNoteLoop() {
    window.clearInterval(noteTimer);
    if (!state.dancing || reduceMotion || document.hidden) return;
    noteTimer = window.setInterval(() => {
      if (!state.dancing || document.hidden) return;
      if (now() - lastParticleAt < 240) return;
      lastParticleAt = now();
      spawnParticle(Math.random() < 0.28 ? 'star' : 'note');
    }, 620);
  }

  function stopNoteLoop() {
    window.clearInterval(noteTimer);
    noteTimer = 0;
  }

  function setStatus(copy, tooltip = copy) {
    if (statusText && statusText.textContent !== copy) {
      // 状态文字里的音符字符也统一为青蓝色，不跟随标题的灰白色。
      statusText.replaceChildren();
      const match = /^([♪♫♬])\s*(.*)$/.exec(copy);
      if (match) {
        const note = document.createElement('span');
        note.className = 'status-note';
        note.textContent = match[1] + ' ';
        statusText.append(note, document.createTextNode(match[2]));
      } else {
        statusText.textContent = copy;
      }
    }
    if (bubble) bubble.title = tooltip;
    if (statusText) statusText.title = tooltip;
  }

  function trackStatus() {
    const title = state.title || '正在播放';
    const detail = state.artist ? `${title} · ${state.artist}` : title;
    setStatus('♪ ' + title, detail);
  }

  // ------------------------------------------------------------- state machine

  function goToSleep() {
    if (state.playing) return;
    state.awake = false;
    state.hovering = false;
    state.hudHovered = false;
    state.hudDismissed = false;
    setClass('sleeping', true);
    setClass('awake', false);
    setClass('happy', false);
    setClass('hud-on', false);
    setClass('hud-hidden', false);
    setClass('waving', false);
    setClass('twitch', false);
    setClass('tracking', false);
    stopBlinking();
    setStatus('待机中', '鼠标靠近即可唤醒');
    motion('sleep');
    applyHitTest();
  }

  function wakeUp(fromFar) {
    cancelSleepTimer();
    const wasAsleep = !state.awake;
    state.awake = true;
    setClass('sleeping', false);
    setClass('awake', true);
    updateHudVisibility();
    applyHitTest();
    startBlinking();

    if (wasAsleep) {
      if (!state.playing) {
        pulseClass('react', 700);
        burst('spark', 3);
      }
      motion('wake');
      showHint();
    }

    if (state.playing) {
      trackStatus();
    } else if (fromFar) {
      setStatus('传感器已唤醒', 'Lumi 已注意到你');
    } else if (!state.playing) {
      setStatus(
        state.hasTrack ? '已就绪 · 点击播放' : '待机 · 未选择歌曲',
        state.hasTrack ? '点击播放当前歌曲' : '从播放器选择一首歌曲'
      );
    }
  }

  function updatePlayState() {
    const dancing = !!state.playing;
    const stateChanged = dancing !== state.dancing;
    state.dancing = dancing;
    setClass('dancing', dancing);
    if (stateChanged) {
      state.hudHovered = false;
      state.hudDismissed = false;
    }

    if (dancing) {
      cancelSleepTimer();
      // playing always keeps the pet awake and dancing
      if (!state.awake) {
        state.awake = true;
        setClass('sleeping', false);
        setClass('awake', true);
      }
      updateHudVisibility();
      applyHitTest();
      trackStatus();
      if (stateChanged) {
        motion('play');
        startNoteLoop();
        burst('note', 3);
      }
    } else if (stateChanged) {
      motion('pause');
      stopNoteLoop();
      setStatus(
        state.awake ? (state.hasTrack ? '播放已暂停' : '待机 · 未选择歌曲') : '待机中',
        state.awake && state.hasTrack ? '点击继续播放' : '鼠标靠近即可唤醒'
      );
      if (state.awake) {
        updateHudVisibility();
        scheduleSleepCheck();
      } else {
        goToSleep();
      }
    }
    paintPlayIcon();
  }

  function paintPlayIcon() {
    if (!playIcon) return;
    playIcon.setAttribute('href', state.playing ? '#p-pause' : '#p-play');
    if (playBtn) {
      playBtn.setAttribute('title', state.playing ? '暂停' : '播放');
      playBtn.setAttribute('aria-label', state.playing ? '暂停' : '播放');
    }
  }

  function scheduleSleepCheck(delay = SLEEP_DELAY) {
    // Only a fresh interaction may restart the countdown. Unrelated pointer
    // movement elsewhere must not keep postponing bedtime forever.
    if (state.playing || state.dragging || sleepTimer) return;
    sleepTimer = window.setTimeout(() => {
      sleepTimer = 0;
      const d = distanceToCursor();
      if (state.playing || state.dragging) return;
      if (d <= FAR || nearHud(state.cursorWindow)) {
        scheduleSleepCheck(20000);
        return;
      }
      goToSleep();
    }, delay);
  }

  function cancelSleepTimer() {
    if (sleepTimer) {
      window.clearTimeout(sleepTimer);
      sleepTimer = 0;
    }
  }

  function distanceToCursor() {
    const dx = state.cursorLocal.x - CX;
    const dy = state.cursorLocal.y - CY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function nearHud(p) {
    if (!p || !hud) return false;
    const controls = hud.querySelector('.controls');
    return [bubble, controls].some((el) => {
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return (
        p.x >= r.left - 5 &&
        p.x <= r.right + 5 &&
        p.y >= r.top - 9 &&
        p.y <= r.bottom + 5
      );
    });
  }

  function insideBody(p) {
    const nx = (p.x - CX) / 25.5;
    const ny = (p.y - CY) / 27.5;
    return nx * nx + ny * ny <= 1;
  }

  function showHint() {
    window.clearTimeout(hintTimer);
    setClass('show-hint', true);
    hintTimer = schedule(() => setClass('show-hint', false), 5200);
  }

  function clearPendingClick() {
    window.clearTimeout(clickTimer);
    clickTimer = 0;
  }

  function calibrateClickDelay() {
    try {
      Promise.resolve(window.lumi.info())
        .then((info) => {
          const value = Number(info && info.doubleClickDelay);
          if (Number.isFinite(value) && value >= 220 && value <= 900) {
            systemDoubleClickDelay = value;
          }
        })
        .catch(() => {
          /* keep the platform-safe fallback */
        });
    } catch {
      /* preload missing */
    }
  }

  function togglePlayback() {
    pulseClass('react', 420);
    burst('spark', 1);
    try {
      window.lumi.petCommand('toggle');
    } catch {
      /* ignore */
    }
    if (!state.hasTrack) {
      setStatus('还没有歌曲', '双击打开播放器选择一首歌曲');
      showHint();
    }
  }

  function openPlayer() {
    clearPendingClick();
    // A slow double-click can follow an already applied single click.
    const previous = lastClickToggle;
    lastClickToggle = null;
    if (previous && now() - previous.at <= systemDoubleClickDelay &&
        (!previous.hasTrack || previous.title === state.title)) {
      window.lumi.petCommand(previous.playing ? 'play' : 'pause');
    }
    pulseClass('react', 360);
    burst('star', 2);
    motion('interact');
    setStatus('正在打开播放器', '双击已识别');
    try {
      window.lumi.petOpenPlayer();
    } catch {
      /* ignore */
    }
  }

  function showHoverReaction() {
    const copies = state.playing
      ? [
          ['节拍同步中', 'Lumi 正在跟着旋律摆动'],
          ['检测到你的光标', '单击暂停，双击打开播放器'],
        ]
      : state.hasTrack
        ? [
            ['目标已锁定', '单击播放，双击打开播放器'],
            ['收到 · 我醒着呢', '单击继续播放，双击打开播放器'],
          ]
        : [
            ['需要一首歌曲', '双击打开播放器选择歌曲'],
            ['传感器已唤醒', '我在等你选一首歌'],
          ];
    const [summary, detail] = copies[hoverCopyIndex % copies.length];
    hoverCopyIndex += 1;
    setStatus(summary, detail);
  }

  function pauseTransientMotion() {
    stopNoteLoop();
    stopBlinking();
    clearTransientTimers();
    clearParticles();
    body.classList.remove('blink', 'beat', 'react', 'twitch', 'waving', 'dragging');
    motion('pauseAll');
  }

  function resumeTransientMotion() {
    if (state.snapLock) return;
    if (state.dancing) {
      startNoteLoop();
      burst('note', 2);
    }
    if (state.awake) startBlinking();
    motion('resume');
    applyHitTest();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pauseTransientMotion();
      return;
    }
    resumeTransientMotion();
  });

  // ------------------------------------------------------------- cursor feed

  window.lumi.onCursor((pos) => {
    if (!pos || !Number.isFinite(pos.x)) return;
    state.cursorWindow = { x: pos.x, y: pos.y };
    const bounds = scene.getBoundingClientRect();
    const local = {
      x: (pos.x - bounds.left) / SCENE_SCALE,
      y: (pos.y - bounds.top) / SCENE_SCALE,
    };
    if (state.snapLock) {
      // Snapshot mode: keep the pose we were asked to render.
      updateEyes(local.x, local.y);
      return;
    }
    state.cursorLocal = local;
    updateEyes(local.x, local.y);
    if (nearHud(state.cursorWindow)) {
      state.hudHovered = true;
      state.hudDismissed = false;
    } else if (!insideBody(local)) {
      state.hudHovered = false;
      state.hudDismissed = state.playing;
    }

    const d = distanceToCursor();
    const near = d <= NEAR || nearHud(state.cursorWindow);

    if (near) {
      cancelSleepTimer();
      if (!state.awake) wakeUp(d > NEAR);
    } else if (state.awake && !state.dragging) {
      scheduleSleepCheck();
    }

    const hover = insideBody(local);
    if (hover !== state.hovering) {
      state.hovering = hover;
      setClass('happy', hover);
      if (hover && state.awake) {
        // Cursor resting on the body: keep the head still and let the eyes
        // and head-look follow the pointer, with no nodding or waving.
        motion('track');
        burst('spark', 2);
        showHoverReaction();
      } else if (!hover && state.awake) {
        motion('leave');
        if (!state.playing) {
          setStatus(state.hasTrack ? '已就绪 · 点击播放' : '等待音频输入');
        }
      }
    }

    updateHudVisibility();
    applyHitTest();
  });

  // ------------------------------------------------------------- player feed

  window.lumi.onState((s) => {
    if (!s || typeof s !== 'object') return;
    state.playing = !!s.playing;
    state.title = s.title || '';
    state.artist = s.artist || '';
    state.hasTrack = !!s.hasTrack;
    updatePlayState();
    paintPlayIcon();
  });

  window.lumi.onBeat((b) => {
    if (!state.playing) return;
    state.lastBeatAt = now();
    const strength = b && Number.isFinite(b.strength) ? b.strength : 0.6;
    if (strength < 0.16) return;
    pulseClass('beat', 220);
    motion('beat', strength);
    if (!reduceMotion && Math.random() < 0.75) spawnParticle('note');
  });

  // ------------------------------------------------------------- interactions

  petWrap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (e.target.closest && e.target.closest('.hud')) return;
    clearPendingClick();
    press = {
      x: e.screenX,
      y: e.screenY,
      moved: false,
      startedAt: now(),
    };
    suppressClick = false;
    try {
      petWrap.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    e.preventDefault();
  });

  petWrap.addEventListener('pointermove', (e) => {
    if (!press) return;
    const dx = e.screenX - press.x;
    const dy = e.screenY - press.y;
    if (!press.moved && Math.hypot(dx, dy) > 5) {
      press.moved = true;
      state.dragging = true;
      setClass('dragging', true);
      clearPendingClick();
      cancelSleepTimer();
      try {
        window.lumi.petDragStart({ x: e.screenX, y: e.screenY });
      } catch {
        /* ignore */
      }
      burst('spark', 1);
    }
  });

  function endPress(e, cancelled) {
    if (!press) return;
    const wasDrag = press.moved;
    const quick = now() - press.startedAt < 520;
    press = null;

    if (wasDrag) {
      state.dragging = false;
      setClass('dragging', false);
      try {
        window.lumi.petDragEnd();
      } catch {
        /* ignore */
      }
      suppressClick = true;
      scheduleSleepCheck();
      return;
    }

    if (cancelled) return;
    if (e && e.button !== 0) return;
    if (!quick) return;
    // Fast 210ms window eliminates sluggish 500-900ms waits; slow dblclicks still revert cleanly.
    clearPendingClick();
    clickTimer = window.setTimeout(() => {
      clickTimer = 0;
      lastClickToggle = { at: now(), hasTrack: state.hasTrack, title: state.title, playing: state.playing };
      motion('interact');
      togglePlayback();
    }, CLICK_ACTION_DELAY);
  }

  petWrap.addEventListener('pointerup', (e) => {
    endPress(e, false);
  });

  petWrap.addEventListener('pointercancel', () => {
    if (press) {
      state.dragging = false;
      setClass('dragging', false);
      try {
        window.lumi.petDragEnd();
      } catch {
        /* ignore */
      }
    }
    press = null;
  });

  petWrap.addEventListener('click', (e) => {
    if (suppressClick) {
      suppressClick = false;
      e.stopPropagation();
    }
  });

  petWrap.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openPlayer();
  });

  petWrap.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    if (e.repeat) return;
    e.preventDefault();
    clearPendingClick();
    togglePlayback();
  });

  petWrap.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    clearPendingClick();
    state.hovering = false;
    try {
      window.lumi.petContextMenu();
    } catch {
      /* ignore */
    }
  });

  // HUD buttons
  document.addEventListener('click', (e) => {
    const btn = e.target.closest ? e.target.closest('[data-cmd], #playBtn, #openBtn') : null;
    if (!btn) return;
    e.stopPropagation();
    clearPendingClick();
    if (btn.id === 'openBtn') {
      window.lumi.petOpenPlayer();
      return;
    }
    if (btn.id === 'playBtn') {
      window.lumi.petCommand('toggle');
      return;
    }
    const cmd = btn.getAttribute('data-cmd');
    if (cmd) window.lumi.petCommand(cmd);
  });

  hud.addEventListener('pointerenter', () => {
    state.hudHovered = true;
    state.hudDismissed = false;
    cancelSleepTimer();
    if (!state.awake) wakeUp(false);
    updateHudVisibility();
    applyHitTest();
  });

  // keep the pet awake while the pointer sits on the HUD
  hud.addEventListener('pointerleave', () => {
    state.hudHovered = false;
    state.hudDismissed = state.playing;
    updateHudVisibility();
    applyHitTest();
    if (state.awake) scheduleSleepCheck();
  });

  hud.addEventListener('pointerdown', (e) => e.stopPropagation());

  calibrateClickDelay();

  // ------------------------------------------------------------- snapshot hook

  window.__snapshot = (name) => {
    state.snapLock = true;
    body.classList.add('snap');
    cancelSleepTimer();
    motion('snapshot', name);
    clearTransientTimers();
    clearParticles();
    body.classList.remove('blink', 'beat', 'react', 'twitch', 'waving', 'dragging', 'freeze');

    if (name === 'sleep') {
      state.playing = false;
      state.awake = false;
      state.dancing = false;
      state.hovering = false;
      state.hudHovered = false;
      state.hudDismissed = false;
      setClass('sleeping', true);
      setClass('awake', false);
      setClass('dancing', false);
      setClass('happy', false);
      setClass('hud-on', false);
      setClass('hud-hidden', false);
      setClass('show-hint', false);
      setStatus('待机中');
      updateEyes(CX, CY + 200);
      applyHitTest();
      return true;
    }

    if (name === 'wake') {
      state.playing = false;
      state.dancing = false;
      state.awake = true;
      state.hovering = true;
      state.hudHovered = false;
      state.hudDismissed = false;
      setClass('sleeping', false);
      setClass('awake', true);
      setClass('dancing', false);
      setClass('happy', true);
      setClass('hud-on', true);
      setClass('hud-hidden', false);
      setClass('show-hint', false);
      setStatus('目标已锁定');
      updateEyes(CX - 22, CY - 13);
      applyHitTest();
      schedule(() => burst('spark', 3), 120);
      schedule(() => burst('star', 2), 420);
      return true;
    }

    if (name === 'dance') {
      state.playing = true;
      state.dancing = true;
      state.awake = true;
      state.hudHovered = false;
      state.hudDismissed = false;
      state.title = 'Midnight City Lights';
      setClass('sleeping', false);
      setClass('awake', true);
      setClass('dancing', true);
      setClass('happy', false);
      setClass('hud-on', true);
      setClass('hud-hidden', false);
      setClass('show-hint', false);
      setStatus('♪ Midnight City Lights');
      paintPlayIcon();
      updateEyes(CX + 10, CY - 15);
      applyHitTest();
      for (let i = 0; i < 6; i += 1) {
        schedule(() => spawnParticle(i % 3 === 0 ? 'star' : 'note', true), i * 140);
      }
      return true;
    }

    return false;
  };

  // ------------------------------------------------------------- boot

  // The pet is awake as soon as the app starts. It only dozes off after two
  // minutes without interaction.
  state.awake = true;
  setClass('sleeping', false);
  setClass('awake', true);
  paintPlayIcon();
  showHint();
  motion('wake');
  startBlinking();
  scheduleSleepCheck();
  schedule(() => {
    if (!state.awake) applyHitTest();
  }, 600);
})();
